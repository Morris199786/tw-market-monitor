import test from 'node:test';
import assert from 'node:assert/strict';
import {handle} from './api.mjs';

const channel='123456',token='test-id-token';
const claims={iss:'https://access.line.me',aud:channel,sub:'test-owner',exp:Date.now()/1000+300};

function fixture(t){
 const owners=[],calls=[];
 const env={LINE_LOGIN_CHANNEL_ID:channel,DB:{
  prepare:query=>({bind:owner=>{
   owners.push(owner);
   assert.match(query,/WHERE owner=\?/);
   return {all:()=>({results:[]})};
  }})
 }};
 const request=new Request('https://example.invalid/api/accounts',{headers:{Authorization:'Bearer '+token}});
 const check=async(reply,status,expected)=>{
  const response=await handle(request,env);
  assert.equal(response.status,status,reply);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),expected,reply);
  if(status!==200)assert.deepEqual(owners,[]);
 };
 let upstream;
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push({url,options});
  return upstream();
 });
 return {calls,owners,env,verify:(reply,status=503,error='LINE verification unavailable')=>{
  upstream=reply;
  return check(reply.toString(),status,status===200?[]:{error});
 }};
}

test('verify the ID token before selecting only the authenticated owner',async t=>{
 const {verify,owners,calls}=fixture(t);
 const timeout=t.mock.method(AbortSignal,'timeout',()=>new AbortController().signal);
 await verify(()=>Response.json(claims),200);
 assert.deepEqual(owners,[claims.sub]);
 assert.equal(calls.length,1);
 const [{url,options}]=calls;
 assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');
 assert.equal(options.method,'POST');
 assert.equal(options.redirect,'manual');
 assert.deepEqual(Object.fromEntries(options.body),{id_token:token,client_id:channel});
 assert.ok(options.signal instanceof AbortSignal);
 assert.equal(timeout.mock.calls[0].arguments[0],8000);
});

test('LINE Verify ID token identifies rejections via error_description, including HTTP 400',async t=>{
 const {verify}=fixture(t);
 for(const error_description of ['Invalid IdToken.','Invalid IdToken Issuer.','IdToken expired.',
  'Invalid IdToken Audience.','Invalid IdToken Nonce.','Invalid IdToken Subject Identifier.']){
  await verify(()=>Response.json({error:'invalid_request',error_description},{status:400}),401,'invalid LINE session');
 }
 await verify(()=>Response.json({error:'invalid_token'},{status:401}),401,'invalid LINE session');
});

test('a verified response must match issuer and audience and be unexpired',async t=>{
 const {verify}=fixture(t);
 for(const invalid of [{iss:'https://example.invalid'},{aud:'999999'},{exp:Date.now()/1000-60}]){
  await verify(()=>Response.json({...claims,...invalid}),401,'invalid LINE identity');
 }
});

test('network, timeout, redirect, rate limit and service errors never force reauthentication',async t=>{
 const {verify}=fixture(t);
 await verify(()=>{throw new Error('private detail '+token)});
 await verify(()=>{throw new DOMException('upstream timeout','TimeoutError')});
 await verify(()=>Response.redirect('https://example.invalid/',302));
 for(const status of [403,408,429,500,502,503,504])
  await verify(()=>Response.json({error:'invalid_token',error_description:'IdToken expired.'},{status}));
});

test('unexpected upstream responses fail closed without echoing details or logging users out',async t=>{
 const {verify}=fixture(t);
 for(const status of [400,401]){
  await verify(()=>Response.json({error:'invalid_client',error_description:token},{status}));
  await verify(()=>Response.json({error:'invalid_request',error_description:'Missing client_id.'},{status}));
  await verify(()=>new Response('private detail '+token,{status}));
 }
 await verify(()=>new Response('not json '+token));
 await verify(()=>Response.json(null));
 for(const bad of [{exp:undefined},{exp:'9999999999'},{aud:[channel]},{iss:null},{sub:''},{sub:{}},{error:'service error'}])
  await verify(()=>Response.json({...claims,...bad}));
});

test('missing channel never sends the token upstream',async t=>{
 const {verify,calls,env}=fixture(t);
 env.LINE_LOGIN_CHANNEL_ID='';
 await verify(()=>Response.json(claims),503,'LINE login not configured');
 assert.equal(calls.length,0);
});
