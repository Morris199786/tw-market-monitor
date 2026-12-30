import {menuCommand,menuReply} from './menu.mjs';
import {privateExcel} from './excel-chat.mjs';
import {holdingsReply} from './holdings.mjs';
import {approvalCode,pairingMs,pairingText} from './pairing.mjs';
import {accessToken,enabled} from './pairing-health.mjs';
import {dispatch} from './dispatch.mjs';
import {daily, reportReply, serveImage} from './delivery.mjs';
import { parseFills } from './fills.mjs';

const dayAt = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,10);
const show = n => n.toLocaleString('en-US',{maximumFractionDigits:4});
const say = text => ({type:'text',text});
const direction = {buy:'買入',sell:'賣出',cancel:'取消'};
const utf8 = new TextEncoder();

// The approved snapshot includes its entire closing day. Check the boundary
// in each write as approval can occur between drafting and tapping a button.
const coveredByOpening=`EXISTS(SELECT 1 FROM opening WHERE generation=? AND enabled=1
  AND json_extract(payload,'$.date')>=?)`;
const coveredNotice=()=>say('期初帳務已涵蓋這一天，未新增成交。請從期初日的下一天開始回報。');

async function verified(body,signature,secret){
  if(!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))return false;
  const key = await crypto.subtle.importKey('raw',utf8.encode(secret),
    {name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,Uint8Array.from(atob(signature),c=>c.charCodeAt(0)),body);
}

function question(ticket,fill){
  const sale=fill.side==='sell';
  const details=fill.lines.map(l=>l.price+' 元 × '+show(l.shares)+' 股');
  const gross=fill.lines.reduce((sum,l)=>sum+l.price*l.shares,0);
  const summary=[direction[fill.side]+' '+fill.ticker+' ・ '+fill.lines.length+' 筆',
    '合計 '+show(fill.shares/1000)+' 張（'+show(fill.shares)+' 股）',
    '成交總額 '+show(gross)+' 元',
    (sale?'實收 ':'實付 ')+show(fill.amount)+' 元'];
  const expanded=[summary[0],...details,...summary.slice(1)].join('\n');
  const text=expanded.length<=160?expanded:summary.join('\n');
  const actions = [fill.side,'cancel'].map(side=>({
    type:'postback',label:side==='cancel'?'取消':'確認'+direction[side]+'紀錄',
    data:'fill/'+ticket+'/'+side
  }));
  return {type:'template',altText:text,template:{type:'buttons',text,actions}};
}

