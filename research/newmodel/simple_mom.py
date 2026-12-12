"""Direction B: low-turnover academic momentum. Monthly: rank the pool by 12-1 month return (t-252..t-21 trading days),
buy the top N at the next open, keep a holding while it stays in the top BUF, equal money per new buy, whole lots, no stops,
no water control, no margin. Fees 0.0399% (min 20), sell tax 0.3%.  Usage: VAL=1 python simple_mom.py <panel.npz> <master.json> <out.json> [start] [end]"""
import json, sys, math, os, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
START = sys.argv[4] if len(sys.argv) > 4 else "2019-05-01"; END = sys.argv[5] if len(sys.argv) > 5 else "2024-12-31"
M = rule_model(D, master, jump_th=0); adj = M["adjf"]; pool = M["pool"]; O, C = D["O"], D["C"]; idx = np.asarray(D["index"], float)
LB, SK = int(os.environ.get("LB", 252)), int(os.environ.get("SK", 21))
def run(N=10, BUF=30, cap0=6e6):
    i0 = next(i for i, d in enumerate(dates) if d >= START); i1 = max(i for i, d in enumerate(dates) if d <= END)
    cash = cap0; pos = {}; nav = []; trades = []; cost = 0.0; buys = 0
    fee = lambda g: max(20.0, g * 0.000399)
    last = np.where(np.isfinite(C).any(0), len(C) - 1 - np.argmax(np.isfinite(C)[::-1], 0), -1)
    orders = None
    for i in range(i0, i1 + 1):
        # corporate events are inside adj: hold "adjusted shares" valued at adj price, converted from raw at entry
        for j in [j for j in pos if i > last[j]]:  # delisted: exit at the last close
            q = pos.pop(j); g = q["sh"] * q["mark"]; cash += g - fee(g) - g * 0.003; cost += fee(g) + g * 0.003
        if orders is not None:
            sells, want = orders
            for j in sells:
                if j not in pos or not np.isfinite(O[i, j]): continue
                q = pos.pop(j); px = O[i, j] * adj[i, j] / C[i, j]; g = q["sh"] * px; f = fee(g); t = g * 0.003
                cash += g - f - t; cost += f + t; trades.append((dates[i], D["ticks"][j], "sell", q["entry"], px))
            eq = cash + sum(q["sh"] * q["mark"] for q in pos.values())
            slot = eq / N
            for j in want:
                if len(pos) >= N: break
                o = O[i, j]
                if j in pos or not np.isfinite(o) or o >= C[i - 1, j] * 1.095: continue  # limit-up open: skip to the next name
                lots = math.floor(min(slot, cash) / (o * 1000 * 1.0004))
                if lots <= 0: continue
                g = lots * 1000 * o; f = fee(g); cash -= g + f; cost += f; buys += 1
                k = adj[i, j] / C[i, j]; pos[j] = dict(sh=lots * 1000 / k, entry=o * k, mark=o * k)
                trades.append((dates[i], D["ticks"][j], "buy", o * k, o * k))
            orders = None
        for j, q in pos.items():
            if np.isfinite(adj[i, j]): q["mark"] = adj[i, j]
        nav.append(cash + sum(q["sh"] * q["mark"] for q in pos.values()))
        if i < i1 and dates[i + 1][:7] != dates[i][:7]:  # month end: signal at this close, trade at next open
            r = adj[i - SK] / adj[i - LB] - 1 if i - LB >= 0 else np.full(adj.shape[1], np.nan)
            ok = pool[i] & np.isfinite(r) & np.isfinite(C[i])
            order = [j for j in np.argsort(-np.where(ok, r, -np.inf)) if ok[j]]
            rank = {j: k + 1 for k, j in enumerate(order)}
            sells = [j for j in pos if rank.get(j, 10 ** 9) > BUF]
            orders = (sells, order[: N * 3])
    nav = np.array(nav); ds = dates[i0:i1 + 1]; ny = len(nav) / 245
    out = dict(N=N, BUF=BUF, cagr=(nav[-1] / cap0) ** (1 / ny) - 1, idx_cagr=(idx[i1] / idx[i0 - 1]) ** (1 / ny) - 1,
               mdd=float((nav / np.maximum.accumulate(nav) - 1).min()), cost_pct_per_year=cost / np.mean(nav) / ny, buys=buys, buys_per_year=buys / ny, years={})
    for y in sorted({d[:4] for d in ds}):
        ii = [k for k, d in enumerate(ds) if d[:4] == y]; a = nav[ii[0] - 1] if ii[0] else cap0
        out["years"][y] = dict(ret=nav[ii[-1]] / a - 1, index=idx[i0 + ii[-1]] / idx[i0 + ii[0] - 1] - 1)
    mon = {}
    for k, d in enumerate(ds): mon.setdefault(d[:7], []).append(k)
    out["month_beat"] = float(np.mean([nav[v[-1]] / (nav[v[0] - 1] if v[0] else cap0) > idx[i0 + v[-1]] / idx[i0 + v[0] - 1] for v in mon.values()]))
    return out, nav, trades
res = {}
for N, BUF in [(10, 30), (5, 15), (20, 60), (10, 10), (10, 50)]:
    o, nav, tr = run(N, BUF); res[f"{N}_{BUF}"] = o
    print(N, BUF, "CAGR", round(o["cagr"] * 100, 1), "idx", round(o["idx_cagr"] * 100, 1), "MDD", round(o["mdd"] * 100, 1), "buys/yr", round(o["buys_per_year"]), "cost/yr %", round(o["cost_pct_per_year"] * 100, 2),
          {y: (round(v["ret"] * 100), round(v["index"] * 100)) for y, v in o["years"].items()}, "month_beat", round(o["month_beat"] * 100), flush=True)
json.dump(res, open(sys.argv[3], "w"), indent=1, default=float)
