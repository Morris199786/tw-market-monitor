"""Build the 台股盤中漲停說明 PDF from assets/reports/tw-limit-up/<date>.json.

Intraday snapshot before 13:00: stocks locked at limit-up at that moment.
Same phone-sized style as the US news PDF. Taiwan colours: red is up, green is down.
The JSON schema is described in assets/reports/README.md.
"""
import re

from us_news_pdf import CSS as BASE_CSS, esc

MARKETS = ('上市', '上櫃')
URL_RE = re.compile(r'^https://[^\s<>"]+$')


def validate(meta, date):
    """Check the full JSON (with stocks). Raises AssertionError with a readable reason."""
    assert meta.get('date') == date, 'date in JSON must match the file name'
    for k in ('listed', 'otc'):
        assert isinstance(meta.get(k), int) and meta[k] >= 0, f'{k} must be a whole number'
    groups = meta.get('groups')
    assert isinstance(groups, list) and 0 < len(groups) <= 15, 'groups must be a list of 1 to 15'
    markets = {'上市': 0, '上櫃': 0}
    for g in groups:
        name = g.get('name')
        assert isinstance(name, str) and 0 < len(name) <= 30, f'group name must be 1 to 30 characters: {name!r}'
        stocks = g.get('stocks')
        assert isinstance(stocks, list) and stocks, f'{name}: stocks must be a non-empty list'
        assert g.get('count') == len(stocks), f'{name}: count {g.get("count")} but {len(stocks)} stocks'
        assert isinstance(g.get('reason', ''), str) and len(g.get('reason', '')) <= 400, f'{name}: reason must be text up to 400 characters'
        leaders = g.get('leaders', [])
        assert isinstance(leaders, list) and len(leaders) <= 5 and all(isinstance(x, str) for x in leaders), f'{name}: leaders must be up to 5 names'
        for s in stocks:
            who = f'{name} / {s.get("code")}'
            assert isinstance(s.get('code'), str) and re.fullmatch(r'[0-9A-Z]{4,6}', s['code']), f'{who}: code must be 4 to 6 digits or letters'
            assert isinstance(s.get('name'), str) and 0 < len(s['name']) <= 12, f'{who}: name must be 1 to 12 characters'
            assert s.get('market') in MARKETS, f'{who}: market must be 上市 or 上櫃'
            markets[s['market']] += 1
            for k in ('close', 'change_pct'):
                assert isinstance(s.get(k), (int, float)) and not isinstance(s.get(k), bool), f'{who}: {k} must be a number'
            assert isinstance(s.get('streak', '—'), str) and len(s.get('streak', '—')) <= 12, f'{who}: streak must be text up to 12 characters'
            assert isinstance(s.get('reason'), str) and 0 < len(s['reason']) <= 300, f'{who}: reason must be 1 to 300 characters'
            sources = s.get('sources', [])
            assert isinstance(sources, list) and len(sources) <= 4, f'{who}: at most 4 sources'
            for src in sources:
                assert isinstance(src.get('title'), str) and 0 < len(src['title']) <= 60, f'{who}: source title must be 1 to 60 characters'
                assert isinstance(src.get('url'), str) and URL_RE.match(src['url']), f'{who}: source url must start with https://'
    assert markets == {'上市': meta['listed'], '上櫃': meta['otc']}, \
        f'stocks per market {markets} do not match listed {meta["listed"]} / otc {meta["otc"]}'
    hl = meta.get('highlights', [])
    assert isinstance(hl, list) and len(hl) <= 6 and all(isinstance(h, str) and 0 < len(h) <= 120 for h in hl), \
        'highlights must be at most 6 lines of up to 120 characters'
    index = meta.get('index')
    if index is not None:
        assert isinstance(index.get('name'), str) and all(isinstance(index.get(k), (int, float)) for k in ('close', 'change', 'change_pct')), \
            'index needs name, close, change and change_pct'
    notes = meta.get('notes', [])
    assert isinstance(notes, list) and len(notes) <= 8 and all(isinstance(n, str) and len(n) <= 400 for n in notes), 'notes must be up to 8 lines of up to 400 characters'


def has_stocks(meta):
    return any(g.get('stocks') for g in meta.get('groups', []))


def num(value, digits=2):
    return f'{value:,.{digits}f}'


