"""Offline regression tests for the self-report discovery pipeline."""
from datetime import datetime
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import update_self_reports as collector


def listing(day, clock="15:17:02", ticker="4741", subject="本公司多次達公布交易資訊標準"):
    return (f'<tr><td>{ticker}</td><td>測試</td><td>{day}</td><td>{clock}</td>'
            f'<td>{subject}</td><td><input onclick="seq_no.value=\'1\'"></td></tr>')


class DiscoveryTests(unittest.TestCase):
    def test_alternate_titles_and_cb(self):
        for title in (
            "近期股價異常", "本公司近期股量異常", "近期股價量異常",
            "有價證券於集中交易市場有異常交易情形", "股(債)價量異常",
            "達公佈交易資訊標準", "多次達公布注意 交易資訊標準",
            "股價變動幅度較大情形，應櫃買中心要求公告相關訊息",
        ):
            with self.subTest(title=title):
                self.assertTrue(collector.discovery_candidate(title))
                self.assertTrue(collector.attention_disclosure(title))
        bond = "本公司可轉換公司債達應公布注意交易資訊標準"
        self.assertFalse(collector.attention_disclosure(bond, "每股盈餘、每股淨值 本月發行餘額"))
        self.assertTrue(collector.attention_disclosure(bond, "單月 每股盈餘(元) 0.80"))
        self.assertTrue(collector.attention_disclosure("普通股與" + bond))
        self.assertFalse(collector.attention_disclosure("公告本公司自行結算損益"))
        self.assertFalse(collector.attention_disclosure("更正衍生性金融商品交易資訊"))

    def test_tpex_actual_columns_use_release_not_snapshot_date(self):
        row = {"Date": "1151221", "發言日期": "1151220", "發言時間": "70003",
               "SecuritiesCompanyCode": "6221", "CompanyName": "晉泰",
               "主旨": "本公司有價證券近期股價異常", "說明": "財務業務資訊"}
        with patch.object(collector, "get_json", return_value=[row]):
            report = collector.fetch_openapi("tpex", collector.TPEX_NEWS)
        self.assertTrue(report["ok"])
        item, = report["items"]
        self.assertEqual(collector.identity(item), "6221|2026-12-20|07:00:03")
        self.assertEqual(item["name"], "晉泰")
        self.assertEqual(item["match_reason"], "attention_trading")
        with patch.object(collector, "get_json", return_value=[{"date": "1151220"}]):
            self.assertFalse(collector.fetch_openapi("tpex", collector.TPEX_NEWS)["ok"])

    def test_previous_day_retry_and_multiple_notices(self):
        def response(base, payload, timeout):
            if payload["b_date"] == "21":
                return listing("115/12/21")
            return listing("115/12/20") + listing("115/12/20", "16:00:00") + listing("115/12/19")

        saved = {
            "4741|2026-12-20|15:17:02": {"detail": "", "source_error": "timeout"},
            "4741|2026-12-20|16:00:00": {"detail": "已確認", "monthly_eps": 0},
        }
        with patch.object(collector, "_backscan_days", return_value=(["2026-12-21", "2026-12-20"], "2026-10-30")), \
                patch.object(collector, "fetch_mops", side_effect=response), \
                patch.object(collector, "fetch_detail", return_value=("重訊內容", "url", "")) as fetch:
            result = collector.fetch_mops_search(saved)
        self.assertTrue(result["ok"])
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual({collector.identity(r) for r in result["items"]},
                         {"4741|2026-12-21|15:17:02", "4741|2026-12-20|15:17:02"})
        self.assertTrue(all(r["match_reason"] == "attention_trading" for r in result["items"]))

    def test_header_only_does_not_block_fallback(self):
        pages = ["<tr><td>公司名稱</td></tr>", listing("115/12/21")]
        with patch.object(collector, "_backscan_days", return_value=(["2026-12-21"], "2026-10-31")), \
                patch.object(collector, "fetch_mops", side_effect=pages), \
                patch.object(collector, "fetch_detail", return_value=("", "", "timeout")):
            result = collector.fetch_mops_search()
        self.assertTrue(result["ok"])
        self.assertEqual(result["debug"][-1]["incomplete_details"], ["4741|2026-12-21|15:17:02"])

    def test_cursor_and_weekend(self):
        cursor = {"mode": "backscan", "next_date": "2026-10-30"}
        with patch.object(collector, "load_json", return_value={"source_status": {"mops": {"debug": [cursor]}}}):
            days, next_day = collector._backscan_days(datetime(2026, 12, 21).date())
        self.assertEqual(days, ["2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18", "2026-10-30"])
        self.assertEqual(next_day, "2026-10-31")


    def test_old_failed_detail_automatically_retried(self):
        saved = {"5457|2026-11-30|18:20:23": dict(match_reason="attention_trading",
                 ticker="5457", publish_date="2026-11-30", detail="", source_error="timeout")}
        def response(base, payload, timeout):
            if payload['month'] == '11':
                return listing('115/11/30', '18:20:23', '5457')
            return listing('115/12/21', subject='董事會決議')
        with patch.object(collector, "_backscan_days", return_value=(["2026-12-21"], "2026-10-01")), \
                patch.object(collector, "fetch_mops", side_effect=response), \
                patch.object(collector, "fetch_detail", return_value=("單月115年10月 每股盈餘(元) (0.29)", "url", "")):
            result = collector.fetch_mops_search(saved)
        row, = result['items']
        self.assertEqual(row['monthly_eps'], -.29)
        self.assertIn(collector.identity(row), result['debug'][-1]['incomplete_details'])

    def test_exchange_and_sequence_from_listing_and_strict_identity(self):
        attrs = ["fm.seq_no.value='2';fm.TYPEK.value='otc';"]
        params = collector.extract_detail_params(attrs, "5457", "2026-11-30", "18:20:23")
        self.assertEqual((params['TYPEK'], params['seq_no']), ('otc', '2'))
        expected = dict(COMPANY_ID='5457', SPOKE_DATE='20261130', SPOKE_TIME='182023', SEQ_NO='2')
        for text in ["5457 序號 2", "5457 發言日期 115/11/30 發言時間 18:20:23", "5457"]:
            self.assertFalse(collector._matches_notice(text, expected))

    def test_keep_complete_feed_over_partial_mops(self):
        complete = dict(source='tpex_openapi', match_reason='attention_trading',
                        detail='完整公告', monthly_eps=0, quarter_eps=-.12)
        partial = dict(complete, source='mops_ajax', detail='部分公告', quarter_eps=None)
        for a,b in ((complete,partial),(partial,complete)):
            self.assertEqual(collector.merge_item(a,b)['detail'], '完整公告')

    def test_unverified_and_skipped_days_block_settlement_until_recovered(self):
        from self_report_v17_settle_actuals import settle
        stamp = datetime.fromisoformat('2026-12-22T21:30:00+08:00')
        audit = dict(mode='daily_broad', dated_rows=12, date='2026-12-22')
        coverage = collector.scan_coverage({'start':'2026-12-21'}, {'debug':[audit]}, stamp)
        self.assertEqual(coverage['retry_dates'], ['2026-12-21'])
        history = dict(items=[], updated_at=stamp.isoformat(), scan_coverage=coverage)
        ledger = dict(forecasts={'2026-12-21':{'asof':'2026-12-18'}})
        old = settle(history, {}, ledger, {}, stamp)
        self.assertFalse(old['days']['2026-12-21']['complete'])
        recovered = dict(audit, date='2026-12-21')
        history['scan_coverage'] = collector.scan_coverage(coverage, {'debug':[recovered]}, stamp)
        self.assertTrue(settle(history, {}, ledger, old, stamp)['days']['2026-12-21']['complete'])

    def test_exchange_calendar_across_year_and_new_year_closures(self):
        from self_report_calendar import next_session
        self.assertEqual(next_session('2026-12-31'), '2027-01-04')
        self.assertEqual(next_session('2027-02-01'), '2027-02-11')


if __name__ == "__main__":
    unittest.main()
