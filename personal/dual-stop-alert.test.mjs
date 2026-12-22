import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteFromMIS,dualStop,readyAccount,dispatchDualStop,stopPosition} from './dual-stop-alert.mjs';
import {applyFill,initial} from './ledger.mjs';
import {appendEvent} from './day-edit.mjs';
const day='2026-12-08',now=Date.parse(day+'T13:20:15+08:00'),clock=()=>now,scheduledTime=Date.parse(day+'T13:20:00+08:00');
const p={ticker:'2330',shares:1000,entry_adjusted:100,entry_date:'2026-12-07',mark:93};
const row={c:'2330',ex:'tse',d:'20261208',t:'13:20:10',z:'85',y:'93',n:'台積電'};
const q=quoteFromMIS(row,day,now);
function trade(state,side,shares,price,session=day,ticker='2330'){
 const fill={ticker,session,side,shares,price,source:'manual_'+side};
 return appendEvent(state,applyFill(state,fill),session,{kind:'fill',fill});
}
function held(){
 const a=applyFill(initial('cash',300000),{ticker:p.ticker,side:'buy',session:p.entry_date,shares:2000,price:100});
 a.last_close=p.entry_date;
 a.positions[0].mark=p.mark;
 return a;
}
test('confirmed partial exit alerts on remaining shares using prior close, previous pending close is skipped',async()=>{
 const state=trade(held(),'sell',1000,90);
 state.pending_close={session:day,terms:[],confirmed:true};
 assert.equal(state.positions[0].mark,90);
 const check=stopPosition(state,state.positions[0],day);
 assert.equal(check.mark,93);
 assert.equal(dualStop(check,{...q,price:82,reference:90},{day}),null);
 const a={id:'a',owner:'test',label:'cash',mode:'cash',tracking:'manual',archived:0,revision:2,state:JSON.stringify(state)};
 const stale={...a,id:'b',state:JSON.stringify({...state,pending_close:{...state.pending_close,session:p.entry_date}})};
 const db={prepare(){return {bind(){return this},async all(){return {results:[a,stale]}},async run(){return {meta:{changes:1}}}}}};
 const env={DB:db,ENABLE_INTRADAY_PUSH:'true',APP_URL:'https://example.com',LINE_CHANNEL_ACCESS_TOKEN:'test'};
 const messages=[];
 const result=await dispatchDualStop(env,{clock,scheduledTime,quoteLoader:async()=>new Map([[p.ticker,q]]),
   request:async(url,init)=>{messages.push(JSON.parse(init.body).messages[0].text);return {ok:true}}});
 assert.equal(result.eligible,1);
 assert.equal(result.skipped,1);
 assert.equal(result.sent,1);
 assert.match(messages[0],/2330 台積電｜1張/);
 assert.equal(state.positions[0].mark,90);
});
test('same-day new position keeps its own mark, resumed split scales the baseline once',()=>{
 const again=trade(trade(held(),'sell',2000,90),'buy',1000,86);
 const fresh=stopPosition(again,again.positions[0],day);
 assert.equal(fresh.mark,86);
 assert.equal(dualStop(fresh,q,{day}),null);
 const resume='2026-12-28';
 const base=applyFill(initial('cash',800000),{ticker:'6870',side:'buy',session:'2026-12-16',shares:1000,price:600});
 base.positions[0].mark=531;
 const partial=trade(base,'sell',1000,129,resume,'6870');
 const check=stopPosition(partial,partial.positions[0],resume);
 assert.equal(check.mark,132.75);
 assert.equal(check.entry_adjusted,150);
 assert.equal(dualStop(check,{ticker:'6870',price:121,reference:133},{day:resume}).shares,3000);
 assert.equal(partial.positions[0].mark,129);
});
test('actual trades only; stale, wrong date, book and future rejected',()=>{assert.ok(q);for(const patch of [{z:'-'},{z:'0'},{d:'20261207'},{t:'13:18:59'},{t:'13:20:40'},{t:''}])assert.equal(quoteFromMIS({...row,...patch},day,now),null)});
test('both inclusive thresholds, not rounded displayed percent',()=>{assert.ok(dualStop(p,q,{day}));assert.equal(dualStop({...p,entry_adjusted:99.99},q,{day}),null);assert.equal(dualStop({...p,mark:92.39},{...q,reference:92.39,price:85},{day}),null);assert.equal(dualStop({...p,mark:92},{...q,reference:92},{day}),null);assert.ok(dualStop({...p,entry_adjusted:100,mark:90},{...q,price:82.8,reference:90},{day}));assert.equal(dualStop({...p,shares:0},q,{day}),null)});
test('corporate reference discrepancy and stale accounts fail closed',()=>{assert.equal(dualStop({...p,mark:100},q,{day}),null);const a={archived:0,tracking:'manual'};assert.ok(readyAccount(a,{positions:[p],last_close:'2026-12-07'},day));assert.equal(readyAccount(a,{positions:[p],last_close:'2026-12-04'},day),false);assert.equal(readyAccount(a,{positions:[p],last_close:'2026-12-07',pending_close:true},day),false)});
test('one notification, actual opted in account, no duplicate or unexpected schedule',async()=>{let claimed=false,sends=0;const a={id:'a',owner:'Uexample',label:'test',mode:'margin',tracking:'manual',archived:0,revision:1,state:JSON.stringify({positions:[p],last_close:'2026-12-07'})};const db={prepare(sql){return {bind(){return this},async all(){return {results:[a]}},async run(){if(sql.startsWith('INSERT')){const changes=claimed?0:1;claimed=true;return {meta:{changes}}}return {meta:{changes:1}}}}}};const env={DB:db,ENABLE_INTRADAY_PUSH:'true',APP_URL:'https://example.com',LINE_CHANNEL_ACCESS_TOKEN:'test'};const options={clock,scheduledTime,quoteLoader:async()=>new Map([['2330',q]]),request:async(url,init)=>{sends++;assert.equal(JSON.parse(init.body).to,a.owner);assert.match(JSON.parse(init.body).messages[0].text,/15%.*8%/);return {ok:true}}};assert.equal((await dispatchDualStop(env,options)).sent,1);assert.equal((await dispatchDualStop(env,options)).sent,0);assert.equal(sends,1);assert.ok((await dispatchDualStop(env,{...options,scheduledTime:scheduledTime-60000})).inactive);assert.ok((await dispatchDualStop({...env,ENABLE_INTRADAY_PUSH:'false'},options)).inactive)});
