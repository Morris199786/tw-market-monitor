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
 for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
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
   return {first:()=>stmt.get(),bind(...args){return {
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
 async function call(route,data,expected=200,account='a'){
  const req=new Request('https://example.test/api/accounts/'+account+'/'+route,{
   headers:{authorization:'Bearer fixture'},method:data?'POST':'GET',body:JSON.stringify(data)
  });
  const response=await handle(req,{DB,LINE_LOGIN_CHANNEL_ID:'local'});
  const payload=await response.json();
  assert.equal(response.status,expected,JSON.stringify(payload));
  return payload;
 }
 const count=table=>sql.prepare('SELECT count(*) AS n FROM '+table).get().n;
 return {sql,call,count,DB};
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

const remove={operation:'delete',confirmed:true,revision:8};
function setupLifecycle(t){
 const fixture=setup(t),{sql}=fixture;
 const state={...initial('cash',125000),positions:[{ticker:'2330',shares:243}],
  pending_close:{session:missed},receivables:500,claims:[{status:'receivable'}],
  last_close:prior,performance:{curve:[{session:prior,equity:125000}]},revision:8};
 sql.prepare('UPDATE accounts SET state=?,enabled=1,revision=8').run(JSON.stringify(state));
 // Use matching labels and revisions so only the account ID and owner distinguish the rows.
 sql.exec(`
  INSERT INTO accounts(id,owner,label,mode,tracking,state,revision,archived)
    SELECT 'b',owner,label,mode,tracking,state,revision,1 FROM accounts WHERE id='a'
    UNION ALL SELECT 'c','other',label,mode,tracking,state,revision,0 FROM accounts WHERE id='a';
  INSERT INTO plans SELECT 'p-'||id,id,'${missed}','${day}',revision,'{}' FROM accounts;
  INSERT INTO ledger(id,account_id,plan_id,kind,payload,revision)
    SELECT 'l-'||id,id,'p-'||id,'buy','{"ticker":"2330","shares":243}',revision FROM accounts;
  INSERT INTO deliveries(account_id,execution_session,retry_key,plan_id,status)
    SELECT id,'${day}',id,'p-'||id,'sent' FROM accounts;
  INSERT INTO delivery_slots(account_id,execution_session,slot,retry_key,plan_id,status)
    SELECT id,'${day}','morning',id,'p-'||id,'sent' FROM accounts;
  INSERT INTO reference_deliveries(account_id,execution_session,slot,revision,retry_key,status)
    SELECT id,'${day}','evening',revision,id,'claimed' FROM accounts;
  INSERT INTO intraday_preferences SELECT id,1 FROM accounts;
  INSERT INTO intraday_deliveries SELECT id,'${day}',id,'sent' FROM accounts;
  INSERT INTO rank_preferences(account_id,enabled) SELECT id,1 FROM accounts;
  INSERT INTO rank_deliveries(account_id,session,retry_key,status) SELECT id,'${day}',id,'sent' FROM accounts;
  INSERT INTO widget_access(account_id,token_hash) SELECT id,'hash-'||id FROM accounts;
  INSERT INTO correction_plans SELECT 'fix',id,'p-'||id,'{}','{}',id,'pending' FROM accounts;
 `);
 function checkRows(expected){
  const scoped=sql.prepare("SELECT DISTINCT m.name FROM sqlite_master m,pragma_table_info(m.name) p WHERE m.type='table' AND p.name='account_id'").all();
  assert.equal(scoped.length,11);
  for(const {name} of [...scoped,{name:'accounts'}]){
   const key=name==='accounts'?'id':'account_id';
   const ids=sql.prepare('SELECT '+key+' AS id FROM '+name+' ORDER BY id').all().map(x=>x.id);
   assert.deepEqual(ids,expected,name);
  }
  assert.equal(fixture.count('signals'),1);
  assert.equal(fixture.count('close_evidence'),3);
  assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(),[]);
 }
 return {...fixture,checkRows};
}

test('one confirmation removes a populated or archived account and only its own records',async t=>{
 const {call,checkRows}=setupLifecycle(t);
 checkRows(['a','b','c']);
 await call('lifecycle',{operation:'archive',revision:8},409);
 await call('lifecycle',remove,404,'c');
 await call('lifecycle',{...remove,revision:7},409);
 for(const confirmed of [undefined,false,'true'])await call('lifecycle',{...remove,confirmed},400);
 checkRows(['a','b','c']);
 assert.deepEqual(await call('lifecycle',remove),{deleted:true});
 checkRows(['b','c']);
 await call('lifecycle',remove,404);
 assert.deepEqual(await call('lifecycle',remove,200,'b'),{deleted:true});
 checkRows(['c']);
});

test('a revision change between reading the account and running the batch preserves every row',async t=>{
 const {call,sql,DB,checkRows}=setupLifecycle(t);
 const batch=DB.batch;
 DB.batch=statements=>{
  sql.exec("UPDATE accounts SET revision=revision+1 WHERE id='a'");
  return batch(statements);
 };
 await call('lifecycle',remove,409);
 checkRows(['a','b','c']);
});

test('a database failure rolls back even the last step of account removal',async t=>{
 const {call,sql,checkRows}=setupLifecycle(t);
 sql.exec("CREATE TRIGGER reject_delete BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT,'interrupted'); END");
 await call('lifecycle',remove,400);
 checkRows(['a','b','c']);
});

test('a delayed intraday preference write cannot recreate data after deletion',async t=>{
 const {call,sql,count,DB}=setup(t);
 for(const enabled of [false,true])assert.equal((await call('intraday-notifications',{enabled})).enabled,enabled);
 const prepare=DB.prepare;
 DB.prepare=query=>{
  if(query.startsWith('INSERT INTO intraday_preferences')){
   sql.exec("DELETE FROM intraday_preferences WHERE account_id='a'; DELETE FROM accounts WHERE id='a'");
  }
  return prepare(query);
 };
 await call('intraday-notifications',{enabled:true},409);
 assert.equal(count('accounts'),0);
 assert.equal(count('intraday_preferences'),0);
});

// Widget requests intentionally omit LINE login except when managing the pairing.
function widgetClient({DB,call}){
 async function request(path,method,token,body,expected=200){
  const headers={'content-type':'application/json'};
  if(token)headers.authorization='Bearer '+token;
  const req=new Request('https://example.test/api/'+path,{method,headers,body:JSON.stringify(body)});
  const res=await handle(req,{DB,LINE_LOGIN_CHANNEL_ID:'local'});
  assert.equal(res.status,expected,path);
  assert.match(res.headers.get('cache-control'),/no-store/);
  return res.json();
 }
 const pair=async(code,expected)=>(await request('widget/pair','POST',null,{code},expected)).token;
 const read=(token,expected)=>request('widget/plan','GET',token,undefined,expected);
 const connect=async()=>pair((await call('widget',{})).code);
 return {request,pair,read,connect};
}

test('widget codes expire, only work once and cannot grant LINE account privileges',async t=>{
 const f=setup(t),{call,sql}=f,{pair,read,request}=widgetClient(f);
 const access=()=>JSON.stringify(sql.prepare('SELECT * FROM widget_access').all());
 sql.exec("INSERT INTO accounts(id,owner,label,mode,tracking,state) SELECT 'b','another',label,mode,tracking,state FROM accounts");
 await call('widget',{},404,'b');
 await request('accounts/b/widget','DELETE','fixture',undefined,404);
 await request('accounts/a/widget','POST',null,{},401);
 assert.deepEqual(await call('widget'),{paired:false,pending:false});
 const {code}=await call('widget',{});
 assert.match(code,/^[0-9a-f]{32}$/i);
 assert.ok(!access().includes(code));
 assert.deepEqual(await call('widget'),{paired:false,pending:true});
 t.mock.timers.tick(601000);
 await pair(code,401);
 assert.deepEqual(await call('widget'),{paired:false,pending:false});
 const old=(await call('widget',{})).code,next=(await call('widget',{})).code;
 await pair(old,401);
 await read(null,401);
 await read(next,401);
 const calls=fetch.mock.callCount(),token=await pair(next);
 assert.match(token,/^m7w_/);
 assert.ok(!access().includes(token));
 await pair(next,401);
 await read(token);
 await request('accounts','GET',token,undefined,401);
 await request('accounts/a/widget','POST',token,{},401);
 assert.equal(fetch.mock.callCount(),calls,'the widget never sends credentials to LINE');
 assert.deepEqual(await call('widget'),{paired:true,pending:false});
 const replacement=await pair((await call('widget',{})).code);
 await read(token,401);
 await read(replacement);
 const pending=(await call('widget',{})).code;
 await request('accounts/a/widget','DELETE','fixture');
 await pair(pending,401);
 await read(replacement,401);
 assert.deepEqual(await call('widget'),{paired:false,pending:false});
});

test('archiving or deleting an account permanently invalidates its widget',async t=>{
 const f=setup(t),{call,count}=f,{connect,read}=widgetClient(f);
 const first=await connect();
 await call('lifecycle',{operation:'archive',revision:0});
 await read(first,401);
 await call('lifecycle',{operation:'restore',revision:1});
 await read(first,401);
 const second=await connect();
 await call('lifecycle',{operation:'delete',revision:2,confirmed:true});
 await read(second,401);
 assert.equal(count('widget_access'),0);
});

test('widget shows only remaining buys and sells and never locks a plan or triggers delivery',async t=>{
 const f=setup(t),{call,sql,count}=f,{connect,read}=widgetClient(f);
 t.mock.timers.setTime(Date.parse(day+'T09:31:00+08:00'));
 const state={...initial('cash',125000),last_close:missed,
  positions:[{ticker:'9999',shares:243,entry_date:prior,entry_adjusted:200,cost_basis:48600,mark:200,principal:0,interest:0}]};
 sql.prepare('UPDATE accounts SET state=?').run(JSON.stringify(state));
 const token=await connect(),p=await read(token);
 assert.deepEqual(Object.keys(p).sort(),['model','orders','session','signal','status','updated']);
 assert.deepEqual([p.status,p.session,p.signal,p.model,p.updated],['ready',day,missed,'F-H2.5','09:31']);
 assert.equal(p.orders.length,2);
 for(const o of p.orders)assert.deepEqual(Object.keys(o).sort(),['kind','limit','name','note','price','shares','side','ticker']);
 const sale=p.orders.find(x=>x.side==='sell'),purchase=p.orders.find(x=>x.side==='buy');
 assert.deepEqual([sale.ticker,sale.shares,sale.kind],['9999',243,'open']);
 assert.deepEqual([purchase.ticker,purchase.shares,purchase.kind,purchase.limit],['2330',200,'limit',107.5]);
 assert.equal(count('plans'),0);
 assert.equal(count('ledger'),0);
 assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(state));
 assert.equal((await call('plan?report=1')).noPlan,true);
 assert.equal((await call('plan?report=1&prepare=1')).locked,true);
 assert.equal((await call('plan?report=1&prepare=1')).locked,true);
 assert.equal(count('plans'),1);
 async function fill(order,shares,revision,price){
  await call('fill',{revision,requestId:'fill-'+revision,fill:{ticker:order.ticker,side:order.side,session:day,shares,price}});
 }
 await fill(sale,243,0,101);
 await fill(purchase,100,1,105);
 assert.deepEqual((await read(token)).orders.map(o=>[o.ticker,o.shares]),[['2330',100]]);
 await fill(purchase,100,2,105);
 const done=await read(token);
 assert.equal(done.status,'done');
 assert.deepEqual(done.orders,[]);
 assert.equal(count('plans'),1);
 assert.equal(count('ledger'),3);
 for(const table of ['delivery_slots','deliveries','reference_deliveries'])assert.equal(count(table),0);
});

test('widget rolls at 13:30 Taipei, waits for new data and skips exchange holidays and weekends',async t=>{
 const f=setup(t),{sql,count}=f,{connect,read}=widgetClient(f);
 const at=local=>t.mock.timers.setTime(Date.parse(local+':00+08:00'));
 at(day+'T13:29');
 const token=await connect();
 assert.equal((await read(token)).session,day);
 at(day+'T13:30');
 const wait=await read(token);
 assert.deepEqual([wait.status,wait.session,wait.orders],['waiting','2026-12-17',[]]);
 const signal=JSON.parse(sql.prepare('SELECT payload FROM signals').get().payload);
 signal.date='2026-12-24';signal.score_dates=[signal.date];signal.margin_model='VC-P2';
 signal.margin_stocks=Object.fromEntries(Object.entries(signal.stocks).map(([k,v])=>[k,{...v,vc_eligible:true}]));
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(signal.date,'2026-12-28',JSON.stringify(signal));
 sql.prepare("UPDATE accounts SET mode='margin',state=?").run(JSON.stringify(initial('margin',2000000)));
 for(const local of ['2026-12-24T23:00','2026-12-25T09:01','2026-12-27T09:01','2026-12-28T08:30']){
  at(local);
  const p=await read(token);
  assert.deepEqual([p.status,p.session,p.signal,p.model],['ready','2026-12-28',signal.date,'VC-P2']);
  assert.ok(p.orders.length>0&&p.orders.every(o=>o.side==='buy'&&o.kind==='open'&&o.shares%1000===0));
 }
 for(const stock of Object.values(signal.margin_stocks))stock.eligible=false;
 sql.prepare('UPDATE signals SET payload=? WHERE session=?').run(JSON.stringify(signal),signal.date);
 const empty=await read(token);
 assert.deepEqual([empty.status,empty.orders],['empty',[]]);
 assert.equal(count('plans'),0);
});

test('00992A live API locks an ETF plan, validates the order, records actual partial fills and latches the stop',async t=>{
 const f=setup(t),{call,sql,count}=f,ticker='00992A';
 const priorSignal=JSON.parse(sql.prepare('SELECT payload FROM signals WHERE session=?').get(missed).payload);
 priorSignal.etf00992A={date:missed,close:12};
 priorSignal.rebound={date:missed,state:'watch',rapid:true,first:true,wave:'a',drawdown:-.15,dayReturn:.035};
 priorSignal.scores=[90];
 sql.prepare('UPDATE signals SET payload=? WHERE session=?').run(JSON.stringify(priorSignal),missed);
 assert.equal((await call('names'))[ticker],'主動群益科技創新');
 const plan=await call('plan'),order=plan.orders.find(o=>o.ticker===ticker);
 assert.equal(plan.locked,true);
 assert.equal(order.limit_price,13.2);
 assert.equal(order.reason_detail.trigger,'rapid');
 const req={requestId:'first',revision:0,fill:{ticker,session:day,shares:100,price:12,side:'buy'}};
 await call('fill',{...req,fill:{...req.fill,price:13.21,principal:1}},409);
 await call('fill',{...req,fill:{...req.fill,source:'manual_buy',rebound:true}},409);
 assert.equal(count('ledger'),0);
 const first=await call('fill',req);
 assert.equal(first.state.positions[0].entry_price,12);
 assert.equal(first.state.positions[0].rebound_trigger,'rapid');
 const req2={requestId:'second',revision:first.revision,fill:{...req.fill,price:12.2}};
 const second=await call('fill',req2);
 assert.equal(second.state.positions[0].entry_price,12.1);
 assert.equal((await call('plan?report=1')).progress.find(o=>o.ticker===ticker).remaining,order.shares-200);
 t.mock.timers.setTime(Date.parse(day+'T11:00:00+08:00'));
 const {read,connect}=widgetClient(f);
 const etf=(await read(await connect())).orders.find(o=>o.ticker===ticker);
 assert.deepEqual([etf.shares,etf.max_at_limit,etf.kind,etf.limit],[1200,1200,'budget',13.2]);
 t.mock.timers.setTime(Date.parse(day+'T15:00:00+08:00'));
 const current={date:day,score_dates:[missed,day],scores:[90,95],rebound:{state:'watch',date:day}};
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(day,'2026-12-17',JSON.stringify(current));
 const close={session:day,previousSession:missed,quotes:{[ticker]:{session:day,low:10.88,close:11.55,corporateAction:false}}};
 sql.prepare('UPDATE close_evidence SET payload=? WHERE session=?').run(JSON.stringify(close),day);
 const settled=await call('reconcile',{revision:second.revision,requestId:'settled',session:day,confirmed:true});
 assert.equal(settled.settlement,'settled');
 assert.equal(settled.state.positions[0].rebound_exit,'stop');
 assert.equal(settled.state.positions[0].shares,200);
 assert.equal(settled.state.cash,second.state.cash);
 const corrected=await call('history',{revision:settled.revision,session:day,requestId:'edit',targetId:'second',
  confirmed:true,fill:{...req.fill,price:12}});
 assert.equal(corrected.state.positions[0].entry_price,12);
 assert.equal(corrected.state.positions[0].rebound_exit,undefined);
});

test('6870 suspension keeps other stocks in the strategy, without locking a reference report or creating a fill',async t=>{
 const f=setup(t),{call,sql,count}=f;
 const session='2026-12-17',execution='2026-12-18',ticker='6870';
 t.mock.timers.setTime(Date.parse(execution+'T09:15:00+08:00'));
 const signal=JSON.parse(sql.prepare('SELECT payload FROM signals WHERE session=?').get(missed).payload);
 signal.date=session;signal.score_dates=[session];
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(session,execution,JSON.stringify(signal));
 const last=JSON.parse(sql.prepare('SELECT payload FROM close_evidence WHERE session=?').get(day).payload);
 last.quotes[ticker]={session:day,close:531,previousClose:530,reference:530,corporateAction:false};
 sql.prepare('UPDATE close_evidence SET payload=? WHERE session=?').run(JSON.stringify(last),day);
 sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)').run(session,JSON.stringify({
  session,previousSession:day,quotes:{'2330':{session,close:105,reference:105,previousClose:105,corporateAction:false}}}));
 const state={...initial('cash',1000000),cash:840000,last_close:missed,positions:[
  {ticker,shares:300,entry_date:prior,entry_adjusted:500,cost_basis:150000,mark:530},
  {ticker:'2330',shares:100,entry_date:prior,entry_adjusted:100,cost_basis:10000,mark:100}
 ]};
 sql.prepare('UPDATE accounts SET state=?').run(JSON.stringify(state));
 function check(p){
  assert.equal(p.execution_session,execution);
  assert.deepEqual(p.valuationHolds,[{ticker,name:'騰雲',shares:300,price:531,asOf:day,
   reason:'suspended',resume:'2026-12-28',split:4}]);
  assert.equal(p.before.stock,300*531+100*105);
  assert.deepEqual(p.holds.map(h=>h.ticker),['2330']);
  assert.deepEqual(p.orders.map(o=>o.ticker),['9999']);
  assert.deepEqual(p.progress.map(o=>o.ticker),['9999']);
  assert.equal(p.progress[0].filled,0);
  const [buy]=p.orders;
  assert.equal(buy.side,'buy');
  assert.equal(p.projected.cash,state.cash-(buy.gross+buy.fee));
  assert.equal(p.projected.stock,p.before.stock+buy.gross);
 }
 const {read,connect}=widgetClient(f);
 const token=await connect(),widget=await read(token);
 assert.equal(widget.status,'reference');
 assert.deepEqual(widget.orders.map(o=>o.ticker),['9999']);
 assert.doesNotMatch(JSON.stringify(widget),/6870|2330|騰雲|台積電/);
 const preview=await call('plan');
 check(preview);
 assert.equal(preview.referenceOnly,true);
 assert.equal(preview.locked,false);
 assert.equal((await call('plan?report=1')).noPlan,true);
 assert.equal((await call('plan?report=1&prepare=1')).noPlan,true);
 assert.equal(count('plans'),0);
 assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(state));

 const settled={...state,last_close:session,revision:1,
  positions:state.positions.map(p=>({...p,mark:p.ticker===ticker?531:105}))};
 sql.prepare('UPDATE accounts SET state=?,revision=1').run(JSON.stringify(settled));
 const ready=await read(token);
 assert.equal(ready.status,'ready');
 assert.deepEqual(ready.orders.map(o=>o.ticker),['9999']);
 const summary=await call('plan?summary=1');
 check(summary);
 assert.equal(summary.locked,false);
 assert.equal(count('plans'),0);
 const locked=await call('plan');
 check(locked);
 assert.ok(!locked.referenceOnly);
 assert.equal(locked.locked,true);
 check(await call('plan?report=1'));
 assert.equal(count('plans'),1);
 assert.equal(count('ledger'),0);
 assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(settled));
});

