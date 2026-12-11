"""Compare stock pools on the development years with the same small neighbourhood grid.
Usage: python run_pools.py <dev.npz> <master.json> <out.json>"""
import itertools, json, sys, time
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from model import load, build
from sim import simulate

D = load(sys.argv[1]); master = json.load(open(sys.argv[2]))["stocks"]
assert max(D["dates"]) <= "2022-12-30"
POOLS = ["all", "tech", "tech_heat", "heat", "d500_heat"]  # heat pools use a 2026 list: lookahead
grid = dict(n=[8], stop=[0.10, 0.15], trail=[0.15, 0.20], trend_ma=[20, 60], weight=["equal"], water=["A", "C"],
            buy=["limit", "open"], cap=[1.5, 2.0], guard=[0.15])
res = []; t0 = time.time()
for pool in POOLS:
    M = build(D, pool, master, 1)
    for vals in itertools.product(*grid.values()):
        p = dict(zip(grid, vals)); p["pool"] = pool
        res.append(simulate(D, M, p))
json.dump(res, open(sys.argv[3], "w"))
print("RUNS", len(res), "seconds", round(time.time() - t0))
