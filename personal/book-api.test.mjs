import {createCipheriv,randomBytes,pbkdf2Sync} from 'node:crypto';
import {installBookTemplate} from './book-access.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handle} from './api.mjs';
import {refreshBooks} from './book-api.mjs';

const prior='2026-12-15',opening='2026-12-16',next='2026-12-17',today='2026-12-18';
const now=Date.parse(today+'T15:30:00+08:00');
const owner='recipient',password='temporary-test-pass';
const templateId=readFileSync(new URL('./book-access.mjs',import.meta.url),'utf8').match(/templateId='([a-f0-9]{64})'/)[1];
function seal(sql,data){
 const salt=randomBytes(16),iv=randomBytes(12);
 const cipher=createCipheriv('aes-256-gcm',pbkdf2Sync(password,salt,100000,32,'sha256'),iv);
 cipher.setAAD(Buffer.from('personal-book-v1'));
 const sealed=Buffer.concat([salt,iv,cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()]).toString('base64');
 sql.prepare('INSERT OR REPLACE INTO investment_templates(digest,sealed) VALUES(?,?)').run(templateId,sealed);
}
function sample(label='測試帳本'){
 const book=(asOf,priceA,priceB)=>({
  asOf,previousPnl:28,trend:[],history:[{period:'上半年',amounts:[12,8]}],
  groups:[
   {name:'第一組',cash:1000,realized:5,positions:[
    {ticker:'００９８０ａ',name:'基金甲',shares:10,cost:10,mark:priceA,category:'基金'}]},
   {name:'第二組',cash:2000,realized:-2,positions:[
    {ticker:'00947',name:'基金乙',shares:5,cost:20,mark:priceB,category:'基金'}]}
  ],
  reserves:{asOf,rate:31,items:[{name:'備用',twd:500,usd:4,deposit:20,interest:1}]}
 });
 return {label,data:{...book(opening,12,18),previousBook:book(prior,11,19),
  sourceSheets:['1','2','Me','chart'].map(name=>({name,cells:[['A1',label,'',''],['B2',12,'=6+6','']]}))}};
}
function fixture(t){
 t.mock.timers.enable({apis:['Date'],now});
 const sql=new DatabaseSync(':memory:');
 for(const name of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(name,import.meta.url),'utf8'));
 const DB={
  prepare(query){
   const stmt=sql.prepare(query);
   function bind(...args){
    return {first:()=>stmt.get(...args)??null,all:()=>({results:stmt.all(...args)}),
     run:()=>({meta:stmt.run(...args)})};
   }
   return {bind,...bind()};
  },
  batch(statements){
   sql.exec('BEGIN');
   try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results}
   catch(e){sql.exec('ROLLBACK');throw e}
  }
 };
 const count=table=>sql.prepare('SELECT count(*) AS n FROM '+table).get().n;
 const otherCalls=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  if(url!=='https://api.line.me/oauth2/v2.1/verify'){
   otherCalls.push(String(url));
   throw Error('Unexpected network call');
  }
  const sub=options.body.get('id_token');
  return Response.json({iss:'https://access.line.me',aud:'test',sub,exp:Date.now()/1000+600});
 });
 // Even with production switches enabled a book may not create any strategy
 // account, plan, simulated execution, subscription or LINE delivery.
 const env={DB,LINE_LOGIN_CHANNEL_ID:'test',ENABLE_PUSH:'true',ENABLE_INTRADAY_PUSH:'true',LINE_CHANNEL_ACCESS_TOKEN:'fixture'};
 t.after(()=>{
  assert.deepEqual(otherCalls,[]);
  for(const table of ['accounts','plans','ledger','signals','deliveries','rank_preferences','intraday_preferences',
   'reference_deliveries','intraday_deliveries','rank_deliveries','delivery_slots'])assert.equal(count(table),0,table);
 });
 t.after(()=>sql.close());
 async function call(who=owner,path='',body,expected=200){
  const req=new Request('https://example.test/api/books'+path,{
   method:body===undefined?'GET':'POST',headers:who?{authorization:'Bearer '+who}:{},body:JSON.stringify(body)
  });
  const res=await handle(req,env);
  const value=await res.json();
  assert.match(res.headers.get('cache-control'),/no-store/);
  assert.equal(res.status,expected,path+' '+JSON.stringify(value));
  return value;
 }
 async function start(who=owner,label){
  const request=sample(label);
  seal(sql,request.data);
  await call(who,'/create',{label:request.label,password});
  return call(who);
 }
 function close(session,previousSession,prices){
  const quotes=Object.fromEntries(Object.entries(prices).map(([ticker,close])=>
   [ticker,{session,corporateAction:false,...(typeof close==='number'?{close}:close)}]));
  sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)')
   .run(session,JSON.stringify({session,previousSession,quotes}));
 }
 return {call,DB,sql,count,start,close};
}

