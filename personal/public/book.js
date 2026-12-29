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
const navItems={home:'總覽',stock:'持股',add:'記一筆',report:'分析',events:'紀錄'};
const code=t=>t.trim().replace(/[０-９Ａ-Ｚａ-ｚ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0)).toUpperCase();
const title=p=>p.ticker||p.name;
const btn=(value,key,l,selected)=>`<button type="button" data-${key}="${value}" class="${selected?'active':''}" aria-pressed="${!!selected}">${h(l)}</button>`;
const stale=(d,p)=>p.review?'除權息或行情中斷，請核對庫存':p.estimated?'暫估價格，請核對':p.markDate<d.day?'沿用 '+p.markDate+' 價格':'';

function prepareForm(other=false){
 return `<details class="card"><summary>準備專屬名單</summary>
 <form id="prepare">
 <label>名單歸屬<select name="recipient">${other?'':'<option value="self">匯入自己的 LINE 帳戶</option>'}<option value="other">替另一位使用者準備</option></select></label>
 <label ${other?'':'hidden'}>對方提供的單次配對碼<input name="code" autocomplete="off" maxlength="32" ${other?'required':'disabled'}></label>
 <label>帳本名稱<input name="label" required maxlength="36" value="我的投資組合"></label>
 <label>私人期初檔（JSON）<input name="file" type="file" required accept=".json,application/json"></label>
 <small>檔案含個人資產與原表。請先確認歸屬，匯入後僅本人能開啟。</small>
 <button class="primary">準備名單</button></form></details>`;
}
function welcome(d,pair){
 return `<h2>選擇帳戶類型</h2>
 <button class="card choice" data-act="exit"><span class="mark">${icon('trend')}</span><span><strong>策略帳戶</strong><small>現金版或融資版</small></span>${icon('next')}</button>
 <section class="hero selected"><div class="choice"><span class="mark">${icon('stock')}</span><span><strong>多帳戶投資帳本</strong><small>自行記帳，收盤後在工具內查看日報</small></span>${icon('check')}</div>
 <hr>${d.ready?`<div class="line"><b>專屬名單</b><small>僅本人可用</small></div>
 <label><select aria-label="專屬名單">${option(0,d.label,true)}</select></label>
 ${line('期初日',h(d.asOf))}${line('投資總資產',money(d.assets)+' 元')}
 <div class="tiles">${[[d.groups,'帳戶組別'],[d.count,'持股筆數'],[d.securities,'不同標的']].map(([v,l])=>`<div><b>${v}</b><small>${l}</small></div>`).join('')}</div>
 <p class="muted">自動帶入持股、均價、現金及歷史資料。之後只需記錄變動。</p>
 ${act('activate','建立帳戶並帶入持股','primary')}${act('discard','名單有誤，解除配對','ghost wide')}`:
 `<h3>取得專屬名單</h3><p class="muted">產生配對碼，私下交給準備名單的人。對方完成後，按「重新讀取名單」即可帶入持股。</p>
 ${pair?`<label>單次配對碼 · 30 分鐘內有效<input id="pair" readonly value="${h(pair)}"></label>${act('copy','複製配對碼','soft wide')}`:''}
 ${act('pair',pair?'重新產生配對碼':'產生配對碼','primary')}${act('refresh','重新讀取名單','ghost wide')}`}
 </section>${prepareForm()}`;
}
function home(d){
 const s=d.summary,gs=d.book.groups;
 return `<section class="hero">
 <div class="line"><span>投資總資產（元）</span><small>${h(d.day.replaceAll('-','/'))}</small></div>
 <div class="lead">${money(s.assets)}</div>
 <div class="inline"><small>${d.pending?'估計損益變動':'今日損益'}</small><b class="big">${sign(d.daily)}</b></div>
 <div class="line" style="margin-top:18px"><span><small>股票市值</small><br><b>${money(s.value)}</b></span><span><small>現金</small><br><b>${money(s.cash)}</b></span></div>
 <div class="meter"><i style="width:${s.assets?s.value*100/s.assets:0}%"></i></div>
 <div class="line muted"><span class="accent">${pct(s.value,s.assets)}</span><span>${pct(s.cash,s.assets)}</span></div>
 <hr>${line('未實現損益',sign(s.unrealized))}${line('累計損益',sign(s.cumulative))}
 </section>
 <div class="bar"><h2>帳戶分布</h2><small>股票市值 ／ 未實現損益</small></div>
 <div class="card rows">${gs.map((g,i)=>`<button data-group="${i}" class="row"><i class="stripe" style="background:${colors[i%5]}"></i>
 <span>${h(g.name)}<small>${g.positions.length} 筆持股</small></span>
 <span>${money(s.groups[i].value)}<small>${sign(s.groups[i].unrealized)}</small></span>${icon('next')}</button>`).join('')}</div>
 <div class="grid">${act('fund','資金異動')+act('report','查看收盤日報')}</div>
 <p class="muted">期初日 ${d.book.asOf}。原表合併列示的現金只計入第一組，可用「組間轉帳」分配。</p>
 ${prepareForm(true)}`;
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
function holdings(d,group,query){
 const gs=d.book.groups,s=d.summary,g=gs[group],tot=s.groups[group];
 const t=code(query);
 return `<div class="bar"><h2>持股明細</h2>${act('new',icon('add')+'新增持股')}</div>
 <input type="search" id="search" placeholder="搜尋名稱或代號，例如 00980A" aria-label="搜尋持股" value="${h(query)}">
 <div class="tabs">${btn(-1,'group','全部',group===-1)+gs.map((g,i)=>btn(i,'group',g.name,group===i)).join('')}</div>
 ${g?`<div class="card"><div class="line"><b>${h(g.name)}</b>${act('rename','改名','ghost')}</div>
 ${line('可用現金',money(g.cash))}${line('股票市值',money(tot.value))}${line('組別總資產',money(tot.assets))}${line('未實現損益',sign(tot.unrealized))}
 ${line('已實現及調整',sign(tot.realized))}${line('累計損益',sign(tot.cumulative))}</div>`:''}
 ${d.latest===d.day?checks(d,group):''}
 <div id="matches">${gs.flatMap((g,i)=>group>=0&&group!==i?[]:g.positions.map((p,j)=>{
  const value=p.shares*p.mark,pl=(p.mark-p.cost)*p.shares;
  const pending=stale(d,p);
  return `<details class="card" data-match="${h(code(p.ticker+' '+p.name+' '+p.category))}" ${(!t||code(p.ticker+' '+p.name).includes(t))&&!j&&(i===group||group<0&&!i)?'open':''}>
   <summary><span class="line"><b class="big">${h(title(p))} <span class="tag">${h(g.name)}</span></b>${sign(pl)}</span>
   <span class="line muted"><span>${h(p.name!==title(p)?p.name+' · ':'')}${money(p.shares)} 股</span>${sign((p.mark/p.cost-1)*100,'%')}</span>
   ${pending?`<small class="loss">${pending}</small>`:''}${!p.ticker?'<small class="accent"> 待核對代號</small>':''}</summary>
   <div class="grid3">${[['持有張數',(p.shares/1000).toFixed(3)],['買入均價',money(p.cost,4)],['收盤價',money(p.mark,4)]].map(([l,v])=>`<span><small>${l}</small><b>${v}</b></span>`).join('')}</div>
   ${line('價格日期',h(p.markDate))}${line('分類',h(p.category))}${line('持股成本',money(p.shares*p.cost))}${line('市值',money(value))}
   ${line('組內股票占比 / 總資產占比',pct(value,s.groups[i].value)+' / '+pct(value,s.assets))}
   ${p.weightGroups?line('原表占比 · '+p.weightGroups.map(id=>h(gs[id].name)).join(' ＋ '),pct(value,p.weightGroups.reduce((v,id)=>v+s.groups[id].value,0))):''}
   <button data-edit="${i}:${j}" class="soft wide" style="margin-top:14px">更新持股</button></details>`;
 })).join('')}</div><p id="empty" hidden>沒有符合條件的持股。</p>`;
}


function edit(d,f){
 const groups=d.book.groups,g=groups[f.group],p=g?.positions[f.index],adjust=f.type==='adjust',sell=f.type==='sell';
 const trade=['sell','buy','adjust'].includes(f.type);
 const types=trade?['buy','sell','adjust']:['cash','transfer','dividend','rename'];
 const choices=groups.map((x,i)=>option(i,x.name+' · 現金 '+money(x.cash),i===f.group)).join('');
 const numeric=(l,k,v,extra='min="0" required')=>`<label>${l}<input type="number" inputmode="decimal" name="${k}" step="any" ${extra} value="${h(v)}"></label>`;
 const amount=adjust?'校正後數量':sell?'賣出數量':'買入數量';
 const available=g?.positions.map((v,j)=>option(j,title(v)+(v.name===title(v)?'':' '+v.name)+' · '+money(v.shares)+' 股',j===f.index)).join('')||'';
 const cats=[...new Set([...d.summary.categories.map(c=>c.name),'未分類'])];
 return `<h2>${trade?'更新持股':'資金與帳戶'}</h2>
 <div class="tabs">${types.map(t=>btn(t,'type',names[t],t===f.type)).join('')}</div>
 <form id="entry">
 <label>${f.type==='transfer'?'轉出帳戶':'記帳帳戶'}<select name="group" required>${option('','請選擇帳戶',!g)}${choices}</select></label>
 ${trade&&g?`<label>持股<select name="index" ${sell||adjust?'required':''}>
 ${option('',sell||adjust?'請選擇持股':'新增標的',!p)}${available}</select></label>`:''}
 ${p&&trade?`<p class="muted">持有 ${money(p.shares)} 股 · 均價 ${money(p.cost,4)} 元 · ${h(p.category)}</p>`:''}
 <label>記帳日期<input type="date" name="date" min="${d.lastEvent}" max="${d.today}" value="${f.date}" required></label>
 ${!g?'':trade?`
 ${adjust||!p&&!sell?`<label>股票或 ETF 代號<input name="ticker" value="${h(p?.ticker)}" placeholder="例如 00980A" autocapitalize="characters" autocomplete="off" maxlength="8" ${adjust&&!p?.ticker?'':'required'}></label>
 <div class="grid"><label>名稱<input name="name" value="${h(p?.name)}" maxlength="80" placeholder="可同代號"></label>
 <label>分類<input name="category" value="${h(p?.category||'未分類')}" list="cats" required maxlength="80"><datalist id="cats">${cats.map(c=>option(c,c)).join('')}</datalist></label></div>`:''}
 <div class="grid" style="margin-top:12px;grid-template-columns:2fr 1fr">
 ${numeric(amount,'qty',adjust?p?.shares:'')}
 <label>單位<select name="unit"><option value="1">股</option><option value="1000">張</option></select></label></div>
 ${numeric(adjust?'校正後買入均價（元）':'成交單價（元）','price',adjust?p?.cost:'')}
 ${adjust?numeric('當日收盤價（選填）','mark','','min="0" placeholder="留空則保留原估值"')+
 '<p class="warn">校正只改庫存，現金不動。數量填 0 會移除此筆持股。請先核對代號和除權息。</p>':
 `<div class="grid">${numeric('手續費（元）','fee',0)}${sell?numeric('交易稅（元）','tax',0):''}</div>
 <p class="muted">請依實際交易填入費用。1 張等於 1,000 股，可輸入小數張。</p>`}`:
 f.type==='rename'?`<label>新名稱<input name="name" value="${h(g.name)}" maxlength="80" required></label>`:
 `${f.type==='transfer'?`<label>轉入帳戶<select name="to" required>${option('','請選擇轉入帳戶',true)}${choices}</select></label>`:''}
 ${f.type==='cash'?'<label>資金方向<select name="direction"><option value="1">入金</option><option value="-1">出金</option></select></label>':''}
 ${numeric(f.type==='dividend'?'實收股息（元）':'金額（元）','amount','')}`}
 <button class="primary" ${!g||(adjust||sell)&&!p?'disabled':''}>預覽並核對</button></form>
 ${act(trade?'fund':'new',trade?'改記資金異動或調整帳戶':'改記買賣','ghost wide')}`;
}
function entryFromForm(form,d,f){
 const v=Object.fromEntries(new FormData(form));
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
  if(v.category){entry.category=v.category.trim();entry.name=v.name.trim()||entry.ticker}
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
function preview(v,e){
 const {before,after,meta}=v,a=before.groups[e.group],b=after.groups[e.group];
 const diff=(title,x,y)=>line(title,`<span class="muted">${money(x,4)} → </span>${money(y,4)}`);
 const p=a?.positions[e.index],newBuy=e.type==='buy'&&!p;
 const q=newBuy?b.positions.at(-1):p&&b.positions.length===a.positions.length?b.positions[e.index]:null;
 return `<h2>入帳前試算</h2><section class="hero"><div class="line"><b>${h(meta.group||'其他資產')} · ${names[e.type]}</b><span class="tag">尚未儲存</span></div>
 <p class="muted">${h(e.date)}　${h(meta.ticker||meta.name||'')}</p><hr>
 ${a?`${e.shares!==undefined?`${line(e.type==='adjust'?'庫存校正':'數量與單價',money(e.shares)+' 股 × '+money(e.price,4)+' 元')}
 ${diff('持有股數',p?.shares||0,q?.shares||0)}${diff('買入均價',p?.cost,q?.cost)}
 ${e.type!=='adjust'?line('手續費與稅',money(e.fee+e.tax)+' 元'):line('代號 / 分類',q?h(q.ticker+' / '+q.category):'移除此筆持股')}`:''}
 ${e.type==='rename'?line('新名稱',h(b.name)):''}
 ${diff('現金餘額',a.cash,b.cash)}${line('現金變動',sign(b.cash-a.cash))}
 ${e.type==='transfer'?diff('轉入 '+h(meta.to),before.groups[e.to].cash,after.groups[e.to].cash):''}`:
 `${diff('匯率',before.reserves.rate,after.reserves.rate)}
 ${after.reserves.items.map((r,i)=>assets.filter(([k])=>r[k]!==before.reserves.items[i][k]).map(([k,l])=>diff(h(r.name)+' '+l,before.reserves.items[i][k],r[k])).join('')).join('')}`}
 </section><p class="muted">只更新帳本，不會向券商下單。</p>
 ${act('save','確認記帳','primary')}${act('cancel','返回修改','ghost wide')}`;
}
function logs(events,more){
 return `<h2>記帳紀錄</h2>${events.length?'':'<p class="muted">目前只有期初資料。新增紀錄後可在此核對。</p>'}
 ${events.map(({day,entry:e,meta:m})=>`<details class="card">
 <summary><span class="line"><b>${h(m.group||'其他資產')} · ${names[e.type]}</b><small>${h(day)}</small></span>
 <span class="line"><span>${h(m.ticker||m.name||m.to||'')}</span>
 <span>${e.shares!==undefined?money(e.shares)+' 股 × '+money(e.price,4):e.amount!==undefined?money(e.amount)+' 元':''}</span></span></summary>
 ${e.shares!==undefined?line('標的',h(m.name||m.ticker))+line('手續費 / 交易稅',money(e.fee||0)+' / '+money(e.tax||0))+line('分類',h(e.category||m.category||'—')):''}
 ${e.type==='transfer'?line('轉入',h(m.to)):''}${e.mark?line('手動收盤',money(e.mark)):''}
 ${e.reserves?line('美元匯率',money(e.reserves.rate,4)):''}</details>`).join('')}
 ${more?act('more','讀取更早紀錄','soft wide'):''}`;
}


export async function openBook(api,exit){
 if(document.querySelector('#personal-book'))return;
 const request=(path='',data)=>api('books'+path,data?'POST':'GET',data);
 let d=await request(),page='home',group=-1,query='',tab='report',pair='',sheets,events=[],more=false,busy=false;
 let f={},pending=null;
 const host=document.createElement('div'),root=host.attachShadow({mode:'open'});
 host.id='personal-book';
 const main=document.querySelector('body > main');
 const $=s=>root.querySelector(s);
 root.innerHTML='<link rel="stylesheet" href="/book.css"><article><div role="status" class="note"></div><div id="content"></div></article>';
 const note=(s,ok=false)=>{const n=$('.note');n.classList.toggle('ok',ok);n.textContent=s};
 function leave(){host.remove();main.hidden=false;exit()}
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
  $('#empty').hidden=found>0;
  if($('.issues'))$('.issues').hidden=!!query;
 }
 function render(){
  const old=d.active&&d.latest!==d.day;
  const fixed=page==='add'||page==='reserves';
  const body=!d.active?welcome(d,pair):page==='stock'?holdings(d,group,query):
   page==='report'?analysis(d,tab,sheets):page==='events'?logs(events,more):
   page==='add'?edit(d,f):page==='reserves'?reserveForm(d):home(d);
  const header=`<header><div class="inline"><span class="mark">${icon('trend')}</span><h1>${h(d.active?d.label:'新增個人帳戶')}</h1></div>
    ${d.active?`<button class="ghost" aria-label="重新整理" data-act="refresh">${icon('refresh')}</button>`:''}
    ${act('exit','策略帳戶','ghost')}</header>`;
  const selector=d.active&&!fixed&&page!=='events'?`<div class="line" style="margin-bottom:12px"><small>${old?'歷史快照':'帳本日期'}</small>
   <select id="day" aria-label="帳本日期" style="width:auto;min-height:36px;margin:0;padding:6px 9px;font-size:14px">
   ${[...d.dates].reverse().map(r=>option(r.day,r.day+(r.day===d.latest?' 最新':''),r.day===d.day)).join('')}</select></div>
   ${old?act('refresh','查看最新帳本後再記帳','soft wide'):''}
   ${d.pending||d.closed<d.day?`<p class="warn">${d.day>d.closed?'尚未收盤結算。':''}${d.pending?d.pending+' 筆價格或庫存待核對。':''}金額為暫估，請查看持股明細。</p>`:''}`:'';
  const nav=d.active?`<nav aria-label="記帳功能">${Object.entries(navItems).map(([k,l])=>`<button class="${page===k?'active ':''}${k==='add'?'add':''}" data-nav="${k}">${icon(k)}${l}</button>`).join('')}</nav>`:'';
  $('#content').innerHTML=header+selector+body+nav;
  if(page==='stock'&&d.active){
   filter();
   const tab=$('button[data-group].active');
   if(tab)tab.parentElement.scrollLeft=Math.max(0,tab.offsetLeft-(tab.parentElement.clientWidth-tab.offsetWidth)/2);
  }
  if(page==='report'&&d.active)bindAnalysis(root);
  window.scrollTo(0,0);
 }
 async function reload(day){
  d=await request(day?'?day='+encodeURIComponent(day):'');
  group=-1;query='';page='home';pending=null;pair='';render();
 }
 async function showTab(next){
  if(['source','reserves'].includes(next)&&!sheets)sheets=(await request('/source')).sheets;
  tab=next;page='report';render();
 }
 async function history(append=false){
  const result=await request('/events'+(append?'?before='+events.at(-1).revision:''));
  events=append?events.concat(result.events):result.events;more=result.more;page='events';render();
 }
 function begin(type,i=group,j=-1){
  if(d.latest!==d.day)throw Error('歷史快照僅供查閱，請先切換到最新帳本。');
  f={type,group:i,index:j,date:d.entryDate};
  page='add';render();
 }
 function resetPreview(){
  pending=null;
  const p=$('#check');if(p)p.remove();
  const form=$('#entry,#reserves');if(form)form.hidden=false;
 }
 async function click(b){
  const t=b.dataset,k=t.act||t.nav;
  if(t.tab)return showTab(t.tab);
  if(t.group!==undefined){group=Number(t.group);query='';page='stock';render();return}
  if(t.correct){const [i,j]=t.correct.split(':').map(Number);return begin('adjust',i,j)}
  if(t.edit){const [i,j]=t.edit.split(':').map(Number);return begin('buy',i,j)}
  if(t.type){f.type=t.type;render();return}
  if(k==='exit')return leave();
  if(k==='refresh')return reload();
  if(k==='pair'){pair=(await request('/pair',{})).code;render();return}
  if(k==='copy'){
   $('#pair').select();
   try{await navigator.clipboard.writeText(pair);note('已複製，請只交給準備名單的人。',true)}catch{note('已選取配對碼，請長按複製。',true)}
   return;
  }
  if(k==='activate'){await request('/activate',{});await reload();note('已帶入專屬名單。',true);return}
  if(k==='discard'){
   if(confirm('解除尚未啟用的名單？請確認已備份私人期初檔。')){await request('/discard',{});await reload()}return;
  }
  if(k==='save'&&pending){
   await request('/entry',pending);
   pending=null;
   b.disabled=true;b.textContent='已儲存';
   try{await reload();note('已記帳，可在「紀錄」核對。',true)}catch{note('已記帳，請重新整理查看最新資料。',true)}
   return;
  }
  if(k==='cancel'){resetPreview();return}
  if(k==='report')return showTab('report');
  if(k==='reserves'){
   if(d.day!==d.latest)throw Error('請先返回最新帳本。');
   page='reserves';render();return;
  }
  if(k==='events'||k==='more')return history(k==='more');
  if(k==='add'||k==='new')return begin('buy');
  if(k==='fund')return begin('cash');
  if(k==='rename')return begin('rename');
  if(k==='stock'||k==='home'){page=k;render()}
 }
 root.addEventListener('click',ev=>{
  const b=ev.target.closest('button[data-act],button[data-tab],button[data-group],button[data-edit],button[data-correct],button[data-type],button[data-nav]');
  if(b)run(()=>click(b));
 });
 root.addEventListener('input',ev=>{
  const x=ev.target;
  if(x.id==='search'){query=x.value;filter()}
  if(x.name==='ticker'&&!ev.isComposing)x.value=code(x.value);
 });
 root.addEventListener('change',ev=>{
  const x=ev.target;
  if(x.id==='day')return run(async()=>{try{d=await request('?day='+encodeURIComponent(x.value));render()}finally{x.value=d.day}});
  if(x.name==='recipient'){
   const input=x.form.elements.code,own=x.value==='self';
   input.disabled=own;input.required=!own;input.parentElement.hidden=own;return;
  }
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
   if(form.id==='prepare'){
    if(values.file.size>200000)throw Error('檔案過大。請選取轉換好的私人 JSON 期初檔。');
    let data;
    try{data=JSON.parse(await values.file.text())}catch{throw Error('請選取有效的私人 JSON 期初檔。')}
    const other=values.recipient==='other';
    if(other&&!/^[a-f0-9]{32}$/i.test(values.code.trim()))throw Error('請確認完整配對碼。');
    if(!confirm(other?'這份檔案含完整持股及其他資產。確認配對碼屬於該使用者，且已取得授權？':'確定將期初檔綁定目前登入的 LINE 帳號？'))return;
    await request('/stage',{label:values.label,data,code:other?values.code.trim():''});
    if(other){form.reset();render();note('已配對。請帳本本人重新讀取名單。',true)}
    else await reload();
    return;
   }
   const entry=form.id==='entry'?entryFromForm(form,d,f):{
    type:'reserves',date:values.date,reserves:{asOf:values.date,rate:Number(values.rate),items:d.book.reserves.items.map((r,i)=>({
     name:r.name,...Object.fromEntries(assets.map(([k])=>[k,Number(values[k+i])]))
    }))}};
   const body={entry,revision:d.revision,requestId:crypto.randomUUID()};
   const v=await request('/preview',body);
   pending=body;form.hidden=true;
   form.insertAdjacentHTML('afterend',`<section id="check">${preview(v,entry)}</section>`);
   $('#check').scrollIntoView({block:'start'});
  });
 });
 render();
 document.body.append(host);main.hidden=true;
}
