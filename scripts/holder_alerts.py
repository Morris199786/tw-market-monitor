"""Weekly TDCC watchlist. Signal selection never reads next week's quotes."""
from datetime import datetime, timedelta
from math import isfinite
import json

from sources import ROOT, now_tpe
from stock_trend_history import verified_index_values

ALERT_PATH = ROOT / 'data/history/holders/alerts/index.json'
MIN_TURNOVER = 10_000_000
DAY = timedelta(days=1)
WEEK = 7 * DAY
TIER_VERSION = 2  # 400,001 shares and up, TDCC levels 12 through 15


def monday(day):
    return day - day.weekday() * DAY


def key(day):
    return day.strftime('%Y%m%d')


def classify(w, x, lx, b):
    """w = price return (%); x, lx = current/prior 400 changes, b = 1000 (pp)."""
    turn = w >= 10 and abs(lx) < .1 and x <= -.1
    whale = w >= 5 and b <= -1 and abs(x) < 1
    if turn and whale:
        return 'both'
    if turn:
        return 'turn'
    if whale:
        return 'whale'
    if w < -10 and b >= .25:
        return 'rebound'
    return None


def number(v):
    return type(v) in (float, int) and isfinite(v)


def positive(v):
    return number(v) and v > 0


def valid_quote(row):
    return positive(row.get('price')) and positive(row.get('volume'))


def changes(points, tier):
    ratios = [pt.get(tier + '_ratio') for pt in points]
    if any(not number(v) or not 0 <= v <= 100 for v in ratios):
        return None
    # TDCC levels may fall exactly on a rule boundary (for example 0.1 pp).
    now = round(ratios[2] - ratios[1], 10)
    old = round(ratios[1] - ratios[0], 10)
    if max(abs(now), abs(old)) <= 25:
        return now, old
    return None


def signal_week(triple, market, sessions, master, names, heat, asof):
    start, prev, end = [datetime.strptime(s['date'], '%Y%m%d').date() for s in triple]
    entry = monday(end) + WEEK
    record = dict(date=key(end), previous_date=key(prev), eligible=0, rows=[],
                  entry_date=None, exit_date=None, settled=False,
                  recorded_at=asof.isoformat(timespec='minutes'),
                  origin='live' if (asof.date(), asof.hour) < (entry, 9) else 'backfill')

    def unavailable(reason):
        return dict(record, unavailable=reason)

    if monday(prev) - monday(start) != WEEK or monday(end) - monday(prev) != WEEK:
        return unavailable('集保週次不連續')
    if any(s.get('tier_version') != TIER_VERSION for s in triple):
        return unavailable('歷史持股級距尚未校正')
    # All price inputs stop at the observation date. Each endpoint must exist.
    days = [s for s in sessions if start <= s <= end]
    if (len(days) < 5 or not {start, prev, end}.issubset(days)
            or not all(market.get(day) for day in days)):
        return unavailable('尚缺完整的兩週交易日行情')

    for ticker, company in master.items():
        if (company.get('market') not in ('twse', 'tpex') or str(company.get('industry')) == '91'
                or ticker.startswith('0') or len(ticker) != 4 or not ticker.isdigit()):
            continue
        points = [snap['stocks'].get(ticker, {}) for snap in triple]
        if not all(positive(pt.get('total')) for pt in points):
            continue
        large = changes(points, '400')
        thousand = changes(points, '1000')
        if not large or not thousand:
            continue
        quotes = [market[day].get(ticker, {}) for day in days]
        if not all(valid_quote(market[day].get(ticker, {})) for day in [start, prev, end]):
            continue
        amounts = [q.get('turnover') for q in quotes[-5:] if valid_quote(q)]
        if len(amounts) != 5 or not all(positive(a) for a in amounts) or sum(amounts) < 5 * MIN_TURNOVER:
            continue
        prices = [r['price'] for r in quotes if valid_quote(r)]
        if any(abs(p / last - 1) > .120000001 for last, p in zip(prices, prices[1:])):
            continue
        record['eligible'] += 1
        w = round((market[end][ticker]['price'] / market[prev][ticker]['price'] - 1) * 100, 8)
        x, lx = large
        b, lb = thousand
        tag = classify(w, x, lx, b)
        if tag:
            record['rows'].append(dict(ticker=ticker, name=names.get(ticker) or company.get('name') or ticker,
                market=company['market'], heat=ticker in heat, w=w, x=x, lx=lx, b=b, lb=lb, tag=tag,
                open=None, close=None, result=None))
    order = ['both', 'turn', 'whale', 'rebound']
    record['rows'].sort(key=lambda r: (order.index(r['tag']), -abs(r['w']), r['ticker']))
    return record if record['eligible'] else unavailable('無法取得符合條件的完整樣本')


