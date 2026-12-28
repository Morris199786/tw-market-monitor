"""Explainable, point-in-time Minervini candidate detector (not a buy signal).
Book principles and engineering thresholds are exposed separately in output.
All calculations and annotations use the same validated OHLCV bars.
"""
import math
from statistics import mean
from pattern_quality import assess

VERSION = 'minervini-v5-quality'
# 頁碼為《超級績效：金融怪傑交易之道》中譯本印刷頁碼。
RULES = {
    'book': ['趨勢樣板八項（p.106）', 'VCP：2–6次收縮、每次約為前次一半、右側量縮（p.239–248）',
             '平坦底部：4–7週、深度約10–15%（p.241、271）', '杯狀帶柄：3–45週、深度15–40%、柄在杯的上端三分之一（p.282–288）',
             '3C：回升三分之一至一半後停頓，區間5–10%（p.286–290）',
             '強勢表現：8週內至少漲100%，再整理12日–6週、回檔不超過25%（p.297–298）',
             '初選底部：新上市股第一個底部，至少3週、深度25–35%內（p.302–304）'],
    'implementation': {
        'min_avg_turnover_20_twd': 10000000, 'max_zero_volume_sessions_20': 2,
        'left_edge_vs_prior_60_high_min': {'vcp_cup': .98, 'power': 1, 'flat': .9},
        'flat_sessions': [20, 35], 'flat_depth_pct': [3, 15], 'flat_min_resistance_touches': 2,
        'vcp_sessions': [15, 325], 'vcp_contractions': [2, 6], 'vcp_first_depth_pct': [10, 35],
        'vcp_next_depth_max_ratio': .8, 'vcp_last_depth_max_pct': 10, 'vcp_last_to_first_max_ratio': .6,
        'cup_sessions': [15, 225], 'cup_depth_pct': [12, 40], 'cup_prior_advance_min_pct': 25,
        'handle_sessions': [5, 25], 'handle_depth_max_pct': 12, 'cheat_depth_max_pct': 10,
        'power_advance_min_pct': 100, 'power_advance_max_sessions': 40, 'power_flag_sessions': [12, 30],
        'power_flag_depth_max_pct': 25, 'power_tight_max_pct': 10,
        'ipo_min_sessions': 60, 'ipo_max_sessions': 480, 'ipo_base_min_sessions': 15,
        'dry_last_contraction_vs_50_max': 1.0, 'dry_lowest_day_vs_50_max': .5,
        'breakout_volume_vs_prior_50_min': 1.5, 'near_pivot_max_pct': 5,
        'rs_proxy': '252日報酬在當日具足夠有效歷史的上市櫃個股中之百分位；非IBD原版評等',
    },
}
LABELS = {'vcp': 'VCP', 'cup': '杯狀帶柄', 'cheat': '3C（提早買點）', 'flat': '平坦底部',
          'power': '強勢表現', 'ipo': '初選底部'}


def clean_bars(rows, as_of):
    out = {}
    for row in rows:
        try:
            date = row['time']
            if date > as_of: continue
            vals = [float(row[k]) for k in ('open', 'high', 'low', 'close', 'volume')]
            o, h, l, c, v = vals
            if not all(math.isfinite(x) for x in vals) or min(o,h,l,c)<=0 or v<0: continue
            if l > min(o,c)+1e-4 or h < max(o,c)-1e-4: continue
            if date in out: raise ValueError('duplicate candle date: '+date)
            out[date] = dict(time=date, **dict(zip(('open','high','low','close','volume'),vals)))
        except (KeyError, TypeError, OverflowError): continue
    return [out[d] for d in sorted(out)]


