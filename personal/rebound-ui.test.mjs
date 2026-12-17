import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Load the same inline functions used by LIFF, without login, HTTP or user accounts.
const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
const moduleSource = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const boot = moduleSource.lastIndexOf("\nshow('overview');");
assert.ok(boot > 0);
const fields = () => Object.fromEntries(
  ['side', 'ticker', 'shares', 'price', 'fee', 'tax', 'principal', 'index_open']
    .map(k => [k, { value: '', dataset: {}, addEventListener() {} }])
);
function fixture() {
  const nodes = new Map();
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, {
        elements: fields(), dataset: {}, setAttribute() {}, addEventListener() {}, replaceChildren() {},
        classList: { toggle(cls, hide) { this[cls] = hide; }, add() {}, remove() {} }
      });
      return nodes.get(id);
    }
  };
  return new Function('document', '"use strict";\n' + moduleSource.slice(0, boot) +
    '\nreturn { $, checkReboundEntry, reboundLabel, orderReasonText, planOrderPrice, liquidationEstimate, updateEstimate, chooseOrder, reportMode, setQuantity, readQuantity, set(mode, p, positions=[]){current={mode,state:{positions},reportSession:p.execution_session};latestPlan=p} };'
  )(document);
}

const entry = {
  ticker: '0050', side: 'buy', shares: 2000, price: 72, rebound: true,
  order_type: 'conditional_open', reason: 'rebound_buy', rebound_low: 27000,
  reason_detail: { code: 'rebound_buy', low: 27000, ceiling: 28350, budget: 160000 }
};
const plan = {
  locked: true, execution_session: '2026-12-15', signal_date: '2026-12-14',
  rebound: { date: '2026-12-14', state: 'confirm' }, orders: [entry]
};

test('cash entry keeps exact execution quantities when switching units', () => {
  const ui = fixture();
  ui.set('cash', plan);
  const unit = ui.$('fillunit'), input = ui.$('fillform').elements.shares;
  ui.setQuantity('fill', 243);
  assert.equal(unit.value, '1');
  assert.equal(input.value, '243');
  assert.equal(input.step, '1');
  unit.value = '1000';
  unit.onchange();
  assert.equal(input.value, '0.243');
  assert.equal(input.step, '.001');
  assert.equal(ui.readQuantity('fill'), 243);
  input.value = '1.001';
  unit.value = '1';
  unit.onchange();
  assert.equal(input.value, '1001');
  assert.equal(ui.readQuantity('fill'), 1001);
});

test('backfill accepts whole shares only and defaults margin accounts to lots', () => {
  const ui = fixture();
  ui.set('cash', plan);
  ui.setQuantity('history', 243);
  assert.equal(ui.readQuantity('history'), 243);
  const input = ui.$('historyform').elements.shares;
  for (const value of ['', '0', '-1', '1.5']) {
    input.value = value;
    assert.throws(() => ui.readQuantity('history'));
  }
  ui.set('margin', plan);
  ui.setQuantity('history', 3000);
  assert.equal(ui.$('historyunit').value, '1000');
  assert.equal(input.value, '3');
  assert.equal(ui.readQuantity('history'), 3000);
  input.value = '1.0025';
  assert.throws(() => ui.readQuantity('history'));
});

test('conditional 0050 buys require an opening inside the inclusive index band and whole lots', () => {
  const {checkReboundEntry: check} = fixture();
  for (const x of [27000, 28350]) assert.equal(check(entry, x, 1000), '');
  for (const x of [NaN, 26999.99, 28350.01]) assert.ok(check(entry, x, 1000));
  assert.ok(check(entry, 27500, 500));
  assert.ok(check({...entry, remaining: 1000}, 27500, 2000));
  const fractional = {...entry, reason_detail: {low: 27000.17}};
  assert.equal(check(fractional, 28350.17, 1000), '');
  assert.ok(check(fractional, 28350.18, 1000));
});

for (const mode of ['cash','margin']) {
  test(mode + ' 0050 report requires actual ETF fill price, no margin debit', () => {
    const ui = fixture();
    const f = ui.$('fillform').elements;
    ui.set(mode, plan);
    ui.chooseOrder(0);
    assert.equal(f.price.value, '');
    assert.equal(f.index_open.required, true);
    assert.equal(ui.$('principalfield').classList.hidden, true);
    f.price.value = '72';
    f.index_open.value = '28500';
    ui.updateEstimate();
    assert.equal(ui.$('fillsubmit').disabled, true);
    f.index_open.value = '28000';
    ui.updateEstimate();
    assert.equal(ui.$('fillsubmit').disabled, false);
    ui.set(mode, plan, [{ ticker:'0050' }]);
    ui.updateEstimate();
    assert.equal(ui.$('fillsubmit').disabled, true);
    ui.set(mode, plan);
    ui.reportMode('buy');
    ui.updateEstimate();
    assert.equal(ui.$('fillsubmit').disabled, false);
    assert.equal(f.index_open.disabled, true);
    assert.equal(ui.$('principalfield').classList.hidden, mode === 'cash');
    ui.set(mode, plan, [{ ticker:'0050', rebound:true }]);
    ui.updateEstimate();
    assert.equal(ui.$('fillsubmit').disabled, true);
    f.ticker.value = '2330';
    ui.updateEstimate();
    assert.equal(f.index_open.disabled, true);
    assert.equal(ui.$('principalfield').classList.hidden, mode === 'cash');
  });
}

