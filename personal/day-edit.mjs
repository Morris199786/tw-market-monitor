import {tradeInput} from './rebound-fills.mjs';
import {applyFill} from './ledger.mjs';
import {performanceFlow,valuation} from './accounting.mjs';
import {receiveDividend} from './corporate.mjs';
import {costs,normalizeFill} from './costs.mjs';
import {remainingOrders} from './progress.mjs';
export function editable(state,session){return !state.pending_close&&(!state.last_close||state.last_close<session)&&state.editDay?.session===session}
export function checkpoint(state,session){
 if(state.editDay?.session===session)return state.editDay;
 const baseline=structuredClone(state);delete baseline.editDay;
 return {session,baseline,events:[]};
}
export function appendEvent(state,next,session,event){
 const d=structuredClone(checkpoint(state,session));d.events.push(event);next.editDay=d;return next;
}
export function revise(state,session,target,fill,plan){
 if(!editable(state,session))throw Error('僅能修改今日未結算的成交紀錄');
 const d=structuredClone(state.editDay),e=d.events.find(x=>x.id===target&&x.kind==='fill'&&!x.deleted);
 if(!e)throw Error('找不到可修改的成交');
 const before=structuredClone(e.fill);
 if(fill===null)e.deleted=true;
 else{
  if(fill.session!==session)throw Error('不可修改成交日期');
  if(before.source==='manual_buy'&&(fill.side!=='buy'||fill.ticker!==before.ticker))throw Error('自主買入僅能修正原股票的張數及價格');
  if(before.source==='manual_sell'&&(fill.side!=='sell'||fill.ticker!==before.ticker))throw Error('自主賣出僅能修正原持股的張數及價格');
  const order=plan.orders.find(o=>o.ticker===fill.ticker&&o.side===fill.side);
  const input=tradeInput(fill,{original:before,brokerFill:true});
  input.tactical=before.source!=='manual_buy'&&fill.side==='buy'&&order?.tactical===true;
  e.fill=normalizeFill({...state,costs:costs(before.costs)},input);
 }
 let a=structuredClone(d.baseline);const fills=[];
 for(const x of d.events){
  if(x.kind==='fill'&&!x.deleted){a=applyFill(a,x.fill,fills,true);fills.push(x.fill)}
  else if(x.kind==='flow')a=performanceFlow(a,x.amount);
  else if(x.kind==='costs')a.costs=costs(x.costs);
  else if(x.kind==='dividend')a=receiveDividend(a,x.claimId,x.amount,session);
 }
 const progress=remainingOrders(plan,fills);
 a.revision=state.revision+1;a.editDay=d;
 return {next:a,before,after:e.deleted?null:e.fill,preview:{excess:fill?progress.find(o=>o.ticker===fill.ticker&&o.side===fill.side)?.excess||0:0,cashBefore:state.cash,cashAfter:a.cash,equityBefore:valuation(state).equity,equityAfter:valuation(a).equity,realizedBefore:state.realized,realizedAfter:a.realized}};
}
export async function effectiveLedger(db,account){
 const r=await db.prepare("SELECT id,kind,payload,revision,created_at FROM ledger WHERE account_id=? ORDER BY revision DESC LIMIT 1000").bind(account).all();
 const edits=new Map(),out=[];
 for(const row of r.results){
  const p=JSON.parse(row.payload);
  if(row.kind==='reconcile'&&p.phase==='day_edit'){if(!edits.has(p.targetId))edits.set(p.targetId,p.after);continue}
  if(edits.has(row.id)){const f=edits.get(row.id);if(f!==null)out.push({...row,kind:f.side,payload:f,edited:true})}
  else out.push({...row,payload:p});
 }
 return out;
}
export async function effectiveFills(db,account,session){
 const r=await db.prepare("SELECT id,kind,payload,revision FROM ledger WHERE account_id=? AND json_extract(payload,'$.session')=? AND (kind IN ('buy','sell') OR json_extract(payload,'$.phase')='day_edit') ORDER BY revision").bind(account,session).all();
 const rows=new Map();
 for(const x of r.results){const p=JSON.parse(x.payload);if(x.kind==='reconcile'){if(p.after===null)rows.delete(p.targetId);else rows.set(p.targetId,p.after)}else rows.set(x.id,p)}
 return [...rows.values()];
}
