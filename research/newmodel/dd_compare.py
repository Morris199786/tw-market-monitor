"""Where v3 and v2 drawdowns differ (600萬 single run, patched panel, dev 2019-2022).
Usage: python dd_compare.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
BASE = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
            trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True, capital=6e6)
V = {"v2": (dict(jump_th=0), dict(cool=5)), "v3": (dict(jump_th=0, mom_w=0.5, same_exit=True), dict(cool=10, cool_miss=0, guard_merge=True))}
idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}; tick = D["ticks"]; C = D["C"]
out = {}; navs = {}
for k, (rm, pv) in V.items():
    M = rule_model(D, master, **rm); r = simulate(D, M, {**BASE, **pv}, start="2019-01-02", record=True)
    nav = pd.Series(r["nav"], index=r["dates"]) / 6e6; navs[k] = nav; dl = r["daily"]
    dd = nav / nav.cummax() - 1
    # all drawdown episodes deeper than 15%
    eps = []; inside = False
    for d, v in dd.items():
        if v < -0.15 and not inside: inside = True
        if inside and v == 0:
            seg = dd[:d]; seg = seg[seg.index > (eps[-1]["end"] if eps else "")]; t = seg.idxmin(); pk = nav[:t].idxmax()
            eps.append(dict(peak=pk, trough=t, end=d, depth=round(float(seg.min()) * 100, 1))); inside = False
    if inside:
        seg = dd[dd.index > (eps[-1]["end"] if eps else "")]; t = seg.idxmin(); pk = nav[:t].idxmax()
        eps.append(dict(peak=pk, trough=t, end=None, depth=round(float(seg.min()) * 100, 1)))
    t = dd.idxmin(); pk = nav[:t].idxmax(); ks = [j for j, d in enumerate(r["dates"]) if pk <= d <= t]
    L = np.array([dl[j]["gross"] for j in ks]) / (nav.values[ks] * 6e6)
    # P&L by ticker inside the worst window (daily mark-to-market, share counts of the prior close)
    pnl = {}
    for j in ks[1:]:
        i = di[r["dates"][j]]
        for jj, sh in dl[j - 1]["hold"].items():
            if np.isfinite(C[i, jj]) and np.isfinite(C[i - 1, jj]): pnl[tick[jj]] = pnl.get(tick[jj], 0) + sh * (C[i, jj] - C[i - 1, jj]) / (nav.values[ks[0]] * 6e6)
    worst = sorted(pnl.items(), key=lambda x: x[1])[:8]
    T = [x for x in r["trades"] if pk <= x["date"] <= t]
    out[k] = dict(cagr=round(r["cagr"] * 100, 1), mdd=round(float(dd.min()) * 100, 1), peak=pk, trough=t, idx_in_window=round((idx[di[t]] / idx[di[pk]] - 1) * 100, 1),
                  avgL=round(float(L.mean()) * 100), maxL=round(float(L.max()) * 100), names=round(float(np.mean([dl[j]["n"] for j in ks])), 1),
                  guard_days=int(sum(dl[j]["guard"] for j in ks)), buys=sum(x["side"] == "buy" for x in T),
                  exits={rs: sum(1 for x in T if x["side"] == "sell" and x["reason"] == rs) for rs in ("stop", "trend", "rank", "water")},
                  worst=[(a, round(b * 100, 1)) for a, b in worst], episodes=eps,
                  monthly_in_window={m: round(float(g.iloc[-1] / nav[nav.index < g.index[0]].iloc[-1] - 1) * 100, 1) for m, g in nav[pk:t].groupby(nav[pk:t].index.str[:7])})
    print(k, json.dumps(out[k], ensure_ascii=False))
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
