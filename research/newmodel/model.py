"""Features, stock pool and score for the new model. Everything on row t uses data up to row t only."""
import json, pathlib
import numpy as np, pandas as pd

TECH = {str(i) for i in range(24, 33)}
LIQ_MIN = 5e7          # 60-day median trading value, NT$
SEASON = 120           # trading days since first appearance
JUMP = 0.22


def load(path):
    z = np.load(path)
    D = {k: z[k] for k in z.files}
    D["dates"] = [str(x) for x in D["dates"]]
    D["ticks"] = [str(x) for x in D["ticks"]]
    return D


def pct_rank(df):
    return df.rank(axis=1, pct=True, method="average")


def build(D, pool_mode="all", master=None, version=2):
    dates, ticks = D["dates"], D["ticks"]
    f = lambda a: pd.DataFrame(a, index=dates, columns=ticks)
    C, adj, V = f(D["C"]), f(D["adj"]), f(D["V"])
    idx = pd.Series(D["index"], index=dates)
    value = C * V
    med60 = value.rolling(60, min_periods=40).median()
    med20 = value.rolling(20, min_periods=15).median()
    present = C.notna()
    first = present.idxmax()
    first_pos = pd.Series([dates.index(x) for x in first], index=ticks)
    seasoned = pd.DataFrame(np.arange(len(dates))[:, None] - first_pos.values[None, :] >= SEASON, index=dates, columns=ticks)
    seasoned.loc[:, first_pos.values == 0] = True  # already trading when the data starts
    pool = (med60 >= LIQ_MIN) & seasoned & present
    if pool_mode == "tech":
        ind = {k: str(v.get("industry", "")).zfill(2) for k, v in (master or {}).items()}
        pool.loc[:, [ind.get(k) not in TECH for k in ticks]] = False

    a = adj.ffill(limit=5)
    r20 = a / a.shift(20) - 1; r60 = a / a.shift(60) - 1
    i20 = idx / idx.shift(20) - 1; i60 = idx / idx.shift(60) - 1
    ma20 = a.rolling(20, min_periods=20).mean(); ma60 = a.rolling(60, min_periods=55).mean()
    hi60 = a.rolling(60, min_periods=55).max()
    daily = adj / adj.ffill().shift(1) - 1
    jump = daily.abs().gt(JUMP).astype(float).rolling(20, min_periods=1).max().gt(0)
    vol60 = daily.rolling(60, min_periods=40).std()

    P = lambda x: pct_rank(x.where(pool))
    if version == 1:
        mom = (P(r20.sub(i20, axis=0)) + P(r60.sub(i60, axis=0))) / 2
        trend = (P(a / hi60 - 1) + P(a / ma60 - 1)) / 2
        volu = P(med20 / med60)
        score = (mom + trend + volu) / 3
        eligible = pool & score.notna() & r20.gt(0) & a.gt(ma60) & ~jump & C.notna()
    else:  # round 3: 60-day excess return, closeness to 60-day high, low volatility
        score = (P(r60.sub(i60, axis=0)) + P(a / hi60 - 1) + P(-vol60)) / 3
        eligible = pool & score.notna() & r60.gt(0) & a.gt(ma60) & ~jump & C.notna()
    rank_pct = pct_rank(score.where(pool))  # for the "rank collapse" exit
    rank_pos = score.where(eligible).rank(axis=1, ascending=False, method="first")  # 1 = best eligible
    return dict(score=score.where(eligible).to_numpy(), rank_pct=rank_pct.to_numpy(), rank_pos=rank_pos.to_numpy(), ma20=ma20.to_numpy(),
                ma60=ma60.to_numpy(), vol60=vol60.to_numpy(), pool=pool.to_numpy(), adjf=a.to_numpy(),
                idx_ma60=idx.rolling(60, min_periods=55).mean().to_numpy())
