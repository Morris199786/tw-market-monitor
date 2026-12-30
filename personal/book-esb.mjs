// Independent of the regular market close. Only request a public, whole-market
// snapshot. Never send a book, ticker list or LINE identity to the exchange.
import {isTradingDay} from './calendar.mjs';

const url='https://www.tpex.org.tw/openapi/v1/tpex_esb_latest_statistics';
const field=v=>typeof v==='string'?v.trim():typeof v==='number'?String(v):'';
function positive(raw){
 const s=field(raw);
 if(!/^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?$/.test(s))return null;
 const n=Number(s.replaceAll(',',''));
 return Number.isFinite(n)&&n>0?n:null;
}

// Keep these checks in sync with scripts/personal_esb.py. A bad snapshot
// timestamp or duplicate invalidates the entire feed, a missing trade does not.
export function parseEsb(rows,session){
 if(typeof session!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(session)||
    !Number.isFinite(Date.parse(session))||new Date(session).toISOString().slice(0,10)!==session||
    !Array.isArray(rows)||!rows.length)throw Error('Invalid or empty TPEx ESB snapshot');
 const day=session.replaceAll('-','');
 const roc=String(Number(day.slice(0,4))-1911).padStart(3,'0')+day.slice(4);
 const quotes={},seen=new Set();
 for(const row of rows){
  const date=field(row?.Date);
  if(date!==day&&date!==roc)throw Error('TPEx ESB session mismatch');
  if(!/^(?:1[5-9]|2[0-3])[0-5][0-9][0-5][0-9]$/.test(field(row.Time)))
   throw Error('Missing or intraday TPEx ESB timestamp');
  const code=field(row.SecuritiesCompanyCode),name=row.CompanyName;
  if(!/^[0-9]{4}$/.test(code)||typeof name!=='string'||!name.trim())continue;
  if(seen.has(code))throw Error('Duplicate TPEx ESB ticker');
  seen.add(code);
  // Bid, ask, average and previous average are not executions.
  const close=positive(row.LatestPrice),volume=positive(row.TransactionVolume);
  if(!close||!Number.isInteger(volume))continue;
  const high=positive(row.Highest),low=positive(row.Lowest);
  if((high&&close>high)||(low&&close<low))continue;
  quotes[code]={close,market:'esb',name:name.trim(),session};
 }
 if(!Object.keys(quotes).length)throw Error('No valid final TPEx ESB executions');
 return quotes;
}

export async function syncEsb(db,clock,fetcher=fetch){
 const {session,minute}=clock||{};
 if(!isTradingDay(session)||!Number.isInteger(minute)||minute<910||minute>=1440)return 'skip';
 try{
  if(await db.prepare('SELECT session FROM investment_esb_closes WHERE session=?').bind(session).first())return 'existing';
  const response=await fetcher(url,{redirect:'manual',signal:AbortSignal.timeout(12000)});
  if(!response.ok)return 'unavailable';
  const quotes=parseEsb(await response.json(),session);
  // Another cron or the GitHub sync may have supplied this session meanwhile.
  const result=await db.prepare('INSERT OR IGNORE INTO investment_esb_closes(session,quotes) VALUES(?,?)')
   .bind(session,JSON.stringify(quotes)).run();
  return result.meta.changes?'saved':'existing';
 }catch{
  // A subsequent tick can retry. Regular closes and book reads must still run.
  return 'unavailable';
 }
}
