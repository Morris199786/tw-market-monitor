import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {daily,message,referencePlan} from './push.mjs';
import {flexMessage} from './flex.mjs';
import {initial} from './ledger.mjs';

const day='2026-12-08',execution='2026-12-09',prior='2026-12-07';
const evening=Date.parse(day+'T23:00:00+08:00'),morning=Date.parse(execution+'T08:30:00+08:00');
const sig={date:day,schema:1,scores:[30],score_dates:[day],cash_model:'F-H2.5',margin_model:'VC-P2',
 stocks:{'2330':{name:'台積電',close:100,score:95,eligible:true,vc_eligible:true}}};
const row={session:day,execution_session:execution,payload:JSON.stringify(sig)};
const stale={...initial('cash',125000),last_close:prior};
const url='https://example.test/';
const sent={status:'complete',sent:1,skipped:0,errors:0};
const skipped={status:'complete',sent:0,skipped:1,errors:0};

// Exercise the actual D1 queries, including foreign keys and slot uniqueness.
function fixture(t,state=stale){
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
 sql.exec('ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0; ALTER TABLE accounts ADD COLUMN push_both INTEGER DEFAULT 1;');
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(day,execution,row.payload);
 sql.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state,enabled) VALUES('a','user','帳戶',?,'manual',?,1)").run(state.mode,JSON.stringify(state));
 const DB={
  prepare(query){
   const stmt=sql.prepare(query);
   return {bind(...args){return {
    all:()=>({results:stmt.all(...args)}),first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)})
   }}};
  },
  batch:statements=>statements.map(s=>s.run())
 };
 const cards=[];
 t.mock.method(Date,'now',()=>morning);
 t.mock.method(globalThis,'fetch',async (endpoint,options)=>{
  assert.equal(endpoint,'https://api.line.me/v2/bot/message/push');
  const {to,messages}=JSON.parse(options.body);
  assert.equal(to,'user');
  cards.push(...messages);
  return new Response(null,{status:200});
 });
 return {sql,cards,env:{DB,ENABLE_PUSH:'true',LINE_CHANNEL_ACCESS_TOKEN:'test',APP_URL:url}};
}

test('missing report sends reference-only Flex, never a fill, a settlement, or a locked plan',async t=>{
 const {env,cards,sql}=fixture(t);
 assert.deepEqual(await daily(env,'evening',evening),sent);
 assert.deepEqual(await daily(env,'evening',evening),skipped);
 assert.equal(cards.length,1);
 assert.match(cards[0].altText,/參考試算/);
 const body=JSON.stringify(cards[0].contents);
 for(const value of [day,prior,'尚未結算','200股','核對帳務'])assert.ok(body.includes(value));
 assert.doesNotMatch(body,/0\.2張|每日交易計畫/);
 assert.equal(sql.prepare('SELECT status FROM reference_deliveries').get().status,'sent');
 assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(stale));
 for(const table of ['ledger','plans','deliveries','delivery_slots'])
  assert.equal(sql.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
 // A late confirmation can produce a normal plan next morning, but not a second evening message.
 sql.prepare('UPDATE accounts SET state=?,revision=1').run(JSON.stringify({...stale,last_close:day,revision:1}));
 assert.deepEqual(await daily(env,'morning',morning),sent);
 assert.deepEqual(await daily(env,'evening',evening),skipped);
 assert.equal(cards.length,2);
 assert.match(JSON.stringify(cards[1]),/每日交易計畫/);
 assert.doesNotMatch(JSON.stringify(cards[1]),/參考試算/);
 assert.equal(sql.prepare('SELECT status FROM delivery_slots').get().status,'sent');
 assert.equal(sql.prepare('SELECT revision FROM plans').get().revision,1);
});

test('pending settlement still sends holdings using recorded quantity and fresh quote, once per slot',async t=>{
 const state={...initial('margin',1000000),last_close:prior,pending_close:{session:day,confirmed:true},
  positions:[{ticker:'2330',shares:1000,entry_date:prior,entry_adjusted:99,mark:99}]};
 const {env,cards,sql}=fixture(t,state);
 assert.deepEqual(await daily(env,'evening',evening),sent);
 assert.deepEqual(await daily(env,'morning',morning),sent);
 assert.deepEqual(await daily(env,'morning',morning),skipped);
 for(const card of cards){
  const rendered=JSON.stringify(card);
  assert.match(rendered,/待結算/);
  assert.match(rendered,/續抱試算/);
  assert.match(rendered,/1,100,000/);
  assert.match(rendered,/1張/);
 }
 assert.equal(sql.prepare('SELECT count(*) AS n FROM plans').get().n,0);
 assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(state));
});

test('no fills on a settled day keep a regular report, reopening cannot duplicate the slot',async t=>{
 const {env,cards,sql}=fixture(t,{...stale,last_close:day});
 assert.deepEqual(await daily(env,'morning',morning),sent);
 assert.match(JSON.stringify(cards[0]),/每日交易計畫/);
 sql.prepare('UPDATE accounts SET state=?,revision=1').run(JSON.stringify(stale));
 assert.deepEqual(await daily(env,'morning',morning),skipped);
 assert.equal(sql.prepare('SELECT count(*) AS n FROM reference_deliveries').get().n,0);
});