def trend(bars, rs):
    if len(bars)<253: return []
    c=[b['close'] for b in bars]; ma50=mean(c[-50:]);ma150=mean(c[-150:]);ma200=mean(c[-200:])
    past200=mean(c[-221:-21]);low=min(b['low'] for b in bars[-252:]);high=max(b['high'] for b in bars[-252:])
    specs=[('price_long','股價高於150日、200日均線',c[-1]>ma150 and c[-1]>ma200,round(c[-1],3),round(max(ma150,ma200),3)),
           ('ma_order','150日均線高於200日均線',ma150>ma200,round(ma150,3),round(ma200,3)),
           ('ma_slope','200日均線高於21個交易日前',ma200>past200,round(ma200,3),round(past200,3)),
           ('ma50_order','50日均線高於150日、200日均線',ma50>max(ma150,ma200),round(ma50,3),round(max(ma150,ma200),3)),
           ('price50','股價高於50日均線',c[-1]>ma50,round(c[-1],3),round(ma50,3)),
           ('above_low','比52週低點高至少30%',c[-1]/low>=1.3,round((c[-1]/low-1)*100,2),30),
           ('near_high','距52週高點不超過25%',c[-1]/high>=.75,round((1-c[-1]/high)*100,2),25),
           ('rs','台股相對強度代理排名至少70',rs is not None and rs>=70,rs,70)]
    return [dict(key=k,label=l,passed=bool(p),value=v,reference=r) for k,l,p,v,r in specs]


def pivots(bars, start, end, reversal=.03):
    """Directional-change swings. A peak/trough is confirmed only by later bars
    already available at `end`; an unfinished last leg is never fabricated.
    """
    if end-start<3:return []
    mode='peak';ext=start;out=[]
    for i in range(start+1,end):
        if mode=='peak':
            if bars[i]['high']>bars[ext]['high']:ext=i
            # Require separate sessions: daily OHLC cannot reveal intraday order.
            elif i>ext and bars[i]['low']<=bars[ext]['high']*(1-reversal):
                out.append(('H',ext,bars[ext]['high']));mode='trough';ext=i
        else:
            if bars[i]['low']<bars[ext]['low']:ext=i
            elif i>ext and bars[i]['high']>=bars[ext]['low']*(1+reversal):
                out.append(('L',ext,bars[ext]['low']));mode='peak';ext=i
    return out


def hi(bars, a, b):
    """Index of the first highest high in [a, b)."""
    return max(range(a, b), key=lambda i: (bars[i]['high'], -i))


def lo(bars, a, b):
    return min(range(a, b), key=lambda i: (bars[i]['low'], i))


def drop(top, bottom):
    return (1 - bottom / top) * 100


def base_tops(bars, end, shortest, longest):
    """Every bar that no later bar has exceeded: the possible left edges of a base."""
    out, top = [], 0
    for i in range(end - 1, max(0, end - longest) - 1, -1):
        if bars[i]['high'] >= top:
            top = bars[i]['high']
            if end - i >= shortest:
                out.append(i)
    return out


def real_top(bars, i, tolerance=.98):
    """The left edge must be a genuine high, not a bounce halfway down a decline."""
    return bars[i]['high'] >= max(b['high'] for b in bars[max(0, i - 60):i + 1]) * tolerance


def contractions(bars, start, end):
    """Left to right: highest remaining high, then the lowest low after it, and again."""
    out, at = [], start
    while end - at >= 3 and len(out) < 9:
        top = hi(bars, at, end)
        if end - top < 3:
            break
        low = lo(bars, top + 1, end)
        depth = drop(bars[top]['high'], bars[low]['low'])
        if depth < 1.5:
            break
        out.append(dict(start=top, end=low, high=bars[top]['high'], low=bars[low]['low'], depth_pct=depth))
        at = low + 1
    return out


def hidden_swing(bars, seg):
    """A big decline between two counted contractions means the count is wrong."""
    for a, b in zip(seg, seg[1:]):
        peak = 0
        for bar in bars[a['end']:b['start'] + 1]:
            if peak and drop(peak, bar['low']) > a['depth_pct'] * .6:
                return True
            peak = max(peak, bar['high'])
    return False


def weeks(sessions):
    return round(sessions / 5, 1)


def num(x):
    return f'{x:,.2f}'.rstrip('0').rstrip('.')


