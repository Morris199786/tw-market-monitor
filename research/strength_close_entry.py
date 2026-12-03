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

out=pathlib.Path("strength_close_entry_output");out.mkdir(exist_ok=True)
risk={}
# Predefined exposure policies. Unknown signal: cash for risk-controlled strategies.
policies={"none":[1,1,1,1],"red_exit":[1,1,1,0],"orange_red_exit":[1,1,0,0],"graded":[1,.75,.5,0],"red_half":[1,1,1,.5]}
rows=[];issues=[]
def run(start,end,n,buffer,frequency,policy,fill):
 label=start+"_"+end
 cash=1.;hold={};marks={};desired=set();prev_level=None;prev_exposure=1.
 for step,i in enumerate(i for i,d in enumerate(dates) if start<=d<=end and i>0):
  d,sig=dates[i],dates[i-1];order=orders[d if fill=="same_close_ideal_signal" else sig]
  px=O if fill=="open_limit_skip" else C
  level=risk.get(sig,{}).get("level")
  exposure=1. if policy=="none" else policies[policy][level] if level is not None else 0.
  if step==0:baseidx=idx.iloc[i-1]
  if step%frequency==0 or exposure!=prev_exposure:
   # Retain a held stock until it falls below N+buffer, while enforcing maximum N.
   keep=[k for k in order[:n+buffer] if k in hold][:n]
   desired=set((keep+[k for k in order if k not in keep])[:n])
  if exposure==0:desired=set()
  # Open marks, then sell removed stocks. No use of future close for selection.
  for k in hold:
   if pd.notna(px.at[d,k]):marks[k]=float(px.at[d,k])
  buys=sells=turn=0
  def allowed(k,side):
   op=px.at[d,k]
   if pd.isna(op):return False
   if fill in ("open_limit_skip","next_close","same_close_ideal_signal") and pd.notna(H.at[d,k]) and pd.notna(L.at[d,k]) and abs(H.at[d,k]-L.at[d,k])<1e-8 and pd.notna(C.at[sig,k]):
    ret=op/C.at[sig,k]-1
    if (side=="buy" and ret>=.09) or (side=="sell" and ret<=-.09):return False
   if side=="buy" and fill in ("open_limit_skip","next_close","same_close_ideal_signal") and pd.notna(C.at[sig,k]):
    prev=float(C.at[sig,k])
    # Ordinary TWSE/TPEx stock tick grid: round the +10% limit DOWN to a valid tick.
    # Prior close is only a proxy for official reference on corporate action days.
    from decimal import Decimal, ROUND_FLOOR
    upper=Decimal(str(prev))*Decimal("1.1")
    tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
    limit=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
    if op>=limit-1e-7:return False
   return True
  equity=cash+sum(q*marks[k] for k,q in hold.items())
  for k in sorted(set(hold)-desired):
   if not allowed(k,"sell"):
    issues.append((label,n,buffer,frequency,policy,fill,d,k,"blocked_sell"));continue
   amt=hold.pop(k)*marks.pop(k);cash+=amt;turn+=amt;sells+=1
  # Only resize retained holdings when risk exposure falls, otherwise preserve shares.
  if exposure<prev_exposure and exposure>0:
   target_total=equity*exposure
   invested=sum(q*marks[k] for k,q in hold.items())
   scale=min(1,target_total/invested) if invested else 1
   for k in sorted(hold):
    if scale<1 and allowed(k,"sell"):
     amt=hold[k]*(1-scale)*marks[k];hold[k]*=scale;cash+=amt;turn+=amt;sells+=1
  invested=sum(q*marks[k] for k,q in hold.items())
  target=equity*exposure/n
  requests={}
  for k in sorted(desired):
   if k in hold and exposure<=prev_exposure:continue
   if not allowed(k,"buy"):
    issues.append((label,n,buffer,frequency,policy,fill,d,k,"blocked_buy"));continue
   amt=max(0,target-hold.get(k,0)*float(px.at[d,k]))
   if amt>0:requests[k]=amt
  budget=max(0,min(cash,equity*exposure-invested))
  scale=min(1,budget/sum(requests.values())) if requests else 0
  for k,amt in requests.items():
   spent=amt*scale
   if spent<=1e-12:continue
   op=float(px.at[d,k]);hold[k]=hold.get(k,0)+spent/op;marks[k]=op;cash-=spent;turn+=spent;buys+=1
  for k in hold:
   if pd.notna(C.at[d,k]):marks[k]=float(C.at[d,k])
   else:issues.append((label,n,buffer,frequency,policy,fill,d,k,"missing_mark"))
   if jump.at[d,k]:issues.append((label,n,buffer,frequency,policy,fill,d,k,"raw_jump"))
  nav=cash+sum(q*marks[k] for k,q in hold.items())
  assert cash>=-1e-9 and nav>0
  rows.append((label,n,buffer,frequency,policy,fill,d,nav,idx.loc[d]/baseidx,cash/nav,len(hold),level,exposure,buys,sells,turn/equity))
  prev_exposure=exposure
for start,end in [("2025-01-02","2026-12-02"),("2025-01-02","2025-12-31"),("2026-01-01","2026-12-02")]:
 for n in (3,5,8,10):
  for fill in ("open_limit_skip","next_close","same_close_ideal_signal"):
   run(start,end,n,0,1,"none",fill)
df=pd.DataFrame(rows,columns="period top buffer frequency policy fill date nav benchmark cash holdings level exposure buys sells turnover".split())
df.to_csv(out/"daily.csv",index=False)
pd.DataFrame(issues,columns="period top buffer frequency policy fill date ticker issue".split()).to_csv(out/"issues.csv",index=False)
def stats(g):
 a=g.nav.to_numpy();b=g.benchmark.to_numpy();r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=a/np.maximum.accumulate(np.r_[1.,a])[1:]-1
 return pd.Series(dict(days=len(g),ret=(a[-1]-1)*100,bm=(b[-1]-1)*100,excess=(a[-1]-b[-1])*100,dd=dd.min()*100,sharpe=r.mean()/r.std()*np.sqrt(252) if r.std()>0 else np.nan,calmar=(a[-1]**(252/len(a))-1)/abs(dd.min()) if dd.min()<0 else np.nan,cash=g.cash.mean()*100,holdings=g.holdings.mean(),buys=g.buys.sum(),sells=g.sells.sum(),turnover=g.turnover.sum(),missing_risk=g.level.isna().sum()))
keys=["period","top","buffer","frequency","policy","fill"]
s=df.groupby(keys).apply(stats,include_groups=False).reset_index();s.to_csv(out/"summary.csv",index=False)
print("OPEN LIMIT COMPARISON",s.to_string(index=False),flush=True)
print("BLOCKED ORDERS",pd.DataFrame(issues,columns="period top buffer frequency policy fill date ticker issue".split()).groupby(["period","top","fill","issue"]).size().to_string(),flush=True)
print("LIMITATIONS prior close proxy; official reference prices unavailable; full-day locked sell proxy retained; zero costs; raw prices; current universe",flush=True)

base=s[(s.top==5)&(s.fill=="open_limit_skip")&(s.period=="2025-01-02_2026-12-02")]
assert len(base)==1 and abs(float(base.ret.iloc[0])-190.964613)<.00001,base
print("C1 BASELINE VERIFIED; same_close_ideal_signal uses final close and full-day volume, LOOKAHEAD, not executable; next_close uses previous completed session signal",flush=True)
