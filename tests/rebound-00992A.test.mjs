import test from 'node:test';
import assert from 'node:assert/strict';
import * as personal from '../personal/engine.mjs';
import * as website from '../scripts/strategy/engine.mjs';
import {reboundWaves} from '../scripts/rebound_wave.cjs';

const date='2026-11-24', code='00992A';
const setup=(mode)=>{
 const account={mode,cash:6000000,positions:[],last_close:'2026-11-23'};
 const stocks=Object.fromEntries(Array.from({length:10},(_,i)=>[String(2300+i),
  {name:'stock'+i,close:52,eligible:true,score:99-i,vc_eligible:true,hold_score:80-i}]));
 const signal={date,scores:[80,62],score_dates:['2026-11-23',date],stocks,
  cash_model:'F-H2.5',margin_model:'VC-P2',etf00992A:{date,close:12.41,low:11.4},
  rebound:{date,state:'watch',wave:'2026-11-19',first:true,rapid:true,dayReturn:.08993,drawdown:-.18582,close:39000}};
 return {account,signal};
};
const onlyETF=p=>p.orders.find(o=>o.rebound);
const stocks=p=>p.orders.filter(o=>!o.rebound);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' != '+b);
function holding(a,price=12){
 const shares=70000;
 a.cash-=price*shares;
 a.positions.push({ticker:code,name:'主動群益科技創新',shares,rebound:true,mark:price,
   entry_price:price,entry_date:'2026-11-23',rebound_date:'2026-11-20',rebound_trigger:'rapid',
   principal:0,interest:0});
}
test('strict drawdown, inclusive spike, no repeat even after stop, reset after +10% off low',()=>{
 const data=[100,90,89,89*1.03,88,92,98,87,91].map((index,i)=>({date:String(i),index}));
 const m=reboundWaves(data,new Map([['3',{status:'confirm'}],['5',{status:'confirm'}]]));
 assert.equal(m.get('1').wave,'1'); assert.equal(m.get('3').wave,'2');
 assert.deepEqual([...m].filter(([,r])=>r.first).map(([d])=>d),['3','8']);
 assert.equal(m.get('5').first,false);
});
for(const [key,engine] of Object.entries({personal,website}))for(const mode of ['cash','margin']){
 const check=(msg,fn)=>test(key+' '+mode+' '+msg,()=>{const {account:a,signal:s}=setup(mode);fn(a,s,engine.plan);});
 const lot=mode==='cash'?100:1000;
 check('two independent conditions, never duplicate, ETF tick and cash-only funding',(a,s,plan)=>{
  const base=plan(a,{...s,rebound:undefined});
  const confirm={state:'confirm',low:37500,episode:date};
  for(const [type,patch] of [['rapid',{}],['confirm',{...confirm,rapid:false}],['both',confirm]]){
   const p=plan(a,{...s,rebound:{...s.rebound,...patch}});
   const o=onlyETF(p);
   assert.equal(p.orders.filter(o=>o.rebound).length,1);
   assert.equal(o.ticker,code); assert.equal(o.reason_detail.trigger,type);
   assert.equal(o.rebound_trigger,type);assert.equal(o.principal,0);
   assert.equal(o.limit_price,13.65);assert.equal(o.reason_detail.shares_at_limit%lot,0);
   assert.ok(o.reason_detail.shares_at_limit*o.limit_price*1.000399<=o.reason_detail.budget);
   assert.equal(o.reference_price,12.41);
   assert.equal(o.reason_detail.lot,lot); assert.equal(o.shares%lot,0);
   assert.equal(o.shares,mode==='cash'?72400:72000);
   assert.equal(o.reason_detail.budget,Math.min(.15*base.projected.equity,base.projected.cash));
   assert.ok(o.gross+o.fee<=o.reason_detail.budget);
   assert.deepEqual(p.core,base.core);assert.deepEqual(p.tactical,base.tactical);
   assert.deepEqual(stocks(p),base.orders);
   near(p.projected.cash,base.projected.cash-o.gross-o.fee);
   near(p.projected.equity,base.projected.equity-o.fee);
  }
 });
 check('no legacy fallback, stale data, repeated wave or insufficient cash',(a,s,plan)=>{
  for(const patch of [{first:false},{dayReturn:.029},{date:'2026-11-20'},{drawdown:-.1}]){
   assert.equal(onlyETF(plan(a,{...s,rebound:{...s.rebound,...patch}})),undefined);
  }
  for(const q of [null,{date:'2026-11-20',close:11}]){
   assert.equal(onlyETF(plan(a,{...s,etf00992A:q,etf0050:{date,close:95}})),undefined);
  }
  assert.equal(onlyETF(plan({...a,cash:3000},s)),undefined);
  const old={...s,etf0050:{date,close:93},rebound:{...s.rebound,state:'confirm',low:37500,episode:date}};
  delete old.etf00992A;
  assert.equal(onlyETF(plan(a,old)),undefined);
 });
 check('approved gap up resizes, never upsize or exceed a locked price or budget',(a,s,plan)=>{
  const o=onlyETF(plan(a,s));
  const x={date:'2026-11-25',etfOpen:13.30,maxShares:o.shares,budget:o.reason_detail.budget,limitPrice:o.limit_price,buyable:true};
  const run=opts=>onlyETF(plan(a,{...s,reboundExecution:{...x,...opts}}));
  const gap=run({});
  assert.ok(gap.shares<o.shares&&gap.shares%lot===0);
  assert.ok(gap.gross+gap.fee<=x.budget);
  assert.equal(run({etfOpen:11.85}).shares,o.shares);
  for(const patch of [{maxShares:0},{budget:0},{limitPrice:13.29},{etfOpen:13.66},{buyable:false}]){
   assert.equal(run(patch),undefined);
  }
 });
 check('a held ETF cannot displace stock orders or reduce the target on recovery',(a,s,plan)=>{
  s.etf00992A.close=12;
  const before=plan(a,{...s,rebound:undefined});
  holding(a);
  const held=plan(a,s);
  assert.equal(onlyETF(held),undefined);assert.deepEqual(stocks(held),before.orders);
  assert.deepEqual(held.core,before.core);assert.equal(held.target,before.target);
  near(held.before.equity,before.before.equity);
  near(held.projected.stock,before.projected.stock+840000);
  near(held.projected.cash,before.projected.cash-840000);
  assert.ok(held.projected.cash>=0);
  // Warning/green are not exits. No individual stock stops apply to 00992A.
  s.rebound={...s.rebound,state:'warning',level:0};
  assert.equal(onlyETF(plan(a,s)),undefined);
 });
 check('individuals first, including after a full cash target returns',(a,s,plan)=>{
  s.etf00992A.close=12;s.scores=mode==='cash'?[35]:[35,35,35,35,35];
  holding(a);
  // Margin account test includes other locked receivables that cannot be spent.
  if(mode==='margin'){a.cash-=620000;a.receivables=620000;}
  const p=plan(a,s),sale=onlyETF(p);
  {
   assert.equal(sale?.reason_detail.trigger,'reserve');
   assert.equal(p.orders[0].ticker,code);
   const released=sale.gross-sale.fee-sale.tax;
   const stockOnly=plan({...a,cash:a.cash+released,positions:[]},{...s,rebound:undefined});
   assert.deepEqual(stocks(p),stockOnly.orders);
   near(p.projected.cash,stockOnly.projected.cash);
   const locked=plan(a,{...s,reboundExecution:{etfOpen:12,sellable:false}});
   assert.equal(onlyETF(locked),undefined);assert.ok(locked.projected.cash>=0);
  }
  if(mode==='margin'){
   const funded=plan({...a,cash:a.cash+620000,receivables:0},s);
   assert.equal(onlyETF(funded),undefined);
   assert.ok(funded.projected.exposure>200);
  }
  assert.ok(p.projected.cash>=0);
 });
 check('stop, opening gaps, exact holding window and no early sale',(a,s,plan)=>{
  holding(a);
  const run=extra=>plan(a,{...s,...extra});
  const opened=onlyETF(run({reboundExecution:{etfOpen:10,sellable:true}}));
  assert.equal(opened.reason_detail.trigger,'stop');assert.equal(opened.price,10);
  assert.equal(opened.rebound_trigger,'rapid');assert.equal(opened.tax,700);
  const touched=onlyETF(run({etf00992A:{date,low:10.8,close:11.5}}));
  assert.equal(touched.reason_detail.trigger,'stop');
  const dates=['2026-11-23','2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04'];
  const count=n=>onlyETF(run({score_dates:dates,date:dates[n-1],etf00992A:{date:dates[n-1],close:12,low:11}}));
  assert.equal(count(9),undefined);assert.equal(count(10).reason_detail.trigger,'timeout');
 });
}
