"""SEC issuer repurchases: report only directly tagged actual amounts/shares, never authorization estimates."""
import datetime as dt,json,re
from pathlib import Path
from update_us_insider import get,SEC,DSEC,ROOT
TAGS={
 "payments":("PaymentsForRepurchaseOfCommonStock","PaymentsForRepurchaseOfEquity","PaymentsForRepurchaseOfOrdinaryShares","PaymentsForRepurchaseOfOwnShares","PurchaseOfTreasuryShares","PaymentsToAcquireOrRedeemEntitysShares"),
 "shares":("StockRepurchasedDuringPeriodShares","NumberOfSharesRepurchased","NumberOfOwnSharesRepurchased"),
 "price":("StockRepurchasedDuringPeriodAveragePricePaidPerShare",),
}
FORMS={"10-K","10-Q","10-K/A","10-Q/A","20-F","20-F/A","40-F","40-F/A","6-K","6-K/A"}
def extract(facts,ticker,cik,start):
 found={}
 for taxonomy in ("us-gaap","ifrs-full"):
  for kind,tags in TAGS.items():
   for tag in tags:
    for unit,items in facts.get(taxonomy,{}).get(tag,{}).get("units",{}).items():
     if not (unit=="shares" if kind=="shares" else bool(re.fullmatch(r"[A-Z]{3}",unit)) if kind=="payments" else bool(re.fullmatch(r"[A-Z]{3}/shares",unit))):continue
     for x in items:
      if x.get("form") not in FORMS or x.get("end","")<start or not x.get("start") or not x.get("filed") or not x.get("accn"):continue
      v=x.get("val")
      if not isinstance(v,(int,float)) or v<0:continue
      key=(kind,x["start"],x["end"],unit)
      prior=found.get(key)
      if prior and (prior["filed"],-tags.index(prior["tag"])) >= (x["filed"],-tags.index(tag)):continue
      found[key]=dict(ticker=ticker,kind=kind,tag=tag,taxonomy=taxonomy,unit=unit,start=x["start"],end=x["end"],filed=x["filed"],value=v,url=f"{SEC}/Archives/edgar/data/{cik}/{x['accn'].replace('-','')}/")
 return list(found.values())
