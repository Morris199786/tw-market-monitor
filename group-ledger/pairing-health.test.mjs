import test from 'node:test';
import assert from 'node:assert/strict';
import {menuReply} from './menu.mjs';
import {checkLine} from './pairing-health.mjs';

const env={
  REPORT_ORIGIN:'https://ai-group-ledger.fixture.workers.dev',
  AI_GROUP_CHANNEL_ACCESS_TOKEN:'  example-token\n',
  ENABLE_REPLIES:'true', ENABLE_PAIRING:'true'
};
const hook={endpoint:env.REPORT_ORIGIN+'/webhook',active:true};

test('disabled replies, pairing, and blank tokens prevent all API calls',async t=>{
  const calls=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected request')});
  for(const flag of [false,' false ','1',undefined]){
    assert.equal(await checkLine({...env,ENABLE_REPLIES:flag,AI_GROUP_CHANNEL_ACCESS_TOKEN:''}),'REPLIES_OFF');
    assert.equal(await checkLine({...env,ENABLE_PAIRING:flag,AI_GROUP_CHANNEL_ACCESS_TOKEN:''}),'PAIRING_OFF');
  }
  for(const token of [undefined,'',' \n\t']){
    assert.equal(await checkLine({...env,AI_GROUP_CHANNEL_ACCESS_TOKEN:token}),'TOKEN_MISSING');
  }
  assert.equal(calls.mock.callCount(),0);
});

test('health check normalizes flags and token and only reads LINE endpoint settings',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    requests.push(new Request(url,init));
    return Response.json(hook);
  });
  for(const flag of ['true','  TrUE\n',true]){
    assert.equal(await checkLine({...env,ENABLE_REPLIES:flag,ENABLE_PAIRING:flag}),'READY');
  }
  assert.equal(requests.length,3);
  for(const request of requests){
    assert.equal(request.method,'GET');
    assert.equal(request.url,'https://api.line.me/v2/bot/channel/webhook/endpoint');
    assert.equal(request.headers.get('authorization'),'Bearer example-token');
    assert.equal(request.body,null);
  }
});

test('active hook must match this exact deployment and path',async t=>{
  let data;
  t.mock.method(globalThis,'fetch',async()=>Response.json(data));
  data={...hook,active:false};
  assert.equal(await checkLine(env),'HOOK_DISABLED');
  for(const endpoint of ['https://other.fixture.workers.dev/webhook',env.REPORT_ORIGIN+'/another']){
    data={...hook,endpoint};
    assert.equal(await checkLine(env),'HOOK_MISMATCH');
  }
});

test('health check distinguishes authorization failure from temporary LINE failures without echoing details',async t=>{
  let reply;
  t.mock.method(globalThis,'fetch',async()=>reply());
  for(const status of [401,403,429,500,503]){
    reply=()=>new Response('private detail',{status});
    assert.equal(await checkLine(env),status===401||status===403?'TOKEN_REJECTED':'LINE_UNAVAILABLE');
  }
  reply=()=>{throw Error('private connection detail')};
  assert.equal(await checkLine(env),'LINE_UNAVAILABLE');
  reply=()=>new Response('not JSON');
  assert.equal(await checkLine(env),'LINE_UNAVAILABLE');
});

test('authenticated probe checks the token and reply format without addressing a user',async t=>{
  let stage='';
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'manual');
    const req=new Request(url,init);requests.push(req);
    if(url.endsWith('/info'))return stage==='info'?new Response('',{status:401}):Response.json({userId:'mock'});
    if(url.endsWith('/message/validate/reply'))return stage==='reply'?new Response('',{status:400}):Response.json({});
    if(url.endsWith('/channel/webhook/endpoint'))return stage==='hook'?new Response('',{status:429}):Response.json(hook);
    throw Error('No delivery requests allowed');
  });
  const config={...env,AI_GROUP_CHANNEL_ACCESS_TOKEN:'Bearer abc+\n123/xyZ=='};
  assert.equal(await checkLine(config,true),'READY');
  assert.equal(requests.length,3);
  assert.equal(requests[0].headers.get('Authorization'),'Bearer abc+123/xyZ==');
  assert.equal(requests[1].url,'https://api.line.me/v2/bot/message/validate/reply');
  const validation=await requests[1].json();
  assert.deepEqual(Object.keys(validation),['messages']);
  assert.deepEqual(validation.messages[0],menuReply());
  assert.deepEqual(validation.messages.slice(2).map(m=>m.contents.type),['bubble','carousel']);
  assert.equal(await checkLine({...config,ENABLE_PAIRING:'false'},true),'MENU_OK_PAIRING_OFF');
  assert.deepEqual((await requests[4].json()).messages[0],menuReply());
  stage='info';assert.equal(await checkLine(env,true),'INFO_401');
  stage='reply';assert.equal(await checkLine(env,true),'REPLY_400');
  stage='hook';assert.equal(await checkLine(env,true),'HOOK_429');
  assert.equal(await checkLine({...env,AI_GROUP_CHANNEL_ACCESS_TOKEN:'…'},true),'BAD_TOKEN_FORMAT');
});
