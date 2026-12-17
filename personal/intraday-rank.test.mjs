import test from 'node:test';
import assert from 'node:assert/strict';
import {rankCandidates} from './intraday-rank.mjs';

function fixture(count = 1) {
  const base = {schema:1,date:'2026-12-18',previous:'2026-12-17', index:Array(20).fill(100),stocks:{}};
  const quotes = {index:100,stocks:new Map()};
  for (let i = 1; i <= count; i++) {
    const ticker = String(1000+i);
    base.stocks[ticker] = {
      name:'股票'+i, market:'tse', cash:true, margin:true, top10:1,
      prices:Array(20).fill(100), volumes:Array(19).fill(100),
      highs:[102,102], lows:[98,98]
    };
    quotes.stocks.set(ticker,{price:110, volume:100, high:120, low:100});
  }
  const run = mode => rankCandidates(base, quotes, mode);
  return {base,quotes,run,ids:mode => run(mode).top.map(x => x.ticker)};
}

test('cash and margin rank their own universes, use average percentile ties, and reprice each call', () => {
  const {base,quotes,run,ids} = fixture(4);
  base.stocks['1004'].cash = false;
  quotes.stocks.get('1004').price = 119;
  quotes.stocks.get('1003').volume = 500;
  assert.deepEqual(ids('cash'), ['1003','1001','1002']);
  assert.deepEqual(ids('margin'), ['1004','1003','1001','1002']);
  const {top,covered,universe} = run('cash');
  assert.equal(covered,3);
  assert.equal(universe,3);
  assert.deepEqual(top[0], {ticker:'1003',name:'股票3',price:110,score:100*(.85*(2/3)+.15)});
  assert.equal(top[1].score, 100*(.85*(2/3)+.15*.5));
  quotes.stocks.get('1001').price = 115;
  assert.deepEqual(ids('cash'), ['1001','1003','1002']);
  quotes.index = 110;
  assert.deepEqual(ids('cash'), ['1001']);
});

test('retains at most five and applies VC-P2 gates after counting the original top ten', () => {
  const {base,ids} = fixture(12);
  for (const stock of Object.values(base.stocks)) stock.top10 = 0;
  base.stocks['1005'].top10 = 1;
  base.stocks['1010'].top10 = 1;
  base.stocks['1011'].top10 = 1;
  base.stocks['1012'].top10 = 2;
  assert.deepEqual(ids('cash'), ['1001','1002','1003','1004','1005']);
  assert.deepEqual(ids('margin'), ['1005','1010','1012']);
});

test('requires strictly positive 5/10/20-day relative returns, a near-high close, and continuous prices', () => {
  const {base,quotes,ids} = fixture(7);
  base.stocks['1001'].prices[15] = 110;
  base.stocks['1002'].prices[10] = 110;
  base.stocks['1003'].prices[0] = 110;
  base.stocks['1004'].prices.splice(5,3,110,126,110);
  base.stocks['1005'].prices[2] = 123;
  base.stocks['1006'].prices[3] = null;
  assert.deepEqual(ids('cash'), ['1007']);
  quotes.index = 95;
  quotes.stocks.get('1007').price = 99;
  assert.deepEqual(ids('cash'), []);
});

test('VC-P2 veto needs both weak up-volume share and weak close location. Flat ranges are not missing candles', () => {
  const {base,quotes,ids} = fixture(5);
  for (const [ticker,stock] of Object.entries(base.stocks)) {
    stock.prices[18] = 101;
    stock.volumes[18] = 200;
    stock.highs = [110,110];
    stock.lows = [100,100];
    quotes.stocks.get(ticker).price = 104;
  }
  base.stocks['1002'].volumes[17] = 200; // Up-volume share exactly 60%.
  base.stocks['1003'].highs = [101,100];
  base.stocks['1003'].lows = [101,100];
  base.stocks['1004'].highs[0] = null;
  base.stocks['1005'].highs = [101,100];
  base.stocks['1005'].lows = [99,98];
  assert.deepEqual(ids('margin').sort(), ['1002','1003','1005']);
  assert.equal(ids('cash').length,5);
});

test('insufficient historic volume affects each strategy separately; does not invent prices', () => {
  const {base,ids} = fixture(4);
  base.stocks['1001'].volumes[0] = null;
  base.stocks['1002'].volumes.splice(15,2,null,null);
  base.stocks['1003'].volumes.splice(0,3,null,null,null);
  base.stocks['1004'].prices.pop();
  assert.deepEqual(ids('cash'), ['1001']);
  assert.deepEqual(ids('margin'), []);
});

test('enforces 95% current quote coverage independently and never reuses the cash pool for unavailable D500', () => {
  const {base,quotes,run} = fixture(20);
  base.stocks['1020'].cash = false;
  quotes.stocks.delete('1001');
  assert.equal(run('margin').covered,19);
  assert.throws(() => run('cash'),/coverage/);
  quotes.stocks.get('1010').high = null;
  assert.throws(() => run('margin'),/coverage/);
  for (const s of Object.values(base.stocks)) s.margin = false;
  assert.throws(() => run('margin'),/unavailable/);
});

test('rejects missing index and invalid inputs and leaves input fields intact', () => {
  const {base,quotes,run} = fixture();
  const copy = structuredClone({base,quotes});
  run('cash');
  run('margin');
  assert.deepEqual({base,quotes},copy);
  assert.throws(() => run('other'),/mode/);
  quotes.index = 0;
  assert.throws(() => run('cash'),/benchmark/);
  quotes.index = 101;
  base.index[3] = null;
  assert.throws(() => run('margin'),/benchmark/);
  base.previous = base.date;
  assert.throws(() => run('cash'),/history/);
});
