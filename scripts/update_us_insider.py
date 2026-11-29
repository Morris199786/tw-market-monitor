"""SEC Form 4 purchase collector. No AI, no paid API. Run from repo root."""
import gzip, argparse, datetime as dt, json, os, pathlib, re, time, xml.etree.ElementTree as ET
from collections import defaultdict
from statistics import mean, median
from urllib.parse import quote
import requests

ROOT=pathlib.Path("data/us_insider")
SEC="https://www.sec.gov"
DSEC="https://data.sec.gov"
SESSION=requests.Session()
UA=os.environ.get("SEC_USER_AGENT","").strip()
def get(url,sec=True):
    if sec and not UA: raise RuntimeError("Set SEC_USER_AGENT to a real organization and contact email")
    for i in range(4):
        if sec: time.sleep(.24)
        try:
            r=SESSION.get(url,headers={"User-Agent":UA if sec else "Mozilla/5.0","Accept":"*/*"},timeout=45)
            if r.status_code==404: return None
            r.raise_for_status()
            return r
        except requests.RequestException:
            if i==3: raise
            time.sleep(2**i)
def val(node,path):
    return (node.findtext(path) or "").strip()
def truth(s):return s.lower() in ("1","true")
def positive(s):
    try:
        n=float(s)
        return n if 0<n<float("inf") else None
    except (ValueError,TypeError):return None
def filing_rows(blob,ticker,accession,filed,url):
    root=ET.fromstring(blob)
    if root.tag.split("}")[-1]!="ownershipDocument":raise ValueError("Not ownership XML")
    for e in root.iter():e.tag=e.tag.split("}")[-1]
    owners=[]
    for o in root.findall("reportingOwner"):
        rel=o.find("reportingOwnerRelationship")
        title=val(rel,"officerTitle") if rel is not None else ""
        roles=[]
        if rel is not None:
            if truth(val(rel,"isDirector")):roles.append("董事")
            if truth(val(rel,"isOfficer")):roles.append("高階主管 "+title)
            if truth(val(rel,"isTenPercentOwner")):roles.append("大股東")
        owners.append((val(o,"reportingOwnerId/rptOwnerCik"),val(o,"reportingOwnerId/rptOwnerName")," / ".join(roles)))
    if not owners:raise ValueError("Missing reporting owner")
    owner_id="|".join(sorted(x[0] for x in owners))
    owner=" / ".join(x[1] for x in owners)
    role=" / ".join(dict.fromkeys(x[2] for x in owners))
    rows=[]
    footnote_map={f.get("id"):f.text or "" for f in root.findall("footnotes/footnote")}
    for i,t in enumerate(root.findall("nonDerivativeTable/nonDerivativeTransaction")):
        code=val(t,"transactionCoding/transactionCode"); side=val(t,"transactionAmounts/transactionAcquiredDisposedCode/value")
        if (code,side) not in (("P","A"),("S","D")):continue
        shares=positive(val(t,"transactionAmounts/transactionShares/value"))
        price=positive(val(t,"transactionAmounts/transactionPricePerShare/value"))
        date=val(t,"transactionDate/value")[:10]
        security=val(t,"securityTitle/value")
        if not shares or not price or not date:continue
        # Exclude non-common instruments; retain unclassified titles for manual review.
        if re.search(r"preferred|warrant|option|unit|convertible|restricted stock",security,re.I):continue
        rows.append(dict(ticker=ticker,issuer_cik=val(root,"issuer/issuerCik"),accession=accession,row=i,date=date,filed=filed,owner=owner,owner_id=owner_id,owner_ids=[x[0] for x in owners],role=role,shares=shares,price=price,amount=shares*price,ownership=val(t,"ownershipNature/directOrIndirectOwnership/value"),security=security,post_shares=positive(val(t,"postTransactionAmounts/sharesOwnedFollowingTransaction/value")) if val(t,"postTransactionAmounts/sharesOwnedFollowingTransaction/value") not in ("0","0.0") else 0,url=url,amendment=val(root,"documentType")=="4/A",original_date=val(root,"dateOfOriginalSubmission")[:10],joint=len(owners)>1,plan_10b5=truth(val(root,"aff10b5One")),transaction_code=code,side="buy" if code=="P" else "sell",footnotes=[footnote_map[f.get("id")] for f in t.iter("footnoteId") if f.get("id") in footnote_map],filing_footnotes=list(footnote_map.values()),remarks=val(root,"remarks")))
    return rows
