"""MOPS attention-disclosure tables with reordered or missing comparison cells."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from attention_eps import read_table


class AttentionPeriods(unittest.TestCase):
    def test_reversed_years_are_matched_to_their_cells(self):
        row = read_table(
            '單月 114年11月 115年11月 每股盈餘(元) 0.53 1.25 134% '
            '單季 2025/Q3 2026/Q3 每股盈餘(元) 1.77 2.99 69% '
            '最近四季累計 114年第4季至115年第3季 每股盈餘 8.97')
        self.assertEqual((row['monthly_period'], row['monthly_eps']), ('2026-11', 1.25))
        self.assertEqual((row['quarter_period'], row['quarter_eps']), ('2026-Q3', 2.99))

    def test_reversed_years_in_horizontal_table(self):
        row = read_table('單月 114/11 115/11 單季 114Q3 115Q3 最近四季累計 '
                         '每股盈餘 0.53 1.25 134 1.77 2.99 69 8.97')
        self.assertEqual((row['monthly_eps'], row['quarter_eps']), (1.25, 2.99))
        self.assertEqual((row['monthly_eps_yoy'], row['quarter_eps_yoy']), (134, 69))

    def test_missing_cell_never_moves_prior_year_into_current(self):
        for cells in ('- 0.53 134%', '0.53 134%', '0.53'):
            with self.subTest(cells=cells):
                row = read_table('單月 115年11月 114年11月 每股盈餘 '+cells+
                                 ' (二)單季 115年第3季 114年第3季 每股盈餘 2.99 1.77 69%')
                self.assertIsNone(row.get('monthly_eps'))
                self.assertEqual(row['quarter_eps'], 2.99)

    def test_mismatched_comparative_dates_are_ambiguous(self):
        self.assertEqual(read_table('單月 115/11 114/10 每股盈餘 1 0.5 100%'), {})
        self.assertEqual(read_table('單季 115Q3 114Q2 每股盈餘 1 0.5 100%'), {})

    def test_missing_monthly_line_keeps_independently_dated_quarter(self):
        row = read_table('(一)單月 115年10月 營業收入 250 (二)單季 '
                         '115年7月至115年9月 114年7月至114年9月 每股盈餘 0.34 -0.14 343%')
        self.assertIsNone(row.get('monthly_eps'))
        self.assertEqual((row['quarter_period'], row['quarter_eps']), ('2026-Q3', 0.34))

    def test_cumulative_and_calendar_dates_do_not_supply_eps(self):
        for date in ('單月 115年1月至115年9月', '單月 115年12月21日',
                     '單季 115年第3季累計', '單季 115年4月至115年9月',
                     '單季 114年第4季至115年第3季'):
            with self.subTest(date=date):
                self.assertEqual(read_table(date+' 每股盈餘 8.97'), {})

    def test_mops_replacement_table_supersedes_original(self):
        row = read_table('更正前 單月 115年10月 每股盈餘 0.23 '
                         '更正後 單月 115年10月 每股盈餘 0.023')
        self.assertEqual(row['monthly_eps'], 0.023)

    def test_loss_label_and_spaced_negative(self):
        label = '最近1個月 115年11月 最近1季 115年第3季 '
        for cells in ('每股淨損(元) 0.13 -1207.61% 0.78 -347.74% 0.05',
                      '每股盈餘(虧損) - 0.13 -1207.61% -0.78 -347.74% 0.05'):
            row = read_table(label + cells)
            self.assertEqual((row['monthly_eps'], row['quarter_eps']), (-0.13, -0.78))

    def test_slash_before_quarter_ordinal(self):
        row = read_table('單月 最近一月單月 去年同月 (115/11) (114/11) 與去年同期增減% 每股盈餘(元) 0.53 0.77 -31.04% '
                         '單季 最近一季單季 去年同期 115/第3季 114/第3季 與去年同期增減% 每股盈餘(元) 1.99 1.85 7.57% '
                         '最近四季累計 114/第4季至115/第3季 每股盈餘(元) 7.69')
        self.assertEqual((row['quarter_period'], row['quarter_eps'], row['quarter_eps_prior']), ('2026-Q3', 1.99, 1.85))
        self.assertEqual((row['monthly_eps'], row['monthly_eps_prior']), (0.53, 0.77))

    def test_prior_year_eps_and_revenue_must_match_the_published_change(self):
        table = ('單月 115年11月 114年11月 營業收入(百萬元) 377 482 {} 稅前淨利(百萬元) -5 7 -171.43% '
                 '每股盈餘(元) -0.03 {} -160%')
        row = read_table(table.format('-21.78%', '0.05'))
        self.assertEqual((row['monthly_eps_prior'], row['monthly_revenue_yoy']), (0.05, -21.78))
        row = read_table(table.format('21.78%', '0.50'))
        self.assertNotIn('monthly_eps_prior', row)
        self.assertNotIn('monthly_revenue_yoy', row)

    def test_percentage_only_table_never_invents_a_prior_year_eps(self):
        row = read_table('最近一月 115年11月 最近一季 115年第3季 '
                         '營業收入 542 -23.65% 1,861 -13.85% 7,274 每股盈餘 -0.10 44.44% -0.42 -7.69% -1.48')
        self.assertEqual((row['monthly_eps'], row['monthly_revenue_yoy']), (-0.1, -23.65))
        self.assertNotIn('monthly_eps_prior', row)

    def test_wrapped_ttm_header_does_not_hide_single_month(self):
        row = read_table('最近一月 與去年 最近一季 與去年 114年第4季至 '
                         '115年10月 同期增減 115年第3季 同期增減 115年第3季 '
                         '每股盈餘 0.8 55.59 1.8 -0.47 6.2')
        self.assertEqual((row['monthly_eps'], row['quarter_eps']), (0.8, 1.8))
