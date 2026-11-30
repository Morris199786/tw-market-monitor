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
        rec=dict(ticker=t,accession=f["accession"],filed=f["filed"],url=f["url"],tag=tag,context=ctx,unit=unit,raw=raw,scale=x.get("scale"),sign=x.get("sign"),format=x.get("format"),nil=x.get("xsi:nil"),fact_id=x.get("id"))
        candidates.append(rec)
        kind=TAGS.get(concept)
        if not kind or not tag.startswith("us-gaap:") or ctx.get("dimensions") or not ctx.get("startdate") or not ctx.get("enddate") or x.get("xsi:nil")=="true":continue
        if str(ctx.get("identifier","")).lstrip("0")!=str(f["cik"]).lstrip("0"):continue
        if not (unit=="shares" if kind=="shares" else bool(re.fullmatch("[A-Z]{3}",unit or "")) if kind=="payments" else bool(re.fullmatch("[A-Z]{3}/shares",unit or ""))):continue
        fmt=x.get("format","").split(":")[-1]
        if fmt not in ("num-dot-decimal","numdotdecimal","","fixed-zero"):continue
        rawnum="0" if fmt=="fixed-zero" and raw.strip() in ("—","–","-","0","") else raw.replace(",","").strip()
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
        if c.get("nil")=="true" or c.get("sign")=="-":continue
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


def extra_evidence(html):
    soup=BeautifulSoup(html,"html.parser")
    for el in soup.find_all(lambda e:local(e.name) in {"header","hidden","context","unit"}):
        if el.parent:el.decompose()
    blocks=[]
    for el in soup.find_all(["p","div","li","td","th"]):
        if el.find(["p","div","table"]):continue
        txt=" ".join(el.get_text(" ",strip=True).split())
        if 0<len(txt)<4000:blocks.append(txt)
    out=[]
    for i,b in enumerate(blocks):
        if re.search(r"issuer (?:purchases|repurchases) of equity securities|purchases of (?:our|its|the company.s) equity securities|purchases of (?:its|our) own equity securities|(?:no|not have any) (?:stock|share) repurchases|purchases of equity securities|did not (?:purchase|repurchase)|no (?:purchases|repurchases)|no .*repurchase program",b,re.I):
            out.append(b)
            if re.search(r"issuer (?:purchases|repurchases) of equity securities|purchases of equity securities",b,re.I):
                out.extend(blocks[i+1:i+4])
    return list(dict.fromkeys(out))

def explicit_zero(t,f,doc):
    out=[];period=f.get("period")
    if not period:return out
    for p in doc.get("section_evidence",[])+doc.get("passages",[]):
        if len(p)>4000:continue
        for sentence in re.split(r"(?<=[.!?])\s+",p):
            if not re.search(r"(?:did not (?:purchase|repurchase|have any (?:purchases|repurchases) of)|no (?:purchases|repurchases) of|there were no (?:purchases|repurchases) of)\s+(?:(?:any(?: of)?|shares of)\s+)*(?:our|its|the company.s|the registrant.s|common|ordinary|equity)\s*(?:common stock|ordinary shares|equity securities|common shares|stock|shares|equity securities)?",sentence,re.I):continue
            if re.search(r"preferred|employee|withholding|loan|debt|convertible|third.party|subsequent",sentence,re.I):continue
            if not re.search(r"common stock|ordinary shares|common shares|(?:our|its|the company.s|the registrant.s) equity securities",sentence,re.I):continue
            scope=None
            m=re.search(r"(three months|year|fiscal year|twelve months|quarter) ended ([A-Za-z]+ \d{1,2}, \d{4})",sentence,re.I)
            if m:
                try: end=dt.datetime.strptime(m[2],"%B %d, %Y").date().isoformat()
                except ValueError:continue
                if end!=period:continue
                scope="year" if "year" in m[1].lower() or "twelve" in m[1].lower() else "quarter"
            else:
                m=re.search(r"(?:fourth quarter|last quarter|fourth fiscal quarter) (?:of (?:fiscal )?(?:year )?)?(\d{4})",sentence,re.I)
                if m and f["form"].removesuffix("/A")=="10-K" and int(m[1])==int(period[:4]):scope="quarter"
            if scope:
                out.append(dict(ticker=t,kind="shares",value=0,unit="shares",end=period,period_scope=scope,filed=f["filed"],url=f["url"],accession=f["accession"],source="sec_explicit_equity_zero",basis="reported_repurchase",taxonomy="filing",tag="explicit_zero",evidence=sentence))
    return out

