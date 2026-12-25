"""Parse MOPS attention tables by dated header and adjacent EPS cells only."""
import re
from math import isfinite

LABEL = re.compile(
    r'(?:每股\s*(?:\(\s*虧損\s*\))?\s*(?:稅後)?\s*(?:基本)?\s*'
    r'(?:盈餘|損益|純益|淨利|虧損|淨損|損失)|(?<![A-Z])EPS(?![A-Z]))\s*'
    r'(?:(?:\(\s*(?:虧損|損失|新[臺台]幣元|元|(?:除權後)?追[溯朔]調整|重編後|調整後)\s*\)'
    r'|追[溯朔]調整|元)\s*)*[:：]?\s*', re.I)
MONTH = r'最近[一1]個?月|單月|本月|當月'
QUARTER = r'最近[一1]個?季|單季|本季'
YEAR = r'(?<!\d)(20\d\d|1\d\d)'
QDATE = YEAR + r'\s*(?:(?:年?\s*第?|/\s*第)\s*([1-4一二三四])\s*季|[年./-]?\s*Q([1-4])(?!\d))'
MDATE = YEAR + r'\s*(?:年\s*(\d{1,2})\s*月(?!\s*\d{1,2}\s*日)|[/.]\s*(\d{1,2})(?!\d|\s*[/\.]\d)|-(\d{1,2})(?![\d-]))'
RANGE = YEAR + r'\s*年\s*(\d{1,2})\s*月?\s*[~至-]\s*(?:' + YEAR + r'\s*年\s*)?(\d{1,2})\s*月'
NUM = r'(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+'
CELL = re.compile(r'(?:\(\s*(?:'+NUM+r')\s*%?\s*\)\s*%?|[+-]?(?:'+NUM+
                  r')\s*%?|不適用|不適合|無法計算|由?虧轉盈|由?盈轉虧|轉虧為盈|轉盈為虧|虧損[增減][加少]|N/?A|--*|—)', re.I)


def year(value):
    return int(value) + (1911 if len(value) == 3 else 0)


def in_range(h, match):
    """Range endpoints are not individual periods. Ignore dashed table rules."""
    return (re.match(r'\s*(?:[~至]|-(?!-))', h[match.end():])
            or re.search(r'(?:[~至]|(?<!-)-)\s*$', h[:match.start()]))


def date_columns(header):
    """Keep the order of current and comparative dates, excluding YTD and TTM."""
    h = re.split(r'營業收入|營收|營業淨額|稅前', header)[0]
    quarters, months = [], []
    for q in re.finditer(RANGE, h):
        first, last = int(q[2]), int(q[4])
        if (not q[3] or year(q[3]) == year(q[1])) and first in (1, 4, 7, 10) and last == first+2:
            quarters.append(f'{year(q[1])}-Q{last//3}')
    h = re.sub(RANGE, ' ', h)
    month_end = 0
    for m in re.finditer(MDATE, h):
        n = int(next(x for x in m.groups()[1:] if x))
        # A wrapped trailing-quarter header can end in 季至 immediately
        # before the first monthly column on the next line.
        if 1 <= n <= 12 and (not in_range(h, m) or re.search(r'季至\s*$', h[:m.start()])):
            months.append(f'{year(m[1])}-{n:02d}')
            month_end = m.end()
    if not months:
        # Wrapped IFRS header splits the year from "09月自結數".
        m = re.search(YEAR+r'年\s*增減%.{0,55}?\s(\d{1,2})月自結數', h)
        if m and 1 <= int(m[2]) <= 12:
            months.append(f'{year(m[1])}-{int(m[2]):02d}')
            month_end = m.end()
    if not quarters:
        wrapped = re.search(YEAR+r'年\s*增減%\s*\(\d{3,4}年第[一二三四1-4]季\s*第([一二三四1-4])季', h)
        if wrapped:
            h = wrapped[1]+'年第'+wrapped[2]+'季'
        elif month_end and re.search(QDATE,h[month_end:],re.I):
            # The left edge of a wrapped trailing-four-quarter range can
            # precede the month. Read the quarter column after the month.
            h = h[month_end:]
        for q in re.finditer(QDATE, h, re.I):
            if in_range(h, q):
                continue
            num = (q[2] or q[3]).translate(str.maketrans('一二三四','1234'))
            quarters.append(f'{year(q[1])}-Q{num}')
        if len(months) == 1 and '至' in header:
            # The end of a wrapped TTM range can follow the current quarter.
            quarters = quarters[:1]
    return months, quarters


