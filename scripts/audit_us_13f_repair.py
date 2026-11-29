"""Diagnostic-only audit of every previously unresolved 13F manager-quarter.
Reads permanent snapshots, fetches only accessions without verified line data.
Does not change published holdings, infer zeroes, or choose an ambiguous total.
"""
import datetime as dt
import gzip,json,re,hashlib
from collections import Counter,defaultdict
from pathlib import Path
from urllib.parse import quote
from xml.etree import ElementTree as ET
from update_us_insider import get,SEC,DSEC,ROOT
from us_13f_reconcile import reconcile,amendment

RAW=ROOT/"institutional_raw"
REPORT=RAW/"repair_diagnostic.json"
SOURCE=RAW/"repair_source_evidence.json.gz"

def counter(lines):return Counter(tuple(x) for x in lines)
def pair(a,b,tracked):
    aa,bb=counter(a),counter(b)
    same=sum((aa&bb).values())
    only_a=sum((aa-bb).values());only_b=sum((bb-aa).values())
    if not only_a and not only_b:rel="exact_repeat"
    elif not only_a and only_b:rel="full_original_plus_new"
    elif only_a and not only_b:rel="subset"
    elif same:rel="partial_repeat"
    else:rel="disjoint"
    def ordinary(x):return len(x)>=12 and x[0] in tracked and not x[3] and x[4]=="SH"
    ac={x[0] for x in aa if ordinary(x)};bc={x[0] for x in bb if ordinary(x)}
    dup=aa&bb
    return dict(relation=rel,original_lines=sum(aa.values()),later_lines=sum(bb.values()),
                exact_repeated_lines=same,original_only_lines=only_a,later_only_lines=only_b,
                tracked_overlap_count=len(ac&bc),
                tracked_identical_lines=sum(n for x,n in dup.items() if ordinary(x)),
                tracked_identical_security_count=len({x[0] for x in dup if ordinary(x)}),
                original_has_identical_internal_lines=any(n>1 for n in aa.values()),
                later_has_identical_internal_lines=any(n>1 for n in bb.values()))

def normalize_period(s):
    for fmt in ("%Y-%m-%d","%m-%d-%Y","%m/%d/%Y","%d-%b-%Y"):
        try:return dt.datetime.strptime(s or "",fmt).date().isoformat()
        except ValueError:pass
    return None

def inspect(entry,tracked):
    """Record official source contradictions instead of treating them as missing."""
    base=f"{SEC}/Archives/edgar/data/{int(entry['cik'])}/{entry['accession'].replace('-','')}/"
    idx=get(base+"index.json")
    if idx is None:raise ValueError("missing SEC filing index")
    cover=None;tables=[];urls=[]
    for item in idx.json()["directory"]["item"]:
        name=item["name"]
        if not name.lower().endswith(".xml"):continue
        url=base+quote(name)
        resp=get(url)
        if resp is None:raise ValueError("missing indexed XML")
        root=ET.fromstring(resp.content)
        for node in root.iter():node.tag=node.tag.rsplit("}",1)[-1]
        if root.tag=="edgarSubmission":
            if cover is not None:raise ValueError("multiple cover XML")
            cover=root;urls.append(url)
        elif root.tag=="informationTable":
            tables.append(root);urls.append(url)
    if cover is None or not tables:raise ValueError("missing cover or information table")
    def val(path):return (cover.findtext(path) or "").strip()
    period=normalize_period(val(".//periodOfReport") or val(".//reportCalendarOrQuarter"))
    cik=val(".//credentials/cik") or val(".//filer/cik")
    if period!=entry["period"] or not cik or int(cik)!=int(entry["cik"]):
        raise ValueError("manager or reporting period mismatch")
    lines=[];totals=defaultdict(lambda:[0,0])
    for root in tables:
        for row in root.findall("infoTable"):
            def f(path):return " ".join((row.findtext(path) or "").split())
            line=[f("cusip").upper(),f("nameOfIssuer"),f("titleOfClass"),f("putCall"),
                  f("shrsOrPrnAmt/sshPrnamtType"),f("shrsOrPrnAmt/sshPrnamt"),f("value"),
                  f("investmentDiscretion"),f("otherManager"),f("votingAuthority/Sole"),
                  f("votingAuthority/Shared"),f("votingAuthority/None")]
            if not line[0] or not line[5].isdigit() or not line[6].isdigit():
                raise ValueError("unreadable holding row")
            lines.append(line)
            if line[0] in tracked and not line[3] and line[4]=="SH":
                totals[line[0]][0]+=int(line[5]);totals[line[0]][1]+=int(line[6])
    def integer(s):return int(s) if s.isdigit() else None
    expected=integer(val(".//tableEntryTotal"));declared_value=integer(val(".//tableValueTotal"))
    actual_value=sum(int(x[6]) for x in lines)
    metadata_match=(val(".//amendmentType").strip().upper()==str(entry.get("amendment_type") or "").strip().upper()
                    and (val(".//amendmentNo") or "")==str(entry.get("amendment_number") or ""))
    return dict(lines=lines,urls=urls,source="official_xml",cover_count=expected,xml_count=len(lines),
                count_matches=expected==len(lines),cover_value=declared_value,xml_value=actual_value,
                value_matches=declared_value==actual_value,tracked_totals_match=dict(totals)==entry["positions"],
                metadata_match=metadata_match,report_type=val(".//reportType"),
                confidential=val(".//isConfidentialOmitted"),
                amendment_type=val(".//amendmentType"),amendment_number=val(".//amendmentNo"),
                line_sha256=hashlib.sha256(json.dumps(lines,ensure_ascii=False,separators=(",",":")).encode()).hexdigest())