def get_filings(cik,start):
    r=get(f"{DSEC}/submissions/CIK{int(cik):010d}.json")
    if r is None:raise RuntimeError("Missing issuer submissions")
    obj=r.json(); blocks=[obj["filings"]["recent"]]
    for f in obj["filings"].get("files",[]):
        if f["filingTo"]>=start:
            z=get(DSEC+"/submissions/"+f["name"])
            if z is None:raise RuntimeError("Missing historical submissions file")
            blocks.append(z.json())
    seen=set()
    for b in blocks:
        for form,fil,acc,doc in zip(b["form"],b["filingDate"],b["accessionNumber"],b["primaryDocument"]):
            if form not in ("4","4/A") or fil<start or acc in seen:continue
            seen.add(acc);yield form,fil,acc,doc
def download_xml(cik,acc,doc):
    base=f"{SEC}/Archives/edgar/data/{int(cik)}/{acc.replace('-','')}/"
    # primaryDocument may include xsl rendering directory. Fetch raw XML.
    name=doc.rsplit("/",1)[-1]
    if name.lower().endswith(".xml"):
        r=get(base+quote(name))
        if r is not None:return r.content,base+quote(name)
    ix=get(base+"index.json")
    if ix is None:raise RuntimeError("No filing index "+acc)
    for f in ix.json()["directory"]["item"]:
        name=f["name"]
        if not name.lower().endswith(".xml"):continue
        r=get(base+quote(name))
        if r is not None and b"ownershipDocument" in r.content:return r.content,base+quote(name)
    raise RuntimeError("No ownership XML "+acc)
