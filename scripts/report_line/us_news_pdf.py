"""Build the 美股盤前／盤後新聞 PDF from data/us_daily_news.json.

The PDF is rendered from the same report the site and Telegram use, so a
corrected JSON push also produces a corrected PDF at the same URL.

Pages are phone-sized (108 x 192 mm), because the PDF is opened from a LINE
group on a phone: text stays readable without zooming.
"""
import html
import math
import re
from datetime import datetime, timezone, timedelta

import us_companies

TPE = timezone(timedelta(hours=8))
SESSION_LABEL = {'pre': '盤前', 'post': '盤後'}
# name, text colour, soft background, accent
TAGS = {'good': ('利多', '#047857', '#d1fae5', '#10b981'),
        'bad': ('風險', '#b42318', '#fee4e2', '#f04438'),
        'watch': ('觀察', '#475467', '#eaecf0', '#98a2b3')}
DAILY_LIMIT = 10
FONT = 'Noto Sans CJK TC, Noto Sans TC, sans-serif'
CHART_W = 360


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


# ---------------------------------------------------------------- charts

def svg_text(x, y, text, size=12, anchor='start', fill='#344054', weight='400'):
    return f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" text-anchor="{anchor}" fill="{fill}" font-weight="{weight}">{esc(text)}</text>'


def svg(width, height, parts):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height:.0f}" width="{width}" height="{height:.0f}" font-family="{FONT}">{"".join(parts)}</svg>'


def clip(text, n):
    text = str(text)
    return text if len(text) <= n else text[:n - 1] + '…'


def bar_chart(chart):
    pts = [p for p in chart.get('points', []) if isinstance(p.get('value'), (int, float))]
    if not pts:
        return ''
    unit = chart.get('unit', '')
    lo = min(0, min(p['value'] for p in pts))
    hi = max(0, max(p['value'] for p in pts))
    span = (hi - lo) or 1
    long_labels = max(len(str(p['label'])) for p in pts) > 6
    if chart.get('orientation') == 'horizontal' or lo < 0 or long_labels or len(pts) > 5:
        # Horizontal: label on its own line above each bar, so long labels never squeeze the bars.
        row, width = 40, CHART_W
        pad_l = 46 if lo < 0 else 0
        plot_x, plot_w = pad_l, width - pad_l - 58
        zero = plot_x + (0 - lo) / span * plot_w
        height = row * len(pts) + 4
        parts = []
        for i, p in enumerate(pts):
            y = i * row
            x1 = plot_x + (min(0, p['value']) - lo) / span * plot_w
            w = max(abs(p['value']) / span * plot_w, 1.5)
            neg = p['value'] < 0
            color = '#f04438' if neg else '#2e90fa'
            parts.append(svg_text(0, y + 13, clip(p['label'], 26), size=12, fill='#475467'))
            parts.append(f'<rect x="{x1:.1f}" y="{y + 19}" width="{w:.1f}" height="14" rx="3" fill="{color}"/>')
            tx = x1 - 5 if neg else x1 + w + 5
            parts.append(svg_text(tx, y + 30.5, fmt(p['value']) + unit, size=12, anchor='end' if neg else 'start', fill='#101828', weight='700'))
        parts.insert(0, f'<line x1="{zero:.1f}" y1="16" x2="{zero:.1f}" y2="{height}" stroke="#d0d5dd" stroke-width="1"/>')
        return svg(width, height, parts)
    width, height, top, bottom = CHART_W, 200, 24, 34
    plot_h = height - top - bottom
    slot = width / len(pts)
    bw = min(46, slot * 0.55)
    base = top + plot_h * hi / span
    parts = [f'<line x1="0" y1="{base:.1f}" x2="{width}" y2="{base:.1f}" stroke="#d0d5dd"/>']
    for i, p in enumerate(pts):
        cx = slot * (i + 0.5)
        h = abs(p['value']) / span * plot_h
        y = base - h if p['value'] >= 0 else base
        parts.append(f'<rect x="{cx - bw / 2:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{max(h, 1.5):.1f}" rx="3" fill="#2e90fa"/>')
        parts.append(svg_text(cx, y - 6 if p['value'] >= 0 else y + h + 15, fmt(p['value']) + unit, size=12, anchor='middle', fill='#101828', weight='700'))
        parts.append(svg_text(cx, height - 10, clip(p['label'], 8), size=12, anchor='middle', fill='#475467'))
    return svg(width, height, parts)


