"""Daily simulation of the new model on the development panel. Signals at close of day t, orders fill at open of t+1."""
import math
from datetime import date
import numpy as np

CAPITAL = 6_000_000
FIN = 0.6; RATE = 0.0625; FEE = 0.000399; MINFEE = 20; TAX = 0.003
CALL = 1.30; RESTORE = 1.66; MIN_SLOT = 300_000; CAP_ONE = 0.40; BAND = 0.20; OVER = 0.10
COOL = 20; RETRY = 2
TRIM_BAND = 0.50; SMOOTH = 5
DD_GUARD = 0.15; DD_CAP = 0.5; DD_RELEASE = 5
TREND_DAYS = 2; CONFIRM = 3

WATER = {  # (<=35, linear 35..55 from -> to, 55..70, >=70)
    "A": (2.5, 2.5, 1.0, 0.5, 0.0),
    "B": (2.0, 2.0, 1.0, 0.5, 0.25),
    "C": (2.5, 2.5, 0.8, 0.3, 0.0),
}


def fee(g): return max(MINFEE, g * FEE) if g > 0 else 0.0


def tick(p):
    return 0.01 if p < 10 else 0.05 if p < 50 else 0.1 if p < 100 else 0.5 if p < 500 else 1.0 if p < 1000 else 5.0


def floor_tick(p):
    t = tick(p); return math.floor(p / t + 1e-9) * t


def water_map(s, w):
    lo, a, b, mid, hi = WATER[w]
    if s <= 35: return lo
    if s < 55: return a + (b - a) * (s - 35) / 20
    if s < 70: return mid
    return hi


