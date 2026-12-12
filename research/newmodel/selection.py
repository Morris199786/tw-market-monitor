"""Selection rule v2: mid-term trend (120d return skipping the last 20d, top 30% of the pool),
ranked by how high the stock closes within its daily range over 20 days."""
import warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
from model import build, with_score


def rule_model(D, master, mom_top=0.3, cl_n=20, pool_mode="all", jump_th=0.22, mom_start=120, mom_skip=20, vol_mode=None, vol_n=20, vol_cut=0.8, mom_w=0.0, same_exit=False):
    from factor_screen import F, pool, C, H, L, adj
    base = build(D, pool_mode, master, 1)
    P = lambda x: x.where(pool).rank(axis=1, pct=True)
    a = adj.ffill(limit=5)
    jump = (a / a.shift(1) - 1).abs().gt(jump_th if jump_th else 9e9).astype(float).rolling(20, min_periods=1).max().gt(0)
    cl_raw = ((C - L) / (H - L).replace(0, np.nan)).rolling(cl_n, min_periods=int(cl_n * .75)).mean()
    # momentum = return from t-mom_start to t-mom_skip (default t-120 .. t-20)
    mom = P(F["mom_r120_skip20"]) if (mom_start, mom_skip) == (120, 20) else P(a.shift(mom_skip) / a.shift(mom_start) - 1)
    cl = P(cl_raw); elig = ~jump & C.notna() & mom.ge(1 - mom_top); score = cl
    if vol_mode:
        vol = P((a / a.shift(1) - 1).rolling(vol_n, min_periods=int(vol_n * .75)).std())
        if vol_mode == "bonus": score = P((cl + (1 - vol)) / 2)          # strong close and calm price action
        elif vol_mode == "excl": elig = elig & vol.le(vol_cut)           # drop the most volatile names in the pool
        elif vol_mode == "prefer_high": score = P((cl + vol) / 2)
    if mom_w: score = P((1 - mom_w) * score + mom_w * mom)   # buy ranking: blend of close location and momentum
    M = with_score(base, score, score if same_exit else (mom + cl) / 2, elig)
    M["ma10"] = a.rolling(10, min_periods=9).mean().to_numpy()
    M["cl5"] = ((C - L) / (H - L).replace(0, np.nan)).rolling(5).mean().to_numpy()
    return M