def line_chart(chart):
    pts = [p for p in chart.get('points', []) if isinstance(p.get('value'), (int, float))]
    if len(pts) < 2:
        return bar_chart(chart)
    unit = chart.get('unit', '')
    width, height, left, right, top, bottom = CHART_W, 190, 24, 24, 26, 32
    lo, hi = min(p['value'] for p in pts), max(p['value'] for p in pts)
    pad = (hi - lo) * 0.15 or abs(hi) * 0.1 or 1
    lo, hi = lo - pad, hi + pad
    xs = [left + (width - left - right) * i / (len(pts) - 1) for i in range(len(pts))]
    ys = [top + (height - top - bottom) * (hi - p['value']) / (hi - lo) for p in pts]
    path = ' '.join(f'{x:.1f},{y:.1f}' for x, y in zip(xs, ys))
    parts = [f'<polyline points="{path}" fill="none" stroke="#2e90fa" stroke-width="2.5" stroke-linejoin="round"/>']
    for x, y, p in zip(xs, ys, pts):
        parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4" fill="#fff" stroke="#2e90fa" stroke-width="2.5"/>')
        parts.append(svg_text(x, y - 10, fmt(p['value']) + unit, size=12, anchor='middle', fill='#101828', weight='700'))
        parts.append(svg_text(x, height - 8, clip(p['label'], 8), size=11, anchor='middle', fill='#475467'))
    return svg(width, height, parts)


COLORS = ['#2e90fa', '#12b76a', '#f79009', '#7a5af8', '#ee46bc', '#667085', '#06aed4', '#f04438']


def donut_chart(chart):
    pts = [p for p in chart.get('points', []) if isinstance(p.get('value'), (int, float)) and p['value'] > 0]
    total = sum(p['value'] for p in pts)
    if not total:
        return ''
    unit = chart.get('unit', '')
    cx, cy, r, inner = 90, 90, 84, 52
    parts, angle = [], -math.pi / 2
    for i, p in enumerate(pts):
        color = COLORS[i % len(COLORS)]
        sweep = 2 * math.pi * p['value'] / total
        if sweep >= 2 * math.pi - 1e-6:
            parts.append(f'<circle cx="{cx}" cy="{cy}" r="{(r + inner) / 2}" fill="none" stroke="{color}" stroke-width="{r - inner}"/>')
            continue
        a2 = angle + sweep
        large = 1 if sweep > math.pi else 0
        p1 = (cx + r * math.cos(angle), cy + r * math.sin(angle))
        p2 = (cx + r * math.cos(a2), cy + r * math.sin(a2))
        p3 = (cx + inner * math.cos(a2), cy + inner * math.sin(a2))
        p4 = (cx + inner * math.cos(angle), cy + inner * math.sin(angle))
        parts.append(f'<path d="M{p1[0]:.2f},{p1[1]:.2f} A{r},{r} 0 {large} 1 {p2[0]:.2f},{p2[1]:.2f} L{p3[0]:.2f},{p3[1]:.2f} A{inner},{inner} 0 {large} 0 {p4[0]:.2f},{p4[1]:.2f} Z" fill="{color}" stroke="#fff" stroke-width="2"/>')
        angle = a2
    legend = ''.join(
        f'<li><i style="background:{COLORS[i % len(COLORS)]}"></i><span class="lg-l">{esc(p["label"])}</span>'
        f'<span class="lg-v">{fmt(p["value"])}{esc(unit)}・{p["value"] / total * 100:.0f}%</span></li>' for i, p in enumerate(pts))
    return f'<div class="donut">{svg(180, 180, parts)}</div><ul class="legend">{legend}</ul>'


