"""Offline LIFF walkthrough. Run: SCREENSHOTS=out python tests/personal_views_smoke.py

Requires Playwright and Chromium. The browser receives only local fixture data.
"""

import os
from pathlib import Path
import shutil
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


HTML = (Path(__file__).resolve().parents[1] / 'personal/public/index.html').read_text()
ORIGIN = 'https://personal.test'
TODAY, LAST = '2026-12-16', '2026-12-15'
NAMES = {'2330': '台積電', '2317': '鴻海', '2454': '聯發科', '0050': '元大台灣50',
         '3711': '日月光投控', '6669': '緯穎'}
LIFF = """window.liff = {init: async () => {}, isLoggedIn: () => true,
  getIDToken: () => 'fixture', getFriendship: async () => ({friendFlag:true})};"""


def fixture(mode):
    margin = mode == 'margin'
    capital = 90_000_000 if margin else 150_000_000
    positions = []
    for ticker, shares, mark, cost in [
        ('2330', 42000 if margin else 42143, 1580, 1210),
        ('2454', 10000, 1805, 1975),
        ('3711', 83000, 286.5, 235.5),
        ('0050', 100000, 77.6, 79.1),
    ]:
        debt = shares * cost * .6 if margin and ticker != '0050' else 0
        positions.append(dict(ticker=ticker, name=NAMES[ticker], shares=shares, mark=mark,
                              cost_basis=shares * cost, entry_date='2026-12-02',
                              principal=debt, interest=debt * .002))
    cash = 35_862_123
    stock = sum(p['mark'] * p['shares'] for p in positions)
    interest = sum(p['interest'] for p in positions)
    equity = cash + stock - sum(p['principal'] for p in positions) - interest
    pnl = equity - capital - stock + sum(p['cost_basis'] for p in positions) + interest
    unit = equity / capital
    curve = []
    peak = 0
    for day, ratio, bench in [(1, .12, .5), (2, .21, .6), (3, -.32, -.5), (4, .23, .2),
                              (7, .51, 1.2), (8, .87, 1.4), (9, .52, .8), (10, .71, .9),
                              (11, .96, 1.7), (14, .83, 1.6), (15, 1, 2.3)]:
        gain = ratio * (unit - 1)
        peak = max(peak, gain)
        curve.append({'session': f'2026-12-{day:02}', 'equity': capital * (1 + gain),
                      'return': 100 * gain, 'benchmarkReturn': bench, 'exposure': stock / equity * 100,
                      'drawdown': 100 * ((1 + gain) / (1 + peak) - 1)})
    perf = dict(unit=unit, curve=curve, mdd=min(p['drawdown'] for p in curve) / 100)
    state = dict(mode=mode, cash=cash, positions=positions, receivables=0, contributions=capital,
                 realized=pnl, last_close=LAST, performance=perf)
    account = dict(id=mode, mode=mode, label='主要融資' if margin else '長期現金',
                   revision=8, tracking='manual', enabled=True, pushSlot='both',
                   reportSession=TODAY, state=state)
    qty = 120000 if margin else 120500
    ask = 199 if margin else 203.5
    orders = [
        dict(side='sell', ticker='2454', shares=10000, price=1805, reason='exit'),
        dict(side='buy', ticker='2317', shares=qty, reference_price=199, price=ask,
             limit_price=None if margin else ask, reason='entry',
             reason_detail=dict(code='core_replacement', rank=2)),
    ]
    for order in orders:
        order.update(name=NAMES[order['ticker']], gross=order['shares'] * order['price'])
    progress = [dict(orders[0], remaining=9000, filled=1000, averagePrice=1820),
                dict(orders[1], remaining=qty, filled=0)]
    plan = dict(model_version='VC-P2' if margin else 'F-H2.5', mode=mode, orders=orders,
                progress=progress, execution_session=TODAY, signal_date=LAST, score=41.25,
                rebound=dict(date=LAST, state='watch'), target=168.75 if margin else 99.17,
                projected=dict(cash=cash + orders[0]['gross'] - qty * ask),
                locked=True, revision=8, market_level=1)
    trade = dict(id='sale', revision=8, kind='sell',
                 payload=dict(ticker='2454', session=TODAY, shares=1000, price=1820, side='sell'))
    valuation = dict(equity=equity, realized=pnl, stock=stock, interest=interest)
    return account, {
        'plan': plan, 'ledger': [trade], 'names': NAMES,
        'intraday-notifications': dict(ready=True, enabled=margin),
        'profile': dict(label=account['label'], initialCapital=capital, capitalEditable=False),
        'history': dict(available=True, sessions=[LAST], unsettled=[], catchUp=None),
        'opening': dict(price=199, session=TODAY),
        'performance': dict(valuation=valuation, performance=perf, contributions=capital, asOf=LAST),
    }


