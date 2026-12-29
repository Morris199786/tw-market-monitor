// Read-only views inside the investment book's shadow root. The worksheet
// archive is only present after the owner explicitly opens the source tab.
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=s=>escape(s).replaceAll('-','/');
function number(n,digits=2,min=0){
 if(!Number.isFinite(n))return '—';
 if(Math.abs(n)<0.5*10**(-digits))n=0;
 if(digits===2&&Math.abs(n-Math.round(n))>=.005)min=2;
 return n.toLocaleString('zh-TW',{minimumFractionDigits:min,maximumFractionDigits:digits});
}
const percent=(n,total)=>total>0?number(100*n/total,2,2)+'%':'—';
const signed=(n,digits=2,min=0)=>!Number.isFinite(n)?'—':(n>=0.5*10**(-digits)?'+':'')+number(n,digits,min);
const pnl=(n,digits=2,min=0)=>`<span class="${n>0?'gain':n<0?'loss':''}">${signed(n,digits,min)}</span>`;
const colors=['#85BFFF','#B4A4FF','#65D9BF','#F3BF75','#F28CA8','#68CCED','#D8DBE1'];
const dot=i=>`<i class="br-dot" style="background:${colors[i%colors.length]}"></i>`;
const sum=arr=>arr.reduce((a,b)=>a+b,0);
const heading=(title,info='')=>`<header class="line br-heading"><strong>${title}</strong><small class="muted">${info}</small></header>`;
const note=message=>`<p class="muted br-note">${message}</p>`;
const metric=(title,display)=>`<div class="line br-metric"><span class="muted">${title}</span><b>${display}</b></div>`;

// Header labels and cell contents passed to these helpers are pre-escaped.
function table(head,rows,end=[]){
 const line=row=>`<tr><th scope="row">${row[0]}</th>${row.slice(1).map(x=>'<td>'+x+'</td>').join('')}</tr>`;
 return `<div class="scroll br-scroll" tabindex="0"><table class="br-table">
  <thead><tr>${head.map(x=>'<th scope="col">'+x+'</th>').join('')}</tr></thead>
  <tbody>${rows.map(line).join('')}</tbody>${end.length?'<tfoot>'+end.map(line).join('')+'</tfoot>':''}
 </table></div>`;
}

function timeline(data){
 const points=new Map();
 for(const t of data.book.trend){
  if(t.date<=data.day)points.set(t.date,{day:t.date,original:t.value,value:t.value});
 }
 // Keep the rounded source "chart" amount available even when a statement
 // exists on the same date. Plot the more precise statement once.
 for(const d of data.dates){
  if(d.day>data.day)continue;
  points.set(d.day,{...points.get(d.day),day:d.day,value:d.cumulative,booked:true});
 }
 return [...points.values()].sort((a,b)=>a.day.localeCompare(b.day));
}

function chart(data,points){
 const values=points.map(p=>p.value);
 const min=Math.min(...values),max=Math.max(...values);
 const xy=points.map((p,i)=>[
  points.length>1?5+310*i/(points.length-1):160,
  max===min?45:77-69*(p.value-min)/(max-min)
 ]);
 const path=xy.map(([x,y],i)=>(i?'L':'M')+x.toFixed(2)+' '+y.toFixed(2)).join(' ');
 const last=xy.at(-1);
 const dates=points.map((p,i)=>[...xy[i],p.day,p.value,p.booked]);
 const info=points.length?`<div class="br-chart" data-points="${escape(JSON.stringify(dates))}">
  <svg viewBox="0 0 320 86" preserveAspectRatio="none" role="img" aria-label="累計損益曲線">
   <defs><linearGradient id="br-fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#79beff" stop-opacity=".42"/><stop offset="1" stop-color="#79beff" stop-opacity=".02"/></linearGradient></defs>
   <path d="M5 8H315 M5 43H315 M5 77H315" stroke="#a3bcdb" stroke-width=".7" stroke-opacity=".28" stroke-dasharray="4 4"/>
   <path fill="url(#br-fill)" d="${path}L${last[0]} 84H${xy[0][0]}Z"/>
   <path d="${path}" fill="none" stroke="#83c6ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
   <circle cx="${last[0]}" cy="${last[1]}" r="4.5" fill="#a9e2ff" stroke="#22618c" stroke-width="2"/>
  </svg>
  <input aria-label="選取日期查看累計損益" type="range" min="0" max="${points.length-1}" value="${points.length-1}" step="1">
  <div class="line muted br-labels"><span>${date(points[0].day)}</span><span>滑動查看</span><span>${date(points.at(-1).day)}</span></div>
  <output aria-live="polite"></output>
 </div>`:'';
 return `<section class="hero br-hero">
  <div class="line"><span>累計損益（萬元）</span><small>${data.day>data.closed||data.pending>0?'暫估 · ':''}${date(data.day)}</small></div>
  <div class="line br-headline"><strong>${pnl(data.summary.cumulative/10000,2,2)}</strong>
   <b>當日 ${data.daily==null?'—':pnl(data.daily/10000,2,2)+' 萬'}</b></div>
  ${info}</section>`;
}

