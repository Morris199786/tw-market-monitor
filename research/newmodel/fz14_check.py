"""Is FZ14 reasonable when exposure is below 25%? Development years only (2019-2022).
1) Why exposure is low each day: FZ14 defense, FZ14 score mapping, drawdown guard, or positions not filled.
2) FZ14 score / level vs the index over the next 5 / 20 / 60 days.
3) Low-exposure episodes: what the index did during and after.
Usage: python fz14_check.py <dev.npz> <master.json> <vcpz_dir> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate, WATER, water_map, SMOOTH

sig = {}
for p in ("p2019_2020", "p2021_2022"):
    sig.update({k: v for k, v in json.load(open(f"{sys.argv[3]}/{p}/fz14_research_signals.json")).items() if k <= "2022-12-30"})
M = rule_model(D, master)
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60, trend_days=2,
         adaptive=True, stop=0.10, cap=2.0)
r = simulate(D, M, P, start="2019-01-02", record=True)
nav = np.array(r["nav"]); dl = r["daily"]; ds = r["dates"]; di = {d: i for i, d in enumerate(dates)}
idx = pd.Series(D["index"], index=dates); fz = pd.Series(D["fz14"], index=dates)
ma20 = idx.rolling(20).mean(); ma60 = idx.rolling(60).mean(); hi60 = idx.rolling(60).max()
fwd = {h: idx.shift(-h) / idx - 1 for h in (5, 20, 60)}

# 1) reconstruct the exposure decision of each close (same rules as sim.py)
defense = False; good = 0; rows = []
for k, d in enumerate(ds):
    i = di[d]; s = fz.iloc[i]; s5 = float(np.mean(fz.iloc[max(0, i - SMOOTH + 1): i + 1]))
    if s >= 70: defense, good = True, 0
    elif defense:
        good = good + 1 if s < 50 else 0
        if good >= 3: defense = False
    mapped = WATER["C"][4] if defense else water_map(s5, "C")
    L_next = dl[k + 1]["gross"] / nav[k + 1] if k + 1 < len(ds) else np.nan     # exposure held after acting on this close
    rows.append(dict(date=d, fz=s, fz5=s5, level=sig.get(d, {}).get("level"), defense=defense, guard=bool(dl[k]["guard"]), mapped=min(mapped, P["cap"]),
                     E=dl[k].get("E", np.nan), L=L_next, n=dl[k]["n"], idx=idx.iloc[i], above20=idx.iloc[i] > ma20.iloc[i], above60=idx.iloc[i] > ma60.iloc[i],
                     dd60=idx.iloc[i] / hi60.iloc[i] - 1, f5=fwd[5].iloc[i], f20=fwd[20].iloc[i], f60=fwd[60].iloc[i],
                     next_ret=idx.iloc[i + 1] / idx.iloc[i] - 1 if i + 1 < len(dates) else np.nan))
X = pd.DataFrame(rows)
def cause(x):
    if x.defense: return "1 FZ14 防守（分數曾 >=70，未連 3 天 <50）"
    if x.guard: return "2 帳戶回撤保護（上限 50%）"
    if x.mapped < 0.25: return "3 FZ14 分數偏高（對應水位 <25%）"
    if x.E < 0.25: return "4 水位每天最多升 25%（爬升中）"
    return "5 目標水位夠，但沒買到股票"
low = X[X.L < 0.25].copy(); low["cause"] = low.apply(cause, axis=1)
C1 = low.groupby("cause").apply(lambda g: pd.Series(dict(days=len(g), index_during=float(np.prod(1 + g.next_ret.fillna(0)) - 1), fwd20_mean=g.f20.mean(),
                                                         fwd20_up=(g.f20 > 0).mean(), above_ma20=g.above20.mean(), fz_mean=g.fz.mean(), dd60_mean=g.dd60.mean())))
allX = X.dropna(subset=["f20"])
print(f"low-exposure days {len(low)} of {len(X)} | all days: fwd20 mean {allX.f20.mean()*100:.2f}% up {(allX.f20>0).mean()*100:.0f}%")
print(C1.round(3).to_string())

# 2) FZ14 score and level vs the index afterwards
B = pd.cut(X.fz, [-1, 20, 35, 55, 70, 100, 999], labels=["<20", "20-35", "35-55", "55-70", "70-100", ">=100"])
C2 = X.groupby(B).apply(lambda g: pd.Series(dict(days=len(g), f5=g.f5.mean(), f20=g.f20.mean(), f60=g.f60.mean(), up20=(g.f20 > 0).mean(),
                                                  down5pct20=(g.f20 < -0.05).mean(), dd60=g.dd60.mean(), above60=g.above60.mean())))
C3 = X.groupby("level").apply(lambda g: pd.Series(dict(days=len(g), fz=g.fz.mean(), f5=g.f5.mean(), f20=g.f20.mean(), f60=g.f60.mean(), up20=(g.f20 > 0).mean())))
print("\nFZ14 score bucket vs index afterwards"); print(C2.round(3).to_string())
print("\nFZ14 level vs index afterwards"); print(C3.round(3).to_string())
print("\nrank correlation fz vs f20:", round(X.fz.corr(X.f20, method="spearman"), 3), "| fz vs f60:", round(X.fz.corr(X.f60, method="spearman"), 3),
      "| fz vs past dd60:", round(X.fz.corr(X.dd60, method="spearman"), 3))

# 3) low-exposure episodes (>= 5 trading days)
X["low"] = X.L < 0.25
ep = []; k = 0
while k < len(X):
    if not X.low.iloc[k]: k += 1; continue
    j = k
    while j + 1 < len(X) and X.low.iloc[j + 1]: j += 1
    if j - k + 1 >= 5:
        g = X.iloc[k:j + 1]; gl = low.set_index("date").loc[g.date]
        i0, i1 = di[g.date.iloc[0]], di[g.date.iloc[-1]]
        ep.append(dict(start=g.date.iloc[0], end=g.date.iloc[-1], days=len(g), main_cause=gl.cause.value_counts().index[0][2:],
                       fz_start=g.fz.iloc[0], fz_max=g.fz.max(), fz_end=g.fz.iloc[-1], index_before20=idx.iloc[i0] / idx.iloc[max(0, i0 - 20)] - 1,
                       index_during=idx.iloc[min(i1 + 1, len(dates) - 1)] / idx.iloc[i0] - 1, index_after20=fwd[20].iloc[i1],
                       index_low_day=g.date.iloc[int(np.argmin(g.idx.values))], days_low_to_end=len(g) - 1 - int(np.argmin(g.idx.values))))
        k = j + 1
    else: k = j + 1
E = pd.DataFrame(ep)
pd.set_option("display.width", 250); print("\nlow-exposure episodes"); print(E.round(3).to_string())
json.dump(dict(causes=C1.reset_index().to_dict("records"), fz_buckets=C2.reset_index().to_dict("records"), levels=C3.reset_index().to_dict("records"),
               episodes=E.to_dict("records")), open(sys.argv[4], "w"), indent=1, default=float, ensure_ascii=False)
