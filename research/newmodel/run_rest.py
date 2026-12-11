"""Backtest 'strong, then resting' entry conditions against selection v2 (12 slots, adaptive exit; from 2019-07-01).
Usage: python run_rest.py <dev.npz> <master.json> <out.json>"""
import itertools, json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, C, H, L, a, D, master
from selection import rule_model
from model import with_score
from sim import simulate

v2 = rule_model(D, master)
P = lambda x: x.where(pool).rank(axis=1, pct=True)
mom = P(F["mom_r120_skip20"]); cl = P(F["close_loc20"])
r15 = a / a.shift(15) - 1; range15 = a.rolling(15).max() / a.rolling(15).min() - 1; m20 = a.rolling(20, min_periods=18).mean()
jump = (a / a.shift(1) - 1).abs().gt(0.22).astype(float).rolling(20, min_periods=1).max().gt(0)
ok = ~jump & C.notna() & (mom >= 0.7)
flat = (r15 >= -0.05) & (r15 <= 0.05)
def mk(elig, score): return dict(with_score(v2, score, (mom + cl) / 2, elig), ma10=v2["ma10"], cl5=v2["cl5"])
S = {"v2": v2,
     "C rest+MA20, rank by close strength": mk(ok & flat & (a > m20), cl),
     "F rest+tight+MA20, rank by close strength": mk(ok & flat & (range15 < 0.12) & (a > m20), cl),
     "C rest+MA20, rank by trend": mk(ok & flat & (a > m20), mom)}
base = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60, trend_days=2, adaptive=True)
res = []
for sn, M in S.items():
    for stop, cap in itertools.product([0.10, 0.15], [1.5, 2.0]):
        r = simulate(D, M, base | dict(stop=stop, cap=cap), start="2019-07-01"); r["tag"] = sn; res.append(r)
json.dump(res, open(sys.argv[3], "w"))
for sn in S:
    rs = [r for r in res if r["tag"] == sn]
    c = np.array([r["cagr"] for r in rs]); m = np.array([r["mdd"] for r in rs])
    yrs = {y: round(np.median([r["years"][y]["ret"] for r in rs]) * 100) for y in ["2019", "2020", "2021", "2022"]}
    print(f"{sn:42s} CAGR {np.median(c)*100:5.1f} min {c.min()*100:5.1f} | MDD {np.median(m)*100:5.1f} | {yrs} trips {np.median([r['round_trips'] for r in rs]):.0f}")
