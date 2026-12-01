"""SEC quarterly 13F holdings; verified CUSIP/CINS mapping, no issuer-name inference."""
import datetime as dt, json, io, zipfile, csv, re
from urllib.parse import urljoin
from collections import defaultdict
from update_us_insider import get,SEC,ROOT
import requests,time
def quarters(now):
 y,q=now.year,(now.month-1)//3+1
 for _ in range(4):
  yield y,q
  q-=1
  if q==0:y-=1;q=4
def table(z,name):
 f=next((x for x in z.namelist() if x.rsplit("/",1)[-1].upper()==name.upper()),None)
 if not f:raise ValueError("Missing "+name)
 return csv.DictReader(io.TextIOWrapper(z.open(f),encoding="utf-8-sig"),delimiter="\t")
def repair_filing_lines(entry,candidates):
 """Read official indexed XML only for an unresolved accession."""
 from xml.etree import ElementTree as ET
 from urllib.parse import quote
 base=f"{SEC}/Archives/edgar/data/{int(entry['cik'])}/{entry['accession'].replace('-','')}/"
 idx=get(base+"index.json")
 if idx is None:raise ValueError("Missing official index")
 cover=None; tables=[]
 for item in idx.json()["directory"]["item"]:
  name=item["name"]
  if not name.lower().endswith(".xml"):continue
  resp=get(base+quote(name))
  if resp is None:raise ValueError("Missing indexed XML "+name)
  root=ET.fromstring(resp.content)
  for node in root.iter():node.tag=node.tag.rsplit("}",1)[-1]
  if root.tag=="edgarSubmission":cover=root
  elif root.tag=="informationTable":tables.append(root)
 if cover is None:raise ValueError("No official cover")
 period=cover.findtext(".//periodOfReport") or cover.findtext(".//reportCalendarOrQuarter")
 if not period:raise ValueError("Missing period")
 parsed=None
 for fmt in ("%Y-%m-%d","%m/%d/%Y","%m-%d-%Y","%d-%b-%Y"):
  try:parsed=dt.datetime.strptime(period,fmt).date().isoformat();break
  except ValueError:pass
 if parsed!=entry["period"]:raise ValueError("Quarter mismatch")
 reported_cik=cover.findtext(".//credentials/cik") or cover.findtext(".//filer/cik")
 if not reported_cik or int(reported_cik)!=int(entry["cik"]):raise ValueError("Manager identity mismatch")
 if not tables:raise ValueError("No official holdings table")
 count=cover.findtext(".//tableEntryTotal")
 actual=sum(len(t.findall("infoTable")) for t in tables)
 if count is None or int(count)!=actual:raise ValueError(f"Incomplete information table: cover={count}, XML={actual}")
 lines=[]; totals=defaultdict(lambda:[0,0])
 for root in tables:
  for row in root.findall("infoTable"):
   c=(row.findtext("cusip") or "").strip().upper()
   # Retain full line identity, not merely CUSIP, for duplicate checking.
   def field(path):return " ".join((row.findtext(path) or "").split())
   line=[c,field("nameOfIssuer"),field("titleOfClass"),field("putCall"),field("shrsOrPrnAmt/sshPrnamtType"),field("shrsOrPrnAmt/sshPrnamt"),field("value"),field("investmentDiscretion"),field("otherManager"),field("votingAuthority/Sole"),field("votingAuthority/Shared"),field("votingAuthority/None")]
   lines.append(line)
   if c in candidates and not line[3] and line[4]=="SH":
    totals[c][0]+=int(line[5]);totals[c][1]+=int(line[6])
 if dict(totals)!=entry["positions"]:raise ValueError("Official totals differ from cached accession; review required")
 e=dict(entry,verified_lines=lines)
 return e

