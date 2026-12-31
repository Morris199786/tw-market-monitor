import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import vcp2_d500_pool as pool


class AnnualPoolTest(unittest.TestCase):
    day = '2026-12-31'
    prices = {'8455': 29.65}
    quote = dict(Date='1151231', SecuritiesCompanyCode='8455', Close='29.65', Capitals='25219056')

    def test_close_and_first_day_share_the_new_year(self):
        self.assertEqual(pool.signal_year('2026-12-30'), 2026)
        self.assertEqual(pool.signal_year(self.day), 2027)
        self.assertEqual(pool.signal_year('2027-01-04'), 2027)

    def test_delayed_twse_does_not_use_previous_session(self):
        old = dict(date='20261230', fields=['證券代號','發行股數'], data=[['2330','1,000']])
        with patch.object(pool,'fetch_json',side_effect=[{'stat':'查詢日期大於可查詢最大日期'},old,old]):
            with self.assertRaisesRegex(RuntimeError,'incomplete dated shares twse'):
                pool.dated_shares('twse', self.day, {'2330': 100.0})

    def test_cached_twse_negative_rechecks_same_report_and_all_tickers(self):
        pending = {'stat':'查詢日期大於可查詢最大日期'}
        report = dict(date='20261231',fields=['證券代號','發行股數'],
                      data=[['2330','1,000'],['2317','2,000']])
        prices = {'2330':100.0, '2317':50.0}
        with patch.object(pool,'fetch_json',side_effect=[pending,pending,report]) as get:
            counts,url = pool.dated_shares('twse',self.day,prices)
            self.assertEqual(counts,{'2330':1000,'2317':2000})
            first,second,fresh = get.call_args_list
            self.assertEqual(second.args[0],url)
            self.assertIn('_',fresh.args[1])
            self.assertEqual({k:v for k,v in fresh.args[1].items() if k!='_'},first.args[1])
        with patch.object(pool,'fetch_json',side_effect=[pending,pending,dict(report,data=report['data'][:1])]):
            with self.assertRaisesRegex(RuntimeError,'incomplete dated shares twse 1'):
                pool.dated_shares('twse',self.day,prices)
        with patch.object(pool,'fetch_json',return_value=report) as get:
            pool.dated_shares('twse',self.day,prices)
            self.assertEqual(get.call_count,1)

    def test_tpex_fallback_validates_dates_and_closes(self):
        with patch.object(pool,'fetch_json',side_effect=[TimeoutError(), [self.quote]]):
            counts,url = pool.dated_shares('tpex',self.day,self.prices)
            self.assertEqual(url,pool.TPEX_CLOSE)
            self.assertEqual(counts,{'8455':25219056})
        for item in (dict(Date='1151230'),dict(Close='30'),dict(Capitals='0'),dict(Capitals='2.5')):
            with self.subTest(item=item), self.assertRaises(ValueError):
                pool.tpex_close_shares([dict(self.quote,**item)],self.day,self.prices)

    def test_tpex_dated_foreign_ownership_column(self):
        report = dict(tables=[dict(date='115/12/31',
                      fields=['代號','發行股數(A)','僑外資及陸資持有股數(C)'],
                      data=[['8455','25,219,056','22,138,316']])])
        with patch.object(pool,'fetch_json',side_effect=[{},[],report]):
            counts,url = pool.dated_shares('tpex',self.day,self.prices)
            self.assertTrue(url.endswith('/insti/qfii'))
            self.assertEqual(counts,{'8455':25219056})


if __name__ == '__main__':
    unittest.main()
