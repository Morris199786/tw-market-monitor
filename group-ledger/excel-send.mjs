import {accessToken,enabled} from './pairing-health.mjs';
import {excelCard} from './excel-card.mjs';
import {linkCard} from './excel-chat.mjs';

const api='https://api.line.me/v2/bot/';
const taipei=now=>new Date(now+28800000);
const user=/^U[0-9a-f]{32}$/i;
const validKey=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Reserve one group push per weekday through month end. Keeping holidays
// in the estimate also covers delays in LINE's approximate usage counter.
function weekdays(now){
 const d=taipei(now),month=d.getUTCMonth();
 let n=0;
 while(d.getUTCMonth()===month){
  if(![0,6].includes(d.getUTCDay()))n++;
  d.setUTCDate(d.getUTCDate()+1);
 }
 return n;
}
async function budget(env,token,now){
 const day=taipei(now).toISOString().slice(0,10);
 const binding=await env.DB.prepare('SELECT b.group_id,r.sent FROM binding b LEFT JOIN reports r ON r.generation=b.generation AND r.day=? WHERE b.singleton=1').bind(day).first();
 if(!binding?.group_id)return {error:'NO_GROUP'};
 async function get(path,label){
  try{
   const r=await fetch(api+path,{headers:{Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(6000)});
   if(!r.ok){await r.body?.cancel().catch(()=>{});return {error:label+'_'+r.status}}
   return {data:await r.json()};
  }catch{return {error:label+'_NETWORK'}}
 }
 const results=await Promise.all([get('group/'+encodeURIComponent(binding.group_id)+'/members/count','MEMBERS'),
  get('message/quota','QUOTA'),get('message/quota/consumption','USAGE')]);
 const failed=results.find(r=>r.error);
 if(failed)return failed;
 const [group,quota,usage]=results.map(r=>r.data);
 if(!Number.isSafeInteger(group?.count)||group.count<=0)return {error:'MEMBERS_INVALID'};
 if(quota?.type!=='limited'||!Number.isSafeInteger(quota.value)||quota.value<0)return {error:'QUOTA_INVALID'};
 if(!Number.isSafeInteger(usage?.totalUsage)||usage.totalUsage<0)return {error:'USAGE_INVALID'};
 const days=weekdays(now);
 const reserved=group.count*(days-(binding.sent&&binding.sent<=now-600000?1:0));
 return {left:Math.max(0,quota.value-usage.totalUsage-reserved),days};
}

// Only called from the existing single-use deployment probe. Never specify a
// recipient, post to push/reply, or expose raw LINE responses or identifiers.
export async function excelCheck(env,now=Date.now()){
 const token=accessToken(env);
 if(!token||!enabled(env.ENABLE_REPLIES))return 'DISABLED';
 for(const [type,messages] of [['push',[excelCard('2026-12-30')]],['reply',[excelCard(),linkCard('test')]]]){
  try{
   const r=await fetch(api+'message/validate/'+type,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({messages}),redirect:'manual',signal:AbortSignal.timeout(5000)});
   await r.body?.cancel().catch(()=>{});
   if(!r.ok)return type.toUpperCase()+'_'+r.status;
  }catch{return type.toUpperCase()+'_NETWORK'}
 }
 try{
  const funds=await budget(env,token,now);
  if(funds.error)return funds.error;
  return funds.left>=Math.max(1,funds.days)?'READY':'RESERVED';
 }catch{return 'BINDING_FAILED'}
}

export async function prepareExcel(env,alias,digest,now=Date.now()){
 if(!accessToken(env)||!enabled(env.ENABLE_REPLIES)||!env.AI_GROUP_CHANNEL_SECRET?.trim()||
    ![alias,digest].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||alias===digest)return false;
 const db=env.DB;
 const [,grant]=await db.batch([
  db.prepare('DELETE FROM excel_grants WHERE expires<=? OR alias=?').bind(now,alias),
  db.prepare('INSERT INTO excel_grants(digest,alias,expires) SELECT ?,alias,? FROM excel_permit WHERE singleton=1 AND alias=?')
   .bind(digest,now+600000,alias)
 ]);
 return grant.meta.changes===1;
}

export async function sendExcel(env,alias,day,key,now=Date.now()){
 const date=taipei(now),hour=date.getUTCHours(),minute=hour*60+date.getUTCMinutes();
 if(typeof alias!=='string'||!/^[a-f0-9]{64}$/.test(alias)||typeof key!=='string'||!validKey.test(key)||
   day!==date.toISOString().slice(0,10)||minute<1080||minute>1425||[6,0].includes(date.getUTCDay()))return 'failed';
 const token=accessToken(env);
 if(!token||!enabled(env.ENABLE_REPLIES)||!env.AI_GROUP_CHANNEL_SECRET?.trim())return 'inactive';
 // Start the next session for subscriptions completed after today's six
 // o'clock cutoff. Retry only for users already linked at the cutoff.
 const cutoff=Date.parse(day+'T18:00:00+08:00');
 const allowed=' FROM excel_recipients r JOIN excel_permit p ON p.singleton=1 AND p.alias=r.alias '+
  'WHERE r.alias=? AND r.enabled=1 AND r.changed_at<=? AND NOT EXISTS ('+
  'SELECT 1 FROM excel_unfollows u WHERE u.recipient=r.recipient AND u.changed_at>=r.changed_at) ';
 const link=await env.DB.prepare('SELECT r.recipient,r.changed_at'+allowed).bind(alias,cutoff).first();
 if(!user.test(link?.recipient)||!link.recipient.startsWith('U'))return 'inactive';
 let funds;
 try{funds=await budget(env,token,now)}catch{}
 if(!funds?.left)return 'quota_deferred';
 // Serialize the last available slot and check for revocation after network
 // requests. Multiple links cannot spend two pushes on the same person/day.
 const claim=await env.DB.prepare('INSERT INTO excel_dispatches(recipient,day,retry_key,attempted_at) '+
  'SELECT r.recipient,?,?,?'+allowed+'AND r.recipient=? AND r.changed_at=? '+
  'AND (SELECT count(*) FROM excel_dispatches WHERE attempted_at>=? AND retry_key<>?)<? '+
  'ON CONFLICT(recipient,day) DO UPDATE SET attempted_at=excluded.attempted_at '+
  'WHERE retry_key=excluded.retry_key RETURNING recipient')
  .bind(day,key,now,alias,cutoff,link.recipient,link.changed_at,now-600000,key,funds.left).first();
 if(!claim)return 'quota_deferred';
 try{
  const r=await fetch(api+'message/push',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10000),
   headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Line-Retry-Key':key},
   body:JSON.stringify({to:claim.recipient,messages:[excelCard(day)]})});
  const accepted=r.ok||r.status===409&&r.headers.get('x-line-accepted-request-id');
  await r.body?.cancel().catch(()=>{});
  if(accepted)return 'sent';
  return r.status>=400&&r.status<500&&![408,429].includes(r.status)?'failed':'uncertain';
 }catch{return 'uncertain'}
}
