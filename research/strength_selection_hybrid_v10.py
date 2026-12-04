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
def add(name,sc,n=5,buffer=0,keep=0,maexit=0,stop=0,highkeep=0):
 oo=[list(map(ki.get,sc.loc[d].dropna().sort_values(ascending=False,kind="stable").index)) for d in dates]
 rk=np.full(cs.shape,9999,dtype=np.int16)
 for i,o in enumerate(oo):
  for j,k in enumerate(o,1):rk[i,k]=j
 variants[name]=(oo,rk,n,buffer,keep,maexit,stop,highkeep)
def entry(w,h):
 uu=ok&p5&p10&p20&(near>=h)
 return (1-w)*rank(old.where(uu))+w*rank(vol.where(uu))
lookbacks=(7,10,12,15)
mom={z:(C/C.shift(z)-1).to_numpy() for z in lookbacks}
relmom={z:(C/C.shift(z)-1).gt((idx/idx.shift(z)-1).clip(lower=0),axis=0).to_numpy() for z in lookbacks}
add("A_baseline",entry(0,.85),keep=.30)
add("A10_baseline",entry(0,.90),keep=.30)
add("B_baseline",entry(.30,.90),highkeep=.85)
seeds=[("H1",.15,.925,.80,"relative",10,.15),("H2",0,.85,.80,"relative",10,0),("H3",.15,.875,.80,"positive",10,0),("H4",0,.85,.85,"relative",10,0)]
for name,w,h,floor,rule,z,cut in seeds:
 add(name,entry(w,h));hybrid[name]=(floor,rule,cut,z)
 for x in (.75,.775,.80,.825,.85):
  for days in lookbacks:
   for kind in ("positive","relative"):
    for loss in (0,.10,.15,.20):
     k=f"{name}_x{x}_d{days}_{kind}_s{loss}"
     variants[k]=variants[name];hybrid[k]=(x,kind,loss,days)
 # Explicit concentration constraint at opening executions: trim excess and redistribute only new entries.
 for cap in (.25,.30,.35,.40,.50):
  for loss in (0,.10,.15,.20):
   k=f"{name}_cap{cap}_s{loss}"
   variants[k]=variants[name];hybrid[k]=(floor,rule,loss,z);caps[k]=cap
 # Test if absolute weakness exit should override Top5, independently of stop loss.
 for x in (.75,.80,.85):
  for days in (7,10,15):
   for loss in (0,.15):
    k=f"{name}_strict_x{x}_d{days}_s{loss}"
    variants[k]=variants[name];hybrid[k]=(x,rule,loss,days);strict[k]=True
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
 cash=1.;hold={};marks={};entries={};entryprice={};claims=[];navs=[];dur=[];buys=sells=trims=adds=blocked=0;turn=0.;prev=1.;expos=[];targets=[]
 for i,d in enumerate(dates):
  if i==0 or not start<=d<=end:continue
  sig=i-1;order=ordr[sig];top=order[:n];topset=set(top)
  for ev in events.get(d,[]):
   k=ki[ev["k"]];q=hold.get(k,0.)
   if not q:continue
   if ev["ratio"]!=1:hold[k]=q*ev["ratio"]
   if ev["cash"]:claims.append((ev["cp"] or ("9999-12-31" if style=="deferred" else d),k,"cash",q*ev["cash"]))
   if ev["stock"]:claims.append((ev["sp"] or ("9999-12-31" if style=="deferred" else d),k,"stock",q*ev["stock"]))
  remain=[]
  for due,k,kind,q in claims:
   if due>d:remain.append((due,k,kind,q));continue
   if kind=="cash":cash+=q
   else:
    if k not in hold:
     hold[k]=0.;entries[k]=i;entryprice[k]=scs[sig,k] if np.isfinite(scs[sig,k]) else scs[i,k]
    hold[k]+=q
  claims=remain
  def claimval():
   return sum(q if kind=="cash" else q*marks[k] for _,k,kind,q in claims)
  e=1.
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
  equity=cash+sum(q*marks[k] for k,q in hold.items())+claimval()
  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):
   if not sellok[i,k]:blocked+=1;continue
   amt=hold.pop(k)*marks[k];net=sell(amt);cash+=net;costs+=amt-net;turn+=amt/equity;sells+=1;dur.append(i-entries.pop(k));entryprice.pop(k)
  invested=sum(q*marks[k] for k,q in hold.items())
  # Risk reduction always overrides momentum continuation. Trim pro rata only if
  # commanded exposure fell; cap style additionally enforces cap daily.
  if invested>equity*e+1e-12 and (e<prev-1e-12 or style=="cap"):
   scale=equity*e/invested
   for k in sorted(hold,key=lambda k:ks[k]):
    if not sellok[i,k]:blocked+=1;continue
    amt=hold[k]*(1-scale)*marks[k];hold[k]*=scale;net=sell(amt);cash+=net;costs+=amt-net;turn+=amt/equity;trims+=1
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
   else:buys+=1;entries[k]=i;entryprice[k]=os[i,k]*adjmult[i,k]
   op=os[i,k];hold[k]=hold.get(k,0)+spent/op;marks[k]=op;total=buy(spent);cash-=total;costs+=total-spent;turn+=spent/equity
  for k in set(hold)|{k for _,k,kind,q in claims if kind=="stock"}:
   if np.isfinite(cs[i,k]):marks[k]=cs[i,k]
  nav=cash+sum(q*marks[k] for k,q in hold.items())+claimval();navs.append(nav);expos.append(1-cash/nav);targets.append(e)
  if cash<-1e-9 or nav<=0:raise RuntimeError("invalid nav")
  if discount==.28 and policy in ("A_baseline","A10_baseline","B_baseline","H1","H2","H3","H4"):dailyrows.append((start+"_"+end,policy,style,discount,d,nav,e,1-cash/nav,len(hold)))
  prev=e
 a=np.array(navs);r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1)
 results.append(dict(discount=discount,costs=costs*20000000,period=start+"_"+end,policy=policy,style=style,ret=(a[-1]-1)*100,dd=dd*100,sharpe=r.mean()/r.std()*np.sqrt(252),calmar=(a[-1]**(252/len(a))-1)/abs(dd),buys=buys,sells=sells,trims=trims,adds=adds,blocked=blocked,turnover=turn,exposure=np.mean(expos)*100,target=np.mean(targets)*100,hold=np.mean(dur)))

