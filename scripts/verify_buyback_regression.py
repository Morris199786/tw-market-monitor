"""Fail-closed, per-filing regression against an immutable SEC staging baseline.

Cached replay tests recovery and supplemental extraction. Full replay reads SEC
originals and reruns all extraction layers; neither mode publishes buybacks.
"""
import argparse
import copy
import hashlib
import json
import subprocess
from collections import defaultdict, Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path

from collect_buyback_structured import (
    ROOT, OUT, get, inline, extract_html, extra_evidence, diagnose,
    structured_filing_rows, structured_table_rows, reviewed_quarter_rows,
    item703_program_rows, PERIODIC,
)

BASELINE = "a3cc9d3743105fde012cda50b95a745f6517665e"
REL = "data/us_insider/buyback_structured"
FIELDS = ("ticker", "kind", "unit", "start", "end", "period_scope", "basis")
LAYERS = ("rows", "supplemental", "recovered_rows")

def git_json(ref, path):
    return json.loads(subprocess.check_output(["git", "show", f"{ref}:{path}"]))

def canonical(row):
    try:
        n = Decimal(str(row["value"]))
        if not n.is_finite():
            raise ValueError("nonfinite value")
        value = str(n.normalize()) if n else "0"
    except (InvalidOperation, KeyError, TypeError) as exc:
        raise ValueError("invalid numeric value") from exc
    return tuple(str(row.get(k) or "") for k in FIELDS) + (value,)

def rows(d):
    return [r for layer in LAYERS for r in d.get(layer, [])]

def values(d):
    return {canonical(r) for r in rows(d)}

def group(vals):
    out = defaultdict(set)
    for v in vals:
        out[v[:-1]].add(v[-1])
    return out

def compare(old, new):
    a, b = values(old), values(new)
    ga, gb = group(a), group(b)
    lost, added = a-b, b-a
    conflicts = []
    for k, vs in gb.items():
        if len(vs)>1 and vs != ga.get(k,set()):
            conflicts.append({"identity":k,"old":sorted(ga.get(k,set())),"new":sorted(vs)})
    issues = []
    for r in rows(new):
        if canonical(r) in added:
            if not r.get("evidence") or not r.get("url") or not r.get("source"):
                issues.append({"reason":"new_row_missing_provenance","row":canonical(r)})
            if not all(r.get(k) for k in ("ticker","kind","unit","end","basis")):
                issues.append({"reason":"new_row_missing_semantic_fields","row":canonical(r)})
            if r.get("ticker") != new.get("ticker") or r.get("url") != new["filing"]["url"]:
                issues.append({"reason":"new_row_source_mismatch","row":canonical(r)})
    if old.get("status")=="extracted" and new.get("status")!="extracted":
        issues.append({"reason":"extracted_status_lost"})
    return {"lost":sorted(lost),"added":sorted(added),"new_conflicts":conflicts,"issues":issues,
            "pass":not(lost or conflicts or issues)}

def replay(d, prior, raw=False):
    t,f=d["ticker"],d["filing"]
    doc=copy.deepcopy(d["evidence"])
    if raw:
        response=get(f["url"])
        if response is None or "<html" not in response.text[:10000].lower():
            raise RuntimeError("SEC HTML unavailable")
        new_rows,candidates=inline(response.text,t,f)
        doc=dict(form=f["form"],period=f["period"],filed=f["filed"],url=f["url"],
                 currency=prior.get("issuer_currency",{}).get(t),
                 **extract_html(response.text),section_evidence=extra_evidence(response.text))
    else:
        # Cached inputs cannot reproduce raw inline parser or HTML extraction.
        new_rows,candidates=copy.deepcopy(d["rows"]),copy.deepcopy(d["candidates"])
    tagged=[x for x in prior.get("rows",[]) if x["ticker"]==t]+new_rows
    supplemental=(structured_filing_rows(t,[doc])+structured_table_rows(t,[doc])+
                  reviewed_quarter_rows(t,[doc])+item703_program_rows(t,[doc],tagged))
    return diagnose(dict(ticker=t,filing=f,rows=new_rows,candidates=candidates,
                         supplemental=supplemental,evidence=doc))

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--mode",choices=["cached","raw","staging"],required=True)
    ap.add_argument("--output",required=True)
    args=ap.parse_args()
    baseline=git_json(BASELINE,REL+"/filing_diagnosis.json")
    baseline_audit=git_json(BASELINE,REL+"/audit.json")
    prior=git_json(BASELINE,"data/us_insider/buybacks.json")
    ids={(x["ticker"],x["accession"]) for x in baseline}
    if len(baseline)!=820 or len(ids)!=820 or baseline_audit["status_counts"]["extracted"]!=518:
        raise RuntimeError("unexpected baseline")
    results=[]; counts=Counter(); old_status=Counter()
    output=Path(args.output);output.parent.mkdir(parents=True,exist_ok=True)
    for entry in baseline:
        t,acc=entry["ticker"],entry["accession"]
        key=f"{t}/{acc}.json"
        result=dict(ticker=t,accession=acc,url=entry["url"],period=entry["period"])
        try:
            old=git_json(BASELINE,REL+"/"+key)
            old_status[old["status"]]+=1
            if args.mode=="staging":
                new=json.loads((OUT/key).read_text())
            else:
                new=replay(old,prior,raw=args.mode=="raw")
            result.update(compare(old,new))
            result.update(old_status=old["status"],new_status=new["status"],
                          old_rows=len(values(old)),new_rows=len(values(new)))
            counts["checked"]+=1
            counts["passed" if result["pass"] else "failed"]+=1
            if result["added"]:counts["filings_with_additions"]+=1
            if result["lost"]:counts["filings_with_losses"]+=1
            if result["new_conflicts"]:counts["filings_with_new_conflicts"]+=1
        except Exception as exc:
            counts["errors"]+=1
            result.update({"pass":False,"error":str(exc)[:500]})
        results.append(result)
        if len(results)%25==0:
            print("REGRESSION",args.mode,len(results),dict(counts),flush=True)
    report=dict(baseline=BASELINE,mode=args.mode,expected=820,baseline_status=dict(old_status),
                counts=dict(counts),passed=counts["passed"]==820 and old_status["extracted"]==518,
                independent_truth_validation=False,filings=results)
    output.write_text(json.dumps(report,ensure_ascii=False,indent=1)+"\n")
    print("REGRESSION_RESULT",json.dumps({k:v for k,v in report.items() if k!="filings"}),flush=True)
    if not report["passed"]:raise SystemExit("Regression gate failed; inspect report; do not publish.")

if __name__=="__main__":main()
