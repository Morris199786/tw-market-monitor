import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {handle} from './api.mjs';

function fixture(t) {
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
 sql.exec(`ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0;
  INSERT INTO accounts(id,owner,label,mode,tracking,state,archived) VALUES
   ('cash','me','A','cash','manual','{}',0), ('margin','me','B','margin','manual','{}',0),
   ('fake','me','C','cash','paper','{}',0), ('old','me','D','margin','manual','{}',1),
   ('other','another','E','cash','manual','{}',0);
  INSERT INTO intraday_preferences VALUES('cash',1);`);
 const DB={prepare(query){
  const stmt=sql.prepare(query);
  return {bind:(...params)=>({first:()=>stmt.get(...params),run:()=>({meta:stmt.run(...params)})})};
 }};
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');
  return Response.json({iss:'https://access.line.me',aud:'local',sub:'me',exp:Date.now()/1000+300});
 });
 const env={DB,LINE_LOGIN_CHANNEL_ID:'local',ENABLE_INTRADAY_PUSH:'true'};
 async function call(id,data,expected=200,route='rank-notifications'){
  const req=new Request('https://example.test/api/accounts/'+id+'/'+route,{
   headers:{authorization:'Bearer test'},method:data===undefined?'GET':'POST',body:JSON.stringify(data)
  });
  const response=await handle(req,env),result=await response.json();
  assert.equal(response.status,expected,JSON.stringify(result));
  return result;
 }
 return {sql,env,call};
}

test('ranking starts off even for stop subscribers and stays independent of both accounts and plan notifications',async t=>{
 const {sql,env,call}=fixture(t);
 assert.deepEqual(await call('cash'),{enabled:false,ready:true});
 assert.deepEqual(await call('margin',{enabled:true}),{enabled:true,ready:true});
 assert.equal((await call('cash')).enabled,false);
 assert.equal((await call('margin')).enabled,true);
 assert.equal((await call('cash',undefined,200,'intraday-notifications')).enabled,true);
 assert.equal((await call('margin',undefined,200,'intraday-notifications')).enabled,false);
 assert.equal((await call('margin',{enabled:false})).enabled,false);
 env.ENABLE_INTRADAY_PUSH='false';
 assert.deepEqual(await call('cash',{enabled:true}),{enabled:true,ready:false});
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM accounts WHERE enabled OR revision<>0').get().n,0);
});

test('only active manual accounts owned by the authenticated user may read or save rank preferences',async t=>{
 const {call,sql}=fixture(t);
 for(const [id,status] of [['fake',400],['old',409],['other',404]]){
  await call(id,undefined,status);
  await call(id,{enabled:true},status);
 }
 for(const data of [null,{}, {enabled:'true'}, {enabled:1}])await call('cash',data,400);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM rank_preferences').get().n,0);
});

test('archiving an account during an in-flight ranking opt-in prevents the write',async t=>{
 const {call,sql,env}=fixture(t),prepare=env.DB.prepare;
 env.DB.prepare=query=>{
  if(query.startsWith('INSERT INTO rank_preferences'))sql.exec("UPDATE accounts SET archived=1 WHERE id='margin'");
  return prepare(query);
 };
 await call('margin',{enabled:true},409);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM rank_preferences').get().n,0);
});