for start,end in periods:
 for policy in variants:
  run(start,end,policy,environment.environ.get("SETTLEMENT_SCENARIO","deferred"),.28)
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
print("RESULTS",mode,len(variants),w[cols].sort_values("ret_all",ascending=False).head(35).to_string(),flush=True)
print("BASELINES",w.loc[["A_baseline","A10_baseline","B_baseline","H1","H2","H3","H4","TAIEX"],cols].to_string(),flush=True)
q=w[(w.ret_25>25.73681)&(w.ret_26>42.427081)&(w.dd_all>=-42.60)&(w.costs_all<12000000)]
print("BALANCED",q[cols].sort_values("ret_all",ascending=False).head(30).to_string(),flush=True)
q=w[w.index.str.match(r"H[1-4]_")].copy()
q["min_year"]=q[["ret_25","ret_26"]].min(axis=1)
print("ROBUST",q.sort_values("min_year",ascending=False)[cols].head(20).to_string(),flush=True)
# Select by 2025 only, then show 2026 independently; no test-period tuning in this ranking.
q["train_score"]=q.ret_25/(-q.dd_25).clip(lower=1)
print("TRAIN_ONLY",q.sort_values("train_score",ascending=False)[cols].head(15).to_string(),flush=True)
q=w[(w.ret_25>25.73681)&(w.ret_26>42.427081)&(w.dd_all>=-35)]
print("LOW_DRAWDOWN",q[cols].sort_values("ret_all",ascending=False).head(25).to_string(),flush=True)
q=w[w.index.str.contains("_cap")]
print("CAPS",q[cols].sort_values("ret_all",ascending=False).head(25).to_string(),flush=True)
q=w[w.index.str.contains("_strict")]
print("STRICT",q[cols].sort_values("ret_all",ascending=False).head(15).to_string(),flush=True)
print("LIMITATIONS current heatmap survivorship; PROVISIONAL: no voluntary subscription; fractional shares; unresolved settlement dates; limit-lock proxy; no liquidity caps; no production changes",flush=True)
