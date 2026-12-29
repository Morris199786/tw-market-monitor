import test from 'node:test';
import assert from 'node:assert/strict';
import {buildUniverse, classify, dualSummary, isNew, momentum, readSnapshot, sectorChoices, selectScope} from '../assets/advanced_flows_model.mjs';

test('picker reorders each close, keeps ties stable and places missing returns below losses', () => {
  const sectorNames = Object.freeze(['缺值', '平盤', '跌', '漲一', '漲二', '無報價']);
  const sectorReturns5d = {缺值: null, 平盤: 0, 跌: -1.5, 漲一: 3, 漲二: 3};
  const names = returns => sectorChoices({sectorNames, sectorReturns5d: returns}).map(s => s.name);
  assert.deepEqual(names(sectorReturns5d), ['漲一', '漲二', '平盤', '跌', '缺值', '無報價']);
  assert.deepEqual(names({...sectorReturns5d, 漲二: 12}).slice(0, 2), ['漲二', '漲一']);
  assert.deepEqual(names(undefined), sectorNames);
});

const dates = Array.from({length: 20}, (_, i) =>
  new Date(Date.UTC(2026, 10, 2 + i + 2 * Math.floor(i / 5))).toISOString().slice(0, 10));

function fixture() {
  const institutional = dates.map(date => ({date, available: true, trust_lots: 0, foreign_lots: 0}));
  const stock = {name: '甲公司', sectors: ['衛星', '網通'], institutional};
  const detail = {
    as_of_date: dates.at(-1), dates_by_period: {20: dates}, stocks: {1234: stock},
    sectors: {'衛星': {member_tickers: ['1234']}, '網通': {member_tickers: ['1234']}}
  };
  const master = {stocks: {1234: {shares_issued: 1_000_000}}};
  return {detail, master, institutional};
}

test('calculates net lots by session date and preserves reversals and fractional lots', () => {
  const {detail, master, institutional} = fixture();
  Object.assign(institutional[14], {trust_lots: 10.035, foreign_lots: -2});
  Object.assign(institutional[15], {trust_lots: -0.034, foreign_lots: 12});
  institutional.reverse();
  const {rows, dates: actual} = buildUniverse(detail, master);
  assert.deepEqual(actual, dates);
  const {trust, foreign} = rows[0];
  assert.equal(trust.month, 10.001);
  assert.equal(trust.week, -0.034);
  assert.ok(Math.abs(trust.pct - 1.0001) < 1e-10);
  assert.ok(Math.abs(trust.pace - (-0.034 / 10.001 * 100)) < 1e-10);
  assert.equal(foreign.pace, 120);
  assert.equal(classify(rows[0], 'trust', 1), 'strong');
  assert.equal(classify(rows[0], 'trust', 2), 'watch');
  assert.equal(classify(rows[0], 'foreign', 1), 'other');
});

test('zero and net selling have no weekly share of monthly buying', () => {
  const {detail, master, institutional} = fixture();
  institutional[19].foreign_lots = -1;
  const [row] = buildUniverse(detail, master).rows;
  for (const investor of ['trust', 'foreign']) {
    assert.equal(row[investor].pace, null);
    assert.equal(classify(row, investor, 1), 'other');
  }
});

test('rejects invalid 20-session calendars or a mismatched closing date', () => {
  const {detail, master} = fixture();
  const duplicate = [dates[0], dates[0], ...dates.slice(2)];
  const unsorted = [dates[1], dates[0], ...dates.slice(2)];
  for (const invalid of [dates.slice(1), duplicate, unsorted]) {
    assert.throws(() => buildUniverse({...detail, dates_by_period: {20: invalid}}, master));
  }
  assert.throws(() => buildUniverse({...detail, as_of_date: dates[18]}, master));
});

test('missing sessions, duplicate sessions, absent flows or invalid shares exclude the stock', () => {
  for (const invalidate of [
    days => days.splice(5, 1),
    days => { days[1].date = days[0].date; },
    days => { days[0].available = false; },
    days => { delete days[0].available; },
    days => { days[5].trust_lots = null; },
    days => { days[19].foreign_lots = null; },
    (_, stock) => { stock.shares_issued = 0; },
    (_, stock) => { stock.shares_issued = -1; }
  ]) {
    const {detail, master, institutional} = fixture();
    invalidate(institutional, master.stocks[1234]);
    const {rows, excluded} = buildUniverse(detail, master);
    assert.equal(rows.length, 0, invalidate.toString());
    assert.deepEqual(excluded.map(row => row.ticker), ['1234']);
  }
});

test('sector unions count a multi-sector stock once, including in exclusions', () => {
  const {detail, master, institutional} = fixture();
  const universe = buildUniverse(detail, master);
  const sectors = ['衛星', '網通'];
  assert.equal(selectScope(universe, null).rows.length, 1);
  assert.equal(selectScope(universe, ['網通']).rows.length, 1);
  assert.equal(selectScope(universe, sectors).rows.length, 1);
  assert.equal(selectScope(universe, ['機器人']).rows.length, 0);
  institutional.pop();
  const incomplete = buildUniverse(detail, master);
  assert.equal(selectScope(incomplete, sectors).excluded.length, 1);
  assert.equal(selectScope(incomplete, ['機器人']).excluded.length, 0);
});

