"""Offline contract tests for the public 13:20 archive mirror."""
import json
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

if __package__:
    from . import sync_top5_1320 as mirror
else:
    import sync_top5_1320 as mirror

TODAY, OLD = '2026-12-21', '2026-12-18'
CASH, MARGIN = 'cash_top5_1320.json', 'vcp2_top5_1320.json'


def snapshot(path, day=TODAY, status='ok'):
    row = dict(rank=1, ticker='2330', name='台積電', score=99.5, price=150, close=150,
               limit_up=False, limit_up_price=155, quote_time=f'{day}T13:19:35+08:00')
    return dict(as_of_date=day, model='F-H2.5' if path.endswith(CASH) else 'VC-P2',
                updated_at=f'{day}T13:19:54+08:00' if status == 'ok' else None,
                price_mode='intraday_preview', status=status, next_trading_day=None,
                covered=95 if status == 'ok' else None, universe=100 if status == 'ok' else None,
                top5=[row] if status == 'ok' else [])


class MirrorTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(dir=Path(__file__).resolve().parents[1])
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)
        self.pause = Mock()

    def run_sync(self, loader, day=None, hour='13:30'):
        now = datetime.fromisoformat(f'{TODAY}T{hour}:00+08:00')
        with patch('builtins.print'):
            return mirror.sync(day, data=self.data, clock=lambda: now, pause=self.pause, loader=loader)

    def read(self, filename, day=None):
        directory = self.data / 'history/top5-1320' / day if day else self.data
        return mirror.read(directory / filename)

    @patch.object(mirror, 'urlopen')
    def test_only_public_json_from_expected_url(self, request):
        response = request.return_value.__enter__.return_value
        response.url = 'https://m7-personal.morris860910.workers.dev/api/' + CASH
        response.headers.get_content_type.return_value = 'application/json'
        response.read.return_value = json.dumps(snapshot(CASH)).encode()
        self.assertEqual(mirror.fetch(CASH), snapshot(CASH))
        self.assertEqual(request.call_args.args[0].full_url, response.url)
        self.assertTrue(request.call_args.args[0].get_header('User-agent').startswith('tw-market-monitor/'))
        response.url += '?redirect'
        with self.assertRaises(ValueError):
            mirror.fetch(CASH)
        response.url = mirror.API + CASH
        response.headers.get_content_type.return_value = 'text/html'
        with self.assertRaises(ValueError):
            mirror.fetch(CASH)

    def test_partial_failure_retry_and_poll_limit(self):
        def partial(path):
            if path == CASH:
                raise TimeoutError()
            return snapshot(path)
        self.assertEqual(self.run_sync(partial), 0)
        self.assertIsNone(self.read(CASH))
        self.assertEqual(self.read(MARGIN), snapshot(MARGIN))
        self.pause.assert_not_called()
        self.assertEqual(self.run_sync(lambda p: snapshot(p, None, 'pending'), hour='13:20'), 0)
        self.assertEqual(self.pause.call_count, 12)
        self.assertIsNone(self.read(CASH))
        self.assertEqual(self.read(MARGIN), snapshot(MARGIN))

    def test_old_latest_retried_only_for_missing_model(self):
        calls = []
        def loader(path):
            calls.append(path)
            return snapshot(path, OLD if calls == [CASH] else TODAY)
        self.assertEqual(self.run_sync(loader, hour='13:20'), 0)
        self.pause.assert_called_once_with(5)
        self.assertEqual(calls, [CASH, MARGIN, CASH])
        for path in (CASH, MARGIN):
            self.assertEqual(self.read(path), snapshot(path))
            self.assertEqual(self.read(path, TODAY), snapshot(path))

    def test_upgrade_unavailable_keep_first_ok_and_backfill(self):
        self.run_sync(lambda p: snapshot(p, status='unavailable'))
        self.assertEqual(self.read(CASH, TODAY)['status'], 'unavailable')
        self.run_sync(snapshot)
        self.run_sync(lambda p: dict(snapshot(p), top5=[]))
        self.run_sync(lambda p: snapshot(p, status='unavailable'))
        loader = Mock(side_effect=lambda p: snapshot(p, OLD))
        self.run_sync(loader, OLD, hour='13:20')
        self.pause.assert_not_called()
        for path in (CASH, MARGIN):
            loader.assert_any_call(f'history/top5-1320/{OLD}/{path}')
            self.assertEqual(self.read(path), snapshot(path))
            self.assertEqual(self.read(path, TODAY), snapshot(path))
            self.assertEqual(self.read(path, OLD), snapshot(path, OLD))

    def test_empty_candidates_and_unknown_price_limit(self):
        def loader(path):
            snap = snapshot(path)
            if path == CASH:
                snap['top5'] = []
            else:
                snap['top5'][0].update(limit_up=None, limit_up_price=None)
            return snap
        self.assertEqual(self.run_sync(loader), 0)
        self.assertEqual(self.read(CASH, TODAY)['top5'], [])
        self.assertIsNone(self.read(MARGIN)['top5'][0]['limit_up'])

    def test_reject_private_fields_invalid_data_and_wrong_session(self):
        for fields in (dict(owner='private'), dict(model='wrong'), dict(covered=94),
                       dict(as_of_date='../../tmp'), dict(as_of_date='2026-12-22'),
                       dict(updated_at=f'{TODAY}T13:22:00+08:00')):
            with self.subTest(fields=fields):
                self.assertEqual(self.run_sync(lambda p: {**snapshot(p), **fields}), 1)
        for change in (dict(orders=[]), dict(score=float('nan')), dict(rank=2),
                       dict(limit_up=True), dict(close=1), dict(ticker='0050'),
                       dict(quote_time=f'{TODAY}T13:20:10+08:00')):
            def bad(path):
                snap = snapshot(path)
                snap['top5'][0].update(change)
                return snap
            with self.subTest(change=change):
                self.assertEqual(self.run_sync(bad), 1)
        self.assertEqual(self.run_sync(snapshot, OLD), 1)
        with self.assertRaises(ValueError):
            self.run_sync(snapshot, '../bad')
        self.assertFalse(list(self.data.iterdir()))


if __name__ == '__main__':
    unittest.main()
