import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import worker,{handleEvent} from './worker.mjs';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const message=(s='1234\n10*50，501',groupId='test',userId='owner')=>({
  source:{type:'group',groupId,userId},type:'message',message:{text:s,type:'text',id:crypto.randomUUID()},
  timestamp:Date.now(),webhookEventId:crypto.randomUUID(),replyToken:'demo'
});
const post=(card,i=0,g='test',user='owner')=>({...message('',g,user),type:'postback',
  postback:{data:card.template.actions[i].data}});
function setup(t){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(read('schema.sql'));
  const db={prepare(q){const s=sql.prepare(q),stmt=(...a)=>({first:()=>s.get(...a)??null,run:()=>s.run(...a),all:()=>({results:s.all(...a)})});
    return {...stmt(),bind:stmt};
  }};
  const bind=async()=>{
    const pair=await handleEvent(db,message('申請綁定'),Date.now(),true);
    const code=pair.text.match(/\b[A-F0-9]{8}\b/)[0];
    const q=read('approve.sql').replace('REPLACE_WITH_VERIFIED_CODE',code);
    assert.equal(sql.prepare(q).get().result,'approved');
    assert.equal(sql.prepare(q).get(),undefined);
  };
  return {sql,db,bind,count:()=>sql.prepare("SELECT count(*) AS n FROM tickets WHERE action IN ('buy','sell')").get().n};
}
test('unpaired, other groups, private chat, other members and casual talk are ignored',async t=>{
  const {sql,db,bind}=setup(t);
  assert.equal(await handleEvent(db,message('申請綁定')),undefined);
  assert.equal(await handleEvent(db,message()),undefined);
  await bind();
  for(const e of [message(undefined,'another'),message(undefined,'test','guest'),message('早安！'),{...message(),source:{type:'user',userId:'owner'}}]){
    assert.equal(await handleEvent(db,e),undefined);
  }
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,0);
});
test('only the designated operator can confirm, and delivery and tap retries do not double book',async t=>{
  const {db,bind,count}=setup(t);await bind();
  const e=message(),draft=await handleEvent(db,e);
  assert.equal(count(),0);
  assert.equal(await handleEvent(db,e),undefined);
  assert.equal(await handleEvent(db,post(draft,0,'test','guest')),undefined);
  assert.equal(await handleEvent(db,post(draft,0,'other')),undefined);
  assert.equal(count(),0);
  const buy=post(draft);
  assert.match((await handleEvent(db,buy)).text,/買入 1234/);
  assert.equal(await handleEvent(db,buy),undefined);
  assert.match((await handleEvent(db,post(draft,1))).text,/未新增/);
  assert.equal(count(),1);
  assert.match((await handleEvent(db,message('交易紀錄','test','guest'))).text,/買入 1234 50 股，501 元/);
});
test('sale, cancel and expiry are distinct, group leave disables access',async t=>{
  const {db,bind,count}=setup(t);await bind();
  const create=()=>handleEvent(db,message());
  assert.match((await handleEvent(db,post(await handleEvent(db,message('1234\n10*-50，499')),0))).text,/賣出/);
  assert.match((await handleEvent(db,post(await create(),1))).text,/已取消/);
  const late={...post(await create()),timestamp:Date.now()+920000};
  assert.match((await handleEvent(db,late,late.timestamp)).text,/逾時/);
  assert.equal(count(),1);
  await handleEvent(db,{...message(),type:'leave'});
  assert.equal(await handleEvent(db,message('交易紀錄')),undefined);
});
test('verify challenge and signature checks without any LINE requests, reply only when enabled',async t=>{
  const {db,bind}=setup(t);await bind();
  const key='fixture-only',env={DB:db,AI_GROUP_CHANNEL_SECRET:key,AI_GROUP_CHANNEL_ACCESS_TOKEN:'test'};
  const incoming=(events,signWith=key)=>{
    const body=JSON.stringify({events});
    return worker.fetch(new Request('https://test.invalid/webhook',{method:'POST',body,headers:{
      'x-line-signature':createHmac('sha256',signWith).update(body).digest('base64')
    }}),env);
  };
  const pending=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'manual');
    assert.equal(url,'https://api.line.me/v2/bot/message/reply');
    pending.push(JSON.parse(init.body));return new Response('{}');
  });
  assert.equal((await incoming([])).status,200);
  env.AI_GROUP_CHANNEL_SECRET=' '+key+'\n';
  assert.equal((await incoming([])).status,200);
  assert.equal((await incoming([],'wrong')).status,401);
  assert.equal((await incoming([message()],'wrong')).status,401);
  assert.equal((await incoming([message()])).status,503);
  assert.equal(pending.length,0);
  const e=message();
  env.ENABLE_REPLIES='true';
  assert.equal((await incoming([e,e])).status,200);
  assert.equal(pending.length,1);
  assert.equal(pending[0].messages[0].template.actions.length,2);
  env.ENABLE_REPLIES='false';
  delete env.AI_GROUP_CHANNEL_ACCESS_TOKEN;
  assert.equal((await incoming([{...message(),type:'leave'}])).status,200);
  assert.equal(await handleEvent(db,message('交易紀錄')),undefined);
});

