"""Backtest new selection ideas with the same trading rules (development years, from 2019-07-01 when every score exists).
Usage: python run_selection.py <dev.npz> <master.json> <ml_scores.npz> <out.json>"""
import itertools, json, sys, time, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, D, master, C, H, L, adj, dates, ticks
from model import build, with_score
from sim import simulate

base = build(D, "all", master, 1)
P = lambda x: x.where(pool).rank(axis=1, pct=True)
a = adj.ffill(limit=5); daily = a / a.shift(1) - 1
nojump = ~daily.abs().gt(0.22).astype(float).rolling(20, min_periods=1).max().gt(0) & C.notna()
mom = P(F["mom_r120_skip20"]); cl = P(F["close_loc20"])
ml = pd.DataFrame(np.load(sys.argv[3])["score"], index=dates, columns=ticks)
S = {
    "v1_old": base,
    "rule_trend_close": with_score(base, cl, (mom + cl) / 2, nojump & mom.ge(0.7)),
    "ml_lgbm": with_score(base, ml, ml, nojump & ml.notna()),
    "hybrid": with_score(base, (P(ml) + cl) / 2, (P(ml) + mom + cl) / 3, nojump & mom.ge(0.7) & ml.notna()),
}
grid = dict(n=[8], stop=[0.10, 0.15], trail=[0.15, 0.20], trend_ma=[20, 60], weight=["equal"], water=["A", "C"],
            buy=["limit", "open"], cap=[1.5, 2.0], guard=[0.15])
res = []; t0 = time.time()
for sel, M in S.items():
    for vals in itertools.product(*grid.values()):
        p = dict(zip(grid, vals)); p["pool"] = "all"
        r = simulate(D, M, p, start="2019-07-01"); r["params"]["sel"] = sel; res.append(r)
json.dump(res, open(sys.argv[4], "w"))
print("RUNS", len(res), round(time.time() - t0))
