import {portfolio} from './portfolio.mjs';
import {spawnSync} from 'node:child_process';

const round=v=>Math.round(v);
const short=day=>day.slice(5).replace('-','/');
const full=day=>day.replaceAll('-','/');

// All report triggers use the same Taipei window, even on delayed jobs.
// The market reader separately requires an official close for the exact day.
export function reportClock(now){
  const local=new Date(now+8*3600000);
  const minutes=local.getUTCHours()*60+local.getUTCMinutes();
  if([0,6].includes(local.getUTCDay())||minutes<14*60+30||minutes>=19*60)return null;
  const day=local.toISOString().slice(0,10);
  return {day,deliverAt:Date.parse(day+'T15:00:00+08:00')};
}

// The benchmark stays pinned. Today's close is one of the eight recent sessions.
const priorSessions=8-1;
export function dataForImage(opening,tickets,market,history,asOf){
  const {rate,etfRate,benchmark,first=opening.date}=opening;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(benchmark)||benchmark>opening.date||
    !/^\d{4}-\d{2}-\d{2}$/.test(first)||first>opening.date)throw Error('Invalid baseline');
  const p=portfolio(opening,tickets,market,{rate,etfRate,asOf});
  const session=[short(p.date),p.taiex,p.taiexReturnPct,p.index,p.capitalReturnPct,p.etf+p.etfDistributions,p.etfReturnPct];
  const baseline=[short(benchmark),opening.taiexBase,0,100,0,opening.etfBase,0];
  const past=new Map();
  for(const row of [...(opening.history||[]),...history]){
    if(row.day>benchmark&&row.day<asOf&&Array.isArray(row.session)&&row.session.length===7)
      past.set(row.day,[short(row.day),...row.session.slice(1)]);
  }
  const priorDays=[...past.keys()].sort().slice(-priorSessions);
  // Keep the stored session format. Use the actual year on each sheet row,
  // including when the rolling comparison crosses New Year's Day.
  const historyDates=benchmark===asOf?[asOf]:[benchmark,...priorDays,asOf];
  const days=(Date.parse(asOf)-Date.parse(first))/86400000;
  const table={
    date:full(asOf),first:full(first),elapsed:(days/365).toFixed(2),
    benchmark:full(benchmark),etfTicker:'00981A',people:p.members,
    capital:p.capital,avgCapital:p.perMemberCapital,investedNet:p.netValue,
    cash:p.cash,allocation:p.exposurePct,turnover:p.turnoverPct,equity:p.assets,perPerson:round(p.perMember),
    totals:[
      ['目前持股',p.heldCost,round(p.unrealized),p.heldDividends,round(p.heldPnl),p.heldReturnPct],
      ['已結算',p.closedCost,round(p.realized),p.closedDividends,round(p.closedPnl),p.closedReturnPct],
      ['累計',p.totalCost,round(p.unrealized+p.realized),p.dividends,p.totalPnl,p.costReturnPct]
    ],
    priceRates:[p.unrealizedPct,p.realizedPct,p.totalCost?100*(p.unrealized+p.realized)/p.totalCost:null],
    positions:p.positions.map(q=>[q.ticker,q.name,q.shares/1000,q.average,q.close,round(q.pnl),q.returnPct,q.weightPct,
      market.quotes[q.ticker].exchange??null]),
    historyDates,
    history:benchmark===asOf?[session]:[baseline,...priorDays.map(day=>past.get(day)),session]
  };
  return {table,session};
}

// Keep deployment credentials out of both child processes. On Windows the
// hosted interpreter is on PATH and uses UTF-8 regardless of the code page.
export const python = process.platform==='win32' ? 'python' : '/usr/bin/python3';
export function render(table){
  const result=spawnSync(python,['-B','-X','utf8','render.py'],{
    input:JSON.stringify(table)+'\n',timeout:45000,maxBuffer:1500000,
    env:{PATH:process.env.PATH,LANG:'C.UTF-8'}
  });
  const bytes=result.stdout;
  if(result.status!==0||!bytes||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.length>=1000000)
    throw Error('PNG rendering failed');
  return bytes;
}

// Market subprocesses need the network settings, never deployment credentials.
export function marketEnv(){
  const env={PATH:process.env.PATH,LANG:'C.UTF-8',PYTHONPATH:'../scripts'};
  for(const key of ['HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy','REQUESTS_CA_BUNDLE','SSL_CERT_FILE']){
    if(process.env[key])env[key]=process.env[key];
  }
  return env;
}

// Older approved snapshots precede exchange labels. Look up just the public
// session-wide TPEx list for shading, never replace the frozen closing prices.
export function renderOpening(table){
  if(table.positions.some(row=>!row[8])){
    const result=spawnSync(python,['-B','-X','utf8','-c',
      'from market import _tpex;import sys,json;print(json.dumps(list(_tpex(sys.argv[1]))))',
      table.date.replaceAll('/','-')],{timeout:48000,maxBuffer:250000,env:marketEnv()});
    if(result.status===0){
      const symbols=new Set(JSON.parse(result.stdout.toString('utf8')));
      for(const row of table.positions)if(!row[8]&&symbols.has(row[0]))row[8]='TPEx';
      console.log('GROUP_SHEET_EXCHANGES_OK');
    }else console.log('GROUP_SHEET_EXCHANGES_UNAVAILABLE');
  }
  return render(table);
}

