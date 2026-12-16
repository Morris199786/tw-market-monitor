#!/usr/bin/env python3
"""VIX term structure (VIX / VIX3M, a.k.a. VIX/VXV) for the iPhone widget.

Writes only data/history/vix-term.json, as {date: [vix, vix3m]}.
Each run re-reads about one year of closes, so a missed day heals itself.
Yahoo (yfinance) first; FRED VIXCLS / VXVCLS fill dates Yahoo lacks.
Existing dates are never removed. On a total source failure the file stays as it was.
"""
import csv
import io
import json
import math
import os
import sys
import urllib.request
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'data/history/vix-term.json'
DAYS = 400
FRED_URL = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={start}'


def number(value):
    try:
        n = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return round(n, 4) if math.isfinite(n) and n > 0 else None


def yahoo(since):
    import yfinance as yf
    out = {}
    for name, ticker in (('vix', '^VIX'), ('vix3m', '^VIX3M')):
        df = yf.download(ticker, start=since, auto_adjust=False, progress=False, threads=False, timeout=45)
        if df is None or df.empty:
            raise ValueError('Yahoo ' + ticker + ' has no rows')
        close = df['Close']
        if hasattr(close, 'columns'):
            close = close.iloc[:, 0]
        out[name] = {str(dt)[:10]: n for dt, v in close.items() if (n := number(v)) is not None}
    return out


def fred(sid, since):
    req = urllib.request.Request(FRED_URL.format(sid=sid, start=since), headers={'User-Agent': 'Mozilla/5.0 (compatible; MarketMonitor/1.0)'})
    with urllib.request.urlopen(req, timeout=40) as resp:
        text = resp.read().decode('utf-8')
    rows = {}
    for row in csv.DictReader(io.StringIO(text)):
        n = number(row.get(sid))
        day = row.get('observation_date') or row.get('DATE')
        if day and n is not None:
            rows[day] = n
    return rows


def main():
    since = (date.today() - timedelta(days=DAYS)).isoformat()
    old = {}
    if DEST.is_file():
        payload = json.loads(DEST.read_text(encoding='utf-8'))
        old = {d: v for d, v in (payload.get('rows') or {}).items() if isinstance(v, list) and len(v) == 2}

    series = {'vix': {}, 'vix3m': {}}
    status = {}
    try:
        got = yahoo(since)
        for k in series:
            series[k].update(got[k])
        status['yahoo'] = 'ok'
    except Exception as error:
        status['yahoo'] = 'failed: ' + str(error)[:160]
        print('VIX_TERM_YAHOO_FAILED', error, file=sys.stderr)
    for k, sid in (('vix', 'VIXCLS'), ('vix3m', 'VXVCLS')):
        try:
            for day, n in fred(sid, since).items():
                series[k].setdefault(day, n)   # Yahoo stays first; FRED only fills gaps
            status['fred_' + k] = 'ok'
        except Exception as error:
            status['fred_' + k] = 'failed: ' + str(error)[:160]
            print('VIX_TERM_FRED_FAILED', sid, error, file=sys.stderr)

    fresh = {d: [series['vix'][d], series['vix3m'][d]] for d in series['vix'] if d in series['vix3m']}
    if not fresh:
        print('VIX_TERM_NO_DATA: keeping existing file', json.dumps(status), file=sys.stderr)
        return 1
    rows = dict(sorted({**old, **fresh}.items()))
    payload = {'unit': 'index_points', 'columns': ['vix', 'vix3m'], 'source': 'Yahoo ^VIX/^VIX3M, FRED VIXCLS/VXVCLS',
               'as_of_date': max(rows), 'rows': rows}
    text = json.dumps(payload, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n'
    if DEST.is_file() and DEST.read_text(encoding='utf-8') == text:
        print('VIX_TERM_UNCHANGED', max(rows))
        return 0
    DEST.parent.mkdir(parents=True, exist_ok=True)
    tmp = DEST.with_suffix('.json.tmp')
    tmp.write_text(text, encoding='utf-8')
    os.replace(tmp, DEST)
    last = rows[max(rows)]
    print('VIX_TERM_UPDATED', max(rows), 'ratio', round(last[0] / last[1], 3), json.dumps(status))
    return 0


if __name__ == '__main__':
    sys.exit(main())
