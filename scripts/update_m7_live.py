"""M7 forward paper ledger. Historical backtest is independent."""
import json,math,sys,subprocess
from pathlib import Path
from datetime import date
from decimal import Decimal,ROUND_FLOOR,ROUND_CEILING
from statistics import mean
from verified_suspensions import SOURCE as SUSPENSION_SOURCE, verified_suspensions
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
 if len(keep)>5 and trend['strength_model'].get('holding_rank_version')=='R-full-v1':
  keep.sort(key=lambda k:(-((trend['stocks'][k].get('strength') or {}).get('hold_score') if (trend['stocks'][k].get('strength') or {}).get('hold_score') is not None else -math.inf),k))
 else:keep.sort(key=lambda k:(rank.get(k,9999),k))
 chosen=(keep+[k for k in ranked if k not in keep and k not in stop])[:5]
 return chosen,stop,ranked
def shared_plan(account,signal):
 result=subprocess.run(["node",str(Path(__file__).parent/"strategy"/"plan_cli.mjs")],input=json.dumps({"account":account,"signal":signal},allow_nan=False),text=True,capture_output=True,check=False)
 if result.returncode:raise RuntimeError('Strategy engine failed: '+result.stderr.strip())
 return json.loads(result.stdout)
ETF="00992A"
LEGACY_ETF="0050"
REBOUND_ETFS={ETF,LEGACY_ETF}
ETF_TAX=.001

def positive(value):
 return isinstance(value,(int,float)) and not isinstance(value,bool) and math.isfinite(value) and value>0

def rebound_execution(plan,day,index_close,quotes,bars,held=None):
 # Never turn an unpriced or unapproved preview into a fill. Old 0050 orders
 # are replayable only when explicitly authorized before the feed migration.
 orders=(plan.get("preview") or {}).get("orders",[])
 approved=next((o for o in orders if o.get("ticker") in REBOUND_ETFS and o.get("rebound") is True
                and o.get("side")=="buy" and o.get("reason")=="rebound_buy"),None)
 legacy=bool(approved and approved["ticker"]==LEGACY_ETF and "etf00992A" not in plan)
 ticker=held or (LEGACY_ETF if legacy else ETF)
 if held or not approved or approved["ticker"]!=ticker:approved=None
 cap=approved["shares"] if approved else 0
 quote=quotes.get(ticker) or {}
 bar=bars.get(ticker) or {}
 result=dict(date=day,ticker=ticker,indexOpen=None,etfOpen=None,etfClose=None,buyable=False,
             sellable=False,closeSellable=False,maxShares=cap)
 if ticker==LEGACY_ETF:
  result["legacy0050"]=legacy and not held
 else:
  detail=(approved or {}).get("reason_detail") or {}
  budget=detail.get("budget")
  limit_price=(approved or {}).get("limit_price")
  result.update(budget=budget if positive(budget) else 0,limitPrice=limit_price if positive(limit_price) else 0)
  if not result["budget"] or not result["limitPrice"]:result["maxShares"]=0
 if not positive(bar.get("volume")) or not positive(bar.get("open")) or not positive(bar.get("close")):
  return result
 change=quote.get("change")
 if not isinstance(change,(float,int)) or not math.isfinite(change):
  return result
 ref=bar["close"]-change
 if not positive(ref):return result
 # Taiwan equity ETFs tick by 0.01 below 50 and by 0.05 from 50. Do not fill a locked auction.
 def limit(factor,rounding):
  value=Decimal(str(ref)).quantize(Decimal("0.0001"))*Decimal(factor)
  tick=Decimal("0.01" if value<50 else "0.05")
  return float((value/tick).to_integral_value(rounding=rounding)*tick)
 up=limit("1.1",ROUND_FLOOR);down=limit("0.9",ROUND_CEILING)
 result.update(etfOpen=bar["open"],etfClose=bar["close"],sellable=bar["open"]>down+1e-7,
               closeSellable=bar["close"]>down+1e-7,buyable=bar["open"]<up-1e-7)
 if ticker==ETF:
  result.update(lower=down,buyable=result["maxShares"]>0 and result["buyable"] and bar["open"]<=result["limitPrice"]+1e-7)
 elif cap>0 and result["buyable"] and positive(index_close):
  from taiex_open import taiex_open
  result["indexOpen"]=taiex_open(day,index_close)
 return result

