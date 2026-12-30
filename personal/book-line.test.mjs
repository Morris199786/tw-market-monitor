import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from './worker.mjs';
import {validateBook,summarize} from './book-model.mjs';

const config=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8'));
const day='2026-12-30',prev='2026-12-29',owner='U'+'c'.repeat(32);
const base='https://example.test/api/';
test('real worker route and cron: pinned consent, late TPEx closes after 18:00, owner-only download',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse(day+'T17:45:00+08:00')});
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
 const DB={
  prepare(query){
   const stmt=sql.prepare(query);
   function bind(...args){return {
    first:()=>stmt.get(...args)??null,all:()=>({results:stmt.all(...args)}),run:()=>({meta:stmt.run(...args)})
   }}
   return {bind,...bind()};
  },
  batch(statements){return statements.map(s=>s.run())}
 };
 const book=validateBook({asOf:prev,previousPnl:0,trend:[],history:[],
  groups:[{name:'private',cash:100,realized:0,positions:['2330','6750','6849'].map(ticker=>
   ({ticker,name:'測試',shares:1,cost:10,mark:10,category:'測試'}))}],
  reserves:{asOf:prev,rate:30,items:[]}});
 sql.prepare("INSERT INTO investment_books(id,owner,label,active,sheets,latest,closed) VALUES('A',?,'private',1,'[]',?,?)").run(owner,prev,prev);
 sql.prepare("INSERT INTO investment_days VALUES('A',?,?,?)").run(prev,JSON.stringify(book),JSON.stringify(summarize(book)));
 sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)').run(day,JSON.stringify({
  session:day,previousSession:prev,quotes:{'2330':{session:day,close:30}}}));
 const grants=[],pushes=[];
 const env={...config.vars,DB,LINE_CHANNEL_ACCESS_TOKEN:'strategy',BOOK_LINE:{
  async prepareExcel(alias,digest){grants.push({alias,digest});return true},
  async sendExcel(...args){pushes.push(args);return 'sent'}
 }};
 assert.deepEqual(config.services.find(x=>x.binding==='BOOK_LINE'),{binding:'BOOK_LINE',service:'ai-group-ledger',entrypoint:'BookLine'});
 let ready=false;
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  if(url==='https://www.tpex.org.tw/openapi/v1/tpex_esb_latest_statistics'){
   assert.equal(opts.redirect,'manual');
   return ready?Response.json(['6750','6849'].map((code,i)=>({
    Date:'1151230',Time:'151000',SecuritiesCompanyCode:code,CompanyName:'測試',LatestPrice:String(41+i),TransactionVolume:'100'
   }))):new Response(null,{status:503});
  }
  if(url==='https://api.line.me/oauth2/v2.1/verify')return Response.json({
   iss:'https://access.line.me',aud:config.vars.LINE_LOGIN_CHANNEL_ID,sub:opts.body.get('id_token'),exp:Date.now()/1000+60
  });
  throw Error('The personal Worker must not call LINE messaging APIs');
 });
 async function link(who=owner,body='{}'){
  return worker.fetch(new Request(base+'books/excel-link',{method:'POST',body,headers:{authorization:who?'Bearer '+who:''}}),env);
 }
 assert.equal((await link(null)).status,401);
 assert.equal((await link('U'+'d'.repeat(32))).status,403);
 assert.equal((await link(owner,'{"owner":"wrong"}')).status,400);
 assert.equal((await link()).status,403);
 const permitted='ab'.repeat(32),other='U'+'e'.repeat(32);
 sql.prepare("INSERT INTO investment_excel_permit(singleton,book,owner,recipient) VALUES(1,'A',?,?)").run(owner,permitted);
 sql.prepare("INSERT INTO investment_books(id,owner,label,active,sheets,latest,closed) VALUES('B',?,'private',1,'[]',?,?)").run(other,day,day);
 const status=async who=>(await worker.fetch(new Request(base+'books/status?excel=1',{headers:{authorization:'Bearer '+who}}),env)).json();
 assert.equal((await status(owner)).active,true);
 assert.deepEqual(await status(other),{active:false});
 assert.equal((await link(other)).status,403);
 sql.exec("UPDATE investment_books SET active=0 WHERE id='A'");
 assert.equal((await link()).status,403);
 sql.exec("UPDATE investment_books SET active=1 WHERE id='A'");
 const replacement='U'+'a'.repeat(32);
 sql.prepare("UPDATE investment_books SET owner=? WHERE id='A'").run(replacement);
 assert.equal((await link(replacement)).status,403);
 sql.prepare("UPDATE investment_books SET owner=? WHERE id='A'").run(owner);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM investment_excel_subscriptions').get().n,0);
 sql.prepare("INSERT INTO investment_excel_subscriptions(book,owner,recipient,enabled) VALUES('A',?,?,0)").run(owner,'cc'.repeat(32));
 assert.equal((await link()).status,403);
 assert.equal(sql.prepare('SELECT enabled FROM investment_excel_subscriptions').get().enabled,0);
 sql.exec('DELETE FROM investment_excel_subscriptions');
 assert.equal(grants.length,0);
 const first=await link();
 assert.equal(first.status,200);
 assert.match(first.headers.get('cache-control'),/no-store/);
 const {nonce}=await first.json();
 const alias=grants[0].alias;
 assert.equal(alias,permitted);
 assert.match(nonce,/^[0-9a-f]{64}$/);
 assert.notEqual(alias,nonce);
 assert.equal(grants[0].digest,createHash('sha256').update(nonce).digest('hex'));
 const second=await link();
 const retry=await second.json();
 assert.notEqual(retry.nonce,nonce);
 assert.equal(grants[1].alias,alias);
 assert.notEqual(grants[1].digest,grants[0].digest);
 assert.equal(sql.prepare('SELECT recipient FROM investment_excel_subscriptions').get().recipient,alias);
 async function run(){
  const jobs=[];
  await worker.scheduled({cron:config.triggers.crons.find(x=>x.startsWith('*/15 ')),scheduledTime:Date.now()},env,{waitUntil:p=>jobs.push(p)});
  await Promise.all(jobs);
  t.mock.timers.tick(900000);
 }
 await run(); // 17:45, regular market closes only
 assert.equal(pushes.length,0);
 await run(); // 18:00, still awaiting TPEx
 assert.equal(pushes.length,0);
 ready=true;
 await run(); // 18:15, late TPEx snapshot
 assert.equal(pushes.length,1);
 await run();
 assert.equal(pushes.length,1);
 assert.equal(pushes[0].length,3);
 assert.equal(pushes[0][0],alias);
 assert.equal(pushes[0][1],day);
 assert.match(pushes[0][2],/^[a-f0-9-]{36}$/);
 const urlForBook=base+'books?day='+pushes[0][1];
 const view=async who=>(await worker.fetch(new Request(urlForBook,{headers:{authorization:'Bearer '+who}}),env)).json();
 assert.equal((await view('U'+'d'.repeat(32))).active,false);
 assert.equal((await worker.fetch(new Request(urlForBook),env)).status,401);
 const result=await view(owner);
 assert.equal(result.day,day);
 assert.equal(result.pending,0);
 assert.deepEqual(result.book.groups[0].positions.map(p=>p.mark),[30,41,42]);
});
