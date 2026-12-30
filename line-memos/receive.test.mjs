import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {collect,withMemos,inWindow} from './receive.mjs';
import {toRow} from './read.mjs';
const day = '2026-12-30', now = Date.parse(day+'T00:00:00Z');
const memo = '🔴測試公司-KY創(7823)法說會MEMO 中信投顧 20261229\n'+
  '一、公司簡介\n公司專注設備供應服務，客戶導入期約為兩個月，供應商為測試零組件（7714）。\n'+
  '二、營運近況\n1. 去年出貨量約 500 台，營收達 3 億元，毛利率穩定。\n'+
  '2. 同期接單達 6 億元，包含試驗機型。\n三、展望\n目前仍在認證階段，預計明年驗證完成後開始小量生產。\n四、Q&A\n1. 客戶進度？\n以上為合成案例。';
function setup(){
  const data=new Map();
  return {data,LINE_CHANNEL_SECRET:'example',COMPANY_MEMOS:{
    get:async key=>data.get(key),
    put:async (key,text,opts)=>{assert.equal(opts.expirationTtl,35*86400);data.set(key,text)}
  }};
}
function event(text=memo, source={type:'group',groupId:'new-group'}){
  return {type:'message',source,message:{id:'123',type:'text',text},replyToken:'not retained'};
}
function req(events,secret='example') {
  const body=JSON.stringify({destination:'bot',events});
  const signature=createHmac('sha256',secret).update(body).digest('base64');
  return new Request('https://example.invalid/',{method:'POST',headers:{'X-Line-Signature':signature},body});
}
test('only signed group memos, no chat or sender metadata, all groups, idempotent',async ()=>{
  const env=setup();
  await collect(req([event()],'wrong'),env,now);
  for (const item of [event(memo,{type:'user',userId:'unused'}),event(memo,{type:'room'}),
      event('你覺得7823這檔怎樣？'),event(memo.split('\n')[0]),event(memo.replace('20261229','20261129')),
      {...event(),message:{type:'file',fileName:'report.pdf'}},{type:'join'}]){
    await collect(req([item]),env,now);
  }
  assert.equal(env.data.size,0);
  await collect(req([event(),event('明天下午見')]),env,now);
  await collect(req([event(memo,{type:'group',groupId:'a-different-group'})]),env,now);
  assert.deepEqual([...env.data.values()],[memo]);
  const [key]=env.data.keys();
  assert.match(key,/^memo1:[a-f0-9]{64}$/);
  const row=await toRow(key,memo,day);
  assert.equal(row.length,23);
  assert.deepEqual(row.slice(0,6),['2026-12-29','法說會','中信投顧','','測試公司-KY創','7823']);
  assert.equal(row[20],memo);
  assert.equal(await toRow(key,memo,'2027-01-31'),null);
  assert.equal(await toRow(key,'閒聊',day),null);
  await assert.rejects(toRow('wrong',memo,day));
  await collect(req([event(memo.replace('7823','5678'),{type:'group',groupId:'newly joined'})]),env,now);
  assert.equal(env.data.size,2);
});
test('PDF, mixed webhook, push and scheduled events remain with original code',async ()=>{
  const saved=[],requests=[];
  const original={scheduled(){return 'original'},async fetch(request){
    requests.push(await request.text());return new Response('legacy',{status:202});
  }};
  const worker=withMemos(original),env=setup();
  assert.equal(worker.scheduled(),'original');
  for(const request of [req([]),req([event('chat'),{...event(),message:{type:'file',fileName:'existing.pdf'}}]),
      new Request('https://example.invalid/report/push',{method:'POST',body:'old push'})]){
    const expected=await request.clone().text();
    const response=await worker.fetch(request,env,{waitUntil:p=>saved.push(p)});
    assert.equal(response.status,202);
    assert.equal(await response.text(),'legacy');
    assert.equal(requests.at(-1),expected);
  }
  await Promise.all(saved);
  assert.equal(requests.length,3);
  assert.equal(env.data.size,0);
});
test('Taipei month boundaries',()=>{
  assert(inWindow('2024-02-29','2024-03-31'));
  assert(!inWindow('2024-02-28','2024-03-31'));
  assert(inWindow('2026-12-31','2027-01-31'));
  assert(!inWindow('2027-02-01','2027-01-31'));
});
