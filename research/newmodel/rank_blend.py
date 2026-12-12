"""Rank monotonicity for buy-score blends (momentum weight w). Pure selection, entry next open, exit close h=20 later. Dev 2019-2022.
Usage: python rank_blend.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
O, C = D["O"], D["C"]; idx = np.asarray(D["index"], float); T = len(dates); h = 20
s = next(i for i, d in enumerate(dates) if d >= "2019-01-02")
out = {}
for w in (0.0, 0.3, 0.5, 0.7, 1.0):
    M = rule_model(D, master, mom_w=w); rp = M["rank_pos"]; adj = M["adjf"]; adjO = O * adj / C
    rows = []
    for i in range(s, T - h - 1):
        f = adj[i + h] / adjO[i + 1] - 1; im = idx[i + h] / idx[i] - 1
        g = {}
        for a, b in ((1, 5), (6, 10), (11, 15), (16, 20), (1, 10), (11, 20)):
            sel = (rp[i] >= a) & (rp[i] <= b) & np.isfinite(f)
            g[f"{a}-{b}"] = np.mean(f[sel]) if sel.any() else np.nan
            g[f"{a}-{b}_med"] = np.median(f[sel]) if sel.any() else np.nan
            g[f"{a}-{b}_win"] = np.mean(f[sel] > 0) if sel.any() else np.nan
            g[f"{a}-{b}_bi"] = np.mean(f[sel] > im) if sel.any() else np.nan
        g["d"] = dates[i]; rows.append(g)
    X = pd.DataFrame(rows); X["m"] = X.d.str[:7]; X["y"] = X.d.str[:4]
    top_beats = lambda key: X.groupby(key).apply(lambda q: q["1-10"].mean() > q["11-20"].mean()).mean()
    out[str(w)] = dict(groups={k: dict(avg=round(X[k].mean() * 100, 2), median=round(X[k + "_med"].mean() * 100, 2), win=round(X[k + "_win"].mean() * 100),
                                       beat_idx=round(X[k + "_bi"].mean() * 100)) for k in ("1-5", "6-10", "11-15", "16-20")},
                       top10_beats_11_20=dict(days=round(float((X["1-10"] > X["11-20"]).mean()) * 100), months=round(float(top_beats("m")) * 100),
                                              years=f'{int(X.groupby("y").apply(lambda q: q["1-10"].mean() > q["11-20"].mean()).sum())}/4'),
                       by_year={y: [round(q["1-10"].mean() * 100, 2), round(q["11-20"].mean() * 100, 2)] for y, q in X.groupby("y")})
    print(w, out[str(w)], flush=True)
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
