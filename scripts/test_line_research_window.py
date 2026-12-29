"""Offline coverage for the bounded LINE Sheet refresh."""
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import date
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote

import research_ai_batch as batch
import sync_line_research as sync

TODAY = date(2026, 12, 30)
HEADER = list(sync.COLUMNS)


def memo(day, code='6683', **fields):
    row = dict(date=day, type='call memo', source='康和(小場座談)',
               company='公司' + code, ticker=code + '.TWO', full_text=code * 100)
    row.update(fields)
    return [row.get(k, '') for k in HEADER]


class WindowTests(unittest.TestCase):
    def test_month_ends(self):
        for end, start in [('2026-01-31', '2025-12-31'), ('2026-03-31', '2026-02-28'),
                           ('2024-03-31', '2024-02-29'), ('2026-12-30', '2026-11-30')]:
            self.assertEqual(sync.cutoff_date(date.fromisoformat(end)).isoformat(), start)

    def test_only_fetch_matching_spans_and_reject_shifted_sheet(self):
        calls = []
        def get(url, token, params):
            calls.append(unquote(url))
            if len(calls) == 1:
                return {'sheets': [{'properties': {'title': sync.SHEET_TAB,
                                                   'gridProperties': {'rowCount': 5000}}}]}
            if len(calls) == 2:
                return {'values': [['2026-12-31'], ['2026-12-30'], [],
                                   ['2026/11/30'], ['2026-11-29']]}
            self.assertEqual([area.split('!')[1] for area in params['ranges']],
                             ['A1:W1', 'A3:W3', 'A5:W5'])
            return {'valueRanges': [{'values': [part]} for part in
                                    (HEADER, memo('2026-12-30'), memo(last_day, '1234'))]}

        with patch.object(sync, 'sheets_get', get):
            last_day = '2026/11/30'
            values = sync.fetch_sheet('fake', TODAY)
            self.assertEqual(len(calls), 3)
            self.assertTrue(calls[1].endswith('!A2:A513'))
            items = sync.transform(values, [], TODAY)[0]['items']
            self.assertEqual([r['sheet_row_number'] for r in items], [3, 5])
            calls.clear()
            last_day = '2026-11-29'
            with self.assertRaisesRegex(ValueError, 'changed during read'):
                sync.fetch_sheet('fake', TODAY)

    def test_inclusive_fixture_and_original_date(self):
        row = memo('2026-12-28', story='報告日期：2026-11-01')
        values = [HEADER, row, row, memo('2026-11-29'), memo('2026-12-31'),
                  memo('2026-12-28', type='個股報告')]
        data, stats = sync.transform(values, [], TODAY)
        self.assertEqual(stats['identical_rows_removed'], 1)
        self.assertEqual(data['count'], 1)
        latest = data['items'][0]
        self.assertEqual((latest['sheet_date'], latest['date']), ('2026-12-28', '2026-11-01'))
        edited = memo('2026-12-28', story='不同的內容')
        updated = sync.transform([HEADER, edited], [], TODAY, history=[latest])[0]
        self.assertEqual(updated['count'], 1)
        self.assertNotEqual(latest['id'], updated['items'][0]['id'])
        with self.assertRaises(ValueError):
            sync.transform([HEADER, memo('2026-11-29')], [], TODAY)

    def test_identical_recording_across_boundary(self):
        def recording(day):
            return memo(day, source='業務提供會議錄音', type='個股報告')
        old = sync.transform([HEADER, recording('2026-11-29')], [], date(2026, 11, 29))[0]
        data, stats = sync.transform([HEADER, recording('2026-11-30')], [], TODAY,
                                     history=old['items'])
        self.assertEqual(stats['identical_recordings_removed'], 1)
        self.assertEqual([r['date'] for r in data['items']], ['2026-11-30'])

    def test_history_and_success_at_boundary_survive_two_publications(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data = root / 'data'
            fixture = root / 'sheet.json'
            paths = dict(ROOT=root, BROKER_FILE=data/'reports.json', OUTPUT=data/'legacy.json',
                         PUBLIC_OUTPUT=data/'public.json', AUDIT_OUTPUT=data/'audit.json')
            cache = data/'research_ai_cache.json'
            env = {'LINE_SYNC_FIXTURE': str(fixture), 'LINE_SYNC_DRY_RUN': '0',
                   'LINE_SYNC_TODAY': '2026-11-29'}
            def publish(rows):
                fixture.write_text(json.dumps([HEADER, *rows]))
                sync.main()
                blocks = sync.load_json(data/'research_manifest.json')['shards']
                return [i for b in blocks for i in
                        sync.load_json(data/'research_shards'/b['file'])['items']]

            with patch.multiple(sync, **paths), patch.dict(os.environ, env):
                old = publish([memo('2026-11-29'), memo('2026-11-15', '1234')])
                rid = old[0]['id']
                sync.write_json_atomic(cache, {rid: {'status': 'success', 'result': {'title': '保留'}}})
                os.environ['LINE_SYNC_TODAY'] = TODAY.isoformat()
                rows = [memo('2026-11-30', source='別家券商'), memo('2026-12-28', '5678')]
                first = publish(rows)
                self.assertEqual([r['date'] for r in first], ['2026-12-28', '2026-11-29', '2026-11-15'])
                self.assertEqual(first[1]['id'], rid)
                self.assertEqual(first[1]['ai_research']['title'], '保留')
                self.assertEqual(first[1]['full_text'], old[0]['full_text'])
                self.assertEqual(first, publish(rows))
                self.assertEqual(len(sync.load_json(data/'research_meta.json')), 3)
                with patch.multiple(batch, ROOT=root, CACHE=cache, AUDIT=data/'history.json'):
                    def candidates(*args):
                        out = io.StringIO()
                        with patch('sys.argv', ['batch', '--dry-run', *args]), redirect_stdout(out):
                            batch.main()
                        return [r['id'] for r in json.loads(out.getvalue().split('DRY_RUN_NO_API ')[1])]
                    self.assertEqual(candidates(), [first[0]['id']])
                    self.assertEqual(candidates('--article-id', first[2]['id'], '--limit', '1'),
                                     [first[2]['id']])


if __name__ == '__main__':
    unittest.main()