def current_column(dates):
    """Only a single date or the same period one year apart is unambiguous."""
    if len(dates) == 1:
        return 0
    if len(dates) == 2:
        a, b = dates
        if a[4:] == b[4:] and abs(int(a[:4])-int(b[:4])) == 1:
            return dates.index(max(dates))
    return None


def periods(header):
    """Return only dates attributable to an individual month or quarter."""
    return tuple(ds[i] if (i := current_column(ds)) is not None else None
                 for ds in date_columns(header))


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


REVENUE = re.compile(r'(?:營業收入|營收)(?:淨額)?\s*(?:\([^()]{1,12}\)\s*)*[:：]?\s*')


def consistent(current, prior, rate):
    """The published change must match both amounts within rounding."""
    if None in (current, prior, rate) or prior == 0:
        return False
    implied = 100*(current-prior)/abs(prior)
    digits = max(len(f'{abs(v):.10f}'.rstrip('0').split('.')[1]) for v in (current, prior))
    unit = 0.5*10**-min(digits, 2)
    return abs(implied-rate) <= 1.0+100*unit*(1+abs(current/prior))/abs(prior)


def revenue_growth(header, change, prior=None):
    """Read the revenue change from the same column as the EPS change."""
    labels = list(REVENUE.finditer(header))
    if len(labels) != 1:
        return None
    row = cells(header[labels[0].end():])
    if len(row) <= change:
        return None
    rate = numeric(row[change])
    if prior is None:
        return rate if '%' in row[change] else None
    amounts = numeric(row[change-2]), numeric(row[prior])
    if '%' in row[change-2]+row[prior] or not consistent(*amounts, rate):
        return None
    return rate


