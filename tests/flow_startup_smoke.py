"""Run with python tests/flow_startup_smoke.py (Playwright + Chromium).

Serve the checkout from memory only. Opening 籌碼日報 must not start large
downloads for unrelated pages, but those pages must still load on demand.
"""

from datetime import datetime
import json
from pathlib import Path
from zoneinfo import ZoneInfo
import shutil
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect


ROOT = Path(__file__).resolve().parents[1]
DEFERRED = {
    "marketMonitor": ("market_monitor.json", "monitor-breadth-2008-2023.json", "monitor-funds-2008-2023.json"),
    "marginLending": ("margin_lending.json",),
    "ai": ("ai_m7_benchmarks.json",),
    "selfReports": ("shared_financial_v1.json",),
    "reports": ("report_company_registry.json", "business_reports.json", "business_reports_ai.json"),
}


def check_sector_scroll(page, count):
    card = page.locator(".af-sectors")
    listing = card.locator(".af-sector-list")
    visible = card.locator(".af-sector-range")
    more = card.locator("[data-sector-more]")
    initial = f"1–6 / {count}"
    expect(card.locator(".af-sector-nav")).to_be_visible()
    expect(listing).to_have_css("scrollbar-width", "none")
    thumb = card.locator(".af-sector-rail i")
    expect(thumb).to_be_visible()
    start = thumb.evaluate("el => getComputedStyle(el).transform")
    expect(visible).to_have_text(initial)
    expect(more).to_contain_text("看更多")
    more.click()
    expect(visible).not_to_have_text(initial)
    expect(listing).not_to_have_js_property("scrollTop", 0)
    expect(thumb).not_to_have_css("transform", start)

    # Changing sort starts at the first row even if the list was scrolled.
    card.locator("[data-comparison-sort=trust]").click()
    expect(listing).to_have_js_property("scrollTop", 0)
    expect(visible).to_have_text(initial)
    listing.evaluate("el => el.scrollTop = el.scrollHeight")
    expect(visible).to_contain_text(f"–{count} / {count}")
    expect(more).to_contain_text("回到頂端")
    more.click()
    expect(listing).to_have_js_property("scrollTop", 0)
    expect(visible).to_have_text(initial)
    expect(more).to_contain_text("看更多")
    card.locator("[data-reset-comparison]").click()


def check_comparison_sort(page):
    card = page.locator(".af-sectors")
    rows = card.locator(".af-sector-list .af-sector")
    original = rows.all_text_contents()
    columns = [("total", "納入檔數"), ("trust", "投信高強度"),
               ("watch", "投信觀察"), ("foreign", "外資高強度")]
    for index, (key, label) in enumerate(columns, start=2):
        button = card.locator(f"button[data-comparison-sort={key}]")
        expect(button).to_contain_text(label)
        cells = card.locator(f".af-sector-list .af-sector > :nth-child({index})")
        values = cells.all_text_contents()
        counts = [v for v in values if v != "—"]
        assert counts, label
        for descending in (True, False):
            button.click()
            expect(button).to_have_attribute("aria-pressed", "true")
            expect(button).to_have_accessible_name(
                f"{label}，目前由多到少，按檔數由少到多排序" if descending else
                f"{label}，目前由少到多，按檔數由多到少排序")
            ordered = sorted(counts, key=lambda v: int(v.replace(",", "")), reverse=descending)
            assert cells.all_text_contents() == ordered + ["—"] * values.count("—"), (key, descending)
    card.locator("[data-reset-comparison]").click()
    assert rows.all_text_contents() == original


