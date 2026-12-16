import {test} from 'node:test';
import assert from 'node:assert/strict';
import {risk,plan,fh25Limit} from './engine.mjs';
const stocks=Object.fromEntries([['7717',665],['6870',624],['4576',237],['7765',405.5],['2471',87.5]].map(([k,close],i)=>[k,{name:k,close,eligible:true,score:99-i,valid:true,near_high:1,relative15:true}]));
const signal={date:'2026-12-04',scores:[75,60.16],stocks,cash_model:'F-H2.5'};
test('cash rejects legacy signals, margin remains unchanged',()=>{const legacy={...signal};delete legacy.cash_model;assert.throws(()=>plan({mode:'cash',cash:3000000,positions:[]},legacy),/F-H2.5/);const a={mode:'margin',cash:6000000,positions:[]};assert.deepEqual(plan(a,legacy),plan(a,signal))});
test('cash A hysteresis and recovery',()=>{assert.equal(risk([75,49,49,50,49,49],'cash').target,25);assert.equal(risk([75,49,49,49],'cash').target,75);assert.equal(risk([75,49,49,49,39],'cash').target,100);assert.ok(Math.abs(risk([60],'cash').target-86.6666666667)<1e-8)});
test('margin recovery differs',()=>assert.equal(risk([75,49,49,49],'margin').target,50));
test('cash preview uses multiples of 100 shares, no borrowing, no account mutation',()=>{const a={mode:'cash',cash:3897004,positions:[]};const p=plan(a,signal);assert.equal(p.target,25);assert.equal(p.orders.length,5);assert.equal(p.projected.debt,0);assert.ok(p.projected.cash>=0);assert.ok(p.projected.stock<=a.cash*.25);assert.ok(p.orders.every(x=>x.shares>0&&x.shares%100===0));assert.deepEqual(a,{mode:'cash',cash:3897004,positions:[]});console.log('CASH_PREVIEW',JSON.stringify(p.orders.map(x=>[x.ticker,x.shares])));});
test('margin preview whole lots',()=>{const p=plan({mode:'margin',cash:20000000,positions:[]},signal);assert.equal(p.target,25);assert.ok(p.orders.every(x=>x.shares%1000===0));assert.ok(p.projected.debt>0);assert.ok(p.projected.cash>=0)});
test('stop uses strict inequality and no same-session buyback',()=>{const s={...signal,stocks:{...stocks,'7717':{...stocks['7717'],close:84}}};const p=plan({mode:'cash',cash:1000000,positions:[{ticker:'7717',shares:100,entry_adjusted:100}]},s);assert.equal(p.orders[0].reason,'stop');assert.ok(!p.orders.some(x=>x.ticker==='7717'&&x.side==='buy'))});
test('fail closed on missing held quote and cash account debt',()=>{assert.throws(()=>plan({mode:'cash',cash:100,positions:[{ticker:'X',shares:1,entry_adjusted:1}]},signal));assert.throws(()=>plan({mode:'cash',cash:100,positions:[{ticker:'7717',shares:1,entry_adjusted:1,principal:1}]},signal))});

test('FH25 limit uses Taiwan tick floor and only cash changes',()=>{
 assert.equal(fh25Limit(87.5),89.6);assert.equal(fh25Limit(302.5),310);assert.equal(fh25Limit(652),668);
 const a={mode:'margin',cash:6000000,positions:[]};
 assert.deepEqual(plan(a,signal),plan(a,{...signal,cash_model:'F-H2.5'}));
 const c=plan({...a,mode:'cash'},{...signal,cash_model:'F-H2.5'});
 assert.equal(c.model_version,'F-H2.5');assert.ok(c.orders.length>0);
 for(const o of c.orders){assert.equal(o.limit_price,fh25Limit(stocks[o.ticker].close));assert.equal(o.order_type,'day_limit')}
 assert.ok(c.projected.cash>=0);assert.equal(c.projected.debt,0);
});
test('FH25 early exit on trading days, not applied to old position or margin',()=>{
 const dates=['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04'];
 const s={...signal,score_dates:dates,cash_model:'F-H2.5',stocks:{...stocks,'7717':{...stocks['7717'],close:88,ma20:95}}};
 const a={mode:'cash',cash:6000000,positions:[{ticker:'7717',shares:100,entry_adjusted:100,entry_date:'2026-12-01'}]};
 assert.equal(plan(a,s).orders.find(o=>o.ticker==='7717'&&o.side==='sell')?.reason,'early_exit');
 assert.ok(!plan({...a,mode:'margin',positions:[{...a.positions[0],shares:1000}]},s).orders.some(o=>o.reason==='early_exit'));
});

