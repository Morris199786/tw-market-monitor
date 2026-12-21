import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {valuation} from './accounting.mjs';
import {initial} from './ledger.mjs';
import {closeConfirmed,previewClose,processPending} from './settlement.mjs';

const session='2026-12-21',previousSession='2026-12-18';
const account={id:'test',tracking:'manual',revision:4,archived:0};
const quote=(close,extra={})=>({session,close,corporateAction:false,...extra});
const evidence={session,previousSession,taiex:20100,previousTaiex:20000,quotes:{
 '1234':quote(105),'00992A':quote(12.5,{low:10.5}),'0050':quote(72)
}};
const signal={date:session,score_dates:[previousSession,session],scores:[72,70],rebound:{date:session,state:'warning'}};
function pending(mode='cash',etf='00992A'){
 const a=initial(mode,1e6);
 function hold(ticker,mark,principal=0){
  a.positions.push({ticker,mark,shares:1000,cost_basis:mark*1000,entry_price:mark,
   entry_adjusted:mark,entry_date:previousSession,principal,interest:0,rebound:ticker===etf});
  a.cash-=mark*1000-principal;
 }
 hold('1234',100,mode==='margin'?60000:0);
 if(etf)hold(etf,etf==='00992A'?12:70);
 return {...a,last_close:previousSession,revision:account.revision,pending_close:{session,terms:[],confirmed:true}};
}
function database(t,proof=evidence,entries=[]){
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 sql.exec(`CREATE TABLE accounts(id,revision,archived);
  CREATE TABLE ledger(id,account_id,kind,payload,revision);
  CREATE TABLE close_evidence(session,payload);
  CREATE TABLE signals(session,payload);`);
 sql.prepare('INSERT INTO accounts VALUES(?,?,?)').run(account.id,account.revision,0);
 if(proof)sql.prepare('INSERT INTO close_evidence VALUES(?,?)').run(session,JSON.stringify(proof));
 entries.forEach(([kind,payload],i)=>sql.prepare('INSERT INTO ledger VALUES(?,?,?,?,?)')
   .run(String(i),account.id,kind,JSON.stringify(payload),i));
 sql.exec('PRAGMA query_only=ON');
 const reads=[];
 const db={prepare(q){
  reads.push(q);
  const stmt=sql.prepare(q);
  return {bind:(...args)=>({first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)})})};
 }};
 return {db,reads};
}

for(const mode of ['cash','margin'])test(mode+' marks confirmed holdings before the signal without committing exits, interest or performance',async t=>{
 const {db,reads}=database(t);
 for(const etf of ['00992A','0050',null]){
  const state=pending(mode,etf),before=structuredClone(state);
  const view=await previewClose(db,account,state);
  assert.equal(view.last_close,session);
  assert.equal(view.positions[0].mark,105);
  assert.equal(view.positions[0].interest,mode==='margin'?60000*.0625*3/365:0);
  assert.equal(view.revision,state.revision);
  assert.ok(view.pending_close.confirmed);
  assert.ok(view.positions.every(p=>!p.rebound_exit));
  assert.equal(view.performance.curve.length,1);
  assert.deepEqual(await previewClose(db,account,state),view);
  assert.ok(reads.every(q=>/^SELECT /.test(q)&&!q.includes('signals')));
  const final=closeConfirmed(state,{...evidence,rebound_signal:signal},[]);
  assert.deepEqual(valuation(view),valuation(final));
  assert.deepEqual(view.performance,final.performance);
  assert.equal(final.pending_close,undefined);
  if(etf){
   assert.equal(final.positions[1].rebound_exit,etf==='00992A'?'stop':'warning');
   assert.throws(()=>closeConfirmed(state,evidence,[]),/反彈與大盤訊號/);
   assert.equal((await processPending(db,{...account,state:JSON.stringify(state)})).status,'waiting');
   reads.length=0;
  }
  assert.deepEqual(state,before);
 }
});

test('no estimate before confirmation, after cancellation, on missing, stale or incomplete quotes, or across gaps',async t=>{
 const state=pending(),{db}=database(t);
 for(const changed of [{archived:1},{tracking:'paper'},{revision:3}]){
  assert.equal(await previewClose(db,{...account,...changed},state),null);
 }
 for(const changed of [{pending_close:null},{pending_close:{session,confirmed:false}},{last_close:'2026-12-17'}]){
  assert.equal(await previewClose(db,account,{...state,...changed}),null);
 }
 for(const changed of [null,{...evidence,session:previousSession},{...evidence,previousSession:'2026-12-17'},
   ...[undefined,quote(0),quote(105,{session:previousSession}),quote(100,{corporateAction:true})]
      .map(q=>({...evidence,quotes:{...evidence.quotes,'1234':q}}))]){
  assert.equal(await previewClose(database(t,changed).db,account,state),null);
 }
});

test('applies confirmed dividends to opening shares using only effective fills, without duplicating receivables',async t=>{
 const state=pending('cash',null);
 const proof={...evidence,quotes:{'1234':quote(98,{reference:98,previousClose:100,corporateAction:true})}};
 const purchase={side:'buy',shares:200,ticker:'1234',session};
 const {db}=database(t,proof,[['buy',{...purchase,shares:500}],
  ['reconcile',{session,phase:'day_edit',targetId:'0',after:purchase}]]);
 assert.equal(await previewClose(db,account,state),null);
 state.pending_close.terms.push({ticker:'1234',brokerConfirmed:true,kind:'cash',cashPerShare:2,payDate:'2027-01-05'});
 const view=await previewClose(db,account,state);
 assert.equal(view.receivables,1600);
 assert.deepEqual(view.claims,closeConfirmed(state,proof,[purchase]).claims);
 assert.equal(state.receivables,0);
});

test('a suspended holding keeps its verified as-of price without turning it into a trade',async t=>{
 const state=pending();
 Object.assign(state.positions[0],{ticker:'6870',entry_date:'2026-12-16',mark:531});
 const {db}=database(t);
 const view=await previewClose(db,account,state);
 assert.equal(view.positions[0].valuationAsOf,'2026-12-16');
 assert.equal(view.positions[0].mark,531);
 assert.equal(view.positions[1].mark,12.5);
 assert.equal(view.cash,state.cash);
});
