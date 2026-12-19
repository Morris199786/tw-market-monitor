import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {handle} from './api.mjs';
import {widgetSummary} from './widget.mjs';
const script=readFileSync(new URL('./public/M7.js',import.meta.url),'utf8');

test('public Scriptable package contains the reviewed client and no account information',async()=>{
 const r=await handle(new Request('https://example.org/api/widget/M7.scriptable'),{
  ASSETS:{fetch:req=>{
   assert.equal(req.url,'https://example.org/M7.js');
   return new Response(script);
  }}
 });
 assert.equal(r.status,200);
 assert.match(r.headers.get('content-disposition'),/attachment; filename="M7.scriptable"/);
 const bundle=await r.json();
 assert.equal(bundle.script,script);
 assert.equal(bundle.name,'M7');
 assert.equal(bundle.always_run_in_app,false);
 assert.doesNotMatch(script,/m7w_[a-f0-9]{64}|\b[a-f0-9]{32}\b/);
});

test('versioned download names only use the published M7 script version',async()=>{
 const version=script.split(/\r?\n/)[2].trim().split(/\s+/).at(-1);
 assert.match(version,/^\d+(?:\.\d+)+$/);
 const env={ASSETS:{fetch:()=>new Response(script)}};
 const url='https://example.org/api/widget/M7.scriptable?versioned=1';
 for(const query of ['','&version=999.0&name=other&slot=7']){
  const r=await handle(new Request(url+query),env);
  assert.equal(r.status,200);
  assert.equal(r.headers.get('content-disposition'),'attachment; filename="M7-v'+version+'.scriptable"');
  assert.equal(r.headers.get('cache-control'),'no-store');
  const bundle=await r.json();
  assert.equal(bundle.name,'M7 v'+version);
  assert.equal(bundle.script,script);
  assert.equal(bundle.always_run_in_app,false);
  assert.doesNotMatch(JSON.stringify(bundle),/m7w_[a-f0-9]{64}|\b[a-f0-9]{32}\b/);
 }
});

test('estimated and conditional trades keep limits, budget and execution conditions separate',()=>{
 const p=widgetSummary({progress:[
  {ticker:'00992A',side:'buy',rebound:true,remaining:1500,price:12,limit_price:13.2,reason_detail:{shares_at_limit:1400,budget:18750}},
  {ticker:'0050',side:'buy',rebound:true,remaining:1000,price:125,reason_detail:{low:23456.78}},
  {ticker:'0050',side:'sell',rebound:true,remaining:1000,price:125,reason:'rebound_trim'}
 ]},'cash',{minute:540});
 assert.deepEqual(p.orders.map(x=>[x.kind,x.note]),[
  ['budget','按上限最多 1,400 股'],['conditional','加權開盤 23456.78–24629.61'],['close','先核對水位，僅超額才減碼']
 ]);
});

