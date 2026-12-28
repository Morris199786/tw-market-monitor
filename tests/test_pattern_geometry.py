from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from pattern_geometry import shape_checks


def candle(high, low, close):
    return {'high': high, 'low': low, 'close': close}


def prices(*values):
    return [candle(x,x,x) for x in values]


def assess(bars, setup, weekly=False):
    return {c['id']: c for c in shape_checks(bars, setup, weekly)}


class ShapeGeometry(unittest.TestCase):
    def setUp(self):
        self.bars = prices(100, 90, 80, 93, 96, 89, 94)
        self.setup = dict(pattern='vcp', start=0, end=6, pivot_at=4,
                          segments=[dict(start=0, end=2),dict(start=4, end=5)])

    def test_vcp_uses_frozen_indices_not_saved_depth(self):
        self.setup['segments'][0]['depth_pct'] = 1
        checks = shape_checks(self.bars, self.setup)
        self.assertTrue(all(c['passed'] and not c['critical'] for c in checks))
        self.assertIn('20.0%', assess(self.bars,self.setup)['geo_depth']['detail'])
        self.assertTrue(all(i <= self.setup['end'] for c in checks for i in c['indices']))
        self.assertEqual(checks, shape_checks(self.bars+prices(50,130),self.setup))

    def test_weekly_wick_does_not_count_as_recovery(self):
        self.setup['kind'] = self.setup.pop('pattern')
        self.bars[3:5] = [candle(95,84,86), candle(96,86,88)]
        result = assess(self.bars, self.setup, weekly=True)['geo_recovery']
        self.assertFalse(result['passed'])
        self.assertFalse(result['critical'])
        self.assertIn('40.0%',result['detail'])
        self.assertEqual(result['indices'],[4])

    def test_unconfirmed_last_low_is_pending_not_a_hard_failure(self):
        self.setup['end'] = 5
        result = assess(self.bars,self.setup)['geo_confirm']
        self.assertFalse(result['passed'] or result['critical'])
        self.assertEqual(result['indices'], [5])

    def test_material_lower_low_and_expanding_leg(self):
        self.bars[5] = candle(90,76,77)
        result = assess(self.bars,self.setup)
        for key in ('geo_lows','geo_depth'):
            self.assertFalse(result[key]['passed'])
            self.assertTrue(result[key]['critical'])

    def test_late_selloff_even_if_last_close_recovers(self):
        self.bars.extend([candle(101,90,95),candle(96,90,95)])
        self.setup['end'] = 8
        result = assess(self.bars,self.setup)['geo_late']
        self.assertFalse(result['passed'])
        self.assertTrue(result['critical'])
        self.assertEqual(result['indices'],[8])

    def test_round_cup_with_upper_handle_and_v_shape(self):
        setup = dict(kind='cup',start=0,pivot_at=6,end=8)
        bars = prices(100, 89, 81, 75, 82, 92, 98, 93, 96)
        self.assertTrue(all(c['passed'] for c in shape_checks(bars,setup,True)))
        bars[2:5] = prices(94,75,95)
        bars[7] = candle(93,85,90)
        result = assess(bars,setup)
        self.assertTrue(result['geo_handle']['critical'])
        self.assertFalse(result['geo_bowl']['passed'])

    def test_3c_checks_retained_bounce_instead_of_upper_handle(self):
        setup = dict(pattern='cheat',start=0,pivot_at=6,end=8)
        bars = prices(100, 89, 81, 75, 82, 84, 88, 83, 85)
        result = assess(bars,setup)
        self.assertTrue(result['geo_pause']['passed'])
        self.assertNotIn('geo_handle',result)
        bars[7] = candle(87,80,84)
        self.assertFalse(assess(bars,setup)['geo_pause']['passed'])

    def test_flag_and_first_base_recovery(self):
        setup = dict(pattern='power',start=0,pivot_at=2,end=5)
        bars = prices(50,80,100,89,92,94)
        self.assertTrue(all(c['passed'] for c in shape_checks(bars,setup)))
        bars[5] = candle(92,70,75)
        self.assertFalse(assess(bars,setup)['geo_flag']['passed'])
        setup.update(pattern='ipo', start=2, end=7)
        bars = prices(50,80,100,90,70,80,87,92)
        self.assertTrue(assess(bars,setup)['geo_ipo']['passed'])
        setup['end'] = 6
        self.assertFalse(assess(bars,setup)['geo_ipo']['passed'])

    def test_short_invalid_and_unclosed_bars(self):
        for rows in ([], self.bars[:-1], [None] + self.bars[1:],
                     [dict(self.bars[0],complete=False)] + self.bars[1:]):
            self.assertFalse(assess(rows,self.setup)['geo_missing']['passed'])
        self.assertEqual(shape_checks([],dict(kind='flat')),[])
        self.setup['segments'][1]['end'] = 8
        self.assertFalse(assess(self.bars+prices(94,75),self.setup)['geo_missing']['passed'])


if __name__ == '__main__':
    unittest.main()
