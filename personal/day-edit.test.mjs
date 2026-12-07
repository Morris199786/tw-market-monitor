import test from 'node:test';
import assert from 'node:assert/strict';
import {initial,applyFill} from './ledger.mjs';
import {normalizeFill} from './costs.mjs';
import {appendEvent,revise} from './day-edit.mjs';
const day='2026-12-07',p={orders:[{ticker:'2330',side:'buy',shares:2000,gross:1000000}]};
const f={ticker:'2330',side:'buy',shares:1000,price:500,session:day};
function setup(mode='cash'){const a=initial(mode,1000000),fill=normalizeFill(a,f);return appendEvent(a,applyFill(a,fill),day,{kind:'fill',id:'a',fill})}
test('margin automatic principal and personal fee',()=>{const a=initial('margin',1000000);a.costs={discount:5,minFee:10};const x=applyFill(a,f);assert.equal(x.positions[0].principal,300000);assert.equal(x.cash,799643.75)});
test('edit and delete same-day replay',()=>{const a=setup(),b=revise(a,day,'a',{...f,price:400},p).next;assert.equal(b.positions[0].mark,400);assert.ok(Math.abs(b.cash-599840.4)<1e-6);const c=revise(b,day,'a',null,p).next;assert.equal(c.cash,1000000);assert.equal(c.positions.length,0)});
test('reject past day, pending close and overfill',()=>{const a=setup();assert.throws(()=>revise(a,'2026-12-08','a',f,p));assert.throws(()=>revise({...a,pending_close:{}},day,'a',f,p));assert.throws(()=>revise(a,day,'a',{...f,shares:3000},p))});
test('preserve subsequent cost settings',()=>{const a=setup(),c={discount:5,minFee:20,taxRate:.003,interestRate:.0625};const b=appendEvent(a,{...a,costs:c,revision:a.revision+1},day,{kind:'costs',costs:c});const x=revise(b,day,'a',{...f,fee:100},p).next;assert.equal(x.costs.discount,5);assert.equal(x.cash,499900)});

test('margin same-day correction may exceed recommendation if cash allows',()=>{const a=setup('margin'),one={orders:[{ticker:'2330',side:'buy',shares:1000,gross:500000}]};const b=revise(a,day,'a',{...f,shares:2000},one).next;assert.equal(b.positions[0].shares,2000);assert.equal(b.positions[0].principal,600000);assert.ok(Math.abs(b.cash-599601)<1e-6);assert.throws(()=>revise(a,day,'a',{...f,shares:6000},one));assert.throws(()=>revise(a,day,'a',{...f,shares:1500},one));});
