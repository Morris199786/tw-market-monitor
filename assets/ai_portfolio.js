/* M7 forward portfolio. Historical backtest never enters the live ledger. */
(()=>{'use strict';
let live=null,history=null,bench=null,tab='hold',pending=null,scale='linear';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number(n||0).toLocaleString('zh-TW',{maximumFractionDigits:0});
const price=n=>Number.isFinite(n)?n.toLocaleString('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const pct=n=>Number.isFinite(n)?n.toFixed(2)+'%':'—';
const signedPct=n=>Number.isFinite(n)?(n>0?'+':n<0?'−':'')+Math.abs(n).toFixed(2)+'%':'—';
const shortDay=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'')?d.slice(5).replace('-','/'):'—';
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
 const keys=['m7','taiex','otc'],names=['本帳戶','加權指數','櫃買指數'],colors=['#397cda','#d09032','#15968a'];
 const last=points.at(-1),summary='<div class="m7-compare-kpis">'+keys.map((k,i)=>'<div><span style="color:'+colors[i]+'">●</span> '+names[i]+'<strong class="'+tone(last[k])+'">'+signedPct(last[k])+'</strong></div>').join('')+'</div>';
 if(points.length<2)return '<div class="m7-compare"><h3>'+(historical?'歷史同期績效':'正式帳戶同期績效')+'</h3>'+summary+'<p class="m7-muted">基準 '+esc(base.date)+' 收盤 · 等待首個交易日結算</p></div>';
 const W=640,H=265,L=62,R=12,T=12,B=34;
 const transform=v=>scale==='log'?Math.log1p(v/100):v;
 const inv=v=>scale==='log'?Math.expm1(v)*100:v;
 const values=points.flatMap(p=>keys.map(k=>p[k])).filter(v=>Number.isFinite(v)&&(scale!=='log'||v>-100)).map(transform);
 let min=Math.min(0,...values),max=Math.max(0,...values);if(max===min)max=min+1;
 const x=i=>L+i/(points.length-1)*(W-L-R),y=v=>T+(max-transform(v))/(max-min)*(H-T-B);
 let svg='<svg class="m7-chart" viewBox="0 0 640 265" role="img" aria-label="融資策略、加權指數、櫃買指數累積報酬折線圖">';
 for(let i=0;i<=4;i++){const v=min+(max-min)*i/4,yy=T+(max-v)/(max-min)*(H-T-B);svg+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+yy+'" y2="'+yy+'" class="m7-gridline"/><text x="'+(L-7)+'" y="'+(yy+4)+'" text-anchor="end">'+inv(v).toFixed(0)+'%</text>'}
 keys.forEach((k,j)=>{let path='',open=false;points.forEach((p,i)=>{const v=p[k];if(!Number.isFinite(v)||(scale==='log'&&v<=-100)){open=false;return}path+=(open?'L':'M')+x(i).toFixed(2)+' '+y(v).toFixed(2)+' ';open=true});svg+='<path d="'+path+'" fill="none" stroke="'+colors[j]+'" stroke-width="'+(j===0?2.8:1.8)+'" vector-effect="non-scaling-stroke"/>'});
 for(const i of [...new Set([0,Math.floor((points.length-1)/2),points.length-1])])svg+='<text x="'+x(i)+'" y="'+(H-9)+'" text-anchor="'+(i===0?'start':i===points.length-1?'end':'middle')+'">'+esc(points[i].date)+'</text>';
 svg+='<line id="m7-cross" y1="'+T+'" y2="'+(H-B)+'" stroke="currentColor" stroke-dasharray="3 4" visibility="hidden"/></svg>';
 return '<div class="m7-compare">'+summary+svg+'<div class="m7-chart-foot"><div class="m7-chart-readout" aria-live="polite">點圖看單日報酬</div><button class="m7-scale" data-m7-scale>'+(scale==='linear'?'切換對數':'切換線性')+'</button></div><p class="m7-muted">'+esc(shortDay(base.date))+' 收盤至 '+esc(shortDay(end))+'。本帳戶含先前 N7 版紀錄，指數不含股息。</p></div>';
}

let tradePeriod='all',tradeSide='all',tradeInterest='with';
const signedMoney=n=>Number.isFinite(n)?(n>0?'+':'')+money(n):'—';
const shareText=n=>Number.isFinite(n)?n.toLocaleString('zh-TW',{maximumFractionDigits:2}):'—';
const etfCode='00992A';
const isRebound=o=>o?.ticker===etfCode||o?.ticker==='0050';
const reboundStates=new Map(Object.entries({
 idle:'尚未確認',watch:'觀察中',quick:'急彈觀察',late:'已超出範圍',cooldown:'暫停確認',risk:'等待退紅',
 confirm:'反彈確認',active:'持續追蹤',warning:'反彈轉弱',failed:'反彈失敗',ended:'追蹤結束'
}));
const legacyExits=new Map(Object.entries({
 warning:'反彈轉弱',failed:'反彈失敗',low:'收盤跌破原前低',green:'大盤綠燈且已解除防禦',
 timeout:'追蹤滿 20 個交易日',excess:'解除防禦後總水位超標'
}));
function entryReason(trigger,d={}){
 const decline=Number.isFinite(d.drawdown)&&d.drawdown<-.10?'最多回落 '+pct(-d.drawdown*100):'回落超過 10%';
 const rapid='大盤自前高'+decline+'，'+(Number.isFinite(d.dayReturn)?'當日上漲 '+pct(d.dayReturn*100):'單日上漲至少 3%');
 if(trigger==='rapid')return rapid;
 if(trigger==='confirm')return 'FZ14 反彈確認';
 if(trigger==='both')return 'FZ14 反彈確認，且'+rapid+'。同波只買一次';
 return '大盤反彈單';
}
function reboundReason(o){
 const detail=o.reason_detail||{},trigger=detail.trigger;
 const buy=o.reason==='rebound_buy'||o.kind==='buy'||o.side==='buy';
 if(o.ticker==='0050'){
  if(o.reason==='rebound_trim')return '調回目標水位';
  return buy?'反彈確認，現金買進 0050':legacyExits.get(trigger)||'反彈部位出場';
 }
 if(buy)return entryReason(trigger||o.rebound_trigger,detail);
 if(trigger==='stop')return '00992A 觸及買價下跌 10% 的停損條件';
 if(trigger==='timeout')return '已持滿 10 個交易日';
 if(trigger==='reserve')return '優先釋出個股資金或保留曝險額度';
 return '反彈部位出場';
}
function buyPrice(o){
 const limit=o.limit_price;
 return '委買價：次日開盤，'+(Number.isFinite(limit)&&limit>0?'預估上限 '+price(limit)+' 元':'上限待核對');
}
function stopLevel(p){
 const v=p.rebound_entry??p.entry_price;
 return Number.isFinite(v)&&v>0?(v*.9).toLocaleString('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:3})+' 元':'待核對';
}
function reboundStatus(a,n){
 const p=n.preview,s=n.rebound||p?.rebound,held=a.positions?.find(isRebound),order=p?.orders?.find(isRebound);
 if(!held&&!order&&a.model_version!=='VC-P2')return '';
 const fresh=s&&(!s.date||s.date===n.signal_date),legacy=(order||held)?.ticker==='0050';
 const e=a.rebound_execution;
 const execution=e?.relevant&&e.date===a.date&&e.result?.note?'<p class="m7-last-fill">當日模擬 · '+esc(e.result.note)+'</p>':'';
 const planNote=fresh&&(legacy||s.wave||'etf00992A' in n)&&p?.rebound?.note?esc(p.rebound.note):'';
 const buy=order?.side==='buy';
 const label=legacy?'舊版計畫':fresh&&s.rapid?(s.state==='confirm'?'雙重訊號':'跌深急漲'):fresh&&reboundStates.has(s.state)?'FZ14 '+reboundStates.get(s.state):'訊號待更新';
 const heading=order?(buy?'預計現買':order.reason==='rebound_trim'?'預計減碼':'預計現賣'):held?'持有中':'未持有';
 let note='';
 if(legacy){
  note=planNote||'沿用原 0050 反彈單規則，依已發出的交易計畫執行。';
 }else if(buy){
  const budget=order.reason_detail?.budget,cap=order.reason_detail?.shares_at_limit;
  note=reboundReason(order)+'。<br><strong>'+buyPrice(order)+'</strong>'+(Number.isSafeInteger(cap)?'，最多 '+shareText(cap)+' 股':'')+'<br>前收估算 '+shareText(order.shares)+' 股 · 淨值 15%'+(Number.isFinite(budget)?' · 含費預算 '+money(budget)+' 元':'');
 }else if(order){
  note=reboundReason(order)+'。預計現賣 '+shareText(order.shares)+' 股。';
 }else if(held){
  note='持有 '+shareText(held.shares)+' 股'+(a.equity>0?'，占淨值 '+pct(held.shares*held.mark/a.equity*100):'')+'。停損門檻 '+stopLevel(held)+'。';
  if(held.rebound_exit)note+='尚待賣出成交。';
  else if(p?.rebound?.trigger&&planNote)note+=planNote;
  else if(Number.isInteger(p?.rebound?.heldDays))note+='已持有 '+p.rebound.heldDays+' 個交易日。';
  else if(planNote)note+=planNote;
 }else if(planNote)note=planNote;
 else if(!p||!fresh||(!s.wave&&!('etf00992A' in n)))note='等待下一份 00992A 反彈交易計畫。';
 else if(s.first===false&&(s.rapid||s.state==='confirm'))note='同一波已有反彈訊號，不重複加碼。';
 else if(s.rapid||s.state==='confirm')note='本次計畫未安排反彈單。';
 else note='FZ14 反彈確認或大盤跌深急漲時，才評估用額外現金買入。';
 const code=legacy?'0050':etfCode;
 return '<details class="m7-rebound" aria-label="'+code+' 反彈部位"'+(order||held||execution?' open':'')+'><summary><strong>'+code+' 反彈單</strong><span>'+label+'</span><b>'+heading+'</b></summary><p>'+note+'</p>'+execution+'<a href="./vcp2-strategy-guide.html?v=20261217-00992a-2#rebound" target="_blank" rel="noopener">查看 00992A 進出場與水位規則 ↗</a></details>';
}
function reboundRules(cash){
 const unit=cash?'100 股':'1,000 股',guide=cash?'c6':'vcp2';
 return '<p><b>00992A 反彈單</b>　FZ14 確認反彈，或大盤跌逾 10% 後單日漲至少 3%，每波一筆。</p>'+
 '<p>個股優先，次日開盤以現金加碼淨值 15%，每 '+unit+' 一單位。跌 10% 停損，第 11 個交易日開盤賣出。<a href="./'+guide+'-strategy-guide.html?v=20261217-00992a-2#rebound" target="_blank" rel="noopener">查看規則與範例 ↗</a></p>';
}
function reboundTradeDetail(t){
 if(!isRebound(t))return [];
 const stop=t.price_basis==='intraday'||t.order_type==='intraday_stop';
 const basis=t.reason==='rebound_trim'||t.price_basis==='close'?'收盤價':stop?'停損觸價或跳空開盤價':'開盤價';
 const rows=[['模擬成交基準',basis]];
 if(t.kind!=='buy'&&t.rebound_trigger)rows.push(['原進場原因',entryReason(t.rebound_trigger)]);
 if(t.kind==='buy'&&t.ticker===etfCode&&t.limit_price>0)rows.push(['原委買上限（預估）',price(t.limit_price)+' 元']);
 return rows;
}
function reboundPositionDetail(p){
 if(!isRebound(p))return [];
 const detail=p.ticker==='0050'?[['反彈確認日',esc(p.rebound_date||'—')],['加權指數固定前低',price(p.rebound_low)]]:
  [['反彈訊號日',esc(p.rebound_date||'—')],['進場原因',entryReason(p.rebound_trigger)],['停損門檻',stopLevel(p)],['到期賣出','第 11 個交易日開盤']];
 return [['持有目的','大盤反彈單'],...detail,['賣出稅率','0.1%']];
}

const tradeReasons={entry:'核心買入',tactical_entry:'戰術買入',tactical_trim:'戰術減碼',core_reserve:'保留核心資金',stop:'停損',rank:'換股',maintenance:'維持率調整',market_trim:'風險水位減碼',opening_cap:'曝險上限',exit:'出場',manual:'手動'};
const fullDay=d=>{const v=new Date(d+'T00:00:00Z');return Number.isNaN(+v)?esc(d):esc(d.replaceAll('-','/'))+'（'+'日一二三四五六'[v.getUTCDay()]+'）'};
function tradeLedger(a){
 const full=[...(a.journal||[])].reverse(),dates=[...new Set(full.map(t=>t.date))].sort().reverse();
 const allowed=tradePeriod==='all'?null:new Set(dates.slice(0,Number(tradePeriod)));
 const list=full.filter(t=>(!allowed||allowed.has(t.date))&&(tradeSide==='all'||(tradeSide==='rebound'?isRebound(t):tradeSide==='buy'?t.kind==='buy':t.kind!=='buy')));
 const settlement=t=>Number.isFinite(t.settlement)?t.settlement:t.kind==='buy'?-(t.gross-(t.principal||0)+t.fee):t.gross-t.fee-t.tax-(t.principal||0)-(t.interest||0);
 const pnl=t=>Number.isFinite(t.realized_pnl)?t.realized_pnl+(tradeInterest==='without'?(t.interest||0):0):null;
 const sum=list.reduce((x,t)=>x+settlement(t),0),sales=list.filter(t=>t.kind!=='buy'),complete=sales.every(t=>pnl(t)!==null),net=complete?sales.reduce((x,t)=>x+pnl(t),0):null;
 const options=(items,value)=>items.map(([k,label])=>'<option value="'+k+'"'+(k===value?' selected':'')+'>'+label+'</option>').join('');
 const wins=sales.filter(t=>pnl(t)>0).length;
 let h='<div class="m7-trades"><div class="m7-trade-heading"><h3>交易明細</h3><span class="m7-muted">'+list.length+' 筆</span></div><div class="m7-trade-filters"><select aria-label="交易期間" data-m7-trade-period>'+options([['all','全部期間'],['3','近3個有交易日'],['10','近10個有交易日'],['20','近20個有交易日']],tradePeriod)+'</select><select aria-label="交易類型" data-m7-trade-side>'+options([['all','全部交易'],['buy','買進'],['sell','賣出／減碼'],['rebound','ETF 反彈單']],tradeSide)+'</select></div><div class="m7-trade-summary"><div><small>已實現損益</small><strong class="'+tone(net)+'">'+(sales.length?signedMoney(net):'—')+'</strong><small>'+(sales.length?'賣出 '+sales.length+' 筆'+(complete?'，獲利 '+wins+' 筆':''):'尚無賣出')+'</small></div><div><small>總應收付</small><strong>'+signedMoney(sum)+'</strong><small>'+(sum<0?'淨付出':sum>0?'淨收回':'')+'</small></div><div class="m7-trade-interest"><button data-m7-interest="with" aria-pressed="'+(tradeInterest==='with')+'">含息</button><button data-m7-interest="without" aria-pressed="'+(tradeInterest==='without')+'">不含息</button></div></div><div class="m7-trade-labels m7-trade-grid"><span>名稱</span><span>成交價<br>股數</span><span>應收付<br>已實現損益</span><span></span></div>';
 if(!list.length)h+='<p class="m7-empty">尚無符合條件的成交紀錄。</p>';
 let day='';
 for(const t of list){
  const buy=t.kind==='buy',p=pnl(t),sett=settlement(t),action=(t.principal>0?'資':'現')+(buy?'買':'賣')+(t.kind==='trim'?'（減碼）':'');
  const reason=isRebound(t)?reboundReason(t):tradeReasons[t.reason]||'—';
  if(t.date!==day){day=t.date;h+='<div class="m7-trade-day">'+fullDay(day)+'</div>'}
  h+='<details class="m7-trade-row"><summary class="m7-trade-grid"><span class="m7-trade-stock"><strong>'+esc(t.name||t.ticker)+'</strong> <small>'+esc(t.ticker)+'</small><span class="'+(buy?'m7-up':'m7-down')+'">'+action+(isRebound(t)?' · 反彈':(!buy||t.reason==='manual')&&tradeReasons[t.reason]?' · '+tradeReasons[t.reason]:'')+'</span></span><span class="m7-trade-numbers"><strong>'+price(t.price)+'</strong><small>'+shareText(t.shares)+'</small></span><span class="m7-trade-numbers"><strong>'+signedMoney(sett)+'</strong>'+(buy?'':'<small class="'+tone(p)+'">'+signedMoney(p)+'</small>')+'</span><span class="m7-trade-chevron" aria-hidden="true">⌄</span></summary><div class="m7-trade-details">'+table(['項目','金額／說明'],[...reboundTradeDetail(t),...(t.note?[['說明',esc(t.note)]]:[]),['成交總額',money(t.gross)],['手續費',money(t.fee)],['證交稅',money(t.tax)],[buy?'新增融資本金':'償還融資本金',money(t.principal)],['支付融資利息',money(t.interest)],['交割應收付',signedMoney(sett)],['已實現損益',buy?'—':signedMoney(p)],['交易原因',buy&&!isRebound(t)&&reason==='—'?'新建倉':reason],...(isRebound(t)&&t.rebound_date?[['反彈訊號日',esc(t.rebound_date)]]:[])])+'</div></details>';
 }
 return h+'<p class="m7-muted m7-trade-note">幣別：新台幣（元）；股數為模擬成交股數。應收付已扣除費稅、融資本金及實付利息；已實現損益按成本比例計算，不含另列股利。</p></div>';
}

function haltValue(halt){
 const day=/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(halt.mark_date)?halt.mark_date.slice(5).replace('-','/'):'';
 return day&&Number.isFinite(halt.mark)&&halt.mark>0?'按 '+esc(day)+' 收盤價 '+price(halt.mark)+' 元估值':'估值待核對';
}
let inventoryInterest='with';
function inventory(a){
 const items=(a.positions||[]).map(p=>{
  const value=p.shares*p.mark,basis=Number.isFinite(p.cost_basis)?p.cost_basis:null,interest=inventoryInterest==='with'?(p.accrued||0):0;
  const exitFee=Math.max(20,value*.000399),exitTax=value*(isRebound(p) ? .001 : .003),own=basis===null?null:basis-(p.principal||0),pnl=basis===null?null:value-exitFee-exitTax-basis-interest;
  return {p,value,basis,own,pnl,interest,exitFee,exitTax,rate:own>0&&pnl!==null?pnl/own*100:null};
 });
 const complete=items.every(x=>x.basis!==null),total=items.reduce((n,x)=>n+x.value,0),cost=complete?items.reduce((n,x)=>n+x.own,0):null,pnl=complete?items.reduce((n,x)=>n+x.pnl,0):null,rate=cost>0&&pnl!==null?pnl/cost*100:null;
 const amount=n=>Number.isFinite(n)?money(n):'—';
 const ringPct=cost>0&&pnl!==null?Math.min(100,Math.abs(pnl)/(cost+Math.abs(pnl))*100):0,ringColor=pnl<0?'#15966d':pnl>0?'#d54c59':'#94a3b8';
 let h='<div class="m7-inventory"><div class="m7-trade-heading"><h3>目前庫存</h3><span class="m7-muted">'+items.filter(x=>!isRebound(x.p)).length+' / '+(['N7','VC-P2'].includes(a.model_version)?6:5)+' 檔個股'+items.filter(x=>isRebound(x.p)).map(x=>' ＋ '+esc(x.p.ticker)).join('')+'</span></div><div class="m7-inventory-overview"><div class="m7-inventory-ring" style="--ring-pct:'+ringPct+'%;--ring-color:'+ringColor+'"><div><small>持股報酬</small><strong class="'+tone(rate)+'">'+pct(rate)+'</strong></div></div><div class="m7-inventory-data"><div class="m7-inventory-tools"><div class="m7-trade-interest"><button data-m7-inv-interest="with" aria-pressed="'+(inventoryInterest==='with')+'">含息</button><button data-m7-inv-interest="without" aria-pressed="'+(inventoryInterest==='without')+'">不含息</button></div><small>新台幣</small></div><div><span>持股市值</span><strong>'+money(total)+'</strong></div><div><span>自備總成本</span><strong>'+amount(cost)+'</strong></div><div><span>未實現損益</span><strong class="'+tone(pnl)+'">'+signedMoney(pnl)+'</strong></div></div></div><div class="m7-inv-grid m7-trade-labels"><span>名稱</span><span>市價<br>均價</span><span>股數</span><span>損益<br>報酬率</span><span></span></div>';
 if(!items.length)h+='<p class="m7-empty">尚未建倉，等待下一交易日開盤模擬成交。</p>';
 for(const x of items){
  const p=x.p,halt=p.suspension,avg=x.basis!==null&&p.shares>0?x.basis/p.shares:null;
  h+='<details class="m7-trade-row"><summary class="m7-inv-grid"><span class="m7-trade-stock"><strong>'+esc(p.name||p.ticker)+'</strong><small>'+esc(p.ticker)+'</small><span class="m7-up">'+(isRebound(p)?'現買 · 反彈':p.principal>0?'資買':'現買')+'</span></span><span class="m7-trade-numbers"><strong>'+(halt?'停牌':price(p.mark))+'</strong><small>'+price(avg)+'</small></span><span class="m7-trade-numbers"><strong>'+shareText(p.shares)+'</strong></span><span class="m7-trade-numbers"><strong class="'+tone(x.pnl)+'">'+signedMoney(x.pnl)+'</strong><small class="'+tone(x.rate)+'">'+pct(x.rate)+'</small></span><span class="m7-trade-chevron">⌄</span></summary><div class="m7-trade-details">'+table(['項目','數值'],[['建倉日期',esc(p.entry_date)],...reboundPositionDetail(p),[halt?'停牌估值':'股票市值',money(x.value)],['買入總成本（含手續費）',amount(x.basis)],['自備成本',amount(x.own)],['融資本金',money(p.principal)],['未支付融資利息',money(p.accrued)],['預估賣出費稅',money(x.exitFee+x.exitTax)],['個股維持率',p.principal>0?pct(x.value/p.principal*100):'—']])+'</div></details>';
  if(halt)h+='<p class="m7-muted m7-trade-note">'+esc(p.ticker)+' 停牌，'+haltValue(halt)+'。</p>';
 }
 return h+'<p class="m7-muted m7-trade-note">均價含買進手續費；未實現損益預扣賣出費稅，報酬率以自備成本計算。含息另扣未支付融資利息，不含另列股利。</p></div>';
}
function draw(){
 const root=document.getElementById('aiPortfolioRoot');if(!root||!live)return;
 const a=live,n=a.next_decision||{},positions=a.positions||[],candidates=n.candidates||a.initial_candidates||[],ret=(a.equity/a.initial-1)*100;
 const cash=a.cash||0,debt=a.debt||0,mv=a.stock_value||0,actual=a.exposure||0;
 const receivable=a.receivables||0,accrued=a.accrued||0,gain=a.equity-a.initial;
 // Equity = cash + holdings + pending dividends - margin principal - unpaid interest.
 const line=(k,v,sign='')=>'<div class="m7-fund-line"><span>'+k+'</span><strong>'+sign+money(v)+'</strong></div>';
 const level=Math.max(100,Math.ceil(Math.max(actual,n.target||0)/50)*50);
 const funds='<section class="m7-card"><div class="m7-trade-heading"><h3>資金</h3><span class="m7-muted">總水位 '+pct(actual)+(n.defensive?'・防禦中':'')+'</span></div><div class="m7-level" role="img" aria-label="總水位 '+pct(actual)+'，下次個股目標 '+pct(n.target)+'"><i style="width:'+Math.min(100,actual/level*100)+'%"></i>'+(Number.isFinite(n.target)?'<b style="left:'+Math.min(100,n.target/level*100)+'%"></b>':'')+'</div><p class="m7-muted">下次個股目標 '+pct(n.target)+'，ETF 另計</p>'+line('現金',cash)+line('持股市值（含 ETF）',mv,'＋')+(receivable?line(info('尚未入帳股利','已取得但尚未發放的現金股利與股票股利價值。'),receivable,'＋'):'')+(debt?line('融資本金',debt,'−'):'')+(accrued?line(info('未付融資利息','目前持倉已產生、尚未結清的融資利息，已從帳戶淨值扣除。'),accrued,'−'):'')+'<p class="m7-muted">'+[debt?'融資維持率 '+pct(a.maintenance):'',a.interest_total?'累計融資利息 '+money(a.interest_total):''].filter(Boolean).join('・')+'</p></section>';
 const hero='<section class="m7-card m7-hero"><small>帳戶淨值</small><div class="m7-hero-main"><strong>'+money(a.equity)+'</strong><b class="'+tone(ret)+'">'+signedPct(ret)+'</b></div><small>'+esc(shortDay(a.start))+' 起 '+signedMoney(gain)+'・初始 '+money(a.initial)+'</small>'+compare(a)+'</section>';
 let body='';
 const rebound=reboundStatus(a,n);
 if(tab==='hold')body=inventory(a);
 if(tab==='plan'){
  const p=n.preview;
  if(!p||!['N7','VC-P2'].includes(p.model_version))body='<p class="m7-muted">新版交易計畫尚未產生。</p>';
  else if(n.signal_date<a.date)body='<h3>下一交易日交易計畫</h3><div class="m7-plan-head"><strong>新計畫還沒產生</strong><small>持股已更新到 '+esc(shortDay(a.date))+'，等當天大盤資料到齊後，才會排出下一交易日的計畫。</small></div>';
  else{
   const state=new Map(positions.map(x=>[x.ticker,x.shares*x.mark]));
   const actions=new Map();
   const reason={stop:'停損',exit:'換股',maintenance:'維持率調整',market_trim:'水位減碼',opening_cap:'曝險減碼',tactical_trim:'戰術減碼',core_reserve:'保留核心資金',tactical_entry:'戰術買入',entry:'核心買入'};
   let total=0,sales=0,principal=0,down=0;const bought=new Set(),sold=new Set(),notes=new Map();
   for(const o of p.orders){
    const buy=o.side==='buy';
    state.set(o.ticker,(state.get(o.ticker)||0)+(buy?1:-1)*o.gross);
    (buy?bought:sold).add(o.ticker);
    if(buy){total+=o.gross;principal+=o.principal||0;down+=o.gross-(o.principal||0)}else sales+=o.gross;
    const label=isRebound(o)?(buy?'預計現買':o.reason==='rebound_trim'?'收盤減碼':'預計現賣')+' '+shareText(o.shares)+' 股':(o.principal>0?'資':'現')+(buy?'買':'賣')+' '+shareText(o.shares/1000)+' 張'+(o.reason==='entry'||o.reason==='tactical_entry'?'':'（'+(reason[o.reason]||esc(o.reason))+'）');
    if(isRebound(o))notes.set(o.ticker,(buy&&o.ticker===etfCode?buyPrice(o)+'。<br>':'')+reboundReason(o)+'。');
    actions.set(o.ticker,[...(actions.get(o.ticker)||[]),label]);
   }
   const names=new Map([...positions,...candidates].map(x=>[x.ticker,x.name]));
   if(!names.has(etfCode))names.set(etfCode,n.etf00992A?.name||'主動群益科技創新');
   if(!names.has('0050'))names.set('0050',n.etf0050?.name||'元大台灣50');
   const held=new Map(positions.map(x=>[x.ticker,x]));
   const share=k=>p.projected.stock>0?Math.max(0,state.get(k)||0)/p.projected.stock*100:0;
   const rows=[...new Set([...actions.keys(),...held.keys(),...p.desired])].map(k=>{
    const halt=held.get(k)?.suspension||n.stocks?.[k]?.suspension,act=actions.get(k);
    const role=isRebound({ticker:k})?'反彈單':p.core.includes(k)?'核心':p.tactical.includes(k)?'戰術':held.has(k)?'原持股':'';
    const kind=halt?'halt':act?'act':state.get(k)>0?'keep':'none';
    const operation=halt?'停牌，暫不交易':act?act.join('<br>'):kind==='keep'?'續抱':'未建倉';
    const cls=kind==='act'?(bought.has(k)?'m7-up':'m7-down'):'';
    return {kind,share:share(k),html:'<div class="m7-plan-row" data-plan="'+kind+'"><span class="m7-trade-stock"><strong>'+esc(names.get(k)||n.stocks?.[k]?.name||k)+'</strong><small>'+esc(k)+(role?' · '+role:'')+'</small></span><span class="m7-plan-action '+cls+'"><b>'+operation+'</b>'+(halt?'<small>'+haltValue(halt)+'</small>':kind==='none'?'<small>在名單內，這次沒有買單</small>':'')+'</span><span class="m7-trade-numbers"><strong>'+pct(share(k))+'</strong></span>'+(act&&!halt&&notes.has(k)?'<small class="m7-plan-note">'+notes.get(k)+'</small>':'')+'</div>'};
   });
   const order={act:0,keep:1,halt:2,none:3};rows.sort((x,y)=>order[x.kind]-order[y.kind]||y.share-x.share);
   const tally=[['keep','續抱'],['halt','停牌'],['none','未建倉']].map(([k,t])=>[rows.filter(x=>x.kind===k).length,t]).filter(x=>x[0]).map(x=>x[1]+' '+x[0]+' 檔').join('、');
   const headline=p.orders.length?[bought.size?'預計買進 '+bought.size+' 檔':'',sold.size?'預計賣出 '+sold.size+' 檔':''].filter(Boolean).join('、'):'沒有預計交易';
   const flows=[[ '預計買入',total],['預計賣出／減碼',sales],['新增自備款',down],['新增融資',principal]].filter(x=>x[1]);
   body='<h3>下一交易日交易計畫</h3><div class="m7-plan-head"><strong>'+headline+'</strong><small>'+tally+'</small>'+flows.map(([k,v])=>'<div class="m7-fund-line"><span>'+k+'</span><strong>'+money(v)+'</strong></div>').join('')+'<div class="m7-fund-line"><span>'+(p.orders.length?'現金，交易前 → 預估交易後':'現金，維持不變')+'</span><strong>'+money(cash)+(p.orders.length?' → '+money(p.projected.cash):'')+'</strong></div></div><div class="m7-plan-row m7-trade-labels"><span>名稱</span><span>操作</span><span>持股占比</span></div>'+rows.map(x=>x.html).join('')+'<p class="m7-muted">'+esc(shortDay(n.signal_date))+' 訊號，以收盤價預估，開盤後按成交條件重算。反彈單另用現金，先保留個股預算。委買價與預計股數不代表成交，模擬成交請見交易紀錄。</p>';
  }
 }
 if(tab==='trades')body=tradeLedger(a);
 if(tab==='history'){
  const h=history,rs=h?.rows||[];
  body='<h3>VC-P2／F-H2.5 歷史回測</h3><p class="m7-muted">歷史回測未包含 ETF 反彈單，也未套用成交量限制。正式模擬帳戶依每日模擬成交獨立記錄。'+esc(h?.start||'')+' ～ '+esc(h?.end||'')+'</p>';
  if(!rs.length)body+='<p>新版績效資料尚未載入。</p>';
  else{
   const labels=rs.map(r=>r.model+(r.model==='VC-P2'?' 融資版':' 現金版')+' '+money(r.capital/10000)+'萬');
   body+=table(['模型／本金','年均報酬','連續年化','連續最大回撤','累積淨報酬'],rs.map((r,i)=>[labels[i],pct(r.metrics.annual_avg),pct(r.metrics.cagr),pct(r.metrics.dd),pct(r.metrics.ret)]));
   body+='<h3>逐年績效（每年本金獨立重置）</h3>'+table(['年度',...labels],Object.keys(rs[0].metrics.annual_reset||{}).map(y=>[y,...rs.map(r=>pct(r.metrics.annual_reset?.[y]))]));
   body+='<h3>交易品質</h3>'+table(['模型／本金','交易勝率','獲利因子','正報酬年數'],rs.map((r,i)=>[labels[i],pct(r.metrics.win_rate),Number.isFinite(r.metrics.profit_factor)?r.metrics.profit_factor.toFixed(2):'—',String(r.metrics.positive_years)]));
   body+='<p class="m7-muted">年均報酬為各年獨立起算之算術平均；連續年化與最大回撤來自不重置本金的連續回測，不可混用。歷史股票池可能有存續偏差；未計成交量容量限制，不代表可實現報酬。</p>';
  }
 }
 root.innerHTML='<div class="m7-page-meta">'+esc(a.model_version||'N7')+' 融資版・資料 '+esc(shortDay(a.date))+(a.status==='awaiting_first_open'?'・等待首次開盤':'')+'・<button type="button" data-m7-guide>策略規則</button></div><div class="m7-top">'+hero+funds+'</div>'+(['hold','plan'].includes(tab)?rebound:'')+'<div class="m7-tabs" role="tablist">'+[['hold','持股'],['plan','下次名單'],['trades','交易紀錄'],['history','歷史回測']].map(([id,label])=>'<button role="tab" aria-selected="'+(id===tab)+'" data-m7-tab="'+id+'">'+label+'</button>').join('')+'</div><div class="m7-panel">'+body+'</div><div class="m7-guide-links" id="m7Guide"><a href="./vcp2-strategy-guide.html?v=20261217-00992a-2" target="_blank" rel="noopener">VC-P2 融資版策略說明 ↗</a><a href="./c6-strategy-guide.html?v=20261217-00992a-2" target="_blank" rel="noopener">F-H2.5 現金版策略說明 ↗</a></div><p class="m7-muted">核心 5 檔＋戰術最多 1 檔'+(a.model_version==='VC-P2'?'，00992A 現金反彈單另計':'')+'。交易日收盤後及開盤前更新，為網站模擬帳戶。</p><details class="m7-rules"><summary>VC-P2 融資策略規則</summary><p>新增買入沿用 J1 排名，排除近20日上漲量占比低於60%且近3日平均收盤位置低於60%的股票；另要求近10個交易日至少2日位於基礎強勢股前10名。既有持股不因新增買入門檻而強制退出。核心及戰術新建倉皆須通過，依原排名遞補，合格不足保留現金，隔日開盤執行。</p><p>個股採年度 D500 科技股與市場熱力圖聯集；5、10、20日正報酬且勝過加權指數、距21日高點不超過12.5%，價格動能85%＋量能15%。核心5檔、戰術最多1檔；解除防禦後20個交易日內，若目標與實際曝險差距達20個百分點，可使用剩餘額度增持戰術股，單檔上限為核心配置的1.25倍。目標下降或核心換股資金不足時優先退出較弱戰術股。跌出前五仍可依15日相對強度與距高點22.5%條件續抱；原始進場價下跌超過15%停損。</p><p>一般目標100%，低風險最高200%，風險≥70進入25%防禦；連續3日低於50才解除，每日目標上調最多25個百分點。分數≥55且曝險超過目標40個百分點時主動減碼。個股新建倉60%融資，限整張買入、不足一張不買；一般減碼捨去、強制曝險減碼進位。手續費0.0399%最低20元、個股賣出稅0.3%、年息6.25%，零滑價。歷史績效不代表未來。</p>'+reboundRules(false)+'</details><details class="m7-rules"><summary>F-H2.5 現金策略規則</summary><p>新建倉使用前收加2.5%向下取合法報價單位的當日限價，未成交不追價。建倉後前5個交易日收盤低於調整後進場價90%且低於MA20時隔日提前退出。沿用相同 J1 強勢股排名與核心5檔續抱、15%停損規則，最多另持有5檔戰術股。全額現金交易、不融資，可買賣零股；正常目標水位80–100%，40分以下為100%，70分觸發25%防禦。連續3日低於50解除，每日目標上調最多50個百分點。</p><p>解除防禦後20個交易日內，目標與原持股曝險差距至少20個百分點且核心配置符合條件時，剩餘額度均分至合格戰術股。核心換股資金不足時按較早建倉順序退出戰術股，核心預留估算為配置額75%。分數達40且曝險超過目標40個百分點時減碼；預設手續費0.0399%最低20元、個股賣出稅0.3%，無融資利息。</p><p>現金版個股以 100 股為單位買進，前收加 2.5% 限價只適用於個股。</p>'+reboundRules(true)+'<p>網站正式模擬帳戶採融資策略，12/8收盤訊號起切換 VC-P2；F-H2.5 現金版可在<a href="https://liff.line.me/2013012923-nYuE7evg">個人策略 Tool</a>使用，兩版歷史績效均可於歷史回測查看。</p></details>';
 root.querySelectorAll('[data-m7-guide]').forEach(b=>b.onclick=()=>document.getElementById('m7Guide')?.scrollIntoView({block:'center'}));
 const period=root.querySelector('[data-m7-trade-period]');if(period)period.onchange=()=>{tradePeriod=period.value;draw()};
 const side=root.querySelector('[data-m7-trade-side]');if(side)side.onchange=()=>{tradeSide=side.value;draw()};
 root.querySelectorAll('[data-m7-inv-interest]').forEach(b=>b.onclick=()=>{inventoryInterest=b.dataset.m7InvInterest;draw()});
 root.querySelectorAll('[data-m7-interest]').forEach(b=>b.onclick=()=>{tradeInterest=b.dataset.m7Interest;draw()});
 root.querySelectorAll('[data-m7-info]').forEach(b=>b.onclick=()=>{const old=b.parentElement.querySelector('.m7-tip');root.querySelectorAll('.m7-tip').forEach(x=>x.remove());root.querySelectorAll('[data-m7-info]').forEach(x=>x.setAttribute('aria-expanded','false'));if(!old){const p=document.createElement('span');p.className='m7-tip';p.setAttribute('role','status');p.textContent=b.dataset.m7Info;b.parentElement.append(p);b.setAttribute('aria-expanded','true')}});
 root.querySelectorAll('[data-m7-scale]').forEach(b=>b.onclick=()=>{scale=scale==='linear'?'log':'linear';draw()});
 root.querySelectorAll('.m7-chart').forEach(chart=>{const obj=live,rr=bench.rows,base=rr.find(x=>x.date===obj.start),pts=[{date:base.date,equity:obj.initial},...(obj.curve||[]).filter(p=>p.date>base.date&&p.date<=obj.date)],map=new Map(rr.map(r=>[r.date,r]));const move=e=>{const rect=chart.getBoundingClientRect(),v=(e.clientX-rect.left)/rect.width*640,i=Math.max(0,Math.min(pts.length-1,Math.round((v-62)/566*(pts.length-1)))),p=pts[i],b=map.get(p.date),line=chart.querySelector('#m7-cross'),x=62+i/(pts.length-1)*566;line.setAttribute('x1',x);line.setAttribute('x2',x);line.setAttribute('visibility','visible');chart.parentElement.querySelector('.m7-chart-readout').textContent=p.date+' ｜ '+(obj.model_version||'M7')+' '+pct((p.equity/obj.initial-1)*100)+' ｜ 加權 '+pct(b?.taiex>0?(b.taiex/base.taiex-1)*100:null)+' ｜ 櫃買 '+pct(b?.otc>0?(b.otc/base.otc-1)*100:null)};chart.addEventListener('pointermove',move);chart.addEventListener('pointerdown',move)});
 root.querySelectorAll('[data-m7-tab]').forEach(b=>b.onclick=async()=>{tab=b.dataset.m7Tab;if(tab==='history'&&!history){try{history=await get('./data/ai_n7_c6_history.json')}catch{}}if((tab==='history'||tab==='performance')&&!bench){try{bench=await get('./data/ai_m7_benchmarks.json')}catch{}}draw()});
}
function load(){
 if(pending)return pending;
 const host=document.getElementById('aiPortfolioRoot');
 const prior=document.getElementById('aiLedgerNotice');
 if(prior)prior.querySelector('button').disabled=true;
 pending=Promise.all([get('./data/ai_m7_live.json'),get('./data/ai_m7_benchmarks.json').catch(()=>null)])
   .then(([a,b])=>{
     if(a.model!=='M7'||a.schema!==7)throw Error('invalid M7 ledger');
     live=a;bench=b||bench;draw();prior?.remove();
   }).catch(()=>{
     if(!host)return;
     const notice=prior||document.createElement('div');
     notice.id='aiLedgerNotice';
     notice.className='market-data-notice';
     notice.setAttribute('role','status');
     notice.textContent=live?'融資帳本更新失敗，仍顯示上次資料。':'融資帳本暫時無法讀取。';
     const retry=document.createElement('button');
     retry.type='button';retry.className='market-retry';retry.textContent='重試';
     retry.onclick=()=>load().then(()=>window.setupPageUpdateMeta?.('ai'));
     notice.append(retry);
     if(!prior)host.before(notice);
   }).finally(()=>pending=null);
 return pending;
}
window.renderAiPortfolio=force=>{if(live)draw();return force||!live?load():Promise.resolve()};
// The AI page loader calls renderAiPortfolio on first entry.
})();
