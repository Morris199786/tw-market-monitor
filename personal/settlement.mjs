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
 if(!isTradingDay(session)||session!==reportingSession(clock)||(session===clock.session&&clock.minute<14*60+30))throw Error('請於交易日14:30後至下一交易日09:00前確認全部成交');
 if(state.last_close&&state.last_close>=session)throw Error('已結算');
 if(state.pending_close&&state.pending_close.session!==session)throw Error('尚有前日待結算');
 if(!Array.isArray(terms)||terms.length>20)throw Error('invalid terms');
 return {...state,pending_close:{session,terms,confirmed:true},revision:state.revision+1};
}
export function closeConfirmed(state,evidence,fills){
 const p=state.pending_close;
 if(!p||p.confirmed!==true||!evidence||evidence.session!==p.session)throw Error('missing confirmation or evidence');
 if(state.last_close&&(nextTradingDay(state.last_close)!==p.session||evidence.previousSession!==state.last_close))throw Error('missing historical close');
 const prepared=prepareCorporateClose(state,fills,evidence,p.terms);
 const a=settleClose(prepared.account,p.session,prepared.quotes,{session:p.session,previousSession:state.last_close,complete:true,fillsReconciled:true,taiex:evidence.taiex,previousTaiex:evidence.previousTaiex});
 delete a.pending_close;delete a.editDay;return a;
}
export async function processPending(db,a){
 const state=JSON.parse(a.state),p=state.pending_close;
 if(!p)return {status:'none'};
 const row=await db.prepare('SELECT payload FROM close_evidence WHERE session=?').bind(p.session).first();
 if(!row)return {status:'waiting'};
 const fills=await effectiveFills(db,a.id,p.session);
 let next;
 try{next=closeConfirmed(state,JSON.parse(row.payload),fills)}catch(e){return {status:'blocked',reason:e.message}}
 const id=crypto.randomUUID();
 const before=structuredClone(state);delete before.pending_close;
 const r=await db.batch([
 db.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) SELECT ?,id,'reconcile',?,? FROM accounts WHERE id=? AND revision=?").bind(id,JSON.stringify({session:p.session,phase:'settled',confirmed:true,terms:p.terms,valuation:valuation(next),beforeClose:before}),next.revision,a.id,a.revision),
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
