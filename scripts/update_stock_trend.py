"""Update the 5/10/20-day trend and its VC-P2 widget feed."""
from __future__ import annotations

import sys

from sources import ROOT, load_json, save_json, now_tpe
import update_stock_detail as detail
from stock_trend_history import completed_sessions, ensure_close_history, shared_taiex



def add_strength(stocks, rows, benchmark_prices, universe):
    """J1 entry ranking; same close window, positive relative returns and global eligible ranks."""
    import math
    from statistics import mean
    def positive(x):
        return isinstance(x, (int, float)) and math.isfinite(x) and x > 0
    def pct_rank(values):
        ordered = sorted(values.items(), key=lambda kv: kv[1])
        result = {}
        i = 0
        while i < len(ordered):
            j = i + 1
            while j < len(ordered) and ordered[j][1] == ordered[i][1]:
                j += 1
            for k in range(i, j):
                result[ordered[k][0]] = (i + 1 + j) / (2 * len(ordered))
            i = j
        return result
    days = [row['date'] for row in rows]
    bm = [benchmark_prices[days[-1]] / benchmark_prices[days[-p-1]] - 1 for p in (5,10,20)]
    momentum, volume = {}, {}
    all_momentum, all_volume = {}, {}
    for ticker, stock in stocks.items():
        stock['strength'] = None
        if ticker not in universe:
            continue
        quotes = [r.get('stocks', {}).get(ticker, {}) for r in rows]
        prices = [q.get('price') for q in quotes]
        vols = [q.get('volume') for q in quotes]
        # Historical snapshots contain exchange share volumes. If a snapshot has
        # no volume, use only the exact same dated daily candle, never a stale day.
        if any(not positive(v) for v in vols[-20:]):
            candle = load_json(ROOT / 'data/daily_k' / (ticker+'.json'), {})
            by_date = {b.get('time'): b.get('volume') for b in candle.get('bars', [])}
            # Use a whole consistent candle series when snapshot volume is incomplete.
            fallback = [by_date.get(d) for d in days]
            if sum(positive(v) for v in fallback[-20:]) > sum(positive(v) for v in vols[-20:]):
                vols = fallback
        if not all(positive(p) for p in prices) or any(abs(b/a-1)>.22 for a,b in zip(prices,prices[1:])):
            continue
        v5=[v for v in vols[-5:] if positive(v)];v20=[v for v in vols[-20:] if positive(v)]
        if len(v5)<4 or len(v20)<18:
            continue
        ret=[prices[-1]/prices[-p-1]-1 for p in (5,10,20)]
        gap=prices[-1]/max(prices)-1
        strong=all(r>max(0,b) for r,b in zip(ret,bm)) and gap>=-.125
        stock['strength']={'eligible':strong,'score':None,'volume_ratio':mean(v5)/mean(v20), 'near_high':1+gap, 'relative15':prices[-1]/prices[-16]-1>max(0,benchmark_prices[days[-1]]/benchmark_prices[days[-16]]-1), 'close':prices[-1]}
        all_momentum[ticker]=sum(r*w for r,w in zip(ret,(.25,.35,.40)))
        all_volume[ticker]=stock['strength']['volume_ratio']
        if strong:
            momentum[ticker]=all_momentum[ticker]
            volume[ticker]=all_volume[ticker]
    mr,vr=pct_rank(momentum),pct_rank(volume)
    for ticker in momentum:
        stocks[ticker]['strength']['score']=100*(.85*mr[ticker]+.15*vr[ticker])
    hm,hv=pct_rank(all_momentum),pct_rank(all_volume)
    for ticker in all_momentum:
        stocks[ticker]['strength']['hold_score']=100*(.85*hm[ticker]+.15*hv[ticker])
    return {'model':'M7','holding_rank_version':'R-full-v1','as_of_date':days[-1], 'eligible':len(momentum),
            'valid':sum(s['strength'] is not None for s in stocks.values()),'universe':len(universe)}

