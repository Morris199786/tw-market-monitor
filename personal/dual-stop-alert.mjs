import {exchangeEvents,splitPosition,suspension} from './exchange-events.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {confirmedForSession} from './settlement.mjs';
const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const local=n=>fmt.format(new Date(n));
const valid=n=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const tickerOK=t=>typeof t==='string'&&/^(?:\d{4,6}|00992A)$/.test(t);
export function quoteFromMIS(row,day,now){
 const ticker=String(row.c||''),market=row.ex;
 if(!tickerOK(ticker)||!['tse','otc'].includes(market)||String(row.d)!==day.replaceAll('-',''))return null;
 const price=Number(row.z),reference=Number(row.y);
 if(!valid(price)||!valid(reference)||!/^\d{2}:\d{2}:\d{2}$/.test(row.t||''))return null;
 const time=Date.parse(day+'T'+row.t+'+08:00');
 // Only actual last trade, not indicative book midpoint, no old or future quotes.
 if(!Number.isFinite(time)||time>now+1000||now-time>90000||row.t<'13:19:00'||row.t>'13:21:00')return null;
 const low=Number(row.l);
 return {ticker,name:String(row.n||ticker),price,reference,time,market,
  ...(ticker==='00992A'&&valid(low)&&low<=price?{low}:{})};
}
// Dedicated 0050 trades exit on the rebound plan, outside stock-specific stop alerts.
const legacyETF=p=>p.ticker==='0050'&&p.rebound===true;
// A partial fill updates mark to the execution price. Keep the current cost
// and remaining shares, but verify the quote against the prior closing mark.
export function stopPosition(state,position,day){
 const p=splitPosition(position,day);
 if(state.editDay?.session!==day||!(p.entry_date<day))return p;
 const prior=state.editDay.baseline?.positions?.find(x=>x.ticker===p.ticker);
 return prior?{...p,mark:splitPosition(prior,day).mark}:p;
}
export function dualStop(position,q,{day}){
 if(legacyETF(position)||suspension(position.ticker,day))return null;
 position=splitPosition(position,day);
 if(!q||q.ticker!==position.ticker||!valid(q.price)||!valid(q.reference)||!valid(position.entry_adjusted)||!Number.isSafeInteger(position.shares)||position.shares<=0||position.entry_date>day)return null;
 if(position.ticker==='00992A'&&position.rebound===true){
  const cost=position.entry_price;
  if(!valid(cost))return null;
  // A quote seen before today's reported execution must not be used as its stop.
  const observed=position.entry_date<day&&valid(q.low)?Math.min(q.low,q.price):q.price;
  if(observed>cost*.9+1e-8)return null;
  return {...q,cost,shares:position.shares,rebound:true,observed};
 }
 // Previous verified closing mark must agree with today's exchange reference:
 // skip unresolved ex-dividend/split/reference changes rather than issue false alerts.
 const split=exchangeEvents.find(e=>e.ticker===position.ticker&&e.resume===day&&
  position.splitEffective===day&&position.mark===e.price/e.split);
 if(position.entry_date!==day&&(!valid(position.mark)||Math.abs(position.mark-q.reference)>(split ? .251 : Math.max(.011,position.mark*.00001))))return null;
 const cost=position.entry_adjusted,holdReturn=(q.price/cost-1)*100,dayReturn=(q.price/q.reference-1)*100;
 if(q.price>cost*.85+1e-8||q.price>q.reference*.92+1e-8)return null;
 return {...q,cost,holdReturn,dayReturn,shares:position.shares};
}
export function readyAccount(a,state,day){
 if(state.pending_close&&!confirmedForSession(state,day))return false;
 return !a.archived&&a.tracking==='manual'&&Array.isArray(state.positions)&&state.positions.length>0&&(!state.editDay||state.editDay.session===day)&&((!state.last_close&&state.positions.every(p=>p.entry_date===day))||nextTradingDay(state.last_close)===day);
}
export async function fetchQuotes(tickers,day,{request=fetch,clock=Date.now}={}){
 const results=new Map();
 // Query both markets; personal holdings need not be in the public heatmap.
 const channels=[...new Set(tickers.filter(tickerOK))].flatMap(t=>['tse_'+t+'.tw','otc_'+t+'.tw']);
 for(let i=0;i<channels.length;i+=60){
  const url='https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch='+encodeURIComponent(channels.slice(i,i+60).join('|'))+'&json=1&delay=0&_='+clock();
  try{
   const res=await request(url,{headers:{accept:'application/json',referer:'https://mis.twse.com.tw/stock/fibest.jsp','user-agent':'Mozilla/5.0'},signal:AbortSignal.timeout(9000)});
   if(!res.ok)continue;
   const data=await res.json();if(!Array.isArray(data.msgArray))continue;
   const now=clock();
   for(const row of data.msgArray){const q=quoteFromMIS(row,day,now);if(q&&tickers.includes(q.ticker)&&(!results.has(q.ticker)||results.get(q.ticker).time<q.time))results.set(q.ticker,q);}
  }catch(e){console.log('DUAL_STOP_QUOTE_BATCH_FAILED',e.name);}
 }
 return results;
}
export function alertText(a,day,exits,url){
 const f=n=>n.toFixed(2);
 const rows=exits.flatMap(x=>[
  '',x.ticker+' '+x.name+'｜'+(x.rebound?x.shares.toLocaleString('en-US')+' 股':(x.shares/1000)+'張'),'實際成交行情 '+local(x.time).slice(11),
  ...(x.rebound?['反彈單由買進均價下跌達 10%，觸發停損。','買進均價 '+f(x.cost)+' 元｜停損線 '+f(x.cost*.9)+' 元',
    '觸及 '+f(x.observed)+' 元｜現價 '+f(x.price)+' 元']:
   ['目前股價 '+f(x.price)+' 元｜停損成本 '+f(x.cost)+' 元','持股 '+f(x.holdReturn)+'%｜今日 '+f(x.dayReturn)+'%'])
 ]);
 return ['13:20 個人持股高風險停損預警',a.label+'｜'+(a.mode==='margin'?'VC-P2 融資版':'F-H2.5 現金版'),day,...rows,'',
  ...(exits.some(x=>!x.rebound)?['個股同時觸發持股跌達15%及今日跌達8%。']:[]),
  '盤中提醒不會代為下單。若有成交請回報。',url].join('\n');
}
export async function dispatchDualStop(env,{scheduledTime=Date.now(),clock=Date.now,request=fetch,quoteLoader=fetchQuotes}={}){
 const stamp=local(scheduledTime),day=stamp.slice(0,10),now=local(clock());
 const result={checked:0,eligible:0,quotes:0,missing:0,alerts:0,sent:0,errors:0,skipped:0};
 if(env.ENABLE_INTRADAY_PUSH!=='true'||!isTradingDay(day)||stamp.slice(11,16)!=='13:20'||now.slice(0,10)!==day||now.slice(11,19)<'13:20:00'||now.slice(11,19)>'13:21:30')return {...result,inactive:true};
 if(!env.DB||!env.LINE_CHANNEL_ACCESS_TOKEN||!env.APP_URL)throw Error('intraday config incomplete');
 const db=env.DB,list=await db.prepare("SELECT a.* FROM accounts a JOIN intraday_preferences p ON p.account_id=a.id WHERE p.enabled=1 AND a.archived=0 AND a.tracking='manual'").all(),accounts=[];
 for(const a of list.results){result.checked++;try{const state=JSON.parse(a.state);if(readyAccount(a,state,day)){accounts.push({a,state});result.eligible++;}else result.skipped++;}catch{result.errors++;}}
 const tickers=[...new Set(accounts.flatMap(({state})=>state.positions.filter(p=>!legacyETF(p)).map(p=>p.ticker)))];
 if(!tickers.length)return result;
 const quotes=await quoteLoader(tickers,day,{request,clock});result.quotes=quotes.size;result.missing=tickers.length-quotes.size;
 for(const {a,state} of accounts){
  try{
   if(local(clock()).slice(11,19)>'13:22:00'){result.skipped++;continue;}
   const exits=state.positions.map(p=>dualStop(stopPosition(state,p,day),quotes.get(p.ticker),{day})).filter(Boolean);
   if(!exits.length)continue;
   result.alerts++;
   const retry=crypto.randomUUID();
   const claim=await db.prepare("INSERT OR IGNORE INTO intraday_deliveries(account_id,session,retry_key,status) SELECT a.id,?,?,'claimed' FROM accounts a JOIN intraday_preferences p ON p.account_id=a.id WHERE a.id=? AND a.revision=? AND a.archived=0 AND p.enabled=1").bind(day,retry,a.id,a.revision).run();
   if(claim.meta.changes!==1){result.skipped++;continue;}
   let status='uncertain';
   try{const resp=await request('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'content-type':'application/json','X-Line-Retry-Key':retry},body:JSON.stringify({to:a.owner,messages:[{type:'text',text:alertText(a,day,exits,env.APP_URL)}]}),signal:AbortSignal.timeout(10000)});status=resp.ok?'sent':'failed';}catch{}
   await db.prepare('UPDATE intraday_deliveries SET status=? WHERE account_id=? AND session=? AND retry_key=?').bind(status,a.id,day,retry).run();
   if(status==='sent')result.sent++;else result.errors++;
  }catch{result.errors++;}
 }
 return result;
}
