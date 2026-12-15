"""Build the development panel (2018-05-02 .. 2022-12-30; 2018-11-01 without the p2018 package) for the new model.

Data later than DEV_END is never loaded, so nothing downstream can see it.
Usage: python research/newmodel/prep.py <dir with p2019_2020 p2021_2022 p2023_2024 p2025_2026> <out.npz> <manual_extra.json>
"""
import json, sys, pathlib
import numpy as np, pandas as pd

DEV_END = "2022-12-30"
PERIODS = [("p2019_2020", "2018-11-01", "2020-12-31"), ("p2021_2022", "2021-01-01", "2022-12-31")]
# p2018: official quotes and corporate actions for 2018-05..10 (build_p2018.py), so 120-day features exist on 2019-01-02.
# p2023_2024 is only used for its manual.json (hand-entered 2022 reductions); no prices are read from it.


def num(x, default=None):
    try:
        v = float(str(x).replace(",", ""))
        return v if np.isfinite(v) else default
    except (TypeError, ValueError):
        return default


def main(root, out, extra):
    global PERIODS
    root = pathlib.Path(root)
    if (root / "p2018").exists():
        PERIODS = [("p2018", "2018-05-02", "2018-10-31")] + PERIODS
    rows = {}
    for p, lo, hi in PERIODS:
        for f in sorted((root / p / "research_market_cache").glob("*.json")):
            d = f.name[:10]
            if not d[:4].isdigit() or not (lo <= d <= hi) or d > DEV_END:
                continue
            j = json.loads(f.read_text())
            for k, s in j["stocks"].items():
                if len(k) == 4 and k.isdigit() and k[0] != "0":
                    rows[(d, k)] = (s["open"], s["high"], s["low"], s["close"], s["volume"], j["market"])
    dates = sorted({d for d, _ in rows})
    ticks = sorted({k for _, k in rows})
    di = {d: i for i, d in enumerate(dates)}; ti = {k: i for i, k in enumerate(ticks)}
    O, H, L, C, V = (np.full((len(dates), len(ticks)), np.nan) for _ in range(5))
    market = {}
    for (d, k), (o, h, l, c, v, m) in rows.items():
        i, j = di[d], ti[k]
        vals = [num(x) for x in (o, h, l, c, v)]
        if None in vals or min(vals[:4]) <= 0:
            continue
        O[i, j], H[i, j], L[i, j], C[i, j], V[i, j] = vals
        market[k] = m

    idx, fz = {}, {}
    for p, lo, hi in PERIODS:
        for d, v in json.loads((root / p / "m7_historical_index.json").read_text()).items():
            if lo <= d <= hi and d <= DEV_END: idx[d] = float(v)
        for d, v in json.loads((root / p / "fz14_research_signals.json").read_text()).items():
            if lo <= d <= hi and d <= DEV_END: fz[d] = float(v["score"])
    index = np.array([idx.get(d, np.nan) for d in dates])
    fz14 = np.array([fz.get(d, np.nan) for d in dates])

    # Hand-entered corporate terms: all packages' manual.json + the 25 reductions filled on 2026-12-11.
    manual = {}
    for p in ("p2019_2020", "p2021_2022", "p2023_2024", "p2025_2026"):
        for x in json.loads((root / p / "manual.json").read_text()):
            manual[(x["date"], x["ticker"])] = x
    for x in json.loads(pathlib.Path(extra).read_text()):
        manual[(x["date"], x["ticker"])] = x

    # Price adjustment uses the exchange's own reference price: factor = ref / prior close.
    # Holder accounting uses explicit terms where known, else a value-preserving cash credit.
    factor = np.ones_like(C)
    limits = {}
    events = []  # (row, col, ratio, cash, stock)
    for p, lo, hi in PERIODS:
        for row in json.loads((root / p / "evidence/event_evidence.json").read_text()):
            e = row["event"]; d, k, r = e["date"], e["ticker"], e["raw"]
            if not (lo <= d <= hi) or d > DEV_END or d not in di or k not in ti:
                continue
            i, j = di[d], ti[k]
            prev = num(e.get("prev"))
            ref = num(e.get("ref")) or num(r.get("恢復買賣參考價")) or num(r.get("減資恢復買賣開始日參考價格")) or num(r.get("恢復買賣開始參考價"))
            up = num(r.get("漲停價格")); dn = num(r.get("跌停價格"))
            if up and dn: limits[(i, j)] = (up, dn)
            if not prev or not ref:
                continue
            f = ref / prev
            factor[i, j] *= f
            src = e["source"]
            if "reduction" in src or "par" in src:
                m = manual.get((d, k), {})
                ratio = num(m.get("ratio")); cash = num(m.get("cash_per_old_share"), 0.0)
                if not ratio:
                    ratio, cash = prev / ref, 0.0  # value-preserving fallback
                events.append((i, j, ratio, cash, 0.0))
            else:
                c = sorted(row["secondary_candidates"], key=lambda z: z.get("AnnouncementDate", ""), reverse=True)
                c = c[0] if c else {}
                cash = (num(c.get("CashEarningsDistribution"), 0) + num(c.get("CashStatutorySurplus"), 0)) if c.get("CashExDividendTradingDate") == d else 0.0
                stock = (num(c.get("StockEarningsDistribution"), 0) + num(c.get("StockStatutorySurplus"), 0)) / 10 if c.get("StockExDividendTradingDate") == d else 0.0
                if not cash and not stock:
                    cash = prev - ref  # value-preserving fallback
                events.append((i, j, 1.0, cash, stock))
    adj = C / np.cumprod(factor, axis=0)
    ev = np.array(events, dtype=float) if events else np.zeros((0, 5))
    lim = np.array([(i, j, u, d) for (i, j), (u, d) in limits.items()], dtype=float)
    np.savez_compressed(out, dates=np.array(dates), ticks=np.array(ticks), O=O, H=H, L=L, C=C, V=V, adj=adj,
                        index=index, fz14=fz14, events=ev, limits=lim,
                        markets=np.array([market.get(k, "") for k in ticks]))
    print("PANEL", len(dates), dates[0], dates[-1], "tickers", len(ticks), "events", len(ev),
          "index_missing", int(np.isnan(index).sum()), "fz14_missing", int(np.isnan(fz14).sum()))


if __name__ == "__main__":
    main(*sys.argv[1:4])
