"""Conservative SEC filing evidence extraction; no AI or inferred zeroes."""
import re, datetime as dt
from bs4 import BeautifulSoup
from urllib.parse import quote

PERIODIC={"10-K","10-Q","20-F","40-F"}
EVENTS={"8-K","6-K"}
def norm(s):return " ".join(s.replace("\xa0"," ").split())
def number(s):
 s=norm(s).replace(",","").replace("$","").strip()
 if not re.fullmatch(r"\d+(?:\.\d+)?",s):return None
 return float(s) if "." in s else int(s)

def extract_html(html):
 soup=BeautifulSoup(html,"html.parser")
 tables=[]; evidence=[]
 for t in soup.find_all("table"):
  if t.find("table"):continue
  txt=norm(t.get_text(" ",strip=True))
  trade_table=bool(re.search(r"quarter ended.*shares.*weighted[- ]average price per share.*amount",txt,re.I))
  if not trade_table:
   if not re.search(r"(?:shares|stock|securities).{0,65}(?:purchased|repurchased)|(?:purchased|repurchased).{0,65}(?:shares|stock|securities)",txt,re.I):continue
   if not re.search(r"average price paid|publicly announced|maximum (?:number|dollar)|remaining.*(?:authorization|repurchase)",txt,re.I):continue
  grid=[]
  for tr in t.find_all("tr"):
   cells=[norm(x.get_text(" ",strip=True)) for x in tr.find_all(["th","td"],recursive=False)]
   if any(cells):grid.append(cells)
  if grid:
   # Retain only nearby explicit trade-date table headings; no invented scale.
   if trade_table:
    # SEC inline XBRL often places captions in spans nested inside divs.
    # Search preceding text nodes, stopping at the nearest prior table.
    for prev in t.find_all_previous(["p","div","span","table"],limit=160):
     if prev.name=="table":break
     if prev.find("table"):continue
     ctx=norm(prev.get_text(" ",strip=True))
     if len(ctx)<1500 and re.search(r"stock repurchase activity.*trade date.*in millions",ctx,re.I):
      grid.insert(0,[ctx]);break
   tables.append(grid)
 for el in soup.find_all(["p","div","li","td","th"]):
  if el.find(["p","div","table"]):continue
  txt=norm(el.get_text(" ",strip=True))
  if len(txt)<8:continue
  if not re.search(r"repurchas|buyback|buy.back|purchase of equity securities|purchase of own shares|treasury (?:shares|stock)|acquisition of own shares|issuer purchases|purchases of equity securities|share buy.back",txt,re.I):continue
  if re.search(r"authoriz|remaining|expir|did not (?:repurchase|purchase)|no (?:shares|stock|purchases|repurchases)|not repurchase any|repurchased.{0,100}(?:million|billion|shares)|not applicable|treasury shares|purchase of equity securities",txt,re.I):
   evidence.append(txt)
  elif re.search(r"repurchas|buy.back|treasury (?:shares|stock)|issuer purchases|purchase of equity securities|purchases of equity securities",txt,re.I):
   evidence.append(txt)
 return {"tables":tables,"passages":list(dict.fromkeys(evidence))}

def scan(get,SEC,DSEC,cik,start,only_periodic=False):
 r=get(f"{DSEC}/submissions/CIK{int(cik):010d}.json")
 if r is None:raise RuntimeError("missing submissions")
 b=r.json()["filings"]["recent"];out=[]
 for form,filed,acc,doc,period in zip(b["form"],b["filingDate"],b["accessionNumber"],b["primaryDocument"],b["reportDate"]):
  if filed<start or form.removesuffix("/A") not in (PERIODIC if only_periodic else PERIODIC|EVENTS):continue
  base=f"{SEC}/Archives/edgar/data/{int(cik)}/{acc.replace('-','')}/"
  url=base+quote(doc,safe="/")
  f=get(url)
  if f is None:raise RuntimeError("missing "+url)
  parsed=extract_html(f.text)
  # 8-K and 6-K often disclose the decision in an attached press release.
  if form.removesuffix("/A") in EVENTS:
   soup=BeautifulSoup(f.text,"html.parser")
   from urllib.parse import urljoin,urlparse
   links=set()
   for a in soup.find_all("a",href=True):
    label=norm(a.get_text(" ",strip=True))
    if re.search(r"^(?:exhibit\s*)?99(?:\.\d+)?\b|press release",label,re.I):
     link=urljoin(url,a["href"])
     if link.startswith(base) and urlparse(link).path.lower().endswith((".htm",".html")):links.add(link)
   for link in sorted(links):
    docr=get(link)
    if docr is None:raise RuntimeError("missing "+link)
    ev=extract_html(docr.text)
    if ev["tables"] or ev["passages"]:out.append(dict(form=form,filed=filed,period=period,url=link,**ev))
  if parsed["tables"] or parsed["passages"]:out.append(dict(form=form,filed=filed,period=period,url=url,**parsed))
 return out
