import {test} from 'node:test';
import assert from 'node:assert/strict';
import {plan} from './engine.mjs';
const stocks=Object.fromEntries(Array.from({length:12},(_,i)=>[String(2000+i),{name:String(i),close:100,eligible:true,score:100-i,valid:true,near_high:1,relative15:true}]));
for(const mode of ['margin','cash'])test(mode+' capacity, nonmutation and cash reconciliation',()=>{
 const a={mode,cash:10000000,positions:Array.from({length:5},(_,i)=>({ticker:String(2000+i),shares:1000,entry_adjusted:100,entry_date:'2026-12-01'})),last_close:'2026-12-03'};
 const before=JSON.stringify(a);
 const p=plan(a,{date:'2026-12-04',scores:[75,49,49,49,35],stocks});
 assert.equal(JSON.stringify(a),before);
 assert.equal(p.model_version,mode==='cash'?'C6':'N7');
 assert.equal(p.core.length,5);
 assert.equal(p.tactical.length,mode==='cash'?5:1);
 assert.ok(p.projected.cash>=0);
 assert.ok(p.orders.every(o=>o.shares%(mode==='cash'?1:1000)===0));
 const delta=p.orders.reduce((v,o)=>v+(o.side==='buy'?-o.gross+o.principal-o.fee:o.gross-o.principal-o.interest-o.fee-o.tax),0);
 assert.ok(Math.abs(p.projected.cash-a.cash-delta)<.01);
});
test('stop is based on signal close, not next opening price',()=>{
 const a={mode:'cash',cash:1000000,positions:[{ticker:'2000',shares:100,entry_adjusted:100}]};
 const p=plan(a,{date:'2026-12-04',scores:[50],stocks:{...stocks,'2000':{...stocks['2000'],close:80,signal_close:100}}});
 assert.ok(!p.orders.some(o=>o.ticker==='2000'&&o.reason==='stop'));
});

test('VC-P2 excludes new entries but preserves eligible existing holding and cash strategy',()=>{
 const input=Object.fromEntries(Object.entries(stocks).map(([k,v],i)=>[k,{...v,vc_eligible:i>=2}]));
 const signal={date:'2026-12-04',scores:[35],stocks:input,margin_model:'VC-P2'};
 const a={mode:'margin',cash:10000000,positions:[{ticker:'2000',shares:1000,entry_adjusted:100}]};
 const p=plan(a,signal);assert.equal(p.model_version,'VC-P2');assert.ok(p.core.includes('2000'));assert.ok(!p.core.includes('2001'));assert.ok(!p.orders.some(o=>o.side==='buy'&&o.ticker==='2001'));
 const c=plan({mode:'cash',cash:10000000,positions:[]},signal);assert.ok(c.core.includes('2001'));
 assert.throws(()=>plan(a,{...signal,stocks}),/eligibility incomplete/);
});
