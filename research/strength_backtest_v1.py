"""Research only: historical cross-sectional strength, no production changes."""
import json, pathlib, numpy as np, pandas as pd
from scipy.stats import spearmanr
P=pathlib.Path("data")
def read(p): return json.loads(p.read_text())
heat=read(P/"heatmap.json")
groups={}; names={}
for g in heat["sectors"]:
 for s in g["stocks"]:
  k=str(s["ticker"]); groups.setdefault(k,[]).append(g["name"]); names[k]=s["name"]
market=read(P/"market_monitor.json")
idx=pd.Series({r["date"]:r["index"] for r in market["raw"] if r.get("index")}).sort_index()
dates=idx.index
C=pd.DataFrame(index=dates); O=C.copy(); V=C.copy(); mk={}; missing=[]; coverage=[]
for k in groups:
 p=P/"daily_k"/(k+".json")
 if not p.exists(): missing.append(k); continue
 j=read(p); b=pd.DataFrame(j["bars"]).drop_duplicates("time",keep="last").set_index("time").sort_index()
 C[k]=pd.to_numeric(b["close"],errors="coerce"); O[k]=pd.to_numeric(b["open"],errors="coerce"); V[k]=pd.to_numeric(b["volume"],errors="coerce"); mk[k]=j.get("market")
 coverage.append(dict(ticker=k,bars=len(b),first=str(b.index[0]),last=str(b.index[-1]),market=mk[k],price_basis=j.get("price_basis")))
# No fill across missing sessions. Flag discontinuities, including corporate actions; raw-price study only.
C=C.where(C>0); O=O.where(O>0)
jump=C.div(C.shift()).sub(1).abs().gt(.22)
bad=jump.rolling(251,min_periods=1).max().gt(0)
# Cross-sectional benchmark by market for OTC until historical official OTC series is identified.
# Equal-weight market peer return is explicitly a proxy, not OTC index.
ret=C.pct_change(fill_method=None)
peer={}
for m in set(mk.values()):
 peer[m]=ret[[k for k in C if mk[k]==m]].mean(axis=1)
peer=pd.DataFrame(peer)
peer=peer.fillna(0).add(1).cumprod()
peer["twse"]=idx
def rel(a,b):
 raw=C.shift(a).div(C.shift(b)).sub(1)
 for k in raw:
  m=mk[k]
  if m in peer:
   raw[k]=(1+raw[k])/(peer[m].shift(a)/peer[m].shift(b))-1
 return raw
def rank(x):return x.rank(axis=1,pct=True,method="average")
r5=C/C.shift(5)-1;r10=C/C.shift(10)-1;r20=C/C.shift(20)-1
short=(rank(rel(0,5))+rank(rel(5,10)))/2
mid=(rank(rel(10,20))+rank(rel(20,60)))/2
base=(short+mid)/2
high=sum(rank(C/C.rolling(n,min_periods=n).max()) for n in [60,120,250])/3
eff=(C-C.shift(20))/C.diff().abs().rolling(20).sum().replace(0,np.nan)
ma=C.rolling(60).mean(); stable=(rank(eff)+rank(ma/ma.shift(10)-1)+rank(C/C.rolling(20).max()-1))/3
sector=pd.DataFrame(index=dates,columns=C.columns,dtype=float)
for k,gs in groups.items():
 if k not in C:continue
 a=[]
 for g in gs:
  others=[x for x in C if x!=k and g in groups[x]]
  if others:a.append(r20[k]-r20[others].mean(axis=1))
 if a:sector[k]=pd.concat(a,axis=1).mean(axis=1)
