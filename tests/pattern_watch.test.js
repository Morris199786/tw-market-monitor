'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const watch = require('../assets/pattern_watch.js');

const base = {ticker:'A', pattern:'flat', as_of:'2026-12-24', price:98, pivot:100, stop:90,
  status:'near', qualified:false, conditions:[{label:'右側量縮',passed:true}]};
const crossed = {...base,ticker:'B',price:101,status:'breakout',breakout_date:'2026-12-24',
  breakout_volume_confirmed:true,conditions:[{label:'右側量縮',passed:false}]};

test('rank unique companies without mutating the published items or qualification', () => {
  const extended = {...crossed,ticker:'D',price:111,qualified:true,conditions:base.conditions};
  const forming = {...base,ticker:'C',price:97,conditions:[]};
  const items = [extended,forming,crossed,{...crossed,pattern:'cheat'},base];
  const before = JSON.stringify(items);
  const ranked = watch.rank(items);
  assert.deepEqual(ranked.map(s => s.ticker),['A','B','C','D']);
  assert.deepEqual(ranked.map(watch.group),['near','retest','forming','extended']);
  assert.equal(before,JSON.stringify(items));
  assert.equal(ranked[3].qualified,true);
  assert.match(watch.next(crossed),/突破前未量縮/);
});
test('boundary prices are inclusive and provisional low overrides proximity', () => {
  assert.equal(watch.group({...crossed,pivot:190,price:199.5}),'retest');
  assert.equal(watch.group({...crossed,pivot:190,price:200}),'extended');
  assert.equal(watch.group({...base,price:95}),'near');
  assert.equal(watch.group({...base,price:94.9}),'forming');
  const falling={...base,pattern:'vcp',segments:[{end_date:base.as_of}]};
  assert.equal(watch.group(falling),'forming');
  assert.match(watch.next(falling),/等低點守穩/);
});
test('do not pad empty lists or present failed setups, keep volume caveats', () => {
  assert.deepEqual(watch.rank([]),[]);
  assert.deepEqual(watch.rank([{...base,status:'failed'}]),[]);
  assert.match(watch.next({...crossed,breakout_volume_confirmed:false}),/突破量不足/);
});
