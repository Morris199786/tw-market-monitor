"""Build the 美股盤前／盤後新聞 PDF from data/us_daily_news.json.

The PDF is rendered from the same report the site and Telegram use, so a
corrected JSON push also produces a corrected PDF at the same URL.
"""
import html
import math
from datetime import datetime, timezone, timedelta

TPE = timezone(timedelta(hours=8))
SESSION_LABEL = {'pre': '盤前', 'post': '盤後'}
TAGS = {'good': ('利多', '#15803d', '#dcfce7'), 'bad': ('風險', '#b91c1c', '#fee2e2'), 'watch': ('觀察', '#475569', '#e2e8f0')}
DAILY_LIMIT = 10


def impact_class(impact):
    impact = str(impact).strip()
    if any(x in impact for x in ('利空', '負面', '風險', 'negative', 'bearish')):
        return 'bad'
    if any(x in impact for x in ('利多', '正面', 'positive', 'bullish')):
        return 'good'
    return 'watch'


def esc(value):
    return html.escape(str(value), quote=True)


def fmt(value):
    if isinstance(value, (int, float)):
        if float(value).is_integer():
            return f'{int(value):,}'
        return f'{value:,.2f}'.rstrip('0').rstrip('.')
    return esc(value)


def svg_text(x, y, text, size=11, anchor='start', fill='#334155', weight='400'):
    return f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" text-anchor="{anchor}" fill="{fill}" font-weight="{weight}">{esc(text)}</text>'


def bar_chart(chart):
    pts = [p for p in chart.get('points', []) if isinstance(p.get('value'), (int, float))]
    if not pts:
        return ''
    horizontal = chart.get('orientation') == 'horizontal' or any(p['value'] < 0 for p in pts)
    unit = chart.get('unit', '')
    lo = min(0, min(p['value'] for p in pts))
    hi = max(0, max(p['value'] for p in pts))
    span = (hi - lo) or 1
    if horizontal:
        width, label_w, row = 640, 170, 24
        # Room on both sides of the plot for value labels of negative and positive bars.
        left_pad = 50 if lo < 0 else 0
        plot_x = label_w + left_pad
        plot_w = width - plot_x - 55
        height = row * len(pts) + 10
        zero = plot_x + (0 - lo) / span * plot_w
        parts = [f'<line x1="{zero:.1f}" y1="0" x2="{zero:.1f}" y2="{height}" stroke="#94a3b8" stroke-width="1"/>']
        for i, p in enumerate(pts):
            y = i * row + 5
            x1 = plot_x + (min(0, p['value']) - lo) / span * plot_w
            w = abs(p['value']) / span * plot_w
            color = '#dc2626' if p['value'] < 0 else '#2563eb'
            parts.append(svg_text(label_w - 8, y + 14, p['label'], anchor='end'))
            parts.append(f'<rect x="{x1:.1f}" y="{y + 3}" width="{max(w, 1):.1f}" height="{row - 8}" rx="2" fill="{color}"/>')
            tx = x1 + w + 5 if p['value'] >= 0 else x1 - 5
            parts.append(svg_text(tx, y + 14, fmt(p['value']) + unit, size=10, anchor='start' if p['value'] >= 0 else 'end'))
        return svg(width, height, parts)
    width, height, top, bottom = 640, 230, 22, 44
    plot_h = height - top - bottom
    slot = (width - 40) / len(pts)
    bw = min(70, slot * 0.6)
    base = top + plot_h * hi / span
    parts = [f'<line x1="20" y1="{base:.1f}" x2="{width - 20}" y2="{base:.1f}" stroke="#94a3b8"/>']
    for i, p in enumerate(pts):
        cx = 20 + slot * (i + 0.5)
        h = abs(p['value']) / span * plot_h
        y = base - h if p['value'] >= 0 else base
        parts.append(f'<rect x="{cx - bw / 2:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{max(h, 1):.1f}" rx="2" fill="#2563eb"/>')
        parts.append(svg_text(cx, y - 5 if p['value'] >= 0 else y + h + 13, fmt(p['value']) + unit, size=10, anchor='middle'))
        parts.append(svg_text(cx, height - 22, p['label'], size=10, anchor='middle'))
    return svg(width, height, parts)


