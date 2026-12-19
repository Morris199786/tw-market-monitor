import {commission,costs,reboundTicker} from './costs.mjs';

const positive=x=>Number.isFinite(x)&&x>0;
const iso=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d);
const manual=source=>source==='manual_sell'||source==='manual_buy';

// Accept trade facts only. Never trust a rebound tag, budget, stop, signal
// date, or tactical allocation supplied by an HTTP client.
export function tradeInput(input,{order,position,original,brokerFill=false}={}){
 const {side,ticker,price,shares,session,principal,fee,tax}=input;
 if(typeof ticker!=='string')throw Error('股票代號格式不正確');
 const source=original?original.source:order?undefined:input.source;
 const f={side,ticker,price,shares,session,principal,fee,tax,source,
  tactical:side==='buy'&&(original||order)?.tactical===true};
 if(original&&(reboundTicker(original.ticker)||reboundTicker(ticker))&&
   (ticker!==original.ticker||side!==original.side||session!==original.session))
  throw Error('反彈單更正僅限原成交的價格及數量');
 if(!reboundTicker(ticker)){
  if(original?.tailReplacement===true&&source==='manual_buy'&&original.ticker===ticker)f.tailReplacement=true;
  if(side==='buy'&&!source&&(original||order)?.ticker===ticker){
   const day=original?original.tailTopUpDay:order?.reason==='tail_topup'?order.reason_detail?.session:null;
   if(day)f.tailTopUpDay=day;
  }
  return f;
 }
 const trusted=original||order||(side==='sell'?position:null);
 if(trusted&&trusted.ticker!==ticker)throw Error('反彈單代號不符');
 if(side==='buy'&&!original){
  if(source==='manual_buy'){
   if(ticker==='00992A')throw Error('00992A 反彈買入需有已鎖定計畫');
   if(input.rebound===true||position?.rebound===true)
    throw Error('自主買入不得使用 0050 反彈標記或混入反彈部位');
   return f;
  }
  if(!order||order.rebound!==true||order.reason!=='rebound_buy')
   throw Error(ticker+' 反彈買入需有已鎖定計畫');
 }
 // Preserve pre-existing manual 0050 trades and their historical funding.
 if(trusted?.rebound!==true){
  if(order?.rebound===true||ticker==='00992A')throw Error(ticker+' 計畫與原成交不符');
  return f;
 }
 if(side==='buy'&&manual(source))throw Error(ticker+' 不可自主加碼');
 const d=order?.reason_detail;
 const terms=original?.rebound_terms??(order?{
  shares:order.shares,budget:d?.budget,ceiling:d?.ceiling,
  reason:order.reason,target:d?.target,
  ...(ticker==='00992A'?{limit_price:order.limit_price,lot:d?.lot,trigger:d?.trigger,
   dayReturn:d?.dayReturn,drawdown:d?.drawdown,wave:d?.wave}:{})
 }:null);
 // This marker is assigned by the authenticated ledger path, never copied
 // from a request. Replay must distinguish actual fills from strategy checks.
 const reported=ticker==='00992A'&&side==='buy'&&(brokerFill===true||original?.broker_fill===true);
 return {...f,...(reported?{broker_fill:true}:{}),rebound:true,tactical:false,rebound_date:trusted.rebound_date,
  rebound_low:trusted.rebound_low,rebound_terms:terms,
  ...(ticker==='00992A'?{rebound_trigger:trusted.rebound_trigger??d?.trigger}:
     side==='buy'?{index_open:original?.index_open??input.index_open}:{})};
}

// Include at least the configured commission in the remaining budget shown
// with split fills. Keep the ledger's reported fee unchanged for accounting.
export function reboundSpend(f){
 const gross=f.shares*f.price;
 const minimum=commission(gross,costs(f.costs));
 return gross+Math.max(f.fee??minimum,minimum);
}