def make(pattern, bars, start, end, pivot_at, stop, stop_label, last_from, steps, marks, segments=(), zones=()):
    floor = min(b['low'] for b in bars[start:end]); top = max(b['high'] for b in bars[start:end])
    return dict(pattern=pattern, label=LABELS[pattern], start=start, end=end - 1, pivot=bars[pivot_at]['high'],
                pivot_at=pivot_at, floor=floor, depth_pct=round(drop(top, floor), 2), segments=list(segments),
                zones=list(zones), stop=stop, stop_label=stop_label, last_from=last_from, steps=steps, marks=marks)


def find_flat(bars, end):
    for length in range(35, 19, -1):
        start = end - length
        if start < 1:
            continue
        top = hi(bars, start, end); high = bars[top]['high']
        low = min(b['low'] for b in bars[start:end]); depth = drop(high, low)
        if not 3 <= depth <= 15 or top > end - 6 or not real_top(bars, top, .9):
            continue
        # 上緣至少碰到兩次、相隔五日以上，才是橫向整理而不是剛漲完的尖頂。
        touch = [i for i in range(start, end) if bars[i]['high'] >= high * .97]
        if touch[-1] - touch[0] < 5:
            continue
        zone = dict(start=start, end=end - 1, high=high, low=low, label='平坦整理區')
        return make('flat', bars, start, end, top, low, '整理區低點', end - 10,
            [dict(title=f'橫向整理 {weeks(length)} 週', body=f'{length} 個交易日，高低點 {num(high)}／{num(low)}，深度 {depth:.1f}%', book='期間約4–7週，深度約10–15%以內', page='241、271', mark=1)],
            [dict(type='box', a=start, b=end - 1, high=high, low=low, text=f'平坦整理 {weeks(length)}週 深{depth:.0f}%', n=1)], zones=[zone])


def find_vcp(bars, end):
    best = None
    for start in base_tops(bars, end, 15, 325):
        if not real_top(bars, start):
            continue
        seg = contractions(bars, start, end)
        if not 2 <= len(seg) <= 6:
            continue
        d = [s['depth_pct'] for s in seg]
        if not 10 <= d[0] <= 35 or d[-1] > 10 or d[-1] > d[0] * .6:
            continue
        if any(y > x * .8 for x, y in zip(d, d[1:])):
            continue
        if hidden_swing(bars, seg) or bars[end - 1]['close'] < seg[-1]['high'] * .9:
            continue
        # 第一段急跌若佔滿整個底部，右側就沒有足夠時間換手。
        if end - seg[0]['end'] < (end - start) * .25:
            continue
        key = (len(seg), end - start)
        if best is None or key > best[0]:
            best = (key, start, seg)
    if not best:
        return None
    _, start, seg = best
    d = [s['depth_pct'] for s in seg]
    steps, marks = [], []
    for k, s in enumerate(seg, 1):
        ratio = '' if k == 1 else f'，是前一次的 {d[k-1]/d[k-2]*100:.0f}%'
        steps.append(dict(title=f'第{k}次收縮 −{s["depth_pct"]:.1f}%', body=f'{num(s["high"])} → {num(s["low"])}{ratio}',
            book='第一次修正以10–35%為佳' if k == 1 else '每次約為前一次的一半，可有誤差', page='253' if k == 1 else '240–241', mark=k))
        marks.append(dict(type='leg', a=s['start'], ap=s['high'], b=s['end'], bp=s['low'], text=f'收縮{k} −{s["depth_pct"]:.0f}%', n=k))
    steps.append(dict(title=f'技術面足跡 {weeks(end-start)}週 {d[0]:.0f}/{d[-1]:.0f} {len(seg)}T',
        body=f'底部 {end-start} 個交易日，共 {len(seg)} 次收縮，波動由左往右變小', book='通常2–4次，也可能5–6次；整理3–65週', page='241–242、253'))
    return make('vcp', bars, start, end, seg[-1]['start'], seg[-1]['low'], '最後一次收縮低點', seg[-1]['start'], steps, marks, segments=seg)


