// Only called after LIFF token verification. No ownership fields from clients,
// strategy accounts, recommendations, broker connections or message delivery.
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {syncEsb} from './book-esb.mjs';
import {replayBook} from './book-replay.mjs';
import {applyEntry,markBook,summarize} from './book-model.mjs';

const reject=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const stale=()=>reject('帳本已更新，請重新整理再核對。',409);
const str=JSON.stringify;
const fields='id,active,label,revision,last_event,latest,closed';
const find=(db,owner)=>db.prepare('SELECT '+fields+' FROM investment_books WHERE owner=?').bind(owner).first();
const positions=b=>b.groups.flatMap(g=>g.positions);
async function read(req,limit){
 if(Number(req.headers.get('content-length'))>limit)reject('檔案過大',413);
 const text=await req.text();
 if(text.length>limit)reject('檔案過大',413);
 try{const b=JSON.parse(text);if(b&&typeof b==='object'&&!Array.isArray(b))return b}catch{}
 reject('無法讀取帳本內容');
}
function dayValues(day,book,hasEsb){
 // Regular shares can close before the ESB data becomes available. A stale
 // mark may also be a newly added security whose market isn't known yet.
 const waitingEsb=!hasEsb&&positions(book).some(p=>p.ticker&&(p.estimated||p.markDate<day));
 return [day,str(book),str({...summarize(book),waitingEsb})];
}
export function putDay(db,id,day,book,revision,hasEsb=false){
 return db.prepare(`INSERT OR REPLACE INTO investment_days(book,day,state,summary)
  SELECT id,?,?,? FROM investment_books WHERE id=? AND active=1 AND revision=?`)
  .bind(...dayValues(day,book,hasEsb),id,revision);
}
// Group statements under D1's bound-parameter limit. All batches of rows
// participate in the same guarded write transaction, including long histories.
function putFrames(db,a,frames){
 const writes=[];
 for(let i=0;i<frames.length;i+=24){
  const rows=frames.slice(i,i+24);
  const tuples=rows.map(()=>'(?,?,?)').join(',');
  const values=rows.flatMap(f=>dayValues(f.day,f.state,f.hasEsb));
  writes.push(db.prepare(`WITH days(day,state,summary) AS (VALUES ${tuples})
   INSERT OR REPLACE INTO investment_days(book,day,state,summary)
   SELECT b.id,d.day,d.state,d.summary FROM investment_books b CROSS JOIN days d
   WHERE b.id=? AND b.revision=? AND b.active=1`).bind(...values,a.id,a.revision));
 }
 return writes;
}
const getDay=(db,id,day)=>db.prepare('SELECT day,state,summary FROM investment_days WHERE book=? AND day<=? ORDER BY day DESC LIMIT 1').bind(id,day).first();
function latestPossible(clock){
 if(clock.minute>=810)return clock.session;
 return new Date(Date.parse(clock.session)-86400000).toISOString().slice(0,10);
}
const previousDate=d=>new Date(Date.parse(d)-86400000).toISOString().slice(0,10);
async function closeRows(db,book,from,through,limit=15){
 const keys=[...new Set(positions(book).map(p=>p.ticker).filter(Boolean))];
 return (await db.prepare(`SELECT c.session,json_extract(c.payload,'$.session') stamp,
  json_extract(c.payload,'$.previousSession') prev,
  (SELECT json_group_object(q.key,json(q.value)) FROM json_each(c.payload,'$.quotes') q
    WHERE q.key IN (SELECT value FROM json_each(?))) quotes,
  e.session esbDay,
  (SELECT json_group_object(q.key,json(q.value)) FROM json_each(e.quotes) q
    WHERE q.key IN (SELECT value FROM json_each(?))) esb
  FROM close_evidence c LEFT JOIN investment_esb_closes e ON e.session=c.session
  WHERE c.session>? AND c.session<=? ORDER BY c.session LIMIT ?`)
  .bind(str(keys),str(keys),from,through,limit).all()).results;
}
function mergedQuotes(row){
 // Prefer an official regular-market close if the issue has changed boards.
 const esb=JSON.parse(row.esb||'{}');
 for(const [ticker,q] of Object.entries(esb))if(q?.market!=='esb'||q.session!==row.session)delete esb[ticker];
 return {...esb,...JSON.parse(row.quotes)};
}
// Save a statement for each available day. The same guard covers edits and
// background refresh, preventing a delayed close from replacing newer trades.
async function sync(db,a,clock){
 const end=latestPossible(clock);
 if(!a?.active||a.closed>end)return;
 const start=await getDay(db,a.id,a.latest);
 if(!start||start.day!==a.latest)return;
 let book=JSON.parse(start.state),closed=a.closed;
 const changes=[];
 // A late ESB snapshot may fill an earlier provisional statement once. Do
 // not reapply regular closes, overwrite verified marks or create trades.
 if(a.latest===closed&&JSON.parse(start.summary).waitingEsb){
  const late=await db.prepare('SELECT quotes FROM investment_esb_closes WHERE session=?').bind(closed).first();
  if(late){
   const esb=JSON.parse(late.quotes);
   for(const [ticker,q] of Object.entries(esb))if(q?.market!=='esb')delete esb[ticker];
   book=markBook(book,closed,esb,{missingOnly:true});
   changes.push(putDay(db,a.id,closed,book,a.revision,true));
  }
 }
 // Never let pre-trade closes consume the entire batch after a long gap.
 const rows=closed===end?[]:await closeRows(db,book,closed<a.latest?previousDate(a.latest):closed,end);
 for(const r of rows){
  if(r.session!==r.stamp||!isTradingDay(r.session)||nextTradingDay(r.prev)!==r.session||r.session<a.latest)continue;
  if(r.prev!==closed)for(const p of positions(book))if(p.markDate<r.prev)p.review=true;
  book=markBook(book,r.session,mergedQuotes(r));
  closed=r.session;
  changes.push(putDay(db,a.id,closed,book,a.revision,!!r.esbDay));
 }
 if(changes.length){
  changes.push(db.prepare('UPDATE investment_books SET revision=revision+1,latest=?,closed=? WHERE id=? AND revision=?')
   .bind(closed,closed,a.id,a.revision));
  await db.batch(changes);
 }
}
// The existing quarter-hour cron is independent of GitHub's scheduled jobs.
// Fetch the public market once per session, even if no book is open. A late
// or unavailable response must not prevent regular statements from closing.
export async function syncBookCloses(db,clock,fetcher=fetch){
 const status=await syncEsb(db,clock,fetcher);
 if(status==='unavailable')console.warn('BOOK_ESB_DEFERRED',clock.session);
 if(status==='saved')console.log('BOOK_ESB_SAVED',clock.session);
 await refreshBooks(db,clock);
 return status;
}
export async function refreshBooks(db,clock){
 if(clock.minute<840||!isTradingDay(clock.session))return;
 const {results}=await db.prepare(`SELECT ${fields} FROM investment_books
  WHERE active=1 AND (closed<(SELECT max(session) FROM close_evidence WHERE session<=?)
   OR (latest=closed AND closed<=? AND EXISTS(
    SELECT 1 FROM investment_days d JOIN investment_esb_closes e ON e.session=d.day
    WHERE d.book=investment_books.id AND d.day=investment_books.closed AND json_extract(d.summary,'$.waitingEsb')=1
   )))
  ORDER BY closed LIMIT 5`).bind(clock.session,clock.session).all();
 for(const a of results)await sync(db,a,clock);
}
async function report(db,a,clock,requested){
 const day=requested||a.latest;
 const row=await getDay(db,a.id,day);
 if(!row||row.day!==day)reject('查無指定日期的帳本',404);
 const book=JSON.parse(row.state);
 const dates=(await db.prepare('SELECT day,summary FROM investment_days WHERE book=? ORDER BY day').bind(a.id).all()).results
  .map(d=>({day:d.day,...JSON.parse(d.summary)}));
 const idx=dates.findIndex(d=>d.day===day),prior=dates[idx-1],summary=summarize(book);
 const pending=positions(book).filter(p=>p.review||p.estimated||p.markDate<day).length;
 const current=await db.prepare('SELECT revision FROM investment_books WHERE id=?').bind(a.id).first();
 if(!current||current.revision!==a.revision)stale();
 return {active:true,label:a.label,revision:a.revision,book,day,latest:a.latest,closed:a.closed,lastEvent:a.last_event,
  today:clock.session,entryDate:isTradingDay(clock.session)?clock.session:a.latest,summary,pending,dates,daily:prior?summary.cumulative-prior.cumulative:null,
  change:prior?summary.assets-prior.assets:null};
}

