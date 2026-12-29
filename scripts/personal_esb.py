"""End-of-day TPEx Emerging Stock Board prices for personal books only.

The latest-statistics endpoint is a whole-market snapshot, not a historical
query. Never send a portfolio to the exchange or relabel stale data as today.
"""
import datetime as dt
import gzip
import json
import math
import re
from urllib.request import Request, urlopen


ESB_URL = 'https://www.tpex.org.tw/openapi/v1/tpex_esb_latest_statistics'


def positive(raw):
    value = str(raw).strip()
    if not re.fullmatch(r'(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?', value):
        return None
    result = float(value.replace(',', ''))
    return result if math.isfinite(result) and result > 0 else None


def parse_esb_quotes(rows, day):
    session = dt.date.fromisoformat(day)
    if day != session.isoformat() or not isinstance(rows, list) or not rows:
        raise ValueError('Invalid or empty TPEx ESB snapshot')
    dates = {session.strftime('%Y%m%d'), f'{session.year-1911:03d}{session:%m%d}'}
    quotes = {}
    seen = set()
    for row in rows:
        if not isinstance(row, dict) or str(row.get('Date', '')).strip() not in dates:
            raise ValueError('TPEx ESB session mismatch')
        # ESB trading continues after the regular Taiwan cash market closes.
        stamp = str(row.get('Time', '')).strip()
        if not re.fullmatch(r'(?:1[5-9]|2[0-3])[0-5][0-9][0-5][0-9]', stamp):
            raise ValueError('Missing or intraday TPEx ESB timestamp')
        code = str(row.get('SecuritiesCompanyCode', '')).strip()
        name = row.get('CompanyName')
        if not re.fullmatch(r'[0-9]{4}', code) or not isinstance(name, str) or not name.strip():
            continue
        if code in seen:
            raise ValueError('Duplicate TPEx ESB ticker')
        seen.add(code)
        # LatestPrice is the last execution. Neither Average, PreviousAveragePrice
        # nor bid/ask is a valid substitution when nothing traded that day.
        close = positive(row.get('LatestPrice'))
        volume = positive(row.get('TransactionVolume'))
        if not close or not volume or not volume.is_integer():
            continue
        high, low = positive(row.get('Highest')), positive(row.get('Lowest'))
        if (high and close > high) or (low and close < low):
            continue
        quotes[code] = {'session': day, 'close': close, 'name': name.strip(), 'market': 'esb'}
    if not quotes:
        raise ValueError('No valid final TPEx ESB executions')
    return quotes


def fetch_esb_quotes(day):
    """Return dated last executions. Callers must isolate ESB feed failures."""
    request = Request(ESB_URL, headers={'Accept-Encoding': 'gzip'})
    with urlopen(request, timeout=35) as response:
        content = response.read()
        if response.headers.get('Content-Encoding') == 'gzip':
            content = gzip.decompress(content)
    return parse_esb_quotes(json.loads(content), day)
