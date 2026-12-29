// Read-only market valuation for the overview and holdings screens. This does
// not reconcile fills, append performance points, or change the plan state.
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {sessionUnits,suspension,rightsOnly} from './exchange-events.mjs';
import {costs} from './costs.mjs';
import {reportingSession,taipeiClock} from './settlement.mjs';

const positive=n=>Number.isFinite(n)&&n>0;
function markPosition(position,account,asOf,q,unresolved){
 const p={...position};
 delete p.valuationFallback;
 delete p.valuationAsOf;
 const fallback=reason=>({...p,valuationFallback:reason+'，沿用記帳價'});
 // Purchases, additions and partial sales all advance interest_through.
 // Do not replace the actual fill with a price from before that transaction.
 const from=p.interest_through||p.entry_date;
 if(p.entry_date>asOf||from>asOf)return fallback('成交日收盤價待更新');
 if(unresolved)return fallback('前期除權息待核對');
 const halt=suspension(p.ticker,asOf);
 if(halt){
  if(q||!p.entry_date||p.entry_date>=halt.from)return fallback('停牌資料待核對');
  // On the morning trading resumes, sessionUnits has already converted shares.
  p.mark=halt.price/(p.splitEffective===halt.resume?halt.split:1);
  p.valuationAsOf=halt.asOf;
 }else{
  if(!q||q.session!==asOf||!positive(q.close)||typeof q.corporateAction!=='boolean'||
     p.splitEffective>asOf)return fallback('缺少有效收盤價');
  if(q.corporateAction&&account.last_close!==asOf&&p.entry_date!==asOf&&!rightsOnly(p.ticker,asOf,q))
   return fallback('除權息待核對');
  p.mark=q.close;
  if(!p.name&&typeof q.name==='string'&&q.name)p.name=q.name;
 }
 if(account.mode==='margin'&&p.principal>0){
  const days=(Date.parse(asOf)-Date.parse(from))/86400000;
  if(!Number.isInteger(days)||days<0||!Number.isFinite(p.interest))
   return {...position,valuationFallback:'利息日期待核對，沿用記帳價'};
  p.interest+=p.principal*costs(account.costs).interestRate*days/365;
  p.interest_through=asOf;
 }
 return p;
}

export async function inventoryAtClose(db,account,clock=taipeiClock()){
 if(!account.positions.length)return null;
 const end=reportingSession({...clock,minute:clock.minute>=810?clock.minute:0});
 if(!end||account.last_close>end)return null;
 // One dated official snapshot, filtered in D1. A late import is picked up on
 // the next read even when the account revision is unchanged.
 const row=await db.prepare(`WITH latest AS (
    SELECT session,payload FROM close_evidence WHERE session<=? ORDER BY session DESC LIMIT 1
   ) SELECT session,json_extract(payload,'$.session') AS stamp,
    json_extract(payload,'$.previousSession') AS previous,
    (SELECT json_group_object(q.key,json(q.value)) FROM json_each(latest.payload,'$.quotes') q
      WHERE q.key IN (SELECT value FROM json_each(?))) AS quotes
    FROM latest`).bind(end,JSON.stringify(account.positions.map(p=>p.ticker))).first();
 if(!row||!isTradingDay(row.session)||row.stamp!==row.session||
    !isTradingDay(row.previous)||nextTradingDay(row.previous)!==row.session||
    row.session<account.last_close)return null;
 const asOf=row.session,quotes=JSON.parse(row.quotes);
 // Look for earlier unresolved adjustments across a gap. Reading only the
 // newest quote after a split could multiply an old quantity by a new price.
 const baseline=account.last_close||account.positions.map(p=>p.entry_date).sort()[0];
 const unresolved=new Set();
 if(baseline&&nextTradingDay(baseline)<asOf){
  const held=new Map(account.positions.map(p=>[p.ticker,p.entry_date]));
  const {results}=await db.prepare(`SELECT c.session,q.key AS ticker,q.value AS quote
   FROM close_evidence c,json_each(c.payload,'$.quotes') q
   WHERE c.session>? AND c.session<? AND q.key IN (SELECT value FROM json_each(?))
    AND json_extract(q.value,'$.corporateAction')=1`)
    .bind(baseline,asOf,JSON.stringify([...held.keys()])).all();
  for(const item of results){
   if(held.get(item.ticker)<item.session&&!rightsOnly(item.ticker,item.session,JSON.parse(item.quote)))
    unresolved.add(item.ticker);
  }
 }
 const positions=sessionUnits(account,clock.session).positions.map(p=>
   markPosition(p,account,asOf,quotes[p.ticker],unresolved.has(p.ticker)));
 return {asOf,positions,partial:positions.some(p=>!!p.valuationFallback)};
}
