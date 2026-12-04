"""V6 controlled high-distance sweep, fixed V30, research only."""
import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path("data")
def read(p):return json.loads(p.read_text())
heat=read(P/"heatmap.json")
ids=sorted({str(s["ticker"]) for g in heat["sectors"] for s in g["stocks"]})
idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()
dates=idx.index
import os,sys
mode=os.environ.get("STRENGTH_POOL","legacy")
if mode!="legacy":
 dates=dates[(dates>="2024-11-01")&(dates<="2026-12-02")]
 idx=idx.reindex(dates)
series={x:{} for x in ("close","open","high","low","volume")}
markets={};coverage=[]
if mode=="legacy":
 for k in ids:
  p=P/"daily_k"/(k+".json")
  if not p.exists():continue
  j=read(p);b=pd.DataFrame(j["bars"]).drop_duplicates("time",keep="last").set_index("time").sort_index()
  markets[k]=j.get("market");coverage.append({"ticker":k,"bars":len(b),"first":b.index[0],"last":b.index[-1]})
  for x in series:series[x][k]=pd.to_numeric(b[x],errors="coerce").reindex(dates)
else:
 records=[]
 for d in dates:
  for market in ("twse","tpex"):
   p=pathlib.Path("research_market_cache")/(d+"_"+market+".json")
   j=read(p)
   if j["date"]!=d or j["market"]!=market:raise RuntimeError("cache identity mismatch")
   for k,v in j["stocks"].items():
    if mode=="official_heat" and k not in ids:continue
    records.append((d,k,market,*[v[x] for x in series]))
 df0=pd.DataFrame(records,columns=["date","ticker","market",*series])
 print("MARKET COVERAGE",mode,"unique",df0.ticker.nunique(),"markets",df0.groupby("market").ticker.nunique().to_dict(),"rows",len(df0),flush=True)
 print("DAILY COVERAGE",df0.groupby(["date","market"]).size().groupby("market").agg(["min","median","max"]).to_string(),flush=True)
 if df0.duplicated(["date","ticker"]).any():raise RuntimeError("duplicate same-day market identity")
 for k,g in df0.groupby("ticker",sort=True):
  g=g.set_index("date").sort_index();markets[k]=g.market.iloc[-1]
  for x in series:series[x][k]=g[x].reindex(dates)
 del df0,records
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

# Continuous portfolio: retain shares of continuing members, sell departures at next open,
# allocate available cash to new members. No fees/tax, no borrowing.
u=ok&p5&p10&p20&(near>=.90)
score=.7*rank(old.where(u))+.3*rank(vol.where(u))
orders={d:score.loc[d].dropna().sort_values(ascending=False,kind="stable").index.tolist() for d in dates}


out=pathlib.Path("selection_cost_output")/mode;out.mkdir(parents=True,exist_ok=True)
from decimal import Decimal, ROUND_FLOOR
# use exact original prices and rank engine, vectorize lookup only
cs,os,hs,ls=[x.to_numpy() for x in (C,O,H,L)]
ks=list(C.columns);ki={k:j for j,k in enumerate(ks)}
scores=score.to_numpy();eligible=u.to_numpy()
ma5=C.rolling(5).mean().to_numpy();ma10=C.rolling(10).mean().to_numpy()
rr=[x.to_numpy() for x in (r5,r10,r20)]; pp=[x.to_numpy() for x in (p5,p10,p20)]
ng=near.to_numpy();rawjump=jump.to_numpy();valid=ok.to_numpy()
vr=(V.rolling(5,min_periods=4).mean()/V.rolling(20,min_periods=18).mean()).to_numpy()
ordr=[list(map(ki.get,orders[d])) for d in dates]
ranks=np.full(cs.shape,9999,dtype=int)
for i,oo in enumerate(ordr):
 for rankpos,k in enumerate(oo,1):ranks[i,k]=rankpos
buyok=np.isfinite(os);sellok=buyok.copy()
for i in range(1,len(dates)):
 for k in range(len(ks)):
  prev=cs[i-1,k];op=os[i,k]
  if not np.isfinite(prev) or not np.isfinite(op):continue
  upper=Decimal(str(prev))*Decimal("1.1")
  tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
  limit=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
  if op>=limit-1e-7:buyok[i,k]=False
  if np.isfinite(hs[i,k]) and np.isfinite(ls[i,k]) and abs(hs[i,k]-ls[i,k])<1e-8:
   if op/prev-1>=.09:buyok[i,k]=False
   if op/prev-1<=-.09:sellok[i,k]=False