def clean(rows):
    # Preserve distinct rows within one filing; suppress only identical accession/row repeats.
    unique={}
    for x in rows:
        k=(x["ticker"],x["accession"],x["row"],x["owner_id"])
        unique[k]=x
    rows=list(unique.values())
    amend=[x for x in rows if x["amendment"]]
    originals=[x for x in rows if not x["amendment"]]
    # Only reconcile unchanged economic rows with explicit original filing date,
    # exact owner identity, and a unique one-to-one match. Changed economics
    # require document-level review, not an assumed full replacement.
    def economic(x):
        return tuple(x.get(k) for k in ("ticker","issuer_cik","owner_id","date","security","shares","price","post_shares","ownership","side"))
    # Accession-specific links reviewed against the published SEC amendment audit.
    # Do not generalize a partial amendment into a full filing replacement.
    reviewed={
        "0001654954-26-003553":("0001040470-26-000079","aehr_explicit"),
        "0000899140-26-001046":("0000899140-26-000314","economics"),
        "0001513845-26-000088":("0001513845-26-000074","economics"),
        "0001513845-26-000062":("0001513845-26-000061","economics"),
        "0001979088-25-000012":("0001979088-25-000011","shares"),
        "0001768266-25-000010":("0001768266-25-000008","price"),
        "0001104659-26-098473":("0001104659-26-097435","restatement"),
        "0002003064-26-000006":("0002003064-26-000004","economics"),
        "0002147680-26-000020":("0002147680-26-000016","economics"),
        "0001825170-26-000004":("0001825170-26-000002","split_execution"),
    }
    from collections import Counter
    consumed=set(); accepted=[]; reviewed_done=set()
    def identity(x):
        return tuple(x.get(k) for k in ("ticker","issuer_cik","owner_id","date","security","ownership","side"))
    def corrected(a,o):
        # Use amendment availability for changed data in historical research.
        return dict(a,amendment=False,original_accession=o["accession"],
                    original_filed=o["filed"],amendment_reconciled=True)
    for acc,(orig,mode) in reviewed.items():
        aa=[(i,x) for i,x in enumerate(amend) if x["accession"]==acc]
        oo=[(j,x) for j,x in enumerate(originals) if x["accession"]==orig]
        if not aa or not oo:continue
        if any(a["original_date"]!=o["filed"] or a["owner_id"]!=o["owner_id"] or a["ticker"]!=o["ticker"] for _,a in aa for _,o in oo):continue
        plan=[]; used=set(); valid=True
        if mode=="aehr_explicit":
            expected={0:(5000,68,5000,68),1:(25000,67.75,25000,68.12),2:(5000,67.9,10000,67.79)}
            for i,a in aa:
                if a["row"] not in expected:valid=False;break
                sh,px,nsh,npx=expected[a["row"]]
                candidates=[(j,o) for j,o in oo if j not in used and identity(a)==identity(o) and o["row"]==a["row"] and (o["shares"],o["price"],a["shares"],a["price"])==(sh,px,nsh,npx)]
                if len(candidates)!=1:valid=False;break
                j,o=candidates[0];used.add(j);plan.append((i,corrected(a,o)))
        elif mode in ("restatement","split_execution"):
            if mode=="restatement" and "restating the entire initial form 4" not in aa[0][1].get("remarks","").lower():continue
            def amounts(items):
                result=Counter()
                for _,x in items:result[identity(x)]+=x["shares"]
                return result
            if amounts(aa)!=amounts(oo):continue
            plan=[(i,corrected(a,oo[0][1])) for i,a in aa];used={j for j,_ in oo}
        else:
            for i,a in aa:
                candidates=[(j,o) for j,o in oo if j not in used and identity(a)==identity(o)
                    and (mode=="shares" or a["shares"]==o["shares"])
                    and (mode=="price" or a["price"]==o["price"])]
                if len(candidates)!=1:valid=False;break
                j,o=candidates[0];used.add(j);plan.append((i,corrected(a,o)))
        if not valid:continue
        consumed.update(used);accepted.extend(x for _,x in plan);reviewed_done.update(i for i,_ in plan)
    matched=set();resolved=set(reviewed_done)
    for i,a in enumerate(amend):
        if i in resolved:continue
        if not a.get("original_date"):continue
        candidates=[j for j,o in enumerate(originals) if j not in consumed and o["filed"]==a["original_date"] and economic(o)==economic(a)]
        peers=[z for z in amend if z.get("original_date")==a["original_date"] and economic(z)==economic(a)]
        if len(candidates)==1 and len(peers)==1:
            # Retain original transaction publication date and amendment evidence.
            j=candidates[0];o=originals[j]
            if o.get("plan_10b5")!=a.get("plan_10b5") or o.get("footnotes")!=a.get("footnotes"):continue
            matched.add(j);resolved.add(i)
    pending=[dict(a,quarantine_reason="amendment_requires_source_review") for i,a in enumerate(amend) if i not in resolved]
    def affected(x):
        return any(a["issuer_cik"]==x["issuer_cik"] and set(a["owner_ids"])&set(x["owner_ids"]) and (x["accession"]==reviewed[a["accession"]][0] if a["accession"] in reviewed else (a["original_date"]==x["filed"] or a["date"]==x["date"])) for a in pending)
    out=list(accepted);quarantine=list(pending)
    for j,x in enumerate(originals):
        if j in consumed:continue
        if affected(x):quarantine.append(dict(x,quarantine_reason="original_potentially_affected"));continue
        if j in matched:x=dict(x,amendment_verified_unchanged=True)
        out.append(x)
    return sorted(out,key=lambda r:(r["filed"],r["accession"],r["row"])),quarantine