def manager_filings(cik,period,cache):
    if cik not in cache:
        r=get(f"{DSEC}/submissions/CIK{int(cik):010d}.json")
        if r is None:raise ValueError("missing SEC manager submissions")
        obj=r.json()["filings"];blocks=[obj["recent"]]
        for f in obj.get("files",[]):
            if f["filingTo"]>=period:
                rr=get(DSEC+"/submissions/"+f["name"])
                if rr is None:raise ValueError("missing SEC historical manager submissions")
                blocks.append(rr.json())
        filings={}
        for b in blocks:
            for form,p,acc,filed in zip(b["form"],b["reportDate"],b["accessionNumber"],b["filingDate"]):
                if form in ("13F-HR","13F-HR/A"):
                    filings[acc]=dict(accession=acc,form=form,period=normalize_period(p),filed=filed)
        cache[cik]=list(filings.values())
    return [f for f in cache[cik] if f["period"]==period]

def main():
    published=json.loads((ROOT/"institutional.json").read_text())
    targets=published["targeted_repair"]["unresolved"]
    target_keys={(x["cik"],x["period"]):x for x in targets}
    groups=defaultdict(list);tracked=set()
    for p in sorted(RAW.glob("20*.json.gz")):
        with gzip.open(p,"rt",encoding="utf-8") as f:
            for e in json.load(f):
                tracked.update(e["positions"])
                k=(e["cik"],e["period"])
                if k in target_keys:groups[k].append(e)
    assert set(groups)==set(target_keys), "missing target group in permanent snapshots"
    evidence={}
    if SOURCE.exists():
        with gzip.open(SOURCE,"rt",encoding="utf-8") as f:evidence=json.load(f)
    out=[];fetched=0;cached=0;metadata_cache={}
    for k,target in target_keys.items():
        es=sorted(groups[k],key=lambda e:(e["filed"],e["accession"]))
        assert {e["accession"] for e in es}==set(target["accessions"]), "target accessions changed"
        state,status=reconcile(es)
        sources=[];available=[]
        for e in es:
            acc=e["accession"];raw=e.get("verified_lines")
            if raw is not None:
                cached+=1
                info=dict(lines=raw,source="previously_verified_snapshot",xml_count=len(raw),
                          count_matches=True,tracked_totals_match=True,metadata_match=True)
            elif acc in evidence and "lines" in evidence[acc]:
                info=evidence[acc];cached+=1
            else:
                try:
                    info=inspect(e,tracked);evidence[acc]=info;fetched+=1
                except Exception as ex:
                    info=dict(source="unresolved",error=str(ex)[:240])
            s={key:v for key,v in info.items() if key!="lines"}
            s.update(accession=acc,form=e["form"],filed=e["filed"],
                     cached_amendment_type=e.get("amendment_type"),cached_amendment_number=e.get("amendment_number"),
                     report_type=e.get("report_type"),confidential=e.get("confidential"))
            sources.append(s)
            if "lines" in info:available.append((e,info))
        pairs=[]
        for i,(a,ia) in enumerate(available):
            for b,ib in available[i+1:]:
                p=pair(ia["lines"],ib["lines"],tracked)
                p.update(earlier=a["accession"],later=b["accession"],
                         later_form=b["form"],later_amendment_type=b.get("amendment_type"),
                         both_source_counts_verified=bool(ia.get("count_matches") and ib.get("count_matches")),
                         both_tracked_totals_match=bool(ia.get("tracked_totals_match") and ib.get("tracked_totals_match")))
                pairs.append(p)
        extra=[];chain_error=None
        if target["reason"] in ("amendment_sequence","ambiguous_original"):
            try:extra=[x for x in manager_filings(k[0],k[1],metadata_cache) if x["accession"] not in target["accessions"]]
            except Exception as ex:chain_error=str(ex)[:240]
        if state is not None:decision="resolved_by_existing_verified_cache"
        elif extra:decision="retrieve_missing_chain_accessions"
        elif any(not s.get("count_matches") or not s.get("tracked_totals_match") or not s.get("metadata_match") for s in sources):
            decision="source_contradiction_or_missing_xml"
        elif target["reason"]=="amendment_sequence":decision="unresolved_amendment_chain"
        elif target["reason"]=="ambiguous_original":decision="multiple_originals_require_scope_review"
        elif any(p["relation"]=="full_original_plus_new" and amendment(p["later_amendment_type"])=="add" and p["both_source_counts_verified"] and p["both_tracked_totals_match"] for p in pairs):
            decision="supplement_repeats_full_original_plus_new"
        elif any(p["tracked_identical_lines"] for p in pairs):
            decision="partial_tracked_duplicate_requires_security_level_review"
        else:decision="other_overlap_or_missing_line_evidence"
        out.append(dict(cik=k[0],period=k[1],original_reason=target["reason"],current_status=status,
                        decision=decision,accessions=sources,pairwise=pairs,
                        additional_official_accessions=extra,chain_error=chain_error))
    report=dict(updated_at=dt.datetime.now(dt.timezone.utc).isoformat(),baseline_updated_at=published["updated_at"],
                baseline_row_count=published["row_count"],group_count=len(out),
                decision_counts=dict(Counter(x["decision"] for x in out)),
                verified_cache_accessions=cached,official_xml_downloads=fetched,groups=out,
                note="Diagnostic only; no holdings published or presumed zero. Full repeated-table evidence is not a legal restatement.")
    assert len(out)==len(targets) and sum(report["decision_counts"].values())==len(targets)
    with gzip.GzipFile(filename=str(SOURCE),mode="wb",mtime=0) as f:
        f.write(json.dumps(evidence,ensure_ascii=False,separators=(",",":")).encode())
    REPORT.write_text(json.dumps(report,ensure_ascii=False,indent=1))
    print("13F diagnostic:",json.dumps({k:v for k,v in report.items() if k!="groups"},ensure_ascii=False),flush=True)

def self_test():
    x=["A","issuer","COM","","SH","10","100","SOLE","","10","0","0"]
    y=["B","issuer","COM","","SH","12","120","SOLE","","12","0","0"]
    z=["A","issuer","COM","","SH","15","150","SOLE","","15","0","0"]
    assert pair([x,y],[x,y,z],{"A"})["relation"]=="full_original_plus_new"
    assert pair([x,y],[x,y,z],{"A"})["tracked_identical_lines"]==1
    assert pair([x,y],[x,z],{"A"})["relation"]=="partial_repeat"
    assert pair([x,x],[x],{"A"})["relation"]=="subset"
    assert pair([x],[x],{"A"})["relation"]=="exact_repeat"
    assert pair([x],[z],{"A"})["relation"]=="disjoint"
    print("13F diagnostic self-test passed")

if __name__=="__main__":
    import sys
    if "--self-test" in sys.argv:self_test()
    else:main()
