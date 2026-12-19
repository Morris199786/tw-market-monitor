// Read-only supplement for opted-in widget clients. No order is created or
// reserved. The immutable 13:20 rank and the current quote serve different jobs.
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {costs,commission,reboundTicker} from './costs.mjs';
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

function marketRows(row,day,mode,now){
  const s=JSON.parse(row.payload);
  const stamp=Date.parse(s.updated_at),start=Date.parse(day+'T13:19:00+08:00');
  if(s.as_of_date!==day||s.model!==model[mode]||s.price_mode!=='intraday_preview'||
     s.status!=='ok'||s.next_trading_day!==nextTradingDay(day)||
     !Number.isFinite(stamp)||stamp<start||stamp>=start+180000||stamp>now||
     !Number.isInteger(s.universe)||s.universe<=0||!Number.isInteger(s.covered)||
     s.covered<.95*s.universe||s.covered>s.universe||!Array.isArray(s.top5)||s.top5.length>5||
     new Set(s.top5.map(x=>x.ticker)).size!==s.top5.length||
     s.top5.some((x,i)=>x.rank!==i+1||!tickerOK(x.ticker)||typeof x.name!=='string'||!x.name.trim()))
    throw Error('Invalid intraday ranking');
  return s.top5;
}

// Request the entire public Top 5. Never send holdings, order amounts or
// credentials to the exchange. No bid/ask, trial price or previous close.
async function quotes(rows,day,request,clock){
  const wanted=new Set(rows.map(r=>r.ticker));
  const channels=[...wanted].sort().flatMap(k=>['tse_'+k+'.tw','otc_'+k+'.tw']);
  const url='https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch='+encodeURIComponent(channels.join('|'))+'&json=1&delay=0&_='+clock();
  const res=await request(url,{headers:{accept:'application/json',referer:'https://mis.twse.com.tw/stock/fibest.jsp','user-agent':'Mozilla/5.0'},
    redirect:'error',signal:AbortSignal.timeout(2000)});
  if(!res.ok)throw Error('Missing live market');
  const data=await res.json(),now=clock(),result=new Map();
  if(!Array.isArray(data?.msgArray)||(data.rtcode!=null&&data.rtcode!=='0000'))throw Error('Invalid market');
  for(const r of data.msgArray){
    if(!wanted.has(r?.c)||!['tse','otc'].includes(r.ex)||r.d!==day.replaceAll('-','')||
       !/^13:(?:1[89]|2[0-4]):[0-5]\d$/.test(r.t))continue;
    const age=now-Date.parse(day+'T'+r.t+'+08:00');
    const price=misValue(r.z),upper=misValue(r.u),high=misValue(r.h),low=misValue(r.l);
    if(age<0||age>90000||!price||!upper||!high||!low||!misValue(r.v)||low>price||price>high||high>upper)continue;
    result.set(r.c,result.has(r.c)?null:{price,upper,quoteTime:r.t});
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

export async function widgetTail(db,account,state,plan,at,{request=fetch,clock=Date.now}={}){
  const day=at.session,mode=account.mode;
  if(at.minute<800||at.minute>=805||!isTradingDay(day)||account.tracking!=='manual'||
     plan.execution_session!==day||plan.referenceOnly||plan.waitingSignal||state.mode!==mode||
     !model[mode]||state.pending_close||state.last_close>=day)return null;
  const end=Date.parse(day+'T13:25:00+08:00');
  function result(status,message,rows=[]){
    const now=clock();
    if(now>=end||now<end-300000)return null;
    return {session:day,asOf:time(now),expires:'13:25',status,message,rows};
  }
  const slots=vacancies(state,plan,day);
  if(!slots)return null;
  try{
    const record=await db.prepare('SELECT payload FROM rank_1320_files WHERE mode=? AND session=?').bind(mode,day).first();
    if(!record&&at.minute<802)return result('pending','預估榜準備中，點開重查');
    if(!record)return result('unavailable','預估榜尚未備妥');
    const list=marketRows(record,day,mode,clock());
    if(!list.length)return result('empty','本次沒有符合條件的股票');
    const live=await quotes(list,day,request,clock);
    const rows=allocate(state,slots,list,live,day);
    if(!live.size)return result('unavailable','行情待確認，點開重查',rows);
    // An edit, fill, or account archival during the quote request invalidates
    // this estimate. Never attach a result to a different account revision.
    const current=await db.prepare('SELECT revision FROM accounts WHERE id=? AND archived=0').bind(account.id).first();
    if(current?.revision!==account.revision)return null;
    return rows.some(r=>r.shares)
      ?result('ready','實際買進後，到 LINE Tool「自主買入」勾選「尾盤換股成交」。',rows)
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
  return !!record&&marketRows(record,day,state.mode,Date.now()).some(row=>row.ticker===fill.ticker);
}
