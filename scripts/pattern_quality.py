"""Conservative review layer. Thresholds are model choices, not win rates.

The original detector supplies geometry. Rate a frozen base only on bars that
were available up to its end. Keep weak observations for diagnosis.
"""
from statistics import mean
from pattern_geometry import shape_checks

VERSION = 'quality-v1'
LABELS = {'ready': '收斂通過', 'review': '待確認', 'weak': '結構偏弱'}
ORDER = {'ready': 0, 'review': 1, 'weak': 2}


def _daily_volume(rows):
    if not rows or any(b.get('sessions', 1) <= 0 for b in rows):
        return None
    return sum(b['volume'] for b in rows) / sum(b.get('sessions', 1) for b in rows)


def assess(bars, setup, *, weekly=False, dry=None):
    a, z = setup['start'], setup['end']
    if not 0 <= a <= z < len(bars):
        raise ValueError('Invalid setup range')
    # Weekly callers supply closed bars only. Ensure no label can look past z.
    bars = bars[:z+1]
    kind = setup.get('kind') or setup['pattern']
    unit = '週' if weekly else '日'
    count = z-a+1
    checks = []

    def check(key, label, ok, detail, ids, field='close', critical=False):
        checks.append(dict(id=key, label=label, passed=bool(ok), detail=detail,
                           indices=sorted(set(i for i in ids if a <= i <= z)), field=field,
                           critical=bool(critical and not ok)))

    def when(i):
        return bars[i]['time'][5:].replace('-', '/')

    def low(indices):
        return min(indices, key=lambda i:bars[i]['low'])

    # Equal-length adjacent windows, adjusted only for very short bases.
    n = min(3 if weekly else 5, count//2)
    if n < 2:
        check('short', '樣本不足', False, '至少需要四根完整 K 棒。', [z], critical=True)
        return dict(version=VERSION, tier='weak', label=LABELS['weak'], checks=checks,
                    reason='樣本不足', primary='short', start=a, end=z)
    left, right = list(range(z-2*n+1,z-n+1)), list(range(z-n+1,z+1))

    def swing(window):
        return mean((bars[i]['high']-bars[i]['low'])/bars[i]['high'] for i in window)

    old, new = swing(left), swing(right)
    check('spread','振幅收斂',new <= old,
          f'前 {n} {unit}平均振幅 {old:.1%}，末 {n} {unit}為 {new:.1%}，要求不再擴大。',
          [left[0],left[-1],right[0],z],'high',new > old*1.35 and new > .05)
    lo = min(right,key=lambda i:bars[i]['close'])
    hi = max(right,key=lambda i:bars[i]['close'])
    dispersion = bars[hi]['close']/bars[lo]['close']-1
    check('tight','收盤集中',dispersion <= .05+1e-10,
          f'最後 {n} {unit}收盤介於 {bars[lo]["close"]:g} 至 {bars[hi]["close"]:g} 元，價差 {dispersion:.1%}，上限 5%。',
          [lo,hi])

    floor1, floor2 = low(left), low(right)
    v1, v2 = bars[floor1]['low'],bars[floor2]['low']
    # VCP lows are the actual contraction pivots, not arbitrary window lows.
    if kind!='vcp':
        check('lows','低點守穩',v2 >= v1,
              f'{when(floor1)} 低點 {v1:g} 元，{when(floor2)} 低點 {v2:g} 元。比較相鄰兩段各 {n} {unit}的最低價。',
              [floor1,floor2],'low')

    if kind=='flat':
        pivot = setup['pivot']
        floor = min(b['low'] for b in bars[a:z+1])
        mid = (floor+pivot)/2
        # A rally in the final candle must not create its own second touch.
        margin, separation = (.98,2) if weekly else (.97,5)
        touches = [i for i in range(a,z) if bars[i]['high'] >= pivot*margin]
        tested = len(touches)>1 and touches[-1]-touches[0]>=separation
        check('tests','上緣反覆測試',tested,
              f'扣掉最後一根，至少兩次接近 {pivot:g} 元上緣 {1-margin:.0%} 內，須相隔 {separation} {unit}。'
              + ('已達間隔。' if tested else '間隔或次數不足。'),
              touches[:1]+touches[-1:]+[z],'high')
        prior = list(range(z-3,z))
        above = sum(bars[i]['close']>=mid for i in prior)
        rebound = above==0 and bars[z]['close']>=mid
        check('maturity','中線支撐',above>=2,
              f'區間 {floor:g} 至 {pivot:g} 元。最後一根之前的三根中，{above} 根收在中線 {mid:g} 元以上，至少需要兩根。',
              prior+[z],critical=rebound)
    else:
        checks.extend(shape_checks(bars,setup,weekly=weekly))

    # Restrict supply to the right side. Avoid treating the initial advance,
    # breakout or an unusually short holiday week as supply during a base.
    lookback = 10 if weekly else 20
    first = max(a,z-(5 if weekly else 19))
    if kind=='power':
        first=max(first,setup['pivot_at']+1)
    distribution, surprises = [], []
    for i in range(max(first,lookback),z+1):
        prior = _daily_volume(bars[i-lookback:i])
        current = _daily_volume([bars[i]])
        if not prior or current is None:
            continue
        ratio = current/prior
        move = bars[i]['close']/bars[i-1]['close']-1
        if ratio>=1.5 and move<=(-.03 if weekly else -.02)+1e-10:
            distribution.append((i,ratio,move))
        if ratio>=4:
            surprises.append((i,ratio))
    span = z-first+1
    check('supply','避開帶量下跌',not distribution,
          f'右側 {span} {unit}有 {len(distribution)} 根收跌至少 {3 if weekly else 2}% 且量達前 {lookback} {unit}日均量 1.5 倍。'
          + ('、'.join(f'{when(i)} 跌 {-m:.1%}，量 {r:.1f} 倍' for i,r,m in distribution[:3])),
          [i for i,_,_ in distribution] or [first,z],'volume',len(distribution)>=2)
    peak = max(surprises,key=lambda pair:pair[1],default=None)
    check('spike','量能正常',not surprises,
          (f'{when(peak[0])} 的日均量達前 {lookback} {unit}日均量 {peak[1]:.1f} 倍，超過 4 倍警戒值。'
           if peak else f'右側 {span} {unit}未出現日均量達過去 {lookback} {unit}均值 4 倍的情形。'),
          [i for i,_ in surprises] or [first,z],'volume',True)
    if weekly:
        dry = setup.get('dry',False)
        before, tail = _daily_volume(bars[max(0,z-9):z-1]),_daily_volume(bars[z-1:z+1])
        message = (f'末兩週日均量為前八週的 {tail/before:.1%}，須低於 80%。'
                   if before and tail is not None and z>=9 else '資料不足，無法確認量縮。')
        ids = [z-1,z]
    else:
        start = max(a,min(setup.get('last_from',z-5)+1,z-4))
        base = _daily_volume(bars[max(0,z-49):z+1])
        tail = _daily_volume(bars[start:z+1])
        message = (f'右側均量為 50 日均量的 {tail/base:.1%}，須低於均量且至少一天不超過均量的一半。'
                   if base and tail is not None else '資料不足，無法確認量縮。')
        ids = [start,z]
    check('dry','末段量縮',dry,message,ids,'volume')
    failures = [c for c in checks if not c['passed']]
    major = [c for c in failures if c['critical']]
    failed = {c['id'] for c in failures}
    tier = 'weak' if major or len(failures)>=4 else 'review' if failures else 'ready'
    # Lead with the most useful source of caution, not a synthetic score.
    rank = ['maturity','spike','geo_confirm','geo_recovery','geo_pause','geo_lows','lows','tight','supply','dry']
    primary = min(major or failures or checks, key=lambda c:rank.index(c['id']) if c['id'] in rank else len(rank))
    reason = {'geo_confirm':'末低待確認','geo_recovery':'段間反彈不足','geo_pause':'停頓回吐過多',
              'geo_lows':'收縮低點未墊高','geo_late':'末段再度擴大',
              'maturity':'反彈前未站穩中線','tests':'上緣測試不足','spike':'整理期異常放量',
              'supply':'出現大量下跌','dry':'末段未量縮','tight':'收盤分散','lows':'低點下移',
              'spread':'振幅擴大'}.get(primary['id'],primary['label']+'待確認')
    if 'maturity' in failed and 'tests' in failed and tier=='weak':
        reason = '反彈近前高，底部未穩'
    if not failures:
        reason = '結構與量縮通過'
    return dict(version=VERSION,tier=tier,label=LABELS[tier],reason=reason,primary=primary['id'],
                checks=checks,start=a,end=z)
