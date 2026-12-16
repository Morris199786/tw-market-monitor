import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {initial} from './ledger.mjs';
import {handle} from './api.mjs';
import {creationDay} from './history-access.mjs';
import {costs} from './costs.mjs';

const day='2026-12-16',missed='2026-12-15',prior='2026-12-14';
const buy=(session,shares)=>({session,shares,price:100,side:'buy',ticker:'2330',source:'manual_buy'});

function setup(t){
 t.mock.timers.enable({apis:['Date'],now:Date.parse(day+'T15:00:00+08:00')});
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 sql.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
 sql.exec('ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0; ALTER TABLE accounts ADD COLUMN push_both INTEGER DEFAULT 0');
 const state={...initial('cash',125000),costs:costs()};
 sql.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state,created_at) VALUES('a','user','帳戶','cash','manual',?,'2026-12-13 17:00:00')").run(JSON.stringify(state));
 const sig={date:missed,schema:1,scores:[30],score_dates:[missed],cash_model:'F-H2.5',
  stocks:{'2330':{name:'台積電',close:105,score:95,eligible:true},'9999':{name:'範例',close:101,score:80,eligible:true}}};
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(missed,day,JSON.stringify(sig));
 for(const [session,previousSession] of [[prior,'2026-12-11'],[missed,prior],[day,missed]]){
  const quotes={'2330':{session,close:105,previousClose:100,corporateAction:false}};
  sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)').run(session,JSON.stringify({session,previousSession,quotes,taiex:21000,previousTaiex:20000}));
 }
 const DB={
  prepare(query){
   const stmt=sql.prepare(query);
   return {bind(...args){return {
    all:()=>({results:stmt.all(...args)}),first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)})
   }}};
  },
  batch(statements){
   sql.exec('BEGIN');
   try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results}
   catch(e){sql.exec('ROLLBACK');throw e}
  }
 };
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');
  return Response.json({iss:'https://access.line.me',aud:'local',sub:'user',exp:Date.now()/1000+600});
 });
 async function call(route,data,expected=200){
  const req=new Request('https://example.test/api/accounts/a/'+route,{
   headers:{authorization:'Bearer fixture'},method:data?'POST':'GET',body:JSON.stringify(data)
  });
  const response=await handle(req,{DB,LINE_LOGIN_CHANNEL_ID:'local'});
  const payload=await response.json();
  assert.equal(response.status,expected,JSON.stringify(payload));
  return payload;
 }
 const count=table=>sql.prepare('SELECT count(*) AS n FROM '+table).get().n;
 return {sql,call,count};
}

test('Taipei opening date, backfill an unclosed day, settle it and then correct a real fill',async t=>{
 const {call,count}=setup(t);
 assert.equal(creationDay({created_at:'2026-12-13 17:00:00'}),prior);
 assert.deepEqual(await call('history'),{sessions:[missed,prior],unsettled:[missed,prior],available:true,catchUp:null});
 const req={requestId:'past',revision:0,session:missed,fill:buy(missed,243)};
 const preview=await call('history',{...req,preview:true});
 assert.equal(preview.cashAfter,100680);
 assert.equal(count('ledger'),0);
 await call('history',req,409);
 await call('history',{...req,confirmed:true,session:'2026-12-11'},409);
 await call('history',{...req,confirmed:true,session:day,fill:buy(day,1)},409);
 const saved=await call('history',{...req,confirmed:true});
 assert.equal(saved.state.positions[0].shares,243);
 assert.equal(saved.state.last_close,undefined);
 await call('history',{...req,confirmed:true},409);
 assert.equal(count('ledger'),1);
 const info=await call('history');
 assert.equal(info.catchUp,missed);
 assert.equal(info.catchUpFills[0].shares,243);
 assert.equal((await call('history',{...req,requestId:'duplicate',revision:1,preview:true})).duplicate,true);
 for(const route of ['plan?summary=1','plan']){
  const report=await call(route);
  assert.equal(report.referenceOnly,true);
  assert.equal(report.locked,false);
  assert.ok(report.orders.every(o=>o.side!=='buy'||o.shares%100===0));
 }
 assert.equal(count('plans'),0);
 assert.equal((await call('plan?report=1')).noPlan,true);
 await call('reconcile',{requestId:'skip',session:day,revision:1,confirmed:true},409);
 assert.equal(count('ledger'),1);
 const close={requestId:'close',revision:1,operation:'settle',session:missed};
 const diff=await call('history',{...close,preview:true});
 assert.equal(diff.stockAfter,243*105);
 assert.equal(diff.fillCount,1);
 assert.equal(diff.closeEquity,diff.equityAfter);
 assert.equal(count('ledger'),1);
 const settled=await call('history',{...close,confirmed:true});
 assert.equal(settled.state.last_close,missed);
 assert.equal(settled.state.performance.curve.length,1);
 assert.equal((await call('history')).catchUp,null);
 const edit={requestId:'corrected',revision:2,session:missed,targetId:'past',fill:buy(missed,201)};
 const changed=await call('history',{...edit,confirmed:true});
 assert.equal(changed.state.positions[0].shares,201);
 assert.equal(changed.state.performance.curve.length,1);
 assert.equal((await call('ledger')).find(x=>x.id==='past').payload.shares,201);
 const formal=await call('plan');
 assert.equal(formal.locked,true);
 assert.equal(formal.referenceOnly,undefined);
 assert.equal(count('plans'),1);
 const done=await call('reconcile',{requestId:'latest',session:day,revision:3,confirmed:true});
 assert.equal(done.settlement,'settled');
 assert.equal(done.state.performance.curve.length,2);
});

test('forgotten day with no fills can be confirmed after a newer trade without fabricating a fill',async t=>{
 const {call,sql}=setup(t);
 const first=await call('history',{session:prior,revision:0,requestId:'buy',fill:buy(prior,121),confirmed:true});
 const firstClose=await call('history',{session:prior,revision:first.revision,operation:'settle',requestId:'prior',confirmed:true});
 const today=await call('fill',{revision:firstClose.revision,requestId:'new',fill:buy(day,35)});
 const req={session:missed,operation:'settle',revision:today.revision,requestId:'noTrades'};
 await call('history',{...req,fill:buy(missed,100),confirmed:true},409);
 const result=await call('history',{...req,confirmed:true});
 assert.equal(result.state.positions[0].shares,156);
 assert.equal(result.state.editDay.events[0].id,'new');
 assert.equal(result.state.performance.curve.at(-1).equity,firstClose.state.performance.curve.at(-1).equity);
 assert.equal(sql.prepare("SELECT count(*) AS n FROM ledger WHERE kind='buy'").get().n,2);
});

test('old pending close can be cancelled by exact session, missing prices block writes',async t=>{
 const {call,sql,count}=setup(t);
 const state={...initial('cash',125000),pending_close:{session:prior,confirmed:true}};
 sql.prepare('UPDATE accounts SET state=?').run(JSON.stringify(state));
 assert.equal((await call('history')).available,false);
 await call('cancelclose',{requestId:'wrong',revision:0,session:day},409);
 await call('cancelclose',{requestId:'cancel',revision:0,session:prior});
 assert.equal((await call('history')).available,true);
 await call('history',{session:missed,revision:1,requestId:'buy',fill:buy(missed,121),confirmed:true});
 sql.prepare('DELETE FROM close_evidence WHERE session=?').run(missed);
 const error=await call('history',{session:missed,revision:2,operation:'settle',requestId:'wait',confirmed:true},409);
 assert.match(error.error,/缺少官方/);
 assert.equal(count('ledger'),2);
});
