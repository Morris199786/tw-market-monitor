"""V6 controlled high-distance sweep, fixed V30, research only."""
import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path("data")
def read(p):return json.loads(p.read_text())
heat=read(P/"heatmap.json")
ids=sorted({str(s["ticker"]) for g in heat["sectors"] for s in g["stocks"]})
idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()
dates=idx.index
import os as environment,sys
mode="official_heat"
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

from collections import defaultdict
evs=read(pathlib.Path("evidence/event_evidence.json"))
manual={(x["date"],x["ticker"]):x for x in read(pathlib.Path("research/strength_foundation_manual_evidence.json"))}
def num(x,default=0.):
 try:
  z=float(str(x).replace(",",""));return z if np.isfinite(z) else default
 except:return default
def day(x):return x if isinstance(x,str) and len(x)==10 and x[4]=="-" and x[7]=="-" else None
def firstnum(r,fields):
 return next((v for n in fields if (v:=num(r.get(n),None)) is not None and v>0),None)
patches=[]
for x in read(pathlib.Path("evidence/missing_recheck.json")):
 k=x["ticker"];d=x["date"]
 if k not in C or d not in C.index:continue
 for quote in x["quotes"]:
  r=quote["raw"];vals=[num(r.get(f),None) for f in ("收盤價","開盤價","最高價","最低價","成交股數")]
  if any(v is None or v<=0 for v in vals):continue
  c,o,h,l,v=vals
  if not l<=min(c,o)<=max(c,o)<=h:continue
  if pd.isna(C.loc[d,k]):C.loc[d,k]=c;O.loc[d,k]=o;H.loc[d,k]=h;L.loc[d,k]=l;V.loc[d,k]=v;patches.append((d,k))
  break
rawC=C.copy()
events=defaultdict(list);uncertain=[];counts=defaultdict(int)
factor=pd.DataFrame(1.,index=C.index,columns=C.columns);limits={}
for row in evs:
 e=row["event"];r=e["raw"];k=e["ticker"];d=e["date"];key=(d,k)
 if k not in C or d not in C.index:continue
 m=manual.get(key,{})
 upper=firstnum(r,["漲停價格","漲停價"]);lower=firstnum(r,["跌停價格","跌停價"])
 if upper and lower:limits[key]=(upper,lower)
 prev=num(e["prev"],None)
 cash=stock=rights=0.;ratio=1.;cp=sp=None
 if "reduction" in e["source"] or "par" in e["source"]:
  ratio=num(m.get("ratio"),None);cash=num(m.get("cash_per_old_share"));cp=day(m.get("cash_pay"))
  if ratio is None or ratio<=0:raise RuntimeError(("unresolved restructure",key))
 else:
  c=sorted(row["secondary_candidates"],key=lambda z:z.get("AnnouncementDate",""),reverse=True)[0] if row["secondary_candidates"] else {}
  if c.get("CashExDividendTradingDate")==d:cash=num(c.get("CashEarningsDistribution"))+num(c.get("CashStatutorySurplus"));cp=day(c.get("CashDividendPaymentDate"))
  if c.get("StockExDividendTradingDate")==d:
   stock=(num(c.get("StockEarningsDistribution"))+num(c.get("StockStatutorySurplus")))/10.
   rights=num(c.get("CashIncreaseSubscriptionRate"))/100.
  if "每仟股無償配股" in r:stock=num(r["每仟股無償配股"])/1000.
  if "現金股利" in r:cash=num(r["現金股利"])
  if "按持股比例仟股認購" in r:rights=num(r["按持股比例仟股認購"])/1000.
  if m.get("kind")=="cash":cash=num(m["cash_per_old_share"]);cp=day(m.get("cash_pay"))
  if m.get("kind")=="stock":stock=num(m["ratio"])
  sp=day(m.get("stock_first_tradable"))
  if not c and not m:uncertain.append((d,k,"unmatched terms"))
 if cash and (not cp or cp<d):cp=None;uncertain.append((d,k,"cash payment date"))
 if stock and (not sp or sp<d):sp=None;uncertain.append((d,k,"stock tradable date"))
 if rights:counts["subscription_events"]+=1
 if cash:counts["cash_events"]+=1
 if stock:counts["stock_events"]+=1
 if ratio!=1:counts["restructure_events"]+=1
 if prev and prev>0:
  f=(prev-cash)/(prev*(ratio+stock))
  if f<=0 or not np.isfinite(f):raise RuntimeError(("invalid factor",key,f))
  factor.loc[d,k]*=f
 events[d].append(dict(k=k,cash=cash,stock=stock,ratio=ratio,cp=cp,sp=sp,rights=rights))