def apply_rebound_order(a,pos,d,order,prices,plan):
 # Cash-only sleeve. Neither financing, margin interest nor individual-stock tax applies.
 ticker=order["ticker"];qty=order["shares"];px=order["price"];reason=order["reason"]
 buy=order["side"]=="buy";legacy=ticker==LEGACY_ETF
 detail=order.get("reason_detail") or {}
 intraday=order.get("order_type")=="intraday_stop"
 assert ticker in REBOUND_ETFS and ticker==prices["ticker"] and order.get("rebound") and isinstance(qty,int) and qty>0
 assert positive(px)
 if intraday:
  assert not legacy and not buy and detail.get("trigger")=="stop" and px==prices["stopFill"]
 else:assert px==prices["etfClose" if reason=="rebound_trim" else "etfOpen"]
 gross=qty*px;commission=fee(gross);tax=0 if buy else gross*ETF_TAX
 if buy:
  assert reason=="rebound_buy" and not REBOUND_ETFS.intersection(pos) and prices["buyable"] and qty<=prices["maxShares"]
  assert order["rebound_date"]==plan["signal_date"] and gross+commission<=a["cash"]+1e-7
  if legacy:
   assert prices["legacy0050"] and qty%1000==0 and positive(prices["indexOpen"]) and positive(order["rebound_low"])
   assert order["rebound_low"]<=prices["indexOpen"]<=1.05*order["rebound_low"]+1e-8
  else:
   lot=100 if plan["model_version"] in ("F-H2.5","C6") else 1000
   assert qty%lot==0 and detail.get("trigger") in ("confirm","rapid","both")
   assert px<=prices["limitPrice"]+1e-7 and gross+commission<=min(prices["budget"],detail["budget"])+1e-7
  settlement=-gross-commission;realized=None;kind="buy"
  name=(plan.get("etf"+ticker) or {}).get("name") or ("元大台灣50" if legacy else "主動群益科技創新")
  p=pos[ticker]=dict(ticker=ticker,name=name,shares=qty,cost_basis=-settlement,mark=px,principal=0,accrued=0,
   entry_adjusted=px,entry_date=d,tactical=False,rebound=True,rebound_date=order["rebound_date"],rebound_low=order.get("rebound_low"))
  if not legacy:p.update(entry_price=px,rebound_entry=px,rebound_trigger=detail["trigger"],rebound_wave=detail.get("wave"))
 else:
  p=pos[ticker]
  assert order["side"]=="sell" and (reason=="rebound_exit" or legacy and reason=="rebound_trim") and p.get("rebound")
  assert intraday or prices["closeSellable" if reason=="rebound_trim" else "sellable"]
  assert qty<=p["shares"] and not p["principal"] and not p["accrued"]
  settlement=gross-commission-tax
  basis=p["cost_basis"]*qty/p["shares"]
  realized=settlement-basis
  p["shares"]-=qty;p["cost_basis"]-=basis
  kind="trim" if p["shares"] else "sell"
  if not p["shares"]:del pos[ticker]
 a["cash"]+=settlement
 a["journal"].append(dict(date=d,ticker=ticker,name=p["name"],kind=kind,reason=reason,shares=qty,price=px,gross=gross,
  fee=commission,tax=tax,settlement=settlement,realized_pnl=realized,principal=0,interest=0,tactical=False,
  rebound=True,rebound_low=p.get("rebound_low"),rebound_date=p["rebound_date"],reason_detail=detail,
  price_basis="intraday" if intraday else "close" if reason=="rebound_trim" else "open",
  order_type=order.get("order_type"),model_version=plan["model_version"]))
 if not legacy:
  a["journal"][-1].update(rebound_trigger=p["rebound_trigger"],entry_price=p["entry_price"])
  if buy:a["journal"][-1]["limit_price"]=prices["limitPrice"]

