import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {capture, captureArtifact, publishCompanion} from '../scripts/capture_vcp2_1320.mjs';
import {marginInputsHash} from '../personal/intraday-rank.mjs';
import {recoverMarginPreview, rankFileResponse} from '../personal/rank-files.mjs';
import {DatabaseSync} from 'node:sqlite';

const day = '2026-12-29';
const time = hhmmss => Date.parse(day + 'T' + hhmmss + '+08:00');
const stocks = Object.fromEntries(Array.from({length:20}, (_, i) => [
  String(1000 + i), {market:i % 2 ? 'otc' : 'tse', name:'測試' + i, margin:true,
    cash:true, top10:2, prices:Array(20).fill(100), volumes:Array(19).fill(1000),
    highs:[101,101], lows:[99,99]}
]));
const base = {schema:1, previous:'2026-12-28', date:day, index:Array(20).fill(100), stocks};

// Exercise the production parser and ranker, replacing only transport and time.
function feed(start, filter = row => row) {
  let now = time(start);
  const calls = [];
  const request = async url => {
    const t = new Date(now + 8*3600000).toISOString().slice(11,19);
    const channels = new URL(url).searchParams.get('ex_ch').split('|');
    calls.push({t, channels});
    const msgArray = channels.map(ch => {
      const [ex, c] = ch.slice(0,-3).split('_');
      return filter({ex, c, d:'20261229', t, z:c === 't00' ? '100' : '105',
        v:'1', h:'110', l:'99', u:'110', a:'105', b:'104', y:'100'});
    }).filter(Boolean);
    return {ok:true, json:async () => ({rtcode:'0000', msgArray})};
  };
  return {clock:() => now, pause:async ms => { now += ms; }, request, calls};
}

test('warm, prepare, refresh trades and verify the public archive contract', async () => {
  const source = feed('13:04:52', row => {
    if (row.c === '1000') row.z = row.t === '13:05:00' ? '109' : '-';
    if (row.c === '1001' && row.t >= '13:20:00') row.z = '110';
    return row;
  });
  const result = await capture(base, source);
  assert.deepEqual(source.calls.filter(c => c.t < '13:19:00').map(c => c.t),
    Array.from({length:14}, (_,i) => '13:' + String(i+5).padStart(2,'0') + ':00'));
  assert.ok(source.calls.some(c => c.t.startsWith('13:19')));
  assert.ok(result.updated_at.startsWith(day+'T13:20:'));
  assert.equal(Date.parse(result.updated_at), Math.floor(source.clock()/1000)*1000);
  assert.equal(result.next_trading_day, '2026-12-30');
  assert.equal(result.covered, 20);
  assert.equal(result.top5[0].ticker, '1001');
  assert.equal(result.top5[0].limit_up, true);
  assert.equal(result.top5[1].quote_time, day+'T13:05:00+08:00');
  execFileSync('python3', ['-B','-c', [
    'import json,sys',
    'from scripts.sync_top5_1320 import validate',
    'validate(json.loads(sys.argv[1]), "margin", "2026-12-29", "2026-12-29")',
  ].join('\n'), JSON.stringify(result)], {timeout:5000, stdio:'ignore'});
});

test('retry fills a gap at exactly 95% without filling a bid-only quote', async () => {
  const source = feed('13:20:00', row => {
    if (row.c === '1000' || (row.c === '1001' && row.t < '13:21:00')) row.z = '-';
    return row;
  });
  const result = await capture(base, source);
  assert.equal(result.covered, 19);
  assert.equal(result.universe, 20);
  assert.ok(result.updated_at.includes('T13:21:'));
  assert.ok(!result.top5.some(r => r.ticker === '1000'));
});

test('reject off-date, future, stale, missing index and insufficient prints', async () => {
  for (const change of [{d:'20261228'}, {t:'13:21:59'}, {t:'13:00:00'}, {z:'-'}]) {
    await assert.rejects(capture(base, feed('13:21:00', row =>
      row.c === '1000' || row.c === '1001' ? {...row,...change} : row)), /No complete/);
  }
  await assert.rejects(capture(base, feed('13:19:00', row =>
    row.c === 't00' && row.t >= '13:20:00' ? null : row)), /No complete/);
});

test('refuse stale bases, late runs and a request finishing after the cutoff', async () => {
  const source = feed('13:22:00');
  await assert.rejects(capture({...base, previous:'2026-12-24'}, source), /history/);
  await assert.rejects(capture({...base, date:'2026-12-30'}, source), /history/);
  await assert.rejects(capture(base, source), /No complete/);
  assert.equal(source.calls.length, 0);
  const late = feed('13:21:20');
  await assert.rejects(capture(base, {...late, request:async url => {
    const response = await late.request(url);
    await late.pause(41000);
    return response;
  }}), /No complete/);
});