function categories(data){
 const s=data.summary,rows=[...s.categories].sort((a,b)=>b.value-a.value);
 const line=(name,v,u)=>[name,percent(v,s.value),pnl(u),number(v),percent(v,s.assets),percent(u,v)];
 return heading('持股分類','依股票市值排序')+`<section class="card br-card br-categories">`+
  (rows.length?`<div class="br-bar" aria-hidden="true">${rows.map((r,i)=>`<i style="flex-grow:${s.value>0?r.value/s.value:0};background:${colors[i%colors.length]}"></i>`).join('')}</div>`+
   table(['分類','持股占比','未實現損益','市值','總資產占比','損益率'],
    rows.map((r,i)=>line(dot(i)+escape(r.name),r.value,r.unrealized)),[line('合計',s.value,s.unrealized)])+
   note('左右滑動查看市值與占比。分類損益率依原表以未實現損益除以市值。')
   :note('尚無持股。'))+'</section>';
}

function report(data){
 const {book,summary:s}=data,points=timeline(data);
 const prior=data.dates[data.dates.findIndex(d=>d.day===data.day)-1];
 const groups=s.groups;
 const realized=sum(groups.map(g=>g.realized));
 const totals=(name,g)=>[name,number(g.value),number(g.cash),number(g.assets),pnl(g.unrealized),pnl(g.realized),pnl(g.cumulative)];
 const detail=book.groups.flatMap(g=>g.positions.map(p=>{
  const value=p.shares*p.mark,cost=p.shares*p.cost,profit=value-cost;
  const status=[p.review?'待核對':'',p.estimated?'暫估':'',p.markDate<data.day?'沿用前價':''].filter(Boolean).join('、');
  return [escape(p.ticker||p.name),escape(g.name),escape(p.name),escape(p.category),number(p.shares),number(p.shares/1000,3,3),
   number(p.cost,6),number(p.mark,6),number(value),number(cost),pnl(profit),percent(profit,cost),percent(value,s.value),
   percent(value,s.assets),date(p.markDate),status||(!p.ticker?'待核對代號':'已記錄'),
   p.weightGroups?percent(value,sum(p.weightGroups.map(id=>groups[id].value))):'—',
   p.weightGroups?.map(id=>escape(book.groups[id].name)).join(' ＋ ')||'—',
   escape(p.officialName||p.name),({twse:'上市',tpex:'上櫃',esb:'興櫃'})[p.market]||'—'];
 }));
 const timelineRows=points.slice().reverse().map(p=>[
  date(p.day),pnl(p.value),signed(p.value/10000,6),p.booked?'帳本':'原表',p.original==null?'—':number(p.original/10000,6)
 ]);
 return chart(data,points)+
  categories(data)+
  heading('收盤摘要',prior?'與 '+date(prior.day)+' 比較':'無前期報表')+
  `<section class="card br-card">`+
  metric('當日損益',pnl(data.daily))+metric('總資產變動',pnl(data.change))+
  metric('投資總資產',number(s.assets))+metric('股票市值 · '+percent(s.value,s.assets),number(s.value))+
  metric('現金 · '+percent(s.cash,s.assets),number(s.cash))+metric('持股成本',number(s.value-s.unrealized))+
  metric('未實現損益',pnl(s.unrealized))+metric('本期已實現與調整',pnl(realized))+
  metric('累計損益',pnl(s.cumulative))+
  note('單位為新台幣元。當日損益為兩期累計損益之差，總資產變動也會反映入出金及庫存校正。')+'</section>'+
  heading('帳戶分布','新台幣元')+
  `<section class="card br-card">`+
  table(['組別','市值','現金','總資產','未實現','本期已實現與調整','累計損益'],
   groups.map((g,i)=>totals(escape(book.groups[i].name),g)),[totals('合計',{...s,realized})])+
  (groups.length===5?metric(escape(book.groups[0].name)+' ＋ '+escape(book.groups[3].name)+' 合計（原表 D30）',number(groups[0].assets+groups[3].assets))+
   note('合計包含兩組持股與現金，在總資產中只計一次。'):'')+'</section>'+
  `<details class="card br-card"><summary>持股明細 · ${detail.length} 筆</summary>`+
   table(['代號／名稱','組別','名稱','分類','股數','張數','買入均價','收盤價','現值','成本','未實現損益','報酬率','持股占比','總資產占比','計價日','狀態','原表占比','原表分母帳戶','證券名稱','市場'],detail)+
   note('興櫃以當日最後成交價計價。個股報酬率以買入成本為分母。持股占比以全部組別的股票市值為分母。原表占比沿用各列指定帳戶的股票市值。')+'</details>'+
  `<details class="card br-card"><summary>累計損益明細 · ${points.length} 日</summary>`+
   note('同一天優先顯示帳本精確金額，原表 chart 的萬元數另列保留。')+
   table(['日期','累計損益（元）','萬元','資料來源','原表（萬元）'],timelineRows)+'</details>';
}

