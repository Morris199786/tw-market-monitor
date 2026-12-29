import {plan} from './engine.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
import {eligible} from './push.mjs';
import {accountFlexMessage} from './flex.mjs';
import {validateSignal} from './ingest.mjs';
const clock=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
export function beforeOpen(execution,now=clock()){const [date,time]=now.split(' ');return execution>date||execution===date&&time<'08:50';}
const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const json=(o,status=200)=>new Response(JSON.stringify(o),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
const significant=p=>JSON.stringify({core:p.core,desired:p.desired,orders:p.orders,holds:p.holds});
export async function correction(env,id=null){
 const db=env.DB;
 const table=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='signal_corrections'").first();
 if(!table)return {status:'none'};
 const q=id?await db.prepare('SELECT * FROM signal_corrections WHERE id=?').bind(id).first():await db.prepare("SELECT * FROM signal_corrections WHERE status='pending' ORDER BY created_at DESC LIMIT 1").first();
 if(!q)return {status:'none'};
 if(q.status==='applied')return await deliver(env,q);
 if(!beforeOpen(q.execution_session))return {status:'expired'};
 const sig=JSON.parse(q.new_payload);validateSignal(sig,q.execution_session);
 const current=await db.prepare('SELECT payload FROM signals WHERE session=? AND execution_session=?').bind(q.session,q.execution_session).first();
 if(!current||current.payload!==q.old_payload)throw Error('correction base changed');
 const frozen=(await db.prepare('SELECT p.*,a.state,a.revision AS account_revision,a.owner,a.label,a.mode,a.tracking,a.enabled,a.archived FROM plans p JOIN accounts a ON a.id=p.account_id WHERE p.execution_session=? AND p.revision=(SELECT MAX(z.revision) FROM plans z WHERE z.account_id=p.account_id AND z.execution_session=p.execution_session)').bind(q.execution_session).all()).results;
 const statements=[];
 // Each assertion uses NOT NULL on an audit column to roll back the entire D1 batch on a stale or protected plan.
 for(const a of frozen){
  const state=JSON.parse(a.state);
  if(state.pending_close||state.last_close&&state.last_close!==q.session||state.positions.length&&state.last_close!==q.session)throw Error('unsettled frozen plan blocks correction');
  const old=JSON.parse(a.payload),p=plan(state,await withHeldQuotes(db,state,sig));
  const changed=significant(old)!==significant(p);
  p.correction='更正版';const next=JSON.stringify(p),retry=crypto.randomUUID();
  const delivered=await db.prepare("SELECT 1 AS yes FROM delivery_slots WHERE account_id=? AND execution_session=? AND status IN ('sent','uncertain','claimed') UNION SELECT 1 FROM deliveries WHERE account_id=? AND execution_session=? AND status IN ('sent','uncertain','claimed') LIMIT 1").bind(a.account_id,q.execution_session,a.account_id,q.execution_session).first();
  const send=changed&&delivered&&eligible(a,state,q.session);
  statements.push(db.prepare("INSERT INTO correction_plans(correction_id,account_id,plan_id,old_payload,new_payload,retry_key,status) VALUES(?,?,?,(SELECT payload FROM plans WHERE id=? AND payload=? AND NOT EXISTS(SELECT 1 FROM ledger WHERE plan_id=plans.id OR (account_id=plans.account_id AND json_extract(ledger.payload,'$.session')=plans.execution_session AND kind IN ('buy','sell','reconcile'))) AND EXISTS(SELECT 1 FROM accounts WHERE id=plans.account_id AND revision=?)),?,?,?)").bind(q.id,a.account_id,a.id,a.id,a.payload,a.account_revision,next,retry,send?'pending':'no_push'));
  statements.push(db.prepare('UPDATE plans SET payload=?,revision=? WHERE id=? AND payload=?').bind(next,a.account_revision,a.id,a.payload));
 }
 statements.push(db.prepare("UPDATE signals SET payload=? WHERE session=? AND execution_session=? AND payload=?").bind(q.new_payload,q.session,q.execution_session,q.old_payload));
 statements.push(db.prepare("UPDATE signal_corrections SET status='applied',applied_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending' AND EXISTS(SELECT 1 FROM signals WHERE session=? AND payload=?)").bind(q.id,q.session,q.new_payload));
 // The gate is evaluated in the same transaction. A second concurrent correction cannot silently overwrite.
 statements.unshift(db.prepare("UPDATE signal_corrections SET old_payload=CASE WHEN status='pending' AND EXISTS(SELECT 1 FROM signals WHERE session=? AND execution_session=? AND payload=?) THEN old_payload ELSE NULL END WHERE id=?").bind(q.session,q.execution_session,q.old_payload,q.id));
 if(!beforeOpen(q.execution_session))return {status:'expired'};
 await db.batch(statements);
 return await deliver(env,{...q,status:'applied'});
}
async function deliver(env,q){
 const db=env.DB;
 if(!beforeOpen(q.execution_session))return {status:'already_applied',expired:true};
 if(env.ENABLE_PUSH!=='true'||!env.LINE_CHANNEL_ACCESS_TOKEN||!env.APP_URL)return {status:'applied',push:'disabled'};
 const rows=(await db.prepare("SELECT c.*,a.owner,a.label,a.mode,a.enabled,a.archived,a.tracking,a.state FROM correction_plans c JOIN accounts a ON a.id=c.account_id WHERE c.correction_id=? AND c.status IN ('pending','uncertain')").bind(q.id).all()).results;
 let sent=0,errors=0,skipped=0;
 for(const r of rows){
  if(!eligible(r,JSON.parse(r.state),q.session)){skipped++;continue;}
  const latest=await db.prepare('SELECT payload FROM plans WHERE id=?').bind(r.plan_id).first();
  if(latest?.payload!==r.new_payload){skipped++;continue;}
  // Stable LINE retry key prevents duplicate delivery if the request is retried.
  let status='uncertain';
  try{const response=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'content-type':'application/json','X-Line-Retry-Key':r.retry_key},body:JSON.stringify({to:r.owner,messages:[await accountFlexMessage({...r,id:r.account_id},JSON.parse(r.new_payload),q.execution_session,env.APP_URL,{correction:true})]})});status=response.ok||(response.status===409&&response.headers.has('x-line-accepted-request-id'))?'sent':response.status>=400&&response.status<500&&response.status!==429?'failed':'uncertain';}catch{}
  await db.prepare("UPDATE correction_plans SET status=? WHERE correction_id=? AND account_id=? AND status IN ('pending','uncertain')").bind(status,q.id,r.account_id).run();
  if(status==='sent')sent++;else errors++;
 }
 return {status:'applied',sent,errors,skipped};
}
export async function correctionRequest(req,env){
 if(req.method!=='POST')return json({error:'not found'},404);
 try{const {id}=await req.json();const token=(req.headers.get('authorization')||'').replace(/^Bearer /,'');if(!/^[0-9a-f]{64}$/.test(id)||!/^[0-9a-f]{64}$/.test(token))return json({error:'unauthorized'},401);const row=await env.DB.prepare('SELECT token_hash FROM signal_corrections WHERE id=?').bind(id).first();if(!row||await sha(token)!==row.token_hash)return json({error:'unauthorized'},401);return json(await correction(env,id));}catch(e){console.error('STRATEGY_CORRECTION_FAILED',e.message);return json({error:'correction failed'},409);}
}
export async function pendingCorrections(env){
 const db=env.DB;const table=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='signal_corrections'").first();if(!table)return;
 const q=await db.prepare("SELECT id FROM signal_corrections WHERE status='pending' OR (status='applied' AND EXISTS(SELECT 1 FROM correction_plans WHERE correction_id=signal_corrections.id AND status IN ('pending','uncertain'))) ORDER BY created_at DESC LIMIT 1").first();
 if(q)console.log('STRATEGY_CORRECTION',JSON.stringify(await correction(env,q.id)));
}
