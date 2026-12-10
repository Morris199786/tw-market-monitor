import {test} from 'node:test';
import assert from 'node:assert/strict';
import {effectiveEvents,replay,historicalChange,withinWeek} from './historical-replay.mjs';
import {valuation} from './accounting.mjs';
const d1='2026-12-07',d2='2026-12-08',d3='2026-12-09',today='2026-12-10';
const config={discount:2.8,minFee:20,taxRate:.003,interestRate:.0625};
const fill=(session,side,shares,price,ticker='2330')=>({session,side,shares,price,ticker,source:'manual_'+side});
function fixture(mode){
 const rows=[{id:'a',kind:'buy',payload:fill(d1,'buy',2000,100)},{id:'c1',kind:'reconcile',payload:{session:d1,phase:'settled',valuation:{}}},{id:'b',kind:'sell',payload:fill(d2,'sell',1000,110)},{id:'c2',kind:'reconcile',payload:{session:d2,phase:'settled',valuation:{}}},{id:'c3',kind:'reconcile',payload:{session:d3,phase:'settled',valuation:{}}}];
 const evidence=new Map([d1,d2,d3].map((day,i)=>[day,{session:day,previousSession:['2026-12-04',d1,d2][i],taiex:23000+i*100,previousTaiex:22900+i*100,quotes:Object.fromEntries(['2330','2317'].map(ticker=>[ticker,{session:day,close:105+i*5,corporateAction:false}]))}]));
 const history=effectiveEvents(rows);
 const target=replay({mode,initialCapital:1000000,costs:config},history,evidence);
 return {target,history,evidence};
}
function change(f,session=d1,targetId=null,requestId='added'){return {session,targetId,requestId,fill:f,today,reportSession:today};}
test('seven calendar days, trading days only',()=>{assert.equal(withinWeek('2026-12-04',today),true);assert.equal(withinWeek('2026-12-03',today),false);assert.equal(withinWeek('2026-12-06',today),false);assert.equal(withinWeek('2026-12-11',today),false);});
test('cash backfill reconstructs three daily returns and holdings without mutating source',()=>{const {target,history,evidence}=fixture('cash');const old=structuredClone(target);const x=historicalChange(target,history,evidence,change(fill(d1,'buy',537,80,'2317')));assert.equal(x.next.positions.find(p=>p.ticker==='2317').shares,537);assert.equal(x.next.performance.curve.length,3);assert.notEqual(x.next.performance.curve[0].return,target.performance.curve[0].return);assert.equal(x.next.last_close,d3);assert.deepEqual(target,old);assert.equal(x.next.revision,target.revision+1);});
test('margin replay recalculates interest and realized profit',()=>{const {target,history,evidence}=fixture('margin');const x=historicalChange(target,history,evidence,change(fill(d1,'buy',2000,90),d1,'a'));assert.notEqual(x.next.realized,target.realized);assert.notEqual(valuation(x.next).interest,valuation(target).interest);assert.equal(x.next.positions[0].shares,1000);});
test('deletion causing oversell is rejected without mutation',()=>{const {target,history,evidence}=fixture('cash');assert.throws(()=>historicalChange(target,history,evidence,change(null,d1,'a')),/oversell/);});
test('missing verified historical quote blocks correction',()=>{const {target,history,evidence}=fixture('cash');assert.throws(()=>historicalChange(target,history,evidence,change(fill(d1,'buy',1000,50,'9999'))),/9999/);});
test('second historical correction replays prior audit edit',()=>{const {target,history,evidence}=fixture('cash');const x=historicalChange(target,history,evidence,change(fill(d1,'buy',2000,95),d1,'a'));const nextHistory={events:new Map(history.events),closes:history.closes};nextHistory.events.set('a',{...history.events.get('a'),p:x.after});const y=historicalChange(x.next,nextHistory,evidence,change(fill(d1,'buy',2000,90),d1,'a'));assert.ok(y.next.realized>x.next.realized);});
test('pending close and inconsistent baseline are rejected',()=>{const {target,history,evidence}=fixture('cash');const c=change(fill(d1,'buy',100,100));assert.throws(()=>historicalChange({...target,pending_close:{}},history,evidence,c),/待結算/);assert.throws(()=>historicalChange({...target,cash:target.cash+100},history,evidence,c),/原始帳務/);});
