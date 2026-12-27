'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../assets/pattern_levels.js');

function series(n = 50) {
  return Array.from({ length: n }, (_, i) => ({
    time: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
    open: 171, close: 170, high: 172, low: 169, volume: 100
  }));
}
const setup = { pattern: 'flat', start: 40, end: 49, pivot: 174.5, pivot_at: 43, stop: 156.5 };
const level = (result, id) => result.levels.find(row => row.id === id);

test('two separate tests anchor a support band and the key highs stay clickable', () => {
  const bars = series();
  const lows = [167.5, 168.5, 169, 171.5, 170.5, 169, 171.5, 171, 169.5, 169];
  const highs = [170, 171, 173, 174.5, 174, 172.5, 173.5, 174.5, 173, 171.5];
  lows.forEach((low, i) => Object.assign(bars[i + 40], { low, high: highs[i], open: low, close: highs[i] }));
  bars[49].close = 170;
  const d = analyze(setup, bars);
  assert.deepEqual(level(d, 'pivot').indices, [43, 47]);
  assert.equal(level(d, 'extended').price, 183.225);
  assert.equal(d.triggerPrice, 175);
  assert.equal(d.formationClose, 170);
  assert.equal(d.breakoutRatio, null);
  const z = level(d, 'support');
  assert.deepEqual([z.price, z.high, z.indices], [169, 169.5, [42, 45, 48, 49]]);
  assert.equal(level(d, 'retest'), undefined);
});

test('secondary resistance requires separate visits and is cancelled by an intervening new high', () => {
  const bars = series();
  bars[40].high = bars[48].high = 173;
  assert.equal(level(analyze(setup, bars), 'resistance').price, 173);
  bars[46].high = 174;
  assert.equal(level(analyze(setup, bars), 'resistance'), undefined);
  assert.equal(level(analyze(setup, bars), 'support'), undefined);
});

test('breakout excludes its own volume while next threshold uses all latest 50 bars', () => {
  const bars = series(51);
  Object.assign(bars[49], { high: 174.5, close: 174 });
  Object.assign(bars[50], { open: 176, low: 175, high: 179, close: 178, volume: 201 });
  const s = { ...setup, breakout_date: bars[50].time };
  const d = analyze(s, bars);
  assert.equal(d.breakoutRatio, 2.01);
  assert.equal(d.thresholdShares, 154);
  assert.equal(d.formationClose, 174);
  assert.equal(d.breakoutClose, 178);
  const gap = level(d, 'support');
  assert.deepEqual([gap.price, gap.high], [174.5, 175]);
  assert.equal(level(d, 'retest').price, 174.5);
  bars.push({ ...bars[50], time: '2026-02-21', low: 174 });
  assert.equal(level(analyze(s, bars), 'support'), undefined);
  bars[50].volume = null;
  assert.equal(analyze(s, bars).breakoutRatio, null);
  assert.equal(analyze(s, bars).thresholdShares, null);
});

test('no synthetic volume baseline or missing-day price and no confirmation on a fresh low', () => {
  const bars = series(49);
  bars[48].low = 156.5;
  const d = analyze({ ...setup, end: 48, pattern: 'vcp' }, bars);
  assert.equal(d.provisional, true);
  assert.match(level(d, 'stop').reason, /尚未止穩/);
  assert.equal(d.thresholdShares, null);
  assert.equal(analyze(setup, bars).formationClose, null);
  assert.equal(analyze(setup, []).riskPct, null);
});

test('trigger is the first ordinary-share quote strictly above a pivot', () => {
  for (const [pivot, quote] of [[9.99, 10], [10, 10.05], [45.8, 45.85], [50, 50.1],
    [100, 100.5], [500, 501], [1000, 1005]]) {
    assert.equal(analyze({ ...setup, pivot }, series()).triggerPrice, quote);
  }
});

test('nearby MA50 and a partially filled gap retain distinct source dates', () => {
  const bars = series(52);
  for (const row of bars) Object.assign(row, { open: 173, close: 173, high: 174 });
  bars[43].high = 174.5;
  Object.assign(bars[50], { open: 177, low: 176, high: 179, close: 178 });
  Object.assign(bars[51], { open: 177, low: 175, high: 178, close: 176 });
  const d = analyze({ ...setup, breakout_date: bars[50].time }, bars);
  const retest = level(d, 'retest');
  assert.deepEqual([retest.price, retest.high], [173.16, 174.5]);
  assert.deepEqual(retest.indices, [43, 50, 51]);
  const gap = level(d, 'support');
  assert.deepEqual([gap.price, gap.high], [174, 175]);
  assert.deepEqual(gap.indices, [49, 50, 51]);
});
