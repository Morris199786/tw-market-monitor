import {tradeInput} from './rebound-fills.mjs';
import {initial,applyFill} from './ledger.mjs';
import {validTicker} from './ticker.mjs';
import {costs,normalizeFill,reboundTicker} from './costs.mjs';
import {valuation,performanceFlow} from './accounting.mjs';
import {receiveDividend} from './corporate.mjs';
import {appendEvent} from './day-edit.mjs';
import {closeConfirmed} from './settlement.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';

export function withinWeek(session,today){const n=(Date.parse(today+'T00:00:00Z')-Date.parse(session+'T00:00:00Z'))/86400000;return Number.isInteger(n)&&n>=0&&n<=6&&isTradingDay(session);}
const trade=r=>['buy','sell'].includes(r.kind);
const same=(x,y)=>{if(typeof x==='number'&&typeof y==='number')return Math.abs(x-y)<.02;if(x===y)return true;if(!x||!y||typeof x!=='object'||typeof y!=='object')return false;return [...new Set([...Object.keys(x),...Object.keys(y)])].every(k=>same(x[k],y[k]));};
export function effectiveEvents(rows){
 const events=new Map(), closes=new Map();
 for(const r of rows){
  const p=typeof r.payload==='string'?JSON.parse(r.payload):r.payload;
  if(trade(r))events.set(r.id,{...r,p,day:p.session});
  else if(r.kind==='reconcile'){
   if(p.phase==='day_edit'){const old=events.get(p.targetId);if(!old)throw Error('缺少原始成交 '+p.targetId);if(p.after===null)events.delete(p.targetId);else events.set(p.targetId,{...old,kind:p.after.side,p:p.after});}
   else if(p.phase==='reopen_close')closes.delete(p.session);
   else if(p.valuation)closes.set(p.session,p);
   else if(p.phase==='cost_settings')events.set(r.id,{...r,p,day:p.session,afterClose:closes.get(p.session)});
   else if(!['confirmation','cancel_confirmation','profile_settings',undefined,null].includes(p.phase))throw Error('不支援的歷史帳務類型 '+p.phase);
  }else if(['deposit','withdraw','corporate_action'].includes(r.kind)){
   const day=p.session||r.created_at?.slice(0,10);
   events.set(r.id,{...r,p,day,afterClose:closes.get(day)});
  }
  else throw Error('不支援的歷史帳務類型 '+r.kind);
 }
 return {events,closes};
}
// A cash flow or settings change recorded after the close must not change
// that day's return. Backfilled executions, however, always precede it.
const postClose=(r,history)=>r.afterClose&&r.afterClose===history.closes.get(r.day);
const reasons={
 'existing position requires reconciliation':'該股票已有持股，請先核對後續成交是否為自主買入',
 'invalid or already settled dividend receipt':'股利已入帳或金額不符，請核對股利紀錄',
 'cash deficit: reconcile broker statement':'現金不足，請核對成交紀錄與券商對帳單',
 'cash or principal invalid':'可用現金不足或融資金額有誤，請核對股數、成交價和手續費',
 'margin whole lots':'融資買入股數須為 1,000 的倍數',
 'invalid costs':'請核對手續費與證交稅',
 'invalid cash flow':'請核對出入金金額',
 'capital flow requires reconciled valuation':'有持股時無法重算出入金，請核對交易日期',
 'oversell':'賣出股數超過當時持股，請先補登買入或修正股數（oversell）',
 'missing historical close':'缺少前一交易日結算，請依日期由早到晚補結算'
};
export function replay(target,history,evidence,onClose){
 let state=initial(target.mode,target.initialCapital);
 const events=[...history.events.values()];
 const firstCost=events.find(r=>r.p.phase==='cost_settings');
 const firstFill=events.find(trade);
 state.costs=costs(firstCost?.p.before||firstFill?.p.costs||target.costs);
 const days=[...new Set([...events.map(r=>r.day),...history.closes.keys()])].sort();
 for(const day of days){
  if(!day)throw Error('缺少歷史日期');
  const fills=[];
  const rows=events.filter(r=>r.day===day);
  const apply=r=>{
   const p=r.p;
   try{
    if(trade(r)){const f=normalizeFill(state,p);const next=applyFill(state,f,fills,true);state=appendEvent(state,next,day,{kind:'fill',id:r.id,fill:f});fills.push(f);}
    else if(r.kind==='deposit'||r.kind==='withdraw')state=appendEvent(state,performanceFlow(state,p.amount),day,{kind:'flow',amount:p.amount});
    else if(r.kind==='corporate_action')state=appendEvent(state,receiveDividend(state,p.claimId,p.amount,day),day,{kind:'dividend',claimId:p.claimId,amount:p.amount});
    else if(p.phase==='cost_settings')state=appendEvent(state,{...state,costs:costs(p.after),revision:state.revision+1},day,{kind:'costs',costs:p.after});
   }catch(e){throw Error(day+' '+(p.ticker||r.kind)+'：'+(reasons[e.message]||e.message))}
  };
  for(const r of rows)if(!postClose(r,history))apply(r);
  if(history.closes.has(day)){
   const proof=evidence.get(day);if(!proof)throw Error('缺少官方歷史收盤資料 '+day);
   const close=history.closes.get(day);
   try{
    state=closeConfirmed({...state,pending_close:{session:day,confirmed:true,terms:close.terms||[]}},
     {...proof,rebound_signal:close.rebound_signal??proof.rebound_signal},fills);
   }catch(e){throw Error(day+'：'+(reasons[e.message]||e.message))}
   onClose?.(day,state);
   for(const r of rows)if(postClose(r,history))apply(r);
  }
 }
 return state;
}
export function verifyReplay(target,rebuilt){
 const expected=costs(target.costs),actual=costs(rebuilt.costs);
 if(Object.keys(expected).some(k=>expected[k]!==actual[k]))throw Error('原始帳務無法安全重建：交易成本設定不符');
 for(const k of ['cash','positions','receivables','claims','realized','contributions','last_close','performance'])if(!same(target[k]??null,rebuilt[k]??null))throw Error('原始帳務無法安全重建：'+k);
}
export function historicalChange(target,history,evidence,change){
 if(target.pending_close)throw Error('請先取消待結算確認');
 const {session,targetId,requestId,fill}=change;
 if(!withinWeek(session,change.today))throw Error('僅能補登或更正最近七日內的交易日');
 if(!history.closes.has(session)){
  if(target.last_close&&session<=target.last_close)throw Error('該日缺少已結算紀錄');
  if(!isTradingDay(change.reportSession)||session>=change.reportSession)throw Error('目前交易日尚未結算，請使用成交回報');
 }
 verifyReplay(target,replay(target,history,evidence));
 const nextHistory={events:new Map(history.events),closes:history.closes};
 const old=targetId?history.events.get(targetId):null;
 if(targetId&&(!old||!trade(old)||old.day!==session))throw Error('找不到原始成交');
 if(!fill&&!(targetId&&fill===null))throw Error('缺少成交資料，請重新輸入');
 if(!targetId&&(!requestId||history.events.has(requestId)))throw Error('這筆補登已送出或缺少交易編號，請更新紀錄');
 let after=null;
 if(fill){
  if(!['buy','sell'].includes(fill.side)||fill.session!==session||!validTicker(fill.ticker)||!Number.isSafeInteger(fill.shares)||fill.shares<=0||!Number.isFinite(fill.price)||fill.price<=0)throw Error('成交資料不正確');
  if(old&&(old.p.ticker!==fill.ticker||old.p.side!==fill.side))throw Error('修改僅限原股票及方向');
  const all=[...history.events.values()];
  const settings=all.filter(r=>r.p.phase==='cost_settings');
  const historicCost=old?.p.costs||settings.filter(r=>r.day<session||r.day===session&&!postClose(r,history)).at(-1)?.p.after
   ||settings[0]?.p.before||all.find(trade)?.p.costs||target.costs;
  const position=reboundTicker(fill.ticker)&&fill.side==='sell'
   ?all.filter(r=>r.kind==='buy'&&r.day<=session&&r.p.ticker===fill.ticker)
     .sort((a,b)=>a.day.localeCompare(b.day)).at(-1)?.p:null;
  const input=tradeInput({...fill,source:'manual_'+fill.side},{original:old?.p,position,brokerFill:true});
  after=normalizeFill({...target,costs:historicCost},input);
  nextHistory.events.set(targetId||requestId,{...(old||{id:requestId}),kind:fill.side,day:session,p:after});
 }else nextHistory.events.delete(targetId);
 const rebuilt=replay(target,nextHistory,evidence);
 return {...changedAccount(target,rebuilt,change.reportSession),before:old?.p||null,after};
}

