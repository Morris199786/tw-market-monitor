"""Separate verified issuer common-share program evidence from search candidates.
Never treat a missing table/cell as zero or infer currency/scale.
"""
import re, datetime as dt, calendar
from collections import defaultdict
NEG=re.compile(r"\b(?:debt|bonds?|debentures?|convertible|senior notes?|exchangeable notes?|preferred (?:stock|shares)|subsidiar(?:y|ies)|tax withholding|withheld|employee|equity awards?|stock options?|restricted stock units?|redemption|noncontrolling)\b",re.I)
OWN=re.compile(r"\b(?:our|its|the company.s|company.s)\s+(?:outstanding\s+)?(?:class [a-z]\s+)?(?:common stock|common shares|ordinary shares|own shares)\b",re.I)
PROGRAM=re.compile(r"\b(?:share|stock|common stock|ordinary share) repurchase (?:program|plan|authorization)s?\b",re.I)
ZERO=re.compile(r"\b(?:no shares (?:of (?:our|its|the company.s) (?:common stock|ordinary shares) )?were repurchased|(?:we|the company) did not repurchase any (?:shares(?: of (?:our|its) common stock)?|of its common stock|of our common stock))\b",re.I)
DATE=r"(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}"
def date(s):
 try:return dt.datetime.strptime(s,"%B %d, %Y").date().isoformat()
 except ValueError:return None
def amount(s,scale):
 return int(round(float(s.replace(",",""))*{"million":1e6,"billion":1e9,"thousand":1e3}[scale.lower()]))
def num(s):
 s=s.strip().replace(",","")
 return int(s) if re.fullmatch(r"\d+",s) else None
def classify(doc):
 good=[]; rejected=[]
 for p in doc.get("passages",[]):
  # Keep whole paragraph as context; reject mixed-security paragraphs rather than guess.
  if NEG.search(p):rejected.append(p);continue
  if (OWN.search(p) or PROGRAM.search(p)) and re.search(r"repurchas",p,re.I):good.append(p)
  else:rejected.append(p)
 return good,rejected
def verified(ticker,docs):
 rows=[]; plans=[]; candidates=[]; rejected=0
 for doc in docs:
  good,bad=classify(doc);rejected+=len(bad)
  period=doc.get("period");form=doc.get("form","")
  base=dict(ticker=ticker,filed=doc["filed"],url=doc["url"],source="sec_filing_text")
  for p in good:
   # Explicit zero tied to exact stated reporting period, not authorization date.
   m=re.search(r"\b(?:quarter|three months|fiscal year|year) ended ("+DATE+r")",p,re.I)
   if m and ZERO.search(p) and form in ("10-Q","10-K","20-F","40-F","10-Q/A","10-K/A") and date(m[1])==period:
    scope="quarter" if re.search(r"quarter ended|three months ended",m[0],re.I) else "annual"
    rows.append(dict(base,kind="shares",value=0,unit="shares",end=period,period_scope=scope,evidence=p))
   # A dollar-denominated common-stock authorization with explicit scale.
   m=re.search(r"(?:authorized|approved).{0,150}?(?:up to|aggregate purchase price of)\s+\$\s*([\d,.]+)\s*(million|billion|thousand)\b",p,re.I)
   if m and OWN.search(p) and re.search(r"board of directors",p,re.I):
    event=re.search(r"\bOn ("+DATE+r")",p,re.I)
    plans.append(dict(base,kind="authorization_candidate",value=amount(m[1],m[2]),unit="USD",event_date=date(event[1]) if event else None,evidence=p))
   candidates.append(dict(base,period=period,evidence=p))
  # Tables remain candidates unless security and units are independently established.
  # Never count column (a) as program shares; preserve original table for review.
 return dict(explicit_zero=rows,authorization_candidates=plans,common_candidates=candidates,rejected_passages=rejected,table_candidates=sum(len(x.get("tables",[])) for x in docs))
