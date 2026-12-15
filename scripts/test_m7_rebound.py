"""No-network checks for the public 0050 paper ledger. Run python scripts/test_m7_rebound.py."""
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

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

    def test_invalid_fills_are_not_posted(self):
        for change in ({"indexOpen": None}, {"indexOpen": 9999}, {"indexOpen": 10501}, {"maxShares": 0}, {"buyable": False}):
            with self.assertRaises(AssertionError):
                live.apply_rebound_order(self.account, self.pos, D1, order("rebound_buy", 5000, 90),
                                          dict(self.prices, **change), self.plan)
        self.assertEqual(self.account, {"cash": 6000000, "journal": []})
        self.assertFalse(self.pos)


if __name__=="__main__":
    unittest.main()
