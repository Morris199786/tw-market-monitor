import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import shared_mis
import update_heatmap as heat
import update_sector_turnover as turnover


class Recovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.data = root / 'data'
        self.data.mkdir()
        self.out = self.data / 'heatmap.json'
        self.out.write_text('{"updated_at":"2026/12/22 18:43","sectors":[]}')
        self.cache = root / 'run.json'
        self.now = datetime(2026, 12, 23, 10, 0)
        for obj in (patch.dict(os.environ, MIS_RUN_CACHE=str(self.cache)),
                    patch.object(heat, 'ROOT', root), patch('shared_mis.time.sleep'),
                    patch.object(heat, 'now_tpe', side_effect=lambda: self.now),
                    patch.object(shared_mis, 'now_tpe', side_effect=lambda: self.now)):
            obj.start()
            self.addCleanup(obj.stop)
        self.codes = [str(2000+i) for i in range(20)]
        self.master = {k: dict(market='twse', shares_issued=500) for k in self.codes}
        heat.save_json(self.data / 'master.json', {'stocks': self.master})
        heat.save_json(self.data / 'sectors.json', {'sectors': [
            dict(name='test', stocks=[dict(ticker=t, tags=['ABC']) for t in self.codes])]})

    def row(self, code, ex='tse'):
        return dict(c=code, ex=ex, z='101', y='100', v='23', t='10:00:00',
                    d=self.now.strftime('%Y%m%d'))

    def indices(self):
        return [self.row('t00'), self.row('o00', 'otc')]

    def snapshot(self):
        return json.loads(self.out.read_text())

    def test_partial_runs_accumulate_without_touching_prior_snapshot(self):
        original = self.out.read_bytes()
        first = [self.row(k) for k in self.codes[:10]]
        first[0].update(z='-', b='100_99', a='102_103')
        self.assertFalse(heat.main(first + self.indices()))
        self.assertEqual(self.out.read_bytes(), original)
        self.now += timedelta(minutes=5)
        self.assertTrue(heat.main([self.row(k) for k in self.codes[10:]]))
        result = self.snapshot()
        self.assertEqual(result['coverage'], dict(unique=20, missing=0, fresh=10, same_day=10))
        self.assertFalse(result['indices']['twse']['live'])
        stocks = result['sectors'][0]['stocks']
        self.assertAlmostEqual(sum(x['weight'] for x in stocks), 1)
        self.assertEqual(stocks[0]['price'], 101)
        self.assertEqual(stocks[0]['quote_source'], 'previous_heatmap')
        self.assertEqual(stocks[0]['quote_time'], '10:00:00')
        self.assertEqual(stocks[0]['tags'], ['ABC'])
        self.now += timedelta(minutes=5)
        self.assertFalse(heat.main(self.indices()))
        self.assertEqual(self.snapshot(), result)

    def test_never_merge_across_days(self):
        self.assertFalse(heat.main([self.row(k) for k in self.codes[:10]] + self.indices()))
        self.now += timedelta(days=1)
        self.assertFalse(heat.main([self.row(k) for k in self.codes[10:]] + self.indices()))
        self.assertEqual(self.snapshot()['updated_at'], '2026/12/22 18:43')

    def test_both_indices_and_95_percent_are_required(self):
        stocks = [self.row(k) for k in self.codes]
        self.assertFalse(heat.main(stocks[:18] + self.indices()[:1]))
        self.assertFalse(heat.main(stocks[:19] + self.indices()[:1]))
        self.assertTrue(heat.main(stocks[:19] + self.indices()))
        self.assertIsNone(self.snapshot()['sectors'][0]['stocks'][-1]['price'])

    def test_late_recovery_from_turnover_with_no_extra_network_request(self):
        requests = []
        def reply(url, params, **kw):
            batch = params['ex_ch'].split('|')
            requests.append(batch)
            missed = {'tse_2019.tw', 'tse_2018.tw'} if len(requests) <= 3 else set()
            return {'msgArray': [self.row(c[4:-3], c[:3]) for c in batch if c not in missed]}
        with patch.object(shared_mis, 'get_json', side_effect=reply):
            self.assertFalse(heat.main())
            values = turnover.fetch_intraday_turnover(self.codes, self.master)
        self.assertEqual(len(requests), 4)
        self.assertTrue(all(len(b) == 2 for b in requests[1:]))
        self.assertEqual(len(values), 20)
        self.assertEqual(self.snapshot()['coverage']['fresh'], 20)
        self.assertEqual(self.snapshot()['updated_at'], '2026/12/23 10:00')

    def test_no_fabricated_trade_or_volume(self):
        row = self.row('2000')
        row.update(z='-', b='100_99', a='102_103', v='-')
        result = heat.fetch_heatmap_quotes(self.codes, self.master, [row])
        self.assertEqual(result['2000']['quote_source'], 'mis_book')
        with patch.object(shared_mis, 'fetch_rows', return_value=[row]):
            self.assertEqual(turnover.fetch_intraday_turnover(self.codes, self.master), {})
        row.update(a='-', b='-')
        self.assertFalse(heat.fetch_heatmap_quotes(self.codes, self.master, [row]))