periods=[("2025-01-02","2025-12-31"),("2026-01-01","2026-12-02"),("2025-01-02","2026-12-02")]
variants={}
def add(name,sc,n=5,buffer=0,keep=0,maexit=0,stop=0,highkeep=0):
 oo=[list(map(ki.get,sc.loc[d].dropna().sort_values(ascending=False,kind="stable").index)) for d in dates]
 rk=np.full(cs.shape,9999,dtype=int)
 for i,o in enumerate(oo):
  for j,k in enumerate(o,1):rk[i,k]=j
 variants[name]=(oo,rk,n,buffer,keep,maexit,stop,highkeep)
# Distinguish pure 5-day ranking from yesterday's composite ranking.
for name,sc in [("pure5",r5.where(ok)),("composite",score)]:
 for n in (5,10,20):
  for keep in (0,.20,.25,.30,.35,.40):
   add(f"{name}_n{n}_keep{keep}",sc,n=n,keep=keep)
 for buffer in (2,5,10):
  add(f"{name}_buffer{buffer}",sc,buffer=buffer)
  add(f"{name}_buffer{buffer}_keep30",sc,buffer=buffer,keep=.30)
 for maexit in (5,10):
  add(f"{name}_ma{maexit}",sc,maexit=maexit)
 for stop in (.10,.15):
  add(f"{name}_keep30_stop{stop}",sc,keep=.30,stop=stop)
 for highkeep in (.85,.90,.95):
  add(f"{name}_high{highkeep}",sc,highkeep=highkeep)
for w in (0,.15,.30,.50):
 for high in (.85,.90,.95):
  uu=ok&p5&p10&p20&(near>=high)
  sc=(1-w)*rank(old.where(uu))+w*rank(vol.where(uu))
  add(f"composite_volume{w}_entryhigh{high}",sc,keep=.30)
for w in (.25,.5,.75):
 sc=(w*rank(r5)+(1-w)*rank(r10)).where(ok)
 add(f"pure5_10_weight{w}",sc,keep=.30)
