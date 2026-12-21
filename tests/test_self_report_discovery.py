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


if __name__ == "__main__":
    unittest.main()