def classify(row):
    notes=" ".join(row.get("footnotes",[]))
    security=row.get("security","")
    local=bool(re.search(r"\b\d{4}\.TW\b|\b\d{4}\.TWO\b|\b\d{6}\.KS\b",security,re.I))
    adr=bool(re.search(r"american depositary|\bADR\b|\bADS\b",security,re.I))
    employee=bool(re.search(r"employee stock purchase plan|\bESPP\b|long.term incentive.{0,30}bonus plan",notes,re.I))
    negative_plan=bool(re.search(r"(?:not|outside|without).{0,45}(?:10b5.1|trading plan)",notes,re.I))
    plan=bool(re.search(r"(?:pursuant to|under|effected under|made under|in accordance with).{0,85}10b5.1",notes,re.I)) and not negative_plan
    private=bool(re.search(r"private placement|privately negotiated|private transaction|subscription agreement|registered direct offering|purchase agreement|sale agreement",notes,re.I))
    market=bool(re.search(r"open.market (?:purchase|sale|transaction)|(?:purchased|sold|acquired) (?:shares |stock )?(?:in|on|through) (?:the )?open market",notes,re.I))
    ambiguous=bool((row.get("plan_10b5") and not plan and not negative_plan) or (plan and private) or (market and private))
    category="employee_plan" if employee else "plan_uncertain" if ambiguous else "scheduled_plan" if plan else "private_purchase" if private else "confirmed_market" if market else "discretionary_candidate"
    row["security_class"]="local_common" if local else "adr" if adr else "listed_equity"
    row["purchase_class"]=category
    row["classification_basis"]="transaction_footnote" if employee or plan or private or market else "filing_plan_flag" if ambiguous else "P_or_S_code_only"
    row["price_comparable"]=not local
    row["research_eligible"]=row.get("side","buy")=="buy" and category in ("confirmed_market","discretionary_candidate") and not (local or row.get("joint"))
    return row

def price_history(ticker,start,end):
    # yfinance public market data; unadjusted OHLC plus split events.
    import yfinance as yf
    df=yf.Ticker(ticker).history(start=start,end=end,auto_adjust=False,actions=True)
    result=[]
    for day,r in df.iterrows():
        o,c=positive(r.get("Open")),positive(r.get("Close"))
        if o and c:result.append(dict(date=day.date().isoformat(),open=o,close=c,split=float(r.get("Stock Splits",0) or 0)))
    return result
