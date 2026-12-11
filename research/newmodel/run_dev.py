"""Run the development grid (2019-01-02 .. 2022-12-30)."""
import itertools, json, sys, time
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from model import load, build
from sim import simulate

D = load(sys.argv[1]); master = json.load(open(sys.argv[2]))["stocks"]; out = sys.argv[3]
assert max(D["dates"]) <= "2022-12-30", "development panel must stop at 2022-12-30"
VERSION = int(sys.argv[4]) if len(sys.argv) > 4 else 2
models = {m: build(D, m, master, VERSION) for m in ("all", "tech")}
grid = dict(n=[8], stop=[0.10, 0.15], trail=[0.15, 0.20], trend_ma=[20, 60], weight=["equal", "invvol"],
            water=["A", "B", "C"], pool=["all", "tech"], buy=["limit"], cap=[2.0, 2.5], guard=[0.10, 0.15])
res = []; t0 = time.time()
keys = list(grid)
for vals in itertools.product(*grid.values()):
    p = dict(zip(keys, vals))
    r = simulate(D, models[p["pool"]], p); res.append(r)
for pool in ("all", "tech"):  # index-MA control with a middle setting
    p = dict(n=8, stop=0.15, trail=0.20, trend_ma=60, weight="equal", water="IDX", pool=pool, buy="open")
    res.append(simulate(D, models[pool], p))
json.dump(res, open(out, "w"))
print("RUNS", len(res), "seconds", round(time.time() - t0))
