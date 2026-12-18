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
import {verifiedOpening} from './opening.mjs';
import {quoteFromMIS,dualStop,alertText} from './dual-stop-alert.mjs';
import {overlay} from './rebound.mjs';

const prev='2026-12-07',session='2026-12-08',next='2026-12-09',ticker='00992A';
const entry={ticker,side:'buy',session,shares:100,price:12};
const quote={close:12,low:11,session,corporateAction:false};
const signal={date:session,scores:[70,75],score_dates:[prev,session],
 rebound:{date:session,state:'watch',close:28000,level:3}};
const proof={session,previousSession:prev,quotes:{[ticker]:quote},taiex:28000,previousTaiex:27900,rebound_signal:signal};
const record=(a,f,id)=>appendEvent(a,applyFill(a,f),session,{id,kind:'fill',fill:f});
const setup=(mode='cash',trigger='rapid')=>{
 const a=initial(mode,1_000_000);
 const lot=mode==='cash'?100:1000;
 const s={date:prev,margin_model:'VC-P2',etf00992A:{date:prev,close:12},
  rebound:{date:prev,state:trigger==='rapid'?'watch':'confirm',rapid:trigger!=='confirm',first:true,wave:'a',
    dayReturn:.04,drawdown:-.11,episode:prev,close:28000,low:trigger==='rapid'?null:27000}};
 const plan=overlay(a,s,()=>({orders:[],projected:{cash:a.cash,equity:a.cash,stock:0}}));
 const order=plan.orders[0];
 const buy=(v={})=>normalizeFill(a,tradeInput({...entry,shares:lot,...v},{order}));
 return {plan,order,buy,a,lot};
};

for(const mode of ['cash','margin'])test('00992A '+mode+' uses the locked signal, lot, limit and cash budget',()=>{
 const {plan,order,buy,a,lot}=setup(mode);
 assert.equal(order.ticker,ticker);
 assert.equal(order.limit_price,13.2);
 assert.equal(order.reason_detail.lot,lot);
 for(const trigger of ['confirm','rapid','both']){
  const f=setup(mode,trigger).buy({rebound_trigger:'bogus',rebound_date:'2000-01-01',rebound_terms:{budget:1e10}});
  assert.equal(f.rebound_trigger,trigger);
  assert.equal(f.rebound_date,prev);
  assert.equal(f.rebound_terms.budget,150000);
  assert.equal(f.index_open,undefined);
  assert.equal(f.principal,0);
  assert.equal(validatePlannedFill(plan,[],buy()),true);
 }
 for(const bad of [{shares:lot/2},{shares:1000000},{price:13.21},{shares:order.shares,price:13.2}])
  assert.throws(()=>validatePlannedFill(plan,[],buy(bad)));
 assert.throws(()=>buy({principal:1}));
 assert.throws(()=>tradeInput({...entry,source:'manual_buy',rebound:true}));
 assert.throws(()=>applyFill(a,{...entry,source:'manual_buy'}));
 assert.throws(()=>applyFill(a,buy({price:13.21})),/限價/);
 const first=buy(),second=buy({price:12.2});
 const b=record(a,first,'f1'),c=record(b,second,'f2'),p=c.positions[0];
 assert.equal(p.entry_price,12.1);
 assert.equal(p.principal,0);
 assert.equal(p.interest,0);
 assert.equal(p.rebound_terms.trigger,'rapid');
 assert.equal(p.rebound_date,prev);
 assert.equal(p.entry_date,session);
 assert.equal(p.shares,lot*2);
 assert.equal(p.cost_basis,lot*24.2+40);
 const progress=remainingOrders(plan,[first,second])[0];
 assert.equal(progress.remaining,order.shares-lot*2);
 assert.equal(progress.filledBudget,p.cost_basis);
 const corrected=revise(c,session,'f1',{...entry,shares:lot,price:12.4},plan);
 assert.equal(corrected.after.rebound_trigger,'rapid');
 assert.equal(corrected.next.positions[0].entry_price,12.3);
 const receipt=revise(c,session,'f1',{...entry,shares:lot,price:15,limit_price:20},plan);
 assert.equal(receipt.after.price,15);
 assert.equal(receipt.after.rebound_terms.limit_price,13.2);
 assert.equal(receipt.next.positions[0].shares,lot*2);
 assert.throws(()=>revise(c,session,'f1',{...entry,shares:lot,price:0},plan));
 assert.throws(()=>validatePlannedFill(plan,[],{...buy({price:15}),broker_fill:true}),/限價/);
 const manual=tradeInput({...entry,side:'sell',shares:lot,source:'manual_sell',tax:0},{position:p});
 const sale=normalizeFill(c,manual);
 assert.equal(sale.tax,lot*12*.001);
 assert.equal(applyFill(c,sale).positions[0].shares,lot);
});

test('00992A does not consume stock slots and respects available cash even at high exposure',()=>{
 const {a,buy}=setup();
 let state=a;
 for(let i=0;i<10;i++)state=applyFill(state,{...entry,ticker:String(2000+i),shares:1000,price:60});
 assert.equal(applyFill(state,buy()).positions.length,11);
 assert.throws(()=>applyFill(state,{...entry,ticker:'1234'}),/檔數/);
 assert.throws(()=>applyFill({...state,cash:100},buy()),/現金/);
 assert.throws(()=>applyFill(initial('cash',8000),buy()),/15%/);
 const f=buy({shares:6000});
 assert.throws(()=>applyFill(record(a,f,'1'),buy({shares:6400,price:13})),/預算/);
});

