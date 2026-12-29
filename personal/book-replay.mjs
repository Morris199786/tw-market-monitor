// Rebuild from the end of the selected trading day. Later events remain in the
// journal with their original request IDs and are applied by date, then revision.
import {applyEntry,markBook,summarize,validateBook} from './book-model.mjs';
import {normalizeTicker} from './ticker.mjs';
import {nextTradingDay} from './calendar.mjs';

const conflict=message=>{throw Object.assign(new Error(message),{status:409})};
const identify=p=>({ticker:p.ticker,name:p.name});
const matching=(p,key)=>key.ticker?p.ticker===key.ticker:!p.ticker&&p.name===key.name;

// Indexes in the original form only identify rows at that point in time. A
// historic sale may remove a row, or a buy may join what used to be a new lot.
function rebind(book,{entry,meta},target){
 const e={...entry};
 if(!['buy','sell','adjust'].includes(e.type))return e;
 const rows=book.groups[e.group].positions;
 const key=target||{ticker:normalizeTicker(meta.ticker||e.ticker),name:meta.name};
 const index=rows.findIndex(p=>matching(p,key));
 if(index!==-1){
  if(!key.ticker&&rows.slice(index+1).some(p=>matching(p,key)))conflict('同名持股無法辨識，請先核對代號');
  e.index=index;
 }else if(e.type==='buy'&&key.ticker){
  delete e.index;
  e.ticker=key.ticker;
  e.name=meta.name||key.ticker;
  e.category=meta.category||'未分類';
 }else conflict(e.type==='sell'?'沒有可供賣出的持股':'找不到要校正的持股');
 return e;
}

// Keep the prices, manual marks, quote dates and review flags actually used
// for each existing account. Re-fetch historical marks only for the additional
// exposure (for instance a position that the original sale had closed out).
const priceFields=['mark','markDate','review','estimated','checkedThrough','officialName','market'];
function restoreMarks(state,saved){
 for(const [i,g] of state.groups.entries()){
  const positions=saved.groups[i].positions;
  for(const p of g.positions){
   const original=positions.find(q=>matching(q,p));
   if(!original||original.markDate<p.markDate)continue;
   for(const field of priceFields){
    if(Object.hasOwn(original,field))p[field]=original[field];
    else delete p[field];
   }
  }
 }
}

async function previewToken(payload){
 const bytes=new TextEncoder().encode(JSON.stringify(payload));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}

export async function replayBook(db,a,request,before,after,quotes){
 const {date}=request.entry;
 const {results:events}=await db.prepare('SELECT revision,day,payload FROM investment_events WHERE book=? AND day>? ORDER BY day,revision')
  .bind(a.id,date).all();
 const {results:days}=await db.prepare("SELECT day,state FROM investment_days WHERE book=? AND day>? ORDER BY day")
  .bind(a.id,date).all();
 if(days.at(-1)?.day!==a.latest)conflict('帳本已更新，請重新整理後再補登。');
 let state=after,original=before,i=0;
 const frames=[],anchors=[];
 for(const day of days){
  const saved=JSON.parse(day.state);
  let end=i;
  while(end<events.length&&events[end].day===day.day)end++;
  const batch=events.slice(i,end).map(row=>({revision:row.revision,...JSON.parse(row.payload)}));
  // Old correction records identify the *new* ticker. Recover the original
  // target once on the unchanged timeline, before any row numbers can shift.
  const legacy=batch.some(x=>x.entry.type==='adjust'&&!x.meta.target);
  for(const event of batch){
   const {entry:e,meta}=event;
   try{
    let target=meta.target;
    if(e.type==='adjust'&&!target){
     target=identify(original.groups[e.group].positions[e.index]);
     anchors.push({revision:event.revision,target});
    }
    if(legacy)original=applyEntry(original,rebind(original,event,target));
    state=applyEntry(state,rebind(state,event,target));
   }catch(err){
    const detail=err.status?err.message:'請核對該日的帳務紀錄';
    conflict(day.day+' '+[meta.group,meta.ticker].filter(Boolean).join(' ')+' 無法重算，'+detail+'。未儲存補登。');
   }
  }
  i=end;
  if(!batch.length)state=validateBook(state);
  restoreMarks(state,saved);
  const quote=quotes.get(day.day);
  if(quote&&day.day<=a.closed&&quote.stamp===day.day&&nextTradingDay(quote.prev)===day.day){
   state=markBook(state,day.day,quote.prices,{missingOnly:true});
  }
  frames.push({day:day.day,state,hasEsb:!!quote?.esbDay});
  original=saved;
 }
 if(i!==events.length)conflict('後續紀錄缺少對應的帳本日期，未儲存補登。');
 const replay={through:a.latest,days:days.length+1,events:i,before:summarize(original),after:summarize(state)};
 replay.token=await previewToken([a.id,a.revision,request.requestId,request.entry,after,frames]);
 return {replay,frames,anchors};
}
