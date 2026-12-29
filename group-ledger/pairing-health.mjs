import {menuReply} from './menu.mjs';
import {holdingsCard} from './holdings.mjs';
import {approvalReadiness,pairingText} from './pairing.mjs';
// Use only fixed LINE API URLs. The internal probe returns an allowlisted
// status code, never credentials, LINE response text, endpoints or identities.
export const enabled=value=>value===true||(typeof value==='string'&&value.trim().toLowerCase()==='true');
export function accessToken(env){
  const value=env.AI_GROUP_CHANNEL_ACCESS_TOKEN;
  if(typeof value!=='string')return '';
  // Pasting from a wrapped web page may include whitespace or the scheme.
  return value.trim().replace(/^Bearer\s+/i,'').replace(/[\s\u200B\uFEFF]/gu,'');
}
export const healthCodes=['READY','MENU_OK_PAIRING_OFF','READY_FIRST','READY_MATCH','TOKEN_MISSING','TOKEN_REJECTED','HOOK_DISABLED','HOOK_MISMATCH',
  'LINE_UNAVAILABLE','REPLIES_OFF','PAIRING_OFF','BAD_TOKEN_FORMAT','INFO_FAILED','INFO_NETWORK',
  'INFO_INVALID','HOOK_INVALID','HOOK_NETWORK','REPLY_INVALID','REPLY_NETWORK','VALIDATED'];
for(const stage of ['INFO','HOOK','REPLY'])for(const code of [400,401,403,404,405,408,409,413,422,429,500,502,503,504,520,522,524,530])
  healthCodes.push(stage+'_'+code);

export async function checkLine(env,full=false){
  if(!enabled(env.ENABLE_REPLIES))return 'REPLIES_OFF';
  const pairing=enabled(env.ENABLE_PAIRING);
  if(!pairing&&!full)return 'PAIRING_OFF';
  const token=accessToken(env);
  if(!token)return 'TOKEN_MISSING';
  if(!/^[A-Za-z0-9._~+\/-]+=*$/.test(token))return 'BAD_TOKEN_FORMAT';
  const get=path=>fetch('https://api.line.me/v2/bot/'+path,{
    headers:{Authorization:'Bearer '+token},method:'GET',redirect:'manual',signal:AbortSignal.timeout(6000)
  });
  const status=(stage,r)=>{
    const result=stage+'_'+r.status;
    return healthCodes.includes(result)?result:'LINE_UNAVAILABLE';
  };
  if(full){
    // Validate the reply structure only. No recipient or reply token is passed.
    try{
      const r=await get('info');
      if(!r.ok)return status('INFO',r);
      const info=await r.json().catch(()=>null);
      if(!info?.userId)return 'INFO_INVALID';
    }catch{return 'INFO_NETWORK'}
    try{
      // Exercise both the stand-alone bubble and paginated table using only synthetic data.
      const sample=count=>holdingsCard({cash:5000,heldCost:count*1000,
        positions:Array.from({length:count},(_,i)=>({ticker:String(1000+i),name:'範例',shares:100,average:10}))
      },'2026-01-01');
      const r=await fetch('https://api.line.me/v2/bot/message/validate/reply',{
        method:'POST',redirect:'manual',signal:AbortSignal.timeout(6000),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({messages:[menuReply(),{type:'text',text:pairingText('XXXXXXXX')},sample(10),sample(11)]})
      });
      if(!r.ok)return status('REPLY',r);
    }catch{return 'REPLY_NETWORK'}
  }
  try{
    const r=await get('channel/webhook/endpoint');
    if(!r.ok&&full)return status('HOOK',r);
    if(r.status===401||r.status===403)return 'TOKEN_REJECTED';
    if(!r.ok)return 'LINE_UNAVAILABLE';
    const hook=await r.json().catch(()=>null);
    if(!hook)return full?'HOOK_INVALID':'LINE_UNAVAILABLE';
    if(hook.active!==true)return 'HOOK_DISABLED';
    if(!env.REPORT_ORIGIN||hook.endpoint!==env.REPORT_ORIGIN+'/webhook')return 'HOOK_MISMATCH';
    if(!pairing)return 'MENU_OK_PAIRING_OFF';
    return full?approvalReadiness(env):'READY';
  }catch{return full?'HOOK_NETWORK':'LINE_UNAVAILABLE'}
}
