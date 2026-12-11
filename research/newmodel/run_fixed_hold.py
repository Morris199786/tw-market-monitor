"""Pure selection test: hold the selection-v2 top 12 for a fixed number of days, equal weight, 100% invested, no stops.
Every H days: rank at the close, buy next open, sell at the open H trading days later. Costs: fee 0.0399% each side, tax 0.3%.
Also: every pick's own H-day return (all days, overlapping) for win rate / median.
Usage: python run_fixed_hold.py <dev.npz> <master.json> <out.json> [start]"""
import json, sys
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model

START = sys.argv[4] if len(sys.argv) > 4 else "2019-01-02"
M = rule_model(D, master)
A, C, O, idx = M["adjf"], D["C"], D["O"], D["index"]
Oa = O * A / C; pool = M["pool"]
rp = M["rank_pos"]; T = len(dates); s0 = dates.index(next(d for d in dates if d >= START))
FEE, TAX = 0.000399, 0.003
out = {}
for H in (5, 10, 15):
    for confirm in (1, 3):
        nav = 1.0; inav = 1.0; pnav = 1.0; rows = []
        t = s0 - 1
        while t + 1 + H < T:
            ok = np.ones(rp.shape[1], bool)
            for c in range(confirm): ok &= (rp[t - c] <= 12)
            picks = np.where(ok & np.isfinite(Oa[t + 1]) & np.isfinite(Oa[t + 1 + H]))[0]
            e, x = t + 1, t + 1 + H
            if len(picks):
                rr = Oa[x, picks] / Oa[e, picks] - 1
                port = float(np.mean(rr)) - FEE - (FEE + TAX)
            else: rr = np.array([]); port = 0.0
            ir = idx[x - 1] / idx[t] - 1                      # index close-to-close over the same span (approx.)
            pl = pool[t] & np.isfinite(Oa[e]) & np.isfinite(Oa[x]); pr = float(np.mean(Oa[x, pl] / Oa[e, pl] - 1))
            nav *= 1 + port; inav *= 1 + ir; pnav *= 1 + pr
            rows.append(dict(date=dates[t], n=len(picks), port=port, index=ir, pool=pr, win=float(np.mean(rr > 0)) if len(rr) else None,
                             median=float(np.median(rr)) if len(rr) else None, beat_idx=float(np.mean(rr > ir)) if len(rr) else None))
            t += H
        df = pd.DataFrame(rows); df["year"] = df.date.str[:4]
        yr = df.groupby("year").apply(lambda g: pd.Series(dict(ret=np.prod(1 + g.port) - 1, index=np.prod(1 + g["index"]) - 1, pool=np.prod(1 + g.pool) - 1,
                                                               periods_beat=(g.port > g["index"]).mean(), pick_win=g.win.mean(), pick_median=g["median"].mean(),
                                                               pick_beat_idx=g.beat_idx.mean(), avg_n=g.n.mean())))
        navs = np.cumprod(1 + df.port.values); mdd = float((navs / np.maximum.accumulate(navs) - 1).min())
        yrs = len(df) * H / 245
        key = f"hold{H}_confirm{confirm}"
        out[key] = dict(cagr=nav ** (1 / yrs) - 1, index_cagr=inav ** (1 / yrs) - 1, pool_cagr=pnav ** (1 / yrs) - 1, mdd=mdd, periods_beat=float((df.port > df["index"]).mean()),
                        pick_win=float(df.win.mean()), pick_median=float(df["median"].mean()), years=yr.reset_index().to_dict("records"))
        print(f"== hold {H}d, confirm {confirm}: CAGR {out[key]['cagr']*100:5.1f}% (index {out[key]['index_cagr']*100:4.1f}%, pool {out[key]['pool_cagr']*100:4.1f}%) MDD {mdd*100:5.1f}% | periods beat index {out[key]['periods_beat']*100:.0f}% | picks win {out[key]['pick_win']*100:.0f}% median {out[key]['pick_median']*100:+.2f}%")
        print(yr.round(3).to_string())
json.dump(out, open(sys.argv[3], "w"), indent=1, default=float)
