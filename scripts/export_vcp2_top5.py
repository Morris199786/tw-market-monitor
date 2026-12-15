"""Publish a widget snapshot from an already completed close. No market updates."""
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

DATA = Path(__file__).resolve().parents[1] / 'data'


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def complete(values, length):
    return isinstance(values, list) and len(values) == length and all(map(finite, values))


def snapshot(trend, status):
    day = trend.get('as_of_date')
    model = trend.get('margin_strength_model') or {}
    pool = trend.get('margin_stocks')
    if (not day or trend.get('price_mode') != 'completed_close'
            or status.get('ok') is not True or status.get('as_of_date') != day
            or status.get('expected_as_of_date') != day
            or model.get('ready') is not True or model.get('as_of_date') != day
            or not pool or len(pool) != model.get('universe')):
        return None

    # Match the website's all-sector VC-P2 score ranking.
    ranked = []
    for ticker, stock in pool.items():
        strength = stock.get('strength') or {}
        score = strength.get('score')
        if (strength.get('eligible') is not True or not finite(score)
                or (strength.get('vc_p2') or {}).get('eligible') is not True):
            continue
        periods = stock.get('returns_by_period') or {}
        if not all(complete(periods.get(str(n)), n) for n in (5, 10, 20)):
            continue
        ranked.append({'ticker': ticker, 'name': stock['name'], 'score': score,
                       'close': stock['raw_close']})

    ranked.sort(key=lambda row: (-row['score'], row['ticker']))
    return {'as_of_date': day, 'updated_at': trend['updated_at'],
            'top5': [dict(rank=i, **row) for i, row in enumerate(ranked[:5], 1)]}


def main():
    trend = json.loads((DATA / 'stock_trend.json').read_text(encoding='utf-8'))
    status = json.loads((DATA / 'stock_trend_status.json').read_text(encoding='utf-8'))
    result = snapshot(trend, status)
    if result is None:
        print('Close incomplete; keeping previous VC-P2 snapshot.')
        return

    target = DATA / 'vcp2_top5.json'
    if target.exists():
        previous = json.loads(target.read_text(encoding='utf-8'))
        if previous == result or previous['as_of_date'] > result['as_of_date']:
            return

    payload = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)
    with TemporaryDirectory(dir=DATA) as temp:
        staged = Path(temp) / target.name
        staged.write_text(payload, encoding='utf-8')
        staged.replace(target)
    print('VC-P2 top five:', result['as_of_date'], [r['ticker'] for r in result['top5']])


if __name__ == '__main__':
    main()
