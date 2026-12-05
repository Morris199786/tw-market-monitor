import pathlib,os,re
src=pathlib.Path('scripts/rebuild_ai_m7.py').read_text()
historical=os.environ.get('M7_END')=='2024-12-31'
if historical:
 src=src.replace('idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()','idx=pd.Series(read(pathlib.Path("m7_historical_index.json"))).sort_index()').replace('2024-11-01','2022-11-01').replace('2025-01-02','2023-01-03').replace('2025-12-31','2023-12-29').replace('2026-01-01','2024-01-01').replace('year2025','year2023').replace('year2026','year2024')
marker='metrics,rows,snapshots,journal,decisions=simulate(p,'
assert marker in src
exec(compile(src[:src.index(marker)],'baseline','exec'))
start,end=('2023-01-03','2024-12-31') if historical else ('2025-01-02','2026-12-02')
expected=481 if historical else 464
if not historical:
 base=simulate(p,"hybrid",.6,.0625,1.2,.4,55,True,True)
 assert len(base[1])==464 and abs(base[2][-1]['equity']-419428132.79267126)<.1,base[0]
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
# Cash version: same defensive trigger/release, recovery rate, and trim gate/band,
# but exposure command capped at 100%. No forced margin liquidation.
cash_profile=profile(normal=1.,peak=1.,strong=35,width=20,curve=True)
results={}
for capital in (2000000,6000000,10000000):
 variant=re.sub(r'\b20000000\b',str(capital),fn)
 exec(compile(variant,'cash_variant','exec'))
 m,rows,snap,journal,decisions=simulate(cash_profile,"hybrid",0.,0.,1.2,.4,55,False,True,start=start,end=end)
 assert len(rows)==expected and rows[-1][0]==end and not m["insolvent"],m
 assert all(abs(t["shares"]-round(t["shares"]))<1e-6 for t in journal if t["kind"]=="buy")
 assert min(x["cash"] for x in snap)>=-.01
 assert max(abs(x["debt"])+abs(x["accrued"]) for x in snap)<.01 and m["interest"]==0
 assert all(abs(x["equity"]-(x["cash"]+x["stock_value"]+x["receivables"]))<.01 for x in snap)
 assert max(x["target"] for x in snap)<=100.000001
 m["min_ratio"]=None
 m["final_equity"]=snap[-1]["equity"]
 m["benchmark_total"]=snap[-1]["benchmark"]
 m["turnover_annual"]=min(sum(t["gross"] for t in journal if t["kind"]=="buy"),sum(t["gross"] for t in journal if t["kind"]!="buy"))/np.mean([x["equity"] for x in snap])*252/len(snap)*100
 m["monthly"]={}
 prev_equity=capital;prev_bench=0.
 for mo in sorted(set(x["date"][:7] for x in snap)):
  x=[x for x in snap if x["date"].startswith(mo)][-1]
  m["monthly"][mo]=dict(strategy=(x["equity"]/prev_equity-1)*100,benchmark=((1+x["benchmark"]/100)/(1+prev_bench/100)-1)*100)
  prev_equity=x["equity"];prev_bench=x["benchmark"]
 results[str(capital)]=dict(metrics=m,snapshots=snap,journal=journal,decisions=decisions)
 print("CASH_RESULT",capital,json.dumps({k:v for k,v in m.items() if k!="monthly"}),flush=True)
pathlib.Path('m7_cash_comparison.json').write_text(json.dumps(dict(variants=results),ensure_ascii=False))
