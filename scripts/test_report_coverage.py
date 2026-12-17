import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from report_coverage import Coverage, index_public, index_business

REGISTRY = {'6285': {'name': '啟碁'}, '2645': {'name': '長榮航太'}, '2027': {'name': '大成鋼'}}


class ReportCoverageTest(unittest.TestCase):
    def test_require_stock_context_and_stop_before_disclosures(self):
        extract = Coverage(REGISTRY).extract
        self.assertEqual(extract('營收 16285、股價 6285 元、2027 年、(6285)、6285.HK'), [])
        self.assertEqual(extract('重要免責聲明，詳見最終頁\n啟碁（6285）\n\fDisclosure Appendix\n2645.TW'), ['6285'])
        self.assertEqual(extract('6285 TT\n2645.TWO\n免責聲明\n2027.TW'), ['2645','6285'])

    def test_only_verified_shared_reports_and_no_raw_text_exposed(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            def write(path, value):
                path.write_text(json.dumps(value))
            write(data/'report_company_registry.json', REGISTRY)
            text = '6285.TW confidential'
            digest = hashlib.sha256(text.encode()).hexdigest()
            write(data/'report_inbox.json', {'items':[{'drive_file_id':'x','text':text}]})
            write(data/'reports.json', {'items':[
                {'source_file_id':'x','source_text_hash':key,'report_type':kind}
                for key, kind in [(digest,'company'),('old','sector'),(digest,'sector')]]})
            index_public(data,data,write)
            saved = (data/'reports.json').read_text()
            self.assertNotIn('confidential',saved)
            self.assertEqual([r.get('covered_tickers') for r in json.loads(saved)['items']], [None,None,['6285']])
            rows=[dict(id=str(n),source_fingerprint=fp,ticker=t,title='衛星產業') for n,(fp,t) in
                  enumerate([('ok','2645'),('old',''),('ok','')])]
            records={r['id']:dict(source_fingerprint='ok',full_text=text) for r in rows}
            index_business(rows,records,data)
            self.assertEqual([r.get('covered_tickers') for r in rows], [None,None,['6285']])
            self.assertNotIn('confidential',json.dumps(rows))


if __name__ == '__main__':
    unittest.main()
