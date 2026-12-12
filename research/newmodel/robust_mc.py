"""Robustness: random start dates in 2019H1 and small random noise on the selection score (reorders near-tied names).
Cooldown-5 version, 12 names, dev 2019-2022 only.  Usage: python robust_mc.py <dev.npz> <master.json> <out.json> [runs]"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True, cool=5)
import os
EXTRA = json.loads(os.environ.get("EXTRA", "{}")); JUMP = EXTRA.pop("jump_th", 0.22); RM = EXTRA.pop("rm", {})
P.update(EXTRA)
M0 = rule_model(D, master, jump_th=JUMP, **RM); idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}
RUNS = int(sys.argv[4]) if len(sys.argv) > 4 else 200
VAL = os.environ.get("VAL"); Y0, END = ("2023", "2024-12-31") if VAL else ("2019", "2022-12-30")
YEARS = [str(y) for y in range(int(Y0), int(END[:4]) + 1)]
starts = [d for d in dates if f"{Y0}-01-01" <= d <= f"{Y0}-06-30"]
def jittered(rng, sd):
    s = M0["score"].copy(); ok = np.isfinite(s)
    s[ok] = s[ok] + rng.normal(0, sd, ok.sum())
    rk = np.full(s.shape, np.nan)
    for i in range(s.shape[0]):
        o = np.where(np.isfinite(s[i]))[0]
        if len(o): rk[i, o[np.argsort(-s[i, o])]] = np.arange(1, len(o) + 1)
    return dict(M0, score=s, rank_pos=rk)
def stats(r):
    nav = np.array(r["nav"], float); ds = r["dates"]; mon = {}
    for k, d in enumerate(ds): mon.setdefault(d[:7], []).append(k)
    beat = [nav[ks[-1]] / (nav[ks[0] - 1] if ks[0] else r["params"].get("capital", 6e6)) > idx[di[ds[ks[-1]]]] / idx[di[ds[ks[0]]] - 1] for ks in mon.values()]
    yr = {y: v["ret"] - v["index"] for y, v in r["years"].items()}
    return dict(guard_on=r["guard_on"], guard_days=r["guard_days"], cagr=r["cagr"], mdd=r["mdd"], mbeat=float(np.mean(beat)), years_beat=sum(v > 0 for v in yr.values()), yb={y: bool(v > 0) for y, v in yr.items()}, yi={y: r["years"][y]["index"] for y in yr}, start=ds[0],
                **{f"y{y}": r["years"][y]["ret"] for y in YEARS}, **{f"i{y}": r["years"][y]["index"] for y in YEARS}, idx_cagr=float((idx[di[ds[-1]]] / idx[di[ds[0]] - 1]) ** (245 / len(ds)) - 1))
out = {}
import os
ONLY = os.environ.get("ONLY")  # e.g. "both_600" to run a single group
for mode in ("start_only", "noise_only", "both"):
    for cap0 in ((2e6, 6e6, 2e7) if mode == "both" else (6e6,)):
        if ONLY and ONLY != f"{mode}_{int(cap0/1e4)}": continue
        cap0 = float(os.environ.get("CAPITAL", cap0))
        rng = np.random.default_rng(7); res = []
        for k in range(RUNS if mode != "start_only" else len(starts)):
            st = starts[k] if mode == "start_only" else (rng.choice(starts) if mode == "both" else starts[0])
            M = M0 if mode == "start_only" else jittered(rng, 0.02)
            res.append(stats(simulate(D, M, {**P, "capital": cap0}, start=str(st), end=END, record=True))); res[-1]["ex"] = res[-1]["cagr"] - res[-1]["idx_cagr"]
        q = lambda key: {p: round(float(np.percentile([x[key] for x in res], p)) * 100, 1) for p in (5, 25, 50, 75, 95)}
        out[f"{mode}_{int(cap0/1e4)}萬"] = dict(runs=len(res), cagr=q("cagr"), mdd=q("mdd"), month_beat=q("mbeat"),
            **{f"y{y}": q(f"y{y}") for y in YEARS}, **{f"i{y}": q(f"i{y}") for y in YEARS},
            all_years_beat=round(float(np.mean([x["years_beat"] == len(YEARS) for x in res])) * 100), cagr_below_30=round(float(np.mean([x["cagr"] < 0.3 for x in res])) * 100),
            cagr_below_idx=round(float(np.mean([x["cagr"] < 0.10 for x in res])) * 100),
            idx_cagr=q("idx_cagr"), excess=q("ex"),
            pass_excess20=round(float(np.mean([x["ex"] >= 0.20 for x in res])) * 100), pass_mdd40=round(float(np.mean([x["mdd"] >= -0.40 for x in res])) * 100),
            pass_all=round(float(np.mean([x["ex"] >= 0.20 and x["mdd"] >= -0.40 and x["years_beat"] == len(YEARS) for x in res])) * 100),
            year_beat={y: round(float(np.mean([x["yb"][y] for x in res])) * 100) for y in YEARS},
            n_years_beat={k: round(float(np.mean([x["years_beat"] == k for x in res])) * 100) for k in range(len(YEARS) + 1)},
            idx2019=q("y2019_idx") if False else None,
                        guard_on=float(np.median([x["guard_on"] for x in res])), guard_days=float(np.median([x["guard_days"] for x in res])))
        print(mode, cap0, out[f"{mode}_{int(cap0/1e4)}萬"], flush=True)
        if os.environ.get("RAW"): json.dump([{k: v for k, v in x.items()} for x in res], open(sys.argv[3] + ".raw.json", "w"), default=float)
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
