"""Why did the selection edge fade in 2023-24? Factor IC, rank buckets, momentum premium, stop-hit rate and index concentration
by year, 2019-2024 (validation panel; diagnosis only, no parameter is changed).  Usage: VAL=1 python diag_val.py <val.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from scipy.stats import spearmanr
M2 = rule_model(D, master, jump_th=0); M3 = rule_model(D, master, jump_th=0, mom_w=0.5, same_exit=True)
adj = M2["adjf"]; pool = M2["pool"]; O, C, H, L = D["O"], D["C"], D["H"], D["L"]; adjO = O * adj / C; adjL = L * adj / C
A = pd.DataFrame(adj); mom = (A.shift(20) / A.shift(120) - 1).to_numpy()
cl = (pd.DataFrame((C - L) / np.where(H - L > 0, H - L, np.nan))).rolling(20).mean().to_numpy()
idx = np.asarray(D["index"], float); T = len(dates); h = 20
s = next(i for i, d in enumerate(dates) if d >= "2019-01-02")
R = {}
for i in range(s, T - h - 1, 5):
    y = dates[i][:4]; r = R.setdefault(y, dict(ic_mom=[], ic_cl=[], ic_cl_elig=[], top_mom=[], b={k: [] for k in ("1-5", "6-10", "11-20", "21-40")}, b3={k: [] for k in ("1-5", "6-10", "11-20", "21-40")}, stop=[], stop_pool=[], idx_vs_pool=[]))
    f = adj[i + h] / adjO[i + 1] - 1; ok = pool[i] & np.isfinite(f) & np.isfinite(mom[i]) & np.isfinite(cl[i])
    if ok.sum() < 50: continue
    pm = f[ok].mean()
    r["ic_mom"].append(spearmanr(mom[i][ok], f[ok])[0]); r["ic_cl"].append(spearmanr(cl[i][ok], f[ok])[0])
    el = ok & (pd.Series(mom[i][ok]).rank(pct=True).reindex(range(0)).empty or True)
    q = np.nanpercentile(mom[i][ok], 70); el = ok & (mom[i] >= q)
    r["ic_cl_elig"].append(spearmanr(cl[i][el], f[el])[0])
    r["top_mom"].append(f[el].mean() - pm)
    for MM, key in ((M2, "b"), (M3, "b3")):
        rp = MM["rank_pos"][i]
        for k in r[key]:
            a, b = map(int, k.split("-")); sel = (rp >= a) & (rp <= b) & np.isfinite(f)
            if sel.any(): r[key][k].append(f[sel].mean() - pm)
    lowmin = np.nanmin(adjL[i + 1: i + h + 1], 0) / adjO[i + 1] - 1
    sel = (M2["rank_pos"][i] <= 12) & np.isfinite(lowmin); r["stop"].append((lowmin[sel] <= -0.10).mean())
    r["stop_pool"].append((lowmin[ok] <= -0.10).mean())
    r["idx_vs_pool"].append((idx[i + h] / idx[i] - 1) - pm)
m = lambda v: round(float(np.nanmean(v)) * 100, 2)
out = {y: dict(ic_mom=m(r["ic_mom"]), ic_cl=m(r["ic_cl"]), ic_cl_in_top30mom=m(r["ic_cl_elig"]), top30mom_vs_pool_20d=m(r["top_mom"]),
               v2_rank_vs_pool_20d={k: m(v) for k, v in r["b"].items()}, v3_rank_vs_pool_20d={k: m(v) for k, v in r["b3"].items()},
               top12_hit_minus10_within20d=m(r["stop"]), pool_hit_minus10_within20d=m(r["stop_pool"]), index_minus_pool_20d=m(r["idx_vs_pool"]),
               ic_mom_pos_share=m(np.array(r["ic_mom"]) > 0)) for y, r in R.items()}
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
for y, v in out.items(): print(y, v)
