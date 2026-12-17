"""Verify unquoted holdings against TPEx's session-specific suspension flags."""
from datetime import date
import json
from pathlib import Path
from unicodedata import normalize

SOURCE = 'https://www.tpex.org.tw/openapi/v1/tpex_cmode'


def parse_tpex_suspensions(day, missing, rows):
    """Return proof only for unambiguous, explicitly suspended TPEx tickers."""
    if not missing or not isinstance(rows, list):
        return {}
    try:
        session = date.fromisoformat(day)
    except (TypeError, ValueError):
        return {}
    if session.isoformat() != day or session.year <= 1911:
        return {}
    roc = f'{session.year - 1911:03d}{session.month:02d}{session.day:02d}'
    proof = {}
    seen = set()
    for row in rows:
        if not isinstance(row, dict) or row.get('Date') != roc:
            return {}  # Reject stale and mixed-session snapshots.
        ticker = row.get('SecuritiesCompanyCode')
        if not isinstance(ticker, str) or ticker not in missing:
            continue
        if ticker in seen:
            return {}  # Do not resolve conflicting duplicate rows by order.
        seen.add(ticker)
        name = row.get('CompanyName')
        flag = row.get('SuspensionOfTrading')
        if (not ticker.isascii() or not ticker.isdigit() or len(ticker) != 4
                or not isinstance(name, str) or not name.strip()
                or not isinstance(flag, str) or normalize('NFKC', flag).strip() != 'Y'):
            continue
        proof[ticker] = dict(ticker=ticker, date=day, source=SOURCE,
                             market='tpex', name=name.strip())
    return proof


def _load_tpex():
    from sources import get_json
    return get_json(SOURCE, timeout=15, tries=3)


def verified_suspensions(day, missing):
    if not missing:
        return {}
    # TPEx only serves the latest session. Preserve its dated publication for
    # replay, not a list of manual exemptions. Never substitute another date.
    if not isinstance(day, str) or len(day) != 10 or not day.replace('-', '').isdigit():
        return {}
    path = Path(__file__).resolve().parents[1] / 'research/tpex_suspensions' / (day + '.json')
    if path.exists():
        saved = json.loads(path.read_text(encoding='utf-8'))
        if saved.get('source') != SOURCE:
            return {}
        return parse_tpex_suspensions(day, missing, saved.get('rows'))
    return live_suspensions(day, missing)


def live_suspensions(day, missing):
    if not missing:
        return {}
    try:
        rows = _load_tpex()
    except (RuntimeError, OSError, ValueError) as exc:
        print('TPEX_SUSPENSIONS_UNAVAILABLE', day, type(exc).__name__, flush=True)
        return {}
    return parse_tpex_suspensions(day, missing, rows)
