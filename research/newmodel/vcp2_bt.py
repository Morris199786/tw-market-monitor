"""VC-P2 (margin) historical check on 2019-2024 with a chosen stock pool, following scripts/strategy/engine.mjs and
scripts/update_stock_trend.py (J1 ranking, VC-P2 entry gates, R-full holding order, 15% stop, FZ14 margin target curve,
market trim, 250% opening cap, 1.2/1.3 maintenance, 1 tactical name).  Signals at the close, orders at the next open,
whole lots, 60% financing at 6.25%, fee 0.0399% (min 20), sell tax 0.3%.
Pools: heat  = current heatmap list (data/sectors.json; a 2026 list, so it carries lookahead)
       d500_heat = previous-year top-500-by-cap tech list (data/vcp2_d500_pool.json, year y uses the list dated end of y-1) + heatmap
       d500  = the D500 list only (no lookahead)
Usage: VAL=1 python vcp2_bt.py <val.npz> <master.json> <out.json> <pool> [runs] [capital]"""
import json, sys, math, os, pathlib, warnings; warnings.filterwarnings("ignore")
import numpy as np
from datetime import date
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from model import load, heat_tickers, d500_mask
ROOT = pathlib.Path(__file__).resolve().parents[2]
D = load(sys.argv[1]); OUT = sys.argv[3]; POOL = sys.argv[4]
RUNS = int(sys.argv[5]) if len(sys.argv) > 5 else 150; CAP0 = float(sys.argv[6]) if len(sys.argv) > 6 else 6e6
dates = list(D["dates"]); ticks = list(D["ticks"]); T, K = len(dates), len(ticks)
C, O, H, L, V = (np.asarray(D[x], float) for x in ("C", "O", "H", "L", "V")); A = np.asarray(D["adj"], float)
idx = np.asarray(D["index"], float); fz = np.asarray(D["fz14"], float)
heat = np.array([t in heat_tickers() for t in ticks])
if POOL == "heat": U = np.repeat(heat[None, :], T, 0)
elif POOL == "d500_heat": U = d500_mask(dates, ticks) | heat[None, :]
elif POOL == "d500": U = d500_mask(dates, ticks)
elif POOL in ("d500_liq", "liq300"):
    import pandas as pd
    master = json.load(open(sys.argv[2]))["stocks"]
    tech = np.array([str(master.get(t, {}).get("industry", "")).zfill(2) in {str(i) for i in range(24, 33)} for t in ticks])
    med = pd.DataFrame(np.where(V > 0, C * V, np.nan)).rolling(60, min_periods=40).median().to_numpy()  # up to and including day t
    if POOL == "d500_liq":
        m = np.where(tech[None, :], med, np.nan); rk_ = pd.DataFrame(m).rank(axis=1, ascending=False).to_numpy()
        U = d500_mask(dates, ticks) | (rk_ <= 200)
    else:
        rk_ = pd.DataFrame(med).rank(axis=1, ascending=False).to_numpy(); U = rk_ <= 300
else: raise SystemExit("pool?")

def shift(x, n):
    y = np.full_like(x, np.nan); y[n:] = x[:-n]; return y
def roll(x, n, f, minp):
    out = np.full_like(x, np.nan)
    for i in range(n - 1, len(x)):
        w = x[i - n + 1: i + 1]; ok = np.isfinite(w).sum(0)
        with np.errstate(all="ignore"): v = f(w, axis=0)
        out[i] = np.where(ok >= minp, v, np.nan)
    return out
