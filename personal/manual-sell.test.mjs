import test from 'node:test';
import assert from 'node:assert/strict';
import {initial,applyFill} from './ledger.mjs';
import {appendEvent,revise} from './day-edit.mjs';
import {remainingOrders} from './progress.mjs';
const day='2026-12-08',prev='2026-12-07',plan={orders:[]};
for(const mode of ['cash','margin'])test('manual sell partial/full, edit/delete '+mode,()=>{
 const a=applyFill(initial(mode,6000000),{ticker:'2330',side:'buy',shares:3000,price:100,session:prev});
 const fill={ticker:'2330',side:'sell',shares:1000,price:110,session:day,source:'manual_sell'};
 const b=appendEvent(a,applyFill(a,fill),day,{kind:'fill',id:'x',fill});
 assert.equal(b.positions[0].shares,2000);assert.ok(b.cash>a.cash);
 assert.deepEqual(remainingOrders(plan,[fill]),[]);
 const c=revise(b,day,'x',{...fill,shares:2000},plan).next;
 assert.equal(c.positions[0].shares,1000);assert.equal(c.editDay.events[0].fill.source,'manual_sell');
 const d=revise(c,day,'x',null,plan).next;assert.equal(d.positions[0].shares,3000);assert.equal(d.cash,a.cash);
 assert.throws(()=>applyFill(a,{...fill,shares:4000}),/oversell/);
 assert.throws(()=>revise(b,day,'x',{...fill,side:'buy'},plan),/自主賣出/);
});
test('outside plan is still rejected unless explicitly manual sell',()=>{assert.throws(()=>remainingOrders(plan,[{side:'buy',ticker:'2330',shares:1000,price:100}]),/outside plan/);assert.throws(()=>remainingOrders(plan,[{source:'manual_sell',side:'buy',ticker:'2330',shares:1000,price:100}]),/outside plan/)});
