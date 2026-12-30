// All amounts are TWD; shares are integer units, cost and mark are per share.
// A group owns its own cash and cost basis. Reserves are a separate statement.
import {normalizeTicker,validTicker} from './ticker.mjs';

function invalid(message){
 throw Object.assign(new Error(message),{status:400});
}
function record(value,label){
 if(!value||typeof value!=='object'||Array.isArray(value))invalid(label+'格式不正確');
 return value;
}
function list(value,label){
 if(!Array.isArray(value))invalid(label+'格式不正確');
 return value;
}
function label(value,field){
 if(typeof value!=='string'||!value.trim()||value.length>80||/[<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value))
  invalid('請檢查'+field+'，限 1 至 80 個字');
 return value.trim();
}
function day(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||
    !Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)
  invalid('日期格式不正確，請使用 YYYY-MM-DD');
 return value;
}
function amount(n,field='金額'){
 if(!Number.isFinite(n)||Math.abs(n)*100>Number.MAX_SAFE_INTEGER)invalid('請檢查'+field+'的數值及範圍');
 return n;
}
function nonnegative(n,field){
 if(amount(n,field)<0)invalid(field+'不可為負數');
 return n;
}
function positive(n,field){
 if(amount(n,field)<=0)invalid(field+'須大於零');
 return n;
}
function quantity(n,allowZero=false){
 if(!Number.isSafeInteger(n)||n<(allowZero?0:1))invalid('請輸入整數股數，1 張等於 1,000 股');
 return n;
}
function symbol(raw){
 const ticker=normalizeTicker(raw);
 if(!validTicker(ticker))invalid('請輸入完整股票或 ETF 代號，如 00980A');
 return ticker;
}
function position(input,asOf){
 const p=record(input,'持股');
 const result={
  ticker:p.ticker===''?'':symbol(p.ticker),
  name:label(p.name,'標的名稱'),shares:quantity(p.shares),cost:positive(p.cost,'買入均價'),
  mark:positive(p.mark,'收盤價'),markDate:p.markDate===undefined?asOf:day(p.markDate),
  category:label(p.category,'分類')
 };
 if(result.ticker&&p.officialName!==undefined)result.officialName=label(p.officialName,'證券名稱');
 if(result.ticker&&['twse','tpex','esb'].includes(p.market))result.market=p.market;
 if(result.markDate<asOf)invalid('收盤價日期早於期初日');
 amount(result.shares*result.cost,'持股成本');
 amount(result.shares*result.mark,'持股市值');
 for(const field of ['review','estimated']){
  if(p[field]!==undefined&&typeof p[field]!=='boolean')invalid('持股狀態格式不正確');
  if(p[field])result[field]=true;
 }
 if(p.checkedThrough!==undefined)result.checkedThrough=day(p.checkedThrough);
 if(p.weightGroups!==undefined){
  const ids=list(p.weightGroups,'原表占比分母');
  if(!ids.length||new Set(ids).size!==ids.length||ids.some(i=>!Number.isInteger(i)||i<0))invalid('原表占比組別有誤');
  result.weightGroups=[...ids];
 }
 return result;
}
function reserves(input){
 const r=record(input,'其他資產');
 return {asOf:day(r.asOf),rate:positive(r.rate,'美元匯率'),items:list(r.items,'其他資產明細').map(row=>{
  record(row,'其他資產明細');
  return {name:label(row.name,'其他資產名稱'),twd:amount(row.twd,'台幣金額'),usd:amount(row.usd,'美元金額'),
   deposit:amount(row.deposit,'定存'),interest:amount(row.interest,'利息')};
 })};
}

