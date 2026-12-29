// No access token, destination, pairing code or webhook URL leaves this check.
// Only a one-time internal deployment probe can request the result.
export const enabled=value=>value===true||(typeof value==='string'&&value.trim().toLowerCase()==='true');
export const accessToken=env=>typeof env.AI_GROUP_CHANNEL_ACCESS_TOKEN==='string'
  ? env.AI_GROUP_CHANNEL_ACCESS_TOKEN.trim() : '';
export const healthCodes=['READY','TOKEN_MISSING','TOKEN_REJECTED','HOOK_DISABLED','HOOK_MISMATCH',
  'LINE_UNAVAILABLE','REPLIES_OFF','PAIRING_OFF'];
export async function checkLine(env){
  if(!enabled(env.ENABLE_REPLIES))return 'REPLIES_OFF';
  if(!enabled(env.ENABLE_PAIRING))return 'PAIRING_OFF';
  const token=accessToken(env);
  if(!token)return 'TOKEN_MISSING';
  try{
    const r=await fetch('https://api.line.me/v2/bot/channel/webhook/endpoint',{
      headers:{Authorization:'Bearer '+token},method:'GET',redirect:'error',signal:AbortSignal.timeout(6000)
    });
    if(r.status===401||r.status===403)return 'TOKEN_REJECTED';
    if(!r.ok)return 'LINE_UNAVAILABLE';
    const hook=await r.json();
    if(hook.active!==true)return 'HOOK_DISABLED';
    if(!env.REPORT_ORIGIN||hook.endpoint!==env.REPORT_ORIGIN+'/webhook')return 'HOOK_MISMATCH';
    return 'READY';
  }catch{return 'LINE_UNAVAILABLE'}
}
