import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {dispatchBookExcel} from './book-push.mjs';

const day='2026-12-30',prior='2026-12-29';
const start=18*60,time=(minute=start,date=day)=>Date.parse(date+'T00:00:00+08:00')+minute*60000;
const owner='U'+'a'.repeat(32),recipient='a0'.repeat(32),other='b1'.repeat(32);
const position={ticker:'7788',market:'esb',markDate:day,mark:42};
const json=JSON.stringify;

function fixture(t,minute=start){
 t.mock.timers.enable({apis:['Date'],now:time(minute)});
 const sql=new DatabaseSync(':memory:');
 for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
 t.after(()=>sql.close());
 const api={calls:[],reply:()=> 'sent'};
 const DB={prepare(q){
  if(q.startsWith('INSERT INTO investment_excel_deliveries'))api.beforeClaim?.();
  const stmt=sql.prepare(q);
  const bind=(...args)=>({first:()=>stmt.get(...args)??null,all:()=>({results:stmt.all(...args)}),
   run:()=>({meta:stmt.run(...args)})});
  return {bind,...bind()};
 }};
 const env={DB,ENABLE_PUSH:'true',ENABLE_BOOK_EXCEL:'true',BOOK_LINE:{async sendExcel(...args){
  api.calls.push(args);
  return api.reply();
 }}};
 const direct=t.mock.method(globalThis,'fetch',()=>{throw Error('No direct network access')});
 t.after(()=>assert.equal(direct.mock.callCount(),0));
 const state=p=>json({groups:[{name:'private',positions:[p]}]});
 function add(id='book',who=owner,to=recipient){
  sql.prepare("INSERT INTO investment_books(id,owner,label,active,revision,sheets,latest,closed) VALUES(?,?,'private',1,2,'[]',?,?)")
   .run(id,who,day,day);
  sql.prepare("INSERT INTO investment_days VALUES(?,?,?,'{}')").run(id,day,state(position));
  sql.prepare('INSERT INTO investment_excel_subscriptions(book,owner,recipient,enabled,changed_at) VALUES(?,?,?,1,?)').run(id,who,to,Date.now());
 }
 add();
 sql.prepare("INSERT INTO investment_excel_permit(singleton,book,owner,recipient) VALUES(1,'book',?,?)").run(owner,recipient);
 const close=(session=day,previousSession=prior)=>sql.prepare('INSERT OR REPLACE INTO close_evidence(session,payload) VALUES(?,?)')
  .run(day,json({session,previousSession}));
 close();
 const esb=(overrides={})=>sql.prepare('INSERT OR REPLACE INTO investment_esb_closes VALUES(?,?)')
  .run(day,json({'7788':{session:day,market:'esb',close:42,...overrides}}));
 esb();
 const change=(overrides={},waitingEsb=false)=>sql.prepare('UPDATE investment_days SET state=?,summary=?')
  .run(state({...position,...overrides}),json({waitingEsb}));
 const relink=alias=>sql.prepare('UPDATE investment_excel_subscriptions SET recipient=?,changed_at=?').run(alias,Date.now());
 const dispatch=(scheduled=Date.now())=>dispatchBookExcel(env,scheduled);
 const tick=()=>t.mock.timers.tick(15*60000);
 const deliveries=()=>sql.prepare('SELECT * FROM investment_excel_deliveries ORDER BY book').all();
 return {env,sql,add,dispatch,tick,api,change,close,esb,deliveries,relink};
}

test('requires both switches, a private binding, current Taipei trading day and send window',async t=>{
 const {env,dispatch,api}=fixture(t);
 for(const key of ['ENABLE_BOOK_EXCEL','ENABLE_PUSH','BOOK_LINE']){
  const value=env[key];delete env[key];
  assert.equal((await dispatch()).status,'disabled');env[key]=value;
 }
 for(const ts of [time(start-1),time(1426),time(start,prior),time(start,'2027-01-01'),time(start,'2027-01-02')]){
  assert.equal((await dispatch(ts)).status,'outside_window');
 }
 t.mock.timers.setTime(time(1425));
 assert.equal(api.calls.length,0);
 assert.equal((await dispatch()).sent,1);
 t.mock.timers.setTime(time(1426));
 assert.equal((await dispatch(time(1425))).status,'outside_window');
 for(const nonTradingDay of ['2027-01-01','2027-01-02','2027-01-03']){
  t.mock.timers.setTime(time(start,nonTradingDay));
  assert.equal((await dispatch()).status,'outside_window');
 }
});

