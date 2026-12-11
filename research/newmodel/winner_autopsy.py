"""What did the chart look like before big moves? Discovery on 2019-2020, check on 2021-2022.
For each sampled day, winners = next-open -> close 20 days later >= +30%, losers <= -20%.
For each chart feature (percentile within the pool that day) report winner and loser lift in the top decile.
Usage: python winner_autopsy.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, C, O, H, L, V, a, ret, dates, Oa, idx

ma = lambda x, n: x.rolling(n, min_periods=int(n * .9)).mean()
G = dict(F)
hi60 = a.rolling(60, min_periods=55).max(); lo60 = a.rolling(60, min_periods=55).min()
G["base_tight60"] = -(hi60 / lo60 - 1)                                  # narrow 60-day range
G["base_tight20"] = -(a.rolling(20).max() / a.rolling(20).min() - 1)
G["vol_contract"] = -(ret.rolling(10).std() / ret.rolling(60, min_periods=50).std())
G["vol_dryup"] = -(V.rolling(10).mean() / V.rolling(60, min_periods=50).mean())
G["days_since_hi60"] = -(a.rolling(60, min_periods=55).apply(lambda x: len(x) - 1 - np.argmax(x), raw=True))
G["ma_stack"] = ((ma(a, 5) > ma(a, 20)).astype(float) + (ma(a, 20) > ma(a, 60)).astype(float) + (a > ma(a, 5)).astype(float))
m5, m20, m60 = ma(a, 5), ma(a, 20), ma(a, 60)
G["ma_squeeze"] = -(np.maximum(np.maximum(m5, m20), m60) / np.minimum(np.minimum(m5, m20), m60) - 1)  # averages bunched together
rng = (H - L).replace(0, np.nan)
G["lower_shadow20"] = ((np.minimum(O, C) - L) / rng).rolling(20, min_periods=15).mean()
G["upper_shadow20_neg"] = -((H - np.maximum(O, C)) / rng).rolling(20, min_periods=15).mean()
G["body_up20"] = ((C - O) / rng).rolling(20, min_periods=15).mean()
G["up_days20"] = ret.gt(0).astype(float).rolling(20).sum()
G["breakout_today"] = (a >= hi60.shift(1)).astype(float) + 1e-6 * F["vol_surge5_60"]
G["low_price"] = -np.log(C)
G["pos_in_range60"] = (a - lo60) / (hi60 - lo60)

fwd = a.shift(-20) / Oa.shift(-1) - 1
rows = [d for d in dates if d >= "2019-01-02"][::5]
COND = sys.argv[4] if len(sys.argv) > 4 else None   # e.g. mom_r120_skip20:0.3 = only the top 30% by that feature
if COND:
    cn, ct = COND.split(":"); pool = pool & G[cn].where(pool).rank(axis=1, pct=True).ge(1 - float(ct))
def lifts(period):
    ds = [d for d in rows if period[0] <= d <= period[1]]
    out = {}
    Y = fwd.loc[ds].where(pool.loc[ds])
    win = Y.ge(0.30); los = Y.le(-0.20); ok = Y.notna()
    base_w = win.sum().sum() / ok.sum().sum(); base_l = los.sum().sum() / ok.sum().sum()
    for n, x in G.items():
        q = x.loc[ds].where(pool.loc[ds]).replace([np.inf, -np.inf], np.nan).rank(axis=1, pct=True)
        top = q.gt(0.9) & ok; bot = q.le(0.1) & ok
        out[n] = dict(win_lift=float((win & top).sum().sum() / top.sum().sum() / base_w),
                      lose_lift=float((los & top).sum().sum() / top.sum().sum() / base_l),
                      win_rank=float(q.where(win).stack().mean()), excess_top=float(Y.where(top).stack().mean() - Y.stack().mean()),
                      bot_win_lift=float((win & bot).sum().sum() / max(bot.sum().sum(), 1) / base_w))
    return out, dict(base_win=base_w, base_lose=base_l, n=int(ok.sum().sum()))

A, ba = lifts(("2019-01-02", "2020-12-31")); B, bb = lifts(("2021-01-04", "2022-12-30"))
print("base 19-20", {k: round(v, 4) for k, v in ba.items()}, "| base 21-22", {k: round(v, 4) for k, v in bb.items()})
print(f"{'feature':20s} | 19-20 winLift loseLift net  excess20 | 21-22 winLift loseLift net  excess20")
order = sorted(A, key=lambda n: -(A[n]["win_lift"] - A[n]["lose_lift"]))
for n in order:
    x, y = A[n], B[n]
    print(f"{n:20s} | {x['win_lift']:5.2f} {x['lose_lift']:5.2f} {x['win_lift']-x['lose_lift']:+5.2f} {x['excess_top']*100:+5.1f}% | {y['win_lift']:5.2f} {y['lose_lift']:5.2f} {y['win_lift']-y['lose_lift']:+5.2f} {y['excess_top']*100:+5.1f}%")
json.dump(dict(discover=A, check=B, base=dict(discover=ba, check=bb)), open(sys.argv[3], "w"), indent=1)
