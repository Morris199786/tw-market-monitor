"""Offline LINE menu and report links. Run python tests/personal_entry_smoke.py."""

from hashlib import sha256
import os
import shutil
from urllib.parse import urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright

from personal_views_smoke import HTML, LIFF, ORIGIN, TODAY, LAST, fixture


def card(view="fill", account="margin", day=TODAY):
    ref = sha256(f"m7-entry:{account}:{day}".encode()).hexdigest()[:24]
    return urlencode(dict(view=view, session=day, ref=ref))


def check(browser):
    page = browser.new_page(
        viewport=dict(width=390, height=844), is_mobile=True, has_touch=True,
        timezone_id="Asia/Taipei", locale="zh-TW", service_workers="block"
    )
    page.clock.set_fixed_time(TODAY + "T03:00:00Z")
    page.set_default_timeout(5000)
    errors, calls = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    accounts = []
    api = {"/api/config": dict(ready=True, liffId="fixture"), "/api/accounts": accounts}
    for mode in ("cash", "margin"):
        account, data = fixture(mode)
        account["label"] = "同名帳戶"
        accounts.append(account)
        api.update({f"/api/accounts/{mode}/{k}": v for k, v in data.items()})
    accounts.append(dict(accounts[0], id="archived", archived=True))
    sdk = LIFF

    def respond(route):
        req = route.request
        url = urlsplit(req.url)
        if req.url.startswith(ORIGIN + "/") and url.path == "/":
            return route.fulfill(content_type="text/html; charset=utf-8", body=HTML)
        if req.url == "https://static.line-scdn.net/liff/edge/2/sdk.js":
            return route.fulfill(content_type="application/javascript", body=sdk)
        if req.method != "GET" or not req.url.startswith(ORIGIN + "/") or url.path not in api:
            errors.append(req.method + " " + req.url)
            return route.abort()
        if url.path != "/api/config" and req.headers.get("authorization") != "Bearer fixture":
            errors.append("Missing authenticated owner")
        calls.append(url.path + ("?" + url.query if url.query else ""))
        return route.fulfill(json=api[url.path])

    page.route("**/*", respond)
    find = page.locator

    def open_link(query, view, mode="margin"):
        calls.clear()
        page.goto(ORIGIN + "/?" + query)
        expect(find("#app")).to_be_visible()
        expect(find("#" + view)).to_be_visible()
        expect(find("#accounts")).to_be_enabled()
        expect(find("#accounts")).to_have_value(mode)
        assert calls[:2] == ["/api/config", "/api/accounts"], calls
        assert all(c.startswith(f"/api/accounts/{mode}/") for c in calls[2:]), calls
        assert not page.evaluate("document.documentElement.scrollWidth>innerWidth")
        assert not errors, errors

    # The four menu links carry no account identifier. Retain the current default.
    for view in ("plan", "fill", "holding", "performance"):
        open_link("view=" + view, view, "cash")
        assert not any("summary=1" in c for c in calls)
    open_link(card("plan"), "plan")
    expect(find("#planout")).to_contain_text("2317")
    open_link(card("fill", "cash"), "fill", "cash")
    expect(find("#fillchoice")).to_contain_text("2317")
    open_link(urlencode({"liff.state": "/?" + card()}), "fill")
    expect(find("#fillchoice")).to_contain_text("2317")
    expect(find("#reportdate")).to_have_text(TODAY.replace("-", "/"))
    find("#accounts").select_option("cash")
    expect(find("#accounts")).to_be_enabled()
    expect(find("#fillchoice")).to_contain_text("2317")

    # The SDK may replace the URL while initializing, in either direction.
    sdk = LIFF.replace("async () => {}", "async () => history.replaceState({}, '', '/')")
    open_link(urlencode({"liff.state": "?" + card()}), "fill")
    sdk = LIFF.replace("async () => {}", f"async () => history.replaceState({{}}, '', '/?{card()}')")
    open_link("code=fixture", "fill")
    sdk = LIFF.replace("isLoggedIn: () => true", "isLoggedIn: () => false, login: o => window.loginArgs=o")
    calls.clear()
    page.goto(ORIGIN + "/?" + card() + "&next=https%3A%2F%2Funtrusted.test&state=secret")
    page.wait_for_function("window.loginArgs")
    assert page.evaluate("loginArgs.redirectUri") == ORIGIN + "/?" + card()
    assert calls == ["/api/config"]
    sdk = LIFF

    # A malformed, ambiguous, forwarded or archived card cannot open a trading page.
    for bad in (card(account="another-owner"), card(account="archived"), card(day="2026-02-30"),
                card() + "&view=plan", card() + "&ref=bad", "view=fill&account=margin", "view=manage",
                "view=fill&session=" + TODAY, "view=fill&ref=bad", "view=fill&liff.state=%3Fview%3Dplan",
                "liff.state=%2F%2Funtrusted.test%2F%3Fview%3Dfill"):
        open_link(bad, "summary", "cash")
        expect(find("#status")).to_contain_text("無法確認")
        assert not any(c.endswith("/plan") or "report=1" in c for c in calls)
    open_link(card("plan", day=LAST), "plan")
    expect(find("#status")).to_contain_text(LAST)
    expect(find("#status")).to_contain_text(TODAY)
    open_link(card(day=LAST), "ledger")
    expect(find("#ledgerdate")).to_have_value(LAST)
    expect(find("#fill")).to_be_hidden()
    expect(find("#historyadd")).to_be_enabled()
    find("#historyadd").click()
    expect(find("#historyform [name=session]")).to_have_value(LAST)
    open_link(card(day="2026-10-01"), "ledger")
    expect(find("#historyadd")).to_be_disabled()
    expect(find("#ledgerdate")).to_have_value("2026-10-01")
    find('#ledgertabs [data-kind="buy"]').click()
    expect(find("#historyadd")).to_be_disabled()
    find("#ledgerdate").select_option(LAST)
    expect(find("#historyadd")).to_be_enabled()

    # At 08:30 the prior session is still open. A later refresh checks again.
    accounts[1]["reportSession"] = LAST
    open_link(card(), "fill")
    expect(find("#reportwait")).to_contain_text("09:00")
    expect(find("#reportbody")).to_be_hidden()
    assert len(calls) == 2
    accounts[1]["reportSession"] = TODAY
    find("#reportwait button").click()
    expect(find("#fillchoice")).to_be_visible()
    accounts[1]["state"]["pending_close"] = dict(session=LAST, confirmed=True)
    open_link(card(), "fill")
    expect(find("#reportbody")).to_be_hidden()
    expect(find("#reportwait")).to_contain_text("待結算")
    open_link(card(day=LAST), "fill")
    expect(find("#pendingreport")).to_be_visible()
    expect(find("#reportentryblock")).to_be_hidden()
    del accounts[1]["state"]["pending_close"]
    api["/api/accounts/margin/plan"]["execution_session"] = LAST
    open_link(card(), "fill")
    expect(find("#reportbody")).to_be_hidden()
    expect(find("#reportwait")).to_contain_text("日期已變更")
    accounts.clear()
    page.goto(ORIGIN + "/?" + card())
    expect(find("#new")).to_be_visible()
    expect(find("#nav")).to_be_hidden()
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv("WEBKIT") else pw.chromium.launch(
            executable_path=shutil.which("chromium"))
        check(browser)
        browser.close()
        print("LINE menu, push routing, login, account isolation and day boundaries OK")
