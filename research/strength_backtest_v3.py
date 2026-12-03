"""V2 exploratory research; fixed universe, raw close, no production changes."""
import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path("data")
def read(p):return json.loads(p.read_text())
heat=read(P/"heatmap.json")
ids=sorted({str(s["ticker"]) for g in heat["sectors"] for s in g["stocks"]})
idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()
dates=idx.index
series={x:{} for x in ("close","open","high","low","volume")}
markets={}; coverage=[]
for k in ids:
 p=P/"daily_k"/(k+".json")
 if not p.exists():continue
 j=read(p);b=pd.DataFrame(j["bars"]).drop_duplicates("time",keep="last").set_index("time").sort_index()
 markets[k]=j.get("market");coverage.append({"ticker":k,"bars":len(b),"first":b.index[0],"last":b.index[-1]})
 for x in series:series[x][k]=pd.to_numeric(b[x],errors="coerce").reindex(dates)
C,O,H,L,V=[pd.DataFrame(series[x],index=dates).where(lambda x:x>0) for x in series]
# Do not silently adjust corporate actions; flag >22% close discontinuities and report sensitivity.
jump=C.pct_change(fill_method=None).abs().gt(.22)
daily=C.pct_change(fill_method=None).mask(jump)
# Use official TWSE; OTC equal-weight peer proxy only if official series unavailable.
B=pd.DataFrame(index=dates)
B["twse"]=idx
for m in set(markets.values())-{"twse"}:
 B[m]=(1+daily[[k for k in C if markets[k]==m]].mean(axis=1)).cumprod()
def rel(a,b):
 x=C.shift(a)/C.shift(b)-1
 for m in B:
  cols=[k for k in C if markets[k]==m]
  x[cols]=(1+x[cols]).div(B[m].shift(a)/B[m].shift(b),axis=0)-1
 return x
def rank(x):return x.rank(axis=1,pct=True,method="average")
r5=C/C.shift(5)-1;r10=C/C.shift(10)-1;r20=C/C.shift(20)-1
short=(rank(rel(0,5))+rank(rel(5,10)))/2
mid=(rank(rel(10,20))+rank(rel(20,60)))/2
base=(short+mid)/2
eff=(C-C.shift(20))/C.diff().abs().rolling(20,min_periods=18).sum().replace(0,np.nan)
ma=C.rolling(60,min_periods=55).mean()
stable=(rank(eff)+rank(ma/ma.shift(10)-1)+rank(C/C.rolling(20,min_periods=18).max()-1))/3
bias=C/C.rolling(20,min_periods=18).mean()-1
old=.25*r5+.35*r10+.4*r20
gate=r5.gt((idx/idx.shift(5)-1).clip(lower=0),axis=0)&r10.gt((idx/idx.shift(10)-1).clip(lower=0),axis=0)&r20.gt((idx/idx.shift(20)-1).clip(lower=0),axis=0)&(C/C.rolling(21,min_periods=19).max()>=.95)
vol=rank(V.rolling(5,min_periods=4).mean()/V.rolling(20,min_periods=18).mean())

# V3: compare additions to the SAME gated baseline, same eligible universe.
# Forward benchmark regime is an outcome diagnostic only, never used in selection.
locked=(H-L).abs().le(.00001)&(O/C.shift(1)-1).ge(.09)
models={}
elig={}
for w in (60,120,250):
 hi=rank(C/C.rolling(w,min_periods=int(w*.9)).max())
 ok=hi.notna()&stable.notna()&vol.notna()&old.notna()&C.shift(w-1).notna()&~jump.rolling(max(w,70),min_periods=1).max().gt(0)
 elig[w]=ok
 m={"M0":old,"W_equal":(r5+r10+r20)/3,"W_short":.5*r5+.3*r10+.2*r20,"W_medium":.2*r5+.3*r10+.5*r20,"W_long":.1*r5+.2*r10+.7*r20}
 # Rank transforms only within eligible gated population, not future returns.
 def gr(x):return rank(x.where(ok&gate))
 mom=gr(old); high=gr(hi); volume=gr(vol); trend=gr(stable)
 for a in (.1,.2,.3):
  n=int(a*100)
  m[f"H{n}"]=(1-a)*mom+a*high
  m[f"V{n}"]=(1-a)*mom+a*volume
  m[f"T{n}"]=(1-a)*mom+a*trend
 for a,b in ((.1,.1),(.2,.1),(.2,.2),(.3,.15)):
  m[f"HV{int(a*100)}_{int(b*100)}"]=(1-a-b)*mom+a*high+b*volume
 m["HVT_50_20_15_15"]=.5*mom+.2*high+.15*volume+.15*trend
 m["HVT_70_10_10_10"]=.7*mom+.1*high+.1*volume+.1*trend
 # Positive-volume confirmation weighted by price direction; avoids treating selloff volume as bullish.
 upvol=V.where(daily>0,0).rolling(10,min_periods=8).sum()
 dnvol=V.where(daily<0,0).rolling(10,min_periods=8).sum()
 uv=gr(upvol/(upvol+dnvol).replace(0,np.nan)).fillna(.5)
 m["UV15"]=.85*mom+.15*uv
 m["UV30"]=.7*mom+.3*uv
 m["H20_UV15"]=.65*mom+.2*high+.15*uv
 models[w]=m
