"""Dated TAIEX opening level for the optional 0050 guard. No price proxies."""
import math

from sources import TWSE_WEB, get_json, n, _idx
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
            if isinstance(row, list) and len(row) > max(cols) and parse_date(row[cols[0]]) == day]
    if len(rows) != 1:
        return None
    op, high, low, last = (n(rows[0][col]) for col in cols[1:])
    if (all(math.isfinite(v) and v > 0 for v in (op, high, low, last))
            and low <= op <= high and low <= last <= high and abs(last - close) < .005):
        return op
    return None


def taiex_open(day, close):
    """Failure disables opening a new sleeve, never the ordinary stock strategy."""
    try:
        data = get_json(f"{TWSE_WEB}/rwd/zh/afterTrading/MI_5MINS_HIST",
                        params={"date": day.replace("-", ""), "response": "json"},
                        timeout=12, tries=2)
        opening = verified_open(data, day, close)
    except (RuntimeError, ValueError, TypeError, KeyError, IndexError, AttributeError):
        opening = None
    if opening is None:
        print("::warning::TAIEX opening level unavailable or inconsistent", day)
    return opening
