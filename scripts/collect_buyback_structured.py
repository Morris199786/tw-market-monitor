"""Deterministic SEC history staging, never invokes AI or publishes production."""
import argparse, datetime as dt, json, re, math
from pathlib import Path
from collections import Counter, defaultdict
from bs4 import BeautifulSoup
from update_us_insider import ROOT,get
from us_buyback_filing import extract_html, PERIODIC
from us_buyback_verify import structured_filing_rows, structured_table_rows, reviewed_quarter_rows, item703_program_rows
OUT=ROOT/"buyback_structured"
# Exact standard tags only; custom/dimensional concepts retained as candidates.
TAGS={"PaymentsForRepurchaseOfCommonStock":"payments","StockRepurchasedDuringPeriodShares":"shares","StockRepurchasedDuringPeriodAveragePricePaidPerShare":"price"}
def write(p,d):
    tmp=p.with_suffix(".tmp");tmp.write_text(json.dumps(d,ensure_ascii=False,allow_nan=False,indent=1)+"\n");tmp.replace(p)
def local(s):return s.split(":")[-1].lower()
def inline(html,t,f):
    soup=BeautifulSoup(html,"html.parser")
    contexts={}
    for c in soup.find_all(lambda e:local(e.name)=="context"):
        parts={local(x.name):x.get_text(strip=True) for x in c.find_all(lambda e:local(e.name) in {"startdate","enddate","instant","identifier"})}
        parts["dimensions"]=[{"axis":x.get("dimension"),"member":x.get_text(strip=True)} for x in c.find_all(lambda e:local(e.name) in {"explicitmember","typedmember"})]
        contexts[c.get("id")]=parts
    units={}
    for u in soup.find_all(lambda e:local(e.name)=="unit"):
        measures=[x.get_text(strip=True).split(":")[-1] for x in u.find_all(lambda e:local(e.name)=="measure")]
        units[u.get("id")]="/".join(measures)
    rows=[]; candidates=[]
    for x in soup.find_all(lambda e:local(e.name)=="nonfraction"):
        tag=x.get("name",""); concept=tag.split(":")[-1]
        if not re.search(r"repurchas|buyback|treasuryshares|purchaseofownshares",concept,re.I):continue
        ctx=contexts.get(x.get("contextref"),{});unit=units.get(x.get("unitref"));raw=x.get_text(strip=True)
        rec=dict(ticker=t,accession=f["accession"],filed=f["filed"],url=f["url"],tag=tag,context=ctx,unit=unit,raw=raw,scale=x.get("scale"),sign=x.get("sign"),format=x.get("format"),fact_id=x.get("id"))
        candidates.append(rec)
        kind=TAGS.get(concept)
        if not kind or not tag.startswith("us-gaap:") or ctx.get("dimensions") or not ctx.get("startdate") or not ctx.get("enddate") or x.get("xsi:nil")=="true":continue
        if str(ctx.get("identifier","")).lstrip("0")!=str(f["cik"]).lstrip("0"):continue
        if not (unit=="shares" if kind=="shares" else bool(re.fullmatch("[A-Z]{3}",unit or "")) if kind=="payments" else bool(re.fullmatch("[A-Z]{3}/shares",unit or ""))):continue
        if x.get("format","").split(":")[-1] not in ("num-dot-decimal","numdotdecimal",""):continue
        rawnum=raw.replace(",","").strip()
        if not re.fullmatch(r"\d+(?:\.\d+)?",rawnum) or x.get("sign")=="-":continue
        value=float(rawnum)*10**int(x.get("scale","0"))
        if not math.isfinite(value) or value<0:continue
        rows.append(dict(ticker=t,kind=kind,value=value,unit=unit,start=ctx["startdate"],end=ctx["enddate"],filed=f["filed"],url=f["url"],accession=f["accession"],tag=concept,taxonomy="us-gaap",source="sec_inline_xbrl",basis="cash_flow" if kind=="payments" else "reported_repurchase",evidence=rec))
    # Conflicting same-context facts never get silently chosen.
    by=defaultdict(list)
    for row in rows:by[(row["kind"],row["unit"],row["start"],row["end"])].append(row)
    return [v[0] for v in by.values() if len({x["value"] for x in v})==1],candidates
def main():
    ap=argparse.ArgumentParser();ap.add_argument("--limit",type=int,default=500);args=ap.parse_args()
    if not 0<=args.limit<=5000:raise ValueError("limit out of range")
    manifest=json.loads((ROOT/"buyback_history_manifest.json").read_text())
    prior=json.loads((ROOT/"buybacks.json").read_text())
    OUT.mkdir(exist_ok=True)
    jobs=[];events=0
    for t,issuer in manifest["issuers"].items():
        for f in issuer["filings"]:
            if f["form"].removesuffix("/A") in PERIODIC:jobs.append((t,dict(f,cik=issuer["cik"])))
            else:events+=1
    jobs.sort(key=lambda v:(v[1]["filed"],v[0]),reverse=True)
    attempted=0;errors=[]
    for t,f in jobs:
        p=OUT/t/(f["accession"]+".json")
        if p.exists():continue
        if attempted>=args.limit:break
        attempted+=1
        try:
            r=get(f["url"])
            if r is None:raise RuntimeError("SEC source missing")
            if "<html" not in r.text[:10000].lower():raise RuntimeError("not HTML")
            rows,candidates=inline(r.text,t,f)
            doc=dict(form=f["form"],period=f["period"],filed=f["filed"],url=f["url"],currency=prior.get("issuer_currency",{}).get(t),**extract_html(r.text))
            tagged=[x for x in prior.get("rows",[]) if x["ticker"]==t]+rows
            supplemental=structured_filing_rows(t,[doc])+structured_table_rows(t,[doc])+reviewed_quarter_rows(t,[doc])+item703_program_rows(t,[doc],tagged)
            p.parent.mkdir(exist_ok=True)
            write(p,dict(ticker=t,filing=f,status="extracted" if rows or supplemental else "needs_review",rows=rows,supplemental=supplemental,candidates=candidates,evidence=doc))
            print(t,f["accession"],len(rows),len(supplemental),len(candidates),flush=True)
        except Exception as e:
            errors.append(dict(ticker=t,accession=f["accession"],error=str(e)[:300]));print(t,"pending",str(e)[:200],flush=True)
    counts=Counter(); per={}
    for t,f in jobs:
        p=OUT/t/(f["accession"]+".json")
        status="pending"
        if p.exists():
            d=json.loads(p.read_text());status=d["status"]
        counts[status]+=1
        per.setdefault(t,Counter())[status]+=1
    audit=dict(periodic_filings=len(jobs),event_filings_pending_screen=events,attempted_this_run=attempted,status_counts=dict(counts),issuers=per,errors=errors,publication="held",provider="deterministic_no_ai")
    write(OUT/"audit.json",audit);print(json.dumps(audit),flush=True)
    if errors:raise SystemExit("Some SEC downloads failed; checkpoints preserved")
if __name__=="__main__":main()