def aligned_zero_table(t,f,doc):
    out=[];period=f.get("period")
    if not period:return out
    end=dt.date.fromisoformat(period)
    for grid in doc.get("tables",[]):
        for i,h in enumerate(grid):
            hdr=" ".join(h)
            if not all(re.search(x,hdr,re.I) for x in (r"total number of shares purchased",r"average price paid",r"publicly announced",r"dollar value.*may yet be purchased")):continue
            context=" ".join(p for p in doc.get("passages",[]) if len(p)<4000)
            if not re.search(r"common stock repurchase program|repurchase of common stock|repurchase of (?:our|its) common stock",context,re.I):continue
            if re.search(r"preferred (?:stock|shares).{0,50}repurchase program|repurchase program.{0,50}preferred (?:stock|shares)",context,re.I):continue
            months=[];totals=[]
            for row in grid[i+1:]:
                cells=[c.strip() for c in row if c.strip() and c.strip()!="$"]
                if not cells:continue
                label=cells[0]
                z={"—","–","-","0","0.0","0.00"}
                if re.fullmatch(r"total(?: for the quarter)?",label,re.I):
                    if len(cells)>=4 and all(c in z for c in cells[1:4]):totals.append(row)
                    continue
                m=re.match(r"(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, (\d{4})",label,re.I)
                if m and len(cells)==5 and all(c in z for c in cells[1:4]):
                    months.append((int(m[2])*12+dt.datetime.strptime(m[1],"%B").month,row,cells[4]))
            if len(totals)!=1 or [x[0] for x in months]!=list(range(end.year*12+end.month-2,end.year*12+end.month+1)):continue
            ev={"header":h,"months":[x[1] for x in months],"total":totals[0]}
            base=dict(ticker=t,end=period,filed=f["filed"],url=f["url"],accession=f["accession"],source="sec_item703_aligned_zero",taxonomy="filing",evidence=ev)
            out.append(dict(base,kind="shares",value=0,unit="shares",period_scope="quarter",basis="program_shares",tag="public_program_shares"))
            # Authorization is not execution; only explicit currency and unscaled full-dollar header.
            v=months[-1][2].replace(",","")
            if doc.get("currency")=="USD" and not re.search(r"in (?:thousands|millions|billions)|\b000s\b",hdr,re.I) and re.fullmatch(r"\d+",v) and "$" in months[-1][1]:
                out.append(dict(base,kind="remaining",value=int(v),unit="USD",period_scope="as_of",basis="authorization",tag="remaining_authorization"))
    return out


def program_table_v5(t,f,doc):
    # Exact monthly program shares and displayed average price; do not infer cash paid.
    out=[];period=f.get("period")
    if not period:return out
    end=dt.date.fromisoformat(period)
    context=" ".join(p for p in doc.get("passages",[]) if len(p)<4000)
    if not re.search(r"common stock|common shares|ordinary shares",context,re.I):return out
    mixed=bool(re.search(r"repurchase and withholding program|repurchase.{0,40}and.{0,40}withholding program|including the RSA Withholding Program",context,re.I))
    if mixed:return out
    for grid in doc.get("tables",[]):
        for i,h in enumerate(grid):
            hdr=" ".join(h)
            if not all(re.search(x,hdr,re.I) for x in (r"total number of shares purchased",r"average price paid",r"(?:publicly announced|under share repurchase program)",r"(?:dollar|number).{0,100}(?:future purchases|may yet be purchased|available)")):continue
            # Positive share quantities require explicit shares scale; 'except share and per share amounts' or unscaled table header alone is insufficient unless caption confirms.
            if re.search(r"in (?:thousands|millions|billions)",hdr,re.I):continue
            if not re.search(r"(?:except share and per share amounts|shares and per share amounts|shares in units)",context,re.I):continue
            months=[];total=[]
            def val(x):
                if x in ("—","–","-","0","0.0","0.00"):return 0
                x=x.replace(",","")
                return int(x) if re.fullmatch(r"\d+",x) else None
            for row in grid[i+1:]:
                cells=[c.strip() for c in row if c.strip() and c.strip()!="$"]
                if not cells:continue
                if re.fullmatch(r"total(?: for the quarter)?",cells[0],re.I):
                    if len(cells)==3 and val(cells[1])==val(cells[2]) and val(cells[1]) is not None:total.append(val(cells[2]))
                    continue
                m=re.match(r"(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, (\d{4})",cells[0],re.I)
                if m and len(cells)==5:
                    a,b=val(cells[1]),val(cells[3])
                    if a is not None and b is not None and a==b:months.append((int(m[2])*12+dt.datetime.strptime(m[1],"%B").month,b,row))
            if len(total)!=1 or [x[0] for x in months]!=list(range(end.year*12+end.month-2,end.year*12+end.month+1)) or sum(x[1] for x in months)!=total[0]:continue
            out.append(dict(ticker=t,kind="shares",value=total[0],unit="shares",end=period,period_scope="quarter",filed=f["filed"],url=f["url"],accession=f["accession"],source="sec_item703_program_shares_v5",basis="program_shares",taxonomy="filing",tag="public_program_shares",evidence={"header":h,"months":[x[2] for x in months],"total":total[0]}))
    return out