def add_strategy_filters(stocks, history, benchmark, universe, universe_for_day=None):
    """VC-P2 new-entry gates; rank history uses the same global strength universe."""
    import math
    from statistics import mean
    if len(history) < 30:
        return
    rank_counts = {ticker: 0 for ticker in universe}
    for end in range(len(history)-9, len(history)+1):
        window = history[end-21:end]
        prior_universe = universe_for_day(window[-1]['date']) if universe_for_day else universe
        tmp = {ticker: {} for ticker in prior_universe}
        add_strength(tmp, window, benchmark, prior_universe)
        ranked = sorted((k for k in tmp if (tmp[k].get('strength') or {}).get('eligible')),
                        key=lambda k: (-tmp[k]['strength']['score'], k))
        for k in ranked[:10]:
            if k in rank_counts: rank_counts[k] += 1
    days = [r['date'] for r in history[-21:]]
    for ticker in universe:
        stock = stocks.get(ticker, {})
        strength = stock.get('strength')
        if not strength or not strength.get('eligible'):
            continue
        quotes = [r.get('stocks', {}).get(ticker, {}) for r in history[-21:]]
        candle = load_json(ROOT / 'data/daily_k' / (ticker+'.json'), {})
        by_date = {b.get('time'): b for b in candle.get('bars', [])}
        prices = [q.get('price') for q in quotes]
        vols = [q.get('volume') for q in quotes]
        def finite(x):
            return isinstance(x, (int,float)) and math.isfinite(x)
        if not all(finite(x) and x>0 for x in prices):
            continue
        if not all(finite(v) and v>0 for v in vols[-20:]):
            vols = [by_date.get(d, {}).get('volume') for d in days]
        if not all(finite(v) and v>0 for v in vols[-20:]):
            print('VC_P2_MISSING_VOLUME',ticker,flush=True)
            continue
        up = sum(v for a,b,v in zip(prices,prices[1:],vols[1:]) if b>a)
        down = sum(v for a,b,v in zip(prices,prices[1:],vols[1:]) if b<a)
        positions = []
        candle_coverage = 0
        for d,q in zip(days[-3:],quotes[-3:]):
            b = by_date.get(d,{})
            high,low,close = q.get('high',b.get('high')),q.get('low',b.get('low')),q.get('price')
            if all(finite(x) for x in (high,low,close)) and high>=low>0:
                candle_coverage += 1
                if high>low:
                    positions.append(max(0.,min(1.,(close-low)/(high-low))))
        # Do not silently substitute old data when a current candle is absent.
        if candle_coverage < 3:
            print('VC_P2_MISSING_CANDLE',ticker,days[-3:],flush=True)
            continue
        # Backtest uses NaN for zero-range candles and min_periods=2. A
        # missing comparison from a known zero range is False, not a veto.
        vr=up/(up+down) if up+down>0 else None
        clv=mean(positions) if len(positions)>=2 else None
        strength['vc_p2']={'eligible': not (vr is not None and clv is not None and vr<.60 and clv<.60) and rank_counts[ticker]>=2,
                            'up_volume_ratio':vr,'close_location3':clv,'top10_days10':rank_counts[ticker]}