test('test message and plain text label unconfirmed data, old prices and unverified dates are refused',async t=>{
 const {env}=fixture(t);
 const a={mode:'cash',label:'帳戶'};
 const preview=await referencePlan(env.DB,stale,row);
 const card=flexMessage(a,preview,execution,url,{test:true});
 assert.match(card.altText,/測試.*參考試算/);
 assert.match(message(a,preview,execution,url),/尚未結算/);
 assert.equal(await referencePlan(env.DB,initial('cash',125000),row),null);
 await assert.rejects(referencePlan(env.DB,stale,{...row,execution_session:'2026-12-10'}),/日期不符/);
 await assert.rejects(referencePlan(env.DB,{...stale,positions:[{ticker:'9999',shares:200,mark:100}]},row),/缺少該日正式收盤價/);
});

test('first execution-day fills keep a saved plan, unreported earlier fills stay provisional',async t=>{
 const {env}=fixture(t);
 const state={...initial('cash',125000),positions:[{ticker:'2330',shares:200,entry_date:execution,entry_adjusted:100}],
  editDay:{session:execution,baseline:initial('cash',125000),events:[{kind:'fill'}]}};
 const saved={revision:0};
 assert.equal(await referencePlan(env.DB,state,row,{saved}),null);
 state.editDay.session=day;
 state.positions[0].entry_date=day;
 assert.equal((await referencePlan(env.DB,state,row,{saved})).referenceOnly,true);
});

test('cash card explains when a 100-share limit order cannot fit the budget',async t=>{
 const {env}=fixture(t);
 const a={mode:'cash',label:'帳戶'};
 const preview=await referencePlan(env.DB,{...stale,cash:5000},row);
 assert.equal(preview.orders.length,0);
 const card=flexMessage(a,preview,execution,url);
 for(const text of [JSON.stringify(card),message(a,preview,execution,url)])assert.match(text,/2330 依限價不足 100 股，保留現金/);
});

test('a historical correction supersedes an invalidated plan without replacing the original delivery',async t=>{
 const {env,cards,sql}=fixture(t,{...stale,last_close:day});
 assert.deepEqual(await daily(env,'evening',evening),sent);
 const original=sql.prepare('SELECT id,payload FROM plans').get();
 const corrected={...stale,last_close:day,cash:175000,revision:1,invalidatedPlanThrough:day,planInvalidationRevision:1};
 sql.prepare('UPDATE accounts SET state=?,revision=1').run(JSON.stringify(corrected));
 assert.deepEqual(await daily(env,'morning',morning),sent);
 const rows=sql.prepare('SELECT id,payload FROM plans ORDER BY revision').all();
 assert.equal(rows.length,2);
 assert.deepEqual(rows[0],original);
 assert.equal(JSON.parse(rows[1].payload).before.cash,corrected.cash);
 assert.equal(cards.length,2);
 assert.deepEqual(sql.prepare('SELECT plan_id FROM delivery_slots ORDER BY slot').all().map(r=>r.plan_id),rows.map(r=>r.id));
});

test('6870 suspension allows both a pending evening report and a settled morning plan without trading the holding',async t=>{
 const asOf='2026-12-16',session='2026-12-17',tradeDay='2026-12-18',ticker='6870';
 const position={ticker,shares:200,entry_date:prior,entry_adjusted:500,mark:531,cost_basis:100000};
 const state={...initial('cash',1000000),cash:900000,positions:[position],last_close:asOf,
  pending_close:{session,confirmed:true,terms:[]}};
 const {sql,cards,env}=fixture(t,state);
 const signal={...sig,date:session,score_dates:[session]};
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(session,tradeDay,JSON.stringify(signal));
 const close=sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)');
 close.run(asOf,JSON.stringify({session:asOf,previousSession:'2026-12-15',quotes:{
  [ticker]:{session:asOf,close:531,previousClose:530,reference:530,corporateAction:false}}}));
 close.run(session,JSON.stringify({session,previousSession:asOf,quotes:{
  '2330':{session,close:100,previousClose:99,reference:99,corporateAction:false}}}));
 const night=Date.parse(session+'T23:00:00+08:00'),next=Date.parse(tradeDay+'T08:30:00+08:00');
 Date.now.mock.mockImplementation(()=>night);
 assert.deepEqual(await daily(env,'evening',night),sent);
 assert.equal(sql.prepare('SELECT count(*) AS n FROM plans').get().n,0);
 assert.equal(sql.prepare('SELECT status FROM reference_deliveries').get().status,'sent');
 assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(state));

 const settled={...state,last_close:session,revision:1};
 delete settled.pending_close;
 sql.prepare('UPDATE accounts SET state=?,revision=1').run(JSON.stringify(settled));
 Date.now.mock.mockImplementation(()=>next);
 assert.deepEqual(await daily(env,'morning',next),sent);
 assert.deepEqual(await daily(env,'morning',next),skipped);
 assert.equal(cards.length,2);
 assert.match(cards[0].altText,/參考試算/);
 assert.doesNotMatch(cards[1].altText,/參考試算/);
 for(const card of cards){
  const body=JSON.stringify(card.contents);
  for(const text of [tradeDay,'2330',ticker,'暫停交易',asOf,'531','2026-12-28'])assert.ok(body.includes(text),text);
 }
 const frozen=JSON.parse(sql.prepare('SELECT payload FROM plans WHERE execution_session=?').get(tradeDay).payload);
 assert.deepEqual(frozen.valuationHolds,[{ticker,name:'騰雲',shares:200,price:531,asOf,
  reason:'suspended',resume:'2026-12-28',split:4}]);
 assert.equal(frozen.before.stock,106200);
 assert.deepEqual(frozen.orders.map(o=>o.ticker),['2330']);
 assert.ok(!frozen.holds.some(h=>h.ticker===ticker));
 assert.equal(sql.prepare('SELECT count(*) AS n FROM ledger').get().n,0);
 assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(settled));
});