def walk(browser, width, height, failures):
    mobile = width < 600
    context = browser.new_context(
        viewport=dict(width=width, height=height), is_mobile=mobile, has_touch=mobile,
        service_workers='block', locale='zh-TW', timezone_id='Asia/Taipei',
    )
    page = context.new_page()
    page.clock.set_fixed_time('2026-12-16T03:00:00Z')
    page.set_default_timeout(4000)
    page.on('pageerror', lambda error: failures.append(f'{width}px: {error}'))
    accounts = []
    api = {'/api/config': dict(ready=True, pushEnabled=True, liffId='fixture'),
           '/api/accounts': accounts}
    for mode in ['cash', 'margin']:
        account, resources = fixture(mode)
        accounts.append(account)
        api.update({f'/api/accounts/{mode}/{key}': value for key, value in resources.items()})

    def respond(route):
        req = route.request
        path = urlsplit(req.url).path
        if req.url == ORIGIN + '/':
            return route.fulfill(content_type='text/html; charset=utf-8', body=HTML)
        if req.url == 'https://static.line-scdn.net/liff/edge/2/sdk.js':
            return route.fulfill(content_type='text/javascript', body=LIFF)
        if req.method == 'GET' and req.url.startswith(ORIGIN + '/') and path in api:
            return route.fulfill(json=api[path])
        failures.append(f'Unexpected request {req.method} {req.url}')
        route.abort()

    find = page.locator
    context.route('**/*', respond)
    page.goto(ORIGIN)
    expect(find('#app')).to_be_visible()
    selector = find('#accounts')

    def navigate(view):
        tab = find(f'#nav [data-view="{view}"]')
        tab.click()
        expect(tab).to_have_attribute('aria-pressed', 'true')
        expect(selector).to_be_enabled()
        page.evaluate('window.scrollTo(0, 0)')

    def inspect(view):
        name = f'{width}-{mode}-{view}'
        overflow = page.evaluate('document.documentElement.scrollWidth - innerWidth')
        if overflow > 1:
            failures.append(f'{name} overflows viewport by {overflow}px')
        if directory := os.environ.get('SCREENSHOTS'):
            target = Path(directory)
            target.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=target / (name + '.png'), animations='disabled')

    for mode in ['cash', 'margin']:
        navigate('overview')
        selector.select_option(mode)
        expect(selector).to_be_enabled()
        expect(find('#summary')).to_contain_text('35,862,123')
        expect(find('#overviewplan')).to_contain_text('2026-12-16')
        expect(find('#overviewplan')).to_contain_text('部分成交 1 筆')
        expect(find('#summary .trend')).to_be_visible(visible=width >= 375)
        expect(find('#summary')).to_contain_text('上次結算 ' + LAST)
        inspect('overview')
        for extra in ['flow', 'new']:
            find(f'#overviewactions [data-jump="{extra}"]').click()
            expect(find('#' + extra)).to_be_visible()
            inspect(extra)
            if extra == 'flow':
                amount = find('#flowform [name=amount]')
                amount.fill('-10000')
                selector.select_option('margin' if mode == 'cash' else 'cash')
                expect(amount).to_have_value('')
                selector.select_option(mode)
                expect(selector).to_be_enabled()
            navigate('overview')
        find('#settingsopen').click()
        expect(find('#settings')).to_be_visible()
        expect(find('#summary')).to_be_hidden()
        expect(find('#settingsopen')).to_have_attribute('aria-expanded', 'true')
        expect(find('#addbot')).to_be_hidden()
        expect(find('#notify')).to_be_checked()
        expect(find('#pushmorning')).to_be_checked()
        expect(find('#pushevening')).to_be_checked()
        expect(find('#intradaynotify')).to_be_enabled()
        inspect('settings')
        find('#profilesettings > summary').click()
        expect(find('#profileform [name=capital]')).to_be_disabled()
        profile = api[f'/api/accounts/{mode}/profile']
        expect(find('#profileform [name=label]')).to_have_value(profile['label'])
        find('#costsettings > summary').click()
        expect(find('#costform')).to_be_visible()
        expect(find('#ratefield')).to_be_visible(visible=mode == 'margin')
        find('#costform').scroll_into_view_if_needed()
        inspect('costs')
        find('#costsettings > summary').click()
        find('#manageaccounts').click()
        expect(find('#manageout')).to_contain_text('使用中帳戶')
        inspect('manage')
        navigate('plan')
        expect(find('#settings')).to_be_hidden()
        expect(find('#planout')).to_contain_text('2317')
        expect(find('#planout')).to_contain_text('120,500 股' if mode == 'cash' else '120 張')
        expect(find('#plan-sell + .plan-group .order-quantity')).to_have_text(
            '剩餘 9,000 股' if mode == 'cash' else '剩餘 9 張')
        expect(find('#plan-sell + .plan-group')).to_contain_text('原計畫金額')
        inspect('plan')
        find('#planout details > summary').first.click()
        expect(find('#planout .plan-meta')).to_contain_text('預估剩餘現金')
        inspect('plan-details')
        for side in ['sell', 'hold', 'buy']:
            find(f'.plan-counts .side-{side}').click()
            expect(find(f'#plan-{side}')).to_be_focused()
        find('#planout [aria-label="買入原因"]').click()
        expect(find('#planout [aria-label="買入原因"]')).to_have_attribute('aria-expanded', 'true')
        find('#planout [aria-label="買入原因"]').evaluate('el=>el.scrollIntoView({block:"center"})')
        inspect('order')
        find('#plan-buy + .plan-group .order-foot button').click()
        expect(find('#fill')).to_be_visible()
        expect(find('#fillchoice')).to_have_value('1')
        expect(selector).to_be_enabled()
        expect(find('#sessionfills')).to_contain_text('2454')
        expect(find('#fillchoice')).to_be_visible()
        expect(find('#nav [data-view=fill]')).to_have_attribute('aria-pressed','true')
        expect(find('#fillquantity')).to_have_value('120500' if mode == 'cash' else '120')
        expect(find('#fillform [name=price]')).to_have_value('199')
        expect(find('#fillsubmit')).to_be_enabled()
        inspect('fill')
        find('#manualsell').click()
        expect(find('#fillchoice')).to_contain_text('42,143 股' if mode == 'cash' else '42 張')
        find('#fillchoice').select_option('2330')
        find('#fillcost > summary').click()
        fee = find('#fillform [name=fee]')
        fee.fill('99')
        find('#fillchoice').select_option('2454')
        expect(fee).to_have_value('')
        find('#manualbuy').click()
        find('#manualticker').fill('2454')
        if not fee.is_visible():
            find('#fillcost > summary').click()
        fee.fill('77')
        find('#manualticker').fill('2330')
        expect(fee).to_have_value('')
        navigate('holding')
        expect(find('#positions')).to_contain_text('台積電')
        expect(find('.inventory-list')).to_contain_text('42,143 股' if mode == 'cash' else '42 張')
        inspect('holding')
        find('#holdsort').select_option('return')
        find('#positions details > summary').first.click()
        expect(find('#positions details[open]')).to_contain_text('買入日期')
        inspect('detail')
        navigate('performance')
        chart = find('#perfout svg[tabindex]')
        expect(chart).to_be_visible()
        inspect('performance')
        chart.press('ArrowLeft')
        expect(find('#perfout')).to_contain_text('2026/12/14')
        chart.press('+')
        expect(find('#perfout input[type=range]')).to_be_visible()
        chart.press('End')
        expect(find('#perfout')).to_contain_text('2026/12/15')
        inspect('zoom')
        print(f'{width}px {mode} walkthrough complete', flush=True)
    accounts.clear()
    page.reload()
    expect(find('#new')).to_be_visible()
    expect(find('#nav')).to_be_hidden()
    find('#settingsopen').click()
    expect(find('#notify')).to_be_hidden()
    find('#manageaccounts').click()
    expect(find('#manage')).to_be_visible()
    find('#manage [data-jump=overview]').click()
    expect(find('#new')).to_be_visible()
    context.close()


if __name__ == '__main__':
    errors = []
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=shutil.which('chromium'))
        for dimensions in [(320, 740), (390, 844), (1280, 850)]:
            walk(chromium, *dimensions, errors)
        chromium.close()
    assert not errors, '\n'.join(errors)
