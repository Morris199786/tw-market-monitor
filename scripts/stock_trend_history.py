"""Date-verified history for the 5/10/20-day trend only; shared data stays read-only."""
from __future__ import annotations

import html
import math
import os
import re
from pathlib import Path
from datetime import datetime, timedelta

from sources import (ROOT, TWSE_WEB, TZ, get_json, load_json, save_json,
                     now_tpe, ordinary_ticker, clean_name, n, iv)
from sources import _idx


def parse_date(raw):
    text = str(raw or '').strip()
    parts = text.replace('-', '/').split('/')
    try:
        if len(parts) == 3:
            year, month, day = map(int, parts)
            return datetime(year + 1911 if year < 1911 else year, month, day).date().isoformat()
        if text.isdigit() and len(text) in (7, 8):
            year = int(text[:-4])
            return datetime(year + 1911 if len(text) == 7 else year,
                            int(text[-4:-2]), int(text[-2:])).date().isoformat()
    except ValueError:
        pass
    return None


def close_cutoff(now=None):
    now = (now or now_tpe()).astimezone(TZ)
    # Never use an unfinished session. Allow official publication time after close.
    return now.date() if (now.hour, now.minute) >= (14, 30) else now.date() - timedelta(days=1)


def completed_sessions(count=21, now=None):
    """Use published exchange sessions, including holidays/typhoon closures."""
    cutoff = close_cutoff(now)
    pinned = os.environ.get('OFFICIAL_SESSION_MANIFEST')
    if pinned and Path(pinned).exists():
        manifest = load_json(Path(pinned), {})
        dates = manifest.get('dates', [])
        if (manifest.get('cutoff') != cutoff.isoformat() or
            dates != sorted(set(dates)) or len(dates) < count or
            not all(parse_date(d) == d and d <= cutoff.isoformat() for d in dates) or
            not all(d in verified_index_values() for d in dates)):
            raise RuntimeError('Invalid or insufficient pinned official session manifest')
        return dates[-count:]
    sessions = set()
    # The calendar API already contains the authoritative price index.
    # Save the same dated evidence for all consumers, not a new price source.
    index_values = {}
    month = cutoff.replace(day=1)
    for _ in range(4):
        data = get_json(f'{TWSE_WEB}/rwd/zh/afterTrading/FMTQIK',
                        params={'date': month.strftime('%Y%m01'), 'response': 'json'},
                        timeout=30, tries=3)
        if parse_date(data.get('date')) != month.isoformat():
            raise RuntimeError(f'Official calendar response month mismatch for {month}')
        fields = data.get('fields', [])
        idx = _idx(fields, '日期')
        index_col = _idx(fields, '發行量加權股價指數')
        if idx is None or not str(data.get('stat', '')).upper().startswith('OK'):
            raise RuntimeError(f'Official session calendar unavailable for {month:%Y-%m}')
        for row in data.get('data', []):
            ds = parse_date(row[idx])
            if ds and ds <= cutoff.isoformat():
                sessions.add(ds)
                if index_col is not None:
                    value = n(row[index_col])
                    if math.isfinite(value) and value > 0:
                        index_values[ds] = value
        if len(sessions) >= count:
            selected = sorted(sessions)[-count:]
            if all(d in index_values for d in selected):
                save_verified_index(index_values)
                if pinned:
                    save_json(Path(pinned), {'cutoff': cutoff.isoformat(), 'dates': selected})
            elif pinned:
                raise RuntimeError('Cannot pin calendar without verified index values')
            return selected
        month = (month - timedelta(days=1)).replace(day=1)
    raise RuntimeError(f'Only {len(sessions)} official completed sessions; need {count}')


INDEX_SOURCE = 'TWSE FMTQIK date-verified closing price index'
INDEX_PATH = ROOT / 'data/history/official-taiex-close.json'


def verified_index_values():
    payload = load_json(INDEX_PATH, {})
    if payload.get('source') != INDEX_SOURCE:
        return {}
    return {d: v for d, v in payload.get('rows', {}).items()
            if parse_date(d) == d and type(v) in (int, float)
            and math.isfinite(v) and v > 0}


