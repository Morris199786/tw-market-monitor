import test from 'node:test';
import assert from 'node:assert/strict';
import {flexMessage} from './flex.mjs';
import {message} from './push.mjs';
import {dualStop} from './dual-stop-alert.mjs';

const day='2026-12-07',session='2026-12-08',url='https://example.com/';
const base={score:58,market_level:2,target:25,defensive:true,orders:[],holds:[],signal_date:day,
 before:{equity:3000000},projected:{cash:1900000,exposure:35},
 rebound:{date:day,state:'confirm',low:27000.15}};
const etf={ticker:'0050',name:'元大台灣50',shares:2000,price:105,fee:84,rebound:true,rebound_low:27000.15};
const buy={...etf,side:'buy',reason:'rebound_buy',reason_detail:{low:27000.15,ceiling:28350.1575,budget:300000}};
function render(mode,data,options={}){
 const a={mode,label:'示範帳戶'};
 const p={...base,model_version:mode==='cash'?'F-H2.5':'VC-P2',...data};
 const card=flexMessage(a,p,session,url,options);
 return {card,flex:JSON.stringify(card.contents),plain:message(a,p,session,url)};
}
test('LINE shows the independent dated rebound state even without orders',()=>{
 for(const [state,label] of [['watch','尚未確認'],['confirm','反彈確認'],['active','反彈追蹤中'],['warning','反彈減弱'],['failed','反彈失敗'],['unknown','待核對']]){
  const {card,plain}=render('cash',{rebound:{date:day,state}});
  for(const content of [JSON.stringify(card.contents.header),plain]){
   assert.match(content,/橘燈/);
   assert.match(content,/反彈訊號/);
   assert.ok(content.includes(label));
  }
 }
 for(const rebound of [undefined,{date:'2026-12-04',state:'confirm'}]){
  const {flex}=render('margin',{rebound});
  assert.match(flex,/待核對/);assert.doesNotMatch(flex,/反彈確認/);
 }
 const {flex,plain}=render('cash',{rebound:{...base.rebound,note:'總水位已達上限'}});
 for(const content of [flex,plain])assert.match(content,/總水位已達上限/);
});
test('cash and margin label 0050 as a conditional cash purchase, never a stock limit or margin loan',()=>{
 for(const mode of ['cash','margin']){
  const {flex,plain,card}=render(mode,{orders:[buy]});
  for(const content of [flex,plain]){
   assert.match(content,/反彈確認・0050 現金試單/);
   assert.match(content,/最多 2/);assert.match(content,/開盤後確認/);
   assert.match(content,/27,000\.15～28,350\.15/);
   assert.match(content,/\+5%/);assert.match(content,/10%/);assert.match(content,/50%/);
   assert.match(content,/300,000/);assert.doesNotMatch(content,/開盤價|當日限價|待確認/);
  }
  assert.match(card.altText,/0050 反彈試單/);
  if(mode==='margin'){
   assert.doesNotMatch(flex,/126,000/);
   assert.match(flex,/210,084/);
  }
  for(const options of [{test:true},{correction:true}])assert.deepEqual(render(mode,{orders:[buy]},options).card.contents.body,card.contents.body);
 }
});
test('sell triggers, conditional close trim and cash holding retain the correct reason',()=>{
 for(const [trigger,label] of [['warning','反彈減弱'],['failed','反彈失敗'],['low','收盤跌破本波前低'],['timeout','追蹤滿 20 個交易日'],['green','綠燈且解除防禦'],['excess','只減超額']]){
  const trim=trigger==='excess';
  const order={...etf,side:'sell',reason:trim?'rebound_trim':'rebound_exit',reason_detail:{trigger}};
  const {flex,plain}=render('margin',{orders:[order]});
  for(const content of [flex,plain]){
   assert.ok(content.includes(label));
   if(trim){assert.match(content,/收盤前核對/);assert.match(content,/未超額就續抱/);assert.doesNotMatch(content,/開盤價/)}
   else assert.match(content,/開盤價/);
  }
 }
 const {flex,plain}=render('cash',{holds:[etf]});
 for(const content of [flex,plain])assert.match(content,/0050 反彈部位・現金續抱/);
});
test('mixed trade plan preserves ordinary stock pricing and fits within a LINE Flex bubble',()=>{
 const lot={...etf,ticker:'2330',name:'台積電',rebound:false,side:'buy',reason:'entry',limit_price:512.5};
 const orders=[buy,...Array.from({length:10},()=>lot),...Array.from({length:10},()=>({...lot,side:'sell'}))];
 const {flex}=render('cash',{orders});
 assert.match(flex,/512\.5元/);
 assert.ok(new TextEncoder().encode(flex).length<30000);
});
test('tagged rebound 0050 is excluded from the separate intraday stock stop',()=>{
 const pos={ticker:'0050',shares:1000,entry_adjusted:100,entry_date:day,mark:93};
 const q={ticker:'0050',price:85,reference:93};
 assert.ok(dualStop(pos,q,{day:session}));
 assert.equal(dualStop({...pos,rebound:true},q,{day:session}),null);
});