C=rawC/factor.cumprod()
print("FOUNDATION",len(evs),dict(counts),"patches",len(patches),"unresolved",len(uncertain),json.dumps(uncertain,ensure_ascii=False),flush=True)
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
cs,os,hs,ls=[x.to_numpy() for x in (rawC,O,H,L)]
scs=C.to_numpy(); adjmult=(C/rawC).to_numpy()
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
  if not np.isfinite(op):continue
  if (dates[i],ks[k]) in limits:
   up,down=limits[(dates[i],ks[k])]
   if op>=up-1e-7:buyok[i,k]=False
   if op<=down+1e-7 and np.isfinite(hs[i,k]) and np.isfinite(ls[i,k]) and abs(hs[i,k]-ls[i,k])<1e-8:sellok[i,k]=False
   continue
  if not np.isfinite(prev):continue
  upper=Decimal(str(prev))*Decimal("1.1")
  tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
  limit=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
  if op>=limit-1e-7:buyok[i,k]=False
  if np.isfinite(hs[i,k]) and np.isfinite(ls[i,k]) and abs(hs[i,k]-ls[i,k])<1e-8:
   if op/prev-1>=.09:buyok[i,k]=False
   if op/prev-1<=-.09:sellok[i,k]=False

periods=[("2025-01-02","2025-12-31"),("2026-01-01","2026-12-02"),("2025-01-02","2026-12-02")]
variants={};hybrid={};caps={};strict={}
name="J1"
uu=ok&p5&p10&p20&(near>=.875)
sc=.85*rank(old.where(uu))+.15*rank(vol.where(uu))
oo=[list(map(ki.get,sc.loc[d].dropna().sort_values(ascending=False,kind="stable").index)) for d in dates]
rk=np.full(cs.shape,9999,dtype=np.int16)
for i,o in enumerate(oo):
 for j,k in enumerate(o,1):rk[i,k]=j