# ---- J1 features (adjusted closes), computed once
R = {n: A / shift(A, n) - 1 for n in (5, 10, 15, 20)}
B = {n: idx / np.r_[np.full(n, np.nan), idx[:-n]] - 1 for n in (5, 10, 15, 20)}
cnt21 = roll(np.isfinite(A).astype(float), 21, np.sum, 21)
dret = A / shift(A, 1) - 1
jump21 = roll((np.abs(dret) > 0.22).astype(float), 21, np.max, 1) > 0
max21 = roll(A, 21, np.nanmax, 21)
Vp = np.where(V > 0, V, np.nan)
v5n = roll(np.isfinite(Vp).astype(float), 5, np.sum, 1); v20n = roll(np.isfinite(Vp).astype(float), 20, np.sum, 1)
vr = roll(Vp, 5, np.nanmean, 1) / roll(Vp, 20, np.nanmean, 1)
valid = (cnt21 == 21) & ~jump21 & (v5n >= 4) & (v20n >= 18) & np.isfinite(vr) & U
near = A / max21
elig = valid & (R[5] > np.maximum(0, B[5])[:, None]) & (R[10] > np.maximum(0, B[10])[:, None]) & (R[20] > np.maximum(0, B[20])[:, None]) & (near >= 0.875)
rel15 = R[15] > np.maximum(0, B[15])[:, None]
mom = 0.25 * R[5] + 0.35 * R[10] + 0.40 * R[20]
def pct(x, mask):
    out = np.full(x.shape, np.nan)
    for i in range(len(x)):
        m = mask[i] & np.isfinite(x[i])
        if m.any():
            v = x[i, m]; o = np.argsort(v, kind="stable"); r = np.empty(len(v)); sv = v[o]
            # average rank for ties, as (i+1+j)/(2n)
            k = 0
            while k < len(sv):
                j = k + 1
                while j < len(sv) and sv[j] == sv[k]: j += 1
                r[o[k:j]] = (k + 1 + j) / (2 * len(sv)); k = j
            out[i, m] = r
    return out
SCORE = 0.85 * pct(mom, elig) + 0.15 * pct(vr, elig)
HOLD = 0.85 * pct(mom, valid) + 0.15 * pct(vr, valid)
J1 = SCORE.copy()
if os.environ.get("ML_SCORE"):  # ML ranking (ml_j1.py): replaces or blends the J1 score inside elig; elig/HOLD unchanged
    _M = np.load(os.environ["ML_SCORE"])["score"]; _mp = pct(np.where(np.isfinite(_M), _M, np.nan), elig & np.isfinite(_M))
    _w = float(os.environ.get("ML_W", 1.0))
    SCORE = np.where(np.isfinite(_mp), _w * _mp + (1 - _w) * J1, J1)
if os.environ.get("DUMP_MASKS"):  # for ml_j1.py: the exact pool / valid / elig masks and J1 score
    np.savez_compressed(os.environ["DUMP_MASKS"], U=U, valid=valid, elig=elig, J1=J1); raise SystemExit
SLIP = float(os.environ.get("SLIP", 0))  # one-way slippage on fills
# VC-P2 double-low: up-volume share over the last 20 changes and 3-day close location
up = np.where(dret > 0, Vp, 0.0); dn = np.where(dret < 0, Vp, 0.0)
upv = roll(up, 20, np.nansum, 1); dnv = roll(dn, 20, np.nansum, 1)
vshare = np.where(upv + dnv > 0, upv / (upv + dnv), np.nan)
clv = roll(np.where(H > L, (C - L) / np.where(H > L, H - L, np.nan), np.nan), 3, np.nanmean, 2)
dbl_low = (vshare < 0.60) & (clv < 0.60)
adjm = A / C
from decimal import Decimal, ROUND_FLOOR
def uplimit(p):
    u = Decimal(str(p)) * Decimal("1.1"); t = Decimal("0.01" if u < 10 else "0.05" if u < 50 else "0.1" if u < 100 else "0.5" if u < 500 else "1" if u < 1000 else "5")
    return float((u / t).to_integral_value(rounding=ROUND_FLOOR) * t)
lim = {(int(a), int(b)): (u, d_) for a, b, u, d_ in np.asarray(D["limits"]).reshape(-1, 4)} if len(D["limits"]) else {}
last_px = np.where(np.isfinite(C).any(0), T - 1 - np.argmax(np.isfinite(C)[::-1], 0), -1)
fee = lambda g: max(20.0, g * 0.000399) if g > 0 else 0.0

