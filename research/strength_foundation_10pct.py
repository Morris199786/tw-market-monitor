"""V6 controlled high-distance sweep, fixed V30, research only."""
import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path("data")
def read(p):return json.loads(p.read_text())
heat=read(P/"heatmap.json")
ids=sorted({str(s["ticker"]) for g in heat["sectors"] for s in g["stocks"]})
idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()
dates=idx.index
import os,sys
mode="official_heat"
if mode!="legacy":
 dates=dates[(dates>="2024-11-01")&(dates<="2026-12-02")]
 idx=idx.reindex(dates)
series={x:{} for x in ("close","open","high","low","volume")}
markets={};coverage=[]
if mode=="legacy":
 for k in ids:
  p=P/"daily_k"/(k+".json")
  if not p.exists():continue
  j=read(p);b=pd.DataFrame(j["bars"]).drop_duplicates("time",keep="last").set_index("time").sort_index()
  markets[k]=j.get("market");coverage.append({"ticker":k,"bars":len(b),"first":b.index[0],"last":b.index[-1]})
  for x in series:series[x][k]=pd.to_numeric(b[x],errors="coerce").reindex(dates)
else:
 records=[]
 for d in dates:
  for market in ("twse","tpex"):
   p=pathlib.Path("research_market_cache")/(d+"_"+market+".json")
   j=read(p)
   if j["date"]!=d or j["market"]!=market:raise RuntimeError("cache identity mismatch")
   for k,v in j["stocks"].items():
    if mode=="official_heat" and k not in ids:continue
    records.append((d,k,market,*[v[x] for x in series]))
 df0=pd.DataFrame(records,columns=["date","ticker","market",*series])
 print("MARKET COVERAGE",mode,"unique",df0.ticker.nunique(),"markets",df0.groupby("market").ticker.nunique().to_dict(),"rows",len(df0),flush=True)
 print("DAILY COVERAGE",df0.groupby(["date","market"]).size().groupby("market").agg(["min","median","max"]).to_string(),flush=True)
 if df0.duplicated(["date","ticker"]).any():raise RuntimeError("duplicate same-day market identity")
 for k,g in df0.groupby("ticker",sort=True):
  g=g.set_index("date").sort_index();markets[k]=g.market.iloc[-1]
  for x in series:series[x][k]=g[x].reindex(dates)
 del df0,records


import decimal
from decimal import Decimal as D
src=pathlib.Path("foundation_audit")
e=json.loads((src/"events.json").read_text())
def num(v):
 try:return float(str(v).replace(",",""))
 except:return None
events={}
for x in e:
 r=x["raw"]; k=x["ticker"];d=x["date"]
 ref=next((v for a in ("恢復買賣參考價","減資恢復買賣開始日參考價格","恢復買賣開始參考價","除權息參考價") if (v:=num(r.get(a))) is not None and v>0),None)
 base=next((v for a in ("開盤競價基準","開始交易基準價") if (v:=num(r.get(a))) is not None and v>0),None)
 events[(d,k)]=(ref,base,x)
C,O,H,L,V=[pd.DataFrame(series[x],index=dates).where(lambda x:x>0) for x in series]
prior=C.ffill().shift(1)
raw=C/prior-1
adjusted=raw.copy()
for (d,k),(ref,base,x) in events.items():
 if d in C.index and k in C and ref:adjusted.loc[d,k]=C.loc[d,k]/ref-1
def extract(m):
 return [dict(date=d,ticker=k,previous=float(prior.loc[d,k]),close=float(C.loc[d,k]),raw_pct=round(float(raw.loc[d,k])*100,6),adjusted_pct=round(float(adjusted.loc[d,k])*100,6),event=events[(d,k)][2]["source"] if (d,k) in events else None) for d,k in m.stack().loc[lambda x:x].index]
a=extract(raw.abs().gt(.1000000001))
b=extract(adjusted.abs().gt(.1000000001))
print("RAW_GT10",len(a),"WITH_EVENT",sum(x["event"] is not None for x in a),flush=True)
print("ADJUSTED_GT10",len(b),"WITH_EVENT",sum(x["event"] is not None for x in b),flush=True)
print("ADJUSTED_LIST",json.dumps(b,ensure_ascii=False),flush=True)
print("RAW_NO_EVENT_LIST",json.dumps([x for x in a if not x["event"]],ensure_ascii=False),flush=True)
out=pathlib.Path("foundation_10pct");out.mkdir(exist_ok=True)
for n,v in [("raw",a),("adjusted",b)]: (out/(n+".json")).write_text(json.dumps(v,ensure_ascii=False,indent=2))
# Report evidence completion separately from quote and portfolio correctness.
m=json.loads(pathlib.Path("evidence/event_evidence.json").read_text())
manual=json.loads(pathlib.Path("research/strength_foundation_manual_evidence.json").read_text())
stock=[x for x in m if any(float(y.get("StockEarningsDistribution",0) or 0)+float(y.get("StockStatutorySurplus",0) or 0)>0 and y.get("StockExDividendTradingDate")==x["event"]["date"] for y in x["secondary_candidates"])]
print("MANUAL_ROWS",len(manual),"STOCK_DATE_ROWS",sum(bool(x.get("stock_first_tradable")) for x in manual),"STOCK_EVENTS",len(stock),flush=True)
print("COMPLETION_GATE BLOCKED: no full historical portfolio reconciliation",flush=True)
