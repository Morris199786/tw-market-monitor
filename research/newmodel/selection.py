"""Selection rule v2: mid-term trend (120d return skipping the last 20d, top 30% of the pool),
ranked by how high the stock closes within its daily range over 20 days."""
import warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
from model import build, with_score


def rule_model(D, master, mom_top=0.3, cl_n=20, pool_mode="all", jump_th=0.22):
    from factor_screen import F, pool, C, H, L, adj
    base = build(D, pool_mode, master, 1)
    P = lambda x: x.where(pool).rank(axis=1, pct=True)
    a = adj.ffill(limit=5)
    jump = (a / a.shift(1) - 1).abs().gt(jump_th if jump_th else 9e9).astype(float).rolling(20, min_periods=1).max().gt(0)
    cl_raw = ((C - L) / (H - L).replace(0, np.nan)).rolling(cl_n, min_periods=int(cl_n * .75)).mean()
    mom = P(F["mom_r120_skip20"]); cl = P(cl_raw)
    M = with_score(base, cl, (mom + cl) / 2, ~jump & C.notna() & mom.ge(1 - mom_top))
    M["ma10"] = a.rolling(10, min_periods=9).mean().to_numpy()
    M["cl5"] = ((C - L) / (H - L).replace(0, np.nan)).rolling(5).mean().to_numpy()
    return M
