"""Walk-forward LightGBM score for the VCP2 J1 ranking (see ml_j1_preregistration.md).
Retrained on the first trading day of each month on samples whose 20-day label was already known (purge 21 days).
Features are cross-sectional percentiles inside the training universe; label = next-open-to-close+20 return, percentile.
Usage: python ml_j1.py <val_fix.npz> <masks.npz from vcp2_bt.py DUMP_MASKS> <out.npz> <train: valid|elig> [last_month]"""
import sys, json, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd, lightgbm as lgb

panel, maskp, out, TRAIN = sys.argv[1:5]
LAST = sys.argv[5] if len(sys.argv) > 5 else "9999-12"
z = np.load(panel); m = np.load(maskp)
dates = [str(x) for x in z["dates"]]; T = len(dates)
C, O, H, L, V, A = (np.asarray(z[k], float) for k in ("C", "O", "H", "L", "V", "adj")); idx = np.asarray(z["index"], float)
U, valid, elig = m["U"], m["valid"], m["elig"]
univ = (valid & U) if TRAIN == "valid" else elig
df = lambda x: pd.DataFrame(x)
Ad = df(A); Vp = df(np.where(V > 0, V, np.nan)); I = pd.Series(idx)
dret = Ad / Ad.shift(1) - 1
feat = {}
for n in (5, 10, 15, 20, 60, 120): feat[f"r{n}"] = Ad / Ad.shift(n) - 1
for n in (5, 10, 20, 60): feat[f"x{n}"] = feat[f"r{n}"].sub(I / I.shift(n) - 1, axis=0)
feat["near21"] = Ad / Ad.rolling(21, min_periods=21).max()
feat["near60"] = Ad / Ad.rolling(60, min_periods=55).max()
feat["ma20"] = Ad / Ad.rolling(20, min_periods=20).mean() - 1
feat["ma60"] = Ad / Ad.rolling(60, min_periods=55).mean() - 1
feat["vr5_20"] = Vp.rolling(5, min_periods=1).mean() / Vp.rolling(20, min_periods=1).mean()
up = Vp.where(dret > 0, 0.0); dn = Vp.where(dret < 0, 0.0)
feat["upshare"] = up.rolling(20, min_periods=1).sum() / (up.rolling(20, min_periods=1).sum() + dn.rolling(20, min_periods=1).sum())
rng_ = df(np.where(H > L, H - L, np.nan)); feat["clv3"] = ((df(C) - df(L)) / rng_).rolling(3, min_periods=2).mean()
feat["vol20"] = dret.rolling(20, min_periods=18).std(); feat["vol60"] = dret.rolling(60, min_periods=40).std()
feat["maxup21"] = dret.rolling(21, min_periods=15).max()
feat["value60"] = np.log(df(np.where(V > 0, C * V, np.nan)).rolling(60, min_periods=40).median())
names = list(feat)
# percentiles inside the universe of each day (training universe for training rows; elig ∪ valid&U for scoring rows)
score_univ = valid & U
def P(x, mask): return x.where(df(mask)).rank(axis=1, pct=True).to_numpy()
Rtr = np.stack([P(feat[n], univ) for n in names], -1)            # T x K x F
Rsc = Rtr if TRAIN == "valid" else np.stack([P(feat[n], score_univ) for n in names], -1)
# label: buy next open, hold to close of t+20 (adjusted)
adjm = A / C
buy = np.full_like(A, np.nan); buy[:-1] = O[1:] * adjm[1:]
sell = np.full_like(A, np.nan); sell[:-20] = A[20:]
fwd = sell / buy - 1
y = df(fwd).where(df(univ)).rank(axis=1, pct=True).to_numpy()
PARAMS = dict(objective="regression", learning_rate=0.05, num_leaves=15, min_data_in_leaf=1000 if TRAIN == "valid" else 300,
              feature_fraction=0.7, bagging_fraction=0.7, bagging_freq=1, lambda_l2=10, verbose=-1, seed=7, num_threads=4)
score = np.full(A.shape, np.nan); imp = {}; log = []
import time; T0 = time.time()
months = sorted({d[:7] for d in dates if "2019-01" <= d[:7] <= LAST})
for mo in months:
    first = next(i for i, d in enumerate(dates) if d[:7] == mo)
    sig = first - 1                      # the first signal day of the month is the last day of the previous month; train on labels known by then
    cut = sig - 21
    rows = [i for i in range(0, cut + 1, 2) if dates[i] >= "2019-01-02"]
    if len(rows) < 60: continue
    X = Rtr[rows].reshape(-1, len(names)); t = y[rows].reshape(-1); ok = np.isfinite(t) & univ[rows].reshape(-1)
    bst = lgb.train(PARAMS, lgb.Dataset(X[ok], t[ok]), num_boost_round=150)
    for n, v in zip(names, bst.feature_importance("gain")): imp[n] = imp.get(n, 0) + v
    days = [i for i in range(len(dates)) if dates[i][:7] == mo]
    days = [sig] + days[:-1] if mo != months[-1] else [sig] + days   # signal days whose orders fall in this month
    for i in days:
        k = score_univ[i]
        if k.any(): score[i, k] = bst.predict(Rsc[i, k])
    log.append((mo, len(rows), int(ok.sum())))
    import time; print(mo, len(rows), int(ok.sum()), round(time.time() - T0, 1), flush=True)
np.savez_compressed(out, score=score)
# diagnostics: rank IC of ML vs J1 inside elig, per year
J1 = m["J1"]; res = {}
for yr in sorted({d[:4] for d in dates if d >= "2019"}):
    ics = {"ml": [], "j1": []}; tops = {"ml": [], "j1": []}
    for i in [i for i, d in enumerate(dates) if d[:4] == yr]:
        k = elig[i] & np.isfinite(fwd[i]) & np.isfinite(score[i])
        if k.sum() < 10: continue
        for nm, s in (("ml", score[i]), ("j1", J1[i])):
            ics[nm].append(pd.Series(s[k]).corr(pd.Series(fwd[i, k]), method="spearman"))
            o = np.argsort(-s[k])[:5]; tops[nm].append(np.mean(fwd[i, k][o]) - np.mean(fwd[i, k]))
    res[yr] = {nm: dict(ic=float(np.nanmean(ics[nm])) if ics[nm] else None, top5_excess=float(np.nanmean(tops[nm])) if tops[nm] else None) for nm in ics}
    print(yr, {nm: {k: (round(v, 4) if v is not None else None) for k, v in d.items()} for nm, d in res[yr].items()})
tot = sum(imp.values()) or 1
json.dump(dict(train=TRAIN, ic=res, importance={n: round(v / tot, 3) for n, v in sorted(imp.items(), key=lambda x: -x[1])}, log=log),
          open(out.replace(".npz", ".json"), "w"), indent=1)
print("importance:", ", ".join(f"{n} {v/tot*100:.0f}%" for n, v in sorted(imp.items(), key=lambda x: -x[1])[:10]))