def timeline(chart):
    rows = ''.join(f'<li><div class="tl-date">{esc(p.get("label", ""))}</div><div class="tl-text">{esc(p.get("detail", ""))}</div></li>' for p in chart.get('points', []))
    return f'<ol class="timeline">{rows}</ol>'


def named_chart(chart, event):
    """Chart labels that are a bare ticker get the company name (「JBL」→「捷普 JBL」)."""
    if not event:
        return chart
    chart = dict(chart)
    chart['points'] = [dict(p, label=us_companies.annotate(p.get('label', ''), event), detail=us_companies.annotate(p.get('detail', ''), event))
                       if isinstance(p, dict) else p for p in chart.get('points', [])]
    return chart


def render_chart(chart, event=None):
    chart = named_chart(chart, event)
    kind = chart.get('type')
    body = {'bar': bar_chart, 'line': line_chart, 'donut': donut_chart, 'timeline': timeline}.get(kind, lambda c: '')(chart)
    if not body:
        return ''
    unit = f'<span class="unit">單位：{esc(chart["unit"])}</span>' if chart.get('unit') and kind != 'timeline' else ''
    return f'<figure class="chart"><figcaption>{esc(chart.get("title", ""))}{unit}</figcaption>{body}</figure>'


def render_tables(event):
    out = []
    name = lambda v: us_companies.annotate(v, event) if isinstance(v, str) else v
    for table in event.get('tables', []) or []:
        head = ''.join(f'<th>{esc(name(c))}</th>' for c in table.get('columns', []))
        rows = ''.join('<tr>' + ''.join(f'<td>{esc(name(c))}</td>' for c in row) + '</tr>' for row in table.get('rows', []))
        out.append(f'<figure class="chart"><figcaption>{esc(table.get("title", ""))}</figcaption><table class="data"><thead><tr>{head}</tr></thead><tbody>{rows}</tbody></table></figure>')
    metrics = event.get('metrics') or []
    if metrics:
        cells = ''.join(f'<div class="metric"><div class="m-val">{fmt(m.get("value", ""))}<small>{esc(m.get("unit", ""))}</small></div>'
                        f'<div class="m-lab">{esc(name(m.get("label", "")))}</div><div class="m-ctx">{esc(name(m.get("context", "")))}</div></div>' for m in metrics)
        out.append(f'<div class="metrics">{cells}</div>')
    comparison = event.get('comparison') or []
    if comparison:
        rows = ''.join(f'<tr><td>{esc(name(c.get("label", "")))}</td><td class="num">{fmt(c.get("before", ""))}{esc(c.get("unit", ""))}</td>'
                       f'<td class="num arrow">→</td><td class="num strong">{fmt(c.get("after", ""))}{esc(c.get("unit", ""))}</td></tr>' for c in comparison)
        out.append(f'<figure class="chart"><figcaption>前後比較</figcaption><table class="data compare"><tbody>{rows}</tbody></table></figure>')
    return ''.join(out)


# ---------------------------------------------------------------- text

# A label is a short phrase followed by a full-width colon at the start of the
# text or right after a sentence end, e.g. 「解讀：」「產業面（推論）：」「一、RPO：」.
LABEL_RE = re.compile(r'(?:^|(?<=[。；]))\s*([^。；，、：:\s「」][^。；，：:「」]{0,13})：')
SENT_RE = re.compile(r'[^。！？]*[。！？]+[」）)]*|[^。！？]+$')


def label_kind(label):
    if any(x in label for x in ('風險', '未確認', '限制', '注意')):
        return 'risk'
    if any(x in label for x in ('解讀', '推論', '影響', '產業面', '對照', '意涵', '看法')):
        return 'view'
    return 'fact'


def paragraphs(text, per=2):
    sents = [s.strip() for s in SENT_RE.findall(text) if s.strip()]
    return [''.join(sents[i:i + per]) for i in range(0, len(sents), per)] or [text]