def nasdaq_fill_prices(ticker,base,expected):
    # Only fill missing sessions after verifying overlapping official OHLC
    # against the existing Yahoo share basis; never replace valid observations.
    if not base or base[-1]["date"]>=expected:return base
    start=(dt.date.fromisoformat(base[-1]["date"])-dt.timedelta(days=21)).isoformat()
    url=f"https://api.nasdaq.com/api/quote/{quote(ticker)}/historical"
    response=SESSION.get(url,params={"assetclass":"stocks","fromdate":start,"todate":expected,"limit":100},headers={"User-Agent":"Mozilla/5.0","Accept":"application/json","Referer":"https://www.nasdaq.com/"},timeout=40)
    response.raise_for_status()
    data=response.json()["data"]
    if data["symbol"].upper()!=ticker:raise ValueError("Nasdaq symbol mismatch")
    def px(v):return positive(str(v).replace("$","").replace(",",""))
    official={}
    for r in data["tradesTable"]["rows"]:
        day=dt.datetime.strptime(r["date"],"%m/%d/%Y").date().isoformat()
        o,c=px(r["open"]),px(r["close"])
        if o and c and start<=day<=expected:official[day]=dict(date=day,open=o,close=c,split=0,source="Nasdaq historical")
    original={r["date"]:r for r in base}
    overlap=sorted(original.keys()&official.keys())
    if len(overlap)<2:raise ValueError("Insufficient overlapping price evidence")
    for day in overlap:
        if any(abs(official[day][k]-original[day][k])>max(.015,original[day][k]*.0005) for k in ("open","close")):raise ValueError("Nasdaq/Yahoo OHLC share basis mismatch")
    # Do not infer corporate actions from price moves. Require Yahoo event
    # metadata for the missing tail and reject a split in that interval.
    from datetime import timezone
    from zoneinfo import ZoneInfo
    p1=int(dt.datetime.fromisoformat(start).replace(tzinfo=timezone.utc).timestamp())
    p2=int((dt.datetime.fromisoformat(expected)+dt.timedelta(days=2)).replace(tzinfo=timezone.utc).timestamp())
    q=SESSION.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(ticker)}",params={"period1":p1,"period2":p2,"interval":"1d","events":"splits"},headers={"User-Agent":"Mozilla/5.0"},timeout=30)
    q.raise_for_status(); chart=q.json()["chart"]["result"][0]
    if chart["meta"]["symbol"].upper()!=ticker:raise ValueError("Yahoo event symbol mismatch")
    tail_splits={}
    for event in chart.get("events",{}).get("splits",{}).values():
        day=dt.datetime.fromtimestamp(event["date"],ZoneInfo("America/New_York")).date().isoformat()
        if base[-1]["date"]<day<=expected:
            ratio=float(event["numerator"])/float(event["denominator"])
            if ratio<=0 or day not in official:raise ValueError("Unverified split session")
            # Both providers' overlapping pre-split OHLC already match on the
            # current share basis. Explicitly record the event on the new row.
            tail_splits[day]=ratio
    for day,r in official.items():
        if day>base[-1]["date"]:original[day]=dict(r,split=tail_splits.get(day,0))
    # A completed regular session may appear in the quote endpoint before
    # its OHLC history is published. Require agreement of two providers,
    # a closed market, matching timestamp and genuine daily open.
    if expected not in original and chart.get("timestamp"):
        from zoneinfo import ZoneInfo
        zone=ZoneInfo("America/New_York")
        meta=chart["meta"]
        day=dt.datetime.fromtimestamp(meta["regularMarketTime"],zone).date().isoformat()
        quote_data=chart["indicators"]["quote"][0]
        ix=[i for i,t in enumerate(chart["timestamp"]) if dt.datetime.fromtimestamp(t,zone).date().isoformat()==expected]
        if day==expected and len(ix)==1:
            nr=SESSION.get(f"https://api.nasdaq.com/api/quote/{quote(ticker)}/info",params={"assetclass":"stocks"},headers={"User-Agent":"Mozilla/5.0","Accept":"application/json","Referer":"https://www.nasdaq.com/"},timeout=30)
            nr.raise_for_status(); info=nr.json()["data"]; primary=info["primaryData"]
            official_day=dt.datetime.strptime(primary["lastTradeTimestamp"],"%b %d, %Y").date().isoformat()
            close=px(primary["lastSalePrice"]); yahoo_close=positive(meta.get("regularMarketPrice")); op=positive(quote_data["open"][ix[0]])
            if info["symbol"].upper()==ticker and info["marketStatus"]=="Closed" and official_day==expected and close and yahoo_close and op and abs(close-yahoo_close)<=.005:
                original[expected]=dict(date=expected,open=op,close=close,split=0,source="Nasdaq closed-session quote confirmed by Yahoo regular market metadata; Yahoo daily open")

    return [original[d] for d in sorted(original)]

def merge_price_tail(old,new,expected):
    """Merge only when overlapping OHLC and split history agree; otherwise rebuild."""
    import math
    prior={r["date"]:r for r in old}
    tail={r["date"]:r for r in new if r["date"]<=expected}
    if not prior or not tail or len(tail)!=len(new) or len(prior)!=len(old):return None
    overlap=prior.keys()&tail.keys()
    if len(overlap)<1:return None
    last=max(prior)
    for day,r in tail.items():
        split=r.get("split",0)
        if not math.isfinite(split) or split<0:return None
        if day>last and split not in (0,1):return None
    for day in overlap:
        a,b=prior[day],tail[day]
        if a.get("split",0)!=b.get("split",0):return None
        if any(not math.isclose(a[k],b[k],rel_tol=0.00005,abs_tol=0.005) for k in ("open","close")):return None
    merged=dict(prior);merged.update(tail)
    return [merged[d] for d in sorted(merged)]

