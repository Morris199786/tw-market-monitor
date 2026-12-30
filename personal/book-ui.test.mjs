import {test} from 'node:test';
import assert from 'node:assert/strict';
import {entryFromForm,home,holdings,preview,excelData,excelError} from './public/book.js';

const day='2026-11-30';
const d={book:{groups:[{positions:[{ticker:'00123A'}]},{positions:[]}]}};
const fields={date:day,group:'0',ticker:'００１２３ａ',price:'12.3',qty:'0.45',unit:'1000',fee:'12',name:'測試',category:'基金'};

test('typing a held ETF tops up only the selected account and keeps its classification',()=>{
 const f={type:'buy',index:-1};
 const order=entryFromForm(fields,d,f);
 assert.deepEqual(order,{group:0,index:0,type:'buy',date:day,shares:450,price:12.3,ticker:'00123A',fee:12,tax:0});
 assert.deepEqual(order,entryFromForm({...fields,name:undefined,category:undefined},d,f));
 const other=entryFromForm({...fields,group:'1'},d,f);
 assert.equal(other.group,1);
 assert.equal(other.index,undefined);
 assert.equal(other.category,'基金');
 assert.equal(other.name,'測試');
 assert.equal(other.ticker,'00123A');
});
test('correction and sell preserve the selected lot and validate fractional units',()=>{
 const corrected=entryFromForm({...fields,mark:'15'},d,{type:'adjust',index:0});
 assert.equal(corrected.category,'基金');
 assert.equal(corrected.mark,15);
 const sold=entryFromForm({...fields,tax:'3',category:undefined},d,{type:'sell',index:0});
 assert.equal(sold.tax,3);
 assert.equal(sold.index,0);
 assert.throws(()=>entryFromForm({...fields,qty:'0.0001'},d,{type:'buy',index:-1}),/1 股/);
});
test('backfill uses the selected day even when an ETF was sold out later',()=>{
 const current={revision:5,book:{groups:[{positions:[{ticker:'2233'}]}]}};
 const at={revision:5,book:{groups:[{positions:[{ticker:'00123A'}]}]}};
 const form={type:'sell',date:day,index:0,backfill:true,at};
 const order=entryFromForm({...fields,ticker:undefined},current,form);
 assert.equal(order.ticker,'00123A');
 assert.equal(order.date,day);
 const topUp=entryFromForm(fields,current,{...form,index:-1,type:'buy'});
 assert.equal(topUp.index,0);
 assert.throws(()=>entryFromForm({...fields,date:'2026-12-01'},current,form),/成交日期/);
 assert.throws(()=>entryFromForm(fields,{...current,revision:6},form),/當日庫存/);
});

function multiAccount(){
 const groups=['甲','乙'].map((name,i)=>({name,cash:2000,positions:[
  {name:'測試 ETF',ticker:'00980A',market:'twse',category:'基金',shares:100*(i+1),cost:12,mark:14,markDate:day}
 ]}));
 const summary={value:4200,assets:8200,cash:4000,unrealized:600,cumulative:590,
  groups:[{value:1400,cumulative:200,unrealized:200},{value:2800,cumulative:390,unrealized:400}]};
 const dates=[{day:'2026-11-27',assets:5200,cumulative:520,groups:[{cumulative:105},{cumulative:415}]},{day,...summary}];
 return {day,closed:day,latest:day,today:day,dates,daily:70,summary,book:{asOf:day,groups,trend:[]}};
}

test('daily account results use changes in earnings, excluding cash flows',()=>{
 const data=multiAccount(),view=home(data);
 assert.match(view,/今日損益/);
 assert.match(view,/data-group="0"[^]*?\+95</);
 assert.match(view,/data-group="1"[^]*?-25</);
 assert.match(home(data,'unrealized'),/data-group="1"[^]*?\+400</);
 assert.match(home(data,'cumulative'),/data-group="1"[^]*?\+390</);
 assert.match(home({...data,pending:1}),/今日損益.*暫估/);
 assert.match(home({...data,closed:'2026-11-27'}),/今日損益.*暫估/);
});

test('earliest statement shows cumulative results and does not offer current trade shortcuts',()=>{
 const data=multiAccount();
 const view=home({...data,dates:data.dates.slice(1),daily:null,latest:'2026-12-01'});
 assert.doesNotMatch(view,/value="daily"|data-act="quickbuy"|data-act="quicksell"/);
 assert.match(view,/data-group="0"[^]*?\+200</);
 assert.match(view,/data-group="1"[^]*?\+390</);
 assert.match(view,/累計損益/);
});

test('the same ETF can be traded from its own account card and historical cards are read-only',()=>{
 const data=multiAccount();
 const list=holdings(data,-1,'00980A');
 assert.match(list,/data-edit="0:0" data-kind="buy"[^>]*甲 00980A 買入/);
 assert.match(list,/data-edit="1:0" data-kind="sell"[^>]*乙 00980A 賣出/);
 assert.doesNotMatch(holdings(data,1,''),/data-edit="0:/);
 assert.doesNotMatch(holdings({...data,latest:'2026-12-01'},-1,''),/data-edit=|data-correct=/);
});

test('confirmation names the selected account and both ends of a transfer',()=>{
 const {book}=multiAccount();
 const example={before:book,after:book,meta:{group:'乙',to:'甲',ticker:'00980A'}};
 const buy={type:'buy',date:day,group:1,index:0,price:14,shares:1,tax:0,fee:0};
 assert.match(preview(example,buy,false),/確認記入 乙/);
 assert.match(preview(example,buy,true),/確認補登至 乙/);
 assert.match(preview(example,{type:'transfer',group:1,to:0,date:day},false),/確認從 乙 轉入 甲/);
});

test('original Excel uses the selected statement and the preceding day of the same revision',()=>{
 const now={...multiAccount(),revision:3};
 const prior={day:now.dates[0].day,book:{},summary:{},daily:-25,revision:3};
 const data=excelData(now,prior);
 assert.equal(data.priorDaily,-25);
 assert.equal(data.priorBook,prior.book);
 assert.equal(data.priorSummary,prior.summary);
 assert.equal(now.priorDaily,undefined);
 assert.throws(()=>excelData(now,{...prior,revision:4}),/重新整理/);
 assert.throws(()=>excelData(now,now),/重新整理/);
 const first=excelData({...now,day:prior.day},prior);
 assert.equal(first.priorBook,undefined);
 assert.equal(first.priorDaily,undefined);
});

test('failed original Excel offers an explicit standard export without exposing markup or raw errors',()=>{
 const alert=excelError(Error('找不到 <x>'));
 assert.match(alert,/role="alert">找不到 &lt;x&gt;/);
 assert.match(alert,/data-act="standardFallback"/);
 assert.doesNotMatch(excelError(Error('TypeError: technical detail')),/technical detail/);
 assert.doesNotMatch(excelError(Error('匯出失敗'),true),/standardFallback/);
});