// Exercise the shipped top-level script, including all requests, with only
// the native drawing and storage primitives replaced. No iOS or network needed.
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
function phone(customOrders){
 const store=new Map(),requests=[],texts=[],alerts=[];
 let widget,table;
 class Box{
  addStack(){return new Box()}
  addText(s,t){texts.push(s,t);return {}}
  addButton(){return {rightAligned(){}}}
  addRow(){} async present(){table=true}
  layoutHorizontally(){} layoutVertically(){} setPadding(){} centerAlignContent(){} addSpacer(){}
 }
 class Alert{
  addSecureTextField(){} addAction(){} addCancelAction(){}
  async presentAlert(){alerts.push(this.message);return 0}
  textFieldValue(){return 'a'.repeat(32)}
 }
 let state='ready';
 const token='m7w_'+'b'.repeat(64);
 class Request{
  constructor(url){this.url=url}
  async loadJSON(){
   requests.push(this.url);
   this.response={statusCode:200};
   if(this.url.endsWith('/pair')){
    assert.equal(this.method,'POST');
    assert.equal(JSON.parse(this.body).code,'a'.repeat(32));
    return {token};
   }
   assert.equal(this.headers.Authorization,'Bearer '+token);
   if(typeof state==='object')return state;
   if(state==='review')return {status:'review',message:'請至 LINE Tool 核對剩餘預算。'}
   if(state==='offline')throw Error('offline');
   if(state==='revoked'){this.response.statusCode=401;return {}}
   const orders=customOrders??Array.from({length:8},(_,i)=>({side:i===7?'buy':'sell',ticker:String(2330+i),
    name:'範例',kind:'open',price:100,note:'開盤',shares:1000}));
   const model=orders.some(o=>o.kind==='limit')?'F-H2.5':'VC-P2';
   return {status:state,session:'2026-12-18',signal:'2026-12-17',updated:'08:30',model,orders};
  }
 }
 const run=async(family,slot='1',query={})=>{
  texts.length=0;table=false;widget=null;
  const api={
   Request,Alert,UITable:Box,UITableRow:Box,ListWidget:Box,Color:Box,LinearGradient:Box,Point:Box,Size:Box,
   Font:{boldSystemFont(){},mediumSystemFont(){}},
   URLScheme:{forRunningScript:()=>'scriptable:///run?scriptName=M7'},
   Keychain:{contains:k=>store.has(k),get:k=>store.get(k),set:(k,v)=>store.set(k,v)},
   args:{widgetParameter:slot,queryParameters:query},config:{widgetFamily:family,runsInWidget:!!family},
   Script:{name:()=>'M7',complete(){},setWidget:w=>widget=w}
  };
  await new AsyncFunction(...Object.keys(api),script)(...Object.values(api));
  return {widget,table,text:texts.filter(Boolean).join(' '),labels:texts.filter(Boolean),alerts:[...alerts]};
 };
 return {run,requests,setStatus:v=>state=v};
}
test('client pairs only in app, keeps accounts separate, opens all orders and hides outdated data',async()=>{
 const {run,requests,setStatus}=phone();
 assert.match((await run('small')).text,/連結帳戶/);
 assert.equal(requests.length,0);
 assert.ok((await run(null,'')).table);
 assert.match((await run('medium','2')).text,/連結帳戶/);
 for(const [family,extra] of [['small',4],['medium',3],['large',2]]){
  const {text,widget}=await run(family,'');
  assert.match(text,/賣.*買/);
  assert.match(text,new RegExp('另有 '+extra+' 筆'));
  assert.match(text,/2337/);
  assert.match(text,/12\/18/);
  assert.match(text,/前收\s*100/);
  assert.equal(widget.url,'scriptable:///run?scriptName=M7&slot=1&view=orders');
  assert.ok(widget.refreshAfterDate instanceof Date);
 }
 assert.match((await run(null,'',{view:'orders',slot:'1'})).text,/2330.*2337/s);
 setStatus('reference');
 for(const family of ['small','medium','large'])assert.match((await run(family)).text,/僅供參考/);
 for(const status of ['empty','waiting','done','offline','revoked']){
  setStatus(status);
  const {text}=await run('large');
  assert.doesNotMatch(text,/2330|2337|前收/);
  if(status!=='empty')assert.doesNotMatch(text,/無需交易/);
 }
 assert.ok(requests.every(url=>/^https:\/\/m7-personal\.morris860910\.workers\.dev\/api\/widget\/(pair|plan)$/.test(url)));
});

const exit={side:'sell',ticker:'2303',name:'聯電',shares:3000,kind:'open',price:50};
const entry={side:'buy',ticker:'8272',name:'全景軟體',shares:200,kind:'limit',price:100,limit:102.5};
const budget={side:'buy',ticker:'00992A',name:'主動群益科技創新',shares:67000,max_at_limit:67000,kind:'budget',limit:13.58,price:12.35,note:'按上限最多 67 張'};
const conditional={side:'buy',ticker:'0050',name:'元大台灣50',shares:1000,kind:'conditional',price:125,note:'核對開盤'};

test('small widget preserves names, tickers and remaining quantities from one to four orders',async()=>{
 const cases=[[entry],[budget],[conditional],[exit,entry],[exit,entry,budget],[exit,entry,budget,conditional]];
 for(const orders of cases){
  const {run,setStatus}=phone(orders);
  await run(null);
  for(const status of ['ready','reference']){
   setStatus(status);
   const {text}=await run('small');
   assert.equal(text.includes('僅供參考'),status==='reference');
   assert.doesNotMatch(text,/另有/);
   for(const o of orders){
    assert.ok(text.includes(o.ticker),o.ticker);
    assert.ok(text.includes(o.side==='sell'?'賣':'買'));
    const qty=o.shares%1000===0?o.shares/1000+'張':o.shares+'股';
    assert.ok(text.replace(/\s/g,'').includes(qty),qty);
    assert.equal(text.includes(o.name),o===entry||o===exit,o.ticker);
   }
   if(orders.length===2){
    assert.match(text,/開盤/);
    assert.match(text,/限價?\s*102\.5/);
   }
   if(orders.includes(budget))assert.match(text,/上限 13\.58\s+最多67張/);
   if(orders.includes(conditional))assert.match(text,/條件|核對開盤/);
  }
 }
});

