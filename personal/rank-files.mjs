import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {fetchRankQuotes} from './rank-quotes.mjs';
import {rankCandidates} from './intraday-rank.mjs';

const models = {cash:'F-H2.5',margin:'VC-P2'};
const local = ms => new Date(ms + 8*3600000).toISOString().slice(0,19)+'+08:00';
const release = day => Date.parse(day+'T13:20:00+08:00');
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));

function snapshot(mode,day,status,now=null) {
  return {
    as_of_date:day, updated_at:now===null ? null : local(now),
    model:models[mode], price_mode:'intraday_preview', status,
    next_trading_day:day ? nextTradingDay(day) : null,
    covered:null, universe:null, top5:[]
  };
}

function ranked(mode,base,quotes,now) {
  const {top,covered,universe}=rankCandidates(base,quotes,mode);
  const top5=top.map(({ticker,name,score,price},i)=>{
    const quote=quotes.stocks.get(ticker);
    const limit=quote.limitUpPrice ?? null;
    // Keep "close" for the existing widget reader. It is an intraday trade.
    return {rank:i+1,ticker,name,score,close:price,price,
      limit_up:limit===null ? null : price===limit,limit_up_price:limit,quote_time:local(quote.time)};
  });
  return {...snapshot(mode,base.date,'ok',now),covered,universe,top5};
}

export function verifiedRanking(row,day,mode,now){
  const s=JSON.parse(row.payload);
  const stamp=Date.parse(s.updated_at),start=Date.parse(day+'T13:19:00+08:00');
  if(s.as_of_date!==day||s.model!==models[mode]||s.price_mode!=='intraday_preview'||
     s.status!=='ok'||s.next_trading_day!==nextTradingDay(day)||
     !Number.isFinite(stamp)||stamp<start||stamp>=start+180000||stamp>now||
     !Number.isInteger(s.universe)||s.universe<=0||!Number.isInteger(s.covered)||
     s.covered<.95*s.universe||s.covered>s.universe||!Array.isArray(s.top5)||s.top5.length>5||
     new Set(s.top5.map(x=>x.ticker)).size!==s.top5.length||
     s.top5.some((x,i)=>x.rank!==i+1||typeof x.ticker!=='string'||!/^[1-9]\d{3,5}$/.test(x.ticker)||typeof x.name!=='string'||!x.name.trim()))
    throw Error('Invalid intraday ranking');
  return s;
}

// Scope the promise to one scheduled event. The archive and opt-in ranking
// can run concurrently, but must not compete for two batches of MIS requests.
export function rankQuoteLoader(db){
  let shared;
  return (base,options)=>shared??=resumeQuotes(db,base,options);
}

async function resumeQuotes(db,base,options){
  let seed;
  try{
    const row=await db.prepare('SELECT payload FROM rank_1320_samples WHERE id=1 AND session=?').bind(base.date).first();
    if(row){
      const data=JSON.parse(row.payload);
      seed={...data,stocks:new Map(data.stocks)};
    }
  }catch{console.warn('TOP5_SAMPLE_READ_FAILED',base.date)}
  // The reader checks the market, day, time and price again at consumption.
  return fetchRankQuotes(base,{...options,seed,keepPartial:true});
}

async function keepSamples(db,day,quotes,captured){
  if(quotes?.day!==day||!(quotes.stocks instanceof Map))return;
  const payload=JSON.stringify({day,captured,index:quotes.index,asOf:quotes.asOf,stats:quotes.stats,stocks:[...quotes.stocks]});
  try{
    await db.prepare('INSERT INTO rank_1320_samples(id,session,payload) VALUES(1,?,?) '+
      'ON CONFLICT(id) DO UPDATE SET session=excluded.session,payload=excluded.payload '+
      `WHERE excluded.session>rank_1320_samples.session OR
       (excluded.session=rank_1320_samples.session AND
        coalesce(json_extract(rank_1320_samples.payload,'$.captured'),0)< ? AND
        (json_array_length(excluded.payload,'$.stocks')>0 OR
         json_array_length(rank_1320_samples.payload,'$.stocks')=0))`).bind(day,payload,captured).run();
  }catch{console.warn('TOP5_SAMPLE_WRITE_FAILED',day)}
}

