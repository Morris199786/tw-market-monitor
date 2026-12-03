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

out=pathlib.Path("strength_frequency_output");out.mkdir(exist_ok=True)
risk={r["date"]:r for r in read(pathlib.Path("strength_deep_output/risk.json"))}
# Predefined exposure policies. Unknown signal: cash for risk-controlled strategies.
policies={"none":[1,1,1,1],"red_exit":[1,1,1,0],"orange_red_exit":[1,1,0,0],"graded":[1,.75,.5,0],"red_half":[1,1,1,.5]}
rows=[];issues=[]
def run(start,end,n,buffer,frequency,policy,fill,phase):
 label=start+"_"+end
 cash=1.;hold={};marks={};desired=set();prev_level=None;prev_exposure=1.
 for step,i in enumerate(i for i,d in enumerate(dates) if start<=d<=end and i>0):
  d,sig=dates[i],dates[i-1];order=orders[sig]
  level=risk.get(sig,{}).get("level")
  exposure=1. if policy=="none" else policies[policy][level] if level is not None else 0.
  if step==0:baseidx=idx.iloc[i-1]
  if step==0 or (step-phase)%frequency==0 or exposure!=prev_exposure:
   # Retain a held stock until it falls below N+buffer, while enforcing maximum N.
   keep=[k for k in order[:n+buffer] if k in hold][:n]
   desired=set((keep+[k for k in order if k not in keep])[:n])
  if exposure==0:desired=set()
  # Open marks, then sell removed stocks. No use of future close for selection.
  for k in hold:
   if pd.notna(O.at[d,k]):marks[k]=float(O.at[d,k])
  buys=sells=turn=0
  def allowed(k,side):
   op=O.at[d,k]
   if pd.isna(op):return False
   if fill=="limit_proxy" and pd.notna(H.at[d,k]) and pd.notna(L.at[d,k]) and abs(H.at[d,k]-L.at[d,k])<1e-8 and pd.notna(C.at[sig,k]):
    ret=op/C.at[sig,k]-1
    if (side=="buy" and ret>=.09) or (side=="sell" and ret<=-.09):return False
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
   amt=max(0,target-hold.get(k,0)*float(O.at[d,k]))
   if amt>0:requests[k]=amt
  budget=max(0,min(cash,equity*exposure-invested))
  scale=min(1,budget/sum(requests.values())) if requests else 0
  for k,amt in requests.items():
   spent=amt*scale
   if spent<=1e-12:continue
   op=float(O.at[d,k]);hold[k]=hold.get(k,0)+spent/op;marks[k]=op;cash-=spent;turn+=spent;buys+=1
  for k in hold:
   if pd.notna(C.at[d,k]):marks[k]=float(C.at[d,k])
   else:issues.append((label,n,buffer,frequency,policy,fill,d,k,"missing_mark"))
   if jump.at[d,k]:issues.append((label,n,buffer,frequency,policy,fill,d,k,"raw_jump"))
  nav=cash+sum(q*marks[k] for k,q in hold.items())
  assert cash>=-1e-9 and nav>0
  rows.append((d,nav,idx.loc[d]/baseidx,cash/nav,buys,sells,turn/equity))
  prev_exposure=exposure

# Evaluate all calendar phases; first trade is always on first session.
import csv
results=[]
for start,end in [("2025-01-02","2025-12-31"),("2026-01-01","2026-12-02"),("2025-01-02","2026-12-02")]:
 for n in (3,5,8,10):
  for frequency in range(1,11):
   for policy in policies:
    for fill in ("ideal","limit_proxy"):
     for phase in range(frequency):
      rows.clear();issues.clear()
      run(start,end,n,0,frequency,policy,fill,phase)
      a=np.array([r[1] for r in rows]);b=rows[-1][2]
      dd=float((a/np.maximum.accumulate(np.r_[1.,a])[1:]-1).min())
      ret=float(a[-1]-1)
      results.append(dict(period=start+"_"+end,top=n,frequency=frequency,policy=policy,fill=fill,phase=phase,days=len(a),ret=ret*100,bm=(b-1)*100,dd=dd*100,calmar=(a[-1]**(252/len(a))-1)/abs(dd) if dd<0 else 0,turnover=sum(r[6] for r in rows),buys=sum(r[4] for r in rows),sells=sum(r[5] for r in rows)))
   print("PROGRESS",start,end,n,frequency,flush=True)
   pd.DataFrame(results).to_csv(out/"phase_results.csv",index=False)
df=pd.DataFrame(results)
keys=["period","top","frequency","policy","fill"]
g=df.groupby(keys).agg(phases=("phase","count"),ret_mean=("ret","mean"),ret_min=("ret","min"),ret_max=("ret","max"),dd_worst=("dd","min"),dd_mean=("dd","mean"),calmar_mean=("calmar","mean"),calmar_min=("calmar","min"),turnover_mean=("turnover","mean"),bm=("bm","first")).reset_index()
g.to_csv(out/"frequency_summary.csv",index=False)
for (p,fill),v in g.groupby(["period","fill"]):
 print("TOP ROBUST",p,fill,v.sort_values("calmar_mean",ascending=False).head(15).to_string(index=False),flush=True)
 print("TOP5 RED EXIT",p,fill,v[(v.top==5)&(v.policy=="red_exit")].sort_values("frequency").to_string(index=False),flush=True)
