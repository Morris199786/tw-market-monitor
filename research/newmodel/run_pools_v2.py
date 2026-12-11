"""Pool comparison for v2 with the faster defense release (dev 2019-2022 only).
Usage: python run_pools_v2.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True)
ind = {k: str(v.get("industry", "")).zfill(2) for k, v in master.items()}
idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}
out = {}
for pm in ("all", "tech", "tech_heat"):
    M = rule_model(D, master, pool_mode=pm)
    out[pm] = {"pool_size": int(np.median(M["pool"][di["2019-01-02"]:].sum(1)))}
    for cap in (1.75, 2.0):
        for start in ("2019-01-02", "2019-07-01"):
            r = simulate(D, M, {**P, "cap": cap}, start=start, record=True)
            nav = np.array(r["nav"], float); ds = r["dates"]
            mon = {}
            for k, d in enumerate(ds): mon.setdefault(d[:7], []).append(k)
            beat = 0; prev = None
            for m, ks in mon.items():
                a = nav[ks[0] - 1] if ks[0] > 0 else nav[0]; ia = idx[di[ds[ks[0] - 1]]] if ks[0] > 0 else idx[di[ds[0]] - 1]
                beat += nav[ks[-1]] / a - 1 > idx[di[ds[ks[-1]]]] / ia - 1
            w = [k for k, d in enumerate(ds) if "2021-04-01" <= d <= "2021-07-31"]
            ship = [t for t in r["trades"] if t["side"] == "buy" and ind.get(t["ticker"]) == "15"]
            out[pm][f"cap{cap}_{start}"] = dict(cagr=round(r["cagr"] * 100, 1), mdd=round(r["mdd"] * 100, 1), months_beat=int(beat), months=len(mon),
                years={y: [round(v["ret"] * 100, 1), round(v["index"] * 100, 1)] for y, v in r["years"].items()},
                apr_jul_2021=round((nav[w[-1]] / nav[w[0] - 1] - 1) * 100, 1), idx_apr_jul_2021=round((idx[di[ds[w[-1]]]] / idx[di[ds[w[0] - 1]]] - 1) * 100, 1),
                shipping_buys=len(ship), delist_exits=sum(t["side"] == "sell" and t["reason"] == "delist" for t in r["trades"]))
            print(pm, cap, start, out[pm][f"cap{cap}_{start}"], flush=True)
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
