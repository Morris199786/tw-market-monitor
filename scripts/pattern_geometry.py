"""Extra price-shape evidence. These are screening heuristics, not book rules.

All indices are absolute and inclusive.  No post-formation candle may turn an
unconfirmed setup into an already mature one.
"""
from math import isfinite


def _check(key, label, ok, detail, indices, field='close', critical=False):
    return dict(id='geo_' + key, label=label, passed=bool(ok), detail=detail,
                indices=list(dict.fromkeys(indices)), field=field,
                critical=bool(critical and not ok))


def _missing():
    return [_check('missing', '型態資料不足', False, '高低點或先後順序不完整，暫不確認。', [])]


def _vcp(bars, setup, start, end):
    segments = setup.get('segments') or []
    if not 2 <= len(segments) <= 6:
        return _missing()
    tops, lows, depths = [], [], []
    for leg in segments:
        a, b = leg['start'], leg['end']
        if not (start <= a < b <= end and (not lows or lows[-1] < a)):
            return _missing()
        peak, low = bars[a]['high'], bars[b]['low']
        if peak <= low:
            return _missing()
        tops.append(a)
        lows.append(b)
        depths.append((peak - low) / peak)
    troughs = [bars[i]['low'] for i in lows]
    pairs = list(zip(troughs, troughs[1:]))
    checks = [_check('lows', '低點墊高', all(y > x for x, y in pairs),
                     '各段低點 ' + ' → '.join(f'{v:g}' for v in troughs) + ' 元，後段須高於前段。',
                     lows, 'low', any(y < .98*x for x, y in pairs))]
    ratios = [b/a for a, b in zip(depths, depths[1:])]
    contracted = max(ratios) <= .80 + 1e-9 and depths[-1] <= min(.10, .60*depths[0]) + 1e-9
    checks.append(_check('depth', '回檔縮小', contracted,
                         ' → '.join(f'{d:.1%}' for d in depths) +
                         '。每段至多前段的 80%，末段不超過首段的 60% 且不超過 10%。',
                         lows, 'low', max(ratios) >= 1 or depths[-1] > .10))
    # Require evidence in closes, not just an intrabar high.
    recoveries, points = [], []
    for a, b, nxt in zip(tops, lows, tops[1:]):
        i = max(range(b+1, nxt+1), key=lambda k: bars[k]['close'])
        points.append(i)
        low = bars[b]['low']
        recoveries.append((bars[i]['close'] - low) / (bars[a]['high'] - low))
    worst = min(range(len(recoveries)),key=lambda j:recoveries[j])
    half = (bars[tops[worst]]['high']+troughs[worst])/2
    best = bars[points[worst]]['close']
    checks.append(_check('recovery', '段間反彈', min(recoveries) >= .50 - 1e-9,
                         '收盤收復前段跌幅 ' + '、'.join(f'{r:.1%}' for r in recoveries) +
                         f'，每段至少 50%。第 {worst+1} 段回檔後最高收 {best:g} 元，半程為 {half:g} 元。',
                         points, critical=min(recoveries) < 1/3))
    last = lows[-1]
    pivot, bottom = bars[tops[-1]]['high'], troughs[-1]
    required = (pivot + bottom) / 2
    if last == end:
        checks.append(_check('confirm', '末低待確認', False,
                             f'末低 {bottom:g} 元出現在最後一根，須有後續收盤回到 {required:g} 元以上且守住低點。',
                             [last], 'low'))
    else:
        # Check the final close, not the best close after the last trough.
        floor = min(range(last+1, end+1), key=lambda k: bars[k]['low'])
        intact = bars[floor]['low'] >= bottom
        close = bars[end]['close']
        checks.append(_check('confirm', '末低確認', intact and close >= required and close > bars[last]['close'],
                             f'末低後收 {close:g} 元，須高於低點當根收盤 {bars[last]["close"]:g} 元、'
                             f'回到半程 {required:g} 元以上且未跌破 {bottom:g} 元。',
                             [last, end] if intact else [last, floor], 'close' if intact else 'low', not intact))
        # A second large selloff after the supposed final contraction invalidates tightness.
        if end >= last+2:
            high_at, swing, worst = last+1, 0, end
            for i in range(last+2, end+1):
                drop = 1 - bars[i]['low'] / bars[high_at]['high']
                if drop > swing:
                    swing, worst = drop, i
                if bars[i]['high'] > bars[high_at]['high']:
                    high_at = i
            checks.append(_check('late', '反彈後再回檔', swing <= .8*depths[-1] + 1e-9,
                                 f'末低後再回檔 {swing:.1%}，以末段跌幅的 80%（{.8*depths[-1]:.1%}）為限。',
                                 [worst], 'low', swing > depths[-1]))
    return checks


