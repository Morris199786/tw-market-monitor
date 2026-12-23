import math

from sources import ROOT, fetch_master, load_json, n, now_tpe, ordinary_ticker, save_json
from shared_mis import fetch_rows

INDEX_CHANNELS = {'twse': 'tse_t00.tw', 'tpex': 'otc_o00.tw'}


def NumberLike(v):
    try:
        value = float(v)
        return value if math.isfinite(value) else 0.0
    except (TypeError, ValueError):
        return 0.0


def latest_tdcc_totals():
    for p in sorted((ROOT / 'data/history/holders').glob('*.json'), reverse=True):
        stocks = load_json(p, {}).get('stocks', {})
        totals = {str(t): int(row.get('total') or 0) for t, row in stocks.items()}
        totals = {t: value for t, value in totals.items() if value > 0}
        if totals:
            print('heatmap share fallback:', p.name, len(totals))
            return totals
    return {}


def first_book_price(raw):
    for part in str(raw or '').split('_'):
        value = n(part)
        if math.isfinite(value) and value > 0:
            return value
    return 0.0


def fetch_heatmap_quotes(tickers, master, rows=None):
    if rows is None:
        rows = fetch_rows(tickers, master, include_indices=True)
    out, quality = {}, {}
    today = now_tpe().strftime('%Y%m%d')
    for row in rows:
        ticker = str(row.get('c', '')).strip()
        if str(row.get('d') or '').replace('-', '').replace('/', '') != today:
            continue
        if ticker not in tickers or not ordinary_ticker(ticker):
            continue
        previous, traded = n(row.get('y')), n(row.get('z'))
        bid, ask = first_book_price(row.get('b')), first_book_price(row.get('a'))
        if math.isfinite(traded) and traded > 0:
            price, source, score = traded, 'mis_trade', 3
        elif bid > 0 or ask > 0:
            price = (bid + ask) / 2 if bid > 0 and ask > 0 else (bid or ask)
            source, score = 'mis_book', 2
        else:
            continue
        if not math.isfinite(previous) or previous <= 0 or price <= 0 or score < quality.get(ticker, -1):
            continue
        out[ticker] = {
            'price': price, 'prev_close': previous,
            'change_pct': (price / previous - 1) * 100,
            'exchange': row.get('ex', ''), 'quote_source': source,
            'quote_time': str(row.get('t') or '')
        }
        quality[ticker] = score
    return out


def previous_quotes():
    old = load_json(ROOT / 'data/heatmap.json', {})
    out = {}
    # Avoid presenting a prior trading day's stock prices as live.
    today = now_tpe().strftime('%Y%m%d')
    old_date = str(old.get('updated_at', ''))[:10].replace('/', '').replace('-', '')
    if old_date != today:
        return out
    for sector in old.get('sectors', []):
        for row in sector.get('stocks', []):
            ticker = str(row.get('ticker') or '')
            if ordinary_ticker(ticker) and NumberLike(row.get('price')) > 0 and row.get('change_pct') is not None:
                out[ticker] = {'price': float(row['price']), 'change_pct': float(row['change_pct']),
                               'quote_time': row.get('quote_time', '')}
    return out


def fetch_index_quotes(rows=None):
    if rows is None:
        rows = fetch_rows([], {}, include_indices=True)
    today = now_tpe().strftime('%Y%m%d')
    out = {}
    for row in rows:
        channel = str(row.get('ch') or '').lower()
        market = next((key for key, value in INDEX_CHANNELS.items() if channel == value.lower()), None)
        if not market:
            code, exchange = str(row.get('c') or '').lower(), str(row.get('ex') or '').lower()
            if code == 't00' and exchange == 'tse':
                market = 'twse'
            elif code == 'o00' and exchange == 'otc':
                market = 'tpex'
        if not market:
            continue
        price, previous = NumberLike(row.get('z')), NumberLike(row.get('y'))
        date = str(row.get('d') or '').replace('-', '').replace('/', '')
        if price <= 0 or previous <= 0 or date != today:
            continue
        out[market] = {
            'price': price, 'value': price, 'prev_close': previous,
            'change_pct': round((price / previous - 1) * 100, 4),
            'date': today, 'time': str(row.get('t') or ''),
            'source': 'twse_mis', 'live': True
        }
    return out


