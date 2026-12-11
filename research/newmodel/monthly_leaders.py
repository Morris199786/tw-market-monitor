"""Monthly (and two-week) leaders: the 50 best stocks of each window, 2019-2022.
Before: chart features at the start of the window (percentile within the pool; 0.5 = like everyone else).
During: the path inside the window. After: do leaders keep leading next window? Overlap with selection v2.
Usage: python monthly_leaders.py <dev.npz> <master.json> <out.json> <png_dir>"""
import json, os, sys, warnings; warnings.filterwarnings("ignore")
import numpy as np, pandas as pd
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from factor_screen import F, pool, C, O, H, L, V, a, ret, dates, idx, D, master
from selection import rule_model

TOP = 50
P = lambda x: x.where(pool).replace([np.inf, -np.inf], np.nan).rank(axis=1, pct=True)
rng = (H - L).replace(0, np.nan)
hi60 = a.rolling(60, min_periods=55).max(); lo60 = a.rolling(60, min_periods=55).min()
v20 = V.rolling(20, min_periods=15).mean()
feat = {
    "中期強勢(120日去近20日)": F["mom_r120_skip20"], "60日漲幅": F["mom_r60"], "20日漲幅": F["mom_r20"], "5日漲幅": -F["rev_r5"],
    "收盤位置(20日)": F["close_loc20"], "紅K實體(20日)": ((C - O) / rng).rolling(20, min_periods=15).mean(),
    "離60日高點近": F["near_hi60"], "60日區間位置": (a - lo60) / (hi60 - lo60), "站上季線幅度": F["above_ma60"],
    "量增(20/60)": F["vol_surge20_60"], "量增(5/60)": F["vol_surge5_60"], "近20日漲停數": F["limitups20"],
    "波動(60日)": -F["low_vol60"], "產業60日強度": F["ind_mom60"], "成交值大小": F["big_size"], "股價低": -np.log(C),
    "盤整收斂(60日區間窄)": -(hi60 / lo60 - 1),
}
R = {k: P(v) for k, v in feat.items()}
M = rule_model(D, master)
sel_rank = pd.DataFrame(M["rank_pos"], index=dates, columns=a.columns)
d0 = dates.index("2019-01-02")

def windows(kind):
    ds = dates[d0:]
    if kind == "month":
        keys = sorted({d[:7] for d in ds}); return [(k, dates.index(next(d for d in ds if d[:7] == k)), dates.index([d for d in ds if d[:7] == k][-1])) for k in keys]
    out = []
    for s in range(d0, len(dates) - 1, 10):
        out.append((dates[s], s, min(s + 9, len(dates) - 1)))
    return out

