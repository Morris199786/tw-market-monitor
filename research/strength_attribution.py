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

out=pathlib.Path("strength_attribution_output");out.mkdir(exist_ok=True)
from decimal import Decimal, ROUND_FLOOR
MA={w:C.rolling(w,min_periods=w).mean() for w in (5,10)}
rows=[]; trades=[]; issues=[]; durations=[]; pnl=[]; stop_events=[]; positions=[]
def run(start,end,w,redistribute,recycle_blocked=False,stop=0,stop_mode="override"):
 label=start+"_"+end; strategy=f"{'rank' if w==0 else 'ma'+str(w)}_{'add' if redistribute else 'cash'}"
 if recycle_blocked:strategy+='_blocked_add'
 strategy+=f'_sl{int(stop*100)}_{stop_mode}' if stop else '_no_stop'
 cash=1.;hold={};marks={};entered={};cost={};pending=set();blocked_reentry=set();stop_count=0
 for step,i in enumerate(i for i,d in enumerate(dates) if start<=d<=end and i>0):
  d,sig=dates[i],dates[i-1]; top=orders[sig][:5]; desired=set(top)
  if step==0:baseidx=idx.iloc[i-1]
  for k in hold:
   if pd.notna(O.at[d,k]):marks[k]=float(O.at[d,k])
  equity=cash+sum(q*marks[k] for k,q in hold.items())
  def allowed(k,side):
   op=O.at[d,k];prev=C.at[sig,k]
   if pd.isna(op):return False
   if pd.notna(prev):
    ret=op/prev-1
    if pd.notna(H.at[d,k]) and pd.notna(L.at[d,k]) and abs(H.at[d,k]-L.at[d,k])<1e-8:
     if (side=="buy" and ret>=.09) or (side=="sell" and ret<=-.09):return False
    if side=="buy":
     upper=Decimal(str(float(prev)))*Decimal("1.1")
     tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
     limit=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
     if op>=limit-1e-7:return False
   return True
  buys=sells=adds=0;turn=0.;proceeds=0.;stopped=[]
  blocked_reentry.intersection_update(desired)
  hits={k for k in hold if stop and pd.notna(C.at[sig,k]) and C.at[sig,k]<=cost[k]/hold[k]*(1-stop)}
  if stop_mode=="override":pending.update(hits)
  else:pending.update(hits-desired)
  for k in sorted(set(hold)-desired | pending):
   if k not in pending:
    if stop and stop_mode=="gate":continue
    if w and (pd.isna(C.at[sig,k]) or pd.isna(MA[w].at[sig,k]) or C.at[sig,k]>=MA[w].at[sig,k]):continue
   if not allowed(k,"sell"):
    issues.append((label,strategy,d,k,"blocked_sell"));continue
   basis=cost[k];qty=hold[k];amt=hold.pop(k)*marks.pop(k);cost.pop(k);cash+=amt;proceeds+=amt;turn+=amt;sells+=1
   pnl.append((label,strategy,d,k,amt-basis,amt/basis-1,False))
   if k in pending:
    pending.remove(k);blocked_reentry.add(k);stop_count+=1;stopped.append(k)
    stop_events.append((label,strategy,d,k,dates[entered[k]],basis/qty,float(C.at[sig,k]),amt/qty,amt/basis-1,amt))
    issues.append((label,strategy,d,k,"stop_exit"))
   durations.append((label,strategy,k,dates[entered[k]],d,i-entered.pop(k),False))
   trades.append((label,strategy,d,k,"sell",amt))
  retained=list(sorted(hold))
  # Rank-priority slots, do not substitute lower ranks after blocked entry.
  slots=max(0,5-len(hold))
  candidates=[k for k in top if k not in hold and k not in blocked_reentry][:slots]
  eligible=[]
  for k in candidates:
   if allowed(k,"buy"):eligible.append(k)
   else:issues.append((label,strategy,d,k,"blocked_buy"))
  # Reserve a full target for blocked candidates; prioritize new positions.
  target=equity/5
  per=min(target,cash/len(candidates)) if candidates else 0.
  # Original rank/C baseline allocated only across tradable candidates.
  if not redistribute and w==0:
   eligible=[k for k in top if k not in hold and k not in blocked_reentry and allowed(k,"buy")]
   per=min(target,cash/len(eligible)) if eligible else 0.
  spent_new=0.
  for k in sorted(eligible):
   amt=min(per,cash)
   if amt<=1e-12:continue
   op=float(O.at[d,k]);hold[k]=amt/op;cost[k]=amt;marks[k]=op;entered[k]=i;cash-=amt;spent_new+=amt;turn+=amt;buys+=1
   trades.append((label,strategy,d,k,"buy",amt))
  # Only actual sale proceeds in excess of all replacement target allocations are recycled.
  # Do not use prior cash or cash reserved for an unfilled slot. Equal dollar add to existing positions.
  if redistribute and candidates:
   surplus=max(0.,proceeds-target*len(candidates)) if len(eligible)==len(candidates) or recycle_blocked else 0.
   blocked_budget=per*sum(1 for k in candidates if k not in eligible and pd.notna(O.at[d,k]) and pd.notna(C.at[sig,k]) and O.at[d,k]/C.at[sig,k]-1>=.09) if recycle_blocked else 0.
   excess=min(cash,surplus+blocked_budget)
   if retained and excess>1e-12:
    addable=[k for k in retained if k not in pending and allowed(k,'buy')]
    share=excess/len(addable) if addable else 0.
    for k in addable:
     op=float(O.at[d,k]);amt=min(share,cash);hold[k]+=amt/op;cost[k]+=amt;marks[k]=op;cash-=amt;turn+=amt;adds+=1
     trades.append((label,strategy,d,k,"add",amt))
  for k in hold:
   if pd.notna(C.at[d,k]):marks[k]=float(C.at[d,k])
   else:issues.append((label,strategy,d,k,"missing_mark"))
   if jump.at[d,k]:issues.append((label,strategy,d,k,"raw_jump"))
  nav=cash+sum(q*marks[k] for k,q in hold.items())
  assert cash>=-1e-9 and nav>0
  if w or redistribute:assert len(hold)<=5
  for k in hold:positions.append((label,strategy,d,k,hold[k]*marks[k]/nav,hold[k]*marks[k]-cost[k]))
  rows.append((label,strategy,d,nav,idx.loc[d]/baseidx,cash/nav,len(hold),buys,sells,adds,turn/equity))
 for k in hold:
  durations.append((label,strategy,k,dates[entered[k]],d,i-entered[k]+1,True))
  pnl.append((label,strategy,d,k,hold[k]*marks[k]-cost[k],hold[k]*marks[k]/cost[k]-1,True))
