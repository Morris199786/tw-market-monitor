import test from 'node:test';
import assert from 'node:assert/strict';
import {applyEntry,markBook,summarize,validateBook} from './book-model.mjs';

const opening='2026-12-01',date='2026-12-02',later='2026-12-03';
const sample=()=>({
 asOf:opening,
 groups:[
  {name:'一',cash:100,realized:-4,positions:[
   {ticker:'００９８０ａ',name:'基金',shares:5,cost:10,mark:12,category:'ETF'},
   {ticker:'',name:'待核對',shares:2,cost:20,mark:13,category:'其他'}]},
  {name:'二',cash:700,realized:5,positions:[
   {ticker:'00980A',name:'基金',shares:3,cost:8,mark:12,category:'ETF'}]}
 ],
 history:[{period:'2024 上半年',amounts:[11,29]},{period:'2024 下半年',amounts:[-2,14]}],
 previousPnl:56,trend:[{date:'2026-11-30',value:170}],
 reserves:{asOf:'2026-11-20',rate:32,items:[{name:'備用',twd:100,usd:90,deposit:30,interest:4}]}
});
function entry(type,fields={}){return {date,type,group:0,...fields}}
function fails(run){
 assert.throws(run,e=>e.status===400&&/[\u4e00-\u9fff]/.test(e.message));
}
function near(a,b){assert.ok(Math.abs(a-b)<1e-8,a+' ≠ '+b)}

test('import creates independent, whitelisted data and keeps unmatched rows',()=>{
 const raw=sample();
 raw.groups[0].positions.push({...raw.groups[0].positions[1],name:'待確認'});
 raw.owner='other';
 raw.groups[0].positions[0].value=333;
 const book=validateBook(raw);
 assert.deepEqual(book.groups[0].positions.map(p=>p.ticker),['00980A','','']);
 assert.equal(book.groups[0].positions[0].markDate,opening);
 assert.ok(!('owner' in book)&&!('value' in book.groups[0].positions[0]));
 assert.deepEqual(book,validateBook(book));
 book.history[0].amounts[1]=42;
 book.reserves.items[0].twd=42;
 book.trend[0].value=42;
 assert.equal(raw.history[0].amounts[1],29);
 assert.equal(raw.reserves.items[0].twd,100);
 assert.equal(raw.trend[0].value,170);
});

test('group cost bases stay independent, historic P/L and cash enter totals only once',()=>{
 const book=validateBook(sample());
 assert.deepEqual(summarize(book),{
  value:122,cash:800,assets:922,unrealized:8,cumulative:61,
  groups:[
   {value:86,cash:100,assets:186,unrealized:-4,realized:-4,cumulative:1},
   {value:36,cash:700,assets:736,unrealized:12,realized:5,cumulative:60}
  ],
  categories:[{name:'ETF',value:96,unrealized:22},{name:'其他',value:26,unrealized:-14}]
 });
});

test('buy adds fees to the moving average, sell realizes only the disposed share basis',()=>{
 const book=validateBook(sample()),before=structuredClone(book);
 const bought=applyEntry(book,entry('buy',{ticker:'00980a',index:0,shares:3,price:13,fee:1}));
 const g=bought.groups[0],p=g.positions[0];
 assert.deepEqual(book,before);
 assert.deepEqual(bought.groups[1],book.groups[1]);
 assert.equal(g.cash,60);
 assert.equal(p.cost,90/8);
 assert.equal(p.markDate,opening);
 const sold=applyEntry(bought,entry('sell',{index:0,shares:3,price:15,fee:2,tax:1}));
 assert.equal(sold.groups[0].cash,102);
 assert.equal(sold.groups[0].positions[0].shares,5);
 assert.equal(sold.groups[0].positions[0].cost,p.cost);
 assert.equal(sold.groups[0].realized,-4+42-3*p.cost);
 const exited=applyEntry(sold,entry('sell',{index:0,shares:5,price:15}));
 assert.deepEqual(exited.groups[0].positions,[book.groups[0].positions[1]]);
 assert.equal(exited.groups[0].realized,-4+42+75-90);
 assert.equal(exited.groups[0].cash,177);
 const start=summarize(book),end=summarize(exited);
 near(end.assets-start.assets,end.cumulative-start.cumulative);
});

