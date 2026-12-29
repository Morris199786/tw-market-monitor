import {transfer} from './opening-release.mjs';
import {upgradePairRequests} from './pairing.mjs';
import {trigger} from './dispatch.mjs';
// This deployment is intentionally separate from the personal worker.
// Only the deployment identity is shared. LINE secrets live in Worker settings.
import {readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
if(!account||!token)throw Error('CF deployment identity missing');
const name='ai-group-ledger';
const root='/workers/scripts/'+name;

async function cf(path,method='GET',body,allowMissing=false) {
  const headers={Authorization:'Bearer '+token};
  if(body&&!(body instanceof FormData)){
    headers['Content-Type']='application/json';
    body=JSON.stringify(body);
  }
  const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+path,
    {method,headers,body,redirect:'error',signal:AbortSignal.timeout(45000)});
  const v=await response.json();
  if(allowMissing&&response.status===404&&v.errors?.some(e=>e.code===10007))return null;
  if(path===root+'/schedules'&&response.status===400&&v.errors?.some(e=>e.code===10072)){
    const reason=v.errors.find(e=>e.code===10072).message||'';
    console.log('GROUP_SCHEDULER_RUNNER',/quota|limit|maximum|exceed|allowed/i.test(reason)?'limit':'schedule unavailable');
    return null;
  }
  if(!response.ok||!v.success)throw Error('Cloudflare '+method+' '+path.split('?')[0]+' '+response.status+' '+(v.errors||[]).map(e=>e.code).join(','));
  return v.result;
}
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const found=await cf('/d1/database?name='+name+'&per_page=100');
let db=found.find(x=>x.name===name);
const current=await cf(root+'/settings','GET',undefined,true);
if(current && (!db||!current.bindings?.some(b=>b.name==='DB'&&b.type==='d1'&&b.id===db.uuid)))
  throw Error('Refusing to replace a different worker');
if(!db)db=await cf('/d1/database','POST',{name});
if(db.name!==name||!/^[-0-9a-f]{36}$/i.test(db.uuid))throw Error('Unexpected D1 identity');
const query=async (sql,params)=>{
  const rows=await cf('/d1/database/'+db.uuid+'/query','POST',{sql,params});
  if(!rows.length||rows.some(r=>!r.success))throw Error('Group ledger schema migration failed');
  return rows.at(-1).results;
};
const tables=await query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT LIKE 'sqlite_%'");
if(!current && tables.some(r=>!['binding','tickets','pair_requests','opening','reports','dispatch_grants'].includes(r.name)))throw Error('Unknown database, refusing migration');
await query(read('schema.sql'));
const verified=await query("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('binding','tickets','pair_requests','opening','reports','dispatch_grants')");
if(verified[0].n!==6) throw Error('D1 schema incomplete');
await upgradePairRequests(query);
console.log('GROUP_D1_OK');
const {subdomain}=await cf('/workers/subdomain');
if(!/^[a-z0-9-]+$/.test(subdomain))throw Error('No workers.dev subdomain');
const origin='https://'+name+'.'+subdomain+'.workers.dev';
async function publish(grant,enable=false){
  const form=new FormData();
  const bindings=[{name:'DB',type:'d1',id:db.uuid},{name:'REPORT_ORIGIN',type:'plain_text',text:origin}];
  if(enable&&!current?.bindings?.some(b=>b.name==='ENABLE_DAILY_REPORT'))
    bindings.push({name:'ENABLE_DAILY_REPORT',type:'plain_text',text:'true'});
  form.set('metadata',JSON.stringify({
    main_module:grant?'transfer.mjs':'worker.mjs',compatibility_date:'2026-01-01',
    keep_bindings:['plain_text','secret_text','json'],bindings
  }));
  const add=(path,source)=>form.set(path,new Blob([source],{type:'application/javascript+module'}),path);
  for(const path of ['worker.mjs','fills.mjs','delivery.mjs','dispatch.mjs','pairing.mjs','pairing-health.mjs','menu.mjs','holdings.mjs','portfolio.mjs'])add(path,read(path));
  if(grant){
    add('opening-import.mjs',read('opening-import.mjs'));
    add('transfer.mjs',`import worker from './worker.mjs';
      import {stageOpening} from './opening-import.mjs';
      export default {...worker, async fetch(request,env,ctx){
        if(new URL(request.url).pathname!=='/internal/opening')return worker.fetch(request,env,ctx);
        try{return await stageOpening(request,env,${JSON.stringify(grant)})}
        catch{return new Response(null,{status:422})}
      }};`);
  }
  await cf(root,'PUT',form);
}
let imported=false;
try{
  if(current)imported=await transfer(query,origin,publish);
}catch{
  // Under no circumstances print a failed D1 response, payload or identity.
  throw Error('Private opening transfer incomplete');
}finally{
  // Always redeploy the normal worker without an import handler.
  await publish(null,imported);
}
const deployed=await cf(root+'/settings');
const preserved=(current?.bindings||[]).filter(b=>['plain_text','secret_text','json'].includes(b.type));
if(!preserved.every(previous=>deployed.bindings.some(b=>b.name===previous.name&&b.type===previous.type)))
  throw Error('Worker runtime configuration incomplete');
console.log('GROUP_BINDINGS_OK');
if(imported)console.log('GROUP_OPENING_VERIFIED',deployed.bindings.some(b=>b.name==='ENABLE_DAILY_REPORT'&&b.text==='true')?'DAILY_ON':'DAILY_OFF');
await cf(root+'/subdomain','POST',{enabled:true,previews_enabled:false});
// Scheduled events are inert until both the opening and the dedicated
// push flag are enabled. Never update another worker's schedules.
if(await cf(root+'/schedules','PUT',[{cron:'0,10,20,30,40,50 7,8,9,10 * * MON-FRI'}]))console.log('GROUP_WORKER_CRON_OK');
console.log('GROUP_WEBHOOK',origin+'/webhook');
for(let i=0;i<14;i++){
  try{
    const probe=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(8000)});
    const health=probe.ok&&await probe.json();
    if(health.service===name&&health.version===9){
      const bad=await fetch(origin+'/webhook',{method:'POST',body:'{"events":[]}',redirect:'error',signal:AbortSignal.timeout(8000)});
      if(bad.status===401){
        // Catch any v6 requests created while the Worker was switching over.
        await upgradePairRequests(query);
        const setup=await trigger(query,origin,'probe');
        // Aggregate checks only. Never read out the request or any identities.
        const [state]=await query(`SELECT EXISTS(SELECT 1 FROM binding) AS linked,
          EXISTS(SELECT 1 FROM pair_requests WHERE expires>unixepoch()*1000) AS pending,
          EXISTS(SELECT 1 FROM pair_requests) AS seen`);
        console.log('GROUP_SETUP_CHECK',setup,state.linked?'PAIRED':state.pending?'PENDING':state.seen?'PREVIOUS':'NO_REQUEST');
        console.log('GROUP_DISPATCH_PROBE_OK');
        console.log('GROUP_DEPLOY_OK unsigned='+bad.status);
        process.exit(0);
      }
    }
  }catch{}
  await wait(5000);
}
throw Error('Check group deployment health');
