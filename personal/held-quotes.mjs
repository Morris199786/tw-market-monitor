import {validTicker} from './ticker.mjs';
import {reboundTicker} from './costs.mjs';
import {nextTradingDay,isTradingDay} from './calendar.mjs';
import {exchangeEvents} from './exchange-events.mjs';

const valid=(q,day)=>q?.session===day&&Number.isFinite(q.close)&&q.close>0;
const missingPrice=ticker=>Object.assign(Error('持股 '+ticker+' 缺少該日正式收盤價'),{status:409});

// A missing quote alone is not proof of a suspension. Use only a recent,
// independently verified prior close for a non-tradable reference report.
async function previousClose(db,ticker,day){
 if(!validTicker(ticker)||!isTradingDay(day))return null;
 const path='$.quotes."'+ticker+'"';
 const row=await db.prepare(`SELECT session,json_extract(payload,?) AS quote FROM close_evidence
   WHERE session<? AND session>=date(?,'-14 day') AND json_type(payload,?)='object'
   ORDER BY session DESC LIMIT 1`).bind(path,day,day,path).first();
 if(!row?.quote||!isTradingDay(row.session)||row.session>=day)return null;
 const q=JSON.parse(row.quote);
 if(!valid(q,row.session)||exchangeEvents.some(e=>ticker===e.ticker&&row.session<e.resume&&day>=e.resume))return null;
 return q;
}

export async function withHeldQuotes(db,state,signal,{allowUnquoted=false}={}){
 const field=state.mode==='margin'&&signal.margin_stocks?'margin_stocks':'stocks';
 const dedicated=p=>reboundTicker(p.ticker)&&p.rebound===true;
 const positions=state.positions||[],day=signal.date,execution=nextTradingDay(day);
 const events=exchangeEvents.filter(e=>execution>=e.from&&day<e.resume);
 const missing=positions.filter(p=>!dedicated(p)&&!signal[field][p.ticker]&&!events.some(e=>e.ticker===p.ticker));
 const needETF=positions.filter(p=>{
  const etf=signal['etf'+p.ticker];
  return dedicated(p)&&!(etf?.date===day&&Number.isFinite(etf.close)&&etf.close>0);
 });
 if(!missing.length&&!needETF.length&&!events.some(e=>signal[field][e.ticker]||positions.some(p=>p.ticker===e.ticker)))return signal;
 const stocks={...signal[field]};
 function freeze(p,estimate){
  stocks[p.ticker]={name:estimate.name,close:estimate.price,eligible:false,valid:false,manualOutside:true,
   buyable:false,sellable:false,valuationOnly:estimate};
 }
 // Apply an announced halt even when the last pre-halt signal still ranks it.
 for(const {ticker,name,price,asOf,resume,split} of events){
  const p=positions.find(x=>x.ticker===ticker);
  if(!p){delete stocks[ticker];continue}
  const adjusted=p.splitEffective===resume||p.entry_date>=resume;
  freeze(p,{ticker,name,price:adjusted?price/split:price,asOf,resume,split,
   ...(adjusted?{splitAdjusted:true}:{}),reason:execution===resume?'resuming':'suspended'});
 }
 if(missing.length||needETF.length){
  const row=await db.prepare('SELECT payload FROM close_evidence WHERE session=?').bind(day).first();
  const quotes=row?JSON.parse(row.payload).quotes:{};
  for(const p of missing){
   const {ticker}=p,q=quotes[ticker];
   if(valid(q,day)){
    stocks[ticker]={name:q.name||ticker,close:q.close,eligible:false,valid:false,ma20:null,manualOutside:true};
    continue;
   }
   const prior=allowUnquoted&&!q&&await previousClose(db,ticker,day);
   if(!prior)throw missingPrice(ticker);
   freeze(p,{ticker,name:p.name||ticker,price:prior.close,asOf:prior.session,reason:'unquoted'});
  }
  // Dedicated ETF exits require a real, current quote, including low-price data.
  for(const {ticker} of needETF){
   if(!valid(quotes[ticker],day))throw missingPrice(ticker);
   signal={...signal,['etf'+ticker]:{...quotes[ticker],date:day,name:ticker==='00992A'?'主動群益科技創新':'元大台灣50'}};
  }
 }
 return {...signal,[field]:stocks};
}