FIXED_E = float(os.environ.get("FIXED_E", 0))  # diagnosis: constant target instead of the FZ14 curve
def risk_targets(i0, i1):
    w = 1.0; active = False; good = 0; rel_i = -10 ** 9; tg = {}; prevt = {}; dfn = {}; age = {}
    for i in range(i0 - 60, i1 + 1):
        s = fz[i]
        if not np.isfinite(s): continue
        p = w
        if s >= 70: active, good, rel_i = True, 0, -10 ** 9
        elif active:
            good = good + 1 if s < 50 else 0
            if good >= 3: active = False; rel_i = i
        g = 0.25 if active else 1 + 1 * max(0, min(1, (55 - s) / 20))
        w = min(g, w + 0.25); tg[i] = w; prevt[i] = p; dfn[i] = active; age[i] = i - rel_i
        if FIXED_E: tg[i] = prevt[i] = FIXED_E; dfn[i] = False; age[i] = 10 ** 6
    return tg, prevt, dfn, age

def simulate(start, end, rng=None, sd=0.0):
    i0 = next(i for i, d in enumerate(dates) if d >= start); i1 = max(i for i, d in enumerate(dates) if d <= end)
    S = SCORE if rng is None else np.where(np.isfinite(SCORE), SCORE + rng.normal(0, sd, SCORE.shape), np.nan)
    tg, prevt, dfn, age = risk_targets(i0, i1)
    ranked = {}
    def rk(i):
        if i not in ranked:
            s = S[i]; o = np.where(np.isfinite(s))[0]; ranked[i] = list(o[np.lexsort((o, -s[o]))])
        return ranked[i]
    cash = CAP0; pos = {}; nav = []; last = None; cost = dict(fee=0.0, tax=0.0, int=0.0); buys = 0; stops = 0; navd = []
    tact = set()
    for i in range(i0, i1 + 1):
        d = dates[i]; sig = i - 1
        if last:
            days = (date.fromisoformat(d) - date.fromisoformat(last)).days
            for q in pos.values(): it = q["debt"] * 0.0625 * days / 365; q["int"] += it; cost["int"] += it
        last = d
        for j in [j for j in pos if i > last_px[j]]:  # delisted: settle at the last close
            q = pos.pop(j); g = q["sh"] * q["mark"]; f = fee(g); t = g * 0.003; cash += g - f - t - q["debt"] - q["int"]; tact.discard(j)
        for j, q in pos.items():
            if np.isfinite(O[i, j]): q["mark"] = O[i, j] * adjm[i, j]
        mv = lambda: sum(q["sh"] * q["mark"] for q in pos.values()); debt = lambda: sum(q["debt"] for q in pos.values())
        eq = lambda: cash + mv() - debt() - sum(q["int"] for q in pos.values())
        ratio = lambda: mv() / debt() if debt() > 0 else 9e9
        prior = ratio()
        def can_sell(j):
            o = O[i, j]
            if not np.isfinite(o): return False
            dn_ = lim.get((i, j), (None, None))[1]
            return not (np.isfinite(H[i, j]) and H[i, j] == L[i, j] and ((dn_ and o <= dn_ + 1e-7) or o / C[i - 1, j] - 1 <= -0.09))
        def sell(j, frac=1.0, lot_round="floor"):
            nonlocal cash
            q = pos[j]; raw_sh = q["sh"] * adjm[i, j] if np.isfinite(adjm[i, j]) else q["sh"]
            if frac < 1:
                lots = (math.ceil if lot_round == "ceil" else math.floor)(raw_sh * frac / 1000 - 1e-9 if lot_round == "ceil" else raw_sh * frac / 1000 + 1e-9)
                frac = min(1.0, lots * 1000 / raw_sh) if raw_sh > 0 else 1.0
                if frac <= 0: return
            g = q["sh"] * frac * q["mark"] * (1 - SLIP); f = fee(g); t = g * 0.003
            cash += g - f - t - q["debt"] * frac - q["int"] * frac; cost["fee"] += f; cost["tax"] += t
            if frac >= 1 - 1e-9: pos.pop(j); tact.discard(j)
            else: q["sh"] *= 1 - frac; q["debt"] *= 1 - frac; q["int"] *= 1 - frac
        if sig in tg:
            order = [j for j in rk(sig) if elig[sig, j]]; rpos = {j: n for n, j in enumerate(order)}; top5 = set(order[:5])
            e = tg[sig]; defensive = dfn[sig]; score = fz[sig]
            # VC-P2 entry gate: top-10 on >= 2 of the last 10 signal days, and not double-low
            top10 = {}
            for b in range(sig - 9, sig + 1):
                for j in [x for x in rk(b) if elig[b, x]][:10]: top10[j] = top10.get(j, 0) + 1
            entry_ok = lambda j: top10.get(j, 0) >= 2 and not dbl_low[sig, j]
            stopped = {j for j, q in pos.items() if np.isfinite(A[sig, j]) and A[sig, j] < q["entry"] * 0.85}
            stops += len(stopped)
            hold_ok = lambda j: j in top5 or (valid[sig, j] and near[sig, j] >= 0.775 and rel15[sig, j])
            keep = [j for j in pos if j not in stopped and j not in tact and hold_ok(j)]
            if len(keep) > 5: keep.sort(key=lambda j: (-np.nan_to_num(HOLD[sig, j], nan=-9), ticks[j]))
            else: keep.sort(key=lambda j: (rpos.get(j, 10 ** 6), ticks[j]))
            desired = (keep + [j for j in order if j not in keep and j not in stopped and (j in pos or entry_ok(j))])[:5]
            core = set(desired); desired = set(desired)
            for j in list(tact):
                if j in core: tact.discard(j)
                elif not (defensive or j in stopped or not hold_ok(j)): desired.add(j)
            before_eq, before_mv = eq(), mv()
            excluded = set()
            for j in sorted(pos, key=lambda j: ticks[j]):
                if j not in desired and can_sell(j): sell(j)
            weak = lambda: sorted(pos, key=lambda j: (-rpos.get(j, 10 ** 6), ticks[j]), reverse=False)
            thr = 1.3 if d < "2026-11-24" else 1.2
            if prior < thr or cash < 0:
                for j in sorted(pos, key=lambda j: (rpos.get(j, 10 ** 6), ticks[j]), reverse=True):
                    if ratio() >= thr and cash >= 0: break
                    if pos[j]["debt"] > 0 and can_sell(j): sell(j); excluded.add(j)
            if not FIXED_E and eq() > 0 and score >= 55 and mv() > eq() * (e + 0.4):
                f = 1 - eq() * e / mv()
                for j in list(pos):
                    if can_sell(j): sell(j, f); excluded.add(j)
            if eq() > 0 and mv() > 2.5 * eq():
                f = min(1, (mv() - 2.5 * eq()) / (mv() * (1 - 2.5 * 0.003399)))
                for j in list(pos):
                    if can_sell(j): sell(j, f, "ceil"); excluded.add(j)
            if eq() <= 0: nav.append(0.0); break
            ncore = len([j for j in pos if j not in tact])
            cands = sorted([j for j in core if j not in pos and j not in excluded])[: max(0, 5 - ncore)]
            unit = eq() * e / 5; req = {j: unit for j in cands}
            room = max(0, eq() * e - mv()); room = min(room, max(0, (2.5 * eq() - mv()) / (1 + 2.5 * 0.000399)))
            remaining = max(0, room - sum(req.values()))
            trigger = (not defensive) and age[sig] < 20 and e - before_mv / before_eq >= 0.2 - 1e-10 and len(pos) > 0
            if trigger and remaining > 0 and len({j for j in pos if j in core} | set(cands)) == 5 and len(tact) < 1:
                new = [j for j in order if j not in desired and j not in pos and entry_ok(j) and j not in stopped and j not in excluded][:1]
                for j in new: req[j] = min(remaining, unit * 1.25)
            tot = sum(req.values()); lo = 0.0
            if tot > 0 and ratio() >= thr:
                hi = min(1, room / tot)
                for _ in range(40):
                    mid = (lo + hi) / 2
                    if sum(v * mid * 0.4 + fee(v * mid) for v in req.values()) <= cash: lo = mid
                    else: hi = mid
            for j, v in req.items():
                o = O[i, j]; pc = C[sig, j]
                if not (np.isfinite(o) and np.isfinite(pc)): continue
                upl = lim.get((i, j), (None, None))[0] or uplimit(pc)
                if o >= upl - 1e-7: continue
                q = math.floor(v * lo / pc / 1000 + 1e-9) * 1000
                while q > 0 and (q * o * 0.4 + fee(q * o) > cash + 1e-8 or mv() + q * o > 2.5 * (eq() - fee(q * o)) + 1e-8): q -= 1000
                if q <= 0: continue
                g = q * o * (1 + SLIP); f = fee(g); cash -= g * 0.4 + f; cost["fee"] += f; buys += 1
                pos[j] = dict(sh=q / adjm[i, j], mark=o * adjm[i, j], entry=o * adjm[i, j], debt=g * 0.6, int=0.0)
                if j not in core: tact.add(j)
        for j, q in pos.items():
            if np.isfinite(A[i, j]): q["mark"] = A[i, j]
        nav.append(eq()); navd.append(i)
    nav = np.array(nav); n = len(nav); ny = n / 245
    res = dict(start=dates[i0], cagr=(nav[-1] / CAP0) ** (1 / ny) - 1 if nav[-1] > 0 else -1.0, idx_cagr=(idx[i0 + n - 1] / idx[i0 - 1]) ** (1 / ny) - 1,
               mdd=float((nav / np.maximum.accumulate(np.r_[CAP0, nav])[1:] - 1).min()), buys=buys, stops=stops,
               cost_pct=(cost["fee"] + cost["tax"] + cost["int"]) / CAP0, years={})
    ds = dates[i0:i0 + n]
    for y in sorted({x[:4] for x in ds}):
        ii = [k for k, x in enumerate(ds) if x[:4] == y]; a = nav[ii[0] - 1] if ii[0] else CAP0
        res["years"][y] = dict(ret=nav[ii[-1]] / a - 1, index=idx[i0 + ii[-1]] / idx[i0 + ii[0] - 1] - 1)
    mon = {}
    for k, x in enumerate(ds): mon.setdefault(x[:7], []).append(k)
    res["month_beat"] = float(np.mean([nav[v[-1]] / (nav[v[0] - 1] if v[0] else CAP0) > idx[i0 + v[-1]] / idx[i0 + v[0] - 1] for v in mon.values()]))
    return res

