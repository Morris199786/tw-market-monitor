// Pure primitives for account-wide manual-position management.
// Accounting integration must preserve broker-level totals and historical attribution.
export const managementEnabled=a=>a.manualManagement!==false;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const fields=['shares','cost_basis','principal','interest'];
const sum=(a,b)=>a+b;
export function splitPosition(p){
 const independent=p.independent||{shares:0,cost_basis:0,principal:0,interest:0};
 for(const k of fields)if(!finite(p[k])||!finite(independent[k])||independent[k]<0||independent[k]>p[k]+1e-7)throw Error('invalid position allocation '+k);
 if(!Number.isSafeInteger(independent.shares)||!Number.isSafeInteger(p.shares))throw Error('invalid allocated shares');
 const managed=Object.fromEntries(fields.map(k=>[k,p[k]-independent[k]]));
 return {managed:{...managed,ticker:p.ticker,mark:p.mark},independent:{...independent,ticker:p.ticker,mark:p.mark}};
}
export function splitSale(p,shares,source,enabled){
 if(!Number.isSafeInteger(shares)||shares<=0||shares>p.shares)throw Error('invalid allocated sale');
 const {managed,independent}=splitPosition(p);
 // Model executions may sell only model-managed quantity when exclusion is enabled.
 const independentFirst=source==='manual_sell'&&!enabled;
 const first=independentFirst?independent:managed,second=independentFirst?managed:independent;
 if(!enabled&&source!=='manual_sell'&&shares>managed.shares)throw Error('model sale would consume independent shares');
 const take=(part,n)=>Object.fromEntries(fields.map(k=>[k,k==='shares'?n:part.shares?part[k]*n/part.shares:0]));
 const n=Math.min(shares,first.shares),a=take(first,n),b=take(second,shares-n);
 return independentFirst?{managed:b,independent:a}:{managed:a,independent:b};
}
export function positionPnl(p){return p.shares*p.mark-p.cost_basis-p.interest;}
export function attributionAtMark(p){const {managed,independent}=splitPosition(p);return {managed:positionPnl(managed),independent:positionPnl(independent)};}
export function transferAtMark(p,enabled,previousEnabled){
 const {independent}=attributionAtMark(p);
 // Offset the change in attributed unrealized P/L; no real cash or cost changes.
 const moved=enabled===previousEnabled?0:enabled?independent:-independent;
 return {modelOffset:-moved,manualOffset:moved};
}
export function independentExposure(positions){
 return positions.map(p=>splitPosition(p).independent).reduce((a,p)=>({stock:a.stock+p.shares*p.mark,debt:a.debt+p.principal,interest:a.interest+p.interest}),{stock:0,debt:0,interest:0});
}
export function assertAllocation(p){
 const parts=splitPosition(p);
 for(const k of fields)if(Math.abs(parts.managed[k]+parts.independent[k]-p[k])>1e-6)throw Error('allocation mismatch '+k);
 return true;
}
