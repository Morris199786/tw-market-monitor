import {isTradingDay} from './calendar.mjs';
import {maxAtLimit} from './progress.mjs';

// This credential can only read the compact next-session view. A device never
// receives the owner's LINE token, user ID, ledger, portfolio or account name.
const fail=(message,status)=>Object.assign(new Error(message),{status});
const hex=bytes=>Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');
const secret=length=>hex(crypto.getRandomValues(new Uint8Array(length)));
const digest=async value=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))));
const expired=()=>fail('配對碼已失效，請重新取得。',401);
const denied=()=>fail('請至 LINE Tool 重新配對。',401);

export async function widgetSettings(db,account,method){
 const {id,owner}=account;
 if(method==='POST'){
  const code=secret(16);
  // Keep the old device working until the new code is actually redeemed.
  const write=await db.prepare(`INSERT INTO widget_access(account_id,pair_hash,pair_until)
   SELECT id,?,? FROM accounts WHERE id=? AND owner=? AND archived=0
   ON CONFLICT(account_id) DO UPDATE SET pair_hash=excluded.pair_hash,pair_until=excluded.pair_until`)
   .bind(await digest(code),Date.now()+600000,id,owner).run();
  if(write.meta.changes!==1)throw fail('請重新選取帳戶。',409);
  return {code};
 }
 if(method==='DELETE'){
  await db.prepare('DELETE FROM widget_access WHERE account_id IN (SELECT id FROM accounts WHERE id=? AND owner=?)').bind(id,owner).run();
  return {paired:false,pending:false};
 }
 if(method!=='GET')throw fail('method not allowed',405);
 const r=await db.prepare('SELECT token_hash IS NOT NULL AS paired,pair_until FROM widget_access WHERE account_id=?').bind(id).first();
 return {paired:!!r?.paired,pending:r?.pair_until>Date.now()};
}

export async function pairWidget(db,code){
 if(typeof code!=='string'||!(/^[a-f0-9]{32}$/).test(code))throw expired();
 const token='m7w_'+secret(32);
 // Conditional update makes simultaneous replays harmless.
 const r=await db.prepare(`UPDATE widget_access SET token_hash=?,pair_hash=NULL,pair_until=NULL
  WHERE pair_hash=? AND pair_until>? AND EXISTS(SELECT 1 FROM accounts WHERE accounts.id=widget_access.account_id AND archived=0)`)
  .bind(await digest(token),await digest(code),Date.now()).run();
 if(r.meta.changes!==1)throw expired();
 return {token};
}

export async function widgetAccount(db,req){
 const token=req.headers.get('authorization')?.match(/^Bearer (m7w_[a-f0-9]{64})$/i)?.[1];
 if(!token)throw denied();
 const a=await db.prepare(`SELECT a.id,a.mode,a.tracking,a.revision,a.state FROM accounts a
  JOIN widget_access w ON w.account_id=a.id WHERE w.token_hash=? AND a.archived=0`).bind(await digest(token)).first();
 if(!a)throw denied();
 return a;
}

const price=n=>Number.isFinite(n)&&n>0?n:null;
function order(o,mode){
 const d=o.reason_detail||{},limit=price(o.limit_price);
 const row={side:o.side,ticker:o.ticker,name:o.name||'',shares:o.remaining,price:price(o.reference_price??o.price),limit};
 if(o.rebound&&o.side==='buy'){
  if(o.ticker==='00992A'){
   // v1.1 reads shares directly. Supply the matching ceiling quantity even
   // before the owner re-imports the new layout.
   const cap=o.max_at_limit===undefined?maxAtLimit(o):o.max_at_limit;
   const n=limit&&Number.isSafeInteger(cap)&&cap>=0&&cap<=o.remaining?cap:null;
   const note=n>0?'按上限最多 '+(n%1000===0?n/1000+' 張':n.toLocaleString('en-US')+' 股'):
    n===0?'按上限不足一個交易單位':'上限股數待確認';
   return {...row,shares:n??0,max_at_limit:n,kind:'budget',note};
  }
  const low=d.low??o.rebound_low,high=d.ceiling??(low*1.05);
  const lo=Math.ceil(low*100-1e-7)/100,hi=Math.floor(high*100+1e-7)/100;
  return {...row,kind:'conditional',note:price(lo)&&price(hi)&&hi>=lo?'加權開盤 '+lo+'–'+hi:'未核對開盤條件，暫不買入'};
 }
 if(o.reason==='rebound_trim')return {...row,kind:'close',note:'先核對水位，僅超額才減碼'};
 if(o.side==='buy'&&mode==='cash'&&!limit)throw fail('委買限價尚待確認。',409);
 const note=o.rebound?'現股反彈出場':o.side==='buy'?
  (o.reason==='tail_topup'?'尾盤補差額':mode==='cash'?'現股當日限價':'融資開盤買入'):
  ({stop:'停損出場',trim:'調整持股水位',early_exit:'提前出場',exit:'換股出場'}[o.reason]||'開盤賣出');
 return {...row,kind:limit?'limit':'open',note};
}