test('no executions are required: 17:45 cannot send a ready close, first 18:00 tick sends once',async t=>{
 const {sql,dispatch,api,tick}=fixture(t,start-15);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM investment_events').get().n,0);
 assert.equal((await dispatch()).status,'outside_window');
 assert.equal(api.calls.length,0);
 tick();
 assert.equal(Date.now(),time(start));
 assert.equal((await dispatch()).sent,1);
 tick();await dispatch();
 assert.equal(api.calls.length,1);
});

test('reject invalid aliases, mismatched owners and disabled subscriptions',async t=>{
 const {sql,api,dispatch,deliveries,relink}=fixture(t);
 for(const invalid of [owner,'','0'.repeat(63),'a'.repeat(65),'A'.repeat(64),'g'.repeat(64)]){
  assert.throws(()=>relink(invalid),/CHECK constraint failed/);
 }
 relink(other);await dispatch();relink(recipient);
 sql.exec('UPDATE investment_excel_subscriptions SET enabled=0');await dispatch();
 sql.prepare('UPDATE investment_excel_subscriptions SET enabled=1, owner=?').run('U'+'f'.repeat(32));
 await dispatch();
 sql.prepare('UPDATE investment_excel_subscriptions SET owner=?').run(owner);
 sql.exec('UPDATE investment_books SET active=0');await dispatch();
 sql.exec('UPDATE investment_books SET active=1');sql.exec('DELETE FROM investment_excel_subscriptions');
 await dispatch();assert.equal(api.calls.length,0);assert.equal(deliveries().length,0);
});

test('verified same-day close and a clean mark for every holding required, including a late ESB trade',async t=>{
 const {sql,api,dispatch,deliveries,close,esb,change}=fixture(t);
 sql.exec('DELETE FROM close_evidence');await dispatch();
 close(prior);await dispatch();
 close(day,'2026-12-28');await dispatch();close();
 sql.prepare('UPDATE investment_books SET closed=?').run(prior);await dispatch();
 sql.prepare('UPDATE investment_books SET closed=?').run(day);
 sql.exec('DELETE FROM investment_esb_closes');await dispatch();
 esb({session:prior});await dispatch();
 esb({close:43});await dispatch();esb();
 for(const p of [{review:true},{estimated:true},{markDate:prior},{mark:0},{mark:null}]){
  change(p);await dispatch();
 }
 change({},true);await dispatch();
 assert.equal(api.calls.length,0);assert.equal(deliveries().length,0);
 change();assert.equal((await dispatch()).sent,1);
 assert.deepEqual(api.calls,[[recipient,day,deliveries()[0].retry_key]]);
 assert.equal(deliveries()[0].status,'sent');
});

test('manual ESB mark can close without the ESB feed; same-label subscribed books never qualify',async t=>{
 const {sql,dispatch,change,deliveries,add,api}=fixture(t);
 sql.exec('DELETE FROM investment_esb_closes');
 change({checkedThrough:day});
 add('other','U'+'c'.repeat(32),other);
 sql.prepare("UPDATE investment_days SET state=? WHERE book='other'").run(json({groups:[{positions:[{...position,market:'twse'}]}]}));
 assert.equal((await dispatch()).sent,1);
 assert.deepEqual(deliveries().map(r=>r.book),['book']);
 assert.equal(api.calls[0][0],recipient);
});

test('no permit or an active book transferred to a different owner blocks even a valid subscription',async t=>{
 const {sql,dispatch,api,deliveries}=fixture(t);
 const replacement='U'+'d'.repeat(32);
 for(const table of ['investment_books','investment_excel_subscriptions'])
  sql.prepare('UPDATE '+table+' SET owner=?').run(replacement);
 assert.equal((await dispatch()).status,'idle');
 for(const table of ['investment_books','investment_excel_subscriptions'])
  sql.prepare('UPDATE '+table+' SET owner=?').run(owner);
 sql.exec('DELETE FROM investment_excel_permit');
 assert.equal((await dispatch()).status,'idle');
 assert.equal(api.calls.length,0);
 assert.equal(deliveries().length,0);
});

