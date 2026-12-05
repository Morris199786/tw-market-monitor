import {initial,applyFill} from './ledger.mjs';
import {valuation,performanceFlow} from './accounting.mjs';
import {closeConfirmed} from './settlement.mjs';
import {receiveDividend} from './corporate.mjs';
import {costs,normalizeFill} from './costs.mjs';
import {isTradingDay} from './calendar.mjs';
const trade=r=>['buy','sell'].includes(r.kind);
export function effectiveRows(rows){
 const map=new Map();
 for(const r of rows){
  if(r.kind==='reconcile'&&r.payload.phase==='trade_correction'){
   for(const c of r.payload.changes){if(c.after===null)map.delete(c.id);else map.set(c.id,{id:c.id,kind:c.after.side,payload:c.after,revision:c.order,created_at:r.created_at})}
  }else map.set(r.id,r);
 }
 return [...map.values()].sort((a,b)=>a.revision-b.revision);
}
export async function replay(state,rows,evidence){
 const flows=rows.filter(r=>['deposit','withdraw'].includes(r.kind)).reduce((s,r)=>s+r.payload.amount,0);
 let a=initial(state.mode,state.initialCapital??state.contributions-flows);
 const trades=rows.filter(trade).sort((x,y)=>x.payload.session.localeCompare(y.payload.session)||x.revision-y.revision);
 let i=0;
 const applyThrough=day=>{while(i<trades.length&&trades[i].payload.session<=day){const r=trades[i++];a=applyFill(a,r.payload)}};
 for(const r of rows.filter(r=>!trade(r))){
  const p=r.payload;
  if(r.kind==='reconcile'){
   if(p.phase==='cost_settings'){applyThrough(p.session);a.costs=costs(p.after)}
   else if(p.valuation){applyThrough(p.session);const e=await evidence(p.session);if(!e)throw Error('缺少歷史正式收盤資料 '+p.session);a.pending_close={session:p.session,terms:p.terms||[],confirmed:true};a=closeConfirmed(a,e,trades.filter(x=>x.payload.session===p.session).map(x=>x.payload))}
  }else if(['deposit','withdraw'].includes(r.kind)){
   // Legacy flow rows have no session. Preserve their ledger ordering relative to fills.
   while(i<trades.length&&trades[i].revision<r.revision){a=applyFill(a,trades[i++].payload)}
   a=performanceFlow(a,p.amount)
  }else if(r.kind==='corporate_action'){applyThrough(p.session);a=receiveDividend(a,p.claimId,p.amount,p.session)}
  else throw Error('不支援的歷史帳務類型 '+r.kind);
 }
 applyThrough('9999-12-31');
 a.costs=costs(state.costs);return a;
}
export function correction(rows,state,b,today,created){
 const byId=new Map(rows.filter(trade).map(r=>[r.id,r]));
 const changes=[];
 if(b.operation==='batch'){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(b.from)||b.from>today)throw Error('請指定有效起始日期');
  for(const r of byId.values())if(r.payload.session>=b.from){const f=r.payload;const c=costs(state.costs);changes.push({id:r.id,order:r.revision,before:f,after:normalizeFill(state,{...f,fee:undefined,tax:undefined,principal:f.principal})})}
 }else{
  const r=byId.get(b.targetId);
  if(b.operation!=='add'&&!r)throw Error('找不到成交紀錄');
  if(b.operation==='delete')changes.push({id:r.id,order:r.revision,before:r.payload,after:null});
  else if(['add','edit'].includes(b.operation)){
   const f=b.fill;
   if(!f||!isTradingDay(f.session)||f.session>today||f.session<created)throw Error('成交日期須在帳戶建立後的交易日');
   const base={...state,costs:r?.payload.costs||state.costs};
   changes.push({id:r?.id||b.requestId,order:r?.revision||state.revision+1,before:r?.payload||null,after:normalizeFill(base,f)});
  }else throw Error('不支援的修正方式');
 }
 if(!changes.length)throw Error('沒有需要修正的交易');
 return changes;
}
export function compare(before,after){return {before:valuation(before),after:valuation(after),cashBefore:before.cash,cashAfter:after.cash,positionsBefore:before.positions,positionsAfter:after.positions}}
