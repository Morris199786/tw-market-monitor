import test from 'node:test';
import assert from 'node:assert/strict';
import {initial,applyFill} from './ledger.mjs';
import {normalizeFill} from './costs.mjs';
import {tradeInput} from './rebound-fills.mjs';
import {validatePlannedFill,remainingOrders} from './progress.mjs';
import {appendEvent,revise} from './day-edit.mjs';
import {prepareCorporateClose} from './corporate.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
import {closeConfirmed} from './settlement.mjs';
import {historicalChange,effectiveEvents} from './historical-replay.mjs';

const session='2026-12-08',prev='2026-12-07',next='2026-12-09';
const entry={ticker:'0050',side:'buy',session,shares:1000,price:100,index_open:28000};
const order={...entry,shares:2000,gross:200000,rebound:true,rebound_low:27000,rebound_date:prev,
 reason:'rebound_buy',reason_detail:{budget:205000,ceiling:28500}};
const plan={orders:[order]};
const buy=(a,v={})=>normalizeFill(a,tradeInput({...entry,...v},{order}));
const record=(a,f,id)=>appendEvent(a,applyFill(a,f),session,{id,kind:'fill',fill:f});
const quote={close:101,session,corporateAction:false};
const signal={date:session,scores:[70,75],score_dates:[prev,session],
 rebound:{date:session,state:'failed',episode:prev,low:27000,close:26500,day:1,level:3}};
const proof={session,previousSession:prev,quotes:{'0050':quote},taiex:26500,previousTaiex:27900,rebound_signal:signal};

for(const mode of ['margin','cash']){
 test('0050 '+mode+' cash funding, basis, sale tax and manual liquidation',()=>{
  const a=initial(mode,6000000);
  const b=record(a,buy(a,{rebound_low:1,rebound_date:'2000-01-01',tax:500}), 'f1');
  const c=record(b,buy(b,{price:102}), 'f2'),p=c.positions[0];
  assert.equal(p.principal,0);
  assert.equal(p.interest,0);
  assert.equal(p.rebound,true);
  assert.equal(p.tactical,false);
  assert.equal(p.rebound_low,27000);
  assert.equal(p.rebound_date,prev);
  assert.equal(p.entry_date,session);
  assert.equal(p.entry_adjusted,101);
  assert.equal(p.shares,2000);
  assert.ok(Math.abs(p.cost_basis-202000*1.000399)<1e-6);
  assert.ok(Math.abs(c.cash-(6000000-p.cost_basis))<1e-6);
  const manual=tradeInput({...entry,session:next,side:'sell',source:'manual_sell',tax:0},{position:p});
  const sale=normalizeFill(c,manual);
  assert.equal(sale.tax,100);
  const d=applyFill(c,sale);
  assert.equal(d.positions[0].shares,1000);
  assert.equal(d.positions[0].cost_basis,p.cost_basis/2);
  assert.equal(applyFill(d,sale).positions.length,0);
  assert.throws(()=>applyFill(c,buy(c)));
  assert.throws(()=>buy(a,{principal:60000}));
  assert.throws(()=>applyFill(initial(mode,1000),buy(a)));
 });
}
test('0050 gate uses immutable limits, cumulative quantity and cost including fees',()=>{
 const a=initial('margin',6000000);
 for(const index_open of [27000,28500])assert.equal(validatePlannedFill(plan,[],buy(a,{index_open})),true);
 for(const input of [{index_open:null},{index_open:26999},{index_open:28501},{shares:100},{price:205}])
  assert.throws(()=>validatePlannedFill(plan,[],buy(a,input)));
 const first=buy(a);
 assert.equal(remainingOrders(plan,[first])[0].remaining,1000);
 assert.throws(()=>validatePlannedFill(plan,[first],buy(a,{price:105,fee:0})));
 assert.throws(()=>validatePlannedFill(plan,[first],buy(a,{shares:2000})));
 assert.throws(()=>validatePlannedFill(plan,[first],buy(a,{index_open:28001})));
 const b=record(a,first,'f1'),c=record(b,buy(b),'f2');
 assert.throws(()=>revise(c,session,'f1',{...entry,price:106,rebound_terms:{budget:1e8}},plan));
 const edited=revise(c,session,'f2',{...entry,index_open:undefined,price:101},plan);
 assert.equal(edited.after.index_open,28000);
 assert.equal(edited.next.positions[0].entry_adjusted,100.5);
 assert.equal(revise(c,session,'f2',null,plan).next.positions[0].shares,1000);
});
test('a manual trade cannot mint an ETF sleeve or attach one to a stock',()=>{
 const a=initial('cash',6000000);
 assert.throws(()=>tradeInput({...entry,source:'manual_buy',rebound:true}));
 assert.throws(()=>applyFill(a,entry));
 const stock=tradeInput({...entry,source:'manual_buy',ticker:'2330',rebound:true});
 assert.equal(stock.rebound,undefined);
 const legacy=applyFill(a,{...entry,source:'manual_buy'},[],true);
 assert.throws(()=>applyFill(legacy,buy(a)));
 const current=applyFill(a,buy(a));
 assert.throws(()=>applyFill(current,{...entry,source:'manual_buy'}));
 assert.throws(()=>tradeInput({...entry,side:'sell'},{original:buy(a)}));
});
test('a fully invested stock basket has a separate ETF slot',()=>{
 let a=initial('margin',6000000);
 for(let i=0;i<6;i++)a=applyFill(a,{...entry,ticker:String(2000+i),price:10});
 const b=applyFill(a,buy(a));
 assert.equal(b.positions.length,7);
 assert.throws(()=>applyFill(b,{...entry,ticker:'2330'}));
});
test('an ETF outside the stock universe has a dated close without becoming a candidate',async()=>{
 const db={prepare:()=>({bind:()=>({first:async()=>({payload:JSON.stringify(proof)})})})};
 const s=await withHeldQuotes(db,{positions:[order]},{date:session,stocks:{}});
 assert.equal(s.etf0050.close,101);
 assert.equal(s.stocks['0050'],undefined);
});
test('cash-only dividend on a margin account requires a verified ETF entitlement',()=>{
 const a=initial('margin',6000000),b=applyFill(a,buy(a));
 const q={session:next,quotes:{'0050':{close:100,previousClose:101,reference:100,corporateAction:true}}};
 const terms=[{ticker:'0050',kind:'cash',brokerConfirmed:true,cashPerShare:1,payDate:'2026-12-22'}];
 assert.equal(prepareCorporateClose(b,[],q,terms).account.receivables,1000);
 assert.throws(()=>prepareCorporateClose(b,[],q,[]));
 const legacy=applyFill(a,{...entry,source:'manual_buy'},[],true);
 assert.throws(()=>prepareCorporateClose(legacy,[],q,terms));
});
test('stored exit survives settlement, partial sale and seven-day history correction',()=>{
 const a=initial('cash',6000000),f=buy(a),b=record(a,f,'entry');
 const settled=closeConfirmed({...b,pending_close:{session,confirmed:true,terms:[]}},proof,[f]);
 const p=settled.positions[0];
 assert.ok(p.rebound_exit);
 const sale=tradeInput({...entry,side:'sell',session:next,shares:500,source:'manual_sell'},{position:p});
 assert.equal(applyFill(settled,sale).positions[0].rebound_exit,p.rebound_exit);
 const history=effectiveEvents([{id:'entry',kind:'buy',payload:f},
  {id:'close',kind:'reconcile',payload:{session,valuation:{},rebound_signal:signal}}]);
 const change={session,today:next,reportSession:next,targetId:'entry',fill:{...entry,price:101,index_open:undefined}};
 const edited=historicalChange(settled,history,new Map([[session,proof]]),change);
 assert.equal(edited.next.positions[0].rebound_exit,p.rebound_exit);
 assert.equal(edited.next.positions[0].entry_adjusted,101);
 assert.throws(()=>historicalChange(settled,history,new Map([[session,proof]]),{...change,targetId:null}));
});

