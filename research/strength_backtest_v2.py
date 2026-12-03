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
models={}
elig={}
for w in (60,120,250):
 hi=rank(C/C.rolling(w,min_periods=int(w*.9)).max())
 ok=hi.notna()&base.notna()&stable.notna()&C.shift(w-1).notna()&~jump.rolling(max(w,70),min_periods=1).max().gt(0)
 elig[w]=ok
 models[w]={"M0":old.where(gate),"M0_no_gate":old,"M1":base}
 for a in (.2,.35,.5):
  models[w][f"M2_H{int(a*100)}"]=base*(1-a)+hi*a
 for a in (.15,.30):
  for b in (.10,.20):
   models[w][f"M3_H{int(a*100)}_T{int(b*100)}"]=base*(1-a-b)+hi*a+stable*b
 models[w]["M6_proxy"]=.4*base+.25*hi+.2*stable+.15*vol
 models[w]["M2_bias_rank"]=.65*base+.35*hi-.15*rank(bias)
 for cut in (.15,.25,.35):
  models[w][f"M2_cap{int(cut*100)}"]=(.65*base+.35*hi).where(bias<=cut)
  models[w][f"M3_cap{int(cut*100)}"]=(.5*base+.3*hi+.2*stable).where(bias<=cut)
# Forward returns: signal close to exit close for predictive IC; next open to exit for trade P&L.
# Benchmark next-session opening is unavailable; compare close-to-close signal and exit separately, not mismatched trade return.
# Next-day locked upper-limit proxy: one-price bar and >=9% above prior close. No replacement; cash remains idle.
locked=(H-L).abs().le(.00001)&(O/C.shift(1)-1).ge(.09)
results=[]; ics=[]; audits=[]
for w,md in models.items():
 for h in (5,10,20,60):
  for i in range(max(w,70),len(dates)-h):
   date,ent,end=dates[i],dates[i+1],dates[i+h]
   ok=elig[w].loc[date]
   if ok.sum()<30:continue
   bm=pd.Series({k:B[markets[k]].loc[end]/B[markets[k]].loc[date]-1 for k in C})
   quality=~jump.iloc[i+1:i+h+1].any()
   f=(C.loc[end]/C.loc[date]-1).where(quality)
   ex=f-bm
   tradable=O.loc[ent].notna()&~locked.loc[ent]
   trade=(C.loc[end]/O.loc[ent]-1).where(quality)
   regime="bull" if idx.iloc[i]/idx.iloc[i-20]-1>.05 else "bear" if idx.iloc[i]/idx.iloc[i-20]-1<-.05 else "range"
   for name,s in md.items():
    scores=s.loc[date].where(ok).dropna().sort_values(ascending=False)
    if len(scores)<5:continue
    xx=pd.concat([scores,ex],axis=1).dropna()
    if len(xx)>5:ics.append((w,h,date,name,xx.iloc[:,0].rank().corr(xx.iloc[:,1].rank()),len(xx)))
    for n in (5,10,20,30):
     if len(scores)<n:continue
     picks=scores.head(n).index
     pred=ex.reindex(picks)
     actual=trade.reindex(picks).where(tradable.reindex(picks),0)
     # Unavailable entry (including locked) cash, but unknown exit for executed trades stays missing.
     executed=tradable.reindex(picks)
     actual=actual.where(~executed|quality.reindex(picks))
     known=actual.notna()
     if pred.notna().sum()<n*.8 or known.sum()<n*.8:continue
     path=C.iloc[i+1:i+h+1][picks].div(O.loc[ent,picks]).sub(1)
     path.loc[:,~executed]=0
     path=path.loc[:,known]
     basket=path.mean(axis=1)
     wealth=np.r_[1.,1+basket.values]; dd=np.nanmin(wealth/np.maximum.accumulate(wealth)-1)
     net=(actual-executed.astype(float)*.00485).mean()
     results.append((w,h,n,date,end,name,regime,pred.mean(),(pred.dropna()>0).mean(),actual.mean(),net,dd,int(executed.sum()),int(pred.isna().sum()),int(known.sum()),len(scores)))
   audits.append((w,h,date,int(ok.sum())))
df=pd.DataFrame(results,columns="window horizon top date end model regime excess win trade net dd executed missing known eligible".split())
ic=pd.DataFrame(ics,columns="window horizon date model ic count".split())
if df.empty:raise RuntimeError("No data")
out=pathlib.Path("strength_research_v2_output");out.mkdir(exist_ok=True)
pd.DataFrame(coverage).to_csv(out/"coverage.csv",index=False)
pd.DataFrame(audits,columns=["window","horizon","date","eligible"]).to_csv(out/"eligibility.csv",index=False)
df.to_csv(out/"daily.csv",index=False);ic.to_csv(out/"ic.csv",index=False)
# Fixed chronological cutoff; V1 already viewed November, so this is retrospective comparison, not untouched holdout.
df["split"]=np.where(df.end<"2026-04-01","development",np.where((df.date>="2026-04-01")&(df.end<"2026-08-01"),"validation",np.where(df.date>="2026-08-01","retrospective_test","purged")))
metrics=dict(signals=("date","count"),excess=("excess","mean"),win=("win","mean"),trade=("trade","mean"),net=("net","mean"),dd=("dd","mean"),worst=("dd","min"),fill=("executed","mean"),missing=("missing","sum"))
def summary(x,keys):return x.groupby(keys).agg(**metrics).reset_index()
summary(df,["window","horizon","top","model"]).to_csv(out/"all.csv",index=False)
summary(df[df.split!="purged"],["window","horizon","top","model","split"]).to_csv(out/"split.csv",index=False)
summary(df,["window","horizon","top","model","regime"]).to_csv(out/"regime.csv",index=False)
# Compare only identical dates and horizon/top within each window for baseline with gate vs ungated.
common=df.merge(df[df.model=="M0_no_gate"][["window","horizon","top","date"]].drop_duplicates(),on=["window","horizon","top","date"])
s=summary(common,["window","horizon","top","model"])
s.to_csv(out/"common_ungated.csv",index=False)
print("COVERAGE",len(ids),len(C.columns),df.groupby("window").date.agg(["min","max","nunique"]).to_string())
print("TOP20 10D",s[(s.top==20)&(s.horizon==10)].sort_values(["window","excess"],ascending=[True,False]).to_string(index=False))
print("TOP20 20D",s[(s.top==20)&(s.horizon==20)].sort_values(["window","excess"],ascending=[True,False]).to_string(index=False))
print("TEST TOP20 10D",summary(df[(df.top==20)&(df.horizon==10)&(df.split=="retrospective_test")],["window","model"]).sort_values(["window","excess"],ascending=[True,False]).to_string(index=False))
print("IC",ic.groupby(["window","horizon","model"]).ic.mean().to_string())
