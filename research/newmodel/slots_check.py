"""How many names are actually held, and why the 12 slots are not filled (dev 2019-2022, faster-release version).
Usage: python slots_check.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate, COOL
M = rule_model(D, master); rp = M["rank_pos"]; di = {d: i for i, d in enumerate(dates)}; tj = {t: j for j, t in enumerate(D["ticks"])}
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True)
r = simulate(D, M, P, start="2019-01-02", record=True); ds = r["dates"]; dl = r["daily"]
n = np.array([x["n"] for x in dl]); E = np.array([x.get("E", np.nan) for x in dl])
out = dict(mean=round(float(n.mean()), 1), median=float(np.median(n)), dist={int(k): round(float((n == k).mean()) * 100, 1) for k in range(0, 13)})
grp = pd.cut(pd.Series(E), [-0.01, 0.001, 1.25, 1.76], labels=["防守(0)", "中等(0-125%)", "高(125-175%)"])
out["by_target"] = {str(g): dict(days=int((grp == g).sum()), mean=round(float(n[grp == g].mean()), 1), median=float(np.median(n[grp == g])))
                    for g in grp.cat.categories}
# exits / cooldowns from the trade log
cool_until = {}; miss_by = {}; skip_by = {}
for t in r["trades"]:
    i = di[t["date"]]; j = tj[t["ticker"]]
    if t["side"] == "sell" and t["reason"] in ("stop", "trend"): cool_until[j] = max(cool_until.get(j, -1), i + COOL)
    if t["side"] == "miss": miss_by[t["date"]] = miss_by.get(t["date"], 0) + 1
    if t["side"] == "skip_lot": skip_by[t["date"]] = skip_by.get(t["date"], 0) + 1
# on high-target days with empty slots: what blocks new names?
rows = []
for k, d in enumerate(ds[:-1]):
    if not (E[k] >= 1.25): continue
    i = di[d]; held = set(dl[k]["hold"]); vac = 12 - len(held)
    if vac <= 0: continue
    top = set(np.where(rp[i] <= 12)[0]) - held
    cooling = {j for j in top if cool_until.get(j, -1) > i}
    conf = {j for j in top - cooling if np.all(rp[max(0, i - 2): i + 1, j] <= 12)}
    held_in_top = len(set(np.where(rp[i] <= 12)[0]) & held)
    rows.append(dict(vac=vac, top_free=len(top), cooling=len(cooling), unconfirmed=len(top - cooling - conf), cand=len(conf),
                     held_in_top=held_in_top, held_out_top=len(held) - held_in_top, miss=miss_by.get(ds[k + 1], 0), skip=skip_by.get(ds[k + 1], 0)))
X = pd.DataFrame(rows)
out["hi_vacancy"] = dict(days=len(X), vac_mean=round(X.vac.mean(), 1), held_in_top12=round(X.held_in_top.mean(), 1), held_outside_top12=round(X.held_out_top.mean(), 1),
                         top12_not_held=round(X.top_free.mean(), 1), cooling=round(X.cooling.mean(), 2), not_3days=round(X.unconfirmed.mean(), 2),
                         candidates=round(X.cand.mean(), 2), zero_cand_days=round((X.cand == 0).mean() * 100), limit_miss_next=round(X.miss.mean(), 2),
                         skip_lot_next=round(X.skip.mean(), 2))
# all buy attempts: share that missed the +3% limit
buys = sum(t["side"] == "buy" for t in r["trades"]); miss = sum(t["side"] == "miss" for t in r["trades"])
out["fills"] = dict(buys=buys, limit_misses=miss, miss_rate=round(miss / (buys + miss) * 100, 1), skip_lot=sum(t["side"] == "skip_lot" for t in r["trades"]))
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
print(json.dumps(out, ensure_ascii=False, indent=1))
