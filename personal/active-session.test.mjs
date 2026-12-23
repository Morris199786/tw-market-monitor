import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sessionOpened,membershipOnly,verifyActiveBase} from './active-session.mjs';

const day='2026-12-23';
const stocks=Object.fromEntries(Array.from({length:110},(_,i)=>[String(2000+i),{close:92,eligible:false}]));
const signal={date:'2026-12-22',schema:1,cash_model:'F-H2.5',margin_model:'VC-P2',stocks,
  scores:Array(60).fill(33),score_dates:Array.from({length:60},(_,i)=>new Date(Date.parse('2026-12-22')-(59-i)*86400000).toISOString().slice(0,10))};

test('Taipei open guards only the already active day, not the next signal',()=>{
 for(const [when,expected] of [['08:59:59',false],['09:00:00',true],['13:39:00',true],['23:59:59',true]]){
   const clock=new Date(day+'T'+when+'+08:00');
   assert.equal(sessionOpened(day,clock),expected);
   assert.equal(sessionOpened('2026-12-24',clock),false);
   assert.equal(sessionOpened('2026-12-22',clock),false);
 }
});

test('a new cash constituent cannot rewrite or hide changes to today’s frozen order inputs',()=>{
 const next=structuredClone(signal);
 next.stocks['9999']={close:123,eligible:false};
 next.stocks['2001'].hold_score=50;
 assert.equal(membershipOnly(signal,next,day),true);
 assert.equal(membershipOnly(signal,signal,day),false);
 assert.equal(membershipOnly(signal,{...next,margin_model:'other'},day),false);
 assert.equal(membershipOnly(signal,{...next,scores:[]},day),false);
 next.stocks['2001'].close=99;
 assert.equal(membershipOnly(signal,next,day),false);
 assert.equal(signal.stocks['2001'].close,92);
});

test('active base tolerates list changes only with matching session and price history',()=>{
 const base={schema:1,date:day,previous:signal.date,index:Array(20).fill(100),stocks:Object.fromEntries(
  Object.keys(stocks).map(k=>[k,{market:'tse',prices:Array(20).fill(92),cash:true,margin:true,top10:1,volumes:Array(19).fill(2000),highs:[94,95],lows:[90,88]}]))};
 const next=structuredClone(base);
 next.stocks['9999']={market:'otc',cash:true};
 assert.doesNotThrow(()=>verifyActiveBase(base,next));
 assert.throws(()=>verifyActiveBase({...base,previous:'2026-12-21'},next));
 assert.throws(()=>verifyActiveBase({...base,stocks:{}},next));
 const damaged=structuredClone(base);
 damaged.stocks['2001'].top10=10;
 assert.throws(()=>verifyActiveBase(damaged,next));
 for(const quote of Object.values(damaged.stocks)){quote.top10=null;quote.margin=false;}
 assert.throws(()=>verifyActiveBase(damaged,next));
 next.stocks['2001'].prices[0]=99;
 assert.throws(()=>verifyActiveBase(base,next));
});

test('moving a D500 extra into the cash pool changes rank scores but not shared quotes',()=>{
 const previous={...signal,margin_stocks:{...stocks,'9999':{close:123,eligible:false,hold_score:60}},
   margin_pool:{pool:'D500+heatmap',pool_year:2026,cap_as_of:'2025-12-31',heatmap_count:110,extra_count:1,universe:111}};
 const next=structuredClone(previous);
 next.stocks['9999']={close:123,eligible:false};
 next.margin_pool.heatmap_count++;
 next.margin_pool.extra_count--;
 next.margin_stocks['9999'].hold_score=61;
 assert.equal(membershipOnly(previous,next,day),true);
 next.margin_stocks['9999'].close=125;
 assert.equal(membershipOnly(previous,next,day),false);
 delete next.stocks['9999'];
 next.margin_stocks['9999'].close=123;
 assert.equal(membershipOnly(previous,next,day),false);
});
