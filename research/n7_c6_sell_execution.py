import pathlib,os,json
PERIOD="2019-2026"
START,END_DATE,WARM="2019-01-02","2026-12-02","2018-11-01"
src=pathlib.Path('scripts/rebuild_ai_m7.py').read_text()
src=src.replace('idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()','idx=pd.Series(read(pathlib.Path("m7_historical_index.json"))).sort_index()')
src=src.replace('2024-11-01',WARM).replace('needed=[dates[i-1] for i,d in enumerate(dates) if i>0 and "2025-01-02"<=d<=END]','needed=[dates[i-1] for i,d in enumerate(dates) if i>0 and "2019-01-02"<=d<=END]')
# Reject unverified corporate terms rather than inventing share ratios.
import json
ev=json.loads(pathlib.Path("evidence/event_evidence.json").read_text())
manual=json.loads(pathlib.Path("research/strength_foundation_manual_evidence.json").read_text())
import math
def valid_ratio(x):
 try:
  n=float(str(x).replace(",",""))
  return math.isfinite(n) and n>0
 except (ValueError,TypeError):
  return False
known={(x["date"],x["ticker"]) for x in manual if valid_ratio(x.get("ratio"))}
unverified=sorted({x["event"]["ticker"] for x in ev if ("reduction" in x["event"]["source"] or "par" in x["event"]["source"]) and (x["event"]["date"],x["event"]["ticker"]) not in known})
print("PROVISIONAL_EXCLUDED_RESTRUCTURES",unverified,flush=True)
src=src.replace('ids=read(pathlib.Path("research/m7_universe.json"))','ids=[k for k in read(pathlib.Path("research/m7_universe.json")) if k not in '+repr(unverified)+']')
marker='metrics,rows,snapshots,journal,decisions=simulate(p,'
assert marker in src
exec(compile(src[:src.index(marker)],'baseline','exec'))
N=sum(START<=d<=END_DATE for d in dates)
print('CONTINUOUS_DAYS',N,flush=True)
args=(p,"hybrid",.6,.0625,1.2,.4,55,True,True)
base=None
start=src.index('def simulate(')
stop=src.index('signals=read(',start)
fn=src[start:stop]
def replace(old,new):
 global fn
 assert fn.count(old)==1,old
 fn=fn.replace(old,new)
replace(' def sell(k, fraction=1., forced=False):',''' def lot_count(x):
  return int(np.floor(x+(.5 if rounding=="nearest" else 0)+1e-9))
 def sell(k, fraction=1., forced=False, hard_trim=False):''')
replace('  q=hold[k]*fraction;g=q*marks[k];cost=fee(g)+g*.003','''  if fraction<1-1e-10:
   wanted=hold[k]*fraction*20000
   count=int(np.ceil(wanted-1e-9)) if hard_trim else lot_count(wanted)
   q=min(hold[k],count/20000)
   if q<1e-12:return
   fraction=q/hold[k]
  else:q=hold[k]
  g=q*marks[k];cost=fee(g)+g*.003''')
# Hard-cap partial sells use ceiling, irrespective of discretionary rounding.
replace('    if sellok[i,k] and fraction>1e-10:sell(k,fraction);excluded.add(k)\n  eq=equity() if financing else opening_equity','''    if sellok[i,k] and fraction>1e-10:sell(k,fraction,hard_trim=True);excluded.add(k)
  # Enforce the cap where executable, including fees.
  for k in sorted(list(hold),key=lambda k:(ranks[sig,k],ks[k]),reverse=True):
   if mv()<=2.5*equity()+1e-10:break
   if not sellok[i,k]:continue
   need=max(0,(mv()-2.5*equity())/(marks[k]*(1-2.5*.003399)))
   sell(k,min(1.,np.ceil(need*20000-1e-9)/20000/hold[k]),hard_trim=True)
   excluded.add(k)
  eq=equity() if financing else opening_equity''')
replace('   cost=fee(g);q=g/os[i,k];payment=g*(1-financing)+cost','''   px=os[i,k]
   unit=px/20000
   lots=lot_count(g/unit)
   cap_room=max(0,(2.5*equity()-mv())/(1+2.5*.000399)) if hard_cap else float("inf")
   lots=min(lots,int(np.floor(cap_room/unit+1e-9))) if hard_cap else lots
   while lots>0 and (lots*unit*(1-financing)+fee(lots*unit)>cash+1e-10 or (hard_cap and mv()+lots*unit>2.5*(equity()-fee(lots*unit))+1e-10)):
    lots-=1
   if lots<=0:continue
   q=lots/20000;g=q*px;cost=fee(g);payment=g*(1-financing)+cost''')

margin_fn=fn
fn=src[src.index('def simulate('):src.index('signals=read(',src.index('def simulate('))]
def replace(old,new):
 global fn
 assert fn.count(old)==1,old
 fn=fn.replace(old,new)
# Use a single-share trading unit, never fictional fractional shares.
replace('  q=hold[k]*fraction;g=q*marks[k];cost=fee(g)+g*.003','''  if fraction<1-1e-10:
   q=min(hold[k],np.floor(hold[k]*fraction*20000000+1e-9)/20000000)
   if q<=0:return
   fraction=q/hold[k]
  else:q=hold[k]
  g=q*marks[k];cost=fee(g)+g*.003''')
# Use actual post-sale equity, as in the financed M7; limit spending to cash including fees.
replace('  eq=equity() if financing else opening_equity','  eq=equity()')
replace('   cost=fee(g);q=g/os[i,k];payment=g*(1-financing)+cost','''   px=os[i,k]
   shares=int(np.floor(g/px*20000000+1e-9))
   while shares>0 and shares*px/20000000+fee(shares*px/20000000)>cash+1e-12:shares-=1
   if shares<=0:continue
   q=shares/20000000;g=q*px;cost=fee(g);payment=g+cost''')
# Preserve corporate-action price mark adjustment with or without financing.
replace('    if financing:marks[k]/=ev["ratio"]','    marks[k]/=ev["ratio"]')

cash_fn=fn
def risk_profile(trigger,release,floor,warning,warning_floor,recovery,confirm=3,delta_days=0,delta_trigger=0,delta_cut=0):
 arr=[];active=False;good=0;prev=1.;scores=[]
 for d in dates:
  if d not in signals:arr.append(prev);continue
  score=signals[d]["score"];scores.append(score)
  if score>=trigger:active=True;good=0
  elif active:
   good=good+1 if score<release else 0
   if good>=confirm:active=False
  if active:goal=floor
  elif warning is None:goal=1.
  else:goal=1-(1-warning_floor)*float(np.clip((score-warning)/(trigger-warning),0,1))
  if not active and delta_days and len(scores)>delta_days and score>=40 and score-scores[-1-delta_days]>=delta_trigger:goal=min(goal,1-delta_cut)
  prev=min(goal,prev+recovery) if goal>prev else goal
  arr.append(prev)
 return arr

