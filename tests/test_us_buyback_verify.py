import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from us_buyback_verify import verified,structured_filing_rows,structured_table_rows,reviewed_quarter_rows,quarterly_cash_rows
class TestBuyback(unittest.TestCase):
 def doc(self,p):
  return dict(form="10-Q",period="2026-09-26",filed="2026-10-30",url="https://www.sec.gov/example",passages=[p],tables=[])
 def test_zero(self):
  p="We have an ongoing authorization to repurchase shares of our common stock. No shares were repurchased during the quarter ended September 26, 2026."
  self.assertEqual(verified("INTC",[self.doc(p)])["explicit_zero"][0]["value"],0)
 def test_false_positives(self):
  for p in ["Our subsidiary repurchased shares of its common stock.","We repurchased convertible senior notes.","Shares of our common stock were withheld for employee tax withholding.","We repurchased preferred stock under our stock repurchase program."]:
   v=verified("X",[self.doc(p)])
   self.assertFalse(v["common_candidates"]);self.assertEqual(v["rejected_passages"],1)
 def test_wrong_period(self):
  p="We did not repurchase any shares of our common stock during the quarter ended June 27, 2026."
  self.assertFalse(verified("X",[self.doc(p)])["explicit_zero"])
 def test_intel_actual_disclosure(self):
  d=self.doc("We have an ongoing authorization, originally approved by our Board of Directors in 2005 and subsequently amended on October 24, 2019, to repurchase shares of our common stock in open market or negotiated transactions. No shares were repurchased during the quarter ended September 26, 2026. As of September 26, 2026, we were authorized to repurchase up to $110.0 billion, of which $7.2 billion remained available.")
  d["currency"]="USD"
  self.assertEqual({r["kind"]:r["value"] for r in structured_filing_rows("INTC",[d])},{"shares":0,"authorization":110000000000,"remaining":7200000000})
  d["currency"]=None
  self.assertEqual([r["kind"] for r in structured_filing_rows("INTC",[d])],["shares"])
 def test_table_program_not_total(self):
  d=self.doc("")
  d["tables"]=[ [["Common stock repurchases for the quarter ended September 26, 2026"],["Period","Total number of shares purchased","Average price paid per share","Shares purchased as part of publicly announced plans","Maximum remaining authorization"],["Total","1,200","10","1,000","500"]]]
  self.assertEqual(structured_table_rows("X",[d])[0]["value"],1000)
  d["tables"][0][0]=["Common stock repurchases in thousands for the quarter ended September 26, 2026"]
  self.assertFalse(structured_table_rows("X",[d]))
 def test_viavi_retired(self):
  d=self.doc("During the three months ended October 3, 2026, the Company repurchased and subsequently retired 3.9 million shares of its common stock for $150.0 million under the 2022 Repurchase Plan. As of October 3, 2026, the Company had remaining authorization of $18.4 million for future share repurchases under the 2022 Repurchase Plan.")
  d.update(period="2026-10-03",currency="USD")
  self.assertEqual({r["kind"]:r["value"] for r in structured_filing_rows("VIAV",[d])},{"shares":3900000,"payments":150000000,"remaining":18400000})
 def test_cisco_trade_date(self):
  d=self.doc("");d.update(period="2026-10-24",currency="USD",tables=[[["Our stock repurchase activity for fiscal 2027 and 2026 under the stock repurchase program, reported based on the trade date, is summarized as follows (in millions, except per-share amounts):"],["Quarter Ended","Shares","Weighted-Average Price per Share","Amount"],["October 24, 2026","18","$","112.38","$","2,002"]]])
  self.assertEqual({r["kind"]:r["value"] for r in reviewed_quarter_rows("CSCO",[d])},{"shares":18000000,"price":112.38,"payments":2002000000})
  d["currency"]=None
  self.assertFalse(reviewed_quarter_rows("CSCO",[d]))
 def test_cumulative_cash(self):
  a=dict(ticker="X",kind="payments",tag="PaymentsForRepurchaseOfCommonStock",taxonomy="us-gaap",unit="USD",start="2026-01-01",end="2026-03-31",filed="2026-05-01",value=100,url="https://www.sec.gov/a")
  b=dict(a,end="2026-06-30",filed="2026-08-01",value=250,url="https://www.sec.gov/b")
  q=quarterly_cash_rows([a,b]);self.assertEqual(len(q),1);self.assertEqual(q[0]["value"],150);self.assertEqual(q[0]["start"],"2026-04-01")
  self.assertFalse(quarterly_cash_rows([a,dict(b,unit="EUR")]))
  self.assertFalse(quarterly_cash_rows([a,dict(b,value=50)]))
if __name__=="__main__":unittest.main()
