import sys, numpy as np, warnings; warnings.filterwarnings("ignore")
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, evaluate, years, C, H, L, a, ret
P = lambda x: x.where(pool).rank(axis=1, pct=True)
cl = (C - L) / (H - L).replace(0, np.nan)
CL = {n: cl.rolling(n, min_periods=int(n*.75)).mean() for n in (5, 10, 20, 40)}
mom = {"r60s5": F["mom_r60_skip5"], "r120": F["mom_r120"], "r120s20": F["mom_r120_skip20"], "r60": F["mom_r60"], "smooth60": F["trend_smooth60"]}
for mn, m in mom.items():
    for top in (0.2, 0.3, 0.5):
        for n, c in CL.items():
            s = evaluate(P(c).where(P(m) >= 1 - top))
            print(f"{mn:8s} top{int(top*100)} cl{n:2d} | " + " ".join(f"{y[2:]}:{s[20][y]['top']*100:+5.1f}/{s[20][y]['hit']*100:3.0f}%/{s[20][y]['med']*100:+5.1f}" for y in years) + f" | h10 min-yr {min(s[10][y]['top'] for y in years)*100:+.1f}", flush=True)