def save_verified_index(values):
    old = verified_index_values()
    # A dated correction must invalidate the ranking fingerprint.
    merged = dict(sorted({**old, **values}.items()))
    if old != merged:
        INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
        save_json(INDEX_PATH, {'schema': 1, 'source': INDEX_SOURCE, 'rows': merged})


def shared_taiex(dates):
    """Use official dated FMTQIK evidence already collected by calendar validation."""
    dates = sorted(set(dates))
    values = verified_index_values()
    if not all(d in values for d in dates):
        # Same official endpoint, only recover missing dated values.
        from update_stock_detail import fetch_taiex
        recovered = fetch_taiex([d for d in dates if d not in values])
        assert all(d in recovered for d in dates if d not in values), 'Incomplete official TAIEX index'
        save_verified_index(recovered)
        values.update(recovered)
    return {d: values[d] for d in dates}


def dated_quote_table(data, day, market, *, personal_etfs=None):
    if parse_date(data.get('date') or data.get('reportDate')) != day:
        raise RuntimeError(f'{market} response date mismatch for {day}')
    tables = data.get('tables') or [data]
    for table in tables:
        if market == 'tpex' and table.get('title') != '上櫃股票行情':
            continue
        fields = [str(x).strip() for x in table.get('fields', [])]
        code = _idx(fields, ['證券代號', '代號'])
        close = _idx(fields, ['收盤價', '收盤'])
        if code is None or close is None:
            continue
        if table.get('date') and parse_date(table['date']) != day:
            raise RuntimeError(f'{market} table date mismatch for {day}')
        name = _idx(fields, ['證券名稱', '名稱'])
        # TWSE's sign column precedes the numeric delta; substring matching
        # '漲跌' would select the sign and silently parse most deltas as zero.
        change = _idx(fields, '漲跌價差') if market == 'twse' else _idx(fields, '漲跌')
        sign = _idx(fields, '漲跌(+/-)')
        volume = _idx(fields, '成交股數')
        turnover = _idx(fields, ['成交金額(元)', '成交金額'])
        op = _idx(fields, ['開盤價', '開盤'])
        hi = _idx(fields, ['最高價', '最高'])
        lo = _idx(fields, ['最低價', '最低'])
        if any(x is None for x in (name, volume, turnover, change, op, hi, lo)):
            raise RuntimeError(f'{market} required quote fields missing for {day}')
        result = {}
        for row in table.get('data', []):
            ticker = str(row[code]).strip()
            # Keep optional personal-ledger quotes out of the ranking universe
            # and of the existing, separately validated 00992A rebound sleeve.
            dest = result
            if not ordinary_ticker(ticker) and not (market == 'twse' and ticker == '00992A'):
                if personal_etfs is None or ticker == '00992A' or not re.fullmatch(r'00[0-9]{3}[0-9A-Z]?', ticker):
                    continue
                dest = personal_etfs
            price = n(row[close])
            delta = n(row[change]) if change is not None else 0
            if sign is not None:
                direction = re.sub(r'<[^>]+>', '', html.unescape(str(row[sign])))
                if '-' in direction or '－' in direction:
                    delta = -abs(delta)
            previous = price - delta
            dest[ticker] = {'ticker': ticker, 'name': clean_name(row[name]),
                'market': market, 'price': price, 'change': delta,
                'change_pct': delta / previous * 100 if previous > 0 else 0,
                'volume': iv(row[volume]), 'turnover': iv(row[turnover]),
                'open': n(row[op]), 'high': n(row[hi]), 'low': n(row[lo])}
        return result
    raise RuntimeError(f'{market} closing quote table missing for {day}')


def fetch_official_market(day, market, *, personal_etfs=None):
    if market == 'twse':
        url = f'{TWSE_WEB}/rwd/zh/afterTrading/MI_INDEX'
        params = {'date': day.replace('-', ''), 'type': 'ALLBUT0999', 'response': 'json'}
    else:
        url = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes'
        params = {'date': day.replace('-', '/'), 'id': '', 'response': 'json'}
    data = get_json(url, params=params, timeout=45, tries=3)
    quotes = dated_quote_table(data, day, market, personal_etfs=personal_etfs)
    minimum = 500 if market == 'twse' else 300
    valid = sum(isinstance(q.get('price'), (int, float)) and
                math.isfinite(q['price']) and q['price'] > 0 for q in quotes.values())
    if valid < minimum:
        raise RuntimeError(f'{market} {day}: only {valid} valid closes; need {minimum}')
    return quotes