// The approved opening has a query-only image, before the daily job starts.
// A layout release may refresh that image from the original frozen quotes.
// Never extend its lifetime, edit a delivered report or touch a ledger entry.
export async function refreshOpeningImage(query,now=Date.now(),makePNG=render,mediaId=()=>crypto.randomUUID()){
  const eligible=`r.stamp=0 AND r.png IS NOT NULL AND r.expires>?
    AND r.sent IS NULL AND r.sending IS NULL
    AND NOT EXISTS(SELECT 1 FROM tickets t WHERE t.generation=r.generation AND t.action IN ('buy','sell'))
    AND NOT EXISTS(SELECT 1 FROM reports newer WHERE newer.generation=r.generation AND newer.day>r.day)`;
  const [current]=await query(`SELECT r.key,r.summary,r.png,o.payload FROM reports r
    JOIN opening o USING(generation) JOIN binding b USING(generation)
    WHERE o.enabled=1 AND r.day=json_extract(o.payload,'$.date') AND ${eligible}`,[now]);
  if(!current)return 'inactive';
  const opening=JSON.parse(current.payload);
  if(!opening.market)return 'no frozen quotes';
  const {table,session}=dataForImage(opening,[],opening.market,[],opening.date);
  if(JSON.stringify(session)!==current.summary)throw Error('Opening summary mismatch');
  const png=makePNG(table).toString('base64');
  if(png===current.png)return 'unchanged';
  const saved=await query(`UPDATE reports AS r SET png=?,key=?
    WHERE r.key=? AND r.day=? AND r.summary=? AND ${eligible}
      AND EXISTS(SELECT 1 FROM opening o JOIN binding b USING(generation)
        WHERE o.generation=r.generation AND o.enabled=1 AND o.payload=?)
    RETURNING 1 AS done`,[png,mediaId(opening,now),current.key,opening.date,current.summary,now,current.payload]);
  return saved.length?'updated':'inputs changed';
}

// Each confirmed fill is an immutable ticket. Recheck the version in the
// write statement so late confirmations cannot be hidden by a slow render.
export async function build({query,marketData,day,now,makePNG=render}){
  const start=await query(`SELECT o.generation,o.payload FROM opening o
    JOIN binding b ON b.generation=o.generation WHERE o.enabled=1`);
  if(start.length!==1)return 'waiting for approved opening';
  const {generation:gen,payload}=start[0],opening=JSON.parse(payload);
  if(day<=opening.date)return 'no new session';
  const [current]=await query(`SELECT stamp,sending,sent FROM reports WHERE generation=? AND day=?`,[gen,day]);
  if(current?.sent!=null||current?.sending!=null)return 'delivery already started';
  const [counts]=await query(`SELECT COUNT(*) AS n FROM tickets WHERE generation=? AND action IN ('buy','sell')`,[gen]);
  if(current?.stamp===counts.n)return 'report ready';
  const tickets=await query(`SELECT id,day,action,data FROM tickets WHERE generation=?
    AND action IN ('buy','sell') AND day>? ORDER BY day,rowid`,[gen,opening.date]);
  const market=await marketData(day);
  if(!market)return 'official close not ready';
  const history=await query('SELECT day,summary FROM reports WHERE generation=? AND day<? ORDER BY day DESC LIMIT ?',[gen,day,priorSessions]);
  const {table,session}=dataForImage(opening,tickets,market,
    history.map(h=>({day:h.day,session:JSON.parse(h.summary)})),day);
  const png=makePNG(table).toString('base64');
  const saved=await query(`INSERT INTO reports(generation,day,key,png,expires,summary,stamp,retry_key)
    SELECT ?,?,?,?,?,?,?,? WHERE
    EXISTS(SELECT 1 FROM opening o JOIN binding b ON b.generation=o.generation WHERE o.enabled=1 AND o.generation=? AND o.payload=?)
    AND (SELECT COUNT(*) FROM tickets WHERE generation=? AND action IN ('buy','sell'))=?
    ON CONFLICT(generation,day) DO UPDATE SET key=excluded.key,png=excluded.png,
      expires=excluded.expires,summary=excluded.summary,stamp=excluded.stamp,retry_key=excluded.retry_key
    WHERE reports.sent IS NULL AND reports.sending IS NULL RETURNING 1 AS done`,
    [gen,day,crypto.randomUUID(),png,now+48*3600000,JSON.stringify(session),counts.n,crypto.randomUUID(),gen,payload,gen,counts.n]);
  await query('UPDATE reports SET png=NULL WHERE expires<? AND png IS NOT NULL',[now]);
  return saved.length?'report ready':'inputs changed';
}
