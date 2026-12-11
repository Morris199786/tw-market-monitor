"""High-exposure diagnostics for v2 with the faster defense release (dev 2019-2022 only).
Usage: python hi_check.py <dev.npz> <master.json> <report_6M.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
M = rule_model(D, master); C = D["C"]; idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}
BASE = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
            trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True)
out = {}
def run(p, start="2019-01-02"):
    return simulate(D, M, {**BASE, **p}, start=start, record=True)
def summ(r):
    nav = np.array(r["nav"], float); L = np.array([x["gross"] for x in r["daily"]]) / nav
    return dict(cagr=round(r["cagr"] * 100, 1), mdd=round(r["mdd"] * 100, 1), avgL=round(L.mean() * 100),
                years={y: round(v["ret"] * 100, 1) for y, v in r["years"].items()})
# 1) target vs actual exposure
tv = {}
for lr in ("round", "floor"):
    r = run(dict(lot_round=lr)); nav = np.array(r["nav"], float)
    E = np.array([x.get("E", np.nan) for x in r["daily"]]); L = np.array([x["gross"] for x in r["daily"]]) / nav
    Lnext = np.r_[L[1:], np.nan]   # exposure actually held after acting on the target set at this close
    bins = [-0.01, 0.001, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.76]
    lab = ["0(防守)", "0-25%", "25-50%", "50-75%", "75-100%", "100-125%", "125-150%", "150-175%"]
    df = pd.DataFrame(dict(E=E, L=Lnext)).dropna(); df["b"] = pd.cut(df.E, bins, labels=lab)
    tv[lr] = df.groupby("b").apply(lambda g: dict(days=len(g), target=round(g.E.mean() * 100), actual=round(g.L.mean() * 100),
                                                  actual_med=round(g.L.median() * 100), over=round((g.L > g.E + 0.05).mean() * 100))).to_dict()
    if lr == "round": R0 = r
out["target_vs_actual"] = tv
# 2) on days held at >=125%: who makes the money
r = R0; nav = np.array(r["nav"], float); ds = r["dates"]; dl = r["daily"]
first = {}; Lent = {}
rows = []
for k in range(1, len(ds)):
    i = di[ds[k]]; Lp = dl[k - 1]["gross"] / nav[k - 1]
    for j in dl[k - 1]["hold"]:
        if k - 2 < 0 or j not in dl[k - 2]["hold"]: Lent[j] = dl[k - 2]["gross"] / nav[k - 2] if k >= 2 else 0; first[j] = k - 1
    if Lp < 1.25: continue
    for j, sh in dl[k - 1]["hold"].items():
        c0, c1 = C[i - 1, j], C[i, j]
        if not (np.isfinite(c0) and np.isfinite(c1)): continue
        age = k - 1 - first[j]
        rows.append(dict(k=k, pnl=sh * (c1 - c0) / nav[k - 1], new=age < 5, ent_hi=Lent[j] >= 1.25))
P = pd.DataFrame(rows)
out["hi_days_pnl"] = dict(days=int(P.k.nunique()), total=round(P.pnl.sum() * 100, 1),
                          by_entry_hi={str(a): round(b * 100, 1) for a, b in P.groupby("ent_hi").pnl.sum().items()},
                          by_new={str(a): round(b * 100, 1) for a, b in P.groupby("new").pnl.sum().items()})
# 3) trades entered at >=125%
T = pd.DataFrame(json.load(open(sys.argv[3]))["trades"]); H = T[T.L >= 1.25]
out["hi_trades"] = dict(n=len(H), win=round((H.ret > 0).mean() * 100), avg=round(H.ret.mean() * 100, 1), median=round(H.ret.median() * 100, 1),
                        idx_avg=round(H["index"].mean() * 100, 1), excess_med=round(H.excess.median() * 100, 1),
                        reasons=H.reason.value_counts().to_dict(), stop_share=round((H.reason == "stop").mean() * 100),
                        stop_share_all=round((T.reason == "stop").mean() * 100),
                        by_month=H.assign(m=H.buy.str[:7]).groupby("m").apply(lambda g: [len(g), round(g.ret.sum() * 100, 1)]).to_dict(),
                        worst=H.nsmallest(8, "ret")[["ticker", "buy", "sell", "ret", "index", "reason"]].round(3).to_dict("records"))
# index after entry: was the market toppy?
fi = pd.Series(idx); f10 = (fi.shift(-10) / fi - 1)
H2 = T.assign(f10=[f10.iloc[di[b]] for b in T.buy], hi=T.L >= 1.25)
out["idx_fwd10_after_entry"] = {str(a): round(b * 100, 2) for a, b in H2.groupby("hi").f10.mean().items()}
# 4) variants
VAR = {"base": {}, "block125": dict(hi_block=1.25), "block100": dict(hi_block=1.0), "histop7": dict(hi_stop=0.07),
       "histop5": dict(hi_stop=0.05), "hiconf5": dict(hi_confirm=5), "cap150": dict(cap=1.5), "cap200": dict(cap=2.0)}
out["variants"] = {}
for nm, pv in VAR.items():
    out["variants"][nm] = {s: summ(run(pv, s)) for s in ("2019-01-02", "2019-07-01")}
    print(nm, out["variants"][nm], flush=True)
out["c20m"] = {lr: {s: summ(run(dict(capital=20_000_000, lot_round=lr), s)) for s in ("2019-01-02", "2019-07-01")} for lr in ("round", "floor")}
json.dump(out, open(sys.argv[4], "w"), ensure_ascii=False, indent=1, default=str)
print(json.dumps({k: v for k, v in out.items() if k != "variants"}, ensure_ascii=False, indent=1, default=str))
