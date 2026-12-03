"""V6 controlled high-distance sweep, fixed V30, research only."""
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

# Continuous portfolio: retain shares of continuing members, sell departures at next open,
# allocate available cash to new members. No fees/tax, no borrowing.
u=ok&p5&p10&p20&(near>=.90)
score=.7*rank(old.where(u))+.3*rank(vol.where(u))
orders={d:score.loc[d].dropna().sort_values(ascending=False,kind="stable").index.tolist() for d in dates}


from itertools import product
out=pathlib.Path("strength_opt_output");out.mkdir(exist_ok=True)
# Precompute price/limit arrays for fast deterministic sweep.
ks=list(C.columns); ki={k:j for j,k in enumerate(ks)}
c,o,h,l=[x.to_numpy(dtype=float) for x in (C,O,H,L)]
prev=np.vstack([np.full((1,len(ks)),np.nan),c[:-1]])
upper=prev*1.1
tick=np.select([upper<10,upper<50,upper<100,upper<500,upper<1000],[.01,.05,.1,.5,1],default=5.)
lim=np.floor(upper/tick+1e-9)*tick
lock=np.abs(h-l)<1e-8
with np.errstate(divide="ignore",invalid="ignore"):
 buyok=np.isfinite(o)&~(o>=lim-1e-7)&~(lock&(o/prev-1>=.09))
 sellok=np.isfinite(o)&~(lock&(o/prev-1<=-.09))
ma={w:C.rolling(w,min_periods=w).mean().to_numpy() for w in (3,5,7,8,9,10,11,12,15,20)}
ranked=[[ki[k] for k in orders[d]] for d in dates]
bench=idx.to_numpy()
periods=[("2025","2025-01-02","2025-12-31"),("2026","2026-01-01","2026-12-02"),("all","2025-01-02","2026-12-02")]
def simulate(period,start,end,n=5,buffer=0,w=0,stop=0,trail=0,activate=0,add=0,recycle=0,freq=1,cap=1,phase=0):
 ix=[i for i,d in enumerate(dates) if start<=d<=end and i>0]
 cash=1.;hold={};marks={};cost={};peak={};entry={};pending=set();ban=set();navs=[];cs=[];hs=[];dur=[];buys=sells=adds=stops=trails=0;turn=0.;top=[];keep=set()
 for step,i in enumerate(ix):
  sig=i-1;order=ranked[sig]
  if step==0 or (step+phase)%freq==0:
   top=order[:n];keep=set(order[:n+buffer])
  desired=set(top);ban.intersection_update(set(order[:n]))
  for k in hold:
   if np.isfinite(o[i,k]):marks[k]=o[i,k]
   if np.isfinite(c[sig,k]):peak[k]=max(peak[k],c[sig,k])
   if stop and np.isfinite(c[sig,k]) and c[sig,k]<=cost[k]/hold[k]*(1-stop):
    pending.add(k)
   elif trail and np.isfinite(c[sig,k]) and peak[k]>=cost[k]/hold[k]*(1+activate) and c[sig,k]<=peak[k]*(1-trail):
    pending.add(k)
  equity=cash+sum(hold[k]*marks[k] for k in hold);proceeds=0.
  for k in sorted(hold):
   urgent=k in pending
   if not urgent:
    if k in keep:continue
    if w and (not np.isfinite(ma[w][sig,k]) or not np.isfinite(c[sig,k]) or c[sig,k]>=ma[w][sig,k]):continue
   if not sellok[i,k]:continue
   value=hold[k]*marks[k];proceeds+=value;cash+=value;turn+=value/equity;sells+=1
   if urgent:
    if stop and c[sig,k]<=cost[k]/hold[k]*(1-stop):stops+=1
    else:trails+=1
    pending.discard(k);ban.add(k)
   dur.append(i-entry[k])
   for obj in (hold,marks,cost,peak,entry):del obj[k]
  retained=sorted(hold)
  candidates=[k for k in top if k not in hold and k not in ban][:max(0,n-len(hold))]
  eligible=[k for k in candidates if buyok[i,k]]
  target=equity/n
  # Baseline allocates cash across executable names. Other models reserve blocked slots.
  denom=len(eligible) if not (buffer or w or add or recycle) else len(candidates)
  per=min(target,cash/denom) if denom else 0.
  for k in sorted(eligible):
   amt=min(per,cash,cap*equity)
   if amt<=1e-12:continue
   hold[k]=amt/o[i,k];cost[k]=amt;marks[k]=o[i,k];peak[k]=o[i,k];entry[k]=i
   cash-=amt;turn+=amt/equity;buys+=1
  if retained and candidates:
   surplus=max(0.,proceeds-target*len(candidates)) if len(eligible)==len(candidates) or recycle else 0.
   blocked=per*sum(1 for k in candidates if k not in eligible and np.isfinite(o[i,k]) and o[i,k]>=lim[i,k]-1e-7)
   budget=min(cash,add*surplus+recycle*blocked)
   addable=[k for k in retained if k not in pending and buyok[i,k]]
   if addable and budget>1e-12:
    share=budget/len(addable)
    for k in addable:
     amt=min(share,cash,max(0.,cap*equity-hold[k]*marks[k]))
     if amt<=1e-12:continue
     hold[k]+=amt/o[i,k];cost[k]+=amt;cash-=amt;turn+=amt/equity;adds+=1
  for k in hold:
   if np.isfinite(c[i,k]):marks[k]=c[i,k]
  nav=cash+sum(hold[k]*marks[k] for k in hold)
  assert len(hold)<=n and cash>=-1e-9 and nav>0
  navs.append(nav);cs.append(cash/nav);hs.append(len(hold))
 a=np.array(navs);r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1).min()
 return dict(period=period,n=n,buffer=buffer,ma=w,stop=stop,trail=trail,activate=activate,add=add,recycle=recycle,freq=freq,cap=cap,phase=phase,ret=(a[-1]-1)*100,bm=(bench[ix[-1]]/bench[ix[0]-1]-1)*100,dd=dd*100,sharpe=r.mean()/r.std()*np.sqrt(252) if r.std()>0 else 0,calmar=(a[-1]**(252/len(a))-1)/abs(dd) if dd<0 else 0,avg_hold=np.mean(dur) if dur else 0,max_hold=max(dur,default=0),cash=np.mean(cs)*100,holdings=np.mean(hs),buys=buys,sells=sells,adds=adds,stops=stops,trails=trails,turnover=turn)
