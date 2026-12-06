"""Read-only research cache: dated exchange OHLCV for all historical ordinary shares."""
import json,pathlib,sys,time,os
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor,as_completed
from zoneinfo import ZoneInfo
import requests
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from update_daily_k import dated_rows,valid_bar
P=ROOT/"research_market_cache";P.mkdir(exist_ok=True)
now=datetime.now(ZoneInfo("Asia/Taipei"))
old=json.loads((ROOT/"data/history/monitor-funds-2008-2023.json").read_text())
old=old if isinstance(old,list) else old["rows"]
cur=json.loads((ROOT/"data/market_monitor.json").read_text())
dates=sorted({r["date"] for r in old+cur["raw"] if r.get("index") and "2018-11-01"<=r["date"]<="2020-12-31"})
assert "2018-12-28" in dates and "2019-01-02" in dates and "2020-12-31" in dates
print("CALENDAR",len(dates),dates[0],dates[-1],flush=True)
part=os.environ.get("M7_YEAR","")
if part:dates=[d for d in dates if d.startswith(part)]
only=os.environ.get("M7_ONLY_DATES","").split(",")
if only[0]:dates=[d for d in dates if d in only]
def get(day,market):
 path=P/(day+"_"+market+".json")
 minimum=700 if market=="twse" else 500
 if path.exists():
  try:
   x=json.loads(path.read_text())
   if x["date"]==day and x["market"]==market and len(x["stocks"])>=minimum:return len(x["stocks"])
  except Exception:pass
 endpoints=[("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX",{"date":day.replace("-",""),"type":"ALLBUT0999","response":"json"})] if market=="twse" else [
 ("https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes",{"date":day.replace("-","/"),"id":"","response":"json"}),
 ("https://www.tpex.org.tw/www/zh-tw/afterTrading/otc",{"date":day.replace("-","/"),"type":"EW","response":"json"})]
 if market=="twse":
  endpoints += [("https://www.twse.com.tw/exchangeReport/MI_INDEX",{"date":day.replace("-",""),"type":"ALLBUT0999","response":"json"}),("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX",{"date":day.replace("-",""),"type":"ALL","response":"json"})]
 errs=[]
 for attempt in range(6):
  for url,params in endpoints:
   try:
    with requests.get(url,params=params,headers={"User-Agent":"Mozilla/5.0","Accept-Encoding":"identity"},timeout=(12,40)) as r:
     r.raise_for_status();payload=r.json()
    rows=dated_rows(payload,market,day,now)
    rows={k:{x:b[x] for x in ("open","high","low","close","volume")} for k,b in rows.items() if len(k)==4 and k.isdigit() and not k.startswith("0") and b["time"]==day and valid_bar(b)}
    if len(rows)<minimum:raise ValueError(f"coverage {len(rows)} < {minimum}")
    tmp=path.with_suffix(".tmp");tmp.write_text(json.dumps({"date":day,"market":market,"stocks":rows},separators=(",",":")));tmp.replace(path)
    time.sleep(1.5)
    return len(rows)
   except Exception as e:
    errs.append(str(e)[:200]);print("RETRY",day,market,url,str(e)[:150],flush=True)
  time.sleep(15*(attempt+1))
 raise RuntimeError(f"{day} {market}: {errs[-3:]}")
def market_run(market,workers=1):
 errors=[];counts=[]
 with ThreadPoolExecutor(max_workers=workers) as pool:
  jobs={pool.submit(get,d,market):d for d in dates}
  for job in as_completed(jobs):
   d=jobs[job]
   try:counts.append(job.result())
   except Exception as e:errors.append((d,str(e)));print("FETCH FAILED",market,d,str(e),flush=True)
   if (len(counts)+len(errors))%25==0:print("FETCH PROGRESS",market,len(counts),len(errors),"/",len(dates),flush=True)
 print("FETCH COMPLETE",market,len(counts),"/",len(dates),"range",min(counts,default=0),max(counts,default=0),flush=True)
 return errors
if __name__=="__main__":
 market=sys.argv[1] if len(sys.argv)>1 else ""
 if market not in ("twse","tpex"):raise ValueError("specify market")
 errors=market_run(market)
 (P/(market+"_errors.json")).write_text(json.dumps(errors))
 if errors:raise RuntimeError(f"{market}: {len(errors)} dates missing; do not run partial full-market backtest")