test('00992A closing low latches an exit, never fabricates a fill; replay rechecks the actual corrected cost',async()=>{
 const {a,buy}=setup(),f=buy(),b=record(a,f,'entry');
 const evidence={...proof,quotes:{[ticker]:{...quote,low:10.8}}};
 const settled=closeConfirmed({...b,pending_close:{session,confirmed:true,terms:[]}},evidence,[f]);
 assert.equal(settled.positions[0].rebound_exit,'stop');
 assert.equal(settled.cash,b.cash);
 assert.equal(settled.positions[0].shares,100);
 assert.throws(()=>closeConfirmed({...b,pending_close:{session,confirmed:true,terms:[]}},
  {...proof,quotes:{[ticker]:{...quote,low:null}}},[f]),/當日低價/);
 const history=effectiveEvents([{id:'entry',kind:'buy',payload:f},
  {id:'close',kind:'reconcile',payload:{session,valuation:{},rebound_signal:signal}}]);
 const change={session,today:next,reportSession:next,targetId:'entry',fill:{...entry,price:11.5}};
 const edited=historicalChange(settled,history,new Map([[session,evidence]]),change);
 assert.equal(edited.next.positions[0].rebound_exit,undefined);
 assert.equal(edited.next.positions[0].entry_price,11.5);
 assert.throws(()=>historicalChange(settled,history,new Map([[session,evidence]]),{...change,targetId:null}));
 const db={prepare:()=>({bind:()=>({first:async()=>({payload:JSON.stringify(evidence)})})})};
 const s=await withHeldQuotes(db,settled,{date:session,stocks:{}});
 assert.equal(s.etf00992A.low,10.8);
 assert.equal(s.stocks[ticker],undefined);
 const opened=await verifiedOpening(ticker,session,session,async()=>Response.json({msgArray:[{c:ticker,ex:'tse',d:'20261208',o:'12.35'}]}));
 assert.equal(opened.price,12.35);
});

test('00992A margin account ETF receives dividends without reducing its stop basis',()=>{
 const {a,buy}=setup('margin'),b=applyFill(a,buy());
 const evidence={session:next,quotes:{[ticker]:{session:next,close:11.9,previousClose:12,reference:11.9,corporateAction:true}}};
 const terms=[{ticker,kind:'cash',brokerConfirmed:true,cashPerShare:.1,payDate:'2026-12-22'}];
 const nextAccount=prepareCorporateClose(b,[],evidence,terms).account;
 assert.equal(nextAccount.receivables,100);
 assert.equal(nextAccount.positions[0].entry_price,12);
 assert.equal(nextAccount.positions[0].entry_adjusted,11.9);
});

test('13:20 alert uses the ETF 10% stop independently of the stock dual-stop thresholds',()=>{
 const {a,buy}=setup();
 const p=applyFill(a,buy()).positions[0];
 const day=next,now=Date.parse(day+'T13:20:10+08:00');
 const row={c:ticker,ex:'tse',d:'20261209',t:'13:20:10',z:'11.60',y:'12',l:'10.80'};
 const q=quoteFromMIS(row,day,now);
 assert.equal(dualStop(p,{...q,low:10.81},{day}),null);
 const exit=dualStop(p,q,{day});
 assert.equal(exit.observed,10.8);
 const text=alertText({label:'測試',mode:'cash'},day,[exit],'https://example.test');
 assert.match(text,/00992A.*100 股/);
 assert.match(text,/反彈單.*10%/);
 assert.doesNotMatch(text,/15%/);
});

test('00992A planned sale survives partial fills and uses the original entry reason',()=>{
 const {a,buy}=setup('margin','both');
 const b=applyFill(a,buy({shares:3000}));
 const s={...signal,etf00992A:{...quote,date:session,low:10.79}};
 const plan=overlay(b,s,x=>({before:{cash:x.cash,stock:0,equity:x.cash},orders:[],
   projected:{cash:x.cash,stock:0,equity:x.cash}}));
 const order=plan.orders[0];
 assert.equal(order.reason_detail.trigger,'stop');
 const sale=normalizeFill(b,tradeInput({...entry,session:next,price:11.1,shares:1000,side:'sell'},{order}));
 assert.equal(sale.rebound_trigger,'both');
 assert.equal(sale.tax,11.1);
 assert.equal(validatePlannedFill(plan,[],sale),true);
 const c=applyFill(b,sale);
 assert.equal(c.positions[0].shares,2000);
 assert.equal(c.positions[0].entry_price,12);
 assert.equal(remainingOrders(plan,[sale])[0].remaining,2000);
 const final=normalizeFill(c,tradeInput({...entry,session:next,price:11.09,shares:2000,side:'sell'},{order}));
 assert.equal(applyFill(c,final,[sale]).positions.length,0);
 assert.throws(()=>validatePlannedFill(plan,[sale,final],sale),/超出/);
});
