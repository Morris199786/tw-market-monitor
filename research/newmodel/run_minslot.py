"""Minimum slot size as a share of equity (fewer, larger positions when the water level is low). Dev 2019-2022.
Usage: python run_minslot.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True, cool=0)
M = rule_model(D, master); out = {}
for cap0 in (2e6, 6e6, 2e7):
    for fr in (None, 0.0, 0.05, 0.10, 0.15, 0.20):
        if cap0 != 6e6 and fr not in (None, 0.0, 0.10, 0.15): continue
        for start in ("2019-01-02", "2019-07-01"):
            pv = {} if fr is None else {"min_slot_frac": fr} if fr > 0 else {"min_slot": 1}
            r = simulate(D, M, {**P, "capital": cap0, **pv}, start=start, record=True)
            nav = np.array(r["nav"]); L = np.array([x["gross"] for x in r["daily"]]) / nav; E = np.array([x.get("E", 0) for x in r["daily"]])
            k = f"{int(cap0/1e4)}萬_{'30萬固定' if fr is None else fr}_{start}"
            out[k] = dict(cagr=round(r["cagr"] * 100, 1), mdd=round(r["mdd"] * 100, 1), years={y: round(v["ret"] * 100) for y, v in r["years"].items()},
                          avgL=round(L.mean() * 100), L_mid=round(L[(E > 0) & (E < 1.25)].mean() * 100), L_hi=round(L[E >= 1.25].mean() * 100))
            print(k, out[k], flush=True)
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
