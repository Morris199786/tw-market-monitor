import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchRankQuotes} from './rank-quotes.mjs';

const day = '2026-12-17', stamp = time => Date.parse(day + 'T' + time + '+08:00');
const clock = () => stamp('13:20:10');
const preview = (stocks, request, options) => fetchRankQuotes(
  {date: day, stocks}, {clock, request, pause: async () => {}, ...options}
);
const response = (...rows) => ({ok: true, json: async () => ({msgArray: rows})});
const index = {ex: 'tse', c: 't00', t: '13:20:05', d: '20261217', z: '38267.23'};
const stock = {ex:'tse', c:'2330', t:'13:20:01', d:'20261217', z:'95.00', v:'121', h:'101.00', l:'94.00'};
const entry = {market:'tse',cash:true,margin:true};
const requested = url => new URL(url).searchParams.get('ex_ch').split('|');

test('13:20 real MIS executions, separate markets, TAIEX stamp and share volume', async () => {
  const stocks = {'2330':entry, '3105':{market:'otc',cash:true}, '1234':{market:null,margin:true},
    '0999':{market:'otc'}, '0050':entry, '00992A':entry};
  const requests = [];
  const got = await preview(stocks, async url => {
    requests.push(requested(url));
    return response(index, stock, {...stock, c:'3105', ex:'otc', t:'13:08:44', z:'97'},
      {...stock, c:'1234', ex:'otc'}, {...stock,t:'13:19:59',z:'100'}, {...stock,ex:'otc',z:'98',t:'13:20:06'},
      {...stock,c:'0999'});
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].sort(), ['tse_t00.tw','tse_2330.tw','otc_3105.tw','tse_1234.tw','otc_1234.tw'].sort());
  assert.equal(got.asOf, stamp('13:20:05'));
  assert.equal(got.index, 38267.23);
  assert.equal(got.stocks.size, 3);
  assert.equal(got.day,day);
  assert.deepEqual(got.stocks.get('2330'), {market:'tse',price:95, high:101, low:94, time:stamp('13:20:01'), volume:121000});
  assert.equal(got.stocks.get('3105').price,97);
});

test('rejects book-only, missing or invalid bars, old, wrong session, future and unrequested data', async () => {
  const bad = [
    {z:'-',a:'98_',b:'96_',y:'94'}, {z:null}, {z:0}, {z:Infinity},
    {h:'-'}, {l:'96'}, {h:'94'}, {l:0}, {v:'-'}, {v:0}, {v:'1e90'},
    {t:'13:00:09'}, {d:'20261216'}, {d:'20261218'}, {t:'13:20:11'}, {t:'13:19:61'}, {ex:'otc'}
  ];
  const got = await preview({'2330':entry}, async () =>
    response(index, ...bad.map(patch => ({...stock,...patch})), {...stock,c:'6451'}));
  assert.equal(got.stocks.size,0);
});

test('rejects missing, stale, future, wrong-market and invalid index despite valid trades', async () => {
  for (const patch of [{t:'13:18:59'}, {t:'13:20:11'}, {d:'20261216'}, {z:'-'}, {ex:'otc'}, {c:'o00'}]) {
    await assert.rejects(preview({'2330':entry}, async () => response({...index,...patch},stock)),/TAIEX/);
  }
  await assert.rejects(preview({'2330':entry}, async () => ({ok:false})),/TAIEX/);
  for (const time of ['13:19:59','13:21:31']) {
    await assert.rejects(preview({'2330':entry}, async () => response(index,stock),{clock:()=>stamp(time)}),/window/);
  }
  let current = clock();
  await assert.rejects(preview({'2330':entry}, async () => {
    current = stamp('13:22:00');
    return response({...index,t:'13:21:20'},stock);
  }, {clock:()=>current}), /TAIEX/);
});

test('retries missing only, handles transient errors without guessing any price', async () => {
  const calls = [];
  const got = await preview({'2330':entry,'2317':entry}, async url => {
    calls.push(requested(url));
    if (calls.length === 1) throw new Error('timeout');
    if (calls.length === 2) return response(index,stock,{...stock,c:'2317',z:'-'});
    return response({...index,t:'13:20:09'}, {...stock,c:'2317',z:'99'});
  });
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2],['tse_t00.tw','tse_2317.tw']);
  assert.equal(got.stocks.get('2317').price,99);
  assert.equal(got.stocks.size,2);
  assert.equal(got.asOf,stamp('13:20:09'));
});

