import {commission,costs} from './costs.mjs';

const positive=x=>Number.isFinite(x)&&x>0;
const iso=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d);
const manual=source=>source==='manual_sell'||source==='manual_buy';

// Accept trade facts only. Never trust a rebound tag, budget, stop, signal
// date, or tactical allocation supplied by an HTTP client.
export function tradeInput(input,{order,position,original}={}){
 const {side,ticker,price,shares,session,principal,fee,tax}=input;
 if(typeof ticker!=='string')throw Error('股票代號格式不正確');
 const source=original?original.source:order?undefined:input.source;
 const f={side,ticker,price,shares,session,principal,fee,tax,source,
  tactical:side==='buy'&&(original||order)?.tactical===true};
 if(original&&(original.ticker==='0050'||ticker==='0050')&&
   (ticker!==original.ticker||side!==original.side||session!==original.session))
  throw Error('0050 更正僅限原成交的價格及數量');
 if(ticker!=='0050')return f;
 const trusted=original||order||(side==='sell'?position:null);
 if(side==='buy'&&!original){
  if(source==='manual_buy'){
   // The API separately checks manual tracking. An independent buy can
   // never adopt a signal's conditional terms or merge into its position.
   if(input.rebound===true||position?.rebound===true)
    throw Error('自主買入不得使用 0050 反彈標記或混入反彈部位');
   return f;
  }
  if(!order||order.rebound!==true||order.reason!=='rebound_buy')
   throw Error('0050 反彈買入需有已鎖定計畫');
 }
 // Preserve pre-existing manual 0050 trades and their historical funding.
 if(trusted?.rebound!==true){
  if(order?.rebound===true)throw Error('0050 計畫與原成交不符');
  return f;
 }
 if(side==='buy'&&manual(source))throw Error('0050 不可自主加碼');
 const terms=original?.rebound_terms??(order?{
  shares:order.shares,budget:order.reason_detail?.budget,ceiling:order.reason_detail?.ceiling,
  reason:order.reason,target:order.reason_detail?.target
 }:null);
 return {...f,rebound:true,tactical:false,rebound_date:trusted.rebound_date,
  rebound_low:trusted.rebound_low,rebound_terms:terms,
  ...(side==='buy'?{index_open:original?.index_open??input.index_open}:{})};
}

export function checkReboundFill(f,prior=[]){
 if(f.rebound!==true)return;
 if(f.ticker!=='0050'||!(f.side==='buy'||f.side==='sell')||
    !iso(f.rebound_date)||!iso(f.session)||f.rebound_date>=f.session||
    !positive(f.rebound_low)||!positive(f.price)||!Number.isSafeInteger(f.shares)||f.shares<=0||
    (f.principal??0)!==0||f.tactical===true)
  throw Error('0050 反彈單資料不完整或含融資');
 if(f.side==='sell'&&f.source==='manual_sell')return;
 const t=f.rebound_terms;
 const matches=prior.filter(x=>x.ticker==='0050'&&x.rebound===true&&!manual(x.source)&&
   x.session===f.session&&x.side===f.side);
 const used=matches.reduce((sum,x)=>sum+x.shares,0);
 if(!Number.isSafeInteger(t?.shares)||t.shares<=0||used+f.shares>t.shares)
  throw Error('0050 累計成交股數超出原計畫');
 if(f.side==='sell')return;
 if(f.source==='manual_buy'||f.shares%1000!==0)throw Error('0050 反彈買入限整張');
 if(!positive(t.ceiling)||!positive(f.index_open)||f.index_open<f.rebound_low||
    f.index_open>t.ceiling||matches.some(x=>x.index_open!==f.index_open))
  throw Error('加權指數開盤點位不符反彈買入條件');
 const spent=[...matches,f].reduce((sum,x)=>{
  const gross=x.shares*x.price;
  const minimum=commission(gross,costs(x.costs));
  return sum+gross+Math.max(x.fee??minimum,minimum);
 },0);
 if(!positive(t.budget)||!positive(spent)||spent>t.budget+1e-8)
  throw Error('0050 累計成交金額含手續費超出反彈預算');
}

// Apply the same caps to actual executions as to previews. Use the latest
// reported marks and filled positions only, never hypothetical proceeds.
export function checkExposure(account,fill){
 const p=account.positions.find(x=>x.ticker==='0050');
 const buy=fill.side==='buy';
 if(!buy&&fill.rebound_terms?.reason!=='rebound_trim')return;
 const gross=account.positions.reduce((n,x)=>n+x.shares*x.mark,0);
 const liabilities=account.positions.reduce((n,x)=>n+x.principal+x.interest,0);
 const nav=account.cash+gross+(account.receivables||0)-liabilities;
 if(!positive(nav))throw Error('無法核對 0050 水位');
 const held=(p?.shares||0)*(p?.mark||0);
 if(buy){
  const invested=fill.shares*fill.price;
  const after=nav-fill.fee;
  if(invested+fill.fee>account.cash+1e-8)throw Error('0050 僅能使用實際剩餘現金');
  if(held+invested>after*.10+1e-8||gross+invested>after*.50+1e-8)
   throw Error('0050 反彈部位不得超過淨值 10%，加碼後總水位不得超過 50%');
 }else{
  const target=fill.rebound_terms.target;
  if(!positive(target)||!positive(p?.mark))throw Error('無法核對 0050 減碼水位');
  const excess=Math.max(0,gross-nav*target/100);
  const qty=1000*Math.ceil(excess/(1000*p.mark)-1e-9);
  if(fill.shares>qty)throw Error('實際超額水位不足，請重新核對 0050 減碼數量');
 }
}
