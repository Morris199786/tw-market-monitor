"""Max holdings 6/8/10/12/14 under v2 faster release (dev 2019-2022). Usage: python run_nslots.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True)
M = rule_model(D, master); idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}
out = {}
import os
NS = json.loads(os.environ.get("NS", "[6, 8, 10, 12, 14]")); EX = json.loads(os.environ.get("EX", "{}"))
for n in NS:
    for start in ("2019-01-02", "2019-07-01"):
        r = simulate(D, M, {**P, "n": n, **({"depth": 12 / n} if EX.get("depth12") else {})}, start=start, record=True)
        nav = np.array(r["nav"], float); ds = r["dates"]; dl = r["daily"]
        L = np.array([x["gross"] for x in dl]) / nav; cnt = np.array([x["n"] for x in dl]); E = np.array([x.get("E", 0) for x in dl])
        mon = {}
        for k, d in enumerate(ds): mon.setdefault(d[:7], []).append(k)
        beat = sum(nav[ks[-1]] / (nav[ks[0] - 1] if ks[0] else nav[0]) > idx[di[ds[ks[-1]]]] / idx[di[ds[ks[0]]] - 1] for ks in mon.values())
        hi = E >= 1.25
        out[f"n{n}_{start}"] = dict(cagr=round(r["cagr"] * 100, 1), mdd=round(r["mdd"] * 100, 1), months_beat=int(beat), months=len(mon),
            years={y: round(v["ret"] * 100, 1) for y, v in r["years"].items()}, avg_names=round(float(cnt.mean()), 1),
            avg_names_hi=round(float(cnt[hi].mean()), 1), avgL=round(float(L.mean()) * 100), L_hi=round(float(L[hi].mean()) * 100),
            full_days_hi=round(float((cnt[hi] >= n).mean()) * 100), trades=r["round_trips"], hold=round(r["hold_mean"], 1))
        print(n, start, out[f"n{n}_{start}"], flush=True)
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
