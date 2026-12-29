import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {marginInputsHash} from './intraday-rank.mjs';
import {captureRankFiles,rankFileResponse,recoverMarginPreview} from './rank-files.mjs';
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
  assert.equal(cron,'0-24,30 0,5 * * MON-FRI');
  for(const [time,expected] of [['00:01','skip'],['05:00','rank-warm'],['05:18','rank-warm'],['05:21','rank-files'],['05:22','rank-recovery'],['05:23','rank-recovery'],['05:24','rank-recovery'],['00:23','skip'],['00:19','skip'],['00:20','skip'],['00:30','morning'],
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
    const common={d:'20261224',ex:'tse',t:'13:19:04'};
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
    assert.equal(first.quote_time,day+(mode==='cash'?'T13:19:04':'T13:19:48')+'+08:00');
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

test('13:20 can complete two individually insufficient batches without publishing partial prices',async t=>{
  const {capture,read,env,stocks}=setup(t);
  // Run both cron paths through the real quote loader, with an index outage
  // and a temporarily missing execution in the preparation minute.
  const request=async url=>{
    const channels=new URL(url).searchParams.get('ex_ch').split('|');
    const common={d:'20261224',ex:'tse',t:'13:19:03'};
    const rows=[{...common,c:'t00',z:'-'}];
    for(const [c,q] of stocks)if(channels.includes('tse_'+c+'.tw')){
      rows.push({...common,c,z:c==='2300'?'-':q.price,v:'2',h:q.high,l:q.low});
    }
    return Response.json({msgArray:rows});
  };
  const early=await capture(-60000,{quoteLoader:undefined,request});
  assert.equal(early.cash,'retry');
  assert.equal(early.margin,'retry');
  for(const mode of ['cash','margin']){
    const waiting=await (await read(mode)).json();
    assert.equal(waiting.status,'pending');
    assert.deepEqual(waiting.top5,[]);
    assert.equal((await read(mode,1000,day)).status,404);
  }
  const batches=[];
  const late=await capture(5000,{quoteLoader:undefined,request:async url=>{
    batches.push(new URL(url).searchParams.get('ex_ch').split('|'));
    const common={d:'20261224',ex:'tse',t:'13:20:04'};
    return Response.json({msgArray:[{...common,c:'t00',z:100},{...common,c:'2300',z:104,v:2,h:104,l:101}]});
  }});
  assert.deepEqual(batches,[['tse_t00.tw','tse_2300.tw']]);
  for(const mode of ['cash','margin']){
    assert.equal(late[mode],'ok');
    const data=await (await read(mode,6000)).json();
    assert.equal(data.covered,data.universe);
    assert.equal(data.top5.length,5);
    assert.equal(data.top5[0].quote_time,day+'T13:19:03+08:00');
    assert.equal(data.updated_at,day+'T13:20:05+08:00');
  }
  assert.equal(rankFileResponse(new Request('https://example.org/api/rank_1320_samples'),env),null);
});

test('a corrupt preparation batch cannot block a fresh complete 13:20 capture',async t=>{
  const {env,capture,read,stocks}=setup(t);
  await env.DB.prepare("INSERT INTO rank_1320_samples VALUES(1,?,?)").bind(day,'{"stocks":42}').run();
  const common={d:'20261224',ex:'tse',t:'13:20:01'};
  const rows=[{...common,c:'t00',z:100}];
  for(const [c,q] of stocks)rows.push({...common,c,z:q.price,v:2,h:q.high,l:q.low});
  await capture(3000,{quoteLoader:undefined,request:async()=>Response.json({msgArray:rows})});
  for(const mode of ['cash','margin'])assert.equal((await (await read(mode,5000)).json()).status,'ok');
});

test('warm ticks only collect real executions, silent even with LINE enabled, and feed the 13:19 capture',async t=>{
  const {env,read}=setup(t);
  const cron=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8')).triggers.crons[0];
  let now=start-20*60000+2000;
  const requests=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async url=>{
    const req=new URL(url),channels=req.searchParams.get('ex_ch').split('|');
    requests.push([req.hostname,channels]);
    return Response.json({msgArray:channels.map(ch=>{
      const c=ch.slice(4,-3),index=c==='t00',n=Number(c)-2300;
      const traded=now<start-120000?n<4:n>=4;
      return {ex:'tse',d:'20261224',t:new Date(now+28800000).toISOString().slice(11,19),
        c,z:index?100:traded?104+n:'-',v:4,h:111,l:101,u:111,y:103};
    })});
  });
  const run=async ms=>{
    const tasks=[];
    const result=await worker.scheduled({cron,scheduledTime:ms},{...env,ENABLE_INTRADAY_PUSH:'true'},{waitUntil:p=>tasks.push(p)});
    assert.equal(tasks.length,0);
    return result;
  };
  assert.equal((await run(start-20*60000)).sampled,4);
  now=start-120000+1000;
  assert.equal((await run(start-120000)).sampled,7);
  assert.equal((await run(start-180000)).inactive,true);
  assert.equal((await read('cash',-1,day)).status,404);
  assert.equal((await (await read('margin')).json()).status,'pending');
  now=start-9000;
  const ready=await run(start-60000);
  assert.equal(ready.cash,'ok');
  assert.equal(ready.margin,'ok');
  assert.deepEqual(requests.map(r=>r[0]),Array(3).fill('mis.twse.com.tw'));
  assert.deepEqual(requests[2][1],['tse_t00.tw']);
  const data=await (await read('margin')).json();
  assert.equal(data.covered,7);
  assert.equal(data.top5.length,5);
  now=start+62000;
  assert.equal((await run(start+60000)).complete,true);
  assert.equal(requests.length,3);
});

test('13:21 repairs an unavailable pool only, never publishes late or on a holiday',async t=>{
  const {capture,read,stocks,count}=setup(t);
  const last=stocks.get('2306');
  stocks.delete('2306');
  assert.equal((await capture(2000)).margin,'unavailable');
  const original=await (await read('cash',3000)).json();
  stocks.set('2306',last);
  stocks.get('2305').price=101;
  assert.equal((await capture(62000)).margin,'ok');
  assert.deepEqual(await (await read('cash',63000)).json(),original);
  assert.equal((await (await read('margin',63000)).json()).covered,7);
  assert.equal((await capture(92000)).inactive,true);
  assert.equal((await capture(86400000-600000)).inactive,true);
  assert.equal(count(),2);
});

async function archive(t){
  const {capture,read,base}=setup(t);
  assert.equal((await capture(0)).margin,'ok');
  const snapshot=await (await read('margin')).json();
  assert.equal(snapshot.top5.length,5);
  return {inputs_sha256:await marginInputsHash(base),snapshot};
}

test('scheduled backup repairs only VC-P2; public reads and successful retries do not contact GitHub',async t=>{
  const {env,read,stocks,capture}=setup(t),file=await archive(t);
  const cron=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8')).triggers.crons[0];
  const extra=stocks.get('2306');
  stocks.delete('2306');
  assert.equal((await capture(0)).margin,'unavailable');
  const cash=await (await read('cash')).json();
  let now=start+120000,requests=0;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    requests++;
    assert.equal(url,'https://raw.githubusercontent.com/Morris199786/tw-market-monitor/main/data/history/top5-1320/'+day+'/vcp2_m7_1320.json?t='+now/1000);
    assert.equal(options.redirect,'error');
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','Cache-Control','User-Agent']);
    assert.ok(!options.body&&options.signal);
    return requests===1?new Response('',{status:404}):Response.json(file);
  });
  const run=()=>worker.scheduled({cron,scheduledTime:now},{...env,ENABLE_INTRADAY_PUSH:'true'},{
    waitUntil(){assert.fail('recovery must not dispatch another task')}
  });
  assert.equal((await (await read('margin',120000)).json()).status,'unavailable');
  assert.equal(requests,0);
  assert.equal((await run()).status,'missing');
  now+=60000;
  assert.equal((await run()).status,'restored');
  now+=60000;
  assert.equal((await run()).status,'preserved');
  assert.equal(requests,2);
  stocks.set('2306',extra);
  assert.equal((await capture(62000)).complete,true);
  assert.deepEqual(await (await read('cash',240000)).json(),cash);
  for(const path of ['',day])assert.deepEqual(await (await read('margin',240000,path)).json(),file.snapshot);
});

