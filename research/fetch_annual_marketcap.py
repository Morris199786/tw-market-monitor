"""Historical listed-share capitalization from exchange dated reports.
Do not use today's shares or liquidity as a proxy."""
import json,pathlib,time,re,urllib.request,urllib.parse,math
root=pathlib.Path("research_market_cache")
idx=json.loads(pathlib.Path("m7_historical_index.json").read_text())
out={}
def number(s):
 try:
  x=float(str(s).replace(",","").strip())
  return x if math.isfinite(x) and x>0 else None
 except (ValueError,TypeError):return None
def dateval(v):
 s=str(v).strip()
 if re.fullmatch(r"\d{8}",s):return s[:4]+"-"+s[4:6]+"-"+s[6:]
 if re.fullmatch(r"\d{7}",s):return str(int(s[:3])+1911)+"-"+s[3:5]+"-"+s[5:]
 m=re.fullmatch(r"(\d{2,4})[-/](\d{1,2})[-/](\d{1,2})",s)
 if m:
  a,b,c=map(int,m.groups());return f"{a+1911 if a<1911 else a:04d}-{b:02d}-{c:02d}"
def get(url,params):
 for i in range(3):
  try:
   req=urllib.request.Request(url+"?"+urllib.parse.urlencode(params),headers={"User-Agent":"Mozilla/5.0","Accept":"application/json"})
   with urllib.request.urlopen(req,timeout=60) as r:return json.load(r)
  except Exception as e:
   print("SOURCE_RETRY",url,type(e).__name__,str(e)[:150],flush=True)
   time.sleep(2+i)
 raise RuntimeError("source unavailable "+url)
def fields_rows(j,d):
 if not isinstance(j,dict):raise ValueError("unexpected schema")
 dates=[dateval(j.get(k)) for k in ("date","reportDate","report_date")]
 tables=j.get("tables") or [j]
 for t in tables:
  td=[dateval(t.get(k)) for k in ("date","reportDate","report_date")]
  if d not in dates+td:continue
  if any(x and x!=d for x in dates+td):continue
  f=t.get("fields",t.get("aaFields",[]))
  rows=t.get("data",t.get("aaData",[]))
  if f and rows:yield [re.sub(r"\s+","",str(x)) for x in f],rows
def shares(j,d):
 ans={}
 for f,rows in fields_rows(j,d):
  code=next((i for i,x in enumerate(f) if x in ("證券代號","股票代號","代號")),None)
  n=next((i for i,x in enumerate(f) if x in ("發行股數","發行股數(股)","上市股數","上櫃股數","已發行股數","發行股份總數")),None)
  if code is None or n is None:continue
  for r in rows:
   k=str(r[code]).strip();v=number(r[n])
   if v:ans[k]=v
 return ans
for y in range(2019,2027):
 d=max(k for k in idx if k.startswith(str(y-1)))
 caps={}; audit={}
 for m in ("twse","tpex"):
  j=json.loads((root/(d+"_"+m+".json")).read_text())
  assert j["date"]==d and j["market"]==m
  prices={k:number(v.get("close")) for k,v in j["stocks"].items() if len(k)==4 and k.isdigit() and k[0]!="0"}
  prices={k:v for k,v in prices.items() if v is not None}
  if m=="twse":
   sources=[("https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS",dict(date=d.replace("-",""),selectType="ALLBUT0999",response="json")),("https://www.twse.com.tw/fund/MI_QFIIS",dict(date=d.replace("-",""),selectType="ALLBUT0999",response="json"))]
  else:
   sources=[("https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes",dict(date=d.replace("-","/"),response="json")),("https://www.tpex.org.tw/www/zh-tw/insti/qfii",dict(date=d.replace("-","/"),response="json"))]
  best={};used=None
  for url,params in sources:
   try:
    payload=get(url,params)
    f=shares(payload,d)
    print("SOURCE_COVERAGE",d,m,url,len(f),len(set(f)&set(prices)),len(prices),flush=True)
    if len(set(f)&set(prices))>len(set(best)&set(prices)):best=f;used=url
    if set(prices)<=set(best):break
   except Exception as e:print("SOURCE_ERROR",d,m,str(e)[:300],flush=True)
  missing=sorted(set(prices)-set(best))
  assert not missing,(d,m,"unverified listed shares",len(missing),missing[:100])
  for k,v in prices.items():
   assert k not in caps
   caps[k]=v*best[k]
  audit[m]={"count":len(prices),"source":used}
 ranks=sorted(caps,key=lambda k:(-caps[k],k))[:300]
 assert len(ranks)==300
 out[str(y)]={"date":d,"tickers":ranks,"market_caps":{k:caps[k] for k in ranks},"coverage":len(caps),"source":"dated exchange listed shares x official raw closing price","audit":audit}
 print("ANNUAL_MARKETCAP",y,d,len(caps),[(k,caps[k]) for k in ranks[:10]],"cutoff",caps[ranks[-1]],flush=True)
pathlib.Path("annual_marketcap_pools.json").write_text(json.dumps(out,ensure_ascii=False))
