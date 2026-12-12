"""Cooldown after exits: 20 days (current) vs none, v2 faster release, 12 names, dev 2019-2022.
Usage: python run_cool.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True)
M = rule_model(D, master); adjf = M["adjf"]; C = D["C"]; idx = np.asarray(D["index"], float)
di = {d: i for i, d in enumerate(dates)}; tj = {t: j for j, t in enumerate(D["ticks"])}
VAR = {"cool20": {}, "cool0": dict(cool=0), "cool5": dict(cool=5), "cool10": dict(cool=10)}
out = {}
for nm, pv in VAR.items():
    for start in ("2019-01-02", "2019-07-01"):
        r = simulate(D, M, {**P, **pv}, start=start, record=True)
        nav = np.array(r["nav"], float); ds = r["dates"]; dl = r["daily"]; kd = {d: k for k, d in enumerate(ds)}
        L = np.array([x["gross"] for x in dl]) / nav; cnt = np.array([x["n"] for x in dl]); E = np.array([x.get("E", 0) for x in dl])
        mon = {}
        for k, d in enumerate(ds): mon.setdefault(d[:7], []).append(k)
        beat = sum(nav[ks[-1]] / (nav[ks[0] - 1] if ks[0] else nav[0]) > idx[di[ds[ks[-1]]]] / idx[di[ds[ks[0]]] - 1] for ks in mon.values())
        # round trips with the reason of the previous exit of the same ticker
        last_exit = {}; rows = []
        for t in r["trades"]:
            if t["side"] == "sell":
                j = tj[t["ticker"]]
                if j not in dl[kd[t["date"]]]["hold"]: last_exit[t["ticker"]] = (t["date"], t["reason"])
            if t["side"] != "buy" or t["reason"] != "entry": continue
            j = tj[t["ticker"]]; k = kd[t["date"]]; i = di[t["date"]]; e = k
            while e + 1 < len(ds) and j in dl[e + 1]["hold"]: e += 1
            ie = di[ds[min(e + 1, len(ds) - 1)]]
            a0 = t["price"] * adjf[i, j] / C[i, j]; a1 = adjf[ie, j] if np.isfinite(adjf[ie, j]) else adjf[di[ds[e]], j]
            pe = last_exit.get(t["ticker"]); gap = i - di[pe[0]] if pe else None
            rows.append(dict(ret=a1 / a0 - 1, gap=gap, prev=pe[1] if pe else None))
        T = pd.DataFrame(rows)
        st = lambda x: dict(n=len(x), win=round((x.ret > 0).mean() * 100) if len(x) else None, avg=round(x.ret.mean() * 100, 1) if len(x) else None,
                            median=round(x.ret.median() * 100, 1) if len(x) else None)
        rb = T[T.gap.notna() & (T.gap <= 20)]
        hi = E >= 1.25
        out[f"{nm}_{start}"] = dict(cagr=round(r["cagr"] * 100, 1), mdd=round(r["mdd"] * 100, 1), months_beat=int(beat), months=len(mon),
            years={y: round(v["ret"] * 100, 1) for y, v in r["years"].items()}, avg_names=round(float(cnt.mean()), 1), names_hi=round(float(cnt[hi].mean()), 1),
            avgL=round(float(L.mean()) * 100), L_hi=round(float(L[hi].mean()) * 100), trades=len(T), all=st(T), rebuy20=st(rb),
            rebuy_after_stop=st(rb[rb.prev == "stop"]), rebuy_after_trend=st(rb[rb.prev == "trend"]), rebuy_within5=st(rb[rb.gap <= 5]),
            rebuy_stop_within5=st(rb[(rb.prev == "stop") & (rb.gap <= 5)]))
        print(nm, start, out[f"{nm}_{start}"], flush=True)
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
