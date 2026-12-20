"""Apply changed sector membership without fetching weekend quotes."""
import json
from pathlib import Path


def read(path):
    return Path(path).read_text(encoding='utf-8')


def sync():
    target = Path('data/heatmap.json')
    heat = json.loads(read(target))
    day = heat['updated_at'][:10].replace('/', '-')
    trend = json.loads(read('data/stock_trend.json'))
    if day != trend['as_of_date'] or trend['price_mode'] != 'completed_close':
        raise ValueError('Heatmap and completed ranking dates differ')
    master = json.loads(read('data/master.json'))['stocks']
    old = {g['name']: g for g in heat['sectors']}
    quotes = {r['ticker']: r for g in heat['sectors'] for r in g['stocks']}
    groups = []
    for group in json.loads(read('data/sectors.json'))['sectors']:
        name = group['name']
        prior = old.get(name, {})
        if [x['ticker'] for x in group['stocks']] == [x['ticker'] for x in prior.get('stocks', [])]:
            groups.append(prior)
            continue
        rows = []
        for item in group['stocks']:
            k = item['ticker']
            if k not in quotes:
                bars = json.loads(read(f'data/daily_k/{k}.json'))['bars']
                prev, last = bars[-2:]
                price = last['close']
                shares = master[k]['shares_issued']
                if (last['time'] != day or prev['time'] >= day or min(price, prev['close'], shares) <= 0
                        or trend['margin_stocks'][k]['raw_close'] != price):
                    raise ValueError(f'Unverified close for {k}')
                quotes[k] = dict(price=price, change_pct=round(100*(price/prev['close']-1), 2),
                                 market_cap=int(price*shares), shares_source='master',
                                 quote_source='daily_k_close')
            rows.append({**quotes[k], **item, 'tags': item.get('tags', [])})
        good = [r for r in rows if r.get('market_cap') and r.get('change_pct') is not None]
        missing = [r['ticker'] for r in rows if r not in good]
        total = sum(r['market_cap'] for r in good)
        for r in rows:
            r['weight'] = r['market_cap']/total if r in good else None
        change = round(sum(r['change_pct']*r['weight'] for r in good), 2) if total else None
        groups.append(dict(name=name, change_pct=change, complete=not missing, missing=missing, stocks=rows))
    heat['sectors'] = groups
    target.write_text(json.dumps(heat, ensure_ascii=False, indent=2, allow_nan=False), encoding='utf-8')


if __name__ == '__main__':
    sync()