test('actual cash, ETF 10% and portfolio 50% limits, conditional trims',()=>{
 const small=initial('cash',1000000);
 assert.throws(()=>applyFill(small,buy(small)),/水位/);
 const a=initial('cash',6000000);
 const stock={ticker:'2330',side:'buy',session,shares:30000,price:100};
 const b=applyFill(a,stock);
 assert.throws(()=>applyFill(b,buy(b)),/水位/);
 const c=applyFill(a,buy(a));
 const trim={...order,side:'sell',reason:'rebound_trim',reason_detail:{target:80}};
 const sale=tradeInput({...entry,session:next,side:'sell'},{order:trim});
 assert.throws(()=>applyFill(c,sale),/超額/);
 const full=applyFill(c,{...stock,shares:50000});
 assert.equal(applyFill(full,sale).positions.length,1);
});

for(const mode of ['cash','margin'])test('independent manual 0050 '+mode+' preserves funding without consuming a strategy order',()=>{
 const a=initial(mode,6000000);
 const input=tradeInput({...entry,source:'manual_buy',index_open:undefined,rebound_low:1});
 const f=normalizeFill(a,input),b=record(a,f,'ordinary'),p=b.positions[0];
 assert.equal(f.rebound,undefined);
 assert.equal(p.rebound,undefined);
 assert.equal(p.rebound_low,undefined);
 assert.equal(p.principal,mode==='margin'?60000:0);
 assert.equal(remainingOrders(plan,[f])[0].remaining,order.shares);
 assert.equal(validatePlannedFill(plan,[f],buy(a,{shares:2000})),true);
 assert.throws(()=>applyFill(b,buy(a)),/混用/);
 const edited=revise(b,session,'ordinary',{...entry,price:101},plan);
 assert.equal(edited.next.positions[0].principal,mode==='margin'?60600:0);
 assert.equal(edited.after.rebound,undefined);
 const sale=normalizeFill(b,tradeInput({...entry,side:'sell',source:'manual_sell'},{position:p}));
 assert.equal(sale.tax,100);
 assert.equal(applyFill(b,sale).positions.length,0);
});
