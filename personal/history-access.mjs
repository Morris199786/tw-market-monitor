import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {reportingSession,taipeiClock} from './settlement.mjs';
import {effectiveEvents,withinWeek} from './historical-replay.mjs';

// D1 CURRENT_TIMESTAMP is UTC. A Taipei account created just after midnight
// must not be offered the previous local trading day.
export function creationDay(a){
 const stamp=a.created_at;
 const utc=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp)?stamp.replace(' ','T')+'Z':stamp;
 return taipeiClock(new Date(utc)).session;
}

export async function historyAccess(db,a,state,clock=taipeiClock()){
 const today=clock.session,reportSession=reportingSession(clock),created=creationDay(a);
 const available=!!reportSession&&!state.pending_close&&a.tracking==='manual'&&!a.archived;
 const sessions=[],unsettled=[];
 const rows=await db.prepare(`SELECT id,kind,json_extract(payload,'$.session') AS day,
  json_extract(payload,'$.phase') AS phase,json_extract(payload,'$.targetId') AS target,
  json_type(payload,'$.after') AS after_type,json_type(payload,'$.valuation') AS valuation
  FROM ledger WHERE account_id=? AND kind IN ('buy','sell','reconcile') ORDER BY revision`).bind(a.id).all();
 const closed=new Set(),trades=new Map();
 for(const row of rows.results){
  if(row.kind!=='reconcile')trades.set(row.id,row.day);
  else if(row.phase==='day_edit'&&row.after_type==='null')trades.delete(row.target);
  else if(row.phase==='reopen_close')closed.delete(row.day);
  else if(row.valuation==='object')closed.add(row.day);
 }
 const firstFill=[...trades.values()].filter(Boolean).sort()[0];
 const firstGap=state.last_close?nextTradingDay(state.last_close):firstFill;
 const catchUp=firstGap&&firstGap>=created&&firstGap<reportSession&&isTradingDay(firstGap)?firstGap:null;
 const day=new Date(today+'T00:00:00Z');
 for(let i=0;i<7;i++,day.setUTCDate(day.getUTCDate()-1)){
  const d=day.toISOString().slice(0,10);
  if(d<created||!withinWeek(d,today))continue;
  if(closed.has(d)&&d<=state.last_close)sessions.push(d);
  else if(d<reportSession&&(!state.last_close||d>state.last_close)){
   unsettled.push(d);sessions.push(d);
  }
 }
 return {available,sessions,unsettled,catchUp,reportSession,today,created};
}

// Select only the portfolio's tickers. Fetching every exchange quote for
// every day of the account quickly exhausts a Worker's memory and query limit.
export async function replayInputs(db,id,b){
 const rows=(await db.prepare(`SELECT id,kind,revision,created_at,
   json_remove(payload,'$.priorState','$.beforeClose') AS payload
   FROM ledger WHERE account_id=? ORDER BY revision`).bind(id).all()).results;
 const history=effectiveEvents(rows),evidence=new Map();
 const days=[...history.closes.keys()];
 if(b.operation==='settle')days.push(b.session);
 if(!days.length)return {history,evidence};
 const symbols=new Set([...history.events.values()].map(x=>x.p.ticker).filter(Boolean));
 if(b.fill?.ticker)symbols.add(b.fill.ticker);
 const result=await db.prepare(`SELECT c.session,
    json_remove(c.payload,'$.quotes') AS header,
    (SELECT json_group_object(q.key,json(q.value))
     FROM json_each(c.payload,'$.quotes') q WHERE q.key IN (SELECT value FROM json_each(?))) AS quotes,
    CASE WHEN ? THEN json_object('date',json_extract(s.payload,'$.date'),
      'scores',json_extract(s.payload,'$.scores'),'score_dates',json_extract(s.payload,'$.score_dates'),
      'rebound',json_extract(s.payload,'$.rebound')) END AS signal
    FROM close_evidence c LEFT JOIN signals s ON s.session=c.session
    WHERE c.session IN (SELECT value FROM json_each(?))`)
   .bind(JSON.stringify([...symbols]),symbols.has('0050')||symbols.has('00992A')?1:0,JSON.stringify(days)).all();
 for(const row of result.results){
  const proof={...JSON.parse(row.header),quotes:JSON.parse(row.quotes)};
  if(row.signal&&!history.closes.get(row.session)?.rebound_signal){
   const sig=JSON.parse(row.signal);
   if(sig.date===row.session)proof.rebound_signal=sig;
  }
  evidence.set(row.session,proof);
 }
 return {history,evidence};
}
