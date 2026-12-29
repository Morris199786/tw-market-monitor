/* ETF Flow v2: scoped to existing #etfFlow. Data generated from verified active-equity Sheet. */
(()=>{'use strict';
const root=document.getElementById('etfFlow');if(!root)return;
const state={tab:'etf',region:'TW',code:'00981A',stock:'2330',window:1,range:63,historyRange:63,rank:63,rankRegion:'ALL',filter:'all',logDays:5,stockPage:10,customStart:'',customEnd:'',selected:{},page:80};
const cache=new Map();let meta,base,stocksIndex,serial=0,quickRanking=[];
let marketPrices=null,marketPricesTask=null;
function getMarketPrices(){return marketPricesTask ||= readMarketPrices();}
async function readMarketPrices(){
 if(marketPrices!==null)return marketPrices;
 try{const r=await window.siteFetch('./data/etf-flow-v2/market-prices.json');
  if(!r.ok)throw Error('HTTP '+r.status);const j=await r.json();
  marketPrices=j.schema===1&&j.prices&&typeof j.prices==='object'?j.prices:{};
 }catch(e){console.warn('ETF Flow 當日市場均價暫不可用',e);marketPrices={};}
 return marketPrices;
}
function estimatedTwd(amount){
 if(amount===null||!Number.isFinite(amount))return '金額資料不足';
 const abs=Math.abs(amount),sign=amount>0?'+':amount<0?'−':'';
 return abs>=1e8?`${sign}${fmt(abs/1e8,2)} 億元`:abs>=1e4?`${sign}${fmt(abs/1e4,1)} 萬元`:`${sign}${fmt(abs,0)} 元`;
}

// Reuse the website’s market stock abbreviations. Do not infer names by substring.
let marketStockNames=new Map();
const normalizeStockName=v=>String(v??'').normalize('NFKC').trim().replace(/\s+/g,'').toLocaleLowerCase();
async function loadMarketStockNames(){
 try{
  const res=await window.siteFetch('./data/stocks.json');
  if(!res.ok)throw Error('HTTP '+res.status);
  const json=await res.json();
  marketStockNames=new Map((Array.isArray(json.stocks)?json.stocks:[])
    .filter(v=>v&&v.code&&v.name).map(v=>[String(v.code).trim(),String(v.name).trim()]));
 }catch(e){console.warn('ETF Flow 股票簡稱對照無法載入，保留代號及完整名稱查詢',e);}
}
function stockDisplayName(v){return marketStockNames.get(v.code)||v.name;}
function resolveStock(query){
 const q=normalizeStockName(query);if(!q)return {missing:true};
 const found=meta.stocks.filter(v=>[v.code,v.name,stockDisplayName(v)].some(name=>normalizeStockName(name)===q));
 return found.length===1?{stock:found[0]}:found.length>1?{ambiguous:found}: {missing:true};
}
function stockOptions(){
 const options=[];const seen=new Set();
 const add=(value,label)=>{const key=normalizeStockName(value);if(key&&!seen.has(key)){seen.add(key);options.push(`<option value="${esc(value)}" label="${esc(label)}"></option>`);}};
 for(const v of meta.stocks){
  const short=stockDisplayName(v);
  add(v.code,`${short} / ${v.name}`);
  add(short,`${v.code} ${v.name}`);
  if(v.name!==short)add(v.name,`${v.code} ${short}`);
 }
 return options.join('');
}

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,n=0)=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':Number(v).toLocaleString('zh-TW',{maximumFractionDigits:n});
const signed=(v,n=0)=>v==null?'—':`${v>0?'+':''}${fmt(v,n)}`;
const color=v=>v>0?'ef-positive':v<0?'ef-negative':'';
const money=v=>v==null?'—':signed(v/1e8,2)+' 億';
const funds=()=>meta.funds.filter(f=>state.region==='ALL'||f.region===state.region);
const fund=c=>meta.funds.find(f=>f.code===c);
async function get(file){const key=base+file;if(!cache.has(key))cache.set(key,fetch(key).then(r=>{if(!r.ok)throw Error('HTTP '+r.status+'：'+file);return r.json()}).catch(e=>{cache.delete(key);throw e}));return cache.get(key);}
// Recent days and current holdings of every fund, built at publish time. It must match
// the data version on screen; otherwise read the full per-fund files.
let recentFunds=null;
const loadRecent=()=>recentFunds||=(async()=>{const j=await window.siteExtra?.('etf_recent.json');return j?.schema===1&&base.endsWith('/'+j.path)?j.funds:null;})();
const recentFund=async c=>(await loadRecent())?.[c]||get('etfs/'+c+'.json');
const stockFile=async c=>{if(!stocksIndex)stocksIndex=await get('stock-index.json');if(!stocksIndex[c])return null;return get('stocks/'+stocksIndex[c]+'.json');};
const button=(label,k,v,active)=>`<button type="button" data-${k}="${esc(v)}" aria-pressed="${active}">${label}</button>`;
const ranges=(key,value)=>`<div class="ef-buttons ef-range-buttons">${(key==='rank'?[[1,'當日'],[5,'1週'],[21,'1個月'],[63,'3個月'],[126,'6個月'],[250,'1年']]:[[5,'1週'],[21,'1個月'],[63,'3個月'],[126,'6個月'],[250,'1年'],[750,'3年']]).map(([v,t])=>button(t,key,v,value===v)).join('')}</div>`;
const stat=(title,value,tone="")=>`<div class="ef-stat"><small>${title}</small><strong class="${tone}">${value}</strong></div>`;
const empty=t=>`<p class="ef-empty">${esc(t)}</p>`;
const card=(title,body,note='',id='')=>`<section class="ef-card"${id?` id="${esc(id)}"`:''}><div class="ef-card-heading"><h3>${title}</h3>${note?`<details class="ef-method-note"><summary aria-label="資料與計算說明" title="資料與計算說明">ⓘ</summary><p>${note}</p></details>`:''}</div>${body}</section>`;
const table=(heads,rows,extraClass='')=>`<div class="ef-table-scroll ${extraClass}"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')||`<tr><td colspan="${heads.length}">沒有符合的紀錄</td></tr>`}</tbody></table></div>`;
const tr=c=>`<tr>${c.map(x=>`<td>${x}</td>`).join('')}</tr>`;
const fundLink=c=>`<button type="button" class="ef-link" data-fund="${esc(c)}">${esc(c)} ${esc(fund(c)?.name||'')}</button>`;
function displayUpdate(value){if(!value)return '未提供';const d=new Date(value);if(!Number.isFinite(d.getTime()))return String(value);return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);}
function header(){
 const updated=displayUpdate(meta.sourceUpdated);
 const generated=new Date(meta.generated).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
 const tabs=[['etf','ETF 視角'],['stock','個股視角'],['ranking','績效排名'],['flows','整體淨申贖']];
 return `<div class="mv-head"><span class="mv-badge"><svg width="24" height="24" aria-hidden="true" viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='m2 7.5 10-5 10 5-10 5zM2 12l10 5 10-5M2 16.5l10 5 10-5'/></svg></span>
   <div class="mv-title"><h1>主動式 ETF</h1>
    <details class="ef-asof"><summary class="mv-meta">來源 ${esc(updated)}<span class="ef-total"> · ${meta.funds.length} 檔</span></summary>
    <div>追蹤 ${meta.funds.length} 檔 ETF · 資料產生於 ${esc(generated)}</div></details>
   </div>
   <button class="mv-tool" type="button" data-refresh aria-label="重新載入 ETF 資料" title="重新載入">
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11a9 9 0 0 1 16-5l2 3m0-6v6h-6M21 13a9 9 0 0 1-16 5l-2-3m0 6v-6h6"/></svg>
   </button>
  </div>
  <div class="ef-tabs mv-tabs" role="group" aria-label="ETF 觀察項目">${tabs.map(([k,t])=>button(t,'tab',k,state.tab===k)).join('')}</div>`;
}
function scopeSelect(){
 const value=state.tab==='ranking'?state.rankRegion:state.region;
 const labels=[['TW','台股主動式','台股'],['GLOBAL','海外股票主動式','海外'],['ALL','全部主動式股票','全部']];
 return `<label class="ef-scope">
   <span aria-hidden="true">${labels.find(([v])=>value===v)?.[2]||'全部'}</span>
   <select id="efRegion" aria-label="基金範圍">${labels.map(([k,t])=>`<option value="${k}" ${value===k?'selected':''}>${t}</option>`).join('')}</select>
  </label>`;
}
function finder(type){
 const etf=type==='etf',kind=etf?'Fund':'Stock';
 const value=etf?state.code:state.stock;
 const label=etf?'ETF 代號或名稱':'股票代號或名稱';
 const options=etf?funds().map(f=>`<option value="${esc(f.code)}">${esc(f.name)}</option>`).join(''):stockOptions();
 return `<form id="ef${kind}Search" class="ef-search ef-finder" role="search" aria-label="${label}">
   ${scopeSelect()}
   <div class="ef-input-wrap">
    <svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></svg>
    <input id="ef${kind}Input" list="ef${kind}s" aria-label="${label}" value="${esc(value)}" placeholder="${label}" autocomplete="off" enterkeyhint="search">
    <button type="button" class="ef-clear-input" data-clear-${type}-input aria-label="清除${etf?' ETF ':'股票'}搜尋文字" title="清除" ${value?'':'hidden'}>×</button>
   </div>
   <datalist id="ef${kind}s">${options}</datalist>
   <button type="submit">查詢</button>
  </form>`;
}
// Net changes of Taiwan-equity ETFs updated on the latest holding date. Overseas funds
// are excluded because some foreign tickers share a Taiwan stock code. Funds without
// that date are omitted; never carry forward yesterday's changes.
let topFlows=null,topWindow=1,buyTopOpen=true;
async function loadTopFlows(){
 if(topFlows)return topFlows;
 const scope=meta.funds.filter(f=>f.region==='TW');
 const latest=scope.map(f=>f.latest).filter(Boolean).sort().at(-1);
 if(!latest)return topFlows={date:null,total:scope.length,eligible:0,failed:0,windows:{}};
 const eligible=scope.filter(f=>f.latest===latest);
 // Prices and holdings are independent; calculation still waits for both.
 const [prices,responses]=await Promise.all([getMarketPrices(),Promise.allSettled(eligible.map(f=>recentFund(f.code)))]);
 const loaded=responses.filter(r=>r.status==='fulfilled').map(r=>r.value);
 const allDates=[...new Set(loaded.flatMap(e=>e.dates||[]))].filter(d=>d<=latest).sort();
 const windows={};
 for(const days of [1,5]){
  const dates=allDates.slice(-days),selected=new Set(dates),stocks=new Map();
  for(const etf of loaded){
   for(const event of etf.events||[]){
    // The first snapshot is a starting position, not a purchase.
    if(!selected.has(event.date)||!event.delta||event.date===etf.dates[0])continue;
    const code=String(event.code||'').trim();if(!/^\d{4}$/.test(code))continue;
    const item=stocks.get(code)||{code,name:event.name||'',amount:0,missing:false,buyers:new Set(),sellers:new Set()};
    const price=prices[event.date]?.[code];
    if(typeof price==='number'&&Number.isFinite(price)&&price>0)item.amount+=event.delta*price;else item.missing=true;
    (event.delta>0?item.buyers:item.sellers).add(etf.fund.code);stocks.set(code,item);
   }
  }
  const priced=[...stocks.values()].filter(v=>!v.missing);
  const pick=sign=>priced.filter(v=>v.amount*sign>0).sort((x,y)=>(y.amount-x.amount)*sign||x.code.localeCompare(y.code)).slice(0,5);
  windows[days]={dates,missing:stocks.size-priced.length,buys:pick(1),sells:pick(-1)};
 }
 topFlows={date:latest,total:scope.length,eligible:eligible.length,failed:eligible.length-loaded.length,windows};
 // Warm only the visible stock files; failures can retry on click.
 void Promise.allSettled([...windows[topWindow].buys,...windows[topWindow].sells].map(v=>stockFile(v.code)));
 return topFlows;
}
function topFlowsMarkup(){
 const d=topFlows,w=d?.windows[topWindow];
 if(!w)return '';
 const max=Math.max(0,...[...w.buys,...w.sells].map(v=>Math.abs(v.amount)));
 const side=(items,buy)=>`<div class="ef-side ${buy?'ef-positive':'ef-negative'}"><h4><span aria-hidden="true">${buy?'↗':'↘'}</span>${buy?'增持前五':'減持前五'}</h4>${items.map(v=>{
  const name=marketStockNames.get(v.code)||meta.stocks.find(s=>s.code===v.code)?.name||v.name;
  const count=[v.buyers.size?v.buyers.size+' 檔增持':'',v.sellers.size?v.sellers.size+' 檔減持':''].filter(Boolean).join('・');
  return `<button type="button" class="ef-change ef-link" data-top-buy-stock="${esc(v.code)}" title="查看 ${esc(v.code)} ${esc(name)} 的 ETF 每日持股變化"><span class="ef-identity"><strong>${esc(name)}</strong> <small>${esc(v.code)}</small></span><b class="${color(v.amount)}">${estimatedTwd(v.amount)}</b><small>${count}</small><span aria-hidden="true" class="ef-size"><i style="width:${Math.abs(v.amount)*100/max}%"></i></span></button>`;
 }).join('')||empty(buy?'沒有淨增持的股票':'沒有淨減持的股票')}</div>`;
 const first=w.dates[0],last=w.dates.at(-1);
 const range=first===last?last:first+'～'+last.slice(5);
 const status=d.failed?`<p class="ef-warning">有 ${d.failed} 檔 ETF 資料讀取失敗，榜單不完整，請重新載入。</p>`:'';
 return `<section class="ef-buy-top" aria-label="台股主動式 ETF 增持與減持金額前五名"><button type="button" class="ef-buy-top-head ef-buy-top-toggle" data-toggle-buy-top aria-expanded="${buyTopOpen}" aria-controls="efBuyTopBody"><strong>主動式 ETF 在買賣什麼</strong><span class="ef-buy-top-action">${buyTopOpen?'收合 ▴':'展開 ▾'}</span></button><div id="efBuyTopBody" ${buyTopOpen?'':'hidden'}><div class="ef-buttons ef-top-windows" role="group" aria-label="買賣排行期間">${[[1,'當日'],[5,'近5日']].map(([v,t])=>button(t,'top-window',v,topWindow===v)).join('')}</div><p class="ef-buy-top-desc">${esc(range)} · ${d.eligible}／${d.total} 檔台股主動式 ETF 已更新 · 金額為估算。${w.missing?`另有 ${w.missing} 檔股票缺少當日均價，未列入排行。`:''}</p>${status}<div class="ef-pair">${side(w.buys,true)}${side(w.sells,false)}</div><details class="ef-method-note ef-buy-top-method"><summary>計算說明</summary><p>每檔 ETF 的每日持股增減股數 × 當日成交均價，買賣相抵後依金額排序。只計入台股主動式 ETF，未更新者排除。金額非實際成交金額；持股快照差額可能含申贖與公司行動影響，非實際買進張數。</p></details></div></section>`;
}
function quickETFChoices(){
 // Three permanent quick picks plus the highest 1-month performers among TW equity ETFs.
 // The ranking uses the same 21-trading-day return and latest common market date as rankingView.
 const fixed=['00981A','00991A','00410A'].filter(code=>!!fund(code));
 const selected=new Set(fixed);
 const eligible=quickRanking.filter(v=>fund(v.code)?.region==='TW'&&Number.isFinite(v.returns?.[21]));
 const latestDate=eligible.map(v=>v.date).filter(Boolean).sort().at(-1);
 const ranked=eligible.filter(v=>v.date===latestDate)
  .sort((a,b)=>b.returns[21]-a.returns[21]||a.code.localeCompare(b.code));
 for(const row of ranked){
  if(selected.has(row.code))continue;
  selected.add(row.code);
  if(selected.size===6)break;
 }
 return [...selected];
}
function searchETF(){
 return finder('etf')+`<div class="ef-buttons ef-quick-funds" role="group" aria-label="固定 ETF 與近一個月績效前三">${quickETFChoices().map(code=>button(code,'fund',code,code===state.code)).join('')}</div>`;
}

