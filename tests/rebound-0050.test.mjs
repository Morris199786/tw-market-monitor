import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as personal from '../personal/engine.mjs';
import * as paper from '../scripts/strategy/engine.mjs';

test('isolated worker and website share the same overlay',()=>{
 const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
 assert.equal(read('../personal/rebound.mjs'),read('../scripts/strategy/rebound.mjs'));
});
const date='2026-12-14';
function setup(mode){
 const account={mode,cash:6000000,positions:[],last_close:'2026-12-11'};
 const stocks=Object.fromEntries(['1101','1102','1103','1104','1105','1106','1107','1108','1109','1110'].map((ticker,i)=>
 [ticker,{eligible:true,score:100-i,hold_score:100-i,close:50,vc_eligible:true}]));
 const signal={legacy0050:true,date,stocks,score_dates:['2026-12-11',date],scores:[71,46],cash_model:'F-H2.5',margin_model:'VC-P2',
   etf0050:{date,close:93},rebound:{date,state:'confirm',level:1,low:10000,close:10400,episode:date}};
 return {account,signal};
}
const tagged={ticker:'0050',shares:5000,mark:93,rebound:true,rebound_date:'2026-12-11',rebound_low:10000,entry_date:date,entry_adjusted:93,interest:0,principal:0};
const order=p=>p.orders.find(o=>o.ticker==='0050');
for(const [name,engine] of Object.entries({personal,paper}))for(const mode of ['margin','cash']){
 const check=(msg,cb)=>test(name+' '+mode+' '+msg,()=>{const {account,signal}=setup(mode);cb(account,signal,engine.plan)});
 check('independent cash position, conditional until open; ordinary buys preserved',(a,s,plan)=>{
  const base=plan(a,{...s,rebound:undefined});
  const p=plan(a,s),o=order(p);
  assert.equal(o.reason,'rebound_buy');
  assert.equal(o.principal,0);
  assert.equal(o.conditional,true);
  assert.equal(o.shares,6000);
  assert.equal(o.rebound_low,10000);
  assert.deepEqual(p.core,base.core);
  assert.deepEqual(p.orders.filter(i=>i!==o),base.orders);
  assert.ok(p.projected.exposure<=50);
  assert.equal(p.projected.cash,base.projected.cash-o.gross-o.fee);
  assert.equal(p.projected.stock,base.projected.stock+o.gross);
  assert.equal(p.projected.debt,base.projected.debt);
 });
 check('verified open, price gap, approved quantity, stale data and buyability',(a,s,plan)=>{
  const run=changes=>order(plan(a,{...s,reboundExecution:{maxShares:6000,indexOpen:10100,etfOpen:94,...changes}}));
  for(const indexOpen of [null,9999,10500.1,undefined])assert.equal(run({indexOpen}),undefined);
  for(const indexOpen of [10000,10500])assert.equal(run({indexOpen}).price,94);
  assert.equal(run({etfOpen:120}).shares,4000);
  assert.equal(run({maxShares:2000}).shares,2000);
  // A near-boundary price must leave room for the entire ETF commission.
  const capped=run({etfOpen:99.99});
  assert.equal(capped.shares,5000);
  assert.ok(capped.gross+capped.fee<=capped.reason_detail.budget);
  for(const x of [{maxShares:0},{buyable:false},{etfOpen:null}])assert.equal(run(x),undefined);
  for(const partial of [{scores:[76]},{scores:[30]},{etf0050:null},{etf0050:{date:'2026-12-11',close:80}},
    {rebound:{...s.rebound,close:10501}},{rebound:{...s.rebound,state:'active'}},
    {rebound:{...s.rebound,date:'2026-12-11'}}])assert.equal(order(plan(a,{...s,...partial})),undefined);
  assert.equal(order(plan({...a,cash:500000},s)),undefined);
 });
 check('no duplicate or stock signal sales; prior low stays fixed and exit tax is 0.1%',(a,s,plan)=>{
  a.positions=[{...tagged}];
  const p=plan(a,s);
  assert.ok(!order(p));assert.ok(!p.core.includes('0050'));
  assert.equal(p.before.equity,a.cash+465000);
  for(const [trigger,patch] of [['failed',{state:'failed'}],['low',{state:'active',low:9700,close:9999}],['warning',{state:'warning'}]]){
   const exit=plan(a,{...s,rebound:{...s.rebound,...patch}}),o=order(exit);
   assert.equal(exit.orders[0],o);assert.equal(o.reason,'rebound_exit');assert.equal(o.reason_detail.trigger,trigger);
   assert.equal(o.price,93);assert.equal(o.shares,5000);assert.equal(o.tax,465);
   assert.equal(exit.before.equity,p.before.equity);
   assert.ok(Math.abs(exit.projected.equity-(exit.before.equity-exit.orders.reduce((n,t)=>n+t.fee+t.tax,0)))<1e-6);
  }
 });
 check('release requires green plus defense off; stale sell retried and expiry bounded',(a,s,plan)=>{
  a.positions=[{...tagged}];s.rebound={...s.rebound,level:0,state:'active'};
  assert.ok(!order(plan(a,s)));
  const ss={...s,scores:[71,40,40,40]};
  assert.equal(order(plan(a,ss)).reason_detail.trigger,'green');
  const locked=plan(a,{...ss,reboundExecution:{etfOpen:null,sellable:false}});
  assert.equal(locked.rebound.trigger,'green');assert.ok(!order(locked));
  assert.equal(order(plan({...a,positions:[{...tagged,rebound_exit:'green'}]},s)).reason_detail.trigger,'green');
  const dates=Array.from({length:21},(_,i)=>'2026-10-'+String(i+1).padStart(2,'0'));
  const f=k=>engine.reboundTrigger({...tagged,rebound_date:dates[0]},{...s,date:dates[k],score_dates:dates,scores:[70]});
  assert.equal(f(19),null);assert.equal(f(20),'timeout');
 });
 check('close-only excess, full exits take priority',(a,s,plan)=>{
  const shares=50000;
  a.positions=[{...tagged,shares}];
  a.cash=1350000;
  s.scores=[71,42,41,41];s.rebound.state='active';
  s.reboundExecution={etfOpen:93,etfClose:96};
  const out=plan(a,s),cut=order(out);
  assert.equal(cut.reason,'rebound_trim');assert.equal(cut.price,96);
  assert.equal(cut.shares%1000,0);assert.ok(cut.shares>0&&cut.shares<=shares);
  assert.equal(order(plan(a,{...s,reboundExecution:{etfOpen:93,etfClose:92}})).shares,cut.shares);
  const full=order(plan(a,{...s,rebound:{...s.rebound,state:'warning'}}));
  assert.equal(full.reason,'rebound_exit');assert.equal(full.shares,shares);assert.equal(full.price,93);
 });
}
