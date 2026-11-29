import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from us_buyback_verify import verified,structured_filing_rows,structured_table_rows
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
if __name__=="__main__":unittest.main()
