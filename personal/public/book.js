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

function home(d){
 const s=d.summary,gs=d.book.groups;
 return `<section class="hero">
 <div class="line"><span>投資總資產（元）</span><small>${h(d.day.replaceAll('-','/'))}</small></div>
 <div class="lead">${money(s.assets)}</div>
 <div class="inline"><small>${d.pending?'預估損益':d.day===d.today?'今日損益':'當日損益'}</small><b class="big">${sign(d.daily)}</b></div>
 <div class="line" style="margin-top:18px"><span><small>股票市值</small><br><b>${money(s.value)}</b></span><span><small>現金</small><br><b>${money(s.cash)}</b></span></div>
 <div class="meter"><i style="width:${s.assets?s.value*100/s.assets:0}%"></i></div>
 <div class="line muted"><span class="accent">${pct(s.value,s.assets)}</span><span>${pct(s.cash,s.assets)}</span></div>
 <hr>${line('未實現損益',sign(s.unrealized))}${line('累計損益',sign(s.cumulative))}
 </section>
 ${d.latest===d.day?`<div class="grid shortcuts">${act('new',icon('add')+'記買賣')+act('fund','入出金與股息')}</div>`:''}
 <div class="bar"><h2>帳戶分布</h2><small>股票市值 ／ 未實現損益</small></div>
 <div class="card rows">${gs.map((g,i)=>`<button data-group="${i}" class="row"><i class="stripe" style="background:${colors[i%5]}"></i>
 <span>${h(g.name)}<small>${g.positions.length} 筆持股</small></span>
 <span>${money(s.groups[i].value)}<small>${sign(s.groups[i].unrealized)}</small></span>${icon('next')}</button>`).join('')}</div>
 <div class="grid">${act('report','查看收盤日報')+act('assets','查看其他資產')}</div>
 <p class="muted">期初日 ${d.book.asOf}。原表合併的現金已計入${h(gs[0].name)}。${d.day===d.latest?act('transfer','分配到其他帳戶','ghost compact'):''}</p>
 `;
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
 return `<div class="bar"><h2>持股明細</h2>${d.day===d.latest?act('new',icon('add')+'記買賣'):''}</div>
 <input type="search" id="search" placeholder="搜尋簡稱、代號或市場，例如興櫃" aria-label="搜尋持股" value="${h(query)}">
 <div class="tabs group-tabs" aria-label="篩選帳戶">${btn(-1,'group','全部',group===-1)+gs.map((g,i)=>btn(i,'group',g.name,group===i)).join('')}</div>
 ${g?`<div class="card"><div class="line"><b>${h(g.name)}</b>${d.day===d.latest?act('rename','改名','ghost'):''}</div>
 ${line('可用現金',money(g.cash))}${line('股票市值',money(tot.value))}${line('帳戶總資產',money(tot.assets))}${line('未實現損益',sign(tot.unrealized))}
 ${line('已實現及調整',sign(tot.realized))}${line('累計損益',sign(tot.cumulative))}</div>`:''}
 ${d.latest===d.day?checks(d,group):''}
 <div id="matches">${gs.flatMap((g,i)=>group>=0&&group!==i?[]:g.positions.map((p,j)=>{
  const value=p.shares*p.mark,pl=(p.mark-p.cost)*p.shares;
  const pending=stale(d,p);
  return `<details class="card" data-match="${h(searchable(p))}" ${(!t||searchable(p).includes(t))&&!j&&(i===group||group<0&&!i)?'open':''}>
   <summary><span class="line"><b class="big">${h(title(p))} <span class="tag">${h(g.name)}</span> ${marketName(p)?`<span class="tag">${marketName(p)}</span>`:''}</b>${sign(pl)}</span>
   <span class="line muted"><span>${h(securityName(p)?securityName(p)+' · ':'')}${money(p.shares)} 股</span>${sign((p.mark/p.cost-1)*100,'%')}</span>
   ${pending?`<small class="loss">${pending}</small>`:''}${!p.ticker?'<small class="accent"> 待核對代號</small>':''}</summary>
   <div class="grid3">${[['持有張數',(p.shares/1000).toFixed(3)],['買入均價',money(p.cost,4)],[p.market==='esb'?'最後成交價':'收盤價',money(p.mark,4)]].map(([l,v])=>`<span><small>${l}</small><b>${v}</b></span>`).join('')}</div>
   ${line('價格日期',h(p.markDate))}${line('分類',h(p.category))}${line('持股成本',money(p.shares*p.cost))}${line('市值',money(value))}
   ${line('組內股票占比 / 總資產占比',pct(value,s.groups[i].value)+' / '+pct(value,s.assets))}
   ${p.weightGroups?line('原表占比 · '+p.weightGroups.map(id=>h(gs[id].name)).join(' ＋ '),pct(value,p.weightGroups.reduce((v,id)=>v+s.groups[id].value,0))):''}
   ${d.day===d.latest?`<div class="grid3 trades">${['buy','sell','adjust'].map(action=>`<button data-edit="${i}:${j}" data-kind="${action}" class="soft">${names[action]}</button>`).join('')}</div>`:''}</details>`;
 })).join('')}</div><p id="empty" hidden>找不到持股，試試其他代號或切換到「全部」。</p>`;
}


