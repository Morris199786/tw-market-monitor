/* M7 forward portfolio. Historical backtest never enters the live ledger. */
(()=>{'use strict';
let live=null,history=null,bench=null,tab='hold',pending=null,scale='linear';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number(n||0).toLocaleString('zh-TW',{maximumFractionDigits:0});
const price=n=>Number.isFinite(n)?n.toLocaleString('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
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
 const keys=['m7','taiex','otc'],names=['N7 融資策略','加權指數','櫃買指數'],colors=['#397cda','#d09032','#15968a'];
 const last=points.at(-1),summary='<div class="m7-compare-kpis">'+keys.map((k,i)=>'<div><span style="color:'+colors[i]+'">●</span> '+names[i]+'<strong>'+pct(last[k])+'</strong></div>').join('')+'</div>';
 if(points.length<2)return '<div class="m7-compare"><h3>'+(historical?'歷史同期績效':'正式帳戶同期績效')+'</h3>'+summary+'<p class="m7-muted">基準 '+esc(base.date)+' 收盤 · 等待首個交易日結算</p></div>';
 const W=640,H=265,L=62,R=12,T=12,B=34;
 const transform=v=>scale==='log'?Math.log1p(v/100):v;
 const inv=v=>scale==='log'?Math.expm1(v)*100:v;
 const values=points.flatMap(p=>keys.map(k=>p[k])).filter(v=>Number.isFinite(v)&&(scale!=='log'||v>-100)).map(transform);
 let min=Math.min(0,...values),max=Math.max(0,...values);if(max===min)max=min+1;
 const x=i=>L+i/(points.length-1)*(W-L-R),y=v=>T+(max-transform(v))/(max-min)*(H-T-B);
 let svg='<svg class="m7-chart" viewBox="0 0 640 265" role="img" aria-label="N7、加權指數、櫃買指數累積報酬折線圖">';
 for(let i=0;i<=4;i++){const v=min+(max-min)*i/4,yy=T+(max-v)/(max-min)*(H-T-B);svg+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+yy+'" y2="'+yy+'" class="m7-gridline"/><text x="'+(L-7)+'" y="'+(yy+4)+'" text-anchor="end">'+inv(v).toFixed(0)+'%</text>'}
 keys.forEach((k,j)=>{let path='',open=false;points.forEach((p,i)=>{const v=p[k];if(!Number.isFinite(v)||(scale==='log'&&v<=-100)){open=false;return}path+=(open?'L':'M')+x(i).toFixed(2)+' '+y(v).toFixed(2)+' ';open=true});svg+='<path d="'+path+'" fill="none" stroke="'+colors[j]+'" stroke-width="'+(j===0?2.8:1.8)+'" vector-effect="non-scaling-stroke"/>'});
 for(const i of [...new Set([0,Math.floor((points.length-1)/2),points.length-1])])svg+='<text x="'+x(i)+'" y="'+(H-9)+'" text-anchor="'+(i===0?'start':i===points.length-1?'end':'middle')+'">'+esc(points[i].date)+'</text>';
 svg+='<line id="m7-cross" y1="'+T+'" y2="'+(H-B)+'" stroke="currentColor" stroke-dasharray="3 4" visibility="hidden"/></svg>';
 return '<div class="m7-compare"><div class="m7-compare-head"><h3>'+(historical?'歷史同期績效':'正式帳戶同期績效')+'</h3><button class="m7-scale" data-m7-scale>'+ (scale==='linear'?'切換對數':'切換線性')+'</button></div>'+summary+svg+'<div class="m7-chart-readout" aria-live="polite">拖曳或點擊圖表查看每日報酬</div><p class="m7-muted">基準日 '+esc(base.date)+' · 截至 '+esc(end)+' · 指數為價格報酬，不含股息。</p></div>';
}

let tradePeriod='all',tradeSide='all',tradeInterest='with';
const signedMoney=n=>Number.isFinite(n)?(n>0?'+':'')+money(n):'—';
const shareText=n=>Number.isFinite(n)?n.toLocaleString('zh-TW',{maximumFractionDigits:2}):'—';
function tradeLedger(a){
 const full=[...(a.journal||[])].reverse(),dates=[...new Set(full.map(t=>t.date))].sort().reverse();
 const allowed=tradePeriod==='all'?null:new Set(dates.slice(0,Number(tradePeriod)));
 const list=full.filter(t=>(!allowed||allowed.has(t.date))&&(tradeSide==='all'||(tradeSide==='buy'?t.kind==='buy':t.kind!=='buy')));
 const settlement=t=>Number.isFinite(t.settlement)?t.settlement:t.kind==='buy'?-(t.gross-t.principal+t.fee):t.gross-t.fee-t.tax-t.principal-t.interest;
 const pnl=t=>Number.isFinite(t.realized_pnl)?t.realized_pnl+(tradeInterest==='without'?(t.interest||0):0):null;
 const sum=list.reduce((x,t)=>x+settlement(t),0),sales=list.filter(t=>t.kind!=='buy'),complete=sales.every(t=>pnl(t)!==null),net=complete?sales.reduce((x,t)=>x+pnl(t),0):null;
 const options=(items,value)=>items.map(([k,label])=>'<option value="'+k+'"'+(k===value?' selected':'')+'>'+label+'</option>').join('');
 let h='<div class="m7-trades"><div class="m7-trade-heading"><h3>交易明細</h3><span class="m7-muted">'+list.length+'筆</span></div><div class="m7-trade-filters"><select aria-label="交易期間" data-m7-trade-period>'+options([['all','全部期間'],['3','近3個有交易日'],['10','近10個有交易日'],['20','近20個有交易日']],tradePeriod)+'</select><select aria-label="交易類型" data-m7-trade-side>'+options([['all','全部交易'],['buy','融資買進'],['sell','融資賣出／減碼']],tradeSide)+'</select></div><div class="m7-trade-summary"><div><small>總應收付</small><strong class="'+tone(sum)+'">'+signedMoney(sum)+'</strong></div><div><small>已實現損益</small><strong class="'+tone(net)+'">'+(sales.length?signedMoney(net):'—')+'</strong></div><div class="m7-trade-interest"><button data-m7-interest="with" aria-pressed="'+(tradeInterest==='with')+'">含息</button><button data-m7-interest="without" aria-pressed="'+(tradeInterest==='without')+'">不含息</button></div></div><div class="m7-trade-labels m7-trade-grid"><span>日期</span><span>股票</span><span>價格／股數</span><span>應收付／損益</span><span></span></div>';
 if(!list.length)h+='<p class="m7-empty">尚無符合條件的成交紀錄。</p>';
 for(const t of list){
  const buy=t.kind==='buy',p=pnl(t),sett=settlement(t),parts=String(t.date).split('-'),action=(t.principal>0?'資':'現')+(buy?'買':'賣')+(t.kind==='trim'?'（減碼）':'');
  const reason=({stop:'停損',rank:'換股',maintenance:'維持率調整',market_trim:'風險水位減碼',opening_cap:'曝險上限',exit:'出場'})[t.reason]||'—';
  h+='<details class="m7-trade-row"><summary class="m7-trade-grid"><span class="m7-trade-date">'+esc(parts[0])+'/<br>'+esc(parts.slice(1).join('/'))+'</span><span class="m7-trade-stock"><strong>'+esc(t.name||t.ticker)+'</strong><small>'+esc(t.ticker)+'</small><span class="'+(buy?'m7-up':'m7-down')+'">'+action+'</span></span><span class="m7-trade-numbers"><strong>'+price(t.price)+'</strong><small>'+shareText(t.shares)+'股</small></span><span class="m7-trade-numbers"><strong>'+signedMoney(sett)+'</strong><small class="'+tone(p)+'">'+(buy?'—':signedMoney(p))+'</small></span><span class="m7-trade-chevron" aria-hidden="true">⌄</span></summary><div class="m7-trade-details">'+table(['項目','金額／說明'],[['成交總額',money(t.gross)],['手續費',money(t.fee)],['證交稅',money(t.tax)],[buy?'新增融資本金':'償還融資本金',money(t.principal)],['支付融資利息',money(t.interest)],['交割應收付',signedMoney(sett)],['已實現損益',buy?'—':signedMoney(p)],['交易原因',buy?'新建倉':reason]])+'</div></details>';
 }
 return h+'<p class="m7-muted m7-trade-note">幣別：新台幣（元）；股數為模擬成交股數。應收付已扣除費稅、融資本金及實付利息；已實現損益按成本比例計算，不含另列股利。</p></div>';
}

let inventoryInterest='with';
function inventory(a){
 const items=(a.positions||[]).map(p=>{
  const value=p.shares*p.mark,basis=Number.isFinite(p.cost_basis)?p.cost_basis:null,interest=inventoryInterest==='with'?(p.accrued||0):0;
  const exitFee=Math.max(20,value*.000399),exitTax=value*.003,own=basis===null?null:basis-p.principal,pnl=basis===null?null:value-exitFee-exitTax-basis-interest;
  return {p,value,basis,own,pnl,interest,exitFee,exitTax,rate:own>0&&pnl!==null?pnl/own*100:null};
 });
 const complete=items.every(x=>x.basis!==null),total=items.reduce((n,x)=>n+x.value,0),cost=complete?items.reduce((n,x)=>n+x.own,0):null,pnl=complete?items.reduce((n,x)=>n+x.pnl,0):null,rate=cost>0&&pnl!==null?pnl/cost*100:null;
 const amount=n=>Number.isFinite(n)?money(n):'—';
 const ringPct=cost>0&&pnl!==null?Math.min(100,Math.abs(pnl)/(cost+Math.abs(pnl))*100):0,ringColor=pnl<0?'#15966d':pnl>0?'#d54c59':'#94a3b8';
 let h='<div class="m7-inventory"><div class="m7-trade-heading"><h3>目前庫存</h3><span class="m7-muted">'+items.length+' / '+(['N7','VC-P2'].includes(a.model_version)?6:5)+'檔</span></div><div class="m7-inventory-overview"><div class="m7-inventory-ring" style="--ring-pct:'+ringPct+'%;--ring-color:'+ringColor+'"><div><small>股票報酬</small><strong class="'+tone(rate)+'">'+pct(rate)+'</strong></div></div><div class="m7-inventory-data"><div class="m7-inventory-tools"><div class="m7-trade-interest"><button data-m7-inv-interest="with" aria-pressed="'+(inventoryInterest==='with')+'">含息</button><button data-m7-inv-interest="without" aria-pressed="'+(inventoryInterest==='without')+'">不含息</button></div><small>新台幣</small></div><div><span>股票市值</span><strong>'+money(total)+'</strong></div><div><span>自備總成本</span><strong>'+amount(cost)+'</strong></div><div><span>未實現損益</span><strong class="'+tone(pnl)+'">'+signedMoney(pnl)+'</strong></div></div></div><div class="m7-inv-grid m7-trade-labels"><span>名稱</span><span>市價<br>均價</span><span>股數</span><span>損益<br>報酬率</span><span></span></div>';
 if(!items.length)h+='<p class="m7-empty">尚未建倉，等待下一交易日開盤模擬成交。</p>';
 for(const x of items){
  const p=x.p,avg=x.basis!==null&&p.shares>0?x.basis/p.shares:null;
  h+='<details class="m7-trade-row"><summary class="m7-inv-grid"><span class="m7-trade-stock"><strong>'+esc(p.name||p.ticker)+'</strong><small>'+esc(p.ticker)+'</small><span class="m7-up">'+(p.principal>0?'資買':'現買')+'</span></span><span class="m7-trade-numbers"><strong>'+price(p.mark)+'</strong><small>'+price(avg)+'</small></span><span class="m7-trade-numbers"><strong>'+shareText(p.shares)+'</strong></span><span class="m7-trade-numbers"><strong class="'+tone(x.pnl)+'">'+signedMoney(x.pnl)+'</strong><small class="'+tone(x.rate)+'">'+pct(x.rate)+'</small></span><span class="m7-trade-chevron">⌄</span></summary><div class="m7-trade-details">'+table(['項目','數值'],[['建倉日期',esc(p.entry_date)],['股票市值',money(x.value)],['買入總成本（含手續費）',amount(x.basis)],['自備成本',amount(x.own)],['融資本金',money(p.principal)],['未支付融資利息',money(p.accrued)],['預估賣出費稅',money(x.exitFee+x.exitTax)],['個股維持率',p.principal>0?pct(x.value/p.principal*100):'—']])+'</div></details>';
 }
 return h+'<p class="m7-muted m7-trade-note">均價含買進手續費；未實現損益預扣賣出費稅，報酬率以自備成本計算。含息另扣未支付融資利息，不含另列股利。</p></div>';
}
function draw(){
 const root=document.getElementById('aiPortfolioRoot');if(!root||!live)return;
 const a=live,n=a.next_decision||{},positions=a.positions||[],candidates=n.candidates||a.initial_candidates||[],ret=(a.equity/a.initial-1)*100;
 const cash=a.cash||0,debt=a.debt||0,mv=a.stock_value||0,actual=a.exposure||0;
 const kpis=metric('帳戶淨值',money(a.equity),'初始 '+money(a.initial))+metric('累積淨報酬','<span class="'+tone(ret)+'">'+pct(ret)+'</span>','自 '+a.start)+metric('剩餘現金',money(cash),'占淨值 '+pct(cash/a.equity*100))+metric('股票市值',money(mv),'實際水位 '+pct(actual))+metric('融資本金',money(debt),'維持率 '+pct(a.maintenance))+metric('下次目標水位',pct(n.target),n.defensive?'防禦模式':'動態配置');
 let body='';
 if(tab==='hold')body=inventory(a)+'<h3>帳務結構</h3>'+table(['項目','金額'],[['現金',money(cash)],['股票市值',money(mv)],[info('尚未入帳股利','已取得但尚未發放的現金股利與股票股利價值。'),money(a.receivables)],['融資本金',money(debt)],[info('未支付融資利息','目前持倉已產生、尚未結清的融資利息，已從帳戶淨值扣除。'),money(a.accrued)],['累計融資利息（含未支付）',money(a.interest_total)]]);
 if(tab==='plan'){
  const p=n.preview;
  if(!p||!['N7','VC-P2'].includes(p.model_version))body='<p class="m7-muted">新版交易計畫尚未產生。</p>';
  else{
   const state=new Map(positions.map(x=>[x.ticker,x.shares*x.mark]));
   const actions=new Map();
   const reason={stop:'停損',exit:'換股',maintenance:'維持率調整',market_trim:'水位減碼',opening_cap:'曝險減碼',tactical_trim:'戰術減碼',core_reserve:'保留核心資金',tactical_entry:'戰術買入',entry:'核心買入'};
   let total=0,sales=0,principal=0,down=0;
   for(const o of p.orders){
    const buy=o.side==='buy';
    state.set(o.ticker,(state.get(o.ticker)||0)+(buy?1:-1)*o.gross);
    if(buy){total+=o.gross;principal+=o.principal;down+=o.gross-o.principal}else sales+=o.gross;
    const label=(o.principal>0?'資':'現')+(buy?'買':'賣')+' '+shareText(o.shares/1000)+' 張'+(o.reason==='entry'||o.reason==='tactical_entry'?'':'（'+(reason[o.reason]||esc(o.reason))+'）');
    actions.set(o.ticker,[...(actions.get(o.ticker)||[]),label]);
   }
   const names=new Map([...positions,...candidates].map(x=>[x.ticker,x.name]));
   const rows=[...new Set([...positions.map(x=>x.ticker),...p.desired,...actions.keys()])].map(k=>[esc(k+' '+(names.get(k)||n.stocks?.[k]?.name||'')),p.core.includes(k)?'核心':p.tactical.includes(k)?'戰術':'—',actions.get(k)?.join('／')||(state.get(k)>0?'續抱':'未建倉'),pct(p.projected.stock>0?Math.max(0,state.get(k)||0)/p.projected.stock*100:0)]);
   body='<h3>下一交易日交易計畫 · '+esc(p.model_version)+' 融資版</h3><p class="m7-muted">訊號日 '+esc(n.signal_date)+' · 收盤價預估，實際依開盤重算</p><div class="m7-metrics">'+metric('預計買入',money(total))+metric('預計賣出／減碼',money(sales))+metric('新增自備款',money(down))+metric('新增融資',money(principal))+metric('交易前現金',money(cash))+metric('預估交易後現金',money(p.projected.cash))+'</div>'+table(['股票','角色','操作','持股占比'],rows)+'<p class="m7-muted">直接使用正式交易引擎的預估計畫；實際成交受開盤價格、漲跌停及現金限制影響。</p>';
  }
 }
 if(tab==='trades')body=tradeLedger(a);
 if(tab==='performance')body='<h3>正式帳戶逐日追蹤</h3><p class="m7-muted">自2026/12/04收盤起，按實際模擬成交逐日累積，與歷史回測完全獨立。</p>'+compare(a);
 if(tab==='history'){
  const h=history,rs=h?.rows||[];
  body='<h3>N7／F-H2.5 歷史回測</h3><p class="m7-muted">回測與正式模擬帳戶獨立，未套用成交量限制。'+esc(h?.start||'')+' ～ '+esc(h?.end||'')+'</p>';
  if(!rs.length)body+='<p>新版績效資料尚未載入。</p>';
  else{
   const labels=rs.map(r=>r.model+(r.model==='N7'?' 融資版':' 現金版')+' '+money(r.capital/10000)+'萬');
   body+=table(['模型／本金','累積淨報酬','最大回撤','夏普比率'],rs.map((r,i)=>[labels[i],pct(r.metrics.ret),pct(r.metrics.dd),Number.isFinite(r.metrics.sharpe)?r.metrics.sharpe.toFixed(3):'—']));
   body+='<h3>逐年績效（連續複利）</h3>'+table(['年度',...labels],Object.keys(rs[0].metrics.annual).map(y=>[y,...rs.map(r=>pct(r.metrics.annual?.[y]?.ret))]));const fh=rs.find(r=>r.model==='F-H2.5');if(fh){body+='<h3>F-H2.5 逐年獨立起算（600萬）</h3>'+table(['年度','年度報酬'],Object.entries(fh.metrics.annual_reset).map(([y,v])=>[y,pct(v)]))+'<div class="m7-metrics">'+metric('年均報酬',pct(fh.metrics.annual_avg))+metric('連續年化報酬',pct(fh.metrics.cagr))+metric('交易勝率',pct(fh.metrics.win_rate))+metric('獲利因子',fh.metrics.profit_factor.toFixed(2))+'</div>';}
   body+='<h3>交易成本與風險</h3>'+table(['模型／本金','交易費稅','融資利息','正報酬年數'],rs.map((r,i)=>[labels[i],Number.isFinite(r.metrics.fees)?money(r.metrics.fees):'—',r.model==='F-H2.5'?'0':money(r.metrics.interest),String(r.metrics.positive_years)]));
   body+='<p class="m7-muted">加權指數同期價格報酬 '+pct(rs[0].metrics.benchmark_total)+'。歷史股票池可能有存續偏差；部分歷史行情及公司行為仍待核實。長期複利未計成交量容量限制，不代表可實現報酬。</p>';
  }
 }
 root.innerHTML='<div class="m7-model-status"><strong>目前使用：'+esc(a.model_version||'N7')+' 融資版</strong><span>核心5檔＋戰術最多1檔 · 網站正式模擬帳戶</span></div><div class="m7-head"><div><p>訊號 '+esc(a.date)+' · '+(a.status==='awaiting_first_open'?'等待首次開盤':'正式模擬運作')+'</p></div><div class="m7-guide-links"><a href="https://m7-strategy-guide.vercel.app/" target="_blank" rel="noopener">N7 融資版策略說明 ↗</a><a href="./c6-strategy-guide.html" target="_blank" rel="noopener">F-H2.5 現金版策略說明 ↗</a></div></div><div class="m7-metrics">'+kpis+'</div><div class="m7-forward-summary">'+(tab==='performance'?'':compare(a))+'</div><div class="m7-tabs" role="tablist">'+[['hold','持倉與帳務'],['plan','下次名單'],['trades','交易紀錄'],['performance','同期績效'],['history','歷史回測']].map(([id,label])=>'<button role="tab" aria-selected="'+(id===tab)+'" data-m7-tab="'+id+'">'+label+'</button>').join('')+'</div><div class="m7-panel">'+body+'</div><details class="m7-rules"><summary>N7 融資策略規則</summary><p>股票池僅市場熱力圖；5、10、20日正報酬且勝過加權指數、距21日高點不超過12.5%，價格動能85%＋量能15%。核心5檔、戰術最多1檔；解除防禦後20個交易日內，若目標與實際曝險差距達20個百分點，可使用剩餘額度增持戰術股，單檔上限為核心配置的1.25倍。目標下降或核心換股資金不足時優先退出較弱戰術股。跌出前五仍可依15日相對強度與距高點22.5%條件續抱；原始進場價下跌超過15%停損。</p><p>一般目標100%，低風險最高200%，風險≥70進入25%防禦；連續3日低於50才解除，每日目標上調最多25個百分點。分數≥55且曝險超過目標40個百分點時主動減碼。新建倉60%融資，限整張買入、不足一張不買；一般減碼捨去、強制曝險減碼進位。手續費0.0399%最低20元、賣出稅0.3%、年息6.25%，零滑價。歷史績效不代表未來。</p></details><details class="m7-rules"><summary>F-H2.5 現金策略規則</summary><p>新建倉使用前收加2.5%向下取合法報價單位的當日限價，未成交不追價。建倉後前5個交易日收盤低於調整後進場價90%且低於MA20時隔日提前退出。沿用相同 J1 強勢股排名與核心5檔續抱、15%停損規則，最多另持有5檔戰術股。全額現金交易、不融資，可買賣零股；正常目標水位80–100%，40分以下為100%，70分觸發25%防禦。連續3日低於50解除，每日目標上調最多50個百分點。</p><p>解除防禦後20個交易日內，目標與原持股曝險差距至少20個百分點且核心配置符合條件時，剩餘額度均分至合格戰術股。核心換股資金不足時按較早建倉順序退出戰術股，核心預留估算為配置額75%。分數達40且曝險超過目標40個百分點時減碼；預設手續費0.0399%最低20元、賣出稅0.3%，無融資利息。</p><p>網站正式模擬帳戶目前採 N7 融資版；F-H2.5 現金版可在<a href="https://liff.line.me/2013012923-nYuE7evg">個人策略 Tool</a>使用，兩版歷史績效均可於歷史回測查看。</p></details>';
 const period=root.querySelector('[data-m7-trade-period]');if(period)period.onchange=()=>{tradePeriod=period.value;draw()};
 const side=root.querySelector('[data-m7-trade-side]');if(side)side.onchange=()=>{tradeSide=side.value;draw()};
 root.querySelectorAll('[data-m7-inv-interest]').forEach(b=>b.onclick=()=>{inventoryInterest=b.dataset.m7InvInterest;draw()});
 root.querySelectorAll('[data-m7-interest]').forEach(b=>b.onclick=()=>{tradeInterest=b.dataset.m7Interest;draw()});
 root.querySelectorAll('[data-m7-info]').forEach(b=>b.onclick=()=>{const old=b.parentElement.querySelector('.m7-tip');root.querySelectorAll('.m7-tip').forEach(x=>x.remove());root.querySelectorAll('[data-m7-info]').forEach(x=>x.setAttribute('aria-expanded','false'));if(!old){const p=document.createElement('span');p.className='m7-tip';p.setAttribute('role','status');p.textContent=b.dataset.m7Info;b.parentElement.append(p);b.setAttribute('aria-expanded','true')}});
 root.querySelectorAll('[data-m7-scale]').forEach(b=>b.onclick=()=>{scale=scale==='linear'?'log':'linear';draw()});
 root.querySelectorAll('.m7-chart').forEach(chart=>{const obj=live,rr=bench.rows,base=rr.find(x=>x.date===obj.start),pts=[{date:base.date,equity:obj.initial},...(obj.curve||[]).filter(p=>p.date>base.date&&p.date<=obj.date)],map=new Map(rr.map(r=>[r.date,r]));const move=e=>{const rect=chart.getBoundingClientRect(),v=(e.clientX-rect.left)/rect.width*640,i=Math.max(0,Math.min(pts.length-1,Math.round((v-62)/566*(pts.length-1)))),p=pts[i],b=map.get(p.date),line=chart.querySelector('#m7-cross'),x=62+i/(pts.length-1)*566;line.setAttribute('x1',x);line.setAttribute('x2',x);line.setAttribute('visibility','visible');chart.parentElement.querySelector('.m7-chart-readout').textContent=p.date+' ｜ '+(obj.model_version||'M7')+' '+pct((p.equity/obj.initial-1)*100)+' ｜ 加權 '+pct(b?.taiex>0?(b.taiex/base.taiex-1)*100:null)+' ｜ 櫃買 '+pct(b?.otc>0?(b.otc/base.otc-1)*100:null)};chart.addEventListener('pointermove',move);chart.addEventListener('pointerdown',move)});
 root.querySelectorAll('[data-m7-tab]').forEach(b=>b.onclick=async()=>{tab=b.dataset.m7Tab;if(tab==='history'&&!history){try{history=await get('./data/ai_n7_c6_history.json')}catch{}}if((tab==='history'||tab==='performance')&&!bench){try{bench=await get('./data/ai_m7_benchmarks.json')}catch{}}draw()});
}
function load(){if(!pending)pending=Promise.all([get('./data/ai_m7_live.json'),get('./data/ai_m7_benchmarks.json').catch(()=>null)]).then(([a,b])=>{if(a.model!=='M7'||a.schema!==7)throw Error('invalid M7 ledger');live=a;bench=b||bench;draw()}).catch(()=>{const root=document.getElementById('aiPortfolioRoot');if(root&&!live)root.innerHTML='<p class="m7-empty">N7帳本暫時無法讀取，請重新整理。</p>'}).finally(()=>pending=null);return pending;}
window.renderAiPortfolio=force=>{if(live)draw();return force||!live?load():Promise.resolve()};
load();
})();
