#!/usr/bin/env python3
"""Draw a landscape daily ledger using the original worksheet coordinates.

Input is the JSON table from report.mjs. Only the output raster is scaled.
Prices, per-position results and unrounded portfolio totals are independent.
"""
import io
import json
import sys
from decimal import Decimal, ROUND_HALF_UP
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont

BLACK, WHITE, GRID = '#000000', '#FFFFFF', '#D4D4D4'
RED, GREEN, GRAY, NAVY = '#C00000', '#548235', '#595959', '#002060'
PURPLE, MINT, LIME, PINK, LOSS = '#7030A0', '#C6E0B4', '#A9D08E', '#FFC7CE', '#9C0006'
LEFT = (8, 226, 354, 481, 598)
RIGHT = (632, 757, 834, 918, 989, 1090, 1165, 1262)
STOCK_Y = (147, 168, 190, 212, 234, 256, 278, 300, 322, 345, 366)
SCALE = 2
# Use sixths of a worksheet pixel so 10, 12 and 20 pt land exactly at
# 96 dpi. The output PNG remains 2x, independent of font measurement.
TYPE_SCALE = 6
TABLE_SIZE = 10 * 96 / 72


def decimal(value):
    n = Decimal(str(value))
    if not n.is_finite():
        raise ValueError('Invalid figure')
    return n


def fmt(value, digits=0, *, money=False, percent=False, grouping=True):
    if value is None:
        return '—'
    n = decimal(value).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    amount = f'{abs(n):,.{digits}f}' if grouping else f'{abs(n):.{digits}f}'
    return ('-' if n < 0 else '') + ('$' if money else '') + amount + ('%' if percent else '')


def pct(value, digits=2):
    return fmt(value, digits, percent=True)


def dollars(value):
    return fmt(value, money=True)


def date_label(value):
    return '/'.join(str(int(part)) for part in value.replace('-', '/').split('/'))


def tint(value, positive=BLACK, negative=RED):
    return negative if value is not None and value < 0 else positive


@lru_cache(maxsize=24)
def font(size, serif, bold):
    weight = 'Bold' if bold else 'Regular'
    if serif:
        # Index 3 is the Traditional Chinese face in fonts-noto-cjk.
        return ImageFont.truetype(
            f'/usr/share/fonts/opentype/noto/NotoSerifCJK-{weight}.ttc', size, index=3)
    return ImageFont.truetype(
        f'/usr/share/fonts/opentype/urw-base35/NimbusSans-{weight}.otf', size)


def headline(draw, text, face, center, baseline):
    """Centered tabular figures for the date and the large index."""
    x = center - face.getlength(text)/2
    for digit in text:
        if digit == '1':
            # The worksheet has a sloped flag and no foot. Keep the same
            # advance as the other digits, including in dates with many ones.
            path = [(.39, 0), (.25, 0), (.25, -.515), (.20, -.475), (.13, -.44),
                    (.075, -.42), (.075, -.545), (.155, -.58), (.22, -.625),
                    (.26, -.67), (.28, -.72), (.39, -.72)]
            draw.polygon([(round(x+u*face.size), round(baseline+v*face.size)) for u, v in path], fill=255)
        else:
            draw.text((x, baseline), digit, fill=255, font=face, anchor='ls', stroke_width=1)
        x += face.getlength(digit)


