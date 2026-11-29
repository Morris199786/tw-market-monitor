"""Inventory all watched issuers' SEC filings for initial buyback history review."""
import datetime as dt
import json
from urllib.parse import quote
from update_us_insider import ROOT, SEC, DSEC, get

FORMS={"10-K","10-Q","20-F","40-F","8-K","6-K"}
def main():
    now=dt.date.today()
    start=(now-dt.timedelta(days=730)).isoformat()
    tickers=json.loads((ROOT/"watchlist.json").read_text())["tickers"]
    mapping={x["ticker"]:x["cik_str"] for x in get(SEC+"/files/company_tickers.json").json().values()}
    ledger=json.loads((ROOT/"buyback_reviewed.json").read_text())
    reviewed={(x["ticker"],x["accession"]) for x in ledger["reviewed_filings"] if x["status"]=="reviewed"}
    issuers={}
    for t in tickers:
        item={"ticker":t,"cik":mapping.get(t),"status":"pending","filings":[]}
        issuers[t]=item
        try:
            cik=mapping[t]
            response=get(f"{DSEC}/submissions/CIK{cik:010d}.json")
            if response is None:raise RuntimeError("submissions unavailable")
            obj=response.json()
            blocks=[obj["filings"]["recent"]]
            for f in obj["filings"].get("files",[]):
                if f["filingTo"]>=start:
                    x=get(DSEC+"/submissions/"+f["name"])
                    if x is None:raise RuntimeError("historical submissions unavailable")
                    blocks.append(x.json())
            seen=set()
            for b in blocks:
                for i,acc in enumerate(b["accessionNumber"]):
                    form=b["form"][i]; filed=b["filingDate"][i]; period=b["reportDate"][i]
                    if form.removesuffix("/A") not in FORMS or filed<start or acc in seen:continue
                    seen.add(acc)
                    item["filings"].append(dict(accession=acc,form=form,filed=filed,period=period,url=f"{SEC}/Archives/edgar/data/{cik}/{acc.replace('-','')}/{quote(b['primaryDocument'][i],safe='/')}",items=b.get("items",[""]*len(b["form"]))[i],review_status="reviewed" if (t,acc) in reviewed else "pending"))
            item["filings"].sort(key=lambda x:(x["filed"],x["accession"]),reverse=True)
            item["status"]="indexed"
        except Exception as e:
            item["status"]="index_failed"
            item["error"]=str(e)[:300]
        print(t,item["status"],len(item["filings"]),flush=True)
    out=dict(schema_version=1,mode="initial_history",filing_date_from=start,filing_date_to=now.isoformat(),issuers=issuers,summary=dict(issuers=len(issuers),indexed=sum(x["status"]=="indexed" for x in issuers.values()),filings=sum(len(x["filings"]) for x in issuers.values()),reviewed=sum(f["review_status"]=="reviewed" for x in issuers.values() for f in x["filings"])))
    (ROOT/"buyback_history_manifest.json").write_text(json.dumps(out,ensure_ascii=False,indent=1)+"\n")
    print(out["summary"],flush=True)
if __name__=="__main__":main()