def main():
 cfg=json.loads((ROOT/"watchlist.json").read_text())
 mapping={x["ticker"]:x["cik_str"] for x in get(SEC+"/files/company_tickers.json").json().values()}
 start=(dt.date.today()-dt.timedelta(days=730)).isoformat()
 coverage={}; rows=[]; evidence={}; audit={}; currencies={}
 from us_buyback_filing import scan
 prior_path=ROOT/"buybacks.json"
 prior=json.loads(prior_path.read_text()) if prior_path.exists() else {}
 scan_start=(dt.date.today()-dt.timedelta(days=460)).isoformat()
 import os
 repair=os.environ.get("BUYBACK_REPAIR_CACHE")=="1"
 prior_rows={t:[r for r in prior.get("rows",[]) if r["ticker"]==t] for t in cfg["tickers"]}
 cache_hits=0; fetched=0
 for ticker in cfg["tickers"]:
  if repair and os.environ.get("BUYBACK_CACHE_ONLY")=="1" and ticker in prior.get("coverage",{}):
   rows.extend(prior_rows[ticker]);coverage[ticker]=prior["coverage"][ticker];evidence[ticker]=prior.get("filing_evidence",{}).get(ticker,[]);audit[ticker]=prior.get("filing_audit",{}).get(ticker,"unknown");currencies[ticker]=prior.get("issuer_currency",{}).get(ticker);cache_hits+=1;continue
  if repair and ticker in prior.get("coverage",{}) and prior["coverage"][ticker] in ("tagged","no_supported_tags") and prior.get("filing_audit",{}).get(ticker)=="evidence_found" and prior.get("filing_evidence",{}).get(ticker):
   rows.extend(prior_rows[ticker]);coverage[ticker]=prior["coverage"][ticker]
   evidence[ticker]=prior["filing_evidence"][ticker];audit[ticker]="evidence_found"
   # Existing tagged USD facts or an SEC US-GAAP Assets currency check.
   units={x["unit"] for x in prior_rows[ticker] if x["kind"]=="payments"}
   currency=prior.get("issuer_currency",{}).get(ticker)
   if not currency and units=={"USD"}:currency="USD"
   if not currency:
    resp=get(f"{DSEC}/api/xbrl/companyfacts/CIK{mapping[ticker]:010d}.json")
    if resp is not None:
     units=resp.json()["facts"].get("us-gaap",{}).get("Assets",{}).get("units",{})
     currency="USD" if set(units)=={"USD"} else None
   currencies[ticker]=currency
   for doc in evidence[ticker]:doc["currency"]=currency
   cache_hits+=1
   print(ticker,"reused filing evidence",flush=True)
   continue
  fetched+=1
  try:
   cik=mapping[ticker]; resp=get(f"{DSEC}/api/xbrl/companyfacts/CIK{cik:010d}.json")
   if resp is None:raise RuntimeError("Missing companyfacts")
   facts=resp.json()["facts"]
   units=facts.get("us-gaap",{}).get("Assets",{}).get("units",{})
   currencies[ticker]="USD" if set(units)=={"USD"} else None
   found=extract(facts,ticker,cik,start)
   rows.extend(found);coverage[ticker]="tagged" if found else "no_supported_tags"
  except Exception as e:coverage[ticker]="failed";print(ticker,str(e),flush=True)
  try:
   evidence[ticker]=scan(get,SEC,DSEC,mapping[ticker],scan_start)
   audit[ticker]="evidence_found" if evidence[ticker] else "no_matching_passage"
  except Exception as e:
   audit[ticker]="scan_failed";evidence[ticker]=prior.get("filing_evidence",{}).get(ticker,[]);print(ticker,"filing scan:",str(e),flush=True)
  for doc in evidence.get(ticker,[]):doc["currency"]=currencies.get(ticker)
  print(ticker,coverage[ticker],audit[ticker],flush=True)
 if not rows or "failed" in coverage.values():raise RuntimeError("Incomplete issuer facts; preserve prior data")
 # Refresh only recent periodic reports when the cached latest quarter lacks a field.
 from us_buyback_verify import structured_filing_rows,structured_table_rows,reviewed_quarter_rows,quarterly_cash_rows,explicit_no_program_rows,item703_program_rows
 def isquarter(r):
  return r.get("period_scope")=="quarter" or bool(r.get("start") and 70<=(dt.date.fromisoformat(r["end"])-dt.date.fromisoformat(r["start"])).days+1<=110)
 gap_audit={};targeted=0
 if repair:
  derived=quarterly_cash_rows(rows)
  for t in coverage:
   docs=evidence.get(t,[])
   q=[r for r in rows+derived if r["ticker"]==t and isquarter(r)]+[r for r in structured_filing_rows(t,docs)+structured_table_rows(t,docs)+reviewed_quarter_rows(t,docs)+explicit_no_program_rows(t,docs)+item703_program_rows(t,docs,prior_rows.get(t,[])) if isquarter(r)]
   latest=max((r["end"] for r in q if r["kind"] in ("shares","payments")),default="")
   kinds={r["kind"] for r in q if r["end"]==latest}
   has_remaining=any(r["kind"]=="remaining" and r["end"]==latest for r in structured_filing_rows(t,docs))
   reason=("no_quarter" if not latest else "missing_amount_and_shares" if not {"payments","shares"}&kinds else "missing_amount" if "payments" not in kinds else "missing_shares" if "shares" not in kinds else "missing_remaining" if not has_remaining else "complete")
   gap_audit[t]={"before":reason,"latest_quarter":latest,"refresh":"not_needed"}
   # In cache-only repair, refresh only explicitly requested issuer-period failures.
   targets=set(os.environ.get("BUYBACK_TARGET_REFRESH","").split(","))-{""}
   if os.environ.get("BUYBACK_CACHE_ONLY")=="1":
    if t not in targets:continue
   elif reason=="complete":continue
   # Only periodic reports filed in the recent 160 days; older saved evidence stays intact.
   try:
    fresh=scan(get,SEC,DSEC,mapping[t],(dt.date.today()-dt.timedelta(days=160)).isoformat(),only_periodic=True)
    for doc in fresh:doc["currency"]=currencies.get(t)
    merged={x["url"]:x for x in docs}
    for doc in fresh:merged[doc["url"]]=doc
    evidence[t]=list(merged.values())
    if evidence[t]:audit[t]="evidence_found"
    gap_audit[t]["refresh"]="success";gap_audit[t]["documents"]=len(fresh);targeted+=1
   except Exception as e:
    gap_audit[t]["refresh"]="failed";gap_audit[t]["error"]=str(e)[:200]
 payload=dict(updated_at=dt.datetime.now(dt.timezone.utc).isoformat(),coverage=coverage,rows=rows,filing_evidence=evidence,filing_audit=audit,note="SEC US GAAP / IFRS 原始期間資料，保留原始幣別；未找到標籤不代表沒有回購。未包含回購授權及剩餘額度。")
 from us_buyback_verify import audit_payload,structured_filing_rows,structured_table_rows,quarterly_cash_rows,reviewed_quarter_rows,explicit_no_program_rows,item703_program_rows
 supplemental=[]
 for t,docs in evidence.items():
  supplemental.extend(structured_filing_rows(t,docs))
  supplemental.extend(structured_table_rows(t,docs))
  supplemental.extend(reviewed_quarter_rows(t,docs))
  supplemental.extend(explicit_no_program_rows(t,docs))
  supplemental.extend(item703_program_rows(t,docs,[r for r in rows if r["ticker"]==t]))
 supplemental.extend(quarterly_cash_rows(rows))
 # Source-reviewed ledger is separate from automated estimates; retain distinct bases.
 reviewed_path=ROOT/"buyback_reviewed.json"
 if reviewed_path.exists():
  reviewed=json.loads(reviewed_path.read_text())
  from urllib.parse import urlparse
  for row in reviewed["rows"]:
   assert row["ticker"] in coverage and urlparse(row["url"]).hostname=="www.sec.gov"
   assert row["kind"] in ("shares","payments","price","authorization","remaining")
   assert isinstance(row["value"],(int,float)) and row["value"]>=0 and row.get("evidence")
   assert any(f["ticker"]==row["ticker"] and f["url"]==row["url"] and f["status"]=="reviewed" for f in reviewed["reviewed_filings"])
   # Drop only identical same-basis values from the same document, never other periods.
   supplemental=[x for x in supplemental if not all(x.get(k)==row.get(k) for k in ("ticker","end","kind","unit","basis","period_scope","value","url"))]
   supplemental.append(row)
  payload["reviewed_filings"]=reviewed["reviewed_filings"]

 # Separate source-specific values; do not add or overwrite standard XBRL facts.
 payload["supplemental_rows"]=supplemental
 payload["issuer_currency"]=currencies
 payload["collection_audit"]={"cache_reused_issuers":cache_hits,"rescanned_issuers":fetched,"targeted_periodic_refresh":targeted,"mode":"repair" if repair else "full"}
 print("Collection audit:",payload["collection_audit"],flush=True)
 payload["structured_coverage"]={t:dict(tagged=coverage[t]=="tagged",actual=any(r["ticker"]==t and r["kind"] in ("payments","shares") for r in rows+supplemental),authorization=any(r["ticker"]==t and r["kind"]=="authorization" for r in supplemental),remaining=any(r["ticker"]==t and r["kind"]=="remaining" for r in supplemental)) for t in coverage}
 # Report exactly what remains missing in the newest usable quarter.
 for t in coverage:
  q=[r for r in rows+supplemental if r["ticker"]==t and isquarter(r) and r["kind"] in ("shares","payments","price")]
  end=max((r["end"] for r in q if r["kind"] in ("shares","payments")),default="")
  kinds={r["kind"] for r in q if r["end"]==end}
  missing=[k for k in ("payments","shares") if k not in kinds]
  gap_audit.setdefault(t,{})
  gap_audit[t].update(latest_usable_quarter=end or None,missing=missing,remaining_disclosed=any(r["ticker"]==t and r["kind"]=="remaining" and r["end"]==end for r in supplemental),status="no_quarter" if not end else "partial" if missing else "both_fields")
 payload["quarter_gap_audit"]=gap_audit
 (ROOT/"buyback_gap_audit.json").write_text(json.dumps({"updated_at":payload["updated_at"],"issuers":gap_audit},ensure_ascii=False,indent=1))
 print("Quarter gap audit:",{k:sum(x["status"]==k for x in gap_audit.values()) for k in ("no_quarter","partial","both_fields")},flush=True)
 payload["note"]="SEC原始期間、幣別及來源；實際回購與授權分開，未揭露不等於零。文字與表格補充資料保留獨立口徑。"
 print("Supplemental rows:",len(supplemental),"actual issuer coverage:",sum(v["actual"] for v in payload["structured_coverage"].values()),flush=True)
 payload["verification"]=audit_payload(payload)
 print("Common-share evidence audit:",payload["verification"]["summary"],flush=True)
 p=ROOT/"buybacks.tmp";p.write_text(json.dumps(payload,ensure_ascii=False,allow_nan=False));p.replace(ROOT/"buybacks.json")
if __name__=="__main__":main()
