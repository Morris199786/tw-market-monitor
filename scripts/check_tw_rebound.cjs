'use strict';
// Run from the repository with: node scripts/check_tw_rebound.cjs
const assert = require('node:assert/strict');
const { build, checkPrice } = require('../assets/fz14-support.js');

// Warm up, correct 10%, then close twice above the five-day average.
const history = [...Array(130).fill(30000), 27000, 27000, 27100, 27300, 27500];
const signal = history.length;
const date = i => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);

function replay({ close = 28000, red = false, after = [], gap = -1, start = date(0) } = {}) {
  const rows = [...history, close, ...after].map((index, i) => ({
    date: date(i), index, foreign: i, complete: true,
    advances: 80, declines: 20, pct20: i < signal ? 15 : 35
  }));
  const risks = new Map(rows.map(({ date }, i) => [date,
    i === signal && !red ? { score: 45, level: 1 } :
    { score: i === signal ? 70 : 85, level: 3 }
  ]));
  if (gap >= 0) risks.get(date(signal + gap)).futuresReady = false;
  return [...build(rows, risks, start).values()].slice(signal);
}

assert.equal(replay({ red: true })[0].status, 'risk');
assert.equal(replay({ gap: 0 })[0].status, 'missing');
assert.equal(replay({ gap: 0, start: date(signal + 1) })[0].status, 'confirm');
assert.equal(replay({ gap: 1, after: [26999.99] })[1].status, 'failed');
assert.notEqual(replay({ close: 27809.99 })[0].status, 'confirm');
assert.equal(replay({ close: 27810 })[0].status, 'confirm');
assert.equal(replay({ close: 28350 })[0].status, 'confirm');
assert.equal(replay({ close: 28350.01 })[0].status, 'late');
assert.equal(checkPrice(27000, 28350).position, 'inside');
assert.equal(checkPrice(27000, 28350.01).position, 'above');
assert.equal(checkPrice(27000, 26999.99).position, 'below');
assert.equal(checkPrice(100.19, 105.20).limit, 105.19); // never round the cap up

// Tomorrow's red light, retest and later failure cannot change today's result.
const path = replay({ after: [27000, 26999.99, 26500] });
assert.deepEqual(path.slice(0, 1), replay());
assert.deepEqual(path.slice(0, 2), replay({ after: [27000] }));
assert.deepEqual(path.slice(0, 3).map(s => s.status), ['confirm', 'warning', 'failed']);
assert.deepEqual(path.filter(s => s.exitNextOpen).map(s => s.day), [2]);
assert.equal(path[2].low, 27000);
assert.equal(path[2].entryDate, date(signal));

// The original low must survive rolling out of the latest 20 closes.
const held = Array(19).fill(28000);
const last = replay({ after: [...held, 26999.99] })[20];
assert.equal(last.status, 'failed');
assert.equal(last.exitNextOpen, true);
const expired = replay({ after: [...held, 27000, 26999.99] });
assert.equal(expired[20].status, 'ended');
assert.ok(!expired.some(s => s.exitNextOpen));
console.log('Taiwan rebound checks passed');
