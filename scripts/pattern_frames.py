"""Point-in-time weekly and monthly context plus an independent weekly watchlist."""
from datetime import date, timedelta
from statistics import mean

from minervini_patterns import liquid_enough
from self_report_calendar import next_session
from weekly_bases import detect
from pattern_quality import ORDER, assess


def calendar_after(as_of):
    try:
        return next_session(as_of), True
    except (ValueError, OSError, KeyError):
        # Without exchange holidays, err on the side of waiting for confirmation.
        day = date.fromisoformat(as_of) + timedelta(days=1)
        while day.weekday() >= 5:
            day += timedelta(days=1)
        return day.isoformat(), False


def aggregate(rows, period, following):
    """Aggregate sorted, validated daily candles. No rolling five-session weeks."""
    def group(t):
        return date.fromisoformat(t).isocalendar()[:2] if period == 'week' else t[:7]

    bars = []
    prev = None
    for row in rows:
        t = row['time']
        key = group(t)
        if prev != key:
            bars.append(dict(start=t, time=t, open=row['open'], high=row['high'], low=row['low'],
                             close=row['close'], volume=0, sessions=0, complete=True))
            prev = key
        b = bars[-1]
        b.update(time=t, high=max(b['high'], row['high']), low=min(b['low'], row['low']),
                 close=row['close'], volume=b['volume'] + row['volume'], sessions=b['sessions'] + 1)
    if not bars:
        return []
    bars[-1]['complete'] = group(following) != prev
    # First available period may be truncated at the left edge of stored history.
    first = date.fromisoformat(bars[0]['start'])
    if len(bars) > 1 and (first.weekday() != 0 if period == 'week' else first.day != 1):
        bars.pop(0)
    return bars


def trend(closed, n, lag):
    if len(closed) < n + lag:
        return None, None
    avg = mean(b['close'] for b in closed[-n:])
    prior = mean(b['close'] for b in closed[-n-lag:-lag])
    return round(avg, 3), (closed[-1]['close'] > avg and avg > prior)


def monthly_base(closed):
    # Broad monthly consolidation, never substitute it for a weekly/daily setup.
    for size in range(min(len(closed), 12), 5, -1):
        start = len(closed) - size
        top = max(range(start,len(closed)), key=lambda i: closed[i]['high'])
        bottom = min(range(start,len(closed)), key=lambda i: closed[i]['low'])
        high, low = closed[top]['high'], closed[bottom]['low']
        visits = [i for i in range(start,len(closed)) if closed[i]['high'] >= .97 * high]
        if .70 * high <= low <= .90 * high and visits[-1] - visits[0] >= 3:
            return dict(kind='range',label='月線整理區',start=start,end=len(closed)-1,segments=[],
                        pivot=high,stop=low,pivot_at=top,stop_at=bottom,
                        description=f'{size} 個月內至少兩次接近區間高點，區間深度 {(1-low/high)*100:.1f}%。')


