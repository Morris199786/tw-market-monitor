"""No-network checks for the public 00992A and legacy 0050 paper ledger. Run python scripts/test_m7_rebound.py."""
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
        self.prices = dict(date=D1,ticker=ETF,legacy0050=True,indexOpen=10400, etfOpen=90, etfClose=91, maxShares=5000, buyable=True, sellable=True, closeSellable=True)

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

    def sessions(self, days, quotes, legacy=False):
        # Real planner and publication path with offline snapshots, no writes or API calls.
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
                if legacy and day==D2:
                    stock[ETF].update(open=91, high=91, low=91, price=91, change=1, volume=0)
                if legacy and i==3:
                    del snapshots[D2]["stocks"][ETF]
                snapshots[day] = dict(date=day, quote_schema=2, stocks=stock)
                pool = dict(ready=True, pool="D500+heatmap", as_of_date=day, universe=len(codes), pool_year=2026,
                            cap_as_of="2025-12-31", heatmap_count=5, extra_count=0)
                files["data/stock_trend.json"] = dict(as_of_date=day, margin_strength_model=pool, margin_stocks=universe,
                    strength_model=dict(model="M7", universe=len(codes), holding_rank_version="R-full-v1"),price_mode="completed_close")
                files["data/market_monitor.json"] = {"raw":[dict(date=d,index=10300) for d in days[:i+1]]}
                signals[day] = dict(score=55, ready=True, rebound=dict(date=day, level=2, low=10000, close=10300,
                    episode=D0, state="confirm" if i==0 else "warning" if i==1 else "active"),
                    etf0050=None if day==D2 else self.plan["etf0050"] | {"date":day})
                if not legacy:
                    q=dict(open=15,high=15,low=15,price=15,volume=100000,change=0)
                    q.update(quotes.get(day,{}))
                    snapshots[day]["rebound_etfs"]={"00992A":q}
                    signals[day]["rebound"].update(state="watch",episode=None,low=None,first=i==0,rapid=i==0,
                       dayReturn=.04 if i==0 else 0,drawdown=-.14,wave="2026-12-11")
                    signals[day]["etf00992A"]=dict(name="主動群益科技創新",date=day,close=q["price"],low=q["low"])
                live.run()
                a=files["data/ai_m7_live.json"]
                self.assertEqual(a["debt"],600000)
                self.assertEqual(set(a["next_decision"]["core"]),set(codes))
                self.assertEqual(set(a["next_decision"]["desired"]),set(codes))
                self.assertFalse(any(o["ticker"] in codes for o in a["journal"]))
                self.assertAlmostEqual(a["maintenance"],100*1000000/600000)
                if i==len(days)-1:
                    live.run()
                    self.assertEqual(files["data/ai_m7_live.json"],a)
                yield day,a

    def test_public_paper_account_round_trip(self):
        days=[D0,D1,D2,"2026-12-17"]
        for day,a in self.sessions(days,{},legacy=True):
            etf=next((p for p in a["positions"] if p["ticker"]==ETF),None)
            if day==D0:
                self.assertFalse(a["journal"])
                # A missing new quote must never issue another 0050 preview.
                decision=a["next_decision"]
                self.assertFalse(decision["preview"]["orders"])
                # Inject a pre-upgrade, authorized 0050 decision for rollover coverage.
                del decision["etf00992A"]
                decision["preview"]["orders"]=self.plan["preview"]["orders"]
            elif day==D1:
                self.assertEqual(etf["principal"],0)
                self.assertEqual(etf["rebound_date"],D0)
            elif day==D2:
                self.assertEqual(etf["rebound_exit"],"warning")
                self.assertEqual(etf["mark"],90)
                self.assertEqual(len(a["journal"]),1)
            else:
                self.assertIsNone(etf)
                self.assertEqual([x["reason"] for x in a["journal"]],["rebound_buy","rebound_exit"])
                self.assertEqual(a["journal"][-1]["reason_detail"]["trigger"],"warning")

    def test_new_rapid_ten_days_next_open(self):
        days=[D0,D1,D2]+["2026-12-"+d for d in ("17","18","21","22","23","24","28","29","30")]
        history=dict(self.sessions(days,{D1:dict(open=15.7,high=15.7)}))
        preview=history[D0]["next_decision"]["preview"]["orders"][-1]
        self.assertEqual(preview["ticker"],"00992A")
        self.assertEqual(preview["reason_detail"]["trigger"],"rapid")
        self.assertAlmostEqual(preview["limit_price"],16.5)
        buy=history[D1]["journal"][0]
        self.assertLess(buy["shares"],preview["shares"])
        self.assertEqual(buy["shares"]%1000,0)
        self.assertLessEqual(-buy["settlement"],900000)
        self.assertEqual((buy["price"],buy["principal"],buy["tax"]),(15.7,0,0))
        self.assertEqual(len(history[days[-2]]["journal"]),1)
        sale=history[days[-1]]["journal"][1]
        self.assertEqual(sale["reason_detail"]["trigger"],"timeout")
        self.assertAlmostEqual(sale["tax"],sale["gross"]*.001)
        self.assertEqual(sale["price_basis"],"open")
        self.assertAlmostEqual(history[days[-1]]["cash"]-5600000,sale["realized_pnl"])

    def test_new_rapid_intraday_stop_on_purchase(self):
        today=dict(self.sessions([D0,D1],{D1:dict(open=16,high=16,low=14)}))[D1]
        buy,sale=today["journal"]
        self.assertEqual(sale["reason_detail"]["trigger"],"stop")
        self.assertAlmostEqual(sale["price"],14.4)
        self.assertEqual(sale["price_basis"],"intraday")
        self.assertEqual(buy["shares"],sale["shares"])
        self.assertAlmostEqual(today["cash"]-5600000,sale["realized_pnl"])
        self.assertEqual(len(today["positions"]),5)

    def test_no_open_fill_if_locked_up_or_missing(self):
        for q in (dict(open=16.5,high=16.5),dict(volume=0)):
            today=dict(self.sessions([D0,D1],{D1:q}))[D1]
            self.assertFalse(today["journal"])

    def test_gap_through_stop_fills_at_open(self):
        quotes={D1:dict(low=14,price=14,change=-1),D2:dict(open=13,high=14,low=13,price=14,change=0)}
        today=dict(self.sessions([D0,D1,D2],quotes))[D2]
        buy,sale=today["journal"]
        self.assertEqual((buy["price"],sale["price"]),(15,13))
        self.assertEqual(sale["reason_detail"]["trigger"],"stop")
        self.assertEqual(sale["price_basis"],"open")

    def test_new_feed_never_reauthorizes_legacy_or_missing_terms(self):
        p=self.plan | {"etf00992A":None}
        bar={"00992A":dict(open=15,high=15,low=15,close=15,volume=1000)}
        quotes={"00992A":{"change":0}}
        stale=live.rebound_execution(p,D1,10300,quotes,bar)
        self.assertEqual((stale["ticker"],stale["maxShares"]),("00992A",0))
        self.assertFalse(stale["buyable"])
        buy=order("rebound_buy",1000,15)
        buy.update(ticker="00992A",limit_price=16.5,reason_detail={"trigger":"confirm"})
        got=live.rebound_execution(p | {"preview":{"orders":[buy]}},D1,10300,quotes,bar)
        self.assertEqual(got["maxShares"],0)
        self.assertFalse(got["buyable"])

    def test_down_limit_stop_defers_until_sellable(self):
        quotes={D2:dict(open=13.5,high=13.5,low=13.5,price=13.5,change=-1.5),
                "2026-12-17":dict(open=13,high=13.5,low=13,price=13.5,change=0)}
        history=dict(self.sessions([D0,D1,D2,"2026-12-17"],quotes))
        self.assertEqual(len(history[D2]["journal"]),1)
        self.assertEqual(history[D2]["positions"][-1]["rebound_exit"],"stop")
        sale=history["2026-12-17"]["journal"][-1]
        self.assertEqual(sale["price"],13)
        self.assertEqual(sale["price_basis"],"open")
        self.assertEqual(sale["reason_detail"]["trigger"],"stop")

    def test_rebound_lot_and_budget(self):
        p=self.plan | dict(etf00992A={"date":D0},model_version="F-H2.5")
        buy=order("rebound_buy",1100,15)
        buy.update(ticker="00992A",reason_detail={"trigger":"confirm","budget":17000})
        quote=self.prices | dict(ticker="00992A",limitPrice=16.5,etfOpen=15,budget=17000)
        for change in (dict(budget=16500),dict(limitPrice=14.99),dict(maxShares=1000)):
            with self.assertRaises(AssertionError):
                live.apply_rebound_order(self.account,self.pos,D1,buy,quote | change,p)
        with self.assertRaises(AssertionError):
            live.apply_rebound_order(self.account,self.pos,D1,buy,quote,p | {"model_version":"VC-P2"})
        live.apply_rebound_order(self.account,self.pos,D1,buy,quote,p)
        self.assertEqual(self.pos["00992A"]["shares"],1100)

    def test_invalid_fills_are_not_posted(self):
        for change in ({"indexOpen": None}, {"indexOpen": 9999}, {"indexOpen": 10501}, {"maxShares": 0}, {"buyable": False}):
            with self.assertRaises(AssertionError):
                live.apply_rebound_order(self.account, self.pos, D1, order("rebound_buy", 5000, 90),
                                          dict(self.prices, **change), self.plan)
        self.assertEqual(self.account, {"cash": 6000000, "journal": []})
        self.assertFalse(self.pos)


if __name__=="__main__":
    unittest.main()
