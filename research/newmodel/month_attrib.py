"""Why only about half the months beat the index: split each month's excess return into an exposure part and a stock-picking part.
Daily: excess = r - ri = (L-1)*ri [exposure: holding more or less than 100%] + (r - L*ri) [picking, costs, interest].
Usage: python month_attrib.py <dev.npz> <master.json> <out.json> [capital]"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master, dates
from selection import rule_model
from sim import simulate
cap0 = float(sys.argv[4]) if len(sys.argv) > 4 else 6e6
P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99, trend_ma=60,
         trend_days=2, adaptive=True, stop=0.10, cap=1.75, lot_round="round", def_off=60, def_days=2, def_ma20=True, cool=5, capital=cap0)
M = rule_model(D, master); r = simulate(D, M, P, start="2019-01-02", record=True)
idx = np.asarray(D["index"], float); di = {d: i for i, d in enumerate(dates)}
nav = np.array(r["nav"], float); ds = r["dates"]; dl = r["daily"]
rows = []
for k, d in enumerate(ds):
    i = di[d]; prev = nav[k - 1] if k else cap0; Lp = dl[k - 1]["gross"] / nav[k - 1] if k else 0.0
    rt = nav[k] / prev - 1; ri = idx[i] / idx[i - 1] - 1
    rows.append(dict(m=d[:7], r=rt, ri=ri, L=Lp, expo=(Lp - 1) * ri, pick=rt - Lp * ri, defense=dl[k - 1].get("E", 1) == 0 if k else False))
X = pd.DataFrame(rows)
g = X.groupby("m")
MO = pd.DataFrame(dict(ret=g.r.apply(lambda s: np.prod(1 + s) - 1), idx=g.ri.apply(lambda s: np.prod(1 + s) - 1), L=g.L.mean(),
                       expo=g.expo.sum(), pick=g.pick.sum(), defense_days=g.defense.sum(), days=g.size()))
MO["excess"] = MO.ret - MO.idx; MO["beat"] = MO.excess > 0
def cause(x):
    if x.beat: return "贏"
    if x.L < 0.25: return "水位很低（防守為主）"
    if x.expo < x.pick: return "水位拖累為主"
    return "選股落後為主"
MO["cause"] = MO.apply(cause, axis=1)
W, Lo = MO[MO.beat], MO[~MO.beat]
pct = lambda v: round(float(v) * 100, 1)
out = dict(capital=cap0, months=len(MO), beat=int(MO.beat.sum()),
    win_months=dict(avg=pct(W.excess.mean()), median=pct(W.excess.median()), max=pct(W.excess.max())),
    lose_months=dict(avg=pct(Lo.excess.mean()), median=pct(Lo.excess.median()), worst=pct(Lo.excess.min()), worst_month=Lo.excess.idxmin()),
    lose_by_cause={c: dict(n=len(x), avg_excess=pct(x.excess.mean()), idx_avg=pct(x.idx.mean()), L=round(float(x.L.mean()) * 100))
                   for c, x in Lo.groupby("cause")},
    lose_sum=dict(expo=pct(Lo.expo.sum()), pick=pct(Lo.pick.sum())), win_sum=dict(expo=pct(W.expo.sum()), pick=pct(W.pick.sum())),
    by_index_month={k: dict(n=len(x), beat=int(x.beat.sum()), avg_excess=pct(x.excess.mean()), L=round(float(x.L.mean()) * 100))
                    for k, x in MO.groupby(pd.cut(MO.idx, [-1, -0.03, 0, 0.03, 1], labels=["大盤跌>3%", "大盤小跌", "大盤小漲", "大盤漲>3%"]))},
    small_loss=int((Lo.excess > -0.02).sum()), big_loss=int((Lo.excess < -0.05).sum()),
    table=MO.reset_index().round(4).to_dict("records"))
json.dump(out, open(sys.argv[3], "w"), ensure_ascii=False, indent=1, default=str)
print(json.dumps({k: v for k, v in out.items() if k != "table"}, ensure_ascii=False, indent=1, default=str))
for x in out["table"]:
    if not x["beat"]: print(x["m"], round(x["ret"]*100,1), round(x["idx"]*100,1), round(x["L"]*100), round(x["expo"]*100,1), round(x["pick"]*100,1), x["cause"])
