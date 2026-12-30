// Coordinates match personal/tools/convert_invest.py. Write into the original
// rows; the workbook, not this program, owns the formatting and formulas.
const layouts=[
 ['ABCDEFGH',4,23,26,'D28','D30','D'],
 ['JKLMNOPQ',4,23,26,'M28','M30','G'],
 ['STUVWXYZ',4,23,26,'V28','V30','J'],
 ['ABCDEFGH',37,55,56,null,null,'M'],
 ['JKLMNOPQ',38,55,56,'M58','M60','P']
];
const error=message=>{throw Error(message+'，請改用標準版下載。')};
const sum=values=>values.reduce((a,b)=>a+b,0);
const clean=v=>String(v??'').trim().normalize('NFKC').toUpperCase();
const serial=day=>Math.round(Date.parse(day)/86400000)+25569;
const equal=(a,b)=>a===b||typeof a==='number'&&typeof b==='number'&&Math.abs(a-b)<1e-8;
const original=(s,ref)=>s.source.get(ref)?.[1]??'';
const update=(s,ref,v)=>{if(s.source.has(ref))s.put(ref,v)};
function input(s,ref,v,copyFrom){
 if(equal(s.get(ref),v))return;
 // Leave unchanged manual calculations intact. Changed source fields become
 // literal numbers / inline strings, never executable user expressions.
 s.put(ref,v,null,copyFrom);
}
function balance(s,ref,value){
 if(equal(s.get(ref),value))return;
 const f=s.formula(ref);
 // The original cash and adjustment cells include additive manual entries.
 // Keep their components and append just the change since the opening.
 if(f&&/^[0-9+. -]+$/.test(f))s.put(ref,value,'('+f+')+('+(value-Number(original(s,ref)))+')');
 else input(s,ref,value);
}
function calculation(s,ref,value,expr,copyFrom){
 s.put(ref,value,s.computed(ref)?undefined:expr,copyFrom);
}
const ratio=(a,b)=>b?a/b:0;
const totals=['D26','M26','V26','D56','M56'];
const categoryKey=ref=>ref.replaceAll('$','').trim().toUpperCase();
function assignment(s,rows,positions,col,market,buckets){
 const free=new Set(rows),matches=new Map();
 // Reserve all stable rows before using any vacancy left by a sale.
 for(const p of positions){
  const r=rows.find(i=>free.has(i)&&[p.name,p.ticker].filter(Boolean).some(n=>clean(n)===clean(original(s,col+i))));
  if(r){matches.set(r,p);free.delete(r)}
 }
 const assigned=new Set(matches.values());
 for(const p of positions){
  if(assigned.has(p))continue;
  const choices=Array.from(free);
  const r=choices.find(i=>buckets.get(market+i)===p.category)
   ??choices.find(i=>!buckets.has(market+i))??choices[0];
  if(!r)error('原表「'+s.name+'」持股欄位已滿');
  matches.set(r,p);free.delete(r);
 }
 return matches;
}

