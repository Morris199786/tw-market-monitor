import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build,dataForImage,render,reportClock} from './report.mjs';
import worker from './worker.mjs';
const day='2026-06-03',now=Date.parse(day+'T15:00:00+08:00');
const opening={date:'2026-06-01',benchmark:'2026-05-29',capital:12000,members:3,cash:10000,
  positions:[{ticker:'1234',shares:100,cost:2000}],realized:0,dividends:0,closedCost:0,
  rate:0.01,etfRate:0.002,taiexBase:25000,etfBase:20,etfDistributions:0.1};
const market={date:day,quotes:{1234:{name:'範例甲',close:25},'00001A':{close:15}},taiex:26000,etf:21};
const buy={action:'buy',day,data:{ticker:'00001A',shares:100,amount:1000}};

test('daily image uses net cash once, separate ETF costs and a distribution-adjusted benchmark',()=>{
  const {table,session}=dataForImage(opening,[buy],market,[],day);
  assert.equal(table.cash,9000);
  assert.equal(table.equity,12972);
  assert.deepEqual(table.positions.map(p=>p[5]),[475,497]);
  assert.equal(session[5],21.1);
  assert.equal(session[6],5.5);
  assert.equal(table.totals[2][5],32.4);
  assert.equal(session[4],8.1);
  assert.throws(()=>dataForImage({...opening,etfRate:undefined},[buy],market,[],day));
});

test('mock group with an approved opening produces a dated PNG, stable on retry, inaccessible after unlink',async t=>{
  const s=new DatabaseSync(':memory:');t.after(()=>s.close());
  s.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(q,p=[])=>s.prepare(q).all(...p);
  const DB={prepare(q){return {bind(...p){return {first:()=>query(q,p)[0]}}}}};
  const options={query,marketData:()=>market,day,now};
  assert.match(await build(options),/waiting/);
  query("INSERT INTO binding VALUES(1,'room','operator','generation')");
  query("INSERT INTO opening VALUES('generation',?,1)",[JSON.stringify(opening)]);
  assert.match(await build({...options,marketData:()=>null}),/not ready/);
  assert.equal(query('SELECT * FROM reports').length,0);
  assert.equal(await build(options),'report ready');
  const first=query('SELECT key,retry_key FROM reports')[0];
  assert.equal(await build({...options,makePNG:()=>assert.fail()}),'report ready');
  assert.deepEqual(query('SELECT key,retry_key FROM reports')[0],first);
  const get=()=>worker.fetch(new Request('https://example.invalid/reports/'+day+'/'+first.key+'.png'),{DB});
  // Give the synthetic URL a fresh lifetime without changing the report date.
  query('UPDATE reports SET expires=?',[Date.now()+60000]);
  const response=await get();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Content-Type'),'image/png');
  assert.ok((await response.arrayBuffer()).byteLength>10000);
  query("DELETE FROM binding");
  assert.equal((await get()).status,404);
});

test('a newer ticket or a first delivery claim prevents stale overwrite',async t=>{
  const s=new DatabaseSync(':memory:');t.after(()=>s.close());
  s.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(q,p=[])=>s.prepare(q).all(...p);
  query("INSERT INTO binding VALUES(1,'room','operator','v')");
  query("INSERT INTO opening VALUES('v',?,1)",[JSON.stringify(opening)]);
  const options={query,marketData:()=>market,day,now,makePNG:()=>Buffer.from('fixture')};
  assert.equal(await build({...options,makePNG:()=>{
    query("INSERT INTO tickets VALUES('a','v','msg',?,?,0,'buy',?,'event')",[day,JSON.stringify(buy.data),now]);
    return Buffer.from('fixture');
  }}),'inputs changed');
  assert.equal(await build(options),'report ready');
  const [r]=query('SELECT stamp,key FROM reports');
  assert.equal(r.stamp,1);
  query('UPDATE reports SET sending=?',[now]);
  assert.match(await build(options),/started/);
  assert.equal(query('SELECT key FROM reports')[0].key,r.key);
});

test('backup checks prepare after 14:30 Taipei, target 15:00 and stop at 19:00',()=>{
  const check=minute=>reportClock(now+minute*60000);
  assert.equal(check(-31),null);
  for(const m of [-30,-10,-4,0,1,230,239])assert.deepEqual(check(m),{day,deliverAt:now});
  assert.equal(check(240),null);
  assert.equal(reportClock(Date.parse('2026-06-06T15:00:00+08:00')),null);
});
