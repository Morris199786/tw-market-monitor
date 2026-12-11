"""FZ14 score rewrites x defense-mechanism variants, development period only (2019-2022).
Usage: python run_fz14_variants.py <dev.npz> <master.json> <fz14_comp.json> <out.json>"""
import json, sys, itertools, warnings; warnings.filterwarnings("ignore")
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate

comp = json.load(open(sys.argv[3]))
orig = np.array(D["fz14"], dtype=float)
def build(kind):
    a = orig.copy()
    for k, d in enumerate(dates):
        r = comp.get(d)
        if not r: continue
        c = r["comp"]; fut = c.get("futuresWarning", 0) + c.get("futuresRecovery", 0)
        if kind == "S1":   # fast items only: price speed + foreign selling, rescaled to 0-100; drop breadth level, drawdown, memory
            a[k] = (c["speed"] + c["foreign"]) / 0.6 + c["sequence"] + c["foreignZBonus"] + fut
        elif kind == "S2": # original minus the 10-day memory term
            a[k] = r["score"] - c["memory"]
    return a
SC = {"S0": orig, "S1": build("S1"), "S2": build("S2")}
MECH = {
    "M0": {},
    "Ma": dict(def_on=100, hi_E=0.5),
    "Mb": dict(def_off=60, def_days=2, def_ma20=True),
    "Mc": dict(def_on=100, hi_E=0.5, def_off=60, def_days=2, def_ma20=True),
}
import os
if os.environ.get("NEIGHBOR"):  # robustness around the faster release (Mb), original score only
    SC = {"S0": orig}
    MECH = {"M0": {}, "Mb": dict(def_off=60, def_days=2, def_ma20=True),
            "Mb_off55": dict(def_off=55, def_days=2, def_ma20=True), "Mb_off65": dict(def_off=65, def_days=2, def_ma20=True),
            "Mb_d1": dict(def_off=60, def_days=1, def_ma20=True), "Mb_d3": dict(def_off=60, def_days=3, def_ma20=True),
            "Mb_noMA": dict(def_off=60, def_days=2), "MA20_only": dict(def_days=2, def_ma20=True)}
M = rule_model(D, master)
IDX = dict(zip(dates, np.asarray(D["index"], dtype=float)))
EPIS = {"2020-03崩跌": ("2020-02-27", "2020-04-13"), "2020-05反彈": ("2020-05-18", "2020-06-03"), "2020-09反彈": ("2020-09-24", "2020-10-13"),
        "2020-11反彈": ("2020-11-02", "2020-12-08"), "2021-01反彈": ("2021-01-20", "2021-02-22"), "2021-05崩跌": ("2021-05-10", "2021-05-31"),
        "2022全年": ("2022-01-03", "2022-12-30")}
for nm, (a, b) in EPIS.items():
    ks = [k for k, d in enumerate(dates) if a <= d <= b]; print(nm, "index", round((D["index"][ks[-1]] / D["index"][ks[0] - 1] - 1) * 100, 1))
BASE = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
            trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round")
res = []
for (sk, sc), (mk, mp) in itertools.product(SC.items(), MECH.items()):
    D["fz14"] = sc
    for start in ("2019-01-02", "2019-07-01"):
        r = simulate(D, M, {**BASE, **mp}, start=start, record=True)
        nav = np.array(r["nav"], dtype=float); L = np.array([x["gross"] for x in r["daily"]]) / nav; nav = nav / nav[0]; yrs = len(nav) / 245
        di = {d: k for k, d in enumerate(r["dates"])}
        dd = (nav / np.maximum.accumulate(nav) - 1).min()
        yr = {}
        for y in ("2019", "2020", "2021", "2022"):
            ii = [k for k, d in enumerate(r["dates"]) if d[:4] == y]
            if ii:
                a0 = nav[ii[0] - 1] if ii[0] > 0 else 1.0; i0 = di[r["dates"][ii[0] - 1]] if ii[0] > 0 else 0
                yr[y] = round((nav[ii[-1]] / a0 - 1) * 100, 1)
                ix = [IDX[d] for d in r["dates"]]; yr["idx" + y] = round((ix[ii[-1]] / ix[ii[0] - 1 if ii[0] > 0 else 0] - 1) * 100, 1)
        ep = {}
        for nm, (a, b) in EPIS.items():
            kk = [k for k, d in enumerate(r["dates"]) if a <= d <= b]
            if kk: ep[nm] = dict(L=round(float(L[kk].mean()) * 100), acct=round((nav[kk[-1]] / nav[kk[0] - 1] - 1) * 100, 1))
        res.append(dict(score=sk, mech=mk, start=start, cagr=round((nav[-1] ** (1 / yrs) - 1) * 100, 1), mdd=round(dd * 100, 1),
                        avgL=round(L.mean() * 100), low_days=int((L < 0.25).sum()), days=len(L), years=yr, episodes=ep))
        print(sk, mk, start, res[-1]["cagr"], res[-1]["mdd"], res[-1]["avgL"], res[-1]["low_days"], yr, ep, flush=True)
D["fz14"] = orig
json.dump(res, open(sys.argv[4], "w"), ensure_ascii=False, indent=1)
