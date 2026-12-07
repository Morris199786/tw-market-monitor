import fs from 'node:fs';
import {validateSignal} from './ingest.mjs';
import {nextTradingDay} from './calendar.mjs';
// Import only a validated completed snapshot, never overwrite an existing signal.
const signal=JSON.parse(fs.readFileSync('personal/shared_signal.json','utf8'));
const execution=nextTradingDay(signal.date);
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
if(!execution||signal.date>today||execution<today)throw Error('Snapshot stale or calendar unavailable');
validateSignal(signal,execution);
const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
if(!account||!token)throw Error('Missing dedicated deployment credentials');
async function cf(path,method='GET',body){
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+path,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const j=await r.json();
 if(!r.ok||!j.success)throw Error('D1 request failed HTTP '+r.status+' codes '+(j.errors||[]).map(e=>e.code).join(','));
 return j.result;
}
const db=(await cf('/d1/database?name=m7-personal&per_page=100')).filter(x=>x.name==='m7-personal');
if(db.length!==1||!/^[-0-9a-f]{36}$/i.test(db[0].uuid))throw Error('Database identity mismatch');
const query=async(sql,params=[])=>{
 const r=await cf('/d1/database/'+db[0].uuid+'/query','POST',{sql,params});
 if(!r[0]?.success)throw Error('D1 query failed');return r[0];
};
const payload=JSON.stringify(signal);
await query('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?) ON CONFLICT DO NOTHING',[signal.date,execution,payload]);
const rows=(await query('SELECT session,execution_session,payload FROM signals WHERE session=? OR execution_session=?',[signal.date,execution])).results;
if(rows.length!==1||rows[0].session!==signal.date||rows[0].execution_session!==execution)throw Error('Immutable signal conflict');
if(rows[0].payload!==payload){
 const stored=JSON.parse(rows[0].payload),legacy=structuredClone(signal);
 delete legacy.cash_model;
 for(const v of Object.values(legacy.stocks))delete v.ma20;
 if(stored.cash_model||JSON.stringify(stored)!==JSON.stringify(legacy))throw Error('Immutable signal conflict');
 console.log('LEGACY_SIGNAL_PRESERVED',signal.date,execution,'F-H2.5 starts with next new signal');
}
console.log('SIGNAL_IMPORT_VERIFIED',signal.date,execution,Object.keys(signal.stocks).length);

if(fs.existsSync('personal/close_evidence.json')){
 const close=JSON.parse(fs.readFileSync('personal/close_evidence.json','utf8'));
 if(close.schema!==1||close.session!==signal.date||nextTradingDay(close.previousSession)!==close.session||Object.keys(close.quotes).length<800||!Number.isFinite(close.taiex))throw Error('invalid close evidence');
 const value=JSON.stringify(close);
 await query('INSERT INTO close_evidence(session,payload) VALUES(?,?) ON CONFLICT DO NOTHING',[close.session,value]);
 const stored=(await query('SELECT payload FROM close_evidence WHERE session=?',[close.session])).results;
 if(stored.length!==1||stored[0].payload!==value)throw Error('immutable close evidence conflict');
 console.log('CLOSE_EVIDENCE_VERIFIED',close.session,Object.keys(close.quotes).length);
}
