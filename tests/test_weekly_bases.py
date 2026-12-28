from datetime import date, timedelta
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from weekly_bases import detect


def fixture(*rows, rising=True):
    data = []
    lead = [(p, p-3, p-1) for p in range(66, 96, 2)] if rising else [(97, 94, 95)] * 15
    for i, (high, low, close) in enumerate([*lead, *rows]):
        data.append(dict(time=str(date(2024, 1, 5) + timedelta(weeks=i)),
                         open=(high+low)/2, high=high, low=low, close=close,
                         sessions=5, volume=1000))
    return data


FLAT = [(100, 94, 99), (96, 90, 94), (98, 92, 96), (99, 95, 98)]
VCP = [(100, 93, 98), (96, 86, 91), (91, 80, 82), (94, 85, 93),
       (96, 91, 95), (94, 89, 90), (95, 91, 94)]
CUP = [(100, 95, 97), (95, 85, 87), (88, 79, 81), (82, 75, 80), (87, 78, 83),
       (94, 85, 93), (98, 93, 97), (96, 93, 94), (97, 94, 96)]


class WeeklyBases(unittest.TestCase):
    def test_shapes_and_source_indices(self):
        for rows, kind, pivot, stop, legs in [
                (FLAT, 'flat', 100, 90, []),
                (VCP, 'vcp', 96, 89, [(15, 17), (19, 20)]),
                (CUP, 'cup', 98, 93, [(15, 18), (21, 22)])]:
            with self.subTest(kind=kind):
                bars = fixture(*rows)
                shape = detect(bars)
                self.assertIsNotNone(shape)
                self.assertEqual((shape['kind'], shape['start'], shape['end']),
                                 (kind, 15, len(bars)-1))
                self.assertEqual(shape['pivot'], pivot)
                self.assertEqual(shape['stop'], stop)
                self.assertEqual(bars[shape['pivot_at']]['high'], pivot)
                self.assertEqual(bars[shape['stop_at']]['low'], stop)
                self.assertEqual(shape['segments'], [dict(start=a, end=b) for a,b in legs])

    def test_no_advance_or_too_little_history(self):
        for rows in (FLAT, VCP, CUP):
            self.assertIsNone(detect(fixture(*rows, rising=False)))
        self.assertIsNone(detect([]))
        self.assertIsNone(detect(fixture(*FLAT)[-10:]))

    def test_no_new_low_or_expansion_passes_as_tightening(self):
        self.assertIsNone(detect(fixture(*FLAT[:-1], (96, 75, 78))))
        self.assertIsNone(detect(fixture(*VCP[:-1], (91, 79, 81))))
        self.assertIsNone(detect(fixture(*VCP[:5], (94, 81, 83), (95, 90, 94))))
        self.assertIsNone(detect(fixture(*CUP[:-2], (96, 80, 85), (90, 82, 87))))

    def test_volume_normalized_and_breakout_levels_frozen(self):
        bars = fixture(*FLAT)
        bars[-1].update(sessions=1, volume=200)
        self.assertFalse(detect(bars)['dry'])
        bars[-2]['volume'] = 500
        base = detect(bars)
        self.assertTrue(base['dry'])
        tail = fixture(*FLAT, (109, 99, 106), (115, 103, 110), (113, 98, 101))[-3:]
        for bar in tail:
            bar['volume'] = 3000
            bars.append(bar)
            self.assertEqual(detect(bars), base)
        bars[-1]['close'] = 99
        self.assertIsNone(detect(bars))

    def test_breakout_must_close_above_pivot(self):
        bars = fixture(*FLAT, (109, 99, 100))
        self.assertIsNone(detect(bars))
