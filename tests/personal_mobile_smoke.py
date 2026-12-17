"""Run with python tests/personal_mobile_smoke.py (Playwright + Chromium).

Uses the real LIFF HTML with a local fake account. All requests are intercepted.
Set SCREENSHOTS to a directory to capture each step for manual review.
"""

import os
from pathlib import Path
import shutil
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


HTML = (Path(__file__).resolve().parents[1] / 'personal/public/index.html').read_text()
ORIGIN = 'https://personal.test'
SESSION, MISSED, CLOSED = '2026-12-16', '2026-12-15', '2026-12-14'
LIFF = """window.liff = {
  init: async () => {}, isLoggedIn: () => true, getIDToken: () => 'fixture'
};"""


def exercise(browser, width, *, settle_only=False):
    context = browser.new_context(
        service_workers='block', timezone_id='Asia/Taipei', locale='zh-TW',
        viewport={'width': width, 'height': 800}, is_mobile=width < 600, has_touch=width < 600,
    )
    page = context.new_page()
    page.set_default_timeout(4000)
    page.clock.set_fixed_time('2026-12-16T03:00:00Z')
    errors, posts, rows = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    state = dict(mode='cash', positions=[], cash=500000, contributions=500000,
                 receivables=0, realized=0, last_close=CLOSED)
    account = dict(id='sample', mode='cash', label='測試現金帳戶', tracking='manual',
                   enabled=True, reportSession=SESSION, revision=1, state=state)
    order = dict(side='buy', ticker='2330', name='台積電', shares=200,
                 price=410, limit_price=410, reference_price=400, gross=82000)
    plan = dict(execution_session=SESSION, signal_date=MISSED, score=40, target=100,
                model_version='F-H2.5', orders=[order], projected=dict(cash=417967),
                progress=[dict(order, remaining=200, filled=0)], locked=False, referenceOnly=True,
                referenceNote=f'{MISSED} 尚未結算（上次結算 {CLOSED}）。'
                              '依已登錄持股與現金試算，未登錄的成交未計入。請先核對帳務。')
    preview = dict(cashBefore=500000, cashAfter=475680, stockBefore=0, stockAfter=24300,
                   holdingsBefore=0, holdingsAfter=1, equityBefore=500000, equityAfter=499980,
                   returnBefore=0, returnAfter=0, realizedBefore=0, realizedAfter=0,
                   unrealizedBefore=0, unrealizedAfter=0)

    def mock(route):
        req = route.request
        url = urlsplit(req.url)
        if req.url == ORIGIN + '/':
            return route.fulfill(content_type='text/html; charset=utf-8', body=HTML)
        if req.url == 'https://static.line-scdn.net/liff/edge/2/sdk.js':
            return route.fulfill(content_type='text/javascript', body=LIFF)
        if req.url.startswith(ORIGIN + '/api/'):
            if req.method == 'GET':
                caught_up = state['last_close'] == MISSED
                responses = {
                    '/api/config': dict(ready=True, liffId='fixture', pushEnabled=True),
                    '/api/accounts': [account],
                    '/api/accounts/sample/names': {'2330': '台積電'},
                    '/api/accounts/sample/opening': dict(session=SESSION, price=None),
                    '/api/accounts/sample/intraday-notifications': dict(ready=True, enabled=False),
                    '/api/accounts/sample/rank-notifications': dict(ready=True, enabled=False),
                    '/api/accounts/sample/ledger': rows,
                    '/api/accounts/sample/history': dict(
                        sessions=[MISSED, CLOSED], available=True,
                        unsettled=[] if caught_up else [MISSED], catchUp=None if caught_up else MISSED
                    ),
                    '/api/accounts/sample/plan': (
                        dict(execution_session=SESSION, noPlan=True, orders=[])
                        if 'report=1' in url.query else plan
                    ),
                }
                if url.path in responses:
                    return route.fulfill(json=responses[url.path])
            if req.method == 'POST' and url.path == '/api/accounts/sample/history':
                body = req.post_data_json
                posts.append(body)
                if body.get('operation') == 'settle':
                    if body.get('preview'):
                        return route.fulfill(json=dict(
                            preview, cashAfter=500000, stockAfter=0, holdingsAfter=0, equityAfter=500000
                        ))
                    if body.get('confirmed'):
                        account['revision'] += 1
                        state['last_close'] = body['session']
                        return route.fulfill(json=account)
                if body.get('preview'):
                    return route.fulfill(json=preview)
                if body.get('confirmed'):
                    account['revision'] += 1
                    state.update(cash=475680, positions=[dict(
                        ticker='2330', shares=243, mark=100, entry_date=MISSED,
                        cost_basis=24320, principal=0, interest=0,
                    )])
                    rows.append(dict(id=body['requestId'], revision=account['revision'],
                                     kind='buy', payload=body['fill']))
                    return route.fulfill(json=account)
        errors.append(req.method + ' ' + req.url)
        route.abort()

    def check(name):
        assert not errors, errors
        overflow = page.evaluate('document.documentElement.scrollWidth - innerWidth')
        assert overflow <= 1, f'{width}px {name}: horizontal overflow {overflow}px'
        if directory := os.environ.get('SCREENSHOTS'):
            folder = Path(directory)
            folder.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=folder / f'{width}-{name}.png', full_page=True)

    context.route('**/*', mock)
    page.goto(ORIGIN)
    find = page.locator
    expect(find('#overviewplan')).to_contain_text('參考')
    check('overview')
    find('button[data-view=plan]').click()
    expect(find('#planout .reference-note')).to_be_visible()
    expect(find('#planout')).to_contain_text('2330')
    expect(find('#planout')).to_contain_text('200 股')
    expect(find('#planout')).not_to_contain_text('正式交易計畫')
    expect(find('#planout .order-foot button')).to_have_count(0)
    check('strategy')
    find('button[data-view=fill]').click()
    expect(find('#quickhistory')).to_be_enabled()
    expect(find('#fillstatus')).not_to_be_empty()
    expect(find('#fillstatus')).not_to_contain_text('讀取')
    expect(find('#reconcileclose')).to_be_disabled()
    if settle_only:
        find('#gapnotice').get_by_role('button', name='核對並補結算').click()
        expect(find('#settleform')).to_contain_text('目前查無當日成交')
        check('settle')
        find('#settleform').get_by_role('button', name='當日無成交，預覽結算').click()
        expect(find('#historyconfirm')).to_have_text('確認補結算')
        assert len(posts) == 1 and posts[0]['preview'] and state['last_close'] == CLOSED
        check('settle-review')
        find('#historyconfirm').click()
        expect(find('#status')).to_contain_text('已補結算')
        assert len(posts) == 2 and posts[1]['confirmed'] and not rows
        assert all(p['operation'] == 'settle' and p['session'] == MISSED and 'fill' not in p
                   for p in posts)
        assert posts[0]['requestId'] == posts[1]['requestId'] and state['last_close'] == MISSED
        expect(find('#ledgernotice')).to_be_empty()
        check('settled')
        context.close()
        print(f'{width}px no-fill settlement OK')
        return
    check('fill')
    find('#manualbuy').click()
    find('#manualticker').fill('2330')
    expect(find('#fillunit')).to_have_value('1')
    find('#fillquantity').fill('243')
    find('#fillform [name=price]').fill('100')
    expect(find('#fillestimate')).to_contain_text('24,300')
    find('#fillunit').select_option('1000')
    expect(find('#fillquantity')).to_have_value('0.243')
    expect(find('#fillestimate')).to_contain_text('24,300')
    check('today')
    find('#planfill').click()
    expect(find('#fillform')).to_be_hidden()
    find('#quickhistory').click()
    form = find('#historyform')
    expect(form).to_be_visible()
    expect(form.locator('[name=session]')).to_have_value(MISSED)
    form.locator('[name=session]').select_option(CLOSED)
    expect(find('#historydetail')).to_contain_text('已結算')
    form.locator('[name=session]').select_option(MISSED)
    expect(find('#historydetail')).to_contain_text('仍須結算')
    form.locator('[name=ticker]').fill('2330')
    expect(find('#historyunit')).to_have_value('1')
    shares = form.locator('[name=shares]')
    shares.fill('0.5')
    assert not shares.evaluate('input => input.validity.valid')
    shares.fill('243')
    find('#historyunit').select_option('1000')
    expect(shares).to_have_value('0.243')
    find('#historyunit').select_option('1')
    expect(shares).to_have_value('243')
    form.locator('[name=price]').fill('100')
    form.locator('[name=side]').select_option('sell')
    form.locator('summary').click()
    tax, fee = form.locator('[name=tax]'), form.locator('[name=fee]')
    tax.fill('-1')
    fee.fill('99')
    form.locator('summary').click()
    form.locator('[name=side]').select_option('buy')
    expect(tax).to_be_disabled()
    expect(tax).to_have_value('')
    expect(fee).to_have_value('')
    check('backfill')
    form.locator('button[type=submit]').click()
    expect(find('#historypreview')).to_contain_text('確認補登')
    check('review')
    find('#historyback').click()
    expect(shares).to_have_value('243')
    expect(form.locator('[name=session]')).to_have_value(MISSED)
    assert len(posts) == 1 and posts[0]['preview'] and not rows
    find('#historycancel').click()
    expect(find('#historyeditor')).to_be_hidden()
    assert not rows

    find('#historyadd').click()
    form.locator('[name=session]').select_option(MISSED)
    form.locator('[name=ticker]').fill('2330')
    shares.fill('243')
    form.locator('[name=price]').fill('100')
    form.locator('button[type=submit]').click()
    find('#historypreview').get_by_role('button', name='確認補登').click()
    expect(find('#ledgerout')).to_contain_text('2330')
    expect(find('#ledgerout')).to_contain_text('243 股')
    assert len(posts) == 3 and len(rows) == 1
    assert posts[1]['preview'] and posts[2]['confirmed']
    assert posts[1]['requestId'] == posts[2]['requestId']
    fill = rows[0]['payload']
    assert posts[1]['fill'] == fill and fill['session'] == MISSED and fill['ticker'] == '2330'
    assert fill['side'] == 'buy' and fill['price'] == 100 and fill['shares'] == 243
    check('ledger')
    find('#ledgerout [aria-label="修改 2330"]').click()
    expect(find('#historyunit')).to_have_value('1')
    expect(shares).to_have_value('243')
    expect(form.locator('[name=session]')).to_be_disabled()
    find('#historycancel').click()
    find('#historyadd').click()
    form.locator('[name=ticker]').fill('2330')
    shares.fill('243')
    form.locator('[name=price]').fill('100')
    form.locator('button[type=submit]').click()
    expect(find('#historypreview')).to_contain_text('重複')
    find('#historycancel').click()
    assert len(posts) == 4 and posts[-1]['preview'] and len(rows) == 1
    context.close()
    print(f'{width}px OK')


if __name__ == '__main__':
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=shutil.which('chromium'))
        for size in (320, 390, 1280):
            exercise(chromium, size)
            exercise(chromium, size, settle_only=True)
        chromium.close()
