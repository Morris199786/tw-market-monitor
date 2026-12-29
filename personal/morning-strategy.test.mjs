import {test} from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from './worker.mjs';
import {validateSignal} from './ingest.mjs';
import {initial} from './ledger.mjs';

const previous='2026-12-16',session='2026-12-17',execution='2026-12-18';
const scheduledTime=Date.parse(execution+'T08:30:00+08:00');
const cron='20,30 0,5 * * MON-FRI';
const fixture={
 schema:1,date:session,scores:[30],score_dates:[session],cash_model:'F-H2.5',margin_model:'VC-P2',
 stocks:{
  '2330':{name:'台積電',close:100,score:95,eligible:true,vc_eligible:true},
  '2454':{name:'聯發科',close:120,score:90,eligible:true,vc_eligible:true}
 }
};

// Use the production SQL, including the unbound queries in settlePending and
// pendingCorrections. A failed batch must not leave a delivery or half a close.
function database(sql){
 return {
  prepare(query){
   const stmt=sql.prepare(query);
   const bind=(...args)=>({
    first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),
    run:()=>({meta:stmt.run(...args)})
   });
   return {...bind(),bind};
  },
  batch(statements){
   sql.exec('BEGIN');
   try{
    const results=statements.map(s=>s.run());
    sql.exec('COMMIT');
    return results;
   }catch(err){sql.exec('ROLLBACK');throw err}
  }
 };
}

function seed(sql,signal){
 for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
 sql.exec('ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0; ALTER TABLE accounts ADD COLUMN push_both INTEGER DEFAULT 0');
 sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(session,execution,JSON.stringify(signal));
 const close=signal.stocks['2330'].close;
 const quote={session,close,previousClose:close,reference:close,corporateAction:false};
 sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)').run(session,JSON.stringify({
  session,previousSession:previous,quotes:{'2330':quote},taiex:21000,previousTaiex:20900
 }));
 const insert=sql.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state,enabled) VALUES(?,?,?,?,'manual',?,1)");
 const cases=[];
 for(const mode of ['cash','margin'])for(const paused of [false,true])for(const status of ['settled','unconfirmed','pending']){
  const id=[mode,paused?'paused':'ordinary',status].join('-');
  const state=initial(mode,10000000);
  state.last_close=status==='settled'?session:previous;
  if(status==='pending')state.pending_close={session,terms:[],confirmed:true};
  function hold(ticker,price){
   const shares=1000,principal=mode==='margin'?price*shares*.6:0;
   state.positions.push({ticker,shares,entry_adjusted:price,entry_date:previous,mark:price,
    cost_basis:price*shares,principal,interest:0,interest_through:state.last_close});
   state.cash-=price*shares-principal;
  }
  hold('2330',close);
  if(paused)hold('6870',531);
  insert.run(id,id,id,mode,JSON.stringify(state));
  cases.push({id,mode,paused,status});
 }
 return cases;
}

async function checkMorning(t,signal){
 t.mock.timers.enable({apis:['Date'],now:scheduledTime});
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 const cases=seed(sql,signal);
 const env={DB:database(sql),ENABLE_PUSH:'true',APP_URL:'https://example.test/',LINE_CHANNEL_ACCESS_TOKEN:'fixture'};
 const cards=new Map(),logs=[];
 t.mock.method(console,'log',(...args)=>logs.push(args));
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(url,'https://api.line.me/v2/bot/message/push');
  assert.equal(options.method,'POST');
  const {to,messages}=JSON.parse(options.body);
  assert.equal(messages.length,1);
  assert.ok(!cards.has(to),'duplicate morning card');
  cards.set(to,messages[0]);
  return new Response(null,{status:200});
 });
 async function run(){
  const tasks=[];
  logs.length=0;
  await worker.scheduled({cron,scheduledTime},env,{waitUntil:task=>tasks.push(task)});
  await Promise.all(tasks);
  assert.deepEqual(logs.map(row=>row[0]),['M7_PERSONAL_CLOSE','M7_PERSONAL_PUSH']);
  assert.equal(logs[1][1],'morning');
  return {close:JSON.parse(logs[0][1]),push:JSON.parse(logs[1][2])};
 }
 const first=await run();
 assert.deepEqual(first.close,{settled:4,waiting:0,blocked:0,changed:0,errors:0});
 assert.deepEqual(first.push,{status:'complete',sent:cases.length,skipped:0,errors:0});
 const retry=await run();
 assert.equal(retry.close.settled,0);
 assert.deepEqual(retry.push,{status:'complete',sent:0,skipped:cases.length,errors:0});
 assert.equal(cards.size,cases.length);
 for(const {id,mode,paused,status} of cases){
  const reference=status==='unconfirmed',pending=status==='pending';
  const card=cards.get(id);
  assert.equal(card?.type,'flex',id);
  const links=card.contents.footer.contents.filter(node=>node.action).map(node=>new URL(node.action.uri));
  assert.deepEqual(links.map(x=>x.searchParams.get('view')),['plan','fill']);
  for(const link of links){
   assert.equal(link.searchParams.get('session'),execution);
   assert.equal(link.searchParams.get('ref'),createHash('sha256').update('m7-entry:'+id+':'+execution).digest('hex').slice(0,24));
  }
  assert.ok(card.altText.includes(execution),id);
  assert.equal(card.altText.includes('參考試算'),reference,id);
  const body=JSON.stringify(card.contents);
  assert.ok(Buffer.byteLength(body)<30000,id);
  assert.ok(body.includes(mode==='cash'?'F-H2.5':'VC-P2'),id);
  assert.equal(body.includes('暫停交易'),paused,id);
  if(paused)assert.ok(body.includes('6870')&&body.includes(previous)&&body.includes('531'),id);
  const state=JSON.parse(sql.prepare('SELECT state FROM accounts WHERE id=?').get(id).state);
  assert.equal(state.last_close,reference?previous:session,id);
  assert.equal(state.pending_close,undefined,id);
  if(pending&&paused)assert.equal(state.positions.find(p=>p.ticker==='6870').valuationAsOf,previous,id);
  const rows=sql.prepare('SELECT kind FROM ledger WHERE account_id=?').all(id);
  assert.deepEqual(rows.map(r=>r.kind),pending?['reconcile']:[],id);
  const table=reference?'reference_deliveries':'delivery_slots';
  const slot=sql.prepare("SELECT status FROM "+table+" WHERE account_id=? AND execution_session=? AND slot='morning'").get(id,execution);
  assert.equal(slot?.status,'sent',id);
  const plans=sql.prepare('SELECT revision,payload FROM plans WHERE account_id=?').all(id);
  assert.equal(plans.length,reference?0:1,id);
  if(reference)continue;
  assert.equal(plans[0].revision,state.revision,id);
  const plan=JSON.parse(plans[0].payload);
  assert.equal(plan.valuationHolds?.length??0,paused?1:0,id);
  if(paused)assert.equal(plan.valuationHolds[0].ticker,'6870',id);
  assert.ok(![...plan.orders,...plan.holds].some(o=>o.ticker==='6870'),id);
  assert.ok([...plan.orders,...plan.holds].some(o=>o.ticker==='2330'),id);
 }
}