def study(kind):
    W = windows(kind); rows = []; paths_top = []; paths_pool = []; pre_top = []; pre_pool = []; prev_top = set()
    A = a.to_numpy(); PO = pool.to_numpy()
    for n, (key, s, e) in enumerate(W):
        b = s - 1; ok = PO[b] & np.isfinite(A[b]) & np.isfinite(A[e])
        r = np.where(ok, A[e] / A[b] - 1, np.nan)
        order = np.argsort(-np.nan_to_num(r, nan=-9)) if os.environ.get("SIDE") != "bottom" else np.argsort(np.nan_to_num(r, nan=9)); top = order[:TOP]
        nxt = W[n + 1] if n + 1 < len(W) else None
        row = dict(window=key, top_mean=float(np.nanmean(r[top])), top_min=float(r[top].min()), pool_median=float(np.nanmedian(r)),
                   index=float(idx.iloc[e] / idx.iloc[b] - 1), repeat_prev=len(prev_top & set(top)) / TOP)
        for f, x in R.items():
            row[f] = float(np.nanmean(x.iloc[b].to_numpy()[top]))
        sr = sel_rank.iloc[b].to_numpy()
        row["v2前12名抓到"] = int(np.sum(sr[top] <= 12)); row["v2候選(強勢前30%)佔比"] = float(np.mean(np.isfinite(sr[top])))
        # inside the window
        seg = A[b:e + 1][:, top] / A[b, top]
        peak_day = np.nanargmax(seg, axis=0); dd = np.nanmin(seg / np.fmax.accumulate(seg, axis=0), axis=0) - 1
        first5 = (seg[min(5, len(seg) - 1)] - 1) / (seg[-1] - 1)
        row.update(peak_day_median=float(np.median(peak_day)), max_pullback_median=float(np.median(dd)), first5_share_median=float(np.nanmedian(first5)),
                   limitup_share=float(np.mean(np.nanmax(ret.to_numpy()[s:e + 1][:, top], axis=0) > 0.095)))
        # next window
        if nxt:
            _, s2, e2 = nxt; ok2 = PO[s2 - 1] & np.isfinite(A[e2]) & np.isfinite(A[s2 - 1])
            r2 = np.where(ok2, A[e2] / A[s2 - 1] - 1, np.nan)
            row["next_top_mean"] = float(np.nanmean(r2[top])); row["next_pool_mean"] = float(np.nanmean(r2))
            row["next_beat_pool"] = float(np.nanmean(r2[top] > np.nanmedian(r2)))
        rows.append(row); prev_top = set(top)
        L_ = 23 if kind == "month" else 10
        pt = np.full(L_ + 1, np.nan); pp = np.full(L_ + 1, np.nan)
        k = min(L_ + 1, e - b + 1); pt[:k] = np.nanmean(seg[:k], axis=1)
        allseg = A[b:e + 1][:, ok] / A[b, ok]; pp[:k] = np.nanmedian(allseg[:k], axis=1)
        paths_top.append(pt); paths_pool.append(pp)
        if b >= 60:
            pre = A[b - 60:b + 1] / A[b]; pre_top.append(np.nanmedian(pre[:, top], axis=1)); pre_pool.append(np.nanmedian(pre[:, ok], axis=1))
    return pd.DataFrame(rows), dict(top=np.nanmean(paths_top, 0), pool=np.nanmean(paths_pool, 0), pre_top=np.nanmean(pre_top, 0), pre_pool=np.nanmean(pre_pool, 0),
                                    by_year={y: dict(top=np.nanmean([p for p, w in zip(paths_top, W) if w[0][:4] == y], 0), pre_top=np.nanmean([p for p, w in zip(pre_top, [w for w in W if w[1] - 1 >= 60]) if w[0][:4] == y], 0)) for y in ["2019", "2020", "2021", "2022"]})

out = {}
for kind in ("month", "2week"):
    df, paths = study(kind)
    fcols = list(feat)
    summary = {f: dict(mean_rank=float(df[f].mean()), months_above=float((df[f] > 0.5).mean()),
                       by_year={y: float(df[df.window.str[:4] == y][f].mean()) for y in ["2019", "2020", "2021", "2022"]}) for f in fcols}
    out[kind] = dict(rows=df.to_dict("records"), features=summary,
                     path=dict(top=paths["top"].tolist(), pool=paths["pool"].tolist(), pre_top=paths["pre_top"].tolist(), pre_pool=paths["pre_pool"].tolist()))
    print(f"===== {kind}: {len(df)} windows | top{TOP} mean {df.top_mean.mean()*100:.1f}% (pool median {df.pool_median.mean()*100:.1f}%), cutoff (50th) median {df.top_min.median()*100:.1f}%")
    print(f"repeat from previous window {df.repeat_prev.mean()*100:.0f}% | next window: leaders {df.next_top_mean.mean()*100:+.2f}% vs pool {df.next_pool_mean.mean()*100:+.2f}%, beat pool median {df.next_beat_pool.mean()*100:.0f}%")
    print(f"inside: peak day median {df.peak_day_median.median():.0f} | max pullback median {df.max_pullback_median.median()*100:.1f}% | share of gain in first 5 days {df.first5_share_median.median()*100:.0f}% | hit limit-up {df.limitup_share.mean()*100:.0f}%")
    print(f"selection v2 top-12 at start caught {df['v2前12名抓到'].mean():.1f} of 50; in v2 candidates (trend top 30%) {df['v2候選(強勢前30%)佔比'].mean()*100:.0f}%")
    print("feature (avg percentile of leaders at start; 0.50 = neutral) | share of windows above 0.5 | 2019 2020 2021 2022")
    for f in sorted(fcols, key=lambda f: -summary[f]["mean_rank"]):
        s = summary[f]; print(f"  {f:22s} {s['mean_rank']:.2f} | {s['months_above']*100:3.0f}% | " + " ".join(f"{v:.2f}" for v in s["by_year"].values()))
    if kind == "month":
        print("next-month return of this month's leaders by year:", {y: round((g.next_top_mean - g.next_pool_mean).mean() * 100, 2) for y, g in df.groupby(df.window.str[:4])})
