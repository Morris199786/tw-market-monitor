"""Offline iPhone shortcut launch. Run python tests/personal_shortcut_smoke.py (WEBKIT=1 for WebKit)."""

from collections import Counter
import json
import os
import re
import shutil
from urllib.parse import urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright

from personal_entry_smoke import card
from personal_views_smoke import HTML, ORIGIN, TODAY, fixture


CONFIG, ACCOUNTS = "/api/config", "/api/accounts"
SDK = """window.auth = []; window.inits = 0;
window.liff = {
    init: async () => {
        if (++window.inits === 1 && options.fail === 'init') throw new TypeError('network');
    },
    isInClient: () => options.inClient,
    isLoggedIn: () => options.loggedIn,
    getIDToken: () => options.token,
    logout() { auth.push('logout'); options.loggedIn = false; },
    login({redirectUri}) { auth.push(redirectUri); }
};"""


def check(browser):
    account, resources = fixture("margin")
    api = {CONFIG: dict(ready=True, liffId="fixture"), ACCOUNTS: [account]}
    api.update({f"{ACCOUNTS}/margin/{key}": value for key, value in resources.items()})
    errors = []

    def launch(*, query="", in_client=False, token="fixture", fail=ACCOUNTS, status=401, once=False):
        page = browser.new_page(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True,
                                service_workers="block", timezone_id="Asia/Taipei", locale="zh-TW")
        page.set_default_timeout(5000)
        page.clock.set_fixed_time(TODAY + "T03:00:00Z")
        page.on("pageerror", lambda e: errors.append(str(e)))
        options = dict(inClient=in_client, loggedIn=True, token=token, fail=fail)
        calls = Counter()

        def respond(route):
            request = route.request
            path = urlsplit(request.url).path
            if request.method == "GET" and request.url == "https://static.line-scdn.net/liff/edge/2/sdk.js":
                calls["sdk"] += 1
                if options["fail"] == "sdk" and calls["sdk"] == 1:
                    return route.abort()
                script = "const options = " + json.dumps(options) + ";\n" + SDK
                return route.fulfill(content_type="application/javascript", body=script)
            if request.method != "GET" or not request.url.startswith(ORIGIN + "/"):
                errors.append(request.method + " " + request.url)
                return route.abort()
            if path == "/":
                return route.fulfill(content_type="text/html; charset=utf-8", body=HTML)
            if path not in api:
                errors.append(path)
                return route.abort()
            if request.headers.get("authorization") != (None if path == CONFIG else "Bearer fixture"):
                errors.append("Incorrect credential scope for " + path)
            calls[path] += 1
            if path == options["fail"] and (not once or calls[path] == 1):
                if status == "network":
                    return route.abort()
                message = "invalid LINE session" if status == 401 else "private upstream details"
                return route.fulfill(status=status, json=dict(error=message))
            return route.fulfill(json=api[path])

        page.route("**/*", respond)
        page.goto(ORIGIN + "/" + ("?" + query if query else ""))
        return page, calls, options

    def retry_screen(page, hint):
        expect(page.locator("#launchretry")).to_be_visible()
        expect(page.locator("#launchretry")).to_be_enabled()
        expect(page.locator("#app")).to_be_hidden()
        expect(page.locator("#status")).to_contain_text(re.compile(hint))
        assert "private upstream details" not in page.locator("body").inner_text()
        assert page.evaluate("auth") == [], "unexpected login or logout"

    # A transient public config or authenticated list read should heal without user interaction.
    for endpoint in (CONFIG, ACCOUNTS):
        for status in ("network", 503):
            page, calls, _ = launch(fail=endpoint, status=status, once=True)
            expect(page.locator("#summary")).to_be_visible()
            assert calls[endpoint] == 2, calls
            assert page.evaluate("auth") == []
            page.close()

    # A sustained outage ends at an actionable error, not a logout or infinite retry.
    page, calls, options = launch(status=503)
    retry_screen(page, "帳戶|連線|驗證|服務")
    assert 2 <= calls[ACCOUNTS] <= 3, calls
    options["fail"] = None
    page.locator("#launchretry").tap()
    expect(page.locator("#summary")).to_be_visible()
    assert page.evaluate("auth") == []
    page.close()

    # Keep the report and date, without forwarding arbitrary parameters to the login callback.
    target = ORIGIN + "/?" + card()
    query = urlencode({"liff.state": "?" + card(), "next": "https://other.test", "state": "discard"})
    page, calls, options = launch(query=query)
    page.wait_for_function("auth.length >= 2")
    assert page.evaluate("auth") == ["logout", target]
    assert calls[ACCOUNTS] == 1
    # Also catch SDKs that remove the callback query before app startup.
    page.goto(target)
    retry_screen(page, "LINE|登入|驗證")
    # A failed callback must stop even when the SDK still believes the session is active.
    page.goto(target + "&code=fixture&state=discard")
    retry_screen(page, "LINE|登入|驗證")
    fallback = page.locator("#launchline")
    expect(fallback).to_be_visible()
    expect(fallback).to_have_attribute("href", "https://liff.line.me/fixture?" + card())
    options["loggedIn"] = False
    page.goto(target + "&error=access_denied&state=discard")
    retry_screen(page, "LINE|登入|驗證")
    expect(fallback).to_have_attribute("href", "https://liff.line.me/fixture?" + card())
    page.locator("#launchretry").tap()
    page.wait_for_function("auth.length > 0")
    assert page.evaluate("auth") == [target]
    page.close()

    # A dropped initial SDK download can recover without reloading the page.
    page, calls, _ = launch(fail="sdk")
    expect(page.locator("#summary")).to_be_visible()
    assert calls["sdk"] == 2 and calls[ACCOUNTS] == 1
    page.close()

    # Retry a failed SDK connection once, but never replay an OAuth callback.
    page, calls, _ = launch(fail="init")
    expect(page.locator("#summary")).to_be_visible()
    assert page.evaluate("inits") == 2 and calls[ACCOUNTS] == 1
    assert page.evaluate("auth") == []
    page.close()
    page, calls, options = launch(fail="init", query="code=fixture&state=discard&view=plan")
    retry_screen(page, "LINE|登入|驗證")
    assert page.evaluate("inits") == 1 and calls[ACCOUNTS] == 0
    options["fail"] = None
    page.locator("#launchretry").tap()
    expect(page.locator("#plan")).to_be_visible()
    assert page.url == ORIGIN + "/?view=plan"
    page.close()

    # No ID token must never turn into a request authenticated as 'Bearer null'.
    page, calls, options = launch(token=None, fail=None)
    page.wait_for_function("auth.length >= 2")
    assert page.evaluate("auth") == ["logout", ORIGIN + "/"]
    assert calls[ACCOUNTS] == 0
    options["token"] = "fixture"
    page.goto(ORIGIN + "/?code=fixture&state=discard")
    expect(page.locator("#summary")).to_be_visible()
    assert page.evaluate("auth") == []
    page.close()

    # LINE manages its own session. Never invoke external browser login/logout inside LIFF.
    page, calls, _ = launch(in_client=True)
    retry_screen(page, "LINE|登入|驗證")
    expect(page.locator("#launchline")).to_be_hidden()
    assert calls[ACCOUNTS] == 1
    page.close()
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv("WEBKIT") else pw.chromium.launch(
            executable_path=shutil.which("chromium"))
        check(browser)
        browser.close()
        print("Shortcut recovery, bounded login, safe report routing and transient failures OK")