def render_analysis(text, event=None):
    text = us_companies.annotate(' '.join(str(text).split()), event)
    marks = [m for m in LABEL_RE.finditer(text)]
    segments = []
    if not marks or marks[0].start() > 0:
        segments.append(('', text[:marks[0].start()] if marks else text))
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        segments.append((m.group(1).strip(), text[m.end():end]))
    out = []
    for n, (label, body) in enumerate(segments):
        body = body.strip()
        if not body:
            continue
        ps = [f'<p>{esc(p)}</p>' for p in paragraphs(body)]
        if not label:
            out.append(f'<div class="seg lead">{"".join(ps)}</div>')
            continue
        kind = label_kind(label)
        # The label and its first paragraph stay together, so a label never sits alone at a page end.
        first = f'<div class="seg-first"><div class="seg-label">{esc(label)}</div>{ps[0]}</div>'
        out.append(f'<div class="seg {kind}">{first}{"".join(ps[1:])}</div>')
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
@page { size: 108mm 192mm; margin: 14mm 8mm 13mm 8mm;
  @top-left { content: string(doc-title); font-size: 6.6pt; color: #98a2b3; }
  @top-right { content: string(cur-ticker); font-size: 6.6pt; color: #98a2b3; }
  @bottom-center { content: counter(page) " / " counter(pages); font-size: 6.6pt; color: #98a2b3; } }
/* Only the first page bleeds the title band to the edges; a long contents list flows onto normal pages. */
@page :first { margin: 0 8mm 13mm 8mm; @top-left { content: none; } @top-right { content: none; } }
html { font-family: "Noto Sans CJK TC", "Noto Sans TC", sans-serif; font-size: 8.6pt; color: #1d2939; line-height: 1.85; }
body { margin: 0; }
p { margin: 0 0 2.4mm; orphans: 2; widows: 2; }
.hero { background: #0b1f3a; color: #fff; padding: 11mm 8mm 9mm; margin: 0 -8mm; }
.kicker { font-size: 6.8pt; letter-spacing: 0.25em; color: #7cd4fd; font-weight: 700; }
.hero h1 { string-set: doc-title content(); font-size: 19pt; line-height: 1.3; margin: 2mm 0 2.5mm; font-weight: 800; }
.hero .sub { font-size: 8pt; color: #cbd5e1; }
.cover-body { padding: 0; }
.stats { display: flex; gap: 2mm; margin: -5mm 0 3mm; }
.stat { flex: 1; background: #fff; border-radius: 2.5mm; padding: 2.6mm 1mm 2mm; text-align: center;
  border: 0.3mm solid #eaecf0; border-top: 1mm solid #98a2b3; }
.stat .n { font-size: 16pt; font-weight: 800; line-height: 1.1; }
.stat .l { font-size: 6.8pt; color: #667085; }
.stat.all { border-top-color: #0b1f3a; } .stat.good { border-top-color: #10b981; } .stat.good .n { color: #047857; }
.stat.bad { border-top-color: #f04438; } .stat.bad .n { color: #b42318; } .stat.watch .n { color: #475467; }
.quota { font-size: 7pt; color: #667085; text-align: right; margin-bottom: 4mm; }
h2 { font-size: 10.5pt; margin: 0 0 3mm; color: #0b1f3a; font-weight: 800; }
h2 small { font-weight: 400; color: #98a2b3; font-size: 7pt; margin-left: 1.5mm; }
.toc-item { display: block; text-decoration: none; color: inherit; background: #f8fafc; border-radius: 2mm;
  border-left: 1.2mm solid #98a2b3; padding: 2.2mm 3mm; margin-bottom: 2.2mm; break-inside: avoid; }
.toc-top { font-size: 6.8pt; color: #667085; margin-bottom: 0.6mm; }
.toc-top .no { font-weight: 800; color: #0b1f3a; margin-right: 1.5mm; }
.toc-title { font-size: 8.2pt; font-weight: 700; line-height: 1.55; color: #101828; }
.pill { display: inline-block; padding: 0 1.8mm; border-radius: 4mm; font-size: 6.6pt; font-weight: 700; line-height: 1.7; margin-right: 1.5mm; }
.chip { display: inline-block; padding: 0 1.6mm; border-radius: 1mm; font-size: 6.6pt; font-weight: 700; line-height: 1.7;
  background: #eff8ff; color: #175cd3; margin-right: 1mm; }
.event { break-before: page; }
.ev-head { string-set: cur-ticker attr(data-tickers); }
.ev-top { margin-bottom: 2mm; }
.ev-no { font-size: 7pt; font-weight: 800; color: #98a2b3; margin-right: 1.5mm; }
.event h3 { font-size: 12pt; line-height: 1.5; margin: 0 0 2mm; color: #101828; font-weight: 800; }
.meta { font-size: 7pt; color: #667085; padding-bottom: 3mm; margin-bottom: 4mm; border-bottom: 0.3mm solid #eaecf0; }
.seg { margin-bottom: 4mm; }
.seg-first { break-inside: avoid; }
.seg.lead p:first-child { font-size: 9.2pt; color: #101828; }
.seg-label { display: inline-block; font-size: 7pt; font-weight: 800; color: #175cd3; background: #eff8ff;
  border-radius: 1mm; padding: 0 1.8mm; margin-bottom: 1.2mm; break-after: avoid; }
.seg.view .seg-label { color: #6941c6; background: #f4f3ff; }
.seg.view { border-left: 0.8mm solid #d9d6fe; padding-left: 3mm; }
.seg.risk { background: #fffaeb; border-radius: 2mm; padding: 2.8mm 3mm 0.6mm; }
.seg.risk .seg-label { color: #b54708; background: #fef0c7; }
figure.chart { margin: 4mm 0; padding: 3mm 3mm 2mm; background: #f8fafc; border-radius: 2.5mm; break-inside: avoid; }
figure.chart svg { width: 100%; height: auto; display: block; }
figcaption { font-weight: 800; font-size: 7.8pt; margin-bottom: 2.4mm; color: #101828; line-height: 1.5; }
.unit { font-weight: 400; color: #98a2b3; margin-left: 2mm; font-size: 6.8pt; }
.donut { width: 34mm; margin: 0 auto 2mm; }
ul.legend { list-style: none; padding: 0; margin: 0; font-size: 7.4pt; }
ul.legend li { display: flex; align-items: center; gap: 1.6mm; padding: 0.6mm 0; }
ul.legend i { width: 2.4mm; height: 2.4mm; border-radius: 0.6mm; flex: none; }
.lg-l { flex: 1; } .lg-v { font-weight: 700; color: #101828; }
ol.timeline { list-style: none; padding: 0 0 0 3.5mm; margin: 0; border-left: 0.4mm solid #d0d5dd; }
ol.timeline li { position: relative; padding: 0 0 2.4mm 1mm; }
ol.timeline li::before { content: ""; position: absolute; left: -4.75mm; top: 1.3mm; width: 2.2mm; height: 2.2mm;
  border-radius: 50%; background: #2e90fa; border: 0.5mm solid #fff; }
.tl-date { font-size: 7pt; font-weight: 800; color: #175cd3; } .tl-text { font-size: 7.8pt; line-height: 1.6; }
table.data { width: 100%; border-collapse: collapse; font-size: 7.4pt; line-height: 1.5; }
table.data th { text-align: left; color: #667085; font-weight: 700; padding: 1.2mm 1.4mm; border-bottom: 0.3mm solid #d0d5dd; }
table.data td { padding: 1.4mm; border-bottom: 0.3mm solid #eaecf0; }
table.data tr { break-inside: avoid; }
td.num { text-align: right; white-space: nowrap; } td.arrow { color: #98a2b3; } td.strong { font-weight: 800; color: #101828; }
.metrics { display: flex; flex-wrap: wrap; gap: 2mm; margin: 4mm 0; }
.metric { flex: 1 1 40%; background: #f8fafc; border-radius: 2mm; padding: 2.4mm 2.6mm; }
.m-val { font-size: 12pt; font-weight: 800; color: #101828; line-height: 1.3; } .m-val small { font-size: 7pt; margin-left: 0.6mm; font-weight: 400; }
.m-lab { font-size: 7.2pt; } .m-ctx { font-size: 6.6pt; color: #98a2b3; line-height: 1.5; }
.sources { margin-top: 5mm; padding-top: 3mm; border-top: 0.3mm solid #eaecf0; break-inside: avoid; }
.sources .s-h { font-size: 7pt; font-weight: 800; color: #667085; margin-bottom: 1.2mm; }
.sources a { display: block; color: #175cd3; text-decoration: none; font-size: 7.2pt; line-height: 1.55; margin-bottom: 1.4mm; }
.who { margin: 0 0 4mm; border-radius: 2.5mm; overflow: hidden; border: 0.3mm solid #eaecf0; break-inside: avoid; }
.who-row { padding: 2mm 3mm 1.6mm; border-top: 0.3mm solid #eaecf0; }
.who-row:first-child { border-top: 0; }
.who-h { font-size: 7.2pt; font-weight: 800; margin-bottom: 0.8mm; }
.who-row.benefit { background: #ecfdf3; } .who-row.benefit .who-h { color: #047857; }
.who-row.hurt { background: #fef3f2; } .who-row.hurt .who-h { color: #b42318; }
.who-row.related, .who-row.legacy { background: #f8fafc; } .who-row.related .who-h, .who-row.legacy .who-h { color: #475467; }
.who-c { font-size: 8pt; line-height: 1.55; margin-bottom: 0.8mm; }
.who-c b { color: #101828; } .who-c span { color: #667085; font-size: 7.2pt; }
.toc-who { font-size: 6.8pt; line-height: 1.5; color: #475467; margin-top: 0.8mm; }
.toc-who b.benefit { color: #047857; } .toc-who b.hurt { color: #b42318; } .toc-who b.related, .toc-who b.legacy { color: #475467; }
.notes { break-before: page; font-size: 7.8pt; }
.notes .box { background: #f8fafc; border-radius: 2.5mm; padding: 3mm; margin-bottom: 3mm; }
.notes .box b { display: block; font-size: 7.4pt; color: #0b1f3a; margin-bottom: 1mm; }
.legend-row span { margin-right: 3mm; }
.disclaimer { color: #98a2b3; font-size: 7pt; text-align: center; margin-top: 6mm; }
"""


def pill(cls):
    name, fg, bg, _ = TAGS[cls]
    return f'<span class="pill" style="color:{fg};background:{bg}">{name}</span>'


def build_html(data, report, pdf_url=''):
    label = SESSION_LABEL[report['session']]
    title = f'美股{label}新聞'
    c = counts(report)
    n = len(report['events'])
    stats = (f'<div class="stat all"><div class="n">{n}</div><div class="l">本場則數</div></div>'
             f'<div class="stat good"><div class="n">{c["good"]}</div><div class="l">利多</div></div>'
             f'<div class="stat bad"><div class="n">{c["bad"]}</div><div class="l">風險</div></div>'
             f'<div class="stat watch"><div class="n">{c["watch"]}</div><div class="l">觀察</div></div>')
    toc, sections = [], []
    for i, e in enumerate(report['events'], 1):
        cls = impact_class(e['impact'])
        accent = TAGS[cls][3]
        groups = us_companies.groups(e)
        toc_who = '<br>'.join(f'<b class="{role or "legacy"}">{esc(title)}</b>：{esc(us_companies.joined(items, with_notes=False))}' for role, title, items in groups)
        toc.append(f'<a class="toc-item" href="#e{i}" style="border-left-color:{accent}"><div class="toc-top"><span class="no">{i:02d}</span>{pill(cls)}</div>'
                   f'<div class="toc-title">{esc(e["title"])}</div><div class="toc-who">{toc_who}</div></a>')
        who = ''.join(
            f'<div class="who-row {role or "legacy"}"><div class="who-h">{us_companies.ROLE_ICON.get(role, "🏷️")} {esc(title)}</div>'
            + ''.join(f'<div class="who-c"><b>{esc(c["label"])}</b>' + (f'<span>　{esc(c["note"])}</span>' if c['note'] else '') + '</div>' for c in items)
            + '</div>' for role, title, items in groups)
        who = f'<div class="who">{who}</div>' if who else ''
        charts = ''.join(render_chart(ch, e) for ch in e.get('charts', []) or [])
        sources = ''.join(f'<a href="{esc(s["url"])}">↗ {esc(s.get("title") or s["url"])}</a>' for s in e.get('sources', []))
        meta = '・'.join(esc(x) for x in (e.get('sector', ''), e.get('kind', '')) if x)
        sections.append(
            f'<section class="event" id="e{i}"><div class="ev-head" data-tickers="{esc(us_companies.short(e))}">'
            f'<div class="ev-top"><span class="ev-no">{i:02d} / {n:02d}</span>{pill(cls)}</div>'
            f'<h3>{esc(e["title"])}</h3><div class="meta">{meta}</div></div>'
            f'{who}{render_analysis(e["analysis"], e)}{charts}{render_tables(e)}'
            f'<div class="sources"><div class="s-h">來源</div>{sources}</div></section>')
    coverage = report.get('coverage') or {}
    limits = f'<div class="box"><b>研究範圍與限制</b>{esc(us_companies.annotate(coverage["limitations"]))}</div>' if coverage.get('limitations') else ''
    updated = report.get('updated_at', '')
    try:
        updated = datetime.strptime(updated, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).astimezone(TPE).strftime('%Y-%m-%d %H:%M')
    except ValueError:
        pass
    link = f'<div class="box"><b>本 PDF 公開網址</b><a href="{esc(pdf_url)}">{esc(pdf_url)}</a></div>' if pdf_url else ''
    return f"""<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>{esc(title)}｜{esc(report['date'])}</title><style>{CSS}</style></head><body>
<section class="cover">
<div class="hero"><div class="kicker">US MARKET BRIEFING</div><h1>{esc(title)}</h1>
<div class="sub">{esc(report['date'])}（台灣日期）・美股{label}・更新 {esc(updated)}</div></div>
<div class="cover-body"><div class="stats">{stats}</div>
<div class="quota">今天還剩 {remaining(data, report)} 則名額</div>
<h2>本場重點<small>點標題可跳到該則</small></h2>{''.join(toc)}</div>
</section>
{''.join(sections)}
<section class="notes"><h2>資料來源與說明</h2>
<div class="box"><b>資料</b>內容與網站「美股每日新聞」同一份資料，每則的來源連結列在該則最後。</div>
<div class="box"><b>怎麼讀</b>每則開頭的標籤（利多、風險、觀察）是整則新聞偏多或偏空。標籤下方的框分開列出公司：👍 受惠是這則新聞的直接好處；⚠️ 可能受衝擊是可能被分走訂單、成本上升或估值受壓的公司；👀 連帶觀察是同族群或交易對手，影響方向還不確定。內文中的「解讀」「推論」是本站看法，不是公司或媒體說法；橘色框是風險與尚未證實的部分。</div>
{limits}{link}
<div class="disclaimer">報告更新時間：{esc(updated)}（台灣時間）<br>僅供研究參考，不構成投資建議。</div></section>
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
             f'本場 {len(report["events"])} 則：🟢 利多 {c["good"]}　🔴 風險 {c["bad"]}　⚪ 觀察 {c["watch"]}',
             '燈號是整則新聞偏多或偏空；每則下面分開列出受惠、可能受衝擊的公司。', '']
    icon = {'good': '🟢', 'bad': '🔴', 'watch': '⚪'}
    items = []
    for i, e in enumerate(report['events'], 1):
        title = ' '.join(str(e['title']).split())
        if len(title) > 90:
            title = title[:89] + '…'
        # Headline first, then who benefits and who may be hurt, each with its Chinese name.
        items.append('\n'.join([f'{i}. {icon[impact_class(e["impact"])]} {title}'] + us_companies.lines(e, icons=False)))
    # A blank line between items keeps each news item apart in LINE.
    lines += ['\n\n'.join(items), '', '📄 完整報告 PDF（含分析、圖表與來源）', pdf_url]
    text = '\n'.join(lines)
    assert len(text) <= 4900
    return text
