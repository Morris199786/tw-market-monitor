import {createHash} from 'node:crypto';
const {CF_ACCOUNT,CF_TOKEN}=process.env;
if (!/^[0-9a-f]{32}$/i.test(CF_ACCOUNT) || !CF_TOKEN) throw Error('Missing Cloudflare deployment configuration');
const root='https://api.cloudflare.com/client/v4/accounts/'+CF_ACCOUNT;
const worker='/workers/scripts/line-pdf-upload';
const get=path=>fetch(root+path,{headers:{Authorization:'Bearer '+CF_TOKEN},redirect:'error'});
const settings=await get(worker+'/settings');
const content=await get(worker);
const deployed=await get(worker+'/deployments');
const storage=await get('/d1/database?name=line-text-memos&per_page=1');
console.log('MEMO_ACCESS',settings.status,content.status,deployed.status,storage.status);
if(!settings.ok || !content.ok) throw Error('PDF Worker source/settings unavailable');
const info=(await settings.json()).result;
const bindings=(info.bindings||[]).map(b=>[b.name,b.type]);
console.log('MEMO_BINDINGS',JSON.stringify(bindings));
console.log('MEMO_CONFIG',Object.keys(info).join(','),info.compatibility_date,info.compatibility_flags);
if(deployed.ok){
 const versions=(await deployed.json()).result.deployments[0].versions;
 console.log('MEMO_VERSIONS',versions.length,versions[0].percentage,versions[0].version_id);
}
let code='';
if(content.headers.get('content-type')?.includes('multipart/form-data')){
 const data=await content.formData();
 for(const [key,val] of data) {
   const s=typeof val==='string'?val:await val.text();
   console.log('MEMO_MODULE',key,s.length,createHash('sha256').update(s).digest('hex'));
   if(key!=='metadata') code+=s;
 }
}else{
 code=await content.text();
 console.log('MEMO_SCRIPT',code.length,createHash('sha256').update(code).digest('hex'));
}
console.log('MEMO_CAPS',JSON.stringify({
  defaultObject:/export\s+default\s*\{/.test(code),namedDefault:/as default/.test(code),
  workerListener:/addEventListener\(\s*['"]fetch/.test(code),
  webhook:/\/webhook/.test(code),signature:/x-line-signature/i.test(code),
  reportPush:/\/report\/push/.test(code),pdf:/application\/pdf/i.test(code),
  drive:/googleapis\.com\/.*drive/.test(code),text:/\.type\s*={2,3}\s*["']text/.test(code),
  user:/\.userId/.test(code),group:/\.groupId/.test(code),
  envKeys:[...new Set(Array.from(code.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g),m=>m[1]))]
}));
