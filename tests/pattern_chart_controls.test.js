const test = require('node:test');
const assert = require('node:assert/strict');
const {transform, minBars} = require('../assets/pattern_chart_controls');

test('pinch keeps the bar under the midpoint, including a moving midpoint', () => {
  const span = {start:20, end:60};
  assert.deepEqual(transform(80, span, 2, .25, .25), {start:25, end:45});
  assert.deepEqual(transform(80, span, 2, .25, .5), {start:20, end:40});
  assert.deepEqual(transform(80, span, .5, .5, .5), {start:0, end:80});
});

test('panning stops at history boundaries and never changes the candle count', () => {
  const span = {start:10, end:20};
  assert.deepEqual(transform(25, span, 1, .5, .8), {start:7, end:17});
  assert.deepEqual(transform(25, span, 1, .5, 2), {start:0, end:10});
  assert.deepEqual(transform(25, span, 1, .5, -1), {start:15, end:25});
});

test('button zoom preserves the right edge and handles short histories', () => {
  assert.deepEqual(transform(25, {start:0, end:25}, 100, 1, 1), {start:25-minBars, end:25});
  for (const end of [0,1,2]) {
    const span = {start:0, end};
    assert.deepEqual(transform(end, span, 2, .5, .5), span);
  }
});