test('00992A actual fills use the broker price and quantity, independent of the suggested opening size',async t=>{
 const f=setup(t),{call,sql,count}=f,{connect,read}=widgetClient(f),ticker='00992A';
 const at=hour=>t.mock.timers.setTime(Date.parse(day+'T'+hour+':00+08:00'));
 const account=initial('cash',3146115);
 sql.prepare('UPDATE accounts SET state=?').run(JSON.stringify(account));
 const sig=JSON.parse(sql.prepare('SELECT payload FROM signals').get().payload);
 sig.etf00992A={date:missed,close:12.35};
 sig.rebound={date:missed,state:'watch',rapid:true,first:true,wave:'a',drawdown:-.15,dayReturn:.035};
 sig.scores=[90];sig.stocks={};
 sql.prepare('UPDATE signals SET payload=?').run(JSON.stringify(sig));
 at('08:55');
 assert.equal((await call('plan?report=1&prepare=1')).noPlan,true);
 assert.equal(count('plans'),0);
 at('10:08');
 const {progress:[o]}=await call('plan?report=1&prepare=1');
 assert.deepEqual([o.ticker,o.shares,Math.floor(o.reason_detail.budget),o.limit_price,o.max_at_limit],[ticker,38100,471917,13.58,34700]);
 const token=await connect();
 assert.equal((await read(token)).orders[0].shares,34700);
 const quote={ex:'tse',c:ticker,d:day.replaceAll('-',''),o:'12.56',t:'10:00:00',v:'500',h:'12.60',l:'12.50'};
 globalThis.fetch.mock.mockImplementation(async url=>{
  if(url instanceof URL&&url.hostname==='mis.twse.com.tw')return Response.json({rtcode:'0000',msgArray:[quote]});
  if(url instanceof URL)return Response.json({});
  assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');
  return Response.json({iss:'https://access.line.me',aud:'local',sub:'user',exp:Date.now()/1000+600});
 });
 const opening=()=>call('opening?ticker='+ticker+'&session='+day);
 assert.deepEqual(await opening(),{price:12.56,session:day,source:'TWSE MIS',shares:37500});
 quote.d='20000101';
 assert.deepEqual(await opening(),{price:null,session:day,source:null});
 quote.d=day.replaceAll('-','');
 const fill={ticker,session:day,shares:38000,price:12.56,side:'buy',rebound_terms:{budget:1e8}};
 const req={requestId:'receipt',revision:0,fill};
 for(const bad of [{principal:1},{shares:0},{price:-1},{shares:1000000},{shares:50.5},{source:'manual_buy'},{session:missed}]){
  await call('fill',{...req,fill:{...fill,...bad}},bad.session?400:409);
 }
 assert.equal(count('ledger'),0);
 const saved=await call('fill',req);
 assert.equal((await call('fill',req)).revision,1);
 const [pos]=saved.state.positions;
 assert.deepEqual([pos.shares,pos.entry_price,pos.principal],[38000,12.56,0]);
 assert.equal(pos.rebound_terms.budget,o.reason_detail.budget);
 assert.ok(Math.abs(saved.state.cash-(account.cash-477280-477280*.001425*.28))<1e-7);
 const updated=(await call('plan?report=1')).progress[0];
 assert.deepEqual([updated.filled,updated.remaining,updated.max_at_limit,updated.budget_exhausted],[38000,100,0,true]);
 assert.equal((await read(token)).status,'done');
 assert.equal((await opening()).shares,0);
 assert.equal(count('ledger'),1);
 const edit={session:day,targetId:'receipt',requestId:'edit',revision:1,fill:{...fill,shares:20000,price:12.56}};
 await call('edit',{...edit,preview:true});
 assert.equal(count('ledger'),1);
 await call('edit',edit);
 assert.equal((await opening()).shares,17500);
 const split=await call('fill',{...req,revision:2,requestId:'split',fill:{...fill,shares:18000,price:12.575,fee:91}});
 assert.equal(split.state.positions[0].shares,38000);
 assert.ok(Math.abs(split.state.positions[0].cost_basis-(20000*12.56*(1+.001425*.28)+18000*12.575+91))<1e-7);
 assert.equal((await read(token)).status,'done');
 assert.equal(count('plans'),1);
 assert.equal(count('deliveries'),0);
});