def build_trends(rows, benchmark_prices=None, margin_preview=False):
    history = rows
    rows = rows[-21:]
    dates = [row['date'] for row in rows]
    sectors = load_json(ROOT / 'data/sectors.json', {}).get('sectors', [])
    names, shares, _ = detail.display_names_and_shares()
    ticker_sectors = {}
    for sector in sectors:
        name = str(sector.get('name') or '').strip()
        for stock in sector.get('stocks', []):
            ticker = str(stock.get('ticker') or '').strip()
            if ticker and name:
                ticker_sectors.setdefault(ticker, []).append(name)
    stocks = {}
    for ticker in detail.all_tracked_tickers(sectors):
        prices = []
        for row in rows:
            price = row.get('stocks', {}).get(ticker, {}).get('price')
            prices.append(float(price) if price is not None and float(price) > 0 else None)
        periods = detail.build_period_block(prices)
        member_sectors = ticker_sectors.get(ticker, [])
        stocks[ticker] = {
            'name': names.get(ticker, ticker),
            'sectors': member_sectors,
            'primary_sector': member_sectors[0] if member_sectors else '',
            'returns': periods['5'],
            'returns_by_period': periods,
        }
    if benchmark_prices is None:
        benchmark_prices = detail.fetch_taiex([r['date'] for r in history])
    # A missing latest benchmark must not masquerade as a complete comparison.
    if any(day not in benchmark_prices for day in dates):
        raise RuntimeError('Incomplete official benchmark history for the trend window')
    benchmark_periods = detail.build_period_block([benchmark_prices[day] for day in dates])
    strength_model = add_strength(stocks, rows, benchmark_prices, set(ticker_sectors))
    add_strategy_filters(stocks, history, benchmark_prices, set(ticker_sectors))
    print('Strength model:', strength_model, flush=True)
    margin_stocks, margin_model = {}, {'model':'VC-P2','pool':'D500+heatmap','as_of_date':dates[-1],'ready':False}
    try:
        import math
        from vcp2_d500_pool import pool_for_day, read_pool, signal_year
        cfg=read_pool(); heat=set(ticker_sectors); universe=pool_for_day(dates[-1],heat,cfg)
        master=load_json(ROOT/'data/master.json',{}).get('stocks',{})
        for k in sorted(universe):
            raw=[r.get('stocks',{}).get(k,{}).get('price') for r in rows]
            prices=[float(v) if isinstance(v,(int,float)) and math.isfinite(v) and v>0 else None for v in raw]
            periods=detail.build_period_block(prices)
            sector_names=ticker_sectors.get(k) or ['D500補充科技股']
            margin_stocks[k]={'name':names.get(k) or master.get(k,{}).get('name') or rows[-1].get('stocks',{}).get(k,{}).get('name') or k,
                'sectors':sector_names,'primary_sector':sector_names[0],'returns':periods['5'],'returns_by_period':periods,
                'raw_close':prices[-1]}
        m=add_strength(margin_stocks,rows,benchmark_prices,universe)
        add_strategy_filters(margin_stocks,history,benchmark_prices,universe,lambda day:pool_for_day(day,heat,cfg))
        missing=[k for k,v in margin_stocks.items() if (v.get('strength') or {}).get('eligible') and not isinstance((v['strength'].get('vc_p2') or {}).get('eligible'),bool)]
        if missing:raise RuntimeError('D500 VC-P2 missing filters '+','.join(missing))
        if sum(v['raw_close'] is not None for v in margin_stocks.values())<.95*len(universe):raise RuntimeError('D500 close coverage insufficient')
        margin_model={**m,'model':'VC-P2','pool':'D500+heatmap','pool_year':signal_year(dates[-1]),'cap_as_of':cfg['years'][str(signal_year(dates[-1]))]['date'],'heatmap_count':len(heat),'extra_count':len(universe-heat),'ready':True}
        print('VC_P2_D500_RANKING',margin_model,flush=True)
    except Exception as exc:
        margin_stocks={};margin_model['error']=str(exc)
        print('VC_P2_D500_RANKING_UNAVAILABLE',str(exc),flush=True)
    windows = {str(days): dates[-days:] for days in (5, 10, 20)}
    return {
        'schema': 1,
        'strength_model': strength_model,
        'margin_strength_model': margin_model,
        'margin_stocks': margin_stocks,
        'price_mode': 'completed_close',
        'updated_at': now_tpe().isoformat(timespec='minutes'),
        'as_of_date': dates[-1],
        'base_dates_by_period': {str(days): dates[-days - 1] for days in (5, 10, 20)},
        'dates_by_period': windows,
        'date_labels_by_period': {key: [day[5:].replace('-', '/') for day in days]
                                  for key, days in windows.items()},
        'benchmark': {'name': '上市加權指數', 'source': 'TWSE FMTQIK',
                      'returns': benchmark_periods['5'], 'returns_by_period': benchmark_periods},
        'sectors': detail.build_sector_series(sectors, rows, shares),
        'stocks': stocks,
    }


