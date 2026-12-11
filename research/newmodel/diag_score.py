"""Does the score predict? Daily rank correlation with the next-open to 20-day-later excess return, and quintile returns."""
import json, sys
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from model import load, build

D = load(sys.argv[1]); master = json.load(open(sys.argv[2]))["stocks"]
M = build(D, "all", master)
dates = D["dates"]; O = pd.DataFrame(D["O"], index=dates); adj = pd.DataFrame(D["adj"], index=dates); C = pd.DataFrame(D["C"], index=dates)
ratio = adj / C
entry = (O * ratio).shift(-1)                 # buy at next open (adjusted)
exit_ = adj.shift(-20)                        # sell 20 days later at close (adjusted)
idx = pd.Series(D["index"], index=dates)
fwd = exit_ / entry - 1
fwd_ex = fwd.sub(idx.shift(-20) / idx - 1, axis=0)
score = pd.DataFrame(M["score"], index=dates)
pool = pd.DataFrame(M["pool"], index=dates)
rows = []
for i, d in enumerate(dates):
    if d < "2019-01-02" or i + 21 >= len(dates): continue
    s = score.iloc[i]; f = fwd_ex.iloc[i]; m = s.notna() & f.notna()
    pm = pool.iloc[i] & f.notna()
    if m.sum() < 20: continue
    ic = s[m].rank().corr(f[m].rank())
    q = pd.qcut(s[m].rank(method="first"), 5, labels=False)
    top10 = f[m][s[m].rank(ascending=False) <= 8].mean()
    rows.append(dict(date=d, ic=ic, q1=f[m][q == 0].mean(), q5=f[m][q == 4].mean(), top8=top10, pool_avg=f[pm].mean(), elig=f[m].mean(), n=int(m.sum())))
R = pd.DataFrame(rows); R["year"] = R.date.str[:4]
g = R.groupby("year").agg(ic=("ic", "mean"), ic_pos=("ic", lambda x: (x > 0).mean()), q1=("q1", "mean"), q5=("q5", "mean"), top8=("top8", "mean"), elig=("elig", "mean"), pool=("pool_avg", "mean"), n=("n", "mean"))
print(g.round(4).to_string())
t = R.ic.mean() / (R.ic.std() / np.sqrt(len(R) / 20))  # overlapping 20-day windows: effective n ~ len/20
print("ALL ic", round(R.ic.mean(), 4), "t(overlap-adjusted)", round(t, 2), "top8-pool", round((R.top8 - R.pool_avg).mean(), 4))
