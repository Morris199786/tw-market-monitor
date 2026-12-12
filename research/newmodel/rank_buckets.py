"""Pure selection power by daily rank (no trading rules): forward 5/10/20-day returns of rank 1-5, 6-10, 11-15, 16-20.
Entry at next day's open (adjusted), exit at the close h days later. Dev 2019-2022 only.
Usage: python rank_buckets.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
M = rule_model(D, master); rp = M["rank_pos"]; adj = M["adjf"]; pool = M["pool"]
O, C = D["O"], D["C"]; adjO = O * adj / C                     # adjusted open
idx = np.asarray(D["index"], float); T = len(dates)
s = next(i for i, d in enumerate(dates) if d >= "2019-01-02")
G = [(1, 5), (6, 10), (11, 15), (16, 20)]
rows = []
for h in (5, 10, 20):
    for i in range(s, T - h - 1):
        e = adjO[i + 1]; x = adj[i + h]; f = x / e - 1
        okp = pool[i] & np.isfinite(f); pm = np.nanmean(f[okp]); im = idx[i + h] / idx[i] - 1
        for a, b in G:
            sel = (rp[i] >= a) & (rp[i] <= b) & np.isfinite(f)
            for v in f[sel]: rows.append((h, dates[i][:4], f"{a}-{b}", v, v - im, v - pm))
X = pd.DataFrame(rows, columns=["h", "year", "grp", "ret", "ex_idx", "ex_pool"])
agg = lambda g: dict(n=len(g), avg=round(g.ret.mean() * 100, 2), median=round(g.ret.median() * 100, 2), win=round((g.ret > 0).mean() * 100),
                     ex_idx_avg=round(g.ex_idx.mean() * 100, 2), beat_idx=round((g.ex_idx > 0).mean() * 100), ex_pool_avg=round(g.ex_pool.mean() * 100, 2),
                     beat_pool=round((g.ex_pool > 0).mean() * 100), big=round((g.ret >= 0.2).mean() * 100, 1))
out = {f"h{h}": {grp: agg(g) for grp, g in X[X.h == h].groupby("grp")} for h in (5, 10, 20)}
out["by_year_h20"] = {f"{y}_{grp}": agg(g) for (y, grp), g in X[X.h == 20].groupby(["year", "grp"])}
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
for k, v in out.items():
    print(k)
    for g, a in v.items(): print("  ", g, a)
