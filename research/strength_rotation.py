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
out=pathlib.Path("strength_rotation_output");out.mkdir(exist_ok=True)
allrows=[];trades=[];issues=[]
def run(start,end,n,policy):
 label=start+"_"+end
 cash=1.;hold={};marks={};rows=[]
 ix=[i for i,d in enumerate(dates) if start<=d<=end and i>0]
 if not ix:return
 baseidx=idx.iloc[ix[0]-1]
 for i in ix:
  d=dates[i];sig=dates[i-1];desired=set(orders[sig][:n] if n else orders[sig])
  # Mark overnight using known open; missing quote carries last close, no imaginary trade.
  for k in list(hold):
   op=O.at[d,k]
   if pd.notna(op):marks[k]=float(op)
  for k in sorted(set(hold)-desired):
   op=O.at[d,k]
   if pd.isna(op):
    issues.append((label,n,policy,d,k,"missing_sell_open"));continue
   cash+=hold.pop(k)*float(op);marks.pop(k,None);trades.append((label,n,policy,d,k,"sell",float(op)))
  equity=cash+sum(q*marks[k] for k,q in hold.items())
  # Optional equal-weight daily rebalancing sensitivity; primary never sells continuing names.
  if policy=="rebalance":
   target=equity/(n or max(1,len(desired)))
   for k in sorted(set(hold)&desired):
    op=O.at[d,k]
    if pd.notna(op) and hold[k]*op>target:
     q=hold[k]-target/op;cash+=q*op;hold[k]-=q
   candidates=sorted(desired)
  else:
   candidates=sorted(desired-set(hold))
  # Target allocation preserves idle cash when fewer than N qualify; no forced replenishment.
  target=equity/(n or max(1,len(desired)))
  requests={}
  for k in candidates:
   op=O.at[d,k]
   if pd.isna(op):
    issues.append((label,n,policy,d,k,"missing_buy_open"));continue
   amount=max(0,target-hold.get(k,0)*op)
   if amount>0:requests[k]=amount
  scale=min(1.,cash/sum(requests.values())) if requests else 0.
  for k,amt in requests.items():
   op=float(O.at[d,k]);spent=amt*scale
   if spent<=1e-12:continue
   hold[k]=hold.get(k,0)+spent/op;marks[k]=op;cash-=spent
   trades.append((label,n,policy,d,k,"buy",op))
  for k in hold:
   close=C.at[d,k]
   if pd.notna(close):marks[k]=float(close)
   else:issues.append((label,n,policy,d,k,"missing_close_mark"))
   if jump.at[d,k]:issues.append((label,n,policy,d,k,"raw_price_jump"))
  nav=cash+sum(q*marks[k] for k,q in hold.items())
  assert cash>=-1e-9 and nav>0
  rows.append((label,n,policy,d,sig,nav,idx.loc[d]/baseidx,cash/nav,len(hold),len(desired),len(set(hold)&desired)))
 allrows.extend(rows)
for start,end in [("2025-01-02","2026-12-31"),("2025-01-02","2025-12-31"),("2026-01-01","2026-12-31")]:
 for n in (5,10,20,30,0):
  for policy in ("retain","rebalance"):run(start,end,n,policy)
df=pd.DataFrame(allrows,columns="start top policy date signal nav benchmark cash_weight holdings target_count matching".split())
# Separate continuous vs calendar 2025 run shares a start label; use run end label by avoiding duplicate prefix.
# Rebuild below with distinct start labels in output.
df.to_csv(out/"daily.csv",index=False)
pd.DataFrame(trades,columns="start top policy date ticker action open".split()).to_csv(out/"trades.csv",index=False)
pd.DataFrame(issues,columns="start top policy date ticker issue".split()).to_csv(out/"issues.csv",index=False)
def summarize(g):
 a=g.nav.to_numpy();b=g.benchmark.to_numpy()
 return pd.Series(dict(days=len(g),last=g.date.iloc[-1],return_pct=(a[-1]-1)*100,benchmark_pct=(b[-1]-1)*100,excess_pp=(a[-1]-b[-1])*100,maxdd_pct=(np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:])-1)*100,benchmark_dd_pct=(np.min(b/np.maximum.accumulate(np.r_[1.,b])[1:])-1)*100,avg_cash_pct=g.cash_weight.mean()*100,avg_holdings=g.holdings.mean()))
s=df.groupby(["start","top","policy"],sort=False).apply(summarize,include_groups=False).reset_index()
s.to_csv(out/"summary.csv",index=False)
print("ROTATION SUMMARY",s.to_string(index=False))
print("ISSUES",pd.DataFrame(issues,columns="start top policy date ticker issue".split()).groupby("issue").size().to_string())
print("LIMITATIONS zero costs, open fills assumed even at limits, raw prices, current universe survivorship, missing marks carried; benchmark prior close to final close")
