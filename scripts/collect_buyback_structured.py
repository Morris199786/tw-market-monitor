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
# Re-evaluate saved evidence without downloading the filing again.
def recover_saved(t,f,doc,candidates):
    out=[]
    for c in candidates:
        tag=c["tag"];ctx=c.get("context",{});unit=c.get("unit")
        if str(ctx.get("identifier","")).lstrip("0")!=str(f["cik"]).lstrip("0"):continue
        kind=None;basis=None;end=ctx.get("enddate");start=ctx.get("startdate")
        if tag=="us-gaap:StockRepurchasedDuringPeriodShares" and unit=="shares" and not ctx.get("dimensions") and start and end and (c.get("format") or "").split(":")[-1]=="fixed-zero":
            kind="shares";basis="reported_repurchase";value=0
        elif tag=="us-gaap:StockRepurchaseProgramRemainingAuthorizedRepurchaseAmount1" and not ctx.get("dimensions") and ctx.get("instant") and re.fullmatch("[A-Z]{3}",unit or ""):
            kind="remaining";basis="authorization";end=ctx["instant"]
            raw=c["raw"].replace(",","").strip()
            if not re.fullmatch(r"\d+(?:\.\d+)?",raw) or c.get("sign")=="-":continue
            if (c.get("format") or "").split(":")[-1] not in ("","num-dot-decimal","numdotdecimal"):continue
            value=float(raw)*10**int(c.get("scale") or 0)
        if kind:
            row=dict(ticker=t,kind=kind,value=value,unit=unit,end=end,filed=f["filed"],url=f["url"],accession=f["accession"],tag=tag.split(":")[-1],taxonomy="us-gaap",source="sec_inline_xbrl_recovery",basis=basis,evidence=c)
            if start:row["start"]=start
            else:row["period_scope"]="as_of"
            out.append(row)
    # Explicit current-quarter zero, not inferred from missing disclosures.
    period=f.get("period")
    for passage in doc.get("passages",[]):
        m=re.search(r"During the three months ended ([A-Za-z]+\s+\d{1,2},\s*\d{4})\s*,\s*(?:we|the company) did not repurchase (?:any )?shares of (?:our|its) common stock\b",passage,re.I)
        if not m:continue
        try:d=dt.datetime.strptime(m[1],"%B %d, %Y").date().isoformat()
        except ValueError:continue
        if d!=period:continue
        out.append(dict(ticker=t,kind="shares",value=0,unit="shares",end=d,period_scope="quarter",filed=f["filed"],url=f["url"],accession=f["accession"],source="sec_explicit_program_zero",basis="reported_repurchase",taxonomy="filing",tag="explicit_zero",evidence=passage))
    # Keep candidate groups with conflicting values unresolved.
    by=defaultdict(list)
    for row in out:by[(row["kind"],row["unit"],row.get("start"),row["end"],row.get("period_scope"))].append(row)
    return [v[0] for v in by.values() if len({x["value"] for x in v})==1]
def zero_program_table(t,f,doc):
    # Explicit three monthly program cells and total, all zero; no scale inference.
    out=[]
    if f["form"].removesuffix("/A") not in ("10-Q","10-K") or not f.get("period"):return out
    end=dt.date.fromisoformat(f["period"])
    for grid in doc.get("tables",[]):
        for i,h in enumerate(grid):
            cols=[j for j,c in enumerate(h) if re.search(r"number.*(?:shares|stock).*purchased.*publicly announced",c,re.I)]
            if len(cols)!=1:continue
            j=cols[0]
            ks=[k for k,c in enumerate(h) if k>j and re.search(r"may yet be purchased|remaining|maximum",c,re.I)]
            if len(ks)!=1:continue
            k=ks[0]
            if not any(re.search("average price",c,re.I) for c in h[:j]):continue
            context=" ".join(doc.get("passages",[]))
            if not re.search(r"common (?:stock|shares) repurchase program|repurchase (?:of )?(?:our|its|the company.s) common stock",context,re.I):continue
            if re.search(r"preferred (?:stock|shares).{0,80}repurchas|repurchas.{0,80}preferred (?:stock|shares)",context,re.I):continue
            months=[];total=[]
            for row in grid[i+1:]:
                if len(row)<=j:continue
                cells=[c.strip() for c in row[j:k] if c.strip()]
                if len(cells)!=1 or cells[0] not in ("—","–","-","0","0.0"):continue
                label=row[0]
                if re.fullmatch(r"total(?: for the quarter)?",label,re.I):total.append(row);continue
                m=re.search(r"(January|February|March|April|May|June|July|August|September|October|November|December).{0,35}\b(\d{4})\b",label,re.I)
                if m:months.append((int(m[2])*12+dt.datetime.strptime(m[1],"%B").month,row))
            ix=[m for m,row in months]
            if len(total)!=1 or ix!=list(range(end.year*12+end.month-2,end.year*12+end.month+1)):continue
            out.append(dict(ticker=t,kind="shares",value=0,unit="shares",end=f["period"],period_scope="quarter",filed=f["filed"],url=f["url"],accession=f["accession"],source="sec_item703_explicit_zero",basis="program_shares",taxonomy="filing",tag="public_program_shares",evidence={"header":h,"months":[row for m,row in months],"total":total[0]}))
    return out

