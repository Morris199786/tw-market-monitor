// Account-specific trading costs; all rates stored as decimal fractions.
export const defaults=Object.freeze({discount:2.8,minFee:20,taxRate:.003,interestRate:.0625});
export function costs(v={}){
 const c={...defaults,...v};
 for(const [k,lo,hi] of [['discount',0,10],['minFee',0,1000],['taxRate',0,.01],['interestRate',0,.3]])if(typeof c[k]!=='number'||!Number.isFinite(c[k])||c[k]<lo||c[k]>hi)throw Error('交易成本設定超出範圍：'+k);
 return {discount:c.discount,minFee:c.minFee,taxRate:c.taxRate,interestRate:c.interestRate};
}
export function commission(g,c){c=costs(c);return g>0?Math.max(c.minFee,g*.001425*c.discount/10):0}
export function normalizeFill(a,f){
 const c=costs(a.costs),g=f.shares*f.price;
 return {...f,fee:f.fee??commission(g,c),tax:f.tax??(f.side==='sell'?g*c.taxRate:0),principal:f.side==='buy'&&a.mode==='margin'?(f.principal??g*.6):0,costs:c};
}
