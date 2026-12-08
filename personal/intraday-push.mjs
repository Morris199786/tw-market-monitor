import {preview} from './intraday-preview.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';
export function alertWindow(bundle,now){
 const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(now));
 const stamp=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(bundle.as_of));
 const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
 return isTradingDay(day)&&day===bundle.date&&nextTradingDay(bundle.previous_session)===day&&stamp==='13:20'&&clock>='13:20'&&clock<='13:23';
}
export function alertText(account,p,url){
 const exits=p.holdings.filter(x=>x.status==='全部情境出場'&&x.base_sell_shares===x.held_shares);
 if(!exits.length)return null;
 return ['13:20 個人持股出場預警',account.label+'｜'+p.model,p.date+'｜盤中暫定',...exits.map(x=>x.ticker+' '+(x.name||'')+'｜'+(x.held_shares/1000)+'張｜'+x.full_exit_cases+'/'+x.scenario_count+'情境出場'+(x.reasons.length?'｜'+x.reasons.join('、'):'')),'情境一致性並非實際出場機率；非正式委託。請自行判斷，成交後務必回報。',url].filter(Boolean).join('\n');
}
export async function dispatchPreview(env,bundle,{now=Date.now(),send=fetch}={}){
 if(!alertWindow(bundle,now))throw Error('outside 13:20 preview window');
 if(!env.DB)throw Error('missing database');
 const db=env.DB;
 const list=await db.prepare("SELECT a.* FROM accounts a JOIN intraday_preferences p ON p.account_id=a.id WHERE p.enabled=1 AND a.archived=0 AND a.tracking='manual'").all();
 const counts={checked:0,alerts:0,skipped:0,errors:0,dry_run:env.ENABLE_INTRADAY_PUSH!=='true'};
 for(const a of list.results){
  try{
   counts.checked++;const state=JSON.parse(a.state);
   if(!state.positions.length){counts.skipped++;continue}
   const p=preview(state,bundle,{now}),msg=alertText(a,p,env.APP_URL);
   if(!msg){counts.skipped++;continue}
   counts.alerts++;
   if(counts.dry_run)continue;
   if(!env.LINE_CHANNEL_ACCESS_TOKEN)throw Error('missing LINE token');
   const retry=crypto.randomUUID();
   const claim=await db.prepare("INSERT OR IGNORE INTO intraday_deliveries(account_id,session,retry_key,status) SELECT a.id,?,?,'claimed' FROM accounts a JOIN intraday_preferences p ON p.account_id=a.id WHERE a.id=? AND a.revision=? AND a.archived=0 AND p.enabled=1").bind(bundle.date,retry,a.id,a.revision).run();
   if(claim.meta.changes!==1){counts.skipped++;continue}
   let status='uncertain';
   try{const r=await send('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'content-type':'application/json','X-Line-Retry-Key':retry},body:JSON.stringify({to:a.owner,messages:[{type:'text',text:msg}]})});status=r.ok?'sent':'failed'}catch{}
   await db.prepare('UPDATE intraday_deliveries SET status=? WHERE account_id=? AND session=? AND retry_key=?').bind(status,a.id,bundle.date,retry).run();
   if(status!=='sent')counts.errors++;
  }catch{counts.errors++}
 }
 return counts;
}
