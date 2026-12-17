import {checkReboundFill,tradeInput,reboundSpend} from './rebound-fills.mjs';
// Track actual fills against an immutable plan, without treating estimates as fills.
export function remainingOrders(plan,fills){
 const groups=new Map();
 for(const o of plan.orders){const k=o.side+':'+o.ticker;const g=groups.get(k)||{...o,shares:0,gross:0};g.shares+=o.shares;g.gross+=o.gross;const detail=o.reason_detail||{code:o.reason};g.reason_details=[...(g.reason_details||[]),detail].filter((x,i,a)=>a.findIndex(y=>JSON.stringify(y)===JSON.stringify(x))===i);groups.set(k,g)}
 for(const f of fills){const g=groups.get(f.side+':'+f.ticker);
  if(g?.rebound===true&&(f.rebound!==true||f.source==='manual_buy'||f.source==='manual_sell'))continue;
  if(!g){if((f.source==='manual_sell'&&f.side==='sell')||(f.source==='manual_buy'&&f.side==='buy'))continue;throw Error('fill outside plan')}if(!Number.isSafeInteger(f.shares)||f.shares<=0)throw Error('invalid fill quantity');g.filled=(g.filled||0)+f.shares;g.actualGross=(g.actualGross||0)+f.shares*f.price;
  if(g.ticker==='00992A'&&g.rebound===true&&g.side==='buy')
   g.filledBudget=(g.filledBudget||0)+reboundSpend(f);
 }
 return [...groups.values()].map(g=>({...g,filled:g.filled||0,remaining:Math.max(0,g.shares-(g.filled||0)),excess:Math.max(0,(g.filled||0)-g.shares),averagePrice:g.filled?g.actualGross/g.filled:null}));
}
export function validatePlannedFill(plan,fills,fill){
 if(!fill||!Number.isSafeInteger(fill.shares)||fill.shares<=0)throw Error('invalid fill quantity');
 const row=remainingOrders(plan,fills).find(o=>o.ticker===fill.ticker&&o.side===fill.side);
 if(!row)throw Error('股票或交易方向不在原始計畫內');
 if(row.rebound===true){
  const actual=tradeInput(fill,{order:row});
  checkReboundFill({...actual,costs:fill.costs},fills);
 }
 return true;
}