test('00992A LINE Flex and plain fallback use the same frozen trigger, cash budget and buy cap',()=>{
 for(const mode of ['cash','margin']){
  const lot=mode==='cash'?100:1000;
  const order={ticker:'00992A',side:'buy',rebound:true,reason:'rebound_buy',
    price:12,reference_price:12,limit_price:13.20,shares:lot*3,fee:20};
  for(const trigger of ['confirm','rapid','both']){
   const o={...order,reason_detail:{trigger,budget:45000,lot,shares_at_limit:lot*3}};
   const {card,flex,plain}=render(mode,{orders:[o],rebound:{date:day,state:trigger==='rapid'?'watch':'confirm'}});
   if(trigger==='rapid'){
    assert.match(card.altText,/FZ14 尚未確認/);
    for(const body of [flex,plain])assert.match(body,/FZ14 反彈訊號 尚未確認/);
   }
   assert.match(card.altText,/00992A 反彈單/);
   for(const body of [flex,plain]){
    assert.match(body,/依次日開盤價調整數量。按上限 13\.20 元，最多/);
    assert.match(body,/淨值 15%.*45,000 元.*10% 停損.*10 個交易日/);
    assert.equal(body.includes('大盤波段跌幅超過 10%'),trigger!=='confirm');
    assert.equal(body.includes('FZ14 反彈確認'),trigger!=='rapid');
    assert.match(body,mode==='cash'?/300股.*100 股.*零股/s:/3張.*1,000 股/s);
    assert.doesNotMatch(body,/0050|20 個交易日|50%|區間外不買|前低/);
   }
   assert.ok(new TextEncoder().encode(flex).length<30000);
  }
  for(const [trigger,label] of [['timeout','已持滿 10 個交易日'],['reserve','優先保留個股買款'],['stop','10% 停損']]){
   const o={...order,side:'sell',reason:'rebound_exit',reason_detail:{trigger}};
   const {plain,flex}=render(mode,{orders:[o]});
   for(const body of [plain,flex])assert.ok(body.includes(label));
  }
 }
});

test('00992A LINE quotes the ceiling quantity and gross together, without the previous-close size',()=>{
 const order={ticker:'00992A',side:'buy',reason:'rebound_buy',shares:74000,price:12.35,limit_price:13.58,
  reason_detail:{trigger:'confirm',budget:920000,lot:1000,shares_at_limit:67000}};
 for(const [mode,extra,expected] of [
  ['margin',{},/按上限 13\.58 元，最多 67張，未含費 909,860 元/],
  ['cash',{shares:74100,reason_detail:{...order.reason_detail,lot:100,shares_at_limit:67600}},/按上限 13\.58 元，最多 67,600股，未含費 918,008 元/],
  ['margin',{filled:10000,remaining:64000,max_at_limit:58000},/按上限 13\.58 元，最多 58張/]
 ]){
  const {flex,plain}=render(mode,{orders:[{...order,...extra}]});
  for(const body of [flex,plain]){
   assert.match(body,expected);
   assert.match(body,/依前收價試算/);
   assert.doesNotMatch(body,/74張|74,000股|74,100股|74\.1張/);
  }
 }
 for(const extra of [{max_at_limit:null},{max_at_limit:0},{filled:1000},{reason_detail:{}},{limit_price:null}]){
  const {flex,plain}=render('margin',{orders:[{...order,...extra}]});
  for(const body of [flex,plain]){
   assert.match(body,/暫不下單/);
   assert.doesNotMatch(body,/最多|74張|67張/);
  }
 }
});
