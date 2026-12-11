"""Big runs: how to catch the start (起漲) and when the trend turns weak (轉弱). Price/volume only.
1) Find every big up-swing (zigzag on adjusted closes, trough -> peak >= +50%).
2) Entry signals: precision (fires inside a run with >= 30% still to go), coverage, how late, forward 20-day return.
3) Exit rules applied to every entry of a reference signal: trade return, give-back from the high, exits that came too early.
Discovery 2019-2020, check 2021-2022. Usage: python swing_study.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, C, O, H, L, V, a, ret, dates, Oa, idx

T, K = a.shape
A = a.to_numpy(); PO = pool.to_numpy(); OA = Oa.to_numpy()
PERIODS = {"19-20": ("2019-01-02", "2020-12-31"), "21-22": ("2021-01-04", "2022-12-30")}
start_i = dates.index("2019-01-02")

# ---------- 1. big runs (zigzag, 25% reversal) ----------
def zigzag(x, rev=0.25):
    piv = []; mode = 0; ext_i = None
    for i, v in enumerate(x):
        if not np.isfinite(v): continue
        if ext_i is None: ext_i = i; lo_i = hi_i = i; continue
        if mode >= 0 and v > x[hi_i]: hi_i = i
        if mode <= 0 and v < x[lo_i]: lo_i = i
        if mode >= 0 and v <= x[hi_i] * (1 - rev) and hi_i != ext_i:
            piv.append(("H", hi_i)); mode = -1; lo_i = i; ext_i = hi_i
        elif mode <= 0 and v >= x[lo_i] * (1 + rev) and lo_i != ext_i:
            piv.append(("L", lo_i)); mode = 1; hi_i = i; ext_i = lo_i
    if mode == 1: piv.append(("H", hi_i))       # an unfinished run at the end of the data
    return piv

runs = []                                       # (j, trough_i, peak_i, gain)
for j in range(K):
    p = zigzag(A[:, j])
    for (t1, i1), (t2, i2) in zip(p, p[1:]):
        if t1 == "L" and t2 == "H" and i1 >= start_i - 20 and A[i2, j] / A[i1, j] - 1 >= 0.5 and PO[i1:i2 + 1, j].any():
            runs.append((j, i1, i2, A[i2, j] / A[i1, j] - 1))
in_run = np.full((T, K), -1, int)
for r, (j, i1, i2, g) in enumerate(runs): in_run[i1:i2 + 1, j] = r
print("big runs:", len(runs), "| by trough year:", pd.Series([dates[i1][:4] for _, i1, _, _ in runs]).value_counts().sort_index().to_dict(),
      "| median gain", round(float(np.median([g for *_, g in runs])) * 100), "% median days", int(np.median([i2 - i1 for _, i1, i2, _ in runs])))

# ---------- 2. entry signals ----------
ma = lambda n: a.rolling(n, min_periods=int(n * .9)).mean()
m5, m10, m20, m60 = ma(5), ma(10), ma(20), ma(60)
hi60p = a.rolling(60, min_periods=55).max().shift(1); hi120p = a.rolling(120, min_periods=110).max().shift(1)
v20 = V.rolling(20, min_periods=15).mean().shift(1)
cl1 = (C - L) / (H - L).replace(0, np.nan)
P = lambda x: x.where(pool).rank(axis=1, pct=True)
mom = P(F["mom_r120_skip20"]); clr = P(F["close_loc20"]); r20r = P(F["mom_r20"])
cross = lambda x: x & ~x.shift(1, fill_value=False)
S = {
    "brk60 新高60日": a > hi60p,
    "brk120 新高120日": a > hi120p,
    "brk60+量2倍": (a > hi60p) & (V > 2 * v20),
    "站上月線且月線上彎": cross(a > m20) & (m20 > m20.shift(5)),
    "月線穿季線": cross(m20 > m60),
    "長紅帶量(+5%,收高,量2倍)": (ret >= 0.05) & (cl1 >= 0.8) & (V >= 2 * v20),
    "跳空3%守住": (O >= C.shift(1) * 1.03) & (C >= O),
    "漲停": ret > 0.095,
    "進入中期強勢前30%": cross(mom >= 0.7),
    "20日漲幅進前10%": cross(r20r >= 0.9),
    "選股v2(強勢+收盤強)": (mom >= 0.7) & (clr >= 0.9),
    "新高60日+中期強勢": (a > hi60p) & (mom >= 0.7),
    "長紅帶量+中期強勢": (ret >= 0.05) & (cl1 >= 0.8) & (V >= 2 * v20) & (mom >= 0.7),
    "新高60日+收盤強": (a > hi60p) & (clr >= 0.7),
}
fwd20 = (a.shift(-20) / Oa.shift(-1) - 1).to_numpy()
poolmean20 = np.nanmean(np.where(PO, fwd20, np.nan), axis=1)

def entry_stats(sig, period):
    s = sig.to_numpy() & PO
    i0, i1 = dates.index(period[0]) if period[0] in dates else start_i, max(k for k, d in enumerate(dates) if d <= period[1])
    ev = []; last = {}
    for i in range(i0, min(i1 + 1, T - 1)):
        for j in np.nonzero(s[i])[0]:
            if last.get(j, -99) > i - 20: continue          # one event per stock per 20 days
            last[j] = i; ev.append((i, j))
    if not ev: return None
    good = []; ex = []; late = []
    for i, j in ev:
        r = in_run[i, j]
        if r >= 0:
            _, t1, t2, _ = runs[r]; left = A[t2, j] / OA[i + 1, j] - 1 if np.isfinite(OA[i + 1, j]) else np.nan
            good.append(left >= 0.30); late.append(A[i, j] / A[t1, j] - 1)
        else: good.append(False)
        if np.isfinite(fwd20[i, j]): ex.append(fwd20[i, j] - poolmean20[i])
    rr = [r for r in runs if period[0] <= dates[r[1]] <= period[1]]
    cov = []
    for j, t1, t2, g in rr:   # did the signal fire while the run had gained less than 25%?
        k = [i for i in range(t1, t2 + 1) if s[i, j] and A[i, j] / A[t1, j] - 1 < 0.25]
        cov.append(bool(k))
    yrs = (i1 - i0 + 1) / 245
    return dict(per_year=len(ev) / yrs, precision=float(np.mean(good)), ex20_mean=float(np.mean(ex)), ex20_median=float(np.median(ex)),
                ex20_hit=float(np.mean(np.array(ex) > 0)), coverage_early=float(np.mean(cov)) if cov else None,
                late_median=float(np.median(late)) if late else None)

base_prec = {}
for pn, per in PERIODS.items():
    i0, i1 = dates.index(per[0]), max(k for k, d in enumerate(dates) if d <= per[1])
    tot = 0; good = 0
    for i in range(i0, i1, 5):
        for j in np.nonzero(PO[i])[0]:
            tot += 1; r = in_run[i, j]
            if r >= 0 and np.isfinite(OA[i + 1, j]) and A[runs[r][2], j] / OA[i + 1, j] - 1 >= 0.30: good += 1
    base_prec[pn] = good / tot
print("random day precision:", {k: round(v * 100, 1) for k, v in base_prec.items()})
res = {"runs": len(runs), "base_precision": base_prec, "entry": {}, "exit": {}}
print(f"{'signal':26s} | {'19-20: n/yr prec  ex20 med hit cover late':44s} | 21-22: n/yr prec  ex20 med hit cover late")
for n, sig in S.items():
    st = {pn: entry_stats(sig, per) for pn, per in PERIODS.items()}; res["entry"][n] = st
    f = lambda s: f"{s['per_year']:5.0f} {s['precision']*100:4.1f}% {s['ex20_mean']*100:+5.1f} {s['ex20_median']*100:+5.1f} {s['ex20_hit']*100:3.0f}% {s['coverage_early']*100:3.0f}% {s['late_median']*100:4.0f}%"
    print(f"{n:26s} | {f(st['19-20'])} | {f(st['21-22'])}", flush=True)

# ---------- 3. exit rules on every entry of a reference signal ----------
REF = sys.argv[4] if len(sys.argv) > 4 else "新高60日+中期強勢"
cl5 = cl1.rolling(5).mean().to_numpy(); LOW = (L * (a / C)).to_numpy(); HIa = (H * (a / C)).to_numpy()
low10p = pd.DataFrame(LOW).rolling(10, min_periods=8).min().shift(1).to_numpy()
M = {n: x.to_numpy() for n, x in dict(m5=m5, m10=m10, m20=m20, m60=m60).items()}
tr = np.maximum(H - L, np.maximum((H - C.shift(1)).abs(), (L - C.shift(1)).abs()))
atr = (tr * (a / C)).rolling(14, min_periods=10).mean().to_numpy()
VV = V.to_numpy(); V20 = v20.to_numpy(); RET = ret.to_numpy(); CL1 = cl1.to_numpy()
def below(mn, days):
    def f(i, j, st):
        st["b"] = st.get("b", 0) + 1 if A[i, j] < M[mn][i, j] else 0
        return st["b"] >= days
    return f
X = {
    "移動停利10%": lambda i, j, st: A[i, j] < st["hi"] * 0.90,
    "移動停利15%": lambda i, j, st: A[i, j] < st["hi"] * 0.85,
    "移動停利20%": lambda i, j, st: A[i, j] < st["hi"] * 0.80,
    "移動停利25%": lambda i, j, st: A[i, j] < st["hi"] * 0.75,
    "跌破5日線": below("m5", 1), "跌破10日線": below("m10", 1), "跌破10日線2天": below("m10", 2),
    "跌破月線": below("m20", 1), "跌破月線2天": below("m20", 2), "跌破季線2天": below("m60", 2),
    "跌破10日最低": lambda i, j, st: A[i, j] < low10p[i, j],
    "3ATR吊燈": lambda i, j, st: A[i, j] < st["hi"] - 3 * atr[i, j],
    "收盤連5日偏弱": lambda i, j, st: cl5[i, j] < 0.3,
    "帶量長黑(-5%,量2倍)": lambda i, j, st: RET[i, j] <= -0.05 and VV[i, j] >= 2 * V20[i, j],
    "漲30%後:破10日線": lambda i, j, st: A[i, j] < (M["m10"][i, j] if st["hi"] / st["e"] >= 1.3 else M["m20"][i, j]),
    "漲30%後:停利10%否則15%": lambda i, j, st: A[i, j] < st["hi"] * (0.90 if st["hi"] / st["e"] >= 1.3 else 0.85),
}
def exit_stats(rule, period):
    s = S[REF].to_numpy() & PO
    i0, i1 = dates.index(period[0]), max(k for k, d in enumerate(dates) if d <= period[1])
    out = []; busy = {}
    for i in range(i0, i1 + 1):
        for j in np.nonzero(s[i])[0]:
            if busy.get(j, -1) >= i or i + 1 >= T or not np.isfinite(OA[i + 1, j]): continue
            e = OA[i + 1, j]; st = dict(hi=e, e=e); k = i + 1; why = "end"
            while k < T - 1 and k <= i + 120:
                if not np.isfinite(A[k, j]): k += 1; continue
                st["hi"] = max(st["hi"], A[k, j])
                if A[k, j] < e * 0.90: why = "stop"; break          # same 10% initial stop for every rule
                if rule(k, j, st): why = "rule"; break
                k += 1
            xp = OA[k + 1, j] if k + 1 < T and np.isfinite(OA[k + 1, j]) else A[k, j]
            after = np.nanmax(A[k + 1:min(T, k + 21), j]) / xp - 1 if k + 1 < T else np.nan
            out.append(dict(ret=xp / e - 1, days=k + 1 - i, give=xp / st["hi"] - 1, early=after >= 0.15, big=st["hi"] / e - 1 >= 0.3))
            busy[j] = k + 1
    df = pd.DataFrame(out)
    return dict(n=len(df), mean=df.ret.mean(), median=df.ret.median(), win=(df.ret > 0).mean(), days=df.days.mean(), give=df.give.mean(),
                early=df.early.mean(), big_capture=df[df.big].ret.mean() if df.big.any() else None)
print(f"\nexit rules on every '{REF}' entry (10% initial stop, max 120 days)")
print(f"{'rule':22s} | {'19-20: mean  med  win  days give early bigcap':44s} | 21-22")
for n, rule in X.items():
    st = {pn: exit_stats(rule, per) for pn, per in PERIODS.items()}; res["exit"][n] = st
    f = lambda s: f"{s['mean']*100:+5.1f} {s['median']*100:+5.1f} {s['win']*100:3.0f}% {s['days']:4.1f} {s['give']*100:+5.1f} {s['early']*100:3.0f}% {s['big_capture']*100:+5.1f}"
    print(f"{n:22s} | {f(st['19-20'])} | {f(st['21-22'])}", flush=True)
json.dump(res, open(sys.argv[3], "w"), indent=1, default=float)