export function checkReboundFill(f,prior=[]){
 if(f.rebound!==true)return;
 const ticker=f.ticker;
 if(!reboundTicker(ticker)||!(f.side==='buy'||f.side==='sell')||
    !iso(f.rebound_date)||!iso(f.session)||f.rebound_date>=f.session||
    (ticker==='0050'&&!positive(f.rebound_low))||!positive(f.price)||!Number.isSafeInteger(f.shares)||f.shares<=0||
    (f.principal??0)!==0||f.tactical===true)
  throw Error(ticker+' 反彈單資料不完整或含融資');
 if(f.side==='sell'&&f.source==='manual_sell')return;
 const t=f.rebound_terms;
 const matches=prior.filter(x=>x.ticker===ticker&&x.rebound===true&&!manual(x.source)&&
   x.session===f.session&&x.side===f.side);
 const reported=ticker==='00992A'&&f.side==='buy'&&f.broker_fill===true;
 const used=matches.reduce((sum,x)=>sum+x.shares,0);
 if(!Number.isSafeInteger(t?.shares)||t.shares<=0||(!reported&&used+f.shares>t.shares))
  throw Error(ticker+' 累計成交股數超出原計畫');
 if(f.side==='sell')return;
 if(ticker==='00992A'){
  if(t.reason!=='rebound_buy'||!['confirm','rapid','both'].includes(t.trigger)||f.rebound_trigger!==t.trigger||
     f.source==='manual_buy'||![100,1000].includes(t.lot)||(!reported&&f.shares%t.lot!==0))
   throw Error('00992A 反彈單須依原計畫買進，現金版每 100 股、融資版每 1,000 股');
  if(!positive(t.limit_price)||(!reported&&f.price>t.limit_price+1e-8))throw Error('00992A 成交價超過委買限價');
 }else{
  if(f.source==='manual_buy'||f.shares%1000!==0)throw Error('0050 反彈買入限整張');
  if(!positive(t.ceiling)||!positive(f.index_open)||f.index_open<f.rebound_low||
     f.index_open>t.ceiling||matches.some(x=>x.index_open!==f.index_open))
   throw Error('加權指數開盤點位不符反彈買入條件');
 }
 const spent=[...matches,f].reduce((sum,x)=>sum+reboundSpend(x),0);
 if(!positive(t.budget)||!positive(spent)||(!reported&&spent>t.budget+1e-8))
  throw Error(ticker+' 累計成交金額含手續費超出反彈預算');
}

// Keep cash and leverage checks on actual executions. Use the latest
// reported marks and filled positions only, never hypothetical proceeds.
export function checkExposure(account,fill){
 const ticker=fill.ticker;
 const p=account.positions.find(x=>x.ticker===ticker);
 const buy=fill.side==='buy';
 if(!buy&&fill.rebound_terms?.reason!=='rebound_trim')return;
 const gross=account.positions.reduce((n,x)=>n+x.shares*x.mark,0);
 const liabilities=account.positions.reduce((n,x)=>n+x.principal+x.interest,0);
 const nav=account.cash+gross+(account.receivables||0)-liabilities;
 if(!positive(nav))throw Error('無法核對 '+ticker+' 水位');
 const held=(p?.shares||0)*(p?.mark||0);
 if(buy){
  const invested=fill.shares*fill.price;
  const after=nav-fill.fee;
  if(invested+fill.fee>account.cash+1e-8)throw Error(ticker+' 僅能使用實際剩餘現金');
  if(ticker==='00992A'){
   // Split fills share one budget. A second fill cannot reset the basis
   // using a mark that differs from the actual cost of the first fill.
   const paid=(p?.cost_basis||0)+invested+fill.fee;
   const startingNAV=nav-held+(p?.cost_basis||0);
   if(!fill.broker_fill&&paid>startingNAV*.15+1e-8)throw Error('00992A 反彈單含費不得超過淨值 15%');
   if(account.mode==='margin'&&gross+invested>after*2.5+1e-8)throw Error('00992A 加碼後總水位超過融資上限');
  }else if(held+invested>after*.10+1e-8||gross+invested>after*.50+1e-8)
   throw Error('0050 反彈部位不得超過淨值 10%，加碼後總水位不得超過 50%');
 }else{
  const target=fill.rebound_terms.target;
  if(!positive(target)||!positive(p?.mark))throw Error('無法核對 0050 減碼水位');
  const excess=Math.max(0,gross-nav*target/100);
  const qty=1000*Math.ceil(excess/(1000*p.mark)-1e-9);
  if(fill.shares>qty)throw Error('實際超額水位不足，請重新核對 0050 減碼數量');
 }
}