def _cup(bars, start, pivot, end, early):
    if pivot <= start + 2 or pivot >= end:
        return _missing()
    rim = bars[start]['high']
    trough = min(range(start+1, pivot), key=lambda i: bars[i]['low'])
    floor = bars[trough]['low']
    width, depth = pivot-start, rim-floor
    if depth <= 0:
        return _missing()
    bottom = [i for i in range(start+1,pivot) if bars[i]['close'] <= floor+depth/3]
    rounded = len(bottom) >= max(2, .2*width)
    checks = [_check('bowl', '杯底停留', rounded,
                     f'杯身 {width} 根有 {len(bottom)} 根收在底部三分之一，須至少 2 根且占 20% 以上。',
                     bottom or [trough])]
    pause = min(range(pivot+1,end+1), key=lambda i: bars[i]['low'])
    price = bars[pause]['low']
    height = (price - floor)/depth
    if early:
        # A 3C has a lower pivot by design. Measure how much of the bounce it retains.
        bounce = bars[pivot]['high'] - floor
        if bounce <= 0:
            return _missing()
        retained = (price - floor)/bounce
        checks.append(_check('pause', '停頓守穩', retained >= .50,
                             f'停頓低點 {price:g} 元保留反彈幅度的 {retained:.1%}，至少須保留 50%。',
                             [pause], 'low', price <= floor))
    else:
        checks.append(_check('handle', '杯柄位置', height >= 2/3 - 1e-9,
                             f'柄低 {price:g} 元位於杯身高度 {height:.1%}，上三分之一門檻 {floor+depth*2/3:g} 元。',
                             [trough,pause], 'low', height < .50))
    return checks


def _flag(bars, start, pivot, end, weekly):
    if not start < pivot < end:
        return _missing()
    high, low = bars[pivot]['high'], bars[start]['low']
    gain = high/low - 1
    limit = 8 if weekly else 40
    unit = '週' if weekly else '日'
    retained = (bars[end]['close']-low)/(high-low) if high > low else 0
    return [
        _check('pole', '旗桿漲幅', pivot-start <= limit and gain >= 1,
               f'{pivot-start} {unit}上漲 {gain:.1%}，要求 {limit} {unit}內上漲至少 100%。',
               [pivot], 'high', gain < 1),
        _check('flag', '旗面守穩', retained >= .75,
               f'整理末收盤保留旗桿漲幅的 {retained:.1%}，至少須保留 75%。',
               [end], critical=retained < .50)
    ]


def _ipo(bars, pivot, end, weekly):
    if pivot >= end:
        return _missing()
    trough = min(range(pivot+1,end+1), key=lambda i: bars[i]['low'])
    low, high = bars[trough]['low'], bars[pivot]['high']
    if high <= low:
        return _missing()
    recovery = (bars[end]['close']-low)/(high-low)
    wait = 1 if weekly else 3
    return [_check('ipo', '初選底部回升', end-trough >= wait and recovery >= 2/3 - 1e-9,
                   f'低點後經過 {end-trough} 根，末根收盤收復 {recovery:.1%}。須有 {wait} 根後續 K 棒且收復至少三分之二。',
                   [trough, end])]


def shape_checks(bars, setup, weekly=False):
    """Return only additional shape-specific checks; general tests belong to the caller."""
    if not isinstance(setup, dict):
        return _missing()
    kind = setup.get('pattern') or setup.get('kind')
    if kind not in ('vcp', 'cup', 'cheat', 'power', 'ipo'):
        return []
    try:
        start, end = setup['start'], setup['end']
        if not 0 <= start < end < len(bars):
            return _missing()
        for row in bars[start:end+1]:
            if not all(isfinite(row[k]) and row[k] > 0 for k in ('low','close','high')):
                return _missing()
            if row['low'] > row['close'] or row['close'] > row['high'] or row.get('complete') is False:
                return _missing()
        if kind == 'vcp':
            return _vcp(bars, setup, start, end)
        pivot = setup['pivot_at']
        if not start <= pivot <= end:
            return _missing()
        if kind in ('cup', 'cheat'):
            return _cup(bars, start, pivot, end, kind=='cheat')
        if kind == 'power':
            return _flag(bars, start, pivot, end, weekly)
        return _ipo(bars, pivot, end, weekly)
    except (KeyError, IndexError, TypeError, ValueError, ZeroDivisionError, AttributeError):
        return _missing()
