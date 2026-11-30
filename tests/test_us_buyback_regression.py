import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from verify_buyback_regression import compare

def row(**changes):
    r=dict(ticker="X",kind="payments",value=100,unit="USD",start="2026-01-01",end="2026-03-31",basis="cash_flow",url="https://www.sec.gov/a.htm",source="sec_inline_xbrl",evidence={"fact":"100"})
    r.update(changes)
    return r

def doc(*rs,status="extracted"):
    return dict(ticker="X",filing={"url":"https://www.sec.gov/a.htm"},status=status,rows=list(rs))

class RegressionGateTests(unittest.TestCase):
    def test_same_numeric_value(self):
        self.assertTrue(compare(doc(row()),doc(row(value=100.0)))["pass"])
    def test_loss_or_change(self):
        for change in ({"value":101},{"unit":"EUR"},{"end":"2026-06-30"},{"basis":"authorization"},{"kind":"shares"},{"period_scope":"quarter"}):
            with self.subTest(change=change):
                self.assertFalse(compare(doc(row()),doc(row(**change)))["pass"])
    def test_new_conflicting_value(self):
        self.assertFalse(compare(doc(row()),doc(row(),row(value=999)))["pass"])
    def test_added_evidence(self):
        self.assertTrue(compare(doc(row()),doc(row(),row(kind="shares",unit="shares",value=5,basis="program_shares")))["pass"])
        self.assertFalse(compare(doc(row()),doc(row(),row(kind="shares",unit="shares",value=5,evidence=None)))["pass"])
    def test_no_silent_zero_or_deletion(self):
        self.assertFalse(compare(doc(row()),doc(status="needs_review"))["pass"])
        self.assertFalse(compare(doc(status="needs_review"),doc(row(value=0,evidence=None)))["pass"])
    def test_existing_conflict_not_new(self):
        self.assertTrue(compare(doc(row(),row(value=101)),doc(row(),row(value=101)))["pass"])
if __name__=="__main__":unittest.main()
