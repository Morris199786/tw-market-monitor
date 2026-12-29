"""Offline import of the four-sheet investment ledger. The source is read-only.

From personal/tools:
  python3 -B convert_invest.py ~/invest_YYYY-MM-DD.xlsx ~/private-ledger.json \
      --master ../../data/master.json

The output includes private financial data. Keep it outside the repository.
A master is optional. Unmatched names require a manual ticker or price.
Optionally pass --aliases ~/private-aliases.json for explicitly confirmed
local matches, e.g. {"自訂名稱":"00123X"}. Tickers must be strings.
The importer never executes formulas or follows external workbook links.
"""
import argparse
import datetime as dt
import json
import math
import os
from pathlib import Path
import posixpath
import re
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile


# Keep accepted symbols and full-width conversion in sync with ticker.mjs.
TICKER = re.compile(r'(?:[0-9]{4,6}|00[0-9]{3}[A-Z])')


def normalize(raw):
    return re.sub(r'[０-９Ａ-Ｚａ-ｚ]', lambda m: chr(ord(m[0]) - 0xFEE0), raw.strip())


def formula_text(cell, ref, shared):
    formula = cell.find('f')
    if formula is None:
        return ''
    if formula.get('t') != 'shared':
        return formula.text or ''
    index = formula.attrib['si']
    if formula.text:
        shared[index] = (ref, formula.text)
        return formula.text
    # Only expand the vertical reference/reference pattern in this template.
    # Other expressions are cross-referenced, never interpreted.
    anchor, expr = shared[index]
    col, row = re.fullmatch(r'([A-Z]+)(\d+)', ref).groups()
    if anchor.rstrip('0123456789') == col and re.fullmatch(r'\$?[A-Z]+\$?\d+/\$?[A-Z]+\$?\d+', expr):
        offset = int(row) - int(anchor[len(col):])
        return re.sub(r'([A-Z])(\d+)', lambda m: m[1] + str(int(m[2]) + offset), expr)
    return f'共用公式（參照 {anchor}）'


def sheets(source):
    with ZipFile(source) as book:
        if sum(item.file_size for item in book.infolist()) > 20_000_000:
            raise ValueError('試算表解壓後超過 20 MB')

        def xml(path):
            raw = book.read(path)
            if b'<!DOCTYPE' in raw:
                raise ValueError('不支援 XML DTD')
            root = ET.fromstring(raw)
            for element in root.iter():
                element.tag = element.tag.split('}')[-1]
            return root

        def string(element):
            return ''.join(e.text or '' for e in element.iter('t'))

        shared = ([string(item) for item in xml('xl/sharedStrings.xml')]
                  if 'xl/sharedStrings.xml' in book.namelist() else [])
        links = {i.attrib['Id']: i.attrib['Target'] for i in xml('xl/_rels/workbook.xml.rels')}
        result = {}
        workbook = xml('xl/workbook.xml')
        props = workbook.find('workbookPr')
        if props is not None and props.get('date1904') in ('1', 'true'):
            raise ValueError('請先將日期轉換為 1900 日期系統')
        for sheet in workbook.iter('sheet'):
            key = sheet.attrib['name']
            if key not in ('1', '2', 'Me', 'chart'):
                continue
            target = links[next(v for k, v in sheet.items() if k.endswith('}id'))]
            path = posixpath.normpath(posixpath.join('xl', target)).lstrip('/')
            if not path.startswith('xl/worksheets/'):
                raise ValueError('工作表位置不符')
            comments = {}
            folder, file = posixpath.split(path)
            relpath = f'{folder}/_rels/{file}.rels'
            if relpath in book.namelist():
                for link in xml(relpath):
                    if not link.get('Type', '').endswith('/comments') or link.get('TargetMode') == 'External':
                        continue
                    name = posixpath.normpath(posixpath.join(folder, link.attrib['Target'])).lstrip('/')
                    if name.startswith('xl/'):
                        comments.update({c.attrib['ref']: string(c) for c in xml(name).iter('comment')})
            values, formulas, anchors, cells = {}, {}, {}, []
            for cell in xml(path).iter('c'):
                ref, kind = cell.attrib['r'], cell.get('t')
                if kind == 'e':
                    raise ValueError(f'{key}!{ref} 有 Excel 錯誤')
                formula = formula_text(cell, ref, anchors)
                if formula:
                    formulas[ref] = formula
                value = cell.findtext('v')
                if kind == 'inlineStr':
                    value = string(cell)
                original = ''
                if value:
                    value = shared[int(value)] if kind == 's' else value
                    values[ref] = value.strip()
                    original = float(value) if kind in (None, 'n') else value
                if value or formula or ref in comments:
                    cells.append([ref, original, '=' + formula if formula else '', comments.pop(ref, '')])
            cells.extend([ref, '', '', text] for ref, text in comments.items())
            result[key] = values, formulas, cells
        return result


def number(raw):
    n = float(str(raw).replace(',', ''))
    if not math.isfinite(n):
        raise ValueError('數字非有限值')
    # Remove binary floating-point noise from cached Excel values.
    return round(n, 8)


