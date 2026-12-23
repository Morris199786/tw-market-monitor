import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {dispatchRank} from './rank-push.mjs';
import {dispatchDualStop} from './dual-stop-alert.mjs';
import worker from './worker.mjs';

const day='2026-12-24',previous='2026-12-23';
const stamp=Date.parse(day+'T13:20:00+08:00');
function setup(t) {
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 for(const f of ['schema.sql','intraday-schema.sql'])db.exec(readFileSync(new URL(f,import.meta.url),'utf8'));
 db.exec(`ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0;
 INSERT INTO accounts(id,owner,label,mode,tracking,state,archived) VALUES
 ('a','alice','現金01','cash','manual','{"positions":[]}',0),
 ('b','bob','融資01','margin','manual','{"positions":[]}',0),
 ('off','clara','disabled','cash','manual','{}',0),
 ('archived','dan','archived','cash','manual','{}',1),
 ('paper','eric','paper','cash','paper','{}',0);
 INSERT INTO rank_preferences VALUES('a',1),('b',1),('off',0),('archived',1),('paper',1);`);
 const DB={prepare(sql){
   let params=[];
   const statement=db.prepare(sql);
   return {bind(...values){params=values;return this},first:()=>statement.get(...params),
     all:()=>({results:statement.all(...params)}),run:()=>({meta:statement.run(...params)})};
 }};
 const env={DB,ENABLE_INTRADAY_PUSH:'true',LINE_CHANNEL_ACCESS_TOKEN:'mock',APP_URL:'https://example.test'};
 const base={schema:1,date:day,previous,index:Array(20).fill(100),stocks:{}};
 const stocks=new Map();
 for(let n=0;n<7;n++){
   const ticker=String(2300+n);
   base.stocks[ticker]={name:'範例股'+n,cash:n!==6,margin:true,top10:n>0?2:0,
     prices:Array(20).fill(100),volumes:Array(19).fill(100),highs:[100,100],lows:[98,98]};
   stocks.set(ticker,{price:110+n,volume:1000,high:117,low:107,time:stamp});
 }
 db.prepare('INSERT INTO rank_base VALUES(1,?,?)').run(day,JSON.stringify(base));
 const messages=[],calls=[];
 const opts={scheduledTime:stamp,clock:()=>stamp+5000,quoteLoader:async b=>{
   calls.push(b.date);
   return {index:100,stocks,asOf:stamp};
 },request:async (url,init)=>{
   assert.equal(url,'https://api.line.me/v2/bot/message/push');
   assert.ok(init.headers['X-Line-Retry-Key']);
   const body=JSON.parse(init.body);
   messages.push([body.to,body.messages[0].text]);
   return {ok:true};
 }};
 return {db,env,opts,messages,calls,stocks};
}

test('13:20 dispatch is opt-in per account, quotes once, names next trading day after holiday and stays independent of orders',async t=>{
 const {db,env,opts,messages,calls}=setup(t);
 const counts=await dispatchRank(env,opts);
 assert.equal(counts.checked,2);
 assert.equal(counts.sent,2);
 assert.equal((await dispatchRank(env,opts)).sent,0);
 assert.deepEqual(calls,[day]);
 const byOwner=Object.fromEntries(messages);
 assert.match(byOwner.alice,/13:20.*12\/28.*前五名/);
 assert.match(byOwner.alice,/現金版\n1\. 2305 範例股5｜115 元/);
 assert.doesNotMatch(byOwner.alice,/2306|融資版/);
 assert.match(byOwner.bob,/融資版\n1\. 2306 範例股6｜116 元/);
 assert.equal(byOwner.bob.match(/^\d\./gm).length,5);
 for(const table of ['plans','ledger','signals','intraday_deliveries']){
   assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
 }
 assert.equal(db.prepare('SELECT SUM(revision) n FROM accounts').get().n,0);
});

test('late, holiday, unconfigured, and all opted out never request or send quotes',async t=>{
 const {db,env,opts,messages,calls}=setup(t);
 for(const when of [stamp-60_000,stamp+120_000,stamp+86400_000]){
   assert.ok((await dispatchRank(env,{...opts,scheduledTime:when,clock:()=>when})).inactive);
 }
 assert.ok((await dispatchRank({...env,ENABLE_INTRADAY_PUSH:'false'},opts)).inactive);
 db.exec('UPDATE rank_preferences SET enabled=0');
 assert.equal((await dispatchRank(env,opts)).checked,0);
 assert.deepEqual([messages,calls],[[],[]]);
});

test('wrong history yields a data notice only, partial coverage fails only that model',async t=>{
 const {db,env,opts,messages,calls,stocks}=setup(t);
 db.exec("UPDATE rank_base SET session='2026-12-23'");
 assert.equal((await dispatchRank(env,opts)).unavailable,2);
 assert.equal(calls.length,0);
 assert.ok(messages.every(([,text])=>text.includes('資料不足')&&!text.includes('範例股')));
 db.exec("DELETE FROM rank_deliveries; UPDATE rank_base SET session='2026-12-24'");
 messages.length=0;
 stocks.delete('2306');
 assert.equal((await dispatchRank(env,opts)).unavailable,1);
 assert.match(Object.fromEntries(messages).alice,/2305/);
 assert.match(Object.fromEntries(messages).bob,/資料不足/);
});

