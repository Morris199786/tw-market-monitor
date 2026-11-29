import unittest,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from us_13f_reconcile import reconcile,compare
def e(pos,form="13F-HR",typ=None,n=None,safe=True):
 return dict(positions=pos,form=form,amendment_type=typ,amendment_number=n,absence_safe=safe)
class TestReconcile(unittest.TestCase):
 def test_replace(self):
  state,status=reconcile([e({"A":[10,100]}),e({"A":[15,150]},"13F-HR/A","RESTATEMENT",1)])
  self.assertEqual(state["positions"]["A"],[15,150])
 def test_add(self):
  state,status=reconcile([e({"A":[10,100]}),e({"B":[15,150]},"13F-HR/A","NEW HOLDINGS",1)])
  self.assertEqual(len(state["positions"]),2)
 def test_overlap(self):
  self.assertIsNone(reconcile([e({"A":[10,100]}),e({"A":[15,150]},"13F-HR/A","NEW HOLDINGS",1)])[0])
 def test_unknown(self):
  self.assertIsNone(reconcile([e({}),e({},"13F-HR/A",None,1)])[0])
 def test_absence(self):
  a=reconcile([e({})])[0];b=reconcile([e({"A":[10,100]})])[0]
  self.assertEqual(compare(a,b,"A")[2],"newly_reported")
  self.assertEqual(compare(b,a,"A")[2],"no_longer_reported")
  self.assertIsNone(compare(reconcile([e({},safe=False)])[0],b,"A"))
 def test_verified_overlap(self):
  a=e({"A":[10,100]});b=e({"A":[15,150]},"13F-HR/A","NEW HOLDINGS",1)
  a["verified_lines"]=[["A","manager-one","10"]];b["verified_lines"]=[["A","manager-two","15"]]
  state,status=reconcile([a,b]);self.assertEqual(status,"ok");self.assertEqual(state["positions"]["A"],[25,250])
  b["verified_lines"]=a["verified_lines"];self.assertIsNone(reconcile([a,b])[0])
 def test_verified_restatement_gap(self):
  a=e({"A":[10,100]});b=e({"A":[15,150]},"13F-HR/A","RESTATEMENT",3)
  self.assertIsNone(reconcile([a,b])[0])
  b["verified_lines"]=[["A","15"]];self.assertEqual(reconcile([a,b])[0]["positions"]["A"],[15,150])
 def test_identical_originals(self):
  a=e({"A":[10,100]});b=e({"A":[10,100]})
  a["verified_lines"]=[["A","10"]];b["verified_lines"]=[["A","10"]]
  self.assertEqual(reconcile([a,b])[0]["positions"]["A"],[10,100])
  b["verified_lines"]=[["A","20"]];self.assertIsNone(reconcile([a,b])[0])
 def test_duplicate_untracked_line(self):
  a=e({"A":[10,100]});b=e({"A":[15,150]},"13F-HR/A","NEW HOLDINGS",1)
  irrelevant=["Z","Other","COM","","SH","100","1000","SOLE","","100","0","0"]
  x=["A","Issuer","COM","","SH","10","100","SOLE","","10","0","0"]
  y=["A","Issuer","COM","","SH","15","150","SOLE","","15","0","0"]
  a["verified_lines"]=[x,irrelevant];b["verified_lines"]=[y,irrelevant]
  self.assertEqual(reconcile([a,b])[0]["positions"]["A"],[25,250])
  b["verified_lines"]=[x,irrelevant]
  self.assertIsNone(reconcile([a,b])[0])
if __name__=="__main__":unittest.main()
