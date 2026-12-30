import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import update_market_breadth as mb


DAY = '2026-12-30'


def quotes():
    return [dict(Date='1151230', SecuritiesCompanyCode=str(code), Close='30.5',
                 Change='-0.5 ', TradingShares='1,200', NextReferencePrice='29.5')
            for code in range(2000, 2600)]


class MarketBreadthTest(unittest.TestCase):
    def test_timeout_uses_official_snapshot(self):
        rows = quotes()
        rows[1]['Change'] = '---'
        rows[2]['Change'] = '0'
        with patch.object(mb, 'request', side_effect=[TimeoutError(), rows]) as fetch:
            result = mb.fetch_tpex_quotes(DAY, None, True)
        self.assertEqual(fetch.call_args.args, (mb.TPEX_OPEN, None))
        self.assertEqual(result['source'], mb.TPEX_OPEN)
        stocks = result['stocks']
        self.assertEqual(stocks['2000'], dict(close=30.5, change=-0.5, volume=1200, next_ref=29.5))
        self.assertIsNone(stocks['2001']['change'])
        self.assertEqual(stocks['2002']['change'], 0)

    def test_wrong_date_or_partial_feed_is_rejected(self):
        rows = quotes()
        previous = mb.parse_tpex_open(rows, DAY)
        with self.assertRaises(ValueError):
            mb.validate_tpex(mb.parse_tpex_open(rows[:520], DAY), previous)
        rows[-1]['Date'] = '1151229'
        with patch.object(mb, 'request', side_effect=[TimeoutError(), rows, TimeoutError()]):
            with self.assertRaisesRegex(RuntimeError, 'date mismatch'):
                mb.fetch_tpex_quotes(DAY, previous, True)

    def test_historical_sessions_never_use_latest_feed(self):
        with patch.object(mb, 'request', side_effect=TimeoutError()) as fetch:
            with self.assertRaises(RuntimeError):
                mb.fetch_tpex_quotes('2026-12-29', None, False)
        self.assertTrue(all(call.args[0] == mb.TPEX_DAILY for call in fetch.call_args_list))

    def test_failed_download_or_missing_session_cannot_replace_good_file(self):
        with TemporaryDirectory() as directory:
            target = Path(directory) / 'market_breadth.json'
            prior = dict(date='2026-12-29', complete=True, ad=22, net=12, pct20=51, pct60=43)
            series = {m: [prior] for m in ('all', 'twse', 'tpex')}
            mb.save(target, dict(series=series))
            original = target.read_bytes()
            out = dict(year=2024, as_of_date=DAY, series=series, missing_dates={'tpex': [DAY]})
            with self.assertRaisesRegex(SystemExit, 'Missing quotes'):
                mb.publish(target, out, DAY)
            self.assertEqual(original, target.read_bytes())
            out['missing_dates']['tpex'] = []
            mb.save(target.with_name('market_monitor.json'), dict(raw=[dict(date=DAY, index=39075.91)]))
            out['as_of_date'] = prior['date']
            with self.assertRaisesRegex(SystemExit, DAY):
                mb.publish(target, out, DAY)
            out['as_of_date'] = DAY
            for market in series:
                series[market].append(dict(prior, date=DAY, net=0))
            series['tpex'][-1]['pct60'] = None
            with self.assertRaisesRegex(SystemExit, 'tpex'):
                mb.publish(target, out, DAY)
            self.assertEqual(original, target.read_bytes())
            series['tpex'][-1]['pct60'] = 42
            mb.publish(target, out, DAY)
            self.assertEqual(json.loads(target.read_text()), out)


if __name__ == '__main__':
    unittest.main()
