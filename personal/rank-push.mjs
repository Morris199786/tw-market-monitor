import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {rankCandidates} from './intraday-rank.mjs';
import {verifiedRanking} from './rank-files.mjs';
import {fetchRankQuotes} from './rank-quotes.mjs';

const taipei = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
});
const local = ms => taipei.format(new Date(ms));
const label = {cash:'F-H2.5 現金版',margin:'VC-P2 融資版'};
const money = new Intl.NumberFormat('zh-TW',{maximumFractionDigits:2});
export function rankMessage(account, day, execution, ranking) {
  const lines = [
    '13:20 盤中預估｜'+execution.slice(5).replace('-','/')+' 候選前五名',
    account.label+'｜'+label[account.mode]
  ];
  if(!ranking) return [...lines,'行情或歷史資料不足，本次暫停排名。'].join('\n');
  if(!ranking.top.length) lines.push('目前沒有符合新買入條件的個股。');
  for(const [i,stock] of ranking.top.entries()){
    const name = stock.name===stock.ticker ? '' : ' '+stock.name;
    lines.push((i+1)+'. '+stock.ticker+name+'｜'+money.format(stock.price)+' 元');
  }
  if(ranking.top.length && ranking.top.length<5) lines.push('符合條件共 '+ranking.top.length+' 檔。');
  lines.push(day.slice(5).replace('-','/')+' 盤中價量 '+ranking.covered+'/'+ranking.universe+' 檔');
  lines.push('僅供觀察，實際買入以收盤後個人計畫為準。');
  return lines.join('\n');
}

async function rankings(db, day, modes, options) {
  const result = new Map();
  const row = await db.prepare('SELECT payload FROM rank_base WHERE id=1 AND session=?').bind(day).first();
  if (!row) return result;
  const base = JSON.parse(row.payload);
  if (base.schema!==1 || base.date!==day || !isTradingDay(base.previous) ||
      nextTradingDay(base.previous)!==day) return result;
  // The widget and LINE must agree when an immutable public list is ready.
  // An outage in one pool must not hide the other pool's valid result.
  for(const mode of modes){
    try{
      const saved=await db.prepare('SELECT payload FROM rank_1320_files WHERE mode=? AND session=?').bind(mode,day).first();
      if(!saved)continue;
      const file=verifiedRanking(saved,day,mode,options.clock());
      if(file.top5.some(r=>!base.stocks[r.ticker]?.[mode]||!Number.isFinite(r.price)||r.price<=0))continue;
      result.set(mode,{top:file.top5,covered:file.covered,universe:file.universe});
    }catch{ /* A missing or damaged snapshot still needs the live calculation. */ }
  }
  if(result.size===modes.size)return result;
  let quotes;
  try{quotes=await options.quoteLoader(base, options)}
  catch{console.warn('RANK_DATA_UNAVAILABLE',day);return result}
  for (const mode of modes) {
    if(result.has(mode))continue;
    try {
      result.set(mode,rankCandidates(base,quotes,mode));
    } catch {
      console.warn('RANK_PREVIEW_INCOMPLETE',day,mode,quotes.stocks.size);
    }
  }
  return result;
}

export async function dispatchRank(env, {
  scheduledTime=Date.now(),clock=Date.now,request=fetch,quoteLoader=fetchRankQuotes
}={}) {
  const stamp=local(scheduledTime),day=stamp.slice(0,10),execution=nextTradingDay(day);
  const start=Date.parse(day+'T13:20:00+08:00'), now=clock();
  const counts={checked:0,sent:0,skipped:0,unavailable:0,errors:0};
  if(env.ENABLE_INTRADAY_PUSH!=='true' || !isTradingDay(day) || !execution ||
     stamp.slice(11,16)!=='13:20' || now<start || now>start+90_000) return {...counts,inactive:true};
  const db=env.DB;
  if(!db || !env.LINE_CHANNEL_ACCESS_TOKEN) throw Error('rank notification config incomplete');
  // The stock ranking is public market data. Never read anyone's holdings,
  // cash, trades, or orders. Recheck authorization at claim time.
  const list=await db.prepare(`SELECT a.id,a.owner,a.mode,a.label FROM accounts a
    JOIN rank_preferences p ON p.account_id=a.id
    WHERE a.archived=0 AND a.tracking='manual' AND p.enabled=1
    AND NOT EXISTS(SELECT 1 FROM rank_deliveries d WHERE d.account_id=a.id AND d.session=?)`)
    .bind(day).all();
  const accounts=list.results.filter(a=>a.mode==='cash'||a.mode==='margin');
  counts.checked=accounts.length;
  if(!accounts.length) return counts;
  let available=new Map();
  try {
    available=await rankings(db,day,new Set(accounts.map(a=>a.mode)),{clock,request,quoteLoader});
  } catch {
    console.warn('RANK_DATA_UNAVAILABLE',day);
  }
  for(const a of accounts){
    try {
      if(clock()>=start+120_000){counts.skipped++;continue;}
      const ranking=available.get(a.mode);
      if(!ranking) counts.unavailable++;
      const text=rankMessage(a,day,execution,ranking);
      const retry=crypto.randomUUID();
      const claim=await db.prepare(`INSERT OR IGNORE INTO rank_deliveries(account_id,session,retry_key,status)
        SELECT a.id,?,?,'claimed' FROM accounts a JOIN rank_preferences p ON p.account_id=a.id
        WHERE a.id=? AND a.owner=? AND a.mode=? AND a.archived=0 AND a.tracking='manual' AND p.enabled=1`)
        .bind(day,retry,a.id,a.owner,a.mode).run();
      if(claim.meta.changes!==1){counts.skipped++;continue;}
      let status='uncertain';
      try {
        const res=await request('https://api.line.me/v2/bot/message/push',{
          method:'POST', headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,
            'content-type':'application/json','X-Line-Retry-Key':retry},
          body:JSON.stringify({to:a.owner,messages:[{type:'text',text}]}),
          signal:AbortSignal.timeout(8000)
        });
        status=res.ok?'sent':'failed';
        await res.body?.cancel();
      } catch { /* A timeout is not proof of non-delivery. Keep the claim. */ }
      await db.prepare('UPDATE rank_deliveries SET status=? WHERE account_id=? AND session=? AND retry_key=?')
        .bind(status,a.id,day,retry).run();
      if(status==='sent') counts.sent++; else counts.errors++;
    } catch {counts.errors++;}
  }
  return counts;
}
