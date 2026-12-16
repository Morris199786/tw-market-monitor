import {test} from 'node:test';
import assert from 'node:assert/strict';
import {effectiveEvents,replay,historicalChange,withinWeek,catchUpClose,verifyReplay} from './historical-replay.mjs';
import {valuation} from './accounting.mjs';
import {revise} from './day-edit.mjs';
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

const closed=session=>({id:'close-'+session,kind:'reconcile',payload:{session,phase:'settled',valuation:{}}});
const trade=(id,payload)=>({id,kind:payload.side,payload});
const catchUp=session=>({session,reportSession:today,today});
function missed(rows=[],mode='cash'){
 const {evidence}=fixture(mode);
 const history=effectiveEvents(rows);
 const target=replay({mode,initialCapital:1000000,costs:config},history,evidence);
 return {history,target,evidence};
}

test('a skipped day without a first close accepts real odd lots, then edits and deletion',()=>{
 const {history,target,evidence}=missed();
 const x=historicalChange(target,history,evidence,change(fill(d1,'buy',243,80)));
 assert.equal(x.next.last_close,undefined);
 assert.equal(x.next.performance,undefined);
 assert.equal(x.next.positions[0].shares,243);
 assert.equal(x.next.editDay.session,d1);
 assert.equal(x.after.source,'manual_buy');
 const updated=effectiveEvents([trade('added',x.after)]);
 const y=historicalChange(x.next,updated,evidence,change(fill(d1,'buy',225,82),d1,'added'));
 assert.equal(y.next.positions[0].shares,225);
 const z=historicalChange(x.next,updated,evidence,change(null,d1,'added'));
 assert.equal(z.next.cash,target.cash);
 assert.equal(z.next.editDay,undefined);
 assert.deepEqual(target.positions,[]);
 assert.equal(history.events.size,0);
});

test('missed fills respect reporting session, date range, pending confirmation and ledger identity',()=>{
 const {history,target,evidence}=missed([trade('existing',fill(d1,'buy',100,10)),closed(d1)]);
 const attempt=(day,opts={})=>historicalChange(target,history,evidence,{...change(fill(day,'buy',100,10),day),...opts});
 assert.throws(()=>attempt(today),/成交回報/);
 assert.throws(()=>attempt(d3,{reportSession:d3}),/成交回報/);
 assert.throws(()=>attempt('2026-12-03'),/七日/);
 assert.throws(()=>attempt('2026-12-04'),/缺少/);
 assert.throws(()=>attempt('2026-12-06'),/七日/);
 assert.throws(()=>attempt(d2,{requestId:'existing'}),/已送出/);
 assert.throws(()=>attempt(d2,{targetId:'existing'}),/原始/);
 assert.throws(()=>historicalChange({...target,pending_close:{session:d2}},history,evidence,change(fill(d2,'buy',100,10),d2)),/待結算/);
});

test('an explicitly confirmed missed close records a dated snapshot and preserves later editable fills',()=>{
 const rows=[trade('first',fill(d1,'buy',1000,100)),closed(d1),trade('later',fill(today,'sell',500,120))];
 const {target,history,evidence}=missed(rows,'margin');
 const old=structuredClone(target);
 const x=catchUpClose(target,history,evidence,catchUp(d2));
 assert.deepEqual(target,old);
 assert.equal(history.closes.size,1);
 assert.equal(x.next.last_close,d2);
 assert.equal(x.next.revision,target.revision+1);
 assert.equal(x.next.performance.curve.length,2);
 assert.equal(x.payload.phase,'settled');
 assert.equal(x.payload.valuation.stock,110000);
 assert.equal(x.payload.valuation.realized,0);
 assert.equal(x.next.positions[0].shares,500);
 assert.ok(x.next.realized>0);
 assert.equal(x.next.editDay.session,today);
 assert.equal(x.next.editDay.baseline.last_close,d2);
 const undo=revise(x.next,today,'later',null,{orders:[]});
 assert.equal(undo.next.positions[0].shares,1000);
 assert.equal(undo.next.last_close,d2);
 assert.equal(undo.next.planInvalidationRevision,x.next.revision);
 rows.push({id:'catchup',kind:'reconcile',payload:JSON.stringify(x.payload)});
 const updated=effectiveEvents(rows);
 verifyReplay(x.next,replay(x.next,updated,evidence));
 const y=catchUpClose(x.next,updated,evidence,catchUp(d3));
 assert.equal(y.next.last_close,d3);
 assert.equal(y.next.performance.curve.length,3);
 assert.equal(y.next.positions[0].shares,500);
});

