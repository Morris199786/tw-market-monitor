"""Weekly shape heuristics for validated, completed OHLCV candles, oldest first.

All indices are inclusive. These are screening thresholds, not book rules or
a forecast. Trend, liquidity, breakout volume and ranking are handled separately.
"""


def _high(bars, start, end):
    return max(range(start, end + 1), key=lambda i: bars[i]['high'])


def _low(bars, start, end):
    return min(range(start, end + 1), key=lambda i: bars[i]['low'])


def _advance(bars, start, gain):
    # At least 12 earlier weeks. A real high after an advance, not a bounce
    # within a decline or a single wick above the prior range.
    top = bars[start]['high']
    prev = bars[max(0, start - 26):start]
    return (top >= .98 * max(b['high'] for b in prev[-12:])
            and top >= (1 + gain) * min(b['low'] for b in prev[:-2])
            and max(b['close'] for b in prev[-3:] + [bars[start]]) >= .90 * top)


def _dry(bars, end):
    # Compare per-session activity so a holiday-shortened week isn't
    # automatically a dry week. Do not include the breakout in either window.
    weeks = bars[end - 9:end + 1]
    if any(b['volume'] <= 0 or b.get('sessions', 1) <= 0 for b in weeks):
        return False
    def daily(part):
        return sum(b['volume'] for b in part) / sum(b.get('sessions', 1) for b in part)
    return daily(weeks[-2:]) < .8 * daily(weeks[:-2])


def _shape(bars, kind, start, end, pivot_at, stop_at, description, legs=()):
    labels = {'flat': '週線平坦底部', 'cup': '週線杯狀帶柄', 'vcp': '週線 VCP'}
    return dict(kind=kind, label=labels[kind], start=start, end=end,
                pivot_at=pivot_at, stop_at=stop_at,
                pivot=bars[pivot_at]['high'], stop=bars[stop_at]['low'],
                dry=_dry(bars, end), description=description,
                segments=[dict(start=a, end=b) for a, b in legs])


def _flat(bars, start, end):
    # 4–7 weeks, 3–15% depth, two tests of the upper edge spaced 2+ weeks.
    pivot = _high(bars, start, end)
    bottom = _low(bars, start, end)
    high, low = bars[pivot]['high'], bars[bottom]['low']
    if not .85 * high <= low <= .97 * high or pivot == end:
        return
    touches = [i for i in range(start, end + 1) if bars[i]['high'] >= .98 * high]
    if (touches[0] != start or touches[-1] - start < 2
            or bars[end]['close'] < (high + low) / 2 or not _advance(bars, start, .20)):
        return
    return _shape(bars, 'flat', start, end, pivot, bottom,
                  f'橫向整理 {end-start+1} 週，深度 {1-low/high:.1%}，至少兩週測試上緣。')


def _cup(bars, start, end):
    # 6–45 weeks rim-to-rim, rounded lower half, then a 1–5 week handle.
    rim = bars[start]['high']
    trough = _low(bars, start + 1, end)
    floor = bars[trough]['low']
    if trough >= end - 1 or not .60 * rim <= floor <= .88 * rim:
        return
    pivot = _high(bars, trough + 1, end)
    width = pivot - start
    if not (6 <= width <= 45 and 1 <= end - pivot <= 5
            and .2 <= (trough - start) / width <= .8):
        return
    high = bars[pivot]['high']
    bottom = _low(bars, pivot + 1, end)
    low = bars[bottom]['low']
    if (high < floor + .8 * (rim - floor) or low < floor + (rim - floor) * 2/3
            or not .88 * high <= low <= .99 * high or bars[end]['close'] < .93 * high):
        return
    inside = sum(b['close'] <= (rim + floor) / 2 for b in bars[start:pivot])
    if inside < .30 * width or not _advance(bars, start, .25):
        return
    return _shape(bars, 'cup', start, end, pivot, bottom,
                  f'杯身 {width} 週，深度 {1-floor/rim:.1%}，柄部回檔 {1-low/high:.1%}。',
                  [(start, trough), (pivot, bottom)])


def _vcp(bars, start, end):
    # Separate peak, trough and recovery weeks. Each new leg retraces at
    # least half the preceding decline, then contracts at least 20%.
    legs, depths = [], []
    peak = start
    while peak <= end - 2:
        bottom = _low(bars, peak + 1, end)
        high, low = bars[peak]['high'], bars[bottom]['low']
        depth = (high - low) / high
        if depth < .02:
            break
        if (bottom == end or len(legs) >= 6
                or (not legs and not .10 <= depth <= .35)
                or (legs and depth > .80 * depths[-1])):
            return
        legs.append((peak, bottom))
        depths.append(depth)
        peak = _high(bars, bottom + 1, end)
        if bars[peak]['high'] < (high + low) / 2:
            return
        # Do not skip over another large pullback en route to this peak.
        running = 0
        for b in bars[bottom + 1:peak + 1]:
            if b['low'] < running * (1 - .60 * depth):
                return
            running = max(running, b['high'])
    if len(legs) < 2 or depths[-1] > min(.10, .60 * depths[0]):
        return
    pivot, bottom = legs[-1]
    if (bars[end]['close'] < .95 * bars[pivot]['high']
            or bars[end]['close'] <= bars[bottom]['close']
            or not _advance(bars, start, .20)):
        return
    sequence = ' → '.join(f'{d:.1%}' for d in depths)
    return _shape(bars, 'vcp', start, end, pivot, bottom,
                  f'{len(legs)} 次回檔逐步縮小，幅度 {sequence}。', legs)


def _at(bars, end):
    # Prefer a distinct cup with handle over the two legs it can resemble.
    # Left edge is the highest point in the base for cups and VCPs.
    tops = []
    highest = 0
    for i in range(end, max(11, end - 65), -1):
        if bars[i]['high'] >= highest:
            highest = bars[i]['high']
            tops.append(i)
    for fn, shortest, longest in ((_cup, 8, 51), (_vcp, 6, 65)):
        for start in reversed(tops):
            if shortest <= end - start + 1 <= longest:
                shape = fn(bars, start, end)
                if shape:
                    return shape
    for length in range(7, 3, -1):
        start = end - length + 1
        if start >= 12:
            shape = _flat(bars, start, end)
            if shape:
                return shape


def detect(bars):
    """Find a live setup, freezing its levels for up to three breakout weeks."""
    for age in (3, 2, 1, 0):
        end = len(bars) - age - 1
        if end < 15:
            continue
        shape = _at(bars, end)
        if not shape:
            continue
        if not age:
            return shape
        pivot = shape['pivot']
        if bars[end + 1]['close'] > pivot:
            # A failed close cannot be folded back into this same base.
            return shape if all(b['close'] >= pivot for b in bars[end + 2:]) else None
    return None
