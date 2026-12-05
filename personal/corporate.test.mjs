import {test} from 'node:test';import assert from 'node:assert/strict';import {openingShares,cashEntitlement} from './corporate.mjs';import {initial} from './ledger.mjs';
const session='2026-12-07',ticker='1234',fill=(side,shares)=>({ticker,session,side,shares});
test('ex-date sale retains entitlement even when closing shares are zero',()=>assert.deepEqual(openingShares([],[fill('sell',1000)],session),{1234:1000}));
test('ex-date purchase has no entitlement',()=>assert.deepEqual(openingShares([{ticker,shares:1000}],[fill('buy',1000)],session),{}));
test('partial sale preserves full opening entitlement',()=>assert.deepEqual(openingShares([{ticker,shares:600}],[fill('sell',400)],session),{1234:1000}));
test('cash dividend receivable is idempotent and independent of closing holding',()=>{const e={ticker,session,kind:'cash',cashPerShare:3,payDate:'2026-12-28',verified:true};const a=cashEntitlement(initial('cash',100000),e,1000);assert.equal(a.receivables,3000);assert.equal(a.cash,100000);assert.deepEqual(cashEntitlement(a,e,1000),a);assert.throws(()=>cashEntitlement(a,{...e,verified:false},1000));assert.throws(()=>cashEntitlement(initial('margin',100000),e,1000))});
