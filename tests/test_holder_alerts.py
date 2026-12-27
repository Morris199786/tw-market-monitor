"""python -m unittest discover -s tests -p test_holder_alerts.py"""
from datetime import date, datetime, timedelta
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from holder_alerts import build_weeks, changes, classify, key, settle, signal_week
from update_holders import aggregate, normalize_rows, snapshot


class HolderTests(unittest.TestCase):
    def test_tdcc_tiers_and_no_missing_zeros(self):
        raw = [{"\ufeff資料日期":"20240105","證券代號":"1234","持股分級":level,"股數":shares}
               for level, shares in [(11, 10), (12, 20), (13, 10), (14, 10), (15, 30), (17, 100)]]
        row = aggregate(normalize_rows(raw))['1234']
        self.assertEqual((row['400_ratio'], row['1000_ratio']), (70, 30))
        raw[1]['股數'] = '-'
        self.assertNotIn('1234', aggregate(normalize_rows(raw)))

    def test_exclusive_signals(self):
        self.assertEqual(classify(10, -.1, -.099, -1), 'both')
        self.assertEqual(classify(10, -.9997, .01, -1.2), 'both')
        self.assertEqual(classify(10, -1, .01, -1.2), 'turn')
        self.assertEqual(classify(10, -.1, .10, -1.2), 'whale')
        self.assertEqual(classify(5, .99, .12, -1), 'whale')
        self.assertIsNone(classify(4.99, 0, 0, -1))
        self.assertIsNone(classify(-10, 0, 0, .25))
        self.assertEqual(classify(-10.1, 0, 0, .25), 'rebound')
        self.assertEqual(changes([{'400_ratio': n} for n in [80., 80.1, 79.9]], '400'), (-.2, .1))

    def setUp(self):
        # A Thursday TDCC date followed by a week that starts on Tuesday.
        self.asof = datetime(2026, 12, 26, 15)
        self.dates = [date(2026,12,i) for i in (11,14,15,16,17,18,21,22,23,24)]
        self.market = {
            dt:{'1234':{'price':close,'volume':200000,'turnover':10_000_000}}
            for dt,close in zip(self.dates,[100]*6+[102,105,109,110])
        }
        self.snaps = [snapshot(key(day), {'1234':{'total':1000,'400_ratio':x,'1000_ratio':b}})
            for day,x,b in [(self.dates[0],50,40),(self.dates[5],50.01,40),(self.dates[-1],49.9,39)]]
        self.master = {'1234':{'market':'tpex','name':'測試'}}
        self.prices = [date(2026,12,i) for i in [29,30,31]]

    def scan(self):
        return signal_week(self.snaps, self.market, self.dates, self.master, {}, {'1234'}, self.asof)

    def test_guards(self):
        self.assertEqual(self.scan()['rows'][0]['tag'], 'both')
        self.master['1234']['industry'] = '91'
        self.assertFalse(self.scan()['rows'])
        self.master['1234']['industry'] = '23'
        self.market[self.dates[-3]]['1234']['turnover'] -= 1
        self.assertFalse(self.scan()['rows'])
        self.snaps[0].pop('tier_version')
        self.assertIn('unavailable',self.scan())
        self.snaps[0]['date'] = '20261204'
        self.assertIn('週次',self.scan()['unavailable'])

    def test_freeze_and_settlement(self):
        first = self.scan()
        self.assertEqual(first['origin'], 'live')
        self.assertTrue(first['rows'][0]['heat'])
        ledger = [first]
        self.master.clear()
        for day in self.prices:
            self.market[day]={'1234':{'open':120,'price':108,'volume':100}}
        def update(day):
            return build_weeks(self.snaps,self.market,self.dates+self.prices,
                               self.master,{},set(),ledger,day)
        self.assertFalse(update(datetime(2026,12,30))[0]['settled'])
        for _ in range(2):
            result=update(datetime(2027,1,2))
            self.assertEqual(len(result),1)
            self.assertTrue(result[0]['settled'])
            self.assertEqual(result[0]['entry_date'],'20261229')
            self.assertEqual(result[0]['exit_date'],'20261231')
            self.assertEqual(result[0]['rows'][0]['result'],-10)
            self.assertEqual(result[0]['recorded_at'],first['recorded_at'])

    def test_missing_quote_is_not_flat(self):
        week=self.scan()
        for dt in self.prices:
            self.market[dt]={'1234':{'price':110,'volume':100}}
        self.market[self.prices[1]]['1234']['open']=105
        settle(week,self.market,self.dates+self.prices,date(2027,1,2))
        self.assertTrue(week['settled'])
        self.assertIsNone(week['rows'][0]['result'])
        # A holiday week must never use the reopening week's price.
        week=self.scan()
        settle(week,self.market,self.dates+[date(2027,1,4)],date(2027,1,9))
        self.assertTrue(week['settled'])
        self.assertIsNone(week['entry_date'])

if __name__ == '__main__':
    unittest.main()