def root_cause(d):
    doc=d["evidence"];c=d["candidates"]
    if d["status"]=="extracted":return "verified_evidence_present"
    if not c and not doc.get("passages") and not doc.get("tables"):return "no_matching_evidence_after_rescan"
    own=re.compile(r"common (?:stock|shares)|ordinary shares|share repurchase program|stock repurchase program|purchase of own shares",re.I)
    debt=re.compile(r"debt|convertible|senior notes|bond|employee|withholding|preferred|noncontrolling",re.I)
    passages=doc.get("passages",[])
    if doc.get("tables"):return "table_requires_security_period_or_unit_verification"
    if any(own.search(p) for p in passages):return "common_share_text_requires_period_or_amount_verification"
    if any(own.search(x["tag"].replace("CommonStock","common stock").replace("OrdinaryShares","ordinary shares")) for x in c):return "common_share_tag_requires_context_verification"
    if (passages or c) and all(debt.search(p) for p in passages) and all(debt.search(x["tag"]) for x in c):return "non_target_debt_or_equity_compensation_only"
    return "unclassified_candidate_requires_review"

def diagnose(d):
    recovered=recover_saved(d["ticker"],d["filing"],d["evidence"],d["candidates"])
    recovered+=zero_program_table(d["ticker"],d["filing"],d["evidence"])
    d["recovered_rows"]=recovered
    doc=d["evidence"]
    if d["rows"] or d["supplemental"] or recovered:
        status="extracted"
    elif not d["candidates"] and not doc.get("passages") and not doc.get("tables"):
        status="no_matching_evidence"
    else:
        status="needs_review"
    d["status"]=status
    d["diagnostic_version"]=3
    d["root_cause"]=root_cause(d)
    return d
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
        if p.exists():
            saved=json.loads(p.read_text())
            if saved.get('diagnostic_version')==3:continue
            if saved.get('status')=='extracted':
                write(p,diagnose(saved));continue
            # Re-download unresolved originals because the previous evidence was filtered.
        if attempted>=args.limit:continue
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
            write(p,diagnose(dict(ticker=t,filing=f,status="extracted" if rows or supplemental else "needs_review",rows=rows,supplemental=supplemental,candidates=candidates,evidence=doc)))
            print(t,f["accession"],len(rows),len(supplemental),len(candidates),flush=True)
        except Exception as e:
            errors.append(dict(ticker=t,accession=f["accession"],error=str(e)[:300]));print(t,"pending",str(e)[:200],flush=True)
    counts=Counter(); per={}; causes=Counter(); unresolved=[]
    for t,f in jobs:
        p=OUT/t/(f["accession"]+".json")
        status="pending"
        if p.exists():
            d=json.loads(p.read_text());status=d["status"]
            causes[d.get("root_cause","not_rescanned")]+=1
            if status!="extracted":unresolved.append(dict(ticker=t,accession=f["accession"],url=f["url"],status=status,root_cause=d.get("root_cause","not_rescanned"),candidate_tags=sorted({c["tag"] for c in d["candidates"]}),passages=len(d["evidence"].get("passages",[])),tables=len(d["evidence"].get("tables",[]))))
        counts[status]+=1
        per.setdefault(t,Counter())[status]+=1
    write(OUT/"unresolved_audit.json",unresolved)
    audit=dict(root_causes=dict(causes),periodic_filings=len(jobs),event_filings_pending_screen=events,attempted_this_run=attempted,status_counts=dict(counts),issuers=per,errors=errors,publication="held",provider="deterministic_no_ai")
    write(OUT/"audit.json",audit);print(json.dumps(audit),flush=True)
    if errors:raise SystemExit("Some SEC downloads failed; checkpoints preserved")
if __name__=="__main__":main()
