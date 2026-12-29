#!/usr/bin/env python3
"""Render one UTF-8 JSON portfolio snapshot on stdin to PNG on stdout.

Requires Pillow and fonts-noto-cjk. Money is in TWD, quantities in lots and
percentages in percentage points. Input rows from oldest to newest:
  totals:    [label, invested, price_pnl, dividends, total_pnl, return_pct]
  positions: [ticker, name, lots, cost, close, pnl, return_pct, weight_pct]
  history:   [day, taiex, taiex_pct, group_index, group_pct, etf, etf_pct]
The reporting job validates market dates and controls distribution.
This renderer never reads credentials, requests prices, or sends a report.
"""
import io
import json
import sys
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont

INK, MUTED, WHITE = '#142C42', '#53697E', '#FFFFFF'
NAVY, PANEL, LINE = '#0B253B', '#F4F7F9', '#DDE7EC'
MINT, TEAL, SKY, SUB = '#E2F6F0', '#006B65', '#6DECD1', '#BDD1DF'
GAIN, LOSS = '#BA3341', '#00765E'
DASH = '—'


def number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        n = Decimal(str(value).strip().replace(',', '').replace('−', '-').rstrip('%'))
    except (ValueError, InvalidOperation):
        return None
    return n if n.is_finite() and abs(n) < 10**18 else None


def fmt(value, places=0, signed=False, percent=False):
    n = number(value)
    if n is None:
        return DASH
    if places is None:
        places = 0 if n == n.to_integral_value() else 2
    n = n.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    prefix = '−' if n < 0 else '+' if n > 0 and signed else ''
    return prefix + f'{abs(n):,.{places}f}' + ('%' if percent else '')


def pct(n, places=2):
    return fmt(n, places, True, True)


def pnl(n):
    return fmt(n, None, True)


def tint(n):
    v = number(n) or 0
    return GAIN if v > 0 else LOSS if v < 0 else MUTED


def clean(s):
    if s is None:
        return DASH
    return ' '.join(str(s)[:200].split()) or DASH


def padded(row, size):
    if not isinstance(row, list):
        row = []
    return (row + [None] * size)[:size]


@lru_cache(maxsize=100)
def font(size, bold):
    style = 'Bold' if bold else 'Regular'
    # Face 3 in the Debian/Ubuntu TTC packages is Traditional Chinese.
    return ImageFont.truetype(
        f'/usr/share/fonts/opentype/noto/NotoSansCJK-{style}.ttc',
        size, index=3, layout_engine=ImageFont.Layout.BASIC,
    )


