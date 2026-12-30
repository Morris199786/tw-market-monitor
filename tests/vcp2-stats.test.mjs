import assert from 'node:assert/strict';
import {test} from 'node:test';
import {summarize} from '../assets/vcp2_stats.mjs';

function pick(rank, three, five, limitUp = false) {
  const exit = net => net == null ? null : {price: 100 * (1 + net), net, limitDown: false};
  return {rank, ticker: String(1000 + rank), name: '測試' + rank, open: 100, limitUp,
    results: {3: exit(three), 5: exit(five)}};
}

function batch(...picks) {
  return {signal: '2026-12-08', entry: '2026-12-09',
    exits: {3: '2026-12-11', 5: '2026-12-15'}, picks};
}

const empty = {n: 0, wins: 0, winRate: null, mean: null, median: null};

test('counts each trade, rank and daily portfolio in its own sample', () => {
  const first = batch(pick(2, 0, -.125), pick(1, .125, .25));
  const second = {...batch(pick(1, -.25, .125)), signal: '2026-12-09', entry: '2026-12-10'};
  const {stats, days} = summarize([first, second]);
  assert.deepEqual(stats[3].ranks[0], {n: 2, wins: 1, winRate: .5, mean: -.0625, median: -.0625});
  assert.deepEqual(stats[3].ranks[1], {n: 1, wins: 0, winRate: 0, mean: 0, median: 0});
  assert.equal(stats[3].ranks.length, 5);
  assert.deepEqual(stats[3].ranks[4], empty);
  assert.equal(stats[3].stock.median, 0);
  assert.equal(stats[3].stock.winRate, 1 / 3);
  assert.equal(stats[3].portfolio.winRate, .5);
  assert.equal(stats[5].stock.winRate, 2 / 3);
  assert.equal(stats[5].portfolio.winRate, 1);
  assert.deepEqual(days.map(day => day.returns), [{3: .025, 5: .025}, {3: -.05, 5: .025}]);
  assert.ok(days.every(day => day.included));
  assert.equal('returns' in first, false);
});

test('matching requires both exits and full prices, retaining pending days for display', () => {
  const complete = batch(pick(1, .25, -.5));
  const pending = batch(pick(1, -.25, .125));
  pending.exits[5] = null;
  const missing = batch(pick(1, .25, -.5), pick(2, .5, null));
  const dates = [complete, pending, missing];
  const {stats, days} = summarize(dates);
  assert.equal(stats[3].stock.n, 4);
  assert.equal(stats[5].stock.n, 2);
  assert.equal(stats[5].portfolio.n, 1);
  assert.deepEqual(days[2].returns, {3: .15, 5: null});
  const matched = summarize(dates, {matched: true});
  assert.deepEqual(matched.days.map(day => day.included), [true, false, false]);
  assert.deepEqual(matched.days[1].returns, {3: -.05, 5: null});
  for (const h of [3, 5]) {
    assert.equal(matched.stats[h].stock.n, 1);
    assert.equal(matched.stats[h].portfolio.n, 1);
    assert.equal(matched.stats[h].ranks[0].n, 1);
  }
});

test('skip open limits keeps 20% position sizes, omits skipped trades and preserves ranks', () => {
  const traded = batch(pick(1, .5, .5, true), pick(2, .25, -.25));
  const allCash = batch(pick(1, null, null, true));
  const unknown = batch(pick(1, .5, -.5, null));
  assert.equal(summarize([traded, unknown]).stats[3].stock.n, 3);
  const {stats, days} = summarize([traded, allCash, unknown], {skipLimit: true});
  assert.deepEqual(days.map(day => day.returns), [
    {3: .05, 5: -.05}, {3: 0, 5: 0}, {3: null, 5: null}
  ]);
  assert.deepEqual(stats[3].ranks[0], empty);
  assert.equal(stats[3].ranks[1].mean, .25);
  assert.equal(stats[3].stock.n, 1);
  assert.equal(stats[3].portfolio.winRate, .5);
  assert.equal(stats[5].portfolio.winRate, 0);
});

test('empty, missing, invalid and pre-entry quotes never become zero-return samples', () => {
  const bad = batch(pick(1, NaN, Infinity), pick(2, .25, .25), pick(3, .25, .25));
  bad.picks[1].open = null;
  bad.picks[2].results[3].price = 0;
  bad.picks[2].results[5].price = null;
  const waiting = {...batch(pick(1, .25, .25)), entry: null};
  for (const input of [[], [batch(), bad, waiting]]) {
    const {stats, days} = summarize(input);
    for (const h of [3, 5]) {
      assert.deepEqual(stats[h].portfolio, empty);
      assert.deepEqual(stats[h].stock, empty);
      assert.ok(days.every(day => day.returns[h] === null));
    }
  }
});
