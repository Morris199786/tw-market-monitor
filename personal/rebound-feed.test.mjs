import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSignal} from './ingest.mjs';

const execution = '2026-12-15';
function fixture() {
  const date = '2026-12-14';
  const score_dates = Array.from({length:60}, (_,i) =>
    new Date(Date.parse(date) - (59-i)*86400000).toISOString().slice(0,10));
  const stocks = Object.fromEntries(Array.from({length:100}, (_,i) =>
    [String(2000+i), {eligible:false, close:100}]));
  return {
    date, schema:1, score_dates, scores:score_dates.map(() => 45), stocks,
    rebound:{date, state:'confirm', level:1, close:28000, low:27000,
      lowDate:'2026-12-09', episode:date, day:0},
    etf0050:{date, name:'元大台灣50', close:87.05, previousClose:86.15,
      reference:86.15, corporateAction:false}
  };
}

test('dated WAIT and 0050 are optional on archived snapshots, separate from regular stocks',()=>{
  const s=fixture();
  assert.equal(validateSignal(s,execution),true);
  s.etf0050=null;
  assert.equal(validateSignal(s,execution),true);
  s.stocks['0050']={eligible:true,score:100,close:87.05};
  assert.throws(()=>validateSignal(s,execution),/rebound/);
  delete s.stocks['0050'];
  delete s.rebound;
  delete s.etf0050;
  assert.equal(validateSignal(s,execution),true);
});

test('reject stale prices, contradictory corporate action flags, late or red confirmations',()=>{
  for(const patch of [{date:'2026-12-11'}, {close:0}, {reference:82}]) {
    const s=fixture();
    Object.assign(s.etf0050,patch);
    assert.throws(()=>validateSignal(s,execution),/0050/);
  }
  for(const patch of [{level:3}, {close:28350.01}, {day:1}, {episode:'2026-12-11'}]) {
    const s=fixture();
    Object.assign(s.rebound,patch);
    assert.throws(()=>validateSignal(s,execution),/rebound/);
  }
});

test('the same low is a retest, one tick below it is a failure',()=>{
  const s=fixture();
  Object.assign(s.rebound,{state:'warning',episode:'2026-12-11',day:1,close:27000});
  assert.equal(validateSignal(s,execution),true);
  s.rebound.state='failed';
  assert.throws(()=>validateSignal(s,execution),/rebound/);
  s.rebound.close=26999.99;
  assert.equal(validateSignal(s,execution),true);
});
