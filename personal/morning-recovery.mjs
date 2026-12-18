import {daily} from './push.mjs';
import {taipeiClock} from './settlement.mjs';
import {isTradingDay} from './calendar.mjs';

const json=(x,status=200)=>Response.json(x,{status,headers:{'cache-control':'no-store'}});
async function quota(env){
 const query=async suffix=>{
  const r=await fetch('https://api.line.me/v2/bot/message/quota'+suffix,{
   headers:{Authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN}
  });
  return r.ok?await r.json():{};
 };
 try{
  const [limit,usage]=await Promise.all([query(''),query('/consumption')]);
  if(limit.type==='none')return {quota:'unlimited'};
  if(limit.type==='limited'&&Number.isSafeInteger(limit.value)&&Number.isSafeInteger(usage.totalUsage))
   return {quota:usage.totalUsage>=limit.value?'exhausted':'available',limit:limit.value,used:usage.totalUsage};
 }catch{}
 return {quota:'unknown'};
}

// A trusted deployment job issues a short-lived, single-use authorization.
// Never accept account IDs, recipients, content, or a trading day override.
export async function recoverMorning(req,env){
 if(req.method!=='POST')return json({error:'not found'},404);
 const token=req.headers.get('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
 if(!token)return json({error:'unauthorized'},401);
 const {session,beforeOpen}=await req.json().catch(()=>({}))||{};
 const now=Date.now(),clock=taipeiClock(new Date(now));
 if(session!==clock.session||!isTradingDay(session)||clock.minute<510)return json({error:'outside session'},409);
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
 const hash=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
 const claim=await env.DB.prepare('DELETE FROM morning_recovery WHERE session=? AND token_hash=? AND expires>?')
  .bind(session,hash,Math.floor(now/1000)).run();
 if(claim.meta.changes!==1)return json({error:'expired or already used'},403);
 const info=await quota(env);
 if(beforeOpen===true){
  if(taipeiClock().minute>=540)return json({status:'closed',...info});
  if(info.quota!=='available'&&info.quota!=='unlimited')return json({status:'waiting',...info});
 }
 const stats={retried:0,accepted:0,alreadyAccepted:0,rateLimited:0,monthlyLimit:0,invalidMessage:0,unauthorized:0,stale:0,missing:0,other:0};
 const result=await daily(env,'morning',now,stats);
 return json({...result,...stats,...info});
}