TW_CSS = """
.hero .index { margin-top: 3.2mm; display: inline-block; background: rgba(255,255,255,0.08); border-radius: 1.6mm;
  padding: 1mm 2.6mm; font-size: 7.6pt; color: #e2e8f0; }
.hero .index b { font-size: 9pt; color: #fff; margin: 0 1.2mm; }
.up { color: #d92d20; } .down { color: #079455; } .hero .up { color: #fda29b; } .hero .down { color: #75e0a7; }
.stat.total { border-top-color: #d92d20; } .stat.total .n { color: #d92d20; }
.stat.listed { border-top-color: #0b1f3a; } .stat.otc { border-top-color: #2e90fa; }
.hl { background: #fef3f2; border-radius: 2mm; padding: 2.4mm 3mm; margin-bottom: 2.2mm; break-inside: avoid; font-size: 8pt; line-height: 1.75; }
.hl b { color: #b42318; }
.grp-row { display: block; text-decoration: none; color: inherit; margin-bottom: 2.4mm; break-inside: avoid; }
.grp-top { display: flex; font-size: 8pt; font-weight: 700; color: #101828; }
.grp-top .g-name { flex: 1; } .grp-top .g-n { color: #d92d20; }
.bar { height: 2mm; border-radius: 1mm; background: #f2f4f7; margin-top: 0.8mm; }
.bar i { display: block; height: 2mm; border-radius: 1mm; background: #f04438; }
.grp-row.unv .bar i { background: #98a2b3; } .grp-row.unv .g-n { color: #667085; }
.group { break-before: page; }
.g-head { string-set: cur-ticker content(); }
.g-title { font-size: 12pt; font-weight: 800; color: #101828; line-height: 1.5; margin: 0 0 1mm; }
.g-count { font-size: 7.4pt; color: #667085; margin-bottom: 3mm; }
.g-count b { color: #d92d20; font-size: 9pt; }
.why { background: #fef3f2; border-radius: 2.5mm; padding: 2.8mm 3mm; margin-bottom: 3mm; font-size: 8.2pt; line-height: 1.8; }
.why .seg-label { color: #b42318; background: #fee4e2; }
.group.unv .why { background: #f2f4f7; } .group.unv .why .seg-label { color: #475467; background: #eaecf0; }
.leaders { font-size: 7pt; color: #667085; margin-bottom: 4mm; }
.stock { border: 0.3mm solid #eaecf0; border-radius: 2.5mm; padding: 2.6mm 3mm 2mm; margin-bottom: 2.6mm; break-inside: avoid; }
.s-top { display: flex; align-items: baseline; gap: 1.6mm; }
.s-name { font-size: 9.6pt; font-weight: 800; color: #101828; }
.s-code { font-size: 7pt; color: #98a2b3; font-weight: 700; }
.s-mkt { font-size: 6.4pt; font-weight: 700; color: #475467; background: #f2f4f7; border-radius: 1mm; padding: 0 1.4mm; }
.s-px { margin-left: auto; text-align: right; font-size: 7.4pt; color: #475467; white-space: nowrap; }
.s-px b { font-size: 9pt; color: #d92d20; margin-left: 1.4mm; }
.streak { display: inline-block; font-size: 6.6pt; font-weight: 700; color: #b42318; background: #fee4e2; border-radius: 4mm; padding: 0 1.8mm; margin-top: 1.2mm; }
.s-why { font-size: 8pt; line-height: 1.75; margin-top: 1.4mm; color: #1d2939; }
.s-src { margin-top: 1.2mm; }
.s-src a { display: block; font-size: 6.8pt; color: #175cd3; text-decoration: none; line-height: 1.6; }
.compact .stock { padding: 2mm 3mm 1.6mm; margin-bottom: 2mm; }
.compact .s-why { color: #667085; font-size: 7.4pt; margin-top: 0.6mm; }
"""


def stock_card(s):
    streak = s.get('streak', '—') or '—'
    streak_html = f'<span class="streak">{esc(streak)}</span>' if streak not in ('—', '-', '') else ''
    sources = ''.join(f'<a href="{esc(x["url"])}">↗ {esc(x["title"])}</a>' for x in s.get('sources', []))
    sign = '+' if s['change_pct'] >= 0 else ''
    return (f'<div class="stock"><div class="s-top"><span class="s-name">{esc(s["name"])}</span><span class="s-code">{esc(s["code"])}</span>'
            f'<span class="s-mkt">{esc(s["market"])}</span><span class="s-px">盤中 {num(s["close"])}<b>{sign}{s["change_pct"]:.2f}%</b></span></div>'
            f'{streak_html}<div class="s-why">{esc(s["reason"])}</div>'
            + (f'<div class="s-src">{sources}</div>' if sources else '') + '</div>')


