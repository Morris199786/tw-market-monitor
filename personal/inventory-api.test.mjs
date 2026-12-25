import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handle} from './api.mjs';
import {initial} from './ledger.mjs';
import {prepareCorporateClose} from './corporate.mjs';

const tue='2026-12-22',wed='2026-12-23',thu='2026-12-24';
const path='performance?closePreview=1&inventory=1';
function holding(ticker,shares,mark,avg,last,principal=0){
 return {ticker,shares,mark,cost_basis:shares*avg,entry_date:ticker==='6870'?'2026-12-16':tue,
   entry_adjusted:avg,principal,interest:0,interest_through:last};
}

function fixture(t,mode='cash',latest={'2395':807,'6231':281,'8272':221.5}){
 // 12/25 is a TWSE holiday. The latest completed trading day is Thursday.
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-25T08:55:00+08:00')});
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
   const bind=(...args)=>({first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),
     run:()=>({meta:stmt.run(...args)})});
   return {bind,...bind()};
  },
  batch:statements=>statements.map(s=>s.run())
 };
 const cash=mode==='cash',last=cash?tue:wed;
 const state={...initial(mode,1500000),last_close:last,revision:3,cash:700000,
  positions:cash?[holding('2395',550,757,754.4,tue),holding('6870',500,531,650.26,tue)]:
    [holding('6231',2000,285,276.61,wed,331800),holding('8272',2000,220.5,165.07,wed,198000)],
  performance:{unit:1,units:1500000,peak:1,mdd:0,curve:[{session:last,return:0}]}};
 sql.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state,revision) VALUES('a','owner','demo',?,'manual',?,?)")
  .run(mode,JSON.stringify(state),state.revision);
 sql.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) VALUES('close','a','reconcile',?,?)")
  .run(JSON.stringify({session:last,phase:'settled'}),state.revision);
 function insert(session,previousSession,prices){
  const quotes=Object.fromEntries(Object.entries(prices).map(([ticker,close])=>[ticker,{close,session,corporateAction:false}]));
  // 6231's actual ex-rights row involves no free shares or cash distribution.
  if(session===thu&&quotes['6231'])Object.assign(quotes['6231'],{previousClose:285,reference:281,corporateAction:true});
  const data={schema:1,session,previousSession,taiex:20000,previousTaiex:19900,quotes};
  sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)').run(session,JSON.stringify(data));
 }
 insert(tue,'2026-12-21',{'2395':818});
 insert(wed,tue,{'2395':813,'6231':285,'8272':220.5});
 if(latest)insert(thu,wed,latest);
 // A preloaded future row must never be read as today's usable price.
 insert('2026-12-28',thu,{'2395':999,'6231':999,'8272':999});
 async function get(endpoint=path,status=200,authorized=true){
  const req=new Request('https://example.test/api/accounts/a/'+endpoint,
    {headers:authorized?{authorization:'Bearer fixture'}:{}});
  const response=await handle(req,{DB,LINE_LOGIN_CHANNEL_ID:'test'});
  assert.equal(response.status,status);
  assert.equal(response.headers.get('cache-control'),'no-store');
  return response.json();
 }
 function snapshot(){
  return [sql.prepare('SELECT total_changes() AS n').get().n,sql.prepare('SELECT * FROM accounts').all(),
    sql.prepare('SELECT * FROM ledger').all()];
 }
 return {get,sql,state,snapshot,insert};
}

test('cash inventory refresh spans two unconfirmed days while a suspension keeps its dated mark',async t=>{
 const {get,snapshot,state}=fixture(t);
 const before=snapshot();
 const {inventory,...unchanged}=await get();
 assert.deepEqual(unchanged,await get('performance?closePreview=1'));
 assert.equal(unchanged.asOf,tue);
 assert.equal(unchanged.preview,false);
 assert.deepEqual(unchanged.performance,state.performance);
 assert.equal(inventory.asOf,thu);
 const stock=inventory.positions.find(p=>p.ticker==='2395'),suspended=inventory.positions.find(p=>p.ticker==='6870');
 assert.equal(stock.mark,807);
 assert.equal(stock.mark*stock.shares,443850);
 assert.equal(stock.cost_basis,state.positions[0].cost_basis);
 assert.equal(suspended.mark,531);
 assert.equal(suspended.valuationAsOf,'2026-12-16');
 assert.deepEqual(await get(),{inventory,...unchanged});
 assert.deepEqual(snapshot(),before);
});

