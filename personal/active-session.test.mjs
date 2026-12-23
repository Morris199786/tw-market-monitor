import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activeInputs,sessionOpened,verifyActiveSignal,verifyActiveBase} from './active-session.mjs';

const day='2026-12-23';
const clock=(h='13:19:12')=>new Date(day+'T'+h+'+08:00');
const stocks=Object.fromEntries(Array.from({length:110},(_,i)=>[String(2000+i),{close:92,eligible:false}]));
const signal={date:'2026-12-22',schema:1,cash_model:'F-H2.5',margin_model:'VC-P2',stocks,
  holding_rank_version:'R-full-v1',margin_stocks:{...stocks,'6214':{close:123,eligible:false}},
  margin_pool:{pool:'D500+heatmap',pool_year:2026,cap_as_of:'2025-12-31',heatmap_count:110,extra_count:1,universe:111},
  scores:Array(60).fill(33),score_dates:Array.from({length:60},(_,i)=>new Date(Date.parse('2026-12-22')-(59-i)*86400000).toISOString().slice(0,10))};
const risk=Object.fromEntries(signal.score_dates.map(d=>[d,{ready:true,score:33}]));
const close={session:signal.date,taiex:100,quotes:signal.margin_stocks};
const base={schema:1,date:day,previous:signal.date,index:Array(20).fill(100),stocks:Object.fromEntries(
  Object.entries(signal.margin_stocks).map(([k,v])=>[k,{market:'tse',prices:Array(20).fill(v.close),
    cash:k!=='6214',margin:true,top10:1,volumes:Array(19).fill(2000),highs:[125,125],lows:[90,88]}]))};

function database(saved=signal,rank=base){
 return async (sql,params)=>{
   assert.match(sql,/^SELECT /);
   if(sql.includes('sqlite_master'))return {results:[{name:'rank_base'}]};
   if(sql.includes('FROM signals')){
     assert.deepEqual(params,[signal.date,day]);
     return {results:saved?[{session:signal.date,execution_session:day,payload:JSON.stringify(saved)}]:[]};
   }
   assert.match(sql,/FROM rank_base/);
   assert.deepEqual(params,[day]);
   return {results:rank?[{payload:JSON.stringify(rank)}]:[]};
 };
}

test('the day lock begins at 09:00 Taipei and a new completed close selects the next session',async()=>{
 for(const [when,expected] of [['08:59:59',false],['09:00:00',true],['13:39:00',true],['23:59:59',true]]){
   assert.equal(sessionOpened(day,clock(when)),expected);
   assert.equal(sessionOpened('2026-12-24',clock(when)),false);
   assert.equal(sessionOpened('2026-12-22',clock(when)),false);
 }
 for(const kind of ['signal','rank']){
   assert.equal(await activeInputs(kind,close,assert.fail,assert.fail,clock('08:59:59')),null);
   assert.equal(await activeInputs(kind,{session:day},assert.fail,assert.fail,clock('19:00:00')),null);
 }
});

test('repeated sector edits cannot resize the morning cash and D500 inputs or trigger writes',async()=>{
 const growing=structuredClone(close);
 const saved=database();
 for(const [time,ticker] of [['09:01:00','6214'],['13:00:00','3333'],['13:19:59','5555'],['13:21:00','6666']]){
   growing.quotes[ticker]??={close:77};
   for(const kind of ['signal','rank'])
     assert.deepEqual(await activeInputs(kind,growing,saved,()=>risk,clock(time)),{day,cash:110,margin:111});
 }
});

test('separate import paths handle missing signal, missing rank and absent table',async()=>{
 for(const kind of ['signal','rank']){
   const db=kind==='signal'?database(null,base):database(signal,null);
   assert.equal(await activeInputs(kind,close,db,()=>risk,clock()),null);
   const other=kind==='signal'?'rank':'signal';
   assert.equal((await activeInputs(other,close,db,()=>risk,clock())).day,day);
 }
 assert.equal(await activeInputs('rank',close,async()=>({results:[]}),assert.fail,clock()),null);
});

test('a lock must not hide a bad model, changed close, risk series or ETF mismatch',()=>{
 assert.throws(()=>verifyActiveSignal({...signal,cash_model:'other'},close,risk));
 assert.throws(()=>verifyActiveSignal(signal,close,{...risk,[signal.date]:{ready:true,score:1}}));
 assert.throws(()=>verifyActiveSignal(signal,close,{...risk,[signal.date]:{...risk[signal.date],etf00992A:{close:10}}}));
 const changed=structuredClone(close);
 changed.quotes['6214'].close=111;
 assert.throws(()=>verifyActiveSignal(signal,changed,risk));
 assert.throws(()=>verifyActiveBase(base,changed));
});

test('a suspension can be missing without accepting stale history or empty mode coverage',()=>{
 const sparse=structuredClone(close);
 delete sparse.quotes['2000'];
 assert.doesNotThrow(()=>verifyActiveBase(base,sparse));
 assert.doesNotThrow(()=>verifyActiveSignal(signal,sparse,risk));
 assert.throws(()=>verifyActiveBase({...base,previous:'2026-12-21'},close));
 assert.throws(()=>verifyActiveBase(base,{...close,taiex:111}));
 assert.throws(()=>verifyActiveBase({...base,stocks:{}},close));
 const damaged=structuredClone(base);
 damaged.stocks['2001'].top10=10;
 assert.throws(()=>verifyActiveBase(damaged,close));
 for(const quote of Object.values(damaged.stocks)){quote.top10=null;quote.margin=false;}
 assert.throws(()=>verifyActiveBase(damaged,close));
});