def export_vcp2_top5(data):
    """Match the website's all-sector VC-P2 score ranking, official closes only."""
    import math

    model = data.get('margin_strength_model') or {}
    day = data.get('as_of_date')
    pool = data.get('margin_stocks')
    if (data.get('price_mode') != 'completed_close' or not day
            or model.get('ready') is not True or model.get('as_of_date') != day
            or not pool or len(pool) != model.get('universe')):
        print('VC-P2 ranking incomplete; keeping previous top five', flush=True)
        return

    def finite(value):
        return type(value) in (int, float) and math.isfinite(value)

    def complete(values, length):
        return isinstance(values, list) and len(values) == length and all(map(finite, values))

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
    top5 = [dict(rank=i, **row) for i, row in enumerate(ranked[:5], 1)]
    save_json(ROOT / 'data/vcp2_top5.json', {
        'as_of_date': day, 'updated_at': data['updated_at'], 'top5': top5,
    })
    print('VC-P2 top five:', day, [row['ticker'] for row in top5], flush=True)


def input_fingerprint(rows, benchmark):
    """A cache is reusable only with identical dated quote inputs, config and code."""
    import hashlib, json
    h = hashlib.sha256()
    def feed(value):
        h.update(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode())
    feed(rows)
    feed(benchmark)
    for rel in ('data/sectors.json','scripts/update_stock_trend.py','scripts/update_stock_detail.py','scripts/stock_trend_history.py','scripts/vcp2_d500_pool.py','data/vcp2_d500_pool.json'):
        path=ROOT/rel
        if path.exists(): h.update(path.read_bytes())
    sectors = load_json(ROOT / 'data/sectors.json', {}).get('sectors', [])
    for ticker in sorted(detail.all_tracked_tickers(sectors)):
        path = ROOT / 'data/daily_k' / (ticker+'.json')
        if path.exists():
            h.update(path.read_bytes())
    return h.hexdigest()


def main():
    expected, errors = None, []
    try:
        dates = completed_sessions(30)
        expected = dates[-1]
        rows = ensure_close_history(30, dates=dates)
        benchmark = shared_taiex(dates)
        try:
            from vcp2_d500_pool import refresh_if_needed
            refresh_if_needed(expected)
        except Exception as exc: print('D500_MEMBERSHIP_UNAVAILABLE',str(exc),flush=True)
        fingerprint = input_fingerprint(rows, benchmark)
        old = load_json(ROOT / 'data/stock_trend.json', {})
        if old.get('as_of_date') == expected and old.get('price_mode') == 'completed_close' and old.get('input_fingerprint') == fingerprint and old.get('margin_strength_model',{}).get('ready'):
            data = old
            print('STRENGTH_REUSED', expected, flush=True)
        else:
            data = build_trends(rows, benchmark_prices=benchmark)
            data['input_fingerprint'] = fingerprint
            save_json(ROOT / 'data/stock_trend.json', data)
        export_vcp2_top5(data)
        print('Trend only:', data['as_of_date'], len(data['stocks']), 'stocks', flush=True)
    except Exception as exc:
        errors.append(str(exc))
        print('Trend update failed:', exc, flush=True)
    actual = load_json(ROOT / 'data/stock_trend.json', {}).get('as_of_date')
    if expected and actual != expected:
        errors.append(f'Trend end date {actual}, expected {expected}')
    save_json(ROOT / 'data/stock_trend_status.json', {
        'checked_at': now_tpe().isoformat(timespec='minutes'),
        'price_mode': 'completed_close',
        'expected_as_of_date': expected, 'as_of_date': actual,
        'ok': not errors, 'errors': errors,
    })
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
