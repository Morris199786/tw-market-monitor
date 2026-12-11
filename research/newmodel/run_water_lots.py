"""Exposure cap x lot rounding x what to do when a lot is too expensive (selection v2, 12 slots, adaptive exit).
Usage: python run_water_lots.py <dev.npz> <master.json> <out.json> [start]"""
import itertools, json, sys, time
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master
from selection import rule_model
from sim import simulate

START = sys.argv[4] if len(sys.argv) > 4 else "2019-01-02"
M = rule_model(D, master)
base = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60, trend_days=2, adaptive=True)
grid = dict(cap=[1.5, 1.75, 2.0, 2.5], lot_round=["floor", "round"], skip_mode=["next", "cash"], stop=[0.10, 0.15])
res = []
for v in itertools.product(*grid.values()):
    p = base | dict(zip(grid, v)); r = simulate(D, M, p, start=START); res.append(r)
json.dump(res, open(sys.argv[3], "w"))
def show(key):
    for val in grid[key]:
        rs = [r for r in res if r["params"][key] == val]
        c = np.array([r["cagr"] for r in rs]); m = np.array([r["mdd"] for r in rs])
        yrs = {y: round(np.median([r["years"][y]["ret"] for r in rs]) * 100) for y in rs[0]["years"]}
        beat = sum(all(v["ret"] > v["index"] for v in r["years"].values()) for r in rs)
        print(f"  {key}={val!s:6s} CAGR med {np.median(c)*100:5.1f} min {c.min()*100:5.1f} | MDD med {np.median(m)*100:5.1f} worst {m.min()*100:5.1f} | all years beat {beat}/{len(rs)} | {yrs}")
print("index:", {y: round(v["index"] * 100) for y, v in res[0]["years"].items()})
for k in ("cap", "lot_round", "skip_mode", "stop"): show(k)
