import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from collect_buyback_structured import inline
F=dict(accession="0000000001-26-000001",filed="2026-11-01",url="https://www.sec.gov/Archives/edgar/data/1/000000000126000001/a.htm",cik=1)
def html(facts,dimensions=""):
 return '<html><xbrli:context id="c"><xbrli:identifier>0000000001</xbrli:identifier><xbrli:startDate>2026-07-01</xbrli:startDate><xbrli:endDate>2026-09-30</xbrli:endDate>'+dimensions+'</xbrli:context><xbrli:unit id="u"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit>'+facts+'</html>'
def fact(v,tag="us-gaap:PaymentsForRepurchaseOfCommonStock",attrs=""):
 return '<ix:nonFraction name="'+tag+'" contextRef="c" unitRef="u" scale="6" format="ixt:num-dot-decimal" '+attrs+'>'+v+'</ix:nonFraction>'
class InlineTests(unittest.TestCase):
 def test_scaled(self):
  rows,c=inline(html(fact("1,200.5")),"X",F)
  self.assertEqual(rows[0]["value"],1200500000)
  self.assertEqual(rows[0]["start"],"2026-07-01")
 def test_conflict(self):
  self.assertFalse(inline(html(fact("10")+fact("20")),"X",F)[0])
 def test_dimensions(self):
  rows,c=inline(html(fact("10"),'<xbrldi:explicitMember dimension="a">b</xbrldi:explicitMember>'),"X",F)
  self.assertFalse(rows);self.assertEqual(len(c),1)
 def test_custom(self):
  rows,c=inline(html(fact("10","x:RepurchaseAuthorization")),"X",F)
  self.assertFalse(rows);self.assertEqual(len(c),1)
 def test_missing_zero_negative(self):
  for v,attrs in [("—",""),("",""),("10",'sign="-"'),("0",'xsi:nil="true"')]:
   self.assertFalse(inline(html(fact(v,attrs=attrs)),"X",F)[0])
  self.assertEqual(inline(html(fact("0")),"X",F)[0][0]["value"],0)
if __name__=="__main__":unittest.main()
