/* Independent screen; chart overlays are supplied by the same detector as selection. */
(()=>{'use strict';
const root=document.getElementById('patternScreenRoot');if(!root)return;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(x,d=2)=>Number.isFinite(x)?x.toLocaleString('zh-TW',{maximumFractionDigits:d}):'—';
const names={breakout:'已帶量突破',near:'接近買點',unconfirmed:'突破但量不足',forming:'還在形成'};
// 示意圖：折線是股價，圓點是買點，虛線是要突破的價位。
const kinds=[
 ['vcp','VCP','波動一次比一次小','4,46 22,8 34,40 48,14 58,30 70,16 78,23 88,16 100,4','88,16','70,16 100,16','2–6次回檔，後一次比前一次小；第一次10–35%，最後一次10%以內','239–248'],
 ['cup','杯狀帶柄','跌深、圓弧回升、小回檔','4,46 18,10 28,32 42,42 56,40 68,24 78,11 86,19 92,11 100,3','92,11','76,11 100,11','先前漲過25%以上；杯深12–40%、3–45週；柄在杯的上方，回檔12%以內','282–288'],
 ['cheat','3C（提早買點）','還沒回到杯口，半路先停頓','4,46 18,6 30,32 42,44 54,34 64,24 72,29 80,25 86,24 100,8','86,24','62,24 100,24','收復跌幅的三分之一到一半左右後停頓，區間10%以內；比杯柄早進場，確認度也較低','286–290'],
 ['flat','平坦底部','漲完後橫著走','4,46 24,14 32,22 42,14 52,23 62,15 72,22 82,14 88,14 100,3','88,14','24,14 100,14','橫向整理4–7週，高低差15%以內','241、271'],
 ['power','強勢表現','短時間翻倍，再小幅整理','4,46 16,45 26,42 48,8 58,17 66,11 74,18 82,12 90,9 100,2','90,8','48,8 100,8','8週內漲100%以上，再整理12–30個交易日，回檔25%以內','297–298'],
 ['ipo','初選底部','新上市股的第一個底部','4,34 18,10 30,30 44,36 58,28 70,20 80,14 88,10 100,3','88,10','18,10 100,10','上市60個交易日以上、還不滿約一年；第一次整理至少3週，深度25–35%以內','302–304']];
const kindName=Object.fromEntries(kinds.map(k=>[k[0],k[1]]));
const sketch=k=>{const [cx,cy]=k[4].split(',');return `<svg viewBox="0 0 104 52" aria-hidden="true"><polyline points="${k[5]}" fill="none" stroke="#a8741a" stroke-dasharray="3 3"/><polyline points="${k[3]}" fill="none" stroke="#3f74b5" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="3.6" fill="#a8741a"/></svg>`;};
let model=null,selected=null,chartDoc=null,range=0,activeBar=-1,request=0,loaded=false,bucket='qualified';
root.innerHTML=`<div class="ps-top"><div><h1>型態選股</h1><p id="psStatus" role="status">讀取掃描結果…</p></div><button class="ps-small-btn" id="psReload">重新載入</button></div>
<div id="psCoverage"></div>
<div class="ps-buckets" role="group" aria-label="選擇型態名單"><button type="button" id="psQualifiedTab" data-ps-bucket="qualified" aria-pressed="true">符合條件</button><button type="button" id="psObservationTab" data-ps-bucket="observation" aria-pressed="false">觀察中</button></div><p id="psBucketNote" class="ps-note"></p>
<section id="psDetail" class="ps-detail" hidden aria-label="型態K線詳情"></section>
<div class="ps-controls"><input id="psSearch" type="search" placeholder="股票名稱或代號" aria-label="搜尋型態股票"><select id="psPattern" aria-label="篩選型態"><option value="">全部型態</option>${kinds.map(k=>`<option value="${k[0]}">${k[1]}</option>`).join('')}</select><select id="psMarket" aria-label="篩選市場"><option value="">上市＋上櫃</option><option value="twse">上市</option><option value="tpex">上櫃</option></select><select id="psState" aria-label="篩選狀態"><option value="">全部狀態</option>${Object.entries(names).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></div>
<div id="psResults" class="ps-grid"></div>
<section class="ps-guide" aria-label="選股規則"><h2>怎麼選出來的</h2><p class="ps-note">依 Mark Minervini《超級績效：金融怪傑交易之道》。</p>
<ol class="ps-flow"><li><b>先看趨勢</b><span>通過書中的趨勢樣板八項（p.106），確認股價在上升階段。新上市股沒有足夠歷史，改看50日均線與距高點。</span></li><li><b>再找型態</b><span>符合下面六種的其中一種。</span></li><li><b>量要縮</b><span>整理到最後，均量低於50日均量，而且有一天不到一半（p.269）。</span></li><li><b>帶量突破買點</b><span>收盤站上買點，當天量達前50日均量1.5倍以上（p.246、270）。</span></li></ol>
<p class="ps-note"><b>符合條件</b>：四步都通過。<b>觀察中</b>：前兩步通過，還缺量縮或突破。各最多列10家。</p>
<h3>六種型態</h3><div class="ps-kinds">${kinds.map(k=>`<div class="ps-kind">${sketch(k)}<div><b>${k[1]}</b><span>${k[2]}</span><p>${k[6]}<small>（p.${k[7]}）</small></p></div></div>`).join('')}</div><p class="ps-note">圓點是買點，虛線是要突破的價位。</p>
<details class="ps-rules"><summary>自訂標準與資料限制</summary><ul class="ps-rule-list"><li>書中沒有寫死的數字由程式訂定，例如突破量1.5倍、後一次收縮不超過前一次的80%。</li><li>相對強度用全台股一年漲幅排名代替書中的IBD評等，需贏過70%的股票。</li><li>近20日均成交金額要有1,000萬元。</li><li>這是形狀辨識，沒有驗證過勝率，不是買進建議。</li></ul><p id="psMissing"></p><p id="psBasis"></p></details></section>`;
const $=s=>root.querySelector(s);
async function json(path){const r=await fetch(path,{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json();}
async function load(){
 const ticket=++request;$('#psReload').disabled=true;
 try{const m=await json('./data/pattern_screen.json');if(ticket!==request)return;
  if(m.schema!==1||!Array.isArray(m.items)||!m.coverage)throw Error('資料格式不符');
  model=m;if(!loaded&&!m.coverage.candidate_stocks&&m.coverage.observation_stocks)bucket='observation';loaded=true;const c=m.coverage;
  $('#psStatus').textContent=`${m.as_of.slice(5).replace('-','/')} 收盤 · ${m.generated_at.slice(5,16).replace('-','/').replace('T',' ')} 更新`;
  $('#psCoverage').innerHTML=`<div class="ps-coverage">${[[c.eligible,'檢查公司'],[c.trend_pass,'趨勢通過'],[c.matched_stocks,'出現型態']].map(([n,l])=>`<div><strong>${fmt(n,0)}</strong><span>${l}</span></div>`).join('<i aria-hidden="true">→</i>')}</div>`;
  const gaps=Object.entries(c.excluded).map(([k,v])=>({missing_history:'沒有歷史資料',stale_history:'當天沒有成交資料',short_history:'上市太短',price_discontinuity:'股價有異常跳動（可能是減資或分割）',invalid_history:'資料異常'}[k]||k)+' '+v+' 家').join('、');
  $('#psMissing').textContent=gaps?`全部 ${fmt(c.registered,0)} 家上市櫃公司中，這些沒有檢查：${gaps}。`:'';
  $('#psBasis').textContent=m.price_note;selected=null;$('#psDetail').hidden=true;renderList();
 }catch(e){if(ticket!==request)return;$('#psStatus').textContent=(model?'更新失敗，顯示上次行情 '+model.as_of:'暫時無法取得掃描資料')+'。請重新整理此頁資料。';}
 finally{if(ticket===request)$('#psReload').disabled=false;}
}
// 同一家公司可能同時符合多種型態，合併成一張卡。
const siblings=s=>model.items.filter(i=>i.ticker===s.ticker&&i.bucket===s.bucket);
function renderList(){if(!model)return;const q=$('#psSearch').value.trim().toLowerCase(),kind=$('#psPattern').value;
 const items=model.items.filter(s=>(s.bucket||'qualified')===bucket&&(!q||(s.ticker+s.name).toLowerCase().includes(q))&&(!kind||s.pattern===kind)&&(!$('#psMarket').value||s.market===$('#psMarket').value)&&(!$('#psState').value||s.status===$('#psState').value));
 const firms=[...new Map([...items].reverse().map(s=>[s.ticker,s])).values()].reverse();
 $('#psQualifiedTab').textContent='符合條件 '+(model.coverage.candidate_stocks??0)+' 家';
 $('#psObservationTab').textContent='觀察中 '+(model.coverage.observation_stocks??0)+' 家';
 for(const tab of root.querySelectorAll('[data-ps-bucket]'))tab.setAttribute('aria-pressed',String(tab.dataset.psBucket===bucket));
 $('#psBucketNote').textContent=bucket==='qualified'?'趨勢、型態、量縮、帶量突破都通過。':'趨勢和型態通過，還缺量縮或突破，不是推薦。';
 $('#psResults').innerHTML=firms.length?firms.map(s=>`<button class="ps-card" data-ps-id="${esc(s.id)}" aria-label="查看 ${esc(s.ticker+' '+s.name)} 型態K線"><div class="ps-card-head"><h3>${esc(s.name)}<small>${esc(s.ticker)} ${s.market==='twse'?'上市':'上櫃'}</small></h3><span class="ps-state ps-state-${esc(s.status)}">${esc(names[s.status])}</span></div><div class="ps-tags">${siblings(s).map(i=>`<span>${esc(kindName[i.pattern]||i.label)}</span>`).join('')}</div><div class="ps-metrics"><div><small>收盤</small><strong>${fmt(s.price)}</strong></div><div><small>買點</small><strong>${fmt(s.pivot)}</strong></div><div><small>距買點</small><strong>${s.distance_pct>0?'+':''}${fmt(s.distance_pct,1)}%</strong></div></div>${s.extended?'<p class="ps-watch-note ps-hot">已漲離買點超過5%，現在進場屬於追價</p>':''}${bucket==='observation'?`<p class="ps-watch-note">還缺：${esc((s.pending_reasons||[]).map(t=>t.replace(/（.*）/,'').replace('右側','').replace('樞紐','買點')).join('、'))}</p>`:''}</button>`).join(''):`<div class="ps-empty">${q||kind||$('#psMarket').value||$('#psState').value?'沒有符合這個篩選的股票。':bucket==='qualified'?'今天沒有四步都通過的股票。可以看「觀察中」。':'今天沒有觀察中的股票。'}</div>`;
}
async function select(id){const s=model?.items.find(s=>s.id===id);if(!s)return;selected=s;const ticket=++request;const d=$('#psDetail');d.hidden=false;d.innerHTML='<p role="status">載入 '+esc(s.name)+' 的型態 K 線…</p>';d.scrollIntoView({behavior:'smooth',block:'start'});
 try{if(!/^data\/pattern_charts\/\d{4}\.json$/.test(s.chart_path))throw Error('圖表路徑無效');const doc=await json('./'+s.chart_path);if(ticket!==request)return;
 if(doc.ticker!==s.ticker||doc.as_of!==s.as_of||!Array.isArray(doc.bars))throw Error('掃描結果與圖表日期不一致，請重新掃描');
 chartDoc=doc;activeBar=doc.bars.length-1;renderDetail();
 }catch(e){if(ticket===request)d.innerHTML=`<p role="alert">K 線暫時無法顯示：${esc(e.message)}</p><button class="ps-small-btn" data-ps-id="${esc(s.id)}">重試</button>`;}
}
const badge=m=>m;
function stepList(s){
 return '<ol class="ps-steps" aria-label="為什麼符合">'+s.steps.map(t=>`<li class="${t.passed?'':'ps-step-wait'}"><span class="ps-step-mark">${t.mark?badge(t.mark):t.passed?'✓':'○'}</span><div><strong>${esc(t.title)}</strong><p>${esc(t.body)}</p><small>書：${esc(t.book)}（p.${esc(t.page)}）</small></div></li>`).join('')+'</ol>';
}
let focusMark=null;
function renderDetail(){focusMark=null;const s=selected,d=$('#psDetail');d.innerHTML=`<div class="ps-detail-head"><div><button type="button" class="ps-small-btn" id="psClose">← 回篩選結果</button><h2>${esc(s.name)} <small>${esc(s.ticker)}</small></h2><span class="ps-state ps-state-${esc(s.status)}">${esc(names[s.status])}</span></div><span data-stock-nav-code="${esc(s.ticker)}" data-stock-nav-name="${esc(s.name)}"></span></div>${siblings(s).length>1?`<div class="ps-switch" role="group" aria-label="切換型態">${siblings(s).map(i=>`<button type="button" data-ps-kind="${esc(i.id)}" aria-pressed="${i.id===s.id}">${esc(kindName[i.pattern]||i.label)}</button>`).join('')}</div>`:''}<p class="ps-note">${siblings(s).length>1?'':`<b>${esc(kindName[s.pattern]||s.label)}</b> · `}${s.start_date} 至 ${s.end_date} · 收盤 ${fmt(s.price)}</p><div class="ps-toolbar"><select id="psRange" aria-label="顯示範圍"><option value="0">整個型態</option><option value="80">近80日</option><option value="160">近160日</option><option value="260">近260日</option></select><label><input type="checkbox" id="psOverlay" checked>註解</label><span class="ps-ma">均線<label><input type="checkbox" id="psMA50" checked>50</label><label><input type="checkbox" id="psMA150">150</label><label><input type="checkbox" id="psMA200">200</label></span></div><div id="psReadout" class="ps-readout" aria-live="polite"></div><div class="ps-chart-scroll" tabindex="0" aria-label="K線；左右方向鍵逐日查看"><svg id="psChart" class="ps-chart" role="img"></svg></div><div id="psMarks" class="ps-marks" role="group" aria-label="圖上編號"></div><p id="psMarkNote" class="ps-mark-note" aria-live="polite"></p><h3 class="ps-why">${s.bucket==='observation'?'哪些符合、還缺什麼':'為什麼符合'+esc(kindName[s.pattern]||s.label)}</h3>${stepList(s)}<details class="ps-rules"><summary>${s.trend.length===8?'趨勢樣板八項明細':'趨勢條件明細'}</summary><ul>${s.trend.map(c=>`<li>${c.passed?'✓':'○'} ${esc(c.label)} <small>（${fmt(c.value)} / 參考 ${fmt(c.reference)}）</small></li>`).join('')}</ul><p>${esc(s.stop_label)} ${fmt(s.stop)}：跌破代表型態失效，不是系統建議的停損價。</p></details>`;
 $('#psRange').value=String(range);drawChart();
}
function drawChart(){if(!chartDoc||!selected)return;const s=selected,all=chartDoc.bars,box=$('#psDetail .ps-chart-scroll');
 const offset=range?Math.max(0,all.length-range):Math.max(0,Math.min(s.start-Math.max(12,Math.round((all.length-s.start)*.25)),all.length-50));
 const bars=all.slice(offset),N=bars.length,room=Math.max(320,box.clientWidth-2),L=8,PAD=62,W=range?Math.max(room,N*7+L+PAD):room,narrow=W<520,H=narrow?420:480,R=W-PAD,T=12,B=H-112,VT=H-94,V=H-28,step=(R-L)/(N||1);
 const x=i=>L+(i-offset+.5)*step,ma=(i,n)=>i+1<n?null:all.slice(i-n+1,i+1).reduce((a,b)=>a+b.close,0)/n,overlays=$('#psOverlay').checked;
 const included=bars.flatMap(b=>[b.high,b.low]),ns=[50,150,200].filter(n=>$('#psMA'+n).checked);
 if(overlays)included.push(s.pivot,s.stop);
 const low=Math.min(...included),high=Math.max(...included),pad=(high-low||high*.05)*.09,y=v=>T+(high+pad-v)/(high-low+2*pad)*(B-T);
 const volAvg=i=>{const p=all.slice(Math.max(0,i-49),i+1);return p.reduce((a,b)=>a+b.volume,0)/p.length;},vmax=Math.max(...bars.map(b=>b.volume),1),vy=v=>V-v/vmax*(V-VT);
 const blue='#3f74b5',gold='#a8741a',rose='#a34f72',dried=s.conditions.some(c=>c.label==='右側量縮'&&c.passed),green=dried?'#2b8067':gold;
 let svg=`<title>${esc(s.name+' '+s.label+' K線與型態註解')}</title><desc>${esc(s.steps.map(t=>t.title).join('；'))}</desc><defs><clipPath id="psPlot"><rect x="${L}" y="0" width="${R-L}" height="${H}"/></clipPath></defs>`;
 const py=y(s.pivot),fy=Math.max(y(s.stop),py+21);
 for(let j=0;j<5;j++){const p=low+(high-low)*j/4,near=overlays&&[py,fy].some(v=>Math.abs(v-y(p))<17);svg+=`<path d="M${L},${y(p)}H${R}" stroke="currentColor" opacity=".1"/>${near?'':`<text x="${R+5}" y="${y(p)+4}" opacity=".65">${fmt(p,p<100?2:0)}</text>`}`;}
 const inside=m=>m.b>=offset;
 // 點選編號時，只留那一個標示，其餘淡化。
 const shade=k=>focusMark===null||focusMark===k?1:.15;
 if(overlays){svg+='<g clip-path="url(#psPlot)">';for(const m of s.marks.filter(inside))if(m.type==='box')svg+=`<rect opacity="${shade(m.n)}" x="${x(m.a)-step/2}" y="${y(m.high)}" width="${(m.b-m.a+1)*step}" height="${Math.max(2,y(m.low)-y(m.high))}" fill="${blue}" fill-opacity=".1" stroke="${blue}" stroke-opacity=".6" stroke-dasharray="4 3"/>`;
  svg+=`<rect opacity="${shade('量')}" x="${x(s.dry_start)-step/2}" y="${VT-4}" width="${(s.end-s.dry_start+1)*step}" height="${V-VT+4}" fill="${green}" fill-opacity=".18"/></g>`;}
 for(let k=0;k<N;k++){const b=bars[k],xx=x(offset+k),color=b.close>=b.open?'#c44459':'#22876d',w=Math.max(1,step*.62);svg+=`<path d="M${xx},${y(b.high)}V${y(b.low)}" stroke="${color}"/><rect x="${xx-w/2}" y="${y(Math.max(b.open,b.close))}" width="${w}" height="${Math.max(1,Math.abs(y(b.open)-y(b.close)))}" fill="${color}"/><rect x="${xx-w/2}" y="${vy(b.volume)}" width="${w}" height="${V-vy(b.volume)}" fill="${color}" opacity=".7"/>`;}
 svg+=`<polyline points="${bars.map((b,k)=>`${x(offset+k)},${vy(volAvg(offset+k))}`).join(' ')}" fill="none" stroke="#7d8898" stroke-width="1.3"/>`;
 svg+='<g clip-path="url(#psPlot)">';
 for(const n of ns){const color={50:'#d1a03d',150:'#a675ac',200:'#579aab'}[n];svg+=`<polyline points="${bars.map((b,k)=>{const v=ma(offset+k,n);return v===null||v<low-pad||v>high+pad?'':`${x(offset+k)},${y(v)}`;}).filter(Boolean).join(' ')}" fill="none" stroke="${color}" stroke-width="1.4"/>`;}
 svg+='</g>';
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
 if(overlays){const from=Math.max(L,x(Math.max(offset,s.pivot_at)));
  svg+=`<path d="M${from},${py}H${R}" stroke="${gold}" stroke-width="1.3" stroke-dasharray="6 4"/><path d="M${from},${y(s.stop)}H${R}" stroke="${rose}" stroke-dasharray="2 4"/><g clip-path="url(#psPlot)">`;
  for(const m of s.marks.filter(inside)){const o=`opacity="${shade(m.n)*.8}" stroke="${blue}" stroke-width="1.6" fill="none"`;
   chips.push([m.n,m.text.replace(/^收縮\d/,'收縮'),blue]);
   if(m.type==='leg'){svg+=`<path d="M${x(m.a)},${y(m.ap)}L${x(m.b)},${y(m.bp)}" ${o}/>`;dots+=dot(m.n,x(m.b),y(m.bp),blue,!!m.up);}
   else if(m.type==='arc'){const xa=x(m.a),xm=x(m.m),xb=x(m.b),ya=y(m.ap),ym=y(m.mp),yb=y(m.bp);svg+=`<path d="M${xa},${ya}C${xa+(xm-xa)*.25},${ym} ${xa+(xm-xa)*.6},${ym} ${xm},${ym}C${xm+(xb-xm)*.4},${ym} ${xm+(xb-xm)*.75},${ym} ${xb},${yb}" ${o}/>`;dots+=dot(m.n,xm,ym,blue,false);}
   else dots+=dot(m.n,x((Math.max(offset,m.a)+m.b)/2),y(m.low),blue,false);}
  svg+='</g>';
  const at=s.breakout_date?all.findIndex(b=>b.time===s.breakout_date):-1;
  if(s.dry_ratio!=null)chips.push(['量',`${dried?'量縮到':'未量縮'} ${Math.round(s.dry_ratio*100)}%`,green]);
  if(at>=0)chips.push(['突',`${s.breakout_volume_confirmed?'帶量突破':'突破量不足'} ${fmt(s.breakout_ratio,1)}倍`,gold]);
  if(at>=offset){svg+=`<circle opacity="${shade('突')}" cx="${x(at)}" cy="${vy(all[at].volume)}" r="3" fill="${gold}"/>`;dots+=dot('突',x(at),y(all[at].low),gold,false);}
  const tag=(t,v,yy,c)=>`<g class="ps-chart-key"><rect x="${R+2}" y="${yy-10}" width="${PAD-3}" height="20" rx="4" fill="${c}"/><text x="${R+2+(PAD-3)/2}" y="${yy+4}" text-anchor="middle" style="fill:#fff">${t} ${fmt(v,v<100?2:v<1000?1:0)}</text></g>`;
  svg+=tag('買',s.pivot,py,gold)+tag('失',s.stop,fy,rose);
 }
 $('#psMarks').innerHTML=chips.map(([k,t,c])=>`<button type="button" data-ps-mark="${k}" aria-pressed="${focusMark===k}"><i style="background:${c}">${k}</i>${esc(t)}</button>`).join('');
 const told=focusMark===null?[]:s.steps.filter(t=>t.mark===focusMark);
 $('#psMarkNote').textContent=told.length?told.map(t=>t.title+'：'+t.body).join('；'):overlays?'點編號看說明，點K棒看當日量價。':'點K棒看當日量價。';
 svg+=`<text x="${R+5}" y="${VT+10}" opacity=".65">成交量</text><text x="${R+5}" y="${VT+24}" opacity=".65">灰:50均</text>`;
 const ticks=narrow&&!range?3:Math.max(3,Math.floor(W/170));
 for(let k=0;k<ticks;k++){const i=offset+Math.round((N-1)*k/(ticks-1));svg+=`<text x="${x(i)}" y="${H-9}" text-anchor="${k===0?'start':k===ticks-1?'end':'middle'}" opacity=".75">${all[i].time.slice(2)}</text>`;}
 for(let k=0;k<N;k++)svg+=`<rect data-bar="${offset+k}" x="${x(offset+k)-step/2}" y="${T}" width="${step}" height="${V-T}" fill="transparent"/>`;
 svg+=dots;
 const node=$('#psChart');node.setAttribute('viewBox',`0 0 ${W} ${H}`);node.setAttribute('width',W);node.setAttribute('height',H);node.innerHTML=svg;readout(activeBar);if(lastRange!==range+s.id){box.scrollLeft=W;lastRange=range+s.id;}
}
let lastRange='';
function readout(i){if(!chartDoc)return;activeBar=Math.min(chartDoc.bars.length-1,Math.max(0,i));const b=chartDoc.bars[activeBar];$('#psReadout').textContent=`${b.time.slice(5).replace('-','/')} 開${fmt(b.open)} 高${fmt(b.high)} 低${fmt(b.low)} 收${fmt(b.close)} ${fmt(b.volume/1000,0)}張`;}
root.addEventListener('click',e=>{const mk=e.target.closest('[data-ps-mark]');if(mk){const v=mk.dataset.psMark,k=/^\d$/.test(v)?Number(v):v;focusMark=focusMark===k?null:k;const keep=mk.tagName==='BUTTON';drawChart();if(keep)root.querySelector(`#psMarks [data-ps-mark="${v}"]`)?.focus({preventScroll:true});return;}const kind=e.target.closest('[data-ps-kind]');if(kind){selected=model.items.find(i=>i.id===kind.dataset.psKind);renderDetail();return;}const tab=e.target.closest('[data-ps-bucket]');if(tab){bucket=tab.dataset.psBucket;$('#psDetail').hidden=true;renderList();return;}const card=e.target.closest('[data-ps-id]');if(card){select(card.dataset.psId);return;}if(e.target.closest('#psReload')){load();return;}if(e.target.closest('#psClose')){$('#psDetail').hidden=true;const back=siblings(selected).map(i=>root.querySelector(`[data-ps-id="${i.id}"]`)).find(Boolean);back?.scrollIntoView({block:'center'});back?.focus({preventScroll:true});return;}const candle=e.target.closest('[data-bar]');if(candle)readout(Number(candle.dataset.bar));});
root.addEventListener('change',e=>{if(['psPattern','psMarket','psState'].includes(e.target.id))renderList();if(['psOverlay','psMA50','psMA150','psMA200','psRange'].includes(e.target.id)){range=Number($('#psRange').value);drawChart();}});
$('#psSearch').addEventListener('input',renderList);
root.addEventListener('keydown',e=>{if(e.target.closest('.ps-chart-scroll')&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();readout(activeBar+(e.key==='ArrowRight'?1:-1));}});
let lastWidth=0;window.addEventListener('resize',()=>{const w=root.clientWidth;if(w!==lastWidth&&chartDoc&&!$('#psDetail').hidden&&$('#psChart')){lastWidth=w;drawChart();}});
const page=document.getElementById('patterns');new MutationObserver(()=>{if(page.classList.contains('active')&&!loaded)load();}).observe(page,{attributes:true,attributeFilter:['class']});
if(page.classList.contains('active'))load();
})();
