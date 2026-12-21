"""Parse MOPS attention tables by dated header and adjacent EPS cells only."""
import re
from math import isfinite

LABEL = re.compile(
    r'(?:每股\s*(?:\(\s*虧損\s*\))?\s*(?:稅後)?\s*(?:基本)?\s*'
    r'(?:盈餘|損益|純益|淨利|虧損)|\bEPS\b)\s*'
    r'(?:(?:\(\s*(?:虧損|損失|新[臺台]幣元|元|(?:除權後)?追[溯朔]調整|重編後|調整後)\s*\)'
    r'|追[溯朔]調整|元)\s*)*[:：]?\s*', re.I)
MONTH = r'最近一個?月|單月|本月|當月'
QUARTER = r'最近一個?季|單季|本季'
YEAR = r'(?<!\d)(20\d\d|1\d\d)'
QDATE = YEAR + r'\s*(?:年?\s*第?\s*([1-4一二三四])\s*季|\.?\s*Q([1-4]))'
MDATE = YEAR + r'\s*(?:年\s*(\d{1,2})\s*月|[/.]\s*(\d{1,2})(?!\d|\s*[/\.]\d)|-(\d{1,2})(?![\d-]))'
RANGE = YEAR + r'\s*年\s*(\d{1,2})月?\s*[~至-]\s*(\d{1,2})月'
NUM = r'(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+'
CELL = re.compile(r'(?:\(\s*(?:'+NUM+r')\s*%?\s*\)\s*%?|[+-]?(?:'+NUM+
                  r')\s*%?|不適用|不適合|無法計算|由?虧轉盈|由?盈轉虧|轉虧為盈|轉盈為虧|虧損[增減][加少]|N/?A|--*|—)', re.I)


def year(value):
    return int(value) + (1911 if len(value) == 3 else 0)


def periods(header):
    """Exclude dates belonging to the trailing four-quarter comparison."""
    h = re.split(r'營業收入|營收|營業淨額|稅前', header)[0]
    m = re.search(MDATE, h)
    month = quarter = None
    if m:
        n = int(next(x for x in m.groups()[1:] if x))
        if 1 <= n <= 12:
            month = f'{year(m[1])}-{n:02d}'
    else:
        # Wrapped IFRS header splits the year from "09月自結數".
        m = re.search(YEAR+r'年\s*增減%.{0,55}?\s(\d{1,2})月自結數', h)
        if m and 1 <= int(m[2]) <= 12:
            month = f'{year(m[1])}-{int(m[2]):02d}'
    q = re.search(RANGE, h)
    if q and int(q[2]) in (1, 4, 7, 10) and int(q[3]) == int(q[2])+2:
        quarter = f'{year(q[1])}-Q{int(q[3])//3}'
    else:
        wrapped = re.search(YEAR+r'年\s*增減%\s*\(\d{3,4}年第[一二三四1-4]季\s*第([一二三四1-4])季', h)
        if wrapped:
            h = wrapped[1]+'年第'+wrapped[2]+'季'
        elif month and m and re.search(QDATE,h[m.end():],re.I):
            # The left edge of a wrapped trailing-four-quarter range can
            # precede the month. Read the quarter column after the month.
            h = h[m.end():]
        for q in re.finditer(QDATE, h, re.I):
            if re.match(r'\s*[~至-]', h[q.end():]) or re.search(r'[~至-]\s*$', h[:q.start()]):
                continue
            num = (q[2] or q[3]).translate(str.maketrans('一二三四','1234'))
            quarter = f'{year(q[1])}-Q{num}'
            break
    return month, quarter


def cells(tail):
    # A new section marker such as (2)單季 must never become a negative EPS.
    tail = re.split(r'\s*(?:\(\s*[1-9一二三四五]\s*\)\s*(?:最近|單|公司|其他)|'
                    r'[4-9]\s*[.、]\s*(?:有無|完整|其他)|[-=]{4,})', tail[:170])[0]
    out = []
    while len(out) < 9:
        tail = tail.lstrip(' \t\n/|｜')
        m = CELL.match(tail)
        if not m:
            break
        out.append(m.group().strip().replace(' ', ''))
        tail = tail[m.end():]
    return out


