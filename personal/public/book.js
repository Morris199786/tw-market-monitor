// This module receives an authenticated request function, never an owner ID.
// Shadow DOM keeps the strategy dashboard and this book visually independent.
import {analysis,bindAnalysis} from './book-report.js';

const h=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('zh-TW',{maximumFractionDigits:d}):'—';
const pct=(v,t)=>t?money(100*v/t)+'%':'—';
const sign=(v,s='')=>`<span class="${v>0?'gain':v<0?'loss':''}">${v>0?'+':''}${money(v)}${s}</span>`;
const option=(v,l,chosen)=>`<option value="${h(v)}" ${chosen?'selected':''}>${h(l)}</option>`;
const line=(l,r)=>`<div class="line"><span class="muted">${l}</span><b>${r}</b></div>`;
const act=(key,t,cls='soft')=>`<button type="button" class="${cls}" data-act="${key}">${t}</button>`;
const names={buy:'買入',sell:'賣出',adjust:'校正庫存',cash:'入出金',transfer:'組間轉帳',dividend:'股息',rename:'帳戶改名',reserves:'其他資產'};
const colors=['#83bfff','#b3a2ff','#65d9bf','#f3bf75','#f28ca8'];
const paths={home:'M3 10l9-7 9 7v10H3zM9 20v-7h6v7',stock:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',add:'M12 5v14M5 12h14',report:'M10 3a9 9 0 1 0 11 11H10zM14 2v8h8a9.6 9.6 0 0 0-8-8Z',events:'M3 10a9 9 0 1 1 1 7M3 4v6h6M12 7v5l3 2',next:'M9 5l7 7-7 7',trend:'M3 17l6-7 4 4 8-9m-6 0h6v6M3 21h18',refresh:'M3 11a9 9 0 1 1 2 7M3 5v6h6',check:'M4 12l5 5L20 6'};
const icon=k=>`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`;
const navItems={home:'總覽',stock:'持股',add:'記一筆',report:'報表',events:'紀錄'};
const code=t=>t.trim().replace(/[０-９Ａ-Ｚａ-ｚ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0)).toUpperCase();
const title=p=>p.ticker||p.name;
const marketName=p=>({twse:'上市',tpex:'上櫃',esb:'興櫃'})[p.market]||'';
const securityName=p=>[...new Set([p.name,p.officialName].filter(v=>v&&v!==title(p)))].join(' ／ ');
const searchable=p=>code([p.ticker,p.name,p.officialName,marketName(p),p.category].join(' '));
const btn=(value,key,l,selected)=>`<button type="button" data-${key}="${value}" class="${selected?'active':''}" aria-pressed="${!!selected}">${h(l)}</button>`;
const stale=(d,p)=>p.review?'除權息或行情中斷，請核對庫存':p.estimated?'暫估價格，請核對':p.markDate<d.day?'沿用 '+p.markDate+' 價格':'';

Object.assign(paths,{
 buy:'M5 16l6-6 4 4 6-9M15 5h6v6M3 4v16h18',
 sell:'M5 7l6 6 4-4 6 9M15 18h6v-6M3 4v16h18',
 fund:'M3 7.5h17a1 1 0 011 1v10a1 1 0 01-1 1H5a2 2 0 01-2-2V6a2 2 0 012-2h12v3M21 12h-5a1.5 1.5 0 000 3h5',
 calendar:'M6 4h12q3 0 3 3v11q0 3-3 3H6q-3 0-3-3V7q0-3 3-3M7 2v5m10-5v5M3 10h18m-13 5h2m4 0h2',
 down:'M6 9l6 6 6-6', search:'M17 17l4.5 4.5M19 11a8 8 0 11-16 0 8 8 0 0116 0',
 visible:'M2 12s3.7-7 10-7 10 7 10 7-3.7 7-10 7-10-7-10-7M15 12a3 3 0 11-6 0 3 3 0 016 0',
 invisible:'M3 3l18 18M10 5.3A11 11 0 0112 5c6.3 0 10 7 10 7a23 23 0 01-2.6 3.5M6 7A18 18 0 002 12s3.7 7 10 7a12 12 0 005-1.2M9 9a4 4 0 005.5 5.5',
 download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
 library:'M5 4h14v16H5a2 2 0 01-2-2V6a2 2 0 012-2ZM3 17h16M9 4v13m4-9h3',
 more:'M5 11a1 1 0 110 2 1 1 0 010-2M12 11a1 1 0 110 2 1 1 0 010-2M19 11a1 1 0 110 2 1 1 0 010-2'
});
const dot=i=>`<i class="account-dot" style="--c:${colors[i%5]}"></i>`;
const gn=(g,i)=>`<span class="group-name">${dot(i)}${h(g.name)}</span>`;
// Match the statement: cash deposits and transfers are not investment returns.
function groupResult(summary,prior,i,metric){
 const current=summary.groups[i],last=prior?.groups?.[i];
 if(metric!=='daily')return current[metric];
 return last?current.cumulative-last.cumulative:null;
}
function spark(d){
 const points=new Map(d.book.trend.filter(t=>t.date<=d.day).map(t=>[t.date,t.value]));
 for(const t of d.dates)if(t.day<=d.day)points.set(t.day,t.cumulative);
 const data=[...points.entries()].sort(([a],[b])=>a.localeCompare(b)).slice(-28).map(([,v])=>v);
 if(data.length<2)return '';
 const low=Math.min(...data),high=Math.max(...data);
 const pts=data.map((v,i)=>[4+124*i/(data.length-1),high===low?25:45-39*(v-low)/(high-low)]);
 const curve=pts.map(x=>x.map(n=>n.toFixed(2)).join(',')).join(' L');
 const last=pts.at(-1)[1];
 return `<svg aria-hidden="true" class="spark" viewBox="0 0 134 55" fill="none">
 <defs><linearGradient id="glow" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#54cfff" stop-opacity=".38"/><stop offset="1" stop-color="#54cfff" stop-opacity="0"/></linearGradient></defs>
 <path d="M4 14H128M4 29H128M4 44H128" stroke="#9bddff" stroke-opacity=".15" stroke-dasharray="3 3"/>
 <path d="M${curve} L128 54 L4 54 Z" fill="url(#glow)"/>
 <path d="M${curve}" stroke="#77d5ff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
 <circle cx="128" cy="${last}" r="5" fill="#86deff" fill-opacity=".26"/><circle cx="128" cy="${last}" r="2.8" fill="#bcf0ff"/></svg>`;
}
export function home(d,metric='daily'){
 const s=d.summary,gs=d.book.groups,now=d.latest===d.day,today=d.day===d.today?'今日':'當日';
 const estimated=d.pending||d.closed<d.day;
 const metrics={daily:today+'損益',unrealized:'未實現損益',cumulative:'累計損益'};
 const prior=d.dates[d.dates.findIndex(t=>t.day===d.day)-1];
 if(!prior){
  delete metrics.daily;
  if(metric==='daily')metric='cumulative';
 }
 return `<section class="hero overview">
 <div class="line headnote"><span>${prior?today:'累計'}損益 <small>${estimated?'暫估 · ':''}元</small></span>
 <button type="button" class="chartlink" data-act="report">累計損益走勢 ${icon('next')}</button></div>
 <div class="line daily-top"><div class="lead">${sign(prior?d.daily:s.cumulative)}</div><button class="spark-btn" data-act="report" aria-label="查看完整損益走勢">${spark(d)}</button></div>
 <div class="line worth"><span>投資總資產</span><b>${money(s.assets)}</b></div>
 <div class="meter" aria-hidden="true"><i style="width:${s.assets?s.value*100/s.assets:0}%"></i></div>
 <div class="line split-cap"><div><small><i></i>股票市值 · ${pct(s.value,s.assets)}</small><b>${money(s.value)}</b></div><div><small><i></i>現金 · ${pct(s.cash,s.assets)}</small><b>${money(s.cash)}</b></div></div>
 </section>
 ${now?`<div class="quick">${[['quickbuy','buy','買入'],['quicksell','sell','賣出'],['fund','fund','資金'],['backfill','events','補登']].map(([key,svg,label])=>act(key,icon(svg)+label,'quick-'+svg)).join('')}</div>`:''}
 <div class="bar acctbar"><h2>我的帳戶</h2><button class="ghost" data-act="all">全部持股 ${icon('next')}</button></div>
 <section class="card account-matrix">
 <div class="matrix-row matrix-title"><span>帳戶</span><span>股票市值</span>
 <label>${metrics[metric]}${icon('down')}<select id="metric" aria-label="帳戶損益類型">${Object.entries(metrics).map(([key,v])=>option(key,v,key===metric)).join('')}</select></label></div>
 ${gs.map((g,i)=>`<button data-group="${i}" class="matrix-row">
 <span>${gn(g,i)}<small>${g.positions.length} 檔</small></span>
 <span>${money(s.groups[i].value)}</span><span>${sign(groupResult(s,prior,i,metric))}</span>${icon('next')}</button>`).join('')}</section>
 <section class="card totals">${line('未實現損益',sign(s.unrealized))}${line('累計損益',sign(s.cumulative))}</section>
 <div class="grid">${act('report','查看收盤日報')+act('assets','查看其他資產')}</div>
 <p class="muted">期初日 ${d.book.asOf}。原表合併的現金已計入${h(gs[0].name)}。${now?act('transfer','分配到其他帳戶','ghost compact'):''}</p>`;
}
function checks(d,group){
 const issues=d.book.groups.flatMap((g,i)=>group>=0&&i!==group?[]:g.positions.flatMap((p,j)=>{
  const reason=stale(d,p)||(!p.ticker?'待核對代號':'');
  if(!reason)return [];
  const description=!p.ticker&&reason!=='待核對代號'?'待補代號 · '+reason:reason;
  return [`<button type="button" class="row" data-correct="${i}:${j}"><span><b>${h(title(p))}</b><small>${h(g.name)} · ${h(description)}</small></span>${icon('next')}</button>`];
 }));
 if(!issues.length)return '';
 return `<details class="card issues"><summary>待核對的持股 · ${issues.length} 筆</summary>
 <p class="muted">原表持股已保留。點選下列持股補代號或更新價格，未取得行情前會沿用上次價格。</p>${issues.join('')}</details>`;
}
export function holdings(d,group,query){
 const gs=d.book.groups,s=d.summary,g=gs[group],tot=s.groups[group],latest=d.day===d.latest;
 return `<div class="stock-tools">
 <label class="accounts-filter">${g?gn(g,group):'全部帳戶'}${icon('down')}<select id="stock-accounts" aria-label="篩選券商帳戶">${option(-1,'全部帳戶',!g)+gs.map((x,i)=>option(i,x.name,group===i)).join('')}</select></label>
 <label class="find-stock">${icon('search')}<input id="search" type="search" aria-label="搜尋持股" placeholder="股名、代號或市場" value="${h(query)}"></label></div>
 ${g?`<details class="card account-info"><summary><span class="line"><span>可用現金</span><span>${money(g.cash)} 元</span></span></summary>
 ${line('股票市值',money(tot.value))}${line('帳戶總資產',money(tot.assets))}${line('未實現損益',sign(tot.unrealized))}${line('已實現及調整',sign(tot.realized))}${line('累計損益',sign(tot.cumulative))}
 ${latest?act('rename',h(g.name)+' · 更改名稱','ghost'):''}</details>`:''}
 ${latest?checks(d,group):''}
 <div class="bar holding-count"><h2>持股明細 <small id="found"></small></h2>${latest?act('new',icon('add')+'記買賣','ghost'):''}</div>
 <div id="matches">${gs.flatMap((a,i)=>group>=0&&group!==i?[]:a.positions.map((p,j)=>{
  const value=p.shares*p.mark,pl=(p.mark-p.cost)*p.shares,pending=stale(d,p);
  const trade=action=>`<button data-edit="${i}:${j}" data-kind="${action}" class="soft" aria-label="${h(a.name)} ${h(title(p))} ${names[action]}">${names[action]}</button>`;
  const extra=securityName(p);
  return `<section class="card lot" data-match="${h(searchable(p))}">
   <div class="line account-row">${gn(a,i)}<small>${marketName(p)?h(marketName(p))+' · ':''}${money(p.shares)} 股</small></div>
   <details><summary>
   <div class="line"><div class="security"><b>${h(title(p))}</b>${extra?'<small>'+h(extra)+'</small>':''}</div>
   <div class="stockpnl"><small>未實現損益</small><b>${sign(pl)}</b></div></div>
   </summary>
   <div class="grid3">${[['持有張數',(p.shares/1000).toFixed(3)],['買入均價',money(p.cost,4)],[p.market==='esb'?'最後成交價':'收盤價',money(p.mark,4)]].map(([l,v])=>`<span><small>${l}</small><b>${v}</b></span>`).join('')}</div>
   ${line('價格日期',h(p.markDate))}${line('分類',h(p.category))}${line('持股成本',money(p.shares*p.cost))}${line('市值',money(value))}
   ${line('報酬率',sign((p.mark/p.cost-1)*100,'%'))}
   ${line('組內股票占比 / 總資產占比',pct(value,s.groups[i].value)+' / '+pct(value,s.assets))}
   ${p.weightGroups?line('原表占比 · '+p.weightGroups.map(id=>h(gs[id].name)).join(' ＋ '),pct(value,p.weightGroups.reduce((v,id)=>v+s.groups[id].value,0))):''}
   ${latest?trade('adjust'):''}</details>
   ${pending?`<small class="warnline">${h(pending)}</small>`:''}${!p.ticker?'<small class="accent">待核對代號</small>':''}
   ${latest?`<div class="grid trades">${trade('buy')+trade('sell')}</div>`:''}</section>`;
 })).join('')}</div><div id="empty" hidden>沒有符合的持股。${g?act('searchAll','搜尋其他帳戶','ghost'):''}</div>`;
}
function tradeDate(d,f,opening){
 const dates=d.dates.filter(v=>v.day>=opening&&v.day<d.today).slice(-3).reverse();
 return `<div class="trade-date">
 <div class="line"><label for="trade-day">成交日期</label>
 ${f.backfill?`<small>期初日 ${h(opening)}</small>`:act('backfill',icon('events')+'歷史補登','ghost compact')}</div>
 <input id="trade-day" type="date" name="date" min="${h(opening)}" max="${h(d.today)}" value="${h(f.date)}" required>
 ${!f.date?`<p class="muted">選擇漏登的交易日，就能查看當時的帳戶餘額和持股。</p>
 ${dates.length?`<div class="tabs recent-days">${dates.map(v=>btn(v.day,'recent',v.day.slice(5).replace('-','/'),false)).join('')}</div>`:''}`:''}
 </div>`;
}
function edit(d,f,opening){
 const groups=d.book.groups,g=groups[f.group],p=g?.positions[f.index],adjust=f.type==='adjust',sell=f.type==='sell';
 const trade=['sell','buy','adjust'].includes(f.type);
 const types=f.backfill?['buy','sell']:trade?['buy','sell','adjust']:['cash','transfer','dividend','rename'];
 const choices=groups.map((x,i)=>option(i,x.name+' · 現金 '+money(x.cash),i===f.group)).join('');
 const numeric=(l,k,v,extra='min="0" required')=>`<label>${l}<input type="number" inputmode="decimal" name="${k}" step="any" ${extra} value="${h(v)}"></label>`;
 const amount=adjust?'校正後數量':sell?'賣出數量':'買入數量';
 const available=g?.positions.map((v,j)=>option(j,title(v)+(securityName(v)?' '+securityName(v):'')+' · '+money(v.shares)+' 股',j===f.index)).join('')||'';
 const cats=[...new Set([...d.summary.categories.map(c=>c.name),'未分類'])];
 const hint={buy:'選擇買入的帳戶，再選現有持股或輸入新代號。',sell:'選擇賣出帳戶，再從庫存選擇要賣的股票。',adjust:'用來更正股數、均價或代號，不影響現金。',cash:'記錄存入或提領的現金。',transfer:'把現金分配到另一個帳戶，總資產不變。',dividend:'選擇收到股息的帳戶，填入實收金額。',rename:'選擇要改名的帳戶，持股和交易紀錄會保留。'};
 const header=`<div class="bar entry-title"><h2>${f.backfill?'歷史補登':trade?g?h(g.name)+' · '+names[f.type]:'記一筆交易':'資金與帳戶'}</h2>${f.backfill?act('regular','回到一般記帳','ghost compact'):act(trade?'fund':'new',trade?'入出金與股息':'記買賣','ghost compact')}</div>`;
 const date=trade&&!adjust?tradeDate(d,f,opening):'';
 if(f.backfill&&!f.date)return header+`<form id="entry">${date}</form>`;
 return `${header}<form id="entry">
 ${f.backfill?date:''}
 <div class="tabs entry-tabs" data-mode="${f.type}">${types.map(t=>btn(t,'type',names[t],t===f.type)).join('')}</div>
 ${f.backfill?'':date}
 ${!g?`<p class="muted">${hint[f.type]}</p>`:''}
 <label class="chosen" ${!g?'hidden':''}>${f.type==='transfer'?'轉出帳戶':'記帳帳戶'}<select name="group" required>${option('','請選擇帳戶',!g)}${choices}</select></label>
 ${!g?`<div class="card rows">${groups.map((v,i)=>`<button type="button" class="row" data-pick="${i}"><i class="stripe" style="background:${colors[i%5]}"></i><span>${h(v.name)}</span><span>${v.positions.length} 筆持股<small>現金 ${money(v.cash)}</small></span>${icon('next')}</button>`).join('')}</div>`:''}
 ${g&&f.type==='buy'&&g.cash<=0&&f.group===3&&!f.backfill?`<p class="warn">此帳戶期初現金已合併在${h(groups[0].name)}，分配現金不會增加總資產。${act('split','從'+h(groups[0].name)+'轉入','ghost compact')}</p>`:g&&f.type==='buy'&&g.cash<=0?f.backfill?'<p class="warn">當日可用現金為零，請核對成交日期和帳戶。</p>':`<p class="warn">可用現金為零，可先${act('transfer','從其他帳戶轉入','ghost compact')}或${act('fund','記錄入金','ghost compact')}。</p>`:''}
 ${trade&&g?`<label>持股<select name="index" ${sell||adjust?'required':''}>
 ${option('',sell||adjust?'請選擇持股':'＋ 新股票／ETF（點此選現有持股）',!p)}${available}</select></label>`:''}
 ${p&&trade?`<div class="line available"><small>持有 ${money(p.shares)} 股 · 均價 ${money(p.cost,4)} 元</small>${sell?act('allShares','全部賣出','soft'):''}</div>`:''}
 ${date?'':`<label ${!g?'hidden':''}>記帳日期<input type="date" name="date" min="${d.lastEvent}" max="${d.today}" value="${f.date}" required></label>`}
 ${!g?'':trade?`
 ${adjust||!p&&!sell?`<label>股票或 ETF 代號<input name="ticker" value="${h(p?.ticker)}" placeholder="例如 00980A" autocapitalize="characters" autocomplete="off" maxlength="8" ${adjust&&!p?.ticker?'':'required'}></label>
 <p class="muted" id="existing" role="status" hidden></p><div class="grid" id="securityInfo"><label>名稱<input name="name" value="${h(p?.name)}" maxlength="80" placeholder="可同代號"></label>
 <label>分類<input name="category" value="${h(p?.category||'未分類')}" list="cats" required maxlength="80"><datalist id="cats">${cats.map(c=>option(c,c)).join('')}</datalist></label></div>`:''}
 <div class="grid" style="margin-top:12px;grid-template-columns:2fr 1fr">
 ${numeric(amount,'qty',adjust?p?.shares:'')}
 <label>單位<select name="unit"><option value="1">股</option><option value="1000">張</option></select></label></div>
 ${numeric(adjust?'校正後買入均價（元）':'成交單價（元）','price',adjust?p?.cost:'')}
 ${adjust?numeric('當日收盤價（選填）','mark','','min="0" placeholder="留空則保留原估值"')+
 '<p class="warn">校正只改庫存，現金不動。數量填 0 會移除此筆持股。請先核對代號和除權息。</p>':
 `<div class="grid">${numeric('手續費（元）','fee',0)}${sell?numeric('交易稅（元）','tax',0):''}</div>
 <div id="calc" role="status" class="muted">1 張 = 1,000 股。費稅請填實付額。</div>`}`:
 f.type==='rename'?`<label>新名稱<input name="name" value="${h(g.name)}" maxlength="80" required></label>`:
 `${f.type==='transfer'?`<label>轉入帳戶<select name="to" required>${option('','請選擇轉入帳戶',!(f.to>=0&&f.to!==f.group))}${groups.map((x,i)=>i===f.group?'':option(i,x.name,i===f.to)).join('')}</select></label>`:''}
 ${f.type==='cash'?'<label>資金方向<select name="direction"><option value="1">入金</option><option value="-1">出金</option></select></label>':''}
 ${numeric(f.type==='dividend'?'實收股息（元）':'金額（元）','amount','')}`}
 <button class="primary" ${!g?'hidden disabled':(adjust||sell)&&!p?'disabled':''}>${f.backfill?'預覽補登結果':'預覽並核對'}</button></form>`;
}
export function entryFromForm(v,d,f){
 if(f.backfill){
  if(!f.at||f.at.revision!==d.revision||v.date!==f.date)throw Error('請重新選擇成交日期並核對當日庫存。');
  d=f.at;
 }
 const entry={group:Number(v.group),type:f.type,date:v.date};
 const p=d.book.groups[entry.group].positions[f.index];
 if(f.type==='rename')entry.name=v.name;
 else if(['dividend','cash','transfer'].includes(f.type)){
  entry.amount=Number(v.amount)*Number(v.direction||1);
  if(f.type==='transfer')entry.to=Number(v.to);
 }else{
  const shares=Number(v.qty)*Number(v.unit);
  if(!(shares>=0)||Math.abs(shares-Math.round(shares))>1e-7)throw Error('最小記帳單位為 1 股或 0.001 張。');
  entry.shares=Math.round(shares);entry.price=Number(v.price);
  if(p)entry.index=f.index;
  entry.ticker=code(v.ticker??p?.ticker??'');
  if(f.type==='buy'&&!p){
   const i=d.book.groups[entry.group].positions.findIndex(row=>row.ticker&&row.ticker===entry.ticker);
   if(i>=0)entry.index=i;
  }
  if(v.category&&(f.type==='adjust'||entry.index===undefined)){entry.category=v.category.trim();entry.name=v.name.trim()||entry.ticker}
  if(v.mark)entry.mark=Number(v.mark);
  if(f.type!=='adjust'){entry.fee=Number(v.fee);entry.tax=Number(v.tax||0)}
 }
 return entry;
}
const assets=[['twd','台幣'],['usd','美元'],['deposit','定存'],['interest','利息']];
function reserveForm(d){
 const r=d.book.reserves;
 return `<h2>編輯其他資產</h2><form id="reserves">
 <label>記帳日<input name="date" type="date" min="${d.lastEvent}" max="${d.today}" value="${d.latest}" required></label>
 <label>美元兌台幣匯率<input name="rate" type="number" step="any" min="0" value="${r.rate}" required></label>
 ${r.items.map((v,i)=>`<section class="card"><h3>${h(v.name)}</h3><div class="grid">${assets.map(([k,l])=>`<label>${l}<input name="${k}${i}" type="number" step="any" value="${v[k]}" required></label>`).join('')}</div></section>`).join('')}
 <p class="muted">其他資產獨立計算，不會改動投資帳戶的現金。</p><button class="primary">預覽並核對</button></form>`;
}
export function preview(v,e,backfill){
 const {before,after,meta}=v,a=before.groups[e.group],b=after.groups[e.group];
 const diff=(title,x,y)=>line(title,`<span class="muted">${money(x,4)} → </span>${money(y,4)}`);
 const p=a?.positions[e.index],newBuy=e.type==='buy'&&!p;
 const q=newBuy?b.positions.at(-1):p&&b.positions.length===a.positions.length?b.positions[e.index]:null;
 const confirm=e.type==='transfer'?'確認從 '+h(a.name)+' 轉入 '+h(meta.to):
  a?(backfill?'確認補登至 ':'確認記入 ')+h(a.name):'確認記帳';
 const r=v.replay;
 const impact=r?`<section id="replay" class="card">
 <div class="line"><b>重算至 ${h(r.through)}</b><small>${money(r.days)} 天</small></div>
 <p class="muted">${r.events?'已計入後續 '+money(r.events)+' 筆紀錄。':''}以下為最新帳本的試算結果。</p>
 ${diff('投資總資產',r.before.assets,r.after.assets)}
 ${diff('現金',r.before.cash,r.after.cash)}
 ${diff('累計損益',r.before.cumulative,r.after.cumulative)}</section>`:'';
 return `<h2>${backfill?'補登前試算':'入帳前試算'}</h2><section class="hero"><div class="line"><b>${h(meta.group||'其他資產')} · ${names[e.type]}</b><span class="tag">尚未儲存</span></div>
 <p class="muted">${h(e.date)}　${h([...new Set([meta.ticker,meta.name].filter(Boolean))].join(' '))}</p><hr>
 ${a?`${e.shares!==undefined?`${line(e.type==='adjust'?'庫存校正':'數量與單價',money(e.shares)+' 股 × '+money(e.price,4)+' 元')}
 ${diff('持有股數',p?.shares||0,q?.shares||0)}${diff('買入均價',p?.cost,q?.cost)}
 ${e.type!=='adjust'?line('手續費與稅',money(e.fee+e.tax)+' 元'):line('代號 / 分類',q?h(q.ticker+' / '+q.category):'移除此筆持股')}`:''}
 ${e.type==='rename'?line('新名稱',h(b.name)):''}
 ${diff('現金餘額',a.cash,b.cash)}${line('現金變動',sign(b.cash-a.cash))}
 ${e.type==='transfer'?diff('轉入 '+h(meta.to),before.groups[e.to].cash,after.groups[e.to].cash):''}`:
 `${diff('匯率',before.reserves.rate,after.reserves.rate)}
 ${after.reserves.items.map((r,i)=>assets.filter(([k])=>r[k]!==before.reserves.items[i][k]).map(([k,l])=>diff(h(r.name)+' '+l,before.reserves.items[i][k],r[k])).join('')).join('')}`}
 </section>${impact}<p class="muted">只更新帳本，不會向券商下單。</p>
 ${act('save',confirm,'primary')}${act('cancel','返回修改','ghost wide')}`;
}
function logs(events,more){
 return `<div class="bar"><h2>記帳紀錄</h2>${act('backfill',icon('events')+'歷史補登')}</div>
 ${events.length?'<p class="muted">依登錄順序顯示，最新一筆在上方。</p>':'<p class="muted">目前只有期初資料。點下方「記一筆」新增交易後，就能在這裡核對。</p>'}
 ${events.map(({day,entry:e,meta:m})=>`<details class="card">
 <summary><span class="line"><b>${h(m.group||'其他資產')} · ${names[e.type]} ${m.backfill?'<span class="tag">補登</span>':''}</b><small>${h(e.date||day)}</small></span>
 <span class="line"><span>${h(m.ticker||m.name||m.to||'')}</span>
 <span>${e.shares!==undefined?money(e.shares)+' 股 × '+money(e.price,4):e.amount!==undefined?money(e.amount)+' 元':''}</span></span></summary>
 ${e.shares!==undefined?line('標的',h(m.name||m.ticker))+line('手續費 / 交易稅',money(e.fee||0)+' / '+money(e.tax||0))+line('分類',h(e.category||m.category||'—')):''}
 ${e.type==='transfer'?line('轉入',h(m.to)):''}${e.mark?line('手動收盤',money(e.mark)):''}
 ${e.reserves?line('美元匯率',money(e.reserves.rate,4)):''}</details>`).join('')}
 ${more?act('more','讀取更早紀錄','soft wide'):''}`;
}


export function excelData(snapshot,check){
 const i=snapshot.dates.findIndex(r=>r.day===snapshot.day);
 const prior=i>0?check:null;
 if(i<0||check.revision!==snapshot.revision||check.day!==snapshot.dates[Math.max(0,i-1)].day)
  throw Error('帳本已更新，請重新整理後再下載。');
 return {...snapshot,priorBook:prior?.book,priorSummary:prior?.summary,priorDaily:prior?.daily};
}

export function excelError(error,standard){
 const message=error?.message;
 const detail=typeof message==='string'&&message.length<=150&&/[\u3400-\u9fff]/.test(message)?message:
  standard?'無法匯出標準版 Excel，請重新整理後再試。':'暫時無法匯出原格式，請稍後重試或下載標準版。';
 return `<span class="warnline wide" role="alert">${h(detail)}</span>
 ${act(standard?'retryStandard':'retryOriginal','重新下載','soft')}${standard?'':act('standardFallback','下載標準版 Excel','ghost')}`;
}

export async function excelLinkURL(api,linkToken){
 if(typeof linkToken!=='string'||!/^[\x21-\x7e]{1,512}$/.test(linkToken))throw Error('連結無效');
 const result=await api('books/excel-link','POST',{});
 if(typeof result?.nonce!=='string'||!/^[0-9a-f]{64}$/.test(result.nonce))throw Error('驗證失敗');
 const target=new URL('https://access.line.me/dialog/bot/accountLink');
 target.search=new URLSearchParams({linkToken,nonce:result.nonce});
 return target.href;
}

export async function openBook(api,exit,action){
 if(document.querySelector('#personal-book'))return;
 const request=(path='',data)=>api('books'+path,data?'POST':'GET',data);
 const requestedDay=action?.day,format=action?.excel;
 let linkToken=action?.excelLink;
 action=null;
 let d=await request(requestedDay?'?day='+encodeURIComponent(requestedDay):''),page='home',group=-1,query='',tab='report',sheets,events=[],more=false,busy=false;
 let f={},pending=null,downloadURL,metric='daily';
 if(!d.active)throw Error('此 LINE 帳號沒有可開啟的投資帳本，請確認登入身分。');
 if(format&&d.day!==(requestedDay||d.latest))throw Error('查無指定日期的帳本。');
 // The preceding Excel sheet is available for comparison only. Its own asOf
 // date must never become the lower bound when the reader changes reports.
 const opening=d.book.asOf;
 const host=document.createElement('div'),root=host.attachShadow({mode:'open'});
 host.id='personal-book';
 const main=document.querySelector('body > main');
 const $=s=>root.querySelector(s);
 root.innerHTML='<link rel="stylesheet" href="/book.css"><article><div role="status" class="note"></div><div id="content"></div></article>';
 const note=(s,ok=false)=>{const n=$('.note');n.classList.toggle('ok',ok);n.textContent=s};
 function revoke(){if(downloadURL){URL.revokeObjectURL(downloadURL);downloadURL=null}}
 function leave(){revoke();host.remove();main.hidden=false;exit()}
 async function run(fn){
  if(busy)return;
  busy=true;$('article').setAttribute('aria-busy','true');note('');
  try{await fn()}catch(err){note(/[\u3400-\u9fff]/.test(err.message)?err.message:'操作失敗，請重新整理再試。');window.scrollTo(0,0)}
  finally{busy=false;$('article').removeAttribute('aria-busy')}
 }
 function filter(){
  let found=0;
  for(const row of root.querySelectorAll('[data-match]')){
   row.hidden=!row.dataset.match.includes(code(query));
   if(!row.hidden)found++;
  }
  $('#empty').hidden=found>0;$('#found').textContent=found+' 筆';
  if($('.issues'))$('.issues').hidden=!!query;
 }
 function render(){
  revoke();
  const old=d.active&&d.latest!==d.day;
  const fixed=page==='add'||page==='reserves';
  const body=page==='stock'?holdings(d,group,query):
   page==='report'?analysis(d,tab,sheets):page==='events'?logs(events,more):
   page==='add'?edit(f.at||d,f,opening):page==='reserves'?reserveForm(d):home(d,metric);
  const stage=d.pending||d.closed<d.day?'待核對':old?'歷史':d.day<d.today?'上次收盤':'已收盤';
  const header=`<header class="top">
   <div class="brand"><span class="mark">${icon('library')}</span><h1>${h(d.label)}</h1></div>
   <div class="top-tools">${!fixed&&page!=='events'?act('excel',icon('download')+' Excel','excel'):''}
   <button aria-label="帳本選單" aria-controls="commands" aria-expanded="false" class="ghost tool" data-act="tools">${icon('more')}</button></div></header>
   <div id="commands" hidden class="card">${act('refresh',icon('refresh')+'重新整理','ghost')}${act('exit','切換帳本','ghost')}
   ${!fixed&&page!=='events'?act('standard',icon('download')+'標準版 Excel（含交易明細）','ghost'):''}</div>`;
  const selector=!fixed&&page!=='events'?`<div class="dayline">
    <label>${icon('calendar')}${h(d.day.replaceAll('-','/'))}${icon('down')}
    <select id="day" aria-label="帳本日期">
     ${[...d.dates].reverse().map(r=>option(r.day,r.day+(r.day===d.latest?' 最新':''),r.day===d.day)).join('')}</select>
    </label><span class="phase ${d.pending||d.closed<d.day?'incomplete':''}"><i></i>${stage}</span>
    <button aria-label="隱藏帳本" data-act="hide" class="ghost tool">${icon('visible')}</button></div>
   <div id="download" role="status" hidden></div>
   ${old?d.day>=opening?`<div class="grid shortcuts">${act('backfill',icon('events')+'補登這一天')+act('refresh','回到最新帳本')}</div>`:
    act('refresh','期初日前僅供查看 · 回到最新帳本','soft wide'):''}
   ${d.pending||d.closed<d.day?`<p class="warn">${d.day>d.closed?'尚未收盤結算。':''}${d.pending?d.pending+' 筆價格或庫存待核對。':''}金額為暫估，請查看持股明細。</p>`:''}`:'';
  const nav=d.active?`<nav aria-label="記帳功能">${Object.entries(navItems).map(([k,l])=>`<button class="${page===k?'active ':''}${k==='add'?'add':''}" data-nav="${k}">${icon(k)}${l}</button>`).join('')}</nav>`:'';
  $('#content').innerHTML=header+selector+body+nav;
  if(page==='stock'&&d.active)filter();
  if(page==='report'&&d.active)bindAnalysis(root);
  window.scrollTo(0,0);
 }
 async function reload(day){
  d=await request(day?'?day='+encodeURIComponent(day):'');
  group=-1;query='';page='home';pending=null;render();
 }
 async function showTab(next){
  if(['source','reserves'].includes(next)&&!sheets)sheets=(await request('/source')).sheets;
  tab=next;page='report';render();
 }
 async function history(append=false){
  const result=await request('/events'+(append?'?before='+events.at(-1).revision:''));
  events=append?events.concat(result.events):result.events;more=result.more;page='events';render();
 }
 function begin(type,i=group,j=-1,to=-1){
  if(d.latest!==d.day)throw Error('這是歷史紀錄，請先點「回到最新帳本」再記帳。');
  pending=null;f={type,group:i,index:j,date:d.entryDate,to};
  page='add';render();
 }
 function backfill(){
  const fromEntry=page==='add',old=d.day<d.latest&&d.day>=opening;
  f={type:fromEntry&&f.type==='sell'?'sell':'buy',group:page==='stock'?group:-1,index:-1,
   date:old?d.day:'',backfill:true,at:old?d:null};
  pending=null;page='add';render();
 }
 async function changeTradeDate(date){
  if(date===f.date)return;
  if(!date||date<opening||date>d.today)throw Error('請選擇期初日至今天之間的交易日。');
  const at=await request('?at='+encodeURIComponent(date));
  if(at.revision!==d.revision||at.entryDate!==date||at.day>date)throw Error('帳本已更新，請重新整理再補登。');
  // A cleared or added lot can shift every subsequent index. Only keep a
  // selection if its exact ticker exists in the same account on that date.
  const ticker=(f.at||d).book.groups[f.group]?.positions[f.index]?.ticker;
  const rows=at.book.groups[f.group]?.positions||[];
  const index=ticker?rows.findIndex(p=>p.ticker===ticker):-1;
  const changed=f.index>=0&&index<0;
  f={...f,date,at,index,backfill:true};
  pending=null;render();
  if(changed)note('當日沒有這筆持股，請依當日庫存重新選擇。');
 }
 function calc(){
  const out=$('#calc'),form=$('#entry');
  if(!out||!form)return;
  const v=Object.fromEntries(new FormData(form)),qty=Number(v.qty)*Number(v.unit),price=Number(v.price);
  if(!(qty>0&&price>0)){out.classList.remove('warnline');out.textContent='1 張 = 1,000 股。費稅請填實付額。';return}
  const g=(f.at||d).book.groups[f.group],sale=f.type==='sell';
  const amount=(sale?1:-1)*qty*price-Number(v.fee||0)-Number(v.tax||0);
  const issue=sale&&qty>g.positions[f.index]?.shares?'賣出數量超過庫存':amount+g.cash<0?'現金不足，請核對金額':'';
  out.innerHTML=`<span>${issue||h(g.name)+' · '+(sale?'賣出淨額':'買入支出')}</span><b>${money(sale?amount:-amount)} 元</b>`;
  out.classList.toggle('warnline',!!issue);
 }
 function resetPreview(){
  pending=null;
  const p=$('#check');if(p)p.remove();
  const form=$('#entry,#reserves');if(form)form.hidden=false;
 }
 async function downloadExcel(standard=false){
  const target=$('#download'),snapshot=d;
  const current=()=>target.isConnected&&target===$('#download')&&snapshot===d;
  $('#commands').hidden=true;$('[data-act=tools]').setAttribute('aria-expanded','false');
  target.hidden=false;target.textContent=standard?'正在整理持股與交易紀錄…':'正在準備原格式 Excel…';
  revoke();
  try{
   const prev=snapshot.dates[snapshot.dates.findIndex(r=>r.day===snapshot.day)-1];
   const [engine,source,check]=await Promise.all([
    standard?import('./book-export.js'):import('./book-template.js'),
    sheets?{sheets}:request('/source'),request('?day='+(prev?.day||snapshot.day))
   ]);
   if(!current())return;
   sheets=source.sheets;
   const data=excelData(snapshot,check);
   let bytes;
   if(standard){
    const log=[];
    let batch;
    do{
     batch=await request('/events'+(batch?'?before='+batch.events.at(-1).revision:''));
     if(!current())return;
     if(batch.events.some(e=>e.revision>snapshot.revision))throw Error('帳本已更新，請重新整理後再下載。');
     log.push(...batch.events.filter(e=>e.day<=snapshot.day));
    }while(batch.more);
    bytes=await engine.exportWorkbook(data,sheets,log);
   }else bytes=await engine.exportOriginal(data,sheets);
   if(!current())return;
   const file=new File([bytes],'invest_'+snapshot.day+'.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
   const link=document.createElement('a'),hint=document.createElement('strong');
   downloadURL=URL.createObjectURL(file);link.href=downloadURL;link.download=file.name;link.textContent=file.name;
   hint.className='wide';hint.textContent=(standard?'標準版':'原格式')+' Excel 已備妥。若未自動下載，請點選檔名。';
   link.className='wide big';
   target.replaceChildren(hint,link);
   let shareable=false;
   try{shareable=!!navigator.share&&navigator.canShare?.({files:[file]})}catch{}
   if(shareable){
    const share=document.createElement('button');
    share.className='soft wide';share.textContent='分享／儲存到檔案';
    share.onclick=async()=>{try{await navigator.share({files:[file],title:file.name})}catch(e){if(e.name!=='AbortError'&&current())note('請點選檔名下載。')}};
    target.append(share);
   }
   // Some LINE webviews require a real gesture. Leave the file and share controls available.
   try{link.click()}catch{}
  }catch(e){if(current())target.innerHTML=excelError(e,standard)}
 }
 async function click(b){
  const t=b.dataset,k=t.act||t.nav;
  if(k==='cancelExcelLink'){
   linkToken=null;render();return;
  }
  if(k==='acceptExcelLink'&&linkToken){
   b.disabled=true;b.textContent='正在前往 LINE…';
   try{
    const target=await excelLinkURL(api,linkToken);
    if(!b.isConnected)return;
    window.location.assign(target);
    linkToken=null;
   }catch{
    b.disabled=false;b.textContent='同意並前往 LINE';
    note('暫時無法連結，請稍後再試。若連結已過期，請向「AI 印鈔機」重新申請。');
   }
   return;
  }
  if(k==='tools'){const m=$('#commands');m.hidden=!m.hidden;b.setAttribute('aria-expanded',String(!m.hidden));return}
  if(k==='hide'){
   const mask=document.createElement('div');mask.id='cover';
   mask.innerHTML=`<div class="cover-content">${icon('invisible')}<h2>帳本已隱藏</h2>${act('show','顯示帳本')}</div>`;
   $('#content').hidden=true;root.append(mask);mask.querySelector('button').focus();return;
  }
  if(k==='show'){$('#cover').remove();$('#content').hidden=false;$('[data-act=hide]').focus();return}
  if(k==='all'||k==='searchAll'){group=-1;if(k==='all')query='';page='stock';render();return}
  if(k==='quickbuy'||k==='quicksell')return begin(k==='quickbuy'?'buy':'sell',-1);
  if(k==='split')return begin('transfer',0,-1,f.group);
  if(k==='allShares'){const p=(f.at||d).book.groups[f.group].positions[f.index];$('#entry [name=unit]').value=1;$('#entry [name=qty]').value=p.shares;calc();return}
  if(k==='backfill')return backfill();
  if(t.recent)return changeTradeDate(t.recent);
  if(k==='regular'){
   if(d.day!==d.latest)await reload();
   return begin('buy',-1);
  }
  if(k==='excel'||k==='retryOriginal')return downloadExcel();
  if(k==='standard'||k==='standardFallback'||k==='retryStandard')return downloadExcel(true);
  if(k==='assets')return showTab('reserves');
  if(k==='transfer'){
   const to=page==='add'?f.group:-1;
   return begin('transfer',-1,-1,to);
  }
  if(t.pick!==undefined){f.group=Number(t.pick);f.index=-1;render();return}
  if(t.tab)return showTab(t.tab);
  if(t.group!==undefined){group=Number(t.group);query='';page='stock';render();return}
  if(t.correct){const [i,j]=t.correct.split(':').map(Number);return begin('adjust',i,j)}
  if(t.edit){const [i,j]=t.edit.split(':').map(Number);return begin(t.kind,i,j)}
  if(t.type){
   if(f.type===t.type)return;
   pending=null;f.type=t.type;
   if(t.type==='adjust'&&f.date<d.lastEvent)f.date=d.entryDate;
   render();return;
  }
  if(k==='exit')return leave();
  if(k==='refresh')return reload();
  if(k==='save'&&pending){
   await request('/entry',pending);
   const message=page==='add'&&f.backfill?'已補登 '+pending.entry.date+' 的交易，可在「紀錄」核對。':'已記帳，可在「紀錄」核對。';
   pending=null;
   b.disabled=true;b.textContent='已儲存';
   try{await reload();note(message,true)}catch{note('已記帳，請重新整理查看最新資料。',true)}
   return;
  }
  if(k==='cancel'){resetPreview();window.scrollTo(0,0);return}
  if(k==='report')return showTab('report');
  if(k==='reserves'){
   if(d.day!==d.latest)throw Error('請先返回最新帳本。');
   page='reserves';render();return;
  }
  if(k==='events'||k==='more')return history(k==='more');
  if(k==='add'||k==='new'){
   if(d.day!==d.latest)return backfill();
   return begin('buy',page==='stock'?group:-1);
  }
  if(k==='fund')return begin('cash',page==='add'?f.group:group);
  if(k==='rename')return begin('rename');
  if(k==='stock'||k==='home'){if(k==='home'){group=-1;query=''}page=k;render()}
 }
 root.addEventListener('click',ev=>{
  const b=ev.target.closest('button[data-act],button[data-tab],button[data-group],button[data-edit],button[data-pick],button[data-correct],button[data-type],button[data-recent],button[data-nav]');
  if(b)run(()=>click(b));
 });
 root.addEventListener('input',ev=>{
  const x=ev.target;
  if(x.id==='search'){query=x.value;filter()}
  if(['price','qty','tax','fee'].includes(x.name))calc();
  if(x.name==='ticker'&&!ev.isComposing){
   x.value=code(x.value);
   if(f.type==='buy'){
    const match=(f.at||d).book.groups[f.group].positions.find(row=>row.ticker&&row.ticker===x.value);
    $('#existing').hidden=!match;
    $('#existing').textContent=match?'將加到現有持股 '+match.name+'（'+money(match.shares)+' 股）':'';
    $('#securityInfo').hidden=!!match;
    for(const input of root.querySelectorAll('#securityInfo input'))input.disabled=!!match;
   }
  }
 });
 root.addEventListener('change',ev=>{
  const x=ev.target;
  if(x.id==='day'&&busy){x.value=d.day;return}
  if(x.id==='stock-accounts'){group=Number(x.value);render();return}
  if(x.id==='metric'){metric=x.value;render();return}
  if(x.name==='unit')calc();
  if(x.id==='day')return run(async()=>{try{d=await request('?day='+encodeURIComponent(x.value));render()}finally{x.value=d.day}});
  if(x.id==='trade-day')return run(async()=>{
   x.disabled=true;
   try{await changeTradeDate(x.value)}
   finally{x.value=f.date;x.disabled=false}
  });
  if(x.name==='date')f.date=x.value;
  if(x.name==='group'||x.name==='index'){
   f[x.name]=x.value===''?-1:Number(x.value);
   if(x.name==='group')f.index=-1;
   render();
  }
 });
 root.addEventListener('submit',ev=>{
  ev.preventDefault();const form=ev.target;
  run(async()=>{
   const values=Object.fromEntries(new FormData(form));
   if(form.id==='entry'&&(!values.group||values.date!==f.date))throw Error('請先核對成交日期與帳戶。');
   const entry=form.id==='entry'?entryFromForm(values,d,f):{
    type:'reserves',date:values.date,reserves:{asOf:values.date,rate:Number(values.rate),items:d.book.reserves.items.map((r,i)=>({
     name:r.name,...Object.fromEntries(assets.map(([k])=>[k,Number(values[k+i])]))
    }))}};
   const body={entry,revision:d.revision,requestId:crypto.randomUUID()};
   const v=await request('/preview',body);
   if(v.replay)body.replayToken=v.replay.token;
   pending=body;form.hidden=true;
   form.insertAdjacentHTML('afterend',`<section id="check">${preview(v,entry,form.id==='entry'&&f.backfill)}</section>`);
   $('#check').scrollIntoView({block:'start'});
  });
 });
 if(linkToken){
  $('#content').innerHTML=`<header class="top"><div class="brand"><span class="mark">${icon('library')}</span><h1>${h(d.label)}</h1></div></header>
   <section class="hero" id="excel-link" aria-labelledby="excel-link-title">
   <span class="tag">AI 印鈔機 · LINE 一對一私訊</span>
   <h2 id="excel-link-title">要開啟每日 Excel 通知嗎？</h2>
   <p>完成連結後，「AI 印鈔機」會在每個台股交易日晚上 6 點（台灣時間）私訊 Excel 下載連結。當天沒有買賣也會發送。若收盤價尚未齊全，會等補齊後再傳。</p>
   <p class="muted">只同意你本人在「AI 印鈔機」私訊中申請的連結。若是他人轉傳，請取消。</p>
   ${act('acceptExcelLink','同意並前往 LINE','primary')}${act('cancelExcelLink','取消','ghost wide')}
   </section>`;
 }else render();
 document.body.append(host);main.hidden=true;
 // Only the authenticated launch passes this action. Re-renders and manual reopens do not replay it.
 if(!linkToken&&(format==='original'||format==='standard'))await run(()=>downloadExcel(format==='standard'));
}
