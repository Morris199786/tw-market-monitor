// Read-only supplement for opted-in widget clients. No order is created or
// reserved. The immutable 13:20 rank and the current quote serve different jobs.
import {isTradingDay} from './calendar.mjs';
import {verifiedRanking} from './rank-files.mjs';
import {confirmedForSession} from './settlement.mjs';
import {costs,commission,reboundTicker} from './costs.mjs';
import {dualStop,readyAccount,stopPosition} from './dual-stop-alert.mjs';
import {applyFill} from './ledger.mjs';
import {appendEvent} from './day-edit.mjs';
import {suspension} from './exchange-events.mjs';
import {valuation} from './accounting.mjs';

const positive=x=>Number.isFinite(x)&&x>0;
const tickerOK=s=>typeof s==='string'&&/^[1-9]\d{3,5}$/.test(s);
const stock=x=>tickerOK(x.ticker)&&!x.rebound&&!reboundTicker(x.ticker);
const time=ms=>new Date(ms+8*3600000).toISOString().slice(11,19);
const model={cash:'F-H2.5',margin:'VC-P2'};
const misValue=x=>positive(x)?x:typeof x==='string'&&/^\d+(\.\d+)?$/.test(x)&&positive(+x)?+x:null;

// editDay contains the effective broker reports for this exact account revision,
// including corrections/deletions. A partial sale is not a vacant stock slot.
function vacancies(state,plan,day) {
  const log=state.editDay;
  if(log?.session!==day||!log.baseline||!Array.isArray(log.events))return;
  const start=new Set(log.baseline.positions.filter(stock).map(p=>p.ticker));
  const held=new Set(state.positions.map(p=>p.ticker));
  const sold=new Set(),gross=new Map(),replaced=new Set();
  let spent=0;
  for(const event of log.events){
    if(event.deleted||event.kind!=='fill')continue;
    const f=event.fill;
    if(!stock(f)||f.session!==day)continue;
    if(!Number.isSafeInteger(f.shares)||f.shares<=0||!positive(f.price))return;
    if(f.side==='buy'){
      spent+=f.price*f.shares;
      if(!start.has(f.ticker))replaced.add(f.ticker);
    }
    if(f.side!=='sell')continue;
    sold.add(f.ticker);
    if(start.has(f.ticker)&&!held.has(f.ticker))
      gross.set(f.ticker,(gross.get(f.ticker)||0)+f.price*f.shares);
  }
  if(!gross.size)return;
  const pending=(plan.locked?plan.progress:[])?.filter(o=>o.side==='buy'&&o.remaining>0&&!o.budget_exhausted)||[];
  const reserved=new Set(pending.filter(stock).map(o=>o.ticker));
  const occupied=new Set(state.positions.filter(p=>!p.rebound).map(p=>p.ticker));
  for(const k of reserved)if(!held.has(k)){occupied.add(k);replaced.add(k)}
  // Each same-day replacement consumes one sale, even on a partial buy.
  const count=Math.min(5-occupied.size,gross.size-replaced.size);
  if(count<=0)return;
  // A large replacement after a small exit can also consume the next sale.
  // Cap the whole estimate even if the account has unrelated spare cash.
  for(const order of pending)if(stock(order))spent+=order.remaining*(order.limit_price??order.price);
  const net=[...gross.values()].reduce((a,b)=>a+b,0)-spent;
  if(!positive(net))return;
  return {held,sold,reserved,pending,net,budgets:[...gross.values()].slice(replaced.size,replaced.size+count)};
}

// A single optional read per widget request. Only raw executions from the
// current session are eligible, never the rank price, index or order book.
async function readSamples(db,day){
  try{
    const row=await db.prepare('SELECT payload FROM rank_1320_samples WHERE id=1 AND session=?').bind(day).first();
    if(!row)return;
    const data=JSON.parse(row.payload);
    if(data?.day!==day||!Array.isArray(data.stocks))return;
    const samples=new Map();
    for(const [ticker,q] of data.stocks){
      if(tickerOK(ticker))samples.set(ticker,samples.has(ticker)?null:q);
    }
    return samples;
  }catch{ /* Sample storage must not break a direct MIS quote. */ }
}

