"""Offline checks for the dedicated rebound sleeve and the personal ETF ledger."""
import unittest
from copy import deepcopy
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch
import stock_trend_history as history


DAY = '2026-12-17'


def source():
    fields = ['證券代號', '證券名稱', '成交股數', '成交金額', '開盤價', '最高價', '最低價',
              '收盤價', '漲跌(+/-)', '漲跌價差']
    bar = ['76,179,055', '937,189,325', '12.15', '12.43', '12.12', '12.35', '+', '0.68']
    return {'date': '20261217', 'tables': [{'fields': fields, 'data': [
        ['00992A', '主動群益科技創新', *bar], ['00981A', '其他', *bar], ['2330', '台積電', *bar]]}]}


class ReboundQuoteTests(unittest.TestCase):
    def test_verified_twse_only(self):
        quotes = history.dated_quote_table(source(), DAY, 'twse')
        self.assertEqual(set(quotes), {'00992A', '2330'})
        q = quotes['00992A']
        self.assertEqual([q[k] for k in ('open', 'high', 'low', 'price', 'change', 'volume')],
                         [12.15, 12.43, 12.12, 12.35, .68, 76179055])
        with self.assertRaises(RuntimeError):
            history.dated_quote_table(source(), '2026-12-16', 'twse')

    def test_personal_etfs_are_date_verified_but_never_ranked(self):
        data = source()
        rows = data['tables'][0]['data']
        for code in ('00980A', '00947', '006208', '12345A', '99999', '00BAD'):
            rows.append([code, '測試', *rows[0][2:]])
        quotes = {}
        with self.assertRaises(RuntimeError):
            history.dated_quote_table(data, '2026-12-16', 'twse', personal_etfs=quotes)
        self.assertFalse(quotes)
        regular = history.dated_quote_table(data, DAY, 'twse', personal_etfs=quotes)
        self.assertEqual(regular, history.dated_quote_table(data, DAY, 'twse'))
        self.assertEqual(set(regular), {'2330', '00992A'})
        self.assertEqual(set(quotes), {'00980A', '00981A', '00947', '006208'})
        self.assertEqual(quotes['00980A']['price'], 12.35)

    def test_personal_feed_upgrades_stock_only_cache_without_changing_stock_coverage(self):
        def fetch(day, market, **options):
            return history.dated_quote_table(source(), day, market, **options) if market == 'twse' else {}

        with TemporaryDirectory() as tmp, patch.object(history, 'ROOT', Path(tmp)), \
             patch.object(history, 'complete_snapshot', return_value=True), \
             patch.object(history, 'fetch_official_market', side_effect=fetch) as network:
            old = history.ensure_close_history(dates=[DAY], force_refresh=True)[0]
            self.assertNotIn('personal_etfs', old)
            new = history.ensure_close_history(dates=[DAY], include_personal_etfs=True)[0]
            self.assertEqual(new['stocks'], old['stocks'])
            self.assertEqual(new['rebound_etfs'], old['rebound_etfs'])
            self.assertEqual(set(new['personal_etfs']), {'00981A'})
            network.reset_mock()
            self.assertEqual(history.ensure_close_history(dates=[DAY], include_personal_etfs=True)[0], new)
            network.assert_not_called()

    def test_new_and_cached_snapshots_preserve_original_universe(self):
        quotes = history.dated_quote_table(source(), DAY, 'twse')
        with TemporaryDirectory() as tmp, patch.object(history, 'ROOT', Path(tmp)), \
             patch.object(history, 'complete_snapshot', return_value=True), \
             patch.object(history, 'fetch_official_market', side_effect=lambda d,m: quotes if m == 'twse' else {}):
            actual = history.ensure_close_history(dates=[DAY],force_refresh=True)[0]
            self.assertEqual(set(actual['stocks']), {'2330'})
            self.assertEqual(actual['rebound_etfs']['00992A']['price'], 12.35)
            cached = deepcopy(actual)
            del cached['rebound_etfs']
            history.ensure_rebound_quote(DAY, cached)
            self.assertEqual(cached, actual)
            with patch.object(history, 'fetch_official_market', side_effect=AssertionError) as network:
                history.ensure_rebound_quote(DAY, cached)
                network.assert_not_called()


if __name__ == '__main__':
    unittest.main()
