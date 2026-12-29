"""Offline regression tests for the optional personal ESB feed."""
import gzip
import json
import unittest
from unittest.mock import patch

import personal_esb as esb


DAY = '2026-12-18'


def sample(**fields):
    return dict({
        'Date': '1151218', 'Time': '163005', 'SecuritiesCompanyCode': '1234',
        'CompanyName': '測試甲', 'BuyingPrice': '31', 'SellingPrice': '34',
        'Highest': '33', 'Lowest': '30', 'LatestPrice': '32.50',
        'Average': '32', 'PreviousAveragePrice': '29', 'TransactionVolume': '2,005',
    }, **fields)


class PersonalEsbTests(unittest.TestCase):
    def test_only_latest_execution_and_only_market_wide_request(self):
        with patch.object(esb, 'urlopen') as read:
            response = read.return_value.__enter__.return_value
            response.headers = {'Content-Encoding': 'gzip'}
            response.read.return_value = gzip.compress(json.dumps([sample()]).encode())
            quotes = esb.fetch_esb_quotes(DAY)
            self.assertEqual(read.call_args.args[0].full_url, esb.ESB_URL)
        self.assertEqual(quotes, {'1234': {'session': DAY, 'close': 32.5,
                                           'name': '測試甲', 'market': 'esb'}})
        self.assertEqual(esb.parse_esb_quotes([sample(Date='20261218', Time='150000')], DAY),
                         quotes)

    def test_stale_mixed_intraday_or_duplicate_snapshots_rejected(self):
        for bad in (sample(Date='1151217'), sample(Date=''), sample(Time='145959'),
                    sample(Time='156000'), sample(Time=''), sample(), None):
            with self.subTest(row=bad), self.assertRaises(ValueError):
                esb.parse_esb_quotes([sample(), bad], DAY)
        for rows in ([], {}, None, [sample(TransactionVolume='0')]):
            with self.assertRaises(ValueError):
                esb.parse_esb_quotes(rows, DAY)

    def test_invalid_prices_or_volume_never_mark_positions(self):
        for key, values in [
            ('LatestPrice', ['--', None, '0', '-10', 'NaN', 'Infinity', True, '3,2.5', 29, 34]),
            ('TransactionVolume', ['', '0', -1, 0.5, None, '1,2']),
            ('CompanyName', [' ', None]),
        ]:
            for value in values:
                bad = sample(SecuritiesCompanyCode='7654', **{key: value})
                with self.subTest(key=key, value=value):
                    self.assertEqual(set(esb.parse_esb_quotes([sample(), bad], DAY)), {'1234'})


if __name__ == '__main__':
    unittest.main()