def exercise(browser):
    page = browser.new_page(viewport={"width": 390, "height": 850}, locale="zh-TW", is_mobile=True)
    requests, errors = set(), []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def serve(route):
        url = urlsplit(route.request.url)
        path = (ROOT / (url.path.lstrip("/") or "index.html")).resolve()
        if url.hostname != "market.test" or not path.is_relative_to(ROOT) or not path.is_file():
            route.fulfill(status=404, body="")
            return
        if path.suffix == ".json":
            requests.add(path.name)
        route.fulfill(path=path)

    page.route("**/*", serve)
    page.goto("https://market.test/?page=flows", wait_until="networkidle")
    page.locator("#buyRows tr").first.wait_for()
    # Existing visitors can have a cached snapshot from the same close without sector returns.
    snapshot = json.loads((ROOT / "data/advanced_flows.json").read_text())
    previous = dict(snapshot)
    del previous["sectorReturns5d"]
    page.evaluate("data => window.flowCache.save('./data/advanced_flows.json', data)", previous)
    page.locator('#flowMode [data-mode="advanced"]').click()
    page.locator("#afResults").wait_for()
    # Check after deferred callbacks too, not just at DOMContentLoaded.
    page.wait_for_load_state("networkidle")
    assert "institutional_compact.json" in requests
    assert "advanced_flows.json" in requests
    assert requests.isdisjoint({"stock_detail.json", "master.json", "institutional.json", "flow_history.json"})
    end = snapshot["as_of_date"]
    updated = datetime.fromisoformat(snapshot["updated_at"]).astimezone(ZoneInfo("Asia/Taipei"))
    q = page.locator
    expect(q("#flowDate")).to_have_attribute("data-date", end)
    expect(q(".af-asof")).to_contain_text(f"籌碼截至 {end}")
    expect(q(".af-asof")).to_contain_text(f"最後更新 {updated:%m/%d %H:%M}")
    expect(q(".af-scope button")).to_have_count(2)
    expect(q(".af-scope [data-scope=all]")).to_have_text("全台股")

    # In portrait tablet view the comparison spans the full row. Its four
    # counts should share the space and stay aligned with the scrollable rows.
    page.set_viewport_size({"width": 894, "height": 1166})
    first_sector = q(".af-sector-list [data-sector]").first
    name = first_sector.get_attribute("data-sector")
    included = sum(name in row["sectors"] for row in snapshot["rows"])
    expect(first_sector.locator("span:nth-child(2)")).to_have_text(str(included))
    assert q(".af-sectors").evaluate("""card => {
        const [head, row] = card.querySelectorAll('.af-sector');
        const rect = el => el.getBoundingClientRect();
        const center = el => rect(el).left + rect(el).width / 2;
        return rect(head.children[0]).width < card.clientWidth / 3 &&
            [...head.children].slice(1).every((cell, i) =>
                Math.abs(center(cell) - center(row.children[i+1])) < 1);
    }""")
    count = len(snapshot["sectorNames"])
    check_sector_scroll(page, count)
    # Comparison sorting must leave the summary and stock search intact.
    summary = q(".af-highlights").all_text_contents()
    q('[data-filter="group"]').select_option("all")
    search = q("#advancedFlows input[type=search]")
    ticker = q("#afResults [data-stock]").first.get_attribute("data-stock")
    search.fill(ticker)
    check_comparison_sort(page)
    expect(search).to_have_value(ticker)
    expect(q('[data-filter="group"]')).to_have_value("all")
    assert q(".af-highlights").all_text_contents() == summary
    search.fill("")
    page.set_viewport_size({"width": 390, "height": 850})

    q("#advancedFlows [data-scope=custom]").click()
    dialog = q('dialog[aria-label="自選族群"]')
    expect(dialog.locator("input:checked")).to_have_count(count)
    expect(dialog.locator(".af-return-header")).to_contain_text("近 5 日漲跌幅")
    changes = snapshot["sectorReturns5d"]
    expected = sorted(snapshot["sectorNames"], key=lambda name: (
        changes[name] is None, -(changes[name] or 0)))
    labels = dialog.locator(".af-checks label")
    assert labels.locator("input").evaluate_all("boxes => boxes.map(b => b.value)") == expected
    assert labels.locator("b").all_text_contents() == [
        "—" if value is None else f"{value:+.2f}%" if value else "0.00%"
        for value in (changes[name] for name in expected)
    ]
    assert requests.isdisjoint({"stock_detail.json", "flow_history.json"})
    dialog.locator("[data-clear]").click()
    expect(dialog.locator("input:checked")).to_have_count(0)
    expect(dialog.locator("[data-apply]")).to_be_disabled()
    dialog.locator("[data-select-all]").click()
    expect(dialog.locator("input:checked")).to_have_count(count)
    dialog.locator("[data-apply]").click()
    q("#afThreshold").select_option("0.5")
    expect(q(".af-comparison-rule")).to_contain_text("0.5%")
    q("[data-watch-help]").click()
    expect(q("dialog.af-watch-help")).to_contain_text("高強度")
    expect(q("dialog.af-watch-help")).to_contain_text("0.5%")
    expect(q("dialog.af-watch-help")).to_contain_text("大於 0%")
    page.keyboard.press("Escape")
    q("#afThreshold").select_option("1")
    q('[data-filter="group"]').select_option("all")
    q("#afResults [data-pace]").first.click()
    expect(q("dialog.af-pace-help")).to_contain_text("近 5 日淨買超 ÷ 近 20 日淨買超")
    page.keyboard.press("Escape")
    q("#afResults [data-stock]").first.click()
    q('#stockDetailModal [data-detail-tab="flow"]').click()
    expect(q("#stockDetailSubtitle")).to_contain_text(end)
    expect(q(".stock-flow-table tbody tr")).to_have_count(20)
    expect(q(".stock-flow-table tbody tr").first.locator("td").first).to_have_text(end[5:].replace("-", "/"))
    assert "flow_history.json" in requests
    assert "stock_detail.json" not in requests
    page.keyboard.press("Escape")

    # The market feed and per-stock series must be lazy and cover non-heatmap stocks.
    assert "market_flows.json" not in requests
    assert not any(name.startswith("market_flow_history_") for name in requests)
    full = json.loads((ROOT / "data/market_flows.json").read_text())
    assert full["dates"] == snapshot["dates"]
    tracked = {r["ticker"] for r in snapshot["rows"] + snapshot["excluded"]}
    extra = next(r for r in full["rows"] if r["ticker"] not in tracked)
    extras = [r for r in full["excluded"] if 0 < r["availableDays"] < 20]
    q(".af-scope [data-scope=all]").click()
    expect(q("#advancedFlows")).to_have_attribute("data-universe", "all")
    expect(q(".af-meta")).to_contain_text(
        f'納入 {len(full["rows"]):,} / {len(full["rows"]) + len(full["excluded"]):,} 檔')
    expect(q(".af-exchange")).to_have_count(2)
    expect(q(".af-sector-nav")).to_be_hidden()
    check_comparison_sort(page)
    assert "market_flows.json" in requests
    assert not any(name.startswith("market_flow_history_") for name in requests)
    expect(q("#afResults tbody tr")).to_have_count(50)
    first = q("#afResults [data-stock]").first.get_attribute("data-stock")
    q('[data-af-page="1"]').click()
    assert q("#afResults [data-stock]").first.get_attribute("data-stock") != first
    for entry in [extra] + extras[:1]:
        ticker = entry["ticker"]
        search.fill(ticker)
        expect(q("#afResults tbody tr")).to_have_count(1)
        expect(q("#afResults")).to_contain_text(entry["name"])
        if "availableDays" in entry:
            expect(q("#afResults")).to_contain_text(f'{entry["availableDays"]} / 20 日')
            expect(q("#afResults [data-pace]")).to_have_count(0)
        q(f'#afResults [data-stock="{ticker}"]').click()
        expect(q(".stock-flow-table tbody tr")).to_have_count(20)
        expect(q("#stockDetailSubtitle")).to_contain_text(end)
        assert f"market_flow_history_{ticker[-1]}.json" in requests
        page.keyboard.press("Escape")
    q(".af-scope [data-scope=custom]").click()
    dialog.locator("[data-apply]").click()
    expect(q("#advancedFlows")).to_have_attribute("data-universe", "custom")
    expect(q(".af-sector-list [data-sector]")).to_have_count(count)
    first_sector.click()
    expect(q(".af-sector-list [data-sector]")).to_have_count(1)
    expect(q(".af-sector-nav")).to_be_hidden()
    expect(q(".af-sector-rail")).to_be_hidden()

    for destination, files in DEFERRED.items():
        assert requests.isdisjoint(files), (destination, requests.intersection(files))
        page.evaluate("destination => page(destination)", destination)
        page.wait_for_function(
            """files => {
                const paths = performance.getEntriesByType('resource').map(r => new URL(r.name).pathname);
                return files.every(file => paths.some(path => path.endsWith('/' + file)));
            }""", arg=list(files), timeout=15000,
        )
    page.wait_for_load_state("networkidle")
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"), args=["--no-sandbox"])
        exercise(browser)
        browser.close()
