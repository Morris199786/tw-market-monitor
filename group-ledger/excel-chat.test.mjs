import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {excelCard} from './excel-card.mjs';
import {linkCard,privateExcel} from './excel-chat.mjs';
import worker from './worker.mjs';

const now=Date.parse('2026-12-30T12:00:00Z'),owner='U'+'a'.repeat(32),other='U'+'B'.repeat(32);
const first='0a'.repeat(32),second='bc'.repeat(32),third='de'.repeat(32);
const hash=nonce=>createHash('sha256').update(nonce).digest('hex');
const aliasFor=id=>hash('private-book:'+id);
const source=userId=>({type:'user',userId});
const text=value=>({type:'text',text:value});
function fixture(t){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
  const DB={
    prepare(query){
      const stmt=sql.prepare(query);
      return {bind:(...args)=>({execute:()=>query.startsWith('SELECT ')?{results:stmt.all(...args)}:{meta:stmt.run(...args)}})};
    },
    batch(statements){
      sql.exec('BEGIN');
      try{const result=statements.map(s=>s.execute());sql.exec('COMMIT');return result}
      catch(error){sql.exec('ROLLBACK');throw error}
    }
  };
  const env={DB,AI_GROUP_CHANNEL_ACCESS_TOKEN:' Bearer group-token\n'};
  const network={calls:[],reply:()=>Response.json({linkToken:'test+/=&'})};
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    network.calls.push({url,options});
    return network.reply();
  });
  const send=(value,fields={})=>privateExcel(env,{
    source:source(owner),type:'message',mode:'active',message:text(value),
    timestamp:now-5000,replyToken:'reply-token',...fields
  },now);
  const link=(nonce,fields={})=>send('',{type:'accountLink',link:{result:'ok',nonce},...fields});
  const recipients=()=>sql.prepare('SELECT * FROM excel_recipients ORDER BY alias').all().map(r=>({...r}));
  const recipient=id=>recipients().find(r=>r.alias===aliasFor(id));
  const grant=(nonce,id=nonce,expires=now+600000)=>sql.prepare('INSERT INTO excel_grants(digest,alias,expires) VALUES(?,?,?)')
    .run(hash(nonce),aliasFor(id),expires);
  const pending=()=>sql.prepare('SELECT count(*) AS n FROM excel_grants').get().n;
  return {send,link,network,env,sql,recipients,recipient,grant,pending};
}

test('private Excel card has no recipient and its actions request linking or stop notifications',async t=>{
  const {send,network,recipients}=fixture(t);
  const card=await send(' ＥｘＣｅＬ ');
  const actions=['開啟每日Excel','停止每日Excel'];
  assert.deepEqual(card,{...excelCard(),quickReply:{items:actions.map(label=>({
    type:'action',action:{type:'message',label,text:label}
  }))}});
  assert.deepEqual(await send('excel'),card);
  assert.ok(!JSON.stringify(card).includes(owner));
  assert.equal(network.calls.length,0);
  const linked=await send(card.quickReply.items[0].action.text);
  assert.deepEqual(linked,linkCard('test+/=&'));
  assert.equal(linked.type,'template');assert.equal(linked.template.type,'buttons');
  assert.match(linked.template.text,/10 分鐘/);
  assert.equal(linked.template.actions[0].uri,'https://liff.line.me/2013012923-nYuE7evg?view=book&excelLink=test%2B%2F%3D%26');
  assert.equal(network.calls.length,1);
  const [{url,options}]=network.calls;
  assert.equal(url,'https://api.line.me/v2/bot/user/'+owner+'/linkToken');
  assert.equal(options.method,'POST');assert.equal(options.redirect,'manual');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.headers.Authorization,'Bearer group-token');
  assert.equal(options.body,undefined);
  assert.deepEqual(recipients(),[]);
  assert.match((await send(card.quickReply.items[1].action.text)).text,/已停止/);
  assert.equal(network.calls.length,1);
});

test('only active direct commands from fresh LINE users are eligible',async t=>{
  const {send,link,network,recipients,sql}=fixture(t);
  for(const fields of [
    {source:{...source(owner),type:'group'}},{source:{...source(owner),type:'room'}},
    {source:{...source(owner),groupId:'group'}},{source:{...source(owner),roomId:'room'}},
    {source:source('malformed')},{source:null},{mode:'standby'},
    {timestamp:now-60000},{timestamp:now+60000},{timestamp:null}
  ]){
    for(const value of ['Excel','開啟每日Excel','停止每日Excel'])assert.equal(await send(value,fields),undefined);
    assert.equal(await link(first,fields),undefined);
  }
  for(const fields of [{type:'follow'},{type:'postback'},{message:{type:'image'}},{replyToken:''},
    {deliveryContext:{isRedelivery:true}}])assert.equal(await send('開啟每日Excel',fields),undefined);
  for(const value of ['請傳 Excel','Ex cel','Excel!','請開啟每日Excel','停止每日Excel 嗎？',null]){
    assert.equal(await send(value),undefined);
  }
  assert.equal(sql.prepare('SELECT count(*) AS n FROM excel_recipient_stops').get().n,0);
  assert.deepEqual(recipients(),[]);assert.deepEqual(network.calls,[]);
});

test('failures and invalid link tokens never echo credentials or fall back to push',async t=>{
  const {send,network,env}=fixture(t);
  assert.throws(()=>linkCard('x'.repeat(513)));
  for(const reply of [()=>Response.redirect('https://example.invalid/'),
    ()=>new Response('private detail',{status:429}),()=>Response.json({linkToken:'invalid token'}),
    ()=>Response.json({}),()=>{throw Error('private detail')}]){
    network.reply=reply;
    const msg=await send(' 開啟 每日 ｅＸＣＥＬ ');
    assert.equal(msg.type,'text');
    assert.doesNotMatch(msg.text,/private|token|https|group-token/);
  }
  delete env.AI_GROUP_CHANNEL_ACCESS_TOKEN;
  assert.equal((await send('開啟每日Excel')).type,'text');
  assert.equal(network.calls.length,5);
  assert.ok(network.calls.every(c=>c.url.endsWith('/linkToken')));
});