def prior_advance(bars, top):
    """Gain into the left rim from the lowest low of the previous 3–36 months."""
    if top < 60:
        return None
    a = lo(bars, max(0, top - 750), top)
    return a, (bars[top]['high'] / bars[a]['low'] - 1) * 100


def find_cup(bars, end):
    """Cup with handle, or the 3C pause lower in the same cup."""
    found = {}
    for start in base_tops(bars, end, 20, 250):
        if not real_top(bars, start):
            continue
        rim = bars[start]['high']; low_at = lo(bars, start + 1, end); low = bars[low_at]['low']
        depth = drop(rim, low); size = rim - low
        if not 12 <= depth <= 40 or end - low_at < 10:
            continue
        top = hi(bars, low_at + 1, end); rest = end - top
        if not 5 <= rest <= 25:
            continue
        cup = top - start
        if not 15 <= cup <= 225 or rest > cup:
            continue
        height = (bars[top]['high'] - low) / size
        pause_low = min(b['low'] for b in bars[top + 1:end]); pause = drop(bars[top]['high'], pause_low)
        # 排除V形：低點不能貼在兩端，且要在底部停留一段時間。
        if not .2 <= (low_at - start) / cup <= .85:
            continue
        inside = sum(b['close'] <= low + size * .5 for b in bars[start:top])
        if inside < cup * .3:
            continue
        adv = prior_advance(bars, start)
        if adv is None or adv[1] < 25:
            continue
        if height >= .8 and pause <= 12 and pause_low >= low + size * .5:
            kind = 'cup'
        elif 1 / 3 <= height < .8 and pause <= 10 and pause_low > low:
            kind = 'cheat'
        else:
            continue
        name = '柄部' if kind == 'cup' else '停頓區'
        steps = [dict(title=f'先前漲幅 +{adv[1]:.0f}%', body=f'{bars[adv[0]]["time"]} 低點 {num(bars[adv[0]]["low"])} 漲到左緣 {num(rim)}', book='形成前3–36個月至少漲25–100%', page='287'),
            dict(title=f'杯身 {weeks(cup)} 週，深 {depth:.1f}%', body=f'左緣 {num(rim)} → 杯底 {num(low)}（{bars[low_at]["time"]}）', book='3–45週（常見7–25週），深度約15–40%', page='287–288', mark=1)]
        if kind == 'cup':
            steps.append(dict(title=f'柄部 {rest} 日，回檔 {pause:.1f}%', body=f'柄高 {num(bars[top]["high"])}，位在杯身 {height*100:.0f}% 高度', book='柄部通常在杯狀的上端三分之一，波動緊密', page='286–287', mark=2))
        else:
            steps.append(dict(title=f'回升 {height*100:.0f}% 後停頓', body=f'從杯底回升到 {num(bars[top]["high"])}', book='先收復跌幅的三分之一至一半，再停頓', page='289', mark=2))
            steps.append(dict(title=f'停頓區 {rest} 日，區間 {pause:.1f}%', body=f'{num(bars[top]["high"])}–{num(pause_low)}', book='停頓區波動約5–10%，比等柄部更早進場', page='286–289', mark=2))
        marks = [dict(type='arc', a=start, ap=rim, m=low_at, mp=low, b=top, bp=bars[top]['high'], text=f'杯身 {weeks(cup)}週 −{depth:.0f}%', n=1),
            dict(type='box', a=top, b=end - 1, high=bars[top]['high'], low=pause_low, text=f'{name} −{pause:.0f}%', n=2)]
        s = make(kind, bars, start, end, top, pause_low, name + '低點', top, steps, marks)
        if kind not in found or cup > found[kind][0]:
            found[kind] = (cup, s)
    return [s for _, s in found.values()]


