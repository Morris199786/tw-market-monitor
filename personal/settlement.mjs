import {settledTail} from './tail-topup.mjs';
import {sessionUnits,suspension} from './exchange-events.mjs';
import {reboundTicker} from './costs.mjs';
import {reboundTrigger} from './engine.mjs';
import {effectiveFills} from './day-edit.mjs';
import {prepareCorporateClose} from './corporate.mjs';
import {settleClose,valuation} from './accounting.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';
export function taipeiClock(now=new Date()){
 const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
 const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
 return {session:p.year+'-'+p.month+'-'+p.day,minute:Number(p.hour)*60+Number(p.minute)};
}
// The reporting session remains the previous trading day until the next opening.
export function reportingSession(clock){
 if(isTradingDay(clock.session)&&clock.minute>=540)return clock.session;
 const d=new Date(clock.session+'T00:00:00Z');
 for(let i=0;i<31;i++){d.setUTCDate(d.getUTCDate()-1);const p=d.toISOString().slice(0,10);if(isTradingDay(p))return p;}return null;
}
export function confirmClose(state,session,terms,clock){
 if(!isTradingDay(session)||session!==reportingSession(clock))throw Error('交易日 09:00 起至下個交易日 09:00 前可確認成交。');
 if(state.last_close&&state.last_close>=session)throw Error('已結算');
 if(state.pending_close&&state.pending_close.session!==session)throw Error('尚有前日待結算');
 if(state.pending_close)throw Error('已確認成交，請先到成交頁選「重新開放修改」。');
 if(!Array.isArray(terms)||terms.length>20)throw Error('invalid terms');
 return {...state,pending_close:{session,terms,confirmed:true},revision:state.revision+1};
}
// A confirmation locks edits, not today's read-only plan. Never bypass an
// outstanding earlier close, a gap in the ledger or a malformed confirmation.
export function confirmedForSession(state,day){
 const p=state.pending_close;
 return p?.confirmed===true&&p.session===day&&isTradingDay(day)&&
  (!state.last_close||nextTradingDay(state.last_close)===day)&&
  (!state.editDay||state.editDay.session===day);
}
// Both the read-only estimate and the ledger require a completed session,
// even if a close_evidence row was accidentally published during trading.
function closeReached(day){
 const clock=taipeiClock();
 return day<clock.session||(day===clock.session&&clock.minute>=810);
}
// Both paths value an independent copy with the same dated quotes, broker
// adjustments, share units and financing interest. No strategy decisions here.
function markClose(state,evidence,fills){
 const p=state.pending_close;
 if(!p||p.confirmed!==true||!evidence||evidence.session!==p.session)throw Error('missing confirmation or evidence');
 if(state.last_close&&(nextTradingDay(state.last_close)!==p.session||evidence.previousSession!==state.last_close))throw Error('missing historical close');
 // An exchange-announced suspension has no official daily trade. Carry the
 // last verified valuation only for this account's confirmed close, without
 // inserting a synthetic market quote or editing the original evidence.
 state=sessionUnits(state,p.session);
 const marks={};
 for(const position of state.positions){
  const ticker=position.ticker,event=suspension(ticker,p.session);
  if(!event)continue;
  if(evidence.quotes[ticker]||!(position.entry_date<event.from)||fills.some(f=>f.ticker===ticker))
   throw Error('停牌期間資料不一致，請核對 '+ticker);
  marks[ticker]={session:p.session,close:event.price,corporateAction:false,valuationAsOf:event.asOf};
 }
 const prepared=prepareCorporateClose(state,fills,{...evidence,quotes:{...evidence.quotes,...marks}},p.terms);
 for(const position of prepared.account.positions){
  const mark=marks[position.ticker];
  if(mark)position.valuationAsOf=mark.valuationAsOf;
  else delete position.valuationAsOf;
 }
 const a=settleClose(prepared.account,p.session,prepared.quotes,{session:p.session,previousSession:state.last_close,complete:true,fillsReconciled:true,taiex:evidence.taiex,previousTaiex:evidence.previousTaiex});
 return {account:a,quotes:prepared.quotes};
}

