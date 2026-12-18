import unittest
from unittest.mock import patch
import datetime as dt
from scripts.send_us_ownership import insider_message,select_new
from scripts.update_us_insider import filing_rows,clean,calc,classify,merge_price_tail,refresh_prices
XML=b"""<ownershipDocument><documentType>4</documentType><issuer><issuerCik>123</issuerCik></issuer><reportingOwner><reportingOwnerId><rptOwnerCik>456</rptOwnerCik><rptOwnerName>Test Owner</rptOwnerName></reportingOwnerId><reportingOwnerRelationship><isDirector>1</isDirector></reportingOwnerRelationship></reportingOwner><nonDerivativeTable><nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle><transactionDate><value>2026-01-02</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>10000</value></transactionShares><transactionPricePerShare><value>50</value></transactionPricePerShare><transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts><postTransactionAmounts><sharesOwnedFollowingTransaction><value>20000</value></sharesOwnedFollowingTransaction></postTransactionAmounts><ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction></nonDerivativeTable></ownershipDocument>"""
class TestInsider(unittest.TestCase):
 def rows(self,xml=XML):return filing_rows(xml,"TEST","123","2026-01-05","https://www.sec.gov/test")
 def test_purchase(self):
  r=self.rows()[0];self.assertEqual(r["amount"],500000);self.assertEqual(r["role"],"董事")
 def test_sale(self):
  r=self.rows(XML.replace(b">P<",b">S<").replace(b">A<",b">D<"))[0]
  self.assertEqual(r["side"],"sell");self.assertFalse(classify(r)["research_eligible"])
 def test_classification_evidence(self):
  r=self.rows()[0]
  self.assertEqual(classify(r)["purchase_class"],"discretionary_candidate")
  r["footnotes"]=["Purchased in the open market"]
  self.assertEqual(classify(r)["purchase_class"],"confirmed_market")
  r["footnotes"]=["Pursuant to a Rule 10b5-1 trading plan"]
  self.assertEqual(classify(r)["purchase_class"],"scheduled_plan")
  r["footnotes"]=[];r["plan_10b5"]=True
  self.assertEqual(classify(r)["purchase_class"],"plan_uncertain")
 def test_award_excluded(self):self.assertEqual(self.rows(XML.replace(b">P<",b">A<")),[])
 def test_duplicate(self):
  r=self.rows();self.assertEqual(len(clean(r+r)[0]),1)
 def test_amendment_quarantine(self):
  r=self.rows()+[dict(x,accession="124") for x in self.rows(XML.replace(b">4<",b">4/A<"))];self.assertEqual(len(clean(r)[0]),0)
 def test_distinct_rows_preserved(self):
  r=self.rows()[0]; self.assertEqual(len(clean([r,dict(r,row=1)])[0]),2)
 def test_unchanged_amendment(self):
  r=self.rows()[0]; a=dict(r,accession="124",amendment=True,original_date=r["filed"],filed="2026-01-06")
  out,q=clean([r,a]);self.assertEqual(len(out),1);self.assertFalse(q);self.assertTrue(out[0]["amendment_verified_unchanged"])
 def test_changed_amendment(self):
  r=self.rows()[0];a=dict(r,accession="124",amendment=True,original_date=r["filed"],shares=12000)
  out,q=clean([r,a]);self.assertFalse(out);self.assertEqual(len(q),2)
 def test_conflicting_classification(self):
  r=self.rows()[0];r["footnotes"]=["Open market purchase pursuant to a private placement"]
  self.assertEqual(classify(r)["purchase_class"],"plan_uncertain")
 def test_backtest_public_date(self):
  p={"TEST":[{"date":"2026-01-05","open":1,"close":1}]+[{"date":f"2026-01-{d:02d}","open":100,"close":110} for d in range(6,11)]}
  r=calc(self.rows(),p)[0];self.assertEqual(r["n"],1);self.assertAlmostEqual(r["mean"],10)
  self.assertEqual(calc(self.rows(),p)[1]["n"],0)