def find_power(bars, end):
    for top in base_tops(bars, end, 13, 31):
        flag = end - 1 - top
        if not 12 <= flag <= 30 or top < 50 or not real_top(bars, top, 1):
            continue
        a = lo(bars, max(0, top - 40), top); gain = (bars[top]['high'] / bars[a]['low'] - 1) * 100
        if gain < 100:
            continue
        low = min(b['low'] for b in bars[top + 1:end]); depth = drop(bars[top]['high'], low)
        if depth > 25:
            continue
        tight_high = max(b['high'] for b in bars[end - 10:end]); tight_low = min(b['low'] for b in bars[end - 10:end])
        tight = drop(tight_high, tight_low)
        seg = contractions(bars, top, end); d = [s['depth_pct'] for s in seg]
        vcp_like = len(d) >= 2 and d[-1] <= 10 and all(y <= x * .8 for x, y in zip(d, d[1:]))
        if depth > 10 and tight > 10 and not vcp_like:
            continue
        before = mean(b['volume'] for b in bars[max(0, a - 50):a]) if a >= 20 else 0
        push = mean(b['volume'] for b in bars[a:top + 1]) / before if before else None
        if push is None or push < 1.5:
            continue
        close_reason = f'整段回檔 {depth:.1f}%' if depth <= 10 else f'最後10日區間 {tight:.1f}%' if tight <= 10 else f'收縮 {"→".join(f"{x:.0f}%" for x in d)}'
        return make('power', bars, a, end, top, low, '旗形整理低點', end - 10,
            [dict(title=f'{top-a} 個交易日漲 {gain:.0f}%', body=f'{num(bars[a]["low"])} → {num(bars[top]["high"])}，均量為之前的 {push:.1f} 倍', book='帶量急漲，8週內至少100%', page='298', mark=1),
             dict(title=f'高檔整理 {flag} 日，回檔 {depth:.1f}%', body=f'高點 {num(bars[top]["high"])}，低點 {num(low)}', book='橫向整理3–6週（最短12日），回檔不超過20–25%', page='298', mark=2),
             dict(title='波動非常緊密', body=close_reason, book='不超過10%，或呈現VCP性質', page='298')],
            [dict(type='leg', a=a, ap=bars[a]['low'], b=top, bp=bars[top]['high'], text=f'{top-a}日 +{gain:.0f}%', n=1, up=True),
             dict(type='box', a=top, b=end - 1, high=bars[top]['high'], low=low, text=f'整理{flag}日 −{depth:.0f}%', n=2)])


def find_ipo(bars, end):
    if end < 60:
        return None
    top = hi(bars, 0, end); length = end - top
    if length < 15:
        return None
    low = min(b['low'] for b in bars[top + 1:end]); depth = drop(bars[top]['high'], low)
    limit = 25 if length < 25 else 35 if length < 240 else 50
    if depth < 5 or depth > limit or bars[end - 1]['close'] < bars[top]['high'] * .85:
        return None
    # 若之前已整理過15日以上又創高，現在就不是「第一個」底部。
    peak, at = bars[0]['high'], 0
    for i in range(1, top + 1):
        if bars[i]['high'] > peak:
            if i - at >= 15:
                return None
            peak, at = bars[i]['high'], i
    return make('ipo', bars, top, end, top, low, '初選底部低點', end - 10,
        [dict(title=f'資料首日 {bars[0]["time"]}，已交易 {end} 日', body='以K線資料的第一天推估掛牌日', book='先有幾個月的交易紀錄證明實力', page='302'),
         dict(title=f'第一個底部 {weeks(length)} 週，深 {depth:.1f}%', body=f'高點 {num(bars[top]["high"])}，低點 {num(low)}', book='至少3–5週，修正不超過25–35%；長達一年可到50%', page='304', mark=1)],
        [dict(type='box', a=top, b=end - 1, high=bars[top]['high'], low=low, text=f'第一個底部 {weeks(length)}週 −{depth:.0f}%', n=1)])


def setup_at(bars, end, new_listing=False):
    """End is exclusive. No breakout candles participate in base construction."""
    if new_listing:
        found = [find_ipo(bars, end)]
    else:
        found = [find_vcp(bars, end), find_flat(bars, end), find_power(bars, end), *find_cup(bars, end)]
    return [s for s in found if s]


def liquid_enough(bars):
    recent=bars[-20:]
    return len(recent)==20 and mean(b['close']*b['volume'] for b in recent)>=10_000_000 and sum(b['volume']==0 for b in recent)<=2


