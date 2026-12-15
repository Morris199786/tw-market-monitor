"""Dated TAIEX opening level for the optional 0050 guard. No price proxies."""
import math

from sources import TWSE_WEB, TWSE, get_json, n, _idx
from stock_trend_history import parse_date


def verified_open(data, day, close):
    """Reject stale, duplicate, or conflicting official rows."""
    if (not isinstance(data, dict) or data.get("stat") != "OK"
            or parse_date(day) != day or not isinstance(close, (float, int))
            or not math.isfinite(close) or close <= 0):
        return None
    fields = data.get("fields") or []
    cols = [_idx(fields, label) for label in ("日期", "開盤指數", "最高指數", "最低指數", "收盤指數")]
    if None in cols or len(set(cols)) != len(cols):
        return None
    rows = [row for row in data.get("data") or []
            if isinstance(row, list) and len(row) > cols[0] and parse_date(row[cols[0]]) == day]
    if len(rows) != 1 or len(rows[0]) <= max(cols):
        return None
    op, high, low, last = (n(rows[0][col]) for col in cols[1:])
    if (all(math.isfinite(v) and v > 0 for v in (op, high, low, last))
            and low <= op <= high and low <= last <= high and abs(last - close) < .005):
        return op
    return None


def _official_open(url, day, close, params):
    try:
        data = get_json(url, params=params, timeout=4, tries=1)
    except (RuntimeError, ValueError, TypeError):
        return None, False
    if isinstance(data, list):
        keys = ("Date", "OpeningIndex", "HighestIndex", "LowestIndex", "ClosingIndex")
        data = {"stat": "OK", "fields": ["日期", "開盤指數", "最高指數", "最低指數", "收盤指數"],
                "data": [[row.get(key) for key in keys] for row in data if isinstance(row, dict)]}
    if not isinstance(data, dict) or data.get("stat") != "OK":
        return None, False
    fields, rows = data.get("fields"), data.get("data")
    if not isinstance(fields, list) or not isinstance(rows, list):
        return None, False
    idx = _idx(fields, "日期")
    present = idx is not None and any(isinstance(row, list) and len(row) > idx
                                     and parse_date(row[idx]) == day for row in rows)
    return verified_open(data, day, close), present


def taiex_open(day, close):
    """Check both official feeds only on an ETF entry day. No proxy or stale price."""
    if not day or parse_date(day) != day:
        return None
    primary = _official_open(f"{TWSE_WEB}/rwd/zh/TAIEX/MI_5MINS_HIST", day, close,
                             {"date": day.replace("-", ""), "response": "json"})
    alternate = _official_open(f"{TWSE}/indicesReport/MI_5MINS_HIST", day, close, None)
    # Missing dates (e.g. OpenAPI month rollover) do not veto a verified source.
    # A dated mismatch, duplicate or malformed quote always blocks entry.
    values = {price for price, present in (primary, alternate) if present}
    if len(values) == 1 and None not in values:
        return values.pop()
    print("::warning::TAIEX opening level unavailable or inconsistent", day)
    return None
