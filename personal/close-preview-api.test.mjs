import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handle} from './api.mjs';
import {initial} from './ledger.mjs';
import {settleClose,valuation} from './accounting.mjs';
import {confirmClose,processPending} from './settlement.mjs';

const previous='2026-12-18',session='2026-12-21';
const preview='performance?closePreview=1';

function fixture(t){
 t.mock.timers.enable({apis:['Date'],now:Date.parse(session+'T18:00:00+08:00')});
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');
  return Response.json({iss:'https://access.line.me',aud:'test',sub:'owner',exp:Date.now()/1000+300});
 });
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 sql.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
 sql.exec('ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0');
 const DB={
  prepare(query){
   const stmt=sql.prepare(query);
   return {bind:(...args)=>({
    first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),run:()=>({meta:stmt.run(...args)})
   })};
  },
  batch:statements=>statements.map(s=>s.run())
 };
 const account={...initial('margin',100000),cash:88000,positions:[{
  ticker:'00992A',rebound:true,shares:1000,principal:0,interest:0,entry_date:previous,entry_price:12,cost_basis:12000
 }]};
 const settled=settleClose(account,previous,{'00992A':{session:previous,close:12,corporateAction:false}},
  {session:previous,complete:true,fillsReconciled:true,previousTaiex:19900,taiex:20000});
 const state=confirmClose(settled,session,[],{session,minute:1080});
 sql.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state,revision) VALUES('a','owner','demo','margin','manual',?,?)")
  .run(JSON.stringify(state),state.revision);
 sql.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) VALUES('confirmation','a','reconcile',?,?)")
  .run(JSON.stringify({session,phase:'confirmation',confirmed:true}),state.revision);
 const evidence={session,previousSession:previous,taiex:20200,previousTaiex:20000,
  quotes:{'00992A':{session,close:12.5,low:10.7,corporateAction:false}}};
 sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)').run(session,JSON.stringify(evidence));
 const getAccount=()=>sql.prepare("SELECT * FROM accounts WHERE id='a'").get();
 const changes=()=>sql.prepare('SELECT total_changes() AS n').get().n;
 async function get(path=preview,expected=200){
  const request=new Request('https://example.test/api/accounts/a/'+path,{headers:{authorization:'Bearer fixture'}});
  const result=await handle(request,{DB,LINE_LOGIN_CHANNEL_ID:'test'});
  assert.equal(result.status,expected);
  assert.equal(result.headers.get('cache-control'),'no-store');
  return result.json();
 }
 return {get,getAccount,changes,DB,sql,state};
}

test('read-only close preview shows current returns without advancing 00992A settlement or latching a stop',async t=>{
 const {get,getAccount,changes,DB,sql,state}=fixture(t);
 const before=changes();
 assert.equal((await processPending(DB,getAccount())).status,'waiting');
 const official={asOf:previous,valuation:valuation(state),performance:state.performance,contributions:state.contributions};
 assert.deepEqual(await get('performance'),official);
 assert.deepEqual(await get('performance?closePreview=0'),official);
 const estimate=await get();
 assert.equal(estimate.preview,true);
 assert.equal(estimate.revision,state.revision);
 assert.equal(estimate.asOf,session);
 assert.equal(estimate.valuation.stock,12500);
 assert.equal(estimate.valuation.unrealized,500);
 assert.equal(estimate.performance.curve.at(-1).session,session);
 assert.equal(estimate.positions[0].mark,12.5);
 assert.equal(estimate.positions[0].rebound_exit,undefined);
 assert.equal(estimate.cash,state.cash);
 assert.equal(estimate.receivables,state.receivables);
 assert.equal(estimate.contributions,state.contributions);
 assert.deepEqual(await get(),estimate);
 assert.deepEqual(JSON.parse(getAccount().state),state);
 assert.equal(changes(),before);

 // Import the dated signal. Only actual settlement may record the exit.
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(session,'2026-12-22',
  JSON.stringify({date:session,score_dates:[previous,session],scores:[70,75],rebound:{date:session}}));
 assert.equal((await processPending(DB,getAccount())).status,'settled');
 const final=await get();
 assert.deepEqual(final,{...await get('performance'),preview:false,revision:state.revision+1});
 assert.equal(final.asOf,session);
 assert.deepEqual(final.performance,estimate.performance);
 assert.deepEqual(final.valuation,estimate.valuation);
 assert.equal(JSON.parse(getAccount().state).positions[0].rebound_exit,'stop');
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM ledger').get().n,2);
});

