import {installMenu} from './install-line-menu.mjs';
import {installExcelPermit} from './book-permit.mjs';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
if(!account||!token)throw Error('CLOUDFLARE_SECRETS_MISSING');
const name='m7-personal';
async function cf(path,method='GET',body){
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+path,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const j=await r.json();
 if(!r.ok||!j.success)throw Error('CF '+method+' '+path.split('?')[0]+' HTTP '+r.status+' codes '+(j.errors||[]).map(e=>e.code).join(','));
 return j;
}
let db;
for(let page=1;page<=100;page++){
 const j=await cf('/d1/database?name='+name+'&per_page=100&page='+page);
 db=j.result.find(x=>x.name===name);if(db||j.result.length<100)break;
 if(page===100)throw Error('D1 pagination incomplete');
}
if(!db){db=(await cf('/d1/database','POST',{name})).result;console.log('D1_CREATED')}else console.log('D1_REUSED');
if(db.name!==name||!/^[-0-9a-f]{36}$/i.test(db.uuid))throw Error('unexpected D1 identity');
const cfg=JSON.parse(fs.readFileSync('wrangler.jsonc','utf8'));
if(cfg.name!==name||!['true','false'].includes(cfg.vars.ENABLE_PUSH))throw Error('unsafe deployment config');
cfg.d1_databases[0].database_id=db.uuid;
fs.writeFileSync('wrangler.generated.json',JSON.stringify(cfg));
function wr(...args){const r=spawnSync('npx',['--yes','wrangler@4',...args,'--config','wrangler.generated.json'],{stdio:'inherit',env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'}});if(r.status!==0)throw Error('WRANGLER_FAILED '+args.slice(0,2).join(' '))}
wr('d1','execute',name,'--remote','--file','schema.sql');
const columns=await cf('/d1/database/'+db.uuid+'/query','POST',{sql:'PRAGMA table_info(accounts)'});
if(!columns.result[0].results.some(column=>column.name==='push_slot')){
 wr('d1','execute',name,'--remote','--command',"ALTER TABLE accounts ADD COLUMN push_slot TEXT NOT NULL DEFAULT 'morning' CHECK(push_slot IN ('morning','evening'))");
}
if(!columns.result[0].results.some(column=>column.name==='push_both')){
 wr('d1','execute',name,'--remote','--command',"ALTER TABLE accounts ADD COLUMN push_both INTEGER NOT NULL DEFAULT 0 CHECK(push_both IN (0,1))");
}
if(!columns.result[0].results.some(column=>column.name==='archived')){
 wr('d1','execute',name,'--remote','--command',"ALTER TABLE accounts ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))");
}
const audit=await cf('/d1/database/'+db.uuid+'/query','POST',{sql:"SELECT name FROM sqlite_master WHERE type='table' AND name IN ('accounts','signals','plans','ledger','deliveries','close_evidence','notification_tests','delivery_slots') ORDER BY name"});
if(audit.result[0].results.length!==8)throw Error('D1_SCHEMA_INCOMPLETE');
console.log('D1_SCHEMA_OK');
// Exercise the actual holdings read against public close evidence only. Use
// synthetic exchange probes, never holdings, ledger rows, or user identifiers.
{
 const {inventoryAtClose}=await import('./inventory.mjs');
 const market={prepare(sql){
  if(!/^WITH latest AS|^SELECT c\.session/.test(sql)||!sql.includes('FROM close_evidence'))throw Error('Unexpected inventory probe');
  return {bind(...params){
   const read=async()=>(await cf('/d1/database/'+db.uuid+'/query','POST',{sql,params})).result[0];
   return {first:async()=>(await read()).results[0],all:read};
  }};
 }};
 const {taipeiClock,reportingSession}=await import('./settlement.mjs');
 const clock=taipeiClock(),end=reportingSession({...clock,minute:clock.minute>=810?clock.minute:0});
 const history=await cf('/d1/database/'+db.uuid+'/query','POST',{
  sql:'SELECT session FROM close_evidence WHERE session<=? ORDER BY session DESC LIMIT 3',params:[end]});
 const baseline=history.result[0].results.at(-1)?.session;
 const sample=['2330','2395','4576','6231','8234','8272'].map(ticker=>({ticker,entry_date:baseline,shares:1}));
 const proof=baseline&&await inventoryAtClose(market,{positions:sample,mode:'cash',last_close:baseline},clock);
 if(proof)console.log('INVENTORY_CLOSE_CHECK',proof.asOf,JSON.stringify(Object.fromEntries(proof.positions.map(p=>[p.ticker,p.mark??null]))));
 else console.log('INVENTORY_CLOSE_CHECK no historical evidence');
}
// Report only market coverage and acquisition counts, never account data.
try{
 const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 const audit=await cf('/d1/database/'+db.uuid+'/query','POST',{sql:`SELECT
    (SELECT count(*) FROM rank_1320_files WHERE session=? AND json_extract(payload,'$.status')='ok') AS ranked,
    (SELECT count(*) FROM rank_base WHERE session=?) AS inputs,
    count(*) AS batches, max(json_array_length(payload,'$.stocks')) AS valid_trades,
    max(json_extract(payload,'$.asOf')>0) AS has_index,
    max(CAST(json_extract(payload,'$.stats.requests') AS INTEGER)) AS requests,
    max(CAST(json_extract(payload,'$.stats.network') AS INTEGER)) AS network,
    max(CAST(json_extract(payload,'$.stats.noTrade') AS INTEGER)) AS no_trade,
    max(CAST(json_extract(payload,'$.stats.http') AS INTEGER)) AS http_errors
    FROM rank_1320_samples WHERE session=?`,params:[day,day,day]});
 console.log('RANK_SOURCE_CHECK',day,JSON.stringify(audit.result[0].results[0]));
}catch{console.warn('RANK_SOURCE_CHECK_UNAVAILABLE')}

wr('deploy');
console.log('PERSONAL_DEPLOY_OK push='+cfg.vars.ENABLE_PUSH);

// Provision the private transport after the owner check is deployed. Keep
// the two Worker DB bindings isolated, using only existing deployment access.
{
 const other=(await cf('/d1/database?name=ai-group-ledger&per_page=100')).result.filter(r=>r.name==='ai-group-ledger');
 if(other.length!==1||!/^[-0-9a-f]{36}$/i.test(other[0].uuid)||other[0].uuid===db.uuid)
  throw Error('EXCEL_TRANSPORT_MISSING');
 const query=id=>async(sql,params=[])=>{
  const [r]=(await cf('/d1/database/'+id+'/query','POST',{sql,params})).result;
  if(!r?.success)throw Error('EXCEL_PERMISSION_CHECK_FAILED');
  return r.results;
 };
 const status=await installExcelPermit(query(db.uuid),query(other[0].uuid));
 console.log('EXCEL_PERMIT',status);
 if(!['READY','LINKED'].includes(status))throw Error('EXCEL_PERMISSION_NOT_CONFIRMED');
}

await installMenu(async(sql,params=[])=>{
 const [result]=(await cf('/d1/database/'+db.uuid+'/query','POST',{sql,params})).result;
 if(!result.success)throw Error('Could not prepare menu release');
 return result;
});

 // Only future, unexecuted and never-delivered legacy plans may be discarded.
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const predicate="execution_session > ? AND COALESCE(json_extract(payload,'$.model_version'),'') NOT IN ('N7','VC-P2','F-H2.5')";
 const safe=" AND NOT EXISTS(SELECT 1 FROM deliveries WHERE plan_id=plans.id) AND NOT EXISTS(SELECT 1 FROM delivery_slots WHERE plan_id=plans.id) AND NOT EXISTS(SELECT 1 FROM ledger WHERE plan_id=plans.id)";
 const query=async(sql,params=[today])=>(await cf('/d1/database/'+db.uuid+'/query','POST',{sql,params})).result[0];
 const before=await query("SELECT COUNT(*) AS n FROM plans WHERE "+predicate);
 const removed=await query("DELETE FROM plans WHERE "+predicate+safe);
 const remaining=await query("SELECT COUNT(*) AS n FROM plans WHERE "+predicate);
 console.log('LEGACY_FUTURE_PLAN_AUDIT',JSON.stringify({date:today,before:before.results[0].n,removed:removed.meta.changes,protected:remaining.results[0].n}));
 if(remaining.results[0].n!==0)throw Error('Protected legacy future plan exists; manual reconciliation required');