def intraday_rebound_stop(a,pos,d,prices,plan,bar,result):
 # Evaluate session lows strictly AFTER the opening book balances. The stop can
 # include today's buy, but its proceeds cannot fund today's opening stock orders.
 p=pos.get(ETF)
 if not p or not p.get("rebound") or not bar or not positive(prices.get("etfOpen")):return
 entry=p["entry_price"]
 stop=entry*.9
 if bar["low"]>stop+1e-8:return
 price=min(stop,prices["etfOpen"])
 result["trigger"]="stop"
 if price<=prices["lower"]+1e-7:
  p["rebound_exit"]="stop"
  result["note"]="00992A 觸及 10% 停損，跌停未假設成交，待下次可交易時退出。"
  return
 prices["stopFill"]=price
 order=dict(ticker=ETF,rebound=True,side="sell",shares=p["shares"],price=price,
            reason="rebound_exit",reason_detail=dict(trigger="stop",stop=stop,entry=entry),
            order_type="intraday_stop")
 apply_rebound_order(a,pos,d,order,prices,plan)
 result["note"]=f"00992A 觸及 10% 停損，模擬以 {price:g} 元賣出。"

def carried_mark(position,day):
 # Only a previously verified, contiguous suspension can carry a prior
 # valuation past another session without a quoted close.
 proof=position.get("suspension") or {}
 if (proof.get("ticker")==position["ticker"] and proof.get("date")==day and
     proof.get("source")==SUSPENSION_SOURCE and proof.get("market")=="tpex" and
     isinstance(proof.get("mark_date"),str) and proof["mark_date"]<day and
     positive(position.get("mark")) and proof.get("mark")==position["mark"]):
  return position["mark"]
 raise RuntimeError("missing held prior close "+position["ticker"])

def mark_suspensions(positions,prior_quotes,quotes,previous,day):
 # An absent quote alone is not a suspension. Do not synthesize a bar,
 # a traded price, or a new ranking. Keep the position, debt and interest.
 missing=set(positions)-REBOUND_ETFS-set(quotes)
 proofs=verified_suspensions(day,missing)
 for k in sorted(missing):
  p=positions[k]
  prior=prior_quotes.get(k) or {}
  if k not in proofs:raise RuntimeError("missing held signal "+k)
  if prior:
   if prior.get("market")!="tpex" or not positive(prior.get("price")) or prior["price"]!=p["mark"]:
    raise RuntimeError("unverified prior suspension valuation "+k)
   mark_date=previous
  else:
   carried_mark(p,previous)
   mark_date=p["suspension"]["mark_date"]
  p["suspension"]={**proofs[k],"mark_date":mark_date,"mark":p["mark"]}
  print("VERIFIED_TPEX_SUSPENSION",day,k,"valuation only",mark_date,p["mark"])

