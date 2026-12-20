"""Run offline with python tests/broker_charts_smoke.py (Playwright + Chromium)."""

from pathlib import Path
import shutil

from playwright.sync_api import sync_playwright


ASSETS = Path(__file__).resolve().parents[1] / 'assets'
LABELS = ['2025年基期', '2035年預估']
SERIES = [
    dict(name='營收', unit='百萬元', values=[100, 200]),
    dict(name='年增率', unit='%', values=[-3, 12.25]),
]
CHARTS = [
    dict(type='bar', title='全球Edge AI硬體市場規模展望', labels=LABELS,
         values=[279, 1228], note='單位為億美元。年複合成長率為16%。'),
    dict(type='bar', labels=['北美', '歐洲'], series=[
        dict(name='2026年第2季實績', values=[1.92, 1.25]),
        dict(name='2026年第3季實績', values=[2.12, 1.52]),
    ]),
    dict(type='bar', labels=['<img src=x>', '損益兩平', 'QuarterlyEarnings' * 4],
         values=[-2.5, 0, 6.75]),
    dict(type='bar', labels=LABELS, values=[0, 0]),
    dict(type='line', labels=[f'2026年第{i}季預估' for i in range(1, 5)],
         values=[1.1, 1.2, 1.15, 1.3]),
    dict(type='stacked_bar', labels=LABELS, series=[
        dict(name='科技部門', values=[6, 7.5]),
        dict(name='非科技部門', values=[2.5, 6]),
    ]),
    dict(type='dual_axis', labels=LABELS, series=SERIES),
]


def exercise(browser, width, theme):
    page = browser.new_page(viewport=dict(width=width, height=800), locale='zh-TW',
                            is_mobile=width < 600, has_touch=width < 600)
    page.route('**/*', lambda route: route.abort())
    page.set_content(f"""<html lang="zh-TW" data-theme="{theme}">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <body><div id="reports" style="padding:16px">
        <details open class="report-details"><summary>查看完整摘要</summary>
        <div id="charts" class="report-details-body"></div></details></div></body></html>""")
    for name in ('styles.css', 'reports_v2.css', 'research_compact_ui.css'):
        page.add_style_tag(path=ASSETS / name)
    page.add_script_tag(path=ASSETS / 'broker_report_charts.js')
    render = "items => BrokerReportCharts.render('#charts', items)"
    assert page.evaluate(render, CHARTS) == len(CHARTS)
    cards = page.locator('#charts .brv-card')
    assert cards.count() == len(CHARTS)
    text = cards.first.inner_text()
    for label in [*LABELS, '279', '1,228', '億美元', '16%']:
        assert label in text, (label, text)
    assert page.locator('#charts img').count() == 0
    assert '<img src=x>' in cards.nth(2).inner_text()
    assert '-2.5' in cards.nth(2).inner_text()
    assert 'NaN' not in cards.nth(3).inner_html()
    # The whole card and scrollable areas must fit. Dots can straddle the plot edge.
    overflow = page.locator('#charts').evaluate("""root => [root, ...root.querySelectorAll('*')]
        .filter(el => el === root || el.matches('.brv-card') ||
            ['auto', 'scroll'].includes(getComputedStyle(el).overflowX))
        .filter(el => el.scrollWidth > el.clientWidth + 1)
        .map(el => [el.getAttribute('class'), el.clientWidth, el.scrollWidth])""")
    assert not overflow, (width, theme, overflow)
    trend = cards.nth(4)
    slider = trend.get_by_role('slider')
    assert '2026年第4季預估' in trend.inner_text()
    slider.press('ArrowLeft')
    assert '2026年第3季預估' in trend.inner_text() and '1.15' in trend.inner_text()
    slider.press('Home')
    assert '2026年第1季預估' in trend.inner_text() and '1.1' in trend.inner_text()
    assert '12.25' in cards.nth(6).inner_text()
    cards.nth(6).get_by_role('slider').press('Home')
    assert '-3' in cards.nth(6).inner_text() and '100' in cards.nth(6).inner_text()
    gap = dict(labels=['A', 'B', 'C'], values=[7, None, 8])
    assert page.evaluate(render, [dict(gap, type=t) for t in ('bar', 'line')]) == 2
    assert '未列示' in cards.first.inner_text()
    cards.nth(1).get_by_role('slider').press('ArrowLeft')
    assert '未列示' in cards.nth(1).inner_text()
    missing = dict(type='bar', labels=LABELS, values=[None, None])
    assert page.evaluate(render, [missing]) == 0
    assert '資料不足' in page.locator('#charts').inner_text()
    assert page.evaluate(render, CHARTS[:1]) == 1
    assert cards.count() == 1
    page.close()
    print(f'{width}px {theme} OK')


if __name__ == '__main__':
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=shutil.which('chromium'))
        for size in (320, 390, 1280):
            for mode in ('light', 'dark'):
                exercise(chromium, size, mode)
        chromium.close()