// The caller checks account ownership, creation date, revision and user
// confirmation before committing this single settlement to the audit log.
export function catchUpClose(target,history,evidence,{session,reportSession,today,terms=[]}){
 if(target.pending_close)throw Error('請先取消待結算確認');
 if(!isTradingDay(session)||!isTradingDay(reportSession)||session>=reportSession||!(session<today))
  throw Error('僅能補結算回報日之前的交易日');
 if(history.closes.has(session)||target.last_close&&session<=target.last_close)throw Error('該日已結算，請更新紀錄');
 const firstFill=[...history.events.values()].filter(trade).map(r=>r.day).sort()[0];
 const required=target.last_close?nextTradingDay(target.last_close):firstFill;
 if(!required)throw Error('目前沒有需要補結算的交易日');
 if(session!==required)throw Error('請先補結算 '+required+'，再依交易日順序確認');
 if(!Array.isArray(terms)||terms.length>20)throw Error('公司行動資料格式不正確');
 verifyReplay(target,replay(target,history,evidence));
 const payload={session,phase:'settled',confirmed:true,terms,historical:true,rebound_signal:evidence.get(session)?.rebound_signal};
 const closes=new Map(history.closes);
 closes.set(session,payload);
 // The returned account can include later trades. The ledger must store
 // the valuation immediately after this close, before those later events.
 const rebuilt=replay(target,{...history,closes},evidence,(day,state)=>{
  if(day===session)payload.valuation=valuation(state);
 });
 return {...changedAccount(target,rebuilt,reportSession),payload};
}

