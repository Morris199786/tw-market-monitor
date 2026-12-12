"""Monthly report of one configuration (selection v2, development years).
Trades are rebuilt from fills (partial water trims are share-weighted into their position).
Usage: python report_monthly.py <dev.npz> <master.json> <out.json> [params-json] [start]"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import D, master
from selection import rule_model
from sim import simulate, CAPITAL

P = dict(n=12, confirm=3, weight="equal", pool="all", guard=0.15, buy="limit", limit_pct=0.03, water="C", trail=0.99,
         trend_ma=60, trend_days=2, adaptive=True, stop=0.10, cap=2.0)
if len(sys.argv) > 4 and sys.argv[4]: P.update(json.loads(sys.argv[4]))
START = sys.argv[5] if len(sys.argv) > 5 else "2019-07-01"
RM = dict(P.get("rm", {})); RM.setdefault("jump_th", P.get("jump_th", 0.22))
M = rule_model(D, master, **RM)
END = sys.argv[6] if len(sys.argv) > 6 else "2022-12-30"
r = simulate(D, M, P, start=START, end=END, record=True)
dates = D["dates"]; di = {d: i for i, d in enumerate(dates)}; tj = {t: j for j, t in enumerate(D["ticks"])}
adjf, C, idx = M["adjf"], D["C"], D["index"]
nav = np.array(r["nav"]); ds = r["dates"]; daily = r["daily"]; i0 = di[ds[0]]
adjp = lambda i, j, px: px * adjf[i, j] / C[i, j]

# ---- rebuild positions: a position closes when its ticker leaves the daily holdings
trades = []; cur = {}
for t in r["trades"]:
    if t["side"] == "miss": continue
    i = di[t["date"]]; j = tj[t["ticker"]]; k = ds.index(t["date"])
    if t["side"] == "buy" and j not in cur:
        cur[j] = dict(ticker=t["ticker"], buy_date=t["date"], bi=i, entry=adjp(i, j, t["price"]), gross=t["gross"],
                      part=t["gross"] / max(float(D["V"][i, j] * C[i, j]), 1.0),
                      part20=t["gross"] / max(float(np.nanmean(D["V"][max(0, i - 20):i, j] * C[max(0, i - 20):i, j])), 1.0),
                      L=daily[k - 1]["gross"] / nav[k - 1] if k > 0 else 0.0, E=daily[k - 1].get("E") if k > 0 else None,
                      fz=daily[k - 1]["fz"] if k > 0 else None, sells=[])
    elif t["side"] == "sell" and j in cur:
        q = cur[j]; q["sells"].append((i, adjp(i, j, t["price"]), t["shares"], t["reason"]))
        if j not in daily[k]["hold"]:              # fully closed today
            sh = np.array([s[2] for s in q["sells"]], float); w = sh / sh.sum()
            px = float(np.sum(w * np.array([s[1] for s in q["sells"]])))
            last = q["sells"][-1][0]
            days = float(np.sum(w * np.array([s[0] - q["bi"] for s in q["sells"]])))
            ir = idx[last] / idx[q["bi"] - 1] - 1
            trades.append(dict(ticker=q["ticker"], buy=q["buy_date"], sell=dates[last], days=days, ret=px / q["entry"] - 1,
                               index=ir, excess=px / q["entry"] - 1 - ir, reason=q["sells"][-1][3], L=q["L"], E=q["E"], fz=q["fz"],
                               gross=q["gross"], part=q["part"], part20=q["part20"],
                               peak=float(np.nanmax(adjf[q["bi"]:last + 1, j]) / q["entry"] - 1)))
            del cur[j]
T = pd.DataFrame(trades); T["month"] = T.sell.str[:7]

# ---- monthly table
rows = []; prev_nav, prev_idx, peak = float(P.get("capital", CAPITAL)), idx[i0 - 1], float(P.get("capital", CAPITAL))
months = sorted({d[:7] for d in ds})
for m in months:
    ks = [k for k, d in enumerate(ds) if d[:7] == m]; e = ks[-1]
    rn = nav[e] / prev_nav - 1; ri = idx[i0 + e] / prev_idx - 1
    peak = max(peak, nav[:e + 1].max()); dd = nav[e] / peak - 1
    L = np.array([daily[k]["gross"] / nav[k] for k in ks]); E = np.array([daily[k].get("E", np.nan) for k in ks])
    t = T[T.month == m]
    cost0 = daily[ks[0] - 1]["trade_cost"] + daily[ks[0] - 1]["interest"] if ks[0] > 0 else 0
    cost = daily[e]["trade_cost"] + daily[e]["interest"] - cost0
    rows.append(dict(month=m, ret=rn, index=ri, excess=rn - ri, beat=rn > ri, nav_end=nav[e], drawdown=dd,
                     exposure_avg=L.mean(), exposure_target=float(np.nanmean(E)), holdings_avg=float(np.mean([daily[k]["n"] for k in ks])),
                     fz14_avg=float(np.mean([daily[k]["fz"] for k in ks])), guard_days=int(sum(daily[k]["guard"] for k in ks)),
                     trades=len(t), win_rate=(t.ret > 0).mean() if len(t) else np.nan, avg_ret=t.ret.mean() if len(t) else np.nan,
                     median_ret=t.ret.median() if len(t) else np.nan, median_excess=t.excess.median() if len(t) else np.nan,
                     beat_index_rate=(t.excess > 0).mean() if len(t) else np.nan, avg_days=t.days.mean() if len(t) else np.nan,
                     avg_win=t[t.ret > 0].ret.mean() if (t.ret > 0).any() else np.nan, avg_loss=t[t.ret <= 0].ret.mean() if (t.ret <= 0).any() else np.nan,
                     cost=cost, cost_pct=cost / prev_nav))
    prev_nav, prev_idx = nav[e], idx[i0 + e]
MO = pd.DataFrame(rows)

# ---- exposure buckets (daily, by exposure held at the previous close)
dl = []
for k in range(1, len(ds)):
    dl.append(dict(L=daily[k - 1]["gross"] / nav[k - 1], r=nav[k] / nav[k - 1] - 1, ri=idx[i0 + k] / idx[i0 + k - 1] - 1, fz=daily[k - 1]["fz"]))
DL = pd.DataFrame(dl)
bins = [-0.01, 0.25, 0.75, 1.25, 1.75, 9]; labels = ["0-25%", "25-75%", "75-125%", "125-175%", ">175%"]
DL["bucket"] = pd.cut(DL.L, bins, labels=labels)
EXP = DL.groupby("bucket").apply(lambda g: pd.Series(dict(days=len(g), share=len(g) / len(DL), strat_daily=g.r.mean(), index_daily=g.ri.mean(),
                                                           beat_days=(g.r > g.ri).mean(), strat_cum=np.prod(1 + g.r) - 1, index_cum=np.prod(1 + g.ri) - 1,
                                                           index_up_days=(g.ri > 0).mean()))).reset_index()
T["bucket"] = pd.cut(T.L, bins, labels=labels)
EXT = T.groupby("bucket").apply(lambda g: pd.Series(dict(trades=len(g), win=(g.ret > 0).mean(), avg=g.ret.mean(), median=g.ret.median(),
                                                         median_excess=g.excess.median(), beat_index=(g.excess > 0).mean(), days=g.days.mean(),
                                                         idx_avg=g["index"].mean(), idx_median=g["index"].median(), idx_win=(g["index"] > 0).mean()))).reset_index()
fzb = pd.cut(T.fz, [-1, 20, 35, 55, 70, 101], labels=["<20", "20-35", "35-55", "55-70", ">=70"])
FZT = T.groupby(fzb).apply(lambda g: pd.Series(dict(trades=len(g), win=(g.ret > 0).mean(), avg=g.ret.mean(), median=g.ret.median(),
                                                    beat_index=(g.excess > 0).mean()))).reset_index().rename(columns={"fz": "fz14_at_entry"})
REA = T.groupby("reason").apply(lambda g: pd.Series(dict(trades=len(g), win=(g.ret > 0).mean(), avg=g.ret.mean(), median=g.ret.median(),
                                                          days=g.days.mean(), giveback=(((1 + g.ret) / (1 + g.peak)) - 1).mean()))).reset_index()
YR = T.assign(year=T.sell.str[:4]).groupby("year").apply(lambda g: pd.Series(dict(trades=len(g), win=(g.ret > 0).mean(), avg=g.ret.mean(), median=g.ret.median(),
                                                                                  median_excess=g.excess.median(), beat_index=(g.excess > 0).mean(), days=g.days.mean(),
                                                                                  avg_win=g[g.ret > 0].ret.mean(), avg_loss=g[g.ret <= 0].ret.mean(),
                                                                                  big_winners=(g.ret >= 0.3).mean()))).reset_index()
YR = YR.merge(MO.assign(year=MO.month.str[:4]).groupby("year").apply(lambda g: pd.Series(dict(
    months_beat=int(g.beat.sum()), months=len(g), ret=np.prod(1 + g.ret) - 1, index=np.prod(1 + g["index"]) - 1, exposure=g.exposure_avg.mean(),
    cost_pct=g.cost_pct.sum()))).reset_index(), on="year")
top = T.sort_values("ret", ascending=False)
# ---- risk, costs and concentration (standard block for every backtest report)
CAP0 = float(P.get("capital", CAPITAL)); navs = pd.Series(nav, index=ds); peak_s = navs.cummax(); dd_s = navs / peak_s - 1
trough = dd_s.idxmin(); pk = navs[:trough].idxmax(); rec = navs[trough:][navs[trough:] >= navs[pk]]
ydd = {y: float((g / g.cummax() - 1).min()) for y, g in navs.groupby(navs.index.str[:4])}
YR["mdd"] = YR.year.map(ydd); YR["month_beat_rate"] = YR.months_beat / YR.months
YR["beat_year"] = YR.ret > YR["index"]
T["pnl"] = T.gross * T.ret
tk = T.groupby("ticker").pnl.sum().sort_values(ascending=False)
wins, losses = T[T.pnl > 0].pnl.sum(), -T[T.pnl <= 0].pnl.sum()
n_years = len(nav) / 245
cagr_x = lambda drop: float(((nav[-1] - drop) / CAP0) ** (1 / n_years) - 1)
c = r["costs"]
risk = dict(mdd=float(dd_s.min()), mdd_peak=pk, mdd_trough=trough, mdd_recovered=rec.index[0] if len(rec) else None,
            fee_pct=c["fee"] / CAP0, tax_pct=c["tax"] / CAP0, interest_pct=c["interest"] / CAP0,
            profit_factor=float(wins / losses) if losses > 0 else None, payoff=float(T[T.ret > 0].ret.mean() / -T[T.ret <= 0].ret.mean()),
            top5_share=float(T.pnl.nlargest(5).sum() / wins), best_ticker=tk.index[0], best_ticker_pnl_pct=float(tk.iloc[0] / CAP0),
            cagr_ex_best=cagr_x(tk.iloc[0]), cagr_ex_top3=cagr_x(tk.iloc[:3].sum()),
            avg_exposure=float(np.mean([daily[k]["gross"] / nav[k] for k in range(len(ds))])), avg_names=float(np.mean([daily[k]["n"] for k in range(len(ds))])),
            month_beat_rate=float(MO.beat.mean()), years_beat=int(YR.beat_year.sum()), years=len(YR), capital=CAP0, final=float(nav[-1]))
out = dict(params=P, start=START, end=END, idx_cagr=float((idx[di[ds[-1]]] / idx[i0 - 1]) ** (245 / len(ds)) - 1), cagr=r["cagr"], mdd=r["mdd"], risk=risk, years=r["years"], monthly=MO.to_dict("records"), exposure_daily=EXP.to_dict("records"),
           exposure_trades=EXT.to_dict("records"), fz14_trades=FZT.to_dict("records"), exit_reasons=REA.to_dict("records"), yearly=YR.to_dict("records"),
           trades=T.drop(columns=["bucket"]).to_dict("records"),
           overall=dict(trades=len(T), win=(T.ret > 0).mean(), avg=T.ret.mean(), median=T.ret.median(), median_excess=T.excess.median(),
                        beat_index=(T.excess > 0).mean(), days=T.days.mean(), days_median=T.days.median(), avg_win=T[T.ret > 0].ret.mean(),
                        avg_loss=T[T.ret <= 0].ret.mean(), part_median=T.part.median(), part_p90=T.part.quantile(.9), part20_median=T.part20.median(),
                        part20_p90=T.part20.quantile(.9), part_over10=(T.part > .1).mean(), gross_median=T.gross.median(), months_beat=int(MO.beat.sum()), months=len(MO),
                        top10_trades=top.head(10)[["ticker", "buy", "sell", "ret"]].to_dict("records")))
json.dump(out, open(sys.argv[3], "w"), indent=1, default=lambda x: None if x is None or (isinstance(x, float) and np.isnan(x)) else (bool(x) if isinstance(x, np.bool_) else float(x)))
pd.set_option("display.width", 250); pd.set_option("display.max_columns", 30)
print("CAGR", round(r["cagr"] * 100, 1), "MDD", round(r["mdd"] * 100, 1), {k: (round(v, 3) if isinstance(v, float) else v) for k, v in out["overall"].items() if k != "top10_trades"})
print(YR.round(3).to_string()); print(EXP.round(4).to_string()); print(EXT.round(3).to_string()); print(FZT.round(3).to_string()); print(REA.round(3).to_string())
print(MO[["month", "ret", "index", "excess", "exposure_avg", "trades", "win_rate", "avg_ret", "median_ret", "median_excess", "avg_days", "drawdown"]].round(3).to_string())
