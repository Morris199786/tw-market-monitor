import {costs,commission} from './costs.mjs';
// Deterministic personal M7 planning; no orders or external side effects.
export const fee=g=>g>0?Math.max(20,g*.000399):0;
export function risk(scores,mode){
 let active=false,good=0,w=100;
 for(const s of scores){
  if(!Number.isFinite(s))throw Error("invalid score");
  if(s>=70){active=true;good=0}else if(active){good=s<50?good+1:0;if(good>=3)active=false}
  const g=active?25:mode==="cash"?100-20*Math.max(0,Math.min(1,(s-40)/30)):100+100*Math.max(0,Math.min(1,(55-s)/20));
  w=Math.min(g,w+(mode==="cash"?50:25));
 }
 return {target:w,defensive:active,confirmation:good};
}
export function plan(account,signal){
 const mode=account.mode,cost=costs(account.costs),fee=g=>commission(g,cost),rate=.001425*cost.discount/10;
 if(!["cash","margin"].includes(mode))throw Error("invalid mode");
 const lot=mode==="cash"?1:1000,finance=mode==="cash"?0:.6;
 let cash=Number(account.cash),positions=new Map(),orders=[],excluded=new Set();
 if(!Number.isFinite(cash)||cash<0)throw Error("invalid cash");
 if(!signal.date||!Array.isArray(signal.scores)||!signal.scores.length||!signal.stocks)throw Error("missing market signal");
 const {target,defensive,confirmation}=risk(signal.scores,mode),score=signal.scores.at(-1);
 const stocks=signal.stocks;
 for(const p of account.positions||[]){
  if(positions.has(p.ticker)||!Number.isInteger(p.shares)||p.shares<=0||!(p.entry_adjusted>0)||!(stocks[p.ticker]?.close>0))throw Error("position data missing");
  const principal=Number(p.principal||0),interest=Number(p.interest||0);
  if(!Number.isFinite(principal)||!Number.isFinite(interest)||principal<0||interest<0||(mode==="cash"&&(principal||interest)))throw Error("invalid liability");
  positions.set(p.ticker,{...p,principal,interest,mark:stocks[p.ticker].close});
 }
 const ranked=Object.keys(stocks).filter(k=>stocks[k].eligible&&Number.isFinite(stocks[k].score)).sort((a,b)=>stocks[b].score-stocks[a].score||a.localeCompare(b));
 const rank=new Map(ranked.map((k,i)=>[k,i]));
 const stopped=new Set(),keep=[];
 for(const [k,p] of positions){
  const s=stocks[k];
  if(s.close<p.entry_adjusted*.85){stopped.add(k);continue}
  if(ranked.slice(0,5).includes(k)||(s.valid===true&&s.near_high>=.775&&s.relative15===true))keep.push(k);
 }
 keep.sort((a,b)=>(rank.get(a)??999999)-(rank.get(b)??999999)||a.localeCompare(b));
 const desired=new Set([...keep,...ranked.filter(k=>!keep.includes(k)&&!stopped.has(k))].slice(0,5));
 const mv=()=>[...positions.values()].reduce((s,p)=>s+p.shares*p.mark,0);
 const debt=()=>[...positions.values()].reduce((s,p)=>s+p.principal,0);
 const interest=()=>[...positions.values()].reduce((s,p)=>s+p.interest,0);
 const recv=Number(account.receivables||0);
 if(!Number.isFinite(recv)||recv<0)throw Error("invalid receivables");
 const eq=()=>cash+mv()+recv-debt()-interest();
 const ratio=()=>debt()>0?mv()/debt():Infinity;
 const sell=(k,q,reason)=>{
  let p=positions.get(k);if(!p||q<=0||stocks[k].sellable===false)return;
  q=Math.min(q,p.shares);const f=q/p.shares,g=q*p.mark,c=fee(g),tax=g*cost.taxRate,pr=p.principal*f,it=p.interest*f;
  cash+=g-c-tax-pr-it;
  orders.push({ticker:k,name:stocks[k].name,side:"sell",shares:q,price:p.mark,gross:g,fee:c,tax,principal:pr,interest:it,reason});
  if(q===p.shares)positions.delete(k);else{p.shares-=q;p.principal-=pr;p.interest-=it;}
 };
 if(eq()<=0)throw Error("nonpositive equity");
 const before={equity:eq(),cash,stock:mv(),debt:debt()};
 const prior=ratio();
 for(const k of [...positions.keys()].sort())if(!desired.has(k))sell(k,positions.get(k).shares,stopped.has(k)?"stop":"exit");
 const weak=()=>[...positions.keys()].sort((a,b)=>(rank.get(b)??999999)-(rank.get(a)??999999)||b.localeCompare(a));
 if(mode==="margin"&&(prior<1.2||cash<0)){
  for(const k of weak()){if(ratio()>=1.2&&cash>=0)break;if(positions.get(k).principal>0){sell(k,positions.get(k).shares,"maintenance");excluded.add(k)}}
 }
 const e=target/100;
 if(eq()>0&&score>=(mode==="cash"?40:55)&&mv()>eq()*(e+.4)){
  let f=1-eq()*e/mv();
  for(const [k,p] of [...positions]){sell(k,Math.floor(p.shares*f/lot+1e-9)*lot,"market_trim");excluded.add(k)}
 }
 if(mode==="margin"){
  if(eq()>0&&mv()>2.5*eq()){
   const f=Math.min(1,(mv()-2.5*eq())/(mv()*(1-2.5*(cost.taxRate+rate))));
   for(const [k,p] of [...positions]){sell(k,Math.ceil(p.shares*f/lot-1e-9)*lot,"opening_cap");excluded.add(k)}
  }
  for(const k of weak()){
   if(mv()<=2.5*eq()+1e-8)break;
   const p=positions.get(k);
   sell(k,Math.ceil(Math.max(0,(mv()-2.5*eq())/(p.mark*(1-2.5*(cost.taxRate+rate))))/lot-1e-9)*lot,"opening_cap");excluded.add(k)
  }
 }
 const candidates=[...desired].sort().filter(k=>!positions.has(k)&&!excluded.has(k)&&stocks[k].buyable!==false&&stocks[k].close>0).slice(0,Math.max(0,5-positions.size));
 if(eq()<=0||cash<-.01)throw Error("cash or equity risk unresolved");
 let room=Math.max(0,eq()*e-mv());
 if(mode==="margin")room=Math.min(room,Math.max(0,(2.5*eq()-mv())/(1+2.5*rate)));
 let lo=0,hi=candidates.length&&ratio()>=1.2?Math.min(eq()*e/5,room/candidates.length):0;
 const budget=cash;
 for(let i=0;i<40;i++){const mid=(lo+hi)/2;if(candidates.length*(mid*(1-finance)+fee(mid))<=budget)lo=mid;else hi=mid}
 for(const k of candidates){
  const p=stocks[k].close;let q=Math.floor(lo/p/lot+1e-9)*lot;
  while(q>0&&(q*p*(1-finance)+fee(q*p)>cash+1e-8||(mode==="margin"&&mv()+q*p>2.5*(eq()-fee(q*p))+1e-8)))q-=lot;
  if(q<=0)continue;
  const g=q*p,c=fee(g);cash-=g*(1-finance)+c;
  positions.set(k,{ticker:k,shares:q,mark:p,entry_adjusted:p,principal:g*finance,interest:0});
  orders.push({ticker:k,name:stocks[k].name,side:"buy",shares:q,price:p,gross:g,fee:c,tax:0,principal:g*finance,interest:0,reason:"entry"});
 }
 return {signal_date:signal.date,mode,score,target,defensive,confirmation,before,orders,projected:{cash,equity:eq(),stock:mv(),debt:debt(),exposure:mv()/eq()*100},desired:[...desired],price_basis:"prior close estimate; recalculate at execution"};
}