test('only password creation after LINE auth may read template data; status is private',async t=>{
 const {call,count,sql,DB}=fixture(t);
 const label='測試帳本';
 await call('','',undefined,401);
 await call('','/create',{label,password},401);
 assert.equal(count('investment_books'),0);
 await call(owner,'/create',{label,password},503);
 const r=await installBookTemplate(new Request('https://example.test/internal/book-template',{method:'POST',body:'tampered'}),DB);
 assert.equal(r.status,403);
 assert.equal(count('investment_templates'),0);
 const request=sample();
 seal(sql,request.data);
 for(const path of ['/stage','/pair','/activate','/discard'])await call(owner,path,request,404);
 await call(owner,'/create',{label},400);
 await call(owner,'/create',{label,password:'incorrect'},403);
 assert.equal(count('investment_books'),0);
 assert.deepEqual(await call(owner,'/status'),{active:false});
 await call(owner,'/source',undefined,404);
 await call(owner,'/create',{label,password,owner:'other',data:{invalid:true}});
 await call(owner,'/create',{label,password},409);
 assert.equal(count('investment_books'),1);
 assert.equal(count('investment_days'),2);
 assert.deepEqual(await call(owner,'/status'),{active:true,label});
 const current=await call();
 assert.equal(current.day,opening);
 assert.equal(current.revision,1);
 assert.equal(current.summary.cumulative,33);
 assert.equal(current.summary.assets,3210);
 assert.equal(current.daily,5);
 assert.equal(current.book.groups[0].positions[0].ticker,'00980A');
 assert.equal((await call(owner,'?day='+prior)).summary.cumulative,28);
 assert.deepEqual((await call(owner,'/source')).sheets,request.data.sourceSheets);
 await call(owner,'?day=2026-12-14',undefined,404);
 await call('other','/source?owner='+owner,undefined,404);
 await call('other','/events?owner='+owner,undefined,404);
 assert.deepEqual(await call('other','?owner='+owner),{active:false});
 assert.deepEqual(await call('other','/status'),{active:false});
});

test('malformed templates never leave partial positions or active accounts',async t=>{
 const {call,count,sql}=fixture(t);
 for(const edit of [
  data=>data.previousPnl++,
  data=>data.sourceSheets.pop(),
  data=>data.sourceSheets[1].cells.push(['A1','duplicate','','']),
  data=>data.groups[0].positions[0].markDate=next,
  data=>data.groups[0].positions[0].ticker='00980AA'
 ]){
  const request=sample();
  edit(request.data);seal(sql,request.data);
  await call(owner,'/create',{label:request.label,password},400);
 }
 assert.equal(count('investment_books'),0);
 assert.equal(count('investment_days'),0);
});

test('enrolment attempts are limited per verified owner, then recover after expiry',async t=>{
 const {call,count,sql}=fixture(t);
 const {data,label}=sample();
 seal(sql,data);
 for(let i=0;i<5;i++)await call(owner,'/create',{label,password:'bad'},403);
 await call(owner,'/create',{label,password},429);
 assert.equal(count('investment_books'),0);
 await call('other','/create',{label,password});
 t.mock.timers.setTime(now+901000);
 await call(owner,'/create',{label,password});
 assert.equal(count('investment_books'),2);
});

