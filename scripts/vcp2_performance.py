"""Publish the VC-P2 forward returns with the daily close, independently of any accounts."""
from __future__ import annotations

import json
import subprocess
from datetime import date
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR
from pathlib import Path
from tempfile import TemporaryDirectory

from export_vcp2_top5 import DATA, finite, snapshot

FIRST = '2026-12-08'
FEE = 0.000399
TAX = 0.003
PERIODS = (3, 5)
SEED = Path(__file__).with_name('vcp2_top5_seed.json')
FIELDS = ('rank', 'ticker', 'name', 'score')


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def positive(value):
    return finite(value) and value > 0


def official_ranking(trend, status):
    model = trend.get('margin_strength_model') or {}
    if model.get('model') != 'VC-P2' or status.get('price_mode') != 'completed_close':
        return None
    result = snapshot(trend, status)
    if result is None:
        return None
    return [{key: row[key] for key in FIELDS} for row in result['top5']]


def preopen(day, entry):
    """Daily close checks out full first-parent history. Never use a post-open reranking."""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=DATA.parent, text=True)

    revision = git('rev-list', '--first-parent', '-1', '--before=' + entry + 'T08:59:59+08:00', 'HEAD').strip()
    if not revision:
        return None
    trend = json.loads(git('show', revision + ':data/stock_trend.json'))
    if trend.get('as_of_date') != day:
        return None
    status = json.loads(git('show', revision + ':data/stock_trend_status.json'))
    return official_ranking(trend, status)


def rankings(days, current, previous, seed, lookup=preopen):
    # The launch period predates the widget and included the old universe on 12/08.
    # The seed was reconstructed from the last published ranking before each open.
    fixed = {s['as_of_date']: s['top5'] for s in seed}
    for b in previous:
        if b['entry'] and b.get('available', True):
            fixed.setdefault(b['signal'], [{k: r[k] for k in FIELDS} for r in b['picks']])
    for i, day in enumerate(days):
        picks = fixed.get(day)
        if picks is None:
            picks = current if i == len(days) - 1 else lookup(day, days[i+1])
        if picks is not None:
            if (len(picks) > 5 or len({p['ticker'] for p in picks}) != len(picks)
                    or any(p['rank'] != j or not finite(p['score']) for j, p in enumerate(picks, 1))):
                raise ValueError('Invalid top-five ranking on ' + day)
        else:
            print('::warning::No verified VC-P2 pre-open ranking for ' + day)
        yield picks


def limit_flag(quote, up):
    """Taiwan price bands rounded inward to a valid tick, using the dated reference."""
    value = quote.get('open' if up else 'price')
    if not positive(value) or not positive(quote.get('price')) or not finite(quote.get('change')):
        return None
    ref = Decimal(str(quote['price'])) - Decimal(str(quote['change']))
    if ref <= 0:
        return None
    edge = ref * Decimal('1.1' if up else '0.9')
    tick = Decimal('.01' if edge < 10 else '.05' if edge < 50 else '.1' if edge < 100
                   else '.5' if edge < 500 else '1' if edge < 1000 else '5')
    bound = (edge / tick).to_integral_value(rounding=ROUND_FLOOR if up else ROUND_CEILING) * tick
    return Decimal(str(value)) >= bound if up else Decimal(str(value)) <= bound


def market(day):
    data = read(DATA / 'history' / 'stock-trend-market' / (day + '.json'))
    if (data.get('date') != day or data.get('quote_schema') != 2
            or data.get('source') != 'date-verified official TWSE + TPEx close'):
        raise ValueError('Unverified close on ' + day)
    return data['stocks']


def calculate(days, lists, prices=market):
    """Resolve horizons by exchange session, never the next non-missing quote."""
    batches = []
    for i, (signal, picks) in enumerate(zip(days, lists, strict=True)):
        def session(n):
            return days[i+n] if i+n < len(days) else None
        batches.append(dict(signal=signal, entry=session(1), available=picks is not None,
                            exits={str(n): session(n) for n in PERIODS},
                            picks=[dict(p, open=None, limitUp=None, results={'3': None, '5': None})
                                   for p in picks or []]))
    # Read each day's market once. Revisions can change prices but not the ranked list.
    for i, day in enumerate(days[1:], 1):
        quotes = prices(day)
        for n in (1, *PERIODS):
            if i < n:
                continue
            for pick in batches[i-n]['picks']:
                quote = quotes.get(pick['ticker']) or {}
                if n == 1:
                    if positive(quote.get('open')):
                        pick.update(open=quote['open'], limitUp=limit_flag(quote, True))
                elif positive(quote.get('price')) and positive(pick['open']):
                    net = quote['price'] * (1 - FEE - TAX) / (pick['open'] * (1 + FEE)) - 1
                    pick['results'][str(n)] = dict(price=quote['price'], net=net,
                                                   limitDown=limit_flag(quote, False))
    return batches


def publish():
    dest = DATA / 'vcp2_performance.json'
    previous = read(dest) if dest.exists() else {}
    trend, status = read(DATA / 'stock_trend.json'), read(DATA / 'stock_trend_status.json')
    current = official_ranking(trend, status)
    last = trend.get('as_of_date')
    if current is None or last < previous.get('as_of_date', FIRST):
        print('::warning::VC-P2 close unavailable or stale. Retaining last performance report.')
        return
    calendar = read(DATA / 'history' / 'official-taiex-close.json')
    if calendar.get('source') != 'TWSE FMTQIK date-verified closing price index':
        raise ValueError('Unverified session calendar')
    days = sorted(day for day in calendar['rows'] if FIRST <= day <= last)
    if (not days or days[0] != FIRST or days[-1] != last
            or any(date.fromisoformat(d).isoformat() != d or not positive(calendar['rows'][d]) for d in days)
            or days[-20:] != trend['dates_by_period']['20'][-len(days):]
            or days[:len(previous.get('batches', []))] != [b['signal'] for b in previous.get('batches', [])]):
        raise ValueError('Incomplete or altered trading calendar')
    lists = rankings(days, current, previous.get('batches', []), read(SEED))
    data = dict(schema=1, model='VC-P2', as_of_date=last, fee=FEE, tax=TAX,
                batches=calculate(days, lists))
    if previous == data:
        return
    # One dated batch per line keeps daily changes reviewable.
    batches = data.pop('batches')
    body = json.dumps(data, allow_nan=False)[:-1] + ', "batches": [\n'
    body += ',\n'.join(json.dumps(b, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
                        for b in batches) + '\n]}\n'
    with TemporaryDirectory(dir=DATA) as tmp:
        path = Path(tmp) / dest.name
        path.write_text(body, encoding='utf-8')
        path.replace(dest)
    print('VC-P2 performance:', last, len(batches), 'sessions')


if __name__ == '__main__':
    publish()
