import os,json,pathlib,time,urllib.request,urllib.parse
root=pathlib.Path("research_market_cache")
token=os.environ.get("FINMIND_TOKEN","")
assert token,"FINMIND_TOKEN missing"
idx=json.loads(pathlib.Path("m7_historical_index.json").read_text())
out={}
for y in range(2019,2027):
 d=max(k for k in idx if k.startswith(str(y-1)))
 # Historical exchange presence, not the current listed universe.
 ids=set()
 for m in ("twse","tpex"):
  j=json.loads((root/(d+"_"+m+".json")).read_text())
  ids.update(k for k in j["stocks"] if len(k)==4 and k.isdigit() and not k.startswith(("0","91")))
 q=urllib.parse.urlencode(dict(dataset="TaiwanStockMarketValue",start_date=d,end_date=d))
 req=urllib.request.Request("https://api.finmindtrade.com/api/v4/data?"+q,headers={"Authorization":"Bearer "+token})
 with urllib.request.urlopen(req,timeout=90) as r: payload=json.load(r)
 assert payload.get("status")==200, ("FinMind access failure",d,payload.get("msg"))
 vals={}
 for r in payload["data"]:
  k=str(r["stock_id"])
  if k in ids and r["date"]==d:
   v=float(r["market_value"])
   if v>0:vals[k]=v
 assert len(vals)>=.98*len(ids),(d,"insufficient coverage",len(vals),len(ids))
 # Missing names cannot be assumed small; report and fail if any quoted ordinary share missing.
 assert not ids-set(vals),(d,"unverified market caps",sorted(ids-set(vals)))
 ranks=sorted(vals,key=lambda k:(-vals[k],k))[:300]
 assert len(ranks)==300
 out[str(y)]={"date":d,"tickers":ranks,"market_caps":{k:vals[k] for k in ranks},"coverage":len(vals),"source":"FinMind TaiwanStockMarketValue; historical TWSE/TPEx membership"}
 print("ANNUAL_MARKETCAP",y,d,len(vals),[(k,vals[k]) for k in ranks[:10]],"cutoff",vals[ranks[-1]],flush=True)
pathlib.Path("annual_marketcap_pools.json").write_text(json.dumps(out,ensure_ascii=False))
