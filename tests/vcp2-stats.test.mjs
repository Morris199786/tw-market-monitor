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

test('counts trades separately across ranks and days with different sample sizes', () => {
  const first = batch(pick(2, 0, -.125), pick(1, .125, .25));
  const second = {...batch(pick(1, -.25, .125)), signal: '2026-12-09', entry: '2026-12-10'};
  const {stats, days} = summarize([first, second]);
  assert.deepEqual(stats[3].ranks[0], {n: 2, wins: 1, winRate: .5, mean: -.0625, median: -.0625});
  assert.deepEqual(stats[3].ranks[1], {n: 1, wins: 0, winRate: 0, mean: 0, median: 0});
  assert.equal(stats[3].ranks.length, 5);
  assert.deepEqual(stats[3].ranks[4], empty);
  assert.equal(stats[3].stock.median, 0);
  assert.equal(stats[3].stock.winRate, 1 / 3);
  assert.equal(stats[3].stock.mean, -.125 / 3);
  assert.equal(stats[5].stock.winRate, 2 / 3);
  assert.equal(stats[5].stock.mean, .25 / 3);
  assert.deepEqual(days.map(d => d.daily[3].mean), [.0625, -.25]);
  assert.deepEqual(days.map(d => d.daily[5].mean), [.0625, .125]);
  assert.equal('daily' in first, false);
});

test('each horizon counts available returns independently and retains pending days', () => {
  const complete = batch(pick(1, .25, -.5));
  const pending = batch(pick(1, -.25, .125));
  pending.exits[5] = null;
  const missing = batch(pick(1, .25, -.5), pick(2, .5, null));
  const dates = [complete, pending, missing];
  const {stats, days} = summarize(dates);
  assert.equal(stats[3].stock.n, 4);
  assert.equal(stats[5].stock.n, 2);
  assert.deepEqual(days.map(d => d.daily[3].n), [1, 1, 2]);
  assert.deepEqual(days.map(d => d.daily[5].n), [1, 0, 1]);
  assert.deepEqual(stats[3].ranks.map(r => r.n), [3, 1, 0, 0, 0]);
  assert.deepEqual(stats[5].ranks.map(r => r.n), [2, 0, 0, 0, 0]);
  assert.equal(days[1].picks[0].results[5], null);
  assert.equal(days[2].daily[3].mean, .375);
  assert.equal(days[2].daily[5].mean, -.5);
});

test('a full top five gives five trades and one open limit-up leaves four at original ranks', () => {
  const full = batch(...[1,2,3,4,5].map(rank => pick(rank, .25, -.25)));
  const partial = batch(pick(1, .5, .5, true), ...full.picks.slice(1));
  const {stats, days} = summarize([full, partial]);
  for (const h of [3,5]) {
    assert.equal(stats[h].stock.n, 9);
    assert.deepEqual(stats[h].ranks.map(s => s.n), [1,2,2,2,2]);
    assert.deepEqual(days.map(d => d.daily[h].n), [5,4]);
    assert.equal(days[1].daily[h].mean, h === 3 ? .25 : -.25);
    assert.equal(days[1].picks[0].results[h], null);
    assert.equal(partial.picks[0].results[h].net, .5);
  }
  assert.equal(stats[3].stock.winRate, 1);
  assert.equal(stats[5].stock.winRate, 0);
  assert.deepEqual(days[1].picks.filter(p => p.entered).map(p => p.rank), [2,3,4,5]);
});

test('limit-ups and unconfirmed opens count neither as trades nor zero returns', () => {
  const allLimit = batch(pick(1, .5, .5, true), pick(2, -.5, -.5, true));
  const unknown = batch(pick(1, .5, -.5, null));
  const {stats, days} = summarize([allLimit, unknown]);
  for (const h of [3,5]) {
    assert.deepEqual(stats[h].stock, empty);
    assert.ok(days.every(day => day.daily[h].mean === null));
    assert.ok(days.every(day => day.picks.every(p => !p.entered && !p.results[h])));
  }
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
      assert.deepEqual(stats[h].stock, empty);
      assert.ok(days.every(day => day.daily[h].mean === null));
    }
  }
});
