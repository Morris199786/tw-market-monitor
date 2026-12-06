import {test} from 'node:test';import assert from 'node:assert/strict';import {eligible,message,daily} from './push.mjs';
const day='2026-12-04',a={label:'Test',mode:'cash',tracking:'manual',enabled:1},state={positions:[],receivables:0};
test('both cash and margin manual accounts are eligible only with reconciled positions',()=>{for(const mode of ['cash','margin']){assert.equal(eligible({...a,mode},state,day),true);assert.equal(eligible({...a,mode},{...state,positions:[{}],last_close:day},day),true);assert.equal(eligible({...a,mode},{...state,positions:[{}]},day),false)}assert.equal(eligible({...a,enabled:0},state,day),false);assert.equal(eligible({...a,tracking:'paper'},state,day),false);assert.equal(eligible(a,{...state,pending_close:{}},day),false);assert.equal(eligible(a,{...state,last_close:'2026-12-03'},day),false)});
test('push message displays lots, whole currency and identical stored orders',()=>{const p={orders:[{side:'buy',ticker:'2330',name:'Test',shares:1200,price:100}],signal_date:day,score:40,target:80,before:{equity:100000.3},projected:{cash:5000.45}};const t=message(a,p,'2026-12-07','https://liff.line.me/test');assert.match(t,/1.2張/);assert.match(t,/5,000 元/);assert.match(t,/2026-12-07/);assert.match(t,/https:\/\/liff.line.me\/test/)});
test('disabled push cannot contact LINE or DB',async()=>assert.deepEqual(await daily({ENABLE_PUSH:'false'}),{status:'disabled'}));

import {pushSession} from './push.mjs';
test('Taipei evening targets only the next calendar day when it is a trading day',()=>{
 const at=s=>Date.parse(s+'T23:00:00+08:00');
 assert.equal(pushSession('evening',at('2026-12-06')),'2026-12-07');
 assert.equal(pushSession('evening',at('2026-12-04')),null);
 assert.equal(pushSession('evening',at('2026-12-24')),null);
 assert.equal(pushSession('morning',Date.parse('2026-12-07T08:30:00+08:00')),'2026-12-07');
});