// Only the human administrator can approve a request in the isolated database.
// A group invitation, display name, or a button click cannot grant access.
export async function handleEvent(db,e,now=Date.now(),allowPairing=false,env={},destination){
  const {type,groupId:g,userId:u}=e.source||{};
  if(type!=='group'||!g||!e.webhookEventId)return;
  if(e.type==='leave'){
    await db.prepare('DELETE FROM binding WHERE group_id=?').bind(g).run();
    await db.prepare('DELETE FROM pair_requests WHERE group_id=?').bind(g).run();
    return;
  }
  if(!e.replyToken||!Number.isSafeInteger(e.timestamp)||e.timestamp>now+30000||now-e.timestamp>60000)return;
  const raw=e.type==='message'&&e.message?.type==='text'?e.message.text.trim():'';
  const command=raw.replace(/[\s\u200B-\u200D\u2060\uFEFF]/gu,'');
  const pairing=command==='申請綁定'||command==='確認綁定';
  const text=pairing?command:(menuCommand(e,destination)??raw);
  if(!u){
    if(allowPairing&&pairing)return say('LINE 未提供發話者識別，無法綁定。請先確認 LINE 的資料使用同意設定，再由操作人重試。');
    return;
  }
  const selection=e.type==='postback'&&/^fill\/([a-f0-9-]{36})\/(buy|sell|cancel)$/.exec(e.postback?.data);
  const fill=text&&text.length<=2000&&parseFills(text);
  const invalidTrade=!fill&&/^(?:\d{4,6}|\d{5}[A-Z])\s*\n[\s\S]*[*＊×xX]/.test(text);
  if(!fill&&!invalidTrade&&!selection&&!['選單','交易紀錄','申請綁定','確認綁定','績效','持股'].includes(text))return;
  const binding=await db.prepare('SELECT * FROM binding WHERE singleton=1').first();
  if(!binding){
    if(!allowPairing)return;
    // The operator's public request is never sufficient on its own. A matching
    // approval must also be placed in the private Cloudflare dashboard.
    if(text==='確認綁定'){
      const approval=approvalCode(env);
      if(!approval)return say('管理員尚未核准配對。');
      const approved=await db.prepare(`INSERT INTO binding(singleton,group_id,actor,generation)
        SELECT 1,group_id,actor,lower(hex(randomblob(16))) FROM pair_requests
        WHERE code=? AND group_id=? AND actor=? AND expires>?
        ON CONFLICT(singleton) DO NOTHING RETURNING singleton`).bind(approval,g,u,now).first();
      if(approved)return say('群組與操作人已綁定。請先確認期初帳務，再啟用每日績效圖。');
      return say('配對資料不符或已逾時，尚未綁定。');
    }
    if(text!=='申請綁定')return;
    await db.prepare('DELETE FROM pair_requests WHERE expires<=?').bind(now).run();
    const code=crypto.randomUUID().slice(0,8).toUpperCase();
    const row=await db.prepare('INSERT INTO pair_requests(code,group_id,actor,expires,event_id,issued_at) VALUES(?,?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING RETURNING code')
      .bind(code,g,u,now+pairingMs,e.webhookEventId,now).first();
    if(row)return say(pairingText(code));
    return;
  }
  if(binding.group_id!==g)return;
  if(pairing&&u===binding.actor)return say('這個群組已和你綁定。輸入「交易紀錄」可查詢當天成交。');
  const gen=binding.generation, day=dayAt(e.timestamp);
  if(text==='選單')return menuReply();
  if(text==='持股')return holdingsReply(db,g,gen,day);
  if(text==='績效')return reportReply({...env,DB:db},g,now);
  if(text==='交易紀錄'){
    const {results}=await db.prepare("SELECT action,data FROM tickets WHERE generation=? AND day=? AND action IN ('buy','sell') ORDER BY confirmed DESC, id LIMIT 21").bind(gen,day).all();
    const lines=results.slice(0,20).map(row=>{
      const f=JSON.parse(row.data);
      return direction[row.action]+' '+f.ticker+' '+show(f.shares)+' 股，'+show(f.amount)+' 元';
    });
    return say(day+' 已確認成交'+(results.length>20?'（最近 20 組）':'')+'\n'+(lines.join('\n')||'尚無紀錄'));
  }
  if(u!==binding.actor)return;
  if(invalidTrade)return say('未入帳。請核對單價、數量及金額。買入填正數，賣出填負數，買賣分開傳。');
  if(selection){
    const [,id,action]=selection;
    const row=await db.prepare(`UPDATE tickets SET action=?, confirmed=?, event_id=?
      WHERE id=? AND generation=? AND day=? AND expires>? AND action IS NULL
      AND (?='cancel' OR COALESCE(json_extract(data,'$.side'),?)=?)
      AND (?='cancel' OR NOT ${coveredByOpening})
      AND EXISTS(SELECT 1 FROM binding WHERE generation=? AND group_id=? AND actor=?)
      RETURNING data`).bind(action,now,e.webhookEventId,id,gen,dayAt(now),now,action,action,action,
        action,gen,dayAt(now),gen,g,u).first();
    if(!row){
      const previous=await db.prepare(`SELECT event_id,json_extract(data,'$.side') AS side,
        ${coveredByOpening} AS covered FROM tickets WHERE generation=? AND id=?`).bind(gen,dayAt(now),gen,id).first();
      if(!previous||previous.event_id===e.webhookEventId)return;
      if(!previous.event_id&&action!=='cancel'&&previous.covered)return coveredNotice();
      if(!previous.event_id&&previous.side&&action!=='cancel'&&action!==previous.side)return say('這是'+direction[previous.side]+'紀錄，無法登記為'+direction[action]+'。');
      return say('這筆已處理或已逾時，未新增成交。請先查「交易紀錄」。');
    }
    const f=JSON.parse(row.data);
    if(action==='cancel')return say(f.ticker+' 已取消，未入帳。');
    return say('已記錄 '+direction[action]+' '+f.ticker+'\n'+show(f.shares)+' 股，共 '+show(f.amount)+' 元（'+f.lines.length+' 筆）');
  }
  if(!fill||!e.message?.id||day!==dayAt(now))return;
  const id=crypto.randomUUID();
  const row=await db.prepare(`INSERT INTO tickets(id,generation,message_id,day,data,expires)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM binding WHERE generation=? AND group_id=? AND actor=?)
    AND NOT ${coveredByOpening}
    ON CONFLICT(message_id) DO NOTHING RETURNING id`)
    .bind(id,gen,e.message.id,day,JSON.stringify(fill),now+900000,gen,g,u,gen,day).first();
  if(row)return question(row.id,fill);
  const status=await db.prepare(`SELECT ${coveredByOpening} AS covered`).bind(gen,day).first();
  if(status.covered)return coveredNotice();
}