def run():
 a=read(P/"ai_m7_live.json");t=read(P/"stock_trend.json");m=read(P/"market_monitor.json");signals=read("fz14_research_signals.json")
 universe={str(s["ticker"]) for g in read(P/"sectors.json")["sectors"] for s in g["stocks"]}
 d=t["as_of_date"];assert t["price_mode"]=="completed_close" and t["strength_model"]["model"]=="M7" and t["strength_model"]["universe"]==len(universe),"refresh heatmap-only ranking"
 dates=sorted(r["date"] for r in m["raw"] if r.get("index"));assert d==dates[-1],"ranking and market date mismatch"
 if d>='2026-12-09':
  mm=t.get('margin_strength_model',{});ms=t.get('margin_stocks',{})
  assert mm.get('ready') and mm.get('as_of_date')==d and mm.get('pool')=='D500+heatmap' and len(ms)==mm.get('universe'),"D500 ranking not ready"
  universe=set(ms);t={**t,'stocks':ms}
 assert d>=a["date"] and signals[d].get("ready"),"risk data pending"
 pos={p["ticker"]:p for p in a["positions"]};claims=a.setdefault("claims",[])
 def mv():return sum(p["shares"]*p["mark"] for p in pos.values())
 def debt():return sum(p["principal"] for p in pos.values())
 def accrued():return sum(p["accrued"] for p in pos.values())
 def recv():return sum(c["amount"] if c["kind"]=="cash" else c["amount"]*c["mark"] for c in claims)
 def equity():return a["cash"]+mv()+recv()-debt()-accrued()
 def ratio():return sum(p["shares"]*p["mark"] for p in pos.values() if not p.get("rebound"))/debt() if debt()>0 else float("inf")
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
  from stock_trend_history import ensure_close_history
  from update_daily_k import valid_bar
  snapshots=ensure_close_history(dates=[a['date'],d]);snapshot=snapshots[-1]
  prior_quotes={**snapshots[0]['stocks'],**snapshots[0].get('rebound_etfs',{})}
  assert snapshot['date']==d and snapshot['quote_schema']==2
  quotes={**snapshot['stocks'],**snapshot.get('rebound_etfs',{})}
  bars={}
  for k,q in quotes.items():
   bar={'time':d,'open':q['open'],'high':q['high'],'low':q['low'],'close':q['price'],'volume':q['volume']}
   if valid_bar(bar) and (k not in REBOUND_ETFS or positive(bar["volume"])):bars[k]=bar
  wanted=set(plan.get("stocks",{})) if plan.get("model_version") in ("N7","VC-P2") else set(plan["desired"]);rank={k:i for i,k in enumerate(plan["ranked"])}
  relevant=set(pos)|wanted|{c["ticker"] for c in claims}
  prev={}
  for k in relevant:
   prior_quote=prior_quotes.get(k,{})
   raw=prior_quote.get('price')
   if isinstance(raw,(int,float)) and math.isfinite(raw) and raw>0:prev[k]=raw
   if k in pos and k not in prev and not pos[k].get("rebound"):
    prev[k]=carried_mark(pos[k],a["date"])
    if k in quotes and (k not in bars or not positive(bars[k].get("volume")) or
                       not isinstance(quotes[k].get("change"),(int,float)) or not math.isfinite(quotes[k]["change"])):
     raise RuntimeError("unverified resumption price "+k)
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
  mark_suspensions(pos,prior_quotes,quotes,a["date"],d)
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
   index_close=signals[d].get("index") or (signals[d].get("rebound") or {}).get("close")
   probes=REBOUND_ETFS.intersection(pos)
   assert len(probes)<=1,"conflicting rebound holdings"
   held_etf=next(iter(probes),None)
   prices=rebound_execution(plan,d,index_close,quotes,bars,held_etf)
   if held_etf and prices["etfOpen"] is None:
    prior_etf=plan.get("etf"+held_etf) or {}
    if prior_etf.get("date")==plan["signal_date"] and positive(prior_etf.get("close")):
     pos[held_etf]["mark"]=prior_etf["close"]
   conditions=plan.get("rebound") or {}
   relevant_etf=bool(held_etf or prices["maxShares"]>0 or conditions.get("state")=="confirm" or conditions.get("rapid"))
   execution_stocks={}
   for k,v in plan["stocks"].items():
    b=bars.get(k); held=k in pos
    if k in REBOUND_ETFS:
     if held:
      execution_stocks[k]={**v,"close":pos[k]["mark"],"eligible":False,"buyable":False,"sellable":prices["sellable"]}
     continue
    if v.get("suspension") and held:
     # Even on resumption the prior signal authorized no order for this ticker.
     execution_stocks[k]={**v,"close":pos[k]["mark"],"buyable":False,"sellable":False}
     continue
    if not b and not held:
     execution_stocks[k]={**v,"buyable":False,"sellable":False}
     continue
    execution_stocks[k]={**v,"close":b["open"] if b else pos[k]["mark"],"buyable":can_buy(k),"sellable":can_sell(k)}
   account=dict(mode="margin",cash=a["cash"],receivables=recv(),last_close=a["date"],prior_maintenance=prior if math.isfinite(prior) else None,positions=[{**p,"shares":p["shares"],"interest":p["accrued"]} for p in pos.values()])
   execution=shared_plan(account,dict(date=plan["signal_date"],scores=plan["scores"],stocks=execution_stocks,
    margin_model=plan.get("model_version"),holding_rank_version=plan.get("holding_rank_version"),
    reboundExecution=prices,**{key:plan[key] for key in ("score_dates","rebound","etf0050","etf00992A") if key in plan}))
   for k in execution["core"]:
    if k in pos:pos[k]["tactical"]=False
   for o in execution["orders"]:
    k=o["ticker"];q=o["shares"];px=o["price"]
    if k in REBOUND_ETFS:
     apply_rebound_order(a,pos,d,o,prices,plan)
    elif o["side"]=="sell":sell(k,q/pos[k]["shares"],o["reason"])
    else:
     g=q*px;cost=fee(g);name=plan.get("stocks",{}).get(k,{}).get("name") or t["stocks"].get(k,{}).get("name",k)
     a["cash"]-=g*.4+cost
     pos[k]=dict(ticker=k,name=name,shares=q,cost_basis=g+cost,mark=px,principal=g*.6,accrued=0,entry_adjusted=px,entry_date=d,tactical=o.get("tactical",False))
     a["journal"].append(dict(settlement=-(g*.4+cost),realized_pnl=None,date=d,ticker=k,name=name,kind="buy",shares=q,price=px,gross=g,fee=cost,tax=0,principal=g*.6,interest=0,reason=o["reason"],tactical=o.get("tactical",False),model_version=plan["model_version"]))
   rb=execution.get("rebound") or {}
   if LEGACY_ETF in pos and rb.get("trigger") in ("warning","failed","low","green","timeout"):
    pos[LEGACY_ETF]["rebound_exit"]=rb["trigger"]
   if ETF in pos and rb.get("trigger") in ("stop","timeout"):pos[ETF]["rebound_exit"]=rb["trigger"]
   assert abs(a["cash"]-execution["projected"]["cash"])<.01,"planner cash mismatch"
   assert abs(equity()-execution["projected"]["equity"])<.01,"planner equity mismatch"
   intraday_rebound_stop(a,pos,d,prices,plan,bars.get(ETF),rb)
   a["rebound_execution"]=dict(date=d,signal_date=plan["signal_date"],prices=prices,result=rb,relevant=relevant_etf)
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
   if k in bars:
    p["mark"]=bars[k]["close"]
    p.pop("suspension",None)
  for c in claims:
   if c["kind"]=="stock" and c["ticker"] in bars:c["mark"]=bars[c["ticker"]]["close"]
  a["date"]=d;a["status"]="active"
  a["curve"].append(dict(date=d,equity=equity(),target=plan["target"],exposure=100*mv()/equity()))
 # Reconstruct hysteresis from published market scores only; no historical trades.
 active=False;good=0;w=100
 for day,s in sorted(signals.items()):
  if day>d:break
  w,active,good=target(s["score"],active,good,w)
 chosen,stopped,ranked=select(t,universe-REBOUND_ETFS,{k:p for k,p in pos.items() if k not in REBOUND_ETFS})
 a["positions"]=list(pos.values());a["equity"]=equity();a["stock_value"]=mv();a["debt"]=debt();a["accrued"]=accrued();a["receivables"]=recv();a["exposure"]=100*mv()/equity();a["maintenance"]=ratio()*100 if debt()>0 else None
 a["next_decision"]=dict(signal_date=d,score=signals[d]["score"],target=w,defensive=active,confirmation=good,desired=chosen,stopped=sorted(stopped),ranked=ranked,candidates=[dict(ticker=k,name=t["stocks"][k]["name"],score=(t["stocks"][k].get("strength") or {}).get("score"),reference_price=(t["stocks"][k].get("strength") or {}).get("close"),held=k in pos) for k in chosen])
 stock_inputs={}
 for k in universe-REBOUND_ETFS:
  x=t["stocks"].get(k,{});v=x.get("strength") or {}
  raw=x.get('raw_close',v.get('close'))
  if not isinstance(raw,(int,float)) or not math.isfinite(raw) or raw<=0:continue
  stock_inputs[k]=dict(name=x.get("name",k),close=raw,signal_close=raw,eligible=bool(v.get("eligible")),score=v.get("score"),hold_score=v.get("hold_score"),valid=bool(v),near_high=v.get("near_high"),relative15=bool(v.get("relative15")),vc_eligible=(v.get("vc_p2") or {}).get("eligible"))
 rebound=signals[d].get("rebound")
 etfs={"etf"+k:signals[d].get("etf"+k) for k in sorted(REBOUND_ETFS)}
 for k,p in pos.items():
  if k in REBOUND_ETFS:
   # A missing quote carries the existing mark for valuation only. Never use it for a fill.
   etf=etfs["etf"+k]
   px=etf.get("close") if etf and etf.get("date")==d else None
   stock_inputs[k]=dict(name=p["name"],close=px if positive(px) else p["mark"],eligible=False,valid=False,vc_eligible=False)
   continue
  if p.get("suspension"):
   px=carried_mark(p,d)
   if k in stock_inputs:raise RuntimeError("conflicting suspension price "+k)
   stock_inputs[k]=dict(name=p["name"],close=px,suspension=p["suspension"],buyable=False,sellable=False,
                        eligible=False,valid=False,score=None,near_high=None,relative15=False,vc_eligible=False)
   continue
  if k not in stock_inputs:
   from stock_trend_history import ensure_close_history
   q=ensure_close_history(dates=[d])[0]['stocks'].get(k,{})
   px=q.get('price')
   if not isinstance(px,(int,float)) or not math.isfinite(px) or px<=0:raise RuntimeError("missing held signal "+k)
   stock_inputs[k]=dict(name=p['name'],close=px,signal_close=px,eligible=False,valid=False,score=None,near_high=None,relative15=False,vc_eligible=False)
 account=dict(mode="margin",cash=a["cash"],receivables=recv(),last_close=d,positions=[{**p,"shares":p["shares"],"interest":p["accrued"]} for p in pos.values()])
 score_dates=sorted(day for day in signals if day<=d)
 scores=[signals[day]["score"] for day in score_dates]
 missing_vc=[k for k,v in stock_inputs.items() if v["eligible"] and not isinstance(v["vc_eligible"],bool)]
 if missing_vc:raise RuntimeError("VC-P2 missing dated input: "+",".join(sorted(missing_vc)))
 # Preserve the already-issued Dec 8 plan; new rules start with Dec 8 close.
 if d<"2026-12-08":
  print("VC_P2_CUTOVER_PENDING",d,flush=True)
  return
 preview=shared_plan(account,dict(date=d,scores=scores,stocks=stock_inputs,margin_model="VC-P2",
  holding_rank_version=t["strength_model"].get("holding_rank_version"),score_dates=score_dates,rebound=rebound,**etfs))
 if any(pos.get(o["ticker"],{}).get("suspension") for o in preview["orders"]):
  raise RuntimeError("attempt to trade suspended stock")
 a["next_decision"].update(score_dates=score_dates,rebound=rebound,**etfs)
 a["rules"]["etf_tax"]=ETF_TAX
 assert len(preview["core"])<=5 and len(preview["tactical"])<=1
 a["model_version"]="VC-P2"
 if d>='2026-12-09':a["margin_pool"]={k:mm[k] for k in ('pool','pool_year','cap_as_of','universe','heatmap_count','extra_count')}
 a.setdefault("model_upgrade_date",d)
 a["next_decision"].update(model_version="VC-P2",holding_rank_version=t["strength_model"].get("holding_rank_version"),scores=scores,stocks=stock_inputs,preview=preview,desired=preview["desired"],core=preview["core"],tactical=preview["tactical"],candidates=[dict(ticker=k,name=stock_inputs[k]["name"],score=stock_inputs[k]["score"],reference_price=stock_inputs[k]["close"],held=k in pos) for k in preview["desired"]])
 if d>='2026-12-09':a["next_decision"]["margin_pool"]=a["margin_pool"]
 a["rules"]["lot_size"]=1000;a["rules"]["rounding"]="floor"
 if a["status"]=="awaiting_first_open":a["initial_candidates"]=a["next_decision"]["candidates"]
 assert len(chosen)<=5 and all(k in universe for k in chosen) and a["cash"]>=-.01 and a["equity"]>0
 assert abs(a["equity"]-(a["cash"]+a["stock_value"]+a["receivables"]-a["debt"]-a["accrued"]))<.01
 write(P/"ai_m7_live.json",a);print("M7_LIVE",d,a["status"],"target",w,"candidates",chosen,"equity",a["equity"])
if __name__=="__main__":
 assert target(70,False,0,200)==(25,True,0)
 assert target(49,True,2,25)==(50,False,3)
 run()
