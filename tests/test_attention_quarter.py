"""Quarterly EPS cross-checks use dated, reviewed MOPS single-quarter rows."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from update_quarterly_earnings import apply_attention_quarters, attention_quarter_index


def notice(eps=2.99, seq=1):
    return dict(
        ticker='7714', publish_date='2026-12-21', publish_time='14:03:17',
        match_reason='attention_trading', source='mops_ajax', eps_parse_status='parsed',
        source_url=('https://mopsov.twse.com.tw/mops/web/ajax_t05sr01_1?COMPANY_ID=7714'
                    f'&SPOKE_DATE=20261221&SPOKE_TIME=140317&SEQ_NO={seq}'),
        detail=f"""公開資訊觀測站 (上櫃公司) 7714 創泓科技 序號 {seq} 發言日期 115/12/21 發言時間 14:03:17
            財務業務資訊 (一)單月 115年11月 114年11月 每股盈餘(元) 1.25 0.53 134%
            (二)單季 115年第3季 114年第3季 每股盈餘(元) {eps} 1.77 69%
            (三)最近四季累計 114年第4季至115年第3季 每股盈餘(元) 8.97
            註2：最近一季115年第3季係指單季數字，非為最近財務報告中之累計數字，業經會計師查核(閱)。
            註3：最近四季累計業經會計師核閱。""",
        quarter_eps=eps, quarter_period='2026-Q3',
    )


class AttentionQuarter(unittest.TestCase):
    def test_same_verified_eps_for_current_previous_and_upcoming(self):
        current = dict(ticker='7714', period='2026-Q3', eps=3, eps_basis='cumulative_difference',
                       prev_period='2026-Q2', prev_eps=2.4, gross_margin=21.4)
        following = dict(ticker='7714', period='2026-Q4', prev_period='2026-Q3',
                         prev_eps=3, prev_eps_basis='cumulative_difference')
        upcoming = dict(ticker='7714', period='2026-Q4', prev_period='2026-Q3')
        rows = [current, following]
        item = notice()
        changes = apply_attention_quarters(rows, [upcoming], [item])
        self.assertEqual(changes, {'eps': 1, 'prev_eps': 2})
        self.assertEqual((current['eps'], current['prev_eps'], current['gross_margin']), (2.99, 2.4, 21.4))
        self.assertEqual(current['eps_basis'], 'attention_single_quarter')
        self.assertEqual(current['eps_source_url'], item['source_url'])
        for row in (following, upcoming):
            self.assertEqual(row['prev_eps'], 2.99)
            self.assertEqual(row['prev_eps_basis'], 'attention_single_quarter')
            self.assertEqual(row['prev_eps_source_url'], item['source_url'])
        self.assertEqual(apply_attention_quarters(rows, [upcoming], [item]), {'eps': 0, 'prev_eps': 0})

    def test_keep_stronger_evidence_and_distinct_periods(self):
        current = dict(ticker='7714', period='2026-Q3', eps=3, eps_basis='cumulative_difference')
        reports = [dict(current, eps_basis=b) for b in ('reported_single', 'issuer_verified_single')]
        reports.extend([dict(current, ticker='7715'), dict(current, period='2025-Q3'),
                        dict(ticker='7714', period='2026-Q4', prev_period='2026-Q3',
                             prev_eps=3, prev_eps_basis='cumulative_difference')])
        original = [dict(row) for row in reports]
        apply_attention_quarters(reports, [], [notice()])
        self.assertEqual(reports, original)
        current['official_announcement_date'] = '2026-12-22'
        apply_attention_quarters([current], [], [notice()])
        self.assertEqual(current['eps'], 3)

    def test_conflicts_and_invalid_provenance(self):
        item = notice()
        self.assertFalse(attention_quarter_index([item, notice(3.01, 2)]))
        for change in [
            dict(source='news_backup'), dict(match_reason='direct_self_report'), dict(source_error='timeout'),
            dict(ticker='7715'), dict(publish_time='14:03:18'), dict(quarter_period='2025-Q3'),
            dict(quarter_eps=1.77), dict(source_url='https://example.org/'), dict(detail=''),
            dict(detail=item['detail'].replace('業經會計師查核', '未經會計師查核')),
            dict(detail=item['detail'].replace('最近一季115年', '最近一季114年')),
        ]:
            with self.subTest(change=change):
                self.assertFalse(attention_quarter_index([dict(item, **change)]))

    def test_horizontal_review_must_belong_to_the_quarter(self):
        item = notice(-0.31)
        item['detail'] = item['detail'].split('財務業務資訊')[0] + """
            財務業務資訊 最近一月 與去年同期 最近一季 與去年同期 最近四季累計
            115年10月 增減% 115年第3季 增減% 114年第4季至115年第3季
            (合併自結數) (合併核閱數) (合併查核/核閱數)
            營業收入 281 83.8% 793 84% 2302 每股盈餘(元) 0.02 104.59% (0.31) 51.16% (5.21)"""
        row = dict(ticker='7714', period='2026-Q3', eps=-0.63, eps_basis='cumulative_difference')
        apply_attention_quarters([row], [], [item])
        self.assertEqual(row['eps'], -0.31)
        item['detail'] = item['detail'].replace('(合併核閱數)', '(合併自結數)')
        self.assertFalse(attention_quarter_index([item]))


if __name__ == '__main__':
    unittest.main()