def refresh_prices(ticker,old,expected,today,full_start,end,sessions,allow_skip=True):
    """Daily incremental prices; rebuild on basis changes or insufficient overlap."""
    old=sorted((r for r in old if r["date"]<=expected),key=lambda r:r["date"])
    errors=[]
    def complete(rows,anchor=None):
        if not rows or rows[-1]["date"]!=expected:return False
        dates={r["date"] for r in rows}
        if len(dates)!=len(rows):return False
        # Do not require sessions before first available trading date (new IPO).
        first=anchor or rows[0]["date"]
        return all(d in dates for d in sessions if first<=d<=expected)
    if old and allow_skip and complete(old) and old[0]["date"]<=max(full_start,min(sessions,default=full_start)):
        return old, "cache_current", errors
    # For IPOs the saved series can begin after the requested window; an unchanged
    # retention window plus complete sessions is sufficient for skipping.
    if old and allow_skip and complete(old):return old,"cache_current",errors
    if old and allow_skip:
        last=dt.date.fromisoformat(old[-1]["date"])
        start=min(today-dt.timedelta(days=3),last-dt.timedelta(days=3)).isoformat()
        start=max(full_start,start)
        for attempt in range(2):
            try:
                tail=[r for r in price_history(ticker,start,end) if r["date"]<=expected]
                merged=merge_price_tail(old,tail,expected)
                if merged is not None and complete(merged,old[0]["date"]):
                    return merged,"incremental",errors
                errors.append("Incremental overlap, corporate action or session check requires full refresh")
                break
            except Exception as e:errors.append(str(e))
    # Rebuild on new ticker, changed retention, split, conflicting OHLC or gaps.
    for attempt in range(3):
        try:
            candidate=[r for r in price_history(ticker,full_start,end) if r["date"]<=expected]
            anchor=max(full_start,old[0]["date"]) if old and allow_skip else None
            if complete(candidate,anchor):return candidate,"full_refresh",errors
            errors.append("Full price history missing completed sessions")
        except Exception as e:errors.append(str(e))
        if attempt<2:time.sleep(2**attempt)
    # Never splice a fallback across an unresolved split or basis mismatch.
    if old and not any("requires full refresh" in e for e in errors):
        try:
            fallback=nasdaq_fill_prices(ticker,old,expected)
            if complete(fallback,old[0]["date"]) and not any(r.get("split",0) not in (0,1) for r in fallback if r["date"]>old[-1]["date"]):
                return fallback,"nasdaq_fallback",errors
        except Exception as e:errors.append("Nasdaq fallback: "+str(e))
    return old,"stale" if old else "missing",errors

def calc(rows,prices):
    # Aggregate disclosed events by ticker, owner, filing day; avoid using transaction-date entry.
    grouped=defaultdict(float)
    for r in rows:
        if not r.get("research_eligible",True):continue
        grouped[(r["ticker"],r["owner_id"],r["filed"])]+=r["amount"]
    result=[]
    for threshold in (100000,250000,500000,1000000,2000000,5000000,10000000):
        events=[k for k,v in grouped.items() if v>=threshold]
        for h in (5,10,20,60,120):
            returns=[]
            for ticker,owner,filed in events:
                p=prices.get(ticker,[]);i=next((j for j,x in enumerate(p) if x["date"]>filed),None)
                if i is None or i+h-1>=len(p):continue
                # Yahoo historical OHLC is split-normalized; no second split adjustment.
                returns.append((p[i+h-1]["close"]/p[i]["open"]-1)*100)
            result.append(dict(threshold=threshold,events=len(events),horizon=h,n=len(returns),mean=mean(returns) if returns else None,median=median(returns) if returns else None,win=100*sum(v>0 for v in returns)/len(returns) if returns else None))
    return result
