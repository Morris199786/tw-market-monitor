import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {daily,reportReply,serveImage} from './delivery.mjs';
const day='2026-12-28', now=Date.parse(day+'T15:00:00+08:00');
const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
function fixture(t) {
  const s=new DatabaseSync(':memory:'); t.after(()=>s.close());
  s.exec(`CREATE TABLE reports(generation TEXT,day TEXT,key TEXT UNIQUE,png TEXT,expires INTEGER,summary TEXT,stamp INTEGER,retry_key TEXT,sending INTEGER,sent INTEGER,PRIMARY KEY(generation,day));
    CREATE TABLE binding(generation TEXT,group_id TEXT);
    CREATE TABLE opening(generation TEXT,enabled INTEGER);
    CREATE TABLE tickets(generation TEXT,day TEXT,action TEXT,expires INTEGER);
    INSERT INTO binding VALUES('rev','test-group');
    INSERT INTO opening VALUES('rev',1);`);
  const key=crypto.randomUUID(),retryKey=crypto.randomUUID();
  s.prepare("INSERT INTO reports VALUES('rev',?,?,?,?,NULL,0,?,NULL,NULL)").run(day,key,image,now+36000000,retryKey);
  const DB={prepare(q){const stmt=s.prepare(q);return {bind(...args){return {first:()=>stmt.get(...args),run:()=>stmt.run(...args)}}}}};
  const env={DB,ENABLE_REPLIES:'true',AI_GROUP_CHANNEL_SECRET:'dummy',ENABLE_DAILY_REPORT:'true',AI_GROUP_CHANNEL_ACCESS_TOKEN:'dummy',REPORT_ORIGIN:'https://demo.example.workers.dev'};
  const cfg={count:6,limit:200,used:194},pushes=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.redirect,'manual');
    assert.ok(url.startsWith('https://api.line.me/v2/bot/'));
    if(url.endsWith('/group/test-group/members/count'))return Response.json({count:cfg.count});
    if(url.endsWith('/quota'))return Response.json({type:'limited',value:cfg.limit});
    if(url.endsWith('/consumption'))return Response.json({totalUsage:cfg.used});
    if(url.endsWith('/push')){
      pushes.push(options);
      return cfg.send?.()||new Response('{}');
    }
    throw Error('Unknown mock endpoint');
  });
  return {s,env,cfg,pushes,key,retryKey};
}

test('one dated group image, quota by member and atomic claim on concurrent schedules',async t=>{
  const {env,s,pushes,retryKey}=fixture(t);
  const results=await Promise.all([daily(env,now),daily(env,now)]);
  assert.equal(results.filter(x=>x==='accepted').length,1);
  assert.equal(await daily(env,now+600000),'not-ready');
  assert.equal(pushes.length,1);
  assert.equal(pushes[0].headers['X-Line-Retry-Key'],retryKey);
  const body=JSON.parse(pushes[0].body);
  assert.equal(body.to,'test-group');
  assert.equal(body.messages.length,1);
  assert.equal(body.messages[0].type,'image');
  assert.match(body.messages[0].originalContentUrl,/\/reports\/2026-12-28\//);
  assert.equal(s.prepare('SELECT sent FROM reports').get().sent,now);
});
test('fail closed on quota, missing membership count, stale fills, pending tickets, or disabled opening',async t=>{
  const {env,s,cfg,pushes}=fixture(t);
  assert.equal(await daily({...env,ENABLE_DAILY_REPORT:'false'},now),'disabled');
  assert.equal(await daily({...env,ENABLE_REPLIES:'false'},now),'disabled');
  assert.equal(await daily({...env,AI_GROUP_CHANNEL_SECRET:''},now),'disabled');
  for(const ts of [now-1,now+14400000,now-86400000])assert.equal(await daily(env,ts),'outside-window');
  cfg.used=195;
  assert.equal(await daily(env,now),'insufficient-quota');
  assert.equal((await reportReply(env,'test-group',now)).type,'image');
  cfg.used=0;cfg.count=null;
  assert.equal(await daily(env,now),'insufficient-quota');
  cfg.count=6;
  s.exec("INSERT INTO tickets VALUES('rev','2026-12-28',NULL,9999999999999)");
  assert.equal(await daily(env,now),'not-ready');
  s.exec("UPDATE tickets SET action='sell'");
  assert.equal(await daily(env,now),'not-ready');
  assert.equal((await reportReply(env,'test-group',now)).type,'text');
  s.exec('UPDATE reports SET stamp=1; UPDATE opening SET enabled=0');
  assert.equal(await daily(env,now),'not-ready');
  assert.equal(pushes.length,0);
});
test('uncertain delivery reuses retry key and only a confirmed LINE duplicate counts',async t=>{
  const {env,cfg,pushes,retryKey}=fixture(t);
  cfg.send=()=>{throw new Error('timeout')};
  assert.equal(await daily(env,now),'delivery-uncertain');
  assert.equal(await daily(env,now+30000),'not-ready');
  cfg.send=()=>new Response(null,{status:409});
  assert.equal(await daily(env,now+300000),'not-accepted');
  cfg.send=()=>new Response(null,{status:409,headers:{'x-line-accepted-request-id':'accepted'}});
  assert.equal(await daily(env,now+600000),'accepted');
  assert.equal(pushes.length,3);
  assert.ok(pushes.every(x=>x.headers['X-Line-Retry-Key']===retryKey));
});
test('date, capability, expiry and binding restrict noncacheable PNG access',async t=>{
  const {env,s,key}=fixture(t);
  const {originalContentUrl:url}=await reportReply(env,'test-group',now);
  assert.equal((await reportReply(env,'wrong',now)).type,'text');
  const get=(path,at=now)=>serveImage(env,new Request(path),at);
  const good=await get(url);
  assert.match(good.headers.get('cache-control'),/no-store/);
  assert.equal(good.headers.get('content-type'),'image/png');
  assert.equal(Buffer.from(await good.arrayBuffer()).toString('base64'),image);
  assert.equal((await get(url,now+36000000)).status,404);
  assert.equal((await get(url.replace(day,'2026-12-29'))).status,404);
  assert.equal((await get(url.replace(key,crypto.randomUUID()))).status,404);
  s.exec('DELETE FROM binding');
  assert.equal((await get(url)).status,404);
});