test('Friday close to Monday: a holding-only widget is read-only for both models',async t=>{
 const f=setup(t),{sql,count}=f,{connect,read}=widgetClient(f);
 const friday='2026-12-18',monday='2026-12-21';
 t.mock.timers.setTime(Date.parse(friday+'T23:17:00+08:00'));
 const stocks={'2330':{name:'台積電',close:100,score:95,eligible:true,vc_eligible:true}};
 const signal={date:friday,schema:1,scores:[72.4],score_dates:[friday],cash_model:'F-H2.5',
  margin_model:'VC-P2',stocks,margin_stocks:stocks};
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(friday,monday,JSON.stringify(signal));
 const token=await connect();
 for(const mode of ['cash','margin']){
  const account={...initial(mode,1000000),last_close:friday,positions:[
   {ticker:'2330',shares:1000,mark:100,entry_date:prior,entry_adjusted:100,cost_basis:100000,principal:0,interest:0}]};
  sql.prepare('UPDATE accounts SET mode=?,state=?').run(mode,JSON.stringify(account));
  const view=await read(token);
  assert.deepEqual(view,{model:mode==='cash'?'F-H2.5':'VC-P2',session:monday,signal:friday,
   status:'empty',message:'原持股續抱',orders:[],updated:'23:17'});
  assert.equal(sql.prepare('SELECT state FROM accounts').get().state,JSON.stringify(account));
 }
 for(const table of ['plans','ledger','delivery_slots','deliveries','reference_deliveries'])assert.equal(count(table),0);
});

