"""Offline tests for the isolated 13:20 history export. Run with PYTHONPATH=scripts."""
import json
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import export_rank_base as base


def sample(previous='2026-12-17'):
    dates, day = [], date.fromisoformat(previous)
    while len(dates) < 29:
        if day.weekday() < 5 and day.isoformat() not in ('2026-12-25', '2027-01-01'):
            dates.insert(0, day.isoformat())
        day -= timedelta(days=1)
    rows = []
    for i, d in enumerate(dates):
        quotes = {k: dict(price=100+i, volume=10000+i, high=105+i, low=95+i, market=market)
                  for k, market in [('2330', 'twse'), ('3008', 'twse'), ('5483', 'tpex')]}
        rows.append({'date': d, 'source': 'date-verified official TWSE + TPEx close',
                     'quote_schema': 2, 'stocks': quotes})
    return rows, {d: 20000+i for i, d in enumerate(dates)}


POOL = {'years': {
    '2026': {'date': '2025-12-31', 'market_caps': {'3008': 1}},
    '2027': {'date': '2026-12-31', 'market_caps': {'5483': 1}},
}}


class RankBaseTests(unittest.TestCase):
    def test_matching_sessions_only(self):
        rows, index = sample()
        with TemporaryDirectory() as tmp, patch.object(base, 'ROOT', Path(tmp)), \
                patch.object(base, 'verified_index_values', return_value=index), \
                patch.object(base, 'complete_snapshot', side_effect=lambda row, d: row['date'] == d):
            path = Path(tmp) / 'data/history/stock-trend-market'
            path.mkdir(parents=True)
            for row in rows:
                (path / (row['date'] + '.json')).write_text(json.dumps(row))
            # A historical replay must not touch the target day's data.
            (path / '2026-12-18.json').write_text('invalid')
            index['2026-12-18'] = 1
            result, benchmark = base.history('2026-12-17')
            self.assertEqual(result, rows)
            self.assertNotIn('2026-12-18', benchmark)
            (path / '2026-12-10.json').unlink()
            with self.assertRaises(ValueError):
                base.history('2026-12-17')

    def test_shape_shares_and_membership(self):
        rows, index = sample()
        with patch.object(base, 'history', return_value=(rows, index)), \
                patch.object(base, 'heat_ids', return_value={'2330', '0050', '00992A'}), \
                patch.object(base, 'read_pool', return_value=POOL):
            data = base.build('2026-12-17', '2026-12-18')
        self.assertEqual(data['index'], list(index.values())[-20:])
        self.assertEqual(set(data['stocks']), {'2330', '3008'})
        stock = data['stocks']['2330']
        self.assertEqual(stock['prices'], list(range(109, 129)))
        self.assertEqual(stock['volumes'], list(range(10010, 10029)))
        self.assertEqual(stock['highs'], [132, 133])
        self.assertEqual(stock['lows'], [122, 123])
        self.assertEqual(stock['market'], 'tse')
        self.assertTrue(stock['cash'] and stock['margin'])
        self.assertEqual(stock['top10'], 9)
        self.assertFalse(data['stocks']['3008']['cash'])
        self.assertTrue(data['stocks']['3008']['margin'])

    def test_new_heatmap_members_enter_next_session_without_duplicating_d500(self):
        with patch.object(base, 'history', return_value=sample('2026-12-22')), \
                patch.object(base, 'heat_ids', return_value={'2330'}), \
                patch.object(base, 'read_pool', return_value=POOL):
            opened = base.build('2026-12-22', '2026-12-23')
        with patch.object(base, 'history', return_value=sample('2026-12-23')), \
                patch.object(base, 'heat_ids', return_value={'2330', '3008', '5483'}), \
                patch.object(base, 'read_pool', return_value=POOL):
            tomorrow = base.build('2026-12-23', '2026-12-24')
        self.assertFalse(opened['stocks']['3008']['cash'])
        self.assertNotIn('5483', opened['stocks'])
        self.assertEqual(set(tomorrow['stocks']), {'2330', '3008', '5483'})
        self.assertTrue(all(v['cash'] and v['margin'] for v in tomorrow['stocks'].values()))

    def test_each_prior_rank_uses_that_days_margin_membership(self):
        rows, index = sample('2027-01-06')
        with patch.object(base, 'read_pool', return_value=POOL):
            pool, counts = base.prior_ranks(rows, index, {'2330'}, '2027-01-07')
        self.assertEqual(pool, {'2330', '5483'})
        # The new annual pool first applies on Dec 31. Jan 1 is closed.
        self.assertEqual(counts['5483'], 4)
        self.assertEqual(counts['2330'], 9)

    def test_year_end_preview_uses_prior_close_live_and_on_replay(self):
        rows, index = sample('2026-12-30')
        live = {'years': {'2026': POOL['years']['2026']}}
        for cfg in (live, POOL):
            with self.subTest(years=list(cfg['years'])), patch.object(base, 'read_pool', return_value=cfg):
                pool, counts = base.prior_ranks(rows, index, {'2330'}, '2026-12-31')
                self.assertEqual(pool, {'2330', '3008'})
                self.assertEqual(counts, {'2330': 9, '3008': 9})

    def test_first_session_needs_new_year_pool_and_year_end_close(self):
        rows, index = sample('2026-12-31')
        with patch.object(base, 'read_pool', return_value=POOL):
            pool, counts = base.prior_ranks(rows, index, {'2330'}, '2027-01-04')
        self.assertEqual(pool, {'2330', '5483'})
        self.assertEqual(counts, {'2330': 9, '3008': 8, '5483': 1})
        old = {'years': {'2026': POOL['years']['2026']}}
        for previous in ('2026-12-30', '2026-12-31'):
            with self.subTest(previous=previous), patch.object(base, 'read_pool', return_value=old), \
                    patch('builtins.print'):
                rows, index = sample(previous)
                pool, counts = base.prior_ranks(rows, index, {'2330'}, '2027-01-04')
                self.assertFalse(pool)
                self.assertFalse(counts)

    def test_reject_cap_table_dated_after_verified_close(self):
        # 2027 ends trading on Dec 30. A Dec 31 cap table is still future data.
        rows, index = sample('2027-12-30')
        cfg = {'years': {**POOL['years'], '2028': {'date': '2027-12-31', 'market_caps': {'3008': 1}}}}
        with patch.object(base, 'read_pool', return_value=cfg), patch('builtins.print') as log:
            pool, counts = base.prior_ranks(rows, index, {'2330'}, '2028-01-03')
        self.assertFalse(pool)
        self.assertFalse(counts)
        log.assert_called_once_with('RANK_MARGIN_UNAVAILABLE', 'D500 market caps not known at prior close')

    def test_no_pool_never_means_margin_equals_cash(self):
        with patch.object(base, 'history', return_value=sample()), \
                patch.object(base, 'heat_ids', return_value={'5483'}), \
                patch.object(base, 'read_pool', side_effect=RuntimeError('missing')), patch('builtins.print'):
            stock = base.build('2026-12-17', '2026-12-18')['stocks']['5483']
        self.assertTrue(stock['cash'])
        self.assertFalse(stock['margin'])
        self.assertIsNone(stock['top10'])
        self.assertEqual(stock['market'], 'otc')

    def test_missing_values_do_not_copy_future_prices_or_zero_fill(self):
        rows, _ = sample()
        rows[-1]['stocks']['2330'] = {}
        candle = {'bars': [{'time': '2026-12-18', 'high': 1, 'low': 1, 'volume': 1}]}
        with patch.object(base, 'load_json', return_value=candle):
            stock = base.stock_history('2330', rows[-20:], {})
        for key in ('prices', 'volumes', 'highs', 'lows'):
            self.assertIsNone(stock[key][-1])


if __name__ == '__main__':
    unittest.main()