function sampledTrade(row,q,observed,day,now,stops){
  if(!q||!['tse','otc'].includes(q.market))return;
  const {time:stamp,price,high,low,volume,limitUpPrice:upper,reference}=q;
  if(!Number.isSafeInteger(stamp)||stamp%1000!==0||stamp<Date.parse(day+'T13:19:00+08:00')||
     stamp>=Date.parse(day+'T13:25:00+08:00')||stamp>now||now-stamp>90000||
     !Number.isSafeInteger(volume)||volume<=0||![price,high,low,upper].every(positive)||
     low>price||price>high||high>upper||!positive(reference)||reference>upper)return;
  // The ranked trade is evidence of a print. Do not go back in time if
  // the most recent sample predates it, or contradict it at the same time.
  if(!stops&&row.quote_time){
    const ranked=Date.parse(row.quote_time);
    if(!Number.isFinite(ranked)||stamp<ranked||(stamp===ranked&&row.price!==price))return;
  }
  // A symbol with a current book but no print can use a matching sample.
  // A conflicting or duplicated market response cannot be repaired this way.
  if(observed){
    const r=observed;
    const u=misValue(r.u),y=misValue(r.y),h=misValue(r.h),l=misValue(r.l),v=misValue(r.v);
    if(r.ex!==q.market||r.d!==day.replaceAll('-','')||!/^13:[0-2]\d:[0-5]\d$/.test(r.t)||
       (u&&u!==upper)||(y&&y!==reference))return;
    const at=Date.parse(day+'T'+r.t+'+08:00');
    if(!Number.isFinite(at)||at>now)return;
    // Only a blank last trade or an expired, strictly older print is a gap.
    if(r.z!=='-'&&(!misValue(r.z)||now-at<=90000||at>=stamp))return;
    if(at>=stamp){
      if((h&&high!==h)||(l&&low!==l)||(v&&v*1000!==volume))return;
    }else if((h&&h>high)||(l&&l<low)||(v&&v*1000>volume))return;
  }
  const fields=stops?{ticker:row.ticker,name:String(observed?.n||row.ticker).slice(0,32),reference,low}:{};
  return {price,upper,quoteTime:time(stamp),...fields};
}

// Separate MIS reads for held symbols and the public top five. Only exchange
// symbols travel to MIS, never account identifiers, amounts or credentials.
async function marketPrints(wanted,request,clock){
  const channels=[...wanted].sort().flatMap(k=>['tse_'+k+'.tw','otc_'+k+'.tw']);
  const url='https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch='+encodeURIComponent(channels.join('|'))+'&json=1&delay=0&_='+clock();
  const res=await request(url,{headers:{accept:'application/json',referer:'https://mis.twse.com.tw/stock/fibest.jsp','user-agent':'Mozilla/5.0'},
    redirect:'error',signal:AbortSignal.timeout(3000)});
  if(!res.ok)throw Error('Missing live market');
  const data=await res.json();
  if(!Array.isArray(data?.msgArray)||(data.rtcode!=null&&data.rtcode!=='0000'))throw Error('Invalid market');
  return data.msgArray;
}