// Rebuild the whitelisted shape instead of trusting computed totals, account IDs
// or any other imported metadata. Multiple unidentified rows must remain distinct.
export function validateBook(input){
 const b=record(input,'帳本'),asOf=day(b.asOf);
 const groups=list(b.groups,'帳戶組別').map(g=>{
  record(g,'帳戶組別');
  const seen=new Set();
  const positions=list(g.positions,'持股清單').map(p=>{
   const row=position(p,asOf);
   if(row.ticker&&seen.has(row.ticker))invalid('同一組已有此代號，請更新原持股');
   seen.add(row.ticker);
   return row;
  });
  return {name:label(g.name,'組別名稱'),cash:nonnegative(g.cash,'現金餘額'),realized:amount(g.realized,'已實現損益'),positions};
 });
 if(!groups.length)invalid('至少需要一個帳戶組別');
 if(groups.some(g=>g.positions.some(p=>p.weightGroups?.some(i=>i>=groups.length))))invalid('原表占比組別不存在');
 const names=new Set(groups.map(g=>g.name.normalize('NFKC').toUpperCase()));
 if(names.size!==groups.length)invalid('帳戶組別名稱不可重複');
 const history=list(b.history,'半年損益').map(h=>{
  record(h,'半年損益');
  if(list(h.amounts,'各組損益').length!==groups.length)invalid('半年損益與組別數量不符');
  return {period:label(h.period,'期間'),amounts:h.amounts.map(v=>amount(v,'半年損益'))};
 });
 const trend=list(b.trend,'歷史曲線').map(t=>{
  record(t,'歷史曲線');
  return {date:day(t.date),value:amount(t.value,'歷史損益')};
 });
 return {asOf,groups,history,previousPnl:amount(b.previousPnl,'前期損益'),trend,reserves:reserves(b.reserves)};
}

function balance(group,change){
 // Eliminate floating-point dust around a zero balance without rounding costs.
 const next=amount(group.cash+change,'現金餘額');
 if(next< -1e-7)invalid('本組現金不足，請先記錄入金或核對金額');
 group.cash=Math.abs(next)<1e-7?0:next;
}
function select(rows,index,field){
 if(!Number.isInteger(index)||index<0||index>=rows.length)invalid('請重新選擇'+field);
 return rows[index];
}
function adjust(group,p,e){
 if(quantity(e.shares,true)===0){
  group.positions.splice(e.index,1);
  return;
 }
 const ticker=e.ticker===undefined||(e.ticker===''&&!p.ticker)?p.ticker:symbol(e.ticker);
 const changed=p.ticker&&ticker!==p.ticker;
 if(changed){delete p.market;delete p.officialName}
 p.ticker=ticker;
 if(e.name!==undefined)p.name=label(e.name,'標的名稱');
 if(e.category!==undefined)p.category=label(e.category,'分類');
 p.shares=e.shares;
 p.cost=positive(e.price,'買入均價');
 if(e.mark!==undefined){
  p.mark=positive(e.mark,'收盤價');
  p.markDate=e.date;
  delete p.estimated;
 }else if(changed){
  // Never attribute the old security's closing price to the new code.
  p.mark=p.cost;
  p.markDate=e.date;
  p.estimated=true;
 }
 delete p.review;
 p.checkedThrough=e.date;
}
function trade(group,p,e){
 const shares=quantity(e.shares),price=positive(e.price,'成交單價');
 const fees=nonnegative(e.fee===undefined?0:e.fee,'手續費')+nonnegative(e.tax===undefined?0:e.tax,'交易稅');
 const gross=amount(price*shares,'成交金額');
 if(p&&e.ticker!==undefined&&!(e.ticker===''&&!p.ticker)&&symbol(e.ticker)!==p.ticker)
  invalid('代號與持股不符，請重新選擇');
 if(e.type==='sell'){
  if(shares>p.shares)invalid('賣出股數超過本組持股');
  const net=gross-fees;
  balance(group,net);
  group.realized+=net-p.cost*shares;
  p.shares-=shares;
  if(!p.shares)group.positions.splice(e.index,1);
  return;
 }
 const outlay=gross+fees;
 balance(group,-outlay);
 if(p){
  p.cost=(p.shares*p.cost+outlay)/(p.shares+shares);
  p.shares+=shares;
 }else{
  const ticker=symbol(e.ticker);
  group.positions.push({ticker,name:e.name??ticker,category:e.category??'未分類',
   shares,cost:outlay/shares,mark:price,markDate:e.date,estimated:true,checkedThrough:e.date});
 }
}

