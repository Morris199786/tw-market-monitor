import {test} from 'node:test';
import assert from 'node:assert/strict';
import {withWidgetOpenings} from './widget.mjs';
import {taipeiClock} from './settlement.mjs';

const session='2026-12-18', clock={session,minute:570};
const entry={ticker:'8272',side:'buy',kind:'open',price:151,limit:null,shares:2000};
const plan={session,status:'ready',orders:[entry]};
const quote={c:'8272',ex:'otc',d:'20261218',t:'09:10:00',v:'240',o:'152.50',h:'156',l:'150',z:'155',y:'151'};
const response=(...rows)=>Response.json({rtcode:'0000',msgArray:rows});
const now=Date.parse(session+'T09:30:30+08:00');

test('widget only appends unique regular-session opens, with a single anonymous request',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const input={...plan,orders:[entry,{...entry,ticker:'2330',side:'sell'},
  {...entry,ticker:'00992A',kind:'budget',limit:13.5},{...entry,kind:'limit',limit:153},
  {...entry,ticker:'0050',kind:'conditional'},entry]};
 const snapshot=structuredClone(input),requests=[];
 const result=await withWidgetOpenings(input,taipeiClock(),async(url,options)=>{
  requests.push({url,options});
  return response(quote,{...quote,c:'2330',ex:'tse',o:154},{...quote,c:'2317'});
 });
 assert.deepEqual(input,snapshot);
 assert.equal(requests.length,1);
 const {url,options}=requests[0];
 assert.equal(decodeURIComponent(url),'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_2330.tw|otc_2330.tw|tse_8272.tw|otc_8272.tw&json=1&delay=0');
 assert.equal(options.body,undefined);
 assert.ok(options.signal instanceof AbortSignal);
 assert.equal(options.redirect,'error');
 assert.deepEqual(Object.keys(options.headers).sort(),['accept','referer','user-agent']);
 assert.deepEqual(result.orders.map(o=>o.opening),[152.5,154,undefined,undefined,undefined,152.5]);
 assert.deepEqual(result.orders[0],{...entry,opening:152.5});
});

test('widget skips pre-open, after close, non-trading days, non-open orders and previews',async()=>{
 let calls=0;
 const request=async()=>{calls++;return response(quote)};
 for(const [summary,at] of [
  [plan,{session,minute:539}],[plan,{session,minute:810}],
  [plan,{session:'2026-12-17',minute:570}],
  [{...plan,session:'2026-12-25'},{session:'2026-12-25',minute:570}],
  [{...plan,status:'reference'},clock],[{...plan,status:'waiting'},clock],
  [{...plan,orders:[]},clock],[{...plan,orders:[{...entry,kind:'limit'}]},clock],
  [{...plan,orders:[{...entry,ticker:'8272&key=x'}]},clock]
 ])assert.deepEqual(await withWidgetOpenings(summary,at,request),summary);
 assert.equal(calls,0);
});

test('widget never substitutes previous, indicative, ambiguous, malformed or future quotes',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 for(const invalid of [
  {c:'1234'},{ex:'unknown'},{d:'20261217'},{d:'20261221'},{t:'08:59:59'},
  {t:'09:30:31'},{t:'09:29:63'},{t:'-'},{t:'13:30:00'},{o:'-'},{o:'0'},{o:true},
  {o:'152e0'},{o:'Infinity'},{v:0},{v:'-'},{l:'-'},{h:152},{l:153}
 ]){
  assert.deepEqual(await withWidgetOpenings(plan,clock,async()=>response({...quote,...invalid})),plan);
 }
 const mixed={...plan,orders:[entry,{...entry,ticker:'2330'}]};
 const result=await withWidgetOpenings(mixed,clock,async()=>response(quote,{...quote,ex:'tse',o:'154'},{...quote,c:'2330',ex:'tse'}));
 assert.deepEqual(result.orders[0],entry);
 assert.equal(result.orders[1].opening,152.5);
 for(const request of [async()=>{throw new Error('timeout')},async()=>new Response('unavailable',{status:503}),
  async()=>new Response('invalid'),async()=>Response.json({rtcode:'error',msgArray:[quote]})])
  assert.deepEqual(await withWidgetOpenings(plan,clock,request),plan);
});