def simulate(D, M, p, start="2019-01-02", end="2022-12-30", record=False):
    dates = D["dates"]; O, H, L, C = D["O"], D["H"], D["L"], D["C"]
    adjf, score, rank_pct = M["adjf"], M["score"], M["rank_pct"]
    ma = {10: M.get("ma10"), 20: M["ma20"], 60: M["ma60"]}[p["trend_ma"]]; rank_pos = M["rank_pos"]
    trend_days = p.get("trend_days", TREND_DAYS); adaptive = p.get("adaptive")  # adaptive: after +30% use the 10-day average
    weak = M.get("cl5") if p.get("weak_close") else None
    vol60 = M["vol60"]; idx = D["index"]; fz = D["fz14"]; idx_ma = M["idx_ma60"]
    idx_ma20 = np.array([np.mean(idx[max(0, k - 19): k + 1]) for k in range(len(idx))])
    with np.errstate(invalid="ignore"):
        above = (adjf > M["ma20"]) & M["pool"]
    breadth = above.sum(1) / np.maximum(M["pool"].sum(1), 1)  # share of pool above its 20-day average
    lim_pct = p.get("limit_pct", 0.03); step = p.get("step", 0.25); smooth = p.get("smooth", SMOOTH)
    T, K = C.shape
    lim = {(int(i), int(j)): (u, d) for i, j, u, d in D["limits"]}
    ev = {}
    for i, j, r, c, s in D["events"]:
        ev.setdefault(int(i), []).append((int(j), r, c, s))
    adjratio = adjf / np.where(np.isfinite(C), C, np.nan)  # adj per raw share on that day

    i0 = next(i for i, d in enumerate(dates) if d >= start)
    i1 = max(i for i, d in enumerate(dates) if d <= end)
    CAP0 = float(p.get("capital", CAPITAL)); cash = CAP0; pos = {}  # j -> dict
    E_prev = 1.0; E_ref = None; defense = False; good = 0
    nav_peak = CAP0; guard = False; calm = 0; guard_days = 0; guard_on = 0; guard_prev = False; holds = []
    cool = {}; attempts = {}; orders_sell = []; orders_buy = []
    nav = []; trades = []; calls = 0; min_maint = 9.9; daily = []
    costs = dict(fee=0.0, tax=0.0, interest=0.0); sold_gross = {}; gross_days = {}
    last_day = None; L_order = {}; want_order = {}
    SLIP = p.get("slip", 0.0); VCAP = p.get("vol_cap"); MOK = M.get("margin_ok") if p.get("margin_filter") else None
    if VCAP:
        Vf = np.nan_to_num(np.asarray(D["V"], float)); cs = np.cumsum(np.vstack([np.zeros((1, Vf.shape[1])), Vf]), 0)
        avgV20 = np.full(Vf.shape, np.nan); avgV20[20:] = (cs[21:] - cs[1:-20])[: Vf.shape[0] - 20] / 20  # mean of days i-19..i
    fin = np.isfinite(C); last_px = np.where(fin.any(0), len(C) - 1 - np.argmax(fin[::-1], 0), -1)
    last_px = np.where(last_px >= len(C) - 1, 10 ** 9, last_px)  # still trading at the end of the panel

    def mv(price_row=None):
        return sum(q["sh"] * q["mark"] for q in pos.values())

    def debt(): return sum(q["debt"] for q in pos.values())

    def accrued(): return sum(q["int"] for q in pos.values())

    def equity(): return cash + mv() - debt() - accrued()

    def sell(j, frac, i, why):
        nonlocal cash
        q = pos[j]; sh = q["sh"] * frac
        if frac < 1:
            sh = min(q["sh"], math.ceil(sh / 1000 - 1e-9) * 1000)
            frac = sh / q["sh"]
        g = sh * q["mark"]; f = fee(g); t = g * TAX
        d_ = q["debt"] * frac; it = q["int"] * frac
        cash += g - f - t - d_ - it
        costs["fee"] += f; costs["tax"] += t; costs["interest"] += it
        y = dates[i][:4]; sold_gross[y] = sold_gross.get(y, 0) + g
        if record: trades.append(dict(date=dates[i], ticker=D["ticks"][j], side="sell", shares=sh, price=q["mark"], gross=g, fee=f, tax=t, reason=why))
        if frac >= 1 - 1e-12:
            holds.append(i - q["open"]); del pos[j]
        else: q["sh"] -= sh; q["debt"] -= d_; q["int"] -= it

    for i in range(i0, i1 + 1):
        d = dates[i]
        # --- before the open: interest and corporate events
        if last_day:
            days = (date.fromisoformat(d) - date.fromisoformat(last_day)).days
            for q in pos.values(): q["int"] += q["debt"] * RATE * days / 365
        last_day = d
        for j, r, c, s in ev.get(i, []):
            if j in pos:
                q = pos[j]; old = q["sh"]
                cash += old * c
                q["sh"] = old * r + old * r * s
                q["entry"] = q["entry"]; q["mark"] = q["mark"] * old / q["sh"]
        # --- delisted / merged away (no more prices in the panel): close at the last traded price
        for j in [j for j in pos if i > last_px[j]]:
            sell(j, 1.0, i, "delist")
        # --- open: execute yesterday's orders
        prev_c = C[i - 1]
        for j, why in orders_sell:
            if j not in pos: continue
            o = O[i, j]
            if not np.isfinite(o): continue
            dn = lim.get((i, j), (None, None))[1] or prev_c[j] * 0.9
            locked = np.isfinite(H[i, j]) and H[i, j] == L[i, j] == o and o <= dn * 1.005
            if locked: continue
            pos[j]["mark"] = o * (1 - SLIP)
            frac = why[1] if isinstance(why, tuple) else 1.0
            reason = why[0] if isinstance(why, tuple) else why
            sell(j, frac, i, reason)
            if reason in ("stop", "trend"): cool[j] = i + p.get("cool", COOL)
        for j, sh, limit, why in (orders_buy or []):
            o = O[i, j]
            if not np.isfinite(o): attempts[j] = attempts.get(j, 0) + 1; continue
            up = lim.get((i, j), (None, None))[0] or prev_c[j] * 1.0995
            ok = o < up - 1e-9 and (limit is None or o <= limit + 1e-9)
            if not ok:
                if record: trades.append(dict(date=d, ticker=D["ticks"][j], side="miss", shares=sh, price=o, gross=0, fee=0, tax=0, reason=why))
                attempts[j] = attempts.get(j, 0) + 1
                if attempts[j] >= RETRY: cool[j] = i + p.get("cool_miss", p.get("cool", COOL)); attempts[j] = 0
                continue
            o = o * (1 + SLIP)
            while sh > 0 and sh * o * (1 - FIN) + fee(sh * o) > cash: sh -= 1000
            if sh <= 0: continue
            g = sh * o; f = fee(g)
            cash -= g * (1 - FIN) + f; costs["fee"] += f; attempts[j] = 0
            a = o * adjratio[i, j] if np.isfinite(adjratio[i, j]) else o
            if j in pos:
                q = pos[j]; q["sh"] += sh; q["debt"] += g * FIN; q["mark"] = o
            else:
                pos[j] = dict(sh=sh, debt=g * FIN, int=0.0, entry=a, peak=a, below=0, mark=o, open=i, Lent=L_order.get(j, 0.0))
            if record: trades.append(dict(date=d, ticker=D["ticks"][j], side="buy", shares=sh, price=o, gross=g, fee=f, tax=0, reason=why,
                                          want=want_order.get(j, (None,))[0], planned=want_order.get(j, (None, None))[1], rank=want_order.get(j, (None, None, None))[2]))
        orders_sell, orders_buy = [], []
        # --- close: mark, evaluate
        for j, q in pos.items():
            if np.isfinite(C[i, j]): q["mark"] = C[i, j]
            if np.isfinite(adjf[i, j]): q["peak"] = max(q["peak"], adjf[i, j])
        eq = equity(); g_now = mv(); dbt = debt()
        maint = g_now / dbt if dbt > 1 else 9.9
        min_maint = min(min_maint, maint)
        nav.append(eq)
        if record: daily.append(dict(gross=g_now, trade_cost=costs["fee"] + costs["tax"], interest=costs["interest"] + accrued(), guard=guard, n=len(pos), fz=float(fz[i]), hold={j: q["sh"] for j, q in pos.items()}))
        nav_peak = max(nav_peak, eq)
        if not guard and eq < nav_peak * (1 - p.get("guard", DD_GUARD)): guard, calm = True, 0
        elif guard:
            if p.get("guard_merge"):  # same release rule as FZ14 defense: score < def_off or index above its 20-day average
                ok = fz[i] < p.get("def_off", 50) or (p.get("def_ma20") and idx[i] > idx_ma20[i])
            else:
                ok = fz[i] < p.get("guard_off", 50)
            calm = calm + 1 if ok else 0
            if calm >= p.get("guard_release", p.get("def_days", DD_RELEASE) if p.get("guard_merge") else DD_RELEASE): guard = False; nav_peak = eq
        guard_days += guard; guard_on += (guard and not guard_prev); guard_prev = guard
        y = d[:4]; gross_days.setdefault(y, []).append(g_now)
        if i == i1: break
        # exposure target
        s = fz[i]
        s_smooth = float(np.mean(fz[max(0, i - smooth + 1): i + 1]))
        d_on, d_off, d_days = p.get("def_on", 70), p.get("def_off", 50), p.get("def_days", 3)
        if s >= d_on: defense, good = True, 0
        elif defense:
            ok = s < d_off or (p.get("def_ma20") and idx[i] > idx_ma20[i])
            good = good + 1 if ok else 0
            if good >= d_days: defense = False
        if p["water"] == "IDX":
            raw_t = 1.5 if idx[i] > idx_ma[i] else 0.25
        elif p["water"] == "BR":  # breadth only: 30% of pool above MA20 -> 0, 70% -> cap
            raw_t = float(np.clip((breadth[i] - 0.3) / 0.4, 0, 1)) * p.get("cap", 2.5)
        elif p["water"] == "IDX20":  # index above its 20-day average -> cap, else 0.25
            raw_t = p.get("cap", 2.5) if idx[i] > idx_ma20[i] else 0.25
        else:
            raw_t = WATER[p["water"]][4] if defense else water_map(s_smooth, p["water"])
            if not defense and "hi_E" in p and s_smooth >= 55: raw_t = p["hi_E"]  # softer map above 55 when not in hard defense
        if p.get("floor") and not defense and idx[i] > idx_ma20[i] and breadth[i] > 0.5:
            raw_t = max(raw_t, p["floor"])  # FZ14 lags rebounds: a confirmed up-trend sets a minimum exposure
        raw_t = min(raw_t, p.get("cap", 2.5))
        if guard: raw_t = min(raw_t, DD_CAP)
        E = raw_t if raw_t <= E_prev else min(raw_t, E_prev + step)
        E_prev = E
        if record: daily[-1]["E"] = E
        # exits
        exits = {}
        if maint < CALL:
            calls += 1
            order = sorted(pos, key=lambda j: (np.nan_to_num(score[i, j], nan=-1), j))
            need_mv = g_now; dbt_left = dbt
            for j in order:
                if need_mv / max(dbt_left, 1) >= RESTORE: break
                q = pos[j]; need_mv -= q["sh"] * q["mark"]; dbt_left -= q["debt"]; exits[j] = "margin_call"
        for j, q in pos.items():
            if j in exits: continue
            a = adjf[i, j]
            if not np.isfinite(a): continue
            m_ = M["ma10"] if adaptive and q["peak"] >= q["entry"] * 1.3 else ma
            q["below"] = q["below"] + 1 if np.isfinite(m_[i, j]) and a < m_[i, j] else 0
            if p.get("tp_only") and q["peak"] < q["entry"] * 1.3: q["below"] = 0  # trend exit only after a +30% run (10-day line)
            stp = p["hi_stop"] if "hi_stop" in p and q.get("Lent", 0) >= p.get("hi_L", 1.25) else p["stop"]
            if a < q["entry"] * (1 - stp): exits[j] = "stop"
            elif a < q["peak"] * (1 - p["trail"]): exits[j] = "trail"
            elif q["below"] >= trend_days: exits[j] = "trend"
            elif weak is not None and weak[i, j] < 0.3: exits[j] = "weak_close"
            elif np.isfinite(rank_pct[i, j]) and rank_pct[i, j] < 0.70: exits[j] = "rank"
        target = E * eq
        if E <= 0:
            exits = {j: exits.get(j, "water") for j in pos}
        orders_sell = [(j, w) for j, w in exits.items()]
        remain = {j: q for j, q in pos.items() if j not in exits}
        g_rem = sum(q["sh"] * q["mark"] for q in remain.values())
        # Existing holdings are never topped up; they are trimmed only when the target falls >= 50pp.
        if E_ref is None or E > E_ref: E_ref = E
        if E > 0 and E <= E_ref - TRIM_BAND and g_rem > target:
            frac = 1 - target / g_rem
            orders_sell += [(j, ("water", frac)) for j in remain]
            g_rem = target; E_ref = E
        if E <= 0:
            E_ref = 0.0; continue
        n_slots = int(min(p["n"], target // (p["min_slot_frac"] * eq if "min_slot_frac" in p else p.get("min_slot", MIN_SLOT))))
        if n_slots <= 0: continue
        slot = target / n_slots
        room = target + OVER * eq - g_rem
        if room <= 0: continue
        cand = []
        vac = n_slots - len(remain)
        L_now = g_rem / eq if eq > 0 else 0.0
        if "hi_block" in p and L_now >= p["hi_block"]: vac = 0  # no new names while already this leveraged
        hi = L_now >= p.get("hi_L", 1.25)
        if vac > 0:
            sc = score[i]
            order = np.argsort(-np.nan_to_num(sc, nan=-1))
            for j in order[: vac * 6 + 20]:
                if not np.isfinite(sc[j]): break
                if j in pos or cool.get(j, -1) > i: continue
                if MOK is not None and not MOK[i, j]: continue
                cf = p.get("hi_confirm", p.get("confirm", CONFIRM)) if hi else p.get("confirm", CONFIRM)
                rk = rank_pos[max(0, i - cf + 1): i + 1, j]
                if len(rk) < cf or not np.all(rk <= p["n"] * p.get("depth", 1)): continue
                cand.append((j, "entry"))
                if len(cand) >= vac: pass
        med_vol = np.nanmedian(vol60[i][M["pool"][i]]) if p["weight"] == "invvol" else None
        buys = []; filled = 0
        for j, why in cand:
            if why == "entry" and filled >= vac: continue
            px = C[i, j]
            if not np.isfinite(px): continue
            want = slot
            if med_vol is not None and np.isfinite(vol60[i, j]) and vol60[i, j] > 0:
                want *= min(1.5, max(0.5, med_vol / vol60[i, j]))
            want = min(want, CAP_ONE * eq)
            limit = floor_tick(px * (1 + lim_pct)) if p["buy"] == "limit" else None
            ref = px * (1 + min(lim_pct, 0.03)) if limit else px * 1.03  # size on a normal fill; cash is checked at the fill
            lots = math.floor(want / (ref * 1000) + 1e-9) if p.get("lot_round", "floor") == "floor" else math.floor(want / (ref * 1000) + 0.5)
            if lots == 0 and why == "entry":
                if ref * 1000 <= 1.5 * want and ref * 1000 <= room: lots = 1
                else:
                    if record: trades.append(dict(date=d, ticker=D["ticks"][j], side="skip_lot", shares=0, price=float(px), gross=ref * 1000, fee=0, tax=0, reason=float(want)))
                    if p.get("skip_mode", "next") == "cash": filled += 1  # keep the slot in cash instead of buying a lower-ranked stock
                    continue
            if VCAP and lots > 0:
                capl = math.floor(VCAP * np.nan_to_num(avgV20[i, j]) / 1000)
                if capl < lots:
                    if record: trades.append(dict(date=d, ticker=D["ticks"][j], side="vol_cap", shares=capl * 1000, price=float(px), gross=lots * ref * 1000, fee=0, tax=0, reason=float(capl / lots)))
                    lots = capl
                    if lots <= 0: continue
            g = lots * ref * 1000
            if g > room: lots = math.floor(room / (ref * 1000)); g = lots * ref * 1000
            if lots <= 0: continue
            buys.append((j, lots * 1000, limit, why)); room -= g; L_order[j] = L_now; want_order[j] = (want, lots * ref * 1000, int(rank_pos[i, j]) if np.isfinite(rank_pos[i, j]) else -1)
            if why == "entry": filled += 1
        orders_buy = buys

    nav = np.array(nav); ds = dates[i0:i0 + len(nav)]
    years = sorted({x[:4] for x in ds})
    out = dict(params=p, final=float(nav[-1]), calls=calls, min_maint=float(min_maint), years={})
    for y in years:
        ii = [k for k, x in enumerate(ds) if x[:4] == y]
        a = nav[ii[0] - 1] if ii[0] > 0 else CAP0
        b = nav[ii[-1]]
        ia = idx[i0 + ii[0] - 1]; ib = idx[i0 + ii[-1]]
        gross = np.mean(gross_days[y]) if gross_days.get(y) else 0
        out["years"][y] = dict(ret=b / a - 1, index=ib / ia - 1, turnover=sold_gross.get(y, 0) / gross if gross else 0)
    peak = np.maximum.accumulate(nav); out["mdd"] = float((nav / peak - 1).min())
    n_years = len(nav) / 245
    out["cagr"] = float((nav[-1] / CAP0) ** (1 / n_years) - 1)
    out["costs"] = costs
    out["hold_mean"] = float(np.mean(holds)) if holds else 0.0
    out["hold_median"] = float(np.median(holds)) if holds else 0.0
    out["round_trips"] = len(holds); out["guard_days"] = int(guard_days); out["guard_on"] = int(guard_on)
    if record: out["nav"] = nav.tolist(); out["dates"] = ds; out["trades"] = trades; out["daily"] = daily
    return out
