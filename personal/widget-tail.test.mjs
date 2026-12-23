import {test} from 'node:test';
import assert from 'node:assert/strict';
import {widgetTail} from './widget-tail.mjs';

const day='2026-12-21', start=Date.parse(day+'T13:20:00+08:00');
const event=(ticker,side='sell',shares=5000,price=100)=>({kind:'fill',fill:{ticker,session:day,side,shares,price}});
const hold=(ticker,shares=5000)=>({ticker,mark:100,shares,principal:0,interest:0,cost_basis:shares*100});
function seed(mode='cash'){
  const a={id:'isolated',revision:7,mode,tracking:'manual'};
  const state={mode,last_close:'2026-12-18',cash:600000,positions:['1101','1102','1103','1104'].map(t=>hold(t))};
  const base=[...state.positions,hold('1105')];
  state.editDay={session:day,baseline:{positions:structuredClone(base)},events:[event('1105')]};
  const plan={execution_session:day,locked:true,progress:[]};
  const names=['1105','1101','2111','2112','2113'];
  const snapshot={model:mode==='cash'?'F-H2.5':'VC-P2',price_mode:'intraday_preview',status:'ok',
    updated_at:day+'T13:19:48+08:00',as_of_date:day,next_trading_day:'2026-12-22',covered:400,universe:410,
    top5:names.map((ticker,i)=>({rank:i+1,ticker,name:'測試股'+i,price:101,limit_up_price:120}))};
  const quotes=names.map(c=>({c,ex:'otc',d:'20261221',t:'13:20:45',z:c==='2111'?120:116,h:120,l:100,u:120,v:53000}));
  const context={a,state,plan,snapshot,quotes,at:{session:day,minute:801},calls:[],revision:7,now:start+60000};
  const db={prepare(sql){
    assert.match(sql,/^SELECT (payload FROM rank_1320_(files|samples)|revision FROM accounts)/);
    return {bind:(...args)=>({first(){
      if(sql.includes('rank_1320_samples')){
        assert.deepEqual(args,[day]);
        context.sampleReads=(context.sampleReads||0)+1;
        if(context.sampleError)throw Error('samples unavailable');
        if(context.afterRead)context.afterRead();
        return context.samples?{payload:JSON.stringify(context.samples)}:null;
      }
      if(sql.includes('accounts')){
        assert.deepEqual(args,['isolated']);
        return {revision:context.revision};
      }
      assert.deepEqual(args,[mode,day]);
      return context.snapshot?{payload:JSON.stringify(context.snapshot)}:null;
    }})};
  }};
  context.run=()=>widgetTail(db,a,state,plan,context.at,{includeStops:context.includeStops,clock:()=>context.now,request:async(url,options)=>{
    context.calls.push({url,options});
    if(context.error)throw Error('network');
    if(context.late)context.now=start+300000;
    return Response.json({msgArray:context.quotes});
  }});
  return context;
}
const picked=tail=>tail?.rows.filter(r=>r.shares).map(r=>[r.ticker,r.price,r.shares]);

test('confirmed sells only, with current prices, full exits and correct lot sizes',async()=>{
  for(const mode of ['cash','margin']){
    const x=seed(mode);
    const before=structuredClone([x.state,x.plan,x.snapshot]);
    const r=await x.run();
    assert.equal(r.status,'ready');
    assert.deepEqual(r.rows.map(q=>q.reason),['今日已賣','已持有','漲停','','備選']);
    assert.deepEqual(picked(r),[['2112',116,mode==='cash'?4300:4000]]);
    assert.deepEqual([x.state,x.plan,x.snapshot],before);
    assert.equal(x.calls.length,1);
    const {url,options}=x.calls[0];
    assert.equal(new URL(url).hostname,'mis.twse.com.tw');
    assert.equal(new URL(url).searchParams.get('ex_ch').split('|').length,10);
    assert.ok(!options.headers.Authorization&&!options.body);
    assert.doesNotMatch(JSON.stringify(r),/isolated|positions|principal|baseline|manual_sell|owner|1104/);
    // The price limit was released, then the broker report changed.
    x.quotes[2].z=110;
    assert.deepEqual(picked(await x.run()),[['2111',110,mode==='cash'?4500:4000]]);
    x.state.editDay.events[0].fill.price=50;
    assert.deepEqual(picked(await x.run()),[['2111',110,mode==='cash'?2200:2000]]);
    x.state.editDay.events[0].deleted=true;
    assert.equal(await x.run(),null);
  }
});

