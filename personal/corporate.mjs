// Reconstruct ex-date entitlements from actual executions, never closing holdings alone.
export function openingShares(positions,fills,session){
 const qty=new Map(positions.map(p=>[p.ticker,p.shares]));
 for(const f of fills){
  if(f.session!==session||!Number.isSafeInteger(f.shares)||f.shares<=0||!['buy','sell'].includes(f.side))throw Error('invalid entitlement fill');
  qty.set(f.ticker,(qty.get(f.ticker)||0)+(f.side==='sell'?f.shares:-f.shares));
 }
 for(const [k,v] of qty)if(!Number.isSafeInteger(v)||v<0)throw Error('unresolved opening shares '+k);
 return Object.fromEntries([...qty].filter(([k,v])=>v>0));
}
// Cash-only corporate action: exact verified terms and broker-confirmed payment.
// Split, stock dividend, reduction and other events require separate reconciliation.
export function cashEntitlement(account,event,shares){
 const a=structuredClone(account);
 if(event.kind!=='cash'||!Number.isSafeInteger(shares)||shares<=0||!Number.isFinite(event.cashPerShare)||event.cashPerShare<=0||!/^\d{4}-\d{2}-\d{2}$/.test(event.session)||!/^\d{4}-\d{2}-\d{2}$/.test(event.payDate)||event.payDate<event.session||event.verified!==true)throw Error('unverified dividend terms');
 if(a.mode!=='cash')throw Error('margin dividend requires broker reconciliation');
 a.claims??=[];
 const id=event.ticker+':'+event.session;
 if(a.claims.some(c=>c.id===id))return a;
 const amount=shares*event.cashPerShare;
 a.claims.push({id,ticker:event.ticker,session:event.session,payDate:event.payDate,shares,amount,status:'receivable'});
 a.receivables=(a.receivables||0)+amount;
 const p=a.positions.find(p=>p.ticker===event.ticker);
 if(p&&p.entry_date<event.session){
  if(p.entry_adjusted<=event.cashPerShare)throw Error('invalid adjusted entry');
  p.entry_adjusted-=event.cashPerShare;
 }
 return a;
}
