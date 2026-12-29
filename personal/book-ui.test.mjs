import {test} from 'node:test';
import assert from 'node:assert/strict';
import {entryFromForm} from './public/book.js';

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
