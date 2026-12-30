"""Offline checks for the close-to-next-open VC-P2 report."""
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import vcp2_performance as report


PICK = dict(rank=1, ticker='1234', name='甲', score=91)
DAYS = ['2026-12-' + s for s in ('08', '09', '10', '11', '14', '15')]


def close(days):
    last = days[-1]
    stock = dict(name='甲', raw_close=100, returns_by_period={str(n): [1]*n for n in (5, 10, 20)},
                 strength=dict(eligible=True, score=91, vc_p2=dict(eligible=True)))
    trend = dict(as_of_date=last, price_mode='completed_close', updated_at=last+'T16:10+08:00',
                 dates_by_period={'20': days}, margin_stocks={'1234': stock},
                 margin_strength_model=dict(as_of_date=last, ready=True, model='VC-P2', universe=1))
    status = dict(ok=True, price_mode='completed_close', as_of_date=last, expected_as_of_date=last)
    return trend, status


class Returns(unittest.TestCase):
    def test_buy_day_counts_as_one_and_only_exchange_sessions_count(self):
        days = ['2026-12-' + s for s in ('22', '23', '24', '28', '29', '30')]
        quotes = {d: {'1234': dict(open=100, price=p, change=0)}
                  for d, p in zip(days[1:], (102, 105, 110, 112, 100))}
        first, second, *_, last = report.calculate(days, [[PICK]] * 6, quotes.__getitem__)
        self.assertEqual(first['entry'], '2026-12-23')
        self.assertEqual(first['exits'], {'3': '2026-12-28', '5': '2026-12-30'})
        results = first['picks'][0]['results']
        # Both broker fees and the sell tax. No holding-period financing cost.
        self.assertAlmostEqual(results['3']['net'], (110 - 0.04389 - 0.33) / 100.0399 - 1)
        self.assertAlmostEqual(results['5']['net'], (100 - 0.0399 - 0.30) / 100.0399 - 1)
        self.assertIsNone(second['picks'][0]['results']['5'])
        self.assertIsNone(last['entry'])
        self.assertIsNone(last['picks'][0]['open'])

    def test_no_substitution_for_missing_open_or_exit(self):
        quotes = {d: {'1234': dict(open=100, price=101)} for d in DAYS}
        quotes[DAYS[2]]['1234']['open'] = 0
        quotes[DAYS[3]] = {}
        first, second, *_ = report.calculate(DAYS, [[PICK]] * 6, quotes.__getitem__)
        self.assertIsNone(first['picks'][0]['results']['3'])
        self.assertEqual(first['picks'][0]['results']['5']['price'], 101)
        self.assertIsNone(second['picks'][0]['open'])
        self.assertIsNone(second['picks'][0]['results']['3'])

    def test_tick_rounding_and_unknown_reference(self):
        # Reference 101.5 gives 111.65 rounded down to 111.5, 91.35 rounded up to 91.4.
        self.assertTrue(report.limit_flag(dict(open=111.5, price=102, change=.5), True))
        self.assertFalse(report.limit_flag(dict(open=111, price=102, change=.5), True))
        self.assertTrue(report.limit_flag(dict(price=91.4, change=-10.1), False))
        self.assertFalse(report.limit_flag(dict(price=91.5, change=-10), False))
        self.assertIsNone(report.limit_flag(dict(open=111, price=102), True))


class Publication(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name) / 'data'
        self.history = self.data / 'history'
        self.quotes = self.history / 'stock-trend-market'
        self.quotes.mkdir(parents=True)
        self.output = self.data / 'vcp2_performance.json'
        overrides = patch.multiple(report, DATA=self.data, SEED=self.data / 'seed.json')
        overrides.start()
        self.addCleanup(overrides.stop)
        self.save(report.SEED, [dict(as_of_date=d, top5=[PICK]) for d in DAYS])
        self.calendar = dict(source='TWSE FMTQIK date-verified closing price index',
                             rows={day: 35000 for day in DAYS})
        self.save(self.history / 'official-taiex-close.json', self.calendar)
        for d in DAYS:
            self.save(self.quotes / (d+'.json'), dict(
                date=d, source='date-verified official TWSE + TPEx close', quote_schema=2,
                stocks={'1234': dict(open=100, price=102, change=0)}))

    def save(self, path, value):
        path.write_text(json.dumps(value), encoding='utf-8')

    def run_close(self, count, **changes):
        trend, status = close(DAYS[:count])
        self.save(self.data / 'stock_trend.json', trend)
        self.save(self.data / 'stock_trend_status.json', {**status, **changes})
        report.publish()
        return report.read(self.output)

    def test_maturities_are_incremental_and_reruns_idempotent(self):
        for count in range(1, 7):
            data = self.run_close(count)
            self.assertEqual(len(data['batches']), count)
            for horizon in (3, 5):
                complete = [b for b in data['batches'] if b['picks'][0]['results'][str(horizon)]]
                self.assertEqual(len(complete), max(0, count - horizon))
            self.assertEqual(data, self.run_close(count))

    def test_stale_preview_and_missing_calendar_preserve_previous(self):
        previous = self.run_close(4)
        self.assertEqual(previous, self.run_close(3))
        self.assertEqual(previous, self.run_close(6, ok=False))
        self.assertEqual(previous, self.run_close(6, price_mode='intraday_preview'))
        del self.calendar['rows'][DAYS[4]]
        self.save(self.history / 'official-taiex-close.json', self.calendar)
        with self.assertRaises(ValueError):
            self.run_close(6)
        self.assertEqual(previous, report.read(self.output))

    def test_misdated_quotes_are_never_published(self):
        previous = self.run_close(3)
        self.save(self.quotes / (DAYS[3]+'.json'), report.read(self.quotes / (DAYS[2]+'.json')))
        with self.assertRaises(ValueError):
            self.run_close(4)
        self.assertEqual(previous, report.read(self.output))

    def test_only_last_preopen_revision_can_set_entry_list(self):
        trend, status = close(DAYS[:1])
        with patch.object(report.subprocess, 'check_output',
                          side_effect=['abc\n', json.dumps(trend), json.dumps(status)]) as git:
            self.assertEqual(report.preopen(*DAYS[:2]), [PICK])
        cmds = [c.args[0] for c in git.call_args_list]
        self.assertIn('--before=2026-12-09T08:59:59+08:00', cmds[0])
        self.assertIn('--first-parent', cmds[0])
        self.assertEqual([c[-1] for c in cmds[1:]], ['abc:data/stock_trend.json',
                                                    'abc:data/stock_trend_status.json'])

    def test_entered_list_frozen_pending_list_rechecked_and_gaps_distinct(self):
        changed = dict(PICK, ticker='4321')
        previous = [dict(signal=DAYS[0], entry=DAYS[1], picks=[PICK]),
                    dict(signal=DAYS[1], entry=None, picks=[PICK])]
        lookup = Mock(side_effect=[[changed], None])
        picks = list(report.rankings(DAYS[:4], [], previous, [], lookup))
        self.assertEqual(picks, [[PICK], [changed], None, []])
        self.assertEqual([c.args for c in lookup.call_args_list],
                         [(DAYS[1], DAYS[2]), (DAYS[2], DAYS[3])])


if __name__ == '__main__':
    unittest.main()
