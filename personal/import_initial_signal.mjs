import fs from 'node:fs';
import {membershipOnly,sessionOpened} from './active-session.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {validateSignal,reboundSupplement} from './ingest.mjs';
import {nextTradingDay} from './calendar.mjs';
// Import only a validated completed snapshot, never overwrite an existing signal.
const signal=JSON.parse(fs.readFileSync('personal/shared_signal.json','utf8'));
const execution=nextTradingDay(signal.date);
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
if(!execution||signal.date>today||execution<today)throw Error('Snapshot stale or calendar unavailable');
validateSignal(signal,execution);
const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
if(!account||!token)throw Error('Missing dedicated deployment credentials');
async function cf(path,method='GET',body){
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+path,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const j=await r.json();
 if(!r.ok||!j.success)throw Error('D1 request failed HTTP '+r.status+' codes '+(j.errors||[]).map(e=>e.code).join(','));
 return j.result;
}
const db=(await cf('/d1/database?name=m7-personal&per_page=100')).filter(x=>x.name==='m7-personal');
if(db.length!==1||!/^[-0-9a-f]{36}$/i.test(db[0].uuid))throw Error('Database identity mismatch');
const query=async(sql,params=[])=>{
 const r=await cf('/d1/database/'+db[0].uuid+'/query','POST',{sql,params});
 if(!r[0]?.success)throw Error('D1 query failed');return r[0];
};
const payload=JSON.stringify(signal);
await query('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?) ON CONFLICT DO NOTHING',[signal.date,execution,payload]);
const rows=(await query('SELECT session,execution_session,payload FROM signals WHERE session=? OR execution_session=?',[signal.date,execution])).results;
if(rows.length!==1||rows[0].session!==signal.date||rows[0].execution_session!==execution)throw Error('Immutable signal conflict');
if(rows[0].payload!==payload){
 const stored=JSON.parse(rows[0].payload),legacy=structuredClone(signal);
 if(sessionOpened(execution)&&membershipOnly(stored,signal,execution)){
  console.log('PRESERVED_ACTIVE_SIGNAL_MEMBERSHIP',signal.date,execution,Object.keys(stored.stocks).length,Object.keys(signal.stocks).length);
  process.exit(0);
 }
 // Reruns must never rewrite an imported close or recreate any orders.
 const {rebound,etf0050,etf00992A,...withoutOverlay}=signal;
 if(reboundSupplement(stored,signal)){
  console.log('PRESERVED_PRE_00992A_SIGNAL',signal.date,execution);
  process.exit(0);
 }
 if(rebound && !('rebound' in stored) && !('etf0050' in stored) &&
    JSON.stringify(withoutOverlay)===rows[0].payload){
  console.log('PRESERVED_PRE_ROLLOUT_SIGNAL',signal.date,execution);
  process.exit(0);
 }
 delete legacy.margin_model;
 for(const v of Object.values(legacy.stocks))delete v.vc_eligible;
 if(JSON.stringify(stored)===JSON.stringify(legacy)){
 await query('UPDATE signals SET payload=? WHERE session=? AND execution_session=? AND payload=?',[payload,signal.date,execution,rows[0].payload]);
 }else{
 delete legacy.cash_model;
 for(const v of Object.values(legacy.stocks))delete v.ma20;
 if(stored.cash_model||JSON.stringify(stored)!==JSON.stringify(legacy)){
  const keys=o=>Object.keys(o||{}).sort().join(',');
  const membershipChanged=keys(stored.stocks)!==keys(signal.stocks)||keys(stored.margin_stocks)!==keys(signal.margin_stocks);
  if(!membershipChanged||execution<=today||stored.date!==signal.date||stored.cash_model!==signal.cash_model||stored.margin_model!==signal.margin_model||JSON.stringify(stored.scores)!==JSON.stringify(signal.scores)||JSON.stringify(stored.score_dates)!==JSON.stringify(signal.score_dates))throw Error('Immutable signal conflict');
  for(const field of ['stocks','margin_stocks'])for(const [k,v] of Object.entries(stored[field]||{})){const n=signal[field]?.[k];if(n&&Math.abs(v.close-n.close)>.011)throw Error('Correction price basis changed');}
  const id=createHash('sha256').update(payload).digest('hex'),nonce=randomBytes(32).toString('hex'),hash=createHash('sha256').update(nonce).digest('hex');
  await query("CREATE TABLE IF NOT EXISTS signal_corrections(id TEXT PRIMARY KEY,session TEXT NOT NULL,execution_session TEXT NOT NULL,old_payload TEXT NOT NULL,new_payload TEXT NOT NULL,token_hash TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at TEXT DEFAULT CURRENT_TIMESTAMP,applied_at TEXT)");
  await query("CREATE TABLE IF NOT EXISTS correction_plans(correction_id TEXT NOT NULL,account_id TEXT NOT NULL,plan_id TEXT NOT NULL,old_payload TEXT NOT NULL,new_payload TEXT NOT NULL,retry_key TEXT NOT NULL UNIQUE,status TEXT NOT NULL,PRIMARY KEY(correction_id,account_id))");
  await query("INSERT INTO signal_corrections(id,session,execution_session,old_payload,new_payload,token_hash) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash WHERE status='pending'",[id,signal.date,execution,rows[0].payload,payload,hash]);
  console.log('CORRECTION_QUEUED',signal.date,execution,Object.keys(stored.stocks).length,Object.keys(signal.stocks).length);
  // The worker holds the existing LINE credential. Only a one-use nonce authorizes processing this exact queued correction.
  try{
   const sub=await cf('/workers/subdomain');
   if(!/^[a-z0-9-]+$/.test(sub?.subdomain||''))throw Error('worker subdomain unavailable');
   const response=await fetch('https://m7-personal.'+sub.subdomain+'.workers.dev/internal/strategy-correction',{method:'POST',headers:{authorization:'Bearer '+nonce,'content-type':'application/json'},body:JSON.stringify({id})});
   if(!response.ok)throw Error('worker correction HTTP '+response.status);
   const result=await response.json();console.log('CORRECTION_WORKER_RESULT',JSON.stringify(result));
   if(result.status!=='applied'&&result.status!=='already_applied')throw Error('correction not applied');
  }catch(e){console.log('CORRECTION_PENDING_WORKER',e.message);}
  process.exit(0);
 }
 if(signal.cash_model!=='F-H2.5')throw Error('Missing F-H2.5 signal');
 await query('UPDATE signals SET payload=? WHERE session=? AND execution_session=? AND payload=?',[payload,signal.date,execution,rows[0].payload]);
 const verified=(await query('SELECT payload FROM signals WHERE session=? AND execution_session=?',[signal.date,execution])).results;
 if(verified.length!==1||verified[0].payload!==payload)throw Error('F-H2.5 signal upgrade failed');
 console.log('FH25_SIGNAL_UPGRADED',signal.date,execution);
 }
}
if(signal.cash_model!=='F-H2.5')throw Error('Missing F-H2.5 signal');
const oldPlan="execution_session=? AND account_id IN (SELECT id FROM accounts WHERE mode='cash') AND COALESCE(json_extract(payload,'$.model_version'),'')!='F-H2.5'";
const safe=" AND NOT EXISTS(SELECT 1 FROM deliveries WHERE plan_id=plans.id) AND NOT EXISTS(SELECT 1 FROM delivery_slots WHERE plan_id=plans.id) AND NOT EXISTS(SELECT 1 FROM ledger WHERE plan_id=plans.id)";
const removed=await query('DELETE FROM plans WHERE '+oldPlan+safe,[execution]);
const protectedPlans=await query('SELECT COUNT(*) AS n FROM plans WHERE '+oldPlan,[execution]);
console.log('FH25_PLAN_AUDIT',JSON.stringify({execution,removed:removed.meta.changes,protected:protectedPlans.results[0].n}));
const marginOld="execution_session=? AND account_id IN (SELECT id FROM accounts WHERE mode='margin') AND COALESCE(json_extract(payload,'$.model_version'),'')!='VC-P2'";
 if(execution>today){await query('DELETE FROM plans WHERE '+marginOld+safe,[execution]);}
 console.log('SIGNAL_IMPORT_VERIFIED',signal.date,execution,Object.keys(signal.stocks).length);

if(fs.existsSync('personal/close_evidence.json')){
 const close=JSON.parse(fs.readFileSync('personal/close_evidence.json','utf8'));
 if(close.schema!==1||close.session!==signal.date||nextTradingDay(close.previousSession)!==close.session||Object.keys(close.quotes).length<800||!Number.isFinite(close.taiex))throw Error('invalid close evidence');
 const value=JSON.stringify(close);
 await query('INSERT INTO close_evidence(session,payload) VALUES(?,?) ON CONFLICT DO NOTHING',[close.session,value]);
 const stored=(await query('SELECT payload FROM close_evidence WHERE session=?',[close.session])).results;
 if(stored.length!==1||stored[0].payload!==value)throw Error('immutable close evidence conflict');
 console.log('CLOSE_EVIDENCE_VERIFIED',close.session,Object.keys(close.quotes).length);
}
