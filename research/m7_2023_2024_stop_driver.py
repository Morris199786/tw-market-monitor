import pathlib
src=pathlib.Path('scripts/rebuild_ai_m7.py').read_text()
src=src.replace('idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()','idx=pd.Series(read(pathlib.Path("m7_historical_index.json"))).sort_index()').replace('2024-11-01','2022-11-01').replace('2025-01-02','2023-01-03').replace('2025-12-31','2023-12-29').replace('2026-01-01','2024-01-01').replace('year2025','year2023').replace('year2026','year2024')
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
# Verify all actual buys use integer board lots. Corporate action odd-share
# residues are allowed only on exit, not as new financed purchases.
results={}
rounding="floor"
for stop_pct in (15,12,7):
 capital=6000000
 # Original simulator normalizes cash to 1; replace every currency conversion and board-lot conversion.
 import re
 variant=re.sub(r"\b20000000\b",str(capital),fn)
 variant=re.sub(r"\b20000\b",str(capital//1000),variant)
 variant=variant.replace(" journal=[];", " skipped_lots=[];journal=[];")
 variant=variant.replace("   if lots<=0:continue", "   if lots<=0:\n    skipped_lots.append(dict(date=d,ticker=ks[k],price=float(px),target_gross=float(g*"+str(capital)+"),cash=float(cash*"+str(capital)+"),equity=float(equity()*"+str(capital)+")))\n    continue")
 variant=variant.replace(" return rec,rows,snapshots,journal,decisions"," rec[\"skipped_lots\"]=len(skipped_lots);rec[\"skipped_unique\"]=len(set(x[\"ticker\"] for x in skipped_lots));rec[\"skipped_details\"]=skipped_lots\n return rec,rows,snapshots,journal,decisions")
 assert variant.count('entry[k]*.85')==1
 variant=variant.replace('entry[k]*.85',f'entry[k]*{1-stop_pct/100}')
 exec(compile(variant,'lot_variant','exec'))
 res=simulate(*args,start='2023-01-03',end='2024-12-31')
 m,rows,snap,journal,decisions=res
 assert len(rows)==len([d for d in dates if "2023-01-03"<=d<="2024-12-31"]) and rows[-1][0]=="2024-12-31" and not m["insolvent"],m
 assert all(abs(t["shares"]/1000-round(t["shares"]/1000))<1e-7 for t in journal if t["kind"]=="buy")
 assert min(x["cash"] for x in snap)>=-.01
 assert all(abs(x["equity"]-(x["cash"]+x["stock_value"]+x["receivables"]-x["debt"]-x["accrued"]))<.01 for x in snap)
 m["non_lot_exit_count"]=sum(abs(t["shares"]/1000-round(t["shares"]/1000))>1e-7 for t in journal if t["kind"]!="buy")
 m["final_equity"]=snap[-1]["equity"]
 m["year2023_final_equity"]=next(x["equity"] for x in snap if x["date"]=="2023-12-29")
 m["year2023_mdd"]=min(x["equity"]/max([capital]+[y["equity"] for y in snap[:i+1]])-1 for i,x in enumerate(snap) if x["date"]<="2023-12-29")*100
 s26=[x for x in snap if x["date"]>="2024-01-01"]
 m["year2024_mdd"]=min(x["equity"]/max([m["year2023_final_equity"]]+[y["equity"] for y in s26[:i+1]])-1 for i,x in enumerate(s26))*100
 m["benchmark_total"]=snap[-1]["benchmark"];m["benchmark_2023"]=next(x["benchmark"] for x in snap if x["date"]=="2023-12-29");m["benchmark_2024"]=((1+m["benchmark_total"]/100)/(1+m["benchmark_2023"]/100)-1)*100
 if stop_pct==15:assert abs(m['final_equity']-24086431.303950414)<.1,m
 results[str(stop_pct)]=dict(metrics=m,snapshots=snap,journal=journal,decisions=decisions)
 print("STOP_RESULT",stop_pct,json.dumps({k:v for k,v in m.items() if k!="skipped_details"}),flush=True)
 print("SKIPPED",stop_pct,json.dumps(m["skipped_details"]),flush=True)
pathlib.Path('m7_2023_2024_stop_comparison.json').write_text(json.dumps(dict(variants=results),ensure_ascii=False))
