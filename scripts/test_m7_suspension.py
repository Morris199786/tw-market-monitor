"""Paper account regression: no synthetic quotes or fills through a suspension."""
from copy import deepcopy
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import patch

import update_m7_live as live
from verified_suspensions import SOURCE


class SuspensionLedger(unittest.TestCase):
    def setUp(self):
        self.days = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21']
        self.prices = {}
        self.files = {
            'data/sectors.json': {'sectors':[{'stocks':[{'ticker':'6870'}]}]},
            'data/market_monitor.json': {'raw':[]},
            'fz14_research_signals.json': {},
            'data/ai_m7_live.json': dict(
                date=self.days[0], status='active', cash=600000, rules={}, journal=[], curve=[],
                positions=[dict(ticker='6870',name='騰雲',entry_date='2026-12-07',
                    entry_adjusted=610,mark=531,shares=1000,principal=366000,accrued=0)])
        }
        modules=dict(stock_trend_history=SimpleNamespace(
            ensure_close_history=lambda dates:[self.prices[d] for d in dates]),
            update_daily_k=SimpleNamespace(valid_bar=lambda bar:True))
        def write(path, value):
            self.files[str(path)]=deepcopy(value)
        for mock in (patch.dict(sys.modules,modules),patch.object(live,'read',lambda path:deepcopy(self.files[str(path)])),
                     patch.object(live,'write',write)):
            mock.start()
            self.addCleanup(mock.stop)

    def advance(self, i, price=None, ref=531):
        day=self.days[i]
        eligible = price is not None
        quotes={'6870':dict(price=price,open=price,high=price,low=price,volume=1000,change=price-ref,market='tpex')} if eligible else {}
        self.prices[day]=dict(date=day,quote_schema=2,stocks=quotes)
        self.files['data/market_monitor.json']['raw']=[dict(date=d,index=20000) for d in self.days[:i+1]]
        self.files['fz14_research_signals.json'][day]=dict(score=45,ready=True)
        strength=dict(eligible=True,close=price,score=96,near_high=1,relative15=True,hold_score=96,vc_p2={'eligible':True})
        self.files['data/stock_trend.json']=dict(
            as_of_date=day,price_mode='completed_close',
            strength_model=dict(model='M7',universe=1,holding_rank_version='R-full-v1'),
            margin_stocks={'6870':dict(name='騰雲',raw_close=price,strength=strength if eligible else None)},
            margin_strength_model=dict(pool='D500+heatmap',ready=True,as_of_date=day,pool_year=2026,
              cap_as_of='2025-12-31',universe=1,heatmap_count=1,extra_count=0))
        live.run()
        return deepcopy(self.files['data/ai_m7_live.json'])

    def test_two_halts_resumption_and_same_day_replay(self):
        a=self.advance(0,531)
        b=self.advance(1)
        self.assertEqual(b,self.advance(1))
        self.assertAlmostEqual(a['equity']-b['equity'],366000*.0625/365)
        proof=dict(ticker='6870',date=self.days[2],name='騰雲',market='tpex',source=SOURCE)
        with patch.object(live,'verified_suspensions',return_value={'6870':proof}):
            c=self.advance(2)
        for result in [b,c]:
            p=result['positions'][0]
            self.assertEqual(p['suspension']['mark_date'],self.days[0])
            self.assertEqual(p['suspension']['date'],result['date'])
            self.assertEqual((p['mark'],p['shares'],p['principal']),(531,1000,366000))
            stock=result['next_decision']['stocks']['6870']
            self.assertFalse(stock['sellable'] or stock['buyable'] or stock['eligible'])
            self.assertFalse(result['next_decision']['preview']['orders'])
            self.assertFalse(result['journal'])
        d=self.advance(3,520)
        self.assertFalse(d['journal'])
        self.assertNotIn('suspension',d['positions'][0])
        self.assertEqual(d['positions'][0]['mark'],520)

    def test_unverified_gap_and_resumption_action_require_evidence(self):
        self.advance(0,531)
        with patch.object(live,'verified_suspensions',return_value={}), self.assertRaisesRegex(RuntimeError,'missing held signal'):
            self.advance(1)
        self.assertEqual(self.files['data/ai_m7_live.json']['date'],self.days[0])
        self.advance(1)
        with patch.object(live,'verified_suspensions',return_value={}), self.assertRaisesRegex(RuntimeError,'missing held signal'):
            self.advance(2)
        self.files['research/strength_foundation_manual_evidence.json']=[]
        with self.assertRaisesRegex(RuntimeError,'held corporate action'):
            self.advance(2,520,ref=525)
        self.assertEqual(self.files['data/ai_m7_live.json']['date'],self.days[1])

    def test_bad_mark_never_becomes_a_quote(self):
        self.advance(0,531)
        self.files['data/ai_m7_live.json']['positions'][0]['mark']=150
        with self.assertRaisesRegex(RuntimeError,'unverified prior suspension valuation'):
            self.advance(1)


if __name__=='__main__':
    unittest.main()
