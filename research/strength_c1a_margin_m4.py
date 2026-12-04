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

from datetime import date
def simulate(profile, mode, financing=.6, annual=.0625, guard=1.3,band=0.,trim_trigger=0.,hard_cap=False,check_daily=False,partial=False,start='2025-01-02',end='2026-12-02'):
 ordr,ranks,n,*_=variants["J1"]
 cash=1.;hold={};debt={};interest={};marks={};entry={};opened={};claims=[];last=None
 fees=interest_total=0.;buys=sells=trims=adds=blocked=margin_days=margin_sales=0
 navs=[];rows=[];dur=[];trim_dates=[];prev=profile[0];min_ratio=999.;max_exposure=0.;insolvent=False
 def fee(g):return max(20/20000000,g*.000399) if g>0 else 0.
 def mv():return sum(q*marks[k] for k,q in hold.items())
 def liability():return sum(debt.values())+sum(interest.values())
 def claimval():return sum(q if typ=="cash" else q*marks[k] for _,k,typ,q in claims)
 def equity():return cash+mv()+claimval()-liability()
 def ratio():return mv()/sum(debt.values()) if sum(debt.values())>1e-12 else 999.
 def sell(k, fraction=1., forced=False):
  nonlocal cash,fees,sells,trims,margin_sales
  q=hold[k]*fraction;g=q*marks[k];cost=fee(g)+g*.003
  cash+=g-cost-debt.get(k,0)*fraction-interest.get(k,0)*fraction
  fees+=cost
  if fraction>=1-1e-10:
   hold.pop(k);debt.pop(k,None);interest.pop(k,None);entry.pop(k,None);dur.append(i-opened.pop(k));sells+=1
  else:
   hold[k]-=q;debt[k]*=1-fraction;interest[k]*=1-fraction;trims+=1
  if forced:margin_sales+=1
 for i,d in enumerate(dates):
  if i==0 or not start<=d<=end:continue
  sig=i-1
  if last:
   days=(date.fromisoformat(d)-date.fromisoformat(last)).days
   for k,b in debt.items():
    inc=b*annual*days/365;interest[k]+=inc;interest_total+=inc
  last=d
  prior_ratio=ratio()
  for ev in events.get(d,[]):
   k=ki[ev["k"]];q=hold.get(k,0.)
   if not q:continue
   if ev["ratio"]!=1:
    hold[k]=q*ev["ratio"]
    if financing:marks[k]/=ev["ratio"]
   if ev["cash"]:claims.append((ev["cp"] or "9999-12-31",k,"cash",q*ev["cash"]))
   if ev["stock"]:claims.append((ev["sp"] or "9999-12-31",k,"stock",q*ev["stock"]))
  remain=[]
  for due,k,typ,q in claims:
   if due>d:remain.append((due,k,typ,q));continue
   if typ=="cash":cash+=q
   else:
    if k not in hold:
     hold[k]=0.;debt[k]=interest[k]=0.;entry[k]=scs[sig,k];opened[k]=i
    hold[k]+=q
  claims=remain
  for k in set(hold)|{k for _,k,t,q in claims if t=="stock"}:
   if np.isfinite(os[i,k]):marks[k]=os[i,k]
  e=profile[sig];order=ordr[sig];top=set(order[:n])
  stopped={k for k in hold if np.isfinite(scs[sig,k]) and scs[sig,k]<entry[k]*.85}
  retained=sorted([k for k in hold if k not in stopped and (k in top or (valid[sig,k] and ng[sig,k]>=.775 and relmom[15][sig,k]))],key=lambda k:(ranks[sig,k],ks[k]))[:n]
  desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])
  eq=equity();opening_equity=eq
  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):
   if sellok[i,k]:sell(k)
   else:blocked+=1
  # Conservative broker-risk approximation: prior close threshold breach causes
  # next-open liquidation of weakest sellable financed positions until restored.
  threshold=max(guard,1.3 if d<"2026-11-24" else 1.2)
  excluded=set()
  if financing and (prior_ratio<threshold or cash<0):
   for k in sorted(hold,key=lambda k:(ranks[sig,k],ks[k]),reverse=True):
    if ratio()>=threshold and cash>=0:break
    if debt.get(k,0)>0 and sellok[i,k]:sell(k,forced=True);excluded.add(k)
  eq=equity()
  if eq<=0:insolvent=True;break
  # optional active trimming only above target, never forced to rebalance daily otherwise
  trims_before=trims
  if mode in ('trim','hybrid','hybrid_add') and (check_daily or e<prev-1e-12) and mv()>eq*(e+band) and (mode=='trim' or signals[dates[sig]]['score']>=trim_trigger):
   fraction=max(0,1-eq*(e+band/2 if partial else e)/mv())
   for k in list(hold):
    if sellok[i,k] and fraction>1e-10:sell(k,fraction);excluded.add(k)
  if trims>trims_before:trim_dates.append(d)
  if hard_cap and financing and equity()>0 and mv()>2.5*equity():
   fraction=min(1.,max(0.,(mv()-2.5*equity())/(mv()*(1-2.5*.003399))))
   for k in list(hold):
    if sellok[i,k] and fraction>1e-10:sell(k,fraction);excluded.add(k)
  eq=equity() if financing else opening_equity
  if eq<=0 or cash<-1e-9:insolvent=True;break
  target=eq*e/n
  requests={}
  slots=max(0,n-len(hold))
  for k in sorted(desired,key=lambda k:ks[k]):
   if k in desired and k not in hold and k not in excluded and buyok[i,k] and slots>0:
    requests[k]=target;slots-=1
  if mode in ("add","hybrid_add") and e>prev+1e-12:
   for k in sorted(set(hold)&desired-excluded):
    if buyok[i,k]:requests[k]=max(0,target-hold[k]*marks[k])
  room=max(0,eq*e-mv())
  if hard_cap:room=min(room,max(0,(2.5*eq-mv())/(1+2.5*.000399)))
  total=sum(requests.values())
  budget=min(cash,room) if not financing else cash
  scale=min(1,(budget if not financing else room)/total) if total>0 and cash>0 and ratio()>=threshold else 0.
  lo,hi=0.,scale
  for _ in range(35):
   mid=(lo+hi)/2
   if sum((1-financing)*v*mid+fee(v*mid) for v in requests.values())<=budget:lo=mid
   else:hi=mid
  for k,v in requests.items():
   g=v*lo
   if g<1e-12:continue
   cost=fee(g);q=g/os[i,k];payment=g*(1-financing)+cost
   if payment>cash+1e-10:continue
   if k in hold:
    adds+=1;entry[k]=(entry[k]*hold[k]+os[i,k]*adjmult[i,k]*q)/(hold[k]+q)
   else:
    buys+=1;opened[k]=i;entry[k]=os[i,k]*adjmult[i,k]
   hold[k]=hold.get(k,0)+q;debt[k]=debt.get(k,0)+g*financing;interest.setdefault(k,0.)
   marks[k]=os[i,k];cash-=payment;fees+=cost
  for k in set(hold)|{k for _,k,t,q in claims if t=="stock"}:
   if np.isfinite(cs[i,k]):marks[k]=cs[i,k]
  nav=equity()
  if not np.isfinite(nav) or nav<=0:insolvent=True;break
  if cash<-1e-9 and not financing:raise RuntimeError(("cash baseline negative",d,cash))
  assert abs(nav-(cash+mv()+claimval()-sum(debt.values())-sum(interest.values())))<1e-9
  rat=ratio();ex=mv()/nav
  min_ratio=min(min_ratio,rat);max_exposure=max(max_exposure,ex)
  if rat< (1.3 if d<"2026-11-24" else 1.2):margin_days+=1
  rows.append((d,nav,e,ex,cash,sum(debt.values()),sum(interest.values()),rat))
  navs.append(nav);prev=e
 if not navs:return dict(ret=-100,dd=-100,insolvent=True),rows
 a=np.array(navs);r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1)
 rec=dict(trim_days=len(trim_dates),ret=(a[-1]-1)*100 if not insolvent else -100,dd=dd*100 if not insolvent else -100,sharpe=r.mean()/r.std()*np.sqrt(252),calmar=(a[-1]**(252/len(a))-1)/max(abs(dd),1e-12),fees=fees*20000000,interest=interest_total*20000000,buys=buys,sells=sells,trims=trims,adds=adds,blocked=blocked,margin_days=margin_days,margin_sales=margin_sales,min_ratio=min_ratio,max_exposure=max_exposure*100,exposure=np.mean([x[3] for x in rows])*100,hold=float(np.mean(dur)) if dur else 0,insolvent=insolvent)
 df=pd.DataFrame(rows,columns=["date","nav","target","exposure","cash","debt","accrued","maintenance"]).set_index("date")
 for key,a,b in [("june","2026-06-22","2026-07-29"),("oct","2026-10-06","2026-11-20"),("year2025","2025-01-02","2025-12-31"),("year2026","2026-01-01","2026-12-02")]:
  w=df.loc[a:b,"nav"];p0=df.loc[df.index<a,"nav"]
  rec[key]=(w.iloc[-1]/(p0.iloc[-1] if len(p0) else 1)-1)*100 if len(w) else None
 return rec,rows
