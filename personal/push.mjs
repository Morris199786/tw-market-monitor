import {flexMessage,marketLabel,reboundStatus,reboundOrder,quantityLabel,cashBudgetNote,valuationNotice} from './flex.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {plan} from './engine.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
const taipeiDay=time=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(time));
export function pushSession(slot,time){
 if(!['morning','evening'].includes(slot))throw Error('unknown push slot');
 const date=taipeiDay(time+(slot==='evening'?86400000:0));
 return isTradingDay(date)?date:null;
}
const subscribed=a=>!a.archived&&a.tracking==='manual'&&!!a.enabled;
function needsReview(state,session){
 if(state.pending_close)return true;
 if(state.last_close)return state.last_close!==session;
 // A new, empty account has no close yet. A round trip may also leave zero holdings.
 return state.positions.length>0||!!state.editDay?.events?.some(e=>e.kind==='fill'&&!e.deleted);
}
// Corrections and tradeable plans still require a reconciled account.
export function eligible(a,state,session){return subscribed(a)&&!needsReview(state,session)}
export function checkedSignal(row,signal){
 const sig=signal??JSON.parse(row.payload);
 if(sig?.date!==row.session||sig.schema!==1||!isTradingDay(row.session)||
    !isTradingDay(row.execution_session)||nextTradingDay(row.session)!==row.execution_session)
  throw Object.assign(Error('策略訊號格式或日期不符，已暫停提供計畫。'),{status:409});
 return sig;
}
export async function referencePlan(db,state,row,{signal,saved}={}){
 if(saved&&state.invalidatedPlanThrough<row.execution_session&&saved.revision<(state.planInvalidationRevision||0))saved=null;
 if(!needsReview(state,row.session)){
  // An unexplained gap may be a feed error. It can support a labelled
  // estimate only, never a newly frozen plan or an automatic settlement.
  if(saved||!state.positions.length)return null;
  const sig=checkedSignal(row,signal);
  const universe=state.mode==='margin'&&sig.margin_stocks?sig.margin_stocks:sig.stocks;
  if(!state.positions.some(p=>!p.rebound&&!universe[p.ticker]))return null;
  const augmented=await withHeldQuotes(db,state,sig,{allowUnquoted:true});
  const stocks=state.mode==='margin'&&augmented.margin_stocks?augmented.margin_stocks:augmented.stocks;
  if(!state.positions.some(p=>stocks[p.ticker]?.valuationOnly?.reason==='unquoted'))return null;
  return {...plan(state,augmented),referenceOnly:true,referenceNote:'部分持股缺少當日報價，僅供試算。請核對行情後再操作。'};
 }
 // First trading day: fills against an already frozen plan are progress on
 // that plan, not evidence that the previous trading day was missed.
 if(saved&&!state.last_close&&!state.pending_close&&state.editDay?.session===row.execution_session&&
    state.editDay.baseline&&!needsReview(state.editDay.baseline,row.session))return null;
 const sig=checkedSignal(row,signal);
 if(state.last_close>row.session||state.pending_close?.session>row.session)
  throw Object.assign(Error('最新收盤策略尚未發布，請稍後更新。'),{status:409});
 const p=plan(state,await withHeldQuotes(db,state,sig,{allowUnquoted:true}));
 const status=state.pending_close?state.pending_close.session+' 已確認，待結算':row.session+' 尚未結算';
 const last=state.last_close?'（上次結算 '+state.last_close+'）':'';
 const referenceNote=status+last+'。依已登錄持股與現金試算，未登錄的成交未計入。請先核對帳務。';
 return {...p,referenceOnly:true,referenceNote};
}
const n=x=>Math.round(x).toLocaleString('zh-TW');
export function message(a,p,session,url){
 const r=reboundStatus(p);
 const rows=p.orders.flatMap(x=>{
  const etf=reboundOrder(x);
  const price=etf?.price??(x.side==='sell'||a.mode==='margin'?'開盤價':Number.isFinite(x.limit_price)?'委託價 '+x.limit_price+'元':'委託價待確認');
  const qty=etf?.ticker==='00992A'&&a.mode==='cash'?n(x.shares)+'股':quantityLabel(a.mode,x.shares);
  const line=(x.side==='buy'?'買入':'賣出')+' '+x.ticker+' '+(x.name||'')+' '+(etf?.conditional?(etf.ticker==='00992A'?'前收估算 ':'最多 '):'')+qty+'｜'+price;
  return etf?[line,etf.title,etf.note]:[line];
 });
 const etfOrder=p.orders.some(o=>!!reboundOrder(o));
 const held=(p.holds||[]).map(reboundOrder).find(Boolean);
 return [
  (p.referenceOnly?'參考試算｜':'個人操作計畫｜')+session,a.label+'｜'+(a.mode==='cash'?'F-H2.5 現金':'融資 '+p.model_version),
  p.referenceNote,
  '訊號 '+p.signal_date+'｜風險 '+p.score.toFixed(2)+'｜目標 '+p.target.toFixed(2)+'%',
  '大盤燈號 '+marketLabel(p)+'｜FZ14 反彈訊號 '+r.label,
  '預估淨值 '+n(p.before.equity)+' 元',...(rows.length?rows:['今日無買賣']),
  cashBudgetNote(p),
  ...(!etfOrder?[r.note,held?.title,held?.note]:[]),
  ...valuationNotice(p),
  '預估剩餘現金 '+n(p.projected.cash)+' 元',
  (p.valuationHolds?.length?'':'依前一日收盤估算。')+'請先核對賣出成交及可用資金，系統不自動下單。',url
 ].filter(Boolean).join('\n');
}

