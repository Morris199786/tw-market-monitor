/* M7 forward portfolio. Historical backtest never enters the live ledger. */
(()=>{'use strict';
let live=null,history=null,bench=null,tab='hold',pending=null,scale='linear';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>(Number(n||0)/10000).toLocaleString('zh-TW',{maximumFractionDigits:2})+'萬';
const price=n=>Number(n||0).toLocaleString('zh-TW',{maximumFractionDigits:2})+'元';
const pct=n=>Number.isFinite(n)?n.toFixed(2)+'%':'—';
const tone=n=>n>0?'m7-up':n<0?'m7-down':'';
const get=async path=>{const r=await fetch(path,{cache:'no-cache'});if(!r.ok)throw Error(path);return r.json()};
const metric=(k,v,sub='')=>'<div class="m7-metric"><small>'+k+'</small><strong>'+v+'</strong><small>'+sub+'</small></div>';
const table=(head,rows)=>'<div class="m7-table"><table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';

const info=(label,description)=>'<span class="m7-info-wrap">'+label+' <button type="button" class="m7-info" aria-label="'+esc(label+' 說明')+'" aria-expanded="false" data-m7-info="'+esc(description)+'">!</button></span>';
function compare(a, historical=false){
 const rows=bench?.rows||[],start=a.start,end=a.date;
 const base=historical?rows.filter(x=>x.date<start).at(-1):rows.find(x=>x.date===start);
 if(!base)return '<p class="m7-muted">同期指數資料尚未載入。</p>';
 const byDate=new Map(rows.map(r=>[r.date,r]));
 const points=[{date:base.date,m7:0,taiex:0,otc:0},...(a.curve||[]).filter(p=>p.date>base.date&&p.date<=end).map(p=>{const b=byDate.get(p.date);return {date:p.date,m7:(p.equity/a.initial-1)*100,taiex:b?.taiex>0?(b.taiex/base.taiex-1)*100:null,otc:b?.otc>0?(b.otc/base.otc-1)*100:null}})];
 const keys=['m7','taiex','otc'],names=['M7策略','加權指數','櫃買指數'],colors=['#397cda','#d09032','#15968a'];
 const last=points.at(-1),summary='<div class="m7-compare-kpis">'+keys.map((k,i)=>'<div><span style="color:'+colors[i]+'">●</span> '+names[i]+'<strong>'+pct(last[k])+'</strong></div>').join('')+'</div>';
 if(points.length<2)return '<div class="m7-compare"><h3>'+(historical?'歷史同期績效':'正式帳戶同期績效')+'</h3>'+summary+'<p class="m7-muted">基準 '+esc(base.date)+' 收盤 · 等待首個交易日結算</p></div>';
 const W=640,H=265,L=62,R=12,T=12,B=34;
 const transform=v=>scale==='log'?Math.log1p(v/100):v;
 const inv=v=>scale==='log'?Math.expm1(v)*100:v;
 const values=points.flatMap(p=>keys.map(k=>p[k])).filter(v=>Number.isFinite(v)&&(scale!=='log'||v>-100)).map(transform);
 let min=Math.min(0,...values),max=Math.max(0,...values);if(max===min)max=min+1;
 const x=i=>L+i/(points.length-1)*(W-L-R),y=v=>T+(max-transform(v))/(max-min)*(H-T-B);
 let svg='<svg class="m7-chart" viewBox="0 0 640 265" role="img" aria-label="M7、加權指數、櫃買指數累積報酬折線圖">';
 for(let i=0;i<=4;i++){const v=min+(max-min)*i/4,yy=T+(max-v)/(max-min)*(H-T-B);svg+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+yy+'" y2="'+yy+'" class="m7-gridline"/><text x="'+(L-7)+'" y="'+(yy+4)+'" text-anchor="end">'+inv(v).toFixed(0)+'%</text>'}
 keys.forEach((k,j)=>{let path='',open=false;points.forEach((p,i)=>{const v=p[k];if(!Number.isFinite(v)||(scale==='log'&&v<=-100)){open=false;return}path+=(open?'L':'M')+x(i).toFixed(2)+' '+y(v).toFixed(2)+' ';open=true});svg+='<path d="'+path+'" fill="none" stroke="'+colors[j]+'" stroke-width="'+(j===0?2.8:1.8)+'" vector-effect="non-scaling-stroke"/>'});
 for(const i of [...new Set([0,Math.floor((points.length-1)/2),points.length-1])])svg+='<text x="'+x(i)+'" y="'+(H-9)+'" text-anchor="'+(i===0?'start':i===points.length-1?'end':'middle')+'">'+esc(points[i].date)+'</text>';
 svg+='<line id="m7-cross" y1="'+T+'" y2="'+(H-B)+'" stroke="currentColor" stroke-dasharray="3 4" visibility="hidden"/></svg>';
 return '<div class="m7-compare"><div class="m7-compare-head"><h3>'+(historical?'歷史同期績效':'正式帳戶同期績效')+'</h3><button class="m7-scale" data-m7-scale>'+ (scale==='linear'?'切換對數':'切換線性')+'</button></div>'+summary+svg+'<div class="m7-chart-readout" aria-live="polite">拖曳或點擊圖表查看每日報酬</div><p class="m7-muted">基準日 '+esc(base.date)+' · 截至 '+esc(end)+' · 指數為價格報酬，不含股息。</p></div>';
}
function draw(){
 const root=document.getElementById('aiPortfolioRoot');if(!root||!live)return;
 const a=live,n=a.next_decision||{},positions=a.positions||[],candidates=n.candidates||a.initial_candidates||[],ret=(a.equity/a.initial-1)*100;
 const cash=a.cash||0,debt=a.debt||0,mv=a.stock_value||0,actual=a.exposure||0;
 const kpis=metric('帳戶淨值',money(a.equity),'初始 '+money(a.initial))+metric('累積淨報酬','<span class="'+tone(ret)+'">'+pct(ret)+'</span>','自 '+a.start)+metric('剩餘現金',money(cash),'占淨值 '+pct(cash/a.equity*100))+metric('股票市值',money(mv),'實際水位 '+pct(actual))+metric('融資本金',money(debt),'維持率 '+pct(a.maintenance))+metric('下次目標水位',pct(n.target),n.defensive?'防禦模式':'動態配置');
 let body='';
 if(tab==='hold')body='<h3>目前持股 <span class="m7-muted">'+positions.length+' / 5</span></h3>'+(positions.length?table(['股票','成交成本','收盤價','市值','融資本金'],positions.map(p=>[esc(p.ticker+' '+p.name),price(p.entry_adjusted),price(p.mark),money(p.shares*p.mark),money(p.principal)])):'<p class="m7-empty">尚未建倉。首批名單於下一交易日開盤模擬成交。</p>')+'<h3>帳務結構</h3>'+table(['項目','金額'],[['現金',money(cash)],['股票市值',money(mv)],[info('尚未入帳股利','已取得但尚未發放的現金股利與股票股利價值。'),money(a.receivables)],['融資本金',money(debt)],[info('未支付融資利息','目前持倉已產生、尚未結清的融資利息，已從帳戶淨值扣除。'),money(a.accrued)],['累計融資利息（含未支付）',money(a.interest_total)]]);
 if(tab==='plan'){
  const desired=new Set(candidates.map(p=>p.ticker)),held=new Set(positions.map(p=>p.ticker)),goal=Number.isFinite(n.target)?n.target/100:null;
  const sells=positions.filter(p=>!desired.has(p.ticker)),keep=positions.filter(p=>desired.has(p.ticker));
  const saleValue=sells.reduce((sum,p)=>sum+p.shares*p.mark,0);
  let eq=a.equity,available=cash+ sells.reduce((sum,p)=>{const g=p.shares*p.mark;return sum+g-Math.max(20,g*.000399)-g*.003-p.principal-p.accrued},0);
  eq-=sells.reduce((sum,p)=>{const g=p.shares*p.mark;return sum+Math.max(20,g*.000399)+g*.003},0);
  let remain=keep.reduce((sum,p)=>sum+p.shares*p.mark,0),trim=goal!==null&&n.score>=55&&remain>eq*(goal+.4)?Math.max(0,1-eq*goal/remain):0;
  const trims=keep.filter(p=>trim>0).map(p=>({p,g:p.shares*p.mark*trim}));
  for(const {p,g} of trims){const cost=Math.max(20,g*.000399)+g*.003;available+=g-cost-(p.principal+p.accrued)*trim;eq-=cost;remain-=g}
  const newcomers=candidates.filter(p=>!held.has(p.ticker)).slice(0,Math.max(0,5-keep.length));
  let hi=goal===null||!newcomers.length?0:Math.max(0,Math.min(eq*goal/5,(eq*goal-remain)/newcomers.length,(2.5*eq-remain)/(1+2.5*.000399)/newcomers.length)),lo=0;
  for(let i=0;i<40;i++){const mid=(lo+hi)/2;if(newcomers.length*(mid*.4+Math.max(20,mid*.000399))<=available)lo=mid;else hi=mid}
  const buy=lo<.01?0:lo,total=buy*newcomers.length;
  body='<h3>下一交易日交易計畫</h3><p class="m7-muted">訊號日 '+esc(n.signal_date||a.start)+' · 風險分數 '+(Number.isFinite(n.score)?n.score.toFixed(2):'—')+' · '+(n.defensive?'防禦':'動態配置')+'</p><div class="m7-metrics">'+metric('預計買入',goal===null?'待確認':money(total))+metric('預計賣出／減碼',money(saleValue+trims.reduce((x,y)=>x+y.g,0)))+metric('新增自備款',money(total*.4))+metric('新增融資',money(total*.6))+metric('交易前現金',money(cash))+metric('預估交易後現金',goal===null?'待確認':money(available-total*.4-(buy>0?newcomers.length*Math.max(20,buy*.000399):0)))+'</div>'+table(['股票','強度','操作','預計金額'],[...sells.map(p=>[esc(p.ticker+' '+p.name),'—',(n.stopped||[]).includes(p.ticker)?'停損賣出':'換股賣出',money(p.shares*p.mark)]),...candidates.map(p=>[esc(p.ticker+' '+p.name),Number.isFinite(p.score)?p.score.toFixed(2):'—',held.has(p.ticker)?(trim?'減碼':'續抱'):'買入',held.has(p.ticker)?money((trims.find(x=>x.p.ticker===p.ticker)||{}).g||0):goal===null?'待確認':money(newcomers.some(x=>x.ticker===p.ticker)?buy:0)])])+'<p class="m7-muted">金額依訊號日收盤淨值及現金估算，不含買入手續費。實際成交依開盤價格、漲跌停、融資維持率及可用現金重新計算；舊股不補買。</p>';
 }
 if(tab==='trades')body='<h3>交易紀錄</h3>'+((a.journal||[]).length?table(['日期','股票','操作','成交金額','費稅','本金'],[...a.journal].reverse().map(x=>[esc(x.date),esc(x.ticker+' '+x.name),({buy:'買入',sell:'賣出',trim:'減碼'})[x.kind],money(x.gross),money(x.fee+x.tax),money(x.principal)])):'<p class="m7-empty">尚無交易。</p>');
 if(tab==='performance')body='<h3>正式帳戶逐日追蹤</h3><p class="m7-muted">自2026/12/04收盤起，按實際模擬成交逐日累積，與歷史回測完全獨立。</p>'+compare(a);
 if(tab==='history'){let h=history,m=h?.metrics;body='<h3>獨立歷史回測</h3><p class="m7-muted">與12/4開始的正式帳戶完全分開，不承接歷史持倉。</p>'+(m?'<div class="m7-metrics">'+metric('累積淨報酬',pct(m.ret))+metric('最大回撤',pct(m.dd))+metric('2025年',pct(m.year2025))+metric('2026年',pct(m.year2026))+'</div>'+compare(h,true)+table(['回測期間','股票池','初始資金'],[[esc(h.start+' ～ '+h.date),'308檔',money(h.initial)]])+table(['項目','數值'],[['交易費稅',money(m.fees)],['融資利息',money(m.interest)]])+'<details class="m7-rules"><summary>進階風險統計</summary>'+table(['指標','數值'],[[info('夏普比率（Sharpe）','衡量每承擔一單位報酬波動所獲得的報酬；此回測使用日報酬年化。'),m.sharpe.toFixed(3)],[info('卡瑪比率（Calmar）','年化報酬率除以最大回撤幅度，衡量相對下跌風險的報酬效率。'),m.calmar.toFixed(3)]])+'</details>':'<p>歷史資料尚未載入。</p>');}
 root.innerHTML='<div class="m7-head"><div><p>訊號 '+esc(a.date)+' · '+(a.status==='awaiting_first_open'?'等待首次開盤':'正式模擬運作')+'</p></div><a href="https://m7-strategy-guide.vercel.app/" target="_blank" rel="noopener">策略說明 ↗</a></div><div class="m7-metrics">'+kpis+'</div><div class="m7-forward-summary">'+(tab==='performance'?'':compare(a))+'</div><div class="m7-tabs" role="tablist">'+[['hold','持倉與帳務'],['plan','下次名單'],['trades','交易紀錄'],['performance','同期績效'],['history','歷史回測']].map(([id,label])=>'<button role="tab" aria-selected="'+(id===tab)+'" data-m7-tab="'+id+'">'+label+'</button>').join('')+'</div><div class="m7-panel">'+body+'</div><details class="m7-rules"><summary>M7交易規則</summary><p>股票池僅市場熱力圖；5、10、20日正報酬且勝過加權指數、距21日高點不超過12.5%，價格動能85%＋量能15%。最多5檔，跌出前五仍可依15日相對強度與距高點22.5%條件續抱；原始進場價下跌超過15%停損。</p><p>一般目標100%，低風險最高200%，風險≥70進入25%防禦；連續3日低於50才解除，每日目標上調最多25個百分點。分數≥55且曝險超過目標40個百分點時主動減碼。新建倉60%融資，手續費0.0399%最低20元、賣出稅0.3%、年息6.25%，零滑價。歷史績效不代表未來。</p></details>';
 root.querySelectorAll('[data-m7-info]').forEach(b=>b.onclick=()=>{const old=b.parentElement.querySelector('.m7-tip');root.querySelectorAll('.m7-tip').forEach(x=>x.remove());root.querySelectorAll('[data-m7-info]').forEach(x=>x.setAttribute('aria-expanded','false'));if(!old){const p=document.createElement('span');p.className='m7-tip';p.setAttribute('role','status');p.textContent=b.dataset.m7Info;b.parentElement.append(p);b.setAttribute('aria-expanded','true')}});
 root.querySelectorAll('[data-m7-scale]').forEach(b=>b.onclick=()=>{scale=scale==='linear'?'log':'linear';draw()});
 root.querySelectorAll('.m7-chart').forEach(chart=>{const obj=chart.closest('.m7-forward-summary')?live:tab==='history'?history:live,rr=bench.rows,base=tab==='history'?rr.filter(x=>x.date<obj.start).at(-1):rr.find(x=>x.date===obj.start),pts=[{date:base.date,equity:obj.initial},...(obj.curve||[]).filter(p=>p.date>base.date&&p.date<=obj.date)],map=new Map(rr.map(r=>[r.date,r]));const move=e=>{const rect=chart.getBoundingClientRect(),v=(e.clientX-rect.left)/rect.width*640,i=Math.max(0,Math.min(pts.length-1,Math.round((v-62)/566*(pts.length-1)))),p=pts[i],b=map.get(p.date),line=chart.querySelector('#m7-cross'),x=62+i/(pts.length-1)*566;line.setAttribute('x1',x);line.setAttribute('x2',x);line.setAttribute('visibility','visible');chart.parentElement.querySelector('.m7-chart-readout').textContent=p.date+' ｜ M7 '+pct((p.equity/obj.initial-1)*100)+' ｜ 加權 '+pct(b?.taiex>0?(b.taiex/base.taiex-1)*100:null)+' ｜ 櫃買 '+pct(b?.otc>0?(b.otc/base.otc-1)*100:null)};chart.addEventListener('pointermove',move);chart.addEventListener('pointerdown',move)});
 root.querySelectorAll('[data-m7-tab]').forEach(b=>b.onclick=async()=>{tab=b.dataset.m7Tab;if(tab==='history'&&!history){try{history=await get('./data/ai_m7_summary.json')}catch{}}if((tab==='history'||tab==='performance')&&!bench){try{bench=await get('./data/ai_m7_benchmarks.json')}catch{}}draw()});
}
function load(){if(!pending)pending=Promise.all([get('./data/ai_m7_live.json'),get('./data/ai_m7_benchmarks.json').catch(()=>null)]).then(([a,b])=>{if(a.model!=='M7'||a.schema!==7)throw Error('invalid M7 ledger');live=a;bench=b||bench;draw()}).catch(()=>{const root=document.getElementById('aiPortfolioRoot');if(root&&!live)root.innerHTML='<p class="m7-empty">M7帳本暫時無法讀取，請重新整理。</p>'}).finally(()=>pending=null);return pending;}
window.renderAiPortfolio=force=>{if(live)draw();return force||!live?load():Promise.resolve()};
load();
})();
