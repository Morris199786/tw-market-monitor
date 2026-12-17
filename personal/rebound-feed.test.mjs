import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSignal,reboundSupplement} from './ingest.mjs';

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

function rebound992() {
  const s=fixture();
  Object.assign(s.rebound,{wave:'2026-12-09',first:true,rapid:true,drawdown:-.105,dayReturn:.03});
  s.etf00992A={date:s.date,name:'主動群益科技創新',open:12,high:12.5,low:11.9,close:12.35,
    previousClose:11.67,reference:11.67,corporateAction:false,volume:76179055};
  return s;
}

test('dated 00992A OHLC and rapid wave coexist with WAIT and the legacy quote',()=>{
  const s=rebound992();
  assert.equal(validateSignal(s,execution),true);
  Object.assign(s.rebound,{state:'watch',level:3,first:false});
  assert.equal(validateSignal(s,execution),true);
  s.etf00992A=null;
  assert.equal(validateSignal(s,execution),true);
  for(const patch of [{date:'2026-12-11'},{volume:0},{low:12.01},{high:12.3},{open:0},{reference:10}]){
    const z=rebound992();Object.assign(z.etf00992A,patch);
    assert.throws(()=>validateSignal(z,execution),/00992A/);
  }
  for(const patch of [{wave:execution},{rapid:false},{dayReturn:.0299},{drawdown:-.1},{first:1}]){
    const z=rebound992();Object.assign(z.rebound,patch);
    assert.throws(()=>validateSignal(z,execution),/wave/);
  }
});

test('same-day upgrade only adds the 00992A fields, never a price or stock revision',()=>{
  const prior=fixture(), current=rebound992();
  assert.equal(reboundSupplement(prior,current),true);
  const noQuote={...current,etf00992A:null};
  assert.equal(reboundSupplement(noQuote,current),true);
  assert.equal(reboundSupplement(current,noQuote),true);
  const change=structuredClone(current);
  change.etf00992A.close=12.3;
  assert.equal(reboundSupplement(current,change),false);
  change.stocks['2000'].close=110;
  assert.equal(reboundSupplement(prior,change),false);
  change.stocks['2000'].close=100;
  change.rebound.level=2;
  assert.equal(reboundSupplement(prior,change),false);
});