test('new symbols use provisional marks, then same-day official close and fee-inclusive basis',()=>{
 const book=applyEntry(sample(),entry('buy',{ticker:'  ００９８１ａ ',price:10.1,shares:9,fee:1}));
 const p=book.groups[0].positions.at(-1);
 assert.equal(p.ticker,'00981A');
 assert.equal(p.estimated,true);
 near(p.cost,(90.9+1)/9);
 near(book.groups[0].cash,8.1);
 const next=markBook(book,date,{'00981A':{close:12,session:date}}).groups[0].positions.at(-1);
 assert.equal(next.mark,12);
 assert.ok(!next.estimated);
 assert.equal(p.mark,10.1);
});

test('insufficient cash, overselling, stale indices, malformed trades and duplicates are rejected atomically',()=>{
 const book=validateBook(sample()),snapshot=structuredClone(book);
 const add=entry('buy',{ticker:'0050',shares:3,price:1});
 for(const e of [
  {...add,group:3},{...add,group:'0'},{...add,index:-1},{...add,index:0},
  {...add,ticker:'00980a'},{...add,ticker:'００９８０+'},{...add,ticker:50},
  {...add,ticker:''},{...add,shares:0},{...add,shares:1.2},{...add,price:-1},
  {...add,fee:-1},{...add,tax:NaN},{...add,price:100},{...add,fee:99},
  {...add,price:'3'},{...add,price:Infinity},{...add,date:'2026-11-30'},
  entry('sell',{index:0,shares:6,price:10}),entry('sell',{shares:1,price:10}),
  entry('cash',{amount:-101}),entry('cash',{amount:0}),entry('dividend',{amount:-1}),
  entry('adjust',{index:0,shares:1,price:2,mark:0}),
  entry('adjust',{index:1,shares:1,price:2,ticker:'00980a'}),entry('other'),null
 ])fails(()=>applyEntry(book,e));
 assert.deepEqual(book,snapshot);
});

test('inventory correction updates an unmatched symbol or removes it without moving cash',()=>{
 const book=validateBook(sample());
 const corrected=applyEntry(book,entry('adjust',{index:1,ticker:'0050',category:'ETF',shares:4,price:10,mark:9.6}));
 const p=corrected.groups[0].positions[1];
 assert.equal(p.ticker,'0050');
 assert.equal(p.mark,9.6);
 assert.equal(p.markDate,date);
 assert.equal(p.cost,10);
 assert.equal(p.shares,4);
 assert.equal(summarize(corrected).categories.length,1);
 const cleared=applyEntry(corrected,entry('adjust',{index:1,shares:0}));
 assert.equal(cleared.groups[0].positions.length,1);
 assert.equal(cleared.groups[0].cash,100);
 assert.equal(cleared.groups[0].realized,-4);
});

test('cash flows, dividends, renames and reserves have distinct financial effects',()=>{
 const book=validateBook(sample());
 const initial=summarize(book);
 const funded=applyEntry(book,entry('cash',{amount:1000}));
 const reduced=applyEntry(funded,entry('cash',{amount:-300}));
 assert.equal(summarize(reduced).assets,initial.assets+700);
 assert.equal(summarize(reduced).cumulative,initial.cumulative);
 const paid=applyEntry(reduced,entry('dividend',{amount:10}));
 assert.equal(summarize(paid).cumulative,initial.cumulative+10);
 assert.equal(summarize(paid).assets,initial.assets+710);
 const renamed=applyEntry(paid,entry('rename',{name:' 新組別 '}));
 assert.equal(renamed.groups[0].name,'新組別');
 const updated=applyEntry(renamed,{date,type:'reserves',reserves:{...book.reserves,asOf:date,rate:30}});
 assert.equal(updated.reserves.rate,30);
 assert.deepEqual(summarize(updated),summarize(paid));
 assert.equal(book.reserves.rate,32);
 fails(()=>applyEntry(renamed,{date,type:'reserves',reserves:{...book.reserves,asOf:later}}));
});