// Read-only estimate for a confirmed day while official settlement is pending.
// The returned marks must never be used as the next ledger or planning state.
export async function previewClose(db,account,state){
 const p=state.pending_close;
 if(account.archived||account.tracking!=='manual'||p?.confirmed!==true||!isTradingDay(p.session)||!closeReached(p.session))return null;
 try{
  const row=await db.prepare('SELECT payload FROM close_evidence WHERE session=?').bind(p.session).first();
  if(!row)return null;
  const fills=await effectiveFills(db,account.id,p.session);
  // A concurrent cancellation, edit or settlement invalidates the read.
  const current=await db.prepare('SELECT revision FROM accounts WHERE id=? AND archived=0').bind(account.id).first();
  if(!current||current.revision!==account.revision)return null;
  const {account:preview}=markClose(state,JSON.parse(row.payload),fills);
  preview.revision=state.revision;
  return preview;
 }catch{
  // Never expose partial valuations, e.g. while a dividend is unresolved.
  return null;
 }
}
export function closeConfirmed(state,evidence,fills){
 const p=state.pending_close;
 const {account:a,quotes}=markClose(state,evidence,fills);
 // Full exits are sticky even when a planned sale never filled or filled
 // only in part. A liquidity trim alone is not an exit.
 const etf=a.positions.find(x=>reboundTicker(x.ticker)&&x.rebound===true);
 if(etf&&!etf.rebound_exit){
  const signal=evidence.rebound_signal;
  if(signal?.date!==p.session||signal.rebound?.date!==p.session||
     !Array.isArray(signal.scores)||signal.score_dates?.at(-1)!==p.session)
   throw Error('缺少當日 '+etf.ticker+' 反彈與大盤訊號');
  let daily=signal;
  if(etf.ticker==='00992A'){
   // Replay the same unadjusted daily low from immutable close evidence.
   // A stop alert does not create a sale. The user must report a fill.
   const q=quotes[etf.ticker];
   if(!Number.isFinite(q.low)||q.low<=0||q.low>q.close||!(etf.entry_price>0))
    throw Error('缺少 00992A 當日低價或實際買入價');
   daily={...signal,etf00992A:{...q,date:p.session}};
  }
  const reason=reboundTrigger(etf,daily);
  if(reason)etf.rebound_exit=reason;
 }
 delete a.tailPurchases;
 const tail=settledTail(a,p.session,fills);
 if(tail)a.tailPurchases={...tail,execution:nextTradingDay(p.session)};
 delete a.pending_close;delete a.editDay;return a;
}
// Freeze the market inputs used to latch an exit alongside this close.
export async function settlementSignal(db,session){
 const row=await db.prepare('SELECT payload FROM signals WHERE session=?').bind(session).first();
 if(!row)return null;
 const {date,scores,score_dates,rebound}=JSON.parse(row.payload);
 return {date,scores,score_dates,rebound};
}
export async function processPending(db,a){
 const state=JSON.parse(a.state),p=state.pending_close;
 if(!p)return {status:'none'};
 if(!closeReached(p.session))return {status:'waiting'};
 const row=await db.prepare('SELECT payload FROM close_evidence WHERE session=?').bind(p.session).first();
 if(!row)return {status:'waiting'};
 const fills=await effectiveFills(db,a.id,p.session);
 const evidence=JSON.parse(row.payload);
 if(state.positions.some(x=>reboundTicker(x.ticker)&&x.rebound===true&&!x.rebound_exit)){
  evidence.rebound_signal=await settlementSignal(db,p.session);
  if(!evidence.rebound_signal)return {status:'waiting'};
 }
 let next;
 try{next=closeConfirmed(state,evidence,fills)}catch(e){return {status:'blocked',reason:e.message}}
 const id=crypto.randomUUID();
 const before=structuredClone(state);delete before.pending_close;
 const r=await db.batch([
 db.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) SELECT ?,id,'reconcile',?,? FROM accounts WHERE id=? AND revision=?").bind(id,JSON.stringify({session:p.session,phase:'settled',confirmed:true,terms:p.terms,rebound_signal:evidence.rebound_signal,valuation:valuation(next),beforeClose:before}),next.revision,a.id,a.revision),
 db.prepare('UPDATE accounts SET state=?,revision=? WHERE id=? AND revision=? AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(JSON.stringify(next),next.revision,a.id,a.revision,id,a.id)]);
 return {status:r.every(x=>x.meta.changes===1)?'settled':'changed'};
}
export async function settlePending(env){
 const db=env.DB;
 const rows=await db.prepare("SELECT * FROM accounts WHERE json_extract(state,'$.pending_close.confirmed')=1 LIMIT 100").all();
 const counts={settled:0,waiting:0,blocked:0,changed:0,errors:0};
 for(const a of rows.results){try{const r=await processPending(db,a);counts[r.status]=(counts[r.status]||0)+1}catch{counts.errors++}}
 return counts;
}