def audit_payload(d):
 result={t:verified(t,d.get("filing_evidence",{}).get(t,[])) for t in d["coverage"]}
 return dict(issuers=result,summary=dict(issuers=len(result),explicit_zero_issuers=sum(bool(x["explicit_zero"]) for x in result.values()),authorization_candidate_issuers=sum(bool(x["authorization_candidates"]) for x in result.values()),rejected_passages=sum(x["rejected_passages"] for x in result.values())))

def structured_filing_rows(ticker, docs):
 """Promote only explicit, dated issuer disclosures; preserve source and scope."""
 out={}
 for doc in docs:
  if doc.get("form","").removesuffix("/A") not in ("10-Q","10-K","20-F","40-F"):continue
  end=doc.get("period")
  if not end:continue
  for p in doc.get("passages",[]):
   # Sentence-level scope avoids rejecting valid disclosures merely because
   # an unrelated employee or debt sentence occurs in the same paragraph.
   sentences=re.split(r"(?<=[.!?])\s+(?=[A-Z])",p)
   own_context=bool(OWN.search(p) or PROGRAM.search(p))
   if not own_context:continue
   # Do not inherit issuer identity from a mixed-security paragraph.
   if re.search(r"\b(?:subsidiar(?:y|ies)|preferred (?:stock|shares)|noncontrolling)\b",p,re.I):continue
   for sentence in sentences:
    if NEG.search(sentence):continue
    base=dict(ticker=ticker,filed=doc["filed"],url=doc["url"],source="sec_filing_text",taxonomy="filing",evidence=sentence)
    def put(kind,value,unit,start=None,scope=None,asof=end):
     row=dict(base,kind=kind,value=value,unit=unit,end=asof,tag="explicit_"+kind,period_scope=scope)
     if start:row["start"]=start
     key=(kind,start,asof,unit,scope)
     prior=out.get(key)
     if prior and prior["value"]!=value and prior["filed"]==row["filed"]:
      out[key]=dict(row,conflict=True);return
     if not prior or row["filed"]>=prior["filed"]:out[key]=row
    m=re.search(r"\b(?:during|for) (?:the )?(quarter|three months|six months|nine months|year|fiscal year) ended ("+DATE+r")",sentence,re.I)
    if m and date(m[2])==end:
     scope=m[1].lower()
     if scope=="three months":scope="quarter"
     # No inferred fiscal quarter start; retain explicit duration instead.
     if ZERO.search(sentence):put("shares",0,"shares",scope="quarter" if scope in ("quarter","three months") else scope)
     if OWN.search(sentence) and re.search(r"\brepurchased\b",sentence,re.I):
      z=re.search(r"\brepurchased(?:\s+and\s+(?:subsequently\s+)?retired)?\s+(?:an aggregate of\s+|approximately\s+)?([\d,.]+)\s*(million|billion|thousand)?\s+shares\b",sentence,re.I)
      if z:
       v=amount(z[1],z[2]) if z[2] else num(z[1])
       if v is not None:put("shares",v,"shares",scope=scope)
      z=re.search(r"\brepurchased\b.{0,180}?\b(?:for (?:an aggregate (?:amount|cost|purchase price) of )?|at an aggregate cost of )\$\s*([\d,.]+)\s*(million|billion|thousand)\b",sentence,re.I)
      if z and doc.get("currency")=="USD":put("payments",amount(z[1],z[2]),"USD",scope=scope)
    m=re.search(r"\bAs of ("+DATE+r")\b",sentence,re.I)
    if m and date(m[1])==end and re.search(r"authoriz|repurchas|remained available",sentence,re.I):
     z=re.search(r"authorized to repurchase up to\s+\$\s*([\d,.]+)\s*(million|billion|thousand)",sentence,re.I)
     if z and doc.get("currency")=="USD":put("authorization",amount(z[1],z[2]),"USD",scope="as_of")
     z=re.search(r"\$\s*([\d,.]+)\s*(million|billion|thousand)\s+(?:remained|remains|was|is) available",sentence,re.I)
     if not z:z=re.search(r"remaining authorization of\s+\$\s*([\d,.]+)\s*(million|billion|thousand)\s+for future share repurchases",sentence,re.I)
     if z and doc.get("currency")=="USD":put("remaining",amount(z[1],z[2]),"USD",scope="as_of")
 return [r for r in out.values() if not r.get("conflict")]

