import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initial,applyFill} from './ledger.mjs';
import {sessionUnits,addResumptionQuotes} from './exchange-events.mjs';
import {closeConfirmed} from './settlement.mjs';
import {dualStop} from './dual-stop-alert.mjs';
import {plan} from './engine.mjs';
import {referencePlan} from './push.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
import {nextTradingDay} from './calendar.mjs';

const oldDay='2026-12-16',day='2026-12-17',resume='2026-12-28',ticker='6870';
const source='date-verified official TWSE + TPEx close';
function portfolio(mode='cash'){
 const state=initial(mode,2e6);
 const pos={ticker,entry_date:'2026-12-11',entry_adjusted:650,mark:531,shares:1000,
  cost_basis:650000,principal:mode==='margin'?390000:0,interest:0,interest_through:oldDay};
 return {...state,positions:[pos],cash:state.cash-pos.cost_basis+pos.principal,last_close:oldDay};
}
function signal(date){
 const stocks=Object.fromEntries(['9900','4400','3300','2200','1100'].map((k,i)=>
  [k,{name:k,close:10,score:90-i,eligible:true,vc_eligible:true}]));
 return {schema:1,date,scores:[25],score_dates:[date],cash_model:'F-H2.5',margin_model:'VC-P2',
  stocks,margin_stocks:structuredClone(stocks)};
}
function settle(state,session,quotes={}){
 const evidence={session,previousSession:state.last_close,quotes,taiex:30000};
 const copy=structuredClone(evidence);
 const next=closeConfirmed({...state,pending_close:{session,confirmed:true,terms:[]}},evidence,[]);
 assert.deepEqual(evidence,copy);
 return next;
}
for(const mode of ['cash','margin']){
 test(mode+' freezes the announced security even if still ranked and preserves the strongest other names',async()=>{
  const account=portfolio(mode),snap=structuredClone(account);
  for(const date of [oldDay,day,'2026-12-18','2026-12-21','2026-12-22','2026-12-23','2026-12-24']){
   const s=signal(date),stocks=mode==='margin'?s.margin_stocks:s.stocks;
   stocks[ticker]={name:'騰雲',eligible:true,score:100,close:400,vc_eligible:true};
   for(const a of [account,{...account,positions:[{...account.positions[0],tactical:true}]}]){
    const p=plan(a,await withHeldQuotes({},a,s));
    assert.equal(p.valuationHolds.length,1);
    const h=p.valuationHolds[0];
    assert.equal(h.reason,nextTradingDay(date)===resume?'resuming':'suspended');
    assert.equal(h.asOf,oldDay);
    assert.equal(h.price,531);
    assert.equal(p.before.stock,531000);
    assert.deepEqual(p.unresolved,[]);
    assert.deepEqual(p.core,a===account?['9900','4400','3300','2200']:['9900','4400','3300','2200','1100']);
    assert.ok(p.orders.some(o=>o.ticker==='9900'));
    assert.ok(!p.orders.some(o=>o.ticker===ticker));
    assert.ok(!p.holds.some(o=>o.ticker===ticker));
   }
   const other=initial(mode,2e6);
   assert.ok(!plan(other,await withHeldQuotes({},other,s)).orders.some(o=>o.ticker===ticker));
   assert.equal(stocks[ticker].close,400);
  }
  assert.deepEqual(account,snap);
 });
 test(mode+' advances six confirmed closes without fictitious trades, adjusts units only once on resumption',()=>{
  const original=portfolio(mode);
  let a=original;
  for(let d=day;d<resume;d=nextTradingDay(d)){
   a=settle(a,d);
   assert.equal(a.last_close,d);
   assert.equal(a.positions[0].mark,531);
   assert.equal(a.positions[0].valuationAsOf,oldDay);
   assert.equal(a.positions[0].shares,1000);
   assert.equal(a.cash,original.cash);
  }
  assert.equal(a.performance.curve.length,6);
  assert.equal(a.positions[0].interest>0,mode==='margin');
  const fresh=sessionUnits(a,resume);
  const p=fresh.positions[0];
  assert.equal(p.mark,132.75);
  assert.equal(p.entry_adjusted,162.5);
  assert.equal(p.shares,4000);
  for(const k of ['interest','principal','cost_basis'])assert.equal(p[k],a.positions[0][k]);
  assert.deepEqual(sessionUnits(fresh,resume),fresh);
  assert.throws(()=>settle(a,resume),/缺少/);
  const official=addResumptionQuotes({session:resume,quotes:{}},{source,date:resume,
   stocks:{[ticker]:{market:'tpex',price:133,change:.5,volume:25000}}});
  const next=settle(a,resume,official.quotes);
  assert.equal(next.positions[0].mark,133);
  assert.equal(next.positions[0].shares,4000);
  assert.equal(next.positions[0].valuationAsOf,undefined);
  assert.ok(Math.abs(next.performance.curve.at(-1).equity-a.performance.curve.at(-1).equity)<2000);
  const sold=applyFill(a,{session:resume,ticker,side:'sell',price:133,shares:4000,source:'manual_sell'});
  assert.deepEqual(sold.positions,[]);
  assert.equal(a.positions[0].shares,1000);
 });
}
test('a resumption-day fill cannot quadruple the old close valuation or re-split later purchases',async()=>{
 const a=applyFill(portfolio(),{session:resume,ticker:'9900',side:'buy',price:10,shares:100,source:'manual_buy'});
 const p=plan(a,await withHeldQuotes({},a,signal('2026-12-24')));
 assert.equal(p.before.stock,532000);
 assert.equal(p.valuationHolds[0].splitAdjusted,true);
 const fresh=applyFill(initial('cash',500000),{session:resume,ticker,side:'buy',price:133,shares:1000,source:'manual_buy'});
 assert.equal(sessionUnits(fresh,'2026-12-29').positions[0].shares,1000);
 const s=signal(resume);
 s.stocks[ticker]={name:'騰雲',eligible:true,close:133,score:99};
 const next=plan(a,await withHeldQuotes({},a,s));
 assert.equal(next.before.stock,533000);
 assert.equal(next.valuationHolds,undefined);
});
test('refuse trading during a halt, inconsistent evidence and unverified resumption prices',()=>{
 const a=portfolio();
 assert.throws(()=>applyFill(a,{session:day,ticker,side:'sell',shares:100,price:531}),/暫停交易/);
 assert.throws(()=>settle(a,day,{[ticker]:{session:day,close:531,corporateAction:false}}),/停牌期間/);
 const q={ticker,reference:132.5,price:120};
 assert.equal(dualStop(a.positions[0],q,{day}),null);
 assert.equal(dualStop(a.positions[0],{...q,price:132},{day:resume}),null);
 assert.equal(dualStop(a.positions[0],q,{day:resume}).shares,4000);
 assert.equal(dualStop(a.positions[0],{...q,reference:531},{day:resume}),null);
 for(const row of [null,{market:'tpex',price:133,volume:1,change:10},{market:'tpex',price:133,volume:0,change:.25}]){
  assert.deepEqual(addResumptionQuotes({session:resume,quotes:{}},{date:resume,source,stocks:{[ticker]:row}}).quotes,{});
 }
});
test('other missing quotes allow only a reference based on dated evidence, never a tradable plan',async t=>{
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 sql.exec('CREATE TABLE close_evidence(session TEXT PRIMARY KEY,payload TEXT)');
 const db={prepare:s=>({bind:(...args)=>({first:()=>sql.prepare(s).get(...args)})})};
 const a=portfolio();a.positions[0].ticker='8888';a.last_close=day;
 const s=signal(day),row={payload:JSON.stringify(s),session:day,execution_session:'2026-12-18'};
 await assert.rejects(referencePlan(db,a,row),/缺少/);
 sql.prepare('INSERT INTO close_evidence VALUES(?,?)').run(oldDay,JSON.stringify({quotes:{8888:{session:oldDay,close:535}}}));
 const preview=await referencePlan(db,a,row);
 assert.equal(preview.referenceOnly,true);
 assert.equal(preview.valuationHolds[0].reason,'unquoted');
 assert.equal(preview.valuationHolds[0].price,535);
 assert.ok(!preview.orders.some(o=>o.ticker==='8888'));
 await assert.rejects(withHeldQuotes(db,a,s),/缺少/);
 assert.throws(()=>settle({...a,last_close:oldDay},day),/缺少/);
});
