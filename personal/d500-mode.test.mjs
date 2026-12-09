import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from './engine.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
test('D500 margin independent ranking; cash unchanged; existing margin position retained',async()=>{
 const stock=(name,score)=>({name,close:100,eligible:true,score,valid:true,near_high:.99,relative15:true,vc_eligible:true,ma20:95});
 const signal={date:'2026-12-09',scores:Array(100).fill(20),cash_model:'F-H2.5',margin_model:'VC-P2',stocks:{'2330':stock('cash',99)},margin_stocks:{'2330':stock('cash',50),'2329':stock('D500',99)}};
 const account={cash:6000000,positions:[]};
 const cash=plan({...account,mode:'cash'},signal);
 assert.deepEqual(cash,plan({...account,mode:'cash'},{...signal,margin_stocks:undefined}));
 assert(cash.orders.every(o=>o.ticker==='2330'));
 const margin=plan({...account,mode:'margin'},signal);
 assert(margin.orders.some(o=>o.ticker==='2329'));
 const state={...account,mode:'margin',positions:[{ticker:'2329',shares:1000,entry_adjusted:90,principal:60000,interest:0,entry_date:'2026-12-08'}]};
 assert.equal(await withHeldQuotes({},state,signal),signal);
 assert(plan(state,signal).holds.some(x=>x.ticker==='2329'));
});
