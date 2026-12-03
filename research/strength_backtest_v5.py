"""V5 gate and ranking factorial study; isolated research."""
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


# V5: fixed candidate models, factorial gate test, variable-size baskets.
locked=(H-L).abs().le(.00001)&(O/C.shift(1)-1).ge(.09)
ok=C.rolling(21,min_periods=21).count().eq(21)&V.rolling(20,min_periods=18).count().ge(18)&old.notna()&vol.notna()&~jump.rolling(21,min_periods=1).max().gt(0)
b5=idx/idx.shift(5)-1;b10=idx/idx.shift(10)-1;b20=idx/idx.shift(20)-1
p5=r5.gt(b5.clip(lower=0),axis=0);p10=r10.gt(b10.clip(lower=0),axis=0);p20=r20.gt(b20.clip(lower=0),axis=0)
e5=r5.gt(b5,axis=0);e10=r10.gt(b10,axis=0);e20=r20.gt(b20,axis=0)
near=C/C.rolling(21,min_periods=21).max()
gates={"G0_original":gate,"G1_high10":p5&p10&p20&(near>=.90),"G2_relative":e5&e10&e20&(near>=.95),"G3_relative10":e5&e10&e20&(near>=.90),"G4_two_of_three":p5&((e10.astype(int)+e20.astype(int))>=1)&(near>=.90),"G5_rebound":p5&e10&(near>=.80),"G6_no_gate":old.notna()}
raw40=.40*r5+.35*r10+.25*r20
rawE=(r5+r10+r20)/3
rows=[];counts=[];audit=[]
for i in range(21,len(dates)):
 date=dates[i]
 if date<"2025-01-01":continue
 past=idx.iloc[i]/idx.iloc[i-20]-1
 regime="bull" if past>.05 else "bear" if past<-.05 else "range"
 picks={}
 for gn,gg in gates.items():
  u=ok.loc[date]&gg.loc[date];count=int(u.sum())
  counts.append((date,gn,regime,count))
  if not count:continue
  def gr(x):return x.loc[date].where(u).rank(pct=True,method="average")
  vm=gr(vol);om=gr(old);sm=gr(raw40)
  scores={"M0":old.loc[date].where(u),"V30":.7*om+.3*vm,"S40_V20":.8*sm+.2*vm,"S40_V30":.7*sm+.3*vm,"E_price":rawE.loc[date].where(u)}
  for mn,s in scores.items():picks[(gn,mn)]=s.dropna().sort_values(ascending=False,kind="stable").index.tolist()
 for h in (5,10,20,60):
  if i+h>=len(dates):continue
  ent,end=dates[i+1],dates[i+h]
  mf=idx.iloc[i+h]/idx.iloc[i]-1
  bm=pd.Series({k:B[markets[k]].loc[end]/B[markets[k]].loc[date]-1 for k in C})
  quality=~jump.iloc[i+1:i+h+1].any()
  ex=(C.loc[end]/C.loc[date]-1-bm).where(quality)
  entry=O.loc[ent].notna()&~locked.loc[ent]
  trade=(C.loc[end]/O.loc[ent]-1).where(quality)
  net=trade.where(entry,0)-entry.astype(float)*.00485
  path=C.iloc[i+1:i+h+1].div(O.loc[ent]).sub(1);path.loc[:,~entry]=0
  for n in (5,10,20,30):
   for (gn,mn),order in picks.items():
    p=order[:n];k=len(p)
    e=ex[p];a=net[p]
    # Do not replace positions with unavailable future outcomes; audit incomplete cases.
    if e.notna().sum()!=k or a.notna().sum()!=k:
     audit.append((date,h,n,gn,mn,k,int(e.notna().sum()),int(a.notna().sum())))
     continue
    basket=path[p].sum(axis=1,min_count=k)/k
    wealth=np.r_[1.,1+basket.values]; dd=np.nanmin(wealth/np.maximum.accumulate(wealth)-1)
    # Two views: invested basket performance and fixed target allocation with idle cash.
    rows.append((date,end,h,n,gn,mn,regime,mf,k,e.mean(),a.mean(),(e>0).mean(),dd,int(entry[p].sum()),a.sum()/n,i%h))
