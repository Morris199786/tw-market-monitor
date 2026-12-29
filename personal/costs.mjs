import {normalizeTicker,etfTaxDefault} from './ticker.mjs';
// Account-specific trading costs; all rates stored as decimal fractions.
export const defaults=Object.freeze({discount:2.8,minFee:20,taxRate:.003,interestRate:.0625});
export function costs(v={}){
 const c={...defaults,...v};
 for(const [k,lo,hi] of [['discount',0,10],['minFee',0,1000],['taxRate',0,.01],['interestRate',0,.3]])if(typeof c[k]!=='number'||!Number.isFinite(c[k])||c[k]<lo||c[k]>hi)throw Error('交易成本設定超出範圍：'+k);
 return {discount:c.discount,minFee:c.minFee,taxRate:c.taxRate,interestRate:c.interestRate};
}
export function commission(g,c){c=costs(c);return g>0?Math.max(c.minFee,g*.001425*c.discount/10):0}
export const reboundTicker=t=>t==='0050'||t==='00992A';
export function normalizeFill(a,f){
 const c=costs(a.costs),g=f.shares*f.price,ticker=normalizeTicker(f.ticker);
 // The rebound ETF uses cash even on a margin account. Keep the account's stock tax
 // setting in the ledger so historic replay never changes its default.
 const etf=etfTaxDefault(ticker),dedicated=reboundTicker(ticker)&&f.rebound===true;
 if(dedicated&&f.principal!=null&&f.principal!==0)throw Error(f.ticker+' 反彈單僅能使用現金');
 const fee=f.fee??commission(g,c);
 const tax=dedicated?(f.side==='sell'?g*.001:0):f.tax??(f.side==='sell'?g*(etf ? .001 : c.taxRate):0);
 const principal=f.side==='buy'&&a.mode==='margin'&&!dedicated?(f.principal??g*.6):0;
 return {...f,ticker,fee,tax,principal,costs:c};
}
