"""Publish a small US risk snapshot for the iPhone widget. Reads existing data only; no network.

Mirrors the 美股市場監測 overview on the website:
Fear & Greed, VIX, HY OAS, FINRA margin, CFTC leveraged funds (Nasdaq 100 E-mini, TFF),
plus VIX/VIX3M (VIX/VXV) from data/history/vix-term.json and the S&P 500 against its 200-day average.
Writes data/us_widget.json (a few KB), so the widget never has to read the large files.
"""
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

DATA = Path(__file__).resolve().parents[1] / 'data'
HISTORY = 20          # points kept for the widget's small charts
PERCENTILE_WINDOW = 260


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def entries(series):
    return sorted((d, v) for d, v in (series or {}).items() if finite(v))


def fear_label(value):
    # CNN bands
    if value < 25:
        return '極度恐懼'
    if value < 45:
        return '恐懼'
    if value <= 55:
        return '中性'
    if value <= 75:
        return '貪婪'
    return '極度貪婪'


def daily(series, scale=1.0):
    rows = entries(series)
    if len(rows) < 6:
        return None
    date, value = rows[-1]
    return {'date': date, 'value': round(value, 4), 'chg5': round((value - rows[-6][1]) * scale, 4),
            'history': [round(v, 4) for _, v in rows[-HISTORY:]]}


def cftc_snapshot(cftc):
    rows = [r for r in (cftc or {}).get('rows') or []
            if all(finite(r.get(k)) for k in ('leveraged_long', 'leveraged_short', 'open_interest')) and r['open_interest'] > 0]
    rows.sort(key=lambda r: r['date'])
    if len(rows) < 5:
        return None
    nets = [r['leveraged_long'] - r['leveraged_short'] for r in rows]
    pcts = [n / r['open_interest'] * 100 for n, r in zip(nets, rows)]
    window = pcts[-PERCENTILE_WINDOW:]
    current = pcts[-1]
    return {'date': rows[-1]['date'], 'net_pct': round(current, 4), 'net': nets[-1],
            'percentile': round(sum(p <= current for p in window) / len(window) * 100, 2),
            'net_chg4': nets[-1] - nets[-5], 'history': [round(p, 4) for p in pcts[-HISTORY:]]}


def finra_snapshot(rows):
    rows = [r for r in rows or [] if finite(r.get('relative_pp')) and finite(r.get('mom_pct'))]
    if not rows:
        return None
    rows.sort(key=lambda r: r['month'])
    last = rows[-1]
    return {'month': last['month'], 'relative_pp': round(last['relative_pp'], 4), 'mom_pct': round(last['mom_pct'], 4),
            'history': [round(r['relative_pp'], 4) for r in rows[-12:]]}


def vix_term_snapshot(term):
    """VIX / VIX3M (VIX/VXV). Above 1 = short-term fear above 3-month fear (backwardation)."""
    rows = sorted((d, v) for d, v in ((term or {}).get('rows') or {}).items()
                  if isinstance(v, list) and len(v) == 2 and all(finite(x) and x > 0 for x in v))
    if len(rows) < 2:
        return None
    ratios = [(d, v[0] / v[1]) for d, v in rows]
    date, ratio = ratios[-1]
    recent = [r for _, r in ratios[-60:]]
    return {'date': date, 'ratio': round(ratio, 4), 'above_one': ratio > 1, 'vix': rows[-1][1][0], 'vix3m': rows[-1][1][1],
            'chg1': round(ratio - ratios[-2][1], 4), 'high60': round(max(recent), 4),
            'history': [round(r, 4) for _, r in ratios[-HISTORY:]]}


def sp500_trend(series):
    rows = entries(series)
    if len(rows) < 200:
        return None
    close = rows[-1][1]
    ma200 = sum(v for _, v in rows[-200:]) / 200
    return {'date': rows[-1][0], 'close': round(close, 2), 'ma200': round(ma200, 2),
            'vs_ma200_pct': round((close / ma200 - 1) * 100, 2), 'above_ma200': close > ma200}


def snapshot(sentiment, monitor, term=None):
    series = sentiment.get('series') or {}
    fear = daily(series.get('cnn_fear_greed'))
    vix = daily(series.get('vix'))
    hy = daily(series.get('hy_oas_pct'), scale=100)   # 5-day change in bp
    if not fear or not vix or not hy:
        return None
    fear['label'] = fear_label(fear['value'])
    hy['chg5_bp'] = hy.pop('chg5')
    return {'as_of_date': max(fear['date'], vix['date']),
            'updated_at': sentiment.get('checked_at_utc') or monitor.get('checked_at'),
            'fear_greed': fear, 'vix': vix, 'hy_oas': hy,
            'vix_term': vix_term_snapshot(term), 'sp500': sp500_trend(series.get('sp500')),
            'finra': finra_snapshot(monitor.get('rows')), 'cftc': cftc_snapshot(monitor.get('cftc'))}


def main():
    sentiment = json.loads((DATA / 'us_sentiment_history.json').read_text(encoding='utf-8'))
    monitor = json.loads((DATA / 'us_market_monitor.json').read_text(encoding='utf-8'))
    term_path = DATA / 'history' / 'vix-term.json'
    term = json.loads(term_path.read_text(encoding='utf-8')) if term_path.is_file() else None
    result = snapshot(sentiment, monitor, term)
    if result is None:
        print('US sentiment incomplete; keeping previous widget snapshot.')
        return

    target = DATA / 'us_widget.json'
    if target.exists():
        previous = json.loads(target.read_text(encoding='utf-8'))
        if previous == result:
            return

    payload = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)
    with TemporaryDirectory(dir=DATA) as temp:
        staged = Path(temp) / target.name
        staged.write_text(payload, encoding='utf-8')
        staged.replace(target)
    print('US widget:', result['as_of_date'], 'F&G', result['fear_greed']['value'], 'VIX', result['vix']['value'])


if __name__ == '__main__':
    main()
