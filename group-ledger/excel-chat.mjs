// Called only after the Worker has verified LINE's signature. Private account
// links are independent of the group binding, operator and trading ledger.
import {accessToken} from './pairing-health.mjs';
import {excelCard} from './excel-card.mjs';

const start='開啟每日Excel',stop='停止每日Excel';
const text=value=>({type:'text',text:value});
const liff='https://liff.line.me/2013012923-nYuE7evg?view=book&excelLink=';
const canReply=e=>!e.deliveryContext?.isRedelivery&&typeof e.replyToken==='string'&&/^[\x21-\x7e]{1,256}$/.test(e.replyToken);

export function linkCard(linkToken){
  if(typeof linkToken!=='string'||!/^[\x21-\x7e]{1,512}$/.test(linkToken))throw Error('Invalid LINE link token');
  const uri=liff+encodeURIComponent(linkToken);
  if(uri.length>1000)throw Error('Invalid LINE link URL');
  return {type:'template',altText:'請在 10 分鐘內連結自己的投資帳本，開啟每日 Excel 通知。',template:{
    type:'buttons',text:'請用開通帳本的 LINE 帳號登入並確認訂閱。連結 10 分鐘內有效，請勿轉傳。',
    actions:[{type:'uri',label:'連結我的帳本',uri}]
  }};
}

async function issueLink(env,user){
  const token=accessToken(env);
  try{
    if(token){
      const r=await fetch('https://api.line.me/v2/bot/user/'+user+'/linkToken',{
        method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),
        headers:{Authorization:'Bearer '+token}
      });
      if(r.ok)return linkCard((await r.json()).linkToken);
      await r.body?.cancel();
    }
  }catch{ /* Never echo upstream errors or credentials into the conversation. */ }
  return text('暫時無法取得帳本連結，請稍後再輸入「'+start+'」。');
}

async function link(db,user,nonce,stamp,now){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(nonce));
  const digest=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  // The personal Worker supplies the alias only after authenticated consent.
  // Consume the grant atomically, even when a prior stop or mismatch blocks it.
  const [result]=await db.batch([
    db.prepare('INSERT INTO excel_recipients(alias,recipient,enabled,changed_at) '+
      'SELECT g.alias,?,1,? FROM excel_grants g JOIN excel_permit p ON p.singleton=1 AND p.alias=g.alias '+
      'WHERE g.digest=? AND g.expires>? '+
      'AND NOT EXISTS (SELECT 1 FROM excel_recipient_stops WHERE recipient=? AND changed_at>=?) '+
      'AND NOT EXISTS (SELECT 1 FROM excel_unfollows WHERE recipient=? AND changed_at>=?) '+
      'ON CONFLICT(alias) DO UPDATE SET enabled=1,changed_at=excluded.changed_at '+
      'WHERE recipient=excluded.recipient AND changed_at<excluded.changed_at')
      .bind(user,stamp,digest,now,user,stamp,user,stamp),
    db.prepare('DELETE FROM excel_grants WHERE digest=?').bind(digest)
  ]);
  return result.meta.changes===1;
}

// The recipient comes exclusively from the signed LINE event. Only the
// currently permitted alias can authorize a private reply. Turning off daily
// notifications keeps on-demand downloads; an unfollow requires a new link.
const authorized='SELECT 1 FROM excel_recipients r JOIN excel_permit p ON p.singleton=1 AND p.alias=r.alias '+
  'WHERE r.recipient=? AND r.changed_at<=? '+
  'AND NOT EXISTS (SELECT 1 FROM excel_unfollows f WHERE f.recipient=r.recipient AND f.changed_at>=r.changed_at)';

async function revoke(db,user,stamp,unfollow=false){
  // The marker also protects against a delayed, previously unseen accountLink.
  // Preserve the original link timestamp so a later stop cannot undo a block.
  const [marker,,allowed]=await db.batch([
    db.prepare('INSERT INTO excel_recipient_stops(recipient,changed_at) VALUES(?,?) '+
      'ON CONFLICT(recipient) DO UPDATE SET changed_at=excluded.changed_at WHERE changed_at<excluded.changed_at')
      .bind(user,stamp),
    db.prepare('UPDATE excel_recipients SET enabled=0 WHERE recipient=? AND enabled=1 AND changed_at<=?')
      .bind(user,stamp),
    unfollow?db.prepare('INSERT INTO excel_unfollows(recipient,changed_at) VALUES(?,?) '+
      'ON CONFLICT(recipient) DO UPDATE SET changed_at=excluded.changed_at WHERE changed_at<excluded.changed_at')
      .bind(user,stamp):db.prepare(authorized).bind(user,stamp)
  ]);
  return !unfollow&&marker.meta.changes===1&&allowed.results.length>0;
}

export async function privateExcel(env,e,now=Date.now()){
  const user=e?.source?.userId,stamp=e?.timestamp;
  if(e?.mode!=='active'||e.source?.type!=='user'||e.source.groupId||e.source.roomId||
     typeof user!=='string'||!/^U[0-9a-fA-F]{32}$/.test(user)||
     !Number.isSafeInteger(stamp)||stamp<=0||stamp>now+5000)return;
  // Unfollow has no reply token. Honor a delayed revocation without replying.
  if(e.type==='unfollow'){await revoke(env.DB,user,stamp,true);return}
  if(now-stamp>=60000)return;
  if(e.type==='accountLink'){
    const nonce=e.link?.nonce;
    if(e.link?.result!=='ok'||typeof nonce!=='string'||!/^[0-9a-f]{64}$/.test(nonce))return;
    const linked=await link(env.DB,user,nonce,stamp,now);
    if(canReply(e))return text(linked?
      '已連結帳本，台股交易日晚上 6 點會私訊 Excel，若缺價會延後。輸入「'+stop+'」可取消。':
      '這次連結未完成，請重新輸入「'+start+'」並用自己的帳號確認。');
    return;
  }
  if(e.type!=='message'||e.message?.type!=='text'||typeof e.message.text!=='string')return;
  const value=e.message.text.trim().replace(/[Ａ-Ｚａ-ｚ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0)).toLowerCase();
  const compact=value.replace(/\s/g,'');
  if(compact===stop.toLowerCase()){
    if(await revoke(env.DB,user,stamp)&&canReply(e))return text('已停止每日 Excel 通知。仍可輸入「Excel」下載帳本。');
    return;
  }
  if(!canReply(e))return;
  if(value==='excel'&&await env.DB.prepare(authorized).bind(user,stamp).first())
    return {...excelCard(),quickReply:{items:[start,stop].map(label=>({
    type:'action',action:{type:'message',label,text:label}
  }))}};
  if(compact===start.toLowerCase()){
    const mayStart=await env.DB.prepare('SELECT 1 FROM excel_permit p LEFT JOIN excel_recipients r ON r.alias=p.alias '+
      'WHERE p.singleton=1 AND (r.alias IS NULL OR r.recipient=?)').bind(user).first();
    if(mayStart)return issueLink(env,user);
  }
}