test('short ETF lists keep trading qualifiers, and reference overflow keeps both directions',async()=>{
 const {run}=phone([budget,conditional]);
 await run(null);
 const {text}=await run('small');
 assert.match(text,/00992A/);
 assert.match(text,/0050/);
 assert.match(text,/上限 13\.58\s+最多67張/);
 assert.match(text,/條件|核對開盤/);
 assert.doesNotMatch(text,/主動群益科技創新|元大台灣50/);
 const sells=['2303','2330','2454','2317','2603'].map(ticker=>({...exit,ticker}));
 const second=phone([...sells,budget]);
 await second.run(null);
 second.setStatus('reference');
 const card=await second.run('small');
 assert.match(card.text,/僅供參考/);
 assert.match(card.text,/另有\s*2\s*筆/);
 assert.match(card.text,/賣/);
 assert.match(card.text,/買/);
 assert.match(card.text,/00992A/);
 assert.match(card.text,/上限 13\.58\s+最多67張/);
 assert.equal(sells.filter(o=>card.text.includes(o.ticker)).length,3);
});


test('all sizes distinguish a verified market open, a prior close, a limit and a budget ceiling',async()=>{
 for(const family of ['small','medium','large']){
  for(const orders of [[exit],[entry,budget],[exit,entry,budget],[exit,entry,budget,conditional]]){
   const {run}=phone(orders);
   await run(null);
   const {text}=await run(family);
   if(orders.includes(exit)){
    assert.match(text,/開盤價/);
    assert.match(text,/前收 50/);
    assert.doesNotMatch(text,/開盤 50/);
   }
   if(orders.includes(entry))assert.match(text,/限價 102\.5/);
   if(orders.includes(budget))assert.match(text,/上限 13\.58\s+最多67張/);
   if(orders.includes(conditional))assert.match(text,/核對開盤/);
  }
  const {run}=phone([{...exit,opening:52.3},entry]);
  await run(null);
  assert.match((await run(family)).text,/開盤 52\.3/);
  assert.match((await run(null,'',{view:'orders',slot:'1'})).text,/開盤 52\.3/);
 }
});

test('all card densities and the detail sheet bind max_at_limit to its ceiling in one label',async()=>{
 const mixed={...budget,shares:74000,note:'舊版前收估算 74 張'};
 const cases=[[mixed],[exit,mixed],[exit,entry,mixed],[exit,entry,mixed,conditional]];
 for(const orders of cases){
  const {run,setStatus}=phone(orders);
  await run(null);
  for(const status of ['ready','reference']){
   setStatus(status);
   for(const family of ['small','medium','large',null]){
    const {text,labels}=await run(family,'',{view:'orders'});
    assert.ok(labels.some(s=>/^上限 13\.58 +最多67張$/.test(s)),text);
    assert.equal(text.match(/67張/g)?.length,1);
    assert.doesNotMatch(text,/74張|74 張|74000|預估|約|舊版/);
    assert.equal(text.includes('僅供參考'),status==='reference');
    if(text.includes('12.35'))assert.match(text,/前收參考 12\.35/);
   }
  }
 }
 const odd=phone([{...budget,shares:1200,max_at_limit:1200}]);
 await odd.run(null);
 assert.match((await odd.run('small')).text,/上限 13\.58 +最多1200股/);
});

