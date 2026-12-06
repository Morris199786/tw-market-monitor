"""V6 controlled high-distance sweep, fixed V30, research only."""
import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path("data")
def read(p):return json.loads(p.read_text())
heat=read(P/"heatmap.json")
ids=read(pathlib.Path("research/m7_universe.json"))
old=read(P/"history/monitor-funds-2008-2023.json")
old=old if isinstance(old,list) else old["rows"]
idx=pd.Series({r["date"]:r["index"] for r in old+read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()
dates=idx.index
import os,sys
mode="official_heat"
if mode!="legacy":
 dates=dates[(dates>="2018-11-01")&(dates<="2020-12-31")]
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

import requests,re,calendar,time,hashlib
from datetime import date
out=pathlib.Path("foundation_audit");out.mkdir(exist_ok=True)
raw=out/"raw";raw.mkdir(exist_ok=True)
sources={
"twse_ex":"https://www.twse.com.tw/rwd/zh/exRight/TWT49U",
"twse_reduction":"https://www.twse.com.tw/rwd/zh/reducation/TWTAUU",
"twse_par":"https://www.twse.com.tw/rwd/zh/change/TWTB8U",
"tpex_ex":"https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ",
"tpex_reduction":"https://www.tpex.org.tw/www/zh-tw/bulletin/revivt",
"tpex_par":"https://www.tpex.org.tw/www/zh-tw/bulletin/pvChgRslt"}
def iso(s):
 a=re.findall(r"\d+",str(s))
 if len(a)==1 and len(a[0]) in (7,8):a=[a[0][:-4],a[0][-4:-2],a[0][-2:]]
 if len(a)!=3:raise ValueError(s)
 y,m,d=map(int,a);return date(y+1911 if y<1911 else y,m,d).isoformat()
def tables(j):
 if "tables" in j:return j["tables"]
 return [j]
def clean(s):return re.sub(r"<[^>]*>|\s+","",str(s))
def num(s):
 try:return float(clean(s).replace(",",""))
 except:return None
def pick(fields,row,patterns):
 for p in patterns:
  for i,f in enumerate(fields):
   if re.search(p,clean(f)):return row[i]
 return None
events=[];manifest=[];fail=[]
for key,url in sources.items():
 for start,end in [("2018-11-01","2018-12-31"),("2019-01-01","2019-12-31"),("2020-01-01","2020-12-31")]:
  params={"startDate":start.replace("-","" if key.startswith("twse") else "/"),"endDate":end.replace("-","" if key.startswith("twse") else "/"),"response":"json"}
  try:
   for attempt in range(3):
    try:
     r=requests.get(url,params=params,headers={"User-Agent":"Mozilla/5.0","Accept":"application/json"},timeout=35);r.raise_for_status();j=r.json();break
    except Exception:
     if attempt==2:raise
     time.sleep(3*(attempt+1))
   path=raw/(key+"_"+start+".json");path.write_text(json.dumps(j,ensure_ascii=False))
   status=str(j.get("stat","")).lower()
   if status!="ok":raise ValueError("source status "+status)
   n=0;matched=0;schema=[]
   for t in tables(j):
    fields=t.get("fields",[]);rows=t.get("data",[])
    if not fields or not isinstance(rows,list):continue
    if not any("代號" in str(x) for x in fields):continue
    schema.append(fields)
    for row in rows:
     if len(row)!=len(fields):raise ValueError("schema mismatch")
     d=iso(pick(fields,row,[r"除權.*日期",r"恢復買賣日期",r"恢復交易日期",r"日期"]))
     if not start<=d<=end:raise ValueError("out-of-range "+d)
     k=clean(pick(fields,row,[r"股票代號",r"證券代號",r"代號"]))
     n+=1
     if k not in ids:continue
     matched+=1
     prev=num(pick(fields,row,[r"除權息前.*價",r"除權前.*價",r"前一日收盤",r"停止買賣前.*價",r"最後交易日.*價"]))
     ref=num(pick(fields,row,[r"除權息參考價",r"除權參考價",r"恢復買賣.*參考價",r"恢復交易.*參考價"]))
     events.append(dict(source=key,date=d,ticker=k,prev=prev,ref=ref,factor=ref/prev if prev and ref else None,raw=dict(zip(fields,row))))
   if not schema:raise ValueError("no expected table schema")
   if key.endswith("_ex") and n==0:raise ValueError("empty long-range ex-dividend table")
   manifest.append(dict(source=key,start=start,end=end,rows=n,matched=matched,url=r.url,sha256=hashlib.sha256(path.read_bytes()).hexdigest(),schema=schema))
   print("SOURCE",key,start,end,n,matched,schema,flush=True)
  except Exception as e:
   fail.append(dict(source=key,start=start,end=end,error=str(e)));print("SOURCE_FAILURE",fail[-1],flush=True)
C,O,H,L,V=[pd.DataFrame(series[x],index=dates).where(lambda x:x>0) for x in series]
present=C.notna()&O.notna()&H.notna()&L.notna()
active=present.cumsum().gt(0)&present.iloc[::-1].cumsum().iloc[::-1].gt(0)
missing=active&~present
missing.stack().loc[lambda x:x].rename("missing").to_csv(out/"missing_active.csv")
bad=((L>O)|(L>C)|(H<O)|(H<C))
print("OHLC_AUDIT",len(ids),len(dates),"missing_active",int(missing.sum().sum()),"invalid_ohlc",int(bad.sum().sum()),flush=True)
ev=pd.DataFrame(events)
(out/"events.json").write_text(json.dumps(events,ensure_ascii=False,indent=2))
(out/"manifest.json").write_text(json.dumps(dict(sources=manifest,failures=fail),ensure_ascii=False,indent=2))
known={(x["date"],x["ticker"]) for x in events}
jumps=C/C.ffill().shift(1)-1
sus=jumps.abs().gt(.12)&present
unknown=[dict(date=d,ticker=k,change=float(jumps.loc[d,k])) for d,k in sus.stack().loc[lambda x:x].index if (d,k) not in known]
(out/"unexplained_jumps.json").write_text(json.dumps(unknown,ensure_ascii=False,indent=2))
print("UNEXPLAINED_JUMPS",len(unknown),unknown[:20],flush=True)
print("EVENT_COUNTS",ev.groupby("source").size().to_dict() if len(ev) else {},flush=True)
print("INVALID_FACTORS",sum(x["factor"] is None or x["factor"]<=0 for x in events),flush=True)
print("EXAMPLES",json.dumps([x for x in events if x["ticker"] in ("2327","2330")][:15],ensure_ascii=False),flush=True)
# Fail closed: collection alone is not a verified transaction ledger.
print("FOUNDATION_GATE BLOCKED: exact share ratios, distribution dates, cash amounts, unexplained jumps and missing sessions require reconciliation before model testing",flush=True)
if fail:raise SystemExit("Incomplete official source collection; see manifest")
