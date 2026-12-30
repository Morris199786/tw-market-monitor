import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {excelCard} from './excel-card.mjs';
import {prepareExcel,sendExcel,excelCheck} from './excel-send.mjs';
import worker from './worker.mjs';

const day='2026-12-30',now=Date.parse(day+'T18:00:00+08:00');
const alias='a'.repeat(64),nonce='b'.repeat(64),id='U'+'f'.repeat(32);
const digest=createHash('sha256').update(nonce).digest('hex');
const key=crypto.randomUUID();
function fixture(t){
 const sql=new DatabaseSync(':memory:');
 sql.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
 sql.exec("INSERT INTO binding VALUES(1,'group','admin','generation')");
 sql.prepare('INSERT INTO excel_permit VALUES(1,?)').run(alias);
 t.after(()=>sql.close());
 const DB={prepare(query){
  const s=sql.prepare(query);
  const bind=(...args)=>({first:()=>s.get(...args)??null,run:()=>({meta:s.run(...args)}),all:()=>({results:s.all(...args)})});
  return {bind,...bind()};
 },batch:parts=>parts.map(p=>p.run())};
 const env={DB,ENABLE_REPLIES:'true',AI_GROUP_CHANNEL_ACCESS_TOKEN:'channel',AI_GROUP_CHANNEL_SECRET:'secret'};
 const api={used:0,requests:[],pushes:[],replies:[],reply:()=>Response.json({})};
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  const path=url.split('/v2/bot/')[1];
  api.requests.push(path);
  assert.equal(new Headers(opts.headers).get('authorization'),'Bearer channel');
  assert.equal(opts.redirect,'manual');
  if(path==='group/group/members/count')return Response.json({count:6});
  if(path==='message/quota')return Response.json({type:'limited',value:200});
  if(path==='message/quota/consumption'){api.onQuota?.();return Response.json({totalUsage:api.used})}
  const body=JSON.parse(opts.body);
  if(path==='message/push'){
   api.pushes.push({body,key:opts.headers['X-Line-Retry-Key']});
   return api.reply();
  }
  if(path==='message/reply')api.replies.push(body);
  else if(path.startsWith('message/validate/'))assert.deepEqual(Object.keys(body),['messages']);
  else throw Error('unexpected request');
  return Response.json({});
 });
 const send=(retry=key)=>sendExcel(env,alias,day,retry,now);
 const activate=()=>sql.prepare('INSERT INTO excel_recipients VALUES(?,?,1,?)').run(alias,id,now);
 return {sql,api,env,send,activate};
}

test('private buttons carry only an authenticated view, format and optional date',()=>{
 for(const session of [day,null]){
  const card=excelCard(session);
  assert.equal(card.type,'flex');
  const buttons=card.contents.body.contents.filter(i=>i.type==='button');
  assert.deepEqual(buttons.map(b=>b.action.uri),['original','standard'].map(format=>
    'https://liff.line.me/2013012923-nYuE7evg?view=book&excel='+format+(session?'&day='+session:'')));
 }
 assert.throws(()=>excelCard(day+'&owner=1'));
});

test('six-person report reserves both remaining weekdays before spending the last private slot',async t=>{
 const {send,api,activate,env}=fixture(t);
 activate();
 api.used=188;
 assert.equal(await excelCheck(env,now),'RESERVED');
 assert.equal(await send(),'quota_deferred');
 api.used=null;
 assert.equal(await send(),'quota_deferred');
 assert.equal(api.pushes.length,0);
 api.used=186;
 assert.equal(await excelCheck(env,now),'READY');
 assert.equal(api.pushes.length+api.replies.length,0);
 api.used=187;
 assert.equal(await send(),'sent');
 assert.equal(await send(crypto.randomUUID()),'quota_deferred');
 assert.deepEqual(api.pushes,[{body:{to:id,messages:[excelCard(day)]},key}]);
});

test('unlinked, malformed, disabled, wrong-day and revoked requests cannot deliver',async t=>{
 const {sql,send,api,activate,env}=fixture(t);
 assert.equal(await send(),'inactive');
 assert.equal(await sendExcel(env,id,day,key,now),'failed');
 assert.equal(await sendExcel(env,alias,'2026-12-29',key,now),'failed');
 activate();
 assert.equal(await send('bad key'),'failed');
 assert.equal(api.requests.length,0);
 api.onQuota=()=>sql.exec('UPDATE excel_recipients SET enabled=0');
 await send();
 assert.equal(api.pushes.length,0);
});