results=[];dailyrows=[]
def run(start,end,policy,style,discount):
 global ordr,ranks
 ordr,ranks,n,buffer,keep,maexit,stop,highkeep=variants[policy]
 rate=.001425*discount;tax=.003 if discount else 0.;slip=0.;minimum=20/20000000 if discount else 0.;costs=0.
 def fee(g):return max(minimum,g*rate) if g>0 else 0.
 def sell(g):
  actual=g*(1-slip);return actual-fee(actual)-actual*tax
 def buy(g):
  actual=g*(1+slip);return actual+fee(actual)
 cash=1.;hold={};marks={};entries={};entryprice={};navs=[];dur=[];buys=sells=trims=adds=blocked=0;turn=0.;prev=1.;expos=[];targets=[]
 for i,d in enumerate(dates):
  if i==0 or not start<=d<=end:continue
  sig=i-1;order=ordr[sig];top=order[:n];topset=set(top)
  e=1.
  for k in hold:
   if np.isfinite(os[i,k]):marks[k]=os[i,k]
  def stopped(k):
   return stop>0 and np.isfinite(cs[sig,k]) and cs[sig,k]<entryprice[k]*(1-stop)
  def stay(k):
   if stopped(k):return False
   if k in topset:return True
   if not valid[sig,k]:return False
   if buffer>0 and ranks[sig,k]<=n+buffer:return True
   if keep>0 and rr[0][sig,k]>=keep:return True
   if maexit==5 and cs[sig,k]>=ma5[sig,k]:return True
   if maexit==10 and cs[sig,k]>=ma10[sig,k]:return True
   if highkeep>0 and ng[sig,k]>=highkeep:return True
   return False
  retained=sorted((k for k in hold if stay(k)),key=lambda k:(ranks[sig,k],ks[k]))[:n]
  desired=set((retained+[k for k in order if k not in retained and not (k in hold and stopped(k))])[:n])
  equity=cash+sum(q*marks[k] for k,q in hold.items())
  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):
   if not sellok[i,k]:blocked+=1;continue
   amt=hold.pop(k)*marks.pop(k);net=sell(amt);cash+=net;costs+=amt-net;turn+=amt/equity;sells+=1;dur.append(i-entries.pop(k));entryprice.pop(k)
  invested=sum(q*marks[k] for k,q in hold.items())
  # Risk reduction always overrides momentum continuation. Trim pro rata only if
  # commanded exposure fell; cap style additionally enforces cap daily.
  if invested>equity*e+1e-12 and (e<prev-1e-12 or style=="cap"):
   scale=equity*e/invested
   for k in sorted(hold,key=lambda k:ks[k]):
    if not sellok[i,k]:blocked+=1;continue
    amt=hold[k]*(1-scale)*marks[k];hold[k]*=scale;net=sell(amt);cash+=net;costs+=amt-net;turn+=amt/equity;trims+=1
  invested=sum(q*marks[k] for k,q in hold.items());target=equity*e/n
  requests={}
  for k in sorted(desired,key=lambda k:ks[k]):
   if not buyok[i,k]:continue
   if k not in hold:requests[k]=target
   elif style=="resize" and e>prev+1e-12:requests[k]=max(0,target-hold[k]*marks[k])
  budget=max(0,min(cash,equity*e-invested))
  scale=min(1,budget/sum(requests.values())) if sum(requests.values())>0 else 0.
  if discount and scale>0:
   lo,hi=0.,scale
   for _ in range(35):
    mid=(lo+hi)/2
    if sum(buy(v*mid) for v in requests.values())<=budget:lo=mid
    else:hi=mid
   scale=lo
  for k,amt in requests.items():
   spent=amt*scale
   if spent<=1e-12:continue
   if k in hold:adds+=1
   else:buys+=1;entries[k]=i;entryprice[k]=os[i,k]
   op=os[i,k];hold[k]=hold.get(k,0)+spent/op;marks[k]=op;total=buy(spent);cash-=total;costs+=total-spent;turn+=spent/equity
  for k in hold:
   if np.isfinite(cs[i,k]):marks[k]=cs[i,k]
  nav=cash+sum(q*marks[k] for k,q in hold.items());navs.append(nav);expos.append(1-cash/nav);targets.append(e)
  if cash<-1e-9 or nav<=0:raise RuntimeError("invalid nav")
  if discount==.28:dailyrows.append((start+"_"+end,policy,style,discount,d,nav,e,1-cash/nav,len(hold)))
  prev=e
 a=np.array(navs);r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1)
 results.append(dict(discount=discount,costs=costs*20000000,period=start+"_"+end,policy=policy,style=style,ret=(a[-1]-1)*100,dd=dd*100,sharpe=r.mean()/r.std()*np.sqrt(252),calmar=(a[-1]**(252/len(a))-1)/abs(dd),buys=buys,sells=sells,trims=trims,adds=adds,blocked=blocked,turnover=turn,exposure=np.mean(expos)*100,target=np.mean(targets)*100,hold=np.mean(dur)))

for start,end in periods:
 for policy in variants:
  run(start,end,policy,"resize",.28)
 # Benchmark close-to-close from previous session to final close.
 ii=idx.loc[start:end].dropna(); first=idx.index.get_loc(ii.index[0]); a=ii.to_numpy()/idx.iloc[first-1]
 dd=np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1)
 results.append(dict(period=start+"_"+end,policy="TAIEX",style="benchmark",discount=.28,ret=(a[-1]-1)*100,dd=dd*100))
 print("COMPLETED",start,end,flush=True)
s=pd.DataFrame(results);s.to_csv(out/"summary.csv",index=False)
pd.DataFrame(dailyrows,columns=["period","policy","style","discount","date","nav","target","actual","holdings"]).to_csv(out/"daily.csv",index=False)
w=s.pivot(index="policy",columns="period",values=["ret","dd","sharpe","exposure","turnover","costs","hold","buys","sells"])
w.columns=[a+"_"+("25" if z.endswith("2025-12-31") else "26" if z.startswith("2026") else "all") for a,z in w.columns]
cols=["ret_25","ret_26","ret_all","dd_all","sharpe_all","exposure_all","turnover_all","costs_all","hold_all","buys_all","sells_all"]
print("RESULTS",mode,len(variants),w[cols].sort_values("ret_all",ascending=False).to_string(),flush=True)
print("LIMITATIONS current heatmap survivorship; raw unadjusted prices; fractional shares; limit-lock proxy; no liquidity caps; target 100%, actual cash possible; no production changes",flush=True)