test('a recovery can fill a missing row, respects the native retry and cannot replace even a valid empty list',async t=>{
  const file=await archive(t);
  const {env,read,capture,stocks}=setup(t);
  const recover=request=>recoverMarginPreview(env,{clock:()=>start+120005,scheduledTime:start+120000,request});
  const result=await recover(async()=>{
    // Complete a native run while an independent download is in flight.
    for(const q of stocks.values())Object.assign(q,{price:100,low:99});
    assert.equal((await capture(62000)).margin,'ok');
    return Response.json(file);
  });
  assert.equal(result.status,'preserved');
  assert.equal((await recover(async()=>{throw Error('unexpected')})).status,'preserved');
  assert.deepEqual((await (await read('margin',130000)).json()).top5,[]);
  const other=setup(t);
  assert.equal((await recoverMarginPreview(other.env,{clock:()=>start+120005,scheduledTime:start+120000,
    request:async()=>Response.json(file)})).status,'restored');
  assert.deepEqual(await (await other.read('margin',130000)).json(),file.snapshot);
});

test('stale, wrong-model, incomplete, oversized and mismatched input files cannot supply trades',async t=>{
  const {env,read,base,save,stocks,capture}=setup(t),file=await archive(t);
  stocks.delete('2306');
  assert.equal((await capture(0)).margin,'unavailable');
  const options={scheduledTime:start,clock:()=>start+45000};
  const tryFile=async (request,expected='invalid')=>{
    const result=await recoverMarginPreview(env,{...options,request});
    assert.equal(result.status,expected);
    assert.equal((await (await read('margin',60000)).json()).status,'unavailable');
  };
  for(const alter of [
    s=>s.as_of_date='2026-12-23',s=>s.next_trading_day='2026-12-25',
    s=>s.price_mode='completed_close',s=>s.model='F-H2.5',s=>s.status='unavailable',
    s=>s.updated_at=day+'T13:20:46+08:00',s=>s.updated_at=day+'T13:19:58+08:00',
    s=>s.updated_at=day+'T13:22:00+08:00',s=>s.covered--,s=>s.universe=s.covered=6,
    s=>s.top5[0].ticker='8888',s=>s.top5[0].name='other',s=>s.top5[0].rank=3,
    s=>s.top5[1].ticker=s.top5[0].ticker,s=>s.top5[0].score=0,
    s=>s.top5[0].quote_time=day+'T12:59:59+08:00',s=>s.top5[0].quote_time=day+'T13:20:01+08:00',
    s=>s.top5[0].limit_up=true,s=>s.top5[0].close=0,s=>s.top5[0].extra='x'
  ]){
    const copy=structuredClone(file);
    alter(copy.snapshot);
    await tryFile(async()=>Response.json(copy));
  }
  await tryFile(async()=>new Response(' '.repeat(16385)+JSON.stringify(file)),'missing');
  await tryFile(async()=>{throw Error('timeout')},'unreachable');
  // A change in a non-winning stock must still invalidate the whole pool.
  base.stocks['2300'].prices[1]++;
  save();
  await tryFile(async()=>Response.json(file),'different-base');
  base.stocks['2300'].prices[1]--;
  base.stocks['2300'].cash=false;
  save();
  assert.equal((await recoverMarginPreview(env,{...options,request:async()=>Response.json(file)})).status,'restored');
});

test('no publication before 13:20, on holidays, or on a request crossing the 13:25 cutoff',async t=>{
  const {env,read}=setup(t),file=await archive(t);
  let calls=0,now;
  const request=async()=>{calls++;now=start+300000;return Response.json(file)};
  const run=()=>recoverMarginPreview(env,{scheduledTime:now,clock:()=>now,request});
  for(now of [start-60000,start+300000,start+86400000]){
    assert.equal((await run()).inactive,true);
  }
  now=start+60000;
  assert.equal((await run()).status,'pending');
  assert.equal(calls,0);
  now=start+299500;
  assert.equal((await run()).status,'late');
  assert.equal(calls,1);
  assert.equal((await read('margin',300000,day)).status,404);
});