test('separate ETF tax, labelled entry and exits, stale plans unconfirmed', () => {
  const ui = fixture();
  const costs = {discount: 2.8, minFee: 20, taxRate: .003};
  for (const [ticker, expected] of [['0050', 100], ['2330', 300]]) {
    const position = {ticker, shares: 1000, mark: 100, principal: 0, interest: 0, cost_basis: 85000};
    assert.equal(ui.liquidationEstimate(position, costs).tax, expected);
  }
  assert.equal(ui.reboundLabel(plan), '反彈確認');
  assert.equal(ui.reboundLabel({}), '待核對');
  assert.equal(ui.reboundLabel({...plan, signal_date:'2026-12-11'}), '待核對');
  assert.match(ui.orderReasonText(entry.reason_detail, entry), /以現金買入 0050/);
  for (const [trigger, text] of Object.entries({green:'綠燈',failed:'失敗',warning:'減弱',low:'前低',timeout:'20 日',excess:'超額'})) {
    const trim = trigger === 'excess', code = trim ? 'rebound_trim' : 'rebound_exit';
    const detail = { code, trigger };
    const sell = { ...entry, side:'sell', reason:code, order_type:trim?'session_close':'next_open', reason_detail:detail };
    assert.ok(ui.orderReasonText(detail, sell).includes(text));
    assert.ok(ui.planOrderPrice(sell, 'cash').includes(trim?'收盤':'開盤'));
  }
});

const active = {
  ticker:'00992A', side:'buy', name:'主動群益科技創新', rebound:true, reason:'rebound_buy',
  shares:2000, price:12, reference_price:12, limit_price:13.2,
  reason_detail:{code:'rebound_buy', trigger:'rapid', dayReturn:.046, lot:100, budget:24500}
};
for (const mode of ['cash','margin']) {
  test(mode+' 00992A displays the committed price cap, accepts cash only and does not use the old index gate', () => {
    const ui=fixture(),lot=mode==='cash'?100:1000;
    const o={...active,reason_detail:{...active.reason_detail,lot}};
    ui.set(mode,{...plan,orders:[o]});
    const f=ui.$('fillform').elements;
    ui.chooseOrder(0);
    assert.equal(f.price.value,'');
    assert.equal(f.index_open.disabled,true);
    assert.equal(ui.$('principalfield').classList.hidden,true);
    assert.match(ui.$('fillreference').textContent,/委買價.*次日開盤.*13\.20 元/);
    assert.match(ui.$('fillreference').textContent,/24,500/);
    assert.doesNotMatch(ui.$('fillreference').textContent,/0050|前低/);
    if(mode==='cash')assert.match(ui.$('openinghint').textContent,/盤中零股/);
    const update=(price,q)=>{
      f.price.value=String(price);
      ui.setQuantity('fill',q);
      ui.updateEstimate();
      return ui.$('fillsubmit').disabled;
    };
    assert.equal(update(12.1,lot),false);
    assert.equal(update(12,lot/2),true);
    assert.equal(update(13.21,lot),true);
    assert.equal(update(12.5,2000),true);
    assert.match(ui.$('fillestimate').textContent,/超過預算/);
    assert.equal(update(13.2,lot),false);
    assert.match(ui.$('fillestimate').textContent,/00992A 反彈現股/);
    assert.doesNotMatch(ui.$('fillestimate').textContent,/融資/);
    const costs={discount:2.8,minFee:20,taxRate:.003};
    assert.equal(ui.liquidationEstimate({...o,mark:12},costs).tax,24);
  });
}
test('00992A reason panel separates the triggers, funding and exit policy',()=>{
  const ui=fixture();
  assert.equal(ui.planOrderPrice(active,'margin'),'次日開盤，預估上限 13.20 元');
  for(const trigger of ['rapid','confirm','both']){
    const d={...active.reason_detail,trigger};
    const text=ui.orderReasonText(d,{...active,reason_detail:d});
    assert.equal(text.includes('FZ14 反彈確認'),trigger!=='rapid');
    assert.equal(text.includes('單日上漲至少 3%'),trigger!=='confirm');
    assert.match(text,/個股優先.*15%.*24,500.*10% 停損.*10 個交易日/s);
    assert.ok(text.length<110);
    assert.equal(ui.planOrderPrice(active,'cash'),'次日開盤，預估上限 13.20 元');
    assert.doesNotMatch(text,/0050|50%|20 個交易日|前低/);
  }
  const d={...active.reason_detail,drawdown:-.1413,dayReturn:.038};
  assert.match(ui.orderReasonText(d,{...active,reason_detail:d}),/最多跌 14.13%，當日漲 3.80%/);
  for(const [trigger,label] of [['stop','停損'],['timeout','已持滿 10 個交易日'],['reserve','個股買款']]){
    const d={code:'rebound_exit',trigger};
    assert.ok(ui.orderReasonText(d,{...active,reason_detail:d,side:'sell'}).includes(label));
  }
});