def line_chart(chart):
    pts = [p for p in chart.get('points', []) if isinstance(p.get('value'), (int, float))]
    if len(pts) < 2:
        return bar_chart(chart)
    unit = chart.get('unit', '')
    width, height, left, right, top, bottom = 640, 220, 40, 40, 24, 40
    lo, hi = min(p['value'] for p in pts), max(p['value'] for p in pts)
    pad = (hi - lo) * 0.15 or abs(hi) * 0.1 or 1
    lo, hi = lo - pad, hi + pad
    xs = [left + (width - left - right) * i / (len(pts) - 1) for i in range(len(pts))]
    ys = [top + (height - top - bottom) * (hi - p['value']) / (hi - lo) for p in pts]
    path = ' '.join(f'{x:.1f},{y:.1f}' for x, y in zip(xs, ys))
    parts = [f'<polyline points="{path}" fill="none" stroke="#2563eb" stroke-width="2.5"/>']
    for x, y, p in zip(xs, ys, pts):
        parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4" fill="#2563eb"/>')
        parts.append(svg_text(x, y - 9, fmt(p['value']) + unit, size=10, anchor='middle'))
        parts.append(svg_text(x, height - 14, p['label'], size=10, anchor='middle'))
    return svg(width, height, parts)


def donut_chart(chart):
    pts = [p for p in chart.get('points', []) if isinstance(p.get('value'), (int, float)) and p['value'] > 0]
    total = sum(p['value'] for p in pts)
    if not total:
        return ''
    colors = ['#2563eb', '#0d9488', '#f59e0b', '#7c3aed', '#db2777', '#64748b', '#16a34a', '#dc2626']
    unit = chart.get('unit', '')
    cx, cy, r, inner = 110, 110, 95, 55
    parts, angle = [], -math.pi / 2
    for i, p in enumerate(pts):
        sweep = 2 * math.pi * p['value'] / total
        if sweep >= 2 * math.pi - 1e-6:
            parts.append(f'<circle cx="{cx}" cy="{cy}" r="{(r + inner) / 2}" fill="none" stroke="{colors[0]}" stroke-width="{r - inner}"/>')
        else:
            a2 = angle + sweep
            large = 1 if sweep > math.pi else 0
            p1 = (cx + r * math.cos(angle), cy + r * math.sin(angle))
            p2 = (cx + r * math.cos(a2), cy + r * math.sin(a2))
            p3 = (cx + inner * math.cos(a2), cy + inner * math.sin(a2))
            p4 = (cx + inner * math.cos(angle), cy + inner * math.sin(angle))
            parts.append(f'<path d="M{p1[0]:.2f},{p1[1]:.2f} A{r},{r} 0 {large} 1 {p2[0]:.2f},{p2[1]:.2f} L{p3[0]:.2f},{p3[1]:.2f} A{inner},{inner} 0 {large} 0 {p4[0]:.2f},{p4[1]:.2f} Z" fill="{colors[i % len(colors)]}"/>')
            angle = a2
        ly = 24 + i * 24
        parts.append(f'<rect x="250" y="{ly - 10}" width="12" height="12" rx="2" fill="{colors[i % len(colors)]}"/>')
        parts.append(svg_text(270, ly, f"{p['label']}　{fmt(p['value'])}{unit}（{p['value'] / total * 100:.1f}%）"))
    return svg(640, max(220, 24 * len(pts) + 20), parts)


def timeline(chart):
    rows = ''.join(f'<li><span class="tl-date">{esc(p.get("label", ""))}</span><span>{esc(p.get("detail", ""))}</span></li>' for p in chart.get('points', []))
    return f'<ol class="timeline">{rows}</ol>'


def svg(width, height, parts):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}" font-family="Noto Sans CJK TC, Noto Sans TC, sans-serif">{"".join(parts)}</svg>'


def render_chart(chart):
    kind = chart.get('type')
    body = {'bar': bar_chart, 'line': line_chart, 'donut': donut_chart, 'timeline': timeline}.get(kind, lambda c: '')(chart)
    if not body:
        return ''
    title = esc(chart.get('title', ''))
    unit = f'<span class="unit">單位：{esc(chart["unit"])}</span>' if chart.get('unit') and kind != 'timeline' else ''
    return f'<figure class="chart"><figcaption>{title}{unit}</figcaption>{body}</figure>'


def render_tables(event):
    out = []
    for table in event.get('tables', []) or []:
        head = ''.join(f'<th>{esc(c)}</th>' for c in table.get('columns', []))
        rows = ''.join('<tr>' + ''.join(f'<td>{esc(c)}</td>' for c in row) + '</tr>' for row in table.get('rows', []))
        out.append(f'<figure class="chart"><figcaption>{esc(table.get("title", ""))}</figcaption><table class="data"><thead><tr>{head}</tr></thead><tbody>{rows}</tbody></table></figure>')
    metrics = event.get('metrics') or []
    if metrics:
        cells = ''.join(f'<div class="metric"><div class="m-val">{fmt(m.get("value", ""))}<small>{esc(m.get("unit", ""))}</small></div><div class="m-lab">{esc(m.get("label", ""))}</div><div class="m-ctx">{esc(m.get("context", ""))}</div></div>' for m in metrics)
        out.append(f'<div class="metrics">{cells}</div>')
    comparison = event.get('comparison') or []
    if comparison:
        rows = ''.join(f'<tr><td>{esc(c.get("label", ""))}</td><td class="num">{fmt(c.get("before", ""))}{esc(c.get("unit", ""))}</td><td class="num">{fmt(c.get("after", ""))}{esc(c.get("unit", ""))}</td></tr>' for c in comparison)
        out.append(f'<table class="data"><thead><tr><th>項目</th><th>前</th><th>後</th></tr></thead><tbody>{rows}</tbody></table>')
    return ''.join(out)


