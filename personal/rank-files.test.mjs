import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {captureRankFiles,rankFileResponse} from './rank-files.mjs';
import worker,{scheduledTask} from './worker.mjs';

const day='2026-12-24', start=Date.parse(day+'T13:20:00+08:00');
const path=mode=>(mode==='cash'?'cash':'vcp2')+'_top5_1320.json';
function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  // No accounts, preferences, LINE keys or deliveries are necessary.
  db.exec(readFileSync(new URL('./intraday-schema.sql',import.meta.url),'utf8'));
  const env={ENABLE_INTRADAY_PUSH:'false',DB:{prepare(sql){
    const q=db.prepare(sql);
    return {bind:(...args)=>({all:()=>({results:q.all(...args)}),first:()=>q.get(...args),run:()=>q.run(...args)})};
  }}};
  const base={schema:1,previous:'2026-12-23',date:day,index:Array(20).fill(100),stocks:{}};
  const stocks=new Map();
  for(let i=0;i<7;i++){
    const ticker=String(2300+i);
    base.stocks[ticker]={name:'範例'+i,cash:i!==6,margin:true,market:'tse',top10:i?2:0,
      prices:Array(20).fill(100),volumes:Array(19).fill(1000),highs:[101,101],lows:[98,98]};
    stocks.set(ticker,{price:104+i,volume:2000,high:104+i,low:101,time:start-40000});
  }
  const save=()=>db.prepare('INSERT OR REPLACE INTO rank_base VALUES(1,?,?)').run(day,JSON.stringify(base));
  save();
  let now=start-60000, calls=0;
  const capture=(offset,opts={})=>{
    now=start+offset;
    return captureRankFiles(env,{scheduledTime:now,clock:()=>now,pause:async ms=>{now+=ms},
      quoteLoader:async()=>{calls++;return {stocks,index:100}},...opts});
  };
  const read=(mode,offset=0,history='',method='GET')=>rankFileResponse(new Request(
    'https://example.org/api/'+(history?'history/top5-1320/'+history+'/':'')+path(mode),{method}
  ),env,start+offset);
  return {env,base,save,capture,read,stocks,count:()=>calls};
}

test('production cron routes the early slot only to files and keeps the other slots',()=>{
  const cron=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8')).triggers.crons[0];
  assert.equal(cron,'19,20,30 0,5 * * MON-FRI');
  for(const [time,expected] of [['00:19','skip'],['00:20','skip'],['00:30','morning'],
      ['05:19','rank-files'],['05:20','intraday'],['05:30','skip']]){
    assert.equal(scheduledTask({cron,scheduledTime:Date.parse(day+'T'+time+':00Z')}),expected);
  }
});

test('early MIS batches, one snapshot per model, embargo on both paths, no recapture',async t=>{
  const {capture,read,stocks,count}=setup(t);
  let requests=0;
  const status=await capture(-60000,{quoteLoader:undefined,request:async url=>{
    requests++;
    assert.equal(new URL(url).hostname,'mis.twse.com.tw');
    const common={d:'20261224',ex:'tse',t:'13:19:20'};
    const rows=[{...common,c:'t00',z:'100'}];
    for(const [c,q] of stocks) rows.push({...common,c,z:String(q.price),v:'2',h:q.high,l:q.low,
      u:c==='2305'?'109':c==='2306'?'111':'-'});
    if(requests===2){
      for(const row of rows)row.t='13:19:48';
      rows.find(row=>row.c==='2305').z='-';
    }
    return Response.json({msgArray:rows});
  }});
  assert.equal(requests,2);
  assert.equal(status.cash,'ok');
  assert.equal(status.margin,'ok');
  for(const mode of ['cash','margin']){
    const before=await (await read(mode,-1)).json();
    assert.equal(before.status,'pending');
    assert.deepEqual(before.top5,[]);
    assert.equal((await read(mode,-1,day)).status,404);
    const res=await read(mode);
    assert.equal(res.headers.get('Cache-Control'),'no-store');
    const data=await res.json();
    assert.equal(data.as_of_date,day);
    assert.equal(data.next_trading_day,'2026-12-28');
    assert.equal(data.model,mode==='cash'?'F-H2.5':'VC-P2');
    assert.equal(data.price_mode,'intraday_preview');
    assert.equal(data.covered,data.universe);
    assert.deepEqual(data.top5.map(q=>q.rank),[1,2,3,4,5]);
    const first=data.top5[0];
    assert.equal(first.ticker,mode==='cash'?'2305':'2306');
    assert.equal(first.limit_up,mode==='cash');
    assert.equal(first.price,first.close);
    assert.equal(first.quote_time,day+(mode==='cash'?'T13:19:20':'T13:19:48')+'+08:00');
    assert.equal(data.top5.at(-1).limit_up,null);
    assert.deepEqual(await (await read(mode,0,day)).json(),data);
    assert.deepEqual(await (await read(mode,86400000)).json(),data);
    assert.equal((await read(mode,0,'','POST')).status,405);
    assert.equal(await (await read(mode,0,'','HEAD')).text(),'');
  }
  assert.equal((await capture(0)).complete,true);
  assert.equal(count(),0);
});