// Only a scheduled event can capture. Never fetch on a public read, backfill
// from the close, or let a retry replace an already published ranking.
export async function captureRankFiles({DB}, {
  scheduledTime,clock=Date.now,quoteLoader=rankQuoteLoader(DB),pause=wait,request=fetch
}={}) {
  const stamp=local(scheduledTime), day=stamp.slice(0,10), slot=stamp.slice(11,16);
  const start=release(day), prepare=slot==='13:19';
  const warm=slot>='13:00'&&slot<'13:19',retry=slot==='13:21';
  const now=clock();
  if(!isTradingDay(day)||now<scheduledTime||(!warm&&!prepare&&!retry&&slot!=='13:20')||
     (warm&&Math.floor(now/60000)!==Math.floor(scheduledTime/60000))||
     (prepare&&now>=start)||(retry&&now>=start+90000))return {inactive:true};
  // Only the two release minutes and their preparation may write rankings.
  // No warm-up is allowed to touch subscriptions, orders or notifications.
  let modes=Object.keys(models);
  if(!warm){
    const {results}=await DB.prepare(
      "SELECT mode FROM rank_1320_files WHERE session=? AND json_extract(payload,'$.status')='ok'"
    ).bind(day).all();
    modes=modes.filter(mode=>!results.some(row=>row.mode===mode));
    if(!modes.length)return {day,complete:true};
  }
  let base,quotes,stage='base';
  try {
    const row=await DB.prepare('SELECT payload FROM rank_base WHERE id=1 AND session=?').bind(day).first();
    base=JSON.parse(row?.payload);
    if (base.schema!==1 || base.date!==day || !isTradingDay(base.previous) ||
        nextTradingDay(base.previous)!==day) throw Error('stale history');
    stage='quotes';
    // Begin after the first refresh of the 13:19 minute.
    const delay=start-55000-clock();
    if (prepare && delay>0) await pause(delay);
    if (clock() < start+(prepare ? -2500 : 90000)) {
      quotes=await quoteLoader(base,{clock,pause,request,prepare,warm});
    }
  } catch {
    console.warn('TOP5_HISTORY_OR_QUOTES_MISSING',day,slot,stage);
  }
  const captured=clock(), status={day,slot};
  if(warm){
    if(captured<start-60000)await keepSamples(DB,day,quotes,captured);
    return {day,slot,sampled:quotes?.stocks?.size??0};
  }
  for (const mode of modes) {
    let file;
    if (quotes && captured < start+(prepare ? 0 : 120000)) {
      try { file=ranked(mode,base,quotes,captured); }
      catch {
        const pool=Object.keys(base.stocks||{}).filter(t=>base.stocks[t]?.[mode]===true);
        console.warn('TOP5_INCOMPLETE',day,mode,slot,{index:!!quotes.index,
          covered:pool.filter(t=>quotes.stocks?.has(t)).length,universe:pool.length});
      }
    }
    if (!file && prepare) { status[mode]='retry'; continue; }
    file ??= snapshot(mode,day,'unavailable',local(captured).startsWith(day) ? captured : null);
    await DB.prepare(
      "INSERT INTO rank_1320_files(session,mode,payload) VALUES(?,?,?) "+
      "ON CONFLICT(session,mode) DO UPDATE SET payload=excluded.payload "+
      "WHERE json_extract(rank_1320_files.payload,'$.status')<>'ok'"
    ).bind(day,mode,JSON.stringify(file)).run();
    status[mode]=file.status;
  }
  await keepSamples(DB,day,quotes,captured);
  return status;
}

// Public, read-only, exact paths. Do not interfere with authenticated /api/ routes.
export function rankFileResponse(req,env,now=Date.now()) {
  const match=/^\/api\/(?:history\/top5-1320\/(\d{4}-\d{2}-\d{2})\/)?(cash|vcp2)_top5_1320\.json$/.exec(new URL(req.url).pathname);
  if (!match) return null;
  return readFile(req,env.DB,match[2]==='cash'?'cash':'margin',match[1],now);
}

async function readFile(req,db,mode,requested,now) {
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'};
  const respond=(body,status=200)=>new Response(req.method==='HEAD'?null:body,{status,headers});
  if (!['GET','HEAD'].includes(req.method)) return respond('{}',405);
  const day=local(now).slice(0,10),trading=isTradingDay(day);
  if (requested && (!isTradingDay(requested) || requested>day)) return respond('{}',404);
  // Never reveal staging early. During the trading day an old list must not
  // look current, including when a scheduled job is delayed.
  if (trading && (!requested || requested===day) && now<release(day))
    return requested ? respond('{}',404) : respond(JSON.stringify(snapshot(mode,day,'pending')));
  const session=requested || (trading ? day : null);
  const row=session
    ? await db.prepare('SELECT payload FROM rank_1320_files WHERE mode=? AND session=?').bind(mode,session).first()
    : await db.prepare('SELECT payload FROM rank_1320_files WHERE mode=? AND session<? ORDER BY session DESC LIMIT 1').bind(mode,day).first();
  if (row) return respond(row.payload);
  if (requested) return respond('{}',404);
  const missing=trading && now>=release(day)+120000;
  return respond(JSON.stringify(snapshot(mode,session,missing?'unavailable':'pending')));
}