function history(data){
 const {book,summary:s}=data;
 const format=(name,values)=>[name,pnl(sum(values)),...values.map(n=>pnl(n))];
 const headers=['期間','全部組別',...book.groups.map(g=>escape(g.name))];
 const yearly=new Map();
 const periods=book.history.map(h=>{
  const year=h.period.match(/^\d{4}/)?.[0]??'其他';
  const totals=yearly.get(year)??book.groups.map(()=>0);
  h.amounts.forEach((v,i)=>totals[i]+=v);
  yearly.set(year,totals);
  return format(escape(h.period),h.amounts);
 });
 const past=book.groups.map((_,i)=>sum(book.history.map(h=>h.amounts[i])));
 const realized=s.groups.map(g=>g.realized),unrealized=s.groups.map(g=>g.unrealized);
 return heading('半年損益','新台幣元')+
  `<section class="card br-card">`+
  table(headers,periods,[format('前期合計',past)])+
  note('原表各期以萬元記載，已換算為元。左右滑動可核對各帳戶。')+'</section>'+
  heading('年度合計','僅計上列半年紀錄')+
  `<section class="card br-card">`+table(headers,[...yearly].map(([year,values])=>format(year+' 年',values)))+'</section>'+
  heading('累計損益',date(data.day))+
  `<section class="card br-card">`+
  table(headers,[format('前期合計',past),format('已實現與調整',realized),format('未實現',unrealized),
   format('本期小計',s.groups.map(g=>g.realized+g.unrealized))],[format('累計損益',s.groups.map(g=>g.cumulative))])+
  note('累計損益為原表各期損益加上本期小計。每期分組依目前的帳戶名稱顯示。')+'</section>'+
  (book.history.length===6?`<details class="card br-card"><summary>原表小計核對（萬元）</summary>`+
   metric('Q65 · 第 3、4 期',pnl(sum(book.history.slice(2,4).flatMap(h=>h.amounts))/10000,6))+
   metric('Q67 · 第 5、6 期',pnl(sum(book.history.slice(4,6).flatMap(h=>h.amounts))/10000,6))+
   metric('Q69 · 本期加累計',pnl((s.cumulative+sum(realized)+sum(unrealized))/10000,6))+
   metric('M74 · 累計損益',pnl(s.cumulative/10000,6))+
   metric('M76 · 當日損益',pnl(data.daily==null?null:data.daily/10000,6))+
   note('Q65、Q67 依公式加總下一年度的兩期。Q69 會再次計入本期小計，只供核對，不當作年度損益。')+'</details>':'');
}