const transaction=(revision,entry={})=>({revision,requestId:crypto.randomUUID(),
 entry:{date:today,group:0,index:0,ticker:'00980a',shares:10,price:14,type:'buy',...entry}});

test('preview is read only, fills use group balances, repeated submissions are idempotent and stale writes fail',async t=>{
 const {call,count,start}=fixture(t);
 const initial=await start();
 const purchase=transaction(initial.revision);
 const preview=await call(owner,'/preview',purchase);
 assert.equal(preview.before.groups[0].cash,1000);
 assert.equal(preview.after.groups[0].cash,860);
 assert.equal(preview.after.groups[0].positions[0].cost,12);
 assert.equal(preview.meta.ticker,'00980A');
 assert.equal(count('investment_events'),0);
 assert.deepEqual(await call(),initial);
 assert.deepEqual(await call(owner,'/entry',purchase),{saved:true});
 assert.deepEqual(await call(owner,'/entry',purchase),{saved:true});
 await call(owner,'/entry',{...purchase,entry:{...purchase.entry,shares:2}},409);
 await call(owner,'/entry',transaction(initial.revision),409);
 await call(owner,'/preview',transaction(initial.revision),409);
 assert.equal(count('investment_events'),1);
 const after=await call();
 assert.equal(after.revision,initial.revision+1);
 assert.equal(after.day,today);
 assert.equal(after.book.groups[0].positions[0].shares,20);
 assert.deepEqual(after.book.groups[1],initial.book.groups[1]);
 assert.deepEqual((await call(owner,'?day='+opening)).book,initial.book);
 const sale=transaction(after.revision,{type:'sell',shares:4,price:16,fee:1,tax:1,ticker:'００９８０ａ'});
 await call(owner,'/entry',sale);
 const sold=await call();
 assert.equal(sold.book.groups[0].cash,922);
 assert.equal(sold.book.groups[0].realized,19);
 assert.equal(sold.book.groups[0].positions[0].shares,16);
 const {events}=await call(owner,'/events');
 assert.deepEqual(events.map(r=>[r.day,r.entry.type,r.meta.ticker]),[[today,'sell','00980A'],[today,'buy','00980A']]);
 assert.equal((await call(owner,'/events?before='+events[0].revision)).events.length,1);
 await call(owner,'/events?before=invalid',undefined,400);
});

test('invalid changes, out-of-order dates and malformed requests do not change any journal or report',async t=>{
 const {call,count,start}=fixture(t);
 const full=await start();
 for(const invalid of [
  {type:'sell',shares:11},{type:'buy',shares:1000},{type:'sell',ticker:'00947'},
  {ticker:'00981A',index:undefined,shares:0},{date:'2026-12-13'},{date:'2026-12-21'},{date:prior},
  {group:50},{type:'order'},{type:'sell',shares:1.1},{price:0}
 ]){
  await call(owner,'/entry',transaction(full.revision,invalid),400);
 }
 await call(owner,'/entry',{...transaction(1),requestId:'invalid'},400);
 await call(owner,'/entry',{...transaction(1),padding:'x'.repeat(32001)},413);
 assert.deepEqual(await call(),full);
 assert.equal(count('investment_events'),0);
 await call(owner,'/entry',transaction(full.revision));
 const current=await call();
 await call(owner,'/entry',transaction(current.revision,{date:next}),400);
 assert.deepEqual(await call(),current);
 assert.equal(count('investment_events'),1);
});

