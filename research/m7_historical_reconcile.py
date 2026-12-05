"""Collect evidence in one run. Never mark ambiguous terms or absent quotes verified."""
import json,pathlib,re,time,hashlib,concurrent.futures
from decimal import Decimal as D
from datetime import date
import requests
from bs4 import BeautifulSoup
import pandas as pd
from strength_foundation_ledger import tests
tests()
src=pathlib.Path("foundation_audit")
out=pathlib.Path("foundation_reconcile");out.mkdir(exist_ok=True)
raw=out/"raw";raw.mkdir(exist_ok=True)
events=json.loads((src/"events.json").read_text())
missing=pd.read_csv(src/"missing_active.csv",dtype=str).iloc[:,:2].values.tolist()
unknown=json.loads((src/"unexplained_jumps.json").read_text())
def compact(s):return re.sub(r"\s+","",str(s))
def iso(s):
 a=re.findall(r"\d+",str(s))
 if len(a)==1 and len(a[0]) in (7,8):a=[a[0][:-4],a[0][-4:-2],a[0][-2:]]
 if len(a)!=3:return None
 try:
  y,m,d=map(int,a);return date(y+1911 if y<1911 else y,m,d).isoformat()
 except:return None
def number(s):
 try:return D(compact(s).replace(",",""))
 except:return None
def fetch(name,url,params=None,post=False):
 for i in range(2):
  try:
   r=requests.request("POST" if post else "GET",url,data=params if post else None,params=None if post else params,headers={"User-Agent":"Mozilla/5.0","Referer":"https://mops.twse.com.tw/","Accept":"*/*"},timeout=25);r.raise_for_status()
   (raw/name).write_bytes(r.content);return r
  except Exception as e:
   if i==1:raise
   time.sleep(2)
def html_tables(r):
 soup=BeautifulSoup(r.content,"html.parser")
 return [[[compact(c.get_text(" ",strip=True)) for c in tr.find_all(["td","th"],recursive=False)] for tr in t.find_all("tr")] for t in soup.find_all("table")]
# Probe historical MOPS report in bulk, retain all returned tables as evidence.
mops=[];errors=[]
for y in (111,112,113,114):
 for market in ("sii","otc"):
  try:
   r=fetch(f"mops_{y}_{market}.html","https://mops.twse.com.tw/mops/web/ajax_t108sb27",{"encodeURIComponent":"1","step":"1","firstin":"1","off":"1","TYPEK":market,"year":str(y),"isnew":"false","co_id":""},True)
   ts=html_tables(r);mops.extend(dict(year=y,market=market,rows=t) for t in ts if t)
   print("MOPS",y,market,"tables",len(ts),"rows",sum(len(t) for t in ts),"head",[t[:2] for t in ts if len(t)>2][:2],flush=True)
  except Exception as e:errors.append(str(e));print("MOPS_FAIL",y,market,str(e),flush=True)
# Independent candidate source: historical per-company dividend calendar, not authoritative.
# Exact match to exchange date and explicit cash/share/payment fields required; raw preserved.
def finmind(k):
 try:
  r=fetch("div_"+k+".json","https://api.finmindtrade.com/api/v4/data",{"dataset":"TaiwanStockDividend","data_id":k,"start_date":"2022-01-01","end_date":"2025-12-31"})
  j=r.json()
  if j.get("status")!=200:raise ValueError(str(j)[:200])
  return k,j.get("data",[]),None
 except Exception as e:return k,[],str(e)
div={}
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
 for k,rows,err in ex.map(finmind,sorted({e["ticker"] for e in events if e["source"].endswith("_ex")})):
  div[k]=rows
  if err:errors.append(k+":"+err)
  time.sleep(.25)
print("DIVIDEND_CANDIDATES",len(div),sum(bool(x) for x in div.values()),"records",sum(map(len,div.values())),flush=True)
# Match official date and explicit MOPS table row; never infer payment date.
matches=[];unresolved=[]
for e in events:
 k=e["ticker"];d=e["date"];r=e["raw"];typ=r.get("權/息","")
 candidates=[]
 for table in mops:
  for row in table["rows"]:
   if k in row and d in [iso(v) for v in row]:candidates.append(dict(year=table["year"],market=table["market"],row=row))
 alt=[x for x in div.get(k,[]) if d in [iso(v) for key,v in x.items() if "TradingDate" in key or "ExDividend" in key]]
 matches.append(dict(event=e,mops_candidates=candidates,secondary_candidates=alt))
 unresolved.append(dict(ticker=k,date=d,reason="Requires explicit official amount, ratio and settlement date; candidate not automatically certified"))
print("EVENT_MATCHES",sum(bool(x["mops_candidates"]) for x in matches),sum(bool(x["secondary_candidates"]) for x in matches),flush=True)
print("6669",json.dumps([x for x in matches if x["event"]["ticker"]=="6669"],ensure_ascii=False),flush=True)
# Recheck missing and anomalous days using separate individual monthly exchange endpoints.
marketmap={}
for e in events:marketmap[e["ticker"]]="twse" if e["source"].startswith("twse") else "tpex"
requests_by_key=sorted({(k,d[:7]) for d,k in missing}|{(x["ticker"],x["date"][:7]) for x in unknown})
quotes={}
for k,m in requests_by_key:
 for market in ([marketmap[k]] if k in marketmap else ["twse","tpex"]):
  try:
   if market=="twse":
    r=fetch(f"quote_{k}_{m}_{market}.json","https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY",{"date":m.replace("-","")+"01","stockNo":k,"response":"json"})
   else:
    r=fetch(f"quote_{k}_{m}_{market}.json","https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock",{"date":m+"/01","code":k,"response":"json"})
   j=r.json()
   for t in j.get("tables",[j]):
    fields=t.get("fields",[]);rows=t.get("data",[])
    if not fields or not rows:continue
    for row in rows:
     if len(row)!=len(fields):continue
     d=iso(row[0])
     if d and d.startswith(m):quotes.setdefault((k,d),[]).append(dict(market=market,raw=dict(zip(fields,row))))
  except Exception as e:errors.append(f"{k} {m} {market}: {e}")
  time.sleep(.4)
checks=[dict(ticker=k,date=d,quotes=quotes.get((k,d),[])) for d,k in missing]
jchecks=[dict(**x,quotes=quotes.get((x["ticker"],x["date"]),[])) for x in unknown]
print("MISSING_RECHECK",len(checks),"quote_found",sum(bool(x["quotes"]) for x in checks),flush=True)
print("JUMP_RECHECK",json.dumps(jchecks,ensure_ascii=False),flush=True)
for name,obj in [("mops_tables",mops),("event_evidence",matches),("missing_recheck",checks),("jump_recheck",jchecks),("unresolved",unresolved),("errors",errors)]:
 (out/(name+".json")).write_text(json.dumps(obj,ensure_ascii=False,indent=2))
print("FOUNDATION_GATE BLOCKED: no automatic certification of candidate records; exact settlement and execution integration still required",flush=True)