signals=read(pathlib.Path("fz14_research_signals.json"))
needed=[dates[i-1] for i,d in enumerate(dates) if i>0 and "2025-01-02"<=d<="2026-12-02"]
assert all(d in signals for d in needed)
from itertools import product
def profile(trigger=70,release=50,floor=.25,normal=1.,peak=1.,strong=20,recovery=.25,confirm=3,curve=False,width=20):
 arr=[];active=False;good=0;prev=normal
 for d in dates:
  if d not in signals:arr.append(prev);continue
  score=signals[d]["score"]
  if score>=trigger:active=True;good=0
  elif active:
   good=good+1 if score<release else 0
   if good>=confirm:active=False
  if active:goal=floor
  elif curve:goal=normal+(peak-normal)*float(np.clip((strong+width-score)/width,0,1))
  else:goal=peak if score<=strong else normal
  prev=min(goal,prev+recovery) if goal>prev else goal
  arr.append(prev)
 return arr
out=pathlib.Path("j1_c1_margin_m4");out.mkdir(exist_ok=True)
base,rows=simulate(profile(),"no_add",0,0)
print("CASH_CHECK",json.dumps(base),flush=True)
assert abs(base["ret"]-879.6469166415495)<.0001,base
results=[];seen=set()
columns=["date","nav","target","exposure","cash","debt","accrued","maintenance"]
defaults=dict(normal=1.,peak=2.,strong=35,width=20,trigger=70,release=50,floor=.25,recovery=.25,confirm=3,band=.50,gate=60,check_daily=False,partial=False,hard_cap=False,mode="hybrid")
def case(**kwargs):
 p=defaults|kwargs
 key=tuple(p.values())
 if key in seen:return
 seen.add(key)
 prof=profile(normal=p["normal"],peak=p["peak"],strong=p["strong"],width=p["width"],trigger=p["trigger"],release=p["release"],floor=p["floor"],recovery=p["recovery"],confirm=p["confirm"],curve=True)
 rec,rows=simulate(prof,p["mode"],.6,.0625,1.2,p["band"],p["gate"],p["hard_cap"],p["check_daily"],p["partial"])
 rec.update(p);rec["trades"]=rec["buys"]+rec["sells"]+rec["trims"]+rec["adds"]
 results.append(rec)
 return rec