test('two active owners share no archive, holdings, event stream or request ID namespace',async t=>{
 const {call,start}=fixture(t);
 const first=await start(owner,'甲'),other=await start('second','乙');
 const purchase={...transaction(first.revision),owner:'second'};
 await call(owner,'/entry?owner=second',purchase);
 assert.deepEqual(await call('second','?owner='+owner),other);
 assert.equal((await call('second','/events')).events.length,0);
 assert.equal((await call('second','/source?owner='+owner)).sheets[0].cells[0][1],'乙');
 assert.equal((await call(owner,'/source?owner=second')).sheets[0].cells[0][1],'甲');
 await call('second','/entry',{...purchase,entry:{...purchase.entry,type:'sell',shares:2}});
 assert.equal((await call('second')).book.groups[0].positions[0].shares,8);
 assert.equal((await call()).book.groups[0].positions[0].shares,20);
 assert.equal((await call()).label,'甲');
});

test('scheduled closes save each exchange day once, flag missing marks and do not require trades',async t=>{
 const {call,count,start,DB,close}=fixture(t);
 const original=await start();
 close(next,opening,{'00980A':13,'00947':18});
 close(today,next,{'00980A':15,'00947':{session:next,close:999}});
 await refreshBooks(DB,{session:today,minute:800});
 await refreshBooks(DB,{session:'2026-12-19',minute:920});
 assert.equal(count('investment_days'),2);
 await refreshBooks(DB,{session:today,minute:920});
 assert.equal(count('investment_days'),4);
 const latest=await call();
 assert.equal(latest.revision,original.revision+1);
 assert.deepEqual(latest.dates.map(r=>r.day),[prior,opening,next,today]);
 assert.equal(latest.day,today);
 assert.equal(latest.closed,today);
 assert.equal(latest.summary.cumulative,63);
 assert.equal(latest.daily,20);
 assert.equal(latest.pending,1);
 assert.equal(latest.book.groups[1].positions[0].mark,18);
 assert.equal(latest.book.groups[1].positions[0].markDate,next);
 assert.equal((await call(owner,'?day='+next)).summary.cumulative,43);
 await refreshBooks(DB,{session:today,minute:940});
 assert.deepEqual(await call(),latest);
 await call(owner,'/entry',transaction(original.revision),409);
 assert.equal(count('investment_events'),0);
});

test('backfill recalculates later price-only days and retains immutable source data',async t=>{
 const {call,count,start,DB,close}=fixture(t);
 await start();
 close(next,opening,{'00980A':13,'00947':18,'00981A':21});
 close(today,next,{'00980A':15,'00947':18,'00981A':23});
 await refreshBooks(DB,{session:today,minute:900});
 const old=await call();
 await call(owner,'/entry',transaction(old.revision,{date:next,ticker:'00981a',index:undefined,shares:3,price:20}));
 const current=await call();
 const past=await call(owner,'?day='+next);
 assert.equal(past.summary.cumulative,46);
 assert.equal(past.book.groups[0].positions[1].mark,21);
 assert.equal(current.day,today);
 assert.equal(current.summary.cumulative,72);
 assert.equal(current.daily,26);
 assert.equal(current.book.groups[0].positions[1].mark,23);
 assert.equal(count('investment_days'),4);
 assert.equal(count('investment_events'),1);
 assert.deepEqual((await call(owner,'/source')).sheets,sample().data.sourceSheets);
});

test('a failed database batch cannot save an event without its account revision and daily report',async t=>{
 const {call,count,start,sql}=fixture(t);
 const initial=await start();
 sql.exec("CREATE TRIGGER fail_save BEFORE UPDATE ON investment_books BEGIN SELECT RAISE(ABORT,'fixture'); END");
 await call(owner,'/entry',transaction(initial.revision),400);
 assert.deepEqual(await call(),initial);
 assert.equal(count('investment_events'),0);
 assert.equal(count('investment_days'),2);
});

