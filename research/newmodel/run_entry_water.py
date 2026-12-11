"""Entry-method and exposure-control tests on selection rule v2 (development years, from 2019-07-01).
Usage: python run_entry_water.py <dev.npz> <master.json> <out.json>"""
import itertools, json, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master
from selection import rule_model
from sim import simulate

M = rule_model(D, master)
base = dict(n=8, weight="equal", pool="all", guard=0.15)
nb = dict(stop=[0.10, 0.15], trail=[0.15, 0.20], trend_ma=[20, 60], cap=[1.5, 2.0])
entry = {"limit-1%": dict(buy="limit", limit_pct=-0.01), "limit0%": dict(buy="limit", limit_pct=0.0),
         "limit3%": dict(buy="limit", limit_pct=0.03), "limit5%": dict(buy="limit", limit_pct=0.05),
         "limit7%": dict(buy="limit", limit_pct=0.07), "open": dict(buy="open")}
water = {"C": dict(water="C"), "C_fast": dict(water="C", smooth=1, step=0.5),
         "C_floor1.0": dict(water="C", floor=1.0), "C_fast_floor1.0": dict(water="C", smooth=1, step=0.5, floor=1.0),
         "BR": dict(water="BR"), "IDX20": dict(water="IDX20")}
res = []; t0 = time.time()
for en, e in entry.items():          # stage 1: entry methods with the current exposure map
    for vals in itertools.product(*nb.values()):
        p = base | dict(zip(nb, vals)) | e | dict(water="C"); r = simulate(D, M, p, start="2019-07-01")
        r["tag"] = dict(stage="entry", entry=en, water="C"); res.append(r)
for wn, w in water.items():          # stage 2: exposure maps, entry limit3% and limit5%
    for en in ("limit3%", "limit5%"):
        for vals in itertools.product(*nb.values()):
            p = base | dict(zip(nb, vals)) | entry[en] | w; r = simulate(D, M, p, start="2019-07-01")
            r["tag"] = dict(stage="water", entry=en, water=wn); res.append(r)
json.dump(res, open(sys.argv[3], "w"))
print("RUNS", len(res), round(time.time() - t0))
