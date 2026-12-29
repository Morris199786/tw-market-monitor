import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {syncOtc} from './sync-otc.mjs';

const through='2026-12-29';
const snapshot=rows=>({schema:1,source:'TPEx indexSummary date-verified closing price index',rows});
const archive=snapshot({'2026-11-30':303.09,'2026-12-04':317.90,'2026-12-28':288.87});
const complete={...archive,rows:{...archive.rows,[through]:300.75,'2026-12-30':314}};
function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const query=(sql,args=[])=>({results:db.prepare(sql).all(...args)});
  const levels=()=>Object.fromEntries(query('SELECT * FROM otc_index_close').results.map(r=>[r.session,r.level]));
  return {db,query,levels};
}
function report(){
  return {date:'20261201',stat:'ok',tables:[{
    date:'20261201',title:'日成交量值指數',fields:['日期','成交張數','櫃買指數','漲/跌'],
    totalCount:4,data:[['115/12/04','48,999',317.90,-7.02],['115/12/28','49,100',288.87,-1.35],
      ['115/12/29','49,200','300.75',11.88],['115/12/30','49,300',314,13.25]]
  }]};
}

test('first run creates only an index table, clips future rows, replays idempotently and corrects changed levels',async t=>{
  const {db,query,levels}=fixture(t);
  let calls=0;
  const noNetwork=async()=>{calls++;throw Error('Unexpected network')};
  const run=s=>syncOtc(query,s,through,noNetwork);
  assert.deepEqual(await run(complete),{through,count:4,latest:through,usedFallback:false});
  assert.deepEqual(levels(),{...archive.rows,[through]:300.75});
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name),['otc_index_close']);
  await run(complete);
  await run(archive); // The official monthly fallback was previously saved.
  assert.equal(db.prepare('SELECT total_changes() n').get().n,4);
  await run(snapshot({...complete.rows,'2026-12-28':289}));
  assert.equal(db.prepare('SELECT total_changes() n').get().n,5);
  assert.equal(levels()['2026-12-28'],289);
  assert.equal(calls,0);
});

test('official ROC monthly rows supplement exact sessions by column name, leaving gaps alone',async t=>{
  const {query,levels}=fixture(t);
  let url;
  const result=await syncOtc(query,archive,through,async target=>{url=target;return Response.json(report())});
  assert.equal(url,'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingIndex?date=2026%2F12%2F01&response=json');
  assert.deepEqual(result,{through,count:4,latest:through,usedFallback:true});
  assert.deepEqual(levels(),{...archive.rows,[through]:300.75});
});

test('bad schema, invalid session, untrusted source and invalid price cannot create an index row',async()=>{
  const fail=async()=>{throw Error('Unexpected query')};
  for(const bad of [{...complete,schema:2},{...complete,source:'unverified'},snapshot([]),
    snapshot({'2026-02-29':55}),snapshot({'2026-12-27':80}),snapshot({'2026/12/04':70}),
    ...[null,'3',0,true,NaN,Infinity,-1].map(x=>snapshot({[through]:x}))])
    await assert.rejects(syncOtc(fail,bad,through),/Invalid TPEx/);
  await assert.rejects(syncOtc(fail,complete,'20261229'),/Invalid TPEx session/);
});

test('mismatched months, total returns, duplicates and conflicting levels fail before any write',async t=>{
  const {query,levels}=fixture(t);
  for(const damage of [(r,t)=>r.date='20261101',(r,t)=>t.date='20261101',(r,t)=>t.totalCount=6,
    (r,t)=>t.fields[2]='櫃買報酬指數',(r,t)=>t.data[1][0]='115/11/30',(r,t)=>t.data[1][2]=0,
    (r,t)=>t.data[1][0]='115/12/04',(r,t)=>t.data[0][2]=591.43]){
    const data=report();damage(data,data.tables[0]);
    await assert.rejects(syncOtc(query,archive,through,async()=>Response.json(data)),/TPEx/);
    assert.deepEqual(levels(),{});
  }
});

test('missing or unavailable latest quote stays absent and a failed database write cannot pass readback',async t=>{
  const {query,levels}=fixture(t);
  const early=report();early.tables[0].totalCount=2;early.tables[0].data.length=2;
  for(const fetcher of [async()=>new Response('',{status:503}),async()=>{throw Error('offline')},async()=>Response.json(early)]){
    const result=await syncOtc(query,archive,through,fetcher);
    assert.equal(result.latest,'2026-12-28');
    assert.deepEqual(levels(),archive.rows);
  }
  const lostWrite=(sql,args)=>sql.startsWith('INSERT')?{results:[]}:query(sql,args);
  await assert.rejects(syncOtc(lostWrite,complete,through),/readback mismatch/);
});
