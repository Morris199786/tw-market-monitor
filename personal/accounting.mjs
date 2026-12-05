import {costs} from './costs.mjs';
// Daily mark-to-market and time-weighted performance. No assumed fills.
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const iso=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'));
const days=(a,b)=>(Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000;
export function valuation(a){
 const stock=a.positions.reduce((s,p)=>s+p.shares*p.mark,0),debt=a.positions.reduce((s,p)=>s+p.principal,0),interest=a.positions.reduce((s,p)=>s+p.interest,0);
 const equity=a.cash+stock+(a.receivables||0)-debt-interest;
 if(![stock,debt,interest,equity].every(finite)||equity<=0)throw Error('invalid valuation');
 return {equity,stock,debt,interest,exposure:100*stock/equity,realized:a.realized,unrealized:a.positions.reduce((s,p)=>s+p.shares*p.mark-p.cost_basis-p.interest,0)};
}
export function settleClose(account,session,quotes,proof){
 if(!iso(session)||!proof||proof.session!==session||proof.complete!==true||proof.fillsReconciled!==true)throw Error('unverified settlement');
 const a=structuredClone(account);
 if(a.last_close===session)return a;
 if(a.last_close&&(!iso(a.last_close)||session<a.last_close||proof.previousSession!==a.last_close))throw Error('missing or out of order session');
 if(!a.last_close&&a.positions.some(p=>p.entry_date!==session))throw Error('opening holdings require baseline reconciliation');
 for(const p of a.positions){
  const q=quotes[p.ticker];
  if(!q||q.session!==session||!finite(q.close)||q.close<=0||q.corporateAction!==false)throw Error('missing quote or unresolved corporate action '+p.ticker);
  const from=p.interest_through||p.entry_date;
  if(!iso(from)||from>session)throw Error('interest date invalid');
  if(a.mode==='margin')p.interest+=p.principal*costs(a.costs).interestRate*days(from,session)/365;
  p.interest_through=session;p.mark=q.close;
 }
 const v=valuation(a),prior=a.performance||{unit:1,units:a.contributions,peak:1,mdd:0,curve:[]};
 if(!finite(prior.units)||prior.units<=0)throw Error('invalid performance units');
 const unit=v.equity/prior.units,peak=Math.max(prior.peak,unit),drawdown=unit/peak-1;
 const benchmarkBase=prior.benchmarkBase||(finite(proof.previousTaiex)&&proof.previousTaiex>0?proof.previousTaiex:null);
 const benchmarkReturn=benchmarkBase&&finite(proof.taiex)&&proof.taiex>0?100*(proof.taiex/benchmarkBase-1):null;
 a.performance={unit,units:prior.units,peak,benchmarkBase,mdd:Math.min(prior.mdd,drawdown),curve:[...prior.curve,{session,equity:v.equity,return:100*(unit-1),benchmarkReturn,taiex:proof.taiex??null,drawdown:100*drawdown,exposure:v.exposure,realized:v.realized,unrealized:v.unrealized}]};
 a.last_close=session;a.revision++;return a;
}
export function performanceFlow(account,amount){
 if(account.positions.length)throw Error('capital flow requires reconciled valuation');
 if(!finite(amount)||!amount||account.cash+amount<0)throw Error('invalid cash flow');
 const a=structuredClone(account),v=valuation(a),p=a.performance||{unit:1,units:a.contributions,peak:1,mdd:0,curve:[]};
 // Flows at the current reconciled valuation change units, not unit price.
 const unit=v.equity/p.units;
 if(!finite(unit)||unit<=0||p.units+amount/unit<=0)throw Error('invalid capital flow');
 a.cash+=amount;a.contributions+=amount;a.performance={...p,unit,units:p.units+amount/unit};a.revision++;return a;
}