test('no sale, split still held, duplicate purchase, rebound sale and expired plans cannot trigger',async()=>{
  for(const change of [
    x=>x.state.editDay.events.splice(0),
    x=>x.state.positions.push(hold('1105',200)),
    x=>x.state.editDay.events.push(event('2112','buy',100)),
    x=>x.state.editDay.events=[event('00992A')],
    x=>x.state.editDay.events[0].fill.rebound=true,
    x=>x.state.editDay.session='2026-12-18',
    x=>x.state.pending_close={session:day},
    x=>x.plan.progress.push({ticker:'2111',side:'buy',remaining:1000,price:100}),
    x=>x.plan.referenceOnly=true,
    x=>x.a.tracking='paper',
    x=>x.at.minute=799, x=>x.at.minute=805
  ]){
    const x=seed();
    change(x);
    assert.equal(await x.run(),null);
    assert.equal(x.calls.length,0);
  }
});

test('missing data, stale book, duplicate quotes, races and a limit across all candidates',async()=>{
  for(const patch of [{d:'20261218'},{z:'-'},{z:120},{t:'13:18:00'},{t:'13:21:01'},
      {v:0},{u:'-'},{u:121},{z:130},{l:119},{ex:'other'}]){
    const x=seed();
    x.quotes.forEach(r=>Object.assign(r,patch));
    assert.deepEqual(picked(await x.run()),[]);
  }
  const x=seed();
  x.quotes.push({...x.quotes[3],ex:'tse'});
  assert.deepEqual(picked(await x.run()),[['2113',116,4300]]);
  x.revision++;
  assert.equal(await x.run(),null);
  x.revision--;
  x.late=true;
  assert.equal(await x.run(),null);
  const outage=seed();
  outage.error=true;
  assert.equal((await outage.run()).status,'unavailable');
  for(const patch of [{as_of_date:'2026-12-18'},{model:'VC-P2'},{covered:345},{status:'unavailable'}]){
    const y=seed();
    Object.assign(y.snapshot,patch);
    assert.equal((await y.run()).status,'unavailable');
    assert.equal(y.calls.length,0);
  }
  const y=seed();
  y.snapshot=null;
  assert.equal((await y.run()).status,'pending');
  y.at.minute=802;
  assert.equal((await y.run()).status,'unavailable');
});

test('two vacancies do not double-spend, cash fees and margin headroom constrain purchases',async()=>{
  const x=seed();
  x.state.positions.pop();
  x.state.editDay.events.push(event('1104','sell',3000));
  assert.deepEqual(picked(await x.run()),[['2112',116,4300],['2113',116,800]]);
  x.state.cash=11600;
  assert.deepEqual(picked(await x.run()),[]);
  x.state.cash=11620;
  assert.deepEqual(picked(await x.run()),[['2112',116,100]]);
  const y=seed('margin');
  y.state.cash=100000;
  assert.deepEqual(picked(await y.run()),[['2112',116,2000]]);
  y.state.positions.forEach(p=>p.principal=320000);
  assert.deepEqual(picked(await y.run()),[]);
});

test('two sales and a larger first replacement cannot spend the second budget twice',async()=>{
  const x=seed();
  x.state.positions.pop();
  x.state.editDay.events[0].fill.price=20;
  x.state.editDay.events.push(event('1104'),event('2567','buy',4500));
  x.state.positions.push(hold('2567',4500));
  assert.deepEqual(picked(await x.run()),[['2112',116,1200]]);
  x.state.editDay.events[2].fill.shares=6000;
  assert.equal(await x.run(),null);
});

function stopCase(mode='cash'){
  const x=seed(mode);
  x.includeStops=true;
  delete x.state.editDay;
  x.hold={...hold('3100'),entry_adjusted:100,entry_date:'2026-12-16',mark:93};
  x.state.positions=[x.hold];
  x.q={c:'3100',n:'預警股',ex:'tse',d:'20261221',t:'13:20:40',y:93,z:85,h:94,l:84,u:102,v:800};
  x.quotes.push(x.q);
  return x;
}

test('both inclusive stop boundaries, unavailable ranks, no simulation from ordinary weakness',async()=>{
  const x=stopCase();
  x.snapshot=null;
  let r=await x.run();
  assert.equal(r.exits[0].ticker,'3100');
  assert.equal(r.status,'ready');
  assert.match(r.message,/預估榜/);
  assert.deepEqual(picked(r),[]);
  x.hold.entry_adjusted=99.99;
  assert.equal(await x.run(),null);
  x.hold.entry_adjusted=100;
  Object.assign(x.q,{y:90,z:82.8,l:82.8});
  x.hold.mark=90;
  assert.equal((await x.run()).exits[0].price,82.8);
  x.q.z=82.81;
  assert.equal(await x.run(),null);
});

