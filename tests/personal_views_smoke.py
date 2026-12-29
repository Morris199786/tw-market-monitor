"""Offline LIFF walkthrough. Run: SCREENSHOTS=out python tests/personal_views_smoke.py

Requires Playwright and Chromium. The browser receives only local fixture data.
"""

import os
from pathlib import Path
import shutil
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


PUBLIC = Path(__file__).resolve().parents[1] / 'personal/public'
HTML = (PUBLIC / 'index.html').read_text()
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
        'rank-notifications': dict(ready=True, enabled=not margin),
        'profile': dict(label=account['label'], initialCapital=capital, capitalEditable=False),
        'history': dict(available=True, sessions=[LAST], unsettled=[], catchUp=None),
        'opening': dict(price=199, session=TODAY),
        'performance': dict(valuation=valuation, performance=perf, contributions=capital, asOf=LAST),
    }


def otc_response(values):
    """Only the comparison API adds dated index returns to the ledger curve."""
    perf = values['performance']
    returns = [-.23, -.74, -1.52, -.85, -.23, .13, -.12, -.34, -.71, -1.32, -2.06]
    if values.get('preview'):
        # The preview has both a gap in the middle and an unpublished latest close.
        returns[4] = None
        returns.append(None)
    curve = [dict(row, otcReturn=value)
             for row, value in zip(perf['curve'], returns, strict=True)]
    return dict(values, performance=dict(perf, otcBaseSession='2026-11-30', curve=curve))


def check_settings(page):
    for button in ['#settingsopen', '#refresh']:
        center = page.locator(button).evaluate("""button => {
          const a = button.getBoundingClientRect(), b = button.querySelector('svg').getBoundingClientRect();
          return a.width >= 44 && a.height >= 44 &&
            Math.abs(a.left+a.right-b.left-b.right) <= 2 && Math.abs(a.top+a.bottom-b.top-b.bottom) <= 2;
        }""")
        assert center, f'{button} icon off-center or button too small'
    switches = page.locator('#notificationoptions .switch-row input').evaluate_all("""nodes => nodes.map(node => {
        const a = node.getBoundingClientRect(), b = node.closest('label').getBoundingClientRect();
        return [a.width, a.height, a.right, b.right, b.height, (a.top+a.bottom-b.top-b.bottom)/2];
    })""")
    assert len(switches) == 5
    for w, h, right, edge, touch, offset in switches:
        assert (w, h) == (46, 26) and right == switches[0][2] == edge, switches
        assert touch >= 44 and abs(offset) <= 1, switches


