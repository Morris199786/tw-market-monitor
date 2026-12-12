"""FZ14 score bucket vs target / actual exposure and returns, plus exposure bucket vs FZ14 (cooldown-5 version, dev 2019-2022).
Usage: python fz_water_table.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True, cool=5)
M = rule_model(D, master); r = simulate(D, M, P, start="2019-01-02", record=True)
idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}; fz = np.asarray(D["fz14"], float)
nav = np.array(r["nav"], float); ds = r["dates"]; dl = r["daily"]
rows = []
for k in range(1, len(ds)):
    i = di[ds[k]]
    rows.append(dict(fz=fz[i - 1], fz5=np.mean(fz[i - 5:i]), E=dl[k - 1].get("E", np.nan), L=dl[k - 1]["gross"] / nav[k - 1],
                     r=nav[k] / nav[k - 1] - 1, ri=idx[i] / idx[i - 1] - 1))
X = pd.DataFrame(rows)
agg = lambda g: pd.Series(dict(days=len(g), share=round(len(g) / len(X) * 100), target=round(g.E.mean() * 100), actual=round(g.L.mean() * 100),
                               acct=round((np.prod(1 + g.r) - 1) * 100, 1), index=round((np.prod(1 + g.ri) - 1) * 100, 1),
                               acct_day=round(g.r.mean() * 1e4, 1), idx_day=round(g.ri.mean() * 1e4, 1), beat=round((g.r > g.ri).mean() * 100)))
fzb = pd.cut(X.fz, [-1, 20, 35, 50, 55, 60, 70, 100, 999], labels=["<20", "20-35", "35-50", "50-55", "55-60", "60-70", "70-100", ">=100"])
Lb = pd.cut(X.L, [-0.01, 0.25, 0.75, 1.25, 1.75, 9], labels=["0-25%", "25-75%", "75-125%", "125-175%", ">175%"])
out = dict(by_fz=X.groupby(fzb).apply(agg).reset_index().to_dict("records"),
           by_L=X.groupby(Lb).apply(lambda g: pd.concat([agg(g), pd.Series(dict(fz_mean=round(g.fz.mean(), 1), fz_median=round(g.fz.median(), 1),
                                                                                   fz_under50=round((g.fz < 50).mean() * 100)))])).reset_index().to_dict("records"))
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1, default=str)
for k, v in out.items():
    print(k); [print(" ", x) for x in v]
