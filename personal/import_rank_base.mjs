// CI only. This data is separate from signals, personal accounts and orders.
import fs from 'node:fs';
import {sessionOpened,verifyActiveBase} from './active-session.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';

const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token,PERSONAL_CLOSE_SESSION:previous}=process.env;
if(!account||!token)throw Error('Missing personal Worker deployment credentials');
const payload=fs.readFileSync('personal/rank_base.json','utf8');
const base=JSON.parse(payload);
if(!isTradingDay(previous)||base.previous!==previous||!isTradingDay(base.date)||
   base.date!==nextTradingDay(previous)||base.schema!==1||
   base.index?.length!==20||!base.index.every(n=>Number.isFinite(n)&&n>0)||
   Object.values(base.stocks).filter(x=>x.cash).length<100)throw Error('Incomplete preview inputs');

async function api(path,query) {
  const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+'/d1/database'+path,{
    method:query?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:query?JSON.stringify(query):undefined,signal:AbortSignal.timeout(20000)
  });
  const body=await response.json();
  if(!response.ok||!body.success)throw Error('Rank base sync failed: HTTP '+response.status);
  return body.result;
}
const matches=(await api('?name=m7-personal&per_page=100')).filter(d=>d.name==='m7-personal');
if(matches.length!==1||!/^[-a-f0-9]{36}$/i.test(matches[0].uuid))throw Error('Database identity mismatch');
async function query(sql,params=[]){
  const [data]=await api('/'+matches[0].uuid+'/query',{sql,params});
  if(!data?.success)throw Error('Rank table operation failed');
  return data.results;
}
// The first synchronization can race the initial Worker migration.
const ddl=fs.readFileSync('personal/intraday-schema.sql','utf8').match(/CREATE TABLE IF NOT EXISTS rank_base \([^;]+;/)?.[0];
if(!ddl)throw Error('Missing rank schema');
await query(ddl);
const opened=sessionOpened(base.date);
await query(`INSERT INTO rank_base (id,session,payload) VALUES(1,?,?)
  ON CONFLICT(id) DO UPDATE SET session=excluded.session,payload=excluded.payload
  WHERE (excluded.session>rank_base.session OR (excluded.session=rank_base.session AND ?=0))
    AND excluded.payload<>rank_base.payload`,[base.date,payload,Number(opened)]);
const [stored]=await query('SELECT session,payload FROM rank_base WHERE id=1');
if(stored?.session!==base.date)throw Error('Rank inputs not verified');
if(stored.payload!==payload){
 if(!opened)throw Error('Rank inputs not verified');
 const active=JSON.parse(stored.payload);
 const close=JSON.parse(fs.readFileSync('personal/verified_close.json','utf8'));
 if(close.session!==previous)throw Error('Wrong close session');
 verifyActiveBase(active,close);
 console.log('PRESERVED_ACTIVE_RANK_BASE',base.date,'cash',Object.values(active.stocks).filter(s=>s.cash).length,
   'margin',Object.values(active.stocks).filter(s=>s.margin).length);
 process.exit(0);
}
console.log('RANK_BASE_VERIFIED',base.previous,base.date,'cash',Object.values(base.stocks).filter(x=>x.cash).length,
  'margin',Object.values(base.stocks).filter(x=>x.margin).length);