function positions(s,book,summary,buckets){
 const items=[],prices=new Map();
 for(const [i,g] of book.groups.entries()){
  const [cols,first,last,total,cash,assets,period]=layouts[i];
  const [label,price,lots,market,cost,ret,pnl,weight]=cols;
  const rows=Array.from({length:last-first+1},(_,k)=>first+k);
  const slots=assignment(s,rows,g.positions,label,market,buckets);
  const model=rows.find(r=>original(s,label+r)!=='')||first;
  for(const r of rows){
   const p=slots.get(r),was=original(s,label+r)!=='';
   if(!p){
    if(was){
     for(const col of [label,price,lots,cost])input(s,col+r,'');
     // Keep sum references valid while removing the old position. Ratios
     // with blank denominators must not leave #DIV/0! on an empty line.
     for(const col of [market,ret,pnl,weight])if(s.source.has(col+r)){
      if(s.computed(col+r)&&[market,pnl].includes(col))s.put(col+r,0);
      else input(s,col+r,'');
     }
    }
    continue;
   }
   const m=market+r,u=pnl+r,value=p.mark*p.shares,profit=value-p.cost*p.shares;
   if(clean(original(s,label+r))!==clean(p.name))input(s,label+r,p.name,label+model);
   prices.set(price+r,{p,model:price+model});
   input(s,lots+r,p.shares/1000,lots+model);
   input(s,cost+r,p.cost,cost+model);
   calculation(s,m,value,price+r+'*'+lots+r+'*1000',market+model);
   calculation(s,u,profit,'('+price+r+'-'+cost+r+')*'+lots+r+'*1000',pnl+model);
   if(!was||s.source.has(ret+r))calculation(s,ret+r,p.mark/p.cost-1,'('+price+r+'-'+cost+r+')/'+cost+r,ret+model);
   if(!was||s.source.has(weight+r)){
    const indices=p.weightGroups||[i];
    const den=sum(indices.map(k=>summary.groups[k].value));
    const f=indices.map(k=>totals[k]).join('+');
    const ref=weight+r,weightExpr=m+'/('+f+')';
    if(!den)s.put(ref,0,'IFERROR('+(s.formula(ref)||weightExpr)+',0)',weight+model);
    else calculation(s,ref,ratio(value,den),weightExpr,weight+model);
   }
   items.push({category:p.category,m,u,value,profit});
  }
  const a=summary.groups[i],other=i===0?summary.groups[3]:null;
  update(s,market+total,a.value);update(s,pnl+total,a.unrealized);
  if(cash)balance(s,cash,g.cash+(other?.cash||0));
  if(assets)update(s,assets,a.assets+(other?.assets||0));
  // The first and fourth accounts share D28. The fourth has three manual
  // adjustments, so only add the net new realized amount to the last one.
  if(i===3){
   const diff=g.realized-sum([57,58,59].map(n=>Number(original(s,'G'+n))));
   if(Math.abs(diff)>1e-8)balance(s,'G59',Number(original(s,'G59'))+diff);
  }
  const net=(a.unrealized+g.realized)/10000,ref=period+'70';
  if(i!==3&&g.realized!==0){
   // These accounts have no realized-P&L input on the original layout.
   const f=s.formula(ref)||pnl+total+'/10000';
   s.put(ref,net,'('+f+')+('+g.realized+')/10000');
  }else update(s,ref,net);
  update(s,period+'72',a.cumulative/10000);
  if(i>=3&&g.name!==original(s,label+'36'))input(s,label+'36',g.name);
 }
 // The source links the same security across independent accounts. Keep
 // those references on price updates, unless a sale, correction or manual
 // price would cause a reference to a different instrument or quote.
 for(const [ref,{p,model}] of prices){
  const f=s.formula(ref),linked=prices.get(f)?.p;
  const same=linked&&(p.ticker&&linked.ticker?p.ticker===linked.ticker:clean(p.name)===clean(linked.name));
  if(same&&equal(linked.mark,p.mark))s.put(ref,p.mark);
  else if(f)s.put(ref,p.mark,null);
  else input(s,ref,p.mark,model);
 }
 return items;
}

export function updatePortfolio(s,book,summary,daily){
 if(book.groups.length!==5)error('帳戶組數與原表不符');
 const labels=new Map(),buckets=new Map();
 for(let r=66;r<=72;r++){
  const name=String(original(s,'S'+r)).trim();
  if(!name||!s.formula('T'+r))error('找不到原表的分類公式');
  labels.set(name,r);
  for(const ref of s.formula('T'+r).split('+'))buckets.set(categoryKey(ref),name);
 }
 const items=positions(s,book,summary,buckets);
 const extra=Array.from(new Set(items.map(p=>p.category))).filter(name=>!labels.has(name));
 if(extra.length){
  // Blank rows already included in the original totals. Never overwrite
  // the hand-entered ratio, utilization in Y74, or an unrelated heading.
  const spare=[73,64,63].filter(r=>Array.from('STUVXY').every(c=>!s.source.has(c+r)));
  const unused=Array.from(labels).filter(([name,r])=>!items.some(p=>p.category===name)&&s.computed('Y'+r));
  for(const name of extra){
   if(!spare.length&&!unused.length)error('新增分類超出原表欄位');
   const [key,r]=spare.length?[null,spare.shift()]:unused.shift();
   labels.delete(key);labels.set(name,r);
   input(s,'S'+r,name,'S72');
  }
 }
 for(const [name,r] of labels){
  const label='S'+r,link=s.formula(label);
  if(link&&clean(s.get(link))!==clean(name))s.put(label,name,null);
  const group=items.filter(p=>p.category===name);
  const value=sum(group.map(p=>p.value)),profit=sum(group.map(p=>p.profit));
  const changed=group.some(p=>buckets.get(p.m)!==name)||
   items.some(p=>buckets.get(p.m)===name&&p.category!==name);
  for(const [col,k,v] of [['T','m',value],['X','u',profit]]){
   const ref=col+r;
   if(changed)s.put(ref,v,group.map(p=>p[k]).join('+')||'0',col+'72');
   else update(s,ref,v);
  }
  for(const [c,den,base] of [['U',summary.value,'T$75'],['V',summary.assets,'$X$77']]){
   const f='T'+r+'/'+base;
   if(!den)s.put(c+r,0,'IFERROR('+f+',0)',c+'72');
   else calculation(s,c+r,value/den,f,c+'72');
  }
  const ret='Y'+r;
  if(!s.source.has(ret))s.put(ret,ratio(profit,value),'IFERROR(X'+r+'/T'+r+',0)','Y72');
  else if(s.computed(ret)){
   if(!value&&s.formula(ret)&&!/^IF/i.test(s.formula(ret)))s.put(ret,0,'IFERROR('+s.formula(ret)+',0)');
   else s.put(ret,ratio(profit,value));
  }
 }
 const utilization=ratio(summary.value,summary.assets);
 const current=summary.unrealized+sum(book.groups.map(g=>g.realized));
 for(const [ref,v] of Object.entries({
  T75:summary.value,X75:summary.unrealized,U75:summary.value?1:0,V75:utilization,
  T77:summary.value,X76:summary.cash,X77:summary.assets,M74:summary.cumulative/10000,
  Q69:(summary.cumulative+current)/10000
 }))update(s,ref,v);
 if(s.computed('Y74')){
  if(!summary.assets)s.put('Y74',0,'IFERROR('+s.formula('Y74')+',0)');
  else update(s,'Y74',utilization);
 }
 if(daily!=null)update(s,'M76',daily/10000);
}