// Work on a fresh copy. Invalid edits never mutate a caller's displayed book.
export function applyEntry(book,entry){
 const next=validateBook(book),e=record(entry,'記帳資料');
 if(day(e.date)<next.asOf)invalid('記帳日不可早於期初日');
 if(e.type==='reserves'){
  next.reserves=reserves(e.reserves);
  if(next.reserves.asOf>e.date)invalid('其他資產日期不可晚於記帳日');
  return next;
 }
 const group=select(next.groups,e.group,'帳戶組別');
 switch(e.type){
  case 'rename':
   group.name=label(e.name,'組別名稱');
   break;
  case 'cash':
   if(!amount(e.amount,'入出金金額'))invalid('入出金金額不可為零');
   balance(group,e.amount);
   break;
  case 'transfer': {
   const target=select(next.groups,e.to,'轉入組別');
   if(target===group)invalid('轉入與轉出組別不可相同');
   const transfer=positive(e.amount,'轉帳金額');
   balance(group,-transfer);
   balance(target,transfer);
   break;
  }
  case 'dividend':
   balance(group,positive(e.amount,'實收股息'));
   group.realized+=e.amount;
   break;
  case 'adjust':
   adjust(group,select(group.positions,e.index,'持股'),e);
   break;
  case 'buy':
  case 'sell': {
   const p=e.type==='buy'&&e.index===undefined?null:select(group.positions,e.index,'持股');
   trade(group,p,e);
   break;
  }
  default: invalid('不支援的記帳類型');
 }
 return validateBook(next);
}

export function summarize(book){
 const categories=new Map();
 const groups=book.groups.map((g,i)=>{
  let value=0,unrealized=0;
  for(const p of g.positions){
   const market=p.mark*p.shares,profit=market-p.cost*p.shares;
   value+=market;
   unrealized+=profit;
   const row=categories.get(p.category)??{name:p.category,value:0,unrealized:0};
   row.value+=market;
   row.unrealized+=profit;
   categories.set(p.category,row);
  }
  const past=book.history.reduce((total,h)=>total+h.amounts[i],0);
  return {value,cash:g.cash,assets:value+g.cash,unrealized,realized:g.realized,cumulative:past+g.realized+unrealized};
 });
 const sum=field=>amount(groups.reduce((total,g)=>total+g[field],0));
 const value=sum('value'),cash=sum('cash');
 return {value,cash,assets:amount(value+cash),unrealized:sum('unrealized'),cumulative:sum('cumulative'),
  groups,categories:[...categories.values()]};
}

// Only a matching session may replace a mark. A quote gap retains its original
// date; an unresolved corporate action stays visible through subsequent closes.
export function markBook(book,session,quotes,{missingOnly=false}={}){
 const next=validateBook(book);
 if(day(session)<next.asOf)invalid('收盤日不可早於期初日');
 for(const g of next.groups)for(const p of g.positions){
  if(!p.ticker||session<p.markDate)continue;
  // A manual mark may precede even the first regular statement. A trade's
  // provisional price, by contrast, still needs its same-session close.
  if(p.markDate===session&&!p.estimated&&(missingOnly||p.checkedThrough===session))continue;
  const quote=quotes?.[p.ticker];
  if(quote?.session!==session)continue;
  if(quote.corporateAction===true&&(!p.checkedThrough||p.checkedThrough<session))p.review=true;
  if(!Number.isFinite(quote.close)||quote.close<=0||quote.close*p.shares*100>Number.MAX_SAFE_INTEGER)continue;
  if(quote.market==='esb'){
   p.market='esb';
   if(typeof quote.name==='string'&&quote.name!==p.name&&quote.name.length<=80&&quote.name.trim()&&!/[<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(quote.name))p.officialName=quote.name.trim();
  }else if(p.market==='esb'){
   // The primary exchange can take over the same ticker after listing.
   delete p.market;
  }
  p.mark=quote.close;
  p.markDate=session;
  delete p.estimated;
 }
 return next;
}