test('recheck preference at delivery, no duplicate on uncertain response or overlapping runs',async t=>{
 const {db,env,opts}=setup(t);
 let calls=0;
 const options={...opts,quoteLoader:async b=>{
  db.exec("UPDATE rank_preferences SET enabled=0 WHERE account_id='a'");
  return opts.quoteLoader(b);
 },request:async()=>{calls++;throw Error('timeout')}};
 await Promise.all([dispatchRank(env,options),dispatchRank(env,options)]);
 assert.equal(calls,1);
 assert.equal(db.prepare('SELECT status FROM rank_deliveries WHERE account_id=?').get('b').status,'uncertain');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM rank_deliveries').get().n,1);
});

test('same-day high-risk stop and candidate preview remain independent even if preview quotes fail',async t=>{
 const {db,env,opts,messages}=setup(t);
 db.exec("INSERT INTO intraday_preferences VALUES('a',1);UPDATE rank_preferences SET enabled=0 WHERE account_id='b'");
 const pos={ticker:'2330',shares:100,entry_date:previous,entry_adjusted:100,mark:90};
 db.prepare("UPDATE accounts SET state=? WHERE id='a'").run(JSON.stringify({last_close:previous,positions:[pos]}));
 const stop={ticker:'2330',price:82.8,reference:90,name:'台積電',time:stamp};
 const [alert,preview]=await Promise.all([
   dispatchDualStop(env,{...opts,quoteLoader:async()=>new Map([['2330',stop]])}),
   dispatchRank(env,{...opts,quoteLoader:async()=>{throw Error('no index')}})
 ]);
 assert.equal(alert.sent,1);assert.equal(preview.unavailable,1);
 assert.ok(messages.some(([,text])=>text.includes('高風險停損預警')&&text.includes('15%及今日跌達8%')));
 assert.ok(messages.some(([,text])=>text.includes('資料不足')));
 const tasks=[];
 await worker.scheduled({cron:'20,30 0,5 * * MON-FRI',scheduledTime:stamp},{ENABLE_INTRADAY_PUSH:'false'},{waitUntil:task=>tasks.push(task)});
 assert.equal(tasks.length,2);
 await Promise.all(tasks);
});

test('one scheduled market read serves both archives and both opted-in rankings, never stop alerts',async t=>{
 const {db,env}=setup(t);
 const requests=[],messages=[];
 const now=stamp+5000;
 t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'fetch',async(url,init)=>{
   if(new URL(url).hostname==='mis.twse.com.tw'){
     requests.push(url);
     const common={d:'20261224',ex:'tse',t:'13:20:02'};
     const rows=[{...common,c:'t00',z:100}];
     for(let i=0;i<7;i++)rows.push({...common,c:String(2300+i),z:110+i,h:117,l:107,v:1});
     return Response.json({msgArray:rows});
   }
   assert.equal(url,'https://api.line.me/v2/bot/message/push');
   messages.push(JSON.parse(init.body).messages[0].text);
   return new Response(null,{status:200});
 });
 const tasks=[];
 await worker.scheduled({cron:'19,20,30 0,5 * * MON-FRI',scheduledTime:stamp},env,{waitUntil:p=>tasks.push(p)});
 await Promise.all(tasks);
 assert.equal(requests.length,1);
 assert.equal(messages.length,2);
 for(const text of messages)assert.match(text,/盤中價量/);
 assert.equal(db.prepare("SELECT count(*) n FROM rank_1320_files WHERE json_extract(payload,'$.status')='ok'").get().n,2);
 assert.equal(db.prepare('SELECT count(*) n FROM intraday_deliveries').get().n,0);
});

test('a valid published pool survives a second market outage and is the ranking sent once',async t=>{
 const {db,env,opts,messages}=setup(t);
 const file={as_of_date:day,updated_at:day+'T13:19:41+08:00',next_trading_day:'2026-12-28',
   model:'VC-P2',price_mode:'intraday_preview',status:'ok',covered:7,universe:7,
   top5:[{ticker:'2301',rank:1,price:104,name:'已核對',quote_time:day+'T13:19:35+08:00'}]};
 const save=db.prepare('INSERT INTO rank_1320_files VALUES(?,?,?)');
 save.run(day,'margin',JSON.stringify(file));
 save.run(day,'cash',JSON.stringify({...file,model:'F-H2.5',as_of_date:previous}));
 const broken={...opts,quoteLoader:async()=>{throw Error('unavailable')}};
 assert.equal((await dispatchRank(env,broken)).unavailable,1);
 assert.match(Object.fromEntries(messages).bob,/2301 已核對/);
 assert.match(Object.fromEntries(messages).alice,/資料不足/);
 assert.equal((await dispatchRank(env,broken)).sent,0);
 assert.equal(messages.length,2);
});
