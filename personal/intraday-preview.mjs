import {plan} from './engine.mjs';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const reasons={exit:'不符合續抱條件',stop:'15%停損',early_exit:'現金版早期出場',maintenance:'維持率不足',tactical_trim:'戰術持股減碼',core_reserve:'保留核心換股資金',market_trim:'大盤水位減碼',opening_cap:'曝險上限'};
export function preview(state,bundle,{now=Date.now()}={}){
 if(bundle.kind!=='intraday_preview'||bundle.schema!==1)throw Error('not an intraday preview');
 const ts=Date.parse(bundle.as_of);
 if(!finite(ts)||now-ts>180000||ts>now+1000)throw Error('stale intraday snapshot');
 const taipei=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ts));
 if(taipei!==bundle.date)throw Error('snapshot date mismatch');
 if(state.pending_close||state.last_close>=bundle.date)throw Error('account state not ready');
 if(state.positions.some(p=>p.entry_date>bundle.date))throw Error('future holding');
 if(state.positions.length&&state.last_close!==bundle.previous_session&&!(state.last_close==null&&state.positions.every(p=>p.entry_date===bundle.date)))throw Error('prior session not reconciled');
 if(state.editDay&&state.editDay.session!==bundle.date)throw Error('stale fill checkpoint');
 const scenarios=bundle.scenarios;
 if(!Array.isArray(scenarios)||scenarios.length<3||new Set(scenarios.map(s=>s.id)).size!==scenarios.length||!scenarios.some(s=>s.id==='base'))throw Error('missing scenarios');
 if(!Array.isArray(bundle.universe)||new Set(bundle.universe).size!==bundle.universe.length||!bundle.universe.length)throw Error('missing universe');
 const results=scenarios.map(({id,signal})=>{
  if(signal.date!==bundle.date||signal.margin_model!=='VC-P2'||signal.cash_model!=='F-H2.5'||signal.score_dates?.at(-1)!==bundle.date||signal.score_dates?.at(-2)!==bundle.previous_session||signal.scores?.length!==signal.score_dates?.length||!signal.scores.every(finite))throw Error('invalid preview signal');
  if(bundle.universe.some(k=>!finite(signal.stocks[k]?.close)||signal.stocks[k].close<=0||typeof signal.stocks[k].eligible!=='boolean'||(signal.stocks[k].eligible&&(!finite(signal.stocks[k].score)||typeof signal.stocks[k].vc_eligible!=='boolean'))))throw Error('incomplete universe');
  if(state.positions.some(p=>!bundle.universe.includes(p.ticker)))throw Error('holding not covered');
  return {id,plan:plan(structuredClone(state),structuredClone(signal))};
 });
 const base=results.find(x=>x.id==='base').plan;
 const holdings=state.positions.map(p=>{
  const cases=results.map(({id,plan})=>{
   const sales=plan.orders.filter(o=>o.side==='sell'&&o.ticker===p.ticker);
   const q=Math.min(p.shares,sales.reduce((n,o)=>n+o.shares,0));
   return {id,shares:q,excluded:!plan.desired.includes(p.ticker),blocked:plan.unresolved?.includes(p.ticker)??false,reasons:[...new Set(sales.map(o=>o.reason))]};
  });
  const b=cases.find(c=>c.id==='base');
  const full=cases.filter(c=>c.shares===p.shares).length,trim=cases.filter(c=>c.shares>0&&c.shares<p.shares).length;
  return {ticker:p.ticker,name:scenarios.find(s=>s.id==='base').signal.stocks[p.ticker].name,held_shares:p.shares,base_sell_shares:b.shares,full_exit_cases:full,trim_cases:trim,excluded_cases:cases.filter(c=>c.excluded).length,blocked_cases:cases.filter(c=>c.blocked).length,scenario_count:cases.length,status:cases.some(c=>c.blocked)?'待核對':full===cases.length?'全部情境出場':full>0?'部分情境出場':trim>0?'可能減碼':'暫無出場訊號',reasons:b.reasons.map(k=>reasons[k]||k),cases};
 });
 return {kind:'intraday_preview',date:bundle.date,as_of:bundle.as_of,model:base.model_version,score:base.score,target:base.target,holdings,disclaimer:'情境一致性，非校準機率；不是正式委託，不修改帳務。'};
}