def check_account_actions(page, accounts, inspect):
    find = page.locator
    saved, deleted = [], []
    accounts[1]['label'] = accounts[0]['label']
    accounts[1]['state']['pending_close'] = TODAY
    accounts.append(dict(accounts[0], id='old', label='舊帳戶', archived=True))

    def toggle(route):
        saved.append(route.request.post_data_json)
        if len(saved) == 2:
            return route.fulfill(status=503, json={'error': '暫時無法儲存'})
        route.fulfill(json={**accounts[1], **saved[-1]})

    def remove(route):
        req = route.request
        deleted.append((req.method, req.url.split('/')[-2], req.post_data_json))
        if len(deleted) == 1:
            return route.fulfill(status=503, json={'error': '暫時無法刪除'})
        route.fulfill(json={'deleted': True})

    page.route(ORIGIN + '/api/accounts/margin/notifications', toggle)
    page.route(ORIGIN + '/api/accounts/*/lifecycle', remove)
    page.reload()
    selector = find('#accounts')
    selector.select_option('margin')
    expect(selector).to_be_enabled()
    find('#settingsopen').click()
    find('#profilesettings > summary').click()
    label = find('#profileform [name=label]')
    expect(label).to_be_enabled()
    label.fill('未儲存的名稱')
    morning = find('#pushmorning')
    morning.click()
    expect(morning).to_be_enabled()
    expect(morning).not_to_be_checked()
    expect(find('#notify')).to_be_checked()
    check_settings(page)
    find('#notify').click()
    expect(find('#status')).to_contain_text('暫時無法儲存')
    expect(find('#notify')).to_be_checked()
    expect(find('#pushevening')).to_be_checked()
    expect(label).to_have_value('未儲存的名稱')
    assert saved == [dict(enabled=True, pushSlot='evening'), dict(enabled=False, pushSlot='evening')]

    find('#manageaccounts').click()
    delete = find('#manageout [aria-haspopup=dialog]')
    expect(delete).to_have_count(3)
    expect(find('.current-account')).to_have_count(1)
    dialog = find('#removeaccount')
    confirm = find('#confirmdelete')
    delete.nth(1).click()
    expect(dialog).to_be_visible()
    expect(find('#removename')).to_contain_text('[margin]')
    expect(find('#removedetails')).to_contain_text('持股 4 檔 · 待結算')
    expect(dialog.locator('input')).to_have_count(0)
    expect(find('#canceldelete')).to_be_focused()
    inspect('confirm')
    find('#canceldelete').click()
    expect(dialog).to_be_hidden()
    delete.first.click()
    expect(find('#removename')).to_contain_text('[cash]')
    page.keyboard.press('Escape')
    expect(dialog).to_be_hidden()
    assert not deleted
    delete.nth(1).click()
    confirm.click()
    expect(find('#removeerror')).to_have_text('暫時無法刪除')
    expect(delete).to_have_count(3)
    expect(selector).to_have_value('margin')
    confirm.evaluate('b => { b.click(); b.click(); }')
    expect(dialog).to_be_hidden()
    expect(selector).to_have_value('cash')
    expect(delete).to_have_count(2)
    expect(find('#manageout')).not_to_contain_text('[margin]')
    delete.last.click()
    expect(find('#removedetails')).to_contain_text('已封存')
    confirm.click()
    expect(delete).to_have_count(1)
    expect(selector).to_have_value('cash')
    delete.first.click()
    confirm.click()
    expect(find('#new')).to_be_visible()
    expect(find('#nav')).to_be_hidden()
    expect(find('#accounts option')).to_have_count(0)
    expect(find('#status')).to_contain_text('已永久刪除')
    assert deleted == [('POST', key, dict(operation='delete', confirmed=True, revision=8))
                       for key in ['margin', 'margin', 'old', 'cash']]


def check_inventory(page, accounts, api, mode, navigate, inspect):
    """Refresh independently of confirmation. Inventory marks must never change account history."""
    find = page.locator
    account = next(a for a in accounts if a['id'] == mode)
    state = account['state']
    old, day = state['positions'], state['last_close']
    key = f'/api/accounts/{mode}/performance?closePreview=1&inventory=1'
    if mode == 'cash':
        inputs = [('2395', '研華', 550, 757, 807), ('6870', '騰雲', 500, 531, 531)]
        state['last_close'] = '2026-12-22'
    else:
        inputs = [('6231', '系微', 2000, 285, 281), ('8272', '全景軟體', 2000, 220.5, 221.5)]
        state['last_close'] = '2026-12-23'
    state['positions'] = [dict(old[i], ticker=t, name=n, shares=q, mark=book,
                               principal=0, interest=0, cost_basis=q * book)
                          for i, (t, n, q, book, close) in enumerate(inputs)]
    marks = [dict(p, mark=row[-1]) for p, row in zip(state['positions'], inputs)]
    if mode == 'cash':
        marks[-1]['valuationAsOf'] = '2026-12-16'
    navigate('holding')
    find('#refresh').click()
    expect(find('#accounts')).to_be_enabled()
    expect(find('.inventory-list')).to_contain_text(f'{inputs[0][-2]:.2f}')
    api[key] = dict(revision=account['revision'], preview=False, asOf=state['last_close'],
                    inventory=dict(positions=marks, asOf='2026-12-24', partial=False))
    find('#refresh').click()
    expect(find('#accounts')).to_be_enabled()
    stock = sum(p['mark'] * p['shares'] for p in marks)
    pnl = stock * (1 - .003399) - sum(p['cost_basis'] for p in marks)
    expect(find('.inventory-list')).to_contain_text(f'{inputs[0][-1]:.2f}')
    if mode == 'cash':
        expect(find('.valuation-date')).to_contain_text('2026/12/16')
    inspect('latest-close')
    for region in ['#positions', '#summary']:
        if region == '#summary':
            navigate('overview')
        expect(find(region)).to_contain_text('12/24 收盤估值')
        expect(find(region)).to_contain_text('上次結算 ' + state['last_close'][5:].replace('-', '/'))
        expect(find(region)).to_contain_text(f'{stock:,.0f}')
        expect(find(region)).to_contain_text(f'{pnl:,.0f}')
    # A change to one quote can arrive on the same day on a foreground refresh.
    api[key]['inventory']['partial'] = True
    marks[0].update(mark=inputs[0][-2], valuationFallback='缺少收盤價，沿用記帳價')
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(find('#summary')).to_contain_text('部分沿用記帳價')
    expect(find('#summary .exposure-target')).to_be_visible()
    navigate('holding')
    expect(find('#positions')).to_contain_text('缺少收盤價，沿用記帳價')
    navigate('performance')
    expect(find('#perfout')).to_contain_text('2026/12/15')
    expect(find('#perfout')).not_to_contain_text('12/24 收盤估值')
    del api[key]
    state['positions'], state['last_close'] = old, day
    find('#refresh').click()
    expect(find('#accounts')).to_be_enabled()


