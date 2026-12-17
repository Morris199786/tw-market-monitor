import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {initial} from './ledger.mjs';
import {handle} from './api.mjs';

const day='2026-12-17',prior='2026-12-16',next='2026-12-18';
function setup(t,mode='margin',clock=day+'T22:46:00'){
 t.mock.timers.enable({apis:['Date'],now:Date.parse(clock+'+08:00')});
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
 db.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state) VALUES('a','user','test',?,'manual','{}')").run(mode);
 const set=properties=>db.prepare('UPDATE accounts SET state=?').run(JSON.stringify({...initial(mode,6000000),...properties}));
 const signal=(date,execution,overrides={})=>{
  const sig={date,schema:1,scores:[20],score_dates:[date],cash_model:'F-H2.5',margin_model:'VC-P2',
   stocks:{'2330':{name:'台積電',eligible:true,vc_eligible:true,close:100,score:99}},...overrides};
  db.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(date,execution,JSON.stringify(sig));
 };
 const DB={prepare(query){
  const stmt=db.prepare(query);
  return {bind:(...args)=>({first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),run:()=>({meta:stmt.run(...args)})})};
 }};
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');
  return Response.json({iss:'https://access.line.me',aud:'local',sub:'user',exp:Date.now()/1000+60});
 });
 async function plan(query='',expected=200){
  const req=new Request('https://example.test/api/accounts/a/plan'+query,{headers:{authorization:'Bearer mock'}});
  const res=await handle(req,{DB,LINE_LOGIN_CHANNEL_ID:'local'}),value=await res.json();
  assert.equal(res.status,expected,JSON.stringify(value));
  return value;
 }
 return {db,set,signal,plan};
}

for(const mode of ['cash','margin'])test(mode+' waits for a closing signal without changing accounts or freezing an outdated plan',async t=>{
 const {db,set,signal,plan}=setup(t,mode);
 signal(prior,day);
 for(const props of [{last_close:day},{last_close:prior,pending_close:{session:day,confirmed:true}}]){
  set(props);
  const before=db.prepare('SELECT state FROM accounts').get().state;
  for(const query of ['','?summary=1']){
   const p=await plan(query);
   assert.equal(p.waitingSignal,true);
   assert.equal(p.signal_date,day);
   assert.equal(p.execution_session,next);
   assert.match(p.message,/12\/17 收盤策略尚未發布.*無需重複確認成交/);
   assert.equal(p.confirmed,true);
   assert.equal(p.locked,false);
   assert.deepEqual(p.orders,[]);
  }
  assert.equal(db.prepare('SELECT state FROM accounts').get().state,before);
  for(const table of ['ledger','plans'])assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
 }
 set({last_close:day});
 assert.equal((await plan('?report=1')).settled,true);
 signal(day,next);
 const ready=await plan();
 assert.equal(ready.waitingSignal,undefined);
 assert.equal(ready.execution_session,next);
 assert.equal(ready.orders[0].ticker,'2330');
});

test('missing signal over a holiday shows last close, never claims confirmation when not confirmed',async t=>{
 const {plan}=setup(t,'cash','2026-12-26T12:00:00');
 const p=await plan();
 assert.equal(p.waitingSignal,true);
 assert.equal(p.signal_date,'2026-12-24');
 assert.equal(p.execution_session,'2026-12-28');
 assert.equal(p.confirmed,false);
 assert.doesNotMatch(p.message,/重複確認/);
});

test('unexpected dates and a corrupted snapshot remain errors',async t=>{
 const {plan,signal,set}=setup(t);
 set({last_close:next});
 assert.match((await plan('',409)).error,/帳務日期/);
 set({last_close:day});
 signal(prior,day,{date:day});
 assert.match((await plan('?summary=1',409)).error,/策略訊號格式或日期不符/);
});

test('intraday plan remains locked and reportable before close',async t=>{
 const {plan,signal,set}=setup(t,'cash',day+'T13:29:59');
 signal(prior,day);
 set({last_close:prior});
 assert.equal((await plan()).locked,true);
 assert.equal((await plan('?report=1')).locked,true);
});
