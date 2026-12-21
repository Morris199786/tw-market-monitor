"""Offline checks for attention EPS, notifications and prospective scoring."""
from datetime import datetime
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import update_self_reports as collector
from self_report_v17_settle_actuals import settle
from self_report_daily_digest import render

EXAMPLE = """財務業務資訊 (一)單月(註1) 115年11月 114年11月 與去年同期增減(%)
每股盈餘(元) 1.25 0.53 134% (二)單季(註2) 115年第3季 114年第3季 與去年同期增減(%)
每股盈餘(元) 2.99 1.77 69% (三)最近四季累計 114年第4季至115年第3季 每股盈餘(元) 8.97"""
HORIZONTAL = '財務業務資訊 最近一月 與去年同期 最近一季 與去年同期 最近四季累計 115/9 115Q2 114Q3~115Q2 每股盈餘(損失) '


def notice(day='2026-12-21', clock='14:03:17', text=EXAMPLE):
    item = dict(ticker='7714', name='創泓科技', subject='達公布注意交易資訊標準',
                source='mops_ajax', publish_date=day, publish_time=clock,
                detail=text, source_url='https://mopsov.twse.com.tw/')
    collector.reparse_official_self_reports_incrementally([item])
    return item


class Accuracy(unittest.TestCase):
    def test_cached_wrong_quarter_and_missing_column(self):
        item = notice()
        item.update(quarter_eps=1.77, _eps_parse_revision='old')
        stats = collector.reparse_official_self_reports_incrementally([item])
        self.assertEqual(stats['updated'], 1)
        self.assertEqual((item['monthly_eps'], item['monthly_eps_yoy']), (1.25, 134))
        self.assertEqual((item['quarter_eps'], item['quarter_eps_yoy']), (2.99, 69))
        self.assertEqual(collector.reparse_official_self_reports_incrementally([item])['cached'], 1)
        item['detail'] = EXAMPLE.replace('2.99 1.77 69%', '未公告')
        collector.reparse_official_self_reports_incrementally([item])
        self.assertIsNone(item['quarter_eps'])
        self.assertEqual(item['monthly_eps'], 1.25)

    def test_negative_signs_missing_yoy_and_precision(self):
        for cells, expected in (
            ('-0.13 -1207.61% - 0.78 -347.74% 0.05', (-0.13, -0.78, -347.74)),
            ('1.69 668.18% 3.50 - 8.51', (1.69, 3.50, None)),
            ('-0.88 0 -3 0 - 6', (-0.88, -3, 0)),
            ('( 0.01) (1,600.00%) ( 0.52) 63.38% (3.03)', (-0.01, -0.52, 63.38)),
            ('0.002 0% 0 0% 1.3', (0.002, 0, 0)),
        ):
            with self.subTest(cells=cells):
                item = notice(text=HORIZONTAL + cells)
                self.assertEqual((item['monthly_eps'], item['quarter_eps'], item['quarter_eps_yoy']), expected)
                self.assertEqual(item['monthly_period'], '2026-09')
        self.assertIn('0.002 元', collector.push_text(item))

    def test_future_and_undated_are_not_silently_used(self):
        for text in ('單月 每股盈餘(元) 1.2 0.6 100%', '單月 116年1月 每股盈餘(元) 1.2',
                     '最近四季累計 115年第3季 每股盈餘 8.97'):
            self.assertFalse(collector.valid_eps_item(notice(text=text)))

    def test_prior_month_link_and_both_outputs(self):
        prev = notice('2026-12-11', text=EXAMPLE.replace('11月','10月').replace('1.25','0.83'))
        item = notice()
        items = collector.list_visible_self_reports([item, prev])
        for msg in [collector.push_text(item), render({'items': items}, {'prediction_date':'2026-12-22','picks':[]}, '2026-12-21')]:
            for number in ['1.25', '0.83', '2.99']:
                self.assertIn(number, msg)
            self.assertNotIn('1.77', msg)
        prev['monthly_period'] = '2026-09'
        collector.list_visible_self_reports([prev, item])
        self.assertNotIn('previous_month_eps', item)

    def test_correction_and_no_historical_broadcast(self):
        old, new = notice(), notice(clock='15:00:00')
        new['subject'] = '更新' + new['subject']
        self.assertEqual(collector.list_visible_self_reports([old, new]), [new])
        self.assertFalse(collector.delivery_keys(old) & collector.delivery_keys(new))
        with patch.object(collector, 'prepare_delivery') as prepare:
            collector.notify_self_report_batch([old, new], {}, [old, new], set(), '2026-12-22')
            prepare.assert_not_called()

    def test_different_company_or_notice_rejected(self):
        payload = dict(COMPANY_ID='7714', SPOKE_DATE='20261221', SPOKE_TIME='140317', SEQ_NO='1')
        text = '7714 創泓科技 序號 1 發言日期 115/12/21 發言時間 14:03:17'
        self.assertTrue(collector._matches_notice(text, payload))
        for word in ('7714','序號 1','14:03:17','115/12/21'):
            self.assertFalse(collector._matches_notice(text.replace(word, word[:-1]+'8'), payload))

    def test_ytd_is_not_quarterly(self):
        r = dict(match_reason='direct_self_report', subject='公告本公司2026年第3季自結合併損益',
                 detail='本公司2026年第3季EPS4.90元、2026年前3季累計EPS10.07元',
                 cumulative_self_report=True, quarter_eps=-0.27)
        collector.enrich_cumulative_self_reports([r])
        self.assertEqual(r['quarter_eps'], 4.9)
        self.assertFalse(collector.attention_report_for_site(r))

    def test_window_uses_first_company_month_and_excludes_voluntary(self):
        row = notice()
        row['subject'] = '近期股價異常'
        repeated = dict(row, publish_date='2026-12-22')
        voluntary = dict(row, ticker='3030', match_reason='direct_self_report')
        ledger = {'forecasts': {'2026-12-21': {'asof': '2026-12-18'}, '2026-12-22': {'asof':'2026-12-21'}}}
        history = dict(updated_at='2026-12-22T22:00:00+08:00', items=[repeated, voluntary, row])
        master = {'stocks':{'7714':{'market':'tpex'}}}
        days = settle(history, master, ledger, {}, datetime(2026,12,22,22))['days']
        self.assertEqual(days['2026-12-21']['tpex'], ['7714'])
        self.assertEqual(days['2026-12-22']['tpex'], [])
        self.assertTrue(days['2026-12-22']['provisional'])
        history['updated_at'] = '2026-12-22T14:00:00+08:00'
        self.assertNotIn('2026-12-22', settle(history, master, ledger, {}, datetime(2026,12,22,14))['days'])