test('a lost response always reuses the LINE retry key',async t=>{
 const {send,api,activate}=fixture(t);
 activate();
 api.reply=()=>{throw Error('timeout')};
 assert.equal(await send(),'uncertain');
 api.reply=()=>new Response(null,{status:409,headers:{'x-line-accepted-request-id':'ok'}});
 assert.equal(await send(),'sent');
 assert.deepEqual(api.pushes.map(p=>p.key),[key,key]);
});

test('worker requires a signed accountLink and a private service grant, never replies to group Excel',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const {env,api,send}=fixture(t);
 const source={type:'user',userId:id};
 const input={type:'message',message:{type:'text',text:'Excel'}};
 const callback={type:'accountLink',link:{result:'ok',nonce}};
 async function webhook(event,secret='secret'){
  const body=JSON.stringify({events:[{source,timestamp:now,mode:'active',replyToken:crypto.randomUUID(),...event}]});
  return worker.fetch(new Request('https://example.test/webhook',{method:'POST',body,
   headers:{'x-line-signature':createHmac('sha256',secret).update(body).digest('base64')}}),env);
 }
 await webhook({...input,source:{...source,type:'group',groupId:'group'}});
 assert.equal(api.replies.length,0);
 await webhook(input);
 assert.equal(api.replies.length,0);
 await webhook(callback);
 assert.equal(await send(),'inactive');
 assert.equal(await prepareExcel(env,alias,digest,now),true);
 assert.equal((await webhook(callback,'invalid')).status,401);
 assert.equal(await send(),'inactive');
 assert.equal((await webhook(callback)).status,200);
 await webhook(input);
 assert.equal(api.replies.at(-1).messages[0].type,'flex');
 const total=api.replies.length;
 await webhook({...input,source:{...source,userId:'U'+'e'.repeat(32)}});
 assert.equal(api.replies.length,total);
 assert.equal(await send(),'sent');
 assert.equal(api.pushes.length,1);
 assert.equal(api.pushes[0].body.to,id);
 assert.equal((await worker.fetch(new Request('https://example.test/sendExcel',{method:'POST'}),env)).status,404);
});

test('deployment probe separates LINE validation errors, missing members and a bad usage counter',async t=>{
 const {env,api,sql}=fixture(t);
 api.used='not an integer';
 assert.equal(await excelCheck(env,now),'USAGE_INVALID');
 sql.exec('DELETE FROM binding');
 assert.equal(await excelCheck(env,now),'NO_GROUP');
 assert.equal(api.pushes.length+api.replies.length,0);
 t.mock.method(globalThis,'fetch',async()=>new Response('private detail',{status:403}));
 assert.equal(await excelCheck(env,now),'PUSH_403');
});

test('18:00 Taipei boundary applies to the approved, already linked owner only',async t=>{
 const {env,sql,api,activate,send}=fixture(t);
 activate();
 assert.equal(await sendExcel(env,alias,day,key,now-60000),'failed');
 sql.prepare('UPDATE excel_recipients SET changed_at=?').run(now+1);
 assert.equal(await sendExcel(env,alias,day,key,now+900000),'inactive');
 sql.prepare('UPDATE excel_recipients SET changed_at=?').run(now-5000);
 sql.prepare('INSERT INTO excel_unfollows VALUES(?,?)').run(id,now-1000);
 assert.equal(await send(),'inactive');
 sql.exec('DELETE FROM excel_unfollows');
 sql.prepare('UPDATE excel_permit SET alias=?').run('e'.repeat(64));
 assert.equal(await prepareExcel(env,alias,digest,now),false);
 assert.equal(await send(),'inactive');
 sql.exec('DELETE FROM excel_permit');
 assert.equal(await prepareExcel(env,alias,digest,now),false);
 assert.equal(await send(),'inactive');
 assert.deepEqual(api.requests,[]);
 sql.prepare('INSERT INTO excel_permit VALUES(1,?)').run(alias);
 api.onQuota=()=>sql.exec('DELETE FROM excel_permit');
 await send();
 assert.equal(api.pushes.length,0);
});