async function quotes(rows,day,request,clock,samples,stops=false){
  const wanted=new Set(rows.map(r=>r.ticker));
  const prints=await marketPrints(wanted,request,clock).catch(()=>[]);
  const now=clock(),result=new Map(),observed=new Map();
  for(const r of prints){
    if(!wanted.has(r?.c))continue;
    observed.set(r.c,observed.has(r.c)?null:r);
    if(!['tse','otc'].includes(r.ex)||r.d!==day.replaceAll('-','')||
       !/^13:(?:1[89]|2[0-4]):[0-5]\d$/.test(r.t))continue;
    const age=now-Date.parse(day+'T'+r.t+'+08:00');
    const price=misValue(r.z),upper=misValue(r.u),high=misValue(r.h),low=misValue(r.l);
    if(age<0||age>90000||(stops&&r.t<'13:19:00')||!price||!upper||!high||!low||!misValue(r.v)||low>price||price>high||high>upper)continue;
    const fields=stops?{ticker:r.c,name:String(r.n||r.c).slice(0,32),reference:misValue(r.y),low}:{};
    result.set(r.c,result.has(r.c)?null:{price,upper,quoteTime:r.t,...fields});
  }
  const missing=rows.filter(r=>!result.has(r.ticker)&&observed.get(r.ticker)!==null);
  if(missing.length){
    const saved=await samples(),readAt=clock();
    if(saved)for(const row of missing){
      const q=sampledTrade(row,saved.get(row.ticker),observed.get(row.ticker),day,readAt,stops);
      if(q)result.set(row.ticker,q);
    }
  }
  return result;
}

function allocate(state,slots,rows,live,day){
  const margin=state.mode==='margin',lot=margin?1000:100,c=costs(state.costs);
  const {stock:mv,debt,equity}=valuation(state);
  let cash=state.cash,exposure=mv,nav=equity;
  const reserve=(g,finance)=>{
    const fee=commission(g,c);
    cash-=g*(1-finance)+fee;
    nav-=fee;
    exposure+=g;
  };
  for(const o of slots.pending){
    const g=(o.limit_price??o.price)*o.remaining;
    if(!positive(g))throw Error('Missing order budget');
    reserve(g,margin && !o.rebound ? .6 : 0);
  }
  function size(price,budget){
    let lo=0,hi=Math.floor((budget+1e-8)/(price*lot));
    if(!Number.isSafeInteger(hi)||!Number.isSafeInteger(hi*lot))return 0;
    if(margin&&((debt>0&&mv/debt<1.2)||(state.prior_maintenance??Infinity)<1.2))return 0;
    while(lo<hi){
      const mid=lo+Math.ceil((hi-lo)/2),gross=mid*price*lot,fee=commission(gross,c);
      if(gross*(margin ? .4 : 1)+fee<=cash+1e-8&&(!margin||exposure+gross<=2.5*(nav-fee)+1e-8))lo=mid;
      else hi=mid-1;
    }
    return lo*lot;
  }
  const budgets=slots.budgets.slice();
  let remaining=slots.net;
  return rows.map(({rank,name,ticker,limit_up_price:limit})=>{
    const q=live.get(ticker);
    const row={rank,name,ticker,shares:0,price:q?.price??null,quoteTime:q?.quoteTime??null};
    const skip=reason=>({...row,reason});
    if(slots.sold.has(ticker))return skip('今日已賣');
    if(slots.held.has(ticker))return skip('已持有');
    if(slots.reserved.has(ticker))return skip('原計畫待買');
    if(suspension(ticker,day))return skip('暫停交易');
    if(!q||positive(limit)&&Math.abs(q.upper-limit)>.001)return skip('行情待確認');
    if(q.price>=q.upper)return skip('漲停');
    if(!budgets.length)return skip('備選');
    const i=budgets.findIndex(b=>size(q.price,Math.min(b,remaining))>0);
    if(i<0)return skip('預算不足');
    const shares=size(q.price,Math.min(remaining,budgets.splice(i,1)[0]));
    remaining-=q.price*shares;
    reserve(q.price*shares,margin ? .6 : 0);
    return {...row,shares,reason:''};
  });
}

