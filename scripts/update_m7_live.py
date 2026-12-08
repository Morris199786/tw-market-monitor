"""M7 forward paper ledger. Historical backtest is independent."""
import json,math,sys,subprocess
from pathlib import Path
from datetime import date
from decimal import Decimal,ROUND_FLOOR
from statistics import mean
from update_daily_k import fetch_dated,TZ,datetime
P=Path("data")
def read(p):return json.loads(Path(p).read_text())
def write(p,x):
 p=Path(p);t=p.with_suffix(".tmp");t.write_text(json.dumps(x,ensure_ascii=False,allow_nan=False,separators=(",",":")));t.replace(p)
def fee(g):return max(20,g*.000399) if g>0 else 0
def target(score,active,good,prev):
 if score>=70:active=True;good=0
 elif active:
  good=good+1 if score<50 else 0
  if good>=3:active=False
 g=25 if active else 100+100*max(0,min(1,(55-score)/20))
 return min(g,prev+25),active,good
def upper(p):
 u=Decimal(str(p))*Decimal("1.1"); tick=Decimal("0.01" if u<10 else "0.05" if u<50 else "0.1" if u<100 else "0.5" if u<500 else "1" if u<1000 else "5")
 return float((u/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
def select(trend,universe,positions):
 ranked=sorted((k for k,v in trend["stocks"].items() if k in universe and (v.get("strength") or {}).get("eligible")),key=lambda k:(-trend["stocks"][k]["strength"]["score"],k))
 rank={k:i for i,k in enumerate(ranked)}
 stop=set();keep=[]
 for k,p in positions.items():
  s=trend["stocks"].get(k,{}).get("strength") or {}
  close=s.get("close")
  if close is not None and close<p["entry_adjusted"]*.85:stop.add(k);continue
  if k in universe and (k in ranked[:5] or (s.get("near_high",0)>=.775 and s.get("relative15"))):keep.append(k)
 keep.sort(key=lambda k:(rank.get(k,9999),k))
 chosen=(keep+[k for k in ranked if k not in keep and k not in stop])[:5]
 return chosen,stop,ranked
def shared_plan(account,signal):
 result=subprocess.run(["node",str(Path(__file__).parent/"strategy"/"plan_cli.mjs")],input=json.dumps({"account":account,"signal":signal},allow_nan=False),text=True,capture_output=True,check=False)
 if result.returncode:raise RuntimeError('Strategy engine failed: '+result.stderr.strip())
 return json.loads(result.stdout)
def run():
 a=read(P/"ai_m7_live.json");t=read(P/"stock_trend.json");m=read(P/"market_monitor.json");signals=read("fz14_research_signals.json")
 universe={str(s["ticker"]) for g in read(P/"sectors.json")["sectors"] for s in g["stocks"]}
 d=t["as_of_date"];assert t["price_mode"]=="completed_close" and t["strength_model"]["model"]=="M7" and t["strength_model"]["universe"]==len(universe),"refresh heatmap-only ranking"
 dates=sorted(r["date"] for r in m["raw"] if r.get("index"));assert d==dates[-1],"ranking and market date mismatch"
 assert d>=a["date"] and signals[d].get("ready"),"risk data pending"
 pos={p["ticker"]:p for p in a["positions"]};claims=a.setdefault("claims",[])
 def mv():return sum(p["shares"]*p["mark"] for p in pos.values())
 def debt():return sum(p["principal"] for p in pos.values())
 def accrued():return sum(p["accrued"] for p in pos.values())
 def recv():return sum(c["amount"] if c["kind"]=="cash" else c["amount"]*c["mark"] for c in claims)
 def equity():return a["cash"]+mv()+recv()-debt()-accrued()
 def ratio():return mv()/debt() if debt()>0 else float("inf")
 def sell(k,f=1,reason="exit"):
  p=pos[k]
  if f<1-1e-10:
   lots=math.ceil(p["shares"]*f/1000-1e-9) if reason=="opening_cap" else math.floor(p["shares"]*f/1000+1e-9)
   q=min(p["shares"],lots*1000)
   if q<=0:return
   f=q/p["shares"]
  else:q=p["shares"]
  g=q*p["mark"];cost=fee(g);tax=g*.003;pr=p["principal"]*f;it=p["accrued"]*f
  a["cash"]+=g-cost-tax-pr-it
  basis=p.get("cost_basis")
  realized=None if basis is None else g-cost-tax-it-basis*f
  a["journal"].append(dict(realized_pnl=realized,settlement=g-cost-tax-pr-it,date=d,ticker=k,name=p["name"],kind="sell" if f>=1-1e-10 else "trim",reason=reason,shares=q,price=p["mark"],gross=g,fee=cost,tax=tax,principal=pr,interest=it))
  if f>=1-1e-10:del pos[k]
  else:
   for x in ("shares","principal","accrued"):p[x]*=1-f
   if "cost_basis" in p:p["cost_basis"]*=1-f
 if d>a["date"]:
  assert dates[dates.index(d)-1]==a["date"],"missing session: restore dated signal before continuing"
  plan=a["next_decision"];assert plan["signal_date"]==a["date"]
  days=(date.fromisoformat(d)-date.fromisoformat(a["date"])).days
  prior=ratio()
  for p in pos.values():
   inc=p["principal"]*.0625*days/365;p["accrued"]+=inc;a["interest_total"]=a.get("interest_total",0)+inc
  # Official dated quotes, not adjusted Yahoo prices; only current positions and candidates.
  now=datetime.now(TZ);bars={}
  for market in ("twse","tpex"):bars.update(fetch_dated(market,d,now))
  wanted=set(plan.get("stocks",{})) if plan.get("model_version") in ("N7","VC-P2") else set(plan["desired"]);rank={k:i for i,k in enumerate(plan["ranked"])}
  relevant=set(pos)|wanted|{c["ticker"] for c in claims}
  prev={}
  # Check exact official ex-rights references against preceding raw closes.
  # The exchange reports price-change against its adjusted reference; resolve affected held shares separately.
  from stock_trend_history import fetch_official_market
  quotes={}
  for market in ("twse","tpex"):quotes.update(fetch_official_market(d,market))
  for k in relevant:
   candle_path=P/"daily_k"/(k+".json")
   if not candle_path.exists() and k not in pos:continue
   candle=read(candle_path)
   old=next((b for b in reversed(candle["bars"]) if b["time"]==a["date"]),None)
   if old:prev[k]=old["close"]
   if k in pos and k not in prev:raise RuntimeError("missing held prior close "+k)
   q=quotes.get(k,{})
   if k in pos and k in prev and q.get("price") and q.get("change") is not None:
    ref=q["price"]-q["change"]
    if abs(ref-prev[k])>max(.011,prev[k]*.00001):
     manual=next((x for x in read("research/strength_foundation_manual_evidence.json") if x["ticker"]==k and x["date"]==d),None)
     if not manual:raise RuntimeError("held corporate action requires verified terms "+k+" "+d)
     p=pos[k];oldshares=p["shares"];kind=manual["kind"];cash=float(manual.get("cash_per_old_share") or 0);r=float(manual.get("ratio") or 1)
     if cash:claims.append(dict(ticker=k,kind="cash",amount=oldshares*cash,due=manual.get("cash_pay") or "9999-12-31"))
     if kind=="stock":claims.append(dict(ticker=k,kind="stock",amount=oldshares*r,due=manual.get("stock_first_tradable") or "9999-12-31",mark=ref));r=1+r
     if kind in ("split","reduction"):p["shares"]*=r
     if kind!="rights_only":p["entry_adjusted"]*=(prev[k]-cash)/(prev[k]*r)
  pending=[]
  for c in claims:
   if c["due"]>d:pending.append(c);continue
   if c["kind"]=="cash":a["cash"]+=c["amount"]
   else:
    k=c["ticker"]
    if k not in pos:pos[k]=dict(ticker=k,name=t["stocks"].get(k,{}).get("name",k),shares=0,principal=0,accrued=0,entry_adjusted=c["mark"],entry_date=d,mark=c["mark"])
    pos[k]["shares"]+=c["amount"]
  claims[:]=pending
  def can_sell(k):
   b=bars.get(k);q=quotes.get(k,{});ref=q.get("price",0)-q.get("change",0)
   return bool(b and ref>0 and not (abs(b["high"]-b["low"])<1e-8 and b["open"]/ref-1<=-.09))
  def can_buy(k):
   b=bars.get(k);q=quotes.get(k,{});ref=q.get("price",0)-q.get("change",0)
   return bool(b and ref>0 and b["open"]<upper(ref)-1e-7)
  for k,p in pos.items():
   if k in bars:p["mark"]=bars[k]["open"]
  if plan.get("model_version") in ("N7","VC-P2"):
   execution_stocks={}
   for k,v in plan["stocks"].items():
    b=bars.get(k); held=k in pos
    if not b and not held:
     execution_stocks[k]={**v,"buyable":False,"sellable":False}
     continue
    execution_stocks[k]={**v,"close":b["open"] if b else pos[k]["mark"],"buyable":can_buy(k),"sellable":can_sell(k)}
   account=dict(mode="margin",cash=a["cash"],receivables=recv(),last_close=a["date"],prior_maintenance=prior if math.isfinite(prior) else None,positions=[{**p,"shares":p["shares"],"interest":p["accrued"]} for p in pos.values()])
   execution=shared_plan(account,dict(date=plan["signal_date"],scores=plan["scores"],stocks=execution_stocks,margin_model=plan.get("model_version")))
   for k in execution["core"]:
    if k in pos:pos[k]["tactical"]=False
   for o in execution["orders"]:
    k=o["ticker"];q=o["shares"];px=o["price"]
    if o["side"]=="sell":sell(k,q/pos[k]["shares"],o["reason"])
    else:
     g=q*px;cost=fee(g);name=t["stocks"].get(k,{}).get("name",k)
     a["cash"]-=g*.4+cost
     pos[k]=dict(ticker=k,name=name,shares=q,cost_basis=g+cost,mark=px,principal=g*.6,accrued=0,entry_adjusted=px,entry_date=d,tactical=o.get("tactical",False))
     a["journal"].append(dict(settlement=-(g*.4+cost),realized_pnl=None,date=d,ticker=k,name=name,kind="buy",shares=q,price=px,gross=g,fee=cost,tax=0,principal=g*.6,interest=0,reason=o["reason"],tactical=o.get("tactical",False),model_version=plan["model_version"]))
   assert abs(a["cash"]-execution["projected"]["cash"])<.01,"planner cash mismatch"
   assert abs(equity()-execution["projected"]["equity"])<.01,"planner equity mismatch"
  else:
   for k in sorted(set(pos)-wanted):
    if can_sell(k):sell(k,reason="stop" if k in plan["stopped"] else "rank")
   excluded=set()
   if prior<1.2 or a["cash"]<0:
    for k in sorted(pos,key=lambda k:(rank.get(k,9999),k),reverse=True):
     if ratio()>=1.2 and a["cash"]>=0:break
     if pos[k]["principal"]>0 and can_sell(k):sell(k,reason="maintenance");excluded.add(k)
   goal=plan["target"]/100;eq=equity();assert eq>0
   if plan["score"]>=55 and mv()>eq*(goal+.4):
    f=max(0,1-eq*goal/mv())
    for k in list(pos):
     if can_sell(k) and f>1e-10:sell(k,f,"market_trim");excluded.add(k)
   if equity()>0 and mv()>2.5*equity():
    f=min(1,max(0,(mv()-2.5*equity())/(mv()*(1-2.5*.003399))))
    for k in list(pos):
     if can_sell(k) and f>1e-10:sell(k,f,"opening_cap");excluded.add(k)
   for k in sorted(list(pos),key=lambda k:(rank.get(k,9999),k),reverse=True):
    if mv()<=2.5*equity()+1e-8:break
    if not can_sell(k):continue
    need=max(0,(mv()-2.5*equity())/(pos[k]["mark"]*(1-2.5*.003399)))
    sell(k,min(1,math.ceil(need/1000-1e-9)*1000/pos[k]["shares"]),"opening_cap");excluded.add(k)
   eq=equity();assert eq>0 and a["cash"]>=-.01
   candidates=[k for k in sorted(wanted) if k not in pos and k not in excluded and can_buy(k)][:max(0,5-len(pos))]
   unit=eq*goal/5;room=min(max(0,eq*goal-mv()),max(0,(2.5*eq-mv())/(1+2.5*.000399)))
   lo=0;hi=min(unit,room/len(candidates)) if candidates and ratio()>=1.2 else 0
   for _ in range(40):
    mid=(lo+hi)/2
    if len(candidates)*(mid*.4+fee(mid))<=a["cash"]:lo=mid
    else:hi=mid
   for k in candidates:
    if lo<.01:continue
    b=bars[k];px=b["open"];lot_value=px*1000
    lots=min(math.floor(lo/lot_value+1e-9),math.floor(max(0,(2.5*equity()-mv())/(1+2.5*.000399))/lot_value+1e-9))
    while lots>0 and (lots*lot_value*.4+fee(lots*lot_value)>a["cash"]+1e-8 or mv()+lots*lot_value>2.5*(equity()-fee(lots*lot_value))+1e-8):lots-=1
    if lots<=0:continue
    q=lots*1000;g=q*px;cost=fee(g);name=t["stocks"].get(k,{}).get("name",k)
    a["cash"]-=g*.4+cost
    pos[k]=dict(ticker=k,name=name,shares=q,cost_basis=g+cost,mark=b["open"],principal=g*.6,accrued=0,entry_adjusted=b["open"],entry_date=d)
    a["journal"].append(dict(settlement=-(g*.4+cost),realized_pnl=None,date=d,ticker=k,name=name,kind="buy",shares=q,price=b["open"],gross=g,fee=cost,tax=0,principal=g*.6,interest=0))
  for k,p in pos.items():
   if k in bars:p["mark"]=bars[k]["close"]
  for c in claims:
   if c["kind"]=="stock" and c["ticker"] in bars:c["mark"]=bars[c["ticker"]]["close"]
  a["date"]=d;a["status"]="active"
  a["curve"].append(dict(date=d,equity=equity(),target=plan["target"],exposure=100*mv()/equity()))
 # Reconstruct hysteresis from published market scores only; no historical trades.
 active=False;good=0;w=100
 for day,s in sorted(signals.items()):
  if day>d:break
  w,active,good=target(s["score"],active,good,w)
 chosen,stopped,ranked=select(t,universe,pos)
 a["positions"]=list(pos.values());a["equity"]=equity();a["stock_value"]=mv();a["debt"]=debt();a["accrued"]=accrued();a["receivables"]=recv();a["exposure"]=100*mv()/equity();a["maintenance"]=ratio()*100 if debt()>0 else None
 a["next_decision"]=dict(signal_date=d,score=signals[d]["score"],target=w,defensive=active,confirmation=good,desired=chosen,stopped=sorted(stopped),ranked=ranked,candidates=[dict(ticker=k,name=t["stocks"][k]["name"],score=(t["stocks"][k].get("strength") or {}).get("score"),reference_price=(t["stocks"][k].get("strength") or {}).get("close"),held=k in pos) for k in chosen])
 stock_inputs={}
 for k in universe:
  x=t["stocks"].get(k,{});v=x.get("strength") or {}
  if not isinstance(v.get("close"),(int,float)) or not math.isfinite(v["close"]) or v["close"]<=0:continue
  stock_inputs[k]=dict(name=x.get("name",k),close=v["close"],signal_close=v["close"],eligible=bool(v.get("eligible")),score=v.get("score"),valid=bool(v),near_high=v.get("near_high"),relative15=bool(v.get("relative15")),vc_eligible=(v.get("vc_p2") or {}).get("eligible"))
 for k,p in pos.items():
  if k not in stock_inputs:raise RuntimeError("missing held signal "+k)
 account=dict(mode="margin",cash=a["cash"],receivables=recv(),last_close=d,positions=[{**p,"shares":p["shares"],"interest":p["accrued"]} for p in pos.values()])
 scores=[v["score"] for day,v in sorted(signals.items()) if day<=d]
 missing_vc=[k for k,v in stock_inputs.items() if v["eligible"] and not isinstance(v["vc_eligible"],bool)]
 if missing_vc:raise RuntimeError("VC-P2 missing dated input: "+",".join(sorted(missing_vc)))
 # Preserve the already-issued Dec 8 plan; new rules start with Dec 8 close.
 if d<"2026-12-08":
  print("VC_P2_CUTOVER_PENDING",d,flush=True)
  return
 preview=shared_plan(account,dict(date=d,scores=scores,stocks=stock_inputs,margin_model="VC-P2"))
 assert len(preview["core"])<=5 and len(preview["tactical"])<=1
 a["model_version"]="VC-P2"
 a.setdefault("model_upgrade_date",d)
 a["next_decision"].update(model_version="VC-P2",scores=scores,stocks=stock_inputs,preview=preview,desired=preview["desired"],core=preview["core"],tactical=preview["tactical"],candidates=[dict(ticker=k,name=stock_inputs[k]["name"],score=stock_inputs[k]["score"],reference_price=stock_inputs[k]["close"],held=k in pos) for k in preview["desired"]])
 a["rules"]["lot_size"]=1000;a["rules"]["rounding"]="floor"
 if a["status"]=="awaiting_first_open":a["initial_candidates"]=a["next_decision"]["candidates"]
 assert len(chosen)<=5 and all(k in universe for k in chosen) and a["cash"]>=-.01 and a["equity"]>0
 assert abs(a["equity"]-(a["cash"]+a["stock_value"]+a["receivables"]-a["debt"]-a["accrued"]))<.01
 write(P/"ai_m7_live.json",a);print("M7_LIVE",d,a["status"],"target",w,"candidates",chosen,"equity",a["equity"])
if __name__=="__main__":
 assert target(70,False,0,200)==(25,True,0)
 assert target(49,True,2,25)==(50,False,3)
 run()