test('delayed writes and late background refresh cannot replace a newer account revision',async t=>{
 const {call,start,close,DB,count,sql}=fixture(t);
 const initial=await start();
 function advanceBeforeBatch(){
  const execute=DB.batch;
  DB.batch=statements=>{
   DB.batch=execute;
   sql.prepare('UPDATE investment_books SET revision=revision+1 WHERE owner=?').run(owner);
   return execute(statements);
  };
 }
 advanceBeforeBatch();
 await call(owner,'/entry',transaction(initial.revision),409);
 assert.equal(count('investment_events'),0);
 assert.equal(count('investment_days'),2);
 close(next,opening,{'00980A':13,'00947':18});
 advanceBeforeBatch();
 await refreshBooks(DB,{session:today,minute:920});
 assert.equal(count('investment_days'),2);
 assert.equal(sql.prepare('SELECT latest FROM investment_books').get().latest,opening);
 await refreshBooks(DB,{session:today,minute:920});
 assert.equal(count('investment_days'),3);
 assert.equal((await call()).summary.cumulative,43);
});

test('mismatched exchange dates cannot supply a book close, and unresolved corporate actions stay visible',async t=>{
 const {call,start,close,DB,count,sql}=fixture(t);
 const initial=await start();
 close(next,opening,{'00980A':1000,'00947':1200});
 sql.prepare("UPDATE close_evidence SET payload=json_set(payload,'$.session',?)").run(opening);
 await refreshBooks(DB,{session:today,minute:900});
 assert.deepEqual(await call(),initial);
 assert.equal(count('investment_days'),2);
 sql.exec('DELETE FROM close_evidence');
 close(next,opening,{'00980A':{close:11,corporateAction:true},'00947':19});
 close(today,next,{'00980A':14,'00947':18});
 await refreshBooks(DB,{session:today,minute:900});
 const current=await call();
 assert.equal(current.book.groups[0].positions[0].review,true);
 assert.equal(current.pending,1);
 assert.equal(current.summary.cumulative,53);
});

test('cash flows, internal transfers, dividends, correction and other assets are independent of trades',async t=>{
 const {call,start}=fixture(t);
 let current=await start();
 async function post(entry){
  const body={entry:{date:today,...entry},revision:current.revision,requestId:crypto.randomUUID()};
  const preview=await call(owner,'/preview',body);
  await call(owner,'/entry',body);
  current=await call();
  assert.deepEqual(current.book,preview.after);
 }
 await post({type:'cash',group:0,amount:100});
 assert.equal(current.summary.assets,3310);
 assert.equal(current.summary.cumulative,33);
 await post({type:'transfer',group:0,to:1,amount:50});
 assert.deepEqual(current.book.groups.map(g=>g.cash),[1050,2050]);
 assert.equal(current.summary.assets,3310);
 await post({type:'dividend',group:1,amount:30});
 assert.equal(current.summary.cumulative,63);
 await post({type:'adjust',group:1,index:0,ticker:'00947',shares:3,price:20,mark:18});
 assert.equal(current.summary.cumulative,67);
 assert.equal(current.summary.assets,3304);
 await post({type:'reserves',reserves:{...current.book.reserves,asOf:today,rate:33}});
 assert.equal(current.book.reserves.rate,33);
 assert.equal(current.summary.assets,3304);
 assert.equal(current.summary.cumulative,67);
});

test('a same-day purchase cannot reprice a manual correction in any group',async t=>{
 const {call,start,close}=fixture(t);
 await start();
 close(today,next,{'00980A':10,'00947':23});
 const before=await call();
 await call(owner,'/entry',transaction(before.revision,{type:'adjust',price:10,mark:16}));
 const edited=await call();
 const trade=transaction(edited.revision,{index:undefined,ticker:'00947',shares:1,price:22});
 await call(owner,'/entry',trade);
 const current=await call();
 assert.equal(current.book.groups[0].positions[0].mark,16);
 assert.equal(current.book.groups[0].positions[1].mark,23);
 assert.deepEqual(current.book.groups[1],edited.book.groups[1]);
 assert.equal((await call(owner,'/events')).events[1].meta.category,'基金');
});