def frame(rows, period, following):
    weekly = period == 'week'
    bars = aggregate(rows, period, following)
    complete = bars[-1]['complete']
    closed = bars if complete else bars[:-1]
    # Freeze comparisons at the start of the latest candle, including on its close.
    prior = bars[:-1]
    unit, span, ma, lag, window = ('週',8,30,4,10) if weekly else ('月',12,12,1,6)
    average, rising = trend(closed, ma, lag)
    base = detect(closed) if weekly else monthly_base(closed)
    if weekly and base:
        base['quality']=assess(closed,base,weekly=True)
    levels = []
    def level(key, label, short, field, indices, color, note):
        if not indices:
            return
        value = bars[indices[0]][field]
        dates = '、'.join(bars[i]['time'].replace('-', '/') for i in indices)
        reason = f'{dates} 截止的{unit} K。{note}'
        # Combine overlapping anchors without drawing unreadable duplicate price tags.
        for old in levels:
            if old['field'] == field and old['price'] == value:
                old['indices'] = sorted(set(old['indices'] + indices))
                old['reason'] += ' ' + reason
                return
        levels.append(dict(id=key, label=label, short=short, price=value, field=field,
                           indices=indices, color=color, reason=reason))
    if base:
        level('pivot', unit+'線'+('突破價' if weekly else '區間上緣'), '突破' if weekly else '上緣',
              'high',[base['pivot_at']],'#af3449',base['label']+'的高點。')
        level('stop', unit+'線'+('結構低點' if weekly else '區間下緣'), '低點' if weekly else '下緣',
              'low',[base['stop_at']],'#724198','收盤跌破後重新評估整理結構。')
    ceiling = None
    if len(prior) >= span:
        indices = range(len(prior)-span, len(prior))
        ceiling = max(prior[i]['high'] for i in indices)
        ceiling_ids = [i for i in indices if prior[i]['high'] == ceiling]
        level('ceiling', f'前 {span} {unit if weekly else "個月"}高點','前高','high',ceiling_ids,'#9c580e',
              f'前 {span} 根已收盤{unit} K 的最高價，排除最新一根。')
        if weekly:
            # A repeated lower shelf can be more local than the eight-week high.
            for i in sorted(indices, key=lambda i: -prior[i]['high']):
                visits = [j for j in indices if prior[j]['high'] == prior[i]['high']]
                if visits[-1] - visits[0] >= 2:
                    level('repeat','週線重複高點','多次','high',visits,'#48629c',
                          '前八週有相隔至少兩週的相同高點。')
                    break
    if prior:
        level('lastHigh', '上'+unit+'高點','上'+unit,'high',[len(prior)-1],'#2165a7','上一根已收盤 K 棒的最高價。')
        start = max(0,len(prior)-(4 if weekly else 3))
        floor = min(range(start,len(prior)), key=lambda i:prior[i]['low'])
        level('floor', f'前 {len(prior)-start} {unit if weekly else "個月"}低點','低點' if not base else '短低',
              'low',[floor],'#126d58','近期低點，能否形成支撐仍需觀察。')
    pivot = base['pivot'] if weekly and base else ceiling
    close = bars[-1]['close']
    # A completed breakout remains identifiable for the next few retest weeks.
    past = None
    if weekly and not base and len(closed) > span:
        for i in range(len(closed)-1,max(len(closed)-4,span-1),-1):
            p = max(b['high'] for b in closed[i-span:i])
            if closed[i]['close'] > p and all(b['close'] >= p for b in closed[i:]):
                past = p
                break
    if weekly and base and base['end'] < len(closed)-1:
        past = base['pivot']
    if past and past != pivot and len(levels) < 6:
        ids = [i for i,b in enumerate(closed) if b['high'] == past]
        level('held','近期週突破價','回測','high',ids[-1:],'#146854','近三週曾收過前八週高點，此後週收均未跌破。')
    ratio = None
    if complete and len(prior) >= window:
        baseline = mean(b['volume'] for b in prior[-window:])
        if baseline:
            ratio = round(bars[-1]['volume']/baseline, 3)
    return dict(bars=bars, levels=levels, base=base, ma=ma, average=average, rising=rising,
                lastClosed=closed[-1]['time'] if closed else None, complete=complete, pivot=pivot,
                ceiling=ceiling, crossed=bool(pivot and close>pivot and complete), held=past,
                volumeWindow=window, ratio=ratio)


def build(as_of, universe, histories, daily):
    following, verified = calendar_after(as_of)
    daily_ids = {s['ticker'] for s in daily}
    stocks, picks = {}, []
    reviewed = 0
    for ticker, bars in histories.items():
        if not bars or bars[-1]['time'] != as_of:
            continue
        listed = ticker in daily_ids
        if not listed and (len(bars) < 150 or not liquid_enough(bars)):
            continue
        week = frame(bars,'week',following)
        if week['rising'] is not None and liquid_enough(bars):
            reviewed += 1
        base = week['base']
        close = bars[-1]['close']
        # Only confirmed weekly structures. The unfinished candle can change
        # distance or disclose an urgent breakdown, never create a new base.
        if base and week['rising'] and close > base['stop'] and liquid_enough(bars):
            pivot = base['pivot']
            distance = (close/pivot-1)*100
            key = (ORDER[base['quality']['tier']], close*100 > pivot*105, not base['dry'], abs(distance), ticker)
            picks.append((key, ticker, week))
        if listed:
            stocks[ticker] = dict(week=week,month=frame(bars,'month',following))
    extra = []
    for _, ticker, week in sorted(picks)[:10]:
        if ticker in stocks:
            continue
        bars = histories[ticker]
        stocks[ticker] = dict(week=week,month=frame(bars,'month',following))
        base = week['base']
        extra.append(dict(ticker=ticker, name=universe[ticker]['name'], market=universe[ticker]['market'],
                          id=ticker+'-weekly', weeklyOnly=True, price=bars[-1]['close'], as_of=as_of,
                          chart_path=f'data/pattern_charts/{ticker}.json', pattern=base['kind'],
                          pivot=base['pivot'],stop=base['stop'],label=base['label'],quality=base['quality']))
    return dict(schema=1,as_of=as_of,calendarVerified=verified,following=following,reviewed=reviewed,
                matches=len(picks),weekly=[t for _,t,_ in sorted(picks)[:10]],extra=extra,stocks=stocks)