export default {
  async scheduled(_event,env){
    await daily(env);
  },
  async fetch(request,env){
    const path=new URL(request.url).pathname;
    if(path==='/internal/dispatch')return dispatch(request,env);
    if(path.startsWith('/reports/'))return serveImage(env,request);
    if(path==='/health'&&request.method==='GET')return Response.json({service:'ai-group-ledger',status:'ok',version:11},{headers:{'Cache-Control':'no-store'}});
    if(path==='/webhook'&&request.method==='GET')return new Response('AI 印鈔機 · LINE Webhook 已部署。請在 LINE Developers 的 Messaging API 頁面按 Verify 驗證簽章。',{headers:{'content-type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
    if(path!=='/webhook'||request.method!=='POST')return new Response(null,{status:404});
    if(!request.headers.has('x-line-signature'))return new Response(null,{status:401});
    const channelSecret=env.AI_GROUP_CHANNEL_SECRET?.trim();
    if(!channelSecret)return new Response(null,{status:503});
    const raw=await request.arrayBuffer();
    if(raw.byteLength>1048576)return new Response(null,{status:413});
    if(!await verified(raw,request.headers.get('x-line-signature'),channelSecret))return new Response(null,{status:401});
    let json;
    try{json=JSON.parse(new TextDecoder().decode(raw));}catch{return new Response(null,{status:400});}
    if(!Array.isArray(json?.events))return new Response(null,{status:400});
    // LINE Verify sends an empty event array. No token or writes are needed for this.
    if(!json.events.length)return new Response('OK');
    if(!env.DB)return new Response(null,{status:503});
    // Revocation must still work when the reply token is being replaced.
    for(const e of json.events)if(e.type==='leave')await handleEvent(env.DB,e);
    for(const e of json.events)if(e.type==='unfollow'&&e.source?.type==='user')await privateExcel(env,e);
    const events=json.events.filter(e=>e.type!=='leave'&&e.type!=='unfollow');
    if(!events.length)return new Response('OK');
    const token=accessToken(env);
    if(!token||!enabled(env.ENABLE_REPLIES))return new Response(null,{status:503});
    for(const e of events){
      const message=e.source?.type==='user'?await privateExcel(env,e):
        await handleEvent(env.DB,e,Date.now(),enabled(env.ENABLE_PAIRING),env,json.destination);
      if(!message)continue;
      // Workers at this compatibility date only implement manual/follow.
      // Never follow a redirect carrying the channel credential.
      try{
        const r=await fetch('https://api.line.me/v2/bot/message/reply',{
          method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),
          headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
          body:JSON.stringify({replyToken:e.replyToken,messages:[message]})
        });
        if(!r.ok)return new Response(null,{status:502});
      }catch{return new Response(null,{status:502});}
    }
    return new Response('OK');
  }
};
