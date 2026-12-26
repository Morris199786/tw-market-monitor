/* Independent screen; chart overlays are supplied by the same detector as selection. */
(()=>{'use strict';
const root=document.getElementById('patternScreenRoot');if(!root)return;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(x,d=2)=>Number.isFinite(x)?x.toLocaleString('zh-TW',{maximumFractionDigits:d}):'—';
const names={forming:'形成中',near:'接近買點',breakout:'突破已確認',unconfirmed:'突破待量能確認',failed:'近期突破失敗'};
let model=null,selected=null,chartDoc=null,range=0,activeBar=-1,request=0,loaded=false,bucket='qualified';
root.innerHTML=`<div class="ps-header"><div><div class="ps-eyebrow">PATTERN LAB</div><h1>型態選股</h1><p>符合條件與形成中觀察分開顯示，各最多10家、不設下限。觀察名單不是推薦。</p></div><span class="ps-badge">依《超級績效》六種型態</span></div><div id="psStatus" role="status">讀取掃描結果…</div><div id="psCoverage"></div><details class="ps-rules"><summary>辨識規則與資料範圍</summary><p>依 Mark Minervini《超級績效：金融怪傑交易之道》：先通過趨勢樣板八項（p.106），再找以下型態。</p><ul class="ps-rule-list"><li><b>VCP</b>：2–6次收縮，一次比一次小，右側量縮（p.239–248）</li><li><b>杯狀帶柄</b>：先前漲25%以上，杯深12–40%，柄在杯的上方（p.282–288）</li><li><b>3C（騙局）</b>：還沒回到杯口，先在中段停頓5–10%（p.286–290）</li><li><b>平坦底部</b>：橫向4–7週，深度15%以內（p.241、271）</li><li><b>強勢表現</b>：8週內漲100%以上，再整理12–30日、回檔不超過25%（p.297–298）</li><li><b>初選底部</b>：上市60日到一年左右的新股，第一個底部（p.302–304）</li></ul><p>書中沒有精確寫死的地方由程式自訂：後一次收縮不超過前一次的80%、突破量≥前50日均量1.5倍、近20日均成交金額≥1,000萬元。相對強度以全台股252日報酬百分位代替書中的IBD評等。</p><p>「符合條件」＝型態、量縮、帶量突破都通過；還缺一項就放在「形成中觀察」。這是形狀辨識，沒有驗證過勝率。</p><p id="psBasis"></p></details><div class="ps-buckets" role="group" aria-label="選擇型態名單"><button type="button" id="psQualifiedTab" data-ps-bucket="qualified" aria-pressed="true">符合條件</button><button type="button" id="psObservationTab" data-ps-bucket="observation" aria-pressed="false">形成中觀察</button></div><p id="psBucketNote" class="ps-note"></p><div class="ps-controls"><input id="psSearch" type="search" placeholder="搜尋股票名稱或代號" aria-label="搜尋型態股票"><select id="psPattern" aria-label="篩選型態"><option value="">全部型態</option><option value="vcp">VCP</option><option value="cup">杯狀帶柄</option><option value="cheat">3C（騙局）</option><option value="flat">平坦底部</option><option value="power">強勢表現</option><option value="ipo">初選底部</option></select><select id="psMarket" aria-label="篩選市場"><option value="">上市＋上櫃</option><option value="twse">上市</option><option value="tpex">上櫃</option></select><select id="psState" aria-label="篩選狀態"><option value="">全部狀態</option>${Object.entries(names).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select><button class="ps-small-btn" id="psReload">重新載入</button></div><section id="psDetail" class="ps-detail" hidden aria-label="型態K線詳情"></section><p id="psCount" class="ps-note"></p><div id="psResults" class="ps-grid"></div>`;
const $=s=>root.querySelector(s);
async function json(path){const r=await fetch(path,{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json();}
async function load(){
 const ticket=++request;$('#psReload').disabled=true;
 try{const m=await json('./data/pattern_screen.json');if(ticket!==request)return;
  if(m.schema!==1||!Array.isArray(m.items)||!m.coverage)throw Error('資料格式不符');
  model=m;if(!loaded&&!m.coverage.candidate_stocks&&m.coverage.observation_stocks)bucket='observation';loaded=true;const c=m.coverage;
  $('#psStatus').textContent=`行情截至 ${m.as_of} · 掃描 ${m.generated_at.replace('T',' ').slice(0,16)} · ${c.complete_history?'歷史覆蓋完整':'少數公司缺資料'} · 可判讀 ${fmt(c.eligible,0)} 家中有 ${fmt(c.qualified_matches??c.candidate_stocks,0)} 家符合條件`;
  $('#psCoverage').innerHTML=`<div class="ps-coverage">${[[c.registered,'上市櫃股票池'],[c.eligible,'可完整判讀'],[c.trend_pass,'趨勢樣板通過'],[c.candidate_stocks,'符合條件'],[c.observation_stocks??0,'觀察公司']].map(([n,l])=>`<div><strong>${fmt(n,0)}</strong><span>${l}</span></div>`).join('')}</div><p class="ps-note ps-warning">${esc(Object.entries(c.excluded).map(([k,v])=>({missing_history:'尚無歷史',stale_history:'行情非當日',short_history:'歷史不足',price_discontinuity:'價格不連續待核對',invalid_history:'歷史異常'}[k]||k)+' '+v+' 家').join(' · ')||'所有公司均具足夠當日資料')}。缺資料不會當作「沒有型態」。</p>`;
  $('#psBasis').textContent=m.price_note;selected=null;$('#psDetail').hidden=true;renderList();
 }catch(e){if(ticket!==request)return;$('#psStatus').textContent=(model?'更新失敗，顯示上次行情 '+model.as_of:'暫時無法取得掃描資料')+'。請重新整理此頁資料。';}
 finally{if(ticket===request)$('#psReload').disabled=false;}
}
function renderList(){if(!model)return;const q=$('#psSearch').value.trim().toLowerCase();const items=model.items.filter(s=>(s.bucket||'qualified')===bucket&&(!q||(s.ticker+s.name).toLowerCase().includes(q))&&(!$('#psPattern').value||s.pattern===$('#psPattern').value)&&(!$('#psMarket').value||s.market===$('#psMarket').value)&&(!$('#psState').value||s.status===$('#psState').value));
 $('#psQualifiedTab').textContent='符合條件 '+(model.coverage.candidate_stocks??0)+' 家';
 $('#psObservationTab').textContent='形成中觀察 '+(model.coverage.observation_stocks??0)+' 家';
 for(const tab of root.querySelectorAll('[data-ps-bucket]'))tab.setAttribute('aria-pressed',String(tab.dataset.psBucket===bucket));
 $('#psBucketNote').textContent=bucket==='qualified'?'型態、量縮、帶量突破都通過。已漲離樞紐過遠的會標示，不宜追價。':'僅供觀察、不是推薦：趨勢與形狀通過，仍缺量縮、價格突破或突破量能。流動性與資料品質條件不放寬。';
 $('#psCount').textContent=`${new Set(items.map(s=>s.ticker)).size} 家公司 · ${items.length} 個型態 · 點選卡片核對 K 線標註`;
 $('#psResults').innerHTML=items.length?items.map(s=>`<button class="ps-card" data-ps-id="${esc(s.id)}" aria-label="查看 ${esc(s.ticker+' '+s.name+' '+s.label)} 型態K線"><div class="ps-card-head"><h3>${esc(s.name)}<small>${esc(s.ticker)}</small></h3><span class="ps-state ps-state-${esc(s.status)}">${esc(names[s.status])}</span></div><p class="ps-note"><b>${esc(s.label)}</b> · ${s.market==='twse'?'上市':'上櫃'} · ${s.sessions} 個交易日</p>${bucket==='observation'?`<p class="ps-watch-note">待確認：${esc((s.pending_reasons||[]).join("；"))}</p>`:""}${s.extended?'<p class="ps-watch-note">已漲離樞紐超過5%，此時進場屬於追價</p>':''}<div class="ps-metrics"><div><small>樞紐價</small><strong>${fmt(s.pivot)}</strong></div><div><small>距樞紐</small><strong>${s.distance_pct>0?'+':''}${fmt(s.distance_pct)}%</strong></div><div><small>近一年漲幅百分位</small><strong>${s.rs==null?'新上市':fmt(s.rs,0)}</strong></div></div></button>`).join(''):`<div class="ps-empty">${bucket==='qualified'?"目前沒有完整通過的股票，不湊名單。可切到形成中觀察核對待確認的結構。":"目前沒有符合觀察條件的股票。"}未取得足夠行情的公司不列入判讀。</div>`;
}
async function select(id){const s=model?.items.find(s=>s.id===id);if(!s)return;selected=s;const ticket=++request;const d=$('#psDetail');d.hidden=false;d.innerHTML='<p role="status">載入 '+esc(s.name)+' 的型態 K 線…</p>';d.scrollIntoView({behavior:'smooth',block:'start'});
 try{if(!/^data\/pattern_charts\/\d{4}\.json$/.test(s.chart_path))throw Error('圖表路徑無效');const doc=await json('./'+s.chart_path);if(ticket!==request)return;
 if(doc.ticker!==s.ticker||doc.as_of!==s.as_of||!Array.isArray(doc.bars))throw Error('掃描結果與圖表日期不一致，請重新掃描');
 chartDoc=doc;activeBar=doc.bars.length-1;renderDetail();
 }catch(e){if(ticket===request)d.innerHTML=`<p role="alert">K 線暫時無法顯示：${esc(e.message)}</p><button class="ps-small-btn" data-ps-id="${esc(s.id)}">重試</button>`;}
}
const circled='①②③④⑤⑥';
const badge=m=>typeof m==='number'?circled[m-1]:m;
function stepList(s){
 return '<ol class="ps-steps" aria-label="為什麼符合">'+s.steps.map(t=>`<li class="${t.passed?'':'ps-step-wait'}"><span class="ps-step-mark">${t.mark?badge(t.mark):t.passed?'✓':'○'}</span><div><strong>${esc(t.title)}</strong><p>${esc(t.body)}</p><small>書：${esc(t.book)}（p.${esc(t.page)}）</small></div></li>`).join('')+'</ol>';
}
function renderDetail(){const s=selected,d=$('#psDetail');d.innerHTML=`<div class="ps-detail-head"><div><button type="button" class="ps-small-btn" id="psClose">← 回篩選結果</button><h2>${esc(s.name)} <small>${esc(s.ticker)}</small></h2><span class="ps-state ps-state-${esc(s.status)}">${esc(names[s.status])}</span></div><span data-stock-nav-code="${esc(s.ticker)}" data-stock-nav-name="${esc(s.name)}"></span></div><p class="ps-note"><b>${esc(s.label)}</b> · ${s.start_date} 至 ${s.end_date} · 收盤 ${fmt(s.price)}（${s.as_of}）</p><div class="ps-toolbar"><label>範圍<select id="psRange"><option value="0">整個型態</option><option value="80">近80日</option><option value="160">近160日</option><option value="260">近260日</option></select></label><label><input type="checkbox" id="psOverlay" checked>型態註解</label><label><input type="checkbox" id="psMA50" checked>MA50</label><label><input type="checkbox" id="psMA150">MA150</label><label><input type="checkbox" id="psMA200">MA200</label></div><div id="psReadout" class="ps-readout" aria-live="polite"></div><div class="ps-chart-scroll" tabindex="0" aria-label="K線；左右方向鍵逐日查看"><svg id="psChart" class="ps-chart" role="img"></svg></div><p class="ps-note">圖上的編號對應下方說明。點K棒可看當日量價。紅漲綠跌。</p><h3 class="ps-why">${s.bucket==='observation'?'哪些符合、還缺什麼':'為什麼符合'+esc(s.label)}</h3>${stepList(s)}<details class="ps-rules"><summary>${s.trend.length===8?'趨勢樣板八項明細':'趨勢條件明細'}</summary><ul>${s.trend.map(c=>`<li>${c.passed?'✓':'○'} ${esc(c.label)} <small>（${fmt(c.value)} / 參考 ${fmt(c.reference)}）</small></li>`).join('')}</ul><p>${esc(s.stop_label)} ${fmt(s.stop)}：跌破代表型態失效，不是系統建議的停損價。</p></details>`;
 $('#psRange').value=String(range);drawChart();
}
function drawChart(){if(!chartDoc||!selected)return;const s=selected,all=chartDoc.bars,box=$('#psDetail .ps-chart-scroll');
 const offset=range?Math.max(0,all.length-range):Math.max(0,Math.min(s.start-Math.max(12,Math.round((all.length-s.start)*.25)),all.length-50));
 const bars=all.slice(offset),N=bars.length,room=Math.max(320,box.clientWidth-2),L=8,PAD=62,W=range?Math.max(room,N*7+L+PAD):room,narrow=W<520,H=narrow?430:480,R=W-PAD,T=34,B=H-138,VT=H-104,V=H-28,step=(R-L)/(N||1);
 const x=i=>L+(i-offset+.5)*step,ma=(i,n)=>i+1<n?null:all.slice(i-n+1,i+1).reduce((a,b)=>a+b.close,0)/n,overlays=$('#psOverlay').checked;
 const included=bars.flatMap(b=>[b.high,b.low]),ns=[50,150,200].filter(n=>$('#psMA'+n).checked);
 if(overlays)included.push(s.pivot,s.stop);
 const low=Math.min(...included),high=Math.max(...included),pad=(high-low||high*.05)*.13,y=v=>T+(high+pad-v)/(high-low+2*pad)*(B-T);
 const volAvg=i=>{const p=all.slice(Math.max(0,i-49),i+1);return p.reduce((a,b)=>a+b.volume,0)/p.length;},vmax=Math.max(...bars.map(b=>b.volume),1),vy=v=>V-v/vmax*(V-VT);
 const blue='#3f74b5',gold='#a8741a',rose='#a34f72',dried=s.conditions.some(c=>c.label==='右側量縮'&&c.passed),green=dried?'#2b8067':gold;
 let svg=`<title>${esc(s.name+' '+s.label+' K線與型態註解')}</title><desc>${esc(s.steps.map(t=>t.title).join('；'))}</desc><defs><clipPath id="psPlot"><rect x="${L}" y="0" width="${R-L}" height="${H}"/></clipPath></defs>`;
 for(let j=0;j<5;j++){const p=low+(high-low)*j/4;svg+=`<path d="M${L},${y(p)}H${R}" stroke="currentColor" opacity=".1"/><text x="${R+5}" y="${y(p)+4}" opacity=".65">${fmt(p,p<100?2:0)}</text>`;}
 const inside=m=>m.b>=offset;
 if(overlays){svg+='<g clip-path="url(#psPlot)">';for(const m of s.marks.filter(inside))if(m.type==='box')svg+=`<rect x="${x(m.a)-step/2}" y="${y(m.high)}" width="${(m.b-m.a+1)*step}" height="${Math.max(2,y(m.low)-y(m.high))}" fill="${blue}" fill-opacity=".13" stroke="${blue}" stroke-dasharray="5 3"/>`;
  svg+=`<rect x="${x(s.dry_start)-step/2}" y="${VT-4}" width="${(s.end-s.dry_start+1)*step}" height="${V-VT+4}" fill="${green}" fill-opacity=".16"/></g>`;}
 for(let k=0;k<N;k++){const b=bars[k],xx=x(offset+k),color=b.close>=b.open?'#c44459':'#22876d',w=Math.max(1,step*.62);svg+=`<path d="M${xx},${y(b.high)}V${y(b.low)}" stroke="${color}"/><rect x="${xx-w/2}" y="${y(Math.max(b.open,b.close))}" width="${w}" height="${Math.max(1,Math.abs(y(b.open)-y(b.close)))}" fill="${color}"/><rect x="${xx-w/2}" y="${vy(b.volume)}" width="${w}" height="${V-vy(b.volume)}" fill="${color}" opacity=".7"/>`;}
 svg+=`<polyline points="${bars.map((b,k)=>`${x(offset+k)},${vy(volAvg(offset+k))}`).join(' ')}" fill="none" stroke="#7d8898" stroke-width="1.3"/>`;
 svg+='<g clip-path="url(#psPlot)">';
 for(const n of ns){const color={50:'#d1a03d',150:'#a675ac',200:'#579aab'}[n];svg+=`<polyline points="${bars.map((b,k)=>{const v=ma(offset+k,n);return v===null||v<low-pad||v>high+pad?'':`${x(offset+k)},${y(v)}`;}).filter(Boolean).join(' ')}" fill="none" stroke="${color}" stroke-width="1.4"/>`;}
 svg+='</g>';
 const used=[],size=narrow?11.5:12.5;
 const width=t=>[...t].reduce((a,c)=>a+(c.charCodeAt(0)>255?size:size*.6),0)+12;
 // 標籤放在離目標最近、又最少蓋到K棒的位置，離遠了就畫引線。
 const sticks=bars.map((b,k)=>[x(offset+k)-step/2,y(b.high),x(offset+k)+step/2,y(b.low)]);
 const hit=(p,q)=>Math.max(0,Math.min(p[2],q[2])-Math.max(p[0],q[0]))*Math.max(0,Math.min(p[3],q[3])-Math.max(p[1],q[1]));
 function label(text,cx,cy,color,up){const w=width(text),h=size+9;let best=null;
  for(let top=2;top+h<=B+22;top+=7)for(let left=L;left<=R-w;left+=9){const q=[left,top,left+w,top+h];
   if(used.some(u=>hit([q[0]-3,q[1]-3,q[2]+3,q[3]+3],u)))continue;
   const mx=Math.min(q[2],Math.max(q[0],cx)),my=Math.min(q[3],Math.max(q[1],cy)),gap=Math.hypot(mx-cx,my-cy);
   const cost=gap+Math.abs(left+w/2-cx)*.25+sticks.reduce((t,k)=>t+hit(q,k),0)*.35+(gap<6?30:0)+((up?q[1]>cy:q[3]<cy)?25:0);
   if(!best||cost<best.cost)best={q,mx,my,gap,cost};}
  if(!best)return '';const q=best.q;used.push(q);
  return `<g class="ps-chart-key">${best.gap>14?`<path d="M${cx},${cy}L${best.mx},${best.my}" stroke="${color}" stroke-dasharray="2 3"/>`:''}<rect x="${q[0]}" y="${q[1]}" width="${w}" height="${h}" rx="5" fill="var(--ps-card)" fill-opacity=".94" stroke="${color}"/><text x="${q[0]+w/2}" y="${q[1]+h-6.5}" text-anchor="middle" style="fill:${color};font-size:${size}px!important">${esc(text)}</text></g>`;}
 if(overlays){let labels='';const from=Math.max(L,x(Math.max(offset,s.pivot_at)));
  svg+=`<path d="M${from},${y(s.pivot)}H${R}" stroke="${gold}" stroke-width="1.6" stroke-dasharray="7 4"/><path d="M${from},${y(s.stop)}H${R}" stroke="${rose}" stroke-width="1.2" stroke-dasharray="3 4"/>`;
  const at=s.breakout_date?all.findIndex(b=>b.time===s.breakout_date):-1;
  if(at>=offset){const b=all[at],up=y(b.low)+5;svg+=`<path d="M${x(at)},${up}l-6,10h12z" fill="${gold}"/><circle cx="${x(at)}" cy="${vy(b.volume)}" r="3.5" fill="${gold}"/>`;labels+=label(`突 ${s.breakout_volume_confirmed?'帶量突破':'突破但量不足'} ${fmt(s.breakout_ratio,1)}倍`,x(at),up+8,gold,false);}
  svg+='<g clip-path="url(#psPlot)">';
  for(const m of s.marks.filter(inside)){const tag=badge(m.n)+' '+m.text;
   if(m.type==='leg'){svg+=`<path d="M${x(m.a)},${y(m.ap)}L${x(m.b)},${y(m.bp)}" stroke="${blue}" stroke-width="2.2"/><circle cx="${x(m.a)}" cy="${y(m.ap)}" r="3.2" fill="${blue}"/><circle cx="${x(m.b)}" cy="${y(m.bp)}" r="3.2" fill="${blue}"/>`;labels+=label(tag,x(m.b),y(m.bp),blue,!!m.up);}
   else if(m.type==='arc'){const xa=x(m.a),xm=x(m.m),xb=x(m.b),ya=y(m.ap),ym=y(m.mp),yb=y(m.bp);svg+=`<path d="M${xa},${ya}C${xa+(xm-xa)*.25},${ym} ${xa+(xm-xa)*.6},${ym} ${xm},${ym}C${xm+(xb-xm)*.4},${ym} ${xm+(xb-xm)*.75},${ym} ${xb},${yb}" fill="none" stroke="${blue}" stroke-width="2.4"/>`;labels+=label(tag,xm,ym,blue,false);}
   else labels+=label(tag,x((Math.max(offset,m.a)+m.b)/2),y(m.low),blue,false);}
  svg+='</g>'+labels;
  const py=y(s.pivot),fy=Math.max(y(s.stop),py+21),tag=(t,v,yy,c)=>`<g class="ps-chart-key"><rect x="${R+2}" y="${yy-10}" width="${PAD-3}" height="20" rx="4" fill="${c}"/><text x="${R+2+(PAD-3)/2}" y="${yy+4}" text-anchor="middle" style="fill:#fff">${t} ${fmt(v,v<100?2:v<1000?1:0)}</text></g>`;
  svg+=tag('樞',s.pivot,py,gold)+tag('失',s.stop,fy,rose);
  if(s.dry_ratio!=null){const t=`量 ${dried?'量縮':'未量縮'}，50日均量的${Math.round(s.dry_ratio*100)}%`,w=width(t),px=Math.min(R-w,Math.max(L,x((s.dry_start+s.end)/2)-w/2));svg+=`<g class="ps-chart-key"><rect x="${px}" y="${VT-24}" width="${w}" height="19" rx="5" fill="var(--ps-card)" stroke="${green}"/><text x="${px+w/2}" y="${VT-10.5}" text-anchor="middle" style="fill:${green}">${t}</text></g>`;}
 }
 svg+=`<text x="${R+5}" y="${VT+10}" opacity=".65">成交量</text><text x="${R+5}" y="${VT+24}" opacity=".65">灰:50均</text>`;
 const ticks=narrow&&!range?3:Math.max(3,Math.floor(W/170));
 for(let k=0;k<ticks;k++){const i=offset+Math.round((N-1)*k/(ticks-1));svg+=`<text x="${x(i)}" y="${H-9}" text-anchor="${k===0?'start':k===ticks-1?'end':'middle'}" opacity=".75">${all[i].time.slice(2)}</text>`;}
 for(let k=0;k<N;k++)svg+=`<rect data-bar="${offset+k}" x="${x(offset+k)-step/2}" y="${T}" width="${step}" height="${V-T}" fill="transparent"/>`;
 const node=$('#psChart');node.setAttribute('viewBox',`0 0 ${W} ${H}`);node.setAttribute('width',W);node.setAttribute('height',H);node.innerHTML=svg;readout(activeBar);box.scrollLeft=W;
}
function readout(i){if(!chartDoc)return;activeBar=Math.min(chartDoc.bars.length-1,Math.max(0,i));const b=chartDoc.bars[activeBar];$('#psReadout').textContent=`${b.time}　開 ${fmt(b.open)}　高 ${fmt(b.high)}　低 ${fmt(b.low)}　收 ${fmt(b.close)}　量 ${fmt(b.volume,0)} 股`;}
root.addEventListener('click',e=>{const tab=e.target.closest('[data-ps-bucket]');if(tab){bucket=tab.dataset.psBucket;$('#psDetail').hidden=true;renderList();return;}const card=e.target.closest('[data-ps-id]');if(card){select(card.dataset.psId);return;}if(e.target.closest('#psReload')){load();return;}if(e.target.closest('#psClose')){$('#psDetail').hidden=true;root.querySelector(`[data-ps-id="${selected.id}"]`)?.focus();return;}const candle=e.target.closest('[data-bar]');if(candle)readout(Number(candle.dataset.bar));});
root.addEventListener('change',e=>{if(['psPattern','psMarket','psState'].includes(e.target.id))renderList();if(['psOverlay','psMA50','psMA150','psMA200','psRange'].includes(e.target.id)){range=Number($('#psRange').value);drawChart();}});
$('#psSearch').addEventListener('input',renderList);
root.addEventListener('keydown',e=>{if(e.target.closest('.ps-chart-scroll')&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();readout(activeBar+(e.key==='ArrowRight'?1:-1));}});
let lastWidth=0;window.addEventListener('resize',()=>{const w=root.clientWidth;if(w!==lastWidth&&chartDoc&&!$('#psDetail').hidden&&$('#psChart')){lastWidth=w;drawChart();}});
const page=document.getElementById('patterns');new MutationObserver(()=>{if(page.classList.contains('active')&&!loaded)load();}).observe(page,{attributes:true,attributeFilter:['class']});
if(page.classList.contains('active'))load();
})();