def mixed_scope_review(d):
    doc=d["evidence"]
    passages=[p for p in doc.get("passages",[]) if len(p)<4000]
    context=" ".join(passages)
    if re.search(r"repurchase and withholding program|including the RSA Withholding Program",context,re.I):
        return {"category":"mixed_program_requires_separation","reasons":["ordinary share purchases and employee withholding combined"],"examples":[p[:1000] for p in passages if re.search(r"repurchase and withholding program|including the RSA Withholding Program",p,re.I)][:4]}
    if re.search(r"repurchase of common stock upon termination",context,re.I):
        return {"category":"termination_related_repurchase_review","reasons":["termination-related stock purchase; verify employee or contractual scope"],"examples":[p[:700] for p in passages if "upon termination" in p.lower()][:4]}
    return None

def classify_evidence(d):
    doc=d["evidence"]
    rows=d["rows"]+d["supplemental"]+d.get("recovered_rows",[])
    if rows:
        return {"category":"parser_gap_recovered" if d.get("recovered_rows") and not (d["rows"] or d["supplemental"]) else "evidence_extracted","reasons":sorted({r.get("source","unknown") for r in rows}),"positive_execution_verified":False}
    mixed=mixed_scope_review(d)
    if mixed:return mixed
    patterns={
        "preferred_security":r"preferred (?:stock|shares)|redeemable preferred",
        "debt_or_convertible":r"convertible|senior (?:unsecured )?notes|repurchase (?:the |of )?notes|debt instrument",
        "loan_or_financial_asset":r"loan|financial asset|securitiz",
        "employee_tax_or_equity":r"withhold|employee|restricted stock|equity awards|stock options",
        "treasury_retirement":r"treasury (?:share|stock)s? (?:retirement|cancellation)|retirement of .{0,50}treasury",
        "eps_accounting":r"treasury stock method|dilutive|earnings per share",
        "share_exchange_or_issuance":r"exchange agreement|preferred exchange|shares? (?:were |are )?issued|issuance|stock split",
        "balance_only":r"^treasury (?:stock|shares)(?:\s*[-,:(]|\s*$)"
    }
    target=re.compile(r"(?:repurchase|buyback|purchase).{0,70}(?:common stock|ordinary shares|common shares|own shares|our equity securities)|(?:common stock|ordinary shares|common shares).{0,40}repurchas|(?:share|stock) repurchase (?:plan|program)|publicly announced",re.I)
    passages=[p for p in doc.get("passages",[]) if len(p)<4000 and not re.match(r"^\d{10}\s",p)]
    hits={};unknown=[];possible=[]
    for p in passages:
        matches=[k for k,v in patterns.items() if re.search(v,p,re.I)]
        for k in matches:hits.setdefault(k,p[:700])
        if target.search(p):possible.append(p[:700])
        elif not matches and not re.search(r"^item \d|^issuer purchases",p,re.I):unknown.append(p[:700])
    tags=sorted({c["tag"] for c in d["candidates"]})
    target_tags=[t for t in tags if not re.search(r"debt|note|loan|financialasset|withhold|employee|preferred|noncontrolling",t,re.I)]
    if doc.get("tables") or possible or target_tags:
        cat="possible_parser_gap_or_mixed_scope"
    elif hits and not unknown:
        cat="non_target_evidence_only"
    elif not passages and not tags and not doc.get("tables"):
        cat="no_target_disclosure_located"
    else:cat="other_requires_review"
    return {"category":cat,"reasons":list(hits),"examples":hits,"possible_target":possible[:3],"unclassified":unknown[:3],"candidate_tags":tags,"positive_execution_verified":False}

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
    recovered+=aligned_zero_table(d["ticker"],d["filing"],d["evidence"])
    recovered+=explicit_zero(d["ticker"],d["filing"],d["evidence"])
    recovered+=program_table_v5(d["ticker"],d["filing"],d["evidence"])
    d["recovered_rows"]=recovered
    doc=d["evidence"]
    if d["rows"] or d["supplemental"] or recovered:
        status="extracted"
    elif not d["candidates"] and not doc.get("passages") and not doc.get("tables"):
        status="no_matching_evidence"
    else:
        status="needs_review"
    d["status"]=status
    d["diagnostic_version"]=5
    d["root_cause"]=root_cause(d)
    d["diagnosis"]=classify_evidence(d)
    return d
