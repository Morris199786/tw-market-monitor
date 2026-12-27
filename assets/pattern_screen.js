/* Independent screen; chart overlays are supplied by the same detector as selection. */
(()=>{'use strict';
const root=document.getElementById('patternScreenRoot');if(!root)return;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(x,d=2)=>Number.isFinite(x)?x.toLocaleString('zh-TW',{maximumFractionDigits:d}):'—';
const names={breakout:'已帶量突破',near:'接近突破價',unconfirmed:'突破但量不足',forming:'還在形成'};
// 示意圖：折線是股價，圓點是買點，虛線是要突破的價位。
const kinds=[
 ['vcp','VCP','波動一次比一次小','4,46 22,8 34,40 48,14 58,30 70,16 78,23 88,16 100,4','88,16','70,16 100,16','2–6次回檔，後一次比前一次小；第一次10–35%，最後一次10%以內','239–248'],
 ['cup','杯狀帶柄','跌深、圓弧回升、小回檔','4,46 18,10 28,32 42,42 56,40 68,24 78,11 86,19 92,11 100,3','92,11','76,11 100,11','先前漲過25%以上；杯深12–40%、3–45週；柄在杯的上方，回檔12%以內','282–288'],
 ['cheat','3C（提早買點）','還沒回到杯口，半路先停頓','4,46 18,6 30,32 42,44 54,34 64,24 72,29 80,25 86,24 100,8','86,24','62,24 100,24','程式寬篩收復三分之一至未滿八成，停頓區間 10% 內。上方仍有舊高壓力。','286–290'],
 ['flat','平坦底部','漲完後橫著走','4,46 24,14 32,22 42,14 52,23 62,15 72,22 82,14 88,14 100,3','88,14','24,14 100,14','橫向整理4–7週，高低差15%以內','241、271'],
 ['power','強勢表現','短時間翻倍，再小幅整理','4,46 16,45 26,42 48,8 58,17 66,11 74,18 82,12 90,9 100,2','90,8','48,8 100,8','8週內漲100%以上，再整理12–30個交易日，回檔25%以內','297–298'],
 ['ipo','初選底部','新上市股的第一個底部','4,34 18,10 30,30 44,36 58,28 70,20 80,14 88,10 100,3','88,10','18,10 100,10','上市60個交易日以上、還不滿約一年；第一次整理至少3週，深度25–35%以內','302–304']];
const kindName=Object.fromEntries(kinds.map(k=>[k[0],k[1]]));
const sketch=k=>{const [cx,cy]=k[4].split(',');return `<svg viewBox="0 0 104 52" aria-hidden="true"><polyline points="${k[5]}" fill="none" stroke="#a8741a" stroke-dasharray="3 3"/><polyline points="${k[3]}" fill="none" stroke="#3f74b5" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="3.6" fill="#a8741a"/></svg>`;};
let model=null,selected=null,chartDoc=null,range=0,activeBar=-1,request=0,loaded=false,bucket='all';
root.innerHTML=`<div class="ps-top"><div><h1>型態選股</h1><p id="psStatus" role="status">讀取掃描結果…</p></div><button class="ps-small-btn" id="psReload">重新載入</button></div>
<div id="psCoverage"></div>
<div class="ps-buckets" role="group" aria-label="選擇型態名單"><button type="button" id="psAllTab" data-ps-bucket="all" aria-pressed="true">優先觀察</button><button type="button" id="psQualifiedTab" data-ps-bucket="qualified" aria-pressed="false">符合條件</button><button type="button" id="psObservationTab" data-ps-bucket="observation" aria-pressed="false">觀察中</button></div><p id="psBucketNote" class="ps-note"></p>
<section id="psDetail" class="ps-detail" hidden aria-label="型態K線詳情"></section>
<div class="ps-controls"><input id="psSearch" type="search" placeholder="跨名單搜尋名稱或代號" aria-label="搜尋型態股票"><select id="psPattern" aria-label="篩選型態"><option value="">全部型態</option>${kinds.map(k=>`<option value="${k[0]}">${k[1]}</option>`).join('')}</select><select id="psMarket" aria-label="篩選市場"><option value="">上市＋上櫃</option><option value="twse">上市</option><option value="tpex">上櫃</option></select><select id="psState" aria-label="篩選狀態"><option value="">全部狀態</option>${Object.entries(names).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></div>
<div id="psResults" class="ps-grid"></div>
<details class="ps-rules"><summary>優先觀察如何排序與畫線</summary><ul class="ps-rule-list"><li>範圍限本次公布的符合條件、觀察中各最多 10 家。每家公司取最前面的型態，點卡片可切換。</li><li>依序列出即將突破、突破後觀察、形成中及已延伸。已突破者優先列原本合格的公司。形成中先看有無新低、量縮與距離，末段剛創低時優先看量縮程度。距離相同再看 RS。</li><li>短線支撐與次要壓力取近 10 根分次接觸、相差不超過 0.4% 的高低點。突破後觀察跳空缺口與前高，回測區用樞紐下方 2% 內的 50 日線至樞紐，否則暫用樞紐至上方 1%。</li><li>價位與排名是觀察參考，未經勝率驗證。每日資料更新後會重算，原選股資格不變。</li></ul></details><section class="ps-guide" aria-label="選股規則"><h2>怎麼選出來的</h2><p class="ps-note">依 Mark Minervini《超級績效：金融怪傑交易之道》。</p>
<ol class="ps-flow"><li><b>先看趨勢</b><span>通過書中的趨勢樣板八項（p.106），確認股價在上升階段。新上市股沒有足夠歷史，改看50日均線與距高點。</span></li><li><b>再找型態</b><span>符合下面六種的其中一種。</span></li><li><b>量要縮</b><span>整理到最後，均量低於50日均量，而且有一天不到一半（p.269）。</span></li><li><b>帶量突破買點</b><span>收盤站上買點，當天量達前50日均量1.5倍以上（p.246、270）。</span></li></ol>
<p class="ps-note"><b>符合條件</b>：四步都通過。<b>觀察中</b>：前兩步通過，還缺量縮或突破。各最多列10家。</p>
<h3>六種型態</h3><div class="ps-kinds">${kinds.map(k=>`<div class="ps-kind">${sketch(k)}<div><b>${k[1]}</b><span>${k[2]}</span><p>${k[6]}<small>（p.${k[7]}）</small></p></div></div>`).join('')}</div><p class="ps-note">圓點是買點，虛線是要突破的價位。</p>
<details class="ps-rules"><summary>自訂標準與資料限制</summary><ul class="ps-rule-list"><li>書中沒有寫死的數字由程式訂定，例如突破量1.5倍、後一次收縮不超過前一次的80%。</li><li>相對強度用全台股一年漲幅排名代替書中的IBD評等，需贏過70%的股票。</li><li>近20日均成交金額要有1,000萬元。</li><li>這是形狀辨識，沒有驗證過勝率，不是買進建議。</li></ul><p id="psMissing"></p><p id="psBasis"></p></details></section>`;
const $=s=>root.querySelector(s);
async function json(path){const r=await fetch(path,{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json();}
async function load(){
 if($('#psReload').disabled)return;
 $('#psReload').disabled=true;
 try{const m=await json('./data/pattern_screen.json');
  if(m.schema!==1||!Array.isArray(m.items)||!m.coverage)throw Error('資料格式不符');
  model=m;loaded=true;const c=m.coverage;
  $('#psStatus').textContent=`${m.as_of.replaceAll('-','/')} 收盤 · ${m.generated_at.slice(5,16).replace('-','/').replace('T',' ')} 更新`;
  $('#psCoverage').innerHTML=`<div class="ps-coverage">${[[c.eligible,'檢查公司'],[c.trend_pass,'一般股趨勢通過'],[c.matched_stocks,'出現型態']].map(([n,l])=>`<div><strong>${fmt(n,0)}</strong><span>${l}</span></div>`).join('<i aria-hidden="true">·</i>')}</div>`;
  const gaps=Object.entries(c.excluded).map(([k,v])=>({missing_history:'沒有歷史資料',stale_history:'缺當日有效日 K',short_history:'歷史資料太短',price_discontinuity:'股價有異常跳動（可能是減資或分割）',invalid_history:'資料異常'}[k]||k)+' '+v+' 家').join('、');
  $('#psMissing').textContent=gaps?`全部 ${fmt(c.registered,0)} 家上市櫃公司中，這些沒有檢查：${gaps}。`:'';
  $('#psBasis').textContent=m.price_note;hideDetail();renderList();
 }catch(e){$('#psStatus').textContent=(model?'更新失敗，顯示上次行情 '+model.as_of:'暫時無法取得掃描資料')+'。請重新整理此頁資料。';}
 finally{$('#psReload').disabled=false;}
}
// Reorder the saved matches only. Filter before deduplication so every tag can be opened.
const siblings=s=>model.items.filter(i=>i.ticker===s.ticker);
const watch=window.PatternWatch;
const distinct=items=>new Set(items.map(s=>s.ticker)).size;
const pct=n=>Number.isFinite(n)?(n>0?'+':'')+fmt(n,2)+'%':'—';
function statusText(s){
 if(watch.group(s)==='extended')return '已漲離逾 5%';
 if(watch.freshLow(s))return '末低待確認';
 if(s.breakout_date&&!watch.dry(s))return '突破前未量縮';
 return names[s.status]||'待確認';
}
function stockCard(s,index){
 const far=watch.group(s)==='extended';
 return `<button type="button" class="ps-card" data-ps-id="${esc(s.id)}" aria-label="查看 ${esc(s.ticker+' '+s.name)} 關鍵價位與 K 線">
  <div class="ps-card-head"><h3>${index?'<span class="ps-rank">'+index+'</span>':''}${esc(s.name)}<small>${esc(s.ticker)}</small></h3>
  <span class="ps-state ps-state-${far?'unconfirmed':esc(s.status)}">${esc(statusText(s))}</span></div>
  <div class="ps-tags">${siblings(s).map(i=>`<span>${esc(kindName[i.pattern]||i.label)}</span>`).join('')}<small>${s.market==='twse'?'上市':'上櫃'} · ${s.qualified?'符合條件':'觀察中'}</small></div>
  <div class="ps-metrics"><div><small>收盤</small><strong>${fmt(s.price)}</strong></div><div><small>${s.breakout_date?'原突破價':'突破價'}</small><strong>${fmt(s.pivot)}</strong></div><div><small>距突破價</small><strong>${pct((s.price/s.pivot-1)*100)}</strong></div></div>
  <p class="ps-watch-note ${far?'ps-hot':''}">${esc(watch.next(s))}</p>
  <div class="ps-more"><span>${watch.freshLow(s)?'暫定低點':'失效參考'} ${fmt(s.stop)}</span><b>關鍵價位與 K 線 ›</b></div>
 </button>`;
}
function renderList(){
 if(!model)return;
 const q=$('#psSearch').value.trim().toLowerCase(),kind=$('#psPattern').value;
 const market=$('#psMarket').value,state=$('#psState').value;
 const eligible=model.items.filter(s=>s.status!=='failed'&&(!q||(s.ticker+s.name).toLowerCase().includes(q))&&
   (!kind||s.pattern===kind)&&(!market||s.market===market)&&(!state||s.status===state));
 const matching=eligible.filter(s=>(s.bucket||'qualified')===bucket);
 const ranked=watch.rank(eligible);
 $('#psAllTab').textContent='優先觀察 '+ranked.length;
 $('#psQualifiedTab').textContent='符合條件 '+distinct(eligible.filter(s=>s.qualified));
 $('#psObservationTab').textContent='觀察中 '+distinct(eligible.filter(s=>!s.qualified));
 for(const tab of root.querySelectorAll('[data-ps-bucket]'))tab.setAttribute('aria-pressed',String(tab.dataset.psBucket===bucket));
 const isAll=bucket==='all', host=$('#psResults');
 host.className=isAll?'ps-board':'ps-grid';
 const filtered=!!(q||kind||market||state);
 const fresh=distinct(eligible.filter(s=>s.qualified&&watch.group(s)==='retest'));
 $('#psBucketNote').textContent=isAll?
   (filtered?'篩選結果':'每日觀察順序')+' · 已合格且仍在突破價上方 5% 內 '+fresh+' 家。排序只供追蹤，點個股查看關鍵價與依據。':
   bucket==='qualified'?'趨勢、型態、量縮、帶量突破都通過。已漲離的個股仍會保留突破紀錄。':'趨勢及型態通過，尚缺量縮或突破確認。';
 if(isAll){
  host.innerHTML=watch.groups.map(([id,label,note])=>{
   const rows=ranked.filter(s=>watch.group(s)===id);
   if(!rows.length&&filtered)return '';
   return `<section class="ps-lane" data-ps-group="${id}">
     <div class="ps-lane-head"><h2>${label}<small>${rows.length} 家</small></h2><span>${rows.length?note:'本次無符合個股'}</span></div>
     ${rows.length?'<div class="ps-grid">'+rows.map(s=>stockCard(s,ranked.indexOf(s)+1)).join('')+'</div>':''}
   </section>`;
  }).join('');
 }else{
  const firms=[...new Map([...matching].reverse().map(s=>[s.ticker,s])).values()].reverse();
  host.innerHTML=firms.map(s=>stockCard(s,0)).join('');
 }
 if(!host.innerHTML)host.innerHTML='<div class="ps-empty">'+(filtered?'本次清單中沒有符合篩選的股票。':'這一組今天沒有符合的股票。')+'</div>';
}
function hideDetail(){
 ++request;
 $('#psDetail').hidden=true;
 selected=null;chartDoc=null;analysis=null;
}
async function select(id){const s=model?.items.find(s=>s.id===id);if(!s)return;selected=s;analysis=null;chartDoc=null;range=0;const ticket=++request;const d=$('#psDetail');d.hidden=false;d.innerHTML='<p role="status">載入 '+esc(s.name)+' 的型態 K 線…</p>';d.scrollIntoView({behavior:'smooth',block:'start'});
 try{if(!/^data\/pattern_charts\/\d{4}\.json$/.test(s.chart_path))throw Error('圖表路徑無效');const doc=await json('./'+s.chart_path);if(ticket!==request)return;
 if(doc.ticker!==s.ticker||doc.as_of!==s.as_of||!Array.isArray(doc.bars)||doc.bars.at(-1)?.time!==s.as_of||doc.bars.at(-1)?.close!==s.price||doc.bars[s.end]?.time!==s.end_date)throw Error('掃描結果與圖表日期不一致，請重新掃描');
 chartDoc=doc;activeBar=doc.bars.length-1;renderDetail();
 }catch(e){if(ticket===request)d.innerHTML=`<button class="ps-small-btn" id="psClose">← 回篩選結果</button><p role="alert">K 線暫時無法顯示：${esc(e.message)}</p><button class="ps-small-btn" data-ps-id="${esc(s.id)}">重試</button>`;}
}
const badge=m=>esc(m);
function stepList(s){
 return '<ol class="ps-steps" aria-label="型態判斷依據">'+s.steps.map(t=>{
   const book=s.pattern==='cheat'&&t.book?.startsWith('先收復跌幅')?'常見先收復約一半或三分之二，再停頓':t.book;
   const body=t.mark==='突'&&analysis.breakoutRatio!=null
     ? '當日量為前 50 日均量的 '+fmt(analysis.breakoutRatio,3)+' 倍'
     : t.mark==='買' ? '最新收盤距樞紐 '+pct((s.price/s.pivot-1)*100) : t.body;
   return `<li class="${t.passed?'':'ps-step-wait'}"><span class="ps-step-mark">${t.mark?badge(t.mark):t.passed?'✓':'○'}</span><div><strong>${esc(t.title)}</strong><p>${esc(body)}</p><small>書中依據 · ${esc(book)}（p.${esc(t.page)}）</small></div></li>`;
 }).join('')+'</ol>';
}
let focusMark=null,focusLevel=null,analysis=null;
const levelStyle={
 pivot:['突破','#bd334b'],resistance:['壓力','#ac5c06'],support:['支撐','#2165b2'],
 retest:['回測','#147958'],stop:['失效','#7947a4'],extended:['警戒','#586778']
};
const levelValue=a=>fmt(a.price,4)+(a.high?'–'+fmt(a.high,4):'');
const day=t=>t?.slice(5).replace('-','/')||'—';
function pricePanel(s,a){
 const br=s.breakout_date;
 const threshold=a.thresholdShares==null?'資料不足':fmt(a.thresholdShares,0)+' 股';
 const ratio=a.breakoutRatio==null?'量比待補':fmt(a.breakoutRatio,3)+' 倍';
 const volNote=br?'前 50 日量比 '+ratio:'約 '+(a.thresholdShares==null?'—':fmt(a.thresholdShares/1000,0))+' 張 · 50 日均量 × 1.5';
 const tiles=[
  [br?'首次突破收盤':'突破收盤至少',fmt(br?a.breakoutClose:a.triggerPrice),br?day(br)+' · '+(s.breakout_volume_confirmed?'帶量':'量不足'):'高於 '+fmt(s.pivot)+' 一檔'],
  ['距原樞紐',pct((s.price/s.pivot-1)*100),watch.group(s)==='extended'?'超過 5% 警戒線':'原樞紐 '+fmt(s.pivot)],
  ['距結構低點',a.riskPct==null?'—':fmt(a.riskPct)+'%',(a.provisional?'暫定低點 ':'失效參考 ')+fmt(s.stop)]
 ];
 return `<section class="ps-plan" aria-label="價位與風險">
  <div class="ps-lineup"><b>${day(s.as_of)} 收盤 ${fmt(s.price)} 元</b><span>${esc(watch.next(s))}</span></div>
  <div class="ps-plan-numbers">${tiles.map(([k,v,t])=>`<div><small>${k}</small><b>${v}</b><small>${t}</small></div>`).join('')}</div>
  <div class="ps-volume-plan">${br?'突破當日 '+volNote+' · 下一交易日量能參考':'下一交易日放量門檻'} <b>${threshold}</b>${br?'':'（'+volNote+'）'}</div>
  <p class="ps-note">整理期均量比 ${fmt(s.dry_ratio,3)} 倍 · ${watch.dry(s)?'量縮已通過':'量縮未通過'}。距結構低點按最新收盤計算，與個人停損分開判讀。</p>
 </section>`;
}
function levelPanel(a){
 const rows=a.levels.slice().sort((a,b)=>b.price-a.price);
 return `<section class="ps-level-panel" aria-label="關鍵價位分析">
   <h3>關鍵價位分析</h3><p class="ps-note">點圖上的價線或下方任一列，查看對應日期和 K 棒。再點一次可看全部。</p>
   <div class="ps-level-list">${rows.map(r=>`<button type="button" class="ps-level" style="--level:${levelStyle[r.id][1]}" data-ps-level="${r.id}" aria-pressed="false">
    <span class="ps-level-name"><i></i>${esc(r.label)}${r.id==='stop'&&a.provisional?'（暫定）':''}</span><strong>${levelValue(r)}</strong>
    <span class="ps-level-why">${esc(r.reason)}</span></button>`).join('')}</div>
    <p class="ps-note">主要突破與結構低點取自模型。短撐、次壓和回測區依日 K 推算，缺乏依據時不畫線。5% 警戒線是計算值。</p>
  </section>`;
}
function renderDetail(){
 focusMark=null;focusLevel=null;
 const s=selected,d=$('#psDetail'),bars=chartDoc.bars;
 analysis=window.PatternLevels.analyze(s,bars);
 const choices=siblings(s);
 d.innerHTML=`<div class="ps-detail-head"><div><button type="button" class="ps-small-btn" id="psClose">← 回篩選結果</button>
  <h2>${esc(s.name)} <small>${esc(s.ticker)}</small></h2>
  <span class="ps-state">${s.qualified?'符合條件':'觀察中'} · ${esc(statusText(s))}</span></div>
  <span data-stock-nav-code="${esc(s.ticker)}" data-stock-nav-name="${esc(s.name)}"></span></div>
  ${choices.length>1?`<div class="ps-switch" role="group" aria-label="切換型態">${choices.map(i=>`<button type="button" data-ps-kind="${esc(i.id)}" aria-pressed="${i.id===s.id}">${esc(kindName[i.pattern]||i.label)}</button>`).join('')}</div>`:''}
  <p class="ps-note"><b>${esc(kindName[s.pattern]||s.label)}</b> · 型態區間 ${esc(s.start_date)} 至 ${esc(s.end_date)} · 末日收盤 ${fmt(analysis.formationClose)}</p>
  ${pricePanel(s,analysis)}
  <div class="ps-toolbar"><select id="psRange" aria-label="顯示範圍"><option value="0">整個型態</option><option value="80">近80日</option><option value="160">近160日</option><option value="260">近260日</option></select>
    <label><input type="checkbox" id="psLevels" checked>關鍵價</label>
    <label><input type="checkbox" id="psOverlay" checked>型態註解</label>
    <span class="ps-ma">均線<label><input type="checkbox" id="psMA50" checked>50</label><label><input type="checkbox" id="psMA150">150</label><label><input type="checkbox" id="psMA200">200</label></span>
  </div>
  <div id="psReadout" class="ps-readout" aria-live="polite"></div>
  <div class="ps-chart-scroll" tabindex="0" aria-label="K線，左右方向鍵逐日查看"><svg id="psChart" class="ps-chart" role="img"></svg></div>
  <div id="psLevelNote" class="ps-level-note" aria-live="polite"></div>
  ${levelPanel(analysis)}
  <div id="psMarks" class="ps-marks" role="group" aria-label="圖上編號"></div><p id="psMarkNote" class="ps-mark-note" aria-live="polite"></p>
  <h3 class="ps-why">${s.bucket==='observation'?'哪些符合、還缺什麼':'為什麼符合'+esc(kindName[s.pattern]||s.label)}</h3>
  ${stepList(s)}<details class="ps-rules"><summary>${s.trend.length===8?'趨勢樣板八項明細':'趨勢條件明細'}</summary><ul>${s.trend.map(c=>`<li>${c.passed?'✓':'○'} ${esc(c.label)} <small>（${fmt(c.value)} / 參考 ${fmt(c.reference)}）</small></li>`).join('')}</ul><p>${esc(s.stop_label)} ${fmt(s.stop)}，收盤跌破須重新評估型態。</p></details>`;
 $('#psRange').value=String(range);
 lastRange='';drawChart();
}
function toggleLevel(id,fromRow){
 const a=analysis?.levels.find(v=>v.id===id);
 if(!a)return;
 focusLevel=focusLevel===id?null:id;focusMark=null;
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
 if(fromRow)box.scrollIntoView({block:'center',behavior:'instant'});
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
   const label=a.label==='缺口觀察'?'缺口':short;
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
 const bars=all.slice(offset),N=bars.length,room=Math.max(230,box.clientWidth-2),L=7,PAD=levels.length?101:58,W=range?Math.max(room,N*7+L+PAD):room,narrow=W<520,H=narrow?408:476,R=W-PAD,T=12,B=H-112,VT=H-94,V=H-28,step=(R-L)/(N||1);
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
 $('#psMarkNote').textContent=told.length?told.map(t=>t.title+'：'+t.body).join('；'):overlays?'點編號看說明，點K棒看當日量價。':'點K棒看當日量價。';
 const focus=levels.find(a=>a.id===focusLevel);
 const note=$('#psLevelNote');
 note.textContent=focus?focus.label+' '+levelValue(focus)+' 元 · '+focus.reason:
    levels.length?'點選價線或右側標籤，查看形成依據。虛線量能門檻採當日前 50 日均量的 1.5 倍。':'價線已隱藏。點選下方價位即可重新顯示。';
 note.style.borderColor=focus?levelStyle[focus.id][1]:'';
 for(const row of root.querySelectorAll('button[data-ps-level]'))row.setAttribute('aria-pressed',String(row.dataset.psLevel===focusLevel));
 svg+=`<text x="${R+5}" y="${VT+10}" opacity=".78">成交量</text><text x="${R+5}" y="${VT+27}" opacity=".78">┄ 1.5 倍</text>`;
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
root.addEventListener('click',e=>{
 const target=e.target;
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
 if(kind){selected=model.items.find(i=>i.id===kind.dataset.psKind);renderDetail();return;}
 const tab=target.closest('[data-ps-bucket]');
 if(tab){bucket=tab.dataset.psBucket;hideDetail();renderList();return;}
 const card=target.closest('[data-ps-id]');
 if(card){select(card.dataset.psId);return;}
 if(target.closest('#psReload')){load();return;}
 if(target.closest('#psClose')){
  const back=[...root.querySelectorAll('#psResults [data-ps-id]')].find(c=>siblings(selected).some(i=>c.dataset.psId===i.id));
  hideDetail();back?.scrollIntoView({block:'center'});back?.focus({preventScroll:true});return;
 }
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
const page=document.getElementById('patterns');new MutationObserver(()=>{if(page.classList.contains('active')&&!loaded)load();}).observe(page,{attributes:true,attributeFilter:['class']});
if(page.classList.contains('active'))load();
})();
