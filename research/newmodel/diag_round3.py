"""Weakness analysis of one configuration on the development years (2019-2022).
Monthly win rate vs TAIEX, forward 10/20-day returns of bought stocks, drawdown attribution.
Usage: python diag_round3.py <dev.npz> <master.json> <out.json> [cap]"""
import json, sys
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from model import load, build
from sim import simulate

D = load(sys.argv[1]); master = json.load(open(sys.argv[2]))["stocks"]
assert max(D["dates"]) <= "2022-12-30"
cap = float(sys.argv[4]) if len(sys.argv) > 4 else 2.0
POOL = sys.argv[5] if len(sys.argv) > 5 else "all"
SEL = sys.argv[6] if len(sys.argv) > 6 else "v1"
START = "2019-07-01" if SEL != "v1" else "2019-01-02"
P = dict(n=8, stop=0.10, trail=0.15, trend_ma=20, weight="equal", water="C", pool=POOL, buy="limit", cap=cap, guard=0.15)
if len(sys.argv) > 7: P.update(json.loads(sys.argv[7]))
M = build(D, POOL, master, 1)
if SEL == "rule":  # mid-term trend (120d skipping 20d, top 30%) ranked by how high it closes in the daily range
    import pandas as pd
    from factor_screen import F, pool as fpool, C as fC, adj as fadj
    from model import with_score
    Pr = lambda x: x.where(fpool).rank(axis=1, pct=True)
    a_ = fadj.ffill(limit=5); dj = (a_ / a_.shift(1) - 1).abs().gt(0.22).astype(float).rolling(20, min_periods=1).max().gt(0)
    mom = Pr(F["mom_r120_skip20"]); cl = Pr(F["close_loc20"])
    M = with_score(M, cl, (mom + cl) / 2, ~dj & fC.notna() & mom.ge(0.7))
r = simulate(D, M, P, start=START, record=True)
dates = D["dates"]; di = {d: i for i, d in enumerate(dates)}; ti = {t: j for j, t in enumerate(D["ticks"])}
idx = D["index"]; adjf = M["adjf"]; C = D["C"]; pool = M["pool"]
nav = np.array(r["nav"]); ds = r["dates"]; i0 = di[ds[0]]; daily = r["daily"]
out = dict(params=P, years=r["years"], cagr=r["cagr"], mdd=r["mdd"])

# ---- 1. monthly
months = {}
for k, d in enumerate(ds): months.setdefault(d[:7], []).append(k)
mon = []
prev_nav, prev_idx = 6_000_000.0, idx[i0 - 1]
for m, ks in months.items():
    e = ks[-1]; rn = nav[e] / prev_nav - 1; ri = idx[i0 + e] / prev_idx - 1
    mon.append(dict(month=m, ret=rn, index=ri, excess=rn - ri, avg_exposure=float(np.mean([daily[k]["gross"] / nav[k] for k in ks]))))
    prev_nav, prev_idx = nav[e], idx[i0 + e]
by_year = {}
for x in mon:
    y = by_year.setdefault(x["month"][:4], dict(months=0, beat=0, up=0, up_beat=0, down=0, down_beat=0))
    y["months"] += 1; b = x["excess"] > 0; y["beat"] += b
    if x["index"] >= 0: y["up"] += 1; y["up_beat"] += b
    else: y["down"] += 1; y["down_beat"] += b
ex = np.array([x["excess"] for x in mon])
out["monthly"] = dict(rows=mon, by_year=by_year, excess_pct=dict(zip(["p10", "p25", "p50", "p75", "p90"], np.percentile(ex, [10, 25, 50, 75, 90]).tolist())),
                      beat_all=int((ex > 0).sum()), n=len(ex))

# ---- 2. forward returns of bought stocks (signal = prior close; panel stops 2022-12-30, so late buys are cut)
def pool_ret(i, h):
    a0, a1 = adjf[i], adjf[i + h]; ok = pool[i] & np.isfinite(a0) & np.isfinite(a1)
    return float(np.mean(a1[ok] / a0[ok] - 1))