variants[name]=(oo,rk,5,0,0,0,0,0)
hybrid[name]=(.775,"relative",.15,15)
mom={15:(C/C.shift(15)-1).to_numpy()}
relmom={15:(C/C.shift(15)-1).gt((idx/idx.shift(15)-1).clip(lower=0),axis=0).to_numpy()}
def run(start,end,policy,style,discount,profile,trim_mode):
 global ordr,ranks
 ordr,ranks,n,buffer,keep,maexit,stop,highkeep=variants[policy]
 rate=.001425*discount;tax=.003 if discount else 0.;slip=0.;minimum=20/20000000 if discount else 0.;costs=0.
 def fee(g):return max(minimum,g*rate) if g>0 else 0.
 def sell(g):
  actual=g*(1-slip);return actual-fee(actual)-actual*tax
 def buy(g):
  actual=g*(1+slip);return actual+fee(actual)
 cash=1.;hold={};marks={};entries={};entryprice={};claims=[];navs=[];dur=[];buys=sells=trims=adds=blocked=0;turn=0.;prev=1.;expos=[];targets=[]
 for i,d in enumerate(dates):
  if i==0 or not start<=d<=end:continue
  sig=i-1;order=ordr[sig];top=order[:n];topset=set(top)
  audit=False
  for ev in events.get(d,[]):
   k=ki[ev["k"]];q=hold.get(k,0.)
   if not q:continue
   if audit:
    held_events.append(dict(date=d,ticker=ks[k],qty=q*20000000,**ev))
    journal.append(dict(date=d,kind="entitlement",ticker=ks[k],ratio=ev["ratio"],cash=ev["cash"],stock=ev["stock"],cp=ev["cp"] or ("9999-12-31" if style=="deferred" else d),sp=ev["sp"] or ("9999-12-31" if style=="deferred" else d)))
   if ev["ratio"]!=1:hold[k]=q*ev["ratio"]
   if ev["cash"]:claims.append((ev["cp"] or ("9999-12-31" if style=="deferred" else d),k,"cash",q*ev["cash"]))
   if ev["stock"]:claims.append((ev["sp"] or ("9999-12-31" if style=="deferred" else d),k,"stock",q*ev["stock"]))
  remain=[]
  for due,k,kind,q in claims:
   if due>d:remain.append((due,k,kind,q));continue
   if audit:journal.append(dict(date=d,kind="settle_"+kind,ticker=ks[k],qty=q*20000000,due=due))
   if kind=="cash":cash+=q
   else:
    if k not in hold:
     hold[k]=0.;entries[k]=i;entryprice[k]=scs[sig,k] if np.isfinite(scs[sig,k]) else scs[i,k]
    hold[k]+=q
  claims=remain
  def claimval():
   return sum(q if kind=="cash" else q*marks[k] for _,k,kind,q in claims)
  e=profile[sig]
  for k in set(hold)|{k for _,k,kind,q in claims if kind=="stock"}:
   if np.isfinite(os[i,k]):marks[k]=os[i,k]
  def stopped(k):
   cut=hybrid[policy][2] if policy in hybrid else stop
   return cut>0 and np.isfinite(scs[sig,k]) and scs[sig,k]<entryprice[k]*(1-cut)
  def stay(k):
   if stopped(k):return False
   if policy in hybrid:
    floor,rule,cut,z=hybrid[policy]
    strength=relmom[z][sig,k] if rule=="relative" else mom[z][sig,k]>0
    keepok=valid[sig,k] and ng[sig,k]>=floor and strength
    if strict.get(policy,False):return bool(keepok)
    return k in topset or bool(keepok)
   if k in topset:return True
   if not valid[sig,k]:return False
   if buffer>0 and ranks[sig,k]<=n+buffer:return True
   if keep>0 and rr[0][sig,k]>=keep:return True
   if maexit==5 and scs[sig,k]>=ma5[sig,k]:return True
   if maexit==10 and scs[sig,k]>=ma10[sig,k]:return True
   if highkeep>0 and ng[sig,k]>=highkeep:return True
   return False
  retained=sorted((k for k in hold if stay(k)),key=lambda k:(ranks[sig,k],ks[k]))[:n]
  desired=set((retained+[k for k in order if k not in retained and not (k in hold and (stopped(k) or (strict.get(policy,False) and not stay(k))))])[:n])
  if audit:decisions.append(dict(date=d,signal=dates[sig],top=[ks[k] for k in top],desired=[ks[k] for k in sorted(desired)],retained=[ks[k] for k in retained]))
  equity=cash+sum(q*marks[k] for k,q in hold.items())+claimval()
  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):
   if not sellok[i,k]:blocked+=1;continue
   qty=hold[k]*20000000
   amt=hold[k]*marks[k];net=sell(amt)
   if cash+net<0:blocked+=1;continue
   hold.pop(k);cash+=net;costs+=amt-net;turn+=amt/equity;sells+=1;dur.append(i-entries.pop(k));entryprice.pop(k)
   if audit:journal.append(dict(date=d,kind="sell",ticker=ks[k],qty=qty,price=marks[k],gross=amt*20000000,fee=fee(amt)*20000000,tax=amt*tax*20000000,net=net*20000000))
  invested=sum(q*marks[k] for k,q in hold.items())
  # Risk reduction always overrides momentum continuation. Trim pro rata only if
  # commanded exposure fell; cap style additionally enforces cap daily.
  if invested>equity*e+1e-12 and e<prev-1e-12 and trim_mode not in ('new_only','freeze'):
   scale=equity*e/invested
   remaining=invested-equity*e
   ordered=sorted(hold,key=lambda k:(ranks[sig,k],-float(np.nan_to_num(rr[1][sig,k],nan=-999)),ks[k]),reverse=True) if trim_mode=="weak_first" else sorted(hold,key=lambda k:ks[k])
   for k in ordered:
    if not sellok[i,k]:blocked+=1;continue
    value=hold[k]*marks[k]
    amt=min(max(0,remaining),value*.95) if trim_mode=="weak_first" else value*(1-scale)
    if amt<=1e-12 or sell(amt)<=0:continue
    if amt>=value*(1-1e-12):
     hold.pop(k);dur.append(i-entries.pop(k));entryprice.pop(k);sells+=1
    else:
     hold[k]-=amt/marks[k];trims+=1
    remaining-=amt;net=sell(amt);cash+=net;costs+=amt-net;turn+=amt/equity
  cap=caps.get(policy)
  if cap:
   for k in sorted(hold,key=lambda k:ks[k]):
    excess=max(0.,hold[k]*marks[k]-equity*cap)
    if excess<=1e-12:continue
    if not sellok[i,k]:blocked+=1;continue
    hold[k]-=excess/marks[k];net=sell(excess);cash+=net;costs+=excess-net;turn+=excess/equity;trims+=1
  invested=sum(q*marks[k] for k,q in hold.items());target=equity*e/n
  requests={}
  for k in sorted(desired,key=lambda k:ks[k]):
   if not buyok[i,k]:continue
   if k not in hold:requests[k]=target
   elif e>prev+1e-12 and trim_mode!="freeze":requests[k]=max(0,target-hold[k]*marks[k])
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
   if spent<=1e-12 or buy(spent)>cash+1e-12:continue
   if k in hold:
    adds+=1
    oldq=hold[k];newq=spent/os[i,k]
    entryprice[k]=(entryprice[k]*oldq+os[i,k]*adjmult[i,k]*newq)/(oldq+newq)
   else:buys+=1;entries[k]=i;entryprice[k]=os[i,k]*adjmult[i,k]
   op=os[i,k];hold[k]=hold.get(k,0)+spent/op;marks[k]=op;total=buy(spent);cash-=total;costs+=total-spent;turn+=spent/equity
   if audit:journal.append(dict(date=d,kind="buy",ticker=ks[k],qty=spent/op*20000000,price=op,gross=spent*20000000,fee=fee(spent)*20000000,tax=0.,net=-total*20000000))
  for k in set(hold)|{k for _,k,kind,q in claims if kind=="stock"}:
   if np.isfinite(cs[i,k]):marks[k]=cs[i,k]
  nav=cash+sum(q*marks[k] for k,q in hold.items())+claimval();navs.append(nav);expos.append(1-cash/nav);targets.append(e)
  if audit:
   snapshots.append(dict(date=d,cash=cash*20000000,nav=nav*20000000,hold={ks[k]:q*20000000 for k,q in hold.items()},claims=[(due,ks[k],kind,q*20000000) for due,k,kind,q in claims],marks={ks[k]:marks[k] for k in set(hold)|{k for _,k,kind,q in claims if kind=="stock"}}))
   for k in hold:
    if not np.isfinite(cs[i,k]):issues.append(dict(date=d,ticker=ks[k],kind="held_missing_close",mark=marks[k]))
   if len(hold)>5:issues.append(dict(date=d,kind="more_than_5",count=len(hold)))
  if not np.isfinite(nav) or cash<-1e-9 or nav<=0:raise RuntimeError(("invalid nav",d,cash,nav,e,trim_mode,hold,marks))
  if discount==.28 and policy in ("A_baseline","A10_baseline","B_baseline","H1","H2","H3","H4"):dailyrows.append((start+"_"+end,policy,style,discount,d,nav,e,1-cash/nav,len(hold)))
  prev=e
  dailyrows.append((d,nav,e,1-cash/nav))
 a=np.array(navs);r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1)
 results.append(dict(discount=discount,costs=costs*20000000,period=start+"_"+end,policy=policy,style=style,ret=(a[-1]-1)*100,dd=dd*100,sharpe=r.mean()/r.std()*np.sqrt(252),calmar=(a[-1]**(252/len(a))-1)/abs(dd),buys=buys,sells=sells,trims=trims,adds=adds,blocked=blocked,turnover=turn,exposure=np.mean(expos)*100,target=np.mean(targets)*100,hold=np.mean(dur)))