class TestInsiderTelegram(unittest.TestCase):
 def select(self,rows):
  now={i:("",r) for i,r in enumerate(rows)}
  return select_new("insider",now,set(),{"new"},set(),"2026-01-05")
 def test_mixed_filing_counts_only_discretionary_trades(self):
  base=dict(accession="new",filed="2026-01-05",date="2026-01-02",ticker="TEST",owner_id="456",owner="Test Owner",raw_shares=10)
  buy=dict(base,side="buy",amount=100,purchase_class="confirmed_market")
  sell=dict(base,side="sell",amount=200,purchase_class="discretionary_candidate")
  rows=self.select([buy,dict(buy,purchase_class="scheduled_plan"),sell,dict(sell,purchase_class="scheduled_plan")])
  self.assertEqual(rows,[buy,sell])
  msg=insider_message(rows)
  self.assertIn("買進 1 筆・賣出 1 筆",msg)
  self.assertIn("買進 $100.00｜賣出 $200.00",msg)
  self.assertNotIn("10b5-1",msg)
 def test_no_eligible_trades(self):
  base=dict(accession="new",filed="2026-01-05",side="sell")
  excluded=("scheduled_plan","plan_uncertain","employee_plan","private_purchase","unknown")
  self.assertEqual(self.select([base]+[dict(base,purchase_class=c) for c in excluded]),[])

class TestIncrementalPrices(unittest.TestCase):
 def row(self,d,p=100,split=0):return dict(date=d,open=p,close=p,split=split)
 def test_overlap_merge(self):
  a=self.row("2026-11-25");b=self.row("2026-11-26");c=self.row("2026-11-27")
  self.assertEqual(merge_price_tail([a,b],[b,c],c["date"]),[a,b,c])
 def test_split_requires_rebuild(self):
  a=self.row("2026-11-25");b=self.row("2026-11-26",50,2)
  self.assertIsNone(merge_price_tail([a],[a,b],b["date"]))
  self.assertIsNone(merge_price_tail([a],[self.row(a["date"],50),b],b["date"]))
 def test_no_overlap(self):
  a=self.row("2026-11-25");b=self.row("2026-11-26")
  self.assertIsNone(merge_price_tail([a],[b],b["date"]))
 def test_skip_current(self):
  a=self.row("2026-11-25");b=self.row("2026-11-27")
  with patch("scripts.update_us_insider.price_history") as fetch:
   result,mode,_=refresh_prices("X",[a,b],b["date"],dt.date(2026,11,29),a["date"],"2026-11-30",[a["date"],b["date"]])
   self.assertEqual(result,[a,b]);self.assertEqual(mode,"cache_current");fetch.assert_not_called()
 def test_incremental_refresh(self):
  a=self.row("2026-11-24");b=self.row("2026-11-25");c=self.row("2026-11-27")
  with patch("scripts.update_us_insider.price_history",return_value=[b,c]) as fetch:
   result,mode,_=refresh_prices("X",[a,b],c["date"],dt.date(2026,11,28),"2025-10-01","2026-11-29",[a["date"],b["date"],c["date"]])
   self.assertEqual(result,[a,b,c]);self.assertEqual(mode,"incremental");self.assertEqual(fetch.call_count,1)
 def test_split_refresh(self):
  a=self.row("2026-11-25");b=self.row("2026-11-27",50,2);aa=self.row(a["date"],50)
  with patch("scripts.update_us_insider.price_history",side_effect=[[aa,b],[aa,b]]) as fetch:
   result,mode,_=refresh_prices("X",[a],b["date"],dt.date(2026,11,28),"2025-10-01","2026-11-29",[a["date"],b["date"]])
   self.assertEqual(result,[aa,b]);self.assertEqual(mode,"full_refresh");self.assertEqual(fetch.call_count,2)
if __name__=="__main__":unittest.main()