// A 1.5 read checks actual holdings independently of the top-five list and
// the LINE notification preference. Never infer an exit from predicted ranks.
async function checkStops(account,state,day,request,clock,samples){
  const positions=state.positions.filter(p=>(stock(p)||p.ticker==='00992A'&&p.rebound===true)&&!suspension(p.ticker,day));
  const exits=[];
  if(!positions.length)return {exits,missing:0};
  if(!readyAccount(account,state,day)||positions.length>30)return {exits,missing:positions.length};
  const live=await quotes(positions,day,request,clock,samples,true).catch(()=>new Map());
  let missing=0;
  for(const p of positions){
    const q=live.get(p.ticker);
    if(!q?.reference){missing++;continue}
    const check=stopPosition(state,p,day);
    const hit=dualStop(check,q,{day});
    if(!hit){
      const tolerance=check.splitEffective===day ? .251 : Math.max(.011,check.mark*.00001);
      const mismatch=p.entry_date<day&&!p.rebound&&(!positive(check.mark)||Math.abs(check.mark-q.reference)>tolerance);
      if(mismatch||!positive(check.entry_adjusted)||(p.rebound&&!positive(p.entry_price)))missing++;
      continue;
    }
    const {ticker,name,price,shares,quoteTime,holdReturn,dayReturn,observed,cost}=hit;
    exits.push({ticker,name,price,shares,quoteTime,...(hit.rebound?
      {rebound:true,observed,cost}:{holdReturn,dayReturn})});
  }
  return {exits,missing,live};
}

// Use the normal sell calculation (fees, tax, financing, interest) in memory.
// The only events created here belong to the disposable copy. Neither the
// original plan nor an actual sale can be inferred from a widget read.
function afterStops(state,exits,day,live){
  let projected=state;
  for(const {ticker,shares,price,rebound} of exits){
    if(rebound)continue;
    const fill={session:day,ticker,shares,price,side:'sell',source:'manual_sell'};
    projected=appendEvent(projected,applyFill(projected,fill),day,{kind:'fill',fill});
  }
  // Estimate margin headroom at fresh marks where available. Preserve the
  // original execution marks and the prior close in the real account.
  if(projected!==state&&state.mode==='margin'){
    for(const held of projected.positions){
      const q=live.get(held.ticker);
      if(q?.reference)held.mark=q.price;
    }
  }
  return projected;
}

// Keep independent purchases sized from confirmed proceeds. Reserve those
// before spending any projected proceeds on a second position.
function replacements(state,plan,slots,projected,list,live,day){
  const real=slots?allocate(state,slots,list,live,day):[];
  if(!projected)return real;
  const fixed=real.filter(r=>r.shares);
  const pending=[...(slots?.pending??(plan.locked?plan.progress:[])??[]),
    ...fixed.map(r=>({ticker:r.ticker,side:'buy',remaining:r.shares,price:r.price}))];
  const more=vacancies(projected,{locked:true,progress:pending},day);
  if(!more)return real;
  const tentative=allocate(projected,more,list,live,day);
  return tentative.map((r,i)=>{
    if(real[i]?.shares)return real[i];
    if(r.shares)return {...r,conditional:true};
    return r.reason==='今日已賣'&&state.positions.some(p=>p.ticker===r.ticker)?{...r,reason:'停損預警'}:r;
  });
}