test('bounds Worker concurrency, requests and per-request batch size', async () => {
  const stocks = Object.fromEntries(Array.from({length:600},(_,i)=>[String(1000+i),entry]));
  let n = 0, peak = 0, inflight = 0, largest = 0;
  const got = await preview(stocks,async url => {
    n++;
    const batch = requested(url);
    largest = Math.max(largest,batch.length);
    peak = Math.max(peak, ++inflight);
    await Promise.resolve();
    inflight--;
    return response(index);
  });
  assert.equal(got.stocks.size,0);
  assert.equal(n,16);
  assert.equal(peak,3);
  assert.equal(largest,100);
});

test('same-session seed contributes verified trades only, always refreshes the index and prioritizes gaps',async()=>{
  const seed=await preview({'2330':entry},async()=>response(index,stock));
  const original=seed.stocks.get('2330');
  const stocks={'2330':entry};
  for(const [i,patch] of [
    {market:undefined},{market:'otc'},{time:stamp('13:00:09')},{time:clock()+1000},
    {time:stamp('13:20:00')-86400000},{volume:0},{volume:1.5},{high:90},{low:100},
    {price:'95'},{price:NaN},{limitUpPrice:100}
  ].entries()){
    const code=String(3000+i);
    stocks[code]=entry;
    seed.stocks.set(code,{...original,...patch});
  }
  seed.stocks.set('9999',original);
  const requests=[];
  const got=await preview(stocks,async url=>{
    requests.push(requested(url));
    return response({...index,t:'13:20:08',z:'38270'},{...stock,c:'3000'});
  },{seed});
  assert.deepEqual(requests[0],['tse_t00.tw',...Object.keys(stocks).slice(1).map(c=>'tse_'+c+'.tw')]);
  assert.equal(got.index,38270);
  assert.deepEqual([...got.stocks.keys()],['2330','3000']);
  assert.equal(seed.stocks.get('3000').market,undefined);
  const current=await preview({'2330':entry},async url=>{
    assert.deepEqual(requested(url),['tse_t00.tw']);
    return response({...index,z:'38271',t:'13:20:09'});
  },{seed});
  assert.equal(current.index,38271);
  assert.equal((await preview({'2330':entry},async()=>response(index),{seed:{...seed,day:'2026-12-16'}})).stocks.size,0);
});

test('partial staging can recover without an index, live never accepts a missing or expired index',async()=>{
  const stocks={'2330':entry};
  let time=stamp('13:19:05');
  const seed=await preview(stocks,async()=>response({...stock,t:'13:19:04'}),{
    prepare:true,keepPartial:true,clock:()=>time,pause:async ms=>{time+=ms}
  });
  assert.equal(seed.index,null);
  assert.equal(seed.asOf,0);
  assert.equal(seed.stocks.size,1);
  assert.ok(time<stamp('13:19:58'));
  const recovered=await preview(stocks,async()=>response(index),{seed});
  assert.equal(recovered.stocks.size,1);
  const absent=async()=>response({...index,z:'-'});
  assert.equal((await preview(stocks,absent,{seed:recovered})).index,38267.23);
  for(const partial of [seed,{...recovered,asOf:clock()+1000},{...recovered,day:'2026-12-16'}]){
    await assert.rejects(preview(stocks,absent,{seed:partial,keepPartial:true}),/TAIEX/);
  }
  await assert.rejects(preview(stocks,absent,{clock:()=>stamp('13:21:01'),
    pause:async()=>{},seed:{...recovered,asOf:stamp('13:19:30')}}),/TAIEX/);
});

test('recovers after more than five samples and logs only counts for remaining gaps',async t=>{
  const logs=[];
  t.mock.method(console,'warn',(...args)=>logs.push(args.join(' ')));
  let n=0,time=clock();
  const got=await preview({'2330':entry,'2317':entry},async()=>{
    n++;
    if(n===1)throw Error('private detail');
    if(n===2)return response();
    return response(index,n>5?stock:{...stock,z:'-',tlong:clock(),a:'98_',b:'96_'});
  },{clock:()=>time,pause:async ms=>{time+=ms}});
  assert.equal(got.stocks.size,1);
  assert.ok(n>5 && n<=16);
  assert.equal(logs.length,1);
  assert.match(logs[0],/"network":1.*"empty":1.*"noTrade":3.*"missing":1/);
  assert.doesNotMatch(logs[0],/private detail|2330|2317/);
});

test('five rounds suffice at 95% for each pool, a smaller pool below threshold still retries',async()=>{
  const rows=Array.from({length:20},(_,i)=>({...stock,c:String(3000+i)}));
  for(const cashCount of [20,19]){
    let calls=0;
    const stocks=Object.fromEntries(rows.map(({c},i)=>[c,{...entry,cash:i<cashCount}]));
    const got=await preview(stocks,async()=>response(index,...rows.slice(++calls>5?0:1)));
    assert.equal(calls,cashCount===20?5:6);
    assert.equal(got.stocks.size,cashCount===20?19:20);
  }
});
