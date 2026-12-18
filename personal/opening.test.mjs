import {test} from 'node:test';import assert from 'node:assert/strict';import {historicalOpening,verifiedOpening} from './opening.mjs';
test('official historical date and open column, never close or previous day',()=>{const p={fields:['日期','成交股數','成交金額','開盤價','最高價','最低價','收盤價'],data:[['115/12/07','1','2','38.00','40','37','37.75'],['115/12/08','1','2','39.00','41.5','38','41.5']]};assert.equal(historicalOpening(p,'2026-12-08'),39);assert.equal(historicalOpening(p,'2026-12-09'),null);assert.equal(historicalOpening({tables:[p]},'2026-12-08'),39);});
test('next morning TPEx fallback bypasses MIS and preserves date',async()=>{const calls=[];const f=async u=>{calls.push(u.hostname);if(u.hostname.includes('tpex'))assert.equal(u.searchParams.get('date'),'2026/12/01');return {ok:true,json:async()=>u.hostname.includes('tpex')?{tables:[{fields:['日 期','開 盤','收 盤'],data:[['115/12/08','39','41.5']]}]}:{stat:'no data'}}};assert.deepEqual(await verifiedOpening('6140','2026-12-08','2026-12-09',f),{price:39,source:'TPEx tradingStock'});assert.equal(calls.includes('mis.twse.com.tw'),false);});
test('missing or invalid official open never substitutes close',()=>{assert.equal(historicalOpening({fields:['日期','開盤價','收盤價'],data:[['115/12/08','--','41.5']]},'2026-12-08'),null);});
test('00992A skips indicative or wrong-date MIS and uses only a matching official daily open',async t=>{
 const day='2026-12-18',row={c:'00992A',d:'20261218',o:'12.56',ex:'tse',t:'09:31:00',v:'800'};
 t.mock.timers.enable({apis:['Date'],now:Date.parse(day+'T10:08:00+08:00')});
 for(const bad of [{d:'20261217'},{t:'08:59:00'},{v:'0'},{t:'11:00:00'},{o:'-'}]){
  const fetcher=async url=>Response.json(url.hostname==='mis.twse.com.tw'?{msgArray:[{...row,...bad}]}:
   url.hostname==='www.twse.com.tw'?{fields:['日期','開盤價','收盤價'],data:[['115/12/17','12.15','12.35'],['115/12/18','12.57','12.70']]}:{});
  assert.deepEqual(await verifiedOpening(row.c,day,day,fetcher),{price:12.57,source:'TWSE STOCK_DAY'});
 }
});