test('signed sale shows only sell/cancel and locks direction on the server before writing',async t=>{
  const {db,sql,bind,count}=setup(t);await bind();
  const msg=message('00001A\n20*-12，239400\n20.05*-0.2，3985');
  const card=await handleEvent(db,msg);
  assert.match(card.template.text,/賣出 00001A/);
  assert.match(card.template.text,/20.05 元 × 200 股/);
  assert.match(card.template.text,/12.2 張（12,200 股）/);
  assert.match(card.template.text,/實收 243,385 元/);
  assert.deepEqual(card.template.actions.map(a=>a.data.split('/').at(-1)),['sell','cancel']);
  assert.equal(count(),0);
  const forged=post(card);
  forged.postback.data=forged.postback.data.replace(/sell$/,'buy');
  assert.match((await handleEvent(db,forged)).text,/無法登記為買入/);
  assert.equal(await handleEvent(db,post(card,0,'test','guest')),undefined);
  assert.equal(count(),0);
  const ok=post(card);
  assert.match((await handleEvent(db,ok)).text,/已記錄 賣出/);
  assert.equal(await handleEvent(db,ok),undefined);
  assert.equal(await handleEvent(db,msg),undefined);
  assert.equal(count(),1);
  const row=sql.prepare('SELECT action,data FROM tickets').get();
  assert.equal(row.action,'sell');
  assert.equal(JSON.parse(row.data).lines[1].amount,3985);
  assert.match((await handleEvent(db,message('交易紀錄'))).text,/賣出 00001A 12,200 股，243,385 元/);
});

test('cancellation and ambiguous sign combinations never book a fill',async t=>{
  const {db,sql,bind,count}=setup(t);await bind();
  const bad='1234\n12*-1，11975\n12*5，60';
  assert.match((await handleEvent(db,message(bad))).text,/未入帳/);
  assert.equal(await handleEvent(db,message(bad,'test','guest')),undefined);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM tickets').get().n,0);
  const card=await handleEvent(db,message('1234\n12*-1，11975'));
  assert.match((await handleEvent(db,post(card,1))).text,/已取消/);
  assert.match((await handleEvent(db,post(card,0))).text,/未新增/);
  assert.equal(count(),0);
});

test('positive lots lock buy, preserve net cash and cannot be posted as a sale',async t=>{
  const {db,bind,count}=setup(t);await bind();
  const card=await handleEvent(db,message('00001A\n20*4，80100\n20.1*0.2，4040'));
  assert.deepEqual(card.template.actions.map(a=>a.data.split('/').at(-1)),['buy','cancel']);
  assert.match(card.template.text,/4.2 張（4,200 股）/);
  assert.match(card.template.text,/成交總額 84,020 元/);
  assert.match(card.template.text,/實付 84,140 元/);
  const wrong=post(card);
  wrong.postback.data=wrong.postback.data.replace(/buy$/,'sell');
  assert.match((await handleEvent(db,wrong)).text,/無法登記為賣出/);
  assert.equal(count(),0);
  assert.match((await handleEvent(db,post(card))).text,/已記錄 買入/);
  assert.equal(count(),1);
});
test('anonymous health check reveals no private configuration and unsigned webhook is rejected',async()=>{
  const send=(path,opt)=>worker.fetch(new Request('https://worker.invalid/'+path,opt),{});
  assert.deepEqual(await (await send('health')).json(),{service:'ai-group-ledger',status:'ok',version:7});
  assert.equal((await send('webhook',{method:'POST',body:'{"events":[]}'})).status,401);
  assert.equal((await send('webhook',{method:'POST',headers:{'x-line-signature':'bogus'}})).status,503);
  assert.equal((await send('tickets')).status,404);
});
test('mobile approval requires matching group, actor, administrator code and an unexpired request',async t=>{
  const {db,sql}=setup(t);
  const now=Date.now();
  const req=await handleEvent(db,message('申請綁定'),now,true);
  const env={AI_GROUP_APPROVAL_CODE:req.text.match(/\b[A-F0-9]{8}\b/)[0]};
  const confirm=(room,actor,config=env,tm=now)=>handleEvent(db,{...message('確認綁定',room,actor),timestamp:tm},tm,true,config);
  for(const args of [['test','owner',{}],['another','owner'],['test','another'],['test','owner',env,now+7_200_001]]){
    await confirm(...args);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM binding').get().n,0);
  }
  assert.match((await confirm('test','owner')).text,/已綁定/);
  assert.equal(await handleEvent(db,message('績效','another')),undefined);
  assert.match((await handleEvent(db,message('績效','test','viewer'))).text,/尚無/);
});

