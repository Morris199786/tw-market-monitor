"""Offline tests of the compact daily and 20-session flows publication."""
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import sys
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import update_all
from build_advanced_flows import (attach_previous, build_history, build_market_feeds, build_snapshot,
                                  IncompleteMarket, publish, publish_daily)


FEEDS = ("institutional_compact.json", "advanced_flows.json", "flow_history.json",
         "market_flows.json", *(f"market_flow_history_{i}.json" for i in range(10)))


def sample():
    days = [(date(2026, 11, 2) + timedelta(days=i + 2 * (i // 5))).isoformat() for i in range(20)]
    detail = {"as_of_date": days[-1], "dates_by_period": {"20": days},
              "sectors": {"網通": {}, "衛星": {}}, "stocks": {}}
    master = {"stocks": {}}
    for i in range(6):
        ticker = str(1000 + i)
        records = [dict(date=d, available=True, trust_lots=0, foreign_lots=0) for d in days]
        records[14].update(trust_lots=10.035, foreign_lots=-2)
        records[15].update(trust_lots=-0.034, foreign_lots=12)
        detail["stocks"][ticker] = dict(name=ticker, sectors=["網通", "衛星"],
                                        market="twse" if i < 3 else "tpex", institutional=records)
        master["stocks"][ticker] = dict(market=detail["stocks"][ticker]["market"], shares_issued=1_000_000)

    daily = {"date": days[-1], "periods": {}}
    for n in (1, 3, 5):
        entry = dict(ticker="1000", shares=1000, price=10, amount=10000,
                     amount_100m=0.0001, market_cap=1000000, market_cap_pct=1)
        ratio = dict(buy=[entry], sell=[], eligible_count=3, missing_market_cap=1)
        daily["periods"][f"{n}d"] = {
            market: {kind: dict(buy=[entry], sell=[], complete=True, dates_used=days[-n:],
                                days_used=n, market_cap_ranking=ratio)
                     for kind in ("foreign", "trust", "dealer", "total")}
            for market in ("twse", "tpex")
        }
    return detail, master, daily


def write_history(root, detail, master):
    folder = root / "history" / "institutional"
    folder.mkdir(parents=True)
    paths = []
    for i, day in enumerate(detail["dates_by_period"]["20"]):
        source = dict(date=day, twse={}, tpex={},
                      source_status=dict(twse="available", tpex="available"),
                      verified_sources=dict(twse="dated-v2", tpex="dated-v2"))
        for ticker, listing in master["stocks"].items():
            source[listing["market"]][ticker] = dict(
                ticker=ticker, foreign=-250, trust=1000 + i, dealer=0, total=750 + i)
        paths.append(folder / f"{day}.json")
        paths[-1].write_text(json.dumps(source))
    return paths


class AdvancedFlows(unittest.TestCase):
    def test_existing_close_job_only_publishes_after_source_success(self):
        for failure in (None, "update_master.py", "update_close.py", "update_institutional.py",
                        "update_stock_detail.py", "update_heatmap.py"):
            invoked = []

            def run(command, **kwargs):
                name = Path(command[-1]).name
                invoked.append(name)
                return subprocess.CompletedProcess(command, int(name == failure))

            with self.subTest(failure=failure), patch.object(update_all.subprocess, "run", run), patch("builtins.print"):
                self.assertEqual(update_all.run_tasks({}), int(bool(failure)))
                if failure in (None, "update_heatmap.py"):
                    self.assertLess(invoked.index("update_stock_detail.py"), invoked.index("build_advanced_flows.py"))
                else:
                    self.assertNotIn("build_advanced_flows.py", invoked)

    def test_share_precision_and_calendar_order(self):
        detail, master, _ = sample()
        detail["stocks"]["1000"]["institutional"].reverse()
        result = build_snapshot(detail, master)
        self.assertEqual(result["schema"], 1)
        self.assertEqual(result["sectorNames"], ["網通", "衛星"])
        self.assertEqual(result["rows"][0], {
            "name": "1000", "ticker": "1000", "issued": 1_000_000, "sectors": ["網通", "衛星"],
            "trust": [10_001, -34], "foreign": [10_000, 12_000],
        })
        self.assertEqual(result["excluded"], [])
        detail["dates_by_period"]["20"][1] = detail["dates_by_period"]["20"][0]
        with self.assertRaises(ValueError):
            build_snapshot(detail, master)

    def test_previous_session_totals_and_missing_reports(self):
        detail, master, _ = sample()
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = write_history(root, detail, master)
            closes = root / "history" / "market"
            closes.mkdir(parents=True)
            snapshot = build_snapshot(detail, master)
            attach_previous(snapshot, root)
            self.assertNotIn("previous_date", snapshot)

            prior = json.loads(paths[0].read_text())
            prior["date"] = "2026-10-30"
            for market in ("twse", "tpex"):
                for row in prior[market].values():
                    row.update(trust=5000, foreign=-700)
            (paths[0].parent / "2026-10-30.json").write_text(json.dumps(prior))
            attach_previous(snapshot, root)
            self.assertNotIn("previous_date", snapshot)
            (closes / "2026-10-30.json").write_text("{}")
            attach_previous(snapshot, root)
            self.assertEqual(snapshot["previous_date"], detail["dates_by_period"]["20"][-2])
            row = snapshot["rows"][0]
            self.assertEqual(row["prev"], [row["trust"][0] - 1019 + 5000, row["foreign"][0] + 250 - 700])

    def test_individual_invalid_days_excluded_without_replacing_with_zero(self):
        for change in ("duplicate", "missing", "unavailable", "null", "nonfinite"):
            with self.subTest(change=change):
                detail, master, _ = sample()
                records = detail["stocks"]["1000"]["institutional"]
                day = records[-1]
                if change == "duplicate":
                    records.append(day)
                elif change == "missing":
                    records.pop()
                elif change == "unavailable":
                    day["available"] = False
                elif change == "null":
                    day["trust_lots"] = None
                elif change == "nonfinite":
                    day["foreign_lots"] = float("nan")
                master["stocks"]["1001"]["shares_issued"] = 0
                result = build_snapshot(detail, master)
                self.assertEqual([e["ticker"] for e in result["excluded"]], ["1000", "1001"])
                self.assertIn(day["date"][5:], result["excluded"][0]["reason"])
                self.assertIn("發行股數", result["excluded"][1]["reason"])

    def test_sector_returns_use_last_point_of_matching_five_sessions(self):
        detail, master, _ = sample()
        periods = detail["dates_by_period"]
        periods["5"] = periods["20"][-5:]
        detail["sectors"]["網通"]["returns_by_period"] = {"5": [1, 2, 3, 4, -2.6]}
        detail["sectors"]["衛星"]["returns_by_period"] = {"5": [5, 4, 3, 2, 0]}
        self.assertEqual(build_snapshot(detail, master)["sectorReturns5d"], {"網通": -2.6, "衛星": 0})
        for invalid in ([1, 2, 3, 4], [1, 2, 3, 4, None], [1, 2, 3, 4, float("nan")]):
            detail["sectors"]["網通"]["returns_by_period"]["5"] = invalid
            self.assertEqual(build_snapshot(detail, master)["sectorReturns5d"], {"網通": None, "衛星": 0})
        periods["5"] = periods["20"][-6:-1]
        self.assertIsNone(build_snapshot(detail, master)["sectorReturns5d"]["衛星"])

    def test_incomplete_market_blocks_partial_window(self):
        detail, master, _ = sample()
        for ticker in ("1003", "1004"):
            detail["stocks"][ticker]["institutional"][0]["available"] = False
        with self.assertRaisesRegex(IncompleteMarket, "tpex"):
            build_snapshot(detail, master)

    def test_history_preserves_calendar_and_lot_units(self):
        detail, _, _ = sample()
        stock = detail["stocks"]["1000"]
        days = stock["institutional"]
        for day in days:
            day.update(dealer_lots=0.5, total_lots=day["foreign_lots"] + day["trust_lots"] + 0.5)
        days[1]["available"] = False
        days[2]["total_lots"] = None
        days.append(days[3])
        days.pop(0)
        days.reverse()
        output = build_history(detail)
        self.assertEqual(output["dates"], detail["dates_by_period"]["20"])
        self.assertEqual(output["as_of_date"], detail["as_of_date"])
        series = output["stocks"]["1000"]
        self.assertEqual(series["market"], "twse")
        self.assertEqual(len(series["history"]), 20)
        self.assertEqual(series["history"][:4], [None] * 4)
        self.assertEqual(series["history"][4], [0, 0, 0.5, 0.5])
        self.assertEqual(series["history"][15], [12, -0.034, 0.5, 12.466])

    def test_market_includes_untracked_common_shares_and_follows_exchange_switch(self):
        detail, master, _ = sample()
        for ticker in ("2892", "0050", "9103", "12345", "123A"):
            master["stocks"][ticker] = dict(market="twse", name="甲公司", shares_issued=2_000_000)
        with TemporaryDirectory() as folder:
            root = Path(folder)
            first = write_history(root, detail, master)[0]
            source = json.loads(first.read_bytes())
            source["tpex"]["2892"] = source["twse"].pop("2892")
            first.write_text(json.dumps(source))
            (root / "daily_k").mkdir()
            (root / "daily_k/1000.json").write_text("{}")
            feeds = build_market_feeds(root, detail, master, "2026-11-27T18:10+08:00")
        market = feeds["market_flows.json"]
        self.assertEqual(market["scope"], "twse_tpex")
        rows = {row["ticker"]: row for row in market["rows"]}
        self.assertEqual(set(rows), set(detail["stocks"]) | {"2892"})
        self.assertEqual(market["excluded"], [])
        self.assertEqual(rows["2892"], dict(ticker="2892", name="甲公司", market="twse", sectors=[],
                                            issued=2_000_000, trust=[20_190, 5_085], foreign=[-5000, -1250]))
        self.assertEqual(rows["1000"]["sectors"], ["網通", "衛星"])
        for i in range(10):
            shard = feeds[f"market_flow_history_{i}.json"]
            self.assertEqual(shard["dates"], market["dates"])
            self.assertEqual(shard["as_of_date"], market["as_of_date"])
            self.assertEqual(set(shard["stocks"]), {t for t in rows if t.endswith(str(i))})
        stock = feeds["market_flow_history_2.json"]["stocks"]["2892"]
        self.assertEqual(stock["history"][0], [-0.25, 1, 0, 0.75])
        self.assertFalse(stock["has_kline"])
        self.assertTrue(feeds["market_flow_history_0.json"]["stocks"]["1000"]["has_kline"])

    def test_market_preserves_gaps_and_excludes_invalid_denominators(self):
        detail, master, _ = sample()
        del master["stocks"]["1003"]["shares_issued"]
        with TemporaryDirectory() as folder:
            root = Path(folder)
            paths = write_history(root, detail, master)
            for i in range(3):
                source = json.loads(paths[i].read_bytes())
                if i == 0:
                    source["tpex"]["1000"] = source["twse"]["1000"]
                elif i == 1:
                    del source["twse"]["1001"]
                else:
                    source["twse"]["1002"]["trust"] = None
                paths[i].write_text(json.dumps(source))
            feeds = build_market_feeds(root, detail, master, None)
        missing = {r["ticker"]: r["availableDays"] for r in feeds["market_flows.json"]["excluded"]}
        self.assertEqual(missing, {"1000": 19, "1001": 19, "1002": 19, "1003": 20})
        for i in range(3):
            history = feeds[f"market_flow_history_{i}.json"]["stocks"][str(1000 + i)]["history"]
            self.assertIsNone(history[i])
            self.assertEqual(history.count(None), 1)
            self.assertEqual(history[-1], [-0.25, 1.019, 0, 0.769])

    def test_market_requires_both_exchange_reports_for_exact_calendar(self):
        detail, master, _ = sample()
        with TemporaryDirectory() as folder:
            root = Path(folder)
            day = write_history(root, detail, master)[0]
            source = json.loads(day.read_bytes())
            for change in ({"date": detail["as_of_date"]}, {"tpex": {}}, {"verified_sources": {}},
                           {"source_status": {"twse": "unavailable", "tpex": "available"}}):
                day.write_text(json.dumps(dict(source, **change)))
                with self.subTest(change=change), self.assertRaises(IncompleteMarket):
                    build_market_feeds(root, detail, master, None)
            day.unlink()
            with self.assertRaises(IncompleteMarket):
                build_market_feeds(root, detail, master, None)

    def test_publication_cutoff_taipei(self):
        detail, master, daily = sample()
        for clock, source, allowed in (
            ("2026-11-27T17:59+08:00", "2026-11-27T18:00+08:00", False),
            ("2026-11-27T18:10+08:00", "2026-11-27T17:59+08:00", False),
            ("2026-11-27T18:10+08:00", "2026-11-26T18:05+08:00", False),
            ("2026-11-27T18:10+08:00", "2026-11-27T18:15+08:00", False),
            ("2026-11-27T18:10+08:00", None, False),
            ("2026-11-26T22:00+08:00", "2026-11-27T18:00+08:00", False),
            ("2026-11-27T10:00+00:00", "2026-11-27T18:00+08:00", True),
            ("2026-11-27T18:30+08:00", "2026-11-27T10:05+00:00", True),
            ("2026-11-28T08:30+08:00", "2026-11-27T17:59+08:00", True),
        ):
            with self.subTest(clock=clock, source=source), TemporaryDirectory() as folder:
                root = Path(folder)
                (root / "institutional.json").write_text(json.dumps(dict(daily, updated_at=source)))
                (root / "stock_detail.json").write_text(json.dumps(detail))
                (root / "master.json").write_text(json.dumps(master))
                write_history(root, detail, master)
                now = datetime.fromisoformat(clock)
                for entry in (publish_daily, publish):
                    self.assertEqual(bool(entry(root, now=now)), allowed)
                    for file in FEEDS:
                        self.assertEqual((root / file).exists(), allowed)
                    if allowed:
                        for filename in ("advanced_flows.json", "market_flows.json"):
                            self.assertEqual(json.loads((root / filename).read_bytes())["updated_at"], source)

    def test_no_regression_if_any_feed_newer(self):
        detail, master, daily = sample()
        for filename, key in (("institutional_compact.json", "date"),
                              ("advanced_flows.json", "as_of_date"),
                              ("flow_history.json", "as_of_date"),
                              ("market_flows.json", "as_of_date"),
                              ("market_flow_history_9.json", "as_of_date")):
            with self.subTest(filename=filename), TemporaryDirectory() as folder:
                root = Path(folder)
                (root / "institutional.json").write_text(json.dumps(daily))
                (root / "stock_detail.json").write_text(json.dumps(detail))
                (root / "master.json").write_text(json.dumps(master))
                write_history(root, detail, master)
                (root / filename).write_text(json.dumps({key: "2026-11-30"}))
                self.assertFalse(publish(root, now=datetime(2026, 12, 1)))
                self.assertEqual(json.loads((root / filename).read_bytes())[key], "2026-11-30")
                self.assertEqual(len(list(root.glob("*.json"))), 4)

    def test_atomic_publication_and_recovery(self):
        detail, master, daily = sample()
        with TemporaryDirectory() as folder:
            root = Path(folder)
            advanced = root / "advanced_flows.json"
            source = root / "institutional.json"
            stocks = root / "stock_detail.json"
            source.write_text(json.dumps(daily))
            stocks.write_text(json.dumps(detail))
            (root / "master.json").write_text(json.dumps(master))
            last = write_history(root, detail, master)[-1]
            self.assertTrue(publish(root, now=datetime(2026, 12, 1)))

            def published():
                return {name: (root / name).read_bytes() for name in FEEDS}

            first = published()
            self.assertNotIn(b"\n", first["advanced_flows.json"])
            group = json.loads(first["institutional_compact.json"])["periods"]["3d"]["tpex"]["trust"]
            self.assertEqual(group["market_cap_ranking"]["eligible_count"], 3)
            self.assertEqual(group["market_cap_ranking"]["buy"][0],
                             dict(ticker="1000", shares=1000, amount_100m=0.0001, market_cap_pct=1))
            self.assertEqual(json.loads(source.read_bytes()), daily)

            source.unlink()
            self.assertFalse(publish(root, now=datetime(2026, 12, 1)))
            daily["periods"]["1d"]["twse"]["foreign"]["complete"] = False
            source.write_text(json.dumps(daily))
            self.assertFalse(publish(root, now=datetime(2026, 12, 1)))
            self.assertEqual(published(), first)

            daily["periods"]["1d"]["twse"]["foreign"]["complete"] = True
            daily["updated_at"] = "2026-11-27T18:42+08:00"
            source.write_text(json.dumps(daily))
            previous = detail["dates_by_period"]["20"][-1]
            detail["dates_by_period"]["20"][-1] = "2026-11-30"
            stocks.write_text(json.dumps(detail))
            self.assertFalse(publish(root, now=datetime(2026, 12, 1)))
            self.assertEqual(published(), first)
            detail["dates_by_period"]["20"][-1] = previous

            for ticker in ("1000", "1001", "1002"):
                detail["stocks"][ticker]["institutional"][-1]["available"] = False
            stocks.write_text(json.dumps(detail))
            self.assertFalse(publish(root, now=datetime(2026, 12, 1)))
            self.assertEqual(published(), first)

            for ticker in ("1000", "1001", "1002"):
                detail["stocks"][ticker]["institutional"][-1].update(available=True, trust_lots=1)
            stocks.write_text(json.dumps(detail))

            raw = json.loads(last.read_bytes())
            raw["twse"]["1000"].update(trust=2000, total=1750)
            last.write_text(json.dumps(raw))
            replace = Path.replace

            def fail_replace(path, target):
                if target == root / filename:
                    raise OSError("simulated write failure")
                return replace(path, target)

            for filename in ("flow_history.json", "market_flow_history_9.json"):
                with patch.object(Path, "replace", fail_replace), self.assertRaises(OSError):
                    publish(root, now=datetime(2026, 12, 1))
                self.assertEqual(published(), first)
            self.assertTrue(publish(root, now=datetime(2026, 12, 1)))
            self.assertEqual(json.loads(advanced.read_bytes())["rows"][0]["trust"], [11_001, 966])
            self.assertEqual(json.loads((root / "market_flows.json").read_bytes())["rows"][0]["trust"],
                             [21_171, 6_066])


if __name__ == "__main__":
    unittest.main()
