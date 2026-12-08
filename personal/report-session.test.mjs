import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reportingSession,confirmClose} from './settlement.mjs';
test('previous session remains reportable until next open',()=>{for(const [session,minute,expected] of [['2026-12-09',539,'2026-12-08'],['2026-12-09',540,'2026-12-09'],['2026-12-12',800,'2026-12-11'],['2026-12-14',539,'2026-12-11'],['2026-12-28',539,'2026-12-24']])assert.equal(reportingSession({session,minute}),expected);});
test('late confirmation uses actual trading date',()=>{const a={last_close:'2026-12-07',revision:4};assert.equal(confirmClose(a,'2026-12-08',[],{session:'2026-12-09',minute:539}).pending_close.session,'2026-12-08');assert.throws(()=>confirmClose(a,'2026-12-08',[],{session:'2026-12-09',minute:540}));assert.throws(()=>confirmClose(a,'2026-12-08',[],{session:'2026-12-08',minute:869}));});