def complete_snapshot(snapshot, day):
    if snapshot.get('date') != day:
        return False
    quotes = snapshot.get('stocks', {})
    return all(sum(q.get('market') == market and isinstance(q.get('price'), (int, float))
                   and math.isfinite(q['price']) and q['price'] > 0
                   for q in quotes.values()) >= minimum
               for market, minimum in [('twse', 500), ('tpex', 300)])


def ensure_rebound_quote(day, snapshot=None):
    # A previously verified cache may predate ETF coverage. Re-fetch only the
    # selected TWSE instrument; never replace stock data or fill with stale data.
    path = ROOT / f'data/history/stock-trend-market/{day}.json'
    if snapshot is None:
        snapshot = load_json(path, {})
    if (snapshot.get('date') != day or snapshot.get('source') != 'date-verified official TWSE + TPEx close'
            or '00992A' in snapshot.get('rebound_etfs', {})):
        return
    try:
        etf = fetch_official_market(day, 'twse').get('00992A')
    except Exception as exc:
        print('REBOUND_QUOTE_UNAVAILABLE', day, str(exc))
        return
    if etf:
        snapshot.setdefault('rebound_etfs', {})['00992A'] = etf
        save_json(path, snapshot)


def ensure_close_history(count=21, dates=None, force_refresh=False, *, include_personal_etfs=False):
    dates = dates or completed_sessions(count)
    rows, failures = [], []
    recent = set(sorted(dates)[-3:])
    for day in dates:
        path = ROOT / f'data/history/stock-trend-market/{day}.json'
        snapshot = load_json(path, {})
        # Persist only independently date-verified exchange snapshots. A shared
        # market snapshot can satisfy trend coverage but is not close evidence.
        valid_cached = complete_snapshot(snapshot, day) and snapshot.get('source') == 'date-verified official TWSE + TPEx close' and snapshot.get('quote_schema') == 2
        if include_personal_etfs and not isinstance(snapshot.get('personal_etfs'), dict):
            valid_cached = False
        # Recheck recent sessions once per Taipei calendar day for exchange revisions.
        refreshed_today = str(snapshot.get('verified_on', '')) == now_tpe().date().isoformat()
        if force_refresh or not valid_cached or (day in recent and not refreshed_today):
            quotes = {}
            fetch_errors = []
            options = {'personal_etfs': {}} if include_personal_etfs else {}
            for market in ('twse', 'tpex'):
                try:
                    quotes.update(fetch_official_market(day, market, **options))
                except Exception as exc:
                    fetch_errors.append(f'{day} {market}: {exc}')
            etf = quotes.pop('00992A', None)
            candidate = {'date': day, 'updated_at': now_tpe().isoformat(timespec='minutes'),
                         'verified_on': now_tpe().date().isoformat(),
                         'source': 'date-verified official TWSE + TPEx close', 'quote_schema': 2, 'stocks': quotes}
            if include_personal_etfs:
                candidate['personal_etfs'] = options['personal_etfs']
            if etf:
                candidate['rebound_etfs'] = {'00992A': etf}
            if not fetch_errors and complete_snapshot(candidate, day):
                snapshot = candidate
                save_json(path, snapshot)
            else:
                # Preserve previous valid evidence on partial upstream failure.
                failures.extend(fetch_errors or [f'{day}: incomplete refreshed close'])
        elif day in recent and day >= '2026-12-16':
            ensure_rebound_quote(day, snapshot)
        if not complete_snapshot(snapshot, day):
            failures.append(f'{day}: incomplete snapshot')
        rows.append(snapshot)
    if failures:
        raise RuntimeError('Closing history incomplete; refusing an older end date: ' + '; '.join(failures))
    return rows


