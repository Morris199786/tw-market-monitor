import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reportingSession,confirmClose} from './settlement.mjs';
test('previous session remains reportable until next open',()=>{for(const [session,minute,expected] of [['2026-12-09',539,'2026-12-08'],['2026-12-09',540,'2026-12-09'],['2026-12-12',800,'2026-12-11'],['2026-12-14',539,'2026-12-11'],['2026-12-28',539,'2026-12-24']])assert.equal(reportingSession({session,minute}),expected);});
test('late confirmation uses actual trading date',()=>{const a={last_close:'2026-12-07',revision:4};assert.equal(confirmClose(a,'2026-12-08',[],{session:'2026-12-09',minute:539}).pending_close.session,'2026-12-08');assert.throws(()=>confirmClose(a,'2026-12-08',[],{session:'2026-12-09',minute:540}));assert.throws(()=>confirmClose(a,'2026-12-08',[],{session:'2026-12-08',minute:539}));});
import {taipeiClock,processPending} from './settlement.mjs';
for (const mode of ['cash','margin']) {
 test(mode+' can confirm from 09:00 Taipei, without implying an available official close',async()=>{
  const session='2026-12-17',a={mode,positions:[],last_close:'2026-12-16',revision:2};
  const clock=t=>taipeiClock(new Date(session+'T'+t+'+08:00'));
  assert.throws(()=>confirmClose(a,session,[],clock('08:59:59')),/09:00/);
  for(const t of ['09:00:00','12:29:00','13:20:00','13:29:59','13:30:00','13:31:00','14:29:59','14:30:00']){
   const p=confirmClose(a,session,[],clock(t));
   assert.equal(p.pending_close.session,session);
   assert.equal(p.last_close,a.last_close);
   assert.equal(p.revision,3);
   const db={prepare:()=>({bind:()=>({first:async()=>null})})};
   assert.equal((await processPending(db,{state:JSON.stringify(p)})).status,'waiting');
  }
  assert.throws(()=>confirmClose({ ...a,last_close:session },session,[],clock('13:30:00')),/已結算/);
 });
}