for start,end in [("2025-01-02","2026-12-02"),("2025-01-02","2025-12-31"),("2026-01-01","2026-12-02")]:
 for w,add,sl in ((0,False,0),(10,False,0),(10,True,0),(10,True,.10),(10,True,.15)):
  run(start,end,w,add,stop=sl)
df=pd.DataFrame(rows,columns="period strategy date nav benchmark cash holdings buys sells adds turnover".split())
df.to_csv(out/"daily.csv",index=False)
dur=pd.DataFrame(durations,columns="period strategy ticker entry exit_or_end sessions open".split());dur.to_csv(out/"durations.csv",index=False)
pd.DataFrame(trades,columns="period strategy date ticker action value".split()).to_csv(out/"trades.csv",index=False)
pd.DataFrame(issues,columns="period strategy date ticker issue".split()).to_csv(out/"issues.csv",index=False)
summary=[]
for (period,strategy),g in df.groupby(["period","strategy"]):
 a=g.nav.to_numpy();b=g.benchmark.to_numpy();r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=a/np.maximum.accumulate(np.r_[1.,a])[1:]-1
 dur0=dur[(dur.period==period)&(dur.strategy==strategy)&~dur.open]
 summary.append(dict(period=period,strategy=strategy,days=len(g),ret=(a[-1]-1)*100,bm=(b[-1]-1)*100,dd=dd.min()*100,sharpe=r.mean()/r.std()*np.sqrt(252),calmar=(a[-1]**(252/len(a))-1)/abs(dd.min()),cash=g.cash.mean()*100,holdings=g.holdings.mean(),buys=g.buys.sum(),sells=g.sells.sum(),adds=g.adds.sum(),avg_hold=dur0.sessions.mean(),max_hold=dur0.sessions.max(),turnover=g.turnover.sum()))
s=pd.DataFrame(summary);s.to_csv(out/"summary.csv",index=False)
print("STOP COMPARISON",s.to_string(index=False),flush=True)
print("STOP COUNTS",pd.DataFrame(issues,columns="period strategy date ticker issue".split()).query("issue == 'stop_exit'").groupby(["period","strategy"]).size().to_string(),flush=True)
print("LIMITATIONS: raw prices and prior-close price limit proxy; no costs; current universe; annual runs reset capital; MA requires close below average AND outside top5; blocked entry cash redistributed only to tradable prior holdings; no prior holdings means cash",flush=True)