function reserves(data,sheets){
 const r=data.book.reserves;
 const total=key=>sum(r.items.map(i=>i[key]));
 const twd=total('twd'),usd=total('usd'),deposit=total('deposit'),interest=total('interest');
 const net=twd+usd*r.rate;
 return `<section class="hero br-hero"><div class="line"><span>其他資產折合台幣</span><small>${date(r.asOf)}</small></div>
  <div class="br-headline"><strong>${number(net)}</strong></div>
  ${metric('新台幣',number(twd))}${metric('美元 × '+number(r.rate,6),number(usd)+' USD')}
  ${metric('美元折合台幣',number(usd*r.rate))}</section>`+
  heading('其他資產明細','原表 Me')+
  `<section class="card br-card">`+
  table(['帳戶','新台幣','美元','折合台幣','定存','利息'],
   r.items.map(i=>[escape(i.name),number(i.twd),number(i.usd),number(i.twd+i.usd*r.rate),number(i.deposit),number(i.interest)]),
   [['合計',number(twd),number(usd),number(net),number(deposit),number(interest)]])+
  note('按照原表 Me 的算法，折合台幣只加總台幣與美元換算金額。定存與利息另列，其他資產也不併入投資總資產。')+reserveNotes(sheets)+'</section>'+
  (data.latest&&data.latest!==data.day?'':'<button type="button" class="primary" data-act="reserves">編輯其他資產</button>');
}

function reserveNotes(sheets){
 const cells=sheets?.find(s=>s.name==='Me')?.cells??[];
 const labels=new Map(cells.map(([ref,value])=>[ref,value]));
 const notes=cells.filter(c=>c[3]).map(([ref,,,comment])=>{
  const col=ref.match(/^[A-Z]+/)[0],row=ref.slice(col.length);
  const title=[labels.get(col+'4'),labels.get('A'+row),ref].filter(Boolean).join(' · ');
  return `<p><small>${escape(title)}</small><br>${escape(comment)}</p>`;
 });
 return notes.length?'<div class="br-comments"><strong>原表註記</strong>'+notes.join('')+'</div>':'';
}

function column(n){
 return (n>26?'A':'')+String.fromCharCode(65+(n-1)%26);
}
function displayValue(sheet,ref,value){
 if(typeof value!=='number')return escape(value);
 const col=ref.match(/^[A-Z]+/)[0],row=Number(ref.slice(col.length));
 if(sheet==='chart'&&col==='B'&&Number.isInteger(value)&&value>0&&value<2958466)
  return date(new Date(Date.UTC(1899,11,30+value)).toISOString().slice(0,10));
 if(sheet==='1'||sheet==='2'){
  if(row>=4&&row<=55&&['A','J','S'].includes(col)||col==='S'&&row>=66&&row<=72||col==='A'&&row>=64)return escape(value);
  if((row<=55&&['F','H','O','Q','X','Z'].includes(col))||
     (row>=66&&row<=75&&['U','V','Y'].includes(col)))return number(value*100,2,2)+'%';
 }
 return number(value,8);
}
function cellInfo([ref,value,formula,comment],sheet){
 const formatted=displayValue(sheet,ref,value);
 const original=escape(value);
 return `<b>${escape(ref)}</b>　${value===''?'空白':formatted+(formatted!==original?' <small>原值 '+original+'</small>':'')}`+
  (formula?'<div><small>公式</small>　<code>'+escape(formula)+'</code></div>':'')+
  (comment?'<div><small>註記</small>　'+escape(comment)+'</div>':'');
}
function worksheet(sheet){
 const cells=new Map();
 let width=1,height=1;
 sheet.cells.forEach((cell,index)=>{
  const parts=/^([A-Z]|A[A-Z])([1-9]\d{0,2})$/.exec(cell[0]);
  if(!parts)return;
  const name=parts[1];
  width=Math.max(width,(name.length-1)*26+name.charCodeAt(name.length-1)-64);
  height=Math.max(height,Number(parts[2]));
  cells.set(cell[0],index);
 });
 const columns=Array.from({length:width},(_,i)=>column(i+1));
 const rows=Array.from({length:height},(_,i)=>{
  const n=i+1;
  const line=columns.map(col=>{
   const j=cells.get(col+n);
   if(j===undefined)return '<td></td>';
   const [ref,value,formula,comment]=sheet.cells[j];
   const label=displayValue(sheet.name,ref,value);
   const tags=(formula?'<i>ƒ</i>':'')+(comment?'<i class="br-comment">●</i>':'');
   return `<td><button type="button" data-cell-index="${j}" aria-label="${escape(ref)} ${label}" aria-pressed="${j===0}">${tags}${label||'—'}</button></td>`;
  });
  return `<tr><th scope="row">${n}</th>${line.join('')}</tr>`;
 });
 return `<div class="br-inspect" aria-live="polite">${sheet.cells.length?cellInfo(sheet.cells[0],sheet.name):'工作表為空'}</div>
  <div class="scroll br-sheet" tabindex="0"><table aria-label="${escape(sheet.name)}">
   <thead><tr><th></th>${columns.map(col=>'<th scope="col">'+col+'</th>').join('')}</tr></thead>
   <tbody>${rows.join('')}</tbody></table></div>`;
}
function source(sheets){
 if(!sheets?.length)return '<div class="card muted">正在讀取原始工作表…</div>';
 return `<section class="card br-card br-source" data-sheets="${escape(JSON.stringify(sheets))}">
  <div class="line"><b>匯入時的原始工作表</b><small>唯讀</small></div>
  <div class="tabs">${sheets.map((s,i)=>`<button type="button" data-sheet-index="${i}" class="${i===0?'active':''}" aria-pressed="${i===0}">${escape(s.name)}</button>`).join('')}</div>
  ${note('上下左右滑動檢視原表。點選儲存格可看原值、公式（ƒ）與註記（●）。')}
  <div class="br-archive">${worksheet(sheets[0])}</div>
  ${note('保留匯入時的儲存格內容，不隨記帳更新。公式只顯示文字，未重新計算。')}
 </section>`;
}

