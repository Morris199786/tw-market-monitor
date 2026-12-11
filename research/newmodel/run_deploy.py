"""Capital deployment tests (entry confirmation, candidate depth, number of slots) on selection rule v2.
Usage: python run_deploy.py <dev.npz> <master.json> <out.json>"""
import itertools, json, sys, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master
from selection import rule_model
from sim import simulate

M = rule_model(D, master)
base = dict(weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C")
nb = dict(stop=[0.10, 0.15], trail=[0.15, 0.20], trend_ma=[20, 60], cap=[1.5, 2.0])
dep = dict(n=[int(x) for x in (sys.argv[4] if len(sys.argv) > 4 else "8,12").split(",")], confirm=[int(x) for x in (sys.argv[5] if len(sys.argv) > 5 else "1,2,3").split(",")], depth=[1, 2] if len(sys.argv) <= 6 else [int(sys.argv[6])])
res = []; t0 = time.time()
for dv in itertools.product(*dep.values()):
    d = dict(zip(dep, dv))
    for vals in itertools.product(*nb.values()):
        r = simulate(D, M, base | d | dict(zip(nb, vals)), start="2019-07-01"); r["tag"] = d; res.append(r)
json.dump(res, open(sys.argv[3], "w"))
print("RUNS", len(res), round(time.time() - t0))