sector=rank(sector).fillna(.5)
vol=rank(V.rolling(5).mean()/V.rolling(20).mean().replace(0,np.nan)).fillna(.5)
old=.25*r5+.35*r10+.4*r20
oldgate=(r5.gt((idx/idx.shift(5)-1).clip(lower=0),axis=0)&r10.gt((idx/idx.shift(10)-1).clip(lower=0),axis=0)&r20.gt((idx/idx.shift(20)-1).clip(lower=0),axis=0)&(C/C.rolling(21).max()>=.95))
models={"M0":old.where(oldgate),"M0_no_gate":old,"M1":base,"M2":.65*base+.35*high,"M3":.25*short+.25*mid+.30*high+.20*stable,"M4":.55*base+.30*high+.15*sector,"M5":.45*base+.25*high+.15*stable+.15*sector,"M6":.40*base+.25*high+.15*stable+.10*sector+.10*vol}
# All models share eligible securities; selection uses information available at signal time.
eligible=high.notna() & stable.notna() & base.notna() & ~bad
rows=[]; ic=[]; quint=[]; prev={}
for h in (5,10,20,60):
 for i in range(250,len(dates)-h):
  date=dates[i]; ent=dates[i+1]; end=dates[i+h]
  # Buy next open; avoid one-price limit-up proxies (cannot guarantee execution).
  f=C.loc[end]/O.loc[ent]-1
  bm={}
  for k in C:
   m=mk[k]; bm[k]=peer[m].loc[end]/peer[m].loc[ent]-1 if m in peer else np.nan
  excess=f-pd.Series(bm)
  ok=eligible.loc[date]&f.notna()&excess.notna()
  # Flag future large discontinuities only for outcome quality, not selection.
  outcome_bad=jump.iloc[i+1:i+h+1].any()
  excess=excess.where(~outcome_bad); f=f.where(~outcome_bad)
  if ok.sum()<30:continue
  # Market regime known at signal date.
  regime="bull" if idx.iloc[i]/idx.iloc[i-20]-1>.05 else "bear" if idx.iloc[i]/idx.iloc[i-20]-1<-.05 else "range"
  for name,s in models.items():
   scores=s.loc[date].where(eligible.loc[date]).dropna().sort_values(ascending=False)
   if len(scores)<5:continue
   valid=scores.index.intersection(excess.dropna().index)
   if len(valid)>5:
    rho=spearmanr(scores.loc[valid],excess.loc[valid]).statistic
    if np.isfinite(rho):ic.append(dict(model=name,h=h,date=date,ic=rho))
    q=pd.qcut(scores.loc[valid].rank(method="first"),5,labels=False,duplicates="drop")
    for k,z in excess.loc[valid].groupby(q):quint.append(dict(model=name,h=h,date=date,q=int(k),excess=z.mean()))
   for n in (5,10,20,30):
    if len(scores)<n:continue
    picks=scores.head(n).index
    rr=f.reindex(picks); ex=excess.reindex(picks)
    # Do not replace missing forward observations with better-ranked stocks.
    if ex.notna().sum()<n*.8:continue
    path=C.iloc[i+1:i+h+1][picks].div(O.loc[ent,picks]).sub(1)
    path=path.loc[:,ex.dropna().index]
    basket=path.mean(axis=1)
    wealth=pd.concat([pd.Series([1.]),(1+basket).reset_index(drop=True)],ignore_index=True)
    dd=(wealth/wealth.cummax()-1).min()
    key=(name,h,n); last=prev.get(key); turn=1-len(set(picks)&set(last))/n if last is not None else np.nan;prev[key]=list(picks)
    rows.append(dict(model=name,h=h,n=n,date=date,end=end,regime=regime,ret=rr.mean(),excess=ex.mean(),median=ex.median(),win=(ex.dropna()>0).mean(),dd=dd,mae=basket.min(),turn=turn,missing=n-ex.notna().sum(),net=rr.mean()-.00485))
df=pd.DataFrame(rows)
if df.empty:raise RuntimeError("no usable observations")
# Common signal-date intersection with baseline for fair comparison; also retain full coverage.
keys=["h","n","date"]
basekeys=df[df.model=="M0"][keys].drop_duplicates()
common=df.merge(basekeys,on=keys)
metrics=dict(signals=("date","count"),excess=("excess","mean"),median_excess=("excess","median"),win=("win","mean"),positive_basket=("excess",lambda x:(x>0).mean()),drawdown=("dd","mean"),worst_drawdown=("dd","min"),mae=("mae","mean"),turnover=("turn","mean"),net=("net","mean"))
def summarize(x,cols):return x.groupby(cols).agg(**metrics).reset_index()
out=pathlib.Path("strength_research_output");out.mkdir(exist_ok=True)
df.to_csv(out/"daily.csv",index=False)
pd.DataFrame(coverage).to_csv(out/"coverage.csv",index=False)
summarize(df,["model","h","n"]).to_csv(out/"all.csv",index=False)
summarize(common,["model","h","n"]).to_csv(out/"common.csv",index=False)
summarize(df,["model","h","n","regime"]).to_csv(out/"regime.csv",index=False)
pd.DataFrame(ic).to_csv(out/"rank_ic.csv",index=False);pd.DataFrame(quint).to_csv(out/"quintiles.csv",index=False)
# Holdout: fixed candidate models, chronological split with purging.
signal_dates=sorted(df.date.unique()); cut=signal_dates[int(len(signal_dates)*.5)]; cut2=signal_dates[int(len(signal_dates)*.75)]
df["split"]=np.where(df.end<cut,"development",np.where((df.date>=cut)&(df.end<cut2),"validation",np.where(df.date>=cut2,"holdout","purged")))
summarize(df[df.split!="purged"],["model","h","n","split"]).to_csv(out/"split.csv",index=False)
print("COVERAGE",json.dumps(dict(universe=len(groups),read=len(C.columns),missing=missing,first=signal_dates[0],last=signal_dates[-1],split=[cut,cut2],raw_price=True,otc="equal-weight current-universe proxy"),ensure_ascii=False))
print("COMMON TOP20",summarize(common[common.n==20],["model","h"]).to_string(index=False))
print("HOLDOUT TOP20",summarize(df[(df.n==20)&(df.split=="holdout")],["model","h"]).to_string(index=False))
print("IC",pd.DataFrame(ic).groupby(["model","h"]).ic.mean().to_string())