test('margin inventory uses the latest close and accrues one day of interest only in the view',async t=>{
 const {get,snapshot,state}=fixture(t,'margin');
 const before=snapshot();
 const {inventory,asOf,performance}=await get();
 assert.equal(asOf,wed);
 assert.deepEqual(performance,state.performance);
 assert.equal(inventory.asOf,thu);
 assert.equal(inventory.partial,false);
 assert.deepEqual(Object.fromEntries(inventory.positions.map(p=>[p.ticker,p.mark])),{'6231':281,'8272':221.5});
 assert.equal(inventory.positions.reduce((sum,p)=>sum+p.shares*p.mark,0),1005000);
 for(const p of inventory.positions)assert.ok(Math.abs(p.interest-p.principal*.0625/365)<1e-8);
 assert.deepEqual((await get()).inventory,inventory);
 assert.deepEqual(snapshot(),before);
});

test('a missing close is flagged per stock and cannot prevent another holding from updating',async t=>{
 const {get,snapshot}=fixture(t,'margin',{'8272':221.5});
 const before=snapshot();
 const {inventory}=await get();
 assert.equal(inventory.asOf,thu);
 assert.equal(inventory.partial,true);
 const gap=inventory.positions.find(p=>p.ticker==='6231');
 assert.equal(gap.mark,285);
 assert.ok(gap.valuationFallback);
 assert.equal(inventory.positions.find(p=>p.ticker==='8272').mark,221.5);
 assert.deepEqual(snapshot(),before);
});

test('refresh sees a newly published close without any account change',async t=>{
 const {get,insert,snapshot}=fixture(t,'cash',null);
 const prior=await get();
 assert.equal(prior.inventory.asOf,wed);
 assert.equal(prior.inventory.positions.find(p=>p.ticker==='2395').mark,813);
 insert(thu,wed,{'2395':807});
 const before=snapshot();
 const latest=await get();
 assert.equal(latest.inventory.asOf,thu);
 assert.equal(latest.inventory.positions.find(p=>p.ticker==='2395').mark,807);
 assert.equal(latest.revision,prior.revision);
 assert.deepEqual(snapshot(),before);
});

test('no inventory data is available without a valid session and account ownership',async t=>{
 const {get,sql}=fixture(t);
 assert.deepEqual(await get(path,401,false),{error:'authentication required'});
 sql.exec("UPDATE accounts SET owner='different-user'");
 assert.deepEqual(await get(path,404),{error:'account not found'});
});

test('a preloaded same-day row stays hidden during the session and is usable after close',async t=>{
 const {get,snapshot}=fixture(t);
 const before=snapshot();
 t.mock.timers.setTime(Date.parse(thu+'T13:29:59+08:00'));
 const prior=await get();
 assert.equal(prior.inventory.asOf,wed);
 assert.equal(prior.inventory.positions.find(p=>p.ticker==='2395').mark,813);
 t.mock.timers.setTime(Date.parse(thu+'T15:00:00+08:00'));
 assert.equal((await get()).inventory.asOf,thu);
 assert.deepEqual(snapshot(),before);
});

test('a changed ex-rights reference cannot silently take the 6231 exception',async t=>{
 const {get,sql,snapshot}=fixture(t,'margin');
 sql.prepare(`UPDATE close_evidence SET payload=json_set(payload,'$.quotes."6231".reference',270) WHERE session=?`).run(thu);
 const before=snapshot();
 const {inventory}=await get();
 assert.equal(inventory.partial,true);
 const held=inventory.positions.find(p=>p.ticker==='6231');
 assert.equal(held.mark,285);
 assert.ok(held.valuationFallback);
 assert.equal(inventory.positions.find(p=>p.ticker==='8272').mark,221.5);
 assert.deepEqual(snapshot(),before);
});

