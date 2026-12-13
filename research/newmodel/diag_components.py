"""Which part of new v2 failed in 2023-24? Swap one part at a time (diagnosis only, nothing is tuned):
random selection (persistent random order inside the same eligible set), immediate entry (no 3-day confirm, no +3% limit),
no rule exits (no stop / trend / rank exit; positions leave only by water trims), fixed 100% exposure (no FZ14, no guard),
simple index>MA20 water instead of FZ14, no drawdown guard.  MC: random start in the first half-year + score noise 0.02.
Usage: VAL=1 python diag_components.py <val.npz> <master.json> <out.json> <period: dev|val> [runs]"""
import json, sys, os, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
PER = sys.argv[4]; RUNS = int(sys.argv[5]) if len(sys.argv) > 5 else 100
Y0, END = ("2023", "2024-12-31") if PER == "val" else ("2019", "2022-12-30")
P = json.load(open('/tmp/nm/v3rep_6000000.json'))['params']; P.pop("rm"); P.pop("jump_th")
P.update(cool=10, cool_miss=0, guard_merge=True, vol_cap=0.05, capital=6e6)
M0 = rule_model(D, master, jump_th=0); idx = np.asarray(D["index"], float)
starts = [d for d in dates if f"{Y0}-01-01" <= d <= f"{Y0}-06-30"]
def reorder(M, s):
    rk = np.full(s.shape, np.nan)
    for i in range(s.shape[0]):
        o = np.where(np.isfinite(s[i]))[0]
        if len(o): rk[i, o[np.argsort(-s[i, o])]] = np.arange(1, len(o) + 1)
    return dict(M, score=s, rank_pos=rk)
def variant(name, rng):
    s = M0["score"].copy(); ok = np.isfinite(s); p = dict(P); Dv = D; M = None
    if name == "random_pick":
        u = rng.random(s.shape[1]); s = np.where(ok, u[None, :], np.nan)
    else:
        s[ok] = s[ok] + rng.normal(0, 0.02, ok.sum())
    M = reorder(M0, s)
    if name == "entry_now": p.update(confirm=1, limit_pct=0.10)
    if name == "no_rule_exit":
        p.update(stop=0.99, trend_days=10 ** 6); M = dict(M, rank_pct=np.where(np.isfinite(M["rank_pct"]), 1.0, np.nan))
    if name == "tp30_only":
        p.update(stop=0.99, tp_only=True); M = dict(M, rank_pct=np.where(np.isfinite(M["rank_pct"]), 1.0, np.nan))
    if name == "trend_only":
        p.update(stop=0.99); M = dict(M, rank_pct=np.where(np.isfinite(M["rank_pct"]), 1.0, np.nan))
    if name == "stop_trend":
        M = dict(M, rank_pct=np.where(np.isfinite(M["rank_pct"]), 1.0, np.nan))
    if name == "full_100":
        Dv = dict(D, fz14=np.full(len(dates), 52.6)); p.update(guard=0.99)
    if name == "idx_ma20_water": p.update(water="IDX20")
    if name == "no_guard": p.update(guard=0.99)
    return Dv, M, p
out = {}
NAMES = os.environ.get("ONLY", "base,random_pick,entry_now,no_rule_exit,full_100,idx_ma20_water,no_guard").split(",")
for name in NAMES:
    rng = np.random.default_rng(7); res = []
    for k in range(RUNS):
        st = str(rng.choice(starts)); Dv, M, p = variant(name, rng)
        r = simulate(Dv, M, p, start=st, end=END, record=True)
        n = len(r["nav"]); i0 = dates.index(r["dates"][0]) if "dates" in r else dates.index(st)
        ds = r["dates"]; ic = (idx[dates.index(ds[-1])] / idx[dates.index(ds[0]) - 1]) ** (245 / len(ds)) - 1
        res.append(dict(cagr=r["cagr"], mdd=r["mdd"], ex=r["cagr"] - ic, **{f"y{y}": v["ret"] for y, v in r["years"].items()}))
    q = lambda key: round(float(np.median([x[key] for x in res])) * 100, 1)
    out[name] = dict(cagr=q("cagr"), excess=q("ex"), mdd=q("mdd"), **{k: q(k) for k in res[0] if k.startswith("y")},
                     cagr_p5=round(float(np.percentile([x["cagr"] for x in res], 5)) * 100, 1), cagr_p95=round(float(np.percentile([x["cagr"] for x in res], 95)) * 100, 1))
    print(PER, name, out[name], flush=True)
json.dump(out, open(sys.argv[3], "w"), indent=1)
