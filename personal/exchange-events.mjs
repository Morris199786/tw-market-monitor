// TPEx 11500072111, §§2–7. One old share becomes four on 2026-12-28.
// https://dsp.tpex.org.tw/web/announcement/announcement_detail.php?content_file=MTE1MDAwNzIxMTEuaHRtbA%3D%3D&content_number=MTE1MDAwNzIxMTE%3D
// Prior close: data/history/stock-trend-market/2026-12-16.json, TPEx.
// This observation is for valuation only. It is never an executable quote.
export const exchangeEvents=[
 {ticker:'6870',name:'騰雲',asOf:'2026-12-16',price:531,from:'2026-12-17',
  resume:'2026-12-28',split:4,notice:'11500072111'}
];
export const suspension=(ticker,day)=>exchangeEvents.find(e=>e.ticker===ticker&&day>=e.from&&day<e.resume);

// Keep cost basis, principal, accrued interest and total market value intact.
// Derive the units for the requested day without modifying earlier snapshots.
export function splitPosition(p,day){
 const e=exchangeEvents.find(x=>x.ticker===p.ticker&&day>=x.resume&&p.entry_date<x.from&&p.splitEffective!==x.resume);
 if(!e)return p;
 const shares=p.shares*e.split;
 if(!Number.isSafeInteger(shares)||shares<=0)throw Error('換股數量異常，請核對 '+p.ticker);
 const next={...p,shares,splitEffective:e.resume};
 for(const k of ['mark','entry_adjusted','signal_entry_adjusted','entry_price']){
  if(Number.isFinite(next[k]))next[k]/=e.split;
 }
 delete next.valuationAsOf;
 return next;
}
export function sessionUnits(account,day){
 if(!account.positions?.some(p=>exchangeEvents.some(e=>p.ticker===e.ticker&&day>=e.resume)))return account;
 return {...account,positions:account.positions.map(p=>splitPosition(p,day))};
}

// A quote on the resumption date cannot be paired with the previous trading
// day's close. Require the actual dated exchange row, never a theoretical fill.
export function addResumptionQuotes(close,snapshot){
 if(snapshot.date!==close.session||snapshot.source!=='date-verified official TWSE + TPEx close')throw Error('unverified resumption snapshot');
 for(const e of exchangeEvents){
  if(e.resume!==close.session||close.quotes[e.ticker])continue;
  const q=snapshot.stocks[e.ticker];
  if(!q||q.market!=='tpex'||!Number.isFinite(q.price)||q.price<=0||!Number.isFinite(q.change)||!(q.volume>0))continue;
  const reference=q.price-q.change,previousClose=e.price/e.split;
  // Reference prices are tick-rounded. Leave any larger discrepancy unresolved.
  if(Math.abs(reference-previousClose)>.251)continue;
  close.quotes[e.ticker]={session:close.session,close:q.price,reference,previousClose,corporateAction:false,splitNotice:e.notice};
 }
 return close;
}

// TPEx exDailyQ, 2026-12-24. 6231 issued paid subscription rights only.
// No cash or bonus shares were distributed. The daily quotes file prints
// "除權" in the change column, so the derived reference can equal the close.
// https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=2026/12/24&endDate=2026/12/24&response=json
export function rightsOnly(ticker,day,q){
 return ticker==='6231'&&day==='2026-12-24'&&q?.session===day&&q.corporateAction===true&&
  q.previousClose===285&&q.close===281&&(q.reference===281||q.reference===279.67);
}
