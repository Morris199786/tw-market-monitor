import {tradeInput} from './rebound-fills.mjs';
import {initial,applyFill} from './ledger.mjs';
import {costs,normalizeFill} from './costs.mjs';
import {valuation,performanceFlow} from './accounting.mjs';
import {receiveDividend} from './corporate.mjs';
import {appendEvent} from './day-edit.mjs';
import {closeConfirmed} from './settlement.mjs';
import {isTradingDay} from './calendar.mjs';

export function withinWeek(session,today){const n=(Date.parse(today+'T00:00:00Z')-Date.parse(session+'T00:00:00Z'))/86400000;return Number.isInteger(n)&&n>=0&&n<=6&&isTradingDay(session);}
const trade=r=>['buy','sell'].includes(r.kind);
const same=(x,y)=>{if(typeof x==='number'&&typeof y==='number')return Math.abs(x-y)<.02;if(x===y)return true;if(!x||!y||typeof x!=='object'||typeof y!=='object')return false;return [...new Set([...Object.keys(x),...Object.keys(y)])].every(k=>same(x[k],y[k]));};
export function effectiveEvents(rows){
 const events=new Map(), closes=new Map();
 for(const r of rows){
  const p=typeof r.payload==='string'?JSON.parse(r.payload):r.payload;
  if(trade(r))events.set(r.id,{...r,p,day:p.session});
  else if(r.kind==='reconcile'){
   if(p.phase==='day_edit'){const old=events.get(p.targetId);if(!old)throw Error('缺少原始成交 '+p.targetId);if(p.after===null)events.delete(p.targetId);else events.set(p.targetId,{...old,p:p.after});}
   else if(p.phase==='reopen_close')closes.delete(p.session);
   else if(p.valuation)closes.set(p.session,p);
   else if(p.phase==='cost_settings')events.set(r.id,{...r,p,day:p.session});
   else if(!['confirmation','cancel_confirmation','profile_settings',undefined,null].includes(p.phase))throw Error('不支援的歷史帳務類型 '+p.phase);
  }else if(['deposit','withdraw','corporate_action'].includes(r.kind))events.set(r.id,{...r,p,day:p.session||r.created_at?.slice(0,10)});
  else throw Error('不支援的歷史帳務類型 '+r.kind);
 }
 return {events,closes};
}
export function replay(target,history,evidence){
 let state=initial(target.mode,target.initialCapital);
 const events=[...history.events.values()];
 const firstCost=events.find(r=>r.p.phase==='cost_settings');
 const firstFill=events.find(trade);
 state.costs=costs(firstCost?.p.before||firstFill?.p.costs||target.costs);
 const days=[...new Set([...events.map(r=>r.day),...history.closes.keys()])].sort();
 for(const day of days){
  if(!day)throw Error('缺少歷史日期');
  const fills=[];
  for(const r of events.filter(r=>r.day===day)){
   const p=r.p;
   try{
    if(trade(r)){const f=normalizeFill(state,p);const next=applyFill(state,f,fills,true);state=appendEvent(state,next,day,{kind:'fill',id:r.id,fill:f});fills.push(f);}
    else if(r.kind==='deposit'||r.kind==='withdraw')state=appendEvent(state,performanceFlow(state,p.amount),day,{kind:'flow',amount:p.amount});
    else if(r.kind==='corporate_action')state=appendEvent(state,receiveDividend(state,p.claimId,p.amount,day),day,{kind:'dividend',claimId:p.claimId,amount:p.amount});
    else if(p.phase==='cost_settings')state=appendEvent(state,{...state,costs:costs(p.after),revision:state.revision+1},day,{kind:'costs',costs:p.after});
   }catch(e){throw Error(day+' '+(p.ticker||r.kind)+'：'+e.message)}
  }
  if(history.closes.has(day)){
   const proof=evidence.get(day);if(!proof)throw Error('缺少官方歷史收盤資料 '+day);
   try{state=closeConfirmed({...state,pending_close:{session:day,confirmed:true,terms:history.closes.get(day).terms||[]}},{...proof,rebound_signal:history.closes.get(day).rebound_signal??proof.rebound_signal},fills)}catch(e){throw Error(day+'：'+e.message)}
  }
 }
 return state;
}
export function verifyReplay(target,rebuilt){
 for(const k of ['cash','positions','receivables','claims','realized','contributions','last_close','performance'])if(!same(target[k]??null,rebuilt[k]??null))throw Error('原始帳務無法安全重建：'+k);
}
export function historicalChange(target,history,evidence,change){
 if(target.pending_close)throw Error('請先取消待結算確認');
 const {session,targetId,requestId,fill}=change;
 if(!withinWeek(session,change.today)||!target.last_close||session>target.last_close)throw Error('僅能更正最近七日內已結算的交易日');
 if(!history.closes.has(session))throw Error('該日缺少已結算紀錄');
 verifyReplay(target,replay(target,history,evidence));
 const nextHistory={events:new Map(history.events),closes:history.closes};
 const old=targetId?history.events.get(targetId):null;
 if(targetId&&(!old||!trade(old)||old.day!==session))throw Error('找不到原始成交');
 if(!targetId&&!fill)throw Error('缺少補登成交');
 let after=null;
 if(fill){
  if(!['buy','sell'].includes(fill.side)||fill.session!==session||!/^\d{4,6}$/.test(fill.ticker)||!Number.isSafeInteger(fill.shares)||fill.shares<=0||!Number.isFinite(fill.price)||fill.price<=0)throw Error('成交資料不正確');
  if(old&&(old.p.ticker!==fill.ticker||old.p.side!==fill.side))throw Error('修改僅限原股票及方向');
  const all=[...history.events.values()];const historicCost=old?.p.costs||all.filter(r=>r.day<=session&&r.p.phase==='cost_settings').at(-1)?.p.after||all.find(r=>r.p.phase==='cost_settings')?.p.before||all.find(trade)?.p.costs||target.costs;
  const position=fill.ticker==='0050'&&fill.side==='sell'
   ?all.filter(r=>r.kind==='buy'&&r.day<=session&&r.p.ticker==='0050')
     .sort((a,b)=>a.day.localeCompare(b.day)).at(-1)?.p:null;
  const input=tradeInput({...fill,source:'manual_'+fill.side},{original:old?.p,position});
  after=normalizeFill({...target,costs:historicCost},input);
  nextHistory.events.set(targetId||requestId,{...(old||{id:requestId}),kind:fill.side,day:session,p:after});
 }else nextHistory.events.delete(targetId);
 const rebuilt=replay(target,nextHistory,evidence);
 const next={...target,...rebuilt,revision:target.revision+1,invalidatedPlanThrough:change.reportSession,planInvalidationRevision:target.revision+1};
 if(!rebuilt.editDay)delete next.editDay;
 const beforeValue=valuation(target),afterValue=valuation(next);
 return {next,before:old?.p||null,after,preview:{cashBefore:target.cash,cashAfter:next.cash,equityBefore:beforeValue.equity,equityAfter:afterValue.equity,realizedBefore:target.realized,realizedAfter:next.realized,unrealizedBefore:beforeValue.unrealized,unrealizedAfter:afterValue.unrealized,interestBefore:beforeValue.interest,interestAfter:afterValue.interest,stockBefore:beforeValue.stock,stockAfter:afterValue.stock,holdingsBefore:target.positions.length,holdingsAfter:next.positions.length,returnBefore:100*((target.performance?.unit??1)-1),returnAfter:100*((next.performance?.unit??1)-1)}};
}
