"""Completed-close sector returns. Never add synthetic trades to stock histories."""
import json
import math
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ACTIONS = ROOT / "config/sector_actions.json"


def _positive(value):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) and n > 0 else None


def holder_file(day):
    """Only use a published ownership record on or before the last session."""
    cutoff = day.replace("-", "")
    return max((p for p in (ROOT / "data/history/holders").glob("????????.json")
                if p.stem.isdigit() and p.stem <= cutoff), default=None)


def traded_shares(shares, day):
    # The security master can switch par value before the shares actually trade.
    # Only override an exact integer split, not normal issuance/treasury changes.
    file = holder_file(day)
    if not file or (date.fromisoformat(day) - date.fromisoformat(file.stem)).days > 14:
        return shares
    snapshot = json.loads(file.read_text(encoding="utf-8"))
    if snapshot.get("date") != file.stem:
        return shares
    result = dict(shares)
    for ticker, row in snapshot.get("stocks", {}).items():
        old = _positive(row.get("total"))
        new = _positive(shares.get(ticker))
        if old and new and new > old and new % old == 0:
            result[ticker] = old
    return result


def _caps(ticker, rows, shares, action):
    """Price on its own share basis. Carry only explicitly verified non-trading days."""
    result = []
    last_close = action.get("last_close") if action else None
    for row in rows:
        day = row.get("date", "")
        quote = (row.get("stocks") or {}).get(ticker) or {}
        price = _positive(quote.get("price"))
        count = shares
        if action and day and rows[-1].get("date", "") >= action["last_trade"]:
            if day < action["resume"]:
                count = action.get("old_shares", count)
                if day == action["last_trade"] and price:
                    last_close = price
                if day > action["last_trade"] and price is None and row.get("stocks"):
                    price = last_close
            elif rows[0].get("date", "") < action["resume"]:
                # On the first trading day after a split use the new unit count,
                # even if the weekly ownership snapshot still shows the old one.
                count = action.get("new_shares", count)
        result.append(price * count if price and count else None)
    return result


def _window(caps, size):
    """One comparable basket per window. Do not turn absent quotes into zero."""
    if not caps:
        return [None] * size, []
    if len(next(iter(caps.values()))) < size + 1:
        return [], []
    series = {k: v[-size-1:] for k, v in caps.items()}
    threshold = math.ceil(.6 * len(series))
    usable = [sum(xs[i] is not None for xs in series.values()) >= threshold
              for i in range(size+1)]
    members = []
    for ticker, values in series.items():
        quoted = [v for i, v in enumerate(values) if usable[i]]
        if not quoted or None in quoted:
            continue
        # Quarantine an unverified split-like discontinuity. A corporate action
        # must be verified before changing the share basis or filling a gap.
        if any(max(a, b) >= 1.5 * min(a, b) for a, b in zip(quoted, quoted[1:])):
            continue
        members.append(ticker)
    excluded = sorted(set(series) - set(members))
    if not usable[0] or len(members) < threshold:
        return [None] * size, excluded
    base = sum(series[k][0] for k in members)
    return [round((sum(series[k][i] for k in members) / base - 1) * 100, 2)
            if usable[i] else None for i in range(1, size+1)], excluded


def build_sector_series(sectors, market_rows, shares):
    actions = json.loads(ACTIONS.read_text(encoding="utf-8"))
    end = market_rows[-1].get("date", "") if market_rows else ""
    basis = traded_shares(shares, end)
    out = {}
    for sector in sectors:
        name = sector.get("name")
        if not name:
            continue
        tickers = list(dict.fromkeys(str(item["ticker"]) for item in sector.get("stocks", []) if item.get("ticker")))
        caps = {k: _caps(k, market_rows, _positive(basis.get(k)), actions.get(k)) for k in tickers}
        periods, notes = {}, {}
        for size in (5, 10, 20):
            values, omitted = _window(caps, size)
            key = str(size)
            periods[key] = values
            if not values:
                continue
            start = market_rows[-size-1].get("date", "")
            paused = [actions[k]["name"] for k in tickers if k in actions and k not in omitted
                      and start < actions[k]["resume"] and end > actions[k]["last_trade"]]
            note = ""
            if paused:
                note = "、".join(paused) + "停牌期間沿用最後成交市值。"
            if omitted and any(x is not None for x in values):
                note += f"族群採全期可比的 {len(tickers)-len(omitted)} 檔計算。"
            if note:
                notes[key] = note
        out[name] = {"returns": periods["5"], "returns_by_period": periods,
                     "member_tickers": tickers}
        if notes:
            out[name]["notes_by_period"] = notes
    return out
