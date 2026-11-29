"""Split saved SEC evidence into review inputs without downloading filings."""
import json
from pathlib import Path
from collections import defaultdict
ROOT=Path("data/us_insider")
def main():
    old=json.loads((ROOT/"buybacks.json").read_text())
    watch=json.loads((ROOT/"watchlist.json").read_text())["tickers"]
    ledger=json.loads((ROOT/"buyback_reviewed.json").read_text())
    out=ROOT/"buyback_review_inputs";out.mkdir(exist_ok=True)
    for t in watch:
        docs=old.get("filing_evidence",{}).get(t,[])
        payload={"ticker":t,"coverage":old.get("coverage",{}).get(t),"currency":old.get("issuer_currency",{}).get(t),"filing_evidence":docs,"xbrl":[r for r in old.get("rows",[]) if r["ticker"]==t],"prior_supplemental":[r for r in old.get("supplemental_rows",[]) if r["ticker"]==t],"reviewed":[x for x in ledger["reviewed_filings"] if x["ticker"]==t]}
        (out/(t+".json")).write_text(json.dumps(payload,ensure_ascii=False,indent=1))
    print("Prepared",len(watch),"issuer files; existing evidence only, not complete filing inventory")
if __name__=="__main__":main()
