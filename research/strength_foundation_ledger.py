"""Research-only corporate action ledger. No inferred share ratios or payment dates."""
from decimal import Decimal as D
from dataclasses import dataclass,field
import json,pathlib,math,re,csv
def dec(v):return D(str(v).replace(",",""))
def number(v):
 try:return dec(v)
 except:return None
@dataclass
class Ledger:
 cash:D=D(0)
 shares:dict=field(default_factory=dict)
 claims:list=field(default_factory=list)
 def entitlement(self,ticker,ex_date,cash_per_share=D(0),stock_ratio=D(0),cash_pay=None,stock_pay=None):
  q=self.shares.get(ticker,D(0))
  if cash_per_share and (not cash_pay or cash_pay<ex_date):raise ValueError("unverified cash settlement")
  if stock_ratio and (not stock_pay or stock_pay<ex_date):raise ValueError("unverified stock settlement")
  if cash_per_share:self.claims.append((cash_pay,ticker,"cash",q*cash_per_share))
  if stock_ratio:self.claims.append((stock_pay,ticker,"stock",q*stock_ratio))
 def restructure(self,ticker,ratio,cash_per_old_share=D(0),pay=None):
  if ratio<=0 or (cash_per_old_share and not pay):raise ValueError("unverified restructuring")
  q=self.shares.get(ticker,D(0));self.shares[ticker]=q*ratio
  if cash_per_old_share:self.claims.append((pay,ticker,"cash",q*cash_per_old_share))
 def settle(self,day):
  remain=[]
  for due,k,kind,q in self.claims:
   if due>day:remain.append((due,k,kind,q))
   elif kind=="cash":self.cash+=q
   else:self.shares[k]=self.shares.get(k,D(0))+q
  self.claims=remain
 def nav(self,marks):
  return self.cash+sum(q*marks[k] for k,q in self.shares.items() if q)+sum(q if kind=="cash" else q*marks[k] for _,k,kind,q in self.claims if q)
 def sell(self,k,q,price):
  if q>self.shares.get(k,D(0)):raise ValueError("cannot sell unsettled shares")
  self.shares[k]-=q
  self.cash+=q*price
def tests():
 l=Ledger(shares={"6669":D(1000)})
 l.entitlement("6669","2026-09-02",stock_ratio=D("1.9827946"),stock_pay="2026-10-14")
 assert l.shares["6669"]==1000
 assert abs(l.nav({"6669":D("2614.99")})-D(7800000))<D(100)
 try:l.sell("6669",D(1001),D(2615))
 except ValueError:pass
 else:raise AssertionError("unsettled shares sold")
 l.sell("6669",D(1000),D(2615));assert l.nav({"6669":D(2615)})==D("2982.7946")*D(2615)
 before=l.nav({"6669":D(2615)});l.settle("2026-10-14");assert l.nav({"6669":D(2615)})==before
 l=Ledger(shares={"6669":D(1000)});l.entitlement("6669","2026-06-22",cash_per_share=D("144.391544"),cash_pay="2026-07-17")
 assert l.cash==0 and l.nav({"6669":D("4985.608456")})==D(5130000)
 l.sell("6669",D(1000),D("4985.608456"));l.settle("2026-07-17");assert l.cash==D(5130000)
 l=Ledger(shares={"2327":D(1000)});l.restructure("2327",D(4));assert l.nav({"2327":D("136.5")})==D(546000)
 l=Ledger(shares={"6173":D(1000)});l.restructure("6173",D(".94"),D(".6"),"2026-11-01");assert l.nav({"6173":(D(284)-D(".6"))/D(".94")})==D(284000)
 try:Ledger().entitlement("x","2026-01-01",D(1))
 except ValueError:pass
 else:raise AssertionError("missing settlement accepted")
 print("PASS synthetic cash dividend, stock receivable, sale before issuance, split, capital reduction, missing-date rejection")
if __name__=="__main__":
 tests()
 src=pathlib.Path("foundation_audit")
 out=pathlib.Path("foundation_ledger_audit");out.mkdir(exist_ok=True)
 events=json.loads((src/"events.json").read_text())
 normalized=[];unresolved=[]
 for e in events:
  r=e["raw"];key=e["source"]
  if "reduction" in key:
   ref=number(r.get("恢復買賣參考價",r.get("減資恢復買賣開始日參考價格")))
  elif "par" in key:ref=number(r.get("恢復買賣參考價",r.get("恢復買賣開始參考價")))
  else:ref=number(r.get("除權息參考價"))
  prev=number(e["prev"]);factor=ref/prev if ref and prev else None
  row=dict(e,ref=str(ref) if ref else None,factor=str(factor) if factor else None)
  if key.endswith("_ex"):
   row["cash_per_share"]=str(number(r.get("現金股利",r.get("權值+息值")))) if r.get("權/息")=="息" else None
   row["stock_ratio"]=str(number(r["每仟股無償配股"])/D(1000)) if number(r.get("每仟股無償配股")) is not None else None
  normalized.append(row)
  unresolved.append(dict(ticker=e["ticker"],date=e["date"],source=key,reason="Require independent official distribution dates and exact cash/share terms; no imputation"))
 print("NORMALIZED",len(normalized),"INVALID",sum(not x["factor"] for x in normalized))
 print("REDUCTION",[(x["ticker"],x["ref"],x["factor"]) for x in normalized if "reduction" in x["source"]])
 (out/"normalized_events.json").write_text(json.dumps(normalized,ensure_ascii=False,indent=2))
 (out/"unresolved.json").write_text(json.dumps(unresolved,ensure_ascii=False,indent=2))
 print("GATE BLOCKED",len(unresolved),"events pending independent terms verification; synthetic tests do not certify data")
