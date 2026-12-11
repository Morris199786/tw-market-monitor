"""'Strong, then resting' conditions vs two-week leaders and losers (development years).
At day t (every 5th day): does the stock land in the top / bottom 50 of the pool over the next 10 trading days?
Usage: python rest_study.py <dev.npz> <master.json> <out.json>"""
import json, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, C, H, L, V, a, Oa, dates

P = lambda x: x.where(pool).rank(axis=1, pct=True)
mom = P(F["mom_r120_skip20"]); r60r = P(F["mom_r60"]); clr = P(F["close_loc20"])
r15 = a / a.shift(15) - 1; r10 = a / a.shift(10) - 1
hi15 = a.rolling(15).max(); lo15 = a.rolling(15).min(); range15 = hi15 / lo15 - 1
m20 = a.rolling(20, min_periods=18).mean(); m60 = a.rolling(60, min_periods=55).mean()
btw = lambda x, lo, hi: (x >= lo) & (x <= hi)
flat = btw(r15, -0.05, 0.05)
dry = V.rolling(5).mean() / V.rolling(20, min_periods=15).mean() < 1.0
brk_rest = (a > hi15.shift(1)) & flat.shift(1, fill_value=False) & (range15.shift(1) < 0.15)
strong = mom >= 0.7
COND = {
    "A 中期強勢前30%（基準）": strong,
    "B 強勢＋15日漲跌在±5%": strong & flat,
    "C 強勢＋15日±5%＋站上月線": strong & flat & (a > m20),
    "D 強勢＋15日-8%~+3%＋站上季線（拉回）": strong & btw(r15, -0.08, 0.03) & (a > m60),
    "E 強勢＋15日振幅<12%": strong & (range15 < 0.12),
    "F 強勢＋15日±5%＋振幅<12%＋站上月線": strong & flat & (range15 < 0.12) & (a > m20),
    "G 60日漲幅前20%＋15日±5%": (r60r >= 0.8) & flat,
    "H 強勢＋15日漲>10%（還在過熱，對照）": strong & (r15 > 0.10),
    "I C＋收盤位置前50%": strong & flat & (a > m20) & (clr >= 0.5),
    "J C＋近5日量縮": strong & flat & (a > m20) & dry,
    "K 強勢＋休息後今天突破15日高": strong & brk_rest,
    "L 選股v2（強勢＋收盤位置前10%）": strong & (clr >= 0.9),
}
f10 = a.shift(-10) / Oa.shift(-1) - 1
rank_close = (a.shift(-10) / a - 1).where(pool)            # ranking used to define the two-week top / bottom 50
rows = [d for d in dates if d >= "2019-01-02"][::5]
rows = [d for d in rows if dates.index(d) + 10 < len(dates)]
PER = {"19-20": ("2019", "2020"), "21-22": ("2021", "2022")}
def stats(c, per):
    ds = [d for d in rows if per[0] <= d[:4] <= per[1]]
    n = top = bot = base_top = 0; ex = []
    for d in ds:
        rc = rank_close.loc[d]; ok = rc.notna() & pool.loc[d]
        if ok.sum() < 100: continue
        order = rc[ok].sort_values(); topset = set(order.index[-50:]); botset = set(order.index[:50])
        sel = c.loc[d] & ok
        names = sel.index[sel.values]
        n += len(names); top += sum(t in topset for t in names); bot += sum(t in botset for t in names)
        base_top += 50 / ok.sum() * len(names)
        fr = f10.loc[d]; pm = fr[ok].mean(); ex += list(fr[names].dropna() - pm)
    ex = np.array(ex); days = len(ds)
    return dict(per_day=n / days, top=top / n, bottom=bot / n, base=base_top / n, top_lift=top / base_top, bot_lift=bot / base_top,
                ex_mean=float(ex.mean()), ex_median=float(np.median(ex)), beat=float((ex > 0).mean()))
res = {}
print(f"{'condition':38s} | 19-20: n/day top%  bot%  lift(top/bot) ex10 med beat | 21-22")
for k, c in COND.items():
    s = {p: stats(c, v) for p, v in PER.items()}; res[k] = s
    f = lambda x: f"{x['per_day']:5.0f} {x['top']*100:4.1f} {x['bottom']*100:4.1f} {x['top_lift']:4.2f}/{x['bot_lift']:4.2f} {x['ex_mean']*100:+5.2f} {x['ex_median']*100:+5.2f} {x['beat']*100:3.0f}%"
    print(f"{k:38s} | {f(s['19-20'])} | {f(s['21-22'])}", flush=True)
json.dump(res, open(sys.argv[3], "w"), indent=1)