def main():
    parser=argparse.ArgumentParser();parser.add_argument("--days",type=int,default=400);parser.add_argument("--scan-days",type=int,default=3);args=parser.parse_args()
    today=dt.datetime.now(dt.timezone.utc).date();start=(today-dt.timedelta(days=max(args.days,400))).isoformat();end=(today+dt.timedelta(days=1)).isoformat()
    config=json.loads((ROOT/"watchlist.json").read_text());tickers=config["tickers"]
    mapping={x["ticker"].upper():x["cik_str"] for x in get(SEC+"/files/company_tickers.json").json().values()}
    raw=[];coverage={};prices={}
    def read_saved(name):
        compressed=ROOT/(name+".gz")
        plain=ROOT/name
        if compressed.exists():
            with gzip.open(compressed,"rt",encoding="utf-8") as f:return json.load(f)
        return json.loads(plain.read_text()) if plain.exists() else {}
    previous=read_saved("latest.json")
    cache_path=ROOT/"filing_cache.json.gz"
    cache=read_saved("filing_cache.json")
    if cache.get("version")!=2:cache={"version":2,"entries":{}}
    entries=cache["entries"]; retained={}; hits=0; downloads=0
    if args.scan_days<1:raise ValueError("scan-days must be positive")
    scan_windows={}
    last_success=previous.get("as_of","")
    import exchange_calendars as xcals
    import pandas as pd
    cal=xcals.get_calendar("XNYS")
    now=pd.Timestamp.now(tz="UTC")
    sessions=cal.sessions_in_range(pd.Timestamp(start),pd.Timestamp(today))
    expected=max(str(x.date()) for x in sessions if cal.session_close(x)<=now)
    prior_prices=previous.get("prices",{})
    for ticker in tickers:
        cik=mapping.get(ticker)
        if not cik:coverage[ticker]={"status":"unmapped"};continue
        errors=[];count=0;before=len(raw)
        prefix=ticker+":"+str(cik)+":"
        saved={k:v for k,v in entries.items() if k.startswith(prefix) and v.get("filed","")>=start}
        prev_cov=previous.get("coverage",{}).get(ticker,{})
        # Three-day overlap in routine operation; extend only to cover downtime or rebuild missing cache.
        scan_start=start
        if last_success and prev_cov.get("status")=="scanned" and cache.get("version")==2 and (saved or prev_cov.get("filings")==0) and (previous.get("start","")<=start):
            previous_count=sum(k.startswith(prefix) for k in entries)
            if previous_count==prev_cov.get("filings"):
                scan_start=max(start,min((today-dt.timedelta(days=args.scan_days)).isoformat(),(dt.date.fromisoformat(last_success)-dt.timedelta(days=args.scan_days)).isoformat() if (today-dt.date.fromisoformat(last_success)).days>args.scan_days else (today-dt.timedelta(days=args.scan_days)).isoformat()))
        scan_windows[ticker]=scan_start
        merged={k:v for k,v in saved.items() if v["filed"]<scan_start}
        try:
            for form,filed,acc,doc in get_filings(cik,scan_start):
                try:
                    key=ticker+":"+str(cik)+":"+acc
                    entry=entries.get(key)
                    if entry is not None and entry.get("filed")==filed and entry.get("doc")==doc and (form!="4/A" or entry.get("amendment_evidence_version")==1):
                        hits+=1
                    else:
                        blob,url=download_xml(cik,acc,doc)
                        entry={"filed":filed,"doc":doc,"rows":filing_rows(blob,ticker,acc,filed,url),"amendment_evidence_version":1}
                        downloads+=1
                    merged[key]=entry
                except Exception as e:errors.append(acc+": "+str(e))
        except Exception as e:errors.append(str(e))
        for key,entry in merged.items():
            retained[key]=entry
            raw.extend(dict(x,date=x["date"][:10],original_date=x.get("original_date","")[:10]) for x in entry["rows"]);count+=1
        coverage[ticker]={"status":"partial" if errors else "scanned","filings":count,"errors":errors,"raw_purchase_rows":len(raw)-before,"scan_start":scan_start}
        print(ticker,coverage[ticker]["status"],count,flush=True)
    rows,quarantine=clean(raw)
    rows=[classify(x) for x in rows if start<=x["date"]<=today.isoformat()]
    session_dates=[str(x.date()) for x in sessions if str(x.date())<=expected]
    full_start=(today-dt.timedelta(days=max(args.days+15,415))).isoformat()
    price_modes=defaultdict(int)
    for ticker in sorted(tickers):
        old=prior_prices.get(ticker,[])
        best,mode,errors=refresh_prices(ticker,old,expected,today,full_start,end,session_dates,allow_skip=bool(previous.get("start") and previous["start"]<=start))
        # Keep the existing history plus a 15-day buffer, not an ever-growing asset.
        best=[x for x in best if x["date"]>=full_start]
        if best:prices[ticker]=best
        price_modes[mode]+=1
        coverage[ticker]["price_mode"]=mode
        coverage[ticker]["price_as_of"]=best[-1]["date"] if best else None
        coverage[ticker]["price_status"]="ok" if best and best[-1]["date"]==expected else "stale" if best else "missing"
        if errors:coverage[ticker]["price_errors"]=errors
    print("Price update modes:",dict(price_modes),flush=True)
    # SEC prices are as-traded; normalize to the latest share basis for chart comparison.
    for r in rows:
        p=prices.get(r["ticker"],[])
        factor=1
        for x in p:
            if r["price_comparable"] and x["date"]>r["date"] and x["split"]>0:factor*=x["split"]
        r["raw_price"]=r["price"];r["raw_shares"]=r["shares"];r["price"]/=factor;r["shares"]*=factor
    n=sum(x["status"]=="scanned" for x in coverage.values())
    if n!=len(tickers):raise RuntimeError(f"Incomplete SEC scan {n}/{len(tickers)}; preserve previous output")
    bad=sorted(t for t in tickers if coverage[t].get("price_status")!="ok")
    print(f"SEC cache hits={hits}, downloads={downloads}; expected price date={expected}; stale/missing={bad}",flush=True)
    # Publish SEC records independently of market-data freshness. Never represent stale quotes as current.
    for t in bad:
        coverage[t]["price_status"]="stale" if prices.get(t) else "missing"
    for r in rows:
        r["quote_current"]=coverage[r["ticker"]].get("price_status")=="ok"
    price_note=("；行情未更新至 "+expected+"（"+",".join(bad)+"），報酬率僅截至行情日期" if bad else "")
    payload=dict(updated_at=dt.datetime.now(dt.timezone.utc).isoformat(),as_of=today.isoformat(),start=start,coverage=coverage,coverage_note=f"SEC 掃描完成 {n}/{len(tickers)} 個已列代號；另有 ETF 與待確認代號。修正申報暫隔離 {len(quarantine)} 列；部分缺漏不能視為零。"+price_note,schema_version=2,expected_price_as_of=expected,price_as_of=min((p[-1]["date"] for p in prices.values() if p),default=None),stale_prices=bad,price_update_stats=dict(price_modes),cache_stats={"hits":hits,"downloads":downloads,"scan_days":args.scan_days,"scan_start_min":min(scan_windows.values(),default=start)},transactions=[r for r in rows if r.get("side")=="buy"],sales=[r for r in rows if r.get("side")=="sell"],classification_version=2,amendment_verified_unchanged=sum(bool(r.get("amendment_verified_unchanged")) for r in rows),amendment_reconciled_count=sum(bool(r.get("amendment_reconciled")) for r in rows),trading_sessions=[str(x.date()) for x in sessions if str(x.date())<=expected],quarantine=quarantine,price_missing=[t for t in bad if t not in prices],prices=prices,backtest=calc(rows,prices),unresolved=config["unresolved"],excluded_etf=config["excluded_etf"])
    def save_compressed(path,obj):
        tmp=path.with_suffix(".tmp")
        with gzip.GzipFile(filename=str(tmp),mode="wb",mtime=0) as f:
            f.write(json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode("utf-8"))
        if tmp.stat().st_size>=24*1024*1024:
            raise RuntimeError(f"Compressed file exceeds static asset budget: {path.name}")
        with gzip.open(tmp,"rt",encoding="utf-8") as f:
            assert json.load(f)==obj
        tmp.replace(path)
    # Export a compact audit for document-level review, not a guessed correction.
    audit=[]
    for a in quarantine:
        audit.append({k:a.get(k) for k in ("ticker","accession","row","url","owner_id","date","filed","original_date","amendment","side","shares","price","post_shares","footnotes","filing_footnotes","remarks","quarantine_reason")})
    (ROOT/"amendment_audit.json").write_text(json.dumps(audit,ensure_ascii=False,indent=2),encoding="utf-8")
    save_compressed(cache_path,{"version":2,"entries":retained})
    save_compressed(ROOT/"latest.json.gz",payload)
if __name__=="__main__":main()