json.dump(out, open(sys.argv[3], "w"), indent=1, default=float)

# charts
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
from matplotlib import font_manager
font_manager.fontManager.addfont("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"); plt.rcParams["font.family"] = "WenQuanYi Zen Hei"; plt.rcParams["axes.unicode_minus"] = False
os.makedirs(sys.argv[4], exist_ok=True)
df, paths = study("month")
fig, ax = plt.subplots(1, 2, figsize=(12, 4.5), dpi=150)
x = np.arange(-60, 1)
ax[0].plot(x, (paths["pre_top"] - 1) * 100, color="#c0392b", lw=2, label="當月前50名")
ax[0].plot(x, (paths["pre_pool"] - 1) * 100, color="#7f8c8d", lw=2, label="全部股票（中位數）")
for y, c in zip(["2019", "2020", "2021", "2022"], ["#f5b7b1", "#f1948a", "#ec7063", "#e74c3c"]):
    ax[0].plot(x, (paths["by_year"][y]["pre_top"] - 1) * 100, color=c, lw=1, ls="--", label=f"前50名 {y}")
ax[0].set_title("月初之前 60 個交易日（月初 = 0%）"); ax[0].set_xlabel("交易日（0 = 上月最後一天）"); ax[0].set_ylabel("相對月初的漲跌 %"); ax[0].legend(fontsize=7); ax[0].grid(alpha=.3)
x2 = np.arange(0, 24)
ax[1].plot(x2, (paths["top"] - 1) * 100, color="#c0392b", lw=2, label="當月前50名（平均）")
ax[1].plot(x2, (paths["pool"] - 1) * 100, color="#7f8c8d", lw=2, label="全部股票（中位數）")
ax[1].set_title("月內走勢（平均）"); ax[1].set_xlabel("月內第幾個交易日"); ax[1].legend(fontsize=8); ax[1].grid(alpha=.3)
plt.tight_layout(); plt.savefig(f"{sys.argv[4]}/monthly_leaders_path.png"); plt.close()
key = ["中期強勢(120日去近20日)", "60日漲幅", "20日漲幅", "收盤位置(20日)", "離60日高點近", "量增(20/60)", "近20日漲停數", "波動(60日)", "產業60日強度", "股價低"]
mat = np.array([[r[k] for r in out["month"]["rows"]] for k in key])
fig, ax = plt.subplots(figsize=(14, 4.2), dpi=150)
im = ax.imshow(mat, aspect="auto", cmap="RdBu_r", vmin=0.2, vmax=0.8)
ax.set_yticks(range(len(key))); ax.set_yticklabels(key, fontsize=8)
ax.set_xticks(range(0, len(out["month"]["rows"]), 3)); ax.set_xticklabels([r["window"] for r in out["month"]["rows"]][::3], fontsize=7, rotation=45)
ax.set_title("每月前50名在月初的特徵百分位（紅 = 高於一般股票，藍 = 低於）"); plt.colorbar(im, ax=ax, fraction=0.02)
plt.tight_layout(); plt.savefig(f"{sys.argv[4]}/monthly_leaders_features.png"); plt.close()
print("charts saved")