def counts(report):
    c = {'good': 0, 'bad': 0, 'watch': 0}
    for e in report['events']:
        c[impact_class(e['impact'])] += 1
    return c


def remaining(data, report):
    used = sum(len(r['events']) for r in data['reports'] if r['date'] == report['date'])
    return max(0, DAILY_LIMIT - used)


CSS = """
@page { size: A4; margin: 20mm 16mm 18mm 16mm;
  @top-left { content: string(doc-title); font-size: 8.5pt; color: #64748b; }
  @top-right { content: string(doc-date); font-size: 8.5pt; color: #64748b; }
  @bottom-center { content: counter(page) " / " counter(pages); font-size: 8.5pt; color: #64748b; } }
html { font-family: "Noto Sans CJK TC", "Noto Sans TC", sans-serif; font-size: 10pt; color: #1e293b; line-height: 1.65; }
h1 { string-set: doc-title content(); font-size: 22pt; margin: 0 0 2mm; color: #0f172a; }
.date { string-set: doc-date content(); color: #475569; font-size: 11pt; margin-bottom: 6mm; }
.cards { display: flex; gap: 4mm; margin-bottom: 6mm; }
.card { flex: 1; border-radius: 3mm; padding: 4mm; background: #f1f5f9; }
.card .n { font-size: 20pt; font-weight: 700; } .card .l { color: #475569; font-size: 9pt; }
.card.good .n { color: #15803d; } .card.bad .n { color: #b91c1c; } .card.watch .n { color: #475569; }
h2 { font-size: 13pt; border-left: 4px solid #334155; padding-left: 3mm; margin: 6mm 0 3mm; color: #0f172a; }
table.toc { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
table.toc td { padding: 1.8mm 2mm; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
table.toc tr:nth-child(even) td { background: #f8fafc; }
table.toc a { color: #1e293b; text-decoration: none; }
.tag { display: inline-block; padding: 0 2mm; border-radius: 1.5mm; font-size: 8.5pt; font-weight: 700; white-space: nowrap; }
.event { break-before: page; }
.event h3 { font-size: 14pt; line-height: 1.45; margin: 0 0 2.5mm; color: #0f172a; break-after: avoid; }
.meta { font-size: 9pt; color: #475569; margin-bottom: 4mm; }
.meta span { margin-right: 3mm; }
.tickers { font-weight: 700; color: #1d4ed8; }
.analysis { text-align: left; }
figure.chart { margin: 5mm 0; padding: 3mm; border: 1px solid #e2e8f0; border-radius: 2mm; break-inside: avoid; }
figure.chart svg { width: 100%; height: auto; }
figcaption { font-weight: 700; font-size: 9.5pt; margin-bottom: 2mm; color: #334155; }
.unit { font-weight: 400; color: #64748b; margin-left: 3mm; }
ol.timeline { list-style: none; padding: 0; margin: 0; }
ol.timeline li { display: flex; gap: 4mm; padding: 1.5mm 0; border-bottom: 1px dashed #e2e8f0; }
.tl-date { min-width: 26mm; font-weight: 700; color: #1d4ed8; }
table.data { width: 100%; border-collapse: collapse; font-size: 9pt; margin: 3mm 0; }
table.data th { background: #e2e8f0; text-align: left; padding: 1.5mm 2mm; }
table.data td { padding: 1.5mm 2mm; border-bottom: 1px solid #e2e8f0; }
table.data tr { break-inside: avoid; } table.data tbody tr:nth-child(even) td { background: #f8fafc; }
td.num { text-align: right; }
.metrics { display: flex; gap: 3mm; margin: 4mm 0; }
.metric { flex: 1; background: #f1f5f9; border-radius: 2mm; padding: 3mm; }
.m-val { font-size: 15pt; font-weight: 700; } .m-val small { font-size: 9pt; margin-left: 1mm; }
.m-lab { font-size: 9pt; } .m-ctx { font-size: 8pt; color: #64748b; }
.sources { margin-top: 5mm; font-size: 9pt; break-inside: avoid; } .sources ul { margin: 1mm 0 0; padding-left: 5mm; }
.sources a { color: #1d4ed8; text-decoration: none; }
.notes { break-before: page; font-size: 9.5pt; } .notes p { margin: 2mm 0; }
"""


