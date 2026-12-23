// CI only. Reuse the verified trading-day inputs before looking at the mutable
// heatmap. A sector edit may change membership AND all cross-sectional scores.
import {isDeepStrictEqual as equal} from 'node:util';
import {validateSignal} from './ingest.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';

export function sessionOpened(day,now=new Date()){
 const local=new Date(now.getTime()+8*3600000).toISOString();
 return local.slice(0,10)===day&&local.slice(11,16)>='09:00';
}

const positive=v=>Number.isFinite(v)&&v>0;
function checkPrices(closes,close){
 // Suspensions can have no official close. Never assign them another price.
 let covered=0;
 for(const [ticker,price] of closes){
   const quote=close.quotes[ticker];
   if(!quote)continue;
   if(!positive(price)||!positive(quote.close)||Math.abs(quote.close-price)>.011)
     throw Error('Active session price mismatch');
   covered++;
 }
 if(closes.length<100||covered<.95*closes.length)throw Error('Active session price coverage incomplete');
}

export function verifyActiveSignal(signal,close,risk){
 validateSignal(signal,nextTradingDay(close.session));
 if(signal.date!==close.session||signal.cash_model!=='F-H2.5'||signal.margin_model!=='VC-P2'||
    signal.holding_rank_version!=='R-full-v1'||!signal.margin_stocks)
   throw Error('Active signal model or date mismatch');
 const days=Object.keys(risk).filter(d=>d<=close.session).sort();
 const row=risk[close.session];
 if(!row?.ready||!equal(signal.score_dates,days)||!equal(signal.scores,days.map(d=>risk[d].score))||
    !equal(row.rebound,signal.rebound)||!equal(row.etf0050,signal.etf0050)||!equal(row.etf00992A,signal.etf00992A))
   throw Error('Active signal risk or overlay mismatch');
 for(const group of [signal.stocks,signal.margin_stocks])
   checkPrices(Object.entries(group).map(([k,s])=>[k,s.close]),close);
}

export function verifyActiveBase(base,close){
 const series=(values,size)=>Array.isArray(values)&&values.length===size&&values.every(v=>v===null||positive(v));
 if(base.schema!==1||base.previous!==close.session||base.date!==nextTradingDay(close.session)||
    !series(base.index,20)||!base.index.every(positive)||base.index.at(-1)!==close.taiex)
   throw Error('Active ranking date or benchmark mismatch');
 const groups={cash:[],margin:[]};
 for(const [ticker,s] of Object.entries(base.stocks)){
   if(!/^[1-9]\d{3,5}$/.test(ticker)||typeof s.cash!=='boolean'||typeof s.margin!=='boolean'||
      (s.margin&&(!Number.isInteger(s.top10)||s.top10<0||s.top10>9))||
      !series(s.prices,20)||!series(s.volumes,19)||!series(s.highs,2)||!series(s.lows,2))
     throw Error('Invalid stored ranking history');
   for(const mode of Object.keys(groups))if(s[mode])groups[mode].push([ticker,s.prices.at(-1)]);
 }
 for(const group of Object.values(groups))checkPrices(group,close);
}

// No queries, writes or notifications for a future session. An absent dataset
// takes the normal import path independently of the other dataset.
export async function activeInputs(kind,close,query,readRisk,now=new Date()){
 if(!isTradingDay(close.session))throw Error('Invalid previous close');
 const day=nextTradingDay(close.session);
 if(!sessionOpened(day,now))return null;
 if(kind==='signal'){
   const rows=(await query('SELECT session,execution_session,payload FROM signals WHERE session=? OR execution_session=?',[close.session,day])).results;
   if(!rows.length)return null;
   if(rows.length!==1||rows[0].session!==close.session||rows[0].execution_session!==day)throw Error('Active signal conflict');
   const signal=JSON.parse(rows[0].payload);
   verifyActiveSignal(signal,close,readRisk());
   return {day,cash:Object.keys(signal.stocks).length,margin:Object.keys(signal.margin_stocks).length};
 }
 if(kind!=='rank')throw Error('Unknown dataset');
 const table=await query("SELECT name FROM sqlite_master WHERE type='table' AND name='rank_base'");
 if(!table.results.length)return null;
 const rows=(await query('SELECT payload FROM rank_base WHERE id=1 AND session=?',[day])).results;
 if(!rows.length)return null;
 const base=JSON.parse(rows[0].payload);
 verifyActiveBase(base,close);
 const stocks=Object.values(base.stocks);
 return {day,cash:stocks.filter(s=>s.cash).length,margin:stocks.filter(s=>s.margin).length};
}
