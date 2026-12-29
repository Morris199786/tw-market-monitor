"""Offline startup regression. Run python tests/personal_launch_smoke.py with Playwright."""

import asyncio
import shutil
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect

from personal_views_smoke import HTML, LIFF, ORIGIN, TODAY, fixture


async def check(browser):
    page = await browser.new_page(viewport={"width": 320, "height": 740}, is_mobile=True,
                                  has_touch=True, service_workers="block")
    errors, calls, accounts, api = [], [], [], {}
    page.on("pageerror", lambda error: errors.append(str(error)))
    for mode in ("cash", "margin"):
        account, resources = fixture(mode)
        accounts.append(account)
        resources["performance"].update(
            revision=account["revision"], preview=False,
            inventory=dict(asOf=TODAY, positions=account["state"]["positions"], partial=False),
        )
        api.update({f"/api/accounts/{mode}/{key}": value for key, value in resources.items()})
    api["/api/config"] = dict(ready=True, liffId="fixture", pushEnabled=True)
    api["/api/accounts"] = accounts
    sdk, prices, plan = asyncio.Event(), asyncio.Event(), asyncio.Event()
    config_requested, both_requested = asyncio.Event(), asyncio.Event()
    first = True

    async def respond(route):
        nonlocal first
        req = route.request
        if req.url == ORIGIN + "/":
            return await route.fulfill(content_type="text/html; charset=utf-8", body=HTML)
        if req.url == "https://static.line-scdn.net/liff/edge/2/sdk.js":
            await sdk.wait()
            return await route.fulfill(content_type="application/javascript", body=LIFF)
        url = urlsplit(req.url)
        if req.method != "GET" or not req.url.startswith(ORIGIN + "/") or url.path not in api:
            errors.append(req.method + " " + req.url)
            return await route.abort()
        if url.path == "/api/config":
            config_requested.set()
            if first:
                first = False
                return await route.fulfill(status=503, json={})
        elif req.headers.get("authorization") != "Bearer fixture":
            errors.append("Missing LINE authentication")
        calls.append(url.path)
        if url.path.endswith("/plan") and url.query != "summary=1":
            errors.append("Overview requested an executable strategy")
        if "/cash/" in url.path:
            if all("/api/accounts/cash/" + key in calls for key in ("plan", "performance")):
                both_requested.set()
            if url.path.endswith("/performance"):
                await prices.wait()
                return await route.fulfill(status=503, json={"error": "無法讀取估值"})
            if url.path.endswith("/plan"):
                await plan.wait()
        return await route.fulfill(json=api[url.path])

    find = page.locator
    await page.route("**/*", respond)
    await page.goto(ORIGIN, wait_until="commit")
    await asyncio.wait_for(config_requested.wait(), 5)
    await expect(find("#launchstage")).to_be_visible()
    await expect(find("#app")).to_be_hidden()
    sdk.set()
    await expect(find("#launchretry")).to_be_visible()
    assert not calls
    await find("#launchretry").click()
    await asyncio.wait_for(both_requested.wait(), 5)
    await expect(find("#accounts")).to_be_enabled()
    await expect(find("#summary")).to_be_visible()
    await expect(find("#valuationbasis")).to_contain_text("更新中")
    assert not any(path.endswith("notifications") for path in calls)
    plan.set()
    await expect(find("#overviewplan")).to_contain_text("正式交易計畫")
    await expect(find("#valuationbasis")).to_contain_text("記帳價")
    # The previous account's response must not overwrite the new account or display an error.
    await find("#accounts").select_option("margin")
    await expect(find("#summary")).to_contain_text("12/16 收盤估值")
    prices.set()
    await expect(find(".exposure-target")).to_contain_text("168.75%")
    await find("#settingsopen").click()
    await expect(find("#intradaynotify")).to_be_checked()
    await expect(find("#ranknotify")).to_be_enabled()
    await expect(find("#status")).to_be_empty()
    assert not errors, errors
    await page.close()


async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(executable_path=shutil.which("chromium"))
        await check(browser)
        await browser.close()
        print("LINE startup, retry, progressive overview and account switch OK")


if __name__ == "__main__":
    asyncio.run(main())