test('overlapping ticks, edits and re-linking cannot repeat a successful daily delivery',async t=>{
 const {api,dispatch,tick,deliveries,sql,relink}=fixture(t);
 await Promise.all([dispatch(),dispatch()]);
 tick();sql.exec('UPDATE investment_books SET revision=revision+1');
 relink(other);
 await dispatch();
 assert.equal(api.calls.length,1);
 assert.match(api.calls[0][2],/^[0-9a-f-]{36}$/);
 assert.equal(deliveries()[0].status,'sent');
 assert.equal(deliveries()[0].retry_key,api.calls[0][2]);
});

test('atomic claim rechecks revision, consent timestamp, alias and opt-in after reading eligibility',async t=>{
 const {api,dispatch,deliveries,sql,relink}=fixture(t);
 for(const action of [
  ()=>sql.exec('UPDATE investment_books SET revision=revision+1'),
  ()=>sql.exec('UPDATE investment_excel_subscriptions SET changed_at=changed_at+1'),
  ()=>sql.exec('UPDATE investment_excel_subscriptions SET enabled=0'),
  ()=>relink(other),
  ()=>sql.exec('DELETE FROM investment_excel_permit')]){
  sql.exec('UPDATE investment_excel_subscriptions SET enabled=1');relink(recipient);
  api.beforeClaim=action;
  await dispatch();
 }
 assert.equal(api.calls.length,0);
 assert.equal(deliveries().length,0);
});

test('a pending pairing and exhausted quota both retry on the same alias and key',async t=>{
 const {api,dispatch,tick,deliveries}=fixture(t);
 for(const response of ['inactive','quota_deferred','sent']){
  api.reply=()=>response;
  await dispatch();await dispatch();
  assert.equal(deliveries()[0].status,response);
  tick();
 }
 await dispatch();
 assert.equal(api.calls.length,3);
 assert.equal(new Set(api.calls.map(x=>x[2])).size,1);
});

test('an unlinked alias cannot be redirected by editing the subscription alone',async t=>{
 const {api,dispatch,tick,deliveries,relink}=fixture(t);
 api.reply=()=> 'inactive';
 await dispatch();
 tick();relink(other);api.reply=()=> 'sent';
 await Promise.all([dispatch(),dispatch()]);
 assert.deepEqual(api.calls.map(x=>x[0]),[recipient]);
 relink(recipient);await dispatch();
 assert.equal(api.calls[0][2],api.calls[1][2]);
 assert.equal(deliveries()[0].recipient,recipient);
 assert.equal(deliveries()[0].status,'sent');
});

test('lost RPC response, malformed reply and uncertainty retry the same immutable key',async t=>{
 const {api,dispatch,tick,deliveries}=fixture(t);
 api.reply=()=>{throw Error('lost response')};
 await dispatch();assert.equal(deliveries()[0].status,'uncertain');
 for(const response of [null,'unknown','uncertain','quota_deferred']){
  tick();api.reply=()=>response;
  await dispatch();
  assert.equal(deliveries()[0].status,'uncertain');
 }
 tick();api.reply=()=> 'sent';
 assert.equal((await dispatch()).sent,1);
 tick();await dispatch();
 assert.equal(api.calls.length,6);
 assert.equal(new Set(api.calls.map(x=>x[2])).size,1);
});

test('expired leases retry the original key and a permanent error stops retries',async t=>{
 const {sql,api,dispatch,tick,deliveries}=fixture(t);
 const key=crypto.randomUUID();
 sql.prepare("INSERT INTO investment_excel_deliveries(book,day,owner,recipient,retry_key,status,attempted_at) VALUES('book',?,?,?,?,'claimed',?)")
  .run(day,owner,recipient,key,Date.now());
 await dispatch();assert.equal(api.calls.length,0);
 tick();api.reply=()=> 'failed';
 await dispatch();
 assert.equal(api.calls[0][2],key);assert.equal(deliveries()[0].status,'failed');
 tick();await dispatch();assert.equal(api.calls.length,1);
});

test('a previously uncertain delivery cannot be rerouted even after a subsequent inactive reply',async t=>{
 const {api,dispatch,tick,relink,deliveries}=fixture(t);
 api.reply=()=> 'uncertain';await dispatch();tick();
 api.reply=()=> 'inactive';await dispatch();tick();
 relink(other);api.reply=()=> 'sent';
 await dispatch();assert.equal(api.calls.length,2);
 assert.equal(deliveries()[0].status,'uncertain');
 assert.equal(deliveries()[0].recipient,recipient);
});
