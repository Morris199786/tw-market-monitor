// Only called after LIFF token verification. No ownership fields from clients,
// strategy accounts, recommendations, broker connections or message delivery.
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {validateBook,applyEntry,markBook,summarize} from './book-model.mjs';

const reject=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const stale=()=>reject('帳本已更新，請重新整理再核對。',409);
const str=JSON.stringify;
const fields='id,active,label,revision,last_event,latest,closed';
const find=(db,owner)=>db.prepare('SELECT '+fields+' FROM investment_books WHERE owner=?').bind(owner).first();
const positions=b=>b.groups.flatMap(g=>g.positions);
async function digest(s){
 const d=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
 return Array.from(new Uint8Array(d),x=>x.toString(16).padStart(2,'0')).join('');
}
async function read(req,limit){
 if(Number(req.headers.get('content-length'))>limit)reject('檔案過大',413);
 const text=await req.text();
 if(text.length>limit)reject('檔案過大',413);
 try{const b=JSON.parse(text);if(b&&typeof b==='object'&&!Array.isArray(b))return b}catch{}
 reject('無法讀取帳本內容');
}
// Values are inert text/numbers. Never execute spreadsheet expressions.
function archive(arr){
 if(!Array.isArray(arr)||arr.length!==4)reject('需要四張工作表的原始資料');
 return arr.map((s,i)=>{
  if(s?.name!==['1','2','Me','chart'][i]||!Array.isArray(s.cells)||!s.cells.length||s.cells.length>5000)reject('原始工作表格式錯誤');
  const seen=new Set();
  const cells=s.cells.map(c=>{
   if(!Array.isArray(c)||c.length!==4||typeof c[0]!=='string'||!/^([A-Z]|A[A-Z])[1-9]\d{0,2}$/.test(c[0])||seen.has(c[0])||
    ![1,2,3].every(k=>typeof c[k]==='string'&&c[k].length<=2000||k===1&&Number.isFinite(c[k])))reject('原始儲存格格式錯誤');
   seen.add(c[0]);return c;
  });
  return {name:s.name,cells};
 });
}
async function stage(db,owner,b,clock){
 const title=b.label?.trim?.();
 if(!title||title.length>36||!b.data?.previousBook)reject('需要帳本名稱及完整的期初檔');
 const book=validateBook(b.data),previous=validateBook(b.data.previousBook),sheets=archive(b.data.sourceSheets);
 if(!isTradingDay(book.asOf)||book.asOf>clock.session||previous.asOf>=book.asOf||
  previous.groups.length!==book.groups.length||Math.abs(summarize(previous).cumulative-book.previousPnl)>.01||
  positions(book).some(p=>p.markDate>book.asOf||p.checkedThrough>book.asOf))
  reject('請核對期初日、前期日期及累計損益');
 const code=b.code?.trim();
 if(code&&!/^[a-f0-9]{32}$/i.test(code))reject('請貼上帳本使用者提供的完整配對碼');
 // Recipient issues a single-use write capability. It never authorizes a read.
 if(!code)await db.prepare('INSERT OR IGNORE INTO investment_books(id,owner) VALUES(?,?)').bind(crypto.randomUUID(),owner).run();
 const result=await db.prepare(`UPDATE investment_books SET opening=?,previous=?,sheets=?,label=?,invite=NULL,expires=NULL
   WHERE active=0 AND opening IS NULL AND ${code?'invite=? AND expires>?':'owner=?'}`)
  .bind(str(book),str(previous),str(sheets),title,...(code?[await digest(code.toLowerCase()),Date.now()]:[owner])).run();
 if(!result.meta.changes)reject('此帳戶已有名單，或配對碼已失效。請先確認使用者。',409);
 return {prepared:true};
}
function putDay(db,id,day,book,revision){
 return db.prepare(`INSERT OR REPLACE INTO investment_days(book,day,state,summary)
  SELECT id,?,?,? FROM investment_books WHERE id=? AND active=1 AND revision=?`)
  .bind(day,str(book),str(summarize(book)),id,revision);
}
async function activate(db,a){
 const source=await db.prepare('SELECT opening,previous FROM investment_books WHERE id=?').bind(a.id).first();
 if(!source?.opening||a.active)stale();
 const book=JSON.parse(source.opening),prior=JSON.parse(source.previous);
 const r=await db.batch([
  db.prepare('UPDATE investment_books SET active=1,revision=1,latest=?,closed=?,last_event=? WHERE id=? AND active=0 AND opening IS NOT NULL')
   .bind(book.asOf,book.asOf,book.asOf,a.id),
  putDay(db,a.id,prior.asOf,prior,1),putDay(db,a.id,book.asOf,book,1)
 ]);
 if(!r[0].meta.changes)stale();
 return {active:true};
}
const getDay=(db,id,day)=>db.prepare('SELECT day,state FROM investment_days WHERE book=? AND day<=? ORDER BY day DESC LIMIT 1').bind(id,day).first();
function latestPossible(clock){
 if(clock.minute>=810)return clock.session;
 return new Date(Date.parse(clock.session)-86400000).toISOString().slice(0,10);
}
const previousDate=d=>new Date(Date.parse(d)-86400000).toISOString().slice(0,10);
async function closeRows(db,book,from,through){
 const keys=[...new Set(positions(book).map(p=>p.ticker).filter(Boolean))];
 return (await db.prepare(`SELECT c.session,json_extract(c.payload,'$.session') stamp,
  json_extract(c.payload,'$.previousSession') prev,
  (SELECT json_group_object(q.key,json(q.value)) FROM json_each(c.payload,'$.quotes') q
    WHERE q.key IN (SELECT value FROM json_each(?))) quotes
  FROM close_evidence c WHERE c.session>? AND c.session<=? ORDER BY c.session LIMIT 15`)
  .bind(str(keys),from,through).all()).results;
}
// Save a statement for each available day. The same guard covers edits and
// background refresh, preventing a delayed close from replacing newer trades.
async function sync(db,a,clock){
 const end=latestPossible(clock);
 if(!a?.active||a.closed>=end)return;
 const start=await getDay(db,a.id,a.latest);
 if(!start||start.day!==a.latest)return;
 let book=JSON.parse(start.state),closed=a.closed;
 // Never let pre-trade closes consume the entire batch after a long gap.
 const rows=await closeRows(db,book,closed<a.latest?previousDate(a.latest):closed,end);
 const changes=[];
 for(const r of rows){
  if(r.session!==r.stamp||!isTradingDay(r.session)||nextTradingDay(r.prev)!==r.session||r.session<a.latest)continue;
  if(r.prev!==closed)for(const p of positions(book))if(p.markDate<r.prev)p.review=true;
  book=markBook(book,r.session,JSON.parse(r.quotes));
  closed=r.session;
  changes.push(putDay(db,a.id,closed,book,a.revision));
 }
 if(changes.length){
  changes.push(db.prepare('UPDATE investment_books SET revision=revision+1,latest=?,closed=? WHERE id=? AND revision=?')
   .bind(closed,closed,a.id,a.revision));
  await db.batch(changes);
 }
}
export async function refreshBooks(db,clock){
 if(clock.minute<840||!isTradingDay(clock.session))return;
 const {results}=await db.prepare(`SELECT ${fields} FROM investment_books
  WHERE active=1 AND closed<(SELECT max(session) FROM close_evidence WHERE session<=?)
  ORDER BY closed LIMIT 5`).bind(clock.session).all();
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

async function record(db,a,b,preview,clock){
 if(typeof b.requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(b.requestId))reject('請重新核對這筆資料');
 const prior=await db.prepare('SELECT payload FROM investment_events WHERE book=? AND request=?').bind(a.id,b.requestId).first();
 if(prior){
  if(!preview&&str(JSON.parse(prior.payload).entry)===str(b.entry))return {saved:true};
  stale();
 }
 if(a.revision!==b.revision)stale();
 const e=b.entry,date=e?.date;
 if(!isTradingDay(date)||date>clock.session||date<a.last_event)reject('請選擇最近一筆紀錄當天至今天之間的交易日');
 // Edits must be chronological. Only price-only days can follow a backfill.
 const row=await getDay(db,a.id,date);
 const before=JSON.parse(row.state),group=before.groups[e.group],position=group?.positions[e.index];
 const after=applyEntry(before,e);
 const added=e.type==='buy'&&!position,corrected=e.type==='adjust'&&e.shares>0;
 const p=added?after.groups[e.group].positions.at(-1):corrected?after.groups[e.group].positions[e.index]:position;
 if(date<=a.closed&&p?.ticker&&(added||corrected&&e.mark===undefined&&p.ticker!==position.ticker)){
  // A new symbol can have a close even if it was not in that day's book.
  // Do not reprice other accounts or replace a hand-checked same-day mark.
  const q=(await closeRows(db,{groups:[{positions:[p]}]},previousDate(date),date))[0];
  if(q?.stamp===date&&nextTradingDay(q.prev)===date){
   const priced=markBook(after,date,JSON.parse(q.quotes));
   const rows=after.groups[e.group].positions;
   const index=added?rows.length-1:e.index;
   rows[index]=priced.groups[e.group].positions[index];
  }
 }
 const meta={group:group?.name,to:after.groups[e.to]?.name,ticker:p?.ticker||e.ticker,name:p?.name||e.name,category:p?.category};
 if(preview)return {before,after,meta,summary:summarize(after)};
 const guard='EXISTS(SELECT 1 FROM investment_books WHERE id=? AND active=1 AND revision=?)';
 const r=await db.batch([
  db.prepare(`INSERT INTO investment_events(book,revision,request,day,payload)
   SELECT id,revision+1,?,?,? FROM investment_books WHERE id=? AND revision=? AND active=1`)
   .bind(b.requestId,date,str({entry:e,meta}),a.id,a.revision),
  db.prepare('DELETE FROM investment_days WHERE book=? AND day>? AND '+guard).bind(a.id,date,a.id,a.revision),
  putDay(db,a.id,date,after,a.revision),
  db.prepare(`UPDATE investment_books SET revision=revision+1,latest=?,last_event=?,
    closed=CASE WHEN closed>? THEN ? ELSE closed END WHERE id=? AND revision=?`)
   .bind(date,date,date,date,a.id,a.revision)
 ]);
 if(!r[0].meta.changes||!r.at(-1).meta.changes)stale();
 return {saved:true};
}

export async function bookRequest(req,db,owner,clock){
 const url=new URL(req.url),route=url.pathname.slice('/api/books'.length);
 const get=req.method==='GET',post=req.method==='POST';
 const b=post?await read(req,route==='/stage'?200000:32000):null;
 if(route==='/stage'&&post)return stage(db,owner,b,clock);
 let a=await find(db,owner);
 if(route==='/pair'&&post){
  const code=crypto.randomUUID().replaceAll('-',''),expires=Date.now()+30*60*1000;
  const r=await db.prepare(`INSERT INTO investment_books(id,owner,invite,expires) VALUES(?,?,?,?)
   ON CONFLICT(owner) DO UPDATE SET invite=excluded.invite,expires=excluded.expires
   WHERE active=0 AND opening IS NULL`).bind(crypto.randomUUID(),owner,await digest(code),expires).run();
  if(!r.meta.changes)reject('已經有專屬名單，請重新整理。',409);
  return {code,expires};
 }
 if(!a?.active){
  if(!route&&get){
   const data=a?.label&&await db.prepare('SELECT opening FROM investment_books WHERE id=?').bind(a.id).first();
   if(!data?.opening)return {active:false};
   const book=JSON.parse(data.opening),items=positions(book);
   return {active:false,ready:true,label:a.label,asOf:book.asOf,groups:book.groups.length,count:items.length,
    securities:new Set(items.map(p=>p.ticker||p.name)).size,assets:summarize(book).assets};
  }
  if(a&&post&&route==='/activate')return activate(db,a);
  if(a&&post&&route==='/discard'){
   await db.prepare('DELETE FROM investment_books WHERE id=? AND active=0').bind(a.id).run();
   return {removed:true};
  }
  reject('請先建立自己的記帳帳本',404);
 }
 if(!route&&get){
  await sync(db,a,clock);
  a=await find(db,owner);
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
