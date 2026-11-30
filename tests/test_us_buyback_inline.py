import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from collect_buyback_structured import inline, aligned_zero_table, explicit_zero, classify_evidence, program_table_v5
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

class DiagnosisTests(unittest.TestCase):
 def test_fixed_zero(self):
  h=html(fact("—")).replace("num-dot-decimal","fixed-zero")
  self.assertEqual(inline(h,"X",F)[0][0]["value"],0)
  self.assertFalse(inline(h.replace('scale="6"','scale="6" xsi:nil="true"'),"X",F)[0])
 def test_split_table(self):
  f=dict(F,period="2026-09-30",form="10-Q")
  h=["Period","","Total Number of Shares Purchased","","Average Price Paid per Share","","Total Number of Shares Purchased as Part of Publicly Announced Program","","Approximate Dollar Value of Shares that May Yet Be Purchased Under The Program"]
  rows=[[m+" 1, 2026","","—","","$","—","","","—","","$","2,007,611,768",""] for m in ("July","August","September")]
  rows.append(["Total","","—","","$","—","","","—","",""])
  doc=dict(currency="USD",tables=[[h]+rows],passages=["The table provides information relating to the company's repurchase of common stock."])
  got=aligned_zero_table("X",f,doc)
  self.assertEqual([(x["kind"],x["value"]) for x in got],[("shares",0),("remaining",2007611768)])
  rows[0][2]="100"
  self.assertFalse(aligned_zero_table("X",f,doc))
 def test_quarter_zero(self):
  f=dict(F,period="2025-12-31",form="10-K")
  doc={"section_evidence":["We did not purchase any of our equity securities during the fourth quarter of 2025."]}
  self.assertEqual(explicit_zero("X",f,doc)[0]["period_scope"],"quarter")
  self.assertFalse(explicit_zero("X",dict(f,period="2024-12-31"),doc))
 def test_non_target(self):
  d=dict(rows=[],supplemental=[],candidates=[],evidence={"passages":["Treasury Share Cancellation - retirement of 4,437,439 treasury shares."],"tables":[]})
  self.assertEqual(classify_evidence(d)["category"],"non_target_evidence_only")
  d["evidence"]["passages"].append("The company repurchased common stock for cash.")
  self.assertEqual(classify_evidence(d)["category"],"possible_parser_gap_or_mixed_scope")
class V5Tests(unittest.TestCase):
 def test_sofi_actual_wording(self):
  f=dict(F,period="2025-12-31",form="10-K")
  doc={"section_evidence":["We did not have any purchases of our equity securities during the fourth quarter of 2025."]}
  self.assertEqual(explicit_zero("X",f,doc)[0]["value"],0)
 def test_program_table_exact(self):
  f=dict(F,period="2026-03-31",form="10-Q")
  h=["Period","Total Number of Shares Purchased","Average Price Paid per Share","Total Number of Shares Purchased under Share Repurchase Program","Approximate Dollar Amount Available for Future Purchases under Share Repurchase Program"]
  rows=[["January 1, 2026","8,452","$","177.45","8,452","N/A"],["February 1, 2026","—","$","—","—","N/A"],["March 1, 2026","—","$","—","—","N/A"],["Total","8,452","8,452"]]
  doc=dict(tables=[[h]+rows],passages=["Repurchases of common stock","The following table summarizes stock repurchases (in thousands, except share and per share amounts):"])
  self.assertEqual(program_table_v5("X",f,doc)[0]["value"],8452)
  doc["passages"].append("stock repurchase and withholding program")
  self.assertFalse(program_table_v5("X",f,doc))
if __name__=="__main__":unittest.main()