test('accountLink requires a matching unexpired grant and consumes it once without exposing the nonce',async t=>{
  const {link,recipients,recipient,network,grant,pending}=fixture(t);
  for(const nonce of [undefined,'',first.toUpperCase(),'0'.repeat(63),'z'.repeat(64),[first]]){
    assert.equal(await link(nonce),undefined);
  }
  assert.equal(await link(first,{link:{result:'failed',nonce:first}}),undefined);
  assert.match((await link(first)).text,/未完成/);
  grant(second,first,now);
  assert.match((await link(second)).text,/未完成/);
  assert.equal(pending(),0);
  assert.deepEqual(recipients(),[]);
  grant(first);
  const success=await link(first);
  assert.match(success.text,/已連結/);assert.ok(!success.text.includes(first));
  assert.deepEqual(recipients(),[{alias:aliasFor(first),recipient:owner,enabled:1,changed_at:now-5000}]);
  assert.equal(pending(),0);
  assert.match((await link(first,{timestamp:now-4000})).text,/未完成/);
  assert.equal(recipient(first).changed_at,now-5000);
  grant(third,first);
  assert.match((await link(third,{source:source(other),timestamp:now-4000})).text,/未完成/);
  assert.equal(recipient(first).recipient,owner);
  assert.equal(pending(),0);
  assert.deepEqual(network.calls,[]);
});

test('a cancelled re-link leaves the original subscription in place and only fresh consent re-enables it',async t=>{
  const {send,link,recipient,grant,pending}=fixture(t);
  grant(first);
  await link(first);
  grant(second,first);
  await link(second,{link:{result:'failed',nonce:second}});
  assert.equal(recipient(first).enabled,1);
  assert.equal(recipient(first).changed_at,now-5000);
  await send('停止每日 Excel',{timestamp:now-3000});
  assert.match((await link(first,{timestamp:now-1000})).text,/未完成/);
  assert.equal(recipient(first).enabled,0);
  grant(third,first);
  assert.equal(await link(third,{timestamp:now-1000,replyToken:undefined}),undefined);
  assert.equal(recipient(first).enabled,1);
  assert.equal(recipient(first).changed_at,now-1000);
  assert.equal(pending(),1);
});

test('stop and unfollow revoke all aliases for that recipient only, regardless of delivery order',async t=>{
  const {send,link,recipient,network,grant}=fixture(t);
  grant(first);grant(second);grant(third);
  await link(first);
  await link(second);
  await link(third,{source:source(other)});
  const revoked=now-4000;
  assert.equal(await send('',{type:'unfollow',replyToken:undefined,timestamp:revoked}),undefined);
  assert.equal(recipient(first).enabled,0);assert.equal(recipient(second).enabled,0);
  assert.equal(recipient(third).enabled,1);
  const next='ee'.repeat(32);
  grant(next);
  assert.match((await link(next,{timestamp:revoked})).text,/未完成/);
  assert.equal(await link(next,{timestamp:revoked-10,deliveryContext:{isRedelivery:true}}),undefined);
  assert.equal(recipient(next),undefined);
  const latest='ef'.repeat(32);
  grant(latest,next);
  await link(latest,{timestamp:revoked+1000});
  await send('停止每日Excel',{timestamp:revoked-10});
  assert.equal(recipient(next).enabled,1);
  await send(' 停止 每日 EXCEL ',{timestamp:revoked+1000});
  assert.equal(recipient(next).enabled,0);
  assert.equal(recipient(third).enabled,1);
  assert.deepEqual(network.calls,[]);
});

test('only the signed Worker route replies, and unfollow still revokes without a channel access token',async t=>{
  const {env,network,grant,recipient}=fixture(t);
  env.AI_GROUP_CHANNEL_SECRET='fixture-secret';
  env.ENABLE_REPLIES='true';
  const linked={source:source(owner),type:'accountLink',mode:'active',timestamp:Date.now(),
    replyToken:'test-reply',link:{result:'ok',nonce:first}};
  const send=(event,secret=env.AI_GROUP_CHANNEL_SECRET)=>{
    const body=JSON.stringify({events:[event]});
    const headers={'x-line-signature':createHmac('sha256',secret).update(body).digest('base64')};
    return worker.fetch(new Request('https://example.invalid/webhook',{method:'POST',body,headers}),env);
  };
  grant(first,first,Date.now()+600000);
  assert.equal((await send(linked,'not-the-key')).status,401);
  assert.equal(recipient(first),undefined);assert.deepEqual(network.calls,[]);
  assert.equal((await send(linked)).status,200);
  assert.equal(recipient(first).enabled,1);
  assert.equal(network.calls.length,1);
  const [{url,options}]=network.calls;
  assert.equal(url,'https://api.line.me/v2/bot/message/reply');
  const reply=JSON.parse(options.body);
  assert.equal(reply.replyToken,linked.replyToken);
  assert.match(reply.messages[0].text,/已連結/);
  delete env.AI_GROUP_CHANNEL_ACCESS_TOKEN;
  assert.equal((await send({type:'unfollow',mode:'active',timestamp:Date.now(),source:source(owner)})).status,200);
  assert.equal(recipient(first).enabled,0);
  assert.equal(network.calls.length,1);
});