def structured_table_rows(ticker, docs):
 """Only explicit quarter total and public-program columns; no inferred units."""
 out=[]
 for doc in docs:
  if doc.get("form","").removesuffix("/A") not in ("10-Q","10-K"):continue
  for grid in doc.get("tables",[]):
   # HTML presentation often splits currency signs and empty cells.
   clean=[[c.strip() for c in row if c.strip() and c.strip() not in ("$","(",")")] for row in grid]
   header=None
   for i,row in enumerate(clean):
    if len(row)!=5:continue
    if re.search(r"total number.*(?:shares|stock).*purchased",row[1],re.I) and re.search(r"average price",row[2],re.I) and re.search(r"publicly announced",row[3],re.I) and re.search(r"maximum|remaining",row[4],re.I):
     header=i;break
   if header is None:continue
   h=" ".join(clean[header]); context=" ".join(" ".join(r) for r in clean[:header+1])
   if not re.search(r"common (?:stock|shares)|ordinary shares",context,re.I) or NEG.search(context):continue
   if re.search(r"in (?:thousands|millions)|\(000s\)|shares in",context,re.I):continue
   if not re.search(r"shares",clean[header][3],re.I):continue
   totals=[r for r in clean[header+1:] if len(r)==5 and re.fullmatch(r"total(?: for (?:the )?quarter)?",r[0],re.I)]
   if len(totals)!=1:continue
   # Require the table itself to explicitly specify the quarter end, not
   # a year-to-date total or a standalone monthly table.
   period=doc.get("period")
   if not period:continue
   stated=[date(v) for v in re.findall(DATE,context,re.I)]
   if period not in stated or not re.search(r"quarter|three months",context,re.I):continue
   v=num(totals[0][3])
   if v is None:continue
   out.append(dict(ticker=ticker,kind="shares",value=v,unit="shares",end=period,period_scope="quarter",filed=doc["filed"],url=doc["url"],source="sec_filing_table",taxonomy="filing",tag="public_program_shares",evidence={"header":clean[header],"total":totals[0]}))
 return out

def quarterly_cash_rows(rows):
 """Derive quarter cash flows only from matching cumulative common-stock tags.
 No subtraction of share counts (split basis can differ), no mixing currencies/tags."""
 out=[]
 by=defaultdict(list)
 for r in rows:
  if r["kind"]=="payments" and r["tag"]=="PaymentsForRepurchaseOfCommonStock":
   by[(r["ticker"],r["taxonomy"],r["tag"],r["unit"],r["start"])].append(r)
 def days(a,b):return (dt.date.fromisoformat(b)-dt.date.fromisoformat(a)).days+1
 for key,rr in by.items():
  rr=sorted(rr,key=lambda x:x["end"])
  for prev,cur in zip(rr,rr[1:]):
   n=days(prev["end"],cur["end"])-1
   if not 70<=n<=110 or not 70<=days(prev["start"],prev["end"])<=300 or not 150<=days(cur["start"],cur["end"])<=380:continue
   if cur["value"]<prev["value"] or cur["filed"]<prev["filed"]:continue
   start=(dt.date.fromisoformat(prev["end"])+dt.timedelta(days=1)).isoformat()
   if any(x["ticker"]==cur["ticker"] and x["kind"]=="payments" and x["unit"]==cur["unit"] and x["end"]==cur["end"] and 70<=days(x["start"],x["end"])<=110 for x in rows):continue
   out.append(dict(cur,start=start,period_scope="quarter",value=cur["value"]-prev["value"],source="sec_xbrl_cumulative_difference",evidence={"current":cur,"previous":prev},basis="cash_flow"))
 return out