test('VC-P2 new-entry gates preserve held stocks and F-H2.5 unchanged',()=>{
 const x={...signal,margin_model:'VC-P2',stocks:Object.fromEntries(Object.entries(stocks).map(([k,v],i)=>[k,{...v,vc_eligible:!['7717','6870'].includes(k)}]))};
 const a={mode:'margin',cash:20000000,positions:[{ticker:'7717',shares:1000,entry_adjusted:665}]};
 const p=plan(a,x);assert.equal(p.model_version,'VC-P2');assert.ok(p.core.includes('7717'));assert.ok(!p.core.includes('6870'));assert.ok(!p.orders.some(o=>o.ticker==='6870'&&o.side==='buy'));
 const c={mode:'cash',cash:6000000,positions:[]};assert.deepEqual(plan(c,x),plan(c,signal));
 assert.throws(()=>plan(a,{...x,stocks}),/eligibility incomplete/);
});

const evenStocks=Object.fromEntries(Array.from({length:6},(_,i)=>[
 String(1101+i),{name:'測試',eligible:true,score:99-i,close:100,valid:true,near_high:1,relative15:true}
]));
const evenSignal={...signal,scores:[30],stocks:evenStocks};
test('cash buys round down after the limit price and minimum commissions, never reallocating leftovers',()=>{
 const run=cash=>plan({mode:'cash',cash,positions:[]},evenSignal);
 // Each allocation covers 243 shares at the 102.5 limit, before rounding.
 const p=run(125000);
 assert.deepEqual(p.orders.map(o=>o.shares),[200,200,200,200,200]);
 assert.equal(p.projected.cash,125000-5*(200*102.5+20));
 assert.deepEqual(run(154000).orders.map(o=>o.shares),[300,300,300,300,300]);
 const exact=run(5*(100*102.5+20));
 assert.equal(exact.projected.cash,0);
 assert.deepEqual(exact.orders.map(o=>o.shares),[100,100,100,100,100]);
 const short=run(5*(100*102.5+20)-1);
 assert.deepEqual(short.orders,[]);
 assert.equal(short.projected.cash,51349);
 assert.equal(short.unallocated.length,5);
 assert.ok(short.unallocated.every(x=>x.limit_price===102.5&&x.reason.includes('100 股')));
});
test('cash proportional sales use 100 shares, full exits keep the exact balance',()=>{
 const position={ticker:'1101',shares:343,entry_adjusted:100};
 const run=(changes={})=>plan({mode:'cash',cash:0,positions:[{...position,...changes}]},{...evenSignal,scores:[75]});
 const trim=run();
 assert.equal(trim.orders[0].reason,'market_trim');
 assert.equal(trim.orders[0].shares,200);
 assert.equal(trim.projected.stock,143*100);
 assert.equal(run({shares:99}).orders.length,0);
 const exit=run({shares:243,entry_adjusted:150});
 assert.equal(exit.orders[0].reason,'stop');
 assert.equal(exit.orders[0].shares,243);
});
test('cash tactical entries use 100 shares, and a core below that minimum cannot force a reserve sale',()=>{
 const positions=Object.keys(evenStocks).slice(0,5).map(ticker=>({ticker,shares:100,entry_adjusted:100}));
 const p=plan({mode:'cash',cash:134567,positions},{...evenSignal,scores:[75,40,40,40]});
 const o=p.orders.find(o=>o.reason==='tactical_entry');
 assert.ok(o&&o.shares>0&&o.shares%100===0);
 positions[4]={...positions[4],ticker:'1106',tactical:true};
 const q=plan({mode:'cash',cash:0,positions},{...evenSignal,stocks:{...evenStocks,'1105':{...evenStocks['1105'],close:1000}}});
 assert.deepEqual(q.orders,[]);
 assert.deepEqual(q.tactical,['1106']);
});