function changedAccount(target,rebuilt,reportSession){
 const next={...target,...rebuilt,revision:target.revision+1,invalidatedPlanThrough:reportSession,planInvalidationRevision:target.revision+1};
 for(const k of ['editDay','performance','claims'])if(!(k in rebuilt))delete next[k];
 if(next.editDay&&next.last_close>=next.editDay.session)delete next.editDay;
 if(next.editDay){
  // Same-day edits start at the reconstructed pre-trade checkpoint.
  next.editDay.baseline.invalidatedPlanThrough=reportSession;
  next.editDay.baseline.planInvalidationRevision=next.revision;
 }
 const beforeValue=valuation(target),afterValue=valuation(next);
 return {next,preview:{cashBefore:target.cash,cashAfter:next.cash,equityBefore:beforeValue.equity,equityAfter:afterValue.equity,realizedBefore:target.realized,realizedAfter:next.realized,unrealizedBefore:beforeValue.unrealized,unrealizedAfter:afterValue.unrealized,interestBefore:beforeValue.interest,interestAfter:afterValue.interest,stockBefore:beforeValue.stock,stockAfter:afterValue.stock,holdingsBefore:target.positions.length,holdingsAfter:next.positions.length,returnBefore:100*((target.performance?.unit??1)-1),returnAfter:100*((next.performance?.unit??1)-1)}};
}
