// Fixed Cloudflare API origin; never include response bodies or credentials in failures.
const ns='line-pdf-company-memos-v1';
export async function response(resource, options={}) {
  const {CF_ACCOUNT,CF_TOKEN}=process.env;
  if (!/^[0-9a-f]{32}$/i.test(CF_ACCOUNT) || !CF_TOKEN) throw Error('Missing Cloudflare configuration');
  const url='https://api.cloudflare.com/client/v4/accounts/'+CF_ACCOUNT+resource;
  const r=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{...options.headers, Authorization:'Bearer '+CF_TOKEN}});
  if(!r.ok) {
    const data=await r.json().catch(()=>null);
    const codes=data?.errors?.map(e=>Number(e.code)).join(',');
    throw Error('Cloudflare HTTP '+r.status+' codes '+(codes||'unknown'));
  }
  return r;
}
export async function api(path,body) {
  const r=await response(path,body instanceof FormData ? {method:'POST',body} :
    body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
  const data=await r.json();
  if(!data.success) throw Error('Cloudflare request failed');
  return data;
}
export async function namespace(create=false) {
  const path='/storage/kv/namespaces';
  for (let page=1;page<=100;page++) {
    const {result}=await api(path+'?per_page=100&page='+page);
    let binding=result.find(x=>x.title===ns);
    if(!binding && result.length===100) continue;
    if(!binding && create) binding=(await api(path,{title:ns})).result;
    if(binding?.title!==ns || !/^[a-f0-9]{32}$/.test(binding.id)) throw Error('No dedicated memo namespace');
    return binding.id;
  }
  throw Error('Incomplete namespace list');
}