test('repeat pairing requests keep independent, exclusive two-hour deadlines',async t=>{
  const start=Date.now(),deadline=start+2*60*60*1000;
  for(const atExpiry of [false,true]){
    const {db,sql}=setup(t);
    const send=(cmd,ms,code,actor='owner',enabled=true)=>handleEvent(db,
      {...message(cmd,'test',actor),timestamp:ms},ms,enabled,{AI_GROUP_APPROVAL_CODE:code});
    const request=async ms=>{
      const {text}=await send('申請綁定',ms);
      assert.match(text,/2\s*小時/);
      return text.match(/\b[A-F0-9]{8}\b/)[0];
    };
    const first=await request(start);
    const second=await request(start+90*60*1000);
    assert.notEqual(first,second);
    assert.equal(sql.prepare('SELECT expires FROM pair_requests WHERE code=?').get(first).expires,deadline);
    assert.match((await send('確認綁定',deadline-2,first,'other')).text,/不符/);
    if(atExpiry){
      assert.match((await send('確認綁定',deadline,first)).text,/逾時/);
      assert.match((await send('確認綁定',deadline+1,second)).text,/已綁定/);
    }else{
      assert.match((await send('確認綁定',deadline-1,first)).text,/已綁定/);
    }
    assert.match((await send('交易紀錄',deadline+2,undefined,'owner',false)).text,/尚無紀錄/);
  }
});

test('Taipei midnight separates trade days and prevents cross-day confirmation',async t=>{
  const {db,bind,count}=setup(t);
  await bind();
  const end=Date.parse('2026-06-02T23:59:45+08:00');
  const start=end+15000;
  const event=(e,ms)=>handleEvent(db,{...e,timestamp:ms},ms);
  const card=await event(message(),end);
  await event(post(card),end);
  const late=await event(message(),end);
  assert.match((await event(message('交易紀錄'),end)).text,/2026-06-02.*\n買入 1234/);
  assert.match((await event(post(late),start)).text,/逾時/);
  assert.match((await event(message('交易紀錄'),start)).text,/2026-06-03.*\n尚無紀錄/);
  assert.equal(count(),1);
  const next=await event(message('2345\n20*20，401'),start);
  await event(post(next),start);
  const log=await event(message('交易紀錄'),start);
  assert.match(log.text,/買入 2345/);
  assert.doesNotMatch(log.text,/1234/);
  assert.equal(count(),2);
});

test('signed group pairing tolerates paste whitespace, handles anonymous users safely, and reports an existing binding',async t=>{
  const {db,sql}=setup(t);
  const env={DB:db,AI_GROUP_CHANNEL_SECRET:'demo',ENABLE_REPLIES:' true ',ENABLE_PAIRING:true,
    AI_GROUP_CHANNEL_ACCESS_TOKEN:' example-token\n'};
  const replies=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'manual');
    assert.equal(url,'https://api.line.me/v2/bot/message/reply');
    assert.equal(init.headers.Authorization,'Bearer example-token');
    replies.push(JSON.parse(init.body).messages[0].text);
    return new Response('{}');
  });
  async function incoming(e){
    const body=JSON.stringify({events:[e]});
    const res=await worker.fetch(new Request('https://test.invalid/webhook',{method:'POST',body,headers:{
      'x-line-signature':createHmac('sha256','demo').update(body).digest('base64')
    }}),env);
    assert.equal(res.status,200);
  }
  await incoming(message('申請綁定','test',null));
  assert.match(replies.pop(),/未提供/);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM pair_requests').get().n,0);
  await incoming(message('申請\u200b 綁定'));
  env.AI_GROUP_APPROVAL_CODE=replies.pop().match(/[A-F0-9]{8}/)[0];
  await incoming(message('確認綁定'));
  assert.match(replies.pop(),/已綁定/);
  await incoming(message('申請綁定'));
  assert.match(replies.pop(),/已和你綁定/);
  await incoming(message('申請綁定','elsewhere'));
  assert.equal(replies.length,0);
});

test('a redirected or unreachable LINE reply is never followed or reported as a success',async t=>{
  const {db}=setup(t);
  const env={DB:db,AI_GROUP_CHANNEL_SECRET:'demo',ENABLE_REPLIES:'true',ENABLE_PAIRING:'true',
    AI_GROUP_CHANNEL_ACCESS_TOKEN:'test'};
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls++;
    if(calls===1)return new Response(null,{status:302,headers:{location:'https://other.invalid/'}});
    throw Error('internal transport detail');
  });
  for(let i=0;i<2;i++){
    const body=JSON.stringify({events:[message('申請綁定')]});
    const res=await worker.fetch(new Request('https://test.invalid/webhook',{method:'POST',body,headers:{
      'x-line-signature':createHmac('sha256','demo').update(body).digest('base64')
    }}),env);
    assert.equal(res.status,502);
    assert.equal(await res.text(),'');
  }
  assert.equal(calls,2);
});