function fundSummary(f){
 const links=[['efNavFlow','淨申贖'],['efStockHistoryAnchor','個股進出'],['efPositions','全部持股']];
 return `<div class="ef-fund-summary">
   <div><h2><span>${esc(f.code)}</span> ${esc(f.name)}</h2>
    <details class="ef-asof"><summary>最新持股日 ${esc(f.latest)} · 持股 ${fmt(f.holdingCount)} 檔</summary>
     <div>持股最早日期　${esc(f.earliest||'—')}</div>
    </details>
   </div>
   <nav class="ef-jumps" aria-label="跳到 ETF 明細">${links.map(([target,title])=>`<button type="button" data-ef-jump="${target}">${title}<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M8 2.5v11m-4.5-5L8 13l4.5-4.5"/></svg></button>`).join('')}</nav>
  </div>`;
}

// Display both directions on the same scale. Unknown amounts have no bar.
function movementPanel(changed,changeAmount,selectedDays,firstSnapshot){
 const max=changed.reduce((m,v)=>Math.max(m,Math.abs(changeAmount(v.code)??0)),0);
 const column=positive=>{
  const items=changed.filter(v=>positive?v.delta>0:v.delta<0);
  const tone=positive?'ef-positive':'ef-negative';
  const list=items.map(v=>{
   const amount=changeAmount(v.code);
   const bar=amount==null||!max?'':`<span aria-hidden="true" class="ef-size"><i style="width:${Math.abs(amount)*100/max}%"></i></span>`;
   return `<button type="button" class="ef-change ef-link" data-stock="${esc(v.code)}" aria-label="${esc(v.name)} ${esc(v.code)}，${estimatedTwd(amount)}，${signed(v.delta/1000,3)} 張，查看每日持股增減">
      <span class="ef-identity"><strong>${esc(v.name)}</strong> <small>${esc(v.code)}</small></span>
      <b class="${amount==null?'ef-unpriced':color(amount)}">${estimatedTwd(amount)}</b>
      <small>${signed(v.delta/1000,3)} 張</small>${bar}
    </button>`;
  }).join('');
  return `<div class="ef-side ${tone}"><h4><span aria-hidden="true">${positive?'↗':'↘'}</span>${positive?'增加持股':'減少持股'} <b>${items.length} 檔</b></h4>${list||empty('沒有持股變動')}</div>`;
 };
 const first=selectedDays[0],last=selectedDays.at(-1);
 const dates=first===last?esc(first):`${esc(first)}～${esc(last)} · ${selectedDays.length} 個資料日`;
 const split=changed.length
    ? `<div class="ef-pair">${column(true)}${column(false)}</div>`
    : empty(firstSnapshot?'僅有首日持股資料，尚無前一期可比較。':'這段期間的持股沒有淨變動。');
 const windows=[[1,'當日'],[3,'近3日'],[5,'近5日'],[10,'近10日']];
 const body=`<div class="ef-buttons ef-windows" role="group" aria-label="持股增減期間">${windows.map(([v,t])=>button(t,'window',v,state.window===v)).join('')}</div>
   <p class="ef-note">${dates} · 金額為估算</p>
   ${split}`;
 return card('持股增減',body,'長條以兩欄中最大的估算金額絕對值為基準。點選股票可看每日進出。首個快照不當作買入。增減清單按推估金額絕對值由大到小排列，缺價項目排在後面。推估增減金額＝每日持股增減股數 × 該日官方市場成交均價，再按區間加總。缺任一日均價就顯示資料不足。持股差額包含申贖與公司行動影響，非 ETF 實際成交金額。','efMovements');
}

function chart(id,title,data,valueLabel,series=false){
 const usable=data.filter(d=>d.value!=null);if(!usable.length)return empty('此範圍沒有可繪圖的資料');
 const chosen=state.selected[id]||data.at(-1)?.date;const sel=data.find(d=>d.date===chosen)||data.at(-1);
 if(usable.length===1)return `<p class="ef-note">${esc(usable[0].date)}：${valueLabel(usable[0].value)}，僅一筆資料，不繪製趨勢。</p>`;
 const W=640,H=278,L=100,R=14,T=21,B=44;const vals=usable.map(d=>d.value),low=Math.min(0,...vals),high=Math.max(0,...vals);const span=high-low||1;const x=i=>L+(i+.5)*(W-L-R)/data.length,y=v=>T+(high-v)/span*(H-T-B);const bw=Math.max(1,Math.min(15,(W-L-R)/data.length*.76));
 let svg=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}" data-chart="${id}" data-plot-x="${L}" data-plot-width="${W-L-R}"><title>${esc(title)}</title>`;
 for(let i=0;i<3;i++){const v=low+span*i/2,yy=y(v);svg+=`<line x1="${L}" x2="${W-R}" y1="${yy}" y2="${yy}" stroke="currentColor" opacity=".12"/><text x="${L-9}" y="${yy+5}" text-anchor="end" ${fmt(v,1).length>6?'textLength="84" lengthAdjust="spacingAndGlyphs"':''}>${fmt(v,1)}</text>`;}
 data.forEach((d,i)=>{if(d.value==null)return;svg+=`<rect x="${x(i)-bw/2}" y="${Math.min(y(d.value),y(0))}" width="${bw}" height="${Math.max(1,Math.abs(y(d.value)-y(0)))}" fill="${d.value<0?'#19846d':'#cc4757'}" opacity="${d.date===sel.date?1:.68}"><title>${esc(d.date)} ${esc(valueLabel(d.value))}</title></rect>`;});
 let priceNote='';if(series){const prices=data.map((d,i)=>({i,p:d.close})).filter(d=>d.p!=null);if(prices.length>1){const lo=Math.min(...prices.map(d=>d.p)),hi=Math.max(...prices.map(d=>d.p));let points=[];for(const d of prices){const yy=T+(hi-d.p)/(hi-lo||1)*(H-T-B);points.push(`${x(d.i)},${yy}`);}svg+=`<polyline points="${points.join(' ')}" fill="none" stroke="#327bc0" stroke-width="2"/>`;priceNote=`<p class="ef-note">藍線為還原股價（獨立刻度 ${fmt(lo,2)}～${fmt(hi,2)} 元）。</p>`;}else priceNote='<p class="ef-note">個股還原股價尚未提供，保留持股增減圖，不補畫股價線。</p>';}
 [...new Set([0,Math.floor((data.length-1)/2),data.length-1])].forEach(i=>{svg+=`<text x="${x(i)}" y="${H-8}" text-anchor="${i===0?'start':i===data.length-1?'end':'middle'}">${esc(data[i].date.slice(5))}</text>`;});
 svg+='</svg>';
 return `<div class="ef-chart" data-chart-wrap="${id}"><div class="ef-chart-selection"><label>選取日期<select data-chart-select="${id}">${data.slice().reverse().map(d=>`<option value="${d.date}" ${sel.date===d.date?'selected':''}>${d.date}</option>`).join('')}</select></label><strong class="${color(sel.value)}">${valueLabel(sel.value)}</strong>${sel.close!=null?`<span>還原收盤 ${fmt(sel.close,2)} 元</span>`:''}</div>${svg}<p class="ef-note">紅色增加、綠色減少 · ${data.length} 個資料日</p>${priceNote}</div>`;
}
function trackedChart(id,title,rows,label,series){return `<div data-ef-chart-data="${esc(JSON.stringify(rows))}">${chart(id,title,rows,label,series)}</div>`;}
async function etfView(){
 quickRanking=await get('ranking.json');
 const choices=funds();if(!choices.some(f=>f.code===state.code))state.code=choices.find(f=>f.latest)?.code||choices[0]?.code;if(!state.code)return empty('沒有符合的主動 ETF');
 const e=await get('etfs/'+state.code+'.json');const f=e.fund;
 if(!e.dates.length)return searchETF()+card(esc(f.name),empty('來源尚未提供持股資料，保留基金清單但不補零。'));
 const selectedDays=e.dates.slice(-state.window);const changes=new Map();for(const v of e.events){if(!selectedDays.includes(v.date))continue;const row=changes.get(v.code)||{...v,delta:0};row.delta+=v.delta;changes.set(v.code,row);}
 const prices=await getMarketPrices();
 // Report amounts only if every *changed* day has a valid same-day official average.
 // ETF shares are snapshot differences, not broker executions.
 const sums=new Map();
 for(const event of e.events){
  if(!selectedDays.includes(event.date)||!event.delta)continue;
  const item=sums.get(event.code)||{missing:false,amount:0};
  const price=prices[event.date]?.[event.code];
  if(f.region!=='TW'||!/^\d{4}$/.test(event.code)||typeof price!=='number'||!Number.isFinite(price)||price<=0){item.missing=true;}
  else item.amount+=event.delta*price;
  sums.set(event.code,item);
 }
 const changeAmount=code=>{const item=sums.get(code);return item&&!item.missing?item.amount:null;};
 // Rank buy/sell separately by estimated NT$ magnitude. Missing prices follow valid amounts,
 // then compare share changes, without treating unknown amount as zero.
 const changed=[...changes.values()].filter(v=>v.delta!==0).sort((a,b)=>{
  const am=changeAmount(a.code),bm=changeAmount(b.code);
  if((am===null)!==(bm===null))return am===null?1:-1;
  if(am!==null&&bm!==null&&Math.abs(bm)!==Math.abs(am))return Math.abs(bm)-Math.abs(am);
  return Math.abs(b.delta)-Math.abs(a.delta)||a.code.localeCompare(b.code);
 });
 if(!e.holdings.some(v=>v[0]===state.stock)&&!e.events.some(v=>v.code===state.stock))state.stock=e.holdings[0]?.[0]||'';
 const nav=e.nav.slice(-state.range).map(v=>({date:v.date,value:v.deltaK}));
 // One-click choice of both current holdings and previously exited positions.
 const heldSet=new Set(e.holdings.map(v=>v[0]));
 const nameByCode=new Map(e.holdings.map(v=>[v[0],v[1]]));
 const historyCodes=[...new Set([...heldSet,...e.events.map(v=>v.code)])]
  .filter(c=>meta.stocks.some(v=>v.code===c))
  .sort((a,b)=>Number(heldSet.has(b))-Number(heldSet.has(a))||a.localeCompare(b));
 const historyPicker=`<form id="efHistorySearch" class="ef-search"><label>搜尋股票<span class="ef-input-wrap"><input id="efHistoryInput" list="efHistoryOptions" value="${esc(state.stock+' '+(marketStockNames.get(state.stock)||nameByCode.get(state.stock)||meta.stocks.find(v=>v.code===state.stock)?.name||''))}" placeholder="輸入代號或簡稱，例如 2330、台積電" autocomplete="off" aria-label="搜尋這檔 ETF 曾持有的股票"><button type="button" class="ef-clear-input" data-clear-history-input aria-label="清除股票搜尋文字" title="清除">×</button></span></label><datalist id="efHistoryOptions">${historyCodes.map(c=>{
  const st=meta.stocks.find(v=>v.code===c);
  const label=marketStockNames.get(c)||nameByCode.get(c)||st?.name||c;
  return `<option value="${esc(c+' '+label)}" label="${esc(heldSet.has(c)?'目前持有':'歷史持有')}"></option>`;
 }).join('')}</datalist><button type="submit">查詢</button></form>`;
 state.historyCodes=historyCodes;
 const selected=e.dates.slice(-state.historyRange);const daily=selected.map(d=>{const ev=e.events.find(v=>v.code===state.stock&&v.date===d);return {date:d,value:d===e.dates[0]?null:ev?.delta/1000||0,close:null};});
 const sp=await stockFile(state.stock);for(const d of daily)d.close=sp?.prices?.[d.date]?.close??null;
 const comparable=daily.filter(d=>d.value!==null);
 const intervalLots=comparable.reduce((total,d)=>total+d.value,0);
 const selectedDate=state.selected['stock-flow'];
 const chosenDaily=daily.find(d=>d.date===selectedDate)||daily.at(-1);
 const intervalSummary=`<div class="ef-history-summary"><div class="ef-history-metric"><small>區間累計持股增減 · ${selected.length} 個資料日</small><strong class="${color(intervalLots)}">${comparable.length?signed(Math.round(intervalLots*1000)/1000,3)+' 張':'—'}</strong></div><div class="ef-history-metric"><small>${esc(chosenDaily?.date||'—')} 當日增減</small><strong class="${color(chosenDaily?.value)}">${chosenDaily?.value==null?'首次快照／不可比較':signed(chosenDaily.value,3)+' 張'}</strong></div></div>`;
 const lastDay=e.dates.at(-1),today=new Map(e.dates.length>1?e.events.filter(v=>v.date===lastDay).map(v=>[v.code,v.delta]):[]);
 const topWeight=Math.max(0,...e.holdings.map(v=>v[3]??0));
 const holdings=e.holdings.map(([code,name,shares,w])=>{
  const delta=today.get(code)||0;
  return tr([`<button type="button" class="ef-link ef-holding" data-stock="${esc(code)}"><strong>${esc(marketStockName(f,code,name))}</strong> <small>${esc(code)}</small></button>`,
   w==null?'—':`<span class="ef-weight">${Number(w).toFixed(2)}%${topWeight?`<i aria-hidden="true" style="width:${w*100/topWeight}%"></i>`:''}</span>`,
   `<span title="${fmt(shares/1000,3)} 張">${wholeLots(shares)}</span>`,
   e.dates.length<2?'—':`<span class="${color(delta)}">${delta?signedLots(delta):'—'}</span>`]);
 });
 return searchETF()+fundSummary(f)+movementPanel(changed,changeAmount,selectedDays,e.dates.length===1)
  +card('單檔 ETF 每日淨申贖',ranges('range',state.range)+trackedChart('nav','單檔每日淨申贖',nav,v=>v==null?'未提供':signed(v,3)+' 千受益單位'),'直接使用來源的受益權單位日變化，不從個股持股差額推算。','efNavFlow')+card(`${esc(state.code)} × ${esc(state.stock)} ${esc(marketStockNames.get(state.stock)||meta.stocks.find(v=>v.code===state.stock)?.name||'')}`,`<div data-stock-nav-code="${esc(state.stock)}" data-stock-nav-name="${esc(marketStockNames.get(state.stock)||meta.stocks.find(v=>v.code===state.stock)?.name||'')}"></div>`+historyPicker+ranges('history-range',state.historyRange)+intervalSummary+trackedChart('stock-flow','ETF對個股每日持股增減',daily,v=>v==null?'首次快照／不可比較':signed(v,3)+' 張',true),'','efStockHistoryAnchor')+card('最新完整持股',table(['股票','權重','持股(張)','當日增減'],holdings,'ef-holdings'),`點選股票即可切換上方歷史進出圖。當日增減為 ${esc(lastDay)} 與前一資料日的持股差，單位為張，可能含申贖影響。`,'efPositions');
}
// Round to whole lots, but never show a small holding or change as zero.
const wholeLots=shares=>{const n=shares/1000;return Math.abs(n)>=1?fmt(n):fmt(n,3);};
const signedLots=shares=>(shares>0?'+':'')+wholeLots(shares);
// Overseas tickers may share a Taiwan code; only Taiwan funds use the market short name.
const marketStockName=(f,code,name)=>f.region==='TW'&&marketStockNames.get(code)||name;
function stockEventAmount(v,prices){
 const f=fund(v.etf),price=prices[v.date]?.[state.stock];
 return f?.region==='TW'&&Number.isFinite(price)&&price>0&&Number.isFinite(v.delta)?v.delta*price:null;
}
function stockFlowSummary(rows,prices){
 let buy=0,sell=0,missing=0,priced=0;const buyers=new Set(),sellers=new Set();
 for(const v of rows){if(!v.delta)continue;const amount=stockEventAmount(v,prices);if(v.delta>0)buyers.add(v.etf);else sellers.add(v.etf);if(amount===null){missing++;continue;}priced++;if(amount>0)buy+=amount;else sell+=amount;}
 return {buy,sell,net:buy+sell,missing,priced,buyers:buyers.size,sellers:sellers.size};
}
// 淨賣超時直接寫淨減持，金額不帶負號，避免負負相讀。
const netLabel=n=>n<0?'淨減持':'淨增持';
const netAmount=n=>n===null?estimatedTwd(n):estimatedTwd(Math.abs(n)).replace('+','');
function stockAmountSummary(v){
 const tail=v.missing?`<p class="ef-note ef-stock-missing">另有 ${v.missing} 筆缺少當日均價或非台幣標的，合計僅含可估算紀錄。</p>`:'';
 return `<div class="ef-stock-net"><small>${v.missing?'可估算部分':'估算'}${netLabel(v.net)}金額</small><strong class="${color(v.net)}">${netAmount(v.missing&&!v.priced?null:v.net)}</strong><span>${v.buyers} 檔增加 · ${v.sellers} 檔減少</span></div><div class="ef-stock-totals"><div><small>增持金額${v.missing?'（可估算）':''}</small><strong class="ef-positive">${estimatedTwd(v.missing&&!v.priced?null:v.buy)}</strong></div><div><small>減持金額${v.missing?'（可估算）':''}</small><strong class="ef-negative">${estimatedTwd(v.missing&&!v.priced?null:v.sell)}</strong></div></div>${tail}`;
}
// Lay out recent daily changes. Taiwan-dollar amounts when any day can be priced,
// otherwise lots, so overseas stocks still show their direction.
function stockTrend(events,dates,prices){
 const days=dates.slice(-20);if(days.length<2)return '';
 const total=stockFlowSummary(events.filter(v=>days.includes(v.date)),prices),useAmount=total.priced>0||!total.missing;
 const points=days.map(date=>{
  const list=events.filter(v=>v.date===date),sum=stockFlowSummary(list,prices);
  return {date,missing:useAmount&&sum.missing,value:useAmount?sum.net:list.reduce((n,v)=>n+(v.delta||0),0)};
 });
 const short=d=>d.slice(5).replace('-','/');
 const say=n=>useAmount?netAmount(n):wholeLots(Math.abs(n))+' 張';
 const read=n=>n?`${netLabel(n)} ${say(n)}`:'沒有淨變動';
 const top=Math.max(0,...points.map(v=>v.value)),low=Math.max(0,...points.map(v=>-v.value));
 const sum=points.reduce((n,v)=>n+v.value,0);
 const note=useAmount&&total.missing?`另有 ${total.missing} 筆無法估算金額，未計入圖中。`:'';
 const sumText=`${days.length} 日合計${read(sum)}`;
 let body=empty(`近 ${days.length} 個資料日沒有可顯示的淨增減`);
 if(top||low){
  const width=330,step=width/days.length,head=top?16:2,foot=low?16:2,scale=92/(top+low),zero=head+top*scale,plotEnd=zero+low*scale+foot;
  const middle=i=>Math.min(width-34,Math.max(34,(i+.5)*step));
  const peak=(value,y)=>{if(!value)return '';const i=points.findIndex(v=>Math.abs(v.value-value)<1e-6);return `<text x="${middle(i)}" y="${y}" text-anchor="middle">${useAmount?estimatedTwd(value):signedLots(value)+' 張'}</text>`;};
  const bars=points.map((v,i)=>{
   const h=v.value?Math.max(1.5,Math.abs(v.value)*scale):0,text=`${short(v.date)} ${read(v.value)}${v.missing?'（部分缺價）':''}`;
   return `<g data-trend-day="${esc(text)}"><title>${esc(text)}</title><rect class="ef-trend-hit" x="${i*step}" y="0" width="${step}" height="${plotEnd}"/><rect class="${v.value>0?'ef-trend-up':'ef-trend-down'}" x="${i*step+1.5}" y="${v.value>0?zero-h:zero}" width="${step-3}" height="${h}" rx="1.5"/></g>`;
  }).join('');
  body=`<svg class="ef-trend" viewBox="0 0 ${width} ${plotEnd+18}" role="img" aria-label="${esc(`近 ${days.length} 個資料日每日淨增減，${sumText}`)}"><line x1="0" x2="${width}" y1="${zero}" y2="${zero}"/>${bars}<g class="ef-trend-peak">${peak(top,11)}${peak(-low,plotEnd-3)}</g><g class="ef-trend-axis"><text x="0" y="${plotEnd+14}">${short(days[0])}</text><text x="${width}" y="${plotEnd+14}" text-anchor="end">${short(days.at(-1))}</text></g></svg>`;
 }
 return card(`近 ${days.length} 日進出`,`<p class="ef-note ef-trend-read" role="status">${sumText}${top||low?' · 點長條看單日':''}</p>${body}${note?`<p class="ef-note">${note}</p>`:''}`,'紅色為淨增持、綠色為淨減持。固定顯示最近 20 個資料日，不隨上方期間變動。','efStockTrend');
}
// Current holders come from the holdings files: a fund that never changed its
// position has no event, but still holds the stock.
async function stockHolders(events,prices,periodLabel){
 const scope=funds(),results=await Promise.allSettled(scope.map(f=>recentFund(f.code)));
 const failed=results.filter(v=>v.status==='rejected').length;
 const rows=scope.flatMap((f,i)=>{
  if(results[i].status==='rejected')return [];
  const own=events.filter(v=>v.etf===f.code&&v.delta),held=results[i].value.holdings.find(h=>h[0]===state.stock);
  if(!own.length&&!held)return [];
  const sum=stockFlowSummary(own,prices);
  return [{f,held,changed:own.length>0,delta:own.reduce((n,v)=>n+v.delta,0),amount:sum.missing?null:sum.net}];
 });
 const line=v=>`<div class="ef-flow-row"><button type="button" class="ef-link" data-fund="${esc(v.f.code)}"><strong>${esc(v.f.name)}</strong><small>${esc(v.f.code)}・${v.held?`持有 ${wholeLots(v.held[2])} 張${v.held[3]==null?'':`・權重 ${Number(v.held[3]).toFixed(2)}%`}`:'已無持股'}</small></button>${v.changed?`<div><b class="${color(v.delta)}">${v.amount===null?signedLots(v.delta)+' 張':estimatedTwd(v.amount)}</b><small>${v.amount===null?'金額無法估算':signedLots(v.delta)+' 張'}</small></div>`:''}</div>`;
 const active=rows.filter(v=>v.changed).sort((a,b)=>Math.abs(b.amount??0)-Math.abs(a.amount??0)||Math.abs(b.delta)-Math.abs(a.delta));
 const idle=rows.filter(v=>!v.changed).sort((a,b)=>b.held[2]-a.held[2]);
 const scopeName={TW:'台股',GLOBAL:'海外'}[state.region]||'';
 const list=`<p class="ef-note">${esc(periodLabel)}合計 · 目前 ${rows.filter(v=>v.held).length} 檔${scopeName}主動式 ETF 持有</p>${failed?`<p class="ef-warning">有 ${failed} 檔 ETF 資料讀取失敗，名單不完整，請重新載入。</p>`:''}<div class="ef-flow-list">${active.map(line).join('')||empty('此期間沒有 ETF 增減持股')}${idle.length?`<button type="button" class="ef-idle-toggle" data-toggle-idle aria-expanded="false" aria-controls="efIdleFunds">${active.length?'其餘 ':''}${idle.length} 檔持有但沒有變動</button><div id="efIdleFunds" hidden>${idle.map(line).join('')}</div>`:''}</div>`;
 return card('哪些 ETF 在買賣',list,'依期間內買賣相抵後的估算金額排序。持有張數與權重為各 ETF 最新快照。','efStockHolders');
}
async function stockView(detailsOnly=false){
 await loadTopFlows();const prices=await getMarketPrices();
 const s=await stockFile(state.stock);const form=detailsOnly?'':finder('stock')+topFlowsMarkup();
 if(!s)return form+empty('尚無這檔股票的持股變動紀錄');
 const allowed=new Set(funds().map(f=>f.code));
 const dates=[...new Set(Object.entries(s.calendars||{}).filter(([c])=>allowed.has(c)).flatMap(([,days])=>days))].sort();
 if(state.logDays==='custom'){state.customStart=state.customStart||dates.at(-30)||dates[0]||'';state.customEnd=state.customEnd||dates.at(-1)||'';}
 const selected=state.logDays==='custom'?dates.filter(d=>(!state.customStart||d>=state.customStart)&&(!state.customEnd||d<=state.customEnd)):dates.slice(-state.logDays);
 const dateSet=new Set(selected);const allRows=s.events.filter(v=>allowed.has(v.etf)&&dateSet.has(v.date));
 const rows=allRows.filter(v=>state.filter==='all'||(state.filter==='buy'?v.delta>0:v.delta<0)).sort((a,b)=>b.date.localeCompare(a.date)||Math.abs(b.delta)-Math.abs(a.delta)||a.etf.localeCompare(b.etf));
 const groups=new Map();for(const v of rows){if(!groups.has(v.date))groups.set(v.date,[]);groups.get(v.date).push(v);}
 const visibleDays=[...groups.keys()].slice(0,state.stockPage);const shown=visibleDays.flatMap(d=>groups.get(d));
 const stock=meta.stocks.find(x=>x.code===state.stock);const name=stock?stockDisplayName(stock):'';
 const periodLabel=state.logDays==='custom'?'自訂期間':`近 ${state.logDays} 個資料日`;
 const controls=`<div class="ef-buttons">${[[5,'近5日'],[10,'近10日'],[30,'近30日'],[250,'全部'],['custom','自訂']].map(([k,t])=>button(t,'log-days',k,state.logDays===k)).join('')}</div>${state.logDays==='custom'?`<form id="efStockDates" class="ef-stock-dates"><label>起日<input type="date" name="start" value="${esc(state.customStart||dates.at(-30)||dates[0]||'')}" required></label><label>迄日<input type="date" name="end" value="${esc(state.customEnd||dates.at(-1)||'')}" required></label><button>套用</button></form>`:''}`;
 const summary=card(`${esc(state.stock)} ${esc(name)}`,`<div data-stock-nav-code="${esc(state.stock)}" data-stock-nav-name="${esc(name)}"></div>`+`<p class="ef-note">${esc(periodLabel)} · ${esc(selected[0]||'—')}～${esc(selected.at(-1)||'—')}</p>${controls}${stockAmountSummary(stockFlowSummary(allRows,prices))}<details class="ef-stock-method"><summary>計算方式與資料日期</summary><p>金額＝每日持股增減股數 × 該日市場成交均價，僅為估算，非 ETF 實際成交。持股差額可能受申贖及公司行動影響。缺價不當作零；海外標的不混入台幣合計。</p><p>期間依基金範圍共同的資料日期篩選；各 ETF 最新快照日分別列於明細。增加／減少家數可重疊，代表期間曾有該方向變動。全部顯示來源最近最多250個資料日。</p></details>`,'','efStockOverview');
 const filter=`<div class="ef-buttons">${[['all','全部'],['buy','增加'],['sell','減少']].map(([k,t])=>button(t,'filter',k,state.filter===k)).join('')}</div><p class="ef-note">${rows.length} 筆紀錄 · ${groups.size} 個日期；上方摘要涵蓋整個期間，不隨增減篩選變動。</p>`;
 const mobile=visibleDays.map(d=>{const events=groups.get(d),tot=stockFlowSummary(events,prices);return `<details class="ef-stock-day"><summary><span><strong>${esc(d)}</strong><small>${events.length} 筆 · ${tot.buyers} 檔增加／${tot.sellers} 檔減少</small></span><span class="ef-stock-day-value ${color(tot.net)}">${tot.missing?'部分合計 · ':''}${netLabel(tot.net)}<strong>${netAmount(tot.missing&&!tot.priced?null:tot.net)}</strong></span></summary><div>${events.map(v=>`<article class="ef-stock-entry"><div class="ef-stock-entry-head"><div>${fundLink(v.etf)}<small>最新快照 ${esc(fund(v.etf)?.latest||'—')}</small></div><div class="ef-stock-entry-value"><strong class="${color(v.delta)}">${estimatedTwd(stockEventAmount(v,prices))}</strong><small>${v.delta>0?'增加':v.delta<0?'減少':'不變'} ${fmt(Math.abs(v.delta)/1000,3)} 張</small></div></div><details class="ef-stock-entry-detail"><summary>持股、權重與近5／10／30日明細</summary><dl><div><dt>剩餘持股</dt><dd>${v.shares==null?'—':fmt(v.shares/1000,3)+' 張'}</dd></div><div><dt>持股權重</dt><dd>${v.weight==null?'—':fmt(v.weight,2)+'%'}</dd></div><div><dt>當日權重變化</dt><dd>${v.weightDelta==null?'—':signed(v.weightDelta,2)+' 百分點'}</dd></div><div><dt>近5日權重變化</dt><dd>${v.weight5==null?'—':signed(v.weight5,2)+' 百分點'}</dd></div>${[5,10,30].map(n=>`<div><dt>近${n}日持股增減</dt><dd>${v['flow'+n]==null?'—':signed(v['flow'+n]/1000,3)+' 張'}</dd></div>`).join('')}</dl><p class="ef-note">近5／10／30日增減依該 ETF 自己的資料日回算。</p></details></article>`).join('')}</div></details>`;}).join('')||empty('此期間沒有符合的持股紀錄');
 const body=shown.map(v=>tr([esc(v.date),fundLink(v.etf),`<span class="${color(v.delta)}">${estimatedTwd(stockEventAmount(v,prices))}</span>`,signed(v.delta/1000,3),signed(v.flow5==null?null:v.flow5/1000,3),signed(v.flow10==null?null:v.flow10/1000,3),signed(v.flow30==null?null:v.flow30/1000,3),v.shares==null?'—':fmt(v.shares/1000,3),v.weight==null?'—':fmt(v.weight,2)+'%',v.weightDelta==null?'—':signed(v.weightDelta,2)+' 百分點',v.weight5==null?'—':signed(v.weight5,2)+' 百分點',esc(fund(v.etf)?.latest||'—')]));
 const holders=await stockHolders(allRows,prices,periodLabel);
 const trend=stockTrend(s.events.filter(v=>allowed.has(v.etf)),dates,prices);
 return form+summary+`<div class="ef-stock-insight">${trend}${holders}</div>`+card('每日持股變化',filter+`<div class="ef-stock-mobile">${mobile}</div><div class="ef-stock-desktop">${table(['日期','ETF','估算增減金額','當日增減（張）','近5日（張）','近10日（張）','近30日（張）','剩餘持股（張）','權重','當日權重變化','近5日權重變化','ETF最新快照'],body)}</div>`+(visibleDays.length<groups.size?`<button type="button" data-stock-more>再顯示10個日期</button>`:''),'','efStockLog');
}
async function rankingView(){
 let data=await get('ranking.json');
 // Existing snapshots before the daily-return schema update use the same adjusted closes.
 if(state.rank===1){data=await Promise.all(data.map(async v=>{if(Object.hasOwn(v.returns,1))return v;try{const f=await get('etfs/'+v.code+'.json');const p=f.prices||[],a=p.at(-1),b=p.at(-2);const ret=a&&b&&a[0]===v.date&&Number.isFinite(a[1])&&Number.isFinite(b[1])&&b[1]>0?(a[1]/b[1]-1)*100:null;return {...v,returns:{...v.returns,1:ret}};}catch(e){console.warn('ETF daily return unavailable',v.code,e);return {...v,returns:{...v.returns,1:null}};}}));}
 // Ranking defaults to all active equity ETFs, independently of the other tabs' fund filter.
 const allowed=new Set(meta.funds.filter(f=>state.rankRegion==='ALL'||f.region===state.rankRegion).map(f=>f.code));
 const all=data.filter(v=>allowed.has(v.code)).sort((a,b)=>(b.returns[state.rank]??-Infinity)-(a.returns[state.rank]??-Infinity));
 const dates=all.filter(v=>v.returns[state.rank]!=null).map(v=>v.date).filter(Boolean);
 const latest=dates.sort().at(-1);let rank=0;
 const rows=all.map(v=>{
  const ret=v.returns[state.rank],comparable=ret!=null&&v.date===latest;
  const f=fund(v.code),name=f?.name||'';
  const note=ret==null?'歷史不足':!comparable?'行情日期落後，暫不列排名':'';
  const item=`<button type="button" class="ef-link ef-ranking-fund" data-fund="${esc(v.code)}"><strong>${esc(v.code)}</strong><span>${esc(name)}</span></button>${note?`<small class="ef-ranking-status">${note}</small>`:''}`;
  const value=ret==null?'<span class="ef-ranking-na">—</span>':`<span class="ef-ranking-return ${color(ret)}">${signed(ret,2)}%</span>`;
  return tr([comparable?++rank:'—',item,value]);
 });
 return `<div class="ef-rank-scope"><span>基金範圍</span>${scopeSelect()}<small>${esc(latest||'—')} · ${rank} 檔列入排名</small></div>`+card('主動式 ETF 績效排名',ranges('rank',state.rank)+table(['排名','ETF',state.rank===1?'當日報酬':'區間報酬'],rows,'ef-ranking-table'),'以還原收盤價計算；1／5／21／63／126／250 個交易日。當日為最新已取得收盤價相對前一交易日，非即時盤中報酬。歷史不足不縮短期間硬算；行情日期不同者不混列名次。');
}
async function flowsView(){
 const all=await get('flows.json');const data=all.slice(-state.range);const complete=data.every(v=>v.amount!=null);const sum=complete?data.reduce((s,v)=>s+v.amount,0):null;
 let selected=data.find(v=>v.date===state.selected.flows)||data.at(-1);if(!selected)return empty('尚無 NAV 與受益權單位資料');
 const sortedFunds=[...selected.funds].sort((a,b)=>{
  if((a.amount==null)!==(b.amount==null))return a.amount==null?1:-1;
  return Math.abs(b.amount??0)-Math.abs(a.amount??0)||Math.abs(b.deltaK??0)-Math.abs(a.deltaK??0);
 });
 const flowRow=v=>`<div class="ef-flow-row"><button type="button" class="ef-link" data-fund="${esc(v.code)}"><strong>${esc(fund(v.code)?.name||v.code)}</strong><small>${esc(v.code)}・NAV ${fmt(v.nav,4)}</small></button><div><b class="${color(v.amount)}">${v.amount==null?'金額資料不足':estimatedTwd(v.amount)}</b><small>${v.deltaK==null?'單位變化未提供':signed(v.deltaK,3)+' 千單位'}</small></div></div>`;
 // Only a confirmed zero counts as unchanged; missing data stays in the main list.
 const idle=sortedFunds.filter(v=>v.deltaK===0),active=sortedFunds.filter(v=>v.deltaK!==0);
 const list=`<div class="ef-flow-list"><div class="ef-flow-head"><span>ETF</span><span>推估金額／單位變化</span></div>${active.map(flowRow).join('')||empty('當日所有 ETF 的受益權單位都沒有變動')}${idle.length?`<button type="button" class="ef-idle-toggle" data-toggle-idle aria-expanded="false" aria-controls="efIdleFunds">${active.length?'其餘 ':''}${idle.length} 檔當日沒有變動</button><div id="efIdleFunds" hidden>${idle.map(flowRow).join('')}</div>`:''}</div>`;
 return card('台股主動式 ETF 每日推估淨申贖',ranges('range',state.range)+`<div class="ef-stats">${stat('選取日期',selected.date)}${stat('當日完整合計',money(selected.amount),color(selected.amount))}${stat('區間完整累計',money(sum),color(sum))}${stat('資料覆蓋',selected.covered+'／'+selected.expected+'檔')}</div>`+trackedChart('flows','台股主動ETF推估資金流',data.map(v=>({date:v.date,value:v.amount==null?null:v.amount/1e8})),v=>v==null?'資料未齊':signed(v,2)+' 億元')+(!complete?'<p class="ef-warning">區間資料不完整，暫不顯示累計金額。</p>':'')+list,'只含當日已上市的台股主動式股票 ETF。推估金額＝受益權單位日變化（千）×1,000×當日NAV，並非實際現金申贖成交額。');
}
// Keep the existing DOM mounted while data loads. Replacing the whole section with a
// loading placeholder used to collapse its height and snap mobile scroll to page top.
function positionHistory(selector='#efStockHistoryAnchor',behavior='instant'){
 const target=root.querySelector(selector);if(!target)return;
 const siteHeader=document.querySelector('body > header');
 const sticky=siteHeader&&/^(fixed|sticky)$/.test(getComputedStyle(siteHeader).position);
 const offset=sticky?Math.max(0,siteHeader.getBoundingClientRect().bottom)+12:12;
 window.scrollTo({top:Math.max(0,window.scrollY+target.getBoundingClientRect().top-offset),behavior});
}
async function updateHistory(jump=false){
 if(state.tab!=='etf')return;
 const seq=++serial;
 const previous=root.querySelector('#efStockHistoryAnchor');
 if(!previous){await render(jump?'history':'');return;}
 // Build only the history card. All content above and below remains in the DOM.
 try{
  const html=await etfView();if(seq!==serial)return;
  const scratch=document.createElement('div');scratch.innerHTML=html;
  const next=scratch.querySelector('#efStockHistoryAnchor');if(!next)return;
  const oldY=previous.getBoundingClientRect().top;
  previous.replaceWith(next);
  if(jump)positionHistory();
  else{
   // Preserve the anchor's viewport position if the updated summary changes height.
   const delta=next.getBoundingClientRect().top-oldY;
   if(Math.abs(delta)>1)window.scrollBy({top:delta,behavior:'instant'});
  }
 }catch(e){console.error('ETF history chart update failed',e);}
}
// Taps in the ranking and searches both land on the stock's own section.
async function openStock(code,scope){
 const content=root.querySelector('#efContent'),form=content?.querySelector('#efStockSearch');
 const overview=content?.querySelector('#efStockOverview');
 state.stock=code;state.region=scope;state.page=80;state.stockPage=10;
 if(!content||!form||!overview){await render('stock');return;}
 const anchor=content.querySelector('.ef-buy-top')||form;
 const seq=++serial;
 const input=form.querySelector('#efStockInput');if(input)input.value=code;
 const clear=form.querySelector('[data-clear-stock-input]');if(clear)clear.hidden=false;
 const region=root.querySelector('#efRegion');if(region){
  region.value=state.region;
  region.closest('.ef-scope').querySelector('span').textContent={TW:'台股',GLOBAL:'海外'}[state.region]||'全部';
 }
 const name=marketStockNames.get(code)||meta.stocks.find(v=>v.code===code)?.name||'';
 // Keep the search, ranking and navigation mounted. Never show the previous stock's numbers.
 const oldHeight=overview.getBoundingClientRect().height;
 overview.style.minHeight=oldHeight+'px';
 overview.innerHTML='<div class="ef-card-heading"><h3>'+esc(code+' '+name)+'</h3></div><p class="ef-note" role="status">載入個股資料…</p>';
 for(const old of content.querySelectorAll('.ef-stock-insight,#efStockLog'))old.style.visibility='hidden';
 content.setAttribute('aria-busy','true');
 positionHistory('#efStockOverview','instant');
 try{
  const html=await stockView(true);if(seq!==serial||state.tab!=='stock')return;
  // Replace only the stock results, not the datalist or the rest of the page.
  while(anchor.nextSibling)anchor.nextSibling.remove();
  anchor.insertAdjacentHTML('afterend',html);
 }catch(e){
  if(seq!==serial)return;
  while(anchor.nextSibling)anchor.nextSibling.remove();
  anchor.insertAdjacentHTML('afterend',empty('載入失敗：'+e.message));
 }finally{if(seq===serial)content.removeAttribute('aria-busy');}
}
// Answer the tap at once: move the selected tab, then show that data is on its way.
function showPending(){
 const content=root.querySelector('#efContent');if(!content)return;
 const tabs=[...root.querySelectorAll('.ef-tabs [data-tab]')],changed=tabs.some(b=>b.dataset.tab===state.tab&&b.getAttribute('aria-pressed')!=='true');
 for(const b of tabs)b.setAttribute('aria-pressed',String(b.dataset.tab===state.tab));
 content.setAttribute('aria-busy','true');
 if(!changed)return;
 content.style.minHeight=content.offsetHeight+'px';
 content.innerHTML='<p class="ef-loading" role="status">載入中…</p>';
}
async function render(scrollTarget='',restoreFocus=null){
 const seq=++serial;
 showPending();
 try{
  const html=await ({etf:etfView,stock:stockView,ranking:rankingView,flows:flowsView}[state.tab])();
  if(seq!==serial)return;
  root.innerHTML=header()+'<div id="efContent" aria-live="polite">'+html+'</div>';
  if(scrollTarget==='fund'){
   const summary=root.querySelector('.ef-fund-summary')||root.querySelector('#efFundSearch');
   if(summary){summary.tabIndex=-1;summary.focus({preventScroll:true});}
   window.scrollTo({top:0,behavior:'instant'});
  }else if(restoreFocus){
   const [attr,value]=restoreFocus;
   const trigger=[...root.querySelectorAll('['+attr+']')].find(node=>node.getAttribute(attr)===value);
   trigger?.focus({preventScroll:true});
  }
  if(scrollTarget==='history')positionHistory();
  if(scrollTarget==='stock')requestAnimationFrame(()=>{if(seq===serial&&state.tab==='stock')positionHistory('#efStockOverview',matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth');});
 }catch(e){if(seq===serial)root.innerHTML=header()+'<div id="efContent" aria-live="polite">'+empty('載入失敗：'+e.message)+'</div>';}
}
root.addEventListener('click',e=>{
 const day=e.target.closest('[data-trend-day]');
 if(day){
  for(const v of day.parentNode.querySelectorAll('[data-selected]'))v.removeAttribute('data-selected');
  day.setAttribute('data-selected','');
  root.querySelector('.ef-trend-read').textContent=day.dataset.trendDay;return;
 }
 const b=e.target.closest('button');
 if(b?.hasAttribute('data-clear-etf-input')||b?.hasAttribute('data-clear-stock-input')||b?.hasAttribute('data-clear-history-input')){
  const input=root.querySelector(b.hasAttribute('data-clear-history-input')?'#efHistoryInput':b.hasAttribute('data-clear-etf-input')?'#efFundInput':'#efStockInput');
  if(input){input.value='';b.hidden=true;input.focus();}return;
 }
 if(b){
  const d=b.dataset;
  if(d.efJump){
   const node=document.getElementById(d.efJump);
   if(node&&root.contains(node)){
    node.tabIndex=-1;
    node.focus({preventScroll:true});
    positionHistory('#'+node.id,matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth');
   }
   return;
  }
  if('toggleBuyTop'in d){
   buyTopOpen=!buyTopOpen;
   const body=root.querySelector('#efBuyTopBody');if(body)body.hidden=!buyTopOpen;
   b.setAttribute('aria-expanded',String(buyTopOpen));
   b.querySelector('.ef-buy-top-action').textContent=buyTopOpen?'收合 ▴':'展開 ▾';return;
  }
  if(d.topWindow){
   topWindow=+d.topWindow;
   root.querySelector('.ef-buy-top').outerHTML=topFlowsMarkup();
   root.querySelector(`[data-top-window="${topWindow}"]`).focus({preventScroll:true});return;
  }
  if('toggleIdle'in d){
   const list=root.querySelector('#efIdleFunds');list.hidden=!list.hidden;
   b.setAttribute('aria-expanded',String(!list.hidden));return;
  }
  if(d.topBuyStock&&state.tab==='stock'){void openStock(d.topBuyStock,'TW');return;} // the ranking counts Taiwan-equity ETFs only
  if(d.stock&&state.tab==='etf'){
   state.stock=d.stock;state.selected['stock-flow']=null;
   // Click from holdings list: one direct move to the selected chart, no top-of-page reset.
   updateHistory(true);return;
  }
  if(d.historyRange&&state.tab==='etf'&&b.closest('#efStockHistoryAnchor')){
   state.historyRange=+d.historyRange;
   // Changing range only updates the chart, not the surrounding page or scroll.
   updateHistory(false);return;
  }
  let dirty=true;
  if(d.tab){state.tab=d.tab;state.page=80;}
  else if(d.fund){state.code=d.fund;state.region=fund(d.fund)?.region||'TW';state.tab='etf';}
  else if(d.window)state.window=+d.window;
  else if(d.range)state.range=+d.range;
  else if(d.rank)state.rank=+d.rank;
  else if(d.filter){state.filter=d.filter;state.page=80;state.stockPage=10;}
  else if(d.logDays){state.logDays=d.logDays==='custom'?'custom':+d.logDays;if(state.logDays==='custom'&&!state.customStart){const inputs=root.querySelectorAll('#efStockDates input');state.customStart=inputs[0]?.value||'';}state.stockPage=10;}
  else if('stockMore'in d)state.stockPage+=10;
  else if('more'in d)state.page+=80;
  else if('refresh'in d){location.reload();return;}
  else dirty=false;
  if(dirty){
   const fromResults=d.fund&&!b.closest('.ef-quick-funds');
   const focusKey=Object.keys(d).find(k=>['tab','fund','window','range','rank','logDays','filter'].includes(k));
   render(fromResults?'fund':'',focusKey?['data-'+focusKey.replace(/[A-Z]/g,ch=>'-'+ch.toLowerCase()),d[focusKey]]:null);return;
  }
 }
 const svg=e.target.closest('svg[data-chart]');
 if(svg){
  const rows=JSON.parse(svg.closest('[data-ef-chart-data]').dataset.efChartData||'[]');if(!rows.length)return;
  const pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;
  const p=pt.matrixTransform(svg.getScreenCTM().inverse());
  const i=Math.max(0,Math.min(rows.length-1,Math.floor((p.x-Number(svg.dataset.plotX))/Number(svg.dataset.plotWidth)*rows.length)));
  state.selected[svg.dataset.chart]=rows[i].date;
  if(svg.dataset.chart==='stock-flow')updateHistory(false);
  else render();
 }
});
root.addEventListener('input',e=>{if(e.target.id==='efFundInput'||e.target.id==='efStockInput'||e.target.id==='efHistoryInput'){const clear=e.target.closest('.ef-input-wrap')?.querySelector('.ef-clear-input');if(clear)clear.hidden=!e.target.value;}});
root.addEventListener('change',e=>{if(e.target.id==='efRegion'){if(state.tab==='ranking')state.rankRegion=e.target.value;else state.region=e.target.value;state.page=80;render();}else if(e.target.dataset.chartSelect){state.selected[e.target.dataset.chartSelect]=e.target.value;if(e.target.dataset.chartSelect==='stock-flow')updateHistory(false);else render();}});
root.addEventListener('submit',e=>{if(e.target.id==='efStockDates'){e.preventDefault();const start=e.target.elements.start.value,end=e.target.elements.end.value;if(start>end){alert('起日不能晚於迄日');return;}state.customStart=start;state.customEnd=end;state.stockPage=10;render();return;}if(e.target.id==='efHistorySearch'){
 e.preventDefault();const q=root.querySelector('#efHistoryInput')?.value.trim()||'';
 const codes=state.historyCodes||[],norm=normalizeStockName(q);
 if(!norm){root.querySelector('#efHistoryInput')?.focus();return;}
 const candidates=codes.map(code=>{const v=meta.stocks.find(s=>s.code===code);return {code,names:[code,marketStockNames.get(code),v?.name].filter(Boolean)};});
 const exact=candidates.filter(v=>v.names.some(n=>normalizeStockName(n)===norm)||normalizeStockName(v.code+' '+(marketStockNames.get(v.code)||v.names[1]||''))===norm);
 const pref=candidates.filter(v=>v.names.some(n=>normalizeStockName(n).startsWith(norm)));
 const partial=candidates.filter(v=>v.names.some(n=>normalizeStockName(n).includes(norm)));
 const matched=(exact.length?exact:pref.length?pref:partial);
 if(matched.length===1){state.stock=matched[0].code;state.selected['stock-flow']=null;updateHistory(false);}
 else if(matched.length>1){alert('找到多檔符合的股票，請輸入代號或從搜尋建議中選擇：'+matched.slice(0,8).map(v=>v.code+' '+(marketStockNames.get(v.code)||v.names[1]||'')).join('、'));}
 else{alert('這檔 ETF 的持股歷史找不到這個股票，請輸入股票代號或簡稱。');}
 return;
 }if(e.target.id==='efFundSearch'){e.preventDefault();const q=root.querySelector('#efFundInput').value.trim().toLowerCase();if(!q){root.querySelector('#efFundInput').focus();return;}const f=funds().find(f=>f.code.toLowerCase()===q||f.name.toLowerCase().includes(q));if(f){state.code=f.code;render();}else alert('找不到符合範圍的主動式 ETF');}if(e.target.id==='efStockSearch'){e.preventDefault();const q=root.querySelector('#efStockInput').value.trim().toLowerCase();const match=resolveStock(q);if(match.stock){root.querySelector('.ef-search-note')?.remove();root.querySelector('#efStockInput').blur();void openStock(match.stock.code,state.region);}else if(match.ambiguous){alert('同名股票不只一檔，請改用股票代號查詢：'+match.ambiguous.map(v=>v.code+' '+stockDisplayName(v)).join('、'));}else void explainMissingStock(root.querySelector('#efStockInput').value.trim());}});
// Only stocks some fund has held are searchable. Tell a stock nobody held from a typo.
async function explainMissingStock(query){
 const form=root.querySelector('#efStockSearch');if(!form||!query)return;
 root.querySelector('.ef-search-note')?.remove();
 const note=document.createElement('p');note.className='ef-warning ef-search-note';note.setAttribute('role','status');note.textContent='查詢中…';form.after(note);
 let hit=null;const q=normalizeStockName(query);
 try{
  const r=await window.siteFetch('./data/market_flows.json');if(!r.ok)throw Error('HTTP '+r.status);
  const j=await r.json();hit=[...(j.rows||[]),...(j.excluded||[])].find(v=>[v.ticker,v.name].some(x=>normalizeStockName(x)===q));
 }catch(e){console.warn('ETF Flow 股票名稱對照暫不可用',e);}
 // The full name may be new here while the code is known.
 const known=hit&&meta.stocks.find(v=>v.code===String(hit.ticker));
 if(!note.isConnected)return;
 if(known){note.remove();void openStock(known.code,state.region);return;}
 note.textContent=hit?`${hit.name}（${hit.ticker}）：目前追蹤的 ${meta.funds.length} 檔主動式 ETF，資料裡都沒有持有過，所以沒有進出紀錄。`
  :`找不到「${query}」。請確認股票代號或名稱；只查得到主動式 ETF 持有過的股票。`;
}
let stockNavEpoch=0;
window.StockNavETF={
 capture:()=>JSON.parse(JSON.stringify(state)),
 restore:async saved=>{++stockNavEpoch;if(JSON.stringify(state)!==JSON.stringify(saved)){Object.assign(state,saved);await render();}},
 open:async code=>{const epoch=++stockNavEpoch;await boot();for(let i=0;!meta&&i<150;i++)await new Promise(r=>setTimeout(r,100));if(epoch!==stockNavEpoch)return;if(!meta)throw Error('ETF資料尚未載入');state.stock=code;state.tab='stock';state.region='ALL';state.filter='all';state.stockPage=10;state.page=80;await render();}
};
// The first view needs these files one after another. Request them together;
// each reader still awaits and reports its own file.
function warmFirstView(){
 if(state.tab!=='etf')return;
 for(const file of ['ranking.json','etfs/'+state.code+'.json'])void get(file).catch(()=>{});
 void getMarketPrices();void stockFile(state.stock).catch(()=>{});void loadRecent();
}
// Lazy load only when the existing navigation opens this section.
let started=false;async function boot(){if(started||!root.classList.contains('active'))return;started=true;root.innerHTML='<p class="ef-note">載入主動式 ETF 資料…</p>';try{const r=await fetch('./data/etf-flow-v2/manifest.json',{cache:'no-store'});if(!r.ok)throw Error('manifest HTTP '+r.status);const m=await r.json();if(m.schema!==2||!/^versions\/[a-f0-9]{12}\/$/.test(m.path))throw Error('不支援的資料版本');base='./data/etf-flow-v2/'+m.path;warmFirstView();const [nextMeta]=await Promise.all([get('meta.json'),loadMarketStockNames()]);meta=nextMeta;render();}catch(e){root.innerHTML=empty('ETF資料尚未就緒：'+e.message+'。請確認已上傳 data/etf-flow-v2 資料夾。');started=false;}}
new MutationObserver(boot).observe(root,{attributes:true,attributeFilter:['class']});boot();
})();