def check_close_preview(page, accounts, api, mode, navigate, inspect):
    """A pending close changes displayed prices without changing the report or another account."""
    find = page.locator
    selector = find('#accounts')
    account = next(a for a in accounts if a['id'] == mode)
    state = account['state']
    old = state['positions']
    positions = [old[0], dict(old[-1], ticker='00992A', name='反彈 ETF', rebound=True,
                              shares=10000, mark=12, cost_basis=119000)]
    state['positions'] = positions
    state['pending_close'] = dict(session=TODAY, confirmed=True, terms=[])
    key = f'/api/accounts/{mode}/performance?closePreview=1'
    # Both a new mark and another day of accrued interest must affect the estimate.
    marks = [dict(positions[0], mark=1650, interest=positions[0]['interest'] + (123 if mode == 'margin' else 0)),
             dict(positions[1], mark=12.45)]
    stock = sum(p['shares'] * p['mark'] for p in marks)
    fees = sum(p['shares'] * p['mark'] * (.000399 + (.001 if p.get('rebound') else .003)) for p in marks)
    interest = sum(p['interest'] for p in marks)
    pnl = stock - sum(p['cost_basis'] for p in marks) - interest - fees
    equity = state['cash'] + stock - sum(p['principal'] for p in marks) - interest
    unit = equity / state['contributions']
    curve = state['performance']['curve']
    point = {**curve[-1], 'session': TODAY, 'equity': equity, 'return': 100 * (unit - 1)}
    preview = dict(asOf=TODAY, preview=True, revision=account['revision'], positions=marks,
                   valuation=dict(equity=equity, stock=stock, interest=interest, realized=state['realized']),
                   performance=dict(state['performance'], unit=unit, curve=curve + [point]),
                   cash=state['cash'], receivables=0, contributions=state['contributions'])
    api[key] = preview
    navigate('overview')
    find('#refresh').click()
    expect(selector).to_be_enabled()
    for view, region in [('overview', '#summary'), ('holding', '#positions'), ('performance', '#perfout')]:
        if view != 'overview':
            navigate(view)
        section = find(region)
        expect(section).to_contain_text('收盤試算')
        expect(section).to_contain_text(TODAY.replace('-', '/'))
        if view == 'performance':
            expect(section).to_contain_text(f"{equity - fees - state['contributions']:,.0f}")
            expect(find('.perf-returns strong').last).to_have_text('—')
            expect(find('.perf-excess strong').last).to_have_text('—')
            expect(find('.perf-selected-values > span > span').last).to_have_text('—')
            expect(find('#perfout svg polyline[stroke-dasharray]')).to_have_count(2)
            expect(find('#perfout table').last.locator('tr').nth(1).locator('td').nth(3)).to_have_text('—')
            expect(find('#perfout table').first.locator('td').nth(3)).to_have_text('—')
            expect(find('.perf-chart-detail strong')).to_have_text('2026/12/16')
            find('#perfout svg[tabindex]').press('ArrowLeft')
            expect(find('.perf-selected-values > span > span').last).to_have_text('-2.06%')
        else:
            expect(section).to_contain_text(f'{stock:,.0f}')
            expect(section).to_contain_text(f'{pnl:,.0f}')
        if view == 'holding':
            find('#holdsort').select_option('value')
            expect(find('.inventory-list')).to_contain_text('12.45')
            expect(find('.inventory-list')).to_contain_text('1650.00')
        inspect('close-' + view)
    navigate('fill')
    expect(find('#reportstate')).to_contain_text('待結算')
    expect(find('#fillsubmit')).to_be_disabled()
    inspect('close-fill')
    navigate('holding')
    selector.select_option('margin' if mode == 'cash' else 'cash')
    expect(selector).to_be_enabled()
    expect(find('#positions')).not_to_contain_text('收盤試算')
    expect(find('#positions')).not_to_contain_text('00992A')
    # If evidence is missing the pending account must fall back to its booked prices.
    api[key] = dict(api[key.split('?')[0]], preview=False, revision=account['revision'])
    selector.select_option(mode)
    expect(selector).to_be_enabled()
    expect(find('.inventory-list')).to_contain_text('12.00')
    expect(find('#positions')).not_to_contain_text('收盤試算')
    # Remain on holdings as prices arrive, then return again after formal settlement.
    resume = "document.dispatchEvent(new Event('visibilitychange'))"
    api[key] = preview
    page.evaluate(resume)
    expect(find('#positions')).to_contain_text('收盤試算')
    expect(find('.inventory-list')).to_contain_text('12.45')
    expect(selector).to_be_enabled()
    revision = account['revision'] + 1
    booked = dict(state, positions=marks, last_close=TODAY, performance=preview['performance'])
    del booked['pending_close']
    index = accounts.index(account)
    accounts[index] = dict(account, revision=revision, state=booked)
    api[key] = dict(preview, preview=False, revision=revision)
    page.evaluate(resume)
    expect(find('#positions')).to_contain_text('上次結算 ' + TODAY)
    expect(find('#positions')).not_to_contain_text('收盤試算')
    expect(find('.inventory-list')).to_contain_text('12.45')
    expect(selector).to_be_enabled()
    navigate('fill')
    expect(find('#reportstate')).to_contain_text('已結算')
    accounts[index] = account
    del api[key], state['pending_close']
    state['positions'] = old
    find('#refresh').click()
    expect(selector).to_be_enabled()