results={}
# All selection features available by signal-day close; original eligibility stays fixed.
daily=C.pct_change(fill_method=None)
rng=(H-L).replace(0,np.nan)
clv=((rawC-L)/rng).clip(0,1)
wick=((H-np.maximum(O,rawC))/rng).clip(0,1)
pos=daily.gt(0).where(daily.notna())
neg=daily.lt(0).where(daily.notna())
upvol=V.where(daily>0,0).where(daily.notna())
dnvol=V.where(daily<0,0).where(daily.notna())
vratio=upvol.rolling(10,min_periods=10).sum()/(upvol+dnvol).rolling(10,min_periods=10).sum().replace(0,np.nan)
gain=daily.clip(lower=0)
concentration=gain.rolling(20,min_periods=20).max()/gain.rolling(20,min_periods=20).sum().replace(0,np.nan)
ma20df=C.rolling(20,min_periods=20).mean()
features={
 "up10":pos.rolling(10,min_periods=10).mean(),
 "up20":pos.rolling(20,min_periods=20).mean(),
 "concentration":-concentration,
 "segment":np.minimum(np.minimum(C/C.shift(5)-1,C.shift(5)/C.shift(10)-1),C.shift(10)/C.shift(15)-1),
 "drawdown":(C/C.rolling(20,min_periods=20).max()-1).rolling(5,min_periods=5).min(),
 "closepos":clv,
 "closepos3":clv.rolling(3,min_periods=2).mean(),
 "wick3":-wick.rolling(3,min_periods=2).mean(),
 "volumequality":vratio,
 "signedvolume":((2*clv-1)*V).rolling(5,min_periods=4).sum()/V.rolling(5,min_periods=4).sum().replace(0,np.nan),
 "slope20":ma20df/ma20df.shift(5)-1,
 "eff20":eff,
 "downvol":-daily.clip(upper=0).rolling(20,min_periods=20).std(),
 "accel":-(r5-(C.shift(5)/C.shift(10)-1)),
}
fr={k:rank(v.where(uu)).fillna(.5) for k,v in features.items()}
fr["composite"]=(fr["up20"]+fr["concentration"]+fr["closepos3"]+fr["volumequality"]+fr["slope20"])/5
quality_arrays={k:v.to_numpy() for k,v in features.items()}
base_orders,base_ranks,*base_tail=variants["J1"]
selection={"BASE":(base_orders,base_ranks)}
def build_order(label,scores):
 arr=scores.where(uu).to_numpy()
 orders0=[];ranks0=np.full(cs.shape,9999,dtype=np.int16)
 for i,row in enumerate(arr):
  eligible0=np.flatnonzero(np.isfinite(row))
  ordered=eligible0[np.argsort(-row[eligible0],kind="stable")].tolist()
  orders0.append(ordered)
  for j,k in enumerate(ordered,1):ranks0[i,k]=j
 selection[label]=(orders0,ranks0)
for key in ("volumequality","slope20","closepos3","wick3","eff20","concentration","signedvolume","composite"):
 for w in (.025,.05,.075,.10,.15,.20):
  build_order(f"Q_{key}_{w*100:g}",(1-w)*sc+w*fr[key])
weak=(fr["volumequality"]<.25).astype(int)+(fr["closepos3"]<.25).astype(int)+(fr["slope20"]<.25).astype(int)
for threshold in (1,2,3):
 for penalty in (.025,.05,.10,.20):
  build_order(f"P{threshold}_{penalty*100:g}",sc-penalty*(weak>=threshold))
for cutoff in (.15,.25,.35):
 for penalty in (.05,.10,.20):
  weak2=(fr["volumequality"]<cutoff).astype(int)+(fr["closepos3"]<cutoff).astype(int)+(fr["slope20"]<cutoff).astype(int)
  build_order(f"COUNT{cutoff*100:g}_{penalty*100:g}",sc-penalty*weak2/3)
# Price experiments use open-planned orders, no use of intraday information to allocate funds or choose names.
# Fixed prior-reference limit, known before the opening auction.
limit_offsets=[-5,-4,-3,-2.5,-2,-1.5,-1,-.5,0,.5,1,1.5,2,2.5,3,3.5,4,5,6,7,8,9]
price_cases=[f"H{x:g}" for x in limit_offsets]
# Separate ordinary rank exits from stop, tactical, margin and market-risk exits.
sell_specs={"S0":None}
for offset in (-.005,-.01,-.015,-.02,-.025,-.03,-.04,-.05):
 for fallback in ("CLOSE","NEXT"):
  sell_specs[f"R{abs(offset)*100:g}_{fallback}"]=(offset,fallback)
# Close-only and half-open half-close benchmarks are additional research comparisons.
sell_specs["CLOSE"]=(None,"CLOSE")
sell_specs["HALF"]=(None,"HALF")
research_cases=["BASE","F_BASE","F_BASE@H2.5"]+[prefix+"#"+spec for prefix in ("BASE","F_BASE@H2.5") for spec in sell_specs if spec!="S0"]
from decimal import Decimal, ROUND_CEILING
exit_audit=[]
def sell_limit(i,k,offset):
 ref=scs[i-1,k]/adjmult[i,k]
 if not np.isfinite(ref) or ref<=0:return None
 px=ref*(1+offset)
 tick=Decimal("0.01" if px<10 else "0.05" if px<50 else "0.1" if px<100 else "0.5" if px<500 else "1" if px<1000 else "5")
 lim=float((Decimal(str(px))/tick).to_integral_value(rounding=ROUND_CEILING)*tick)
 bounds=limits.get((dates[i],ks[k]))
 if bounds:
  if lim>bounds[0]+1e-8:return None
  lim=max(lim,bounds[1])
 return lim
def sell_close(i,k):
 px=cs[i,k]
 if not np.isfinite(px) or px<=0 or not np.isfinite(hs[i,k]) or not np.isfinite(ls[i,k]) or hs[i,k]<=ls[i,k]:return None
 bounds=limits.get((dates[i],ks[k]))
 if bounds and px<=bounds[1]+1e-8:return None
 if not bounds:
  ref=scs[i-1,k]/adjmult[i,k]
  if np.isfinite(ref) and ref>0:
   floor=ref*.9
   tick=Decimal("0.01" if floor<10 else "0.05" if floor<50 else "0.1" if floor<100 else "0.5" if floor<500 else "1" if floor<1000 else "5")
   lower=float((Decimal(str(floor))/tick).to_integral_value(rounding=ROUND_CEILING)*tick)
   if px<=lower+1e-8:return None
 return px