# All forward observations must finish inside the same calendar-year research window.
end_date="2026-12-02"
signals=[];overlap=[]
for i,d in enumerate(dates):
 if not ("2025-01-02"<=d<=end_date) or i==0:continue
 top=orders[d][:5]; prev=orders[dates[i-1]][:5]
 if len(top)==5 and len(prev)==5:
  overlap.append((d,len(set(top)&set(prev))))
 for k in top:
  if k in prev:continue
  if i+1>=len(dates):continue
  op=O.at[dates[i+1],k];pc=C.at[d,k]
  if pd.isna(op) or pd.isna(pc):continue
  upper=Decimal(str(float(pc)))*Decimal("1.1")
  tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
  if op>=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)-1e-7:continue
  for h in (1,3,5,10,20):
   if i+h>=len(dates):continue
   e=dates[i+h]
   if e[:4]!=d[:4] or e>end_date or jump.loc[dates[i+1]:e,k].any():continue
   if pd.isna(C.at[e,k]):continue
   ret=float(C.at[e,k]/op-1)
   bm=float(idx.loc[e]/idx.loc[d]-1)
   signals.append((d,k,h,ret,ret-bm))
sg=pd.DataFrame(signals,columns="date ticker horizon ret excess".split());sg["year"]=sg.date.str[:4]
sg.to_csv(out/"forward_returns.csv",index=False)
ov=pd.DataFrame(overlap,columns=["date","overlap"]);ov["year"]=ov.date.str[:4]
print("TOP5 OVERLAP",ov.groupby("year").overlap.agg(["count","mean"]).to_string(),flush=True)
print("ENTRY FORWARD RETURNS",sg.groupby(["year","horizon"]).agg(n=("ret","size"),mean=("ret","mean"),median=("ret","median"),win=("ret",lambda x:(x>0).mean()),excess=("excess","mean")).to_string(),flush=True)
# Independent annual portfolios: monthly changes, not reset monthly.
annual=df[df.period.isin(["2025-01-02_2025-12-31","2026-01-01_2026-12-02"])].copy()
annual["month"]=annual.date.str[:7]
m=annual.groupby(["period","strategy","month"])[["nav","benchmark"]].last()
m=m/m.groupby(level=[0,1]).shift().fillna(1)-1
print("MONTHLY RETURNS",m.nav.unstack("strategy").mul(100).round(2).to_string(),flush=True)
m.to_csv(out/"monthly.csv")
p=pd.DataFrame(pnl,columns="period strategy date ticker pnl ret open".split());p.to_csv(out/"position_pnl.csv",index=False)
t=pd.DataFrame(trades,columns="period strategy date ticker action value".split())
ev=pd.DataFrame(stop_events,columns="period strategy date ticker entry cost signal_close sell_price realized_return proceeds".split())
ev.to_csv(out/"stop_events.csv",index=False)
print("2026 SL15 EVENTS",ev[(ev.period=="2026-01-01_2026-12-02")&(ev.strategy=="ma10_add_sl15_override")].to_string(index=False),flush=True)
for yr,period in (("2025","2025-01-02_2025-12-31"),("2026","2026-01-01_2026-12-02")):
 for st in ("rank_cash_no_stop","ma10_add_no_stop","ma10_add_sl15_override"):
  g=p[(p.period==period)&(p.strategy==st)].groupby("ticker").pnl.sum().sort_values(ascending=False)
  print("PNL",yr,st,"TOP",g.head(8).to_dict(),"BOTTOM",g.tail(5).to_dict(),flush=True)
  net=g.sum();expected=float(annual[(annual.period==period)&(annual.strategy==st)].nav.iloc[-1]-1)
  assert abs(net-expected)<1e-8,(net,expected)
  print("PNL CHECK",net,expected,flush=True)
for row in ev[(ev.period=="2026-01-01_2026-12-02")&(ev.strategy=="ma10_add_sl15_override")].itertuples():
 g=t[(t.period==row.period)&(t.strategy==row.strategy)&(t.date==row.date)&t.action.isin(["buy","add"])]
 print("STOP DAY BUYS",row.date,row.ticker,g[["ticker","action","value"]].to_dict("records"),flush=True)
pd.DataFrame(positions,columns="period strategy date ticker weight unrealized".split()).to_csv(out/"positions.csv",index=False)