// The original workbook includes one older comparison sheet. The latest
// state's asOf is the opening boundary, even when that older sheet is visible.
async function entryDay(db,a,clock,date){
 if(!isTradingDay(date)||date>clock.session)reject('請選擇不晚於今天的交易日。');
 const row=await getDay(db,a.id,date);
 if(!row)reject('補登日期不可早於帳本期初日。');
 if(date<a.last_event){
  const latest=await db.prepare("SELECT json_extract(state,'$.asOf') opening FROM investment_days WHERE book=? AND day=?")
   .bind(a.id,a.latest).first();
  if(!latest?.opening)stale();
  if(date<latest.opening)reject('補登日期不可早於帳本期初日 '+latest.opening+'。');
 }
 return row;
}

async function record(db,a,b,preview,clock){
 if(typeof b.requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(b.requestId))reject('請重新核對這筆資料');
 const prior=await db.prepare('SELECT payload FROM investment_events WHERE book=? AND request=?').bind(a.id,b.requestId).first();
 if(prior){
  if(!preview&&str(JSON.parse(prior.payload).entry)===str(b.entry))return {saved:true};
  stale();
 }
 if(a.revision!==b.revision)stale();
 const e=b.entry,date=e?.date;
 const row=await entryDay(db,a,clock,date);
 const trade=e.type==='buy'||e.type==='sell';
 if(date<a.last_event){
  if(!trade)reject('只有買入和賣出可以補登至較早的交易日。');
  if(!preview&&!b.replayToken)reject('請先預覽補登結果。');
 }
 const before=JSON.parse(row.state),group=before.groups[e.group],position=group?.positions[e.index];
 const after=applyEntry(before,e);
 const added=e.type==='buy'&&!position,corrected=e.type==='adjust'&&e.shares>0;
 const p=added?after.groups[e.group].positions.at(-1):corrected?after.groups[e.group].positions[e.index]:position;
 const historical=trade&&date<a.latest;
 const quotes=new Map();
 const needMark=added||corrected&&e.mark===undefined&&p.ticker!==position.ticker;
 if(date<=a.closed&&p?.ticker&&(historical||needMark)){
  const rows=await closeRows(db,{groups:[{positions:[p]}]},previousDate(date),historical?a.closed:date,-1);
  for(const q of rows)quotes.set(q.session,{...q,prices:mergedQuotes(q)});
  const q=quotes.get(date);
  if(needMark&&q?.stamp===date&&nextTradingDay(q.prev)===date){
   const priced=markBook(after,date,q.prices);
   const ps=after.groups[e.group].positions;
   const index=added?ps.length-1:e.index;
   ps[index]=priced.groups[e.group].positions[index];
  }
 }
 const meta={group:group?.name,to:after.groups[e.to]?.name,ticker:p?.ticker||e.ticker,name:p?.name||e.name,category:p?.category};
 if(e.type==='adjust')meta.target={ticker:position.ticker,name:position.name};
 if(trade&&date<clock.session)meta.backfill=true;
 const {replay,frames=[],anchors=[]}=historical?await replayBook(db,a,b,before,after,quotes):{};
 if(preview)return {before,after,meta,summary:summarize(after),replay};
 if((date<a.last_event||b.replayToken)&&b.replayToken!==replay?.token)stale();

 // Commit the journal, all affected statements and their new revision together.
 // Every statement checks the original revision, including legacy target binding.
 const guard='EXISTS(SELECT 1 FROM investment_books WHERE id=? AND active=1 AND revision=?)';
 const writes=[db.prepare(`INSERT INTO investment_events(book,revision,request,day,payload)
   SELECT id,revision+1,?,?,? FROM investment_books WHERE id=? AND revision=? AND active=1`)
   .bind(b.requestId,date,str({entry:e,meta}),a.id,a.revision)];
 for(const {revision,target} of anchors){
  writes.push(db.prepare("UPDATE investment_events SET payload=json_set(payload,'$.meta.target',json(?)) WHERE book=? AND revision=? AND "+guard)
   .bind(str(target),a.id,revision,a.id,a.revision));
 }
 if(!historical&&date<a.latest){
  // A non-trade may precede price-only snapshots, never a later journal entry.
  writes.push(db.prepare('DELETE FROM investment_days WHERE book=? AND day>? AND '+guard).bind(a.id,date,a.id,a.revision));
 }
 writes.push(putDay(db,a.id,date,after,a.revision,!!quotes.get(date)?.esbDay));
 writes.push(...putFrames(db,a,frames));
 const latest=historical?a.latest:date;
 const lastEvent=date<a.last_event?a.last_event:date;
 writes.push(db.prepare(`UPDATE investment_books SET revision=revision+1,latest=?,last_event=?,
   closed=CASE WHEN closed>? THEN ? ELSE closed END WHERE id=? AND active=1 AND revision=?`)
   .bind(latest,lastEvent,latest,latest,a.id,a.revision));
 const r=await db.batch(writes);
 if(!r[0].meta.changes||!r.at(-1).meta.changes)stale();
 return {saved:true};
}