const styles=`<style>
.br .br-heading{font-size:19px;min-height:0;margin:19px 1px 10px}
.br .br-heading small{text-align:right}
.br .br-card{padding:14px}
.br .br-card:not(details){padding-bottom:10px}
.br .br-note{font-size:12px;line-height:1.65;margin:10px 0 2px}
.br .br-metric{padding:4px 0;margin-top:0;flex-wrap:wrap}
.br .br-headline{align-items:baseline;flex-wrap:wrap;gap:3px 8px;margin:3px 0 8px}
.br .br-headline strong{font-size:clamp(24px,7vw,33px);line-height:1.35;letter-spacing:-.036em}
.br .br-headline b{font-size:14px;white-space:nowrap}
.br .br-chart{position:relative}
.br .br-chart svg{display:block;width:100%;height:clamp(85px,22vw,128px)}
.br .br-chart input{position:absolute;top:0;left:0;padding:0;margin:0;height:clamp(85px,22vw,128px);opacity:0;cursor:ew-resize}
.br .br-chart:focus-within svg{outline:1px solid var(--blue);outline-offset:4px}
.br .br-labels{font-size:12px;margin-top:6px}
.br .br-chart output:not(:empty){display:block;font-size:13px;color:#b9dcff;text-align:center;margin-top:8px}
.br .br-bar{display:flex;height:10px;border-radius:3px;overflow:hidden;gap:2px;margin:6px 2px 8px}
.br .br-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px;vertical-align:1px}
.br .br-scroll{max-height:60dvh;scrollbar-width:thin;scrollbar-color:#3c5270 transparent}
.br .br-table{border-collapse:separate;border-spacing:0;font-size:14px;width:max-content;min-width:100%;color:#f5f8ff}
.br .br-table th,.br .br-table td{padding:10px 12px}
.br .br-table th:first-child{position:sticky;left:0;z-index:1;background:var(--panel);padding-left:2px;max-width:min(140px,34vw);white-space:normal;overflow-wrap:anywhere}
.br .br-table tbody th{color:#edf4ff;font-weight:600}
.br .br-table thead th{position:sticky;top:0;z-index:2;background:var(--panel);font-size:13px}
.br .br-table thead th:first-child{z-index:3}
.br .br-table tfoot th,.br .br-table tfoot td{font-weight:650;color:#cee5ff;border-bottom:0}
.br .br-table tbody td:first-of-type{font-weight:550}
.br .br-categories .br-scroll{container-type:inline-size}
@media(max-width:530px){
 .br .br-categories .br-table thead th:first-child{min-width:24cqi}
 .br .br-categories .br-table thead th:nth-child(2){min-width:31cqi}
 .br .br-categories .br-table thead th:nth-child(3){min-width:45cqi}
}
.br .br-comments{margin-top:14px;padding:12px 0 2px;border-top:1px solid var(--edge);font-size:14px}
.br .br-comments p{white-space:pre-wrap}
.br .br-inspect{padding:10px 12px;margin:12px 0;min-height:46px;max-height:24dvh;overflow:auto;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere;background:#0d1827;border:1px solid var(--edge);border-radius:10px}
.br .br-inspect b,.br .br-inspect code{color:var(--blue)}
.br .br-sheet{max-height:51dvh;overflow:auto;border-radius:9px;border:1px solid var(--edge)}
.br .br-sheet table{width:max-content;border-collapse:separate;border-spacing:0}
.br .br-sheet th,.br .br-sheet td{text-align:center;padding:0;border-right:1px solid var(--edge);min-width:66px;height:34px}
.br .br-sheet td{background:#0e1929}
.br .br-sheet th{position:sticky;left:0;background:#1d324c;color:#c2d8f3;z-index:1}
.br .br-sheet thead th{top:0;left:auto;z-index:2}
.br .br-sheet th:first-child{min-width:32px}
.br .br-sheet thead th:first-child{left:0;z-index:3}
.br .br-sheet button{font-size:13px;font-weight:500;display:block;width:100%;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;background:#182940;color:#f0f6ff;min-height:35px;border:0;border-radius:0;padding:7px 9px}
.br .br-sheet button[aria-pressed="true"]{box-shadow:inset 0 0 0 2px #86c5ff;background:#29466a}
.br .br-sheet i{font-size:11px;color:#8fcaff;float:left;margin-right:6px}
.br .br-sheet .br-comment{color:#ffc979}
@media(max-width:420px){.br .br-table th,.br .br-table td{padding:9px 9px}.br .br-card{padding:12px}.br .br-menu button{font-size:13px;padding:9px 7px}}
</style>`;