test('weekly concentration, reversal and selling are distinct and require monthly net buying', () => {
  const trend = week => momentum({month: 100, week, pace: week});
  assert.equal(trend(-1), '近週轉賣');
  assert.equal(trend(0), '近週持平');
  assert.equal(trend(49.99), '週買超未過半');
  assert.equal(trend(50), '近週集中');
  assert.equal(trend(100), '近週集中');
  assert.equal(trend(100.001), '由賣轉買');
  assert.equal(momentum({month: -1, week: 2, pace: null}), null);
});

test('published shares preserve the original ratios, including odd lots, and reject mixed dates', () => {
  const {detail, master, institutional} = fixture();
  Object.assign(institutional[14], {trust_lots: 10.035, foreign_lots: -2});
  Object.assign(institutional[15], {trust_lots: -0.034, foreign_lots: 12});
  const row = {ticker:'1234', name:'甲公司', sectors:['衛星', '網通'], issued:1_000_000,
    trust:[10_001, -34], foreign:[10_000, 12_000]};
  const snapshot = {schema:1, dates, as_of_date:dates.at(-1), sectorNames:row.sectors, rows:[row], excluded:[]};
  assert.deepEqual(readSnapshot(snapshot), buildUniverse(detail, master));
  assert.throws(() => readSnapshot({...snapshot, as_of_date:dates[0]}));
  assert.throws(() => readSnapshot({...snapshot, dates:[dates[1], ...dates.slice(1)]}));
  assert.throws(() => readSnapshot({...snapshot, rows:[{...row, trust:[1, null]}]}));
});

test('market scope includes stocks without a heatmap tag and keeps partial records out of rankings', () => {
  const row = {ticker:'1102', name:'亞泥', market:'twse', sectors:[], issued:1_000_000,
    trust:[20_000, 13_000], foreign:[-800, -400]};
  const partial = {ticker:'6230', name:'尼得科超眾', market:'twse', sectors:[], availableDays:19};
  const feed = {schema:1, scope:'twse_tpex', dates, as_of_date:dates.at(-1), sectorNames:['衛星'],
    rows:[row], excluded:[partial]};
  const view = readSnapshot(feed);
  assert.equal(selectScope(view, null).rows[0].market, 'twse');
  assert.equal(selectScope(view, null).rows.length, 1);
  assert.equal(selectScope(view, null).excluded[0].availableDays, 19);
  assert.deepEqual(selectScope(view, ['衛星']), {rows:[], excluded:[]});
  assert.throws(() => readSnapshot({...feed, excluded:[{...partial, ticker:row.ticker}]}));
  assert.throws(() => readSnapshot({...feed, excluded:[{...partial, availableDays:null}]}));
});

test('new entries need a prior session and a real entry into the group', () => {
  const row = (trust, foreign, prev) => ({trust: {pct: trust}, foreign: {pct: foreign},
    ...(prev && {prev: {trust: {pct: prev[0]}, foreign: {pct: prev[1]}}})});
  assert.equal(isNew(row(1.1, 0, [0.9, 0]), 'trust', 'strong', 1), true);
  assert.equal(isNew(row(1.1, 0, [1.05, 0]), 'trust', 'strong', 1), false);
  assert.equal(isNew(row(1.1, 0), 'trust', 'strong', 1), false);
  assert.equal(isNew(row(5, 1.2, [6, 0.4]), 'trust', 'dual', 1), true);
  assert.equal(isNew(row(0.8, 0, [1.3, 0]), 'trust', 'watch', 1), false);
  assert.equal(isNew(row(0.2, 0, [-0.1, 0]), 'trust', 'watch', 1), true);
  assert.equal(isNew(row(1.1, 0, [0.9, 0]), 'trust', 'all', 1), true);
});

test('overview dual list uses the page rule, puts new entries first and rejects the wrong scope', () => {
  const row = (ticker, trust, foreign, prev) => ({ticker, name: ticker, sectors: [], market: 'twse', issued: 10000,
    trust: [trust, 0], foreign: [foreign, 0], prev});
  const data = {schema: 1, scope: 'twse_tpex', as_of_date: dates[19], previous_date: dates[18], dates,
    sectorNames: ['x'], excluded: [], rows: [row('1', 500, 400, [500, 400]), row('2', 110, 120, [90, 120]), row('3', 100, 900, [0, 0])]};
  const {items, date} = dualSummary(data);
  assert.equal(date, dates[19]);
  assert.deepEqual(items.map(x => [x.ticker, x.fresh]), [['2', true], ['1', false]]);
  assert.throws(() => dualSummary({...data, scope: undefined}));
});