async function emergingBook(t){
 const f=fixture(t),request=sample();
 for(const book of [request.data,request.data.previousBook]){
  const p=book.groups[0].positions[0];
  Object.assign(p,{ticker:'7788',name:'自訂名稱',market:'esb'});
 }
 seal(f.sql,request.data);
 await f.call(owner,'/create',{label:request.label,password});
 const esb=(day,quotes)=>f.sql.prepare('INSERT INTO investment_esb_closes(session,quotes) VALUES(?,?)')
  .run(day,JSON.stringify(Object.fromEntries(Object.entries(quotes).map(([code,q])=>
   [code,{session:day,market:'esb',name:'公司甲',...q}]))));
 return {...f,esb,refresh:()=>refreshBooks(f.DB,{session:today,minute:930})};
}

test('ESB arriving first waits for the dated regular statement; a later listing takes precedence',async t=>{
 const {call,close,esb,refresh,count}=await emergingBook(t);
 esb(next,{'7788':{close:15}});
 await refresh();
 assert.equal((await call()).day,opening);
 close(next,opening,{'00947':19});
 await refresh();
 const first=await call(),p=first.book.groups[0].positions[0];
 assert.equal(first.daily,35);
 assert.equal(first.pending,0);
 assert.equal(p.markDate,next);
 assert.equal(p.name,'自訂名稱');
 assert.equal(p.officialName,'公司甲');
 assert.equal(p.market,'esb');
 esb(today,{'7788':{close:99}});
 close(today,next,{'7788':16,'00947':19});
 await refresh();
 const listed=await call();
 assert.equal(listed.daily,10);
 assert.equal(listed.book.groups[0].positions[0].mark,16);
 assert.notEqual(listed.book.groups[0].positions[0].market,'esb');
 assert.equal(count('investment_days'),4);
 assert.equal(count('investment_events'),0);
});

test('late ESB completes the existing provisional statement exactly once, preserving regular quotes',async t=>{
 const {call,close,esb,refresh,count,sql}=await emergingBook(t);
 close(next,opening,{'00947':19});
 await refresh();
 const interim=await call();
 assert.equal(interim.pending,1);
 assert.equal(interim.daily,5);
 esb(next,{'7788':{close:15},'00947':{close:999}});
 await refresh();
 // Check the background refresh independently of the on-read sync.
 assert.equal(sql.prepare('SELECT revision FROM investment_books').get().revision,interim.revision+1);
 const final=await call();
 assert.equal(final.daily,35);
 assert.equal(final.change,35);
 assert.equal(final.pending,0);
 assert.equal(final.book.groups[1].positions[0].mark,19);
 await refresh();
 assert.deepEqual(await call(),final);
 assert.equal(count('investment_days'),3);
 assert.equal(count('investment_events'),0);
});

test('ESB stale and untraded rows leave the previous dated mark pending',async t=>{
 const {call,close,esb,refresh}=await emergingBook(t);
 close(next,opening,{'00947':18});
 esb(next,{'7788':{close:98,session:opening}});
 await refresh();
 const first=await call();
 close(today,next,{'00947':18});
 await refresh();
 esb(today,{'7788':{close:null,volume:0}});
 await refresh();
 for(const d of [first,await call()]){
  assert.equal(d.pending,1);
  assert.equal(d.book.groups[0].positions[0].markDate,opening);
  assert.equal(d.book.groups[0].positions[0].mark,12);
  assert.equal(d.daily,0);
 }
});

test('late ESB only fills missing marks and never overwrites a manual close correction',async t=>{
 const {call,close,esb,refresh,count}=await emergingBook(t);
 close(next,opening,{});
 const before=await call();
 await call(owner,'/entry',transaction(before.revision,{type:'adjust',ticker:'7788',date:next,price:10,mark:17}));
 const edited=await call();
 assert.equal(edited.pending,1);
 esb(next,{'7788':{close:98},'00947':{close:21,market:'other'}});
 await refresh();
 const updated=await call();
 assert.equal(updated.revision,edited.revision+1);
 assert.deepEqual(updated.book,edited.book);
 assert.equal(updated.daily,50);
 assert.equal(count('investment_events'),1);
});