function edit(d,f){
 const groups=d.book.groups,g=groups[f.group],p=g?.positions[f.index],adjust=f.type==='adjust',sell=f.type==='sell';
 const trade=['sell','buy','adjust'].includes(f.type);
 const types=trade?['buy','sell','adjust']:['cash','transfer','dividend','rename'];
 const choices=groups.map((x,i)=>option(i,x.name+' · 現金 '+money(x.cash),i===f.group)).join('');
 const numeric=(l,k,v,extra='min="0" required')=>`<label>${l}<input type="number" inputmode="decimal" name="${k}" step="any" ${extra} value="${h(v)}"></label>`;
 const amount=adjust?'校正後數量':sell?'賣出數量':'買入數量';
 const available=g?.positions.map((v,j)=>option(j,title(v)+(securityName(v)?' '+securityName(v):'')+' · '+money(v.shares)+' 股',j===f.index)).join('')||'';
 const cats=[...new Set([...d.summary.categories.map(c=>c.name),'未分類'])];
 const hint={buy:'選擇買入的帳戶，再選現有持股或輸入新代號。',sell:'選擇賣出帳戶，再從庫存選擇要賣的股票。',adjust:'用來更正股數、均價或代號，不影響現金。',cash:'記錄存入或提領的現金。',transfer:'把現金分配到另一個帳戶，總資產不變。',dividend:'選擇收到股息的帳戶，填入實收金額。',rename:'選擇要改名的帳戶，持股和交易紀錄會保留。'};
 return `<div class="bar"><h2>${trade?'記一筆交易':'資金與帳戶'}</h2>${act(trade?'fund':'new',trade?'入出金與股息':'記買賣','ghost compact')}</div>
 <div class="tabs entry-tabs">${types.map(t=>btn(t,'type',names[t],t===f.type)).join('')}</div>
 <form id="entry">
 ${!g?`<p class="muted">${hint[f.type]}</p>`:''}
 <label ${!g?'hidden':''}>${f.type==='transfer'?'轉出帳戶':'記帳帳戶'}<select name="group" required>${option('','請選擇帳戶',!g)}${choices}</select></label>
 ${!g?`<div class="card rows">${groups.map((v,i)=>`<button type="button" class="row" data-pick="${i}"><i class="stripe" style="background:${colors[i%5]}"></i><span>${h(v.name)}</span><span>${v.positions.length} 筆持股<small>現金 ${money(v.cash)}</small></span>${icon('next')}</button>`).join('')}</div>`:''}
 ${g&&f.type==='buy'&&g.cash<=0?`<p class="warn">可用現金為零，可先${act('transfer','從其他帳戶轉入','ghost compact')}或${act('fund','記錄入金','ghost compact')}。</p>`:''}
 ${trade&&g?`<label>持股<select name="index" ${sell||adjust?'required':''}>
 ${option('',sell||adjust?'請選擇持股':'＋ 新股票／ETF（點此選現有持股）',!p)}${available}</select></label>`:''}
 ${p&&trade?`<p class="muted">持有 ${money(p.shares)} 股 · 均價 ${money(p.cost,4)} 元 · ${h(p.category)}</p>`:''}
 <label ${!g?'hidden':''}>記帳日期<input type="date" name="date" min="${d.lastEvent}" max="${d.today}" value="${f.date}" required></label>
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
 <p class="muted">請依實際交易填入費用。1 張等於 1,000 股，可輸入小數張。</p>`}`:
 f.type==='rename'?`<label>新名稱<input name="name" value="${h(g.name)}" maxlength="80" required></label>`:
 `${f.type==='transfer'?`<label>轉入帳戶<select name="to" required>${option('','請選擇轉入帳戶',!(f.to>=0&&f.to!==f.group))}${groups.map((x,i)=>i===f.group?'':option(i,x.name,i===f.to)).join('')}</select></label>`:''}
 ${f.type==='cash'?'<label>資金方向<select name="direction"><option value="1">入金</option><option value="-1">出金</option></select></label>':''}
 ${numeric(f.type==='dividend'?'實收股息（元）':'金額（元）','amount','')}`}
 <button class="primary" ${!g?'hidden disabled':(adjust||sell)&&!p?'disabled':''}>預覽並核對</button></form>`;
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
  if(f.type==='buy'&&!p){
   const i=d.book.groups[entry.group].positions.findIndex(row=>row.ticker&&row.ticker===entry.ticker);
   if(i>=0)entry.index=i;
  }
  if(v.category&&(adjust||entry.index===undefined)){entry.category=v.category.trim();entry.name=v.name.trim()||entry.ticker}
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
 <p class="muted">${h(e.date)}　${h([...new Set([meta.ticker,meta.name].filter(Boolean))].join(' '))}</p><hr>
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
 return `<h2>記帳紀錄</h2>${events.length?'':'<p class="muted">目前只有期初資料。點下方「記一筆」新增交易後，就能在這裡核對。</p>'}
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
 let d=await request(),page='home',group=-1,query='',tab='report',sheets,events=[],more=false,busy=false;
 let f={},pending=null,downloadURL;
 if(!d.active)throw Error('請先建立多帳戶投資帳本。');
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
  $('#empty').hidden=found>0;
  if($('.issues'))$('.issues').hidden=!!query;
 }
 function render(){
  revoke();
  const old=d.active&&d.latest!==d.day;
  const fixed=page==='add'||page==='reserves';
  const body=page==='stock'?holdings(d,group,query):
   page==='report'?analysis(d,tab,sheets):page==='events'?logs(events,more):
   page==='add'?edit(d,f):page==='reserves'?reserveForm(d):home(d);
  const header=`<header><div class="inline"><span class="mark">${icon('trend')}</span><h1>${h(d.active?d.label:'新增個人帳戶')}</h1></div>
    ${d.active?`<button class="ghost" aria-label="重新整理" data-act="refresh">${icon('refresh')}</button>`:''}
    ${act('exit','切換帳戶','ghost')}</header>`;
  const selector=d.active&&!fixed&&page!=='events'?`<div class="line" style="margin-bottom:12px">
   ${act('excel','<svg viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="1.8" fill="none"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>下載 Excel','soft excel')}
   <select id="day" aria-label="帳本日期" style="width:auto;min-height:36px;margin:0;padding:6px 9px;font-size:14px">
   ${[...d.dates].reverse().map(r=>option(r.day,r.day+(r.day===d.latest?' 最新':''),r.day===d.day)).join('')}</select></div>
   <div id="download" role="status" hidden></div>
   ${old?act('refresh','歷史紀錄僅供查看 · 回到最新帳本','soft wide'):''}
   ${d.pending||d.closed<d.day?`<p class="warn">${d.day>d.closed?'尚未收盤結算。':''}${d.pending?d.pending+' 筆價格或庫存待核對。':''}金額為暫估，請查看持股明細。</p>`:''}`:'';
  const nav=d.active?`<nav aria-label="記帳功能">${Object.entries(navItems).map(([k,l])=>`<button class="${page===k?'active ':''}${k==='add'?'add':''}" data-nav="${k}">${icon(k)}${l}</button>`).join('')}</nav>`:'';
  $('#content').innerHTML=header+selector+body+nav;
  if(page==='stock'&&d.active){
   filter();

  }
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
 function begin(type,i=group,j=-1){
  if(d.latest!==d.day)throw Error('這是歷史紀錄，請先點「回到最新帳本」再記帳。');
  f={type,group:i,index:j,date:d.entryDate};
  page='add';render();
 }
 function resetPreview(){
  pending=null;
  const p=$('#check');if(p)p.remove();
  const form=$('#entry,#reserves');if(form)form.hidden=false;
 }
 async function downloadExcel(){
  const target=$('#download');
  target.hidden=false;target.textContent='正在整理持股與交易紀錄…';
  revoke();
  try{
   const prev=d.dates[d.dates.findIndex(r=>r.day===d.day)-1];
   const [{exportWorkbook},source,prior]=await Promise.all([
    import('./book-export.js'),sheets?{sheets}:request('/source'),prev?request('?day='+prev.day):null
   ]);
   sheets=source.sheets;
   const log=[];
   let batch;
   do{
    batch=await request('/events'+(batch?'?before='+batch.events.at(-1).revision:''));
    log.push(...batch.events.filter(e=>e.day<=d.day));
   }while(batch.more);
   if((prior&&prior.revision!==d.revision)||log.some(e=>e.revision>d.revision))throw Error('帳本已更新，請重新整理後再下載。');
   const bytes=await exportWorkbook({...d,priorBook:prior?.book,priorSummary:prior?.summary},sheets,log);
   const file=new File([bytes],'invest_'+d.day+'.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
   const link=document.createElement('a');
   downloadURL=URL.createObjectURL(file);link.href=downloadURL;link.download=file.name;link.textContent=file.name;
   target.replaceChildren(link);
   if(navigator.canShare?.({files:[file]})){
    const share=document.createElement('button');
    share.className='ghost';share.textContent='分享／儲存到檔案';
    share.onclick=()=>navigator.share({files:[file],title:file.name}).catch(e=>{if(e.name!=='AbortError')note('請點選檔名下載。')});
    target.append(share);
   }
   link.click();
  }catch(e){target.hidden=true;throw e}
 }
 async function click(b){
  const t=b.dataset,k=t.act||t.nav;
  if(k==='excel')return downloadExcel();
  if(k==='assets')return showTab('reserves');
  if(k==='transfer'){
   const to=page==='add'?f.group:-1;
   begin('transfer',-1);f.to=to;return;
  }
  if(t.pick!==undefined){f.group=Number(t.pick);f.index=-1;render();return}
  if(t.tab)return showTab(t.tab);
  if(t.group!==undefined){group=Number(t.group);query='';page='stock';render();return}
  if(t.correct){const [i,j]=t.correct.split(':').map(Number);return begin('adjust',i,j)}
  if(t.edit){const [i,j]=t.edit.split(':').map(Number);return begin(t.kind,i,j)}
  if(t.type){if(f.type===t.type)return;pending=null;f.type=t.type;render();return}
  if(k==='exit')return leave();
  if(k==='refresh')return reload();
  if(k==='save'&&pending){
   await request('/entry',pending);
   pending=null;
   b.disabled=true;b.textContent='已儲存';
   try{await reload();note('已記帳，可在「紀錄」核對。',true)}catch{note('已記帳，請重新整理查看最新資料。',true)}
   return;
  }
  if(k==='cancel'){resetPreview();window.scrollTo(0,0);return}
  if(k==='report')return showTab('report');
  if(k==='reserves'){
   if(d.day!==d.latest)throw Error('請先返回最新帳本。');
   page='reserves';render();return;
  }
  if(k==='events'||k==='more')return history(k==='more');
  if(k==='add'||k==='new')return begin('buy',page==='stock'?group:-1);
  if(k==='fund')return begin('cash',page==='add'?f.group:group);
  if(k==='rename')return begin('rename');
  if(k==='stock'||k==='home'){if(k==='home'){group=-1;query=''}page=k;render()}
 }
 root.addEventListener('click',ev=>{
  const b=ev.target.closest('button[data-act],button[data-tab],button[data-group],button[data-edit],button[data-pick],button[data-correct],button[data-type],button[data-nav]');
  if(b)run(()=>click(b));
 });
 root.addEventListener('input',ev=>{
  const x=ev.target;
  if(x.id==='search'){query=x.value;filter()}
  if(x.name==='ticker'&&!ev.isComposing){
   x.value=code(x.value);
   if(f.type==='buy'){
    const match=d.book.groups[f.group].positions.find(row=>row.ticker&&row.ticker===x.value);
    $('#existing').hidden=!match;
    $('#existing').textContent=match?'將加到現有持股 '+match.name+'（'+money(match.shares)+' 股）':'';
    $('#securityInfo').hidden=!!match;
    for(const input of root.querySelectorAll('#securityInfo input'))input.disabled=!!match;
   }
  }
 });
 root.addEventListener('change',ev=>{
  const x=ev.target;
  if(x.id==='day')return run(async()=>{try{d=await request('?day='+encodeURIComponent(x.value));render()}finally{x.value=d.day}});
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