def unbroken_setup(bars, s, end):
    # A close above the pivot after it formed is already the breakout; never
    # bury that event inside the base and relabel a later surge as the first.
    return all(b['close'] <= s['pivot'] for b in bars[s['pivot_at'] + 1:end])


def dry_up(bars, s, end):
    """書 p.269：最後一次收縮的均量低於50日均量，並有一兩天極度萎縮。"""
    base = mean(b['volume'] for b in bars[max(0, end - 50):end])
    part = bars[min(s['last_from'] + 1, end - 5):end]
    if not base:
        return None, None
    return mean(b['volume'] for b in part) / base, min(b['volume'] for b in part) / base


def listing_checks(bars):
    """New listings have no 200-day history, so the trend template cannot apply."""
    c = [b['close'] for b in bars]; ma50 = mean(c[-50:]); high = max(b['high'] for b in bars)
    return [dict(key='price50', label='股價高於50日均線', passed=c[-1] > ma50, value=round(c[-1], 3), reference=round(ma50, 3)),
            dict(key='near_high', label='距上市以來高點不超過25%', passed=c[-1] / high >= .75, value=round((1 - c[-1] / high) * 100, 2), reference=25)]


def analyze(bars, rs, include_observations=False, new_listing=False):
    if not liquid_enough(bars):return []
    checks=listing_checks(bars) if new_listing else trend(bars,rs)
    if not checks or not all(c['passed'] for c in checks):return []
    candidates={};n=len(bars)
    # Observe frozen setups ending today or within five sessions. Their original
    # pivot stays fixed; a failed recent breakout remains inspectable.
    for age in range(6):
        end=n-age
        if end<(60 if new_listing else 253):continue
        for s in setup_at(bars,end,new_listing) if new_listing else setup_at(bars,end):
            if not unbroken_setup(bars,s,end):continue
            dry,lowest=dry_up(bars,s,end)
            is_dry=dry is not None and dry<1 and lowest<=.5
            # Volume contraction is an admission criterion, not just a badge.
            if not is_dry and not include_observations:continue
            after=bars[end:];breakout=None;confirmed=False;ratio=None
            for i,b in enumerate(after,end):
                volbase=mean(x['volume'] for x in bars[max(0,i-50):i])
                if b['close']>s['pivot'] and bars[i-1]['close']<=s['pivot']:
                    breakout=i;ratio=b['volume']/volbase if volbase else None;confirmed=bool(ratio and ratio>=1.5);break
            price=bars[-1]['close'];distance=(price/s['pivot']-1)*100
            if price<s['stop'] or (breakout is not None and price<s['pivot']):status='failed'
            elif breakout is not None:status='breakout' if confirmed else 'unconfirmed'
            elif abs(distance)<=5 and is_dry:status='near'
            else:status='forming'
            # Do not emit stale setups that never broke and were superseded.
            if age and breakout is None:continue
            if include_observations and status=='failed':continue
            quality=assess(bars,s,dry=is_dry)
            s['quality']=quality
            if quality['tier']!='ready':
                if not include_observations:continue
                if status=='near':status='forming'
            passed=sum(c['passed'] for c in checks)
            steps=[dict(title='新上市股，改看50日線與距高點' if new_listing else f'趨勢樣板 {passed}/8 通過',
                        body='上市未滿一年無法計算200日均線' if new_listing else '確認處於第二階段上升趨勢；明細在下方',
                        book='多數超級強勢股在上市後8–10年內發動' if new_listing else '八項要全部符合才列入候選',page='301' if new_listing else '106–107',passed=True)]
            steps+=[dict(passed=True,**x) for x in s['steps']]
            steps.append(dict(title='成交量萎縮' if is_dry else '成交量尚未明顯萎縮',body='量能資料不足' if dry is None else f'右側均量為50日均量的 {dry*100:.0f}%，最低一天 {lowest*100:.0f}%',
                              book='最後收縮的均量低於50日均量，且有一兩天極度萎縮',page='269',passed=is_dry,mark='量'))
            gap='正好在買點' if abs(distance)<.005 else f'目前{"高於" if distance>0 else "低於"}買點 {abs(distance):.1f}%'
            far=breakout is not None and distance>5
            steps.append(dict(title=f'買點 {num(s["pivot"])}',body=gap,book='書中稱樞紐點，是阻力最小的位置，等價格穿越後才行動',page='267–270',passed=True,mark='買'))
            if far:gap+='，已經漲離買點，此時進場屬於追價'
            steps[-1]['body']=gap
            if breakout is None:
                steps.append(dict(title='尚未突破',body='等收盤站上買點並放量',book='務必等待實際突破，不提早進場',page='270',passed=False,mark='突'))
            else:
                steps.append(dict(title=f'{bars[breakout]["time"]} 收盤突破',body=f'當日量為前50日均量的 {ratio:.1f} 倍' if ratio else '缺量能資料',book='要帶著大量向上穿越樞紐（買點）',page='246、270',passed=confirmed,mark='突'))
            s.update(extended=far,dry_start=min(s['last_from']+1,end-5),status=status,trend=checks,rs=rs,distance_pct=round(distance,2),dry_ratio=round(dry,3) if dry is not None else None,
                dry_lowest_ratio=round(lowest,3) if lowest is not None else None,
                volume_ratio=round(bars[-1]['volume']/mean(b['volume'] for b in bars[-51:-1]),3) if mean(b['volume'] for b in bars[-51:-1]) else None,
                breakout_date=bars[breakout]['time'] if breakout is not None else None,
                breakout_ratio=round(ratio,1) if ratio else None,
                breakout_volume_confirmed=confirmed,steps=steps,
                conditions=[dict(label='新上市股趨勢條件' if new_listing else '趨勢樣板（含台股RS代理）8/8',passed=True),
                    dict(label='型態輪廓符合',passed=True),
                    dict(label='型態品質通過',passed=quality['tier']=='ready'),
                    dict(label='近20日均成交金額≥1,000萬元',passed=True),
                    dict(label='右側量縮',passed=is_dry),
                    dict(label='帶量突破樞紐（≥50日均量1.5倍）',passed=confirmed),
                    dict(label='未跌破失效價',passed=price>=s['stop'])])
            # Prefer actual breakout/failed history to a newly fitted base today.
            priority={'breakout':6,'failed':5,'unconfirmed':4,'near':3,'forming':2}[status]
            prev=candidates.get(s['pattern'])
            if prev is None or priority>prev[0]:candidates[s['pattern']]=(priority,s)
    result=[s for _,s in candidates.values()]
    for s in result:
        s['qualified']=s['status']=='breakout' and all(c['passed'] for c in s['conditions'])
        s['pending_reasons']=[c['label'] for c in s['conditions'] if not c['passed']]
        s['bucket']='qualified' if s['qualified'] else 'observation'
    return result


def rs_ranks(histories):
    returns={t:b[-1]['close']/b[-253]['close']-1 for t,b in histories.items() if len(b)>=253}
    ordered=sorted(returns.values());n=len(ordered)
    # Midrank ties, no artificial ticker-order advantage.
    import bisect
    return {t:round(100*(bisect.bisect_left(ordered,v)+bisect.bisect_right(ordered,v))/(2*n),2) for t,v in returns.items()} if n else {}


def limit_companies(items, maximum=10):
    """Keep existing ranking and qualifying rules; never pad the result.
    Multiple detected patterns for a selected company do not consume extra slots.
    """
    selected = set()
    for item in items:
        if len(selected) < maximum:
            selected.add(item['ticker'])
    return [item for item in items if item['ticker'] in selected]


def separate_lists(items, maximum=10):
    qualified=limit_companies([s for s in items if s.get('qualified')],maximum)
    companies={s['ticker'] for s in items if s.get('qualified')}
    observed=[s for s in items if not s.get('qualified') and s['ticker'] not in companies and s.get('status')!='failed']
    return qualified,limit_companies(observed,maximum)