test('stale, unpriced or malformed quotes never advance the date; opening and previous totals stay immutable',()=>{
 const book=validateBook(sample());
 for(const q of [null,{session:opening,close:9},{session:date,close:-1},{session:date,close:'9'},{session:date,close:NaN}]){
  assert.deepEqual(markBook(book,date,{'00980A':q}),book);
 }
 const marked=markBook(book,date,{'00980A':{close:15,session:date}});
 for(const g of marked.groups)assert.equal(g.positions[0].mark,15);
 assert.equal(marked.groups[0].positions[1].markDate,opening);
 assert.equal(marked.groups[0].positions[0].markDate,date);
 assert.equal(book.groups[0].positions[0].mark,12);
 for(const k of ['asOf','previousPnl','history','trend','reserves'])assert.deepEqual(marked[k],book[k]);
 assert.deepEqual(markBook(marked,opening,{'00980A':{close:8,session:opening}}),marked);
});

test('corporate actions persist until the specific group is reviewed; replay cannot reflag a corrected mark',()=>{
 const quotes={'00980A':{close:5,session:date,corporateAction:true}};
 const flagged=markBook(sample(),date,quotes);
 const checked=applyEntry(flagged,entry('adjust',{index:0,shares:10,price:5}));
 const replay=markBook(checked,date,quotes);
 const next=markBook(replay,later,{'00980A':{close:6,session:later,corporateAction:false}});
 assert.equal(flagged.groups[0].positions[0].review,true);
 assert.ok(!next.groups[0].positions[0].review);
 assert.equal(next.groups[1].positions[0].review,true);
});

test('invalid book shapes and financial inputs fail as user errors',()=>{
 for(const mutate of [
  b=>b.asOf='2026-02-30',b=>b.groups=[],b=>b.groups[0].cash=-1,b=>b.history[0].amounts.pop(),
  b=>b.previousPnl='0',b=>b.trend[0].value=Infinity,b=>b.groups[1].name=' ',
  b=>b.groups[0].positions[0].ticker=980,b=>b.groups[0].positions[0].mark=null,
  b=>b.groups[0].positions[0].shares=1.2,b=>b.groups[0].positions[0].cost=0,
  b=>b.groups[0].positions.push(b.groups[0].positions[0]),
  b=>b.reserves.rate=0,b=>b.reserves.items[0].deposit=NaN
 ]){
  const b=sample();
  mutate(b);
  fails(()=>validateBook(b));
 }
});

test('a transfer moves only cash between distinct groups and cannot overspend',()=>{
 const book=validateBook(sample()),before=structuredClone(book);
 const send=entry('transfer',{amount:100,to:1});
 const moved=applyEntry(book,send);
 assert.deepEqual(moved.groups.map(g=>g.cash),[0,800]);
 for(const key of ['assets','cash','cumulative','unrealized']){
  assert.equal(summarize(moved)[key],summarize(book)[key]);
 }
 for(const fields of [{group:-1},{to:0},{to:2},{to:'1'},{amount:0},{amount:-10},{amount:100.01},{amount:Infinity}]){
  fails(()=>applyEntry(book,{...send,...fields}));
 }
 assert.deepEqual(book,before);
});

test('group names stay unambiguous on import and rename, including spacing and full-width letters',()=>{
 const book=sample();
 book.groups[0].name='帳戶 A';
 fails(()=>applyEntry(book,entry('rename',{group:1,name:' 帳戶 ａ '})));
 book.groups[1].name='帳戶 A ';
 fails(()=>validateBook(book));
});

test('assigning a missing symbol retains the original price and the worksheet allocation pool',()=>{
 const b=sample();
 b.groups[0].positions[1].weightGroups=[0,1];
 const corrected=applyEntry(b,entry('adjust',{index:1,shares:2,price:20,ticker:'00947'}));
 const p=corrected.groups[0].positions[1];
 assert.equal(p.ticker,'00947');
 assert.equal(p.mark,13);
 assert.equal(p.markDate,opening);
 assert.deepEqual(p.weightGroups,[0,1]);
 assert.deepEqual(summarize(corrected),summarize(b));
 for(const bad of [[3],[-1],[0,0],[],['1']]){
  b.groups[0].positions[1].weightGroups=bad;
  fails(()=>validateBook(b));
 }
});
