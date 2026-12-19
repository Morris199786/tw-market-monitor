import test from 'node:test';
import assert from 'node:assert/strict';
import {initial,applyFill} from './ledger.mjs';
import {tradeInput} from './rebound-fills.mjs';
import {appendEvent,revise} from './day-edit.mjs';
import {plan} from './engine.mjs';
import {normalizeFill} from './costs.mjs';
import {settledTail} from './tail-topup.mjs';
import {closeConfirmed} from './settlement.mjs';

const day='2026-12-21',execution='2026-12-22',ticker='2330';
function scenario(mode,qty=2000) {
  const a=initial(mode,2050000);
  a.last_close=day;
  const f=normalizeFill(a,{session:day,ticker,side:'buy',source:'manual_buy',tailReplacement:true,shares:qty,price:100});
  const s={...a,last_close:'2026-12-18'};
  const after=appendEvent(s,applyFill(s,f),day,{kind:'fill',fill:f,id:'tail'});
  const sale={side:'sell',session:day,ticker:'2454',shares:5000,price:100};
  const filled={...after,last_close:day};
  delete filled.editDay;
  filled.tailPurchases={...settledTail(filled,day,[f,sale]),execution};
  const signal={date:day,score_dates:[day],cash_model:'F-H2.5',margin_model:'VC-P2',
    scores:[55],stocks:{[ticker]:{close:100,score:99,eligible:true,vc_eligible:true,ma20:100}}};
  return {a,after,filled,f,sale,signal};
}

for(const mode of ['cash','margin']){
 test(mode+' real price, cash and lot limits are respected; no order at/above target, in a stop or after a cut',()=>{
  const {filled,signal}=scenario(mode);
  const before=structuredClone(filled);
  const result=plan(filled,signal),o=result.orders[0];
  assert.equal(o.reason,'tail_topup');
  assert.ok(o.gross<=o.reason_detail.target_gross-200000);
  if(mode==='margin'){
    assert.equal(o.reason_detail.target_gross,400000);
    assert.equal(o.gross,200000);
    assert.equal(o.principal,120000);
  }else{
    assert.equal(o.shares%100,0);
    assert.equal(o.limit_price,o.price);
    assert.ok(o.price>100);
  }
  assert.deepEqual(filled,before);
  assert.equal(result.projected.debt,result.before.debt+o.principal);
  assert.ok(Math.abs(result.projected.equity-(result.before.equity-o.fee))<.001);
  assert.ok(Math.abs(result.projected.cash-(result.before.cash-o.gross-o.fee+o.principal))<.001);
  assert.ok(!result.holds.some(h=>h.ticker===ticker));
  for(const input of [scenario(mode,5000).filled,{...filled,cash:0},{...filled,tailPurchases:undefined},
     {...filled,tailPurchases:{...filled.tailPurchases,day:'2026-12-18'}}]){
    assert.ok(!plan(input,signal).orders.some(o=>o.reason==='tail_topup'));
  }
  assert.ok(!plan(filled,{...signal,scores:[75]}).orders.some(o=>o.reason==='tail_topup'));
  const stopped=plan(filled,{...signal,stocks:{[ticker]:{...signal.stocks[ticker],close:80}}});
  assert.deepEqual(stopped.orders.map(x=>x.side),['sell']);
  assert.ok(['early_exit','stop'].includes(stopped.orders[0].reason));
 });

 test(mode+' edits, cancellation and expiry remove or rescale the supplement without inventing a trade',()=>{
  const {after,sale,filled,f}=scenario(mode);
  // The edit form drops unchanged costs and principal when share count changes.
  if(mode==='margin')assert.throws(()=>revise(after,day,'tail',{...f,shares:1000,price:96},{orders:[]}),/principal/);
  const changed=revise(after,day,'tail',{ticker,session:day,side:'buy',shares:1000,price:96},{orders:[]});
  assert.equal(changed.after.tailReplacement,true);
  const tag=settledTail(changed.next,day,[sale,changed.after]);
  assert.equal(tag.purchases[0].paid,96000);
  const deleted=revise(after,day,'tail',null,{orders:[]});
  assert.equal(settledTail(deleted.next,day,[sale]),undefined);
  assert.equal(settledTail(filled,day,[f]),undefined);
  assert.equal(settledTail(filled,day,[sale,{...f,tailReplacement:false}]),undefined);
  const spoof=tradeInput({...f,tailTopUpDay:day},{});
  assert.equal(spoof.tailTopUpDay,undefined);
  assert.equal(spoof.tailReplacement,undefined);
  const next=closeConfirmed({...filled,pending_close:{session:execution,confirmed:true,terms:[]}},
    {session:execution,previousSession:day,quotes:{[ticker]:{session:execution,close:100,
      previousClose:100,reference:100,corporateAction:false}},taiex:40000,previousTaiex:40000},[]);
  assert.equal(next.tailPurchases,undefined);
  assert.throws(()=>applyFill(next,{ticker,side:'buy',session:'2026-12-23',price:100,shares:1000,tailTopUpDay:day}),
    /existing position/);
 });
}