def parse_bridge_documents(docs,form,cik,strict=True):
 from xml.etree import ElementTree as ET
 cover=None;tables=[]
 for doc in docs:
  root=ET.fromstring(doc.strip())
  for e in root.iter():e.tag=e.tag.rsplit("}",1)[-1]
  if root.tag=="edgarSubmission":
   if cover is not None:raise ValueError("Duplicate cover")
   cover=root
  elif root.tag=="informationTable":tables.append(root)
 if cover is None:raise ValueError("Missing cover")
 period=cover.findtext(".//periodOfReport") or cover.findtext(".//reportCalendarOrQuarter")
 if not period:raise ValueError("Missing reporting period")
 reported=cover.findtext(".//credentials/cik") or cover.findtext(".//filer/cik")
 if not reported or int(reported)!=int(cik):raise ValueError("Manager identity mismatch")
 if not tables and form=="13F-HR":raise ValueError("Missing holdings table")
 if strict:
  total=cover.findtext(".//tableEntryTotal")
  actual=sum(len(t.findall("infoTable")) for t in tables)
  if total is None or int(total)!=actual:raise ValueError(f"Incomplete holdings table: cover={total}, XML={actual}")
 return cover,tables,period

def indexed_bridge_documents(cik,acc):
 from urllib.parse import quote
 base=f"{SEC}/Archives/edgar/data/{int(cik)}/{acc.replace('-','')}/"
 ix=get(base+"index.json")
 if ix is None:raise ValueError("Missing official attachment index")
 docs=[]
 for item in ix.json()["directory"]["item"]:
  name=item["name"]
  if not name.lower().endswith(".xml"):continue
  attachment=get(base+quote(name))
  if attachment is None:raise ValueError("Missing indexed XML attachment")
  docs.append(attachment.text)
 return docs

def read_bridge_filing(cik,acc,form,path,strict=True):
 try:
  raw=get(SEC+"/Archives/"+path)
  if raw is None:raise ValueError("Missing complete filing")
  docs=re.findall(r"<XML>\s*(.*?)\s*</XML>",raw.text,re.I|re.S)
  return parse_bridge_documents(docs,form,cik,strict)
 except requests.HTTPError as exc:
  if exc.response is None or exc.response.status_code not in (502,503,504):raise
  time.sleep(15)
 except (ValueError,SyntaxError) as exc:
  print("Complete filing validation failed; retry indexed XML:",acc,str(exc),flush=True)
 from xml.etree import ElementTree as ET
 # ParseError inherits SyntaxError. Indexed attachments must independently pass.
 return parse_bridge_documents(indexed_bridge_documents(cik,acc),form,cik,strict)