test('missing official close retains the previous valuation and preview access checks the account owner',async t=>{
 const {get,sql,state,changes}=fixture(t);
 sql.exec('DELETE FROM close_evidence');
 const before=changes();
 assert.deepEqual(await get(),{...await get('performance'),preview:false,revision:state.revision});
 assert.equal(changes(),before);
 sql.exec("UPDATE accounts SET owner='different-user'");
 assert.deepEqual(await get(preview,404),{error:'account not found'});
});

test('opt-in OTC uses the same prior close for booked, preview and settled curves without writes',async t=>{
 const {OTC_SCHEMA}=await import('./sync-otc.mjs');
 const {get,sql,changes,getAccount,DB,state}=fixture(t);
 sql.exec(OTC_SCHEMA);
 const first={session:previous,previousSession:'2026-12-17',previousTaiex:19900,taiex:20000};
 sql.prepare('INSERT INTO close_evidence VALUES(?,?,CURRENT_TIMESTAMP)').run(previous,JSON.stringify(first));
 sql.exec("INSERT INTO otc_index_close VALUES ('2026-12-17',300),('2026-12-18',303),('2026-12-21',294),('2026-12-22',330)");
 const start=changes();
 const booked=await get('performance?otc=1');
 assert.equal(booked.performance.otcBaseSession,'2026-12-17');
 assert.equal(booked.performance.curve.length,1);
 assert.equal(booked.performance.curve[0].otcReturn.toFixed(2),'1.00');
 const estimate=await get(preview+'&otc=1');
 assert.equal(estimate.preview,true);
 assert.equal(estimate.performance.curve.at(-1).otcReturn.toFixed(2),'-2.00');
 assert.deepEqual((await get('performance')).performance,state.performance);
 assert.deepEqual(JSON.parse(getAccount().state),state);
 assert.equal(changes(),start);
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(session,'2026-12-22',
  JSON.stringify({date:session,score_dates:[previous,session],scores:[70,75],rebound:{date:session}}));
 assert.equal((await processPending(DB,getAccount())).status,'settled');
 assert.deepEqual((await get('performance?otc=1')).performance,estimate.performance);
 assert.equal(JSON.parse(getAccount().state).performance.curve.at(-1).otcReturn,undefined);
 sql.exec("UPDATE accounts SET owner='other'");
 await get('performance?otc=1',404);
});

test('OTC gaps stay empty, including a missing base after a holiday or an inconsistent TAIEX anchor',async t=>{
 const {OTC_SCHEMA}=await import('./sync-otc.mjs');
 const {withOtcBenchmark}=await import('./otc-benchmark.mjs');
 const {sql,DB}=fixture(t);
 sql.exec(OTC_SCHEMA);
 const proof={session:'2026-12-28',previousSession:'2026-12-24',previousTaiex:38040.02};
 sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)').run(proof.session,JSON.stringify(proof));
 const performance={benchmarkBase:38040.02,curve:[
  {session:'2026-12-24',benchmarkReturn:null},{session:'2026-12-28',benchmarkReturn:-0.45},
  {session:'2026-12-29',benchmarkReturn:1.93}
 ]};
 sql.exec("INSERT INTO otc_index_close VALUES ('2026-12-29',300.75)");
 assert.deepEqual(await withOtcBenchmark(DB,performance),performance);
 sql.exec("INSERT INTO otc_index_close VALUES ('2026-12-24',290.22)");
 const result=await withOtcBenchmark(DB,performance);
 assert.equal(result.otcBaseSession,'2026-12-24');
 assert.equal(result.curve[0].otcReturn,0);
 assert.equal(result.curve[1].otcReturn,null);
 assert.equal(result.curve[2].otcReturn.toFixed(2),'3.63');
 assert.equal(performance.curve[0].otcReturn,undefined);
 for(const change of [{previousTaiex:12345},{previousSession:'2026-12-23'},{previousSession:'2026-12-25'}]){
  sql.prepare('UPDATE close_evidence SET payload=? WHERE session=?').run(JSON.stringify({...proof,...change}),proof.session);
  assert.deepEqual(await withOtcBenchmark(DB,performance),performance);
 }
});