ref=case()
assert abs(ref["ret"]-1805.934017831623)<.0001 and abs(ref["dd"]+29.630483958336374)<.0001,ref
print("M4_REFERENCE",json.dumps(ref),flush=True)
# Local grid plus structural sensitivity; no wholesale search of unrelated strategies.
for normal,peak,strong,width in product([.9,1.,1.1,1.25],[1.75,1.9,2.,2.1,2.25,2.5],[30,35,40],[15,20,25]):
 case(normal=normal,peak=peak,strong=strong,width=width)
for band,gate,daily,partial in product([.3,.4,.5,.6,.7],[55,58,60,62,65],[False,True],[False,True]):
 case(band=band,gate=gate,check_daily=daily,partial=partial)
for trigger,release,floor,recovery,confirm in product([65,70,75],[45,50,55],[.0,.25,.5],[.1,.25,.5,1.],[1,3]):
 case(trigger=trigger,release=release,floor=floor,recovery=recovery,confirm=confirm)
# Combine best local profiles with the most relevant structural changes.
ranked=sorted([r for r in results if r["dd"]>=-35],key=lambda r:r["calmar"],reverse=True)[:12]
for r in ranked:
 p={k:r[k] for k in defaults}
 for daily,cap,mode in product([False,True],[False,True],["hybrid","hybrid_add"]):
  case(**(p|dict(check_daily=daily,hard_cap=cap,mode=mode)))
