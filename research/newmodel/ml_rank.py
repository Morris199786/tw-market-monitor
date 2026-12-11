"""Walk-forward LightGBM ranker on the price/volume factors (development years only).
Each month the model is retrained on samples whose 20-day outcome was already known (purged by 21 trading days).
Usage: python ml_rank.py <dev.npz> <master.json> <out_scores.npz>"""
import sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd, lightgbm as lgb
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, fwd, evaluate, years, dates

names = [n for n in F if n not in ("big_size",)]          # big_size duplicates small_size
R = {n: F[n].where(pool).replace([np.inf, -np.inf], np.nan).rank(axis=1, pct=True) for n in names}
y = fwd[20].rank(axis=1, pct=True)
di = {d: i for i, d in enumerate(dates)}
def stack(ds):
    X = np.stack([np.concatenate([R[n].loc[d].values for d in ds]) for n in names], 1)
    t = np.concatenate([y.loc[d].values for d in ds]); m = np.concatenate([pool.loc[d].values for d in ds])
    return X, t, m
PARAMS = dict(objective="regression", learning_rate=0.05, num_leaves=15, min_data_in_leaf=1000, feature_fraction=0.7,
              bagging_fraction=0.7, bagging_freq=1, lambda_l2=10, verbose=-1, seed=7)
score = pd.DataFrame(np.nan, index=dates, columns=F[names[0]].columns)
months = sorted({d[:7] for d in dates if d >= "2019-07"})
imp = {}
for mo in months:
    first = next(d for d in dates if d[:7] == mo)
    cut = di[first] - 21
    train_days = [d for d in dates[:cut + 1] if d >= "2019-01-02"][::2]
    if len(train_days) < 40: continue
    X, t, m = stack(train_days); ok = m & np.isfinite(t)
    bst = lgb.train(PARAMS, lgb.Dataset(X[ok], t[ok]), num_boost_round=150)
    for n, v in zip(names, bst.feature_importance("gain")): imp[n] = imp.get(n, 0) + v
    for d in [d for d in dates if d[:7] == mo]:
        Xd = np.stack([R[n].loc[d].values for n in names], 1)
        score.loc[d] = np.where(pool.loc[d].values, bst.predict(Xd), np.nan)
    print(mo, len(train_days), flush=True)
np.savez_compressed(sys.argv[3], score=score.values, dates=np.array(dates))
s = evaluate(score)
for h in (10, 20):
    print(f"ML h{h} | " + " ".join(f"{yr[2:]}:{s[h][yr]['top']*100:+5.1f}/{s[h][yr]['hit']*100:3.0f}%/{s[h][yr]['med']*100:+5.1f} ic{s[h][yr]['ic']:+.3f}" for yr in years if s[h][yr]['top'] is not None))
tot = sum(imp.values())
print("importance:", ", ".join(f"{n} {v/tot*100:.0f}%" for n, v in sorted(imp.items(), key=lambda x: -x[1])[:12]))
