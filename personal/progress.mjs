import {checkReboundFill,tradeInput,reboundSpend} from './rebound-fills.mjs';
import {costs} from './costs.mjs';

// Quantity at the ceiling is a separate quote. It must never change the
// frozen share count used to reconcile executions at other prices.
export function maxAtLimit(o,settings){
 const {shares_at_limit:cap}=o.reason_detail||{},limit=o.limit_price;
 if(!Number.isFinite(limit)||limit<=0||!Number.isSafeInteger(cap)||cap<0||
    !Number.isSafeInteger(o.remaining)||o.remaining<0)return null;
 if(!o.filled&&!o.reason_detail.lot)return Math.min(o.remaining,cap);
 return sharesAtPrice(o,limit,settings);
}

// A form suggestion at the exchange open, never a validation rule for fills.
export function sharesAtPrice(o,price,settings){
 const {lot,budget,shares_at_limit:cap}=o.reason_detail||{};
 if(!Number.isFinite(price)||price<=0||!Number.isSafeInteger(o.remaining)||o.remaining<0||
    ![100,1000].includes(lot)||!Number.isFinite(budget)||budget<=0||
    (o.filled&&!(Number.isFinite(o.filledBudget)&&o.filledBudget>0)))return null;
 const ceiling=price===o.limit_price&&Number.isSafeInteger(cap)&&cap>=0?Math.min(o.remaining,cap):o.remaining;
 const left=Math.max(0,budget-(o.filledBudget||0)),c=costs(settings);
 const gross=Math.max(0,Math.min(left-c.minFee,left/(1+.001425*c.discount/10)));
 return lot*Math.floor(Math.min(ceiling,(gross+1e-8)/price)/lot);
}

// Track actual fills against an immutable plan, without treating estimates as fills.
export function remainingOrders(plan,fills,settings){
 const groups=new Map();
 for(const o of plan.orders){const k=o.side+':'+o.ticker;const g=groups.get(k)||{...o,shares:0,gross:0};g.shares+=o.shares;g.gross+=o.gross;const detail=o.reason_detail||{code:o.reason};g.reason_details=[...(g.reason_details||[]),detail].filter((x,i,a)=>a.findIndex(y=>JSON.stringify(y)===JSON.stringify(x))===i);groups.set(k,g)}
 for(const f of fills){const g=groups.get(f.side+':'+f.ticker);
  if(g?.rebound===true&&(f.rebound!==true||f.source==='manual_buy'||f.source==='manual_sell'))continue;
  if(!g){if((f.source==='manual_sell'&&f.side==='sell')||(f.source==='manual_buy'&&f.side==='buy'))continue;throw Error('fill outside plan')}if(!Number.isSafeInteger(f.shares)||f.shares<=0)throw Error('invalid fill quantity');g.filled=(g.filled||0)+f.shares;g.actualGross=(g.actualGross||0)+f.shares*f.price;
  if(g.ticker==='00992A'&&g.rebound===true&&g.side==='buy')
   g.filledBudget=(g.filledBudget||0)+reboundSpend(f);
 }
 return [...groups.values()].map(g=>{
  const row={...g,filled:g.filled||0,remaining:Math.max(0,g.shares-(g.filled||0)),excess:Math.max(0,(g.filled||0)-g.shares),averagePrice:g.filled?g.actualGross/g.filled:null};
  if(g.ticker==='00992A'&&g.rebound===true&&g.side==='buy'){
   row.max_at_limit=maxAtLimit(row,settings);
   row.budget_exhausted=g.filledBudget>=g.reason_detail?.budget;
  }
  return row;
 });
}
export function validatePlannedFill(plan,fills,fill,{brokerFill=false}={}){
 if(!fill||!Number.isSafeInteger(fill.shares)||fill.shares<=0)throw Error('invalid fill quantity');
 const row=remainingOrders(plan,fills).find(o=>o.ticker===fill.ticker&&o.side===fill.side);
 if(!row)throw Error('股票或交易方向不在原始計畫內');
 if(row.rebound===true){
  const actual=tradeInput(fill,{order:row,brokerFill});
  checkReboundFill({...actual,costs:fill.costs},fills);
 }
 return true;
}