def day(raw):
    if str(raw).isdigit():
        return (dt.date(1899, 12, 30) + dt.timedelta(days=int(raw))).isoformat()
    return dt.date.fromisoformat(raw).isoformat()


def check(values, ref, calculated, scale=1):
    if abs(number(values[ref]) * scale - calculated) > 0.005:
        raise ValueError(f'{ref} 與重算結果不一致，請在 Excel 重新計算、存檔並核對格式')


def symbols(stocks, aliases=None):
    # A quotation suffix "*" denotes a share with nonstandard par value.
    names = {}
    for code, item in stocks.items():
        name = item['name'].strip().rstrip('*')
        names.setdefault(name, set()).add(code)
    result = {name: next(iter(ids)) for name, ids in names.items() if len(ids) == 1}
    if aliases is not None:
        if not isinstance(aliases, dict):
            raise ValueError('代號對照表請提供 JSON 物件')
        for name, ticker in aliases.items():
            name = normalize(name).rstrip('*')
            if not name or not isinstance(ticker, str):
                raise ValueError('請提供有效名稱與字串型代號')
            code = normalize(ticker).upper()
            if not TICKER.fullmatch(code):
                raise ValueError('代號對照表的證券代號有誤')
            if name in result and result[name] != code:
                raise ValueError('手動指定的代號與已知代號不符，請先核對')
            result[name] = code
    return result


def groups_from(values, formulas, tickers):
    # Read only a whitelist of simple additive cell references. Grouping by
    # row reference preserves custom categories even when tickers repeat.
    buckets = {}
    for row in range(66, 73):
        expr = formulas[f'T{row}'].replace('$', '').replace(' ', '').upper()
        if not re.fullmatch(r'[DMV]\d+(?:\+[DMV]\d+)*', expr):
            raise ValueError(f'T{row} 分類公式格式不符')
        for ref in expr.split('+'):
            if ref in buckets:
                raise ValueError(f'{ref} 重複分類')
            buckets[ref] = values[f'S{row}']

    groups = []
    for cols, first, last, cash in [('ABCDE', 4, 23, 'D28'), ('JKLMN', 4, 23, 'M28'),
                                    ('STUVW', 4, 23, 'V28'), ('ABCDE', 37, 55, None),
                                    ('JKLMN', 38, 55, 'M58')]:
        label, mark, lots, market, cost = cols
        name = values.get(label + '36') if first > 30 else None
        group = dict(name=name or f'帳戶 {chr(65 + len(groups))}', positions=[],
                     cash=number(values[cash]) if cash else 0, realized=0)
        if cash is None:
            group['realized'] = sum(number(values.get(f'G{row}', 0)) for row in (57, 58, 59))
        for index in range(first, last + 1):
            row = str(index)
            if not values.get(label + row) and not values.get(lots + row):
                continue
            text = normalize(values[label + row])
            if TICKER.fullmatch(text.upper()):
                ticker = text = text.upper()
            elif re.fullmatch(r'[0-9]+[a-zA-Z]?', text):
                raise ValueError(f'{label}{row} 請確認證券代號與前導零')
            else:
                ticker = tickers.get(text.rstrip('*'), '')
            raw = number(values[lots + row]) * 1000
            shares = round(raw)
            price, basis = number(values[mark + row]), number(values[cost + row])
            if shares <= 0 or abs(raw - shares) > 1e-6 or price <= 0 or basis <= 0:
                raise ValueError(f'{label}{row} 的張數、收盤價或成本有誤')
            check(values, market + row, price * shares)
            position = dict(ticker=ticker, name=text, shares=shares,
                            cost=basis, mark=price, category=buckets[market + row])
            # The template uses different pools even on adjacent rows. Preserve
            # each actual formula's denominator rather than inferring it by broker.
            weight = {'D': 'H', 'M': 'Q', 'V': 'Z'}[market] + row
            if weight in formulas:
                expr = formulas[weight].replace('$', '').replace(' ', '').upper()
                key = market + row + '/'
                pools = {'D26': [0], 'M26': [1], 'V26': [2], 'D56': [3],
                         'M56': [4], '(D26+D56)': [0, 3]}
                if not expr.startswith(key) or expr[len(key):] not in pools:
                    raise ValueError(f'{weight} 占比公式格式不符')
                position['weightGroups'] = pools[expr[len(key):]]
            group['positions'].append(position)
        groups.append(group)
    return groups


def reserves_from(values):
    items = []
    for col in 'BCDEFGHIJKLM':
        if not any(values.get(col + str(row)) for row in (4, 5, 6, 7, 8, 10, 11)):
            continue

        def at(row):
            return number(values.get(col + str(row), 0))

        items.append(dict(name=values[col+'4'], twd=at(5)+at(10), usd=at(6)+at(11),
                          deposit=at(7), interest=at(8)))
    rate = number(values['A16'])
    check(values, 'C18', sum(i['twd'] + i['usd'] * rate for i in items))
    return dict(asOf=day(values['A2']), rate=rate, items=items)