def build_html(data, report, pdf_url=''):
    label = SESSION_LABEL[report['session']]
    title = f'美股{label}新聞｜{report["date"]}'
    c = counts(report)
    cards = (f'<div class="card"><div class="n">{len(report["events"])}</div><div class="l">本場篇數</div></div>'
             f'<div class="card good"><div class="n">{c["good"]}</div><div class="l">🟢 利多</div></div>'
             f'<div class="card bad"><div class="n">{c["bad"]}</div><div class="l">🔴 風險</div></div>'
             f'<div class="card watch"><div class="n">{c["watch"]}</div><div class="l">⚪ 觀察</div></div>'
             f'<div class="card"><div class="n">{remaining(data, report)}</div><div class="l">今天剩餘名額</div></div>')
    toc, sections = [], []
    for i, e in enumerate(report['events'], 1):
        name, fg, bg = TAGS[impact_class(e['impact'])]
        tag = f'<span class="tag" style="color:{fg};background:{bg}">{name}</span>'
        tickers = '・'.join(e['tickers'])
        toc.append(f'<tr><td>{i:02d}</td><td><a href="#e{i}">{esc(e["title"])}</a></td><td class="tickers">{esc(tickers)}</td><td>{tag}</td></tr>')
        charts = ''.join(render_chart(ch) for ch in e.get('charts', []) or [])
        sources = ''.join(f'<li><a href="{esc(s["url"])}">{esc(s.get("title") or s["url"])}</a></li>' for s in e['sources'])
        sections.append(
            f'<section class="event" id="e{i}"><h3>{i:02d}｜{esc(e["title"])}</h3>'
            f'<div class="meta"><span class="tickers">{esc(tickers)}</span><span>族群：{esc(e.get("sector", ""))}</span>'
            f'<span>事件：{esc(e.get("kind", ""))}</span>{tag}</div>'
            f'<div class="analysis">{esc(e["analysis"])}</div>{charts}{render_tables(e)}'
            f'<div class="sources"><b>來源</b><ul>{sources}</ul></div></section>')
    coverage = report.get('coverage') or {}
    limits = f'<p><b>研究範圍與限制：</b>{esc(coverage["limitations"])}</p>' if coverage.get('limitations') else ''
    updated = report.get('updated_at', '')
    try:
        updated = datetime.strptime(updated, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).astimezone(TPE).strftime('%Y-%m-%d %H:%M')
    except ValueError:
        pass
    link = f'<p>本 PDF 公開網址：<a href="{esc(pdf_url)}">{esc(pdf_url)}</a></p>' if pdf_url else ''
    return f"""<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>{esc(title)}</title><style>{CSS}</style></head><body>
<h1>{esc(title)}</h1><div class="date">{esc(report['date'])}（台灣日期）· {label}</div>
<div class="cards">{cards}</div>
<h2>目錄</h2><table class="toc">{''.join(toc)}</table>
{''.join(sections)}
<section class="notes"><h2>資料來源與說明</h2>
<p>內容與網站「美股每日新聞」同一份資料（data/us_daily_news.json），每則來源連結列在該則最後。標籤：🟢 利多、🔴 風險、⚪ 觀察；內文中的「推論」為本站解讀，不是公司或媒體說法。</p>
{limits}<p>報告更新時間：{esc(updated)}（台灣時間）</p>{link}
<p>僅供研究參考，不構成投資建議。</p></section>
</body></html>"""


def build_pdf(data, report, out_path, pdf_url=''):
    import hashlib
    from weasyprint import HTML
    source = build_html(data, report, pdf_url)
    # A fixed identifier keeps the bytes identical for the same report, so an
    # unchanged report does not create a new commit.
    HTML(string=source).write_pdf(out_path, identifier=hashlib.sha256(source.encode()).hexdigest()[:32].encode())


def line_text(data, report, pdf_url):
    label = SESSION_LABEL[report['session']]
    c = counts(report)
    lines = [f'🇺🇸 美股{label}新聞｜{report["date"]}',
             f'本場 {len(report["events"])} 則：🟢 利多 {c["good"]}　🔴 風險 {c["bad"]}　⚪ 觀察 {c["watch"]}', '']
    icon = {'good': '🟢', 'bad': '🔴', 'watch': '⚪'}
    items = []
    for i, e in enumerate(report['events'], 1):
        title = ' '.join(str(e['title']).split())
        if len(title) > 90:
            title = title[:89] + '…'
        items.append(f'{i}. {icon[impact_class(e["impact"])]} {"・".join(e["tickers"])}｜{title}')
    # A blank line between items keeps each news item apart in LINE.
    lines += ['\n\n'.join(items), '', '📄 完整報告 PDF（含分析、圖表與來源）', pdf_url]
    text = '\n'.join(lines)
    assert len(text) <= 4900
    return text