test('missing-only recovery never modifies published data, even after a price change',async t=>{
  const {capture,read,stocks}=setup(t);
  const margin=stocks.get('2306');
  stocks.delete('2306');
  const early=await capture(-60000);
  assert.equal(early.cash,'ok');
  assert.equal(early.margin,'retry');
  const original=await (await read('cash')).json();
  assert.equal((await (await read('margin')).json()).status,'pending');
  stocks.set('2306',margin);
  stocks.get('2305').price=102;
  assert.equal((await capture(5000)).margin,'ok');
  assert.deepEqual(await (await read('cash',10000)).json(),original);
  assert.equal((await (await read('margin',10000)).json()).status,'ok');
});

test('stale base, partial quotes, very late start and no scheduled event cannot invent candidates',async t=>{
  const {capture,read,base,save,count,stocks}=setup(t);
  base.previous='2026-12-22';
  save();
  await capture(-60000);
  assert.equal((await (await read('cash',121000)).json()).status,'unavailable');
  assert.equal((await capture(0)).cash,'unavailable');
  assert.equal(count(),0);
  assert.deepEqual((await (await read('cash',1000,day)).json()).top5,[]);
  base.previous='2026-12-23';
  save();
  stocks.clear();
  assert.equal((await capture(0)).margin,'unavailable');
  assert.equal(count(),1);
  await capture(0,{clock:()=>start+200000});
  assert.equal(count(),1);
});

test('holidays, future history and non-file paths stay closed, valid zero picks stay distinct',async t=>{
  const {env,capture,read,count,stocks}=setup(t);
  assert.equal((await capture(86400000)).inactive,true);
  assert.equal((await capture(600000)).inactive,true);
  assert.equal(count(),0);
  assert.equal((await read('cash',0,'2026-12-28')).status,404);
  assert.equal(rankFileResponse(new Request('https://example.org/api/other'),env),null);
  for(const q of stocks.values())q.price=101;
  await capture(0,{quoteLoader:async()=>({index:130,stocks})});
  const file=await (await read('cash')).json();
  assert.equal(file.status,'ok');
  assert.deepEqual(file.top5,[]);
  const next=await (await read('cash',4*86400000)).json();
  assert.equal(next.as_of_date,'2026-12-28');
  assert.equal(next.status,'pending');
});

test('Worker cron and public routes work together without a subscription, including a missed early job',async t=>{
  const cron=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8')).triggers.crons[0];
  let now,requests=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async url=>{
    requests.push(new URL(url).hostname);
    const rows=[{ex:'tse',c:'t00',z:100}];
    for(let i=0;i<7;i++)rows.push({ex:'tse',c:String(2300+i),z:104+i,h:111,l:101,v:3});
    return Response.json({msgArray:rows.map(q=>({...q,d:'20261224',t:now<start?'13:19:49':'13:20:00'}))});
  });
  for(const early of [true,false]){
    const {env}=setup(t);
    requests=[];
    const run=async scheduledTime=>{
      const tasks=[];
      await worker.scheduled({cron,scheduledTime},env,{waitUntil:p=>tasks.push(p)});
      await Promise.all(tasks);
    };
    const read=async file=>(await worker.fetch(new Request('https://example.org/api/'+file),env)).json();
    now=start-10000;
    if(early)await run(start-60000);
    assert.equal((await read(path('cash'))).status,'pending');
    now=start;
    assert.equal((await read(path('margin'))).status,early?'ok':'pending');
    await run(start);
    for(const mode of ['cash','margin']){
      const latest=await read(path(mode));
      assert.equal(latest.status,'ok');
      assert.equal(latest.top5.length,5);
      assert.deepEqual(latest,await read('history/top5-1320/'+day+'/'+path(mode)));
    }
    assert.deepEqual(requests,['mis.twse.com.tw']);
  }
});
