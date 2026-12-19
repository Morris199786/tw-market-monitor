// One execution session only. A preview/read is never evidence of a trade.
import {costs,commission} from './costs.mjs';

const stock=f=>/^[1-9]\d{3,5}$/.test(f.ticker)&&!f.rebound;
const positive=x=>Number.isFinite(x)&&x>0;

// Called only after reconciliation with actual fills and official close prices.
// Rebuild from effective fills so corrections and deletions cannot leave a credit.
export function settledTail(account,day,fills){
  if(!fills?.some(f=>f.tailReplacement===true))return;
  const trades=fills.filter(f=>f.session===day&&stock(f));
  const exits=new Set(trades.filter(f=>f.side==='sell'&&!account.positions.some(p=>p.ticker===f.ticker)).map(f=>f.ticker));
  const purchases=[];
  for(const p of account.positions){
    if(!stock(p)||p.entry_date!==day||p.tactical)continue;
    const reports=trades.filter(f=>f.ticker===p.ticker);
    if(!reports.length||reports.some(f=>f.side!=='buy'||f.source!=='manual_buy'||f.tailReplacement!==true))continue;
    const shares=reports.reduce((a,f)=>a+f.shares,0);
    const paid=reports.reduce((a,f)=>a+f.shares*f.price,0);
    const cash=reports.reduce((a,f)=>a+f.shares*f.price+f.fee-(f.principal||0),0);
    if(shares!==p.shares||!positive(paid)||!Number.isFinite(cash)||cash<0)continue;
    purchases.push({ticker:p.ticker,shares,paid,cash});
  }
  if(purchases.length&&purchases.length<=exits.size)return {day,purchases};
}

// First run the unmodified planner on the real holdings. Only a retained core
// stock can receive a top-up. A second, isolated replay without the tagged fills
// supplies an upper bound, never a substitute for the current plan.
export function withTailTopUps(account,signal,reserved,calculate){
  const actual=calculate(account,signal,reserved);
  const tag=account.tailPurchases;
  if(!tag||tag.day!==signal.date||account.last_close!==tag.day||
     account.pending_close||account.editDay?.events?.some(e=>e.kind==='fill'&&!e.deleted)||
     !Array.isArray(tag.purchases)||!tag.purchases.length||!(tag.execution>tag.day)||
     actual.unresolved.length||actual.orders.some(o=>['maintenance','opening_cap','market_trim','tactical_trim'].includes(o.reason)))return actual;
  try{
    const bought=new Map(tag.purchases.map(p=>[p.ticker,p]));
    const shadow={...account,cash:account.cash,positions:account.positions.filter(p=>!bought.has(p.ticker))};
    for(const [ticker,p] of bought){
      const held=account.positions.find(h=>h.ticker===ticker);
      if(held?.shares!==p.shares||held.entry_date!==tag.day||held.rebound||held.tactical||
         !positive(p.paid)||!Number.isFinite(p.cash)||p.cash<0)return actual;
      shadow.cash+=p.cash;
    }
    const baseline=calculate(shadow,signal,reserved);
    if(baseline.target!==actual.target||baseline.model_version!==actual.model_version)return actual;
    const c=costs(account.costs),margin=account.mode==='margin',lot=margin?1000:100;
    const projected={...actual.projected},extra=[];
    for(const order of baseline.orders){
      const {ticker,price}=order,paid=bought.get(ticker)?.paid;
      if(!paid||order.side!=='buy'||order.reason!=='entry'||order.tactical||!positive(price)||
         !actual.core.includes(ticker)||actual.orders.some(o=>o.ticker===ticker))continue;
      const hold=actual.holds.find(p=>p.ticker===ticker);
      if(!hold||!positive(hold.price))continue;
      const difference=order.gross-paid;
      const room=Math.min(difference,order.gross-hold.price*hold.shares,
        projected.equity*actual.target/100-projected.stock);
      if(!positive(room))continue;
      if(margin&&((account.prior_maintenance??Infinity)<1.2||
         (projected.debt>0&&projected.stock/projected.debt<1.2)))continue;
      let lo=0,hi=Math.floor((room+1e-8)/(lot*price));
      if(!Number.isSafeInteger(hi)||!Number.isSafeInteger(hi*lot))continue;
      while(lo<hi){
        const mid=lo+Math.ceil((hi-lo)/2),gross=mid*lot*price,fee=commission(gross,c);
        const ok=gross*(margin ? .4 : 1)+fee<=projected.cash+1e-8&&
          (!margin||projected.stock+reserved+gross<=2.5*(projected.equity-fee)+1e-8);
        if(ok)lo=mid;else hi=mid-1;
      }
      if(!lo)continue;
      const shares=lo*lot,gross=shares*price,fee=commission(gross,c),principal=margin?gross*.6:0;
      projected.stock+=gross;
      projected.debt+=principal;
      projected.cash-=gross-principal+fee;
      projected.equity-=fee;
      extra.push({...order,reason:'tail_topup',shares,gross,fee,principal,
        reason_detail:{code:'tail_topup',rank:order.reason_detail.rank,session:tag.day,
          target_gross:order.gross,paid_gross:paid,difference}});
    }
    if(!extra.length)return actual;
    projected.exposure=projected.stock/projected.equity*100;
    return {...actual,projected,orders:[...actual.orders,...extra],
      holds:actual.holds.filter(h=>!extra.some(o=>o.ticker===h.ticker))};
  }catch{
    // A failed counterfactual must not affect any of the ordinary orders.
    return actual;
  }
}
