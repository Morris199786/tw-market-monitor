"""Screen candidate stock-selection ideas on the development years (2019-2022) by their forward returns.
Every factor on row t uses data up to row t. Entry is the next day's open, exit the close h days after t.
Usage: python factor_screen.py <dev.npz> <master.json> <out.json>"""
import json, sys
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from model import load, build

D = load(sys.argv[1]); master = json.load(open(sys.argv[2]))["stocks"]
import os
assert max(D["dates"]) <= "2022-12-30" or os.environ.get("VAL") == "1"  # VAL=1 only for the one-time validation run (approved 2026-12-12)
dates, ticks = D["dates"], D["ticks"]
f = lambda a: pd.DataFrame(a, index=dates, columns=ticks)
M = build(D, "all", master, 1)
pool = f(M["pool"]).astype(bool)
C, O, H, L, V = (f(D[k]) for k in "COHLV")
adj = f(D["adj"]); a = adj.ffill(limit=5)
k = a / C                                   # adjusted per raw share
Oa, Ha, La = O * k, H * k, L * k
idx = pd.Series(D["index"], index=dates)
val = C * V
ret = a / a.shift(1) - 1
ind = pd.Series({t: str(master.get(t, {}).get("industry", "")).zfill(2) for t in ticks})

def r(n, skip=0): return a.shift(skip) / a.shift(n) - 1
ma = lambda n: a.rolling(n, min_periods=int(n * .9)).mean()
hi = lambda n: a.rolling(n, min_periods=int(n * .9)).max()
lo = lambda n: a.rolling(n, min_periods=int(n * .9)).min()
upday = ret.gt(0)

F = {}
# A. trend / momentum
F["mom_r20"] = r(20); F["mom_r60"] = r(60); F["mom_r120"] = r(120); F["mom_r120_skip20"] = r(120, 20)
F["mom_r60_skip5"] = r(60, 5)
F["near_hi60"] = a / hi(60) - 1; F["near_hi120"] = a / hi(120) - 1
F["above_ma60"] = a / ma(60) - 1; F["ma20_over_ma60"] = ma(20) / ma(60) - 1
F["trend_smooth60"] = ret.rolling(60, min_periods=55).mean() / ret.rolling(60, min_periods=55).std()  # return per unit risk
# B. reversal / pullback
F["rev_r5"] = -r(5); F["rev_r20"] = -r(20); F["rev_r1"] = -ret
F["pullback_in_uptrend"] = (-r(5)).where(r(60).gt(0) & a.gt(ma(60)))
F["dist_ma20_neg"] = -(a / ma(20) - 1)
# C. volume / attention
F["vol_surge5_60"] = V.rolling(5).mean() / V.rolling(60, min_periods=50).mean()
F["vol_surge20_60"] = val.rolling(20, min_periods=15).median() / val.rolling(60, min_periods=40).median()
F["updown_vol20"] = (V.where(upday, 0).rolling(20).sum() / V.where(~upday & ret.notna(), 0).rolling(20).sum().replace(0, np.nan))
F["obv_slope20"] = (np.sign(ret) * V).rolling(20).sum() / V.rolling(20).sum()
F["quiet_vol"] = -(V.rolling(5).mean() / V.rolling(60, min_periods=50).mean())
# D. breakout / consolidation / candle
F["range_contract"] = -((Ha.rolling(20).max() - La.rolling(20).min()) / (Ha.rolling(60, min_periods=55).max() - La.rolling(60, min_periods=55).min()))
F["breakout60_vol"] = (a >= hi(60) * 0.999).astype(float) * F["vol_surge5_60"]
F["close_loc20"] = ((C - L) / (H - L).replace(0, np.nan)).rolling(20, min_periods=15).mean()
F["gap_hold5"] = ((Oa / a.shift(1) - 1).clip(lower=0) * (a >= Oa)).rolling(5).sum()
# E. risk / lottery
F["low_vol60"] = -ret.rolling(60, min_periods=40).std()
F["low_max20"] = -ret.rolling(20).max()
ri = idx.pct_change(); mr = lambda x: x.rolling(60, min_periods=40).mean()
F["low_beta60"] = -((mr(ret.mul(ri, axis=0)) - mr(ret).mul(mr(ri), axis=0)).div(ri.rolling(60, min_periods=40).var(ddof=0), axis=0))
# F. limit-up activity
lu = (ret > 0.095).astype(float)
F["limitups20"] = lu.rolling(20).sum(); F["few_limitups20"] = -lu.rolling(20).sum() + 1e-6 * F["mom_r60"]  # tie-break so deciles exist
# G. industry momentum (industry code from today's master: mild lookahead)
def ind_mean(x):
    x = x.where(pool); g = x.T.groupby(ind).mean().T
    return pd.DataFrame({t: g[ind[t]] if ind[t] in g else np.nan for t in ticks}, index=dates)