test('missed sale is replayed before a later sale, and overselling is rejected',()=>{
 const rows=[trade('first',fill(d1,'buy',1000,100)),closed(d1),trade('later',fill(today,'sell',500,120))];
 const {target,history,evidence}=missed(rows);
 const x=historicalChange(target,history,evidence,change(fill(d2,'sell',243,105),d2));
 assert.equal(x.next.positions[0].shares,257);
 assert.equal(x.next.last_close,d1);
 assert.equal(x.next.editDay.baseline.positions[0].shares,757);
 rows.push(trade('added',x.after));
 const y=catchUpClose(x.next,effectiveEvents(rows),evidence,catchUp(d2));
 assert.equal(y.payload.valuation.stock,757*110);
 assert.equal(y.next.positions[0].shares,257);
 assert.throws(()=>historicalChange(target,history,evidence,change(fill(d2,'sell',501,105),d2)),/2330.*超過/);
});

test('missed close never skips an open day or silently invents prices or corporate terms',()=>{
 const {target,history,evidence}=missed([trade('first',{...fill(d1,'buy',1000,100),costs:config}),closed(d1)]);
 const run=(day,options={},state=target)=>catchUpClose(state,history,evidence,{...catchUp(day),...options});
 assert.throws(()=>run(d1),/已結算/);
 assert.throws(()=>run(d3),/2026-12-08/);
 assert.throws(()=>run(today),/回報日/);
 assert.throws(()=>run(d2,{}, {...target,pending_close:{session:d3}}),/待結算/);
 assert.throws(()=>run(d2,{}, {...target,costs:{...config,taxRate:.001}}),/交易成本/);
 const x=run(d2,{today:'2026-12-22',reportSession:'2026-12-22'});
 assert.equal(x.next.last_close,d2);
 assert.equal(x.next.editDay,undefined);
 const q=evidence.get(d2).quotes['2330'];
 Object.assign(q,{previousClose:106,reference:105,corporateAction:true});
 assert.throws(()=>run(d2),/公司行動/);
 const terms=[{ticker:'2330',brokerConfirmed:true,kind:'cash',cashPerShare:1,payDate:'2026-12-31'}];
 const y=run(d2,{terms});
 assert.equal(y.next.receivables,1000);
 assert.deepEqual(y.payload.terms,terms);
 evidence.delete(d2);
 assert.throws(()=>run(d2),/缺少官方.*2026-12-08/);
});

test('first open session must be confirmed before later trades even if all shares sold',()=>{
 const {target,history,evidence}=missed([trade('a',fill(d1,'buy',100,100)),trade('b',fill(d2,'sell',100,105))]);
 assert.throws(()=>catchUpClose(target,history,evidence,catchUp(d2)),/2026-12-07/);
 const x=catchUpClose(target,history,evidence,catchUp(d1));
 assert.equal(x.payload.valuation.stock,10500);
 assert.deepEqual(x.next.positions,[]);
 assert.equal(x.next.editDay.session,d2);
});

test('post-close changes to costs and capital do not retroactively affect a closed day',()=>{
 const updated={...config,minFee:80,discount:5};
 const rows=[closed(d1),
  {id:'cash',kind:'deposit',payload:{session:d1,amount:50000}},
  {id:'settings',kind:'reconcile',payload:{phase:'cost_settings',session:d1,before:config,after:updated}}];
 const {target}=missed(rows);
 assert.equal(target.performance.curve[0].equity,1000000);
 assert.equal(target.cash,1050000);
 const {target:a,history,evidence}=missed([rows[0],rows[2]]);
 const x=historicalChange(a,history,evidence,change(fill(d1,'buy',100,10)));
 assert.equal(x.after.fee,config.minFee);
 assert.deepEqual(x.next.costs,updated);
 assert.equal(x.next.editDay,undefined);
 const y=historicalChange(a,history,evidence,change(fill(d2,'buy',100,10),d2));
 assert.equal(y.after.fee,updated.minFee);
 assert.deepEqual(y.next.costs,updated);
});

test('malformed corrections cannot delete a trade and a new account has no backlog',()=>{
 const {target,history,evidence}=missed([trade('buy',fill(d1,'buy',200,10))]);
 for(const invalid of [false,0,undefined,'']){
  assert.throws(()=>historicalChange(target,history,evidence,change(invalid,d1,'buy')),/缺少成交/);
 }
 assert.throws(()=>catchUpClose(target,history,evidence,{...catchUp(d1),terms:'invalid'}),/公司行動/);
 const empty=missed();
 assert.throws(()=>catchUpClose(empty.target,empty.history,evidence,catchUp(d1)),/沒有需要/);
});
