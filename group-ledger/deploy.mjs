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
const query=async sql=>{
  const rows=await cf('/d1/database/'+db.uuid+'/query','POST',{sql});
  if(!rows.length||rows.some(r=>!r.success))throw Error('Group ledger schema migration failed');
  return rows.at(-1).results;
};
const tables=await query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT LIKE 'sqlite_%'");
if(!current && tables.some(r=>!['binding','tickets','pair_requests'].includes(r.name)))throw Error('Unknown database, refusing migration');
await query(read('schema.sql'));
const verified=await query("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('binding','tickets','pair_requests')");
if(verified[0].n!==3) throw Error('D1 schema incomplete');
console.log('GROUP_D1_OK');
const form=new FormData();
form.set('metadata',JSON.stringify({
  main_module:'worker.mjs',compatibility_date:'2026-01-01',
  keep_bindings:['plain_text','secret_text'],
  bindings:[{name:'DB',type:'d1',id:db.uuid}]
}));
for(const path of ['worker.mjs','fills.mjs'])form.set(path,new Blob([read(path)],{type:'application/javascript+module'}),path);
await cf(root,'PUT',form);
await cf(root+'/subdomain','POST',{enabled:true,previews_enabled:false});
const {subdomain}=await cf('/workers/subdomain');
if(!/^[a-z0-9-]+$/.test(subdomain))throw Error('No workers.dev subdomain');
const origin='https://'+name+'.'+subdomain+'.workers.dev';
console.log('GROUP_WEBHOOK',origin+'/webhook');
for(let i=0;i<14;i++){
  try{
    const probe=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(8000)});
    if(probe.ok&&(await probe.json()).service===name){
      const bad=await fetch(origin+'/webhook',{method:'POST',body:'{"events":[]}',redirect:'error',signal:AbortSignal.timeout(8000)});
      if(bad.status===401||bad.status===503){
        console.log('GROUP_DEPLOY_OK unsigned='+bad.status);
        process.exit(0);
      }
    }
  }catch{}
  await wait(5000);
}
throw Error('Check group deployment health');
