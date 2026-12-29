import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {stageOpening} from './opening-import.mjs';
import {seed} from './opening-release.mjs';
import {dataForImage} from './report.mjs';

function fixture(t){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(q,p=[])=>sql.prepare(q).all(...p);
  sql.exec("INSERT INTO binding VALUES (1,'group','user','current')");
  const env={DB:{prepare:q=>({bind:(...p)=>({first:()=>query(q,p)[0]})})}};
  const date='2026-06-01',now=Date.parse(date+'T11:00:00Z');
  const market={date,taiex:12345,etf:23,quotes:{'1234':{close:21}}};
  const opening={date,market,benchmark:'2026-05-29',capital:5000,cash:3000,members:2,
    positions:[{ticker:'1234',shares:100,cost:2000}],realized:0,dividends:0,closedCost:0,
    taiexBase:12200,etfBase:22,etfDistributions:0,rate:.003,etfRate:.002};
  opening.history=[{day:date,session:dataForImage(opening,[],market,[],date).session}];
  const body=JSON.stringify({nonce:randomBytes(32).toString('hex'),opening});
  const origin='https://ai-group-ledger.fixture.workers.dev';
  const grant={commitment:createHash('sha256').update(body).digest('hex'),generation:'current',
    until:now+120000,url:origin+'/internal/opening'};
  const send=async (payload=body,ms=now)=>stageOpening(new Request(grant.url,{
    method:'POST',headers:{'content-length':String(Buffer.byteLength(payload)),'content-type':'application/json'},body:payload
  }),env,grant,ms);
  return {send,query,grant,origin};
}
test('only a pinned, fresh opening reaches staging, and replay cannot overwrite it',async t=>{
  const {send,query,grant,origin}=fixture(t);
  assert.equal((await send('{}')).status,403);
  assert.equal((await send(undefined,grant.until)).status,404);
  assert.equal(query('SELECT * FROM opening').length,0);
  assert.equal((await send()).status,201);
  assert.equal((await send()).status,409);
  const [row]=query('SELECT * FROM opening');
  assert.equal(row.enabled,0);
  assert.equal(JSON.parse(row.payload).nonce,undefined);
  await seed(query,origin,'current',row.payload);
  assert.equal(query('SELECT enabled FROM opening')[0].enabled,1);
  assert.equal((await send()).status,409);
  assert.equal(query('SELECT day FROM reports WHERE sent IS NULL AND sending IS NULL')[0].day,'2026-06-01');
  assert.equal(query('SELECT count(*) AS n FROM tickets')[0].n,0);
});
test('changed group or pending transaction prevents snapshot transfer',async t=>{
  const {send,query}=fixture(t);
  query("UPDATE binding SET generation='another'");
  assert.equal((await send()).status,409);
  query("UPDATE binding SET generation='current'");
  query("INSERT INTO tickets(id,generation,message_id,day,data,expires) VALUES('id','current','msg','2026-06-01','{}',100)");
  assert.equal((await send()).status,409);
  assert.equal(query('SELECT * FROM opening').length,0);
});
