// One private notification per permitted book and session. The card only
// identifies a date. Actual figures still require the owner's LIFF login.
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {taipeiClock} from './settlement.mjs';

const lease=120_000;
const isUser=id=>typeof id==='string'&&/^U[0-9a-fA-F]{32}$/.test(id);
const inWindow=({minute})=>minute>=18*60&&minute<=23*60+45;
// The permit is pinned by deployment. Neither a matching account name nor
// a subscription or group membership can authorize a personal download.
const permitJoin=`JOIN investment_excel_permit p ON p.singleton=1 AND p.book=b.id
  AND p.owner=b.owner AND p.recipient=s.recipient`;
function validNow(day){
 const clock=taipeiClock();
 return clock.session===day&&inWindow(clock);
}

function ready(row,day){
 if(!isUser(row.owner)||!/^[0-9a-f]{64}$/.test(row.recipient)||nextTradingDay(row.prev)!==day)return false;
 const {groups}=JSON.parse(row.state);
 if(!Array.isArray(groups)||!groups.length||JSON.parse(row.summary).waitingEsb)return false;
 let quotes;
 return groups.every(g=>Array.isArray(g.positions)&&g.positions.every(p=>{
  if(p.review||p.estimated||p.markDate!==day||!Number.isFinite(p.mark)||p.mark<=0)return false;
  if(p.market!=='esb'||p.checkedThrough===day)return true;
  // A market snapshot may exist without a single trade for this ticker.
  quotes??=JSON.parse(row.esb||'{}');
  const q=quotes?.[p.ticker];
  return q?.market==='esb'&&q.session===day&&q.close===p.mark;
 }));
}

// Claim only while the same verified owner, alias, consent and book revision
// are current. A new alias can replace an expired pairing only when the RPC
// confirmed it never tried to send. An expired lease may hide an accepted
// request, so retain its original key, alias and uncertainty on every retry.
async function claim(db,row,day,now){
 return db.prepare(`INSERT INTO investment_excel_deliveries
  (book,day,owner,recipient,retry_key,status,attempted_at)
  SELECT b.id,b.closed,b.owner,s.recipient,?,'claimed',?
  FROM investment_books b JOIN investment_excel_subscriptions s ON s.book=b.id AND s.owner=b.owner
  ${permitJoin}
  WHERE b.id=? AND b.owner=? AND b.active=1 AND b.revision=? AND b.latest=b.closed AND b.closed=?
    AND s.enabled=1 AND s.recipient=? AND s.changed_at=?
  ON CONFLICT(book,day) DO UPDATE SET
   status=CASE WHEN status IN ('claimed','uncertain') THEN 'uncertain' ELSE 'claimed' END,
   retry_key=CASE WHEN recipient=excluded.recipient THEN retry_key ELSE excluded.retry_key END,
   recipient=excluded.recipient,attempted_at=excluded.attempted_at
  WHERE owner=excluded.owner AND attempted_at<?
   AND (status IN ('inactive','quota_deferred') OR
        (recipient=excluded.recipient AND status IN ('claimed','uncertain')))
  RETURNING retry_key,status`)
  .bind(crypto.randomUUID(),now,row.id,row.owner,row.revision,day,row.recipient,row.changed_at,now-lease).first();
}

async function deliver(env,alias,day,lock){
 try{
  const result=await env.BOOK_LINE.sendExcel(alias,day,lock.retry_key);
  if(result==='sent'||result==='failed')return result;
  if(lock.status!=='uncertain'&&(result==='inactive'||result==='quota_deferred'))return result;
 }catch{ /* The remote Worker may have already sent the card. */ }
 return 'uncertain';
}