export async function widgetTail(db,account,state,plan,at,{request=fetch,clock=Date.now,includeStops=false}={}){
  const day=at.session,mode=account.mode;
  if(at.minute<800||at.minute>=805||!isTradingDay(day)||account.tracking!=='manual'||
     plan.execution_session!==day||plan.referenceOnly||plan.waitingSignal||state.mode!==mode||
     !model[mode]||state.last_close>=day||
     (state.pending_close&&!confirmedForSession(state,day)))return null;
  const end=Date.parse(day+'T13:25:00+08:00');
  if(clock()<end-300000||clock()>=end)return null;
  let saved;
  const samples=()=>saved??=readSamples(db,day);
  const slots=vacancies(state,plan,day);
  const {exits,missing,live:heldQuotes}=includeStops
    ?await checkStops(account,state,day,request,clock,samples)
    :{exits:[],missing:0};
  async function result(status,message,rows=[]){
    if(includeStops||rows.length){
      const current=await db.prepare('SELECT revision FROM accounts WHERE id=? AND archived=0').bind(account.id).first();
      if(current?.revision!==account.revision)return null;
    }
    const now=clock();
    if(now>=end||now<end-300000)return null;
    if([...exits,...rows.filter(r=>r.shares)].some(r=>
        now-Date.parse(day+'T'+r.quoteTime+'+08:00')>90000))
      return {session:day,asOf:time(now),expires:'13:25',status:'unavailable',
        message:'行情已過期，點開重查',rows:[],exits:[],missing:missing+exits.length};
    return {session:day,asOf:time(now),expires:'13:25',status:exits.length?'ready':status,message,rows,
      ...(includeStops?{exits,missing}:{})};
  }
  let projected;
  if(exits.some(x=>!x.rebound)){
    try{
      const copy=afterStops(state,exits,day,heldQuotes);
      if(vacancies(copy,plan,day))projected=copy;
    }catch{ /* Keep stop warnings and actual sales if the estimate fails. */ }
  }
  if(!slots&&!projected){
    if(exits.length)return result('ready','僅停損預警，請自行確認成交。');
    return missing?result('unavailable','持股行情待確認，點開重查'):null;
  }
  try{
    const record=await db.prepare('SELECT payload FROM rank_1320_files WHERE mode=? AND session=?').bind(mode,day).first();
    if(!record&&at.minute<802)return result('pending','預估榜準備中，點開重查');
    if(!record||JSON.parse(record.payload)?.status==='unavailable'){
      if(mode==='margin')return result('unavailable','VC-P2 預估榜尚未備妥，13:25 前可點更新重查');
      if(!record)return result('unavailable','預估榜尚未備妥');
      return result('unavailable',at.minute<802?'行情不足，13:22 前可重查':'行情不足，本次暫停換股試算');
    }
    const list=verifiedRanking(record,day,mode,clock()).top5;
    if(!list.length)return result('empty','本次沒有符合條件的股票');
    const live=await quotes(list,day,request,clock,samples);
    const rows=replacements(state,plan,slots,projected,list,live,day);
    if(!live.size)return result('unavailable','行情待確認，點開重查',rows);
    return rows.some(r=>r.shares)
      ?result('ready',rows.some(r=>r.conditional)?'股數依預估賣價試算，回報後按成交金額重算。':'實際買進後，到 LINE Tool「自主買入」勾選「尾盤換股成交」。',rows)
      :result('empty','前五名目前無可換入標的',rows);
  }catch{
    return result('unavailable','行情或排名暫缺，點開重查');
  }
}

// An actual manual buy can opt in only for this account's confirmed exit
// and that day's model-specific archived list. No preview read is required.
export async function tailTagAllowed(db,state,fill){
  const day=fill.session,log=state.editDay;
  if(!tickerOK(fill.ticker)||log?.session!==day||!log.baseline||Date.now()<Date.parse(day+'T13:20:00+08:00'))return false;
  const initial=new Set(log.baseline.positions.filter(stock).map(p=>p.ticker));
  if(initial.has(fill.ticker))return false;
  const events=log.events.filter(e=>!e.deleted&&e.kind==='fill'&&e.fill?.session===day).map(e=>e.fill);
  if(events.some(f=>f.ticker===fill.ticker&&!f.tailReplacement))return false;
  const exited=new Set(events.filter(f=>f.side==='sell'&&initial.has(f.ticker)&&!state.positions.some(p=>p.ticker===f.ticker)).map(f=>f.ticker));
  const newNames=new Set(events.filter(f=>f.side==='buy'&&stock(f)&&!initial.has(f.ticker)).map(f=>f.ticker));
  newNames.add(fill.ticker);
  if(newNames.size>exited.size)return false;
  const record=await db.prepare('SELECT payload FROM rank_1320_files WHERE mode=? AND session=?').bind(state.mode,day).first();
  return !!record&&verifiedRanking(record,day,state.mode,Date.now()).top5.some(row=>row.ticker===fill.ticker);
}
