import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../assets/fz14-core.js';
import {risk as paper} from '../scripts/strategy/engine.mjs';
import {risk as personal} from '../personal/engine.mjs';

// A single TX shock after the 60-session baseline. Vary today's cash and breadth
// without changing the TX series or the independently computed base score.
function run(cash, rise, priorShock = false) {
  const funds = [], futures = {}, base = new Map();
  for (let i = 0; i <= 85; i++) {
    const date = new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10);
    const net = (i % 7) - (i === 80 || i === 81 ? 10000 : 0);
    const index = 20000;
    funds.push({date, index, foreign: i === 80 ? cash : 10});
    futures[date] = {long: 10000 + net, short: 10000, net};
    const breadth5 = i === 80 ? rise : i === 81 && priorShock ? 15 : 0;
    base.set(date, {date, index, score: 56, level: 2, drop5: -breadth5, components: {}});
  }
  const byDate = core.buildTwFz14(funds, [], futures, base);
  return funds.slice(80).map(r => byDate.get(r.date));
}

test('fresh TX warning uses today’s cash and five-session breadth once', () => {
  for (const [cash,rise,bonus] of [[0,14.99,10],[1,14.99,5],[-1,15,5],[1,15,0]]) {
    const [r] = run(cash,rise);
    assert.equal(r.futures.fresh,true);
    assert.equal(r.futures.add,bonus);
    assert.equal(r.score,56+bonus);
    assert.equal(r.components.futuresWarning,bonus);
    assert.equal(r.level,bonus === 10 ? 3 : 2);
  }
});

test('new warnings override a running hold, pure holds keep 10 and expire on time', () => {
  const days = run(10,-12,true);
  assert.equal(days[0].futures.fz,true);
  assert.equal(days[0].futures.add,5);
  assert.equal(days[1].futures.fresh,true);
  assert.equal(days[1].futures.add,0);
  assert.deepEqual(days.map(r => r.futures.remain),[5,4,3,2,1,0]);
  assert.equal(days[4].futures.fresh,false);
  assert.equal(days[4].futures.add,10);
  assert.equal(days[5].futures.add,0);
});

test('VC-P2 paper and LINE defense count consecutive scores strictly below 50', () => {
  for (const risk of [paper,personal]) {
    const scores = [73,62.3652,50.75];
    assert.equal(risk(scores,'margin').confirmation,0);
    assert.equal(risk([...scores,49,50],'margin').confirmation,0);
    for (const [count,active] of [[0,true],[1,true],[2,true],[3,false]]) {
      const state = risk(scores,'margin');
      assert.equal(state.confirmation,count);
      assert.equal(state.defensive,active);
      scores.push(49.99);
    }
  }
});
