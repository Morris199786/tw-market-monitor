import pathlib,os
PERIOD=os.environ['M7_PERIOD']
START,END_DATE,WARM,N={'2019-2020':('2019-01-02','2020-12-31','2018-11-01',487),'2021-2022':('2021-01-04','2022-12-30','2020-11-01',490),'2023-2024':('2023-01-03','2024-12-31','2022-11-01',481),'2025-2026':('2025-01-02','2026-12-02','2024-11-01',464)}[PERIOD]
src=pathlib.Path('scripts/rebuild_ai_m7.py').read_text()
if PERIOD!='2025-2026':
 src=src.replace('idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()','idx=pd.Series(read(pathlib.Path("m7_historical_index.json"))).sort_index()')
 src=src.replace('2024-11-01',WARM).replace('2025-01-02',START).replace('2025-12-31',{'2019-2020':'2019-12-31','2021-2022':'2021-12-30','2023-2024':'2023-12-29'}[PERIOD]).replace('2026-01-01',END_DATE[:4]+'-01-01')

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
rounding="floor"
import re
for model in ("M7","Cash A"):
 for capital in (2000000,6000000,20000000):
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
  variant=patch(variant,'  retained=sorted([k for k in hold if k not in stopped', '  retained=sorted([k for k in hold if k not in extras and k not in stopped')
  variant=patch(variant,'  eq=equity();opening_equity=eq', '''  core=set(desired)
  # Extra slots never displace core five; promote an extra when it enters core.
  extras-=core
  extras={k for k in extras if k in hold and k not in stopped and not red_active and (k in top or (valid[sig,k] and ng[sig,k]>=.775 and relmom[15][sig,k]))}
  desired|=extras
  eq=equity();opening_equity=eq''')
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
  exec(compile(variant,'model_variant','exec'))
  prof=p if model=="M7" else risk_profile(70,50,.25,40,.8,.5)
  cases=[("baseline","never",0.,20,2,"capped",1.,1.)]
  # Focused staged grid, keep the three previous reference cases exactly.
  seeds=[("N1","rise",.2,20),("N2","gap",.2,20),("C1","recovery",0.,20)]
  for label,tr,th,win in seeds:
   for slots in (1,2,3,5):
    for size,cap in (("capped",.5),("capped",1.),("capped",1.5),("equal",float("inf")),("rank",1.5)):
     cases.append((f"{label}_slots{slots}_{size}_{cap:g}",tr,th,win,slots,size,cap,1.))
   for frac in (.5,.75):
    cases.append((f"{label}_fraction{frac:g}",tr,th,win,2,"capped",1.,frac))
  for th in (.15,.25,.3):
   cases.append((f"rise{th:g}","rise",th,20,2,"capped",1.,1.))
  for win in (5,10,15,30):
   for tr,th in (("gap",.2),("recovery",0.)):
    cases.append((f"{tr}_window{win}",tr,th,win,2,"capped",1.,1.))
  for th in (.1,.15,.3):
   cases.append((f"gap{th:g}","gap",th,20,2,"capped",1.,1.))
  for case,case_trigger,case_threshold,case_window,case_slots,case_size,case_cap,case_fraction in cases:
   case_alloc="none" if case=="baseline" else "new"
   # hybrid_add already implements the same trim and selection as hybrid, plus add-on-rise requests.
   args=(prof,"hybrid",.6,.0625,1.2,.4,55,True,True) if model=="M7" else (prof,"hybrid",0.,0.,1.2,.4,40,False,True)
   m,rows,snap,journal,decisions=simulate(*args,start=START,end=END_DATE)
   assert len(rows)==N and rows[-1][0]==END_DATE and not m["insolvent"],m
   lot=1000 if model=="M7" else 1
   assert all(abs(t["shares"]/lot-round(t["shares"]/lot))<1e-6 for t in journal if t["kind"]=="buy")
   assert min(x["cash"] for x in snap)>=-.01
   assert all(abs(x["equity"]-(x["cash"]+x["stock_value"]+x["receivables"]-x["debt"]-x["accrued"]))<.01 for x in snap)
   if model=="Cash A":assert max(abs(x["debt"])+abs(x["accrued"]) for x in snap)<.01
   m["final_equity"]=snap[-1]["equity"];m["benchmark_total"]=snap[-1]["benchmark"]
   m["avg_target"]=float(np.mean([x["target"] for x in snap]))
   m["total_cost"]=m["fees"]+m["interest"]
   m["held_missing"]=[(x["date"],h["ticker"]) for x in snap for h in x["positions"] if not np.isfinite(cs[dates.get_loc(x["date"]),ki[h["ticker"]]])]
   m["held_uncertain_events"]=[(d,k,reason) for d,k,reason in uncertain if any(x["date"]==d and any(h["ticker"]==k for h in x["positions"]) for x in snap)]
   if PERIOD=="2019-2020":
    q=[x for x in snap if "2020-03-20"<=x["date"]]
    prior=[x for x in snap if x["date"]<"2020-03-20"][-1]
    m["rebound_return"]=(q[-1]["equity"]/prior["equity"]-1)*100
    m["rebound_exposure"]=float(np.mean([x["exposure"] for x in q]))
   print("ALLOC_RESULT",PERIOD,model,capital,case,json.dumps(m,ensure_ascii=False),flush=True)
   results[model+":"+str(capital)+":"+case]=dict(metrics=m)
pathlib.Path("m7_new_allocation_grid.json").write_text(json.dumps(dict(period=PERIOD,variants=results),ensure_ascii=False))
