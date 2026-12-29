import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {approvalReadiness,upgradePairRequests} from './pairing.mjs';
import {handleEvent} from './worker.mjs';

function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE pair_requests(code TEXT PRIMARY KEY,group_id TEXT NOT NULL,
    actor TEXT NOT NULL,expires INTEGER NOT NULL,event_id TEXT NOT NULL UNIQUE)`);
  db.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(q,p=[])=>db.prepare(q).all(...p);
  const DB={prepare:q=>({first:()=>query(q)[0]??null,bind:(...p)=>({first:()=>query(q,p)[0]??null,run:()=>query(q,p)})})};
  const legacy=(code,ms)=>query('INSERT INTO pair_requests(code,group_id,actor,expires,event_id) VALUES(?,?,?,?,?)',
    [code,'group','operator',ms+600000,crypto.randomUUID()]);
  return {DB,legacy,query};
}
const minute=60000;

test('upgrade honors original issuance for pending v6 codes even after ten minutes, once only',async t=>{
  const {DB,legacy,query}=fixture(t);
  const t0=Date.now(),rollout=t0+25*minute;
  legacy('AAAA1111',t0);
  legacy('BBBB2222',t0+4*minute);
  legacy('CCCC3333',rollout-120*minute);
  await upgradePairRequests(query,rollout);
  legacy('DDDD4444',rollout+1); // old Worker still serving during deployment
  const env={DB,AI_GROUP_APPROVAL_CODE:' aaaa1111 '};
  const call=async(text,time,userId='operator')=>handleEvent(DB,{source:{type:'group',groupId:'group',userId},
    type:'message',message:{type:'text',text},timestamp:time,webhookEventId:crypto.randomUUID(),replyToken:'demo'},time,true,env);
  await call('申請綁定',rollout+2);
  await upgradePairRequests(query,rollout+minute);
  await upgradePairRequests(query,t0+100*minute);
  const rows=query('SELECT issued_at,expires FROM pair_requests ORDER BY issued_at');
  assert.deepEqual(rows.map(r=>r.issued_at),[t0,t0+4*minute,rollout+1,rollout+2]);
  for(const row of rows)assert.equal(row.expires,row.issued_at+120*minute);
  const deadline=t0+120*minute;
  assert.equal(await approvalReadiness(env,deadline-1),'READY_FIRST');
  assert.equal(await approvalReadiness(env,deadline),'READY');
  assert.equal(await approvalReadiness({...env,AI_GROUP_APPROVAL_CODE:'BBBB2222'},deadline-1),'READY_MATCH');
  assert.equal(query('SELECT * FROM binding').length,0);
  assert.match((await call('確認綁定',deadline-2,'other')).text,/不符/);
  assert.match((await call('確認綁定',deadline-1)).text,/已綁定/);
  assert.equal(await approvalReadiness(env,deadline-1),'READY');
  assert.equal(query('SELECT * FROM tickets').length,0);
});

test('upgrade skips stale codes and never changes an active binding',async t=>{
  const {legacy,query}=fixture(t);
  const now=Date.now();
  legacy('FFFF1111',now-120*minute);
  await upgradePairRequests(query,now);
  assert.ok(query('SELECT expires FROM pair_requests')[0].expires<=now);
  legacy('EEEE1111',now-15*minute);
  query("INSERT INTO binding VALUES(1,'existing','owner','v1')");
  await upgradePairRequests(query,now);
  assert.equal(query('SELECT COUNT(*) AS n FROM pair_requests WHERE expires>?',[now])[0].n,0);
  assert.equal(query('SELECT generation FROM binding')[0].generation,'v1');
});