# Precompute outcomes once per date/horizon; all strategies use identical data and cash policy.
rows=[]; paired=[]; audit=[]
for w,md in models.items():
 for i in range(max(w,70),len(dates)-5):
  date=dates[i]; ent=dates[i+1]
  universe=elig[w].loc[date]&gate.loc[date]
  count=int(universe.sum())
  if count<5:continue
  past=idx.iloc[i]/idx.iloc[i-20]-1
  regime="bull" if past>.05 else "bear" if past<-.05 else "range"
  ordered={name:s.loc[date].where(universe).dropna().sort_values(ascending=False,kind="stable").index.tolist() for name,s in md.items()}
  for h in (5,10,20,60):
   if i+h>=len(dates):continue
   end=dates[i+h]
   market_future=idx.iloc[i+h]/idx.iloc[i]-1
   bm=pd.Series({k:B[markets[k]].loc[end]/B[markets[k]].loc[date]-1 for k in C})
   quality=~jump.iloc[i+1:i+h+1].any()
   ex=(C.loc[end]/C.loc[date]-1-bm).where(quality)
   entry=O.loc[ent].notna()&~locked.loc[ent]
   trade=(C.loc[end]/O.loc[ent]-1).where(quality)
   # Same stock positions; do not select using future quality. Unknown outcomes are reported.
   actual=trade.where(entry,0)
   net=actual-entry.astype(float)*.00485
   path=C.iloc[i+1:i+h+1].div(O.loc[ent]).sub(1)
   path.loc[:,~entry]=0
   for n in (5,10,20,30):
    if count<n or any(len(z)<n for z in ordered.values()):continue
    day=[]
    for name,z in ordered.items():
     p=z[:n]; e=ex[p]; a=net[p]; known=a.notna()
     # Strict complete-outcome paired test; coverage bias disclosed separately.
     if e.notna().sum()!=n or known.sum()!=n:continue
     basket=path[p].mean(axis=1)
     wealth=np.r_[1.,1+basket.values]
     dd=np.nanmin(wealth/np.maximum.accumulate(wealth)-1)
     day.append((w,h,n,date,end,name,regime,market_future,e.mean(),(e>0).mean(),a.mean(),dd,int(entry[p].sum()),i%h))
    audit.append((w,h,n,date,len(day),len(md)))
    if len(day)!=len(md):continue
    rows.extend(day)
cols="window horizon top date end model regime market_return excess win net dd filled phase".split()
df=pd.DataFrame(rows,columns=cols)
if df.empty:raise RuntimeError("No complete paired observations")
out=pathlib.Path("strength_research_v3_output");out.mkdir(exist_ok=True)
df.to_csv(out/"paired_daily.csv",index=False)
pd.DataFrame(audit,columns=["window","horizon","top","date","models_complete","models_total"]).to_csv(out/"audit.csv",index=False)
keys=["window","horizon","top","date"]
baseline=df[df.model=="M0"][keys+["excess","net","dd"]].rename(columns={"excess":"base_ex","net":"base_net","dd":"base_dd"})
df=df.merge(baseline,on=keys,validate="many_to_one")
df["delta"]=df.excess-df.base_ex;df["delta_net"]=df.net-df.base_net;df["delta_dd"]=df.dd-df.base_dd
df["future_market"]=np.where(df.market_return<0,"down","up")
df["period"]=np.where(df.date<"2026-04-01","early",np.where(df.date<"2026-08-01","middle","recent"))
metrics=dict(signals=("date","count"),excess=("excess","mean"),delta=("delta","mean"),net=("net","mean"),delta_net=("delta_net","mean"),win=("win","mean"),dd=("dd","mean"),delta_dd=("delta_dd","mean"),market=("market_return","mean"))
def summarize(x,ks):return x.groupby(ks).agg(**metrics).reset_index()
g=["window","horizon","top","model"]
s=summarize(df,g);s.to_csv(out/"paired_summary.csv",index=False)
summarize(df,g+["regime"]).to_csv(out/"known_regime.csv",index=False)
summarize(df,g+["future_market"]).to_csv(out/"realized_market.csv",index=False)
summarize(df,g+["period"]).to_csv(out/"period.csv",index=False)
# Each phase separately uses non-overlapping holding periods; summarize robustness across phases.
ph=summarize(df,g+["phase"]);ph.to_csv(out/"nonoverlap_phases.csv",index=False)
rob=ph.groupby(g).agg(phases=("phase","count"),positive_phases=("delta",lambda x:(x>0).mean()),median_delta=("delta","median"),min_delta=("delta","min"),max_delta=("delta","max")).reset_index()
rob.to_csv(out/"phase_robustness.csv",index=False)
print("COVERAGE",len(ids),len(C.columns),df.groupby("window").date.agg(["min","max","nunique"]).to_string())
for h in (5,10,20):
 print("PAIRED TOP20",h,s[(s.top==20)&(s.horizon==h)].sort_values(["window","delta"],ascending=[True,False]).to_string(index=False))
print("REGIME 60 20",summarize(df[(df.top==20)&(df.window==60)&(df.horizon==20)],["regime","model"]).sort_values(["regime","delta"],ascending=[True,False]).to_string(index=False))
print("DOWN MARKET 60 20",summarize(df[(df.top==20)&(df.window==60)&(df.horizon==20)&(df.future_market=="down")],["model"]).sort_values("delta",ascending=False).to_string(index=False))
print("RECENT 60 10",summarize(df[(df.top==20)&(df.window==60)&(df.horizon==10)&(df.period=="recent")],["model"]).sort_values("delta",ascending=False).to_string(index=False))
print("PHASE ROBUSTNESS 60 20",rob[(rob.window==60)&(rob.horizon==20)&(rob.top==20)].sort_values("median_delta",ascending=False).to_string(index=False))
print("LIMITATIONS raw prices, current universe, OTC peer proxy; strict paired outcome exclusions, no independent holdout")