df=pd.DataFrame(rows,columns="date end horizon top gate model regime market count excess net win dd filled cash_net phase".split())
ct=pd.DataFrame(counts,columns=["date","gate","regime","count"])
out=pathlib.Path("strength_research_v5_output");out.mkdir(exist_ok=True)
df.to_csv(out/"daily.csv",index=False);ct.to_csv(out/"counts.csv",index=False)
pd.DataFrame(audit,columns=["date","horizon","top","gate","model","count","known_excess","known_net"]).to_csv(out/"missing_outcomes.csv",index=False)
df["year"]=df.date.str[:4];df["quarter"]=df.date.str[:4]+"Q"+((df.date.str[5:7].astype(int)-1)//3+1).astype(str)
df["future_market"]=np.where(df.market<0,"down","up")
keys=["horizon","top","gate","model"]
metrics=dict(signals=("date","count"),stocks=("count","mean"),excess=("excess","mean"),net=("net","mean"),cash_net=("cash_net","mean"),win=("win","mean"),dd=("dd","mean"))
def summ(x,k):return x.groupby(k).agg(**metrics).reset_index()
y=df[df.year=="2026"];y25=df[df.year=="2025"]
summ(y,keys).to_csv(out/"2026_all.csv",index=False)
summ(y25,keys).to_csv(out/"2025_reference.csv",index=False)
summ(y,keys+["quarter"]).to_csv(out/"2026_quarters.csv",index=False)
summ(y,keys+["regime"]).to_csv(out/"2026_regime.csv",index=False)
summ(y,keys+["future_market"]).to_csv(out/"2026_realized_market.csv",index=False)
# Pairwise vs original gate+M0, retaining variable-size baskets, without requiring all variants complete.
base=y[(y.gate=="G0_original")&(y.model=="M0")][["date","horizon","top","excess","net","cash_net","dd"]].rename(columns={x:"base_"+x for x in ["excess","net","cash_net","dd"]})
p=y.merge(base,on=["date","horizon","top"],validate="many_to_one")
for x in ["excess","net","cash_net","dd"]:p["delta_"+x]=p[x]-p["base_"+x]
# use distinct names to retain both absolute and improvement metrics
pm=dict(metrics,**{"delta_"+x:("delta_"+x,"mean") for x in ["excess","net","cash_net","dd"]})
def ps(x,k):return x.groupby(k).agg(**pm).reset_index()
ps(p,keys).to_csv(out/"2026_paired.csv",index=False)
ps(p,keys+["quarter"]).to_csv(out/"2026_paired_quarters.csv",index=False)
ps(p,keys+["future_market"]).to_csv(out/"2026_paired_market.csv",index=False)
ph=ps(p,keys+["phase"]);ph.to_csv(out/"nonoverlap.csv",index=False)
# Coverage independent of future returns.
cy=ct[ct.date.str.startswith("2026")].copy()
cov=cy.groupby("gate").agg(days=("date","count"),mean=("count","mean"),median=("count","median"),zero=("count",lambda x:(x==0).sum()),under20=("count",lambda x:(x<20).sum()),under10=("count",lambda x:(x<10).sum())).reset_index()
cov.to_csv(out/"2026_coverage.csv",index=False)
cy[cy.date>="2026-10-01"].groupby("gate").agg(days=("date","count"),mean=("count","mean"),under20=("count",lambda x:(x<20).sum()),zero=("count",lambda x:(x==0).sum())).to_csv(out/"Q4_coverage.csv")
print("DATA",len(ids),len(C.columns),dates[-1])
print("COVERAGE",cov.to_string(index=False))
print("LATEST",cy[cy.date==cy.date.max()].to_string(index=False))
for h in (5,10,20,60):
 print("2026 TOP20",h,ps(p[(p.top==20)&(p.horizon==h)],["gate","model"]).sort_values("delta_excess",ascending=False).to_string(index=False))
print("DOWN20",ps(p[(p.top==20)&(p.horizon==20)&(p.future_market=="down")],["gate","model"]).sort_values("delta_excess",ascending=False).to_string(index=False))
print("Q4",ps(p[(p.top==20)&(p.horizon==10)&(p.quarter=="2026Q4")],["gate","model"]).sort_values("delta_excess",ascending=False).to_string(index=False))
print("LIMITATIONS raw close, fixed current universe, OTC peer proxy, incomplete outcome exclusions, retrospective 2026; idle cash net excludes zero-candidate days, report coverage separately")
