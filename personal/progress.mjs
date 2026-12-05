// Track actual fills against an immutable plan, without treating estimates as fills.
export function remainingOrders(plan,fills){
 const groups=new Map();
 for(const o of plan.orders){const k=o.side+':'+o.ticker;const g=groups.get(k)||{...o,shares:0,gross:0};g.shares+=o.shares;g.gross+=o.gross;groups.set(k,g)}
 for(const f of fills){const g=groups.get(f.side+':'+f.ticker);if(!g)throw Error('fill outside plan');if(!Number.isSafeInteger(f.shares)||f.shares<=0)throw Error('invalid fill quantity');g.filled=(g.filled||0)+f.shares;g.actualGross=(g.actualGross||0)+f.shares*f.price;if(g.filled>g.shares)throw Error('fill exceeds plan')}
 return [...groups.values()].map(g=>({...g,filled:g.filled||0,remaining:g.shares-(g.filled||0),averagePrice:g.filled?g.actualGross/g.filled:null}));
}
export function validatePlannedFill(plan,fills,fill){
 if(!fill||!Number.isSafeInteger(fill.shares)||fill.shares<=0)throw Error('invalid fill quantity');
 const row=remainingOrders(plan,fills).find(o=>o.ticker===fill.ticker&&o.side===fill.side);
 if(!row||fill.shares>row.remaining)throw Error('成交數量超出原始計畫，請先核對券商紀錄');
 return true;
}