test('missing, zero or invalid ceiling quantities cannot become buy instructions',async()=>{
 for(const max_at_limit of [undefined,null,0,-100,1.5]){
  const {run}=phone([{...budget,shares:74000,max_at_limit}]);
  await run(null);
  for(const family of ['small','medium','large',null]){
   const {text}=await run(family,'',{view:'orders'});
   assert.match(text,/核對預算/);
   assert.doesNotMatch(text,/74張|74000|67張|買入 1|買 00992A|無需交易/);
   if(max_at_limit===0)assert.match(text,/上限 13\.58 +最多0股/);
  }
 }
 const {run,setStatus}=phone([budget]);
 await run(null);
 setStatus('review');
 for(const family of ['small','medium','large']){
  const {text}=await run(family);
  assert.match(text,/請至 LINE Tool 核對剩餘預算/);
  assert.doesNotMatch(text,/無需交易|買入|67張/);
 }
 assert.match((await run(null,'',{view:'orders'})).alerts.at(-1),/核對剩餘預算/);
});

test('00992A never sends the previous-close size next to the ceiling, including legacy widget clients',()=>{
 const summary=o=>widgetSummary({progress:[{ticker:'00992A',side:'buy',rebound:true,remaining:74000,price:12.35,limit_price:13.58,
  reason_detail:{shares_at_limit:67000,budget:920000,lot:1000},...o}]},'margin',{minute:555});
 const order=summary({}).orders[0];
 assert.deepEqual([order.limit,order.shares,order.max_at_limit,order.note],[13.58,67000,67000,'按上限最多 67 張']);
 for(const o of [{max_at_limit:0},{max_at_limit:null},{limit_price:null},{filled:1000},{reason_detail:{}}]){
  assert.equal(summary(o).status,'review');
  assert.deepEqual(summary(o).orders,[]);
 }
 assert.equal(summary({budget_exhausted:true}).status,'done');
});

test('no-order summary distinguishes confirmed holds, cash and paused positions without sending holdings',()=>{
 const clock={minute:1397};
 const held={ticker:'2330',name:'台積電',shares:1000};
 const paused={ticker:'6870',shares:300,reason:'suspended'};
 const p={signal_date:'2026-12-18',execution_session:'2026-12-21',orders:[],progress:[],holds:[held]};
 for(const mode of ['cash','margin']){
  const summary=(data,positions)=>widgetSummary({...p,...data},mode,clock,positions);
  const hold=summary({},[held]);
  assert.equal(hold.status,'empty');
  assert.equal(hold.message,'原持股續抱');
  assert.deepEqual(hold.orders,[]);
  assert.equal(hold.updated,'23:17');
  assert.doesNotMatch(JSON.stringify(hold),/2330|台積電|1000|ticker|shares|holds/);
  assert.equal(summary({holds:[]},[]).message,'空手觀望');
  assert.equal(summary({},[]).message,'空手觀望');
  assert.equal(summary({holds:[],valuationHolds:[paused]},[paused]).message,'持股暫停交易');
  assert.equal(summary({valuationHolds:[paused]},[held,paused]).message,'原持股續抱');
  for(const [extra,status] of [[{waitingSignal:true},'waiting'],[{referenceOnly:true},'reference'],
   [{unresolved:['2330']},'reference'],[{valuationHolds:[{...paused,reason:'unquoted'}]},'reference'],
   [{orders:[{side:'buy'}]},'reference'],[{progress:[{remaining:0}]},'done']]){
   const view=summary(extra,[held]);
   assert.equal(view.status,status);
   assert.equal(view.message,undefined);
  }
  assert.equal(summary({},[{ticker:'1234'}]).status,'reference');
 }
});

test('all homescreen sizes and the details view explain hold days without listing positions',async()=>{
 const {run,setStatus}=phone([]);
 await run(null,'');
 const view={session:'2026-12-21',signal:'2026-12-18',updated:'23:17',model:'VC-P2',status:'empty',orders:[]};
 for(const family of ['small','medium','large']){
  for(const message of ['原持股續抱','空手觀望','持股暫停交易']){
   setStatus({...view,message});
   const {labels,text}=await run(family);
   assert.ok(labels.includes(message));
   assert.match(text,/12\/21 週一.*策略已更新.*12\/18 收盤.*23:17/);
   assert.doesNotMatch(text,/無需交易|本次沒有買賣單|賣出|買入/);
   assert.match((await run(null,'',{view:'orders',slot:'1'})).text,new RegExp(message));
  }
  for(const state of ['offline','revoked','waiting','done','reference','review']){
   setStatus(state);
   assert.doesNotMatch((await run(family)).text,/原持股續抱|策略已更新/);
  }
 }
});