test('manual ETF reports use one canonical identifier through edits, valuation, sale and settlement',async t=>{
 const {call,sql,count}=setup(t);
 const ticker='00980A',fill={...buy(day,100),ticker:'００９８０ａ',price:15};
 const quote={session:day,close:16,previousClose:15,corporateAction:false,name:'測試 ETF'};
 sql.prepare("UPDATE close_evidence SET payload=json_set(payload,'$.quotes.\"00980A\"',json(?)) WHERE session=?")
   .run(JSON.stringify(quote),day);
 for(const bad of ['00992a','00980AA','12345A','0098A','980a',980, ['00980A']]){
  await call('fill',{revision:0,requestId:'bad',fill:{...fill,ticker:bad}},409);
 }
 assert.equal(count('ledger'),0);
 const first=await call('fill',{revision:0,requestId:'open',fill});
 assert.equal(first.state.positions[0].ticker,ticker);
 assert.equal(first.state.positions[0].rebound,undefined);
 const edit=await call('edit',{revision:first.revision,requestId:'edit',session:day,targetId:'open',
  fill:{...fill,ticker:'00980a',shares:200}});
 assert.equal(edit.state.positions[0].shares,200);
 const extra=await call('fill',{revision:edit.revision,requestId:'extra',fill:{...fill,ticker}});
 assert.deepEqual(extra.state.positions.map(p=>[p.ticker,p.shares]),[[ticker,300]]);
 const marked=await call('performance?closePreview=1&inventory=1');
 assert.equal(marked.inventory.positions[0].mark,16);
 assert.equal(marked.inventory.positions[0].name,quote.name);
 const sold=await call('fill',{revision:extra.revision,requestId:'dispose',fill:{
  ...fill,source:'manual_sell',side:'sell',price:16,ticker:' 00980a '}});
 assert.equal(sold.state.positions[0].shares,200);
 const rows=await call('ledger');
 assert.equal(rows.find(r=>r.id==='dispose').payload.tax,1.6);
 assert.ok(rows.every(r=>r.payload.ticker===ticker));
 const done=await call('reconcile',{revision:sold.revision,requestId:'settle',session:day,confirmed:true});
 assert.equal(done.settlement,'settled');
 assert.equal(done.state.positions[0].mark,16);
 assert.equal(count('plans'),0);
});

test('historical ETF correction requests matching uppercase quotes and preserves leading zeroes',async t=>{
 const {call,sql}=setup(t);
 const fill={...buy(missed,100),ticker:'00981a'};
 sql.prepare("UPDATE close_evidence SET payload=json_set(payload,'$.quotes.\"00981A\"',json(?)) WHERE session=?")
   .run(JSON.stringify({session:missed,close:103,previousClose:99,corporateAction:false}),missed);
 const saved=await call('history',{requestId:'past',revision:0,session:missed,fill,confirmed:true});
 assert.equal(saved.state.positions[0].ticker,'00981A');
 const settled=await call('history',{requestId:'close',revision:saved.revision,operation:'settle',session:missed,confirmed:true});
 const edit=await call('history',{requestId:'change',targetId:'past',revision:settled.revision,session:missed,
  fill:{...fill,ticker:'００９８１ａ',shares:110},confirmed:true});
 assert.deepEqual(edit.state.positions.map(p=>[p.ticker,p.mark,p.shares]),[['00981A',103,110]]);
});
