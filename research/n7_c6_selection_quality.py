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
for key,v in fr.items():
 for w in (.10,.20,.30):
  build_order(f"Q_{key}_{int(w*100)}",(1-w)*sc+w*v)
for label,weights in {"M1":(.1,.3,.6),"M2":(.2,.2,.6),"M3":(.4,.3,.3),"M4":(.5,.3,.2),"M5":(0,.5,.5)}.items():
 build_order(label,.85*rank((weights[0]*r5+weights[1]*r10+weights[2]*r20).where(uu))+.15*rank(vol.where(uu)))
for w in (.05,.25,.35):
 build_order(f"VOL{int(w*100)}",(1-w)*rank(old.where(uu))+w*rank(vol.where(uu)))
for w in (.10,.20,.30):
 build_order(f"VQ{int(w*100)}",(1-w)*rank(old.where(uu))+w*fr["volumequality"])
research_cases=list(selection)
# Rank study: executable next open, fixed future close, net estimated trading costs, no portfolio effects.
rank_rows=[]
for i,d in enumerate(dates):
 if i+1>=len(dates) or not START<=d<=END_DATE:continue
 for j,k in enumerate(base_orders[i][:20],1):
  ent=os[i+1,k]*adjmult[i+1,k]
  if not buyok[i+1,k] or not np.isfinite(ent) or ent<=0:continue
  for h in (1,5,10,20):
   end=i+h
   if end>=len(dates) or dates[end]>END_DATE:continue
   path=scs[i+1:end+1,k]
   if not np.all(np.isfinite(path)):continue
   rr0=(path/ent*(1-.003399)/(1+.000399)-1)*100
   rank_rows.append(dict(year=int(d[:4]),rank=str(j) if j<=5 else "6-10" if j<=10 else "11-20",h=h,ret=float(rr0[-1]),peak=float(max(rr0)),adverse=float(min(rr0))))
rankdf=pd.DataFrame(rank_rows)
rank_summary=rankdf.groupby(["rank","h"]).agg(n=("ret","size"),mean=("ret","mean"),median=("ret","median"),win=("ret",lambda x:(x>0).mean()),never=("peak",lambda x:(x<=0).mean()),adverse=("adverse","mean")).reset_index()
print("RANK_AUDIT",rank_summary.to_json(orient="records"),flush=True)
rankdf.to_csv("rank_audit.csv",index=False)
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
  exec(compile(variant,'model_variant','exec'))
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
      variants["J1"]=(*selection[weight_case],*base_tail)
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
      m["trail_sells"]=sum(t.get("reason")=="trailing" for t in journal if t["kind"]=="sell")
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
pathlib.Path("annual_reset.json").write_text(json.dumps(results,ensure_ascii=False))
for model in ("N7","C6"):
 for w in research_cases:
  a=[results[model+":"+w+":"+str(y)] for y in range(2019,2027)]
  base=[results[model+":BASE:"+str(y)] for y in range(2019,2027)]
  down=[m for x in a for m in x["monthly"] if m["benchmark"]<0]
  print("WEIGHT_SUMMARY",json.dumps(dict(model=model,weight=w,avg=float(np.mean([x["ret"] for x in a])),early=float(np.mean([x["ret"] for x in a[:4]])),late=float(np.mean([x["ret"] for x in a[4:7]])),avg_exposure=float(np.mean([x["avg_exposure"] for x in a])),pre2026=float(np.mean([x["ret"] for x in a[:-1]])),trade_stats={k:sum(x["trade_stats"][k] for x in a) for k in a[0]["trade_stats"]},trail_sells=sum(x["trail_sells"] for x in a),early_sells=sum(x["early_sells"] for x in a),median=float(np.median([x["ret"] for x in a])),worst=min(x["ret"] for x in a),mdd=min(x["dd"] for x in a),avg_mdd=float(np.mean([x["dd"] for x in a])),down_avg=float(np.mean([x["ret"] for x in down])),down_win=int(sum(x["ret"]>x["benchmark"] for x in down)),down_count=len(down),win_equal=int(sum(x["ret"]>b["ret"]+1e-7 for x,b in zip(a,base))),fees=sum(x["fees"] for x in a),interest=sum(x["interest"] for x in a),annual=[round(x["ret"],4) for x in a])),flush=True)