export function updateReserves(s,reserves){
 const byName=new Map(reserves.items.map(x=>[x.name,x]));
 const cols=Array.from('BCDEFGHIJKLM');
 const used=new Set();
 const pairs=[];
 for(const col of cols){
  const name=String(original(s,col+'4')).trim();
  const item=byName.get(name);
  if(item&&!used.has(item)){pairs.push([col,item]);used.add(item)}
 }
 const free=cols.filter(c=>!pairs.some(([col])=>c===col));
 for(const item of reserves.items){
  if(used.has(item))continue;
  if(!free.length)error('其他資產超出原表欄數');
  pairs.push([free.shift(),item]);
 }
 for(const col of free)if(original(s,col+'4')!==''){
  for(const n of [4,5,6,7,8,10,11])if(s.source.has(col+n))input(s,col+n,'');
 }
 input(s,'A2',typeof original(s,'A2')==='number'?serial(reserves.asOf):reserves.asOf);
 input(s,'A16',reserves.rate);
 for(const [col,item] of pairs){
  input(s,col+'4',item.name);
  for(const [key,row] of [['twd',5],['usd',6],['deposit',7],['interest',8]]){
   const value=item[key]-(row<=6?Number(original(s,col+(row+5))):0);
   if(value!==0||original(s,col+row)!=='')input(s,col+row,value);
  }
 }
 const twd=sum(reserves.items.map(p=>p.twd)),usd=sum(reserves.items.map(p=>p.usd));
 update(s,'C15',twd);update(s,'C16',usd);update(s,'C18',twd+usd*reserves.rate);
}

export function updateTrend(s,data,before){
 const entries=Array.from(s.source.keys()).filter(ref=>/^B[0-9]+$/.test(ref)&&Number(ref.slice(1))>=3);
 const last=Math.max(...entries.map(ref=>Number(ref.slice(1))));
 if(!Number.isInteger(last))error('原表缺少走勢日期');
 const series=new Map();
 for(const ref of entries){
  const n=ref.slice(1),date=original(s,ref);
  const d=typeof date==='number'?new Date((date-25569)*86400000).toISOString().slice(0,10):date;
  if(d<=data.day)series.set(d,original(s,'C'+n));
 }
 // The source keeps manually rounded historical values in ten-thousands.
 // Do not rewrite those points with unrounded marks on opening day.
 for(const d of data.dates)if(d.day<=data.day&&!series.has(d.day))series.set(d.day,d.cumulative/10000);
 if(before>data.book.asOf||!series.has(before))series.set(before,data.priorSummary.cumulative/10000);
 if(data.day>data.book.asOf||!series.has(data.day))series.set(data.day,data.summary.cumulative/10000);
 const list=Array.from(series).sort(([a],[b])=>a.localeCompare(b));
 const end=2+list.length;
 for(let r=3;r<=Math.max(last,end);r++){
  const b='B'+r,c='C'+r;
  if(r>end){input(s,b,'');input(s,c,'');continue}
  const [d,val]=list[r-3],date=typeof original(s,'B'+last)==='number'?serial(d):d;
  input(s,b,date,'B'+last);
  input(s,c,val,'C'+last);
 }
}
