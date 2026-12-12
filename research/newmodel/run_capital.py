"""Capital size 2M / 6M / 20M (and 6/8 names at 2M), v2 faster release, no cooldown, dev 2019-2022.
Usage: python run_capital.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True, cool=0)
M = rule_model(D, master); idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}
RUNS = [("2M_12", 2e6, 12), ("6M_12", 6e6, 12), ("20M_12", 2e7, 12), ("2M_8", 2e6, 8), ("2M_6", 2e6, 6), ("6M_8", 6e6, 8)]
out = {}
for nm, cap0, n in RUNS:
    for start in ("2019-01-02", "2019-07-01"):
        r = simulate(D, M, {**P, "capital": cap0, "n": n}, start=start, record=True)
        nav = np.array(r["nav"], float); ds = r["dates"]; dl = r["daily"]
        L = np.array([x["gross"] for x in dl]) / nav; cnt = np.array([x["n"] for x in dl]); E = np.array([x.get("E", 0) for x in dl])
        mon = {}
        for k, d in enumerate(ds): mon.setdefault(d[:7], []).append(k)
        beat = sum(nav[ks[-1]] / (nav[ks[0] - 1] if ks[0] else nav[0]) > idx[di[ds[ks[-1]]]] / idx[di[ds[ks[0]]] - 1] for ks in mon.values())
        B = [t for t in r["trades"] if t["side"] == "buy" and t["reason"] == "entry" and t.get("want")]
        hi = E >= 1.25
        out[f"{nm}_{start}"] = dict(cagr=round(r["cagr"] * 100, 1), mdd=round(r["mdd"] * 100, 1), months_beat=int(beat), months=len(mon),
            years={y: round(v["ret"] * 100, 1) for y, v in r["years"].items()}, final_wan=round(nav[-1] / 1e4),
            avg_names=round(float(cnt.mean()), 1), names_hi=round(float(cnt[hi].mean()), 1), avgL=round(float(L.mean()) * 100), L_hi=round(float(L[hi].mean()) * 100),
            slot_wan_median=round(float(np.median([t["want"] for t in B])) / 1e4, 1), planned_over_want=round(sum(t["planned"] for t in B) / sum(t["want"] for t in B) * 100, 1),
            one_lot_buys=round(np.mean([t["shares"] == 1000 for t in B]) * 100), skip_lot=sum(t["side"] == "skip_lot" for t in r["trades"]), entries=len(B),
            fee_pct=round(r["costs"]["fee"] / cap0 * 100, 1))
        print(nm, start, out[f"{nm}_{start}"], flush=True)
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
