// Keep the original PDF module byte-for-byte. Upload a version first; activate
// only after checking all inherited bindings and the unchanged production ID.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {api,response,namespace} from './cloud.mjs';
import {snapshot} from './read.mjs';

const worker='/workers/scripts/line-pdf-upload';
const originalVersion='3d351e2d-c72f-43ce-9a91-197a344296b7';
const originalDigest='fd8a4fd364402a9947cd1ea258cae07fa2e6470b7546e48f85248282ac101391';
const files=['entry.mjs','receive.mjs','classify.mjs'];
const digest=s=>createHash('sha256').update(s).digest('hex');
const required=['GAS_URL','UPLOAD_SECRET','LINE_CHANNEL_SECRET','LINE_CHANNEL_ACCESS_TOKEN',
                'DAILY_REPORT_GROUP_ID','DAILY_REPORT_PUSH_SECRET','REPORT_GROUP_IDS','REPORT_PUSH_SECRET'];
const settings=async()=> (await api(worker+'/settings')).result;
const active=async()=>{
  const [{versions}]=(await api(worker+'/deployments')).result.deployments;
  if(versions.length!==1 || versions[0].percentage!==100) throw Error('Split deployment; stopping');
  return versions[0].version_id;
};
async function modules(){
  const data=await (await response(worker)).formData();
  const out=new Map();
  for(const [key,file] of data) if(key!=='metadata')out.set(key,typeof file==='string'?file:await file.text());
  if(!out.has('worker.js')||digest(out.get('worker.js'))!==originalDigest)
    throw Error('PDF worker has changed; review required');
  return out;
}
function checkBindings(list, kv){
  for(const name of required)if(!list.some(b=>b.name===name))throw Error('Missing existing binding');
  if(kv && !list.some(b=>b.name==='COMPANY_MEMOS' && b.type==='kv_namespace' && b.namespace_id===kv))
    throw Error('Missing memo storage binding');
}
const deploy=id=>api(worker+'/deployments',{strategy:'percentage',versions:[{version_id:id,percentage:100}]});
const before=await active();
const current=await modules();
const info=await settings();
checkBindings(info.bindings);
const local=new Map();
for(const file of files)local.set(file,await readFile(new URL(file,import.meta.url),'utf8'));
const same=src=>Array.from(local).every(([k,v])=>src.get(k)===v);
if(before!==originalVersion && !same(current))throw Error('Different release active; refusing overwrite');
// The script and settings endpoints may return the most recently uploaded
// version even while the deployments endpoint still routes to the original.
console.log('MEMO_PREFLIGHT',current.size,info.bindings.length,same(current),before);
if(current.size!==1 && !(current.size===1+files.length && same(current)))
  throw Error('Unexpected PDF Worker modules');
if(info.bindings.length!==required.length &&
   !(info.bindings.length===required.length+1 && info.bindings.some(b=>b.name==='COMPANY_MEMOS')))
  throw Error('Unexpected PDF Worker configuration');
const kv=await namespace(true);
if(info.bindings.length>required.length)checkBindings(info.bindings,kv);
const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
await snapshot(today);
// Check the same private batch-read operation even before any memo arrives.
const readProbe=await api('/storage/kv/namespaces/'+kv+'/bulk/get',{keys:['probe:empty'],type:'text'});
if(!readProbe.result?.values)throw Error('KV batch read unavailable');
console.log('MEMO_PRIVATE_STORAGE_OK');
if(before!==originalVersion){
  checkBindings(info.bindings,kv);
  console.log('MEMO_ALREADY_ACTIVE',before);
  process.exit(0);
}
const metadata={
  main_module:'entry.mjs',compatibility_date:info.compatibility_date,
  compatibility_flags:info.compatibility_flags||[],
  bindings:[...info.bindings.map(b=>({type:'inherit',name:b.name})),
    {type:'kv_namespace',name:'COMPANY_MEMOS',namespace_id:kv}]
};
const form=new FormData();
form.set('metadata',JSON.stringify(metadata));
for(const [name,code] of [...current,...local])
  form.set(name,new Blob([code],{type:'application/javascript+module'}),name);
const activate=process.env.ACTIVATE_MEMOS==='yes';
const candidate=activate
  ? (await readFile(new URL('./approved-version.txt',import.meta.url),'utf8')).trim()
  : (await api(worker+'/versions',form)).result.id;
if(!/^[a-f0-9-]{36}$/.test(candidate))throw Error('No candidate version');
const version=(await api(worker+'/versions/'+candidate)).result;
checkBindings(version.resources.bindings,kv);
for(const item of info.bindings){
  const next=version.resources.bindings.find(b=>b.name===item.name);
  if(next.type!==item.type || (item.type==='plain_text'&&item.text!==next.text))
    throw Error('Existing binding mismatch');
}
console.log('MEMO_STAGED',candidate);
if (!activate) process.exit(0);
if(await active()!==before) throw Error('Concurrent deployment; no changes');
await deploy(candidate);
try{
  let ok=false;
  for(let i=0;i<6;i++){
    await new Promise(resolve=>setTimeout(resolve,2500));
    if(await active()===candidate && same(await modules())){ok=true;break;}
  }
  if(!ok)throw Error('Activation not confirmed');
  const live=await settings();
  checkBindings(live.bindings,kv);
  for(const field of ['compatibility_date','compatibility_flags','observability','tail_consumers','placement']){
    if(JSON.stringify(live[field])!==JSON.stringify(info[field]))throw Error('Worker settings changed: '+field);
  }
  console.log('MEMO_ACTIVE_VERIFIED',candidate);
}catch(err){
  if(await active()===candidate){await deploy(before);console.log('MEMO_ROLLED_BACK',before);}
  throw err;
}
