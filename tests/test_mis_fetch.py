import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import shared_mis


def quote(channel, day='20261223'):
    ex, code = channel.removesuffix('.tw').split('_')
    return {'ex': ex, 'c': code, 'd': day, 'y': '210', 'z': '214', 'v': '125'}


class MisFetchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for mock in (patch.dict(os.environ, MIS_RUN_CACHE=str(Path(tmp.name) / 'mis.json')),
                     patch('shared_mis.time.sleep')):
            mock.start()
            self.addCleanup(mock.stop)
        self.now = self.mock('now_tpe')
        self.now.return_value = datetime(2026, 12, 23, 9, 30)
        self.get = self.mock('get_json')
        self.master = {'6214': {'market': 'twse'}, '6865': {'market': 'tpex'}}

    def mock(self, name):
        p = patch.object(shared_mis, name)
        self.addCleanup(p.stop)
        return p.start()

    def requests(self):
        return [call.kwargs['params']['ex_ch'].split('|') for call in self.get.call_args_list]

    def test_partial_response_retries_only_missing_channels(self):
        good = quote('tse_6214.tw')
        other = quote('otc_6865.tw')
        self.get.side_effect = [{'msgArray': [good]}, {'msgArray': [other]}]
        self.assertCountEqual(shared_mis.fetch_rows(self.master, self.master), [good, other])
        first, *retries = self.requests()
        self.assertCountEqual(first, ['tse_6214.tw', 'otc_6865.tw'])
        self.assertTrue(retries)
        self.assertTrue(all(batch == ['otc_6865.tw'] for batch in retries))

    def test_stale_and_wrong_exchange_rows_do_not_fill_request(self):
        valid = quote('tse_6214.tw')
        self.get.side_effect = [
            {'msgArray': [quote('tse_6214.tw', '20261222'), quote('otc_6214.tw')]},
            {'msgArray': [valid]},
        ]
        self.assertEqual(shared_mis.fetch_rows(['6214'], self.master), [valid])

    def test_recovery_after_empty_or_timeout(self):
        for code, channel, failure in [('6214', 'tse_6214.tw', {'msgArray': []}),
                                       ('6865', 'otc_6865.tw', TimeoutError())]:
            with self.subTest(channel=channel):
                valid = quote(channel)
                self.get.side_effect = [failure, {'msgArray': [valid]}]
                self.assertEqual(shared_mis.fetch_rows([code], self.master), [valid])

    def test_same_run_reuses_index_and_stock_but_never_yesterdays_row(self):
        rows = [quote(c) for c in ['tse_6214.tw', 'tse_t00.tw', 'otc_o00.tw']]
        self.get.return_value = {'msgArray': rows}
        self.assertCountEqual(shared_mis.fetch_rows(['6214'], self.master, True), rows)
        self.get.reset_mock()
        self.assertEqual(shared_mis.fetch_rows(['6214'], self.master), rows[:1])
        self.assertCountEqual(shared_mis.fetch_rows([], {}, True), rows[1:])
        self.get.assert_not_called()
        self.now.return_value = datetime(2026, 12, 24, 9, 30)
        today = quote('tse_6214.tw', '20261224')
        self.get.return_value = {'msgArray': [today]}
        self.assertEqual(shared_mis.fetch_rows(['6214'], self.master), [today])

    def test_batches_limit_channels_including_indices(self):
        master = {str(i): {'market': 'twse'} for i in range(2000, 2101)}
        self.get.side_effect = lambda url, params, **kw: {
            'msgArray': [quote(ch) for ch in params['ex_ch'].split('|')]}
        rows = shared_mis.fetch_rows(master, master, include_indices=True)
        self.assertEqual(len(rows), len(master) + 2)
        self.assertLessEqual(max(map(len, self.requests())), 50)

    def test_uncovered_stocks_first_and_independent_index_retry(self):
        missing = {'tse_' + str(i) + '.tw' for i in range(2000, 2100)}
        missing.update(shared_mis.INDICES)
        covered = {str(i) for i in range(2000, 2050)}
        retry = list(shared_mis.batches(missing, covered, 1))
        self.assertCountEqual(retry[0], shared_mis.INDICES)
        ordered = [ch for batch in retry[1:] for ch in batch]
        self.assertTrue(all(ch[4:-3] not in covered for ch in ordered[:50]))
        self.assertCountEqual(retry[0]+ordered, missing)


if __name__ == '__main__':
    unittest.main()