def snapshot(sheet, tickers, when, trend, reserves, previous=None):
    values, formulas, _ = sheet
    groups = groups_from(values, formulas, tickers)
    market = [sum(p['shares'] * p['mark'] for p in g['positions']) for g in groups]
    for key, refs in [('D30', (0, 3)), ('M30', (1,)), ('V30', (2,)), ('M60', (4,))]:
        if key in values:
            check(values, key, sum(market[i] + groups[i]['cash'] for i in refs))
    history = []
    for i in range(64, 70):
        year = values[f'A{i-i%2}']
        period = '上半年' if i % 2 == 0 else '下半年'
        amounts = [round(number(values.get(col+str(i), 0))*10000, 2) for col in 'DGJMP']
        history.append(dict(period=f'{year} {period}', amounts=amounts))
    positions = [p for g in groups for p in g['positions']]
    equity = sum(p['shares']*p['mark'] for p in positions)
    cash = sum(g['cash'] for g in groups)
    pnl = sum(p['shares']*(p['mark']-p['cost']) for p in positions)
    cumulative = pnl + sum(g['realized'] for g in groups) + sum(sum(h['amounts']) for h in history)
    for ref, amount in [('T75', equity), ('X75', pnl), ('X76', cash), ('X77', cash + equity)]:
        check(values, ref, amount)
    check(values, 'M74', cumulative, 10000)
    if previous is not None:
        check(values, 'M76', cumulative - previous, 10000)
    return dict(asOf=when, groups=groups, history=history, previousPnl=previous or 0,
                trend=trend, reserves=reserves)


def convert(source, stocks=None, as_of=None, aliases=None):
    book = sheets(source)
    chart = book['chart'][0]
    rows = sorted(int(k[1:]) for k in chart if re.fullmatch(r'B[0-9]+', k) and int(k[1:]) >= 3)
    trend = [dict(date=day(chart[f'B{i}']), value=round(number(chart[f'C{i}'])*10000, 2))
             for i in rows]
    dates = [p['date'] for p in trend]
    if len(dates) < 2 or dates != sorted(set(dates)) or (as_of and dates[-1] > day(as_of)):
        raise ValueError('請核對匯入基準日與歷史日期')
    when = day(as_of) if as_of else dates[-1]
    tickers = symbols(stocks or {}, aliases)
    reserves = reserves_from(book['Me'][0])
    previous = round(number(book['2'][0]['M74'])*10000, 2)
    output = snapshot(book['1'], tickers, when, trend, reserves, previous)
    output['previousBook'] = snapshot(book['2'], tickers, dates[-2], trend[:-1], reserves)
    # Keep the original shorthand in the book. Only enrich from a verified
    # symbol; no fuzzy name or price-only matching of private holdings.
    for statement in (output, output['previousBook']):
        for group in statement['groups']:
            for pos in group['positions']:
                item = (stocks or {}).get(pos['ticker'], {})
                name = item.get('name', '').strip()
                if name and name != pos['name']:
                    pos['officialName'] = name
                if item.get('market') in ('twse', 'tpex', 'esb'):
                    pos['market'] = item['market']
    output['sourceSheets'] = [dict(name=name, cells=book[name][2]) for name in ('1', '2', 'Me', 'chart')]
    return output


def write_private(path, ledger):
    tool = Path(__file__).resolve()
    project = tool.parent.parent.parent if tool.parent.parent.name == 'personal' else None
    if project in Path(path).resolve().parents or tool == Path(path).resolve():
        raise ValueError('請將私人帳本儲存在專案目錄外')
    data = json.dumps(ledger, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w', encoding='utf8') as f:
        f.write(data)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description='離線轉換投資帳本，輸出含個人財務資料，切勿公開。')
    cli.add_argument('source', type=Path)
    cli.add_argument('output', type=Path)
    cli.add_argument('--as-of', help='YYYY-MM-DD，預設為 chart 最後一日')
    cli.add_argument('--master', type=Path, help='data/master.json，僅依唯一的完整名稱配對代號')
    cli.add_argument('--aliases', type=Path, help='已人工確認的名稱與證券代號對照表，請保留前導零')
    args = cli.parse_args()
    try:
        stocks = json.loads(args.master.read_text(encoding='utf8'))['stocks'] if args.master else {}
        aliases = json.loads(args.aliases.read_text(encoding='utf8')) if args.aliases else None
        ledger = convert(args.source, stocks, args.as_of, aliases)
        write_private(args.output, ledger)
        missing = sum(not p['ticker'] for g in ledger['groups'] for p in g['positions'])
        print(f'轉換完成。{missing} 筆持股需人工確認代號。輸出含私人資料，請勿公開。')
    except (BadZipFile, ET.ParseError, ValueError, KeyError, OSError, IndexError, StopIteration, OverflowError) as exc:
        cli.error(f'無法匯入，請核對工作表、檔案與公式快取。{exc}')