fw = []
for t in r["trades"]:
    if t["side"] != "buy": continue
    i = di[t["date"]]; j = ti[t["ticker"]]; s = i - 1
    row = dict(date=t["date"], ticker=t["ticker"])
    fill_adj = t["price"] * adjf[i, j] / C[i, j] if np.isfinite(C[i, j]) else np.nan
    for h in (10, 20):
        if s + h >= len(dates) or not np.isfinite(adjf[s + h, j]): row[f"r{h}"] = None; continue
        row[f"r{h}"] = float(adjf[s + h, j] / adjf[s, j] - 1)
        row[f"r{h}_fill"] = float(adjf[s + h, j] / fill_adj - 1)
        row[f"idx{h}"] = float(idx[s + h] / idx[s] - 1)
        row[f"pool{h}"] = pool_ret(s, h)
    fw.append(row)
def summ(rows, h):
    rr = [x for x in rows if x.get(f"r{h}") is not None]
    if not rr: return None
    a = np.array([x[f"r{h}"] for x in rr]); i_ = np.array([x[f"idx{h}"] for x in rr]); p_ = np.array([x[f"pool{h}"] for x in rr])
    f_ = np.array([x[f"r{h}_fill"] for x in rr])
    return dict(n=len(rr), mean=a.mean(), median=float(np.median(a)), from_fill_mean=f_.mean(), win=(a > 0).mean(),
                vs_index=(a - i_).mean(), beat_index=(a > i_).mean(), vs_pool=(a - p_).mean(), beat_pool=(a > p_).mean(),
                pool_mean=p_.mean(), index_mean=i_.mean())
out["forward"] = {y: {h: summ([x for x in fw if y == "all" or x["date"][:4] == y], h) for h in (10, 20)} for y in ["2019", "2020", "2021", "2022", "all"]}
missed = [t for t in r["trades"] if t["side"] == "miss"]
out["missed_fills"] = len(missed)
# forward return of stocks we failed to buy (limit not filled): were the misses winners?
mr = []
for t in missed:
    i = di[t["date"]]; j = ti[t["ticker"]]
    if i - 1 + 20 < len(dates) and np.isfinite(adjf[i + 19, j]): mr.append(adjf[i + 19, j] / adjf[i - 1, j] - 1 - (idx[i + 19] / idx[i - 1] - 1))
out["missed_fwd20_vs_index"] = float(np.mean(mr)) if mr else None

# ---- 3. daily decomposition and drawdown episodes
comp = []
for k in range(1, len(ds)):
    i = i0 + k; h = daily[k - 1]["hold"]; L = daily[k - 1]["gross"] / nav[k - 1]
    ri = idx[i] / idx[i - 1] - 1
    a0, a1 = adjf[i - 1], adjf[i]; ok = pool[i - 1] & np.isfinite(a0) & np.isfinite(a1)
    rp = float(np.mean(a1[ok] / a0[ok] - 1))
    w = {j: sh * C[i - 1, j] for j, sh in h.items() if np.isfinite(C[i - 1, j])}
    tw = sum(w.values())
    rs = sum(w[j] / tw * (adjf[i, j] / adjf[i - 1, j] - 1) for j in w if np.isfinite(adjf[i, j]) and np.isfinite(adjf[i - 1, j])) if tw > 0 else 0.0
    actual = nav[k] / nav[k - 1] - 1
    trade = -(daily[k]["trade_cost"] - daily[k - 1]["trade_cost"]) / nav[k - 1]
    inte = -(daily[k]["interest"] - daily[k - 1]["interest"]) / nav[k - 1]
    parts = dict(market=L * ri, pool_style=L * (rp - ri), selection=L * (rs - rp), fees_tax=trade, interest=inte)
    parts["timing"] = actual - sum(parts.values())  # fills at open vs prior close, intraday entry/exit effects
    comp.append(dict(date=ds[k], actual=actual, L=L, idx=ri, **parts))
KEYS = ["market", "pool_style", "selection", "fees_tax", "interest", "timing"]
def agg(rows):
    return {key: float(sum(x[key] for x in rows)) for key in KEYS + ["actual", "idx"]} | dict(avg_L=float(np.mean([x["L"] for x in rows])) if rows else 0)