// Keep the empty status for installed clients. They already display message
// below their fixed title. Only the summary travels to the phone.
function noTradeMessage(p,positions){
 if(p.unresolved?.length||p.orders?.length||!Array.isArray(p.holds))return null;
 const holds=p.holds,paused=p.valuationHolds||[];
 if(paused.some(h=>h.reason!=='suspended'))return null;
 // A manual sale can change the portfolio after the plan was frozen.
 const actual=positions??[...holds,...paused];
 if(!actual.length)return '空手觀望';
 const planned=new Set([...holds,...paused].map(h=>h.ticker));
 if(actual.some(h=>!planned.has(h.ticker)))return null;
 return actual.some(h=>holds.some(o=>o.ticker===h.ticker))?'原持股續抱':'持股暫停交易';
}

export function widgetSummary(p,mode,clock,positions,tail=null){
 const progress=p.progress||[];
 const orders=progress.filter(o=>o.remaining>0&&!o.budget_exhausted).map(o=>order(o,mode));
 // Installed plan-aware clients hide the entire tail in review mode. Use
 // their mixed layout to keep the zero-share ETF as a budget note only.
 const hasTail=tail?.status==='ready'&&tail.session===p.execution_session&&
  (tail.exits?.length||tail.rows?.some(r=>r.shares>0));
 const review=orders.length>0&&orders.every(o=>!o.shares)&&!hasTail;
 let status=p.waitingSignal?'waiting':p.referenceOnly?'reference':review?'review':orders.length?'ready':progress.length?'done':'empty';
 const message=status==='empty'?noTradeMessage(p,positions):null;
 if(status==='empty'&&!message)status='reference';
 const pad=n=>String(n).padStart(2,'0');
 return {session:p.execution_session,signal:p.signal_date,model:p.model_version||(mode==='cash'?'F-H2.5':'VC-P2'),
  status,updated:pad(Math.floor(clock.minute/60))+':'+pad(clock.minute%60),...(message?{message}:{}),
  ...(status==='review'?{message:orders[0].ticker+' '+orders[0].note,orders:[]}:{orders})};
}

// Today's official opening is immutable once printed. Only accept the
// exchange open (o) on a traded daily bar, never a trial/book price or z/y.
function misNumber(n){
 if(typeof n==='string'&&/^\d+(?:\.\d+)?$/.test(n))n=Number(n);
 return price(n);
}

export async function withWidgetOpenings(summary,clock,request=fetch){
 const day=summary.session;
 if(summary.status!=='ready'||day!==clock.session||!isTradingDay(day)||
    !(clock.minute>=540&&clock.minute<810))return summary;
 const tickers=new Set(summary.orders.filter(o=>o.kind==='open').map(o=>o.ticker)
  .filter(t=>typeof t==='string'&&/^(?:\d{4,6}|00992A)$/.test(t)));
 if(!tickers.size)return summary;
 // Sort and deduplicate to avoid disclosing order size, sequence or direction.
 const channels=[...tickers].sort().flatMap(t=>['tse_'+t+'.tw','otc_'+t+'.tw']);
 const url='https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch='+encodeURIComponent(channels.join('|'))+'&json=1&delay=0';
 try{
  const response=await request(url,{headers:{accept:'application/json',referer:'https://mis.twse.com.tw/stock/fibest.jsp','user-agent':'Mozilla/5.0'},
   redirect:'error',signal:AbortSignal.timeout(2000)});
  if(!response.ok)return summary;
  const data=await response.json(),now=Date.now();
  if(!Array.isArray(data?.msgArray)||(data.rtcode!=null&&data.rtcode!=='0000'))return summary;
  const openings=new Map();
  for(const q of data.msgArray){
   if(!tickers.has(q?.c)||!['tse','otc'].includes(q.ex)||q.d!==day.replaceAll('-','')||
      !/^(09|1[0-3]):[0-5]\d:[0-5]\d$/.test(q.t)||q.t>='13:30:00'||
      Date.parse(day+'T'+q.t+'+08:00')>now)continue;
   const open=misNumber(q.o),low=misNumber(q.l),high=misNumber(q.h);
   if(!open||!low||!high||!misNumber(q.v)||open<low||open>high)continue;
   // Failure or ambiguity for a ticker must not hide the rest of the plan.
   openings.set(q.c,openings.has(q.c)?null:open);
  }
  return {...summary,orders:summary.orders.map(o=>o.kind==='open'&&openings.get(o.ticker)
   ? {...o,opening:openings.get(o.ticker)}:o)};
 }catch{return summary}
}

// Package the same reviewed source used by the copy/paste fallback.
export async function widgetInstaller(req,assets){
 const source=await assets.fetch(new Request(new URL('/M7.js',req.url)));
 if(!source.ok)throw fail('安裝檔暫時無法下載。',503);
 const script=await source.text();
 if(!script.startsWith('// Variables used by Scriptable.'))throw fail('安裝檔尚未發布。',503);
 // Derive the import name from the packaged source. Keep existing links unchanged.
 let name='M7';
 if(new URL(req.url).searchParams.get('versioned')==='1'){
  const version=script.split('\n',3)[2]?.trim().match(/^\/\/ M7 .* · (\d+\.\d+(?:\.\d+)?)$/)?.[1];
  if(!version)throw fail('無法確認安裝檔版本。',503);
  name+=' v'+version;
 }
 const filename=name.replace(' ','-')+'.scriptable';
 return new Response(JSON.stringify({always_run_in_app:false,icon:{color:'deep-blue',glyph:'chart-line'},
  name,script,share_sheet_inputs:[]}),{headers:{'content-type':'application/octet-stream',
  'content-disposition':'attachment; filename="'+filename+'"','cache-control':'no-store','x-content-type-options':'nosniff'}});
}
