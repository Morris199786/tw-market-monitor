"""Combinations and conditional sorts of the single factors. Usage: same as factor_screen.py"""
import json, sys
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import warnings; warnings.filterwarnings("ignore")
from factor_screen import F, pool, evaluate, base_hit, years

P = lambda x: x.where(pool).rank(axis=1, pct=True)
def avg(*names): return sum(P(F[n]) for n in names) / len(names)
def within(cond, top, by):  # among stocks in the top `top` fraction of `cond`, rank by `by`
    return P(F[by]).where(P(F[cond]) >= 1 - top)

C = {
 "M: r120skip20": P(F["mom_r120_skip20"]),
 "M+rev: r120skip20 & rev_r20": avg("mom_r120_skip20", "rev_r20"),
 "M+rev: r60skip5 & rev_r5": avg("mom_r60_skip5", "rev_r5"),
 "M+lowvol: r120skip20 & low_vol60": avg("mom_r120_skip20", "low_vol60"),
 "M+lowmax: r60 & low_max20": avg("mom_r60", "low_max20"),
 "M+close_loc": avg("mom_r120_skip20", "close_loc20"),
 "M+rel_ind": avg("mom_r120_skip20", "rel_to_ind60"),
 "M+rev+lowmax+closeloc": avg("mom_r120_skip20", "rev_r20", "low_max20", "close_loc20"),
 "quality trend: smooth60 & close_loc & low_max": avg("trend_smooth60", "close_loc20", "low_max20"),
 "in top30% r120skip20 -> pullback (rev_r20)": within("mom_r120_skip20", 0.3, "rev_r20"),
 "in top30% r120skip20 -> low_max20": within("mom_r120_skip20", 0.3, "low_max20"),
 "in top30% r120skip20 -> close_loc20": within("mom_r120_skip20", 0.3, "close_loc20"),
 "in top30% trend_smooth60 -> rev_r5": within("trend_smooth60", 0.3, "rev_r5"),
 "in top30% rel_to_ind60 -> rev_r20": within("rel_to_ind60", 0.3, "rev_r20"),
 "in top30% ind_mom60 -> rel_to_ind60": within("ind_mom60", 0.3, "rel_to_ind60"),
 "in top30% big_size -> mom_r120_skip20": within("big_size", 0.3, "mom_r120_skip20"),
}
bh = base_hit(); print("random-pick hit rate vs index (20d):", {y: round(v * 100) for y, v in bh[20].items()})
res = {"_base_hit": bh}
for name, x in C.items():
    s = evaluate(x); res[name] = s
    for h in (10, 20):
        line = " ".join(f"{yr[2:]}:{s[h][yr]['top']*100:+5.1f}/{s[h][yr]['hit']*100:3.0f}%/{s[h][yr]['med']*100:+5.1f}" for yr in years)
        print(f"{name[:44]:44s} h{h} IC {np.mean([s[h][y]['ic'] for y in years]):+.3f} | {line}", flush=True)
json.dump(res, open(sys.argv[3], "w"), indent=1)
