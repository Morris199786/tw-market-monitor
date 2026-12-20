"""Regression for the sector line only. All inputs are local and deterministic."""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

import sector_returns as sr


def series(rows, shares):
    sector = {"name": "test", "stocks": [{"ticker": t} for t in shares]}
    return sr.build_sector_series([sector], rows, shares)["test"]


def history(dates, **prices):
    return [{"date": d, "stocks": {k: {"price": values[i]} for k, values in prices.items()
                                   if values[i] is not None}} for i, d in enumerate(dates)]


class SectorTests(unittest.TestCase):
    def setUp(self):
        self.dates = ["2026-12-" + d for d in ("11", "14", "15", "16", "17", "18")]
        no_live_data = patch.object(sr, "holder_file", return_value=None)
        no_live_data.start()
        self.addCleanup(no_live_data.stop)

    def test_halt_and_early_change_to_registered_capital(self):
        rows = history(self.dates, **{"6870": [569, 590, 590, 531, None, None],
                                    "B": [100, 105, 105, 105, 110, 115]})
        original = deepcopy(rows)
        data = series(rows, {"6870": 118659260, "B": 29664815})
        self.assertEqual(data["returns"], [round((v/669-1)*100, 2) for v in (695,695,636,641,646)])
        self.assertIn("騰雲", data["notes_by_period"]["5"])
        self.assertEqual(rows, original)
        self.assertEqual(data["returns"], data["returns_by_period"]["5"])

    def test_split_and_window_starting_during_halt(self):
        # A 4-for-1 split with unchanged economic value, then a real price gain.
        dates = ["2026-12-" + d for d in ("16","17","18","23","28","29")]
        for first in ("16", "17"):
            dates[0] = "2026-12-" + first
            dates[1] = "2026-12-18"
            dates[2] = "2026-12-21"
            rows = history(dates, **{"6870": [531 if first=="16" else None,None,None,0,132.75,136],
                                    "B": [100]*6})
            got = series(rows, {"6870":29664815, "B":29664815})["returns"]
            self.assertEqual(got, [0,0,0,0,round((644/631-1)*100,2)])

    def test_capital_reduction(self):
        dates = ["2026-12-" + d for d in ("09","10","15","17","18","21")]
        rows = history(dates, **{"6141":[26.75,None,None,None,None,34],"B":[90]*6})
        got = series(rows, {"6141":90000000, "B":5000000})["returns"]
        self.assertEqual(got, [0]*4+[round((3510000000/(26.75*113354005+450000000)-1)*100,2)])

    def test_zero_trade_and_first_real_move(self):
        rows = history(self.dates, **{"6957":[507,497.5,496,0,446.5,443.5],"B":[100]*6})
        got = series(rows, {"6957":10, "B":10})["returns"]
        self.assertEqual(got[1], got[2])
        self.assertEqual(got[3], round((546.5/607-1)*100, 2))

    def test_unverified_gap_or_split_does_not_change_basket(self):
        for invalid in (None, 0, -1, float("nan"), float("inf"), 25):
            rows = history(self.dates, A=[100,100,invalid,100,100,100],
                           B=[100,101,102,103,104,105], C=[100]*6)
            got = series(rows, {"A":900,"B":1,"C":1})
            self.assertEqual(got["returns"], [.5,1,1.5,2,2.5])
            self.assertIn("2 檔",got["notes_by_period"]["5"])

    def test_no_fill_after_resumption_or_when_insufficient_coverage(self):
        dates = ["2026-12-" + d for d in ("16","17","18","21","28","29")]
        rows = history(dates, **{"6870":[531,None,None,None,None,132.75],"B":[100]*6})
        self.assertEqual(series(rows, {"6870":118659260,"B":1})["returns"],[0,0,0,None,0])
        rows[0]["stocks"] = {}
        self.assertEqual(series(rows, {"6870":118659260,"B":1})["returns"],[None]*5)

    def test_split_registration_and_regular_issuance(self):
        from pathlib import Path
        snapshot = {"date":"20261218","stocks":{"7734":{"total":28000000},"B":{"total":100}}}
        with patch.object(sr,"holder_file",return_value=Path("20261218.json")), \
             patch.object(Path,"read_text",return_value=json.dumps(snapshot)):
            shares={"7734":112000000,"B":101}
            self.assertEqual(sr.traded_shares(shares,"2026-12-18"),{"7734":28000000,"B":101})
            self.assertEqual(sr.traded_shares(shares,"2027-01-16"),shares)

    def test_full_data_matches_fixed_cap_returns_and_periods_are_independent(self):
        days = ["2026-12-%02d"%i for i in range(1,22)]
        rows = history(days,A=[100+i for i in range(21)], B=[200]*21, C=[100]*21)
        for n in (5,10,20):
            out = series(rows, {"A":2,"B":1,"C":1})["returns_by_period"][str(n)]
            self.assertEqual(out, [round(((540-2*n+2*i)/(540-2*n)-1)*100,2) for i in range(1,n+1)])
        rows[2]["stocks"].pop("A")
        out=series(rows, {"A":2,"B":1,"C":1})["returns_by_period"]
        self.assertEqual(out["20"],[0]*20)
        self.assertAlmostEqual(out["5"][-1],1.89)


if __name__ == "__main__":
    unittest.main()
