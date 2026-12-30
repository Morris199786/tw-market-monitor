"""Exercise the private memo queue, published shards and AI dry run offline."""
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import research_ai_batch as batch
import sync_line_research as sync


PRIVATE_TEXT = '雍智科技訪談原文，僅供解析前的私有佇列使用。' * 12
ARTICLE = {'title': '雍智科技訪談', 'summary': ['測試摘要'],
           'blocks': [{'type': 'paragraph', 'text': '測試內容'}]}


def row(day, *, memo=False, other=False):
    cells = dict(date=day, type='call memo', source='富邦投顧' if memo else '元大投顧',
                 company='心誠鎂' if other else '雍智科技',
                 ticker='6934.TW' if other else '6683.TWO',
                 source_row='line-memo-' + 'ab' * 32 if memo else '',
                 full_text=PRIVATE_TEXT if memo else '試算表的原始訪談紀錄。' * 20)
    return [cells.get(k, '') for k in sync.COLUMNS]


class MemoPipelineTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.data = root / 'data'
        self.sheet = root / 'sheet.json'
        self.memos = root / 'memos.json'
        self.pending = root / 'pending.json'
        self.cache = self.data / 'research_ai_cache.json'
        self.enterContext(patch.dict(os.environ, {
            'LINE_SYNC_TODAY': '2026-12-30', 'LINE_SYNC_DRY_RUN': '0',
            'LINE_SYNC_FIXTURE': str(self.sheet), 'LINE_MEMO_FIXTURE': str(self.memos),
            'LINE_MEMO_PENDING': str(self.pending), 'RUNNER_TEMP': str(root),
        }, clear=True))
        self.enterContext(patch.multiple(
            sync, ROOT=root, BROKER_FILE=self.data / 'reports.json',
            OUTPUT=self.data / 'legacy.json', PUBLIC_OUTPUT=self.data / 'public.json',
            AUDIT_OUTPUT=self.data / 'research_dedup_audit.json'))
        self.enterContext(patch.multiple(
            batch, ROOT=root, CACHE=self.cache, AUDIT=self.data / 'research_ai_batch_history.json'))
        for module, method in ((sync, 'fetch_sheet'), (batch, 'parse'), (batch, 'checkpoint')):
            self.enterContext(patch.object(module, method, side_effect=AssertionError(method)))

    def publish(self, excel, memos):
        self.sheet.write_text(json.dumps([list(sync.COLUMNS), excel]), encoding='utf-8')
        if memos is None:
            os.environ.pop('LINE_MEMO_FIXTURE', None)
            os.environ.pop('LINE_MEMO_PENDING', None)
        else:
            self.memos.write_text(json.dumps(memos), encoding='utf-8')
        with redirect_stdout(io.StringIO()):
            sync.main()
        manifest = sync.load_json(self.data / 'research_manifest.json')
        return [item for s in manifest['shards']
                for item in sync.load_json(self.data / 'research_shards' / s['file'])['items']]

    def candidates(self):
        output = io.StringIO()
        with patch('sys.argv', ['batch', '--dry-run']), redirect_stdout(output):
            batch.main()
        self.assertNotIn(PRIVATE_TEXT[:20], output.getvalue())
        return [item['id'] for item in json.loads(output.getvalue().split('DRY_RUN_NO_API ')[1])]

    def save_success(self, rid):
        sync.write_json_atomic(self.cache, {rid: {'status': 'success', 'result': ARTICLE}})

    def test_same_day_excel_wins_without_changing_its_id(self):
        excel = row('2026-12-28')
        original, = self.publish(excel, [])
        published, = self.publish(excel, [row('2026-12-28', memo=True)])
        self.assertEqual(published['id'], original['id'])
        self.assertEqual(published['source'], '元大投顧')
        self.assertEqual(published['full_text'], excel[20])
        self.assertEqual(self.candidates(), [original['id']])

    def test_reuse_success_two_days_earlier(self):
        excel = row('2026-12-26')
        original, = self.publish(excel, [])
        self.save_success(original['id'])
        published, = self.publish(excel, [row('2026-12-28', memo=True)])
        self.assertEqual(published['id'], original['id'])
        self.assertEqual(published['date'], '2026-12-26')
        self.assertEqual(published['ai_research'], ARTICLE)
        self.assertEqual(published['full_text'], excel[20])
        self.assertEqual(self.candidates(), [])

    def test_only_private_candidates_until_success_then_keep_without_feed(self):
        excel = row('2026-12-29', other=True)
        memo = row('2026-12-28', memo=True)
        other, = self.publish(excel, [memo])
        queued, = sync.load_json(self.pending)['items']
        rid = queued['id']
        self.assertEqual(queued['full_text'], PRIVATE_TEXT)
        self.assertCountEqual(self.candidates(), [other['id'], rid])
        self.assertEqual([r['id'] for r in sync.load_json(self.data / 'research_meta.json')],
                         [other['id']])
        for path in self.data.rglob('*.json'):
            self.assertNotIn(PRIVATE_TEXT[:20], str(sync.load_json(path)), str(path))

        self.save_success(rid)
        for state, rows in [('present', [memo]), ('empty', []), ('unavailable', None)]:
            with self.subTest(feed=state):
                published = self.publish(excel, rows)
                self.assertCountEqual([r['id'] for r in published], [other['id'], rid])
                result = next(r for r in published if r['id'] == rid)
                self.assertEqual(result['ai_research'], ARTICLE)
                self.assertEqual(result['full_text'], PRIVATE_TEXT)
                self.assertEqual(self.candidates(), [other['id']])

    def test_failed_memo_is_neither_published_nor_automatically_retried(self):
        excel = row('2026-12-29', other=True)
        memos = [row('2026-12-28', memo=True)]
        other, = self.publish(excel, memos)
        queued, = sync.load_json(self.pending)['items']
        sync.write_json_atomic(self.cache, {queued['id']: {'status': 'failed'}})
        published, = self.publish(excel, memos)
        self.assertEqual(published['id'], other['id'])
        self.assertEqual(self.candidates(), [other['id']])


if __name__ == '__main__':
    unittest.main()
