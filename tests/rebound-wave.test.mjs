import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reboundWaves} from '../scripts/rebound_wave.cjs';

const series=(prices,confirms=[])=>{
  const rows=prices.map((index,i)=>({index,date:'2026-04-'+String(i+1).padStart(2,'0')}));
  const tracker=new Map(confirms.map(i=>[rows[i].date,{status:'confirm'}]));
  return Array.from(reboundWaves(rows,tracker).values());
};

test('strict 10% drop, inclusive 3% daily return and one signal until a 10% recovery',()=>{
  const prices=[100,90,93,80,82.4,75,82.5,74,77];
  const x=series(prices,[4,5]);
  assert.equal(x[2].rapid,false);
  assert.equal(x[4].first,true);
  assert.equal(x[4].rapid,true);
  assert.equal(x[5].first,false);
  assert.equal(x[6].rapid,true);
  assert.equal(x[6].first,false);
  assert.equal(x[6].wave,'2026-04-04');
  assert.equal(x[6].drawdown,-.25);
  assert.equal(x[8].first,true);
  assert.equal(x[8].wave,'2026-04-08');
  assert.deepEqual(x.slice(0,6),series(prices.slice(0,6),[4,5]));
});

test('WAIT can fire outside a wave or before a rally, and the trigger can be the recovery close itself',()=>{
  const x=series([100,103,88,89,94,100],[1,3]);
  assert.equal(x[1].first,true);
  assert.equal(x[3].first,true);
  assert.equal(x[4].first,false);
  assert.equal(x[5].first,false);
  const y=series([100,88,98,102]);
  assert.equal(y[2].first,true);
  assert.equal(y[3].rapid,false);
});