async function archiveFixture(t) {
  const data = await mkdtemp(join(tmpdir(), 'vcp2-publish-'));
  t.after(() => rm(data,{recursive:true,force:true}));
  const dir = join(data,'history','top5-1320',day);
  const publicFile = 'vcp2_top5_1320.json';
  const publish = snapshot => execFileSync('python3', ['-B','-c', [
    'import sys,json',
    'from pathlib import Path',
    'from scripts.sync_top5_1320 import publish, validate',
    'snap=json.loads(sys.argv[2])',
    'validate(snap,"margin","2026-12-29","2026-12-29")',
    'publish(Path(sys.argv[1]),"margin",snap)'
  ].join('\n'), data, JSON.stringify(snapshot)], {timeout:5000,stdio:'ignore'});
  const read = async path => JSON.parse(await readFile(path,'utf8'));
  return {data, publish, latest:()=>read(join(data,publicFile)),
    archive:()=>read(join(dir,publicFile)), companion:()=>read(join(dir,'vcp2_m7_1320.json'))};
}

test('backup publishes a separate M7 artifact without changing the public schema', async t => {
  const target = await archiveFixture(t);
  const artifact = await captureArtifact(base,feed('13:20:00'));
  assert.equal(artifact.inputs_sha256,await marginInputsHash(base));
  await assert.rejects(publishCompanion(target.data,day,artifact),{code:'ENOENT'});
  target.publish(artifact.snapshot);
  assert.equal(await publishCompanion(target.data,day,artifact),'created');
  assert.deepEqual(await target.companion(),artifact);
  assert.deepEqual(await target.archive(),artifact.snapshot);
  assert.deepEqual(await target.latest(),artifact.snapshot);
  // Read the exact file produced through the Python archive + Node publisher.
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE rank_base(id,session,payload); CREATE TABLE rank_1320_files(session,mode,payload,PRIMARY KEY(session,mode))');
  db.prepare('INSERT INTO rank_base VALUES(1,?,?)').run(day,JSON.stringify(base));
  const env={DB:{prepare(sql){
    const q=db.prepare(sql);
    return {bind:(...args)=>({first:()=>q.get(...args),run:()=>q.run(...args)})};
  }}};
  const now=time('13:22:00');
  const restored=await recoverMarginPreview(env,{scheduledTime:now,clock:()=>now,
    request:async()=>Response.json(await target.companion())});
  assert.equal(restored.status,'restored');
  const response=await rankFileResponse(new Request('https://example.org/api/vcp2_top5_1320.json'),env,now);
  assert.deepEqual(await response.json(),await target.latest());
  const changed=structuredClone(base);
  changed.stocks['1000'].prices[0]++;
  const conflict={...artifact,inputs_sha256:await marginInputsHash(changed)};
  assert.notEqual(conflict.inputs_sha256,artifact.inputs_sha256);
  assert.equal(await publishCompanion(target.data,day,conflict),'preserved');
  assert.deepEqual(await target.companion(),artifact);
});

test('a concurrent winner with the same tickers must not get our fingerprint', async t => {
  const artifact = await captureArtifact(base,feed('13:20:00'));
  const other = structuredClone(artifact.snapshot);
  other.top5[0].score -= 0.01;
  const retried = await archiveFixture(t);
  retried.publish(other);
  retried.publish(artifact.snapshot);
  assert.equal(await publishCompanion(retried.data,day,artifact),'different-archive');
  assert.deepEqual(await retried.archive(),other);
  assert.deepEqual(await retried.latest(),other);
  await assert.rejects(retried.companion(),{code:'ENOENT'});
});

test('wrong day, failed capture or missing fingerprint cannot create an M7 file', async t => {
  const target = await archiveFixture(t);
  const artifact = await captureArtifact(base,feed('13:20:00'));
  target.publish(artifact.snapshot);
  await assert.rejects(publishCompanion(target.data,'2026-12-30',artifact),/Invalid M7/);
  await assert.rejects(publishCompanion(target.data,day,{snapshot:artifact.snapshot}),/Invalid M7/);
  await assert.rejects(publishCompanion(target.data,day,{...artifact,
    snapshot:{...artifact.snapshot,status:'unavailable'}}),/Invalid M7/);
  await assert.rejects(captureArtifact(base, feed('13:20:00',()=>null)),/No complete/);
  await assert.rejects(target.companion(),{code:'ENOENT'});
});
