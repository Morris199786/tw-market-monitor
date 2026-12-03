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


out=pathlib.Path("strength_full_market_output/"+mode+"");out.mkdir(parents=True,exist_ok=True)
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
print("UNIVERSE",mode,len(ks),"eligible daily median",float(np.median([len(ordr[i]) for i,d in enumerate(dates) if "2025-01-02"<=d<="2026-12-02"])),flush=True)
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
configs=[("base",0),("five_0.3",.3)]
events=[];results=[];navrows=[]
def run(start,end,name,param):
 cash=1.;hold={};marks={};entry={};peaks={};entryscore={};streak={};navs=[];buys=sells=0;turn=0.;starti=None;durations=[]
 for i,d in enumerate(dates):
  if i==0 or not start<=d<=end:continue
  sig=i-1;order=ordr[sig];top=order[:5];topset=set(top)
  if starti is None:starti=i
  for k in hold:
   if np.isfinite(os[i,k]):marks[k]=os[i,k]
   if np.isfinite(cs[sig,k]):peaks[k]=max(peaks[k],cs[sig,k])
   streak[k]=0 if k in topset else streak.get(k,0)+1
  def keep(k):
   if k in topset:return True
   if name=="base" and mode=="legacy":return False
   # Existing holdings may fail entry filters; keep only with reliable current price window.
   if not valid[sig,k]:return False
   h=ng[sig,k];m=rr[0][sig,k]
   if name.startswith("high_"):return np.isfinite(h) and h>=1-param-1e-12
   if name.startswith("five_"):return np.isfinite(m) and m>=param-1e-12
   if name.startswith("or_"):
    x,y=param;return (np.isfinite(h) and h>=1-x-1e-12) or (np.isfinite(m) and m>=y-1e-12)
   if name.startswith("and_"):
    x,y=param;return np.isfinite(h) and np.isfinite(m) and h>=1-x-1e-12 and m>=y-1e-12
   return False
  # Retain eligible Top5 first, then protected holdings even when not in entry order.
  retained=[k for k in top if k in hold]
  retained += sorted((k for k in hold if k not in topset and keep(k)),key=lambda k:(ranks[sig,k],ks[k]))
  retained=retained[:5]
  desired=set((retained+[k for k in order if k not in retained])[:5])
  equity=cash+sum(q*marks[k] for k,q in hold.items());exits=[];entries=[]
  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):
   if not sellok[i,k]:continue
   amt=hold.pop(k)*marks.pop(k);cash+=amt;turn+=amt/equity;sells+=1
   ei,ep=entry.pop(k);durations.append(i-ei);peaks.pop(k);entryscore.pop(k);streak.pop(k,None)
   if name=="base":
    flags=[]
    if not valid[sig,k]:flags.append("data_or_jump")
    for x,p in zip((5,10,20),pp):
     if not p[sig,k]:flags.append("relative"+str(x))
    if not ng[sig,k]>=.9:flags.append("high_gap")
    reason="rank_only" if eligible[sig,k] else "+".join(flags) or "other"
    e={"period":start+"_"+end,"date":d,"ticker":ks[k],"reason":reason,"rank":int(ranks[sig,k]),"holding":i-ei,"realized_pct":100*(os[i,k]/ep-1),"proceeds":amt,"weight":amt/equity,"score":scores[sig,k]*100,"gap5":(scores[sig,top[-1]]-scores[sig,k])*100 if top else np.nan,"above_ma5":bool(cs[sig,k]>=ma5[sig,k]),"above_ma10":bool(cs[sig,k]>=ma10[sig,k]),"near":ng[sig,k],"vol_ratio":vr[sig,k]}
    exits.append((k,e))
  invested=sum(q*marks[k] for k,q in hold.items());target=equity/5
  requests={k:target for k in sorted(desired,key=lambda k:ks[k]) if k not in hold and buyok[i,k]}
  budget=max(0,min(cash,equity-invested));scale=min(1,budget/sum(requests.values())) if requests else 0
  for k,amt in requests.items():
   spent=amt*scale
   if spent<=1e-12:continue
   op=os[i,k];hold[k]=spent/op;marks[k]=op;cash-=spent;turn+=spent/equity;buys+=1
   entry[k]=(i,op);peaks[k]=op;entryscore[k]=scores[sig,k]*100;streak[k]=0;entries.append((k,spent))
  if name=="base":
   # Basket comparison avoids arbitrary one-to-one matching of multiple same-day exits.
   for k,e in exits:
    for h in (1,3,5,10,20):
     j=i+h-1
     if j>=len(dates) or dates[j]>end:continue
     def fwd(k):
      if not np.isfinite(cs[j,k]) or not np.isfinite(os[i,k]) or rawjump[i:j+1,k].any():return np.nan
      return 100*(cs[j,k]/os[i,k]-1)
     a=fwd(k);pairs=[(fwd(z),w) for z,w in entries];pairs=[(r,w) for r,w in pairs if np.isfinite(r)]
     b=sum(r*w for r,w in pairs)/sum(w for r,w in pairs) if pairs else np.nan
     e[f"old{h}"]=a;e[f"new{h}"]=b;e[f"delta{h}"]=b-a
    events.append(e)
  for k in hold:
   if np.isfinite(cs[i,k]):marks[k]=cs[i,k]
  nav=cash+sum(q*marks[k] for k,q in hold.items());navs.append(nav)
  if cash<-1e-9 or nav<=0:raise RuntimeError("invalid nav")
  navrows.append((start+"_"+end,name,d,nav))
 a=np.array(navs);r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1)
 print("DURATION",mode,start,end,name,"closed",len(durations),"mean",np.mean(durations),"median",np.median(durations),"p90",np.percentile(durations,90),"max",max(durations),"open_positions",len(entry),flush=True)
 results.append(dict(pool=mode,period=start+"_"+end,model=name,ret=(a[-1]-1)*100,dd=dd*100,sharpe=r.mean()/r.std()*np.sqrt(252),calmar=(a[-1]**(252/len(a))-1)/abs(dd),buys=buys,sells=sells,turnover=turn))
for start,end in periods:
 for name,param in configs:run(start,end,name,param)
 print("completed",start,end,flush=True)
s=pd.DataFrame(results);s.to_csv(out/"summary.csv",index=False)
pd.DataFrame(navrows,columns=["period","model","date","nav"]).to_csv(out/"nav.csv",index=False)
e=pd.DataFrame(events);e.to_csv(out/"exits.csv",index=False)
b=s[s.model=="base"].set_index("period")
if mode=="legacy":
 assert abs(b.loc["2025-01-02_2026-12-02","ret"]-190.964613)<1e-5,b
 assert abs(b.loc["2025-01-02_2025-12-31","ret"]-110.505791)<1e-5,b
 assert abs(b.loc["2026-01-01_2026-12-02","ret"]-37.674447)<1e-5,b
 assert abs(s[(s.model=="five_0.3")&(s.period=="2025-01-02_2026-12-02")].ret.iloc[0]-262.327084)<1e-5,s
 print("BASE VERIFIED",flush=True)
print("RESULTS",mode,s.to_string(index=False),flush=True)
print("LIMITATIONS: historical daily exchange ordinary four-digit shares, no ETF codes starting 0, raw unadjusted prices, zero costs, no verified delisting liquidation, prior close limit proxy, annual resets",flush=True)