test('stale, incomplete, duplicate, unverified or racing quotes never suggest a stop or a buy',async()=>{
  for(const patch of [{z:'-'},{t:'13:19:29'},{y:99},{t:'13:21:10'},{v:0},{y:'-'},{d:'20261218'}]){
    const x=stopCase();
    Object.assign(x.q,patch);
    const r=await x.run();
    assert.equal(r.missing,1);
    assert.deepEqual(r.exits,[]);
    assert.deepEqual(picked(r),[]);
  }
  const y=stopCase();
  y.quotes.push({...y.q});
  assert.equal((await y.run()).missing,1);
  const x=stopCase();
  x.revision++;
  assert.equal(await x.run(),null);
  x.revision--;
  x.at.minute=804;
  x.now=start+287000;
  for(const q of x.quotes)q.t='13:24:42';
  assert.equal((await x.run()).exits[0].quoteTime,'13:24:42');
  x.late=true;
  assert.equal(await x.run(),null);
});

test('00992A uses its own stop and cannot fund a stock purchase, or use a pre-entry low',async()=>{
  const x=stopCase('margin');
  Object.assign(x.hold,{ticker:'00992A',entry_price:100,rebound:true});
  Object.assign(x.q,{c:'00992A',y:95,l:90,z:93});
  const r=await x.run();
  assert.deepEqual(r.exits.map(h=>[h.ticker,h.rebound,h.observed,h.price]),[['00992A',true,90,93]]);
  assert.deepEqual(picked(r),[]);
  assert.equal(x.calls.length,1);
  x.hold.entry_date=day;
  assert.equal(await x.run(),null);
  x.q.z=90;
  assert.equal((await x.run()).exits.length,1);
});

test('confirmed replacement keeps its budget beside a conditional second exit',async()=>{
  for(const mode of ['cash','margin']){
    const x=stopCase(mode);
    x.state.editDay={session:day,baseline:{positions:[hold('1105'),structuredClone(x.hold)]},
      events:[event('1105','sell',3000)]};
    const base=structuredClone(x.state);
    const r=await x.run();
    assert.deepEqual(r.rows.filter(p=>p.shares).map(p=>[p.ticker,p.shares,!!p.conditional]),
      [['1101',mode==='cash'?2500:2000,false],['2112',mode==='cash'?3600:3000,true]]);
    assert.deepEqual(x.state,base);
    x.state.editDay.events.push(event('3100','sell',1000,88));
    x.hold.shares=4000;
    x.hold.mark=88;
    const after=await x.run();
    assert.equal(after.exits[0].shares,4000);
    assert.equal(after.rows.filter(p=>p.shares&&p.conditional).length,1);
  }
});

test('hypothetical sales use net proceeds, reserved orders and financing before estimating a buy',async()=>{
  const x=stopCase();
  x.state.cash=0;
  x.quotes[0].z=100;
  // 340,000 gross cannot pay for 3,400 shares and the fee. Test exact lot budget.
  x.hold.shares=4000;
  const r=await x.run();
  assert.deepEqual(picked(r),[['1105',100,3300]]);
  x.plan.progress.push({ticker:'1101',side:'buy',remaining:1000,price:116});
  assert.deepEqual(picked(await x.run()),[]);
  const y=stopCase('margin');
  y.state.cash=0;
  y.hold.principal=390000;
  const partial=await y.run();
  assert.equal(partial.exits.length,1);
  assert.deepEqual(picked(partial),[]);
});

function sampledCase(mode='cash'){
  const x=seed(mode);
  x.snapshot.top5=x.snapshot.top5.slice(2,3);
  const [row]=x.snapshot.top5;
  row.rank=1;
  row.quote_time=day+'T13:19:15+08:00';
  x.quotes=[{...x.quotes[2],z:'-',y:110,a:'119_',b:'115_'}];
  x.q={price:116,reference:110,volume:53000000,market:'otc',high:120,low:100,
    limitUpPrice:120,time:start+30000};
  x.samples={day,stocks:[['2111',x.q]]};
  return x;
}

test('same-day executions fill missing widget quotes without treating the book as a trade',async()=>{
  for(const mode of ['cash','margin']){
    const x=sampledCase(mode);
    const expected=[['2111',116,mode==='cash'?4300:4000]];
    const r=await x.run();
    assert.deepEqual(picked(r),expected);
    assert.equal(r.rows[0].quoteTime,'13:20:30');
    assert.equal(x.sampleReads,1);
    assert.equal(x.calls.length,1);
    assert.doesNotMatch(JSON.stringify(r),/samples|market|reference|volume|isolated|positions/);
    Object.assign(x.quotes[0],{t:'13:19:29',z:110});
    assert.deepEqual(picked(await x.run()),expected);
    x.quotes=[];
    assert.deepEqual(picked(await x.run()),expected);
    x.error=true;
    assert.deepEqual(picked(await x.run()),expected);
    x.q.price=120;
    const result=await x.run();
    assert.deepEqual(picked(result),[]);
    assert.equal(result.rows[0].reason,'漲停');
  }
});

