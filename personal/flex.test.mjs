import test from 'node:test';import assert from 'node:assert/strict';import {flexMessage,accountFlexMessage} from './flex.mjs';
const a={label:'AI帳戶',mode:'cash'},p={orders:[{ticker:'2330',name:'台積電',side:'buy',shares:1200,price:500,fee:239.4}],signal_date:'2026-12-04',score:72,target:25,defensive:true,before:{equity:3897004},projected:{cash:3296764.6,exposure:25}};
const url='https://liff.line.me/test';
test('same Flex card renderer, test labelled, correct actual lots and values',()=>{const f=flexMessage(a,p,'2026-12-07',url),t=flexMessage(a,p,'2026-12-07',url,{test:true});assert.equal(f.type,'flex');assert.equal(f.contents.type,'bubble');assert.match(t.altText,/測試/);assert.deepEqual(f.contents.body,t.contents.body);assert.match(JSON.stringify(f),/1.2/);assert.match(JSON.stringify(f),/3,897,004/);assert.match(JSON.stringify(f),/600,000/);assert.equal(f.contents.footer.contents[0].action.uri,url+'?view=plan');assert.ok(JSON.stringify(f.contents).length<25000)});
test('margin has financing, cash excludes it, empty orders valid',()=>{const f=flexMessage({...a,mode:'margin'},{...p,orders:[]},'2026-12-07',url);assert.match(JSON.stringify(f),/預估新增融資本金/);assert.doesNotMatch(JSON.stringify(flexMessage(a,p,'2026-12-07',url)),/預估新增融資本金/);assert.match(JSON.stringify(f),/0 檔/)});

test('explicit opening execution and cash limit displayed, never prior close as order price',()=>{const buy={...p.orders[0],price:500,limit_price:512.5};const cash=JSON.stringify(flexMessage(a,{...p,model_version:'F-H2.5',orders:[buy]},'2026-12-08',url));assert.match(cash,/委託價/);assert.match(cash,/512\.5元/);const margin=JSON.stringify(flexMessage({...a,mode:'margin'},{...p,model_version:'VC-P2',orders:[p.orders[0]]},'2026-12-08',url));assert.match(margin,/委託價/);assert.match(margin,/開盤價/);assert.doesNotMatch(margin,/"text":"500"/);});

test('FZ14 light and defense are independent for both strategies',()=>{for(const mode of ['cash','margin']){const render=(v)=>JSON.stringify(flexMessage({...a,mode},{...p,...v},'2026-12-11',url));const orange=render({score:54.515,defensive:true,confirmation:0,target:25});assert.match(orange,/橘燈/);assert.match(orange,/防禦中（0\/3 日）/);assert.doesNotMatch(orange,/紅燈/);assert.match(render({score:62,market_level:3,defensive:false}),/紅燈/);assert.match(render({score:62,market_level:2}),/橘燈/);assert.match(render({score:62}),/待核對/);assert.match(render({score:45,defensive:true,confirmation:2}),/黃燈/);}});

function components(item){
 return [item,...(item.contents||[]).flatMap(components)];
}
test('Flex highlights the execution day, pending report, clear stock quantities and separate read and report actions',()=>{
 const trade={...p.orders[0],limit_price:512.5};
 const pending={...p,referenceOnly:true,referenceNote:'2026-12-04 尚未結算（上次結算 2026-12-03）',
  orders:[trade,{...trade,side:'sell',shares:200,ticker:'2308',name:'台達電'}],holds:[]};
 const {header,body,footer}=flexMessage(a,pending,'2026-12-07',url).contents;
 const head=components(header),details=components(body);
 assert.equal(head.find(c=>c.text==='2026-12-07').weight,'bold');
 assert.equal(head.find(c=>c.text===pending.referenceNote).color,'#F8C873');
 assert.ok(head.some(c=>c.text==='續抱 0 檔'));
 assert.ok(!details.some(c=>c.text==='續抱試算'||c.text==='無'));
 for(const [quantity,color] of [['200股','#4CDBB1'],['1,200股','#FF858D']]){
  const cell=details.find(c=>c.text===quantity);
  assert.equal(cell.color,color);
  assert.equal(cell.weight,'bold');
 }
 assert.ok(details.some(c=>c.text==='1.2張'));
 assert.deepEqual(components(footer).filter(c=>c.action).map(c=>c.action),[
  {type:'uri',label:'查看試算與核對帳務',uri:url+'?view=plan'},
  {type:'uri',label:'立即回報成交',uri:url+'?view=fill'}
 ]);
});

test('large cards keep every quantity, price and ETF condition under the LINE bubble limit',()=>{
 const etf={ticker:'0050',name:'元大台灣50',shares:2000,price:105,fee:84,rebound:true,side:'buy',
  reason:'rebound_buy',reason_detail:{low:27000.15,ceiling:28350.1575,budget:300000}};
 for(const n of [20,100]){
  const orders=Array.from({length:n},(_,i)=>({...p.orders[0],ticker:String(1000+i),name:'元大台灣50正2',side:i%2?'sell':'buy',limit_price:512.5}));
  const card=flexMessage({...a,label:'帳戶'.repeat(30)},{...p,model_version:'F-H2.5',referenceOnly:true,
   referenceNote:'2026-12-04 尚未結算（上次結算 2026-12-03）。依已登錄持股與現金試算，未登錄的成交未計入。請先核對帳務。',
   orders:[etf,...orders],holds:[]},'2026-12-07',url,{test:true});
  const content=JSON.stringify(card.contents);
  assert.ok(new TextEncoder().encode(content).length<30000);
  for(const o of orders)assert.ok(content.includes(o.ticker));
  assert.equal(content.match(/1,200股/g).length,n);
  assert.equal(content.match(/512\.5元/g).length,n/2);
  assert.match(content,/27,000\.15～28,350\.15/);
  assert.match(content,/區間外不買/);
 }
});

test('session-scoped deep links target only the matching account without exposing identifiers',async()=>{
 const account={...a,id:'62814345-ae85-47ef-b636-3932e8c44f67',owner:'line-owner'};
 const day='2026-12-07';
 const links=async (a,s,opts)=>{
  const card=await accountFlexMessage(a,p,s,url,opts);
  const buttons=card.contents.footer.contents.filter(c=>c.action);
  assert.deepEqual(buttons.map(b=>b.action.label),['查看完整策略','立即回報成交']);
  return buttons.map((b,i)=>{
   const u=new URL(b.action.uri);
   assert.equal(u.origin+u.pathname,url);
   assert.deepEqual([...u.searchParams.keys()],['view','session','ref']);
   assert.equal(u.searchParams.get('view'),i?'fill':'plan');
   assert.equal(u.searchParams.get('session'),s);
   for(const key of ['owner','id','label'])assert.ok(!decodeURI(u.href).includes(a[key]));
   const ref=u.searchParams.get('ref');
   assert.match(ref,/^[0-9a-f]{24}$/);
   return ref;
  });
 };
 const refs=await links(account,day);
 assert.equal(refs[0],refs[1]);
 assert.deepEqual(await links(account,day,{test:true}),refs);
 assert.deepEqual(await links(account,day,{correction:true}),refs);
 assert.notEqual((await links({...account,id:'other'},day))[0],refs[0]);
 assert.notEqual((await links(account,'2026-12-08'))[0],refs[0]);
 await assert.rejects(accountFlexMessage(a,p,day,url),/missing report context/);
});
