import {validTicker} from './ticker.mjs';
import {sessionUnits,suspension} from './exchange-events.mjs';
import {costs,normalizeFill,reboundTicker} from './costs.mjs';
import {checkReboundFill,checkExposure} from './rebound-fills.mjs';
const positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
const nonnegative=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
export function initial(mode,capital){
 if(!['cash','margin'].includes(mode)||!positive(capital))throw Error('invalid initial capital');
 return {mode,initialCapital:capital,cash:capital,positions:[],receivables:0,contributions:capital,realized:0,revision:0};
}
// Pure transition. Caller commits ledger row and account revision atomically.
export function applyFill(account,fill,prior,replaying=false){
 fill=normalizeFill(account,fill);
 if(suspension(fill.ticker,fill.session))throw Error(fill.ticker+' 當日暫停交易，請核對成交日期。');
 account=sessionUnits(account,fill.session);
 const priorFills=prior??(account.editDay?.events||[]).filter(x=>x.kind==='fill'&&!x.deleted).map(x=>x.fill);
 const a=structuredClone(account),{ticker,side,shares,price,session}=fill;
 if(!validTicker(ticker)||(ticker==='00992A'&&fill.rebound!==true)||!['buy','sell'].includes(side)||!Number.isSafeInteger(shares)||shares<=0||!positive(price)||!/^\d{4}-\d{2}-\d{2}$/.test(session))throw Error('invalid fill');
 if(a.last_close&&session<=a.last_close)throw Error('session already settled');
 const gross=shares*price,commission=fill.fee,tax=fill.tax;
 if(!nonnegative(commission)||!nonnegative(tax)||(side==='buy'&&tax!==0))throw Error('invalid costs');
 let p=a.positions.find(x=>x.ticker===ticker);
 const rebound=fill.rebound===true;
 if(p&&rebound!==(p.rebound===true))throw Error(ticker+' 反彈部位不可與既有持股混用');
 if(rebound){
  checkReboundFill(fill,priorFills);
  if(side==='buy'&&ticker==='00992A'){
   if(fill.rebound_terms.lot!==(a.mode==='cash'?100:1000))throw Error('00992A 買入單位與帳戶不符');
   if(a.positions.some(x=>x.rebound===true&&x.ticker!==ticker))throw Error('已有其他反彈部位');
   if(p&&p.rebound_trigger!==fill.rebound_trigger)throw Error('00992A 觸發條件不一致');
  }
  checkExposure(a,fill);
  if(p&&(p.rebound_date!==fill.rebound_date||p.rebound_low!==fill.rebound_low||
    p.principal!==0||p.interest!==0))throw Error(ticker+' 持股與原始訊號不符');
 }
 if(side==='buy'){
  if(reboundTicker(ticker)&&!rebound&&!replaying&&fill.source!=='manual_buy')
   throw Error(ticker+' 需選擇自主買入或使用已鎖定反彈計畫');
  if(a.mode==='margin'&&shares%1000&&!(ticker==='00992A'&&rebound&&fill.broker_fill===true))throw Error('margin whole lots');
  if(p&&p.entry_date!==session&&fill.source!=='manual_buy'){
   const day=fill.tailTopUpDay;
   if(!day||day!==p.entry_date||day!==a.last_close||a.tailPurchases?.execution!==session||p.rebound||
      a.tailPurchases?.day!==day||!a.tailPurchases.purchases.some(x=>x.ticker===ticker))
    throw Error('existing position requires reconciliation');
  }
  if(!rebound&&fill.source!=='manual_buy'&&!p&&a.positions.filter(x=>x.rebound!==true).length>=(a.mode==='cash'?10:6))throw Error('持股檔數已達上限');
  const principal=a.mode==='margin'?fill.principal:0;
  if(!nonnegative(principal)||principal>gross||gross-principal+commission>a.cash+1e-8)throw Error('cash or principal invalid');
  a.cash-=gross-principal+commission;
  if(!p){p={ticker,shares:0,entry_date:session,entry_adjusted:price,mark:price,principal:0,interest:0,cost_basis:0,tactical:fill.tactical===true,...(rebound?{rebound:true,rebound_low:fill.rebound_low,rebound_date:fill.rebound_date}: {})};a.positions.push(p)}
  if(p.interest_through&&p.interest_through!==session&&a.mode==='margin'){const days=(Date.parse(session+'T00:00:00Z')-Date.parse(p.interest_through+'T00:00:00Z'))/86400000;if(!Number.isFinite(days)||days<0)throw Error('invalid interest date');p.interest+=p.principal*costs(a.costs).interestRate*days/365;}
  p.interest_through=session;
  p.entry_adjusted=(p.entry_adjusted*p.shares+price*shares)/(p.shares+shares);
  if(rebound&&ticker==='00992A'){
   // Preserve the true weighted execution price across dividends, edits and partial exits.
   p.entry_price=p.entry_adjusted;
   p.rebound_trigger=fill.rebound_trigger;
   p.rebound_terms=structuredClone(fill.rebound_terms);
  }
  p.shares+=shares;p.cost_basis+=gross+commission;p.principal+=principal;p.mark=price;
 }else{
  if(!p||shares>p.shares)throw Error('oversell');
  const from=p.interest_through||p.entry_date;
  const days=(Date.parse(session+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000;
  if(!Number.isFinite(days)||days<0)throw Error('invalid interest date');
  if(a.mode==='margin')p.interest+=p.principal*costs(a.costs).interestRate*days/365;
  p.interest_through=session;
  const f=shares/p.shares,pr=p.principal*f,it=p.interest*f,basis=p.cost_basis*f;
  a.cash+=gross-commission-tax-pr-it;a.realized+=gross-commission-tax-it-basis;
  p.shares-=shares;p.principal-=pr;p.interest-=it;p.cost_basis-=basis;p.mark=price;
  if(!p.shares)a.positions=a.positions.filter(x=>x!==p);
 }
 if(a.cash<-.01)throw Error('cash deficit: reconcile broker statement');
 a.revision++;return a;
}
export function cashFlow(account,amount){
 if(typeof amount!=='number'||!Number.isFinite(amount)||amount===0||account.cash+amount<0)throw Error('invalid cash flow');
 return {...account,cash:account.cash+amount,contributions:account.contributions+amount,revision:account.revision+1};
}
