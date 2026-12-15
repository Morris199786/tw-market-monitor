"""No-network checks for the public 0050 paper ledger. Run python scripts/test_m7_rebound.py."""
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from copy import deepcopy

import update_m7_live as live

D0, D1, D2 = "2026-12-14", "2026-12-15", "2026-12-16"
ETF = "0050"


def order(reason, qty, price):
    return dict(ticker=ETF, side="buy" if reason=="rebound_buy" else "sell",
                shares=qty, price=price, rebound=True, rebound_date=D0, rebound_low=10000,
                reason=reason, reason_detail={"trigger": "excess" if reason=="rebound_trim" else "failed"})


class ReboundCashLedger(unittest.TestCase):
    def setUp(self):
        self.account = {"cash": 6000000, "journal": []}
        self.pos = {}
        self.plan = dict(signal_date=D0, model_version="VC-P2", etf0050=dict(name="元大台灣50", date=D0, close=90),
                         preview={"orders": [order("rebound_buy", 5000, 90)]})
        self.quotes = {ETF: {"change": 1}}
        self.bars = {ETF: dict(open=90, high=92, low=89, close=91, volume=100000)}
        self.prices = dict(indexOpen=10400, etfOpen=90, etfClose=91, maxShares=5000, buyable=True, sellable=True, closeSellable=True)

    def test_quote_validation(self):
        def official(day, close):
            self.assertEqual((day, close), (D1, 10300))
            return 10400
        with patch.dict(sys.modules, {"taiex_open": SimpleNamespace(taiex_open=official)}):
            got = live.rebound_execution(self.plan, D1, 10300, self.quotes, self.bars)
            self.assertEqual(got, self.prices)
            legacy = live.rebound_execution({}, D1, 10300, self.quotes, self.bars)
            self.assertEqual(legacy["maxShares"], 0)
            self.assertIsNone(legacy["indexOpen"])
            down = {"0050": dict(self.bars[ETF], open=81, low=81)}
            got = live.rebound_execution(self.plan, D1, 10300, self.quotes, down)
            self.assertFalse(got["sellable"])
            self.assertTrue(got["closeSellable"])
            for bars in ({}, {ETF: dict(self.bars[ETF], volume=0)}):
                got = live.rebound_execution(self.plan, D1, 10300, self.quotes, bars)
                self.assertFalse(got["sellable"] or got["buyable"])
                self.assertIsNone(got["etfOpen"])

    def test_cash_and_partial_close_trim(self):
        a, pos = self.account, self.pos
        live.apply_rebound_order(a, pos, D1, order("rebound_buy", 5000, 90), self.prices, self.plan)
        basis = 450000 + live.fee(450000)
        self.assertAlmostEqual(a["cash"], 6000000-basis)
        self.assertEqual((pos[ETF]["principal"], pos[ETF]["accrued"]), (0, 0))
        self.assertEqual(pos[ETF]["rebound_date"], D0)
        live.apply_rebound_order(a, pos, D2, order("rebound_trim", 2000, 91), self.prices, self.plan)
        self.assertAlmostEqual(pos[ETF]["cost_basis"], basis*0.6)
        self.assertEqual(pos[ETF]["shares"], 3000)
        self.assertEqual(pos[ETF]["mark"], 90)
        sale = a["journal"][-1]
        self.assertEqual(sale["price_basis"], "close")
        self.assertEqual(sale["tax"], 182)
        self.assertAlmostEqual(sale["realized_pnl"], 182000-182-live.fee(182000)-basis*0.4)
        live.apply_rebound_order(a, pos, "2026-12-17", order("rebound_exit", 3000, 90), self.prices, self.plan)
        self.assertNotIn(ETF, pos)
        self.assertEqual(a["journal"][-1]["price_basis"], "open")
        self.assertAlmostEqual(a["cash"]-6000000, sum(x["realized_pnl"] or 0 for x in a["journal"]))

    def test_public_paper_account_round_trip(self):
        # Exercise the real CLI and the daily publication path, with only local data and no file writes.
        days = [D0, D1, D2, "2026-12-17"]
        codes = ["1101", "1102", "1103", "1104", "1105"]
        universe = {k: dict(name=k, raw_close=50, strength=dict(close=50, score=90, eligible=True,
                    near_high=.99, relative15=True, hold_score=90, vc_p2={"eligible":True})) for k in codes}
        holdings = [dict(ticker=k, name=k, shares=4000, mark=50, principal=120000, accrued=0,
                    entry_date="2026-12-10", entry_adjusted=50, tactical=False) for k in codes]
        a = dict(date=D0, status="active", cash=5600000, positions=holdings, rules={}, journal=[], curve=[])
        signals = {"2026-12-11": dict(score=75, ready=True)}
        snapshots = {}
        files = {"data/ai_m7_live.json":a, "fz14_research_signals.json":signals,
                 "data/sectors.json":{"sectors":[{"stocks":[dict(ticker=k) for k in codes]}]}}
        modules = {
            "stock_trend_history":SimpleNamespace(ensure_close_history=lambda dates:[snapshots[d] for d in dates]),
            "update_daily_k":SimpleNamespace(valid_bar=lambda bar:True),
            "taiex_open":SimpleNamespace(taiex_open=lambda day,close:10400)
        }
        with patch.dict(sys.modules,modules), patch.object(live,"read",lambda p:deepcopy(files[str(p)])), \
             patch.object(live,"write",lambda p,x:files.update({str(p):deepcopy(x)})):
            for i,day in enumerate(days):
                stock = {k:dict(open=50, high=50, low=50, price=50, change=0, volume=100000) for k in codes}
                stock[ETF] = dict(open=90, high=90, low=90, price=90, change=0, volume=100000)
                if day==D2:
                    stock[ETF].update(open=91, high=91, low=91, price=91, change=1, volume=0)
                if i==3:
                    del snapshots[D2]["stocks"][ETF]
                snapshots[day] = dict(date=day, quote_schema=2, stocks=stock)
                pool = dict(ready=True, pool="D500+heatmap", as_of_date=day, universe=len(codes), pool_year=2026,
                            cap_as_of="2025-12-31", heatmap_count=5, extra_count=0)
                files["data/stock_trend.json"] = dict(as_of_date=day, margin_strength_model=pool, margin_stocks=universe,
                    strength_model=dict(model="M7", universe=len(codes), holding_rank_version="R-full-v1"),price_mode="completed_close")
                files["data/market_monitor.json"] = {"raw":[dict(date=d,index=10300) for d in days[:i+1]]}
                signals[day] = dict(score=55, ready=True, rebound=dict(date=day, level=2, low=10000, close=10300,
                    episode=D0, state=["confirm","warning","active","active"][i]),
                    etf0050=None if day==D2 else self.plan["etf0050"] | {"date":day})
                live.run()
                a = files["data/ai_m7_live.json"]
                etf = next((p for p in a["positions"] if p["ticker"]==ETF),None)
                self.assertEqual(a["debt"],600000)
                self.assertNotIn(ETF,a["next_decision"]["core"])
                if day==D0:
                    self.assertFalse(a["journal"])
                    self.assertEqual(a["next_decision"]["preview"]["orders"][-1]["reason"],"rebound_buy")
                elif day==D1:
                    self.assertEqual(etf["principal"],0)
                    self.assertEqual(etf["rebound_date"],D0)
                    self.assertAlmostEqual(a["maintenance"],100*1000000/600000)
                elif day==D2:
                    self.assertEqual(etf["rebound_exit"],"warning")
                    self.assertEqual(etf["mark"],90)
                    self.assertEqual(len(a["journal"]),1)
                else:
                    self.assertIsNone(etf)
                    self.assertEqual([x["reason"] for x in a["journal"]],["rebound_buy","rebound_exit"])
                    self.assertEqual(a["journal"][-1]["reason_detail"]["trigger"],"warning")
                    live.run()
                    self.assertEqual(files["data/ai_m7_live.json"],a)

    def test_invalid_fills_are_not_posted(self):
        for change in ({"indexOpen": None}, {"indexOpen": 9999}, {"indexOpen": 10501}, {"maxShares": 0}, {"buyable": False}):
            with self.assertRaises(AssertionError):
                live.apply_rebound_order(self.account, self.pos, D1, order("rebound_buy", 5000, 90),
                                          dict(self.prices, **change), self.plan)
        self.assertEqual(self.account, {"cash": 6000000, "journal": []})
        self.assertFalse(self.pos)


if __name__=="__main__":
    unittest.main()
