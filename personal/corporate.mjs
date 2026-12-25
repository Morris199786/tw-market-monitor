import {reboundTicker} from './costs.mjs';
import {rightsOnly} from './exchange-events.mjs';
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
 if(a.mode!=='cash'&&!(reboundTicker(event.ticker)&&event.cashRebound===true))throw Error('margin dividend requires broker reconciliation');
 a.claims??=[];
 const id=event.ticker+':'+event.session;
 if(a.claims.some(c=>c.id===id))return a;
 const amount=shares*event.cashPerShare;
 a.claims.push({id,ticker:event.ticker,session:event.session,payDate:event.payDate,shares,amount,status:'receivable'});
 a.receivables=(a.receivables||0)+amount;
 const p=a.positions.find(p=>p.ticker===event.ticker);
 if(p&&p.entry_date<event.session){
  if(!(event.reference>0&&event.previousClose>=event.reference))throw Error('invalid adjusted entry');
  p.entry_adjusted*=event.reference/event.previousClose;
 }
 return a;
}

// Only broker-confirmed terms may resolve a detected cash-dividend anomaly.
// No inference of dividend amount from the price difference alone.
export function prepareCorporateClose(account,fills,evidence,terms=[]){
 const session=evidence.session,opening=openingShares(account.positions,fills,session),quotes={};
 let a=structuredClone(account);
 if(!Array.isArray(terms)||terms.length>20)throw Error('invalid corporate action terms');
 const used=new Set();
 for(const [ticker,shares] of Object.entries(opening)){
  const q=evidence.quotes[ticker];
  if(!q||typeof q.corporateAction!=='boolean')throw Error('缺少期初持股官方參考價 '+ticker);
  // Optional subscriptions are not dividends. Do not create shares, debit
  // cash, or infer any participation from an exchange reference reset.
  if(!q.corporateAction||rightsOnly(ticker,session,q))continue;
  const e=terms.find(x=>x.ticker===ticker);
  // Include ex-date full sales when checking the cash-only ETF sleeve.
  const cashRebound=reboundTicker(ticker)&&(
   a.positions.some(p=>p.ticker===ticker&&p.rebound===true&&p.principal===0)||
   fills.some(f=>f.ticker===ticker&&f.side==='sell'&&f.rebound===true));
  if(!e||e.brokerConfirmed!==true||e.kind!=='cash'||(a.mode!=='cash'&&!cashRebound))throw Error('需核對公司行動 '+ticker+'，請確認券商現金股利條款；其他類型暫停結算');
  if(!Number.isFinite(e.cashPerShare)||Math.abs(q.previousClose-e.cashPerShare-q.reference)>Math.max(.011,q.previousClose*.00001))throw Error('股利與交易所參考價不符 '+ticker);
  a=cashEntitlement(a,{...e,session,cashRebound,verified:true,reference:q.reference,previousClose:q.previousClose},shares);
  used.add(ticker);
 }
 if(terms.some(e=>!used.has(e.ticker))||used.size!==terms.length)throw Error('多餘或重複的公司行動條款');
 for(const p of a.positions){
  const q=evidence.quotes[p.ticker];
  if(!q||typeof q.corporateAction!=='boolean')throw Error('缺少官方收盤價 '+p.ticker);
  if(q.corporateAction&&opening[p.ticker]&&!used.has(p.ticker)&&!rightsOnly(p.ticker,session,q))throw Error('未核對公司行動 '+p.ticker);
  quotes[p.ticker]={...q,corporateAction:false};
 }
 return {account:a,quotes,opening};
}
export function receiveDividend(account,claimId,amount,day){
 const a=structuredClone(account),c=(a.claims||[]).find(c=>c.id===claimId);
 if(!c||c.status!=='receivable'||day<c.payDate||!Number.isFinite(amount)||amount<0||amount>c.amount+.01)throw Error('invalid or already settled dividend receipt');
 a.receivables-=c.amount;a.cash+=amount;
 c.status='paid';c.received=amount;c.receivedDate=day;
 a.revision++;return a;
}
