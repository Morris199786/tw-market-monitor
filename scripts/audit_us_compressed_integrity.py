"""Read-only integrity audit of all compressed US ownership data in the checkout."""
import gzip,json,hashlib,math,datetime
from pathlib import Path
from collections import Counter
from update_us_insider import clean,classify
ROOT=Path("data/us_insider")
def read(p):return json.loads(p.read_bytes()) if p.suffix!=".gz" else json.load(gzip.open(p,"rt",encoding="utf-8"))
def key(r):return (r["ticker"],r["accession"],r["row"],r["owner_id"])
def close(a,b):return math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-7)
def main():
 report={"checked_at":datetime.datetime.now(datetime.timezone.utc).isoformat(),"files":[],"issues":[]}
 def check(ok,msg):
  if not ok:report["issues"].append(msg)
 for p in sorted(ROOT.rglob("*.gz")):
  try:
   obj=read(p);report["files"].append({"file":str(p),"sha256":hashlib.sha256(p.read_bytes()).hexdigest(),"compressed_bytes":p.stat().st_size,"items":len(obj)})
  except Exception as e:check(False,f"{p}: {e}")
 d=read(ROOT/"latest.json.gz");cache=read(ROOT/"filing_cache.json.gz")
 raw=[r for e in cache["entries"].values() for r in e["rows"]]
 expected,quarantine=clean(raw)
 expected=[classify(r) for r in expected if d["start"]<=r["date"]<=d["as_of"]]
 rows=d["transactions"]+d["sales"];actual={key(r):r for r in rows};want={key(r):r for r in expected}
 check(len(actual)==len(rows),"duplicate published transaction keys")
 check(set(actual)==set(want),"published transaction identities differ from independent cached replay")
 for k in actual.keys()&want.keys():
  a,b=actual[k],want[k]
  check(all(a.get(x)==b.get(x) for x in ("ticker","security","security_class","purchase_class","side","date","filed")) and close(a["raw_shares"],b["shares"]) and close(a["raw_price"],b["price"]) and close(a["amount"],b["amount"]),f"cache replay mismatch {k}")
  check(close(a["raw_shares"]*a["raw_price"],a["amount"]) and close(a["shares"]*a["price"],a["amount"]),f"amount mismatch {k}")
 check(len(cache["entries"])==sum(v["filings"] for v in d["coverage"].values()),"cache filing count mismatch")
 check(set(d["coverage"])==set(read(ROOT/"watchlist.json")["tickers"]),"watchlist coverage mismatch")
 check(Counter(key(x) for x in quarantine)==Counter(key(x) for x in d["quarantine"]),"quarantine differs from replay")
 for t,p in d["prices"].items():
  check(all(x["open"]>0 and x["close"]>0 for x in p) and [x["date"] for x in p]==sorted(set(x["date"] for x in p)),f"invalid price series {t}")
 report["insider"]={"published_at":d["updated_at"],"tickers":len(d["coverage"]),"filings":len(cache["entries"]),"raw_rows":len(raw),"buy_rows":len(d["transactions"]),"sell_rows":len(d["sales"]),"quarantined":len(d["quarantine"]),"prices":len(d["prices"]),"stale_prices":d["stale_prices"]}
 rawdir=ROOT/"institutional_raw";acc=set();groups=set();effective=set()
 for p in sorted(rawdir.glob("20*.json.gz")):
  for x in read(p):
   check(x["accession"] not in acc,f"duplicate 13F accession {x['accession']}");acc.add(x["accession"]);groups.add((x["cik"],x["period"]))
   check(x["period"]==p.name[:10],f"raw period mismatch {x['accession']}")
 for p in sorted(rawdir.glob("effective-*.json.gz")):
  for x in read(p):
   k=(x["cik"],x["period"]);check(k not in effective and k in groups,f"invalid effective group {k}");effective.add(k)
   check(not(set(x.get("excluded_cusips",[]))&set(x["positions"])),f"excluded security published {k}")
 inst=read(ROOT/"institutional.json");n=0
 for t,m in inst["shards"].items():
  p=ROOT/m["file"];check(hashlib.sha256(p.read_bytes()).hexdigest()==m["sha256"],f"13F shard hash mismatch {t}")
  rr=read(p)["rows"];n+=len(rr);check(len(rr)==m["count"],f"shard count {t}")
  check(all(x["ticker"]==t and close(x["shares"]-x["previous_shares"],x["change"]) for x in rr),f"shard arithmetic {t}")
 check(n==inst["row_count"],"13F published total mismatch")
 report["institutional"]={"published_at":inst["updated_at"],"raw_accessions":len(acc),"raw_groups":len(groups),"effective_groups":len(effective),"published_rows":n,"audit":inst["reconciliation_audit"]}
 p=ROOT/"buybacks.json"
 if p.exists():
  b=read(p);report["buyback"]={"published_at":b.get("updated_at"),"coverage":len(b.get("coverage",{})),"tagged_rows":len(b.get("rows",[])),"supplemental_rows":len(b.get("supplemental_rows",[]))}
  for x in b.get("rows",[])+b.get("supplemental_rows",[]):
   check(isinstance(x.get("value"),(int,float)) and math.isfinite(x["value"]) and x["value"]>=0 and bool(x.get("url")),"invalid buyback numeric or source field")
 (ROOT/"compressed_integrity_audit.json").write_text(json.dumps(report,ensure_ascii=False,indent=1))
 print("INTEGRITY_AUDIT",json.dumps({k:v for k,v in report.items() if k!="files"},ensure_ascii=False))
 print("Compressed files decoded:",len(report["files"]))
 if report["issues"]:raise SystemExit(1)
if __name__=="__main__":main()