def previous_index_quotes():
    old = load_json(ROOT / 'data/heatmap.json', {})
    today = now_tpe().strftime('%Y%m%d')
    if str(old.get('updated_at', ''))[:10].replace('/', '').replace('-', '') != today:
        return {}
    prior = old.get('indices') or old.get('index_quotes') or {}
    out = {}
    for market, row in prior.items():
        if market not in INDEX_CHANNELS or not isinstance(row, dict):
            continue
        if str(row.get('date') or '').replace('-', '').replace('/', '') != today:
            continue
        price = NumberLike(row.get('price') or row.get('value'))
        previous = NumberLike(row.get('prev_close'))
        if price <= 0 or previous <= 0:
            continue
        out[market] = {
            **row, 'price': price, 'value': price, 'prev_close': previous,
            'change_pct': round((price / previous - 1) * 100, 4),
            'source': 'previous_heatmap', 'live': False
        }
    return out


def pending_quotes(day, master):
    # Only normalized evidence, never MIS responses or prior-day prices.
    pending = load_json(ROOT / 'data/heatmap_pending.json', {})
    if pending.get('date') != day:
        return {}, {}
    quotes = {}
    for ticker, row in pending.get('quotes', {}).items():
        expected = {'twse': 'tse', 'tpex': 'otc'}.get(master.get(ticker, {}).get('market'))
        if (expected and row.get('exchange') == expected and NumberLike(row.get('price')) > 0
                and isinstance(row.get('change_pct'), (float, int)) and math.isfinite(row['change_pct'])):
            quotes[ticker] = row
    indices = {k: {**v, 'live': False, 'source': 'previous_heatmap'}
               for k, v in pending.get('indices', {}).items()
               if k in INDEX_CHANNELS and v.get('date') == day
               and NumberLike(v.get('price')) > 0 and NumberLike(v.get('prev_close')) > 0}
    return quotes, indices


