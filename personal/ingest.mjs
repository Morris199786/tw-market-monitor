import {isTradingDay,nextTradingDay} from './calendar.mjs';
// Server-only import; never accepts financial data from the public client.
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
const iso=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
async function same(a,b){
 const enc=new TextEncoder();
 const [x,y]=await Promise.all([crypto.subtle.digest('SHA-256',enc.encode(a)),crypto.subtle.digest('SHA-256',enc.encode(b))]);
 const xx=new Uint8Array(x),yy=new Uint8Array(y);let diff=0;for(let i=0;i<xx.length;i++)diff|=xx[i]^yy[i];return diff===0;
}
export function validateSignal(s,execution){
 if(!s||!isTradingDay(s.date)||nextTradingDay(s.date)!==execution||s.schema!==1||!iso(s.date)||!iso(execution)||execution<=s.date||Date.parse(execution)-Date.parse(s.date)>10*86400000)throw Error('invalid signal dates');
 if(!Array.isArray(s.scores)||s.scores.length<60||!s.scores.every(Number.isFinite)||!Array.isArray(s.score_dates)||s.score_dates.length!==s.scores.length||s.score_dates.at(-1)!==s.date||!s.score_dates.every((d,i)=>iso(d)&&(!i||d>s.score_dates[i-1])))throw Error('invalid risk history');
 if(!s.stocks||Object.keys(s.stocks).length<100)throw Error('incomplete stock coverage');
 for(const [k,v] of Object.entries(s.stocks))if(!/^\d{4,6}$/.test(k)||!Number.isFinite(v.close)||v.close<=0||typeof v.eligible!=='boolean'||(v.eligible&&!Number.isFinite(v.score)))throw Error('invalid quote');
 if(s.margin_model==='VC-P2'&&Object.values(s.stocks).some(v=>v.eligible&&typeof v.vc_eligible!=='boolean'))throw Error('VC-P2 eligibility incomplete');
 if(s.margin_stocks){
  const p=s.margin_pool;
  if(s.margin_model!=='VC-P2'||p?.pool!=='D500+heatmap'||!Number.isInteger(p.universe)||!Number.isInteger(p.heatmap_count)||p.universe!==p.heatmap_count+p.extra_count||!iso(p.cap_as_of)||Object.keys(s.margin_stocks).length<.95*p.universe)throw Error('D500 pool incomplete');
  for(const [k,v] of Object.entries(s.margin_stocks))if(!/^\d{4,6}$/.test(k)||!Number.isFinite(v.close)||v.close<=0||typeof v.eligible!=='boolean'||(v.eligible&&(!Number.isFinite(v.score)||typeof v.vc_eligible!=='boolean')))throw Error('invalid D500 quote');
 }
 if(s.holding_rank_version==='R-full-v1')for(const group of [s.stocks,s.margin_stocks||{}])for(const v of Object.values(group))if(v.valid===true&&(!Number.isFinite(v.hold_score)||v.hold_score<0||v.hold_score>100))throw Error('full holding score incomplete');
 // Pre-rollout snapshots have neither field. New ones carry a separately dated
 // ETF quote, never an extra member of either stock selection pool.
 if('rebound' in s || 'etf0050' in s || 'etf00992A' in s){
  const r=s.rebound,q=s.etf0050;
  const positive=n=>Number.isFinite(n)&&n>0;
  if(!r||r.date!==s.date||!['confirm','active','warning','failed','watch','unknown'].includes(r.state)||
     ![0,1,2,3].includes(r.level)||!positive(r.close)||s.stocks['0050']||s.margin_stocks?.['0050'])throw Error('invalid dated rebound');
  if(['confirm','active','warning','failed'].includes(r.state)){
   if(!positive(r.low)||!iso(r.lowDate)||!iso(r.episode)||r.lowDate>=r.episode||r.episode>s.date||
      !Number.isInteger(r.day)||r.day<0||r.day>20||(r.state==='confirm')!==(r.episode===s.date)||
      (r.day===0)!==(r.episode===s.date)||(r.state==='failed')!==(r.close<r.low))throw Error('invalid rebound episode');
   if(r.state==='confirm'&&(r.level===3||r.close<r.low*1.03-1e-7||r.close>r.low*1.05+1e-7))throw Error('invalid rebound confirmation');
  }
  if(q!==null&&(!q||q.date!==s.date||!positive(q.close)||!q.name||!positive(q.previousClose)||!positive(q.reference)||
     q.corporateAction!==(Math.abs(q.reference-q.previousClose)>Math.max(.011,q.previousClose*.00001))))throw Error('invalid 0050 quote');
  if('etf00992A' in s){
   // A second trigger can fire on a red day, but only during a >10% correction.
   if(!iso(r.wave)||r.wave>s.date||!Number.isFinite(r.drawdown)||r.drawdown>0||r.drawdown<=-1||
      !Number.isFinite(r.dayReturn)||r.dayReturn<=-1||typeof r.first!=='boolean'||
      r.rapid!==(r.drawdown<-.10 && r.dayReturn>=.03-1e-10)||
      (r.first&&!r.rapid&&r.state!=='confirm'))throw Error('invalid rebound wave');
   const etf=s.etf00992A;
   if(etf!==null&&(!etf||etf.date!==s.date||!etf.name||
      ![etf.close,etf.open,etf.high,etf.low,etf.volume,etf.previousClose,etf.reference].every(positive)||
      etf.low>Math.min(etf.open,etf.close)||etf.high<Math.max(etf.open,etf.close)||
      etf.corporateAction!==(Math.abs(etf.reference-etf.previousClose)>Math.max(.011,etf.previousClose*.00001))))throw Error('invalid 00992A quote');
  }
 }
 return true;
}
// A rollout may only supply previously absent wave fields and the separate ETF
// quote. A rerun without a quote cannot erase one. Ignore no other differences.
export function reboundSupplement(stored, incoming) {
 if (!stored.rebound || !incoming.rebound || !('etf00992A' in incoming)) return false;
 const prior=structuredClone(incoming);
 if (!('etf00992A' in stored)) {
  delete prior.etf00992A;
  for(const k of ['wave','drawdown','dayReturn','rapid','first'])delete prior.rebound[k];
 } else if (stored.etf00992A===null || incoming.etf00992A===null) {
  prior.etf00992A=stored.etf00992A;
 } else return false;
 return JSON.stringify(prior)===JSON.stringify(stored);
}

export async function internal(req,env){
 if(req.method!=='POST'||new URL(req.url).pathname!=='/internal/signal')return response({error:'not found'},404);
 if(!env.DB||!env.SIGNAL_IMPORT_SECRET||env.SIGNAL_IMPORT_SECRET.length<32)return response({error:'not configured'},503);
 if(!await same(req.headers.get('authorization')||'','Bearer '+env.SIGNAL_IMPORT_SECRET))return response({error:'unauthorized'},401);
 try{
  const t=await req.text();if(t.length>300000)return response({error:'too large'},413);
  const {signal,execution_session}=JSON.parse(t);validateSignal(signal,execution_session);
  const payload=JSON.stringify(signal);
  const existing=await env.DB.prepare('SELECT * FROM signals WHERE session=? OR execution_session=?').bind(signal.date,execution_session).first();
  if(existing){if(existing.session===signal.date&&existing.execution_session===execution_session&&existing.payload===payload)return response({status:'already imported'});return response({error:'immutable signal conflict'},409)}
  await env.DB.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').bind(signal.date,execution_session,payload).run();
  return response({status:'imported',session:signal.date,execution_session},201);
 }catch{return response({error:'signal rejected'},400)}
}