def render(data):
    positions = [padded(row, 8) for row in data.get('positions') or []]
    if len(positions) > 30:
        raise ValueError('too many holdings')
    # Even when rendering an older table, preserve its first (benchmark) row.
    rows = data.get('history') or []
    history = [padded(row, 7) for row in rows[:1] + rows[1:][-8:]]
    latest = history[-1] if history else [None] * 7
    totals = [padded(row, 6) for row in padded(data.get('totals'), 3)]
    benchmark = clean(data.get('benchmark'))
    etf = clean(data.get('etfTicker') or data.get('etfLabel') or '比較 ETF')
    preview = data.get('preview') is True
    count = len(positions)
    subtotal_y = 1026 + max(1, count) * 72
    hist_y = subtotal_y + 174
    foot_y = hist_y + 118 + max(1, len(history)) * 51
    width = 1240
    im = Image.new('RGB', (width, foot_y + 148), WHITE)
    draw = ImageDraw.Draw(im)

    def box(x, y, w, h, fill, r=0):
        if w > 0:
            draw.rounded_rectangle((x, y, x+w-1, y+h-1), radius=r, fill=fill)

    def text(x, y, value, size=30, color=INK, bold=False, align='l',
             span=None, label=False):
        s = clean(value)
        # Keep figures intact. Truncate labels only, with the full ticker below.
        face = font(size, bold)
        if span is not None:
            minimum = min(size, 23 if label else 9)
            measured = face.getlength(s)
            if measured > span:
                size = max(minimum, int(size * span / measured))
                face = font(size, bold)
                while size > minimum and face.getlength(s) > span:
                    size -= 1
                    face = font(size, bold)
                if face.getlength(s) > span:
                    if not label:
                        s = DASH
                    else:
                        clipped = ''
                        for ch in s:
                            if face.getlength(clipped + ch + '…') > span:
                                break
                            clipped += ch
                        s = clipped + '…'
        draw.text((x, y + round(size * .365)), s, fill=color, font=face,
                  anchor=align+'s')

    def right(x, y, s, size=30, color=INK, bold=False, span=None):
        text(x, y, s, size, color, bold, 'r', span)

    def section(y, title, info):
        box(44, y-18, 8, 36, TEAL, 4)
        text(72, y, title, 38, INK, True)
        text(1190, y, info, 26, MUTED, False, 'r', 885, True)

    def heading(y, labels, xs):
        box(44, y-29, 1152, 58, '#E9EFF3', 7)
        for i, (label, x) in enumerate(zip(labels, xs)):
            text(x, y, label, 26, MUTED, True, 'r' if i else 'l')

    # Summary strip
    box(0, 0, width, 374, NAVY)
    box(48, 39, 55, 55, SKY, 15)
    draw.line([(58, 79), (69, 67), (78, 72), (92, 55)], NAVY, 5, joint='curve')
    draw.line([(81, 55), (92, 55), (92, 66)], NAVY, 4)
    text(122, 65, 'AI 印鈔機', 39, WHITE, True)
    text(332, 66, '收盤績效', 34, SUB)
    if preview:
        box(683, 40, 205, 51, '#1C4055', 25)
        text(785, 65, '報表預覽', 25, SKY, True, 'm')
    right(1190, 65, data.get('date'), 37, WHITE, True, 278)
    box(48, 120, 1144, 2, '#315065')
    for x, label in [(49, '印鈔機指數'), (478, '帳戶淨值'), (929, '每位股東損益')]:
        text(x, 165, label, 29, SUB)
    text(48, 229, fmt(latest[3], 2), 77, WHITE, True, span=222)
    right(422, 236, pct(latest[4]), 35, SKY, True, 141)
    text(475, 228, fmt(data.get('equity')), 63, WHITE, True, span=389)
    text(925, 228, pnl(data.get('perPerson')), 59, SKY, True, span=265)
    for x in (444, 889):
        box(x, 147, 2, 115, '#315065')
    box(0, 292, width, 82, '#12364B')
    cap, avg = number(data.get('capital')), number(data.get('avgCapital'))
    people = number(data.get('people'))
    if people is None and cap and avg and avg > 0:
        people = cap / avg
    for x, label, value, span in [
        (48, '原始本金', fmt(cap), 255),
        (463, '人均投入', fmt(avg), 218),
        (847, '股東人數', fmt(people)+' 人' if people else DASH, 201),
    ]:
        text(x, 333, label, 27, SUB)
        text(x+142, 333, value, 32, WHITE, True, span=span)

    # Investment totals
    summary = '新台幣元'
    if data.get('first'):
        summary += '   /   自 ' + clean(data['first']) + ' 起'
    if number(data.get('elapsed')) is not None:
        summary += '・' + fmt(data['elapsed'], 2) + ' 年'
    section(428, '投資損益', summary)
    xs = [60, 406, 624, 766, 1005, 1178]
    heading(495, ['部位', '投資額', '價差', '配息', '損益', '損益率'], xs)
    for j, (label, inv, diff, div, gain, rate) in enumerate(totals):
        y = 558 + 63*j
        if j == 2:
            box(44, y-31, 1152, 63, '#EDF5F6', 7)
        elif j == 1:
            box(52, y-32, 1136, 2, LINE)
        text(xs[0], y, label or ('目前持股', '已結算', '累計')[j],
             30, INK, True, span=136, label=True)
        right(xs[1], y, fmt(inv), 32, INK, j == 2, 194)
        right(xs[2], y, pnl(diff), 31, tint(diff), j == 2, 200)
        right(xs[3], y, fmt(div, None), 31, MUTED, j == 2, 120)
        right(xs[4], y, pnl(gain), 31, tint(gain), True, 220)
        right(xs[5], y, pct(rate), 31, tint(rate), True, 156)
    alloc = number(data.get('allocation'))
    for x, label, value, span in [
        (49, '持股淨值', fmt(data.get('investedNet')), 304),
        (378, '剩餘現金', fmt(data.get('cash')), 302),
        (700, '資金使用率', fmt(alloc, 1, False, True), 256),
        (980, '累計投入／本金', fmt(data.get('turnover'), 1, False, True), 210),
    ]:
        text(x, 763, label, 26, MUTED)
        text(x, 806, value, 38, INK, True, span=span)
    box(48, 848, 1144, 12, '#D5E1E7', 6)
    if alloc:
        box(48, 848, round(1144 * max(0, min(100, alloc)) / 100), 12, TEAL, 6)

    # Holdings
    wins = sum((number(row[5]) or 0) > 0 for row in positions)
    losses = sum((number(row[5]) or 0) < 0 for row in positions)
    section(927, '持股明細', f'{count} 檔   /   {wins} 檔獲利，{losses} 檔虧損')
    xs = [61, 359, 518, 666, 855, 1036, 1182]
    heading(992, ['股票', '張數', '成本價', '收盤價', '損益', '損益率', '占比'], xs)
    if not positions:
        text(620, 1061, '目前無持股', 27, MUTED, align='m')
    for i, (code, name, lots, cost, close, gain, rate, weight) in enumerate(positions):
        y = 1061 + 72*i
        if i % 2:
            box(44, y-36, 1152, 72, PANEL)
        text(61, y-15, name or '未提供名稱', 30, INK, True, span=176, label=True)
        text(61, y+18, code, 24, MUTED, span=176, label=True)
        right(359, y, fmt(lots, 3), 31, INK, False, 111)
        right(518, y, fmt(cost, 2), 31, INK, False, 143)
        right(666, y, fmt(close, 2), 31, INK, True, 133)
        right(855, y, pnl(gain), 31, tint(gain), True, 174)
        right(1036, y, pct(rate), 30, tint(rate), True, 166)
        right(1182, y, fmt(weight, 1, False, True), 29, MUTED, False, 131)
    box(44, subtotal_y, 1152, 66, MINT, 7)
    y = subtotal_y + 33
    gain, rate = totals[0][4:6]
    text(61, y, '持股合計', 30, TEAL, True)
    right(855, y, pnl(gain), 33, tint(gain), True, 266)
    right(1036, y, pct(rate), 32, tint(rate), True, 166)
    complete = all(number(r[7]) is not None for r in positions)
    right(1182, y, ('100%' if count else '0%') if complete else DASH, 29, TEAL, True)

    # Benchmark and most recent sessions
    section(hist_y-38, '同期表現', f'以 {benchmark} 為基準   /   {etf} 含累計配息')
    for x, w, label, bg, fg in [
        (44, 134, '日期', '#E9EFF3', MUTED),
        (178, 330, '台股加權指數', '#E8EEF8', '#1256A0'),
        (508, 347, 'AI 印鈔機指數', MINT, TEAL),
        (855, 341, etf, '#FCF1E2', '#81510D'),
    ]:
        box(x, hist_y, w, 72, bg)
        text(x+w//2, hist_y+36, label, 29, fg, True, 'm', w-20, True)
    if not history:
        text(620, hist_y+101, '尚無比較資料', 27, MUTED, align='m')
    for k, (day, taiex, chg, index, ret, price, er) in enumerate(history):
        y = hist_y + 101 + 51*k
        last = k == len(history)-1
        if k % 2:
            box(44, y-25, 1152, 51, PANEL)
        box(508, y-25, 347, 51, '#EFF9F6' if not k % 2 else '#E8F6F2')
        if last:
            box(44, y-25, 1152, 57, NAVY, 6)
        text(59, y, day, 27, WHITE if last else MUTED, True, span=108)
        for x, value, clr, span in [
            (365, fmt(taiex, 2), INK, 173),
            (495, pct(chg, 1), MUTED, 119),
            (660, fmt(index, 2), TEAL, 144),
            (834, pct(ret), TEAL, 162),
            (997, fmt(price, 2), INK, 132),
            (1177, pct(er), MUTED, 166),
        ]:
            fg = (SKY if clr == TEAL else WHITE) if last else clr
            right(x, y, value, 28, fg, last or clr == TEAL, span)

    box(0, foot_y, width, 148, '#EFF4F6')
    text(48, foot_y+33, '指數報酬按原始本金計算，累計損益率按累計投資額計算。', 26, INK, True)
    text(48, foot_y+74, '持股淨值按收盤價估算，實際賣出金額以券商成交紀錄為準。', 25, MUTED)
    text(48, foot_y+114, '若連續缺少收盤價，須暫緩發送，待行情補齊後再結算。', 25, MUTED)
    return im


def main():
    try:
        raw = sys.stdin.buffer.readline(1_048_577)
        if len(raw) > 1_048_576:
            return 1
        data = json.loads(raw.decode('utf-8'), parse_float=Decimal)
        if not isinstance(data, dict):
            return 1
        buffer = io.BytesIO()
        render(data).save(buffer, format='PNG')
        sys.stdout.buffer.write(buffer.getvalue())
        return 0
    except Exception:
        # Do not include request contents or exception details in a public log.
        return 1


if __name__ == '__main__':
    sys.exit(main())