def main(rows=None):
    cfg = load_json(ROOT / 'data/sectors.json', {})
    master = load_json(ROOT / 'data/master.json', {}).get('stocks', {})
    if not master:
        master = fetch_master()
        save_json(ROOT / 'data/master.json', {
            'updated_at': now_tpe().isoformat(timespec='minutes'), 'stocks': master
        })
    previous = load_json(ROOT / 'data/heatmap.json', {})
    now = now_tpe()
    old_rows = [r for sector in previous.get('sectors', []) for r in sector.get('stocks', [])]
    valid_old = sum(NumberLike(r.get('price')) > 0 and r.get('change_pct') is not None for r in old_rows)
    old_indices = previous.get('indices') or previous.get('index_quotes') or {}
    if now.weekday() >= 5 and valid_old and all(k in old_indices for k in INDEX_CHANNELS):
        print('heatmap: weekend, retaining last valid snapshot', previous.get('updated_at'))
        return
    tdcc_totals = latest_tdcc_totals()
    tickers = sorted({str(s['ticker']) for sector in cfg.get('sectors', []) for s in sector.get('stocks', [])})
    day = now.strftime('%Y%m%d')
    old_day = str(previous.get('updated_at', ''))[:10].replace('/', '').replace('-', '')
    old_quotes, old_indices = pending_quotes(day, master) if old_day != day else ({}, {})
    old_quotes.update(previous_quotes())
    old_indices.update(previous_index_quotes())
    if rows is None:
        rows = fetch_rows(tickers, master, include_indices=True, covered=set(old_quotes))
    if now_tpe().strftime('%Y%m%d') != day:
        return False
    quotes = fetch_heatmap_quotes(tickers, master, rows)
    indices = fetch_index_quotes(rows)
    fresh_count = len(quotes)
    for ticker in tickers:
        if ticker not in quotes and ticker in old_quotes:
            quotes[ticker] = {**old_quotes[ticker], 'quote_source': 'previous_heatmap'}
    previous_fallback = len(quotes) - fresh_count
    for market, quote in old_indices.items():
        indices.setdefault(market, quote)

    sectors = []
    for sector in cfg.get('sectors', []):
        members, weighted, capsum, missing = [], 0.0, 0.0, []
        for s in sector.get('stocks', []):
            ticker = str(s['ticker'])
            quote, info = quotes.get(ticker), master.get(ticker, {})
            name = s.get('name') or info.get('name') or ticker
            master_shares = int(info.get('shares_issued') or 0)
            shares = master_shares or int(tdcc_totals.get(ticker) or 0)
            if not quote:
                missing.append(ticker)
                members.append({
                    'ticker': ticker, 'name': name, 'price': None, 'change_pct': None,
                    'market_cap': None, 'weight': None, 'shares_source': None, 'quote_source': None
                })
                continue
            price, change = quote.get('price'), quote.get('change_pct')
            if shares <= 0 or NumberLike(price) <= 0 or change is None:
                missing.append(ticker)
                members.append({
                    'ticker': ticker, 'name': name, 'price': price, 'change_pct': change,
                    'market_cap': None, 'weight': None, 'shares_source': None,
                    'quote_source': quote.get('quote_source')
                })
                continue
            cap = float(price) * shares
            capsum += cap
            weighted += float(change) * cap
            members.append({
                'ticker': ticker, 'name': name, 'price': price,
                'change_pct': round(float(change), 2), 'market_cap': cap, 'weight': None,
                'shares_source': 'master' if master_shares > 0 else 'tdcc',
                'quote_source': quote.get('quote_source')
            })
        member_tags = {str(row['ticker']): row.get('tags', []) for row in sector.get('stocks', [])}
        for member in members:
            if member['ticker'] in quotes:
                member['quote_time'] = quotes[member['ticker']].get('quote_time', '')
            member['tags'] = member_tags.get(member['ticker'], [])
            if member['market_cap'] is not None and capsum:
                member['weight'] = member['market_cap'] / capsum
        sectors.append({
            'name': sector['name'],
            'change_pct': round(weighted / capsum, 2) if capsum else None,
            'complete': len(missing) == 0, 'missing': missing, 'stocks': members
        })

    valid_new = sum(NumberLike(r.get('price')) > 0 and r.get('change_pct') is not None for sector in sectors for r in sector['stocks'])
    total_new = sum(len(sector['stocks']) for sector in sectors)
    # Reject incomplete or empty publication, including holidays and upstream failures.
    if (not fresh_count or not total_new or valid_new < total_new * 0.95
            or len(quotes) < len(tickers) * 0.95 or not all(k in indices for k in INDEX_CHANNELS)):
        # Carry partial first snapshots across runs without changing the public
        # heatmap or its timestamp. Once published, heatmap.json is the fallback.
        if old_day != day and (quotes or indices):
            save_json(ROOT / 'data/heatmap_pending.json',
                      {'date': day, 'quotes': quotes, 'indices': indices})
        print('WARNING: heatmap publication skipped; keeping last snapshot',
              valid_new, total_new, list(indices), 'fresh', fresh_count)
        return False
    if valid_old and valid_new < valid_old:
        print('WARNING: heatmap partial coverage; publishing dated quotes', valid_new, valid_old,
              'missing', sorted({r['ticker'] for sector in sectors for r in sector['stocks'] if r.get('price') is None or r.get('change_pct') is None}))
    save_json(ROOT / 'data/heatmap.json', {
        'updated_at': now_tpe().strftime('%Y/%m/%d %H:%M'),
        'method': 'market_cap_weighted',
        'coverage': {'unique': len(tickers), 'fresh': fresh_count, 'same_day': previous_fallback,
                     'missing': len(tickers) - len(quotes)},
        'source': 'TWSE MIS + retry + correct-market quotes + TDCC share fallback',
        'indices': indices,
        'index_quotes': indices,
        'sectors': sectors
    })
    print('heatmap', len(sectors), 'quotes', len(quotes), 'indices', list(indices),
          'previous_fallback', previous_fallback,
          'missing', sum(len(x['missing']) for x in sectors))
    return True


if __name__ == '__main__':
    main()
