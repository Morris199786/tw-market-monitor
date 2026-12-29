import {accessToken,enabled} from './pairing-health.mjs';
// Only the group ledger owns these reports. An expiring random URL is a bearer
// capability for LINE's media fetcher. Never log the URL, payload, or token.
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const validId = new RegExp('^' + uuid + '$');
const mediaPath = new RegExp('^/reports/(\\d{4}-\\d{2}-\\d{2})/(' + uuid + ')\\.png$');
const taipei = now => new Date(now + 8 * 3600000);
const dateOf = now => taipei(now).toISOString().slice(0,10);
const available = `r.expires > ? AND length(r.png) > 0
  AND EXISTS(SELECT 1 FROM opening o WHERE o.generation=r.generation AND o.enabled=1)`;
const ready = `${available}
  AND r.stamp=(SELECT COUNT(*) FROM tickets t WHERE t.generation=r.generation AND t.action IN ('buy','sell'))
  AND NOT EXISTS(SELECT 1 FROM tickets t WHERE t.generation=r.generation AND t.day=?
    AND t.action IS NULL AND t.expires>?)`;
function image(origin, r) {
  if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin) ||
      !validId.test(r?.key) || !/^\d{4}-\d\d-\d\d$/.test(r?.day)) return null;
  const url=origin+'/reports/'+r.day+'/'+r.key+'.png';
  return {type:'image',originalContentUrl:url,previewImageUrl:url};
}

export async function serveImage(env,request,now=Date.now()) {
  const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex, nofollow, noarchive',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
  const missing=()=>new Response(null,{status:404,headers});
  const url=new URL(request.url),m=mediaPath.exec(url.pathname);
  if(!m||url.search||!['GET','HEAD'].includes(request.method))return missing();
  const row=await env.DB.prepare(`SELECT r.png FROM reports r JOIN binding b ON b.generation=r.generation
    WHERE r.day=? AND r.key=? AND ${available}`).bind(m[1],m[2],now).first();
  if(!row?.png?.startsWith('iVBORw0KGgo')||row.png.length>1333336)return missing();
  let png;
  try{
    if(Uint8Array.fromBase64)png=Uint8Array.fromBase64(row.png);
    else{
      const binary=atob(row.png);
      png=new Uint8Array(binary.length);
      for(let i=0;i<binary.length;i++)png[i]=binary.charCodeAt(i);
    }
  }catch{return missing();}
  if(png.length>1000000)return missing();
  return new Response(request.method==='HEAD'?null:png,{headers:{...headers,'Content-Type':'image/png','Content-Length':String(png.length)}});
}

// The date is printed on the image itself and included in the media path.
export async function reportReply(env,g,now=Date.now()) {
  const today=dateOf(now);
  const row=await env.DB.prepare(`SELECT r.day,r.key FROM reports r JOIN binding b ON r.generation=b.generation
    WHERE b.group_id=? AND r.day<=? AND ${ready} ORDER BY r.day DESC LIMIT 1`)
    .bind(g,today,now,today,now).first();
  return image(env.REPORT_ORIGIN,row) || {type:'text',text:today+' 尚無可提供的已核對績效圖。'};
}

async function enough(token,group) {
  async function read(path){
    const response=await fetch('https://api.line.me/v2/bot/'+path,{
      headers:{Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(8000)
    });
    if(!response.ok) throw Error('LINE check failed');
    return response.json();
  }
  const [{count},quota,{totalUsage}]=await Promise.all([
    read('group/'+encodeURIComponent(group)+'/members/count'),
    read('message/quota'),read('message/quota/consumption')
  ]);
  return quota.type==='limited' && [count,quota.value,totalUsage].every(Number.isSafeInteger)
    && count>0 && totalUsage>=0 && quota.value-totalUsage>=count;
}

export async function daily(env,now=Date.now(),origin=env.REPORT_ORIGIN) {
  const token=accessToken(env),local=taipei(now),day=dateOf(now);
  if(env.ENABLE_DAILY_REPORT!=='true'||!enabled(env.ENABLE_REPLIES)||!env.AI_GROUP_CHANNEL_SECRET||!token)return 'disabled';
  if(local.getUTCDay()===0||local.getUTCDay()===6||local.getUTCHours()<15||local.getUTCHours()>=19)return 'outside-window';
  const unlocked='r.sent IS NULL AND (r.sending IS NULL OR r.sending<?)';
  const row=await env.DB.prepare(`SELECT r.day,r.key,r.retry_key,b.group_id FROM reports r
    JOIN binding b ON b.generation=r.generation WHERE r.day=? AND ${ready} AND ${unlocked}`)
    .bind(day,now+60000,day,now,now-120000).first();
  const msg=image(origin,row);
  if(!msg||!validId.test(row.retry_key))return 'not-ready';
  try{
    if(!await enough(token,row.group_id))return 'insufficient-quota';
  } catch {return 'quota-unavailable';}
  // Recheck membership, snapshot version and pending confirmations atomically
  // after network checks. Keep the same LINE retry key on every attempt.
  const claim=await env.DB.prepare(`UPDATE reports AS r SET sending=?
    WHERE r.day=? AND r.key=? AND r.retry_key=? AND ${ready} AND ${unlocked}
      AND EXISTS(SELECT 1 FROM binding b WHERE b.generation=r.generation AND b.group_id=?)
    RETURNING day`).bind(now,day,row.key,row.retry_key,now+60000,day,now,now-120000,row.group_id).first();
  if(!claim)return 'not-ready';
  try{
    const response=await fetch('https://api.line.me/v2/bot/message/push',{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Line-Retry-Key':row.retry_key},
      body:JSON.stringify({to:row.group_id,messages:[msg]})
    });
    if(!response.ok && !(response.status===409 && response.headers.get('x-line-accepted-request-id')))return 'not-accepted';
  }catch{return 'delivery-uncertain';}
  await env.DB.prepare('UPDATE reports SET sent=? WHERE key=? AND retry_key=? AND sent IS NULL')
    .bind(now,row.key,row.retry_key).run();
  return 'accepted';
}