def main():
 from probe_us_13f_sources import resolve_watchlist, positions as sample_positions
 watch=set(json.loads((ROOT/"watchlist.json").read_text())["tickers"])
 now=dt.date.today(); filings={}; positions=defaultdict(int); market_values=defaultdict(int); sources=[]
 # Use the same resolver that passed the 110/110 acceptance run.
 # The observed filing codes are candidates only; OpenFIGI must verify them.
 sample_base=SEC+"/Archives/edgar/data/1787596/"
 seeds=set(sample_positions(sample_base+"000117266126003632/infotable.xml"))|set(sample_positions(sample_base+"000117266126005103/infotable.xml"))
 cusips=resolve_watchlist(seeds)
 if set(cusips.values())!=watch:raise RuntimeError("Incomplete watchlist identity coverage")
 candidates=set(cusips)
 import os
 snapshot_dir=os.environ.get("SEC_13F_SNAPSHOT_DIR")
 incremental=os.environ.get("SEC_13F_INCREMENTAL")=="1" and not snapshot_dir
 cached=[]; cached_ids=set(); prior={}
 if incremental:
  import gzip
  prior=json.loads((ROOT/"institutional.json").read_text())
  for path in sorted((ROOT/"institutional_raw").glob("20*.json.gz")):
   with gzip.open(path,"rt",encoding="utf-8") as f: cached.extend(json.load(f))
  cached_ids={e["accession"] for e in cached}
  if len(cached_ids)!=len(cached) or len(cached_ids)<43000 or set(prior["coverage"])!=watch or any(set(e["positions"])-candidates for e in cached):raise RuntimeError("Invalid or incompatible 13F baseline; explicit rebuild required")
  sources=list(prior.get("sources",[]))
 cutoff=(now-dt.timedelta(days=460)).isoformat()
 if not snapshot_dir:
  if not incremental:
   page=get(SEC+"/data-research/sec-markets-data/form-13f-data-sets").text
   links=list(dict.fromkeys(urljoin(SEC,x) for x in re.findall(r'href=["\']([^"\']+\.zip)["\']',page,re.I) if "13f" in x.lower()))
   def archive_end(url):
    m=re.search(r'-(\d{2}[a-z]{3}\d{4})_form13f\.zip$',url,re.I)
    if m:
     try:return dt.datetime.strptime(m.group(1),"%d%b%Y").date()
     except ValueError:pass
    m=re.search(r'(20\d{2})q([1-4])_form13f\.zip$',url,re.I)
    if m:
     y,q=map(int,m.groups())
     return dt.date(y+int(q==4),q*3%12+1,1)-dt.timedelta(days=1)
    return dt.date.min
   links=sorted((u for u in links if archive_end(u)>dt.date.min),key=archive_end,reverse=True)
   if len(links)<4:raise RuntimeError("Cannot identify recent SEC archives: "+str(links))
   cutoff=(now-dt.timedelta(days=460)).isoformat()
   for url in links[:5]:
    r=get(url)
    if r is None:raise RuntimeError("Missing advertised dataset "+url)
    z=zipfile.ZipFile(io.BytesIO(r.content));sources.append(url)
    for x in table(z,"SUBMISSION.tsv"):
     if x.get("SUBMISSIONTYPE") not in ("13F-HR","13F-HR/A"):continue
     acc=x.get("ACCESSION_NUMBER");filings[acc]=dict(cik=x.get("CIK"),period=x.get("PERIODOFREPORT"),filed=x.get("FILING_DATE"),form=x.get("SUBMISSIONTYPE"))
    for x in table(z,"COVERPAGE.tsv"):
     acc=x.get("ACCESSION_NUMBER")
     if acc in filings:
      f=filings[acc];f["manager_name"]=(x.get("FILINGMANAGER_NAME") or "").strip()
      f["amendment_type"]=x.get("AMENDMENTTYPE");f["amendment_number"]=x.get("AMENDMENTNO")
      f["report_type"]=x.get("REPORTTYPE")
    for x in table(z,"SUMMARYPAGE.tsv"):
     acc=x.get("ACCESSION_NUMBER")
     if acc in filings:filings[acc]["confidential"]=x.get("ISCONFIDENTIALOMITTED")
    for x in table(z,"INFOTABLE.tsv"):
     acc=x.get("ACCESSION_NUMBER");cusip=x.get("CUSIP","").strip().upper()
     if acc not in filings or (x.get("PUTCALL") or "").strip() or x.get("SSHPRNAMTTYPE")!="SH":continue
     if cusip not in candidates:continue
     try:
      positions[(acc,cusip)]+=int(float(x["SSHPRNAMT"]))
      if x.get("VALUE"):market_values[(acc,cusip)]+=int(float(x["VALUE"]))
     except (ValueError,KeyError):continue
   if len(sources)<2 or not positions:raise RuntimeError("No matched official holdings; preserve prior output")
  # Bridge the gap between published bulk archives and the current filing index.
  # Use complete submission text (one request per accession), not guessed XML names.
  from xml.etree import ElementTree as ET
  if incremental:
   last=dt.date.fromisoformat(prior.get("incremental_scan_through") or prior["updated_at"][:10])
   scan_start=min(now-dt.timedelta(days=3),last-dt.timedelta(days=3)) if (now-last).days>3 else now-dt.timedelta(days=3)
   archive_last=scan_start-dt.timedelta(days=1)
  else:archive_last=archive_end(links[0])
  idx_sources=[]
  bridge_total=0; bridge_ok=0; bridge_failed=[]
  pending={x['accession']:x for x in prior.get('pending_filings',[])} if incremental else {}
  discovered={}
  blocked_ciks=set()
  if archive_last<now:
   start=archive_last+dt.timedelta(days=1)
   year,q=start.year,(start.month-1)//3+1
   while (year,q)<=(now.year,(now.month-1)//3+1):
    u=f"{SEC}/Archives/edgar/full-index/{year}/QTR{q}/master.idx"
    r=get(u)
    if r is None:raise RuntimeError("Missing current SEC filing index "+u)
    idx_sources.append(u)
    for line in r.text.splitlines():
     fields=line.split("|")
     if len(fields)!=5 or fields[2] not in ("13F-HR","13F-HR/A") or fields[3]<start.isoformat():continue
     cik,name,form,filed,path=fields
     acc=path.rsplit("/",1)[-1].removesuffix(".txt")
     discovered[acc]=dict(accession=acc,cik=cik.zfill(10),name=name,form=form,filed=filed,path=path)
    q+=1
    if q==5:year+=1;q=1
   # Persistent pending queue is retried even when outside the 3-day index scan.
   work={**discovered,**pending}
   successful={}
   for acc,item in work.items():
    if acc in filings or acc in cached_ids:
     pending.pop(acc,None)
     continue
    cik,name,form,filed,path=[item[k] for k in ("cik","name","form","filed","path")]
    fields=[cik,name,form,filed,path]
    bridge_total+=1
    try:
     cover,tables,period=read_bridge_filing(cik,acc,form,path,incremental)
     local=defaultdict(int); local_values=defaultdict(int)
     for root in tables:
      for x in root.findall("infoTable"):
       if (x.findtext("putCall") or "").strip() or x.findtext("shrsOrPrnAmt/sshPrnamtType")!="SH":continue
       c=(x.findtext("cusip") or "").strip().upper()
       if c in candidates:
        local[c]+=int(x.findtext("shrsOrPrnAmt/sshPrnamt"))
        if x.findtext("value"):local_values[c]+=int(x.findtext("value"))
     filings[acc]=dict(cik=cik.zfill(10),period=period,filed=filed,form=form,manager_name=(cover.findtext(".//filingManager/name") or fields[1]).strip())
     filings[acc].update(amendment_type=cover.findtext(".//amendmentType"),amendment_number=cover.findtext(".//amendmentNo"),report_type=cover.findtext(".//reportType"),confidential=cover.findtext(".//isConfidentialOmitted"))
     for c,n in local.items():positions[(acc,c)]=n
     for c,v in local_values.items():market_values[(acc,c)]=v
     bridge_ok+=1
    except Exception as e:
     bridge_failed.append((acc,str(e)[:180]))
     blocked_ciks.add(cik.zfill(10))
     pending[acc]={**item,'error':str(e)[:500],'last_attempt':now.isoformat()}
    if bridge_total%500==0:print("EDGAR bridge progress:",bridge_ok,"/",bridge_total,"failed:",len(bridge_failed),flush=True)

    if acc in filings:successful[acc]=item
   if bridge_failed and not incremental:raise RuntimeError("Incomplete latest filing bridge; preserve published data")
   # Defer all new filings from a manager with an unresolved amendment, including
   # adjacent quarters, to prevent false reconciliation or implied liquidation.
   for acc,item in successful.items():
    if item["cik"].zfill(10) in blocked_ciks:
     filings.pop(acc,None)
     for key in [k for k in positions if k[0]==acc]:positions.pop(key,None)
     for key in [k for k in market_values if k[0]==acc]:market_values.pop(key,None)
     pending[acc]={**item,"error":"Deferred: another filing for this manager is unresolved","last_attempt":now.isoformat()}
     bridge_ok-=1
    else:pending.pop(acc,None)
   print("EDGAR bridge:",bridge_ok,"/",bridge_total,"pending:",len(pending),"failed examples:",bridge_failed[:12],flush=True)
   if pending:print("::warning::13F partial success; pending filings retained for retry:",len(pending),flush=True)
   sources=list(dict.fromkeys(sources+idx_sources))
  if incremental and not filings:
   prior["incremental_scan_through"]=now.isoformat()
   prior["incremental_audit"]={"scan_start":scan_start.isoformat(),"downloaded":0,"cached":len(cached_ids),"pending":len(pending),"status":"partial" if pending else "success"}
   prior["pending_filings"]=list(pending.values())
   tmp=ROOT/"institutional.tmp";tmp.write_text(json.dumps(prior,ensure_ascii=False,allow_nan=False,separators=(",",":")));tmp.replace(ROOT/"institutional.json")
   print("13F incremental: no new filings; skipped recomputation",flush=True);return
 else:
  bridge_ok=9804
  sources=["https://github.com/Morris199786/tw-market-monitor/actions/runs/46155113153/artifacts/15270192154"]
 # Do not infer new/closed positions from missing submissions. Amendments require reconciliation.
 def iso(s):
  for fmt in ("%d-%b-%Y","%Y-%m-%d","%m/%d/%Y","%m-%d-%Y"):
   try:return dt.datetime.strptime(s or "",fmt).date().isoformat()
   except ValueError:pass
  return None
 from us_13f_reconcile import reconcile,compare,reviewed_partial
 from pathlib import Path
 import gzip
 # Retain accession-level source records, including those without watchlist holdings.
 rawdir=ROOT/"institutional_raw";rawdir.mkdir(exist_ok=True)
 grouped_raw=defaultdict(list); entries=defaultdict(list)
 if snapshot_dir:
  for path in sorted(Path(snapshot_dir).glob("20*.json.gz")):
   with gzip.open(path,"rt",encoding="utf-8") as f: es=json.load(f)
   for e in es:
    if set(e["positions"])-candidates:raise RuntimeError("Snapshot identifier mapping changed")
    grouped_raw[e["period"]].append(e);entries[(e["cik"],e["period"])].append(e)
  if len(grouped_raw)!=5 or sum(map(len,grouped_raw.values()))<43000:raise RuntimeError("Incomplete recovered snapshots")
 else:
  if incremental:
   for e in cached:
    grouped_raw[e["period"]].append(e);entries[(e["cik"],e["period"])].append(e)
  raw_by_acc=defaultdict(dict)
  for (acc,c),n in positions.items():raw_by_acc[acc][c]=[n,market_values.get((acc,c))]
  for acc,f in filings.items():
   p=iso(f["period"]);d=iso(f["filed"])
   if not p or not d or not f["cik"] or (p<cutoff and not incremental) or p>now.isoformat():continue
   cik=str(f["cik"]).zfill(10)
   safe=str(f.get("report_type") or "").strip().upper()=="13F HOLDINGS REPORT" and str(f.get("confidential") or "").strip().upper() in ("N","NO","FALSE","0")
   e=dict(f,accession=acc,cik=cik,period=p,filed=d,absence_safe=safe,positions=raw_by_acc.get(acc,{}))
   grouped_raw[p].append(e);entries[(cik,p)].append(e)
 # Apply the audited source evidence only to previously unresolved groups.
 evidence_path=rawdir/"repair_source_evidence.json.gz"
 diagnosis_path=rawdir/"repair_diagnostic.json"
 evidence={}
 if evidence_path.exists():
  with gzip.open(evidence_path,"rt",encoding="utf-8") as f:evidence=json.load(f)
 diagnosis=json.loads(diagnosis_path.read_text()) if diagnosis_path.exists() else {}
 reviewed={(x["cik"],x["period"]):x for x in diagnosis.get("groups",[])}
 repair_stats={"target_groups":0,"resolved_groups":0,"downloaded_accessions":0,"cached_accessions":0,"unresolved":[],"partial_groups":[],"excluded_security_count":0}
 effective={};audit=defaultdict(int)
 for k,es in entries.items():
  state,status=reconcile(es)
  if state is None and (snapshot_dir or incremental):
   repair_stats["target_groups"]+=1
   target=reviewed.get(k)
   # Only use a diagnosis if its accession set is unchanged.
   if target and {x["accession"] for x in target["accessions"]}=={e["accession"] for e in es}:
    repair_stats["cached_accessions"]+=sum(e.get("verified_lines") is not None or e["accession"] in evidence for e in es)
    state,status=reviewed_partial(es,candidates,evidence)
   else:
    for e in es:
     if e.get("verified_lines") is not None:repair_stats["cached_accessions"]+=1;continue
     try:
      e.update(repair_filing_lines(e,candidates));repair_stats["downloaded_accessions"]+=1
     except Exception as exc:print("Target accession unresolved:",e["accession"],str(exc)[:160],flush=True)
    state,status=reconcile(es)
   if state is not None and state["positions"]:
    repair_stats["resolved_groups"]+=1
    if status!="ok":
     excluded=state.get("excluded_cusips",[])
     repair_stats["excluded_security_count"]+=len(excluded)
     repair_stats["partial_groups"].append(dict(cik=k[0],period=k[1],status=status,retained=len(state["positions"]),excluded_cusips=excluded,accessions=[e["accession"] for e in es],absence_safe=False))
   else:
    state=None
    repair_stats["unresolved"].append(dict(cik=k[0],period=k[1],reason=status,accessions=[e["accession"] for e in es]))
  audit[status]+=1
  if state is not None:effective[k]=state
 print("Targeted repair:",{k:v for k,v in repair_stats.items() if k not in ("unresolved","partial_groups")},flush=True)
 # Persist the original accession records, never the synthetic repaired values.
 for p,es in grouped_raw.items():
  with gzip.GzipFile(filename=str(rawdir/(p+".json.gz")),mode="wb",mtime=0) as out:
   out.write(json.dumps(es,ensure_ascii=False,separators=(",",":")).encode())
 effective_by_period=defaultdict(list)
 for (cik,p),state in effective.items():
  effective_by_period[p].append(dict(cik=cik,period=p,**state))
 for p,es in effective_by_period.items():
  with gzip.GzipFile(filename=str(rawdir/("effective-"+p+".json.gz")),mode="wb",mtime=0) as out:
   out.write(json.dumps(es,ensure_ascii=False,separators=(",",":")).encode())
 from update_us_insider import price_history
 from fractions import Fraction
 split_events={}; price_histories={}
 for ticker in sorted(watch):
  prices=price_history(ticker,cutoff,(now+dt.timedelta(days=1)).isoformat())
  if not prices:raise RuntimeError("Missing corporate action history: "+ticker)
  price_histories[ticker]=prices
  split_events[ticker]=[(x["date"],Fraction(str(x["split"]))) for x in prices if x["split"]>0 and x["split"]!=1]
 rows=[]
 for (cik,p),new in effective.items():
  day=dt.date.fromisoformat(p);qstart=dt.date(day.year,((day.month-1)//3)*3+1,1);prev=(qstart-dt.timedelta(days=1)).isoformat()
  oldstate=effective.get((cik,prev))
  if oldstate is None:continue
  for cusip in oldstate["positions"].keys()|new["positions"].keys():
   pair=compare(oldstate,new,cusip)
   if pair is None:continue
   av,bv,status=pair;raw_old=av[0] if av else 0;n=bv[0] if bv else 0;ticker=cusips[cusip]
   factor=Fraction(1)
   for date,ratio in split_events[ticker]:
    if prev<date<=p:factor*=ratio
   old=round(raw_old*factor);f=new["last"];acc=f["accession"];name=f.get("manager_name") or oldstate["last"].get("manager_name") or ""
   rows.append(dict(ticker=ticker,cik=cik,manager_name=name,period=p,previous_period=prev,filed=f["filed"],shares=n,previous_shares=old,previous_shares_raw=raw_old,split_factor=float(factor),change=n-old,change_pct=(n-old)/old*100 if old else None,position_status=status,accession=acc,reported_value=bv[1] if bv else None,previous_reported_value=av[1] if av else None,url=f"{SEC}/Archives/edgar/data/{int(cik)}/{acc.replace('-','')}/"))
 latest_expected=(dt.date(now.year,((now.month-1)//3)*3+1,1)-dt.timedelta(days=1))
 if now<latest_expected+dt.timedelta(days=45):
  latest_expected=dt.date(latest_expected.year,((latest_expected.month-1)//3)*3+1,1)-dt.timedelta(days=1)
 if not rows:raise RuntimeError('No comparable consecutive-quarter positions')
 actual_coverage=sorted({r["ticker"] for r in rows})
 print("Verified identifiers:",len(set(cusips.values())),"actual historical holdings coverage:",len(actual_coverage),"rows:",len(rows),"latest:",max(r["period"] for r in rows),flush=True)
 payload=dict(updated_at=dt.datetime.now(dt.timezone.utc).isoformat(),sources=sources,rows=rows,coverage=actual_coverage,identifier_coverage=sorted(set(cusips.values())),uncovered_holdings=sorted(watch-set(actual_coverage)),unmapped=sorted(watch-set(cusips.values())),expected_period=latest_expected.isoformat(),latest_period=max(x["period"] for x in rows),missing_expected_period=max(x["period"] for x in rows)<latest_expected.isoformat(),note="部分異常申報僅保留可驗證的個別證券；隔離證券及不完整申報不得推定零持股。比較可核對的相鄰季度普通股公開申報；新申報與不再申報不等於實際從零買入或清倉。無法核對的修正申報、保密或不完整報告不推定零持股；拆股已調整。13F 非即時交易。")
 if payload["missing_expected_period"]:raise RuntimeError("Latest expected quarter absent; preserve published data")
 if incremental:
  payload["incremental_scan_through"]=now.isoformat()
  payload["incremental_audit"]={"scan_start":scan_start.isoformat(),"downloaded":bridge_ok,"cached":len(cached_ids),"pending":len(pending),"status":"partial" if pending else "success"}
  payload["pending_filings"]=list(pending.values())
 payload["bridge_filing_count"]=bridge_ok
 payload["reconciliation_audit"]=dict(audit)
 payload["targeted_repair"]=repair_stats
 payload["position_status_counts"]={k:sum(r["position_status"]==k for r in rows) for k in ("paired","newly_reported","no_longer_reported")}
 payload["split_adjusted"]=True
 payload["split_events"]={t:[{"date":d,"ratio":float(f)} for d,f in v] for t,v in split_events.items() if v}
 payload["manager_name_coverage"]=sum(bool(r["manager_name"]) for r in rows)
 if payload["manager_name_coverage"]!=len(rows):raise RuntimeError("Missing SEC manager names; preserve published data")
 if set(actual_coverage)!=watch:raise RuntimeError("Actual historical holdings coverage below 100; preserve prior file")
 # Publish a tiny index and lossless per-ticker shards. Keep every comparison row.
 from pathlib import Path
 import hashlib
 grouped=defaultdict(list)
 for row in rows:grouped[row["ticker"]].append(row)
 out=ROOT/"institutional_stocks";out.mkdir(exist_ok=True)
 manifest={};summary=defaultdict(list);written=0
 for ticker,stockrows in sorted(grouped.items()):
  if not re.fullmatch(r"[A-Z0-9.\-]+",ticker):raise ValueError("Unsafe ticker")
  blob=json.dumps({"ticker":ticker,"rows":stockrows},ensure_ascii=False,allow_nan=False,separators=(",",":")).encode()
  if len(blob)>20*1024*1024:raise RuntimeError("Ticker shard exceeds deployment limit")
  filename=ticker+".json";tmp=out/(filename+".tmp");tmp.write_bytes(blob);tmp.replace(out/filename)
  manifest[ticker]={"file":"institutional_stocks/"+filename,"count":len(stockrows),"sha256":hashlib.sha256(blob).hexdigest()}
  written+=len(stockrows)
  agg=defaultdict(lambda:dict(up=0,down=0,flat=0,change=0,previous_shares=0,shares=0,increase_shares=0,decrease_shares=0))
  for r in stockrows:
   g=agg[r["period"]];g["up" if r["change"]>0 else "down" if r["change"]<0 else "flat"]+=1;g["change"]+=r["change"];g["previous_shares"]+=r["previous_shares"];g["shares"]+=r["shares"];g["increase_shares"]+=max(0,r["change"]);g["decrease_shares"]+=max(0,-r["change"])
  for period,g in agg.items():
   # Market close on the last trading day of the reporting quarter.
   # Yahoo close is split-normalized; reverse subsequent splits to the quarter basis.
   from statistics import median
   hist=[v for v in price_histories[ticker] if v["date"]<=period]
   price=None;price_date=None
   if hist and (dt.date.fromisoformat(period)-dt.date.fromisoformat(hist[-1]["date"])).days<=7:
    price_date=hist[-1]["date"]
    factor=Fraction(1)
    for date,ratio in split_events[ticker]:
     if date>price_date:factor*=ratio
    price=round(hist[-1]["close"]*float(factor),4)
   ratios=[r["reported_value"]/r["shares"] for r in stockrows if r["period"]==period and r["shares"]>=100 and r.get("reported_value") and r["reported_value"]>0]
   g["quarter_price"]=price
   g["quarter_price_date"]=price_date
   g["quarter_price_source"]="Yahoo Finance quarter-end close, restored to historical share basis" if price is not None else None
   g["sec_implied_price_median"]=median(ratios) if ratios else None
   g["estimated_change_usd"]=g["change"]*price if price is not None else None
   g["change_pct"]=100*g["change"]/g["previous_shares"] if g["previous_shares"] else None
   summary[period].append(dict(ticker=ticker,**g))
 assert written==len(rows)
 for file in out.glob("*.json"):
  if file.stem not in manifest:file.unlink()
 payload.pop("rows")
 payload.update(schema_version=2,row_count=written,shards=manifest,summary=dict(summary),rows=[])
 p=ROOT/"institutional.tmp";p.write_text(json.dumps(payload,ensure_ascii=False,allow_nan=False,separators=(",",":")));p.replace(ROOT/"institutional.json")
 print("Published index and shards:",len(manifest),"rows:",written,"uncovered:",payload["uncovered_holdings"],flush=True)
if __name__=="__main__":main()
