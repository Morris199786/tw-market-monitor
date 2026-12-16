"""Publish a small Taiwan chips snapshot for the iPhone widget. Reads existing data only; no network.

Per trading day (last 20): market-wide margin maintenance ratio, listed+OTC margin balance and
its daily change, foreign spot net buy/sell, foreign TX futures net position and its change.
Plus the latest TWSE margin-call and disposal figures.
Writes data/tw_widget.json (a few KB), so the widget never has to read the large files.
"""
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

DATA = Path(__file__).resolve().parents[1] / 'data'
HISTORY = 20


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def load(name):
    path = DATA / name
    return json.loads(path.read_text(encoding='utf-8')) if path.is_file() else {}


def r(value, digits=2):
    return round(value, digits) if finite(value) else None


def snapshot(monitor, tpex, credit, futures):
    rows = [x for x in monitor.get('rows') or [] if x.get('date')]
    if not rows:
        return None
    rows.sort(key=lambda x: x['date'])
    otc = tpex.get('rows') or {}
    ratio = {x.get('date'): x.get('maintenance_ratio') for x in credit.get('rows') or []}
    fut = futures.get('rows') or {}
    fut_days = sorted(fut)

    def net(day):
        v = (fut.get(day) or {}).get('net')
        return v if finite(v) else None

    days = []
    for row in rows[-HISTORY:]:
        day = row['date']
        pair = otc.get(day)
        listed = row['margin'] - row['margin_previous'] if finite(row.get('margin')) and finite(row.get('margin_previous')) else None
        otc_chg = pair[1] - pair[0] if isinstance(pair, list) and len(pair) == 2 else None
        n = net(day)
        i = fut_days.index(day) if day in fut else -1
        prev = net(fut_days[i - 1]) if i > 0 else None
        f = fut.get(day) or {}
        days.append({
            'date': day,
            'maintenance_ratio': r(ratio.get(day)),
            'margin_change_yi': r((listed + otc_chg) / 1e8) if listed is not None and otc_chg is not None else None,
            'margin_balance_yi': r((row['margin'] + pair[1]) / 1e8, 1) if finite(row.get('margin')) and isinstance(pair, list) else None,
            'foreign_spot_yi': r(row.get('foreign')),
            'futures_net': n, 'futures_change': n - prev if n is not None and prev is not None else None,
            'futures_long': f.get('long'), 'futures_short': f.get('short'),
        })
    calls = None
    credit_rows = sorted((x for x in credit.get('rows') or [] if x.get('date')), key=lambda x: x['date'])
    if credit_rows:
        c = credit_rows[-1]
        calls = {k: c.get(k) for k in ('date', 'call_accounts', 'call_amount', 'notified_call_accounts',
                                        'disposal_accounts', 'disposal_amount', 'credit_accounts')}
    return {'as_of_date': days[-1]['date'], 'updated_at': monitor.get('updated_at'), 'unit': {'yi': '億元 (1e8 TWD)', 'futures': 'contracts'},
            'days': days, 'credit': calls}


def main():
    result = snapshot(load('market_monitor.json'), load('market_margin_tpex.json'),
                      load('twse_credit_dashboard.json'), load('history/foreign-futures-tx.json'))
    if result is None:
        print('Taiwan data incomplete; keeping previous widget snapshot.')
        return
    target = DATA / 'tw_widget.json'
    if target.exists() and json.loads(target.read_text(encoding='utf-8')) == result:
        return
    payload = json.dumps(result, ensure_ascii=False, indent=1, allow_nan=False)
    with TemporaryDirectory(dir=DATA) as temp:
        staged = Path(temp) / target.name
        staged.write_text(payload, encoding='utf-8')
        staged.replace(target)
    last = result['days'][-1]
    print('TW widget:', result['as_of_date'], 'ratio', last['maintenance_ratio'], 'margin', last['margin_change_yi'])


if __name__ == '__main__':
    main()
