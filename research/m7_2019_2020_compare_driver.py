import pathlib
src=pathlib.Path('scripts/rebuild_ai_m7.py').read_text()
src=src.replace('idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()','idx=pd.Series(read(pathlib.Path("m7_historical_index.json"))).sort_index()').replace('2024-11-01','2018-11-01').replace('2025-01-02','2019-01-02').replace('2025-12-31','2019-12-31').replace('2026-01-01','2020-01-01').replace('year2025','year2019').replace('year2026','year2020')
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
  exec(compile(variant,'model_variant','exec'))
  prof=p if model=="M7" else risk_profile(70,50,.25,40,.8,.5)
  args=(prof,"hybrid",.6,.0625,1.2,.4,55,True,True) if model=="M7" else (prof,"hybrid",0.,0.,1.2,.4,40,False,True)
  m,rows,snap,journal,decisions=simulate(*args,start="2019-01-02",end="2020-12-31")
  assert len(rows)==487 and rows[-1][0]=="2020-12-31" and not m["insolvent"],m
  lot=1000 if model=="M7" else 1
  assert all(abs(t["shares"]/lot-round(t["shares"]/lot))<1e-6 for t in journal if t["kind"]=="buy")
  assert min(x["cash"] for x in snap)>=-.01
  assert all(abs(x["equity"]-(x["cash"]+x["stock_value"]+x["receivables"]-x["debt"]-x["accrued"]))<.01 for x in snap)
  if model=="Cash A":assert max(abs(x["debt"])+abs(x["accrued"]) for x in snap)<.01
  m["final_equity"]=snap[-1]["equity"];m["benchmark_total"]=snap[-1]["benchmark"]
  m["broker_fees"]=sum(t["fee"] for t in journal);m["tax"]=sum(t["tax"] for t in journal)
  m["yearly"]={}
  prev=capital
  for year in ("2019","2020"):
   q=[x for x in snap if x["date"].startswith(year)]
   v=np.array([prev]+[x["equity"] for x in q])
   m["yearly"][year]={"return":(v[-1]/prev-1)*100,"mdd":float(np.min(v/np.maximum.accumulate(v)-1)*100),"end_equity":float(v[-1])}
   prev=float(v[-1])
  m["benchmark_yearly"]={}
  prior=float(idx.loc["2018-12-28"])
  for year in ("2019","2020"):
   last=float(idx.loc[year+"-12-31"])
   m["benchmark_yearly"][year]=(last/prior-1)*100
   prior=last
  m["pandemic"]={}
  for label,a,b in [("crash","2020-02-21","2020-03-19"),("rebound","2020-03-20","2020-12-31")]:
   q=[x for x in snap if a<=x["date"]<=b]
   prior=[x for x in snap if x["date"]<a][-1]
   v=np.array([prior["equity"]]+[x["equity"] for x in q])
   m["pandemic"][label]={"return":float((v[-1]/v[0]-1)*100),"mdd":float(np.min(v/np.maximum.accumulate(v)-1)*100),"benchmark":float((idx.loc[q[-1]["date"]]/idx.loc[prior["date"]]-1)*100),"average_exposure":float(np.mean([x["exposure"] for x in q]))}
  m["held_missing"]=[(x["date"],h["ticker"]) for x in snap for h in x["positions"] if not np.isfinite(cs[dates.get_loc(x["date"]),ki[h["ticker"]]])]
  m["held_uncertain_events"]=[(d,k,reason) for d,k,reason in uncertain if any(x["date"]==d and any(h["ticker"]==k for h in x["positions"]) for x in snap)]
  print("EARLY_RESULT",model,capital,json.dumps(m,ensure_ascii=False),flush=True)
  results[model+":"+str(capital)]=dict(metrics=m,snapshots=snap,journal=journal,decisions=decisions)
pathlib.Path("m7_2019_2020_comparison.json").write_text(json.dumps(dict(variants=results),ensure_ascii=False))
