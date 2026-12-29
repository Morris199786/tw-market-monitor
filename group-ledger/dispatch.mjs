import {checkLine,healthCodes} from './pairing-health.mjs';
import {daily} from './delivery.mjs';

// A runner can grant one invocation using the existing private D1 connection.
// Nothing in the request specifies a recipient, a report, or a delivery time.
export async function dispatch(request,env,now=Date.now()){
  const denied=()=>new Response(null,{status:404});
  const match=/^Bearer ([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/
    .exec(request.headers.get('Authorization')||'');
  if(request.method!=='POST'||!match||new URL(request.url).search)return denied();
  const grant=await env.DB.prepare('DELETE FROM dispatch_grants WHERE id=? AND expires>? RETURNING intent')
    .bind(match[1],now).first();
  if(!grant)return denied();
  const headers={'Cache-Control':'no-store'};
  if(grant.intent==='probe')headers['X-Line-Setup']=await checkLine(env,true);
  if(grant.intent==='daily')await daily(env,now);
  return new Response(null,{status:204,headers});
}

export async function trigger(query,origin,intent,now=Date.now()){
  if(!/^https:\/\/ai-group-ledger\.[a-z0-9-]+\.workers\.dev$/.test(origin)||!['probe','daily'].includes(intent))
    throw Error('Invalid dispatch target');
  const id=crypto.randomUUID();
  await query('DELETE FROM dispatch_grants WHERE expires<=?',[now]);
  await query('INSERT INTO dispatch_grants(id,expires,intent) VALUES(?,?,?)',[id,now+90000,intent]);
  const response=await fetch(origin+'/internal/dispatch',{method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+id},signal:AbortSignal.timeout(35000)});
  if(response.status!==204)throw Error('Dispatch unavailable');
  if(intent==='probe'){
    const code=response.headers.get('X-Line-Setup');
    return healthCodes.includes(code)?code:'UNKNOWN';
  }
}