def read_table(text):
    """Return explicitly identified fields. Unknown columns stay absent."""
    body = re.split(r'\s[4-9]\s*[.、]\s*(?:有無|完整財務|其他應)', ' '.join(text.split()))[0]
    body = re.split(r'財務業務資訊|財務資訊[:(]', body, maxsplit=1)[-1]
    # MOPS sometimes quotes the original table before its replacement.
    if re.search(r'更正前.*更正後', body):
        body = body.split('更正後', 1)[1]
    result = {}
    seen = set()

    def emit(kind, period, value, growth=None, prior=None, revenue=None):
        amount = numeric(value)
        if not period or '%' in value or amount is None:
            return
        if kind in seen:
            # Multiple competing rows are not safe to combine.
            for suffix in ('period','eps','eps_yoy','eps_yoy_text','eps_prior'):
                result[kind+'_'+suffix] = None
            if kind == 'monthly':
                result['monthly_revenue_yoy'] = None
            return
        seen.add(kind)
        result[kind+'_period'] = period
        result[kind+'_eps'] = -abs(amount) if loss_only else amount
        if growth and growth not in ('-', '--', '—'):
            rate = numeric(growth)
            result[kind+'_eps_yoy'] = rate
            result[kind+'_eps_yoy_text'] = growth if rate is None else f'{rate:+g}%'
            # Loss-only rows may omit the sign, so their comparison is unclear.
            base = numeric(prior) if prior and '%' not in prior and not loss_only else None
            if consistent(amount, base, rate) or (rate is None and base is not None and '轉' in growth
                                                  and (amount < 0) != (base < 0)):
                result[kind+'_eps_prior'] = base
        if kind == 'monthly' and revenue is not None:
            result['monthly_revenue_yoy'] = revenue

    start = 0
    for label in LABEL.finditer(body):
        loss_only = bool(re.search(r'(?:虧損|淨損|損失)\s*(?:\(|元|:|$)', label.group())
                         and '盈餘' not in label.group())
        header = body[start:label.start()]
        start = label.end()
        row = cells(body[start:])
        if not row:
            continue
        heading = re.search(MONTH+'|'+QUARTER, header)
        if not heading:
            continue
        header = header[heading.start():]
        # If a preceding section omitted its EPS line, it must not supply
        # the dates for the following section's numbers.
        header = re.split(r'\([一二三四五1-5]\)\s*(?=最近|單月|單季|累計)', header)[-1]
        months, quarters = date_columns(header)
        monthly = re.search(MONTH, header)
        quarterly = re.search(QUARTER, header)
        if monthly and quarterly and months and quarters:
            if monthly.start() > quarterly.start():
                continue
            mi, qi = current_column(months), current_column(quarters)
            if mi is None or qi is None:
                continue
            mp, qp = months[mi], quarters[qi]
            if len(months) == 2 or len(quarters) == 2:
                # Explicit current/prior date pairs need a cell for each.
                # Never shift a comparison EPS into the next period.
                if (len(months) == len(quarters) == 2 and len(row) in (6, 7)
                        and not any('%' in row[i] for i in (0, 1, 3, 4))):
                    emit('monthly', mp, row[mi], row[2], row[1-mi],
                         revenue_growth(header, 2, 1) if mi == 0 else None)
                    emit('quarter', qp, row[3+qi], row[5], row[4-qi])
                continue
            # Spaced minus: "- 0.78 -347%" vs "3.50 - 8.51" (missing YoY).
            if len(row) == 6 and row[0] == '-' and '%' in row[2] and '%' in row[4]:
                row[:2] = ['-'+row[1]]
            if len(row) == 6 and row[2] == '-' and '%' in row[4]:
                row[2:4] = ['-'+row[3]]
            if len(row) == 6 and row[4] == '-' and '%' not in row[5]:
                row[4:] = ['-'+row[5]]
            if len(row) in (4,5):
                if '%' in row[0] or '%' in row[2]:
                    continue
                emit('monthly', mp, row[0], row[1], revenue=revenue_growth(header, 1))
                emit('quarter', qp, row[2], row[3])
            elif len(row) in (6,7) and '%' in row[2] and '%' in row[5]:
                emit('monthly', mp, row[0], row[2], row[1], revenue_growth(header, 2, 1))
                emit('quarter', qp, row[3], row[5], row[4])
            elif len(row) == 3 and not any('%' in v for v in row) and re.search(r'四季|至',header):
                emit('monthly', mp, row[0])
                emit('quarter', qp, row[1])
            continue

        # In a stacked table each EPS line belongs to its own dated section.
        # Never reinterpret current / prior / change as month / quarter / TTM.
        section = re.split(MONTH+'|'+QUARTER, header)[-1]
        if re.search(r'累[計積]|年初至今|最近四季', section):
            continue
        if monthly and months and not quarters:
            kind, dates = 'monthly', months
        elif quarterly and quarters and not months:
            kind, dates = 'quarter', quarters
        else:
            continue
        index = current_column(dates)
        if len(dates) == 2 and dates[0] == dates[1] and '去年同期' in header:
            # Some filings repeat the current year under an explicit
            # prior-year label. The first column still names the period.
            index = 0
        if index is None:
            continue
        if len(row) == len(dates)+2 and row[0] == '-' and '%' in row[-1]:
            row[:2] = ['-'+row[1]]
        if len(row) == 4 and row[1] == '-' and '%' in row[3]:
            row[1:3] = ['-'+row[2]]
        if len(row) == 4 and '轉' in row[3]:
            row = row[:3]
        if len(row) < len(dates) or any('%' in v for v in row[:len(dates)]):
            continue
        period, value = dates[index], row[index]
        if len(row) == 3 and '%' not in row[1]:
            emit(kind, period, value, row[2], row[1-index],
                 revenue_growth(header, 2, 1) if index == 0 else None)
        elif len(row) in (2,3) and '%' in row[1]:
            emit(kind, period, value, row[1], revenue=revenue_growth(header, 1))
        elif len(row) in (1,2):
            emit(kind, period, value)
    return result