def check_intraday_report(page, accounts, api, mode, navigate, inspect):
    """Confirm during the session, keep earlier fills, add a fill and confirm again."""
    find = page.locator
    index = next(i for i, a in enumerate(accounts) if a['id'] == mode)
    original = accounts[index]
    state = dict(original['state'])
    account = accounts[index] = dict(original, state=state)
    base = f'/api/accounts/{mode}/'
    original_ledger = api[base + 'ledger']
    ledger = api[base + 'ledger'] = list(original_ledger) if mode == 'margin' else []
    posts = []

    def submit(route):
        req = route.request
        action = req.url.split('/')[-1]
        if req.method != 'POST' or action not in ('reconcile', 'cancelclose', 'fill', 'reopenclose'):
            return route.fallback()
        body = req.post_data_json
        assert body['revision'] == account['revision'] and body['requestId']
        assert body.get('fill', body)['session'] == TODAY
        account['revision'] += 1
        posts.append(action)
        if action == 'reconcile':
            assert body['confirmed'] and not state.get('pending_close')
            state['pending_close'] = dict(session=TODAY, confirmed=True, terms=[])
            return route.fulfill(json=dict(account, settlement='waiting'))
        if action == 'cancelclose':
            del state['pending_close']
        elif action == 'reopenclose':
            assert body['confirmed'] and state['last_close'] == TODAY
            state['last_close'] = LAST
        else:
            fill = body['fill']
            assert not state.get('pending_close') and fill['ticker'] == '2317' and fill['shares'] == 1000
            ledger.append(dict(id=body['requestId'], revision=account['revision'], kind='buy', payload=fill))
        route.fulfill(json=account)

    def accept(button):
        page.once('dialog', lambda dialog: dialog.accept())
        find(button).click()
        expect(find('#accounts')).to_be_enabled()

    page.route(ORIGIN + base + '*', submit)
    page.clock.set_fixed_time(TODAY + 'T01:00:00Z')
    navigate('fill')
    find('#refresh').click()
    expect(find('#accounts')).to_be_enabled()
    expect(find('#reportcloseblock')).to_contain_text('09:00')
    expect(find('#reconcileclose')).to_have_text('完成 12/16 結算')
    accept('#reconcileclose')
    expect(find('#reportstate')).to_have_text('已確認，待結算')
    expect(find('#reportentryblock')).to_be_hidden()
    expect(find('#reportcloseblock')).to_be_hidden()
    expect(find('#pendingreport')).to_contain_text('收盤資料到齊後自動結算')
    expect(page.get_by_role('button', name='重新開放修改')).to_have_count(1)
    expect(find('#sessionfills')).to_contain_text('2454' if ledger else '當日無成交')
    inspect('confirmed')
    accept('#cancelclose')
    expect(find('#reportstate')).to_have_text('待確認')
    expect(find('#sessionfills')).to_contain_text('2454' if ledger else '尚未登錄成交')
    find('#fillchoice').select_option('1')
    find('#fillquantity').fill('1000' if mode == 'cash' else '1')
    find('#fillform [name=price]').fill('199')
    accept('#fillsubmit')
    expect(find('#sessionfills')).to_contain_text('2317')
    accept('#reconcileclose')
    expect(find('#reportstate')).to_have_text('已確認，待結算')
    expect(find('#sessionfills .session-fill-row')).to_have_count(len(original_ledger) + 1 if mode == 'margin' else 1)
    # Once posted the established reopen operation is still used within the reporting window.
    del state['pending_close']
    state['last_close'] = TODAY
    account['revision'] += 1
    find('#refresh').click()
    expect(find('#reportstate')).to_have_text('已結算')
    expect(find('#cancelclose')).to_be_hidden()
    expect(find('#accounts')).to_be_enabled()
    accept('#reopenprimary')
    expect(find('#sessionfills')).to_contain_text('2317')
    assert posts == ['reconcile', 'cancelclose', 'fill', 'reconcile', 'reopenclose']
    page.unroute(ORIGIN + base + '*', submit)
    # Later broker entry is valid, but only an opening stock sold out today frees a slot.
    page.clock.set_fixed_time(TODAY + 'T05:43:00Z')
    start = state['positions']
    sale = dict(session=TODAY, ticker='2454', side='sell', shares=10000, price=1820)
    for trade, deleted, sold_out, eligible in [
        (sale, False, True, True),
        (dict(sale, shares=1000), False, False, False),
        (dict(sale, ticker='2317'), False, True, False),
        (dict(sale, ticker='0050', rebound=True), False, True, False),
        (sale, True, True, False),
    ]:
        state['editDay'] = dict(session=TODAY, baseline=dict(positions=start),
                                events=[dict(kind='fill', fill=trade, deleted=deleted)])
        state['positions'] = [p for p in start if not sold_out or p['ticker'] != trade['ticker']]
        find('#refresh').click()
        expect(find('#accounts')).to_be_enabled()
        find('#manualbuy').click()
        expect(find('#tailtag')).to_be_visible(visible=eligible)
        if eligible:
            find('#tailreplacement').check()
            find('#planfill').click()
            expect(find('#tailreplacement')).not_to_be_checked()
    accounts[index] = original
    api[base + 'ledger'] = original_ledger
    page.clock.set_fixed_time(TODAY + 'T03:00:00Z')
    find('#refresh').click()
    expect(find('#accounts')).to_be_enabled()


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
        url = urlsplit(req.url)
        path = url.path
        if path.endswith('/performance') and url.query:
            if req.method == 'GET' and req.url.startswith(ORIGIN + '/') and url.query in (
                    'otc=1', 'closePreview=1&otc=1'):
                key = path + ('?closePreview=1' if url.query.startswith('closePreview') else '')
                return route.fulfill(json=otc_response(api[key]))
            if url.query == 'closePreview=1&inventory=1' and path + '?' + url.query not in api:
                pending = api.get(path + '?closePreview=1')
                selected = next(a for a in accounts if a['id'] == path.split('/')[-2])
                values = pending or dict(api[path], revision=selected['revision'], preview=False)
                return route.fulfill(json=dict(values, inventory=None))
            path += '?' + url.query
        if req.url == ORIGIN + '/M7.js':
            return route.fulfill(content_type='text/javascript', body=(PUBLIC / 'M7.js').read_text())
        if req.url == ORIGIN + '/':
            return route.fulfill(content_type='text/html; charset=utf-8', body=HTML)
        if req.url == 'https://static.line-scdn.net/liff/edge/2/sdk.js':
            return route.fulfill(content_type='text/javascript', body=LIFF)
        if req.method == 'GET' and req.url.startswith(ORIGIN + '/') and path in api:
            return route.fulfill(json=api[path])
        if req.method == 'POST' and req.url == ORIGIN + f'/api/accounts/{mode}/rank-notifications':
            api[path]['enabled'] = req.post_data_json['enabled']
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
        ranking = find('#ranknotify')
        expect(ranking).to_be_enabled()
        expect(ranking).to_be_checked(checked=mode == 'cash')
        expect(find('#rankhint')).to_contain_text('現金 F-H2.5' if mode == 'cash' else '融資 VC-P2')
        ranking.click()
        expect(ranking).to_be_enabled()
        expect(ranking).to_be_checked(checked=mode == 'margin')
        expect(find('#intradaynotify')).to_be_checked(checked=mode == 'margin')
        expect(find('#notify')).to_be_checked()
        check_settings(page)
        inspect('settings')
        find('#profilesettings > summary').click()
        expect(find('#profileform [name=capital]')).to_be_disabled()
        profile = api[f'/api/accounts/{mode}/profile']
        expect(find('#profileform [name=label]')).to_have_value(profile['label'])
        find('#costsettings > summary').click()
        expect(find('#costform')).to_be_visible()
        expect(find('#ratefield')).to_be_visible(visible=mode == 'margin')
        find('#costform').scroll_into_view_if_needed()
        if mode == 'margin':
            fields = find('#costform input').evaluate_all('nodes => nodes.map(n => n.getBoundingClientRect().bottom)')
            assert fields[0] == fields[1] and fields[2] == fields[3], fields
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
        route = f'/api/accounts/{mode}/plan'
        published = api[route]
        if mode == 'cash':
            # A halted stock is valued separately, never an order or a hold recommendation.
            state = accounts[0]['state']
            positions = state['positions']
            frozen = dict(ticker='6870', name='騰雲', shares=1000, price=531, asOf='2026-12-16',
                          reason='suspended', resume='2026-12-28', split=4)
            position = dict(positions[0], ticker='6870', name='騰雲', shares=1000, mark=531, cost_basis=400000,
                            valuationAsOf=frozen['asOf'])
            state['positions'] = positions + [position]
            for preview in [False, True]:
                api[route] = dict(published, valuationHolds=[frozen], referenceOnly=preview, locked=not preview,
                                  referenceNote='尚未結算，請先核對帳務。', signal_date='2026-12-17',
                                  execution_session='2026-12-18', rebound=dict(date='2026-12-17', state='watch'))
                find('#refresh').click()
                expect(selector).to_be_enabled()
                card = find('#planout .valuation-holds')
                expect(card).to_contain_text('6870 騰雲')
                expect(card).to_contain_text('暫停交易')
                expect(card).to_contain_text('2026/12/16 收盤價 531 元')
                expect(card).to_contain_text('每 1 股換 4 股')
                expect(card).to_contain_text('2026/12/28 恢復交易')
                expect(find('#planout .order').filter(has_text='6870')).to_have_count(0)
                expect(find('.plan-counts .side-hold b')).to_have_text('3')
                expect(find('#planout')).not_to_contain_text('持股未安排交易')
                expect(find('#planout')).to_contain_text('2317')
                expect(find('#planout .reference-note')).to_be_visible(visible=preview)
                expect(find('#status')).to_be_hidden()
                inspect('suspended-preview' if preview else 'suspended')
                navigate('overview')
                expect(find('#overviewplan .valuation-holds')).to_contain_text('6870 騰雲')
                expect(find('#overviewplan .reference-note')).to_be_visible(visible=preview)
                inspect('overview-suspended-preview' if preview else 'overview-suspended')
                navigate('plan')
            navigate('holding')
            expect(find('#positions .valuation-date')).to_have_text('依 2026/12/16 收盤價估值')
            navigate('plan')
            reopening = dict(frozen, reason='resuming')
            api[route] = dict(published, valuationHolds=[reopening], execution_session=frozen['resume'])
            find('#getplan').click()
            expect(find('#planout .valuation-holds')).to_contain_text('復牌日')
            expect(find('#planout .valuation-holds')).not_to_contain_text('預計')
            expect(find('#planout .valuation-holds')).to_contain_text('換股前')
            state['positions'] = [position]
            unquoted = dict(ticker='6870', name='騰雲', shares=1000, price=531, asOf='2026-12-16', reason='unquoted')
            api[route] = dict(published, valuationHolds=[unquoted], orders=[], progress=[])
            find('#refresh').click()
            expect(find('#planout .valuation-holds')).to_contain_text('尚無當日收盤價')
            expect(find('#planout')).not_to_contain_text('空手')
            expect(find('#planout .order')).to_have_count(0)
            adjusted = dict(position, splitEffective=frozen['resume'], shares=4000, mark=132.75)
            adjusted.pop('valuationAsOf')
            state['positions'] = [adjusted]
            navigate('holding')
            find('#refresh').click()
            expect(find('#positions .valuation-date')).to_have_count(0)
            find('#positions details > summary').click()
            expect(find('#positions details[open]')).to_contain_text('已換股，請核對券商股數')
            expect(find('#positions details[open]')).to_contain_text('2026/12/28')
            converted = dict(reopening, splitAdjusted=True, shares=4000, price=132.75)
            api[route] = dict(published, valuationHolds=[converted], execution_session=frozen['resume'])
            navigate('plan')
            expect(find('#planout .valuation-holds')).to_contain_text('換股後 4,000 股')
            expect(find('#planout .valuation-holds')).to_contain_text('收盤價換算，每股暫估 132.75 元')
            expect(find('#planout .valuation-holds')).not_to_contain_text('換股前')
            state['positions'] = positions
            api[route] = published
            find('#refresh').click()
            expect(find('#planout')).to_contain_text('2317')
            expect(selector).to_be_enabled()
            expect(find('#planout .valuation-holds')).to_have_count(0)
            # A genuinely missing quote must not also trigger the sticky header notice.
            error = '持股 6870 缺少該日正式收盤價'
            page.route(ORIGIN + route, lambda r: r.fulfill(status=409, json={'error': error}), times=1)
            find('#getplan').click()
            expect(find('#planout [role=alert]')).to_have_text(error)
            expect(selector).to_be_enabled()
            expect(find('#status')).to_be_hidden()
        # A confirmed close can precede publication of the next plan.
        waiting = '12/15 收盤策略尚未發布，請稍後更新。無需重複確認成交。'
        api[route] = dict(waitingSignal=True, confirmed=True, signal_date=LAST, execution_session=TODAY,
                          message=waiting, locked=False, orders=[], progress=[])
        find('#getplan').click()
        expect(find('#planout .signal-wait')).to_contain_text(waiting)
        expect(find('#planout .signal-wait')).to_contain_text('12/16 交易計畫')
        expect(find('#status')).to_be_hidden()
        expect(find('#planbasis')).to_be_hidden()
        expect(find('#planout .order')).to_have_count(0)
        expect(find('#planout')).not_to_contain_text('2317')
        inspect('plan-wait')
        navigate('overview')
        expect(find('#overviewplan')).to_contain_text(waiting)
        expect(find('#overviewplan')).not_to_contain_text('無新增買賣')
        expect(find('#overviewplan .progress-track')).to_have_count(0)
        expect(find('#exposurelabel .exposure-target')).to_have_count(0)
        expect(find('#status')).to_be_hidden()
        find('#overviewplan button').click()
        expect(find('#planout .signal-wait')).to_contain_text(waiting)
        expect(selector).to_be_enabled()
        api[route] = published
        find('#getplan').click()
        expect(find('#planout')).to_contain_text('2317')
        expect(find('#planbasis')).to_be_visible()
        expect(find('#planout .signal-wait')).to_have_count(0)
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
        expect(chart.locator('polyline')).to_have_count(3)
        expect(find('.perf-legend > span')).to_have_text(['個人報酬', '加權指數', '櫃買 OTC'])
        expect(find('.perf-returns strong').last).to_have_text('-2.06%')
        total = 100 * (api[f'/api/accounts/{mode}/performance']['performance']['unit'] - 1)
        expect(find('.perf-excess strong')).to_have_text([f'{total - 2.3:+.2f}', f'{total + 2.06:+.2f}'])
        expect(find('#perfout table').first.locator('td').nth(3)).to_have_text('-2.06%')
        expect(find('#perfout table').last.locator('tr').nth(1).locator('td').nth(3)).to_have_text('-2.06%')
        heights = find('.perf-chart-tools button').evaluate_all('nodes => nodes.map(n => n.offsetHeight)')
        assert len(set(heights)) == 1 and heights[0] >= 44, heights
        inspect('performance')
        # Project the penultimate OTC point to the actual CSS pixel width.
        target = chart.locator('polyline[stroke-dasharray]').evaluate("""line => {
          const p = line.points.getItem(line.points.length - 2).matrixTransform(line.getScreenCTM());
          const box = line.ownerSVGElement.getBoundingClientRect();
          return {x: p.x - box.left, y: p.y - box.top};
        }""")
        (chart.tap if mobile else chart.click)(position=target)
        expect(find('.perf-chart-detail strong')).to_have_text('2026/12/14')
        selected = find('.perf-selected-values > span > span')
        expect(selected).to_have_count(3)
        expect(selected.last).to_have_text('-1.32%')
        chart.press('Home')
        expect(find('.perf-chart-detail strong')).to_have_text('2026/11/30')
        expect(selected).to_have_text(['0.00%'] * 3)
        chart.press('End')
        chart.press('ArrowLeft')
        expect(find('#perfout')).to_contain_text('2026/12/14')
        chart.press('+')
        expect(find('#perfout input[type=range]')).to_be_visible()
        chart.press('End')
        expect(find('#perfout')).to_contain_text('2026/12/15')
        inspect('zoom')
        check_inventory(page, accounts, api, mode, navigate, inspect)
        check_close_preview(page, accounts, api, mode, navigate, inspect)
        check_intraday_report(page, accounts, api, mode, navigate, inspect)
        print(f'{width}px {mode} walkthrough complete', flush=True)
    check_account_actions(page, accounts, inspect)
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