// Reference reports never enter plans, ledger or settlement. Both delivery paths
// claim the same account/day/slot atomically, even if the account changes modes.
async function claimSlot(db,a,session,slot,retry,planId){
 const insert=planId?
  'INSERT OR IGNORE INTO delivery_slots(account_id,execution_session,slot,retry_key,plan_id,status)':
  'INSERT OR IGNORE INTO reference_deliveries(account_id,execution_session,slot,retry_key,revision,status)';
 const claim=db.prepare(insert+`
  SELECT id,?,?,?,?,'claimed' FROM accounts
  WHERE id=? AND revision=? AND archived=0 AND enabled=1 AND tracking='manual' AND (push_slot=? OR push_both=1)
  AND NOT EXISTS(SELECT 1 FROM reference_deliveries WHERE account_id=accounts.id AND execution_session=? AND slot=?)
  AND NOT EXISTS(SELECT 1 FROM delivery_slots WHERE account_id=accounts.id AND execution_session=? AND slot=?)
  AND (NOT EXISTS(SELECT 1 FROM deliveries WHERE account_id=accounts.id AND execution_session=?)
    OR EXISTS(SELECT 1 FROM delivery_slots WHERE account_id=accounts.id AND execution_session=?))`)
  .bind(session,slot,retry,planId??a.revision,a.id,a.revision,slot,session,slot,session,slot,session,session);
 if(!planId)return claim.run();
 const [result]=await db.batch([claim,
  db.prepare("INSERT OR IGNORE INTO deliveries(account_id,execution_session,retry_key,plan_id,status) SELECT account_id,execution_session,retry_key,plan_id,status FROM delivery_slots WHERE retry_key=?").bind(retry)
 ]);
 return result;
}
async function frozenPlan(db,a,state,s,sig){
 const session=s.execution_session;
 const minRevision=state.invalidatedPlanThrough<session?state.planInvalidationRevision||0:0;
 const latest=()=>db.prepare('SELECT * FROM plans WHERE account_id=? AND execution_session=? AND revision>=? ORDER BY revision DESC LIMIT 1').bind(a.id,session,minRevision).first();
 const saved=await latest();
 if(saved)return saved;
 const p=plan(state,await withHeldQuotes(db,state,sig));
 await db.prepare(`INSERT INTO plans(id,account_id,session,execution_session,revision,payload)
  SELECT ?,id,?,?,revision,? FROM accounts WHERE id=? AND revision=?
  AND NOT EXISTS(SELECT 1 FROM plans WHERE account_id=? AND execution_session=? AND revision>=?)`)
  .bind(crypto.randomUUID(),s.session,session,JSON.stringify(p),a.id,a.revision,a.id,session,minRevision).run();
 return latest();
}
export async function daily(env,slot='morning',scheduledTime=Date.now()){
 if(env.ENABLE_PUSH!=='true')return {status:'disabled'};
 if(!env.DB||!env.LINE_CHANNEL_ACCESS_TOKEN||!env.APP_URL)throw Error('push config incomplete');
 const session=pushSession(slot,scheduledTime),db=env.DB;
 if(!session)return {status:'market_closed_or_calendar_unknown'};
 const s=await db.prepare('SELECT * FROM signals WHERE execution_session=?').bind(session).first();
 if(!s||nextTradingDay(s.session)!==session)return {status:'no_verified_session'};
 const sig=JSON.parse(s.payload);
 const hours=(Date.now()-Date.parse(sig.date+'T13:30:00+08:00'))/3600000;
 if(sig.date!==s.session||hours<0||hours>24*10||sig.schema!==1)throw Error('invalid or stale market signal');
 const list=await db.prepare("SELECT * FROM accounts WHERE archived=0 AND enabled=1 AND tracking='manual' AND (push_slot=? OR push_both=1)").bind(slot).all();
 let sent=0,skipped=0,errors=0;
 for(const a of list.results){
  try{
   const state=JSON.parse(a.state);
   if(!subscribed(a)){skipped++;continue}
   const retry=crypto.randomUUID();
   const preview=await referencePlan(db,state,s,{signal:sig});
   const saved=preview?null:await frozenPlan(db,a,state,s,sig);
   if(!preview&&saved?.revision!==a.revision){skipped++;continue}
   const p=preview??JSON.parse(saved.payload);
   if(a.mode==='cash'&&p.model_version!=='F-H2.5'){errors++;continue}
   const claim=await claimSlot(db,a,session,slot,retry,saved?.id);
   if(claim.meta.changes!==1){skipped++;continue}
   let status='uncertain';
   try{
    const r=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'content-type':'application/json','X-Line-Retry-Key':retry},body:JSON.stringify({to:a.owner,messages:[flexMessage(a,p,session,env.APP_URL)]})});
    status=r.ok||(r.status===409&&r.headers.has('x-line-accepted-request-id'))?'sent':r.status>=400&&r.status<500&&r.status!==429?'failed':'uncertain';
   }catch{}
   const tables=preview?['reference_deliveries']:['deliveries','delivery_slots'];
   await db.batch(tables.map(table=>db.prepare('UPDATE '+table+' SET status=?,updated_at=CURRENT_TIMESTAMP WHERE account_id=? AND execution_session=? AND retry_key=?').bind(status,a.id,session,retry)));
   if(status==='sent')sent++;else errors++;
  }catch{errors++}
 }
 return {status:'complete',sent,skipped,errors};
}