defaults=(5,0,0,0,0,0,0,0,1,1,0)
cases=set()
def case(**kw):
 names="n buffer w stop trail activate add recycle freq cap phase".split()
 cases.add(tuple(kw.get(k,v) for k,v in zip(names,defaults)))
# Main effects and selected interactions, not an unrestricted brute force grid.
for n,b in product((3,5,8,10),(0,2,5,10,15)):
 case(n=n,buffer=b)
for w,sl in product((3,5,7,8,9,10,11,12,15,20),(0,.10,.15,.20)):
 case(w=w,stop=sl)
 case(w=w,stop=sl,add=1)
for b,sl,t in product((0,2,5,10,15),(0,.10,.15),(0,.10,.15,.20)):
 case(buffer=b,stop=sl,trail=t,activate=.10 if t else 0)
for w,t,a in product((0,7,10,12),( .10,.15,.20),(0,.10,.20)):
 case(w=w,stop=.15,trail=t,activate=a,add=1 if w else 0)
for w,sl,ad,rc in product((0,10),(0,.15),(0,.25,.5,.75,1),(0,.5,1)):
 case(w=w,stop=sl,add=ad,recycle=rc)
for n,w,cap in product((3,5,8,10),(0,10),(.25,.30,.40,1)):
 case(n=n,w=w,stop=.15 if w else 0,add=1 if w else 0,cap=cap)
for f in range(1,11):
 for phase in range(f):
  for n,w in ((5,0),(5,10),(3,0),(8,0),(10,0)):
   case(n=n,w=w,stop=.15 if w else 0,add=1 if w else 0,freq=f,phase=phase)
# Local sensitivity near the strongest prior model.
for sl in (.10,.12,.13,.15,.17,.20,.25):
 case(w=10,stop=sl,add=1)
print("CASES",len(cases),flush=True)
results=[]
for period,start,end in periods:
 for j,args in enumerate(sorted(cases)):
  results.append(simulate(period,start,end,*args))
  if j%100==0:print("PROGRESS",period,j,len(cases),flush=True)
df=pd.DataFrame(results);df.to_csv(out/"results.csv",index=False)
keys="n buffer ma stop trail activate add recycle freq cap phase".split()
wide=df.pivot(index=keys,columns="period",values=["ret","dd","calmar","avg_hold","buys"])
wide.columns=["_".join(x) for x in wide.columns];wide=wide.reset_index()
wide["min_year_excess"]=np.minimum(wide.ret_2025-25.73681,wide.ret_2026-42.427081)
wide.to_csv(out/"comparison.csv",index=False)
print("BASELINE",wide[(wide.n==5)&(wide.buffer==0)&(wide.ma==0)&(wide.stop==0)&(wide.trail==0)&(wide.add==0)&(wide.recycle==0)&(wide.freq==1)&(wide.cap==1)].to_string(index=False),flush=True)
print("TOP CALMAR",wide.sort_values("calmar_all",ascending=False).head(20).to_string(index=False),flush=True)
print("TOP RETURN",wide.sort_values("ret_all",ascending=False).head(20).to_string(index=False),flush=True)
print("TOP BOTH YEARS",wide.sort_values("min_year_excess",ascending=False).head(20).to_string(index=False),flush=True)
f=wide[(wide.freq>1)&(wide.buffer==0)&(wide.trail==0)&(wide.recycle==0)&(wide.cap==1)]
phase_stats=f.groupby(["n","ma","freq"]).agg(phases=("phase","size"),mean_return=("ret_all","mean"),worst_return=("ret_all","min"),mean_calmar=("calmar_all","mean"),worst_year_excess=("min_year_excess","min")).reset_index()
phase_stats.to_csv(out/"frequency_phase.csv",index=False)
print("FREQUENCY ROBUST",phase_stats.sort_values("mean_calmar",ascending=False).head(20).to_string(index=False),flush=True)
print("LIMITATIONS current universe raw prices no costs prior-close limit proxy; caps on incremental purchases not forced rebalance; selected grid, in-sample only",flush=True)