test('unverified samples, older days, invalid limits and conflicts cannot become replacement orders',async()=>{
  for(const patch of [{market:'other'},{market:'tse'},{market:null},{volume:0},{volume:1.5},{price:0},
      {price:'-'},{reference:0},{reference:111},{limitUpPrice:null},{limitUpPrice:121},{low:118},{high:115},
      {high:121},{time:start-86400000},{time:start+60001},{time:start-30001}]){
    const x=sampledCase();
    Object.assign(x.q,patch);
    assert.deepEqual(picked(await x.run()),[],JSON.stringify(patch));
  }
  for(const change of [
    x=>x.samples.day='2026-12-18',
    x=>x.samples.stocks.push(['2111',x.q]),
    x=>x.samples.stocks=[null],
    x=>x.sampleError=true,
    x=>x.snapshot.top5[0].quote_time=day+'T13:20:31+08:00',
    x=>x.snapshot.top5[0].quote_time=day+'T13:20:30+08:00',
    x=>x.snapshot.top5[0].limit_up_price=121,
    x=>x.quotes.push({...x.quotes[0],ex:'tse'}),
    x=>x.quotes[0].d='20261218',
    x=>x.quotes[0].v++,
    x=>x.quotes[0].t='13:21:01',
    x=>x.quotes[0].z=125,
    x=>x.quotes[0].h=110
  ]){
    const x=sampledCase();
    change(x);
    assert.deepEqual(picked(await x.run()),[],String(change));
  }
});

test('widget samples must remain within 90 seconds and the execution and display windows',async()=>{
  const x=sampledCase();
  x.quotes=[];
  x.q.time=start-30000;
  assert.equal(picked(await x.run()).length,1);
  x.afterRead=()=>x.now++;
  assert.deepEqual(picked(await x.run()),[]);
  x.at.minute=800;
  x.now=start;
  x.snapshot.top5[0].quote_time=day+'T13:18:58+08:00';
  x.q.time=start-61000;
  assert.deepEqual(picked(await x.run()),[]);
  x.q.time=start-60000;
  assert.equal(picked(await x.run()).length,1);
  x.now=start+299000;
  x.q.time=x.now;
  x.at.minute=804;
  x.afterRead=()=>x.now=start+300000;
  assert.equal(await x.run(),null);
});

test('direct executions have priority and duplicate prints cannot be resolved with archived samples',async()=>{
  const x=sampledCase();
  x.quotes[0].z=110;
  assert.deepEqual(picked(await x.run()),[['2111',110,4500]]);
  assert.equal(x.sampleReads,undefined);
  x.quotes[0].z=120;
  assert.equal((await x.run()).rows[0].reason,'漲停');
  x.quotes[0].z=110;
  x.quotes.push({...x.quotes[0],z:114});
  assert.deepEqual(picked(await x.run()),[]);
});

test('a fresh prior-close verified print can restore a stop and a separate conditional quote in one read',async()=>{
  const x=stopCase();
  const cached=sampledCase();
  x.snapshot=cached.snapshot;
  x.quotes=[{...x.q,z:'-'},...cached.quotes];
  const held={market:'tse',reference:93,price:85,limitUpPrice:102,high:94,low:84,volume:800000,time:start+39000};
  x.samples={day,stocks:[['3100',held],...cached.samples.stocks]};
  const r=await x.run();
  assert.equal(r.missing,0);
  assert.equal(r.exits[0].quoteTime,'13:20:39');
  assert.equal(r.rows[0].conditional,true);
  assert.equal(x.sampleReads,1);
  for(const patch of [{reference:90},{time:start-31000},{market:'otc'}]){
    const original={...held};
    Object.assign(held,patch);
    const bad=await x.run();
    assert.equal(bad.missing,1);
    assert.deepEqual(bad.exits,[]);
    assert.deepEqual(picked(bad),[]);
    Object.assign(held,original);
  }
  x.error=true;
  held.reference=90;
  assert.equal((await x.run()).missing,1);
  x.error=false;
  x.quotes[0].z=90;
  held.reference=93;
  assert.equal(await x.run(),null);
});
