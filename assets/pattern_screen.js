/* Independent screen; chart overlays are supplied by the same detector as selection. */
(()=>{'use strict';
const root=document.getElementById('patternScreenRoot');if(!root)return;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(x,d=2)=>Number.isFinite(x)?x.toLocaleString('zh-TW',{maximumFractionDigits:d}):'—';
const names={breakout:'已帶量突破',near:'接近突破價',unconfirmed:'突破但量不足',forming:'還在形成'};
// 示意圖：折線是股價，圓點是突破價，虛線是要突破的價位。
const kinds=[
 ['vcp','VCP','波動一次比一次小','4,46 22,8 34,40 48,14 58,30 70,16 78,23 88,16 100,4','88,16','70,16 100,16','2–6次回檔，後一次比前一次小；第一次10–35%，最後一次10%以內','239–248'],
 ['cup','杯狀帶柄','跌深、圓弧回升、小回檔','4,46 18,10 28,32 42,42 56,40 68,24 78,11 86,19 92,11 100,3','92,11','76,11 100,11','先前漲過25%以上；杯深12–40%、3–45週；柄在杯的上方，回檔12%以內','282–288'],
 ['cheat','3C（提早買點）','還沒回到杯口，半路先停頓','4,46 18,6 30,32 42,44 54,34 64,24 72,29 80,25 86,24 100,8','86,24','62,24 100,24','程式寬篩收復三分之一至未滿八成，停頓區間 10% 內。上方仍有舊高壓力。','286–290'],
 ['flat','平坦底部','漲完後橫著走','4,46 24,14 32,22 42,14 52,23 62,15 72,22 82,14 88,14 100,3','88,14','24,14 100,14','橫向整理4–7週，高低差15%以內','241、271'],
 ['power','強勢表現','短時間翻倍，再小幅整理','4,46 16,45 26,42 48,8 58,17 66,11 74,18 82,12 90,9 100,2','90,8','48,8 100,8','8週內漲100%以上，再整理12–30個交易日，回檔25%以內','297–298'],
 ['ipo','初選底部','新上市股的第一個底部','4,34 18,10 30,30 44,36 58,28 70,20 80,14 88,10 100,3','88,10','18,10 100,10','上市60個交易日以上、還不滿約一年；第一次整理至少3週，深度25–35%以內','302–304']];
const kindName=Object.fromEntries(kinds.map(k=>[k[0],k[1]]));
const sketch=k=>{const [cx,cy]=k[4].split(',');return `<svg viewBox="0 0 104 52" aria-hidden="true"><polyline points="${k[5]}" fill="none" stroke="#a8741a" stroke-dasharray="3 3"/><polyline points="${k[3]}" fill="none" stroke="#3f74b5" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="3.6" fill="#a8741a"/></svg>`;};
const $=s=>root.querySelector(s);
const watch=window.PatternWatch;
const groups={near:'等待突破',retest:'突破後觀察',forming:'整理中',extended:'已漲離突破價'};
const icons={
 back:'M15 5l-7 7 7 7',arrow:'M9 5l7 7-7 7',down:'M5 9l7 7 7-7',
 refresh:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
 search:'M18 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M16 16l5 5',
 settings:'M4 7h7m4 0h5M4 17h3m4 0h9M15 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0'
};
const icon=key=>`<svg class="ps-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[key]}"/></svg>`;
const distinct=items=>new Set(items.map(s=>s.ticker)).size;
const pct=n=>Number.isFinite(n)?(n>0?'+':'')+fmt(n,2)+'%':'—';
const day=t=>t?.slice(5).replace('-','/')||'—';
const siblings=s=>model.items.filter(i=>i.ticker===s.ticker);
const shortName=s=>({cheat:'3C',cup:'杯狀帶柄'})[s.pattern]||kindName[s.pattern]||s.label;
const gap=s=>pct((s.price/s.pivot-1)*100);
let model=null,selected=null,chartDoc=null,range=0,activeBar=-1,request=0,loaded=false,bucket='all';
let focusMark=null,focusLevel=null,analysis=null,fromRow=false,listScroll=0,backCard=null;
root.innerHTML=`<div id="psList">
 <div class="ps-top">
   <h1>型態選股</h1>
   <span id="psStatus" role="status">讀取中…</span>
   <button type="button" id="psReload" aria-label="重新載入最新掃描" title="重新載入">${icon('refresh')}</button>
 </div>
 <div class="ps-buckets" role="group" aria-label="選擇名單">
   <button type="button" id="psAllTab" data-ps-bucket="all" aria-pressed="true">優先觀察</button>
   <button type="button" id="psQualifiedTab" data-ps-bucket="qualified" aria-pressed="false">符合條件</button>
   <button type="button" id="psObservationTab" data-ps-bucket="observation" aria-pressed="false">觀察中</button>
 </div>
 <div class="ps-searchbar">
   <label class="ps-search">${icon('search')}<input id="psSearch" type="search" placeholder="搜尋股名或代號" aria-label="跨名單搜尋股名或代號"></label>
   <button type="button" class="ps-tool" id="psFilter" aria-expanded="false" aria-controls="psFilters">${icon('settings')}<span>篩選</span></button>
 </div>
 <div id="psFilters" class="ps-filters" hidden>
   <select id="psPattern" aria-label="型態"><option value="">全部型態</option>${kinds.map(k=>`<option value="${k[0]}">${k[1]}</option>`).join('')}</select>
   <select id="psMarket" aria-label="市場"><option value="">上市＋上櫃</option><option value="twse">上市</option><option value="tpex">上櫃</option></select>
   <select id="psState" aria-label="狀態"><option value="">全部狀態</option>${Object.entries(names).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select>
   <button type="button" id="psReset" class="ps-link">清除篩選</button>
 </div>
 <div id="psBucketNote" role="status"></div>
 <div id="psResults"></div>
 <div class="ps-info">
   <details class="ps-fold"><summary>掃描範圍與排序</summary>
    <div class="ps-body"><p id="psCoverage"></p><p id="psMissing"></p>
     <p>兩份原始名單各取最多 10 家。優先觀察依序列出等待突破、突破後觀察、整理中、已漲離突破價。同公司只排一次，可在詳情切換型態。</p>
     <p>整理中的股票先看是否仍在創低及有無量縮。已突破者先看是否符合全部條件。條件相近時優先列出靠近突破價、相對強度較高的股票。</p>
     <p id="psBasis"></p>
    </div>
   </details>
   <details class="ps-fold"><summary>怎麼看這份名單？</summary>
    <div class="ps-body"><p>「符合條件」代表趨勢、型態、量縮和帶量突破均已通過。漲離突破價超過 5% 仍保留紀錄。「觀察中」尚缺部分條件。</p>
     <p>距離為負代表收盤低於突破價，正數代表已高於突破價。短線支撐是近期反覆止跌的價位，和整個型態的失效低點不同。</p>
     <p>依《超級績效》的趨勢樣板與六種型態篩選。短歷史股另檢查 50 日線與距高點。台股相對強度以一年報酬百分位代替 IBD 評等，門檻 70。</p>
     <p>近 20 日平均成交金額至少 1,000 萬元。整理均量低於 50 日均量且至少一天不超過一半，收盤突破當天成交量須達前 50 日均量 1.5 倍。</p>
     <p>部分數值是程式設定，例如後一次回檔不超過前次的 80%。觀察順序未經回測驗證，僅供研究。</p>
    </div>
   </details>
   <details class="ps-fold"><summary>六種型態圖解</summary>
    <div class="ps-kinds">${kinds.map(k=>`<div class="ps-kind">${sketch(k)}<div><b>${k[1]}</b><p>${k[6]}（p.${k[7]}）</p></div></div>`).join('')}</div>
    <p class="ps-body">圓點標示突破位置，虛線代表要突破的價位。</p>
   </details>
 </div>
</div>
<section id="psDetail" class="ps-detail" hidden aria-label="個股型態"></section>`;

async function json(path){
 const response=await fetch(path,{cache:'no-store'});
 if(!response.ok)throw Error('HTTP '+response.status);
 return response.json();
}
async function load(){
 if($('#psReload').disabled)return;
 $('#psReload').disabled=true;
 try{
  const m=await json('./data/pattern_screen.json');
  if(m.schema!==1||!Array.isArray(m.items)||!m.coverage)throw Error('資料格式不符');
  model=m;loaded=true;
  const c=m.coverage;
  $('#psStatus').textContent=m.as_of.replaceAll('-','/')+' 收盤';
  $('#psCoverage').textContent=`${m.generated_at?.slice(0,16).replace('T',' ')||'—'} 更新。檢查 ${fmt(c.eligible,0)} 家，一般股 ${fmt(c.trend_pass,0)} 家通過趨勢檢查，兩種路徑合計 ${fmt(c.matched_stocks,0)} 家出現型態。`;
  const gaps=Object.entries(c.excluded||{}).map(([k,v])=>({missing_history:'無歷史資料',stale_history:'缺當日有效日 K',short_history:'歷史資料太短',price_discontinuity:'價格跳動異常',invalid_history:'資料異常'}[k]||k)+' '+v+' 家').join('、');
  $('#psMissing').textContent=gaps?`全體 ${fmt(c.registered,0)} 家中，未檢查的原因包括${gaps}。`:'';
  $('#psBasis').textContent=m.price_note||'';
  hideDetail();renderList();
 }catch(e){
  $('#psStatus').textContent=model?'更新失敗，仍顯示 '+model.as_of:'讀取失敗，請重試';
 }finally{$('#psReload').disabled=false;}
}

function statusText(s){
 if(watch.group(s)==='extended')return '已漲離';
 if(watch.freshLow(s))return '低點待確認';
 if(s.breakout_date&&!watch.dry(s))return '突破前未量縮';
 if(s.breakout_date)return s.breakout_volume_confirmed?'帶量突破':'突破量不足';
 return watch.dry(s)?'已量縮':'等待量縮';
}
function stockCard(s,index){
 const forms=[s,...siblings(s).filter(v=>v.id!==s.id)].map(shortName).join('、');
 const status=statusText(s);
 return `<button type="button" class="ps-card" data-ps-id="${esc(s.id)}" aria-label="${esc(s.name+' '+s.ticker+'，'+status+'，收盤 '+s.price+'，突破價 '+s.pivot+'，距離 '+gap(s)+'，查看詳情')}">
  ${index?'<span class="ps-rank">'+index+'</span>':''}
  <span class="ps-company"><strong>${esc(s.name)}</strong> <small>${esc(s.ticker)}</small><span class="ps-secondary">${esc(forms)}<span class="ps-desktop"> · ${s.market==='twse'?'上市':'上櫃'}</span></span></span>
  <span class="ps-compare"><strong>${fmt(s.price)}</strong><span class="ps-secondary">突破價 ${fmt(s.pivot)}</span></span>
  <span class="ps-diff"><strong>${gap(s)}</strong><span class="ps-secondary">${esc(status)}</span></span>
  <span class="ps-next ps-desktop">${esc(nextStep(s))}</span>
  ${icon('arrow')}
 </button>`;
}
function lane(title,rows,ranked){
 if(!rows.length)return '';
 return `<section class="ps-lane">
   <div class="ps-columns">
    <h2>${esc(title)} <small>${rows.length}</small></h2>
    <span>收盤</span><span>距突破價</span><span class="ps-desktop">下一步</span>
   </div>
   <div class="ps-stocks">${rows.map(s=>stockCard(s,ranked?ranked.indexOf(s)+1:0)).join('')}</div>
 </section>`;
}
function renderList(){
 if(!model)return;
 const q=$('#psSearch').value.trim().toLowerCase(),kind=$('#psPattern').value;
 const market=$('#psMarket').value,state=$('#psState').value;
 const eligible=model.items.filter(s=>s.status!=='failed'&&(!q||(s.ticker+s.name).toLowerCase().includes(q))&&
   (!kind||s.pattern===kind)&&(!market||s.market===market)&&(!state||s.status===state));
 const filters=[market,kind,state].filter(Boolean).length;
 $('#psFilter span').textContent=filters?'篩選 '+filters:'篩選';
 $('#psFilter').classList.toggle('ps-filtered',!!filters);
 const ranked=watch.rank(eligible);
 for(const [name,label,count] of [['all','優先觀察',ranked.length],['qualified','符合條件',distinct(eligible.filter(s=>s.qualified))],['observation','觀察中',distinct(eligible.filter(s=>!s.qualified))]]){
  const tab=$('[data-ps-bucket="'+name+'"]');
  tab.innerHTML=label+' <span>'+count+'</span>';
  tab.setAttribute('aria-pressed',String(name===bucket));
 }
 const qualified=eligible.filter(s=>s.qualified);
 const fresh=distinct(qualified.filter(s=>watch.group(s)==='retest'));
 const summary=fresh?'有 '+fresh+' 檔符合條件，且未超過 5% 追價警戒線。':
   qualified.length?'符合條件的 '+distinct(qualified)+' 檔已超過 5% 追價警戒線。':'目前還沒有股票通過全部條件。';
 $('#psBucketNote').textContent=bucket==='all'
   ?summary
   :bucket==='qualified'?'四項條件都通過，仍需留意是否已漲離。':'趨勢和型態通過，仍在等量縮或突破。';
 const host=$('#psResults');
 if(bucket==='all'){
   host.innerHTML=watch.groups.map(([id])=>lane(groups[id],ranked.filter(s=>watch.group(s)===id),ranked)).join('');
 }else{
   const rows=eligible.filter(s=>(s.bucket||'qualified')===bucket);
   const unique=[...new Map([...rows].reverse().map(s=>[s.ticker,s])).values()].reverse();
   host.innerHTML=lane(bucket==='qualified'?'符合條件':'觀察中',unique);
 }
 if(!host.innerHTML){
   $('#psBucketNote').textContent='';
   host.innerHTML='<div class="ps-empty">'+(q||filters?'找不到符合篩選的股票。<button type="button" class="ps-link" data-clear>清除全部</button>':'本次掃描沒有符合這一組的股票。')+'</div>';
 }
}
function hideDetail(){
 ++request;
 $('#psDetail').hidden=true;
 $('#psList').hidden=false;
 selected=null;chartDoc=null;analysis=null;
}
function showTop(){
 const header=document.querySelector('body > header');
 const sticky=header&&['sticky','fixed'].includes(getComputedStyle(header).position);
 const top=window.scrollY+root.getBoundingClientRect().top-(sticky?header.getBoundingClientRect().height:0)-8;
 window.scrollTo({top:Math.max(0,top),behavior:'instant'});
}
function restoreList(){
 hideDetail();
 window.scrollTo({top:listScroll,behavior:'instant'});
 if(backCard?.isConnected)backCard.focus({preventScroll:true});
}
const backButton=()=>`<button type="button" class="ps-link ps-back" id="psClose" aria-label="返回選股名單">${icon('back')}名單</button>`;
async function select(id){
 const s=model?.items.find(s=>s.id===id);
 if(!s)return;
 if(!selected){
   listScroll=window.scrollY;
   backCard=[...root.querySelectorAll('.ps-card')].find(el=>el.dataset.psId===id);
 }
 selected=s;analysis=null;chartDoc=null;range=0;
 const ticket=++request,d=$('#psDetail');
 $('#psList').hidden=true;
 d.hidden=false;
 d.innerHTML=backButton()+'<p role="status">載入 '+esc(s.name)+' 的 K 線…</p>';
 showTop();
 try{
   if(!/^data\/pattern_charts\/\d{4}\.json$/.test(s.chart_path))throw Error('圖表路徑無效');
   const doc=await json('./'+s.chart_path);
   if(ticket!==request)return;
   if(doc.ticker!==s.ticker||doc.as_of!==s.as_of||!Array.isArray(doc.bars)||doc.bars.at(-1)?.time!==s.as_of||
     doc.bars.at(-1)?.close!==s.price||doc.bars[s.end]?.time!==s.end_date)throw Error('圖表和名單不同步，請回名單重新載入');
   chartDoc=doc;activeBar=doc.bars.length-1;renderDetail();showTop();
   $('#psClose').focus({preventScroll:true});
 }catch(e){
   if(ticket===request)d.innerHTML=backButton()+`<p role="alert">K 線暫時無法顯示。${esc(e.message)}</p><button type="button" class="ps-tool" data-ps-id="${esc(s.id)}">重試</button>`;
 }
}

const levelStyle={
 pivot:['突破','#af3449'],resistance:['壓力','#9c580e'],support:['支撐','#2165a7'],
 retest:['回測','#126d58'],stop:['失效','#724198'],extended:['警戒','#586778']
};
const levelValue=a=>fmt(a.price,4)+(a.high?'–'+fmt(a.high,4):'');
function nextStep(s,a){
 const zone=a?.levels.find(v=>v.id==='retest');
 const support=a?.levels.find(v=>v.id==='support');
 if(watch.group(s)==='extended')return '超過 5% 警戒線，等下一次整理。';
 if(s.breakout_date){
   const caveat=!watch.dry(s)&&!s.breakout_volume_confirmed?'突破量也不足。':'';
   return caveat+'回測時看 '+(zone?levelValue(zone):fmt(s.pivot))+' 元能否守穩。';
 }
 if(watch.freshLow(s))return '先看 '+fmt(s.stop)+' 元能否守穩'+(watch.dry(s)?'。':'，並等待量縮。');
 if(!watch.dry(s))return '量縮後再看能否突破 '+fmt(s.pivot)+' 元。';
 if(watch.group(s)==='near'){
   if(a?.triggerPrice&&a.thresholdShares)
     return '等收盤達 '+fmt(a.triggerPrice)+' 元，量約 '+fmt(Math.ceil(a.thresholdShares/1000),0)+' 張以上。';
   return '等收盤高於 '+fmt(s.pivot)+' 元，量達 50 日均量的 1.5 倍。';
 }
 return (support?'觀察 '+levelValue(support)+' 元支撐，':'')+'等股價接近 '+fmt(s.pivot)+' 元。';
}
function levelPanel(a){
 const levels=a.levels.slice().sort((a,b)=>b.price-a.price);
 return `<section class="ps-level-panel">
  <div class="ps-caption"><h3>關鍵價位</h3><small>點價位看依據</small></div>
  ${levels.map(r=>`<div class="ps-evidence" style="--level:${levelStyle[r.id][1]}">
    <button type="button" class="ps-level" data-ps-level="${r.id}" aria-expanded="false" aria-controls="psReason-${r.id}">
     <i></i><span>${esc(r.label)}${r.id==='stop'&&a.provisional?'（暫定）':''}</span>
     <strong>${levelValue(r)}</strong>${icon('down')}
    </button>
    <div class="ps-reason" id="psReason-${r.id}" hidden>${esc(r.reason.replaceAll('樞紐','突破價'))}
     <button type="button" class="ps-link" data-show-chart="${r.id}">在圖上查看 ↑</button>
    </div>
   </div>`).join('')}
 </section>`;
}
function fold(title,meta,body){
 return `<details class="ps-fold"><summary>${title}<small>${meta}</small></summary><div class="ps-body">${body}</div></details>`;
}
function dataList(rows){
 return `<dl class="ps-data">${rows.map(([key,value])=>`<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
}
function explanation(s,a){
 const volume=a.thresholdShares==null?'資料不足':fmt(a.thresholdShares,0)+' 股';
 const rows=[
  ['型態區間',s.start_date+' 至 '+s.end_date],['型態結束日收盤',fmt(a.formationClose)+' 元'],
  ['突破價',fmt(s.pivot)+' 元'],['突破所需最低收盤價',fmt(a.triggerPrice)+' 元'],
  ['整理期均量比',fmt(s.dry_ratio,3)+' 倍 · '+(watch.dry(s)?'量縮通過':'未通過')]
 ];
 if(s.breakout_date){
  rows.push(['首次突破',s.breakout_date+' 收 '+fmt(a.breakoutClose)+' 元'],
   ['突破當日量比',a.breakoutRatio==null?'資料不足':fmt(a.breakoutRatio,3)+' 倍 · '+(s.breakout_volume_confirmed?'帶量':'量不足')]);
 }
 rows.push(['下一交易日放量門檻',volume],['距結構低點',a.riskPct==null?'—':fmt(a.riskPct)+'%']);
 const steps=s.steps.map(t=>{
   const book=s.pattern==='cheat'&&t.book?.startsWith('先收復跌幅')?'常見先收復約一半或三分之二，再停頓':t.book;
   const text=t.mark==='突'&&a.breakoutRatio!=null?'當日量為前 50 日均量的 '+fmt(a.breakoutRatio,3)+' 倍':
     t.mark==='買'?'最新收盤距突破價 '+gap(s):t.body;
   return `<li><b>${t.passed?'✓':'○'} ${esc(t.title)}</b><p>${esc(text)}</p>
     <small>${esc(book)}（p.${esc(t.page)}）</small></li>`;
 }).join('');
 const trend=s.trend.map(c=>`<li>${c.passed?'✓':'○'} ${esc(c.label)}<small>數值 ${fmt(c.value)} · 參考 ${fmt(c.reference)}</small></li>`).join('');
 return `<div class="ps-info">
  ${fold('量價與風險','距結構低點 '+(a.riskPct==null?'—':fmt(a.riskPct)+'%'),
    dataList(rows)+'<p>放量門檻是前 50 個交易日均量的 1.5 倍。距結構低點以最新收盤計算，個人停損需另行評估。</p>')}
  ${fold('選股依據',s.qualified?'符合條件':'觀察中','<ol class="ps-evidence-list">'+steps+'</ol>')}
  ${fold('趨勢條件',s.trend.filter(t=>t.passed).length+' / '+s.trend.length+' 通過','<ul class="ps-evidence-list">'+trend+'</ul>')}
  ${fold('價位怎麼算？','','<p>突破價和結構低點來自原型態。短線支撐和次要壓力取近 10 根 K 棒內分次接觸、差距不超過 0.4% 的價位。</p><p>突破後若 50 日均線在原突破價下方 2% 內，就觀察兩者之間。其餘先看突破價至上方 1%。高出突破價 5% 是追價警戒線，僅供比較。</p><p>短線價位是根據日 K 推算的觀察區。採未還原價格，除權息或減資可能影響判讀。</p>')}
 </div>`;
}

function renderDetail(){
 focusMark=null;focusLevel=null;fromRow=false;
 const s=selected,d=$('#psDetail'),bars=chartDoc.bars;
 analysis=window.PatternLevels.analyze(s,bars);
 const choices=siblings(s),group=watch.group(s);
 d.innerHTML=`<div class="ps-detail-head">
  ${backButton()}<h2>${esc(s.name)} <small>${esc(s.ticker)}</small></h2>
  <span class="ps-related" data-stock-nav-code="${esc(s.ticker)}" data-stock-nav-name="${esc(s.name)}"></span>
 </div>
 <div class="ps-snapshot">
  <div class="ps-last"><strong>${fmt(s.price)}</strong><span>${day(s.as_of)} 收盤</span></div>
  <span class="ps-distance">距突破價 ${fmt(s.pivot)} 元 <b>${gap(s)}</b></span>
 </div>
 <div class="ps-action" data-group="${group}">
  <strong>${statusText(s)}</strong>
  <span>${esc(nextStep(s,analysis))}</span>
 </div>
 <div class="ps-graphic">
  <div class="ps-plot">
   <div class="ps-toolbar">
    ${choices.length>1?`<div class="ps-switch" role="group" aria-label="切換型態">${choices.map(i=>`<button type="button" data-ps-kind="${esc(i.id)}" aria-pressed="${i.id===s.id}">${esc(shortName(i))}</button>`).join('')}</div>`:`<b>${esc(shortName(s))}</b>`}
    <select id="psRange" aria-label="圖表範圍"><option value="0">整個型態</option><option value="80">近 80 日</option><option value="160">近 160 日</option><option value="260">近 260 日</option></select>
    <button type="button" class="ps-tool" id="psSettings" aria-expanded="false" aria-controls="psOptions">${icon('settings')}圖表設定</button>
   </div>
   <div class="ps-options" id="psOptions" hidden>
    <label><input type="checkbox" id="psLevels" checked>關鍵價</label>
    <label><input type="checkbox" id="psOverlay" checked>型態註解</label>
    <div>均線 ${[50,150,200].map(n=>`<label><input type="checkbox" id="psMA${n}" ${n===50?'checked':''}>${n} 日</label>`).join('')}</div>
    <small>虛線為放量門檻。點 K 棒看當天的開高低收。</small>
   </div>
   <div class="ps-chart-scroll" tabindex="0" aria-label="K 線，左右方向鍵逐日查看"><svg id="psChart" class="ps-chart" role="img"></svg></div>
   <div id="psReadout" aria-live="polite"></div>
   <div id="psLevelNote" class="ps-level-note" aria-live="polite" hidden></div>
   <div id="psMarks" class="ps-marks" role="group" aria-label="圖上編號"></div>
   <p id="psMarkNote" class="ps-mark-note" aria-live="polite"></p>
  </div>
  ${levelPanel(analysis)}
 </div>
 ${explanation(s,analysis)}`;
 $('#psRange').value=String(range);
 lastRange='';drawChart();
}
function toggleLevel(id,sourceRow){
 const a=analysis?.levels.find(v=>v.id===id);
 if(!a)return;
 focusLevel=focusLevel===id?null:id;focusMark=null;fromRow=sourceRow;
 $('#psLevels').checked=true;
 const indices=a.indices.filter(i=>i>=0&&i<chartDoc.bars.length);
 if(focusLevel&&indices.length){
   if(range&&Math.min(...indices)<chartDoc.bars.length-range){range=0;$('#psRange').value='0';}
   activeBar=indices.at(-1);
 }else activeBar=chartDoc.bars.length-1;
 drawChart();
 const box=$('.ps-chart-scroll');
 if(focusLevel&&range){
   const bar=box.querySelector('[data-bar="'+activeBar+'"]');
   if(bar)box.scrollLeft=Number(bar.getAttribute('x'))-box.clientWidth/2;
 }
}
// Keep right-edge price tags readable even if the retest band touches the pivot.
function keyLines(levels,x,y,L,R,T,B,W,offset,all){
 const ordered=levels.map(a=>({...a,cy:y(a.price)})).sort((a,b)=>a.cy-b.cy);
 for(let i=0;i<ordered.length;i++)ordered[i].ty=Math.max(ordered[i].cy,i?ordered[i-1].ty+24:T+3);
 for(let i=ordered.length-1;i>=0;i--)ordered[i].ty=Math.min(ordered[i].ty,i+1<ordered.length?ordered[i+1].ty-24:B);
 let lines='',targets='',tags='';
 for(const a of ordered){
   const [short,color]=levelStyle[a.id], active=focusLevel===a.id;
   const alpha=focusLevel===null||active?1:.21;
   const dash=({pivot:'',extended:'2 4',retest:'6 2',stop:'5 4'})[a.id]||'3 3';
   const label=a.label==='缺口觀察'?'缺口':a.label==='突破後高點'?'高點':short;
   const lineY=a.cy, top=a.high?y(a.high):lineY;
   const price=fmt(a.price,4);
   const path=`M${L},${lineY}H${R}`+(a.high?`M${L},${top}H${R}`:'');
   lines+=`<g opacity="${alpha}">${a.high?`<rect x="${L}" width="${R-L}" y="${top}" height="${Math.max(2,lineY-top)}" fill="${color}" opacity=".17"/>`:''}<path d="${path}" stroke="${color}" stroke-width="${active?2.5:a.id==='pivot'?1.65:1.2}" stroke-dasharray="${dash}" fill="none"/></g>`;
   targets+=`<path data-ps-level="${a.id}" d="${path}" fill="none" stroke="transparent" stroke-width="10" pointer-events="stroke"/>`;
   tags+=`<g data-ps-level="${a.id}" class="ps-key-tag" opacity="${focusLevel && !active ? .68 : 1}"><path d="M${R},${lineY}L${R+8},${a.ty}" stroke="${color}"/><rect x="${R+7}" y="${a.ty-11}" width="${W-R-8}" height="22" rx="5" fill="${color}"/><text x="${R+11}" y="${a.ty+4}" style="fill:#fff">${label}</text><text x="${W-5}" y="${a.ty+4}" text-anchor="end" style="fill:#fff">${price}</text></g>`;
   if(active){
     for(const i of a.indices.filter(k=>k>=offset&&k<all.length)){
       const b=all[i];
       const value=a.id==='extended'?selected.pivot:a.id==='retest'?(i<=selected.end?b.high:b.close):
         a.id==='support'&&a.label==='缺口觀察'&&i===a.indices[0]?b.high:
         ['support','stop'].includes(a.id)?b.low:b.high;
       tags+=`<g pointer-events="none"><line x1="${x(i)}" y1="${T}" x2="${x(i)}" y2="${B}" stroke="${color}" stroke-dasharray="3 3" opacity=".6"/><circle cx="${x(i)}" cy="${y(value)}" r="5" fill="var(--ps-card)" stroke="${color}" stroke-width="2.4"/></g>`;
     }
   }
 }
 return {lines,targets,tags};
}
function drawChart(){
 if(!chartDoc||!selected||!analysis)return;
 const s=selected,all=chartDoc.bars,box=$('#psDetail .ps-chart-scroll');
 const offset=range?Math.max(0,all.length-range):Math.max(0,Math.min(s.start-Math.max(12,Math.round((all.length-s.start)*.25)),all.length-50));
 const levels=$('#psLevels').checked?analysis.levels:[];
 const bars=all.slice(offset),N=bars.length,room=Math.max(220,box.clientWidth),L=7,PAD=levels.length?96:55,
  W=range?Math.max(room,N*7+L+PAD):room,narrow=room<530,H=narrow?302:364,R=W-PAD,T=8,B=H-84,VT=H-70,V=H-24,step=(R-L)/(N||1);
 const x=i=>L+(i-offset+.5)*step,ma=(i,n)=>i+1<n?null:all.slice(i-n+1,i+1).reduce((a,b)=>a+b.close,0)/n,overlays=$('#psOverlay').checked;
 const included=bars.flatMap(b=>[b.high,b.low]),ns=[50,150,200].filter(n=>$('#psMA'+n).checked);
 const averages=ns.map(n=>({n,values:bars.map((_,k)=>ma(offset+k,n))}));
 for(const {values} of averages)included.push(...values.filter(Number.isFinite));
 for(const a of levels)included.push(a.price,a.high||a.price);
 const low=Math.min(...included),high=Math.max(...included),pad=(high-low||high*.05)*.085,y=v=>T+(high+pad-v)/(high-low+2*pad)*(B-T);
 const gates=bars.map((_,k)=>offset+k<50?null:all.slice(offset+k-50,offset+k).reduce((t,b)=>t+b.volume,0)*.03);
 const vmax=Math.max(...bars.map(b=>b.volume),...gates.filter(Number.isFinite),1),vy=v=>V-v/vmax*(V-VT);
 const blue='#3f74b5',gold='#a8741a',dried=watch.dry(s),green=dried?'#2b8067':gold;
 const keys=keyLines(levels,x,y,L,R,T,B,W,offset,all);
 let svg=`<title>${esc(s.name+' '+s.label+' K線與型態註解')}</title><desc>${esc(levels.map(a=>a.label+' '+levelValue(a)).join('、'))}</desc><defs><clipPath id="psPlot"><rect x="${L}" y="0" width="${R-L}" height="${H}"/></clipPath></defs>`;
 for(let j=0;j<5;j++){
   const p=low+(high-low)*j/4;
   svg+=`<path d="M${L},${y(p)}H${R}" stroke="currentColor" opacity=".09"/>`;
   if(!levels.length)svg+=`<text x="${R+5}" y="${y(p)+4}" opacity=".7">${fmt(p)}</text>`;
 }
 const inside=m=>m.b>=offset;
 const shade=k=>focusLevel ? 0.14:focusMark===null||focusMark===k?1:.15;
 if(overlays){
  svg+='<g clip-path="url(#psPlot)">';
  for(const m of s.marks.filter(inside))if(m.type==='box')svg+=`<rect opacity="${shade(m.n)}" x="${x(m.a)-step/2}" y="${y(m.high)}" width="${(m.b-m.a+1)*step}" height="${Math.max(2,y(m.low)-y(m.high))}" fill="${blue}" fill-opacity=".075" stroke="${blue}" stroke-opacity=".6" stroke-dasharray="4 3"/>`;
  svg+=`<rect opacity="${shade('量')}" x="${x(s.dry_start)-step/2}" y="${VT-4}" width="${(s.end-s.dry_start+1)*step}" height="${V-VT+4}" fill="${green}" fill-opacity=".18"/></g>`;
 }
 svg+=keys.lines;
 for(let k=0;k<N;k++){
   const b=bars[k],xx=x(offset+k),color=b.close>=b.open?'#c44459':'#22876d',w=Math.max(1,step*.62);
   svg+=`<path d="M${xx},${y(b.high)}V${y(b.low)}" stroke="${color}"/><rect x="${xx-w/2}" y="${y(Math.max(b.open,b.close))}" width="${w}" height="${Math.max(1,Math.abs(y(b.open)-y(b.close)))}" fill="${color}"/><rect x="${xx-w/2}" y="${vy(b.volume)}" width="${w}" height="${V-vy(b.volume)}" fill="${color}" opacity=".7"/>`;
 }
 const points=(series,scale)=>series.map((v,k)=>Number.isFinite(v)?x(offset+k)+','+scale(v):'').filter(Boolean).join(' ');
 svg+=`<polyline points="${points(gates,vy)}" fill="none" stroke="currentColor" stroke-dasharray="4 3" opacity=".75" stroke-width="1.3"/>`;
 for(const {n,values} of averages){
   const color={50:'#d1a03d',150:'#a675ac',200:'#579aab'}[n];
   svg+=`<polyline points="${points(values,y)}" fill="none" stroke="${color}" stroke-width="1.4"/>`;
 }
 const sticks=bars.map((b,k)=>[x(offset+k)-step/2,y(b.high),x(offset+k)+step/2,y(b.low)]),used=[],D=16;
 const hit=(p,q)=>Math.max(0,Math.min(p[2],q[2])-Math.max(p[0],q[0]))*Math.max(0,Math.min(p[3],q[3])-Math.max(p[1],q[1]));
 // 只放小圓點，找離目標最近、不碰K棒的空位。
 function dot(mark,cx,cy,color,up){let best=null;
  for(let dy=-60;dy<=60;dy+=4)for(let dx=-44;dx<=44;dx+=4){const q=[cx+dx-D/2,cy+dy-D/2,cx+dx+D/2,cy+dy+D/2];
   if(q[0]<L||q[2]>R||q[1]<1||q[3]>VT-5||used.some(u=>hit([q[0]-2,q[1]-2,q[2]+2,q[3]+2],u)))continue;
   const far=Math.hypot(dx,dy),cost=far+(far<D/2+4?40:0)+((up?dy>0:dy<0)?14:0)+sticks.reduce((t,k)=>t+hit([q[0]-1,q[1]-1,q[2]+1,q[3]+1],k),0)*2;
   if(!best||cost<best.cost)best={x:cx+dx,y:cy+dy,q,far,cost};}
  if(!best)return '';used.push(best.q);
  return `<g class="ps-dot" data-ps-mark="${mark}" opacity="${shade(mark)}">${best.far>20?`<path d="M${cx},${cy}L${best.x},${best.y}" stroke="${color}" stroke-dasharray="2 3"/>`:''}<circle cx="${best.x}" cy="${best.y}" r="${D/2}" fill="${color}"/><text x="${best.x}" y="${best.y+4}" text-anchor="middle" style="fill:#fff;font-size:11px!important">${mark}</text><circle cx="${best.x}" cy="${best.y}" r="18" fill="transparent"/></g>`;}
 let dots='';const chips=[];
 if(overlays){svg+='<g clip-path="url(#psPlot)">';
  for(const m of s.marks.filter(inside)){const o=`opacity="${shade(m.n)*.8}" stroke="${blue}" stroke-width="1.6" fill="none"`;
   chips.push([m.n,m.text.replace(/^收縮\d/,'收縮'),blue]);
   if(m.type==='leg'){svg+=`<path d="M${x(m.a)},${y(m.ap)}L${x(m.b)},${y(m.bp)}" ${o}/>`;dots+=dot(m.n,x(m.b),y(m.bp),blue,!!m.up);}
   else if(m.type==='arc'){const xa=x(m.a),xm=x(m.m),xb=x(m.b),ya=y(m.ap),ym=y(m.mp),yb=y(m.bp);svg+=`<path d="M${xa},${ya}C${xa+(xm-xa)*.25},${ym} ${xa+(xm-xa)*.6},${ym} ${xm},${ym}C${xm+(xb-xm)*.4},${ym} ${xm+(xb-xm)*.75},${ym} ${xb},${yb}" ${o}/>`;dots+=dot(m.n,xm,ym,blue,false);}
   else dots+=dot(m.n,x((Math.max(offset,m.a)+m.b)/2),y(m.low),blue,false);}
  svg+='</g>';
  const at=s.breakout_date?all.findIndex(b=>b.time===s.breakout_date):-1;
  if(s.dry_ratio!=null)chips.push(['量',`${dried?'量縮到':'未量縮'} ${Math.round(s.dry_ratio*100)}%`,green]);
  if(at>=0)chips.push(['突',`${s.breakout_volume_confirmed?'帶量突破':'突破量不足'} ${fmt(analysis.breakoutRatio,3)}倍`,gold]);
  if(at>=offset){svg+=`<circle opacity="${shade('突')}" cx="${x(at)}" cy="${vy(all[at].volume)}" r="3" fill="${gold}"/>`;dots+=dot('突',x(at),y(all[at].low),gold,false);}
 }
 $('#psMarks').innerHTML=chips.map(([k,t,c])=>`<button type="button" data-ps-mark="${k}" aria-pressed="${focusMark===k}"><i style="background:${c}">${k}</i>${esc(t)}</button>`).join('');
 const told=focusMark===null?[]:s.steps.filter(t=>t.mark===focusMark);
 $('#psMarkNote').textContent=told.length?told.map(t=>t.title+'：'+t.body).join('；'):overlays?'點編號查看型態依據。':'';
 const focus=levels.find(a=>a.id===focusLevel);
 const note=$('#psLevelNote');
 note.hidden=!focus||fromRow;
 note.textContent=focus?focus.label+' '+levelValue(focus)+' 元 · '+focus.reason.replaceAll('樞紐','突破價'):'';
 note.style.borderColor=focus?levelStyle[focus.id][1]:'';
 for(const row of root.querySelectorAll('button[data-ps-level]')){
  const id=row.dataset.psLevel,active=id===focusLevel;
  row.setAttribute('aria-expanded',String(active));
  $('#psReason-'+id).hidden=!active;
 }
 svg+=`<text x="${R+9}" y="${VT+11}" opacity=".75">成交量</text><text x="${R+9}" y="${VT+28}" opacity=".75">┄ 放量門檻</text>`;
 const ticks=narrow&&!range?3:Math.max(3,Math.floor(W/170));
 for(let k=0;k<ticks;k++){
   const i=offset+Math.round((N-1)*k/(ticks-1));
   svg+=`<text x="${x(i)}" y="${H-9}" text-anchor="${k===0?'start':k===ticks-1?'end':'middle'}" opacity=".8">${day(all[i].time)}</text>`;
 }
 for(let k=0;k<N;k++)svg+=`<rect data-bar="${offset+k}" x="${x(offset+k)-step/2}" y="${T}" width="${step}" height="${V-T}" fill="transparent"/>`;
 svg+=keys.targets+(focusLevel?'':dots)+keys.tags;
 const node=$('#psChart');
 node.setAttribute('viewBox',`0 0 ${W} ${H}`);node.setAttribute('width',W);node.setAttribute('height',H);node.innerHTML=svg;
 readout(activeBar);
 if(lastRange!==range+s.id){box.scrollLeft=W;lastRange=range+s.id;}
}
let lastRange='';
function readout(i){
 if(!chartDoc)return;
 activeBar=Math.min(chartDoc.bars.length-1,Math.max(0,i));
 const b=chartDoc.bars[activeBar];
 $('#psReadout').textContent=`${day(b.time)} 開${fmt(b.open)} 高${fmt(b.high)} 低${fmt(b.low)} 收${fmt(b.close)}　${fmt(b.volume/1000,0)} 張`;
}
function togglePanel(button,block){
 const control=$(button),target=$(block);
 target.hidden=!target.hidden;
 control.setAttribute('aria-expanded',String(!target.hidden));
}
root.addEventListener('click',e=>{
 const target=e.target;
 if(target.closest('#psFilter')){togglePanel('#psFilter','#psFilters');return;}
 if(target.closest('#psSettings')){togglePanel('#psSettings','#psOptions');return;}
 if(target.closest('#psReset,[data-clear]')){
   for(const id of ['#psPattern','#psMarket','#psState'])$(id).value='';
   if(target.closest('[data-clear]'))$('#psSearch').value='';
   renderList();return;
 }
 const show=target.closest('[data-show-chart]');
 if(show){
   fromRow=false;
   drawChart();
   const header=document.querySelector('body > header');
   const top=$('.ps-chart-scroll').getBoundingClientRect().top+window.scrollY-(header?.offsetHeight||0)-12;
   window.scrollTo({top:Math.max(0,top),behavior:'instant'});
   $('.ps-chart-scroll').focus({preventScroll:true});
   return;
 }
 const line=target.closest('[data-ps-level]');
 if(line){toggleLevel(line.dataset.psLevel,line.tagName==='BUTTON');return;}
 const mk=target.closest('[data-ps-mark]');
 if(mk){
   const v=mk.dataset.psMark,k=/^\d$/.test(v)?Number(v):v;
   focusLevel=null;focusMark=focusMark===k?null:k;
   drawChart();
   if(mk.tagName==='BUTTON')root.querySelector(`#psMarks [data-ps-mark="${v}"]`)?.focus({preventScroll:true});
   return;
 }
 const kind=target.closest('[data-ps-kind]');
 if(kind){
   const settings=['psOverlay','psLevels','psMA50','psMA150','psMA200'].map(id=>[id,$('#'+id).checked]);
   const open=!$('#psOptions').hidden;
   selected=model.items.find(i=>i.id===kind.dataset.psKind);renderDetail();
   for(const [id,value] of settings)$('#'+id).checked=value;
   if(open)togglePanel('#psSettings','#psOptions');
   drawChart();
   root.querySelector('[data-ps-kind][aria-pressed=true]')?.focus({preventScroll:true});
   return;
 }
 const tab=target.closest('[data-ps-bucket]');
 if(tab){bucket=tab.dataset.psBucket;hideDetail();renderList();return;}
 const card=target.closest('[data-ps-id]');
 if(card){select(card.dataset.psId);return;}
 if(target.closest('#psReload')){load();return;}
 if(target.closest('#psClose')){restoreList();return;}
 const candle=target.closest('[data-bar]');
 if(candle)readout(Number(candle.dataset.bar));
});
root.addEventListener('change',e=>{
 if(['psPattern','psMarket','psState'].includes(e.target.id)){hideDetail();renderList();}
 if(['psOverlay','psLevels','psMA50','psMA150','psMA200','psRange'].includes(e.target.id)){
   if(['psLevels','psRange'].includes(e.target.id)){focusLevel=null;activeBar=chartDoc.bars.length-1;}
   if(e.target.id==='psOverlay')focusMark=null;
   range=Number($('#psRange').value);drawChart();
 }
});
$('#psSearch').addEventListener('input',()=>{bucket='all';hideDetail();renderList();});
root.addEventListener('keydown',e=>{if(e.target.closest('.ps-chart-scroll')&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();readout(activeBar+(e.key==='ArrowRight'?1:-1));}});
let lastWidth=0;window.addEventListener('resize',()=>{const w=root.clientWidth;if(w!==lastWidth&&chartDoc&&!$('#psDetail').hidden&&$('#psChart')){lastWidth=w;drawChart();}});
const page=document.getElementById('patterns');new MutationObserver(()=>{if(!page.classList.contains('active'))return;if(!loaded)load();else if(selected&&chartDoc&&$('#psChart'))drawChart();}).observe(page,{attributes:true,attributeFilter:['class']});
if(page.classList.contains('active'))load();
})();