df=pd.DataFrame(results);df.to_csv(out/"metrics.csv",index=False)
for key,subset,sort in [("return",results,"ret"),("under30",[r for r in results if r["dd"]>=-30],"ret"),("under25",[r for r in results if r["dd"]>=-25],"ret"),("calmar",results,"calmar"),("sharpe",results,"sharpe"),("lowturn",[r for r in results if r["trades"]<=300],"ret"),("bothcorrections",[r for r in results if r["june"]>=base["june"] and r["oct"]>=base["oct"]],"ret"),("daily",[r for r in results if r["check_daily"]],"calmar"),("cap",[r for r in results if r["hard_cap"]],"calmar")]:
 print("M4_TOP",key,json.dumps(sorted(subset,key=lambda r:r[sort],reverse=True)[:8]),flush=True)
# Chronological split: choose parameters using 2025 alone, then test 2026 from fresh capital.
# Not a pristine holdout: the M4 family itself was chosen on both years previously.
split=[]
for r in results:
 p={k:r[k] for k in defaults}
 prof=profile(normal=p["normal"],peak=p["peak"],strong=p["strong"],width=p["width"],trigger=p["trigger"],release=p["release"],floor=p["floor"],recovery=p["recovery"],confirm=p["confirm"],curve=True)
 args=(prof,p["mode"],.6,.0625,1.2,p["band"],p["gate"],p["hard_cap"],p["check_daily"],p["partial"])
 train,_=simulate(*args,start="2025-01-02",end="2025-12-31")
 split.append((train["calmar"],train["ret"],p,train))
split.sort(key=lambda x:x[0],reverse=True)
checks=[]
for _,__,p,train in split[:10]+[(0,0,defaults,next(t[3] for t in split if t[2]==defaults))]:
 prof=profile(normal=p["normal"],peak=p["peak"],strong=p["strong"],width=p["width"],trigger=p["trigger"],release=p["release"],floor=p["floor"],recovery=p["recovery"],confirm=p["confirm"],curve=True)
 test,rows=simulate(prof,p["mode"],.6,.0625,1.2,p["band"],p["gate"],p["hard_cap"],p["check_daily"],p["partial"],start="2026-01-01",end="2026-12-02")
 checks.append(dict(params=p,train=train,test=test))
print("M4_SPLIT",json.dumps(checks),flush=True)
(out/"split.json").write_text(json.dumps(checks))
for key,subset,metric in [("best_return",results,"ret"),("best_calmar",results,"calmar"),("best_under30",[r for r in results if r["dd"]>=-30],"ret")]:
 if not subset:continue
 r=max(subset,key=lambda r:r[metric]);p={k:r[k] for k in defaults}
 prof=profile(normal=p["normal"],peak=p["peak"],strong=p["strong"],width=p["width"],trigger=p["trigger"],release=p["release"],floor=p["floor"],recovery=p["recovery"],confirm=p["confirm"],curve=True)
 _,rows=simulate(prof,p["mode"],.6,.0625,1.2,p["band"],p["gate"],p["hard_cap"],p["check_daily"],p["partial"])
 pd.DataFrame(rows,columns=columns).to_csv(out/(key+".csv"),index=False)
print("M4_COUNT",len(results),flush=True)
