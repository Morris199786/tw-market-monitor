"""Exit-rule tests from the swing study, on selection rule v2 with 12 slots (development years, from 2019-07-01).
Usage: python run_exits.py <dev.npz> <master.json> <out.json>"""
import itertools, json, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master
from selection import rule_model
from sim import simulate

M = rule_model(D, master)
base = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C")
nb = dict(stop=[0.10, 0.15], cap=[1.5, 2.0])
X = {"now: trail15 MA20x2": dict(trail=0.15, trend_ma=20), "now: trail15 MA60x2": dict(trail=0.15, trend_ma=60),
     "now: trail20 MA60x2": dict(trail=0.20, trend_ma=60),
     "MA10x2 (trail off)": dict(trail=0.99, trend_ma=10), "MA20x1 (trail off)": dict(trail=0.99, trend_ma=20, trend_days=1),
     "adaptive MA20->MA10": dict(trail=0.99, trend_ma=20, trend_days=1, adaptive=True),
     "adaptive MA60->MA10": dict(trail=0.99, trend_ma=60, trend_days=2, adaptive=True),
     "weak close + MA20x2": dict(trail=0.99, trend_ma=20, weak_close=True),
     "weak close + trail15 MA60": dict(trail=0.15, trend_ma=60, weak_close=True),
     "trail25 MA60x2": dict(trail=0.25, trend_ma=60)}
res = []; t0 = time.time()
for xn, x in X.items():
    for vals in itertools.product(*nb.values()):
        r = simulate(D, M, base | x | dict(zip(nb, vals)), start="2019-07-01"); r["tag"] = xn; res.append(r)
json.dump(res, open(sys.argv[3], "w"))
print("RUNS", len(res), round(time.time() - t0))
