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
wr('deploy');
console.log('PERSONAL_DEPLOY_OK push='+cfg.vars.ENABLE_PUSH);

