import {sessionUnits} from './exchange-events.mjs';
import {costs,commission} from './costs.mjs';
// Deterministic personal M7 planning; no orders or external side effects.
export const fee=g=>g>0?Math.max(20,g*.000399):0;
export function risk(scores,mode){
 let active=false,good=0,w=100,previousTarget=100,releaseIndex=-Infinity,index=-1;
 for(const s of scores){
  index++;previousTarget=w;
  if(!Number.isFinite(s))throw Error("invalid score");
  if(s>=70){active=true;good=0;releaseIndex=-Infinity}else if(active){good=s<50?good+1:0;if(good>=3){active=false;releaseIndex=index}}
  const g=active?25:mode==="cash"?100-20*Math.max(0,Math.min(1,(s-40)/30)):100+100*Math.max(0,Math.min(1,(55-s)/20));
  w=Math.min(g,w+(mode==="cash"?50:25));
 }
 return {target:w,defensive:active,confirmation:good,previousTarget,recoveryAge:index-releaseIndex};
}
import {overlay,trigger} from './rebound.mjs';
export function reboundTrigger(position,signal){return trigger(position,signal,risk)}
export function plan(account,signal){return overlay(sessionUnits(account,signal.date),signal,stockPlan,risk)}
import {withTailTopUps} from './tail-topup.mjs';
function stockPlan(account,signal,reservedExposure=0){
 return account.tailPurchases ? withTailTopUps(account,signal,reservedExposure,baseStockPlan)
   : baseStockPlan(account,signal,reservedExposure);
}
function baseStockPlan(account,signal,reservedExposure=0){
 const fh25=account.mode==="cash";
 if(fh25&&signal.cash_model!=="F-H2.5")throw Error("現金 F-H2.5 訊號尚未同步，禁止使用舊版策略");
 const mode=account.mode,cost=costs(account.costs),fee=g=>commission(g,cost),rate=.001425*cost.discount/10;
 if(!["cash","margin"].includes(mode))throw Error("invalid mode");
 // Only new orders and proportional trims are rounded. A full exit must
 // still clear odd balances from actual fills or corporate actions.
 const lot=fh25?100:1000,finance=mode==="cash"?0:.6;
 let cash=Number(account.cash),positions=new Map(),orders=[],excluded=new Set();
 if(!Number.isFinite(cash))throw Error("invalid cash");
 if(!signal.date||!Array.isArray(signal.scores)||!signal.scores.length||!signal.stocks)throw Error("missing market signal");
 const {target,defensive,confirmation,previousTarget,recoveryAge}=risk(signal.scores,mode),score=signal.scores.at(-1);
 // Display only: FZ14 red hysteresis and four-level thresholds.
 let market_level=0;for(const value of signal.scores)market_level=market_level===3&&value>=60?3:value>=65?3:value>=52?2:value>=38?1:0;
 const stocks=mode==='margin'&&signal.margin_stocks?signal.margin_stocks:signal.stocks;
 for(const p of account.positions||[]){
  if(positions.has(p.ticker)||!Number.isInteger(p.shares)||p.shares<=0||!(p.entry_adjusted>0)||!(stocks[p.ticker]?.close>0))throw Error("position data missing");
  const principal=Number(p.principal||0),interest=Number(p.interest||0);
  if(!Number.isFinite(principal)||!Number.isFinite(interest)||principal<0||interest<0||(mode==="cash"&&(principal||interest)))throw Error("invalid liability");
  positions.set(p.ticker,{...p,principal,interest,mark:stocks[p.ticker].close});
 }
 const ranked=Object.keys(stocks).filter(k=>stocks[k].eligible&&Number.isFinite(stocks[k].score)).sort((a,b)=>stocks[b].score-stocks[a].score||a.localeCompare(b));
 const rank=new Map(ranked.map((k,i)=>[k,i]));
 const full=signal.holding_rank_version==='R-full-v1';
 const strength=k=>Number.isFinite(stocks[k]?.hold_score)?stocks[k].hold_score:-Infinity;
 const strongest=(a,b)=>(strength(b)-strength(a))||a.localeCompare(b);
 const weakest=(a,b)=>strongest(b,a);
 const vc=mode==="margin"&&signal.margin_model==="VC-P2";
 if(vc&&ranked.some(k=>typeof stocks[k].vc_eligible!=="boolean"))throw Error("VC-P2 eligibility incomplete");
 const entryOK=k=>!vc||stocks[k].vc_eligible===true;
 // A paused position retains its capital and slot, but it is not ranked,
 // trimmed, sold for liquidity, or treated as an exit/re-entry candidate.
 const valuationHolds=[],frozen=new Set();
 let coreLimit=5,pausedExtras=0;
 const earlyStopped=new Set(),stopped=new Set(),keep=[],extras=new Set(),tacticalExit=new Set();
 for(const [k,p] of positions){
  const s=stocks[k];
  if(s.valuationOnly){
   frozen.add(k);
   if(p.tactical)pausedExtras++;else coreLimit=Math.max(0,coreLimit-1);
   valuationHolds.push({...s.valuationOnly,shares:p.shares});
   continue;
  }
  if((s.signal_close??s.close)<(p.signal_entry_adjusted??p.entry_adjusted)*.85){stopped.add(k);continue}
  if(fh25&&!s.manualOutside){const dates=signal.score_dates||[],age=dates.indexOf(signal.date)-dates.indexOf(p.entry_date)+1;const close=s.signal_close??s.close,entry=p.signal_entry_adjusted??p.entry_adjusted;if(dates.includes(p.entry_date)&&age>=1&&age<=5&&close<entry*.90){if(!Number.isFinite(s.ma20))throw Error("F-H2.5 missing adjusted MA20");if(close<s.ma20){stopped.add(k);earlyStopped.add(k);continue}}}
  if(p.tactical===true){extras.add(k);continue}
  if(ranked.slice(0,5).includes(k)||(s.valid===true&&s.near_high>=.775&&s.relative15===true))keep.push(k);
 }
 if(full&&keep.length>coreLimit)keep.sort(strongest);else keep.sort((a,b)=>(rank.get(a)??999999)-(rank.get(b)??999999)||a.localeCompare(b));
 const desired=new Set([...keep,...ranked.filter(k=>!keep.includes(k)&&!stopped.has(k)&&(positions.has(k)||entryOK(k)))].slice(0,coreLimit));
 const core=new Set(desired);
 for(const k of core)extras.delete(k);
 for(const k of [...extras]){const s=stocks[k];if(defensive||stopped.has(k)||!(ranked.slice(0,5).includes(k)||(s.valid===true&&s.near_high>=.775&&s.relative15===true))){extras.delete(k);tacticalExit.add(k)}else desired.add(k)}
 const overflow=new Set(keep.slice(coreLimit));
 const rankText=k=>rank.has(k)?rank.get(k)+1:null;
 const holdValue=k=>Number.isFinite(stocks[k]?.hold_score)?stocks[k].hold_score:null;
 const exitDetail=(k,reason)=>{const p=positions.get(k),v=stocks[k],d={code:reason};if(reason==="exit"){if(overflow.has(k)){d.code=full?"core_overflow_score":"core_overflow_legacy";d.count=keep.length;d.hold_score=holdValue(k)}else if(tacticalExit.has(k)&&defensive)d.code="defensive_exit";else{d.code="hold_failed";d.data_valid=v.valid===true;d.near_high=Number.isFinite(v.near_high)?v.near_high:null;d.relative15=v.relative15===true}}else if(reason==="core_reserve"||reason==="tactical_trim"){d.ordering=full?"full_score":mode==="cash"?"oldest":"entry_rank";d.hold_score=holdValue(k)}else if(reason==="stop"||reason==="early_exit"){d.loss_pct=((v.signal_close??v.close)/(p.signal_entry_adjusted??p.entry_adjusted)-1)*100;}return d;};
 const mv=()=>[...positions.values()].reduce((s,p)=>s+p.shares*p.mark,0);
 const debt=()=>[...positions.values()].reduce((s,p)=>s+p.principal,0);
 const interest=()=>[...positions.values()].reduce((s,p)=>s+p.interest,0);
 const recv=Number(account.receivables||0);
 if(!Number.isFinite(recv)||recv<0)throw Error("invalid receivables");
 const eq=()=>cash+mv()+recv-debt()-interest();
 const ratio=()=>debt()>0?mv()/debt():Infinity;
 const sell=(k,q,reason)=>{
  let p=positions.get(k);if(!p||q<=0||frozen.has(k)||stocks[k].sellable===false)return;
  q=Math.min(q,p.shares);const f=q/p.shares,g=q*p.mark,c=fee(g),tax=g*cost.taxRate,pr=p.principal*f,it=p.interest*f;
  cash+=g-c-tax-pr-it;
  orders.push({ticker:k,name:stocks[k].name,side:"sell",shares:q,price:p.mark,gross:g,fee:c,tax,principal:pr,interest:it,reason,reason_detail:exitDetail(k,reason)});
  if(q===p.shares)positions.delete(k);else{p.shares-=q;p.principal-=pr;p.interest-=it;}
 };
 if(eq()<=0)throw Error("nonpositive equity");
 const before={equity:eq(),cash,stock:mv(),debt:debt()};
 const prior=account.prior_maintenance??ratio();
 for(const k of [...positions.keys()].sort())if(!desired.has(k))sell(k,positions.get(k).shares,earlyStopped.has(k)?"early_exit":stopped.has(k)?"stop":"exit");
 const weak=()=>[...positions.keys()].sort((a,b)=>(rank.get(b)??999999)-(rank.get(a)??999999)||b.localeCompare(a));
 if(mode==="margin"&&(prior<1.2||cash<0)){
  for(const k of weak()){if(ratio()>=1.2&&cash>=0)break;if(positions.get(k).principal>0){sell(k,positions.get(k).shares,"maintenance");excluded.add(k)}}
 }
 const e=target/100;
 const trigger=!defensive&&recoveryAge<20&&e-before.stock/before.equity>=.2-1e-10&&(positions.size>0||account.last_close);
 const tacticalOrder=[...extras].filter(k=>positions.has(k)).sort((a,b)=>full?weakest(a,b):mode==='cash'?String(positions.get(a).entry_date||'').localeCompare(String(positions.get(b).entry_date||''))||a.localeCompare(b):(rank.get(b)??999999)-(rank.get(a)??999999)||b.localeCompare(a));
 for(const k of tacticalOrder){
  // Do not liquidate a tactical holding to fund an unaffordable minimum order.
  const pending=[...core].filter(j=>!positions.has(j)&&!excluded.has(j)&&stocks[j].buyable!==false
   &&(!fh25||(stocks[j].close>0&&lot*fh25Limit(stocks[j].close)<=e*eq()/5)));
  const need=pending.length*e*eq()/5*(mode==='cash'?.75:1);
  const trim=mode==='margin'&&target<previousTarget-1e-10;
  const grossGap=(pending.length||trim)?Math.max(0,mv()+need-e*eq()):0;
  const cashGap=pending.length?Math.max(0,need*(1-finance)+fee(need)-cash):0;
  if(grossGap<=1e-8&&cashGap<=1e-8)break;
  sell(k,positions.get(k).shares,trim?'tactical_trim':'core_reserve');
  if(!positions.has(k)){extras.delete(k);desired.delete(k);excluded.add(k);tacticalExit.add(k)}
 }
 if(eq()>0&&score>=(mode==="cash"?40:55)&&mv()>eq()*(e+.4)){
  let f=1-eq()*e/mv();
  for(const [k,p] of [...positions]){sell(k,Math.floor(p.shares*f/lot+1e-9)*lot,"market_trim");excluded.add(k)}
 }
 if(mode==="margin"){
  if(eq()>0&&mv()+reservedExposure>2.5*eq()){
   const f=Math.min(1,(mv()+reservedExposure-2.5*eq())/(mv()*(1-2.5*(cost.taxRate+rate))));
   for(const [k,p] of [...positions]){sell(k,Math.ceil(p.shares*f/lot-1e-9)*lot,"opening_cap");excluded.add(k)}
  }
  for(const k of weak()){
   if(mv()+reservedExposure<=2.5*eq()+1e-8)break;
   const p=positions.get(k);
   sell(k,Math.ceil(Math.max(0,(mv()+reservedExposure-2.5*eq())/(p.mark*(1-2.5*(cost.taxRate+rate))))/lot-1e-9)*lot,"opening_cap");excluded.add(k)
  }
 }
 const candidates=[...core].sort().filter(k=>!positions.has(k)&&!excluded.has(k)&&stocks[k].buyable!==false&&stocks[k].close>0).slice(0,Math.max(0,5-[...positions.keys()].filter(k=>!extras.has(k)&&!(frozen.has(k)&&positions.get(k).tactical)).length));
 if(eq()<=0||cash<-.01)throw Error("cash or equity risk unresolved");
 const unit=eq()*e/5, requests=new Map(candidates.map(k=>[k,unit]));
 let room=Math.max(0,eq()*e-mv());
 if(mode==="margin")room=Math.min(room,Math.max(0,(2.5*eq()-mv()-reservedExposure)/(1+2.5*rate)));
 const remaining=Math.max(0,room-[...requests.values()].reduce((a,b)=>a+b,0));
 const maxExtra=Math.max(0,(mode==='cash'?5:1)-pausedExtras);
 if(trigger&&remaining>0&&coreLimit>0&&new Set([...positions.keys()].filter(k=>core.has(k)).concat(candidates)).size===coreLimit){
  const newNames=ranked.filter(k=>!desired.has(k)&&!positions.has(k)&&entryOK(k)&&!stopped.has(k)&&!excluded.has(k)&&!tacticalExit.has(k)&&stocks[k].buyable!==false).slice(0,Math.max(0,Math.min(maxExtra-extras.size,5+maxExtra+pausedExtras-positions.size-candidates.length)));
  for(const k of newNames)requests.set(k,Math.min(remaining/newNames.length,mode==='cash'?Infinity:unit*1.25));
 }
 const total=[...requests.values()].reduce((a,b)=>a+b,0);
 let lo=0,hi=total>0&&ratio()>=1.2?Math.min(1,(mode==='cash'?Math.min(room,cash):room)/total):0;
 const budget=mode==='cash'?Math.min(room,cash):cash;
 for(let i=0;i<40;i++){const mid=(lo+hi)/2;if([...requests.values()].reduce((s,g)=>s+g*mid*(1-finance)+fee(g*mid),0)<=budget)lo=mid;else hi=mid}
 const unallocated=[];
 for(const [k,v] of requests){
  const ref=stocks[k].close;const p=fh25?fh25Limit(ref):ref;let q=Math.floor(v*lo/p/lot+1e-9)*lot;
  while(q>0&&(q*p*(1-finance)+fee(q*p)>cash+1e-8||(mode==="margin"&&mv()+reservedExposure+q*p>2.5*(eq()-fee(q*p))+1e-8)))q-=lot;
  if(q<=0){
   const reason=v*lo<p*lot?(fh25?'依限價不足 100 股，保留現金':'整張配置預算不足'):'資金或曝險限制';
   unallocated.push({ticker:k,name:stocks[k].name,price:ref,budget:v*lo,reason,...(fh25?{limit_price:p}:{})});
   continue;
  }
  const tactical=!core.has(k),g=q*p,c=fee(g);cash-=g*(1-finance)+c;
  positions.set(k,{ticker:k,shares:q,mark:p,entry_adjusted:p,entry_date:signal.date,principal:g*finance,interest:0,tactical});
  orders.push({ticker:k,name:stocks[k].name,side:"buy",shares:q,price:p,gross:g,fee:c,tax:0,principal:g*finance,interest:0,reason:tactical?"tactical_entry":"entry",...(fh25?{limit_price:p,order_type:"day_limit",reference_price:ref}:{}),tactical});
  desired.add(k);if(tactical)extras.add(k);
 }
 const initialCore=(account.positions||[]).filter(p=>p.tactical!==true);
 const replaced=orders.some(o=>o.side==="sell"&&initialCore.some(p=>p.ticker===o.ticker)&&["exit","stop","early_exit"].includes(o.reason));
 const beforeCount=(account.positions||[]).length;
 for(const o of orders)if(o.side==="buy"){o.reason_detail={code:o.tactical?"tactical_entry":replaced?"core_replacement":"core_entry",rank:rankText(o.ticker),...(o.tactical?{before_count:beforeCount,after_count:positions.size,previous_target:previousTarget,target,recovery_age:recoveryAge}: {})};}
 const traded=new Set(orders.map(o=>o.ticker));
 const holds=[...positions].filter(([k])=>desired.has(k)&&!traded.has(k)).map(([k,p])=>({ticker:k,name:stocks[k].name,shares:p.shares,price:p.mark}));
 const unresolved=[...positions].filter(([k])=>!desired.has(k)&&!frozen.has(k)).map(([k])=>k);
 return {holds,unresolved,unallocated,...(valuationHolds.length?{valuationHolds}:{}),model_version:fh25?'F-H2.5':vc?'VC-P2':'N7',core:[...core],tactical:[...extras].filter(k=>positions.has(k)),signal_date:signal.date,mode,score,market_level,target,defensive,confirmation,before,orders,projected:{cash,equity:eq(),stock:mv(),debt:debt(),exposure:mv()/eq()*100},desired:[...desired],price_basis:"prior close estimate; recalculate at execution"};
}

export function fh25Limit(ref){if(!Number.isFinite(ref)||ref<=0)throw Error("invalid limit reference");const cents=Math.floor(ref*102.5+1e-7);const tick=cents<1000?1:cents<5000?5:cents<10000?10:cents<50000?50:cents<100000?100:500;return Math.floor(cents/tick)*tick/100}