out["yearly_decomp"] = {y: agg([x for x in comp if x["date"][:4] == y]) for y in ["2019", "2020", "2021", "2022"]}

# episodes: peak -> trough where the drop exceeds 10%
eps = []; k = 0; peak_k = 0
while k < len(nav):
    if nav[k] >= nav[peak_k]: peak_k = k; k += 1; continue
    # in drawdown from peak_k: find recovery
    rec = next((q for q in range(k, len(nav)) if nav[q] >= nav[peak_k]), None)
    end = rec if rec is not None else len(nav) - 1
    tr = peak_k + int(np.argmin(nav[peak_k:end + 1]))
    dd = nav[tr] / nav[peak_k] - 1
    if dd < -0.10: eps.append((peak_k, tr, rec))
    k = end + 1 if rec is not None else len(nav)
    if rec is not None: peak_k = rec
trade_rows = r["trades"]
def holding_peak(j, i_buy, i_sell):
    seg = adjf[i_buy:i_sell + 1, j]; return np.nanmax(seg)
buys_open = {}
sells = []
for t in trade_rows:
    if t["side"] == "buy": buys_open[t["ticker"]] = di[t["date"]]
    elif t["side"] == "sell":
        b = buys_open.get(t["ticker"]); sells.append((t, b))
ep_out = []
for pk, tr, rec in eps:
    d0, d1 = ds[pk], ds[tr]
    rows = [x for x in comp if d0 < x["date"] <= d1]
    e = agg(rows); e.update(peak=d0, trough=d1, recovered=ds[rec] if rec is not None else None, drawdown=float(nav[tr] / nav[pk] - 1),
                            index_ret=float(idx[i0 + tr] / idx[i0 + pk] - 1), days=tr - pk,
                            avg_fz14=float(np.mean([daily[q]["fz"] for q in range(pk, tr + 1)])),
                            guard_days=int(sum(daily[q]["guard"] for q in range(pk, tr + 1))))
    # entries inside the episode: 5-day return after fill vs index
    en = []
    for t in trade_rows:
        if t["side"] == "buy" and d0 < t["date"] <= d1:
            i = di[t["date"]]; j = ti[t["ticker"]]
            if i + 4 < len(dates) and np.isfinite(adjf[i + 4, j]):
                fa = t["price"] * adjf[i, j] / C[i, j]; en.append(adjf[i + 4, j] / fa - 1 - (idx[i + 4] / idx[i - 1] - 1))
    e["entries"] = len(en); e["entry_5d_vs_index"] = float(np.mean(en)) if en else None
    e["entry_5d_neg_share"] = float(np.mean(np.array(en) < 0)) if en else None
    e["missed"] = sum(1 for t in missed if d0 < t["date"] <= d1)
    # exits: give-back from in-trade peak, and what the stock did over the next 20 days
    gb, after, reasons = [], [], {}
    for t, b in sells:
        if not (d0 < t["date"] <= d1) or b is None: continue
        i = di[t["date"]]; j = ti[t["ticker"]]
        xa = t["price"] * adjf[i, j] / C[i, j]
        gb.append(xa / holding_peak(j, b, i) - 1)
        if i + 19 < len(dates) and np.isfinite(adjf[i + 19, j]): after.append(adjf[i + 19, j] / xa - 1 - (idx[i + 19] / idx[i - 1] - 1))
        reasons[t["reason"] if isinstance(t["reason"], str) else str(t["reason"])] = reasons.get(t["reason"] if isinstance(t["reason"], str) else str(t["reason"]), 0) + 1
    e["exits"] = len(gb); e["exit_giveback"] = float(np.mean(gb)) if gb else None
    e["exit_next20_vs_index"] = float(np.mean(after)) if after else None; e["exit_reasons"] = reasons
    ep_out.append(e)
out["episodes"] = ep_out
json.dump(out, open(sys.argv[3], "w"), indent=1, default=float)
print("done", round(r["cagr"], 3), round(r["mdd"], 3), {y: round(v["ret"], 3) for y, v in r["years"].items()})