def settle(week, market, sessions, today):
    """Settle only closed calendar weeks. A missing open never rolls to another day."""
    start = monday(datetime.strptime(week['date'], '%Y%m%d').date()) + WEEK
    if today < start + 5 * DAY or week.get('unavailable'):
        return
    days = [day for day in sessions if start <= day < start + WEEK]
    if not days:
        # Confirm a week with no sessions only after a later trading day is known.
        if sessions and sessions[-1] >= start + WEEK:
            week['settled'] = True
        return
    first, last = days[0], days[-1]
    if not market.get(first) or not market.get(last):
        return
    week.update(entry_date=key(first), exit_date=key(last), settled=True)
    for row in week['rows']:
        if row.get('result') is not None:
            continue
        enter = market[first].get(row['ticker'], {})
        exit_quote = market[last].get(row['ticker'], {})
        if positive(enter.get('open')) and positive(enter.get('volume')) and valid_quote(exit_quote):
            row.update(open=enter['open'], close=exit_quote['price'],
                       result=round((exit_quote['price'] / enter['open'] - 1) * 100, 8))


def build_weeks(snapshots, market, sessions, master, names, heat, previous, asof):
    # Never recalculate old selections using a newer membership list or later outcomes.
    ledger = {w['date']: w for w in previous}
    for i in range(2, len(snapshots)):
        date = snapshots[i]['date']
        if date in ledger and not ledger[date].get('unavailable'):
            continue
        week = signal_week(snapshots[i-2:i+1], market, sessions, master, names, heat, asof)
        if week.get('unavailable') and date in ledger:
            continue
        ledger[date] = week
    for week in ledger.values():
        if not week['settled'] or any(row.get('result') is None for row in week['rows']):
            settle(week, market, sessions, asof.date())
    return [ledger[d] for d in sorted(ledger, reverse=True)]


def publish(snapshots, market_hist, master, names, sectors, make_history):
    market = {datetime.strptime(s['date'], '%Y-%m-%d').date(): s['stocks'] for s in market_hist}
    # Existing exchange index dates expose holes in local OHLC snapshots.
    official = {datetime.strptime(d, '%Y-%m-%d').date() for d in verified_index_values()}
    sessions = sorted(official | set(market))
    heat = {str(s.get('ticker')) for group in sectors['sectors'] for s in group.get('stocks', [])}
    old = json.loads(ALERT_PATH.read_text(encoding='utf-8')) if ALERT_PATH.exists() else {'weeks': []}
    weeks = build_weeks(snapshots, market, sessions, master, names, heat, old['weeks'], now_tpe())
    if not weeks or weeks[0]['date'] != snapshots[-1]['date']:
        raise ValueError('Incomplete holder alert history or stale source, refusing to overwrite ledger')
    # Keep only recent charts in the feed. Stock-level outcomes persist across runs.
    start = snapshots[0]['date']
    chart_ids = {r['ticker'] for w in weeks if w['date'] >= start for r in w['rows']}
    feed = dict(schema=1, tier_version=TIER_VERSION, date=weeks[0]['date'], weeks=weeks,
                holder_history=make_history(snapshots, chart_ids),
                holder_history_dates=[s['date'] for s in snapshots])
    ALERT_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = ALERT_PATH.with_suffix('.tmp')
    tmp.write_text(json.dumps(feed, ensure_ascii=False, allow_nan=False, separators=(',', ':')), encoding='utf-8')
    tmp.replace(ALERT_PATH)
    print('Holder alerts:', weeks[0]['date'], weeks[0].get('unavailable') or len(weeks[0]['rows']),
          'rows. Tracked weeks:', len(weeks))