def build_html(meta):
    date = meta['date']
    total = meta['listed'] + meta['otc']
    index = meta.get('index')
    index_html = ''
    if index:
        cls = 'up' if index['change'] >= 0 else 'down'
        arrow = '▲' if index['change'] >= 0 else '▼'
        index_html = (f'<div class="index">{esc(index["name"])}（盤中）<b>{num(index["close"])}</b>'
                      f'<span class="{cls}">{arrow} {num(abs(index["change"]))}（{index["change_pct"]:+.2f}%）</span></div>')
    stats = (f'<div class="stat total"><div class="n">{total}</div><div class="l">盤中漲停</div></div>'
             f'<div class="stat listed"><div class="n">{meta["listed"]}</div><div class="l">上市</div></div>'
             f'<div class="stat otc"><div class="n">{meta["otc"]}</div><div class="l">上櫃</div></div>')
    highlights = ''
    for h in meta.get('highlights', []):
        head, sep, rest = h.partition('：')
        highlights += f'<div class="hl"><b>{esc(head)}：</b>{esc(rest)}</div>' if sep and len(head) <= 24 else f'<div class="hl">{esc(h)}</div>'
    groups = meta['groups']
    top = max(g['count'] for g in groups) or 1
    rows, pages = [], []
    for i, g in enumerate(groups, 1):
        unv = ' unv' if g.get('unverified') else ''
        rows.append(f'<a class="grp-row{unv}" href="#g{i}"><div class="grp-top"><span class="g-name">{esc(g["name"])}</span>'
                    f'<span class="g-n">{g["count"]} 檔</span></div><div class="bar"><i style="width:{g["count"] / top * 100:.1f}%"></i></div></a>')
        leaders = f'<div class="leaders">代表股：{"、".join(esc(x) for x in g["leaders"])}</div>' if g.get('leaders') else ''
        why_label = '說明' if g.get('unverified') else '共同原因'
        why = f'<div class="why"><div class="seg-label">{why_label}</div><div>{esc(g["reason"])}</div></div>' if g.get('reason') else ''
        cards = ''.join(stock_card(s) for s in g['stocks'])
        compact = ' compact' if g.get('unverified') else ''
        pages.append(f'<section class="group{unv}" id="g{i}"><div class="g-head">{esc(g["name"])}</div>'
                     f'<div class="g-count"><b>{g["count"]}</b> 檔</div>{why}{leaders}<div class="cards{compact}">{cards}</div></section>')
    notes = ''.join(f'<div class="box">{esc(n)}</div>' for n in meta.get('notes', []))
    gen = '資料時間：13:00 前盤中快照<br>' + (f'產出時間：{esc(meta["generated_at"])}（台灣時間）<br>' if meta.get('generated_at') else '')
    title = '台股盤中漲停說明'
    return f"""<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>{title}｜{esc(date)}</title><style>{BASE_CSS}{TW_CSS}
.g-head {{ font-size: 12pt; font-weight: 800; color: #101828; line-height: 1.5; margin-bottom: 1mm; }}</style></head><body>
<section class="cover">
<div class="hero"><div class="kicker">TAIWAN INTRADAY LIMIT-UP</div><h1>{title}</h1>
<div class="sub">{esc(date)}（台灣日期）・上市＋上櫃普通股盤中鎖漲停・13:00 前快照</div>{index_html}</div>
<div class="cover-body"><div class="stats">{stats}</div>
<h2 style="margin-top:4mm">族群一覽<small>點族群可跳到該頁</small></h2>{''.join(rows)}
<h2 style="margin-top:4mm">盤中市場在紅什麼</h2>{highlights}</div>
</section>
{''.join(pages)}
<section class="notes"><h2>資料來源與說明</h2>{notes}
<div class="disclaimer">{gen}僅整理公開資訊，非投資建議。</div></section>
</body></html>"""


def build_pdf(meta, out_path):
    import hashlib
    from weasyprint import HTML
    source = build_html(meta)
    HTML(string=source).write_pdf(out_path, identifier=hashlib.sha256(source.encode()).hexdigest()[:32].encode())