signals=read(pathlib.Path("fz14_research_signals.json"))
needed=[dates[i-1] for i,d in enumerate(dates) if i>0 and "2025-01-02"<=d<="2026-12-02"]
missing=[d for d in needed if d not in signals]
if missing:raise RuntimeError(("missing risk signals",missing))
print("SIGNAL_AUDIT",len(needed),sum(signals[d]["ready"] for d in needed),flush=True)
results=[];dailyrows=[]
def profile_for(start, end, floor, power, smooth, deadband, recovery):
 arr=[];prev=1.;filtered=None
 for d in dates:
  r=signals.get(d)
  if not r:
   arr.append(prev);continue
  score=r["score"]
  filtered=score if filtered is None else smooth*score+(1-smooth)*filtered
  x=float(np.clip((filtered-start)/(end-start),0,1))
  goal=1-(1-floor)*x**power
  if abs(goal-prev)<deadband and not (goal==1 or goal==floor):goal=prev
  if goal>prev:goal=min(goal,prev+recovery)
  prev=float(np.clip(goal,0,1));arr.append(prev)
 return arr
profiles={"baseline":([1.]*len(dates),"proportional")}
for start in [20,30,38,45,52]:
 for end in [65,75,85]:
  for floor in [.25,.5,.75]:
   for power in [1,2]:
    for smooth,deadband,recovery in [(1,0,1),(1,.05,.25),(.5,.05,.5),(1,.10,1)]:
     name=f"curve_{start}_{end}_{floor}_{power}_{smooth}_{deadband}_{recovery}"
     profiles[name]=(profile_for(start,end,floor,power,smooth,deadband,recovery),"proportional")