def numeric(raw):
    raw = raw.replace(',', '').replace('%', '')
    if raw.startswith('(') and raw.endswith(')'):
        raw = '-' + raw[1:-1]
    try:
        value = float(raw)
        return value if isfinite(value) else None
    except ValueError:
        return None


def read_table(text):
    """Return explicitly identified fields. Unknown columns stay absent."""
    body = re.split(r'\s[4-9]\s*[.、]\s*(?:有無|完整財務|其他應)', ' '.join(text.split()))[0]
    body = re.split(r'財務業務資訊|財務資訊[:(]', body, maxsplit=1)[-1]
    result = {}
    seen = set()

    def emit(kind, period, value, growth=None):
        if not period or '%' in value or numeric(value) is None:
            return
        if kind in seen:
            # Multiple competing rows are not safe to combine.
            for suffix in ('period','eps','eps_yoy','eps_yoy_text'):
                result[kind+'_'+suffix] = None
            return
        seen.add(kind)
        result[kind+'_period'] = period
        result[kind+'_eps'] = numeric(value)
        if growth and growth not in ('-', '--', '—'):
            rate = numeric(growth)
            result[kind+'_eps_yoy'] = rate
            result[kind+'_eps_yoy_text'] = growth if rate is None else f'{rate:+g}%'

    start = 0
    for label in LABEL.finditer(body):
        header = body[start:label.start()]
        start = label.end()
        row = cells(body[start:])
        if '虧損' in label.group() and '盈餘' not in label.group() and row and (numeric(row[0]) or 0) > 0:
            row[0] = '-'+row[0].lstrip('+')
        if not row:
            continue
        heading = re.search(MONTH+'|'+QUARTER, header)
        if not heading:
            continue
        header = header[heading.start():]
        mp, qp = periods(header)
        monthly = re.search(MONTH, header)
        quarterly = re.search(QUARTER, header)
        if monthly and quarterly and mp and qp:
            if monthly.start() > quarterly.start():
                continue
            # Spaced minus: "- 0.78 -347%" vs "3.50 - 8.51" (missing YoY).
            if len(row) == 6 and row[2] == '-' and '%' in row[4]:
                row[2:4] = ['-'+row[3]]
            if len(row) == 6 and row[4] == '-' and '%' not in row[5]:
                row[4:] = ['-'+row[5]]
            if len(row) in (4,5):
                if '%' in row[0] or '%' in row[2]:
                    continue
                emit('monthly', mp, row[0], row[1])
                emit('quarter', qp, row[2], row[3])
            elif len(row) in (6,7) and '%' in row[2] and '%' in row[5]:
                emit('monthly', mp, row[0], row[2])
                emit('quarter', qp, row[3], row[5])
            elif len(row) == 3 and not any('%' in v for v in row) and re.search(r'四季|至',header):
                emit('monthly', mp, row[0])
                emit('quarter', qp, row[1])
            continue

        # In a stacked table each EPS line belongs to its own dated section.
        # Never reinterpret current / prior / change as month / quarter / TTM.
        if monthly and mp and not qp:
            kind, period = 'monthly', mp
        elif quarterly and qp and not mp:
            kind, period = 'quarter', qp
        else:
            continue
        if len(row) >= 3 and row[0] == '-' and '%' in row[-1]:
            row[:2] = ['-'+row[1]]
        if len(row) == 4 and row[1] == '-' and '%' in row[3]:
            row[1:3] = ['-'+row[2]]
        if len(row) == 4 and '轉' in row[3]:
            row = row[:3]
        if len(row) == 3 and '%' not in row[1]:
            emit(kind, period, row[0], row[2])
        elif len(row) in (2,3) and '%' in row[1]:
            emit(kind, period, row[0], row[1])
        elif len(row) in (1,2):
            emit(kind, period, row[0])
    return result
