"""Read only public all-market close reports. Run with scripts/ in PYTHONPATH."""
from math import isfinite

from sources import TWSE_WEB, clean_name, get_json, n, ordinary_ticker
from stock_trend_history import close_cutoff, parse_date

TPEX_DAILY = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes'
ETF_CODES = {'00981A', '00992A'}
MINIMUM = {'twse': 700, 'tpex': 700}
EXCHANGE_NAMES = {'twse': 'TWSE', 'tpex': 'TPEx'}
TPEX_REGULAR = 'https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php'
REGULAR_TITLE = '上櫃股票每日收盤行情(不含定價)'


def _tables(payload, day):
    if parse_date(payload.get('date') or payload.get('reportDate')) != day:
        raise RuntimeError('Exchange response date mismatch')
    for table in payload.get('tables') or [payload]:
        if table.get('date') and parse_date(table['date']) != day:
            raise RuntimeError('Exchange table date mismatch')
        yield table, [str(x).strip() for x in table.get('fields', [])]


def _quotes(payload, day, exchange, title='上櫃股票行情'):
    # Do not reuse sector history's ticker filter: it deliberately excludes 00981A.
    out = {}
    for table, fields in _tables(payload, day):
        if exchange == 'tpex' and table.get('title') != title:
            continue
        code, name, close = (next((i for i, key in enumerate(fields) if key in choices), None)
                             for choices in [('證券代號', '代號'), ('證券名稱', '名稱'), ('收盤價', '收盤')])
        if None in (code, name, close):
            continue
        for row in table.get('data', []):
            ticker = str(row[code]).strip()
            if not ordinary_ticker(ticker) and not (exchange == 'twse' and ticker in ETF_CODES):
                continue
            price = n(row[close])
            if not isfinite(price) or price <= 0:
                continue  # No closing price. A held security must fail valuation downstream.
            if ticker in out:
                raise RuntimeError('Duplicate daily quote')
            out[ticker] = {'close': price, 'name': clean_name(row[name]), 'session': day,
                           'exchange': EXCHANGE_NAMES[exchange]}
    if len(out.keys() - ETF_CODES) < MINIMUM[exchange]:
        raise RuntimeError(f'{exchange}: incomplete closing report')
    return out


def _taiex(payload, day):
    values = []
    for table, fields in _tables(payload, day):
        if '指數' not in fields or '收盤指數' not in fields:
            continue
        name, close = fields.index('指數'), fields.index('收盤指數')
        values.extend(n(row[close]) for row in table['data'] if clean_name(row[name]) == '發行量加權股價指數')
    if len(values) != 1 or not isfinite(values[0]) or values[0] <= 0:
        raise RuntimeError('Official TAIEX close missing or ambiguous')
    return values[0]


def _tpex(day):
    try:
        otc = get_json(TPEX_DAILY, params={'date': day.replace('-', '/'), 'id': '', 'response': 'json'},
                       timeout=12, tries=1)
        return _quotes(otc, day, 'tpex')
    except (RuntimeError, ValueError, TypeError, KeyError, IndexError):
        # The full TPEx report can have a valid date and zero rows until the
        # post-close session is published. Use a complete dated regular session
        # report instead. Never patch individual prices from another date.
        roc = f"{int(day[:4]) - 1911}/{day[5:].replace('-', '/')}"
        report = get_json(TPEX_REGULAR, params={'l': 'zh-tw', 'd': roc, 'se': 'EW', 'o': 'json'},
                          timeout=15, tries=2)
        tables = [t for t in report.get('tables', []) if t.get('title') == REGULAR_TITLE]
        if (str(report.get('stat', '')).lower() != 'ok' or parse_date(report.get('date')) != day
                or len(tables) != 1 or parse_date(tables[0].get('date')) != day):
            raise RuntimeError('Missing dated TPEx regular session')
        return _quotes(report, day, 'tpex', REGULAR_TITLE)


def load_market(day):
    """Return a fresh dated snapshot, never a cached or previous-session fallback."""
    if not isinstance(day, str) or parse_date(day) != day or day > close_cutoff().isoformat():
        raise RuntimeError('Expected completed session YYYY-MM-DD')
    listed = get_json(TWSE_WEB + '/rwd/zh/afterTrading/MI_INDEX',
                      params={'date': day.replace('-', ''), 'type': 'ALLBUT0999', 'response': 'json'},
                      timeout=18, tries=2)
    if listed.get('stat') != 'OK':
        raise RuntimeError('TWSE close not published')
    taiex = _taiex(listed, day)
    quotes = _quotes(listed, day, 'twse')
    if '00981A' not in quotes:
        raise RuntimeError('Daily ETF close missing')
    more = _tpex(day)
    if quotes.keys() & more.keys():
        raise RuntimeError('Conflicting daily exchange reports')
    quotes.update(more)
    return {'date': day, 'quotes': quotes, 'taiex': taiex, 'etf': quotes['00981A']['close']}
