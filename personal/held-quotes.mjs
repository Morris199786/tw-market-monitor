import {reboundTicker} from './costs.mjs';
export async function withHeldQuotes(db,state,signal){
 const field=state.mode==='margin'&&signal.margin_stocks?'margin_stocks':'stocks';
 const dedicated=p=>reboundTicker(p.ticker)&&p.rebound===true;
 const positions=state.positions||[];
 const missing=positions.filter(p=>!dedicated(p)&&!signal[field][p.ticker]);
 const needETF=positions.filter(p=>{
  const etf=signal['etf'+p.ticker];
  return dedicated(p)&&!(etf?.date===signal.date&&Number.isFinite(etf.close)&&etf.close>0);
 });
 if(!missing.length&&!needETF.length)return signal;
 const row=await db.prepare('SELECT payload FROM close_evidence WHERE session=?').bind(signal.date).first();
 const quotes=row?JSON.parse(row.payload).quotes:{};
 function verified(ticker){
  const q=quotes[ticker];
  if(!q||q.session!==signal.date||!Number.isFinite(q.close)||q.close<=0)
   throw Object.assign(Error('持股 '+ticker+' 缺少該日正式收盤價'),{status:409});
  return q;
 }
 const stocks={...signal[field]};
 for(const {ticker} of missing)
  stocks[ticker]={name:ticker,close:verified(ticker).close,eligible:false,valid:false,ma20:null,manualOutside:true};
 // Never insert the dedicated ETF into a stock ranking universe.
 for(const {ticker} of needETF)
  signal={...signal,['etf'+ticker]:{...verified(ticker),date:signal.date,name:ticker==='00992A'?'主動群益科技創新':'元大台灣50'}};
 return {...signal,[field]:stocks};
}