export async function dispatchBookExcel(env,scheduledTime=Date.now()){
 const db=env.DB;
 if(env.ENABLE_BOOK_EXCEL!=='true'||env.ENABLE_PUSH!=='true'||!db||
    typeof env.BOOK_LINE?.sendExcel!=='function')return {status:'disabled'};
 const clock=taipeiClock(new Date(scheduledTime)),day=clock.session;
 if(!isTradingDay(day)||!inWindow(clock)||!validNow(day))return {status:'outside_window'};
 const {results}=await db.prepare(`SELECT b.id,b.owner,b.revision,s.recipient,s.changed_at,d.state,d.summary,
   json_extract(c.payload,'$.previousSession') prev,e.quotes esb
  FROM investment_books b JOIN investment_excel_subscriptions s ON s.book=b.id AND s.owner=b.owner
  ${permitJoin}
  JOIN investment_days d ON d.book=b.id AND d.day=b.closed
  JOIN close_evidence c ON c.session=d.day AND json_extract(c.payload,'$.session')=d.day
  LEFT JOIN investment_esb_closes e ON e.session=d.day
  LEFT JOIN investment_excel_deliveries a ON a.book=b.id AND a.day=d.day
  WHERE b.active=1 AND s.enabled=1 AND b.latest=b.closed AND b.closed=?
   AND (a.book IS NULL OR (a.owner=b.owner AND a.attempted_at<? AND
     (a.status IN ('inactive','quota_deferred') OR
      (a.recipient=s.recipient AND a.status IN ('claimed','uncertain')))))
  ORDER BY b.id`).bind(day,Date.now()-lease).all();
 const counts={sent:0,skipped:0,errors:0};
 for(const row of results){
  try{
   if(!validNow(day)||!ready(row,day)){counts.skipped++;continue}
   const now=Date.now(),lock=await claim(db,row,day,now);
   if(!lock){counts.skipped++;continue}
   const status=await deliver(env,row.recipient,day,lock);
   await db.prepare(`UPDATE investment_excel_deliveries SET status=?
    WHERE book=? AND day=? AND retry_key=? AND status<>'sent' AND (attempted_at=? OR ?='sent')`)
    .bind(status,row.id,day,lock.retry_key,now,status).run();
   if(status==='sent')counts.sent++;
   else if(status==='inactive'||status==='quota_deferred')counts.skipped++;
   else counts.errors++;
  }catch{counts.errors++}
 }
 return {status:results.length?'complete':'idle',...counts};
}

// A login and a signed LINE accountLink event are both required. The
// personal DB keeps the random alias, never the bot's LINE user ID. Refreshing
// the ten-minute grant cannot invalidate a previous successful subscription.
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const random=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
export async function prepareBookLink(req,env,owner){
 const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
 if(req.method!=='POST'||new URL(req.url).search||!isUser(owner))fail(404,'找不到此功能。');
 if(Number(req.headers.get('content-length'))>128||!/^\s*\{\s*\}\s*$/.test(await req.text()))
  fail(400,'請從 AI 印鈔機重新申請連結。');
 const unavailable=()=>fail(503,'目前無法連結 AI 印鈔機，請稍後重試。');
 if(env.ENABLE_BOOK_EXCEL!=='true'||typeof env.BOOK_LINE?.prepareExcel!=='function')unavailable();
 const row=await env.DB.prepare(`INSERT INTO investment_excel_subscriptions(book,owner,recipient,enabled,changed_at)
  SELECT b.id,b.owner,p.recipient,1,? FROM investment_books b
  JOIN investment_excel_permit p ON p.singleton=1 AND p.book=b.id AND p.owner=b.owner
  WHERE b.active=1 AND b.owner=? AND length(p.recipient)=64 AND p.recipient NOT GLOB '*[^0-9a-f]*'
  ON CONFLICT(book) DO UPDATE SET enabled=1,changed_at=excluded.changed_at
  WHERE owner=excluded.owner AND recipient=excluded.recipient
  RETURNING recipient`).bind(Date.now(),owner).first();
 if(!row)fail(403,'請使用開通帳本的 LINE 帳號。');
 const nonce=random(),digest=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(nonce))));
 let ready;
 try{ready=await env.BOOK_LINE.prepareExcel(row.recipient,digest)}catch{unavailable()}
 if(ready!==true)unavailable();
 return {nonce};
}