test('08:30 Worker settles confirmed closes before pushing both models, with and without 6870, once per account',
 t=>checkMorning(t,fixture));

// Optional offline replay. Only the public market snapshot is read from disk.
if(process.env.PERSONAL_REPLAY_SIGNAL)test('08:30 Worker replays the completed 2026-12-17 market export',async t=>{
 const signal=JSON.parse(readFileSync(process.env.PERSONAL_REPLAY_SIGNAL,'utf8'));
 validateSignal(signal,execution);
 await checkMorning(t,signal);
});

test('authorized recovery reuses only unaccepted morning keys, confirms 409 and distinguishes monthly quota',async t=>{
 t.mock.timers.enable({apis:['Date'],now:scheduledTime+15*60*1000});
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 seed(sql,fixture);
 const env={DB:database(sql),ENABLE_PUSH:'true',APP_URL:'https://example.test/',LINE_CHANNEL_ACCESS_TOKEN:'fixture'};
 const keys=new Map(),results=new Map();
 let recovery=false;
 t.mock.method(console,'warn',()=>{});
 t.mock.method(console,'log',()=>{});
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  if(url.endsWith('/quota'))return Response.json({type:'limited',value:500});
  if(url.endsWith('/consumption'))return Response.json({totalUsage:500});
  assert.equal(url,'https://api.line.me/v2/bot/message/push');
  const {to}=JSON.parse(opts.body),key=opts.headers['X-Line-Retry-Key'];
  if(!recovery){keys.set(to,key);return new Response(null,{status:to==='cash-paused-settled'?200:429})}
  results.set(to,key);
  if(to==='margin-ordinary-unconfirmed')return Response.json({message:'You have reached your monthly limit.'},{status:429});
  if(to==='margin-paused-settled')return new Response(null,{status:409,headers:{'x-line-accepted-request-id':'old'}});
  return Response.json({});
 });
 const work=[];
 await worker.scheduled({cron,scheduledTime},env,{waitUntil:p=>work.push(p)});
 await Promise.all(work);
 assert.equal(keys.size,12);
 recovery=true;
 sql.exec("CREATE TABLE morning_recovery(session TEXT PRIMARY KEY,token_hash TEXT NOT NULL,expires INTEGER NOT NULL);UPDATE accounts SET enabled=0 WHERE id='cash-ordinary-settled';");
 const token='a'.repeat(64);
 const {createHash}=await import('node:crypto');
 sql.prepare('INSERT INTO morning_recovery VALUES(?,?,?)').run(execution,createHash('sha256').update(token).digest('hex'),Math.floor(Date.now()/1000)+30);
 const retry=(key,beforeOpen=false)=>worker.fetch(new Request('https://example.test/internal/morning-recovery',{method:'POST',headers:{authorization:'Bearer '+key},body:JSON.stringify({session:execution,beforeOpen})}),env);
 assert.equal((await retry('b'.repeat(64))).status,403);
 const check=await (await retry(token,true)).json();
 assert.equal(check.status,'waiting');
 assert.equal(check.quota,'exhausted');
 assert.equal(results.size,0);
 sql.prepare('INSERT INTO morning_recovery VALUES(?,?,?)').run(execution,createHash('sha256').update(token).digest('hex'),Math.floor(Date.now()/1000)+30);
 const result=await (await retry(token)).json();
 assert.equal(result.sent,9);
 assert.equal(result.alreadyAccepted,1);
 assert.equal(result.monthlyLimit,1);
 assert.equal(result.quota,'exhausted');
 assert.equal(result.errors,1);
 assert.equal(results.size,10);
 assert.ok(!results.has('cash-paused-settled')&&!results.has('cash-ordinary-settled'));
 for(const [to,key] of results)assert.equal(keys.get(to),key);
 assert.equal((await retry(token)).status,403);
});
