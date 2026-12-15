import {flexMessage,marketLabel,reboundStatus,reboundOrder} from './flex.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {plan} from './engine.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
const taipeiDay=time=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(time));
export function pushSession(slot,time){
 if(!['morning','evening'].includes(slot))throw Error('unknown push slot');
 const date=taipeiDay(time+(slot==='evening'?86400000:0));
 return isTradingDay(date)?date:null;
}
export function eligible(a,state,session){return !a.archived&&a.tracking==='manual'&&!!a.enabled&&!state.pending_close&&(!state.positions.length||state.last_close===session)&&(!state.last_close||state.last_close===session)}
const n=x=>Math.round(x).toLocaleString('zh-TW');
export function message(a,p,session,url){
 const r=reboundStatus(p);
 const rows=p.orders.flatMap(x=>{
  const etf=reboundOrder(x);
  const price=etf?.price??(x.side==='sell'||a.mode==='margin'?'開盤價':Number.isFinite(x.limit_price)?'委託價 '+x.limit_price+'元':'委託價待確認');
  const lot=(x.shares/1000).toLocaleString('zh-TW',{maximumFractionDigits:3});
  const line=(x.side==='buy'?'買入':'賣出')+' '+x.ticker+' '+(x.name||'')+' '+(etf?.conditional?'最多 ':'')+lot+'張｜'+price;
  return etf?[line,etf.title,etf.note]:[line];
 });
 const etfOrder=p.orders.some(o=>!!reboundOrder(o));
 const held=(p.holds||[]).map(reboundOrder).find(Boolean);
 return [
  '個人操作計畫｜'+session,a.label+'｜'+(a.mode==='cash'?'F-H2.5 現金':'融資 '+p.model_version),
  '訊號 '+p.signal_date+'｜風險 '+p.score.toFixed(2)+'｜目標 '+p.target.toFixed(2)+'%',
  '大盤燈號 '+marketLabel(p)+'｜反彈訊號 '+r.label,
  '預估淨值 '+n(p.before.equity)+' 元',...(rows.length?rows:['今日無買賣']),
  ...(!etfOrder?[r.note,held?.title,held?.note]:[]),
  '預估剩餘現金 '+n(p.projected.cash)+' 元','依前一日收盤估算。請先核對賣出成交及可用資金，系統不自動下單。',url
 ].filter(Boolean).join('\n');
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
   if(!eligible(a,state,s.session)){skipped++;continue}
   const id=crypto.randomUUID(),retry=crypto.randomUUID();
   let saved=await db.prepare('SELECT * FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(a.id,session).first();
   if(saved&&state.invalidatedPlanThrough<session&&saved.revision<(state.planInvalidationRevision||0)){skipped++;continue}
   if(!saved){const p=plan(state,await withHeldQuotes(db,state,sig));await db.prepare('INSERT INTO plans(id,account_id,session,execution_session,revision,payload) SELECT ?,id,?,?,revision,? FROM accounts WHERE id=? AND revision=? AND NOT EXISTS(SELECT 1 FROM plans WHERE account_id=? AND execution_session=?)').bind(id,s.session,session,JSON.stringify(p),a.id,a.revision,a.id,session).run();saved=await db.prepare('SELECT * FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(a.id,session).first()}
   if(!saved||saved.revision!==a.revision){skipped++;continue}
   const p=JSON.parse(saved.payload);
   if(a.mode==='cash'&&p.model_version!=='F-H2.5'){errors++;continue}
   const [claim]=await db.batch([
    db.prepare("INSERT OR IGNORE INTO delivery_slots(account_id,execution_session,slot,retry_key,plan_id,status) SELECT id,?,?,?,?,'claimed' FROM accounts WHERE id=? AND revision=? AND archived=0 AND enabled=1 AND (push_slot=? OR push_both=1) AND (NOT EXISTS(SELECT 1 FROM deliveries WHERE account_id=? AND execution_session=?) OR EXISTS(SELECT 1 FROM delivery_slots WHERE account_id=? AND execution_session=?))").bind(session,slot,retry,saved.id,a.id,a.revision,slot,a.id,session,a.id,session),
    db.prepare("INSERT OR IGNORE INTO deliveries(account_id,execution_session,retry_key,plan_id,status) SELECT account_id,execution_session,retry_key,plan_id,status FROM delivery_slots WHERE retry_key=?").bind(retry)
   ]);
   if(claim.meta.changes!==1){skipped++;continue}
   let status='uncertain';
   try{
    const r=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'content-type':'application/json','X-Line-Retry-Key':retry},body:JSON.stringify({to:a.owner,messages:[flexMessage(a,p,session,env.APP_URL)]})});
    status=r.ok||(r.status===409&&r.headers.has('x-line-accepted-request-id'))?'sent':r.status>=400&&r.status<500&&r.status!==429?'failed':'uncertain';
   }catch{}
   await db.batch([db.prepare('UPDATE deliveries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE account_id=? AND execution_session=? AND retry_key=?').bind(status,a.id,session,retry),db.prepare('UPDATE delivery_slots SET status=?,updated_at=CURRENT_TIMESTAMP WHERE account_id=? AND execution_session=? AND retry_key=?').bind(status,a.id,session,retry)]);
   if(status==='sent')sent++;else errors++;
  }catch{errors++}
 }
 return {status:'complete',sent,skipped,errors};
}