for start,end in [(38,75),(45,75),(52,85)]:
 for floor in [.25,.5,.75]:
  for recovery in [.25,1]:
   for mode in ["weak_first","new_only"]:
    name=f"{mode}_{start}_{end}_{floor}_{recovery}"
    profiles[name]=(profile_for(start,end,floor,1,1,.05,recovery),mode)
# Event-driven exposure: no changes during ordinary market conditions.
def event_profile(kind,trigger,exit_score,floor,recovery,confirm):
 arr=[];prev=1.;active=False;good=0
 for d in dates:
  r=signals.get(d)
  if not r:arr.append(prev);continue
  score=r["score"]
  hit=r["level"]==3 if kind=="red" else score>=trigger
  release=r["level"]!=3 if kind=="red" else score<exit_score
  if hit:active=True;good=0
  elif active:
   good=good+1 if release else 0
   if good>=confirm:active=False
  goal=floor if active else 1.
  prev=min(goal,prev+recovery) if goal>prev else goal
  arr.append(prev)
 return arr
for kind,trigger,exit_score in [("red",65,60),("score",65,55),("score",70,60),("score",75,65),("score",80,65)]:
 for floor in [.25,.5,.75]:
  for recovery in [.25,.5,1.]:
   for confirm in [1,3]:
    for mode in ["proportional","new_only","weak_first"]:
     name=f"event_{kind}_{trigger}_{exit_score}_{floor}_{recovery}_{confirm}_{mode}"
     profiles[name]=(event_profile(kind,trigger,exit_score,floor,recovery,confirm),mode)
# Pure buy freeze, no discretionary selling or re-adding: preserve J1 stock decisions.
for kind,trigger,exit_score in [("red",65,60),("score",70,60),("score",75,65),("score",80,65)]:
 for confirm in [1,3]:
  name=f"freeze_{kind}_{trigger}_{exit_score}_{confirm}"
  profiles[name]=(event_profile(kind,trigger,exit_score,0,1,confirm),"freeze")
period=("2025-01-02","2026-12-02")
for name,(p,trim_mode) in profiles.items():
 dailyrows.clear()
 print("CASE",name,flush=True)
 run(*period,"J1","deferred",.28,p,trim_mode)
 rec=results[-1];rec["profile"]=name;rec["trim_mode"]=trim_mode
 df=pd.DataFrame(dailyrows,columns=["date","nav","target","exposure"]).set_index("date")
 for key,a,b in [("june","2026-06-22","2026-07-29"),("oct","2026-10-06","2026-11-20"),("year2025","2025-01-02","2025-12-31"),("year2026","2026-01-01","2026-12-02")]:
  w=df.loc[a:b,"nav"];p0=df.loc[df.index<a,"nav"];base=p0.iloc[-1] if len(p0) else 1.
  rec[key]=(w.iloc[-1]/base-1)*100
  rec[key+"_dd"]=(w/pd.Series(np.maximum.accumulate(np.r_[base,w.to_numpy()])[1:],index=w.index)-1).min()*100
  rec[key+"_target"]=df.loc[a:b,"target"].mean()*100
out=pathlib.Path("j1_fz14_event");out.mkdir(exist_ok=True)
pd.DataFrame(results).to_csv(out/"metrics.csv",index=False)
base=results[0]
assert abs(base["ret"]-587.472969774995)<.00001,base
print("CASH_BASELINE",json.dumps(base),flush=True)
print("CASH_TOP_RETURN",json.dumps(sorted(results,key=lambda r:r["ret"],reverse=True)[:12]),flush=True)
print("CASH_TOP_CALMAR",json.dumps(sorted(results,key=lambda r:r["calmar"],reverse=True)[:12]),flush=True)
print("CASH_TOP_SHARPE",json.dumps(sorted(results,key=lambda r:r["sharpe"],reverse=True)[:8]),flush=True)
print("CASH_TOP_DEFENSE",json.dumps(sorted(results,key=lambda r:r["dd"],reverse=True)[:8]),flush=True)
print("CASH_COUNT",len(results),flush=True)
for family in ["event_","freeze_","curve_","new_only_","weak_first_"]:
 subset=[r for r in results if r["profile"].startswith(family)]
 print("FAMILY_BEST",family,json.dumps(sorted(subset,key=lambda r:r["ret"],reverse=True)[:4]),flush=True)
pareto=[r for r in results if not any(q["ret"]>=r["ret"] and q["dd"]>=r["dd"] and (q["ret"]>r["ret"] or q["dd"]>r["dd"]) for q in results)]
print("PARETO",json.dumps(sorted(pareto,key=lambda r:r["ret"],reverse=True)),flush=True)