export async function bookRequest(req,db,owner,clock){
 const url=new URL(req.url),route=url.pathname.slice('/api/books'.length);
 const get=req.method==='GET',post=req.method==='POST';
 const b=post?await read(req,32000):null;
 let a=await find(db,owner);
 if(route==='/status'&&get){
  // Recheck the LINE Login owner even if a download card was forwarded.
  if(!a?.active)return {active:false};
  if(url.searchParams.has('excel')&&!await db.prepare(
   'SELECT 1 FROM investment_excel_permit WHERE singleton=1 AND book=? AND owner=?'
  ).bind(a.id,owner).first())return {active:false};
  return {active:true,label:a.label};
 }
 if(route==='/create')reject('多帳戶投資帳本已停止開放建立。',410);
 if(!a?.active){
  if(!route&&get)return {active:false};
  reject('此 LINE 帳號沒有可開啟的投資帳本，請確認登入身分。',404);
 }
 if(!route&&get){
  await sync(db,a,clock);
  a=await find(db,owner);
  if(url.searchParams.has('at')){
   const date=url.searchParams.get('at');
   const row=await entryDay(db,a,clock,date);
   return {...await report(db,a,clock,row.day),entryDate:date};
  }
  return report(db,a,clock,url.searchParams.get('day'));
 }
 if(route==='/source'&&get){
  const row=await db.prepare('SELECT sheets FROM investment_books WHERE id=?').bind(a.id).first();
  return {sheets:JSON.parse(row.sheets)};
 }
 if(route==='/events'&&get){
  const cursor=Number(url.searchParams.get('before')||a.revision+1);
  if(!Number.isSafeInteger(cursor)||cursor<1)reject('請核對紀錄頁碼');
  const {results}=await db.prepare('SELECT revision,day,payload FROM investment_events WHERE book=? AND revision<? ORDER BY revision DESC LIMIT 101')
   .bind(a.id,cursor).all();
  return {events:results.slice(0,100).map(r=>({revision:r.revision,day:r.day,...JSON.parse(r.payload)})),more:results.length>100};
 }
 if((route==='/entry'||route==='/preview')&&post)return record(db,a,b,route==='/preview',clock);
 reject('找不到帳本功能',404);
}
