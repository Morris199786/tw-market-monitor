"""Build the next session's intraday ranking inputs from completed sessions only."""
import argparse
import json
import math
from collections import Counter
from datetime import date
from pathlib import Path

from sources import ROOT, load_json
from stock_trend_history import complete_snapshot, verified_index_values
from update_stock_trend import add_strength
from vcp2_d500_pool import heat_ids, pool_for_day, read_pool, signal_year


def positive(value):
    return type(value) in (float, int) and math.isfinite(value) and value > 0


def history(previous):
    """Neither a missing exchange session nor a missing index can roll the window back."""
    directory = ROOT / 'data/history/stock-trend-market'
    benchmark = verified_index_values()
    dates = sorted(d for d in benchmark if d <= previous)[-29:]
    known = sorted(p.stem for p in directory.glob('????-??-??.json') if p.stem <= previous)[-29:]
    if len(dates) != 29 or dates[-1] != previous or dates != known:
        raise ValueError('Need 29 matching official index and stock sessions ending on ' + previous)
    rows = []
    for day in dates:
        row = load_json(directory / (day + '.json'), {})
        if (row.get('source') != 'date-verified official TWSE + TPEx close'
                or row.get('quote_schema') != 2 or not complete_snapshot(row, day)):
            raise ValueError('Incomplete or unverified history for ' + day)
        rows.append(row)
    return rows, {d: benchmark[d] for d in dates}


def prior_ranks(rows, benchmark, heat, target):
    # Tomorrow's margin gate needs nine prior top tens plus the 13:20 top ten.
    # Reuse the exact daily J1 calculation and that session's D500 pool.
    try:
        cfg = read_pool()
        # The annual change takes effect at the year-end close. The 13:20
        # preview still uses the last verified close's pool, even on replay.
        previous = rows[-1]['date']
        year = signal_year(previous)
        if year != date.fromisoformat(target).year:
            raise ValueError('D500 prior close does not cover target year')
        pools = [pool_for_day(r['date'], heat, cfg) for r in rows[-9:]]
        cap_day = cfg['years'][str(year)]['date']
        if date.fromisoformat(cap_day) > date.fromisoformat(previous):
            raise ValueError('D500 market caps not known at prior close')
        margin = pools[-1]
    except (RuntimeError, ValueError, KeyError, TypeError) as exc:
        print('RANK_MARGIN_UNAVAILABLE', str(exc))
        return set(), Counter()
    counts = Counter()
    for start, universe in enumerate(pools):
        stocks = {k: {} for k in universe}
        add_strength(stocks, rows[start:start + 21], benchmark, universe)
        scores = {k: s['score'] for k, v in stocks.items()
                  if (s := v.get('strength')) and s['eligible']}
        counts.update(sorted(scores, key=lambda k: (-scores[k], k))[:10])
    return margin, counts


def stock_history(code, rows, master):
    days = [r['date'] for r in rows]
    quotes = [r['stocks'].get(code, {}) for r in rows]
    last = quotes[-1]
    volumes = [q.get('volume') for q in quotes[1:]]
    if (not all(map(positive, volumes))
            or any(not positive(q.get(k)) for q in quotes[-2:] for k in ('high', 'low'))):
        # Match the daily model's fallback. Only use the exact historical dates.
        candle = load_json(ROOT / 'data/daily_k' / (code + '.json'), {})
        by_day = {b['time']: b for b in candle.get('bars', []) if b.get('time') in days}
        fallback = [by_day.get(day, {}).get('volume') for day in days[1:]]
        if sum(map(positive, fallback)) > sum(map(positive, volumes)):
            volumes = fallback
        quotes[-2:] = [{**by_day.get(d, {}), **q} for d, q in zip(days[-2:], quotes[-2:])]

    def series(values):
        return [v if positive(v) else None for v in values]

    market = last.get('market') or master.get('market')
    return {
        'name': last.get('name') or master.get('name') or code,
        'market': {'twse': 'tse', 'tpex': 'otc'}.get(market),
        'prices': series(q.get('price') for q in quotes),
        'volumes': series(volumes),
        'highs': series(q.get('high') for q in quotes[-2:]),
        'lows': series(q.get('low') for q in quotes[-2:]),
    }


def build(previous, target):
    before, after = date.fromisoformat(previous), date.fromisoformat(target)
    if (before >= after or before.isoformat() != previous or after.isoformat() != target
            or after.weekday() >= 5):
        raise ValueError('Invalid rank base dates')
    rows, benchmark = history(previous)
    heat = heat_ids() - {'0050', '00992A'}
    if not heat:
        raise ValueError('Missing heatmap membership')
    margin, counts = prior_ranks(rows, benchmark, heat, target)
    master = load_json(ROOT / 'data/master.json', {}).get('stocks', {})
    stocks = {}
    for k in sorted((heat | margin) - {'0050', '00992A'}):
        stocks[k] = {
            **stock_history(k, rows[-20:], master.get(k, {})),
            'cash': k in heat, 'margin': k in margin,
            'top10': counts[k] if k in margin else None,
        }
    return {'schema': 1, 'date': target, 'previous': previous,
            'index': [benchmark[r['date']] for r in rows[-20:]], 'stocks': stocks}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous', required=True)
    parser.add_argument('--date', required=True)
    args = parser.parse_args()
    data = build(args.previous, args.date)
    payload = json.dumps(data, allow_nan=False, ensure_ascii=False, separators=(',', ':'))
    Path('personal/rank_base.json').write_text(payload, encoding='utf-8')
    print('RANK_BASE', args.previous, args.date, 'cash', sum(v['cash'] for v in data['stocks'].values()),
          'margin', sum(v['margin'] for v in data['stocks'].values()), 'bytes', len(payload.encode()))
