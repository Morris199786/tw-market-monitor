"""Point-in-time tests using only synthetic bars and a stub exchange calendar."""
from datetime import date, timedelta
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from pattern_frames import aggregate, build, calendar_after, frame


def bar(day, close, volume=1_000_000):
    return dict(time=str(day), open=close - 1, high=close + 2, low=close - 2,
                close=close, volume=volume)


def weekly_fixture():
    """Thirty rising weeks followed by four weeks of consolidation."""
    prices = [(p, p - 3, p - 1) for p in range(36, 96, 2)]
    prices += [(100, 94, 99), (96, 90, 94), (98, 92, 96), (99, 95, 98)]
    bars = []
    for i, (high, low, close) in enumerate(prices):
        for j in range(5):
            day = date(2024, 1, 1) + timedelta(weeks=i, days=j)
            bars.append(dict(bar(day, close), high=high, low=low))
    return bars


class PatternFrames(unittest.TestCase):
    def test_iso_week_crosses_year_but_month_rolls(self):
        rows = [bar('2024-11-01', 10), bar('2024-12-30', 20),
                bar('2024-12-31', 25), bar('2025-01-02', 19), bar('2025-01-03', 22)]
        weeks = aggregate(rows, 'week', '2025-01-06')
        self.assertEqual(weeks[-1], dict(start='2024-12-30', time='2025-01-03',
                                          open=19, high=27, low=17, close=22,
                                          volume=4_000_000, sessions=4, complete=True))
        months = aggregate(rows, 'month', '2025-01-06')
        self.assertEqual([m['close'] for m in months], [10, 25, 22])
        self.assertEqual([m['complete'] for m in months], [True, True, False])
        self.assertEqual(months[-1]['sessions'], 2)

    def test_holiday_week_ends_thursday_and_unknown_calendar_waits(self):
        calendar = dict(valid_from='2024-01-01', valid_through='2024-12-31',
                        closed_dates=['2024-06-14'])
        rows = [bar('2024-06-10', 20), bar('2024-06-13', 22)]
        with patch('self_report_calendar.config', return_value=calendar):
            following, verified = calendar_after('2024-06-13')
            self.assertEqual((following, verified), ('2024-06-17', True))
            self.assertTrue(aggregate(rows, 'week', following)[-1]['complete'])
            self.assertFalse(aggregate(rows, 'month', following)[-1]['complete'])
            self.assertEqual(calendar_after('2025-01-03'), ('2025-01-06', False))
        with patch('pattern_frames.next_session', side_effect=OSError):
            following, verified = calendar_after('2024-06-13')
            self.assertEqual((following, verified), ('2024-06-14', False))
            self.assertFalse(aggregate(rows, 'week', following)[-1]['complete'])

    def test_unfinished_week_never_confirms_or_moves_closed_setup(self):
        rows = weekly_fixture()
        monday = date.fromisoformat(rows[-1]['time']) + timedelta(days=3)
        before = frame(rows, 'week', str(monday))
        rows.append(bar(monday, 125, volume=15_000_000))
        current = frame(rows, 'week', str(monday + timedelta(days=1)))
        self.assertEqual(current['bars'][-1]['close'], 125)
        self.assertFalse(current['complete'])
        self.assertFalse(current['crossed'])
        self.assertIsNone(current['ratio'])
        self.assertIsNone(current['held'])
        for key in ('average', 'lastClosed', 'rising', 'base'):
            self.assertEqual(current[key], before[key])
        self.assertEqual(current['pivot'], 100)
        self.assertEqual(current['ceiling'], 100)
        rows.append(bar(monday + timedelta(days=4), 120, volume=5_000_000))
        final = frame(rows, 'week', str(monday + timedelta(weeks=1)))
        self.assertTrue(final['complete'])
        self.assertTrue(final['crossed'])
        self.assertEqual(final['ceiling'], 100)
        self.assertEqual(final['held'], 100)
        self.assertEqual(final['ratio'], 4)

    def test_monthly_high_and_volume_baseline_exclude_current_month(self):
        rows = [bar(date(2023, m, 1), 80 + m) for m in range(1, 13)]
        rows += [bar('2024-01-02', 94), bar('2024-02-01', 120, volume=3_000_000)]
        partial = frame(rows, 'month', '2024-02-02')
        self.assertEqual(partial['ceiling'], 96)
        self.assertFalse(partial['crossed'])
        self.assertIsNone(partial['ratio'])
        self.assertEqual(partial['lastClosed'], '2024-01-02')
        self.assertEqual(partial['average'], round((sum(range(82, 93)) + 94) / 12, 3))
        rows.append(bar('2024-02-29', 99))
        closed = frame(rows, 'month', '2024-03-01')
        self.assertTrue(closed['crossed'])
        self.assertEqual(closed['pivot'], 96)
        self.assertEqual(closed['ratio'], 4)
        rows[-1] = bar('2024-02-29', 96)
        self.assertFalse(frame(rows, 'month', '2024-03-01')['crossed'])

    def test_weekly_only_picks_keep_daily_candidates_without_duplication(self):
        rows = weekly_fixture()
        as_of = rows[-1]['time']
        histories = {'1111': rows, '2222': rows, '3333': rows[-60:],
                     '4444': rows[:-1], '5555': [dict(row, volume=5) for row in rows]}
        universe = {t: dict(name=t, market='twse') for t in histories}
        daily = [dict(ticker='1111'), dict(ticker='1111'), dict(ticker='3333')]
        with patch('pattern_frames.next_session', return_value='2024-08-26'):
            result = build(as_of, universe, histories, daily)
        self.assertEqual(result['weekly'], ['1111', '2222'])
        self.assertEqual(result['matches'], 2)
        self.assertEqual(set(result['stocks']), {'1111', '2222', '3333'})
        self.assertIsNone(result['stocks']['3333']['week']['rising'])
        self.assertEqual(len(result['extra']), 1)
        extra = result['extra'][0]
        self.assertTrue(extra['weeklyOnly'])
        self.assertEqual((extra['ticker'], extra['pivot'], extra['stop']), ('2222', 100, 90))
        self.assertEqual(extra['chart_path'], 'data/pattern_charts/2222.json')

    def test_monthly_consolidation_requires_two_spaced_closed_touches(self):
        rows = [bar(date(2024, month, 1), price)
                for month, price in enumerate([98, 90, 85, 89, 94, 97], 1)]
        self.assertIsNone(frame(rows, 'month', '2024-06-03')['base'])
        rows.append(bar('2024-06-28', 97))
        result = frame(rows, 'month', '2024-07-01')
        base = result['base']
        self.assertEqual((base['kind'], base['pivot'], base['stop']), ('range', 100, 83))
        self.assertEqual((base['pivot_at'], base['stop_at']), (0, 2))
        self.assertFalse(result['crossed'])
        for level in result['levels']:
            for i in level['indices']:
                self.assertEqual(result['bars'][i][level['field']], level['price'])


if __name__ == '__main__':
    unittest.main()