export function analysis(data,tab='report',sheets){
 const tabs=[['report','收盤日報'],['history','半年損益'],['reserves','其他資產'],['source','原表']];
 const content=tab==='history'?history(data):tab==='reserves'?reserves(data,sheets):tab==='source'?source(sheets):report(data);
 return styles+`<div class="br"><div class="tabs br-menu">
  ${tabs.map(([key,name])=>`<button type="button" data-tab="${key}" class="${key===tab?'active':''}" aria-pressed="${key===tab}">${name}</button>`).join('')}
 </div>${content}</div>`;
}

export function bindAnalysis(root){
 const graph=root.querySelector('.br-chart');
 if(graph){
  const points=JSON.parse(graph.dataset.points),input=graph.querySelector('input'),circle=graph.querySelector('circle');
  input.oninput=()=>{
   const [x,y,day,value,booked]=points[Number(input.value)];
   circle.setAttribute('cx',x);
   circle.setAttribute('cy',y);
   const caption=day.replaceAll('-','/')+'　'+signed(value)+' 元 · '+(booked?'帳本':'原表');
   input.setAttribute('aria-valuetext',caption);
   graph.querySelector('output').textContent=caption;
  };
 }
 const panel=root.querySelector('.br-source');
 if(!panel)return;
 const sheets=JSON.parse(panel.dataset.sheets),container=panel.querySelector('.br-archive');
 let active=0;
 panel.onclick=event=>{
  const b=event.target.closest('button');
  if(!b)return;
  if(b.hasAttribute('data-sheet-index')){
   active=Number(b.dataset.sheetIndex);
   for(const t of panel.querySelectorAll('[data-sheet-index]')){
    t.classList.toggle('active',t===b);
    t.setAttribute('aria-pressed',String(t===b));
   }
   container.innerHTML=worksheet(sheets[active]);
  }else if(b.hasAttribute('data-cell-index')){
   const cell=sheets[active].cells[Number(b.dataset.cellIndex)];
   container.querySelector('button[aria-pressed="true"]')?.setAttribute('aria-pressed','false');
   b.setAttribute('aria-pressed','true');
   const detail=container.querySelector('.br-inspect');
   detail.innerHTML=cellInfo(cell,sheets[active].name);
   detail.scrollTop=0;
  }
 };
}
