"""(1) Does a higher rank at entry do better? (2) Effect of whole-lot rounding alone on position size. Dev 2019-2022.
Usage: python rank_lot_check.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True)
M = rule_model(D, master); adjf = M["adjf"]; C = D["C"]; di = {d: i for i, d in enumerate(dates)}; tj = {t: j for j, t in enumerate(D["ticks"])}
idx = np.asarray(D["index"], float)
out = {}
for lr in ("round", "floor"):
    r = simulate(D, M, {**P, "lot_round": lr}, start="2019-01-02", record=True)
    dl = r["daily"]; ds = r["dates"]; kd = {d: k for k, d in enumerate(ds)}
    # rebuild round trips: entry buy -> day the ticker leaves holdings
    rows = []
    for t in r["trades"]:
        if t["side"] != "buy" or t["reason"] != "entry" or t.get("want") is None: continue
        j = tj[t["ticker"]]; k = kd[t["date"]]; i = di[t["date"]]
        e = k
        while e + 1 < len(ds) and j in dl[e + 1]["hold"]: e += 1
        ex = min(e + 1, len(ds) - 1); ie = di[ds[ex]]
        a0 = t["price"] * adjf[i, j] / C[i, j]; a1 = adjf[ie, j] if np.isfinite(adjf[ie, j]) else adjf[di[ds[e]], j]
        rows.append(dict(rank=t["rank"], want=t["want"], planned=t["planned"], actual=t["gross"], price=t["price"], ret=a1 / a0 - 1,
                         idx=idx[ie] / idx[i - 1] - 1, year=t["date"][:4]))
    T = pd.DataFrame(rows)
    T["ratio"] = T.actual / T.want; lot = T.price * 1000
    out[lr] = dict(entries=len(T), sum_actual_over_want=round(T.actual.sum() / T.want.sum() * 100, 1),
                   ratio_median=round(T.ratio.median() * 100), ratio_p10=round(T.ratio.quantile(.1) * 100), ratio_p90=round(T.ratio.quantile(.9) * 100),
                   want_median=round(T.want.median() / 1e4), lot_over_want=int((lot > T.want).sum()), lot_over_want_ratio=round(T[lot > T.want].ratio.mean() * 100) if (lot > T.want).any() else None,
                   over_120=int((T.ratio > 1.2).sum()), under_80=int((T.ratio < 0.8).sum()),
                   skip_lot=sum(t["side"] == "skip_lot" for t in r["trades"]))
    if lr == "round":
        T["grp"] = pd.cut(T["rank"], [0, 3, 8, 12, 99], labels=["1-3", "4-8", "9-12", ">12"])
        out["by_rank"] = {str(g): dict(n=len(x), win=round((x.ret > 0).mean() * 100), avg=round(x.ret.mean() * 100, 1), median=round(x.ret.median() * 100, 1),
                                       excess_med=round((x.ret - x.idx).median() * 100, 1), big=round((x.ret >= .3).mean() * 100))
                          for g, x in T.groupby("grp") if len(x)}
        out["by_rank_year"] = {f"{g}_{y}": [len(x), round(x.ret.mean() * 100, 1), round(x.ret.median() * 100, 1)] for (g, y), x in T.groupby(["grp", "year"]) if len(x)}
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
print(json.dumps(out, ensure_ascii=False, indent=1))
