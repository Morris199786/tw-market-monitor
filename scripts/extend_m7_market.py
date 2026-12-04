"""Extend the audited M7 OHLCV and corporate-action evidence from 2026-12-03.
Fail closed on missing official data or unresolved material new events."""
import json,pathlib,os,sys,time,re,math
from datetime import date,datetime
from zoneinfo import ZoneInfo
import requests
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from update_daily_k import fetch_dated,valid_bar
P=ROOT/"research_market_cache"
P.mkdir(exist_ok=True)
read=lambda p:json.loads(p.read_text())
def write(p,v):
 tmp=p.with_suffix(".tmp");tmp.write_text(json.dumps(v,ensure_ascii=False,separators=(",",":")));tmp.replace(p)
ids=set(read(ROOT/"research/m7_universe.json"))
m=read(ROOT/"data/market_monitor.json")
dates=sorted({r["date"] for r in m["raw"] if r.get("index")})
end=os.environ["M7_END"]
assert end in dates and end>="2026-12-02"
now=datetime.now(ZoneInfo("Asia/Taipei"))
for d in dates:
 if not "2026-12-02"<d<=end:continue
 for market in ("twse","tpex"):
  p=P/(d+"_"+market+".json")
  if p.exists():
   j=read(p)
   if j["date"]==d and j["market"]==market and len(j["stocks"])>=(700 if market=="twse" else 500):continue
  rows=fetch_dated(market,d,now)
  rows={k:{x:b[x] for x in ("open","high","low","close","volume")} for k,b in rows.items() if len(k)==4 and k.isdigit() and not k.startswith("0") and b["time"]==d and valid_bar(b)}
  if len(rows)<(700 if market=="twse" else 500):raise RuntimeError(f"official quote coverage {d} {market}: {len(rows)}")
  write(p,{"date":d,"market":market,"stocks":rows})
  print("M7_OHLC",d,market,len(rows),flush=True)
if end=="2026-12-02":sys.exit(0)
sources={
"twse_ex":"https://www.twse.com.tw/rwd/zh/exRight/TWT49U",
"twse_reduction":"https://www.twse.com.tw/rwd/zh/reducation/TWTAUU",
"twse_par":"https://www.twse.com.tw/rwd/zh/change/TWTB8U",
"tpex_ex":"https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ",
"tpex_reduction":"https://www.tpex.org.tw/www/zh-tw/bulletin/revivt",
"tpex_par":"https://www.tpex.org.tw/www/zh-tw/bulletin/pvChgRslt"}
def clean(s):return re.sub(r"<[^>]*>|\s+","",str(s))
def iso(s):
 a=re.findall(r"\d+",str(s))
 if len(a)==1 and len(a[0]) in (7,8):a=[a[0][:-4],a[0][-4:-2],a[0][-2:]]
 if len(a)!=3:raise ValueError(s)
 y,m,d=map(int,a);return date(y+1911 if y<1911 else y,m,d).isoformat()
def num(x):
 try:
  v=float(clean(x).replace(",",""));return v if math.isfinite(v) else None
 except:return None
def pick(fields,row,patterns):
 for pattern in patterns:
  for i,f in enumerate(fields):
   if re.search(pattern,clean(f)):return row[i]
 return None
def request(url,params):
 for i in range(3):
  try:
   r=requests.get(url,params=params,headers={"User-Agent":"Mozilla/5.0","Accept":"application/json"},timeout=35)
   r.raise_for_status();return r.json()
  except Exception:
   if i==2:raise
   time.sleep(2*(i+1))
# Query year-to-date rather than interpreting a short-window empty response as proof.
# Require valid schema and successful official status; apply only incremental events.
evpath=ROOT/"evidence/event_evidence.json"
old=read(evpath)
base=[x for x in old if x["event"]["date"]<="2026-12-02"]
new=[]
manual={(x["date"],x["ticker"]):x for x in read(ROOT/"research/strength_foundation_manual_evidence.json")}
for key,url in sources.items():
 sep="" if key.startswith("twse") else "/"
 for year in range(2026,int(end[:4])+1):
  begin=f"{year}-01-01";finish=min(end,f"{year}-12-31")
  j=request(url,{"startDate":begin.replace("-",sep),"endDate":finish.replace("-",sep),"response":"json"})
  if str(j.get("stat","")).lower()!="ok":raise RuntimeError(f"corporate source {key}: {j.get('stat')}")
  schema=False;count=0
  for t in j.get("tables",[j]):
   fields=t.get("fields",[]);rows=t.get("data",[])
   if not fields or not isinstance(rows,list) or not any("代號" in str(x) for x in fields):continue
   schema=True
   for row in rows:
    if len(row)!=len(fields):raise RuntimeError(f"corporate schema {key}")
    d=iso(pick(fields,row,[r"除權.*日期",r"恢復買賣日期",r"恢復交易日期",r"日期"]))
    if not begin<=d<=finish:raise RuntimeError(f"corporate date {key} {d}")
    k=clean(pick(fields,row,[r"股票代號",r"證券代號",r"代號"]));count+=1
    if k not in ids or not "2026-12-02"<d<=end:continue
    prev=num(pick(fields,row,[r"除權息前.*價",r"除權前.*價",r"前一日收盤",r"停止買賣前.*價",r"最後交易日.*價"]))
    ref=num(pick(fields,row,[r"除權息參考價",r"除權參考價",r"恢復買賣.*參考價",r"恢復交易.*參考價"]))
    raw=dict(zip(fields,row));e=dict(source=key,date=d,ticker=k,prev=prev,ref=ref,factor=ref/prev if prev and ref else None,raw=raw)
    if not prev or not ref:raise RuntimeError(f"missing corporate reference {key} {d} {k}")
    if not key.endswith("_ex"):
     if (d,k) not in manual:raise RuntimeError(f"new restructure requires verified terms {d} {k}")
     candidates=[]
    elif manual.get((d,k),{}).get("kind")=="rights_only":
     candidates=[]
     print("M7_VERIFIED_RIGHTS_ONLY",d,k,flush=True)
    else:
     q=request("https://api.finmindtrade.com/api/v4/data",{"dataset":"TaiwanStockDividend","data_id":k,"start_date":begin,"end_date":finish})
     if q.get("status")!=200:raise RuntimeError(f"dividend candidate unavailable {k} {d}")
     candidates=[x for x in q.get("data",[]) if d in (x.get("CashExDividendTradingDate"),x.get("StockExDividendTradingDate"))]
     if not candidates and (d,k) not in manual:raise RuntimeError(f"new dividend terms unresolved {d} {k}")
    new.append(dict(event=e,mops_candidates=[],secondary_candidates=candidates))
  if not schema:raise RuntimeError(f"corporate schema absent {key}")
  if key.endswith("_ex") and count==0:raise RuntimeError(f"empty year-to-date corporate source {key}")
  print("M7_CORPORATE_SOURCE",key,year,count,flush=True)
keys=[(x["event"]["source"],x["event"]["date"],x["event"]["ticker"]) for x in new]
if len(keys)!=len(set(keys)):raise RuntimeError("duplicate incremental corporate event")
write(evpath,base+new)
print("M7_INCREMENTAL_EVENTS",len(new),flush=True)