out = {}
SEGS = [x.split(":") for x in os.environ.get("SEGS", "2019-2022:2019-01-01:2022-12-31,2023-2024:2023-01-01:2024-12-31").split(",")]
for name, s, e in SEGS:
    single = simulate(s, e)
    print(POOL, name, "single", {k: (round(v * 100, 1) if isinstance(v, float) else v) for k, v in single.items() if k != "years"},
          {y: (round(v["ret"] * 100), round(v["index"] * 100)) for y, v in single["years"].items()}, flush=True)
    rng = np.random.default_rng(7); starts = [d for d in dates if s <= d <= s[:4] + "-06-30"]; res = []
    for k in range(RUNS):
        r = simulate(str(rng.choice(starts)), e, rng, 0.02); r["ex"] = r["cagr"] - r["idx_cagr"]
        r["yb"] = {y: v["ret"] > v["index"] for y, v in r["years"].items()}; res.append(r)
    q = lambda key: {p: round(float(np.percentile([x[key] for x in res], p)) * 100, 1) for p in (5, 25, 50, 75, 95)}
    yrs = sorted(res[0]["years"])
    out[name] = dict(single=single, runs=RUNS, cagr=q("cagr"), idx_cagr=q("idx_cagr"), excess=q("ex"), mdd=q("mdd"), month_beat=q("month_beat"),
                     year_beat={y: round(float(np.mean([x["yb"][y] for x in res])) * 100) for y in yrs},
                     all_years_beat=round(float(np.mean([all(x["yb"].values()) for x in res])) * 100),
                     year_ret={y: round(float(np.median([x["years"][y]["ret"] for x in res])) * 100, 1) for y in yrs},
                     cost_pct=q("cost_pct"), per_run=[dict(start=x["start"], cagr=x["cagr"], mdd=x["mdd"]) for x in res])
    print(POOL, name, "MC", {k: v for k, v in out[name].items() if k != "single"}, flush=True)
json.dump(out, open(OUT, "w"), indent=1, default=float)