test('an unconfirmed action in a missed session is not hidden by a later normal quote',async t=>{
 const {get,sql,snapshot}=fixture(t);
 sql.prepare(`UPDATE close_evidence SET payload=json_set(payload,'$.quotes."2395".corporateAction',json('true')) WHERE session=?`).run(wed);
 const before=snapshot(),{inventory}=await get();
 assert.equal(inventory.partial,true);
 assert.match(inventory.positions[0].valuationFallback,/除權息/);
 assert.equal(inventory.positions[0].mark,757);
 assert.equal(inventory.positions[1].valuationAsOf,'2026-12-16');
 assert.deepEqual(snapshot(),before);
});

test('a fresh fill is not repriced at an earlier close and does not stop other holdings updating',async t=>{
 const {get,sql,state,snapshot}=fixture(t,'margin');
 state.positions[0].interest_through='2026-12-28';
 state.positions[0].mark=290;
 sql.prepare("UPDATE accounts SET state=? WHERE id='a'").run(JSON.stringify(state));
 t.mock.timers.setTime(Date.parse('2026-12-28T11:20:00+08:00'));
 const before=snapshot(),{inventory}=await get();
 assert.equal(inventory.asOf,thu);
 assert.equal(inventory.positions[0].mark,290);
 assert.match(inventory.positions[0].valuationFallback,/記帳價/);
 assert.equal(inventory.positions[1].mark,221.5);
 assert.deepEqual(snapshot(),before);
});

test('a suspension spanning a weekend is valued in the right share units on resumption morning',async t=>{
 const {get,snapshot}=fixture(t);
 t.mock.timers.setTime(Date.parse('2026-12-28T09:30:00+08:00'));
 const before=snapshot(),{inventory}=await get();
 const p=inventory.positions[1];
 assert.equal(inventory.asOf,thu);
 assert.equal(p.valuationAsOf,'2026-12-16');
 assert.equal(p.shares,2000);
 assert.equal(p.mark,132.75);
 assert.equal(p.shares*p.mark,500*531);
 assert.deepEqual(snapshot(),before);
});

test('TPEx 6231 paid rights on 12/24 do not create cash or free shares or block a confirmed close',()=>{
 const session='2026-12-24',ticker='6231';
 const q={session,close:281,previousClose:285,reference:281,corporateAction:true};
 for(const mode of ['cash','margin']){
  const a=initial(mode,900000);
  a.positions=[{ticker,shares:2000,cost_basis:553220,entry_date:'2026-12-23'}];
  const prepare=(quote,terms=[])=>prepareCorporateClose(a,[],{session,quotes:{[ticker]:quote}},terms);
  const prior=structuredClone(a);
  for(const reference of [281,279.67]){
   const result=prepare({...q,reference});
   assert.deepEqual(result.account,prior);
   assert.equal(result.quotes[ticker].close,281);
   assert.equal(result.quotes[ticker].corporateAction,false);
  }
  for(const bad of [{session:'2026-12-23'},{reference:270},{previousClose:284},{close:0}])
    assert.throws(()=>prepare({...q,...bad}));
  assert.throws(()=>prepare(q,[{ticker,kind:'cash',cashPerShare:4,payDate:'2027-01-05',brokerConfirmed:true}]));
  assert.deepEqual(a,prior);
 }
});

test('the confirmed 12/24 margin preview agrees with inventory without double interest or an invented claim',async t=>{
 const {get,sql,state,snapshot}=fixture(t,'margin');
 const estimate=(await get()).inventory;
 state.pending_close={session:thu,terms:[],confirmed:true};
 sql.prepare("UPDATE accounts SET state=? WHERE id='a'").run(JSON.stringify(state));
 const before=snapshot();
 const result=await get();
 assert.equal(result.preview,true);
 assert.equal(result.asOf,thu);
 assert.equal(result.valuation.stock,1005000);
 assert.equal(result.cash,state.cash);
 assert.equal(result.receivables,0);
 assert.deepEqual(result.inventory,estimate);
 assert.equal(result.performance.curve.at(-1).session,thu);
 assert.deepEqual(snapshot(),before);
});