def main():
    # Imported lazily: regression module imports the parser for replay.
    from verify_buyback_regression import compare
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
    attempted=0;errors=[];quarantine=[];accepted=0;accepted_keys=set()
    def accept(p,old,new):
        nonlocal accepted
        previous=old if old is not None else {"rows":[],"status":"pending"}
        verdict=compare(previous,new)
        if not verdict["pass"]:
            quarantine.append(dict(ticker=new["ticker"],accession=new["filing"]["accession"],url=new["filing"]["url"],reason="per_filing_regression",details=verdict,proposed=new))
            return False
        write(p,new);accepted+=1;accepted_keys.add((new["ticker"],new["filing"]["accession"]))
        return True
    for t,f in jobs:
        p=OUT/t/(f["accession"]+".json")
        saved=None
        if p.exists():
            saved=json.loads(p.read_text())
            if saved.get('diagnostic_version')==5:continue
            if saved.get('status')=='extracted' or saved.get('diagnostic_version')==4 and 'section_evidence' in saved.get('evidence',{}):
                try:
                    import copy
                    accept(p,saved,diagnose(copy.deepcopy(saved)))
                except Exception as e:
                    errors.append(dict(ticker=t,accession=f["accession"],url=f["url"],error=str(e)[:300]))
                continue
            # Re-download unresolved originals because the previous evidence was filtered.
        if attempted>=args.limit:continue
        attempted+=1
        try:
            r=get(f["url"])
            if r is None:raise RuntimeError("SEC source missing")
            if "<html" not in r.text[:10000].lower():raise RuntimeError("not HTML")
            rows,candidates=inline(r.text,t,f)
            doc=dict(form=f["form"],period=f["period"],filed=f["filed"],url=f["url"],currency=prior.get("issuer_currency",{}).get(t),**extract_html(r.text),section_evidence=extra_evidence(r.text))
            tagged=[x for x in prior.get("rows",[]) if x["ticker"]==t]+rows
            supplemental=structured_filing_rows(t,[doc])+structured_table_rows(t,[doc])+reviewed_quarter_rows(t,[doc])+item703_program_rows(t,[doc],tagged)
            p.parent.mkdir(exist_ok=True)
            accept(p,saved,diagnose(dict(ticker=t,filing=f,status="extracted" if rows or supplemental else "needs_review",rows=rows,supplemental=supplemental,candidates=candidates,evidence=doc)))
            print(t,f["accession"],len(rows),len(supplemental),len(candidates),flush=True)
        except Exception as e:
            errors.append(dict(ticker=t,accession=f["accession"],url=f["url"],error=str(e)[:300]));print(t,"pending",str(e)[:200],flush=True)
    counts=Counter(); per={}; causes=Counter(); categories=Counter(); unresolved=[]; review=[]
    for t,f in jobs:
        p=OUT/t/(f["accession"]+".json")
        status="pending"
        if p.exists():
            d=json.loads(p.read_text());status=d["status"]
            causes[d.get("root_cause","not_rescanned")]+=1
            diag=d.get("diagnosis",{"category":"not_rescanned"})
            categories[diag["category"]]+=1
            review.append(dict(ticker=t,accession=f["accession"],url=f["url"],period=f["period"],status=status,**diag))
            if status!="extracted":unresolved.append(dict(ticker=t,accession=f["accession"],url=f["url"],status=status,root_cause=d.get("root_cause","not_rescanned"),candidate_tags=sorted({c["tag"] for c in d["candidates"]}),passages=len(d["evidence"].get("passages",[])),tables=len(d["evidence"].get("tables",[]))))
        counts[status]+=1
        per.setdefault(t,Counter())[status]+=1
    # Durable retry queue: retain older failures until the same filing is accepted.
    queue_path=OUT/"quarantine.json"
    queue=json.loads(queue_path.read_text()) if queue_path.exists() else []
    keyed={(x["ticker"],x["accession"]):x for x in queue}
    for x in quarantine+errors:keyed[(x["ticker"],x["accession"])]=x
    # A current successful record is not enough to clear a previous failed proposal;
    # only an explicit successful reprocessing clears it (tracked below).
    for k in accepted_keys:keyed.pop(k,None)
    write(queue_path,list(keyed.values()))
    write(OUT/"unresolved_audit.json",unresolved)
    write(OUT/"filing_diagnosis.json",review)
    audit=dict(accepted_this_run=accepted,quarantined_this_run=len(quarantine),retry_queue=len(keyed),diagnosis_categories=dict(categories),root_causes=dict(causes),periodic_filings=len(jobs),event_filings_pending_screen=events,attempted_this_run=attempted,status_counts=dict(counts),issuers=per,errors=errors,publication="held",provider="deterministic_no_ai")
    write(OUT/"audit.json",audit);print(json.dumps(audit),flush=True)
    if errors or quarantine:print("PARTIAL_UPDATE: individual failures isolated; successful filings retained",flush=True)
if __name__=="__main__":main()