F["ind_mom20"] = ind_mean(r(20)); F["ind_mom60"] = ind_mean(r(60))
F["rel_to_ind60"] = r(60) - F["ind_mom60"]
# H. size / liquidity
F["small_size"] = -np.log(val.rolling(60, min_periods=40).median())
F["big_size"] = np.log(val.rolling(60, min_periods=40).median())

# forward returns
fwd = {}
for h in (10, 20):
    fr = a.shift(-h) / Oa.shift(-1) - 1
    fwd[h] = fr.where(pool)
    fwd[f"i{h}"] = idx.shift(-h) / idx - 1

years = ["2019", "2020", "2021", "2022"]
SAMPLE = 5   # use every 5th day to limit overlap
rows = [d for d in dates if d >= "2019-01-02"][::SAMPLE]

def base_hit():
    """Share of pool stocks beating the index over h days, per year (the hit rate of a random pick)."""
    out = {}
    for h in (10, 20):
        y = fwd[h]; ix = fwd[f"i{h}"]
        out[h] = {yr: float(np.nanmean([(y.loc[d].dropna() > ix[d]).mean() for d in rows if d[:4] == yr and y.loc[d].notna().sum() > 50])) for yr in years}
    return out


def evaluate(x):
    x = x.where(pool).replace([np.inf, -np.inf], np.nan)
    out = {}
    for h in (10, 20):
        y = fwd[h]; ix = fwd[f"i{h}"]
        per = {yr: dict(ic=[], top=[], hit=[], med=[]) for yr in years}
        for d in rows:
            xs, ys = x.loc[d], y.loc[d]
            ok = xs.notna() & ys.notna()
            if ok.sum() < 50: continue
            xs, ys = xs[ok], ys[ok]
            ic = xs.rank().corr(ys.rank())
            q = xs.rank(pct=True); top = ys[q > 0.9]
            yr = d[:4]
            per[yr]["ic"].append(ic); per[yr]["top"].append(top.mean() - ys.mean())
            per[yr]["hit"].append((top > ix[d]).mean()); per[yr]["med"].append(top.median() - ix[d])
        out[h] = {yr: {m: float(np.nanmean(v)) if v else None for m, v in per[yr].items()} | dict(n=len(per[yr]["ic"])) for yr in years}
    return out

if __name__ == "__main__":
    res = {}
    for name, x in F.items():
        res[name] = evaluate(x)
        s = res[name]
        line = " ".join(f"{yr[2:]}:{s[20][yr]['top']*100:+5.1f}/{s[20][yr]['hit']*100:3.0f}%" if s[20][yr]["top"] is not None else f"{yr[2:]}:  n/a" for yr in years)
        print(f"{name:20s} IC20 {np.mean([s[20][y]['ic'] for y in years if s[20][y]['ic'] is not None]):+.3f} | top10% excess/hit {line}", flush=True)
    json.dump(res, open(sys.argv[3], "w"), indent=1)