def parse_case(case0):
 case0=case0.split('#')[0]
 early=case0.startswith("F_")
 if early:case0=case0[2:]
 parts=case0.split("@")
 return early,parts[0],parts[1] if len(parts)>1 else "OPEN"
ma20=ma20df.to_numpy()
def close_fill(i,k):
 px=cs[i,k]
 # Conservative: exclude one-price sessions and closing limit-up, including known exchange limits.
 if not np.isfinite(px) or px<=0 or not np.isfinite(hs[i,k]) or not np.isfinite(ls[i,k]) or hs[i,k]<=ls[i,k]:return None
 lim=limits.get((dates[i],ks[k]))
 if lim and px>=lim[0]-1e-7:return None
 if not lim and np.isfinite(cs[i-1,k]):
  upper=Decimal(str(cs[i-1,k]))*Decimal("1.1")
  tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
  if px>=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)-1e-7:return None
 return px
def round_limit(px):
 tick=Decimal("0.01" if px<10 else "0.05" if px<50 else "0.1" if px<100 else "0.5" if px<500 else "1" if px<1000 else "5")
 return float((Decimal(str(px))/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
def preopen_limit(i,k,mode0):
 # Use prior raw close in normal sessions; adjust reference only for effective
 # corporate actions using the ex-date adjustment factor (not future returns).
 prev=scs[i-1,k]/adjmult[i,k]
 if not np.isfinite(prev) or prev<=0:return None
 lim=round_limit(prev*(1+float(mode0[1:])/100))
 bounds=limits.get((dates[i],ks[k]))
 if bounds:
  if lim<bounds[1]-1e-8:return None
  lim=min(lim,bounds[0])
 return lim if lim>0 else None
def entry_orders(i,k,mode0):
 op=os[i,k]
 if not np.isfinite(op) or op<=0:return []
 if mode0=="OPEN":return [(1.,op)] if buyok[i,k] else []
 lim=preopen_limit(i,k,mode0)
 if lim is None:return []
 # Equal-at-open requires a later strict penetration to avoid assuming queue priority.
 if op<lim-1e-8 and buyok[i,k]:return [(1.,op)]
 if np.isfinite(ls[i,k]) and np.isfinite(hs[i,k]) and ls[i,k]<lim-1e-8 and hs[i,k]>ls[i,k]:
  return [(1.,lim)]
 return []
# Order audit across actual intended portfolio orders, including no-fill cases.
order_audit=[]
feature_rows=[]
def trade_stats(snap,journal):
 # Match full holding cycles; partial exits remain in the same cycle.
 active={};closed=[];byday={}
 for t in journal:byday.setdefault(t["date"],[]).append(t)
 for x in snap:
  for t in byday.get(x["date"],[]):
   k=t["ticker"]
   if t["kind"]=="buy":
    q=active.setdefault(k,dict(buy=0.,net=0.,peak=0.,trail=False,signal=dates.get_loc(t["date"])-1,entry_date=t["date"]))
    q["buy"]+=t["gross"];q["net"]-=t["gross"]+t["fee"]
   elif k in active:
    q=active[k];q["net"]+=t["gross"]-t["fee"]-t["tax"]-t["interest"]
    q["trail"]|=t.get("reason")=="trailing"
    if t["kind"]=="sell":
     ret=q["net"]/q["buy"]*100;peak=max(q["peak"],ret);closed.append((ret,q["net"],peak,q["trail"]))
     if weight_case=="BASE":
      sig0=q["signal"];k0=ki[k]
      group="G1" if ret<0 and peak<=0 else "G2" if ret<0 else "G3" if ret<20 else "G4"
      feature_rows.append(dict(model=case,year=int(q["entry_date"][:4]),ticker=k,entry=q["entry_date"],group=group,ret=ret,net=q["net"],rank=int(base_ranks[sig0,k0]),**{name:float(v[sig0,k0]) for name,v in quality_arrays.items()}))
     del active[k]
  for p in x["positions"]:
   k=p["ticker"]
   if k in active:
    q=active[k];g=p["shares"]*p["mark"]
    q["peak"]=max(q["peak"],(q["net"]+g-max(20,g*.000399)-g*.003-p["accrued"])/q["buy"]*100)
 return dict(loss5_15=sum(int(-15<=z[0]<-5) for z in closed),loss_over15=sum(int(z[0]<-15) for z in closed),loss5_15_amount=sum(max(0,-z[1]) for z in closed if -15<=z[0]<-5),never_profitable_loss=sum(int(z[0]<0 and z[2]<=0) for z in closed),closed=len(closed),wins=sum(int(z[1]>0) for z in closed),profits=sum(max(0,z[1]) for z in closed),losses=sum(max(0,-z[1]) for z in closed),giveback=sum(z[2]-z[0] for z in closed),peak20=sum(int(z[2]>=20) for z in closed),peak20low=sum(int(z[2]>=20 and z[0]<=5) for z in closed),bigwins=sum(int(z[0]>=50) for z in closed),trail_closed=sum(int(z[3]) for z in closed))
adv20=V.shift(1).rolling(20,min_periods=10).mean().to_numpy()
rounding="floor"
import re
for model in ("M7","Cash A"):
 for capital in (6000000,):
  initial_capital=capital
  variant=re.sub(r"\b20000000\b",str(capital),margin_fn if model=="M7" else cash_fn)
  if model=="M7":variant=re.sub(r"\b20000\b",str(capital//1000),variant)
  # All cases share identical transaction engine and baseline data.
  def patch(code,old,new):
   assert code.count(old)==1,old
   return code.replace(old,new)
  variant=patch(variant,' cash=1.;hold=', ' red_active=False;red_good=0;recovery_until=-1;extras=set();extra_buys=0;extra_turnover=0.;cash=1.;hold=')
  variant=patch(variant,'  e=profile[sig];order=ordr[sig];top=set(order[:n])', '''  e=profile[sig];order=ordr[sig];top=set(order[:n])
  score_today=signals[dates[sig]]["score"]
  if score_today>=70:
   red_active=True;red_good=0;recovery_until=-1
  elif red_active:
   red_good=red_good+1 if score_today<50 else 0
   if red_good>=3:
    red_active=False;recovery_until=i+case_window-1
  rise=e-prev
  trigger=(case_trigger=="rise" and rise>=case_threshold-1e-10) or (case_trigger=="recovery" and i<=recovery_until and not red_active and rise>1e-12) or (case_trigger=="gap" and i<=recovery_until and not red_active and e-mv()/max(equity(),1e-12)>=case_threshold-1e-10)
  if not navs:trigger=False''')
  variant=patch(variant,' for i,d in enumerate(dates):',''' # Warm up market state only; no holdings, cash flows or trades carried over.
 first=next(i for i,d in enumerate(dates) if start<=d<=end)
 prev=profile[first-2] if first>=2 else profile[0]
 for j in range(1,first):
  if dates[j-1] not in signals:continue
  sc=signals[dates[j-1]]["score"]
  if sc>=70:red_active=True;red_good=0;recovery_until=-1
  elif red_active:
   red_good=red_good+1 if sc<50 else 0
   if red_good>=3:red_active=False;recovery_until=j+case_window-1
 for i,d in enumerate(dates):''')
  variant=patch(variant,'  retained=sorted([k for k in hold if k not in stopped', '  retained=sorted([k for k in hold if k not in extras and k not in stopped')
  variant=patch(variant,'  eq=equity();opening_equity=eq', '''  core=set(desired)
  # Extra slots never displace core five; promote an extra when it enters core.
  extras-=core
  # Preserve prior S1 exactly; all variants retain the existing 15% stop and red latch.
  old_extra=set(extras)
  extras={k for k in extras if k in hold and k not in stopped and not red_active and (k in top or (valid[sig,k] and ng[sig,k]>=.775 and relmom[15][sig,k]))}
  if exit_case=="S2":extras={k for k in extras if ranks[sig,k]<=10}
  if exit_case=="S3":extras={k for k in extras if ranks[sig,k]<=15}
  if exit_case=="S4":extras={k for k in extras if np.isfinite(ma5[sig,k]) and scs[sig,k]>=ma5[sig,k]}
  if exit_case=="S5":extras={k for k in extras if np.isfinite(ma10[sig,k]) and scs[sig,k]>=ma10[sig,k]}
  if exit_case in ("S6","S6_S8") and e<prev-1e-12:
   # Release the weakest tactical positions first, only until the new target is met.
   projected=mv()-sum(hold[k]*marks[k] for k in set(hold)-(core|extras) if sellok[i,k])
   for k in sorted(extras,key=lambda k:(ranks[sig,k],ks[k]),reverse=True):
    if projected<=e*equity()+1e-12:break
    if sellok[i,k]:extras.remove(k);projected-=hold[k]*marks[k]
  if exit_case=="S7":extras={k for k in extras if score_today<70}
  if exit_case in ("S8","S6_S8"):
   # Reserve funds and exposure for normal core replacement before tactical positions.
   pending=[k for k in core if k not in hold and buyok[i,k]]
   projected=mv()-sum(hold[k]*marks[k] for k in set(hold)-(core|extras) if sellok[i,k])
   proceeds=sum(hold[k]*marks[k]*(1-.003399)-debt.get(k,0)-interest.get(k,0) for k in set(hold)-(core|extras) if sellok[i,k])
   need=len(pending)*max(0,e*equity()/n)
   for k in sorted(extras,key=lambda k:(ranks[sig,k],ks[k]),reverse=True):
    if not pending or (projected+need<=e*equity()+1e-12 and cash+proceeds>=need*(1-financing)+fee(need)):break
    if sellok[i,k]:
     extras.remove(k);g=hold[k]*marks[k];projected-=g;proceeds+=g-fee(g)-g*.003-debt.get(k,0)-interest.get(k,0)
  # S7 differs from S1 by liquidation order below, not an already redundant red exit.
  tactical_exit=old_extra-extras
  desired|=extras
  eq=equity();opening_equity=eq''')
  # Parameterized tactical release, after regular exit sales and before ordinary trims.
  variant=patch(variant,'  # optional active trimming only above target, never forced to rebalance daily otherwise','''  if exit_case=="tune":
   def release_order():
    if sell_order=="largest":return sorted(extras & set(hold),key=lambda k:(hold[k]*marks[k],ks[k]),reverse=True)
    if sell_order=="oldest":return sorted(extras & set(hold),key=lambda k:(opened[k],ks[k]))
    return sorted(extras & set(hold),key=lambda k:(ranks[sig,k],ks[k]),reverse=True)
   for k in release_order():
    if not sellok[i,k]:continue
    eq=equity()
    pending=[j for j in core if j not in hold and j not in excluded and buyok[i,j]]
    need=len(pending)*max(0,e*eq/n)*reserve_frac if use_core else 0.
    # Reserve the normal per-name gross purchase and the cash downpayment plus fees.
    gross_gap=max(0,mv()+need-e*eq) if (use_core and pending) or (use_trim and e<prev-1e-12) else 0.
    cash_gap=max(0,need*(1-financing)+fee(need)-cash) if use_core and pending else 0.
    if gross_gap<=1e-12 and cash_gap<=1e-12:break
    g=hold[k]*marks[k]
    net_per_g=max(1e-12,1-.003399-(debt.get(k,0)+interest.get(k,0))/g)
    wanted=max(gross_gap/max(1e-12,1-e*.003399),cash_gap/net_per_g)
    unit=marks[k]*(1000 if financing else 1)/initial_capital
    fraction=1. if sell_style=="full" else min(1.,np.ceil(wanted/unit-1e-9)*unit/g)
    if fraction<=1e-12:continue
    before=hold[k]
    sell(k,fraction)
    if k not in hold:extras.discard(k)
    if k not in hold or hold[k]<before-1e-12:excluded.add(k);tactical_exit.add(k)
   eq=equity()
  # optional active trimming only above target, never forced to rebalance daily otherwise''')
  variant=patch(variant,'  slots=max(0,n-len(hold))','  slots=max(0,n-len(set(hold)-extras))')
  variant=patch(variant,'   if k in desired and k not in hold and k not in excluded and buyok[i,k] and slots>0:', '   if k in core and k not in hold and k not in excluded and buyok[i,k] and slots>0:')
  variant=patch(variant,'''  if mode in ("add","hybrid_add") and e>prev+1e-12:
   for k in sorted(set(hold)&desired-excluded):
    if buyok[i,k]:requests[k]=max(0,target-hold[k]*marks[k])''','''  if trigger and case_alloc!="none":
   remaining=max(0,eq*e-mv()-sum(requests.values()))
   remaining*=case_fraction
   # Existing positions: only underweight core stocks; do not sell winners to rebalance.
   old_requests={k:max(0,target-hold[k]*marks[k]) for k in sorted((set(hold)&core)-excluded) if buyok[i,k]}
   old_requests={k:v for k,v in old_requests.items() if v>1e-12}
   # New stocks: next eligible rank, only when all core slots are filled/requested;
   # cap temporary extras at two names, each capped at normal core allocation.
   candidates=[k for k in order if k not in desired and k not in hold and k not in stopped and k not in excluded and buyok[i,k]]
   free=max(0,case_slots-len(extras)) if len((set(hold)&core)|set(requests))==n else 0
   selected=candidates[:free]
   # Equal or rank-tilted allocation of remaining gross exposure; optional single-name ceiling.
   weights=[1.]*len(selected) if case_size!="rank" else [0.6**i for i in range(len(selected))]
   sw=sum(weights)
   new_requests={k:min(remaining*w/sw,target*case_cap) for k,w in zip(selected,weights)} if sw else {}
   if case_size=="capped":new_requests={k:target*case_cap for k in selected}
   if case_size=="equal":new_requests={k:remaining/len(selected) for k in selected} if selected else {}
   groups=[old_requests] if case_alloc=="old" else [new_requests] if case_alloc=="new" else [new_requests,old_requests]
   for group in groups:
    total_group=sum(group.values())
    if total_group<=0 or remaining<=0:continue
    amt=min(remaining,total_group)
    for k,v in group.items():
     requests[k]=v*amt/total_group
    remaining-=amt''')
  variant=patch(variant,'   else:\n    buys+=1;opened[k]=i;entry[k]=os[i,k]*adjmult[i,k]', '''   else:
    if k not in core:
     extras.add(k);extra_buys+=1;extra_turnover+=g
    buys+=1;opened[k]=i;entry[k]=os[i,k]*adjmult[i,k]''')
  variant=patch(variant,' return rec,rows,snapshots,journal,decisions',' rec["extra_buys"]=extra_buys;rec["extra_buy_gross_normalized"]=extra_turnover;rec["max_names"]=max(len(x["positions"]) for x in snapshots);return rec,rows,snapshots,journal,decisions')
  variant=patch(variant,'  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):','  for k in sorted(set(hold)-desired,key=lambda k:(0 if exit_case=="S7" and red_active and k in tactical_exit else 1,ks[k])):')
  variant=patch(variant,'   candidates=[k for k in order if k not in desired and k not in hold and k not in stopped and k not in excluded and buyok[i,k]]','   candidates=[k for k in order if k not in desired and k not in hold and k not in stopped and k not in excluded and (exit_case=="S1" or k not in tactical_exit) and buyok[i,k]]')
  # Retain S1 reference precisely; for the new rank/MA rules apply entry gate too.
  variant=patch(variant,'   selected=candidates[:free]', '''   if exit_case=="S2":candidates=[k for k in candidates if ranks[sig,k]<=10]
   if exit_case=="S3":candidates=[k for k in candidates if ranks[sig,k]<=15]
   if exit_case=="S4":candidates=[k for k in candidates if np.isfinite(ma5[sig,k]) and scs[sig,k]>=ma5[sig,k]]
   if exit_case=="S5":candidates=[k for k in candidates if np.isfinite(ma10[sig,k]) and scs[sig,k]>=ma10[sig,k]]
   selected=candidates[:free]''')
  # Cost changes affect actual accounting and all estimated cost formulas.
  variant=variant.replace(".003399","TOTAL_COST_RATE").replace(".000399","(0.000399*cost_mult)").replace("TOTAL_COST_RATE","(0.003+0.000399*cost_mult)")
  variant=variant.replace("max(20/"+str(capital)+",","max(20*cost_mult/"+str(capital)+",")
  variant=patch(variant,'  sig=i-1','  sig=i-1; daily_used={}')
  # Lagged ADV only. Shared buy/sell capacity per ticker per day.
  sell_anchor='  nonlocal cash,fees,sells,trims,margin_sales,broker_fees,taxes'
  variant=patch(variant,sell_anchor,sell_anchor+'''
  if participation>0:
   limit=capacity(k)
   wanted=min(hold[k]*fraction,limit)
   if wanted<hold[k]-1e-12:
    unit=(1000 if financing else 1)/initial_capital
    wanted=np.floor(wanted/unit+1e-9)*unit
   if wanted<=1e-12:return
   fraction=min(1.,wanted/hold[k])''')
  variant=patch(variant,' def mv():', ''' def capacity(k):
  if participation<=0:return float("inf")
  v=adv20[i,k]
  return max(0.,v*participation/initial_capital-daily_used.get(k,0.)) if np.isfinite(v) else 0.
 def mv():''')
  variant=patch(variant,'  cash+=g-cost-debt.get(k,0)*fraction-interest.get(k,0)*fraction','  daily_used[k]=daily_used.get(k,0.)+q\n  cash+=g-cost-debt.get(k,0)*fraction-interest.get(k,0)*fraction')
  variant=patch(variant,'   g=v*lo','   g=min(v*lo,capacity(k)*os[i,k])')
  variant=patch(variant,'   marks[k]=os[i,k];cash-=payment;fees+=cost;broker_fees+=cost','   daily_used[k]=daily_used.get(k,0.)+q\n   marks[k]=os[i,k];cash-=payment;fees+=cost;broker_fees+=cost')
  # Hard trim ceiling can round above a capped fraction: cap again at whole-lot capacity in sell.
  if model=="M7":
   variant=patch(variant,'   q=min(hold[k],count/'+str(capital//1000)+')','   q=min(hold[k],count/'+str(capital//1000)+',np.floor(capacity(k)*'+str(capital//1000)+'+1e-9)/'+str(capital//1000)+' if participation>0 else float("inf"))')
  # Instrument only: record execution phase and actual position roles without changing trades.
  variant=patch(variant,'  sig=i-1; daily_used={}','  sig=i-1; daily_used={}; phase="signal_exit"')
  variant=patch(variant,'  # Conservative broker-risk approximation:', '  phase="maintenance"\n  # Conservative broker-risk approximation:')
  variant=patch(variant,'  if exit_case=="tune":','  phase="tactical_reserve"\n  if exit_case=="tune":')
  variant=patch(variant,'  # optional active trimming only above target, never forced to rebalance daily otherwise','  phase="market_trim"\n  # optional active trimming only above target, never forced to rebalance daily otherwise')
  if model=="M7":
   variant=patch(variant,'  if hard_cap and financing and equity()>0 and mv()>2.5*equity():','  phase="exposure_cap"\n  if hard_cap and financing and equity()>0 and mv()>2.5*equity():')
  variant=patch(variant,'  for k,v in requests.items():','  phase="entry"\n  for k,v in requests.items():')
  variant=patch(variant,'forced=forced))','forced=forced,phase=phase,role="tactical" if k in extras or k in tactical_exit else "core",reason=("stop" if k in stopped else "tactical_exit" if k in tactical_exit else phase)))')
  variant=patch(variant,'interest=0))','interest=0,phase=phase,role="tactical" if k in extras else "core"))')
  variant=patch(variant,'entry_date=str(dates[opened[k]]))','entry_date=str(dates[opened[k]]),role="tactical" if k in extras else "core")')
  variant=patch(variant,'score=signals[dates[sig]]["score"],benchmark=','score=signals[dates[sig]]["score"],defensive=red_active,recovery_until=recovery_until,benchmark=')
  # Keep baseline rank/top/retention and tactical release. Rerank new names only.
  variant=patch(variant,'  stopped={k for k in hold if np.isfinite(scs[sig,k]) and scs[sig,k]<entry[k]*.85}', '''  stopped={k for k in hold if np.isfinite(scs[sig,k]) and scs[sig,k]<entry[k]*.85}
  early_on,selection_code,price_mode=parse_case(weight_case)
  early_exit={k for k in hold if early_on and i-opened[k]<=5 and np.isfinite(scs[sig,k]) and scs[sig,k]<entry[k]*.90 and scs[sig,k]<ma20[sig,k]}
  stopped|=early_exit''')
  variant=patch(variant,'  desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])','''  if selection_code!="BASE":
   new_order=selection[selection_code][0][sig]
   # Preserve all incumbents that original desired rule would retain, including original-ranked extras.
   baseline_desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])
   kept=retained+[k for k in order if k in hold and k in baseline_desired and k not in retained and k not in stopped]
   desired=set((kept+[k for k in new_order if k not in hold and k not in stopped])[:n])
   order=new_order
  else:desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])''')
  variant=patch(variant,'reason=("stop" if k in stopped else "tactical_exit" if k in tactical_exit else phase)','reason=("early_exit" if k in early_exit else "stop" if k in stopped else "tactical_exit" if k in tactical_exit else phase)')
  # Persist pending ordinary exits. An unfilled sale never releases its capital before execution.
  variant=patch(variant,'red_active=False;red_good=0;recovery_until=-1;extras=set();','red_active=False;red_good=0;recovery_until=-1;extras=set();pending_exit=set();')
  variant=patch(variant,'  eq=equity();opening_equity=eq\n  for k in sorted(set(hold)-desired,key=lambda k:(0 if exit_case=="S7" and red_active and k in tactical_exit else 1,ks[k])):', '''  eq=equity();opening_equity=eq
  sell_code=weight_case.split("#")[1] if "#" in weight_case else "S0"
  deferred={}
  pending_exit.intersection_update(hold)
  # Once an ordinary exit is requested, do not silently reinstate it tomorrow.
  desired-=pending_exit
  core-=pending_exit
  extras-=pending_exit
  for k in sorted(set(hold)-desired,key=lambda k:(0 if exit_case=="S7" and red_active and k in tactical_exit else 1,ks[k])):''')
  variant=patch(variant,'   if sellok[i,k]:sell(k)\n   else:blocked+=1', '''   # Stop, market-red, tactical and margin-risk exits retain opening execution.
   ordinary=k not in stopped and k not in tactical_exit and not red_active and score_today<trim_trigger and (not financing or prior_ratio>=max(guard,1.3 if d<"2026-11-24" else 1.2))
   if not ordinary or sell_code=="S0" or k in pending_exit:
    if sellok[i,k]:
     if ordinary:exit_audit.append(dict(model=case,config=weight_case,date=d,ticker=ks[k],status="retry_open" if k in pending_exit else "open",open=float(os[i,k]),price=float(os[i,k]),shares=float(hold[k]*initial_capital)))
     sell(k);pending_exit.discard(k)
    else:
     blocked+=1
     if ordinary:exit_audit.append(dict(model=case,config=weight_case,date=d,ticker=ks[k],status="blocked_open",open=float(os[i,k]),price=None,shares=float(hold[k]*initial_capital)))
    continue
   offset,fallback=sell_specs[sell_code]
   lim=sell_limit(i,k,offset) if offset is not None else None
   op=os[i,k]
   if lim is not None and np.isfinite(op) and op>lim+1e-8 and sellok[i,k]:
    exit_audit.append(dict(model=case,config=weight_case,date=d,ticker=ks[k],status="open",open=float(op),price=float(op),shares=float(hold[k]*initial_capital)))
    sell(k);continue
   if fallback=="HALF" and sellok[i,k]:
    before=hold[k];sell(k,.5)
    sold=before-hold.get(k,0)
    if sold>0:exit_audit.append(dict(model=case,config=weight_case,date=d,ticker=ks[k],status="open_half",open=float(op),price=float(op),shares=float(sold*initial_capital)))
   if k in hold:
    deferred[k]=(lim,fallback)
    pending_exit.add(k)''')
  # Execute delayed sells only after all opening buys: no fictional reuse of later proceeds.
  # For H2.5 intraday entries, also reserve their original budget; delayed sells cannot fund them.
  finish_sell=variant.index('\n  for k in set(hold)|',variant.index('\n  for k,v in requests.items():'))+1
  variant=variant[:finish_sell]+'''  phase="signal_exit"
  for k,(lim,fallback) in deferred.items():
   if k not in hold:
    pending_exit.discard(k);continue
   op=os[i,k]
   px=None;status="unfilled"
   if lim is not None and np.isfinite(hs[i,k]) and np.isfinite(ls[i,k]) and hs[i,k]>ls[i,k] and hs[i,k]>lim+1e-8:
    px=lim;status="limit"
   elif fallback in ("CLOSE","HALF"):
    px=sell_close(i,k)
    if px is not None:status="close"
   exit_audit.append(dict(model=case,config=weight_case,date=d,ticker=ks[k],status=status,open=float(op),price=float(px) if px is not None else None,shares=float(hold[k]*initial_capital)))
   if px is not None:
    marks[k]=px;sell(k);pending_exit.discard(k)
  pending_exit.intersection_update(hold)
'''+variant[finish_sell:]
  # Reserve intended orders at opening, even if later unfilled; no redistribution from future knowledge.
  variant=patch(variant,'and buyok[i,k] and slots>0:', 'and (buyok[i,k] or price_mode!="OPEN") and slots>0:')
  variant=patch(variant,'and (exit_case=="S1" or k not in tactical_exit) and buyok[i,k]]','and (exit_case=="S1" or k not in tactical_exit) and (buyok[i,k] or price_mode!="OPEN")]')
  # At most original gross budget per name, separate actual fills and lot rounding.
  begin=variant.index('\n  for k,v in requests.items():')+1
  finish=variant.index('\n  phase="signal_exit"\n  for k,(lim,fallback) in deferred.items():',begin)+1
  block=variant[begin:finish]
  lines=block.splitlines()
  assert lines[0]=='  for k,v in requests.items():'
  body="\n".join(lines[1:])
  body=body.replace('   g=min(v*lo,capacity(k)*os[i,k])','   g=min(v*lo*portion0,capacity(k)*fill_px)').replace('   px=os[i,k]','   px=fill_px').replace('os[i,k]*adjmult[i,k]','fill_px*adjmult[i,k]').replace('marks[k]=os[i,k]','marks[k]=fill_px').replace('price=os[i,k]','price=fill_px')
  # Fixed quantity at limit; baseline retains original gross sizing.
  body=body.replace('   if g<1e-12:continue','   if price_mode!="OPEN":g=min(g,qty*fill_px/initial_capital)\n   if g<1e-12:continue')
  body=body.replace('   journal.append(dict(date=d,ticker=ks[k],kind="buy",','   audit["executed"]=int(round(q*initial_capital));audit["price"]=float(fill_px)\n   journal.append(dict(date=d,ticker=ks[k],kind="buy",')
  # No intraday capital redistribution.
  body=body.replace('   if g<1e-12:continue','   if g<1e-12:continue')
  variant=variant[:begin]+'''  planned=[]
  for k,v in requests.items():
   if price_mode!="OPEN" and v*lo<=1e-12:continue
   lim=preopen_limit(i,k,price_mode) if price_mode!="OPEN" else os[i,k]
   # Fix quantity using the maximum payable limit, not the realized intraday price.
   unit=1000 if financing else 1
   if lim is None or not np.isfinite(lim) or lim<=0:continue
   qty=int(np.floor(v*lo*initial_capital/lim/unit+1e-9))*unit
   if price_mode!="OPEN" and qty<=0:continue
   fills=entry_orders(i,k,price_mode)
   audit=dict(model=case,config=weight_case,date=d,ticker=ks[k],limit=float(lim),open=float(os[i,k]),requested=qty,fillable=bool(fills),executed=0,price=None)
   order_audit.append(audit)
   for leg,(portion0,fill_px) in enumerate(fills):
    planned.append((k,v,portion0,fill_px,leg,qty,audit))
  # Open fills first; remaining intraday orders have no known sequence.
  if price_mode!="OPEN":planned.sort(key=lambda z:0 if z[3]==os[i,z[0]] else 1)
  for k,v,portion0,fill_px,leg,qty,audit in planned:
'''+body+"\n"+variant[finish:]
  try:compiled=compile(variant,'model_variant','exec')
  except SyntaxError as err:
   for ln,line in enumerate(variant.splitlines(),1):
    if abs(ln-(err.lineno or 0))<10:print(ln,repr(line),flush=True)
   raise
  exec(compiled)
  prof=p if model=="M7" else risk_profile(70,50,.25,40,.8,.5)
  cases=[("baseline","never",0.,20,2,"capped",1.,1.,"S1",False,False,"weak","full",1.)]
  if model=="M7":
   cases.extend([
    ("N1","rise",.2,20,2,"capped",1.,1.,"S1",False,False,"weak","full",1.),
    ("N3","gap",.2,30,2,"capped",1.,1.,"S1",False,False,"weak","full",1.),
    ("N4_S2","gap",.2,20,1,"capped",1.5,1.,"S2",False,False,"weak","full",1.),
    ("N4_S8","gap",.2,20,1,"capped",1.5,1.,"S8",False,False,"weak","full",1.),
    ("N5_S6","recovery",0.,20,2,"equal",float("inf"),1.,"S6",False,False,"weak","full",1.),
    ("N6","gap",.2,20,3,"capped",1.25,1.,"tune",True,True,"weak","partial",1.),
    ("N7","gap",.2,20,1,"capped",1.25,1.,"tune",True,True,"weak","full",1.),
    ("N8","gap",.2,20,1,"capped",1.5,1.,"tune",False,True,"weak","partial",1.)])
  else:
   cases.extend([
    ("C2","recovery",0.,20,1,"capped",.5,1.,"S1",False,False,"weak","full",1.),
    ("C3","gap",.2,20,2,"equal",float("inf"),1.,"S1",False,False,"weak","full",1.),
    ("C4_S9","gap",.2,20,5,"equal",float("inf"),1.,"S6_S8",False,False,"weak","full",1.),
    ("C5","gap",.2,20,5,"equal",float("inf"),1.,"tune",False,True,"oldest","partial",1.),
    ("C6","gap",.2,20,5,"equal",float("inf"),1.,"tune",False,True,"oldest","full",.75)])
  cases=[c for c in cases if c[0]==("N7" if model=="M7" else "C6")]
  stress=[("normal",1.,.0625,0.),("fee1.5",1.5,.0625,0.),("fee2",2.,.0625,0.),("adv5",1.,.0625,.05),("adv1",1.,.0625,.01),("combined",2.,.10,.01)]
  stress=[("normal",1.,.0625,0.)]
  for spec in cases:
   for stress_name,cost_mult,rate,participation in stress:
    case,case_trigger,case_threshold,case_window,case_slots,case_size,case_cap,case_fraction,exit_case,use_trim,use_core,sell_order,sell_style,reserve_frac=spec
    case_alloc="none" if case=="baseline" else "new"
    # hybrid_add already implements the same trim and selection as hybrid, plus add-on-rise requests.
    args=(prof,"hybrid",.6,rate,1.2,.4,55,True,True) if model=="M7" else (prof,"hybrid",0.,0.,1.2,.4,40,False,True)
    for weight_case in research_cases:
     for year in range(2019,2027):
      ds=[d for d in dates if d.startswith(str(year)) and START<=d<=END_DATE]
      assert ds
      variants["J1"]=(*selection["BASE"],*base_tail)
      m,rows,snap,journal,decisions=simulate(*args,start=ds[0],end=ds[-1])
      assert len(rows)==len(ds) and not m["insolvent"],(year,capital,case,m)
      assert all(abs(t["shares"]/(1000 if model=="M7" else 1)-round(t["shares"]/(1000 if model=="M7" else 1)))<1e-6 for t in journal if t["kind"]=="buy")
      assert min(x["cash"] for x in snap)>=-.01
      assert all(abs(x["equity"]-(x["cash"]+x["stock_value"]+x["receivables"]-x["debt"]-x["accrued"]))<.01 for x in snap)
      if model=="Cash A":assert max(abs(x["debt"])+abs(x["accrued"]) for x in snap)<.01
      m.update(year=year,model=case,capital=capital,start=ds[0],end=ds[-1],days=len(rows),final_equity=snap[-1]["equity"],benchmark=snap[-1]["benchmark"],held_missing=[(x["date"],v["ticker"]) for x in snap for v in x["positions"] if not np.isfinite(cs[dates.get_loc(x["date"]),ki[v["ticker"]]])],held_uncertain_events=[(d,k,reason) for d,k,reason in uncertain if any(x["date"]==d and any(v["ticker"]==k for v in x["positions"]) for x in snap)])
      assert abs(m["ret"]-(m["final_equity"]/capital-1)*100)<1e-6
      monthly=[]
      prevnav=capital;prevbench=100.
      for month in sorted(set(x["date"][:7] for x in snap)):
       z=[x for x in snap if x["date"].startswith(month)]
       bn=100+z[-1]["benchmark"]
       monthly.append(dict(month=month,ret=(z[-1]["equity"]/prevnav-1)*100,benchmark=(bn/prevbench-1)*100))
       prevnav=z[-1]["equity"];prevbench=bn
      m["monthly"]=monthly
      m["trade_stats"]=trade_stats(snap,journal)
      m["early_sells"]=sum(t.get("reason")=="early_exit" for t in journal if t["kind"]=="sell")
      m["trail_sells"]=0
      m["avg_exposure"]=float(np.mean([x["exposure"] for x in snap]))
      m["weight_case"]=weight_case
      results[case+":"+weight_case+":"+str(year)]=m
      print("WEIGHT_YEAR",case,weight_case,year,round(m["ret"],5),round(m["dd"],5),flush=True)
assert len(results)==16*len(research_cases)
expected={"N7":[120.8408,46.1639,51.5535,-10.5638,87.2715,164.6720,181.4804,243.7708],"C6":[54.4692,-.9972,62.8829,-12.3351,106.2896,76.4957,136.3751,113.7887]}
for model,vals in expected.items():
 for year,val in zip(range(2019,2027),vals):
  assert abs(results[model+":BASE:"+str(year)]["ret"]-val)<.0002,(model,year)
print("BASELINE_PARITY_OK",flush=True)
fd=pd.DataFrame(feature_rows)
assert len(fd[fd.model=="N7"])==607 and len(fd[fd.model=="C6"])==745
assert len(fd[(fd.model=="N7")&(fd.group=="G1")])==166
assert len(fd[(fd.model=="C6")&(fd.group=="G1")])==196
fd.to_csv("entry_features.csv",index=False)
for model in ("N7","C6"):
 for period,mask in (("all",fd.year>=2019),("early",fd.year<=2022),("late",fd.year>=2023)):
  sub=fd[(fd.model==model)&mask]
  print("FEATURE_AUDIT",model,period,sub.groupby("group")[list(features)+["rank","ret"]].median().to_json(),flush=True)
print("FEATURE_PARITY_OK",flush=True)
f_expected={"N7":[126.3252,46.1639,74.9987,-8.4073,128.9729,164.672,181.4804,243.7708],"C6":[54.7538,-.9972,66.9254,-12.2319,106.2896,76.4957,136.3751,121.7115]}
for model,vals in f_expected.items():
 for year,val in zip(range(2019,2027),vals):
  assert abs(results[model+":F_BASE:"+str(year)]["ret"]-val)<.0002,(model,year)
print("F_PARITY_OK",flush=True)
pathlib.Path("annual_reset.json").write_text(json.dumps(results,ensure_ascii=False))
ed=pd.DataFrame(exit_audit)
ed.to_csv("sell_execution_audit.csv",index=False)
for (model,config),g in ed.groupby(["model","config"]):
 filled=g[g.price.notna()]
 day0=g[~g.status.isin(["retry_open","open_half"])]
 complete=day0[day0.status.isin(["open","limit","close"])]
 improved=(filled.price/filled.open-1)*100
 print("SELL_SUMMARY",json.dumps(dict(model=model,config=config,events=len(g),initial_events=len(day0),filled=len(filled),same_day_rate=len(complete)/max(1,len(day0)),status_counts=g.status.value_counts().to_dict(),mean_vs_open=float(improved.mean()),worse_vs_open=float((improved<0).mean()),weighted_vs_open=float(((filled.price*filled.shares).sum()/max(1,(filled.open*filled.shares).sum())-1)*100))),flush=True)

ad=pd.DataFrame(order_audit)
ad.to_csv("preopen_orders.csv",index=False)
for (model,config),g in ad.groupby(["model","config"]):
 filled=g[g.executed>0]
 print("ORDER_SUMMARY",json.dumps(dict(model=model,config=config,orders=len(g),filled=len(filled),fill_rate=len(filled)/len(g),share_fill=float(g.executed.sum()/g.requested.sum()),discount=float((1-filled.price/filled.open).mean()*100),gross_discount=float((1-(filled.price*filled.executed).sum()/(filled.open*filled.executed).sum())*100))),flush=True)

for model in ("N7","C6"):
 for w in research_cases:
  a=[results[model+":"+w+":"+str(y)] for y in range(2019,2027)]
  base=[results[model+":BASE:"+str(y)] for y in range(2019,2027)]
  down=[m for x in a for m in x["monthly"] if m["benchmark"]<0]
  print("WEIGHT_SUMMARY",json.dumps(dict(model=model,weight=w,avg=float(np.mean([x["ret"] for x in a])),early=float(np.mean([x["ret"] for x in a[:4]])),late=float(np.mean([x["ret"] for x in a[4:7]])),avg_exposure=float(np.mean([x["avg_exposure"] for x in a])),pre2026=float(np.mean([x["ret"] for x in a[:-1]])),trade_stats={k:sum(x["trade_stats"][k] for x in a) for k in a[0]["trade_stats"]},trail_sells=sum(x["trail_sells"] for x in a),early_sells=sum(x["early_sells"] for x in a),median=float(np.median([x["ret"] for x in a])),worst=min(x["ret"] for x in a),mdd=min(x["dd"] for x in a),avg_mdd=float(np.mean([x["dd"] for x in a])),down_avg=float(np.mean([x["ret"] for x in down])),down_win=int(sum(x["ret"]>x["benchmark"] for x in down)),down_count=len(down),win_equal=int(sum(x["ret"]>b["ret"]+1e-7 for x,b in zip(a,base))),fees=sum(x["fees"] for x in a),interest=sum(x["interest"] for x in a),annual=[round(x["ret"],4) for x in a])),flush=True)
