import {initial,applyFill} from './ledger.mjs';
import {appendEvent,effectiveFills} from './day-edit.mjs';
import {closeConfirmed} from './settlement.mjs';
import {costs} from './costs.mjs';
import {valuation} from './accounting.mjs';
// Conservative legacy replay: only simple fill/confirmation/settlement histories.
// Reject any history that cannot reproduce the current settled financial state.
export async function legacyBeforeClose(db,account,session){
 const target=JSON.parse(account.state);
 const rows=(await db.prepare('SELECT id,kind,payload,revision FROM ledger WHERE account_id=? ORDER BY revision').bind(account.id).all()).results.map(r=>({...r,p:JSON.parse(r.payload)}));
 if(!rows.length||rows.some(r=>!['buy','sell','reconcile'].includes(r.kind)||r.kind==='reconcile'&&!['day_edit','confirmation',undefined,null,'settled'].includes(r.p.phase)))throw Error('舊帳務包含需人工核對的異動');
 let state=initial(account.mode,target.initialCapital);state.costs=costs(target.costs);
 const days=[...new Set(rows.map(r=>r.p.session))].sort();
 let before=null;
 for(const day of days){
  if(!day||day>session)throw Error('已有後續帳務');
  const fills=await effectiveFills(db,account.id,day);
  for(const fill of fills){const next=applyFill(state,fill,undefined,true);state=appendEvent(state,next,day,{kind:'fill',id:rows.find(r=>r.kind===fill.side&&r.p.session===day&&r.p.ticker===fill.ticker&&r.p.shares===fill.shares&&r.p.price===fill.price)?.id||'legacy-'+day+'-'+state.revision,fill});}
  // Effective fill ids must refer to the original rows, including edited fills.
  if(state.editDay?.session===day){const originals=new Map();for(const r of rows.filter(r=>r.p.session===day)){if(['buy','sell'].includes(r.kind))originals.set(r.id,r.p);else if(r.p.phase==='day_edit'){if(r.p.after===null)originals.delete(r.p.targetId);else originals.set(r.p.targetId,r.p.after);}}const ids=[...originals.keys()];if(ids.length!==state.editDay.events.length)throw Error('成交重建筆數不符');state.editDay.events.forEach((x,i)=>x.id=ids[i]);}
  const close=rows.filter(r=>r.kind==='reconcile'&&r.p.session===day&&r.p.valuation).at(-1);
  if(!close)throw Error('缺少原始結算紀錄');
  const ev=await db.prepare('SELECT payload FROM close_evidence WHERE session=?').bind(day).first();
  if(!ev)throw Error('缺少官方歷史收盤資料');
  if(day===session)before=structuredClone(state);
  state=closeConfirmed({...state,pending_close:{session:day,confirmed:true,terms:close.p.terms||[]}},{...JSON.parse(ev.payload),rebound_signal:close.p.rebound_signal},fills);
  const v=valuation(state);for(const k of ['equity','stock','debt','interest','realized','unrealized'])if(Math.abs(v[k]-close.p.valuation[k])>.02||!Number.isFinite(close.p.valuation[k]))throw Error('歷史結算重建不符 '+day+' '+k);
 }
 const same=(x,y)=>{if(typeof x==='number'&&typeof y==='number')return Math.abs(x-y)<.02;if(x===y)return true;if(!x||!y||typeof x!=='object'||typeof y!=='object')return false;const keys=new Set([...Object.keys(x),...Object.keys(y)]);return [...keys].every(k=>same(x[k],y[k]));};
 for(const k of ['cash','positions','realized','receivables','contributions','last_close','performance','claims'])if(!same(state[k],target[k]))throw Error('現有帳務重建不符 '+k);
 if(!before)throw Error('缺少結算前狀態');return before;
}