class Sheet:
    def __init__(self, extra):
        self.image = Image.new('RGB', (1280*SCALE, (727+extra)*SCALE), WHITE)
        self.draw = ImageDraw.Draw(self.image)
        self.extra = extra
        self.lines = set()
        # Unformatted worksheet cells remain visible around the colored blocks.
        for x in (*LEFT[1:], *RIGHT):
            self.draw.line((x*SCALE, 0, x*SCALE, self.image.height), GRID, SCALE)
        ys = {45, 69, 90, *STOCK_Y, 401, 428, 449, 477, 502, 522, 543, 565,
              585, 607, 628, 649, 670, 691, 712}
        if extra:
            ys.update(range(388, 366+extra+1, 22))
            ys.update(y+extra for y in (401, 428, 449, 477, 502, 712))
        for y in ys:
            self.draw.line((0, y*SCALE, self.image.width, y*SCALE), GRID, SCALE)

    def cell(self, x, y, right, bottom, text='', size=15, *, bg=WHITE, fg=BLACK,
             border=True, serif=False, bold=False, align='center', shift=0):
        """Paint a merged cell. Borders are drawn last so neighbors never erase them."""
        x, y, right, bottom = [round(v*SCALE) for v in (x, y, right, bottom)]
        if bg:
            self.draw.rectangle((x, y, right, bottom), fill=bg)
        if border:
            self.lines.add((x, y, right, y))
            self.lines.add((x, bottom, right, bottom))
            self.lines.add((x, y, x, bottom))
            self.lines.add((right, y, right, bottom))
        if not text:
            return
        parts = str(text).splitlines()
        # Fit using the print face, including currency signs and decimal points.
        # Rasterize only this cell at high precision, keeping the grid sharp.
        ratio = TYPE_SCALE // SCALE
        width, height = (right-x)*ratio, (bottom-y)*ratio
        px = round(size*TYPE_SCALE)
        space = width-6*TYPE_SCALE
        while px >= 5*TYPE_SCALE:
            face = font(px, serif, bold)
            measured = max(face.getlength(s) for s in parts)
            if measured <= space:
                break
            px = min(px-1, int(px*space/measured))
        else:
            raise ValueError('Cell text exceeds available width')
        mask = Image.new('L', (width, height))
        draw = ImageDraw.Draw(mask)
        anchor, pos = {'left': ('ls', 4*TYPE_SCALE), 'right': ('rs', width-4*TYPE_SCALE),
                       'center': ('ms', width//2)}[align]
        step = min(round(px*1.26), height//len(parts))
        base = (height-(len(parts)-1)*step)//2 + round(px*.35+shift*TYPE_SCALE)
        for i, part in enumerate(parts):
            if bold and not serif and align == 'center':
                headline(draw, part, face, pos, base+i*step)
            else:
                draw.text((pos, base+i*step), part, fill=255, font=face, anchor=anchor,
                          stroke_width=1 if size<30 else 2)
        self.image.paste(fg, (x, y, right, bottom),
                         mask.resize((right-x, bottom-y), Image.Resampling.BOX))

    def finish(self):
        for line in self.lines:
            self.draw.line(line, BLACK, width=3)
        return self.image


def summary(sheet, data):
    cell = sheet.cell
    a, b, c, d, e = LEFT
    held, closed, total = data['totals']
    price_rates = data['priceRates']

    def band(x, y, right, bottom, text, color, size=16, **options):
        cell(x, y, right, bottom, text, size, fg=WHITE, bg=color, serif=True, border=False, **options)

    cell(a, 0, b, 45, date_label(data['date']), 20*96/72, border=False, bold=True, shift=-1)
    band(a, 45, b, 69, '原始資本額', RED)
    cell(b, 45, c, 69, dollars(data['capital']), 16)
    band(c, 45, d, 69, '股東平均投入', RED)
    cell(d, 45, e, 69, dollars(data['avgCapital']), 16)

    band(a, 90, b, 147, '目前投資額', GREEN)
    cell(b, 90, c, 147, dollars(held[1]), 16)
    band(a, 147, b, 168, '目前投資淨值', GREEN)
    cell(b, 147, c, 168, dollars(data['investedNet']), 16)
    band(a, 255, b, 278, '已結算投資額', GRAY)
    cell(b, 255, c, 278, dollars(closed[1]), 16)
    band(a, 366, b, 401, '累計投資額', NAVY)
    cell(b, 366, c, 401, dollars(total[1]), 16)
    band(c, 366, d, 385, '累計資金使用率', NAVY, TABLE_SIZE)
    band(c, 385, d, 401, '（相對原始資本額）', NAVY, 11)
    cell(d, 366, e, 401, pct(data['turnover'], 1), 16)

    def details(row, prices, labels, boundaries, color):
        _, cost, diff, dividends, profit, rate = row
        payout_rate = 100*decimal(dividends)/decimal(cost) if cost else None
        for i, (label, amount, ratio) in enumerate(zip(labels, (diff, dividends, profit),
                                                       (prices, payout_rate, rate))):
            top, bottom = boundaries[i:i+2]
            band(a, top, b, bottom, label, color, align='center' if color == NAVY and i == 2 else 'right')
            if color == NAVY and i == 2:
                raw = fmt(abs(amount), 2, grouping=False)
                cell(b, top, c, bottom, f'({raw})' if amount < 0 else raw, 16, fg=tint(amount))
                cell(c, top, d, bottom, pct(ratio), 16, bg=NAVY, fg=WHITE)
            else:
                cell(b, top, c, bottom, dollars(amount), 16, fg=tint(amount))
                cell(c, top, d, bottom, pct(ratio), 16, fg=tint(ratio, GREEN))

    details(held, price_rates[0], ('目前  價差', '目前  配息', '目前投資損益'), (168, 190, 212, 234), GREEN)
    details(closed, price_rates[1], ('已結算  價差', '已結算  配息', 'B：已結算投資損益'), (278, 300, 323, 345), GRAY)
    details(total, price_rates[2], ('累計  價差', '累計  配息', '累計投資損益 / 損益率'), (401, 428, 449, 477), NAVY)
    band(a, 477, b, 502, f"投資期間（{date_label(data['first'])}-Now, Year）", NAVY, 14)
    cell(b, 477, c, 502, fmt(data['elapsed'], 2), 16)
    band(a, 522, b, 543, '現值資本額', RED)
    cell(b, 522, c, 543, dollars(data['equity']), 16)
    band(a, 543, b, 565, '剩餘現金', RED)
    cell(b, 543, c, 565, dollars(data['cash']), 16)
    band(c, 543, d, 565, '資金使用率', RED)
    cell(d, 543, e, 565, pct(data['allocation'], 1), 16)

    # An index of 100 represents the original capital. Its return is shown
    # separately alongside the matching index in the session table.
    index = data['history'][-1][3]
    down = index < 100
    band(a, 585, e, 607, 'AI印鈔機指數 （股東獲利$）', NAVY, 16)
    cell(a, 607, c, 712, fmt(index, 2), 48, bg=PINK if down else LIME,
         fg=LOSS if down else BLACK, bold=True, shift=-0.5)
    cell(c, 607, e, 712, dollars(data['perPerson']), 32, fg=tint(data['perPerson']), shift=-1.5)


def holdings(sheet, data):
    cell, extra = sheet.cell, sheet.extra
    positions = data['positions']
    cell(RIGHT[0], 69, RIGHT[-1], 90, '目前投資明細', 16, fg=WHITE, bg=GREEN,
         border=False, serif=True)
    headings = ('股名', '張數', '成本價', '收盤價', '目前損益', '損益率%\n(對應目前\n投資額)', '投資淨值占比%')
    for j, label in enumerate(headings):
        cell(RIGHT[j], 90, RIGHT[j+1], 147, label, TABLE_SIZE, bg=GREEN, fg=WHITE, serif=True)
    edges = [*STOCK_Y, *range(388, 366+extra+1, 22)]
    for i, row in enumerate(positions):
        code, name, lots, cost, close, pnl, rate, weight, exchange = row
        short_name = '' if name == code else ' '.join((name or '').split())[:12]
        close_digits = max(1, -decimal(close).normalize().as_tuple().exponent)
        values = (code+short_name, fmt(lots, 3), fmt(cost, 2), fmt(close, close_digits),
                  dollars(pnl), pct(rate), pct(weight, 1))
        for j, value in enumerate(values):
            otc = j == 3 and exchange == 'TPEx'
            fg = WHITE if otc else tint(pnl, BLACK, LOSS) if j in (4, 5) else BLACK
            cell(RIGHT[j], edges[i], RIGHT[j+1], edges[i+1], value, TABLE_SIZE, fg=fg,
                 bg=PURPLE if otc else WHITE, serif=j == 0)
    if not positions:
        cell(RIGHT[0], edges[0], RIGHT[-1], edges[1], '目前無持股', serif=True)
    top, bottom = 401+extra, 428+extra
    cell(918, top, 989, bottom, 'Sum', 16, border=False, bg=None)
    cell(989, top, 1090, bottom, dollars(data['totals'][0][4]), 16, bg=MINT)
    cell(1165, top, 1262, bottom, '100.0%' if positions else '0.0%', TABLE_SIZE, border=False, bg=None)


def comparison(sheet, data):
    cell, extra = sheet.cell, sheet.extra
    # Include the original benchmark once and at most eight later closes.
    pairs = list(zip(data['historyDates'], data['history'], strict=True))
    pairs = pairs[:1] + pairs[1:][-8:]
    top = 477+extra
    cell(632, top-28, 757, top, '收盤價', 16, align='left', serif=True, border=False, bg=None)
    for x, end, label in [(632, 757, 'Date'), (757, 918, '台股加權指數'),
                          (918, 1090, 'AI印鈔機指數'), (1090, 1262, data['etfTicker']+'（含累計配息）')]:
        cell(x, top, end, top+25, label, TABLE_SIZE, bg=NAVY, fg=WHITE, serif=label != 'Date')
    highs = {j: max(row[j] for _, row in pairs) for j in (1, 3, 5)}
    step = 210/9
    for i, (day, row) in enumerate(pairs):
        start = top+25+i*step
        cell(632, start, 757, start+step, date_label(day), TABLE_SIZE)
        for j in (1, 3, 5):
            high = row[j] == highs[j]
            values = (fmt(row[j], 2, grouping=False), pct(row[j+1], 1 if i == 0 or j == 1 else 2))
            for k, value in enumerate(values, start=j):
                cell(RIGHT[k], start, RIGHT[k+1], start+step, value, TABLE_SIZE,
                     fg=WHITE if high else BLACK, bg=GREEN if high else WHITE)


def render(data):
    count = len(data['positions'])
    if count > 30:
        raise ValueError('Too many holdings')
    sheet = Sheet(max(0, count-10)*22)
    summary(sheet, data)
    holdings(sheet, data)
    comparison(sheet, data)
    return sheet.finish()


def main():
    try:
        raw = sys.stdin.buffer.readline(1_048_577)
        if len(raw) > 1_048_576:
            return 1
        data = json.loads(raw.decode('utf-8'), parse_float=Decimal)
        buffer = io.BytesIO()
        image = render(data)
        image.save(buffer, format='PNG')
        if buffer.tell() >= 1_000_000:
            # Keep every row and pixel at full resolution under LINE's
            # preview limit, even for long names on a 30-position sheet.
            buffer = io.BytesIO()
            image.quantize(colors=256, dither=Image.Dither.NONE).save(buffer, format='PNG')
        sys.stdout.buffer.write(buffer.getvalue())
        return 0
    except Exception:
        # Never include private inputs or exception details in public CI logs.
        return 1


if __name__ == '__main__':
    sys.exit(main())
