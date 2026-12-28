(()=>{"use strict";
const root=document.getElementById("usInsiderRoot"), section=document.getElementById("usInsider");if(!root||!section)return;
const rail=document.getElementById("featureRail"), etf=rail?.querySelector('[data-feature="etfFlow"]');
if(etf&&!rail.querySelector('[data-feature="usInsider"]')){const card=etf.cloneNode(true);card.dataset.feature="usInsider";card.setAttribute("aria-label","美股籌碼追蹤");card.querySelector(".feature-copy b").textContent="美股籌碼追蹤";card.querySelector(".feature-copy small").textContent="內部人／個股／機構";card.onclick=()=>page("usInsider");etf.after(card);rail.querySelectorAll(".feature-index").forEach((n,i)=>n.textContent=String(i+1).padStart(2,"0"));try{const k="tw-feature-order-v4",a=JSON.parse(localStorage.getItem(k)||"null");if(Array.isArray(a)&&!a.includes("usInsider")){a.splice(a.indexOf("etfFlow")+1,0,"usInsider");localStorage.setItem(k,JSON.stringify(a));}}catch(e){}}
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const num=(v,d=2)=>v==null?"—":Number(v).toLocaleString("en-US",{maximumFractionDigits:d,minimumFractionDigits:d});
const money=v=>v==null?"—":"$"+(v>=1e6?num(v/1e6)+"M":v>=1e3?num(v/1e3,1)+"K":num(v));
const pct=v=>v==null?"—":(v>=0?"+":"")+num(v)+"%";
const gain=v=>'<span class="uii-return '+(v>0?'up':v<0?'down':'')+'">'+pct(v)+'</span>';
const stamp=v=>v?new Date(v).toLocaleString("zh-TW",{timeZone:"Asia/Taipei",hour12:false,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}):"—";
let data=null,loading=false,tab="rank",ticker="",days=20,threshold=0,search="",role="",purchase="",chartIndex=-1;
const priceBusy=new Set(),priceReady=new Set(),priceFailed=new Set();
let loadError="",loadEpoch=0;
async function getJson(url,cache="no-cache"){
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),18000);
 try{const r=await fetch(url,{cache,signal:ctrl.signal});if(!r.ok){const e=Error("HTTP "+r.status);e.status=r.status;throw e}
 const b=await r.arrayBuffer(),u=new Uint8Array(b);
 if(u[0]===31&&u[1]===139){if(typeof DecompressionStream!=="function")throw Error("gzip unsupported");return await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).json()}
 return JSON.parse(new TextDecoder().decode(b));
 }finally{clearTimeout(timer)}
}
function ensurePrices(t){
 const m=data?.price_shards?.[t];if(!m||priceReady.has(t)||priceBusy.has(t)||priceFailed.has(t))return;
 const revision=data.ui_version;priceBusy.add(t);
 getJson("./data/us_insider/"+m.file+"?v="+encodeURIComponent(m.version),"force-cache").then(v=>{
 if(data?.ui_version!==revision)return;
 if(v.ticker!==t||!Array.isArray(v.rows)||v.rows.length!==m.count||(v.rows.at(-1)?.date||null)!==m.last)throw Error("price shard mismatch");
 data.prices[t]=v.rows;priceReady.add(t);
 }).catch(()=>{if(data?.ui_version===revision)priceFailed.add(t)}).finally(()=>{priceBusy.delete(t);if(tab==="stock"&&stockGroup()?.ticker===t)render()});
}
// A tracked company can file as the seller of another company's shares, such as
// Alphabet's GV fund. Those trades are not insider trades in the tracked stock.
function dropOtherIssuers(d){
 const count=new Map();
 for(const r of [...d.transactions,...d.sales]){if(!r.issuer_cik)continue;const m=count.get(r.ticker)||new Map();m.set(r.issuer_cik,(m.get(r.issuer_cik)||0)+1);count.set(r.ticker,m)}
 d.other_issuers={};
 for(const [t,m] of count){
  if(m.size<2)continue;
  const main=[...m].sort((a,b)=>b[1]-a[1])[0][0],other=r=>r.ticker===t&&r.issuer_cik&&r.issuer_cik!==main;
  d.other_issuers[t]=d.transactions.filter(other).length+d.sales.filter(other).length;
  d.transactions=d.transactions.filter(r=>!other(r));d.sales=d.sales.filter(r=>!other(r));
 }
}
function shell(){
 root.innerHTML='<div class="uii-head"><div><h1>美股籌碼追蹤</h1></div></div><div class="uii-tabs">'+[["rank","內部人交易"],["stock","個股追蹤"],["institutional","機構持股"]].map(([k,t])=>'<button data-tab="'+k+'" aria-pressed="'+(tab===k)+'">'+t+'</button>').join("")+'</div><section class="uii-card" aria-live="polite">'+(tab==="institutional"?extraView("institutional"):loadError?'<p class="uii-warning">資料載入失敗：'+esc(loadError)+'</p><button data-retry-load>重新載入</button>':'<p>載入交易資料中…</p>')+'</section>';
 if(tab==="institutional"){bind();return}
 root.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>{tab=b.dataset.tab;render();if(tab!=="institutional")load()});
 const b=root.querySelector("[data-retry-load]");if(b)b.onclick=()=>{loadError="";load()};
}
const classNames={confirmed_market:"明確公開市場交易",discretionary_candidate:"一般交易（性質未確認）",scheduled_plan:"10b5-1預定交易",plan_uncertain:"計畫歸屬未確認",employee_plan:"員工購股",private_purchase:"協議／認購交易"};
const securityNames={local_common:"本地普通股",adr:"ADR",listed_equity:"上市股票"};
let rankSort="filed",clusterDays=14,person="",tradeSide="buy",rankDesc=true;
const easternDate=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const newFilingBadge=d=>d===easternDate()?'<span class="uii-new-filing" aria-label="美東今日申報">NEW</span>':"";
const latest=(rows,key)=>rows.map(r=>r[key]).filter(Boolean).sort().at(-1)||"";
let companyNames={};
fetch("./assets/us_ticker_names.json",{cache:"no-cache"}).then(r=>r.ok?r.json():{}).then(v=>{companyNames=v||{};if(data&&["rank","stock"].includes(tab)&&root.querySelector(".uii-row"))render()}).catch(()=>{});
const companyName=x=>{const n=String(companyNames[x.ticker]||"").replace(/\s*ADR$/i,"").trim(),kind=x.security_class==="adr"?"ADR":x.security_class==="local_common"?"本地股":"";return [n,kind].filter(Boolean).join(" ")};
// Translate a company-wide CEO/CFO only. "CEO Amazon Web Services" runs one division.
function roleLabel(role){
 const text=displayInsiderRole(role),tail="\\s*(?:$|[(/]|(?:,|&|and\\b)\\s*(?:pres|chair|board|cob|coo|cfo|ceo|director|treasurer|secretary|chief|svp|evp|founder|co-))";
 const is=t=>!/former|retired/i.test(text)&&new RegExp("(?:"+t+")"+tail,"i").test(text);
 if(is("\\bCEO|chief exec(?:utive|\\.)? officer"))return "執行長";
 if(is("\\bCFO|chief financial officer"))return "財務長";
 return ["董事","高階主管","大股東"].filter(k=>text.includes(k)).join("／")||text;
}
const ownerKey=r=>Array.isArray(r.owner_ids)&&r.owner_ids.length?[...new Set(r.owner_ids.map(String))].sort().join("|"):String(r.owner_id||r.owner);
// One reporting owner is named. Joint filings and several people keep the count.
function ownersLabel(rows){
 const names=[...new Set(rows.map(r=>r.owner))],n=ownerSet(rows).size,roles=[...new Set(rows.map(r=>roleLabel(r.role)))];
 return names.length===1?names[0]+(n>1?" 等 "+n+" 人":"")+"・"+roles.join("／"):n+" 人・"+roles.slice(0,2).join("、")+(roles.length>2?"等":"");
}
const tradeDate=d=>d?(d.slice(0,4)===String(data?.as_of||"").slice(0,4)?"":d.slice(2,4)+"/")+d.slice(5).replace("-","/"):"—";
const gapText=v=>v==null||!Number.isFinite(v)?"":Math.abs(v)<.05?"持平":(v>0?"高 ":"低 ")+num(Math.abs(v),1)+"%";
const gapPercent=(price,cost)=>{if(!cost)return "";const v=(price/cost-1)*100;return "（"+(v>0?"+":v<0?"−":"")+num(Math.abs(v),1)+"%）"};
let filtersOpen=false,historyLimit=10,peopleOpen=false,lastHistory=null;
const shortDate=d=>d?d.slice(5).replace("-","/"):"—";
const ownerSet=rows=>new Set(rows.flatMap(r=>Array.isArray(r.owner_ids)&&r.owner_ids.length?r.owner_ids:[r.owner_id||r.owner]).filter(Boolean));
function holdingChange(r){
 const post=r.post_shares,shares=r.raw_shares;
 // Transaction-row change only, not an estimate of total beneficial ownership.
 if(r.joint||r.amendment||!["D","I"].includes(r.ownership)||!Number.isFinite(post)||!Number.isFinite(shares)||shares<=0||post<shares)return null;
 const before=post-shares;
 return {before,post,shares,pct:before>0?shares/before*100:null,newPosition:before===0};
}
function cluster(g){
 const end=data.as_of,start=windowStart(clusterDays);if(!start)return {n:0,amount:0};
 const rr=selectedRows(tradeSide,clusterDays).filter(r=>securityIdentity(r)===g.key);
 return {n:ownerSet(rr).size,amount:rr.reduce((a,r)=>a+r.amount,0)};
}
function ownerHistory(g){
 const all=data.transactions.filter(r=>securityIdentity(r)===g.key&&r.purchase_class!=="employee_plan");
 const m=new Map();
 for(const r of all){const key=r.owner_id||r.owner;let a=m.get(key);if(!a)m.set(key,a={key,name:r.owner,role:r.role,rows:[],amount:0});a.rows.push(r);a.amount+=r.amount}
 return '<section class="uii-research"><div class="uii-cardhead"><h2>內部人歷史買進</h2></div><p class="uii-note">'+esc(data.start)+' ～ '+esc(data.as_of)+'；不含員工購股。</p>'+[...m.values()].sort((a,b)=>b.amount-a.amount).map(a=>'<details class="uii-person"><summary><span><strong>'+esc(a.name)+'</strong><small>'+esc(a.role)+'</small></span><span><strong>'+money(a.amount)+'</strong><small>'+a.rows.length+'筆</small></span></summary>'+a.rows.slice().sort((x,y)=>y.date.localeCompare(x.date)).map(r=>{const h=holdingChange(r);return '<div class="uii-trade"><div><b>'+esc(r.date)+'</b><small>公告 '+esc(r.filed)+'</small></div><div><b>'+money(r.amount)+'</b><small>'+esc(classNames[r.purchase_class]||"未分類")+'</small></div><div><b>'+num(r.raw_shares,0)+'股</b><small>原始成交 '+money(r.raw_price)+'</small></div><div><b>'+(h?(h.newPosition?"由零增加":pct(h.pct)):"—")+'</b><small>該列持股增加率</small></div>'+(h?'<div class="uii-holding">交易前 '+num(h.before,0)+' → 交易後 '+num(h.post,0)+' 股</div>':"")+'</div>'}).join("")+'</details>').join("")+'<p class="uii-note">僅表示該列申報部位，不等於個人全部持股。</p></section>';
}
let stockDays=240,stockKind="",stockRole="",stockSide="all";
const sideOf=r=>r.side==="sell"?"sell":"buy";
const sessions=()=>data?.trading_sessions||[];
const windowStart=(n=days)=>{const ss=sessions();return ss.length>=n?ss.at(-n):null};
const validKind=r=>r.purchase_class!=="employee_plan"&&(!purchase||(purchase==="research_buy"?["confirmed_market","discretionary_candidate"].includes(r.purchase_class):r.purchase_class===purchase));
function selectedRows(side=tradeSide,n=days,kind=purchase,identityRole=role){
 const start=windowStart(n);if(!start)return [];
 const end=data?.as_of||"";
 return [...(data?.transactions||[]),...(data?.sales||[])].filter(r=>r.date>=start&&r.date<=end&&r.filed<=end&&r.purchase_class!=="employee_plan"&&(!kind||(kind==="research_buy"?["confirmed_market","discretionary_candidate"].includes(r.purchase_class):r.purchase_class===kind))&&(!identityRole||String(r.role).includes(identityRole))&&(side==="all"||sideOf(r)===side));
}
function dailyRows(rr){
 const m=new Map();
 for(const r of rr){const k=JSON.stringify([r.ticker,r.owner_id||r.owner,r.date,sideOf(r),r.purchase_class,securityIdentity(r),r.ownership]);if(!m.has(k))m.set(k,{...r,parts:[],amount:0,shares:0,raw_shares:0});const g=m.get(k);g.parts.push(r);g.amount+=r.amount;g.shares+=r.shares;g.raw_shares+=r.raw_shares||0}
 return [...m.values()].map(g=>({...g,price:g.shares>0?g.amount/g.shares:null,raw_price:g.raw_shares>0?g.amount/g.raw_shares:null,filed:latest(g.parts,"filed")})).sort((a,b)=>b.date.localeCompare(a.date)||b.amount-a.amount)
}

function securityIdentity(r){
 const raw=String(r.security||"").trim(),cls=r.security_class||"";
 let name=raw.toLowerCase().replace(/\s+/g," ").trim();
 // Strip only explicit nominal-value suffixes, never a class designation.
 name=name.replace(/[, -]*\$[\d.,\/ -]+\s*(?:par\s+)?value(?:\s+per share)?\.?$/i,"").trim();
 name=name.replace(/^class ([a-z0-9]+) comm stock$/,"class $1 common stock");
 name=name.replace(/^comm(?:on)?\.?\s+stock$/,"common stock").replace(/^common$/,"common stock");
 if(/^(?:common stock|common shares|ordinary shares|ordinary stock)$/.test(name)&&cls==="listed_equity")name="common stock";
 return [r.ticker,cls,name].join("|");
}
function stockLabel(x,gs){
 const same=gs.filter(v=>v.ticker===x.ticker);
 if(same.length===1)return x.ticker;
 const raw=String(x.security||"");
 const cl=raw.match(/\bclass\s+([a-z0-9]+)\b/i);
 const label=x.security_class==="adr"?"ADR":x.security_class==="local_common"?"本地股":cl?"Class "+cl[1].toUpperCase():securityIdentity(x).endsWith("|common stock")?"普通股":raw;
 return x.ticker+" · "+label;
}
function stockPicker(gs,current){
 const chosen=gs.find(x=>x.key===current);
 return '<div class="uii-stock-picker"><input type="search" data-stock-search enterkeyhint="search" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="搜尋股票代號" aria-controls="uiiStockResults" aria-expanded="false" placeholder="輸入股票代號" value="'+esc(chosen?stockLabel(chosen,gs):"")+'"><button type="button" data-stock-clear aria-label="清除股票代號" style="position:absolute;right:4px;top:0;width:40px;min-height:40px;padding:0;border:0;background:transparent;font-size:22px;line-height:1;color:var(--uii-muted)">×</button><div id="uiiStockResults" class="uii-stock-results" hidden></div></div>';
}
function bindStockPicker(){
 const input=root.querySelector("[data-stock-search]"),panel=root.querySelector("#uiiStockResults");if(!input||!panel)return;
 const gs=stockCatalog();let matches=[];const clear=root.querySelector("[data-stock-clear]");input.style.setProperty("padding-right","44px","important");if(clear){clear.onpointerdown=e=>e.preventDefault();clear.onclick=()=>{input.focus();input.value="";update();};}
 const close=()=>{panel.hidden=true;input.setAttribute("aria-expanded","false")};
 const choose=x=>{if(!x)return;if(ticker!==x.key)window.StockCrossNav?.recordView();ticker=x.key;chartIndex=-1;input.blur();render()};
 const update=()=>{const q=input.value.trim().toUpperCase();if(!q){matches=[];panel.innerHTML="";close();return}matches=gs.filter(x=>x.ticker.startsWith(q)||stockLabel(x,gs).toUpperCase().includes(q)).sort((a,b)=>(b.ticker===q)-(a.ticker===q)||(b.ticker.startsWith(q))-(a.ticker.startsWith(q))||a.ticker.localeCompare(b.ticker));panel.innerHTML=matches.slice(0,8).map((x,i)=>'<button type="button" data-pick-index="'+i+'">'+esc(stockLabel(x,gs))+'</button>').join("")||'<span>找不到符合的股票</span>';panel.hidden=false;input.setAttribute("aria-expanded","true");panel.querySelectorAll("[data-pick-index]").forEach(b=>{b.onpointerdown=e=>e.preventDefault();b.onclick=()=>choose(matches[+b.dataset.pickIndex])})};
 input.onfocus=()=>{input.select();close()};input.oninput=update;input.onkeydown=e=>{if(e.key==="Escape"){close();input.value=stockLabel(gs.find(x=>x.key===ticker),gs)}else if(e.key==="Enter"&&matches.length&&(matches.length===1||matches[0].ticker===input.value.trim().toUpperCase()&&matches.filter(x=>x.ticker===matches[0].ticker).length===1)){e.preventDefault();choose(matches[0])}};
 input.onblur=()=>{close();const x=gs.find(x=>x.key===ticker);if(x)input.value=stockLabel(x,gs)};
}

function groups(side=tradeSide){
 const m=new Map();for(const x of selectedRows(side)){const key=securityIdentity(x);let g=m.get(key);if(!g)m.set(key,g={key,ticker:x.ticker,security:x.security,security_class:x.security_class,comparable:x.price_comparable===true,amount:0,shares:0,buy:0,sell:0,buyShares:0,sellShares:0,people:new Set(),rows:[]});g.amount+=x.amount;g.shares+=x.shares;const k=sideOf(x);g[k]+=x.amount;g[k+"Shares"]+=x.shares;g.people.add(x.owner_id||x.owner);g.rows.push(x)}
 return [...m.values()].map(g=>({...g,cost:g.buyShares?g.buy/g.buyShares:null,sellCost:g.sellShares?g.sell/g.sellShares:null,price:g.comparable?data.prices?.[g.ticker]?.at(-1)?.close:null})).sort((a,b)=>b.amount-a.amount)
}
function holdingMagnitude(g,side){const v=dailyRows(g.rows).filter(r=>side==="all"||sideOf(r)===side).map(dailyHolding).filter(Boolean).map(h=>Math.abs(h.pct)).filter(Number.isFinite);return v.length?Math.max(...v):null}
function dailyHolding(g){
 const rr=g.parts||[g];if(rr.some(r=>r.joint||r.amendment||r.ownership!=="D"||!Number.isFinite(r.post_shares)||!Number.isFinite(r.raw_shares)||r.raw_shares<=0))return null;
 const sign=sideOf(g)==="sell"?-1:1;
 const legs=rr.map(r=>({before:r.post_shares-sign*r.raw_shares,post:r.post_shares}));if(legs.some(x=>x.before<0||x.post<0))return null;
 // Direct holdings only; require an unambiguous chain, never add percentages.
 legs.sort((a,b)=>sign*(a.before-b.before));for(let i=1;i<legs.length;i++)if(Math.abs(legs[i-1].post-legs[i].before)>1e-6)return null;
 const before=legs[0].before,post=legs.at(-1).post;
 return {before,post,pct:before>0?(post/before-1)*100:null,newPosition:before===0&&post>0};
}
function rankValue(g,k){switch(k){case "buy":return g.buy;case "sell":return g.sell;case "net":return g.buy-g.sell;case "holding":return holdingMagnitude(g,tradeSide);case "people":return ownerSet(g.rows).size;case "date":return latest(g.rows,"date");case "filed":return latest(g.rows,"filed");case "return":{const cost=tradeSide==="sell"?g.sellCost:g.cost;return g.price!=null&&cost?100*(g.price/cost-1):null}case "cluster":return cluster(g).n;default:return g.amount}}
function compareRank(a,b){const x=rankValue(a,rankSort),y=rankValue(b,rankSort);if(x==null||y==null)return x==null?(y==null?b.amount-a.amount:1):-1;return (typeof x==="string"?x.localeCompare(y):x-y)*(rankDesc?-1:1)||b.amount-a.amount}
const extra={buybacks:null,institutional:null},extraBusy=new Set();let extraTicker="",extraPeriod="";
async function loadExtra(k){
 if(extra[k]||extraBusy.has(k))return;
 extraBusy.add(k);
 try{extra[k]=await getJson("./data/us_insider/"+k+".json")}catch(e){extra[k]={error:true}}
 finally{extraBusy.delete(k);if(tab===k)render()}
}
const institutionCache=new Map(),institutionBusy=new Map();let institutionObserver=null;const institutionQueue=new Map();let institutionPrefetchActive=0;
function queueInstitution(t,d){const k=d.updated_at+"|"+t;if(!institutionCache.has(k)&&!institutionBusy.has(k)){institutionQueue.set(k,{t,d});pumpInstitution()}}
function pumpInstitution(){while(institutionPrefetchActive<2&&institutionQueue.size){const [k,v]=institutionQueue.entries().next().value;institutionQueue.delete(k);if(tab!=="institutional"||extra.institutional!==v.d||institutionCache.has(k)||institutionBusy.has(k))continue;institutionPrefetchActive++;loadInstitution(v.t,v.d).finally(()=>{institutionPrefetchActive--;pumpInstitution()})}}
async function loadInstitution(t,d){
 const entry=d.shards?.[t];if(!entry)return;
 const key=d.updated_at+"|"+t;if(institutionCache.has(key))return institutionCache.get(key);
 if(institutionBusy.has(key))return institutionBusy.get(key);
 const task=(async()=>{try{const v=await getJson("./data/us_insider/"+entry.file+"?v="+encodeURIComponent(entry.sha256||d.updated_at),"force-cache");if(v.ticker!==t||v.rows?.length!==entry.count)throw Error("shard mismatch");institutionCache.set(key,v.rows);return v.rows}catch(e){institutionCache.set(key,null);return null}finally{institutionBusy.delete(key)}})();
 institutionBusy.set(key,task);return task;
}
function institutionDetailHtml(d,t,period){
 const rr=institutionCache.get(d.updated_at+"|"+t),g=(d.summary?.[period]||[]).find(x=>x.ticker===t);
 if(rr===null)return '<button data-institution-retry="'+esc(t)+'">重新載入</button>';
 if(!rr||!g)return "";
 return '<div class="uii-scroll uii-institution-table"><table><colgroup><col class="uii-inst-name"><col class="uii-inst-prev"><col class="uii-inst-current"><col class="uii-inst-change"><col class="uii-inst-filed"></colgroup><thead><tr><th>機構名稱</th><th>前季</th><th>本季</th><th>持股變動</th><th>申報</th></tr></thead><tbody>'+rr.filter(x=>x.period===period).sort((a,b)=>String(b.filed||"").localeCompare(String(a.filed||""))||Math.abs(b.change)-Math.abs(a.change)).map(x=>institutionRow(x,g.quarter_price)).join("")+'</tbody></table></div>';
}
function bindInstitution(){
 institutionObserver?.disconnect();institutionObserver=null;institutionQueue.clear();
 if(tab!=="institutional"||!extra.institutional?.shards)return;
 const d=extra.institutional,els=[...root.querySelectorAll("[data-institution-stock]")];
 const open=async(el)=>{const t=el.dataset.institutionStock,k=d.updated_at+"|"+t,body=el.querySelector("[data-institution-body]"),summary=el.querySelector("summary");if(!body||!summary)return;
  if(!institutionCache.has(k)){summary.setAttribute("aria-busy","true");await loadInstitution(t,d);summary.removeAttribute("aria-busy")}
  if(!el.isConnected||tab!=="institutional"||extra.institutional!==d||!institutionOpen.has(t))return;
  body.innerHTML=institutionDetailHtml(d,t,el.dataset.institutionPeriod);el.open=true;
 };
 for(const el of els){const t=el.dataset.institutionStock,summary=el.querySelector("summary");summary.onclick=e=>{e.preventDefault();if(institutionOpen.has(t)){institutionOpen.delete(t);el.open=false;summary.removeAttribute("aria-busy");return}institutionOpen.add(t);open(el)};
  el.onclick=e=>{if(e.target.closest("[data-institution-retry]")){institutionCache.delete(d.updated_at+"|"+t);open(el)}};
  if(institutionOpen.has(t)||extraTicker===t){institutionOpen.add(t);open(el)}
 }
 if(typeof IntersectionObserver!=="undefined"){institutionObserver=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){queueInstitution(e.target.dataset.institutionStock,d);institutionObserver?.unobserve(e.target)}},{rootMargin:"400px 0px"});els.forEach(el=>institutionObserver.observe(el))}
 els.slice(0,3).forEach(el=>queueInstitution(el.dataset.institutionStock,d));
}
function institutionRow(x,quarterPrice){
 const pct=x.change_pct==null?(x.previous_shares?100*x.change/x.previous_shares:null):x.change_pct;
 const cls=x.change>0?"uii-inst-up":x.change<0?"uii-inst-down":"";
 return '<tr><td title="CIK '+esc(x.cik)+'">'+esc(x.manager_name||("CIK "+x.cik))+'</td><td>'+millionShares(x.previous_shares)+'</td><td>'+millionShares(x.shares)+'</td><td class="'+cls+'">'+millionShares(x.change,true)+' 股<small>'+(Number.isFinite(quarterPrice)?signedMoney(x.change*quarterPrice):"—")+'</small><small>'+(pct==null?"—":(pct>0?"+":"")+num(pct,2)+"%")+'</small></td><td><a href="'+esc(x.url)+'" target="_blank" rel="noopener">'+esc(x.filed)+'</a></td></tr>';
}
let instSide="up",instSort="money",instDesc=true;
const quarterLabel=t=>/^\d{4}-\d{2}-\d{2}$/.test(t||"")?t.slice(0,4)+" Q"+Math.ceil(Number(t.slice(5,7))/3):t||"—";
function millionShares(v,signed=false){if(!Number.isFinite(v))return "—";const a=Math.abs(v)/1e6;return (v<0?"-":signed&&v>0?"+":"")+(a>0&&a<.005?"<0.01":a.toFixed(2))+"M"}
function institutionShards(d){
 const names=Object.keys(d.shards||{}).sort(),periods=Object.keys(d.summary||{}).sort().reverse(),period=periods.includes(extraPeriod)?extraPeriod:periods[0];
 const opts='<select data-field="extraTicker"><option value="">全部追蹤股票</option>'+names.map(t=>'<option '+(t===extraTicker?'selected':'')+'>'+esc(t)+'</option>').join("")+'</select>';
 const sel='<select data-field="extraPeriod">'+periods.map(t=>'<option value="'+esc(t)+'" '+(t===period?'selected':'')+'>'+esc(quarterLabel(t))+'</option>').join("")+'</select>';
 const header='<section class="uii-card"><div class="uii-cardhead"><h2>機構持股變動</h2><span>13F · 季末</span></div><div class="uii-rank-controls">'+opts+sel+'</div><details class="uii-stockhelp"><summary>資料範圍說明</summary><p>'+esc(d.note)+'</p></details>'+(d.missing_expected_period?'<p class="uii-warning">最新完整資料尚未補齊 '+esc(d.expected_period)+'；目前 '+esc(d.latest_period)+'</p>':'');
 const groups=(d.summary?.[period]||[]).filter(g=>(!extraTicker||g.ticker===extraTicker)&&(instSide==="all"|| (instSide==="up"?g.change>0:g.change<0))).slice().sort((a,b)=>{const v=g=>instSort==="shares"?g.change:instSort==="pct"?g.change_pct:instSort==="up"?g.up:instSort==="down"?g.down:instSort==="ratio"?(g.up/(g.up+g.down+g.flat||1)):g.estimated_change_usd;const x=v(a),y=v(b);if(x==null||y==null)return x==null?(y==null?0:1):-1;return (instSide==="down"&&["money","shares","pct"].includes(instSort)?x-y:instSide==="all"&&["money","shares","pct"].includes(instSort)?Math.abs(y)-Math.abs(x):y-x)*(instDesc?1:-1)});
 const controls='<div class="uii-side">'+[["up","淨增持"],["down","淨減持"],["all","全部"]].map(([v,t])=>'<button data-inst-side="'+v+'" aria-pressed="'+(instSide===v)+'">'+t+'</button>').join("")+'</div><div class="uii-rank-controls"><select data-field="instSort">'+[["money","估算淨變動金額"],["shares","淨變動股數"],["pct","持股變動率"],["up","增持機構家數"],["down","減持機構家數"],["ratio","增持機構占比"]].map(([v,t])=>'<option value="'+v+'" '+(instSort===v?"selected":"")+'>'+t+'</option>').join("")+'</select><button data-inst-dir>'+(instDesc?"預設順序":"反向排序")+'</button></div>';
 return header+controls+(!(d.summary?.[period]||[]).some(g=>Number.isFinite(g.estimated_change_usd))?'<p class="uii-warning">季末估算金額尚未取得，暫可選擇股數排序。</p>':"")+groups.map(g=>{
 const key=d.updated_at+"|"+g.ticker,loaded=institutionCache.has(key),rr=institutionCache.get(key);
 const cls=g.change>0?"uii-inst-up":g.change<0?"uii-inst-down":"",total=g.up+g.down+g.flat||1;
 const summary='<summary><span><strong>'+esc(g.ticker)+'</strong><small><span class="uii-inst-up">增持 '+num(g.up,0)+'家</span>／<span class="uii-inst-down">減持 '+num(g.down,0)+'家</span>／不變 '+num(g.flat,0)+'家</small><span class="uii-inst-bar"><i style="width:'+100*g.up/total+'%"></i><i style="width:'+100*g.down/total+'%"></i><i style="width:'+100*g.flat/total+'%"></i></span></span><span><strong class="'+cls+'">'+(Number.isFinite(g.estimated_change_usd)?signedMoney(g.estimated_change_usd):"金額未取得")+'</strong><small class="'+cls+'">'+millionShares(g.change,true)+' 股</small><small>估算淨變動</small></span></summary>';
 return '<details class="uii-person" data-institution-stock="'+esc(g.ticker)+'" data-institution-period="'+esc(period)+'">'+summary+'<div data-institution-body></div></details>'
 }).join("")+'</section>'
}
const institutionOpen=new Set();
function extraView(k){
 const d=extra[k];if(!d){loadExtra(k);return '<p class="uii-note">載入 SEC 資料中…</p>'}
 if(d.error)return '<section class="uii-card"><h2>資料尚未建立</h2><p class="uii-note">尚未取得已驗證的 SEC 資料，不代表沒有回購或機構持股。</p><button data-extra-retry>重新載入</button></section>';
 if(k==="institutional"&&d.schema_version===2&&d.shards)return institutionShards(d);
 const rr=d.rows||[],names=[...new Set(rr.map(x=>x.ticker))].sort();
 const rows=rr.filter(x=>!extraTicker||x.ticker===extraTicker);
 const options='<select data-field="extraTicker"><option value="">全部已取得股票</option>'+names.map(t=>'<option '+(t===extraTicker?'selected':'')+'>'+esc(t)+'</option>').join("")+'</select>';
 if(k==="buybacks"){
  const mode=extraPeriod==="history"?"history":"latest";
  const tickers=[...new Set([...Object.keys(d.coverage||{}),...names])].sort();
  const stockSelect='<select data-field="extraTicker" aria-label="股票"><option value="">全部追蹤股票</option>'+tickers.map(t=>'<option '+(t===extraTicker?'selected':'')+'>'+esc(t)+'</option>').join("")+'</select>';
  const periodSelect='<select data-field="extraPeriod" aria-label="回購統計期間"><option value="latest" '+(mode==="latest"?"selected":"")+'>各公司最新一季</option><option value="history" '+(mode==="history"?"selected":"")+'>全部歷史紀錄</option></select>';
  const duration=x=>Math.round((Date.parse(x.end)-Date.parse(x.start))/86400000)+1;
  const quarter=x=>x.period_scope==="quarter"||(duration(x)>=70&&duration(x)<=110);
  const grouped=new Map();
  for(const x of rows){const key=x.ticker+"|"+x.start+"|"+x.end;if(!grouped.has(key))grouped.set(key,{ticker:x.ticker,start:x.start,end:x.end,items:{}});const items=grouped.get(key).items,prev=items[x.kind];if(!prev||x.filed>prev.filed||(x.filed===prev.filed&&x.unit==="USD"))items[x.kind]=x}
  for(const x of d.supplemental_rows||[]){if(!["payments","shares"].includes(x.kind))continue;const same=[...grouped.values()].filter(g=>g.ticker===x.ticker&&g.end===x.end&&quarter(g));if(x.period_scope==="quarter"&&same.length===1){if(!same[0].items[x.kind])same[0].items[x.kind]=x;continue;}if(x.period_scope!=="quarter"||same.length)continue;const key=x.ticker+"|explicit-quarter|"+x.end;if(!grouped.has(key))grouped.set(key,{ticker:x.ticker,start:"",end:x.end,period_scope:"quarter",items:{}});const items=grouped.get(key).items;if(!items[x.kind]||items[x.kind].filed<x.filed)items[x.kind]=x;}
  const groups=[...grouped.values()].sort((a,b)=>b.end.localeCompare(a.end)||a.start.localeCompare(b.start));
  const selected=tickers.filter(t=>!extraTicker||t===extraTicker);
  const value=(x,kind)=>!x?"未取得":kind==="shares"?num(x.value,0)+" 股":(x.unit==="USD"||x.unit==="USD/shares"?"$":esc(x.unit.split("/")[0])+" ")+(kind==="payments"?(x.value>=1e6?num(x.value/1e6)+"M":num(x.value,0)):num(x.value,2));
  const renderGroup=g=>{const a=g.items.payments,b=g.items.shares;const zero=a?.value===0||b?.value===0,positive=a?.value>0||b?.value>0;const state=zero&&positive?"揭露不一致":positive?"已回購":zero?"未回購":"未確認";
   const plan=(d.supplemental_rows||[]).filter(x=>x.ticker===g.ticker&&x.end===g.end&&["authorization","remaining"].includes(x.kind));const links=[...new Map([...Object.values(g.items),...plan].map(x=>[x.url,x])).values()].sort((a,b)=>b.filed.localeCompare(a.filed));
   return '<tr><td><strong>'+esc(g.ticker)+'</strong><small>'+esc(g.end)+'</small><small>'+ (quarter(g)?"單季":"累計／其他")+'</small></td><td><strong>'+value(a,"payments")+'</strong><small>'+value(b,"shares")+'</small>'+plan.map(x=>'<small>'+ (x.kind==='authorization'?'授權 ':'剩餘 ')+value(x,'payments')+'</small>').join('')+'</td><td><span class="'+(positive&&!zero?"uii-inst-up":"")+'">'+state+'</span><small>'+links.map(x=>'<a href="'+esc(x.url)+'" target="_blank" rel="noopener">'+esc(x.filed)+'</a>').join(" ／ ")+'</small></td></tr>'};
  const missing=[];let shown=groups;
  if(mode==="latest"){shown=selected.flatMap(t=>{const g=groups.find(x=>x.ticker===t&&quarter(x));if(!g){missing.push(t);return []}return [g]});shown.sort((a,b)=>b.end.localeCompare(a.end)||a.ticker.localeCompare(b.ticker))}
  const body=shown.map(renderGroup).join("");
  return '<section class="uii-card"><div class="uii-cardhead"><h2>公司庫藏股｜實際回購</h2><span>SEC財報</span></div><div class="uii-rank-controls">'+stockSelect+periodSelect+'</div><table class="uii-buyback-table" style="width:100%;table-layout:fixed"><colgroup><col style="width:28%"><col style="width:39%"><col style="width:33%"></colgroup><thead><tr><th style="text-align:left">股票／期末</th><th style="text-align:right">金額／股數</th><th style="text-align:right">狀態／申報日</th></tr></thead><tbody>'+body+'</tbody></table>'+(!body?'<p class="uii-note">未取得符合條件的回購資料</p>':"")+(missing.length?'<details class="uii-status"><summary>未取得單季資料（'+missing.length+'檔）</summary><p>'+esc(missing.join("、"))+'</p></details>':"")+'</section>'
 }
 const periods=[...new Set(rows.map(x=>x.period))].sort().reverse(),period=periods.includes(extraPeriod)?extraPeriod:periods[0];
 const sel='<select data-field="extraPeriod">'+periods.map(t=>'<option '+(t===period?'selected':'')+'>'+esc(t)+'</option>').join("")+'</select>';
 const m=new Map();for(const x of rows.filter(x=>x.period===period)){let g=m.get(x.ticker);if(!g)m.set(x.ticker,g={ticker:x.ticker,up:0,down:0,flat:0,change:0,rows:[]});g[x.change>0?"up":x.change<0?"down":"flat"]++;g.change+=x.change;g.rows.push(x)}
 return '<section class="uii-card"><div class="uii-cardhead"><h2>機構持股變動</h2><span>13F · 季末</span></div><div class="uii-rank-controls">'+options+sel+'</div><p class="uii-note">目前 CUSIP 已核對 '+(d.coverage||[]).length+' 檔；'+esc(d.note)+'</p>'+[...m.values()].sort((a,b)=>b.change-a.change).map(g=>'<details class="uii-person"><summary><span><strong>'+esc(g.ticker)+'</strong><small>增持 '+g.up+'／減持 '+g.down+'／不變 '+g.flat+'</small></span><span><strong>'+num(g.change,0)+' 股</strong><small>配對申報淨變動</small></span></summary><div class="uii-scroll uii-institution-table"><table><colgroup><col class="uii-inst-name"><col class="uii-inst-prev"><col class="uii-inst-current"><col class="uii-inst-change"><col class="uii-inst-filed"></colgroup><thead><tr><th>機構名稱</th><th>前季</th><th>本季</th><th>持股變動</th><th>申報</th></tr></thead><tbody>'+g.rows.slice().sort((a,b)=>String(b.filed||"").localeCompare(String(a.filed||""))||Math.abs(b.change)-Math.abs(a.change)).map(x=>institutionRow(x)).join("")+'</tbody></table></div></details>').join("")+'</section>'
}
function overviewStatus(g,items){
 const bit=(label,value)=>'<div><small>'+esc(label)+'</small><strong>'+esc(String(value))+'</strong></div>';
 let bits=[];
 if(tab==="sales")return "";
 if(tab==="buybacks"){
  const d=extra.buybacks;if(!d||d.error)return "";
  const rr=d.rows||[],latest=new Map();
  for(const x of rr){const n=(Date.parse(x.end)-Date.parse(x.start))/86400000+1;if(n<70||n>110)continue;const prev=latest.get(x.ticker);if(!prev||x.end>prev.end)latest.set(x.ticker,{end:x.end,rows:[x]});else if(x.end===prev.end)prev.rows.push(x)}
  const vals=[...latest.values()],positive=vals.filter(v=>v.rows.some(x=>["payments","shares"].includes(x.kind)&&x.value>0)).length;
  bits=[bit("已取得單季紀錄",latest.size+" 家"),bit("最近取得單季有回購",positive+" 家"),bit("最新SEC申報",rr.map(x=>x.filed).sort().at(-1)||"—")];
 }else if(tab==="institutional"){
  const d=extra.institutional;if(!d||d.error)return "";
  const periods=Object.keys(d.summary||{}).sort().reverse(),p=periods.includes(extraPeriod)?extraPeriod:periods[0],v=d.summary?.[p]||[];
  bits=[bit("持股季度",quarterLabel(p)),bit("本季有比較資料",v.length+" 檔"),bit("拆股調整",d.split_adjusted?"已調整":"尚未調整")];
 }else{
  if(!data)return "";
  if(tab==="stock")return "";
  if(tab==="rank"){
   if(tradeSide!=="all")return "";
   const buy=items.reduce((a,x)=>a+x.buy,0),sell=items.reduce((a,x)=>a+x.sell,0),total=buy+sell,ready=!!windowStart(),saleReady=!!data?.classification_version;
   const count=side=>{const rr=items.flatMap(x=>x.rows).filter(r=>sideOf(r)===side);return ownerSet(rr).size+'人 · '+new Set(rr.map(r=>r.date)).size+'日'};
   return '<div class="uii-overview uii-context-overview"><div><small>累計買進</small><strong class="uii-inst-up">'+(tradeSide==="sell"?"—":ready?money(buy):"未取得")+'</strong><small>'+(tradeSide==="sell"?"":count("buy"))+'</small></div><div><small>累計賣出</small><strong class="uii-inst-down">'+(tradeSide==="buy"?"—":ready&&saleReady?money(sell):"未取得")+'</strong><small>'+(tradeSide==="buy"||!saleReady?"":count("sell"))+'</small></div><div><small>淨買賣額</small><strong class="'+(buy-sell<0?"uii-inst-down":"uii-inst-up")+'">'+(tradeSide==="all"&&ready&&saleReady?signedMoney(buy-sell):"—")+'</strong></div></div>'+(ready&&total>0?'<div class="uii-flow"><i style="width:'+100*buy/total+'%"></i><i style="width:'+100*sell/total+'%"></i></div>':"");

  }
  if(tab==="test")bits=[bit("回測資料起日",data.start||"—"),bit("回測資料迄日",data.as_of||"—")];
 }
 return '<div class="uii-overview uii-context-overview">'+bits.join("")+'</div>';
}
function salesView(){
 if(!data?.classification_version)return '<section class="uii-card"><h2>內部人賣出</h2><p>尚未取得新版賣出資料。</p></section>';
 const start=new Date(Date.parse(data.as_of)-(days-1)*86400000).toISOString().slice(0,10);
 const rr=(data.sales||[]).filter(x=>x.date>=start&&x.date<=data.as_of&&(!role||String(x.role).includes(role))&&(!search||[x.ticker,x.owner].join(" ").toUpperCase().includes(search.toUpperCase()))).sort((a,b)=>b.filed.localeCompare(a.filed)||b.amount-a.amount);
 const total=rr.reduce((a,x)=>a+x.amount,0);
 return '<section class="uii-card"><div class="uii-cardhead"><h2>內部人賣出紀錄</h2><span>Form 4 · S類</span></div><div class="uii-overview"><div><small>累計賣出金額</small><strong>'+money(total)+'</strong></div><div><small>交易筆數</small><strong>'+rr.length+'</strong></div></div><div class="uii-rank-controls"><select data-field="days" aria-label="觀察期間">'+[7,30,90,365].map(n=>'<option value="'+n+'" '+(days===n?"selected":"")+'>近'+n+'日</option>').join("")+'</select><input data-field="search" placeholder="搜尋代號或內部人" value="'+esc(search)+'"></div><div class="uii-scroll"><table><thead><tr><th>股票／內部人</th><th>賣出金額</th><th>交易／申報日</th></tr></thead><tbody>'+rr.map(x=>'<tr><td><strong>'+esc(x.ticker)+'</strong><small>'+esc(x.owner)+'</small><small>'+esc(classNames[x.purchase_class]||"未分類")+'</small></td><td>'+money(x.amount)+'<small>'+num(x.raw_shares,0)+'股</small></td><td>'+esc(x.date)+'<small><a href="'+esc(x.url)+'" target="_blank" rel="noopener">'+esc(x.filed)+'</a></small></td></tr>').join("")+'</tbody></table></div>'+(rr.length?"":'<p>沒有符合篩選條件的已取得賣出紀錄。</p>')+'</section>';
}
function render(){if(!data){shell();return}if(tab==="sales"){tab="rank";tradeSide="sell"}if(!["rank","stock","institutional"].includes(tab))tab="rank";const g=groups(tab==="stock"?"all":tradeSide),items=g.filter(x=>x.amount>=threshold);items.sort(compareRank);root.innerHTML='<div class="uii-head"><div><h1>美股籌碼追蹤</h1></div></div><div class="uii-meta">更新 '+esc(stamp(data?.updated_at).slice(5))+'・行情 '+esc(shortDate(data?.price_as_of))+'・美元</div><div class="uii-tabs">'+[["rank","內部人交易"],["stock","個股追蹤"],["institutional","機構持股"]].map(([k,t])=>'<button data-tab="'+k+'" aria-pressed="'+(tab===k)+'">'+t+'</button>').join("")+ '</div>'+(tab==="rank"?'<section class="uii-card uii-shared-panel uii-rank-workspace">'+sideControls():overviewStatus(g,items))+(data?.stale_prices?.length?'<p class="uii-warning">部分行情尚未更新至 '+esc(data.expected_price_as_of)+'，報酬以實際行情日期為準。</p>':"")+''+(tab==="rank"?rankTools():"")+''+(tab==="rank"?overviewStatus(g,items)+rank(items)+'</section>':'<div class="uii-content">'+(tab==="stock"?stock():extraView("institutional"))+'</div>');bind()}
function rankTools(){
 const active=[threshold,role,purchase].filter(Boolean).length;
 return '<div class="uii-tools"><div class="uii-quick"><select data-field="days" aria-label="期間">'+[5,10,20,60,120,240].map(n=>'<option '+(days===n?"selected":"")+' value="'+n+'">近 '+n+' 日</option>').join("")+'</select><select data-field="rankSort" aria-label="排序">'+rankSorts().map(([v,t])=>'<option value="'+v+'" '+(rankSort===v?"selected":"")+'>'+t+'</option>').join("")+'</select><button type="button" data-filters aria-expanded="'+filtersOpen+'" aria-controls="uiiFilters">篩選'+(active?" "+active:"")+'</button></div><div id="uiiFilters" class="uii-filters" '+(filtersOpen?"":"hidden")+'><select data-field="threshold" aria-label="最低累計交易金額">'+[0,100000,250000,500000,1000000,2000000,5000000,10000000].map(n=>'<option '+(threshold===n?"selected":"")+' value="'+n+'">'+(n?money(n)+"以上":"全部金額")+'</option>').join("")+'</select><select data-field="role" aria-label="職位">'+["","CEO","CFO","董事","高階主管","大股東"].map(n=>'<option '+(role===n?"selected":"")+' value="'+n+'">'+(n||"全部身分")+'</option>').join("")+'</select><div class="uii-purchase-control"><select data-field="purchase" aria-label="交易類型">'+[["research_buy","一般交易"],["scheduled_plan","預定交易"],["private_purchase","協議交易"],["","全部交易"]].map(([v,t])=>'<option '+(purchase===v?"selected":"")+' value="'+v+'">'+t+'</option>').join("")+'</select><button type="button" class="uii-help-toggle" data-purchase-help aria-label="交易類型說明" aria-expanded="false" aria-controls="uiiPurchaseHelp"><span aria-hidden="true">!</span></button></div><div id="uiiPurchaseHelp" class="uii-purchase-help" hidden><div class="uii-help-head"><strong>交易類型說明</strong><button type="button" data-purchase-help-close aria-label="關閉交易類型說明">×</button></div><p><strong>一般交易</strong>：公開市場交易及未發現特殊條件的買賣，不代表已確認投資動機。</p><p><strong>預定交易</strong>：明確依10b5-1計畫執行。</p><p><strong>協議交易</strong>：私募、認購或私人協議交易。</p><p><strong>全部交易</strong>：包含上述及計畫歸屬未確認交易，不含員工購股、獎勵、贈與及抵稅。</p></div><button type="button" data-sort-dir>'+(["date","filed"].includes(rankSort)?(rankDesc?"由新到舊":"由舊到新"):(rankDesc?"由大到小":"由小到大"))+'</button></div></div>';
}
function rankSorts(){return [["amount","交易總額"],["buy","買進金額"],["sell","賣出金額"],["net","淨買賣額"],["holding",tradeSide==="buy"?"最大增持幅度":tradeSide==="sell"?"最大減持幅度":"最大持股變動幅度"],["date","最近交易日"],["filed","最近申報日"],["people","交易人數"],["cluster","同步交易人數"],["return","成交價相對股價"]]}
function sideControls(){return '<div class="uii-side">'+[["buy","買進"],["sell","賣出"],["all","全部"]].map(([v,t])=>'<button data-side="'+v+'" aria-pressed="'+(tradeSide===v)+'">'+t+'</button>').join("")+'</div>'}
function rank(items){
 const ready=!!windowStart(),saleReady=!!data?.classification_version,all=tradeSide==="all";
 const row=g=>{
  const legs=all?["buy","sell"].filter(k=>g[k+"Shares"]>0&&(k!=="sell"||saleReady)):[tradeSide],dates=new Set(g.rows.map(x=>x.date)).size;
  const values=legs.map(k=>{
   const cost=k==="buy"?g.cost:g.sellCost,missing=k==="sell"&&!saleReady;
   return '<strong class="'+(k==="buy"?"uii-inst-up":"uii-inst-down")+'" aria-label="'+(k==="buy"?"買進金額":"賣出金額")+'">'+(missing?"未取得":(all?(k==="buy"?"+":"−"):"")+money(g[k]))+'</strong><small>均價 '+num(cost)+(all&&g.price!=null&&cost?"，現價"+gapText((g.price/cost-1)*100):"")+'</small>';
  }).join("");
  return '<div class="uii-row"><div><span class="uii-row-title"><button class="uii-stocklink" data-stock="'+esc(g.key)+'">'+esc(g.ticker)+'</button> <span>'+esc(companyName(g))+'</span></span><small>'+esc(ownersLabel(g.rows))+'</small><small>'+(dates>1?dates+" 天，最近 ":"")+tradeDate(latest(g.rows,"date"))+' 成交・'+newFilingBadge(latest(g.rows,"filed"))+tradeDate(latest(g.rows,"filed"))+' 申報</small></div><div>'+values+'<small>'+(g.price!=null?"現價 "+num(g.price)+(all?"":gapPercent(g.price,tradeSide==="sell"?g.sellCost:g.cost)):g.comparable?"現價未取得":"證券不同，不比現價")+'</small></div></div>';
 };
 return '<div class="uii-research uii-rank-results"><div class="uii-list-count">'+items.length+' 組'+({buy:"買進",sell:"賣出"}[tradeSide]||"交易")+'</div>'+(!ready?'<p class="uii-warning">尚未取得完整交易日曆，暫不顯示該期間排行。</p>':!saleReady&&tradeSide!=="buy"?'<p class="uii-warning">新版賣出資料尚未建立。</p>':"")+items.map(row).join("")+(!items.length&&ready?'<p>沒有符合條件的已取得交易。</p>':"")+'</div>'
}
function stockCatalog(){
 const m=new Map();for(const r of [...(data?.transactions||[]),...(data?.sales||[])]){const k=securityIdentity(r);if(!m.has(k))m.set(k,{key:k,ticker:r.ticker,security:r.security,security_class:r.security_class,comparable:r.price_comparable===true})}
 for(const t of Object.keys(data?.coverage||{})){if(![...m.values()].some(x=>x.ticker===t))m.set(t+"||",{key:t+"||",ticker:t,security:"",comparable:false})}
 return [...m.values()].sort((a,b)=>a.ticker.localeCompare(b.ticker)||a.security.localeCompare(b.security))
}
function stockGroup(n=stockDays){
 const c=stockCatalog().find(x=>x.key===ticker);if(!c)return null;
 const start=windowStart(n),end=data?.as_of||"";
 const rr=selectedRows(stockSide,n,stockKind,stockRole).filter(r=>securityIdentity(r)===c.key);
 const buys=rr.filter(r=>sideOf(r)==="buy"),sells=rr.filter(r=>sideOf(r)==="sell"),sum=(a,k)=>a.reduce((v,r)=>v+(r[k]||0),0),buy=sum(buys,"amount"),sell=sum(sells,"amount"),bs=sum(buys,"shares"),ss=sum(sells,"shares");
 return {...c,rows:rr,buy,sell,amount:buy+sell,cost:bs?buy/bs:null,sellCost:ss?sell/ss:null,price:c.comparable?data.prices?.[c.ticker]?.at(-1)?.close:null,ready:!!start}
}
const signedMoney=v=>(v<0?"-":v>0?"+":"")+money(Math.abs(v));
function displayInsiderRole(v){return String(v||"").replace(/\s*\**\s*see\s+remarks\b/gi,"").replace(/\s*\*+\s*$/g,"").trim()||"未揭露職稱"}
function stockDailyTrades(rr){
 const m=new Map();
 for(const r of rr){
  // Joint filings retain the entire reporting-owner set; never attribute to one person.
  const owners=Array.isArray(r.owner_ids)&&r.owner_ids.length?[...new Set(r.owner_ids.map(String))].sort():[String(r.owner_id||r.owner)];
  const k=JSON.stringify([securityIdentity(r),owners,r.date,sideOf(r)]);
  if(!m.has(k))m.set(k,{...r,parts:[],amount:0,raw_shares:0});
  const g=m.get(k);g.parts.push(r);g.amount+=r.amount;g.raw_shares+=r.raw_shares;
 }
 return [...m.values()].map(g=>({...g,raw_price:g.raw_shares>0?g.amount/g.raw_shares:null,filed:latest(g.parts,"filed"),roles:[...new Set(g.parts.map(r=>displayInsiderRole(r.role)).filter(Boolean))].join("／")})).sort((a,b)=>String(b.filed||"").localeCompare(String(a.filed||""))||b.date.localeCompare(a.date)||b.amount-a.amount||String(a.owner).localeCompare(String(b.owner)));
}

function stockHistory(g,date="",mode="through"){
 const mark=[g.key,date,mode,stockSide,stockDays,stockKind,stockRole].join("|");
 if(lastHistory?.mark!==mark)historyLimit=10;
 lastHistory={mark,args:[g,date,mode]};
 const trades=stockDailyTrades(g.rows.filter(r=>!date||(mode==="day"?r.date===date:r.date<=date)));
 const rows=trades.slice(0,historyLimit).map(r=>{
  const sell=sideOf(r)==="sell",dates=[...new Set(r.parts.map(x=>x.filed).filter(Boolean))].sort(),plan=r.parts.every(x=>x.purchase_class==="scheduled_plan");
  const parts=r.parts.map(x=>'<div class="uii-stock-trade-part"><span>'+num(x.raw_shares,0)+'股 × '+num(x.raw_price)+'</span><strong>'+money(x.amount)+'</strong><small>'+esc(classNames[x.purchase_class]||"未分類")+' · '+esc(x.ownership||"")+' · <a href="'+esc(x.url)+'" target="_blank" rel="noopener">'+esc(x.filed)+' SEC</a></small></div>').join("");
  return '<details class="uii-trade-row"><summary class="uii-row"><div><span class="uii-row-title"><strong>'+tradeDate(r.date)+'</strong> <span>'+esc(r.owner)+(ownerSet([r]).size>1?" 等 "+ownerSet([r]).size+" 人":"")+'</span></span><small>'+num(r.raw_shares,0)+' 股 × '+num(r.raw_price)+(plan?' <span class="uii-tag">預定交易</span>':"")+'</small></div><div><strong class="'+(sell?"uii-inst-down":"uii-inst-up")+'">'+(sell?"−":"+")+money(r.amount)+'</strong><small>'+newFilingBadge(dates.at(-1))+tradeDate(dates.at(-1))+' 申報</small></div></summary><div class="uii-trade-parts"><small>'+esc(r.roles)+'</small>'+parts+'</div></details>';
 }).join("");
 return '<div class="uii-cardhead"><h2>交易明細</h2><span>'+trades.length+' 組</span></div><div class="uii-history-filter" '+(date?"":"hidden")+'><span>'+(mode==="day"?"單日交易 ":"截至 ")+esc(date)+'</span><button type="button" data-history-clear>顯示全部紀錄</button></div>'+rows+(trades.length>historyLimit?'<button type="button" class="uii-more" data-history-more>再顯示 '+Math.min(10,trades.length-historyLimit)+' 組</button>':"")+(!rows?'<p>'+(date?(mode==="day"?"當日沒有符合條件的交易。":"截至此日沒有符合條件的交易。"):"此期間沒有符合條件的已取得交易。")+'</p>':"");
}
function stockPeople(g){
 const m=new Map();
 for(const r of g.rows){const k=ownerKey(r);if(!m.has(k))m.set(k,{rows:[],buy:0,sell:0,buyShares:0,sellShares:0});const v=m.get(k),side=sideOf(r);v.rows.push(r);v[side]+=r.amount;v[side+"Shares"]+=r.shares}
 const list=[...m.values()].sort((a,b)=>Math.max(b.buy,b.sell)-Math.max(a.buy,a.sell));if(!list.length)return "";
 const max=Math.max(1,...list.flatMap(v=>[v.buy,v.sell]));
 const row=v=>{
  const legs=["buy","sell"].filter(k=>v[k+"Shares"]>0),days=k=>new Set(v.rows.filter(r=>sideOf(r)===k).map(r=>r.date)).size;
  return '<div class="uii-row"><div><strong>'+esc(v.rows[0].owner)+(ownerSet(v.rows).size>1?" 等 "+ownerSet(v.rows).size+" 人":"")+'</strong><small>'+esc(roleLabel(v.rows.slice().sort((a,b)=>b.date.localeCompare(a.date))[0].role))+legs.map(k=>"・"+(k==="buy"?"買 ":"賣 ")+days(k)+" 天").join("")+'・最近 '+tradeDate(latest(v.rows,"date"))+'</small>'+legs.map(k=>'<span class="uii-size" aria-hidden="true"><i class="'+k+'" style="width:'+100*v[k]/max+'%"></i></span>').join("")+'</div><div>'+legs.map(k=>'<strong class="'+(k==="buy"?"uii-inst-up":"uii-inst-down")+'">'+(k==="buy"?"+":"−")+money(v[k])+'</strong><small>均價 '+num(v[k]/v[k+"Shares"])+'</small>').join("")+'</div></div>';
 };
 const title=g.buy>0&&g.sell>0?"誰在買賣":g.sell>0?"誰在賣":"誰在買";
 return '<section class="uii-card uii-people"><div class="uii-cardhead"><h2>'+title+'</h2><span>期間合計</span></div>'+list.slice(0,5).map(row).join("")+(list.length>5?'<div data-people-rest '+(peopleOpen?"":"hidden")+'>'+list.slice(5).map(row).join("")+'</div><button type="button" class="uii-more" data-people-more aria-expanded="'+peopleOpen+'">'+(peopleOpen?"收合":"其餘 "+(list.length-5)+" 位")+'</button>':"")+'</section>';
}
function stockHeadline(g,saleReady){
 const n=k=>ownerSet(g.rows.filter(r=>sideOf(r)===k)).size,d=k=>new Set(g.rows.filter(r=>sideOf(r)===k).map(r=>r.date)).size;
 const partial=!saleReady&&stockSide!=="buy",both=stockSide==="all"&&!partial,net=g.buy-g.sell;
 const showSell=stockSide==="sell"||(both&&net<0),amount=both?Math.abs(net):stockSide==="sell"?g.sell:g.buy;
 const label=partial&&stockSide==="sell"?"賣出資料未取得":both?(net<0?"內部人淨賣出":net>0?"內部人淨買進":"內部人買賣金額"):stockSide==="sell"?"內部人賣出":"內部人買進";
 const say=k=>{const t=k==="buy"?"買進":"賣出";return k==="sell"&&!saleReady?"賣出資料未取得":n(k)?n(k)+" 人"+t+"（"+d(k)+" 天）"+(both&&g.buy>0&&g.sell>0?" "+money(g[k]):""):"沒有人"+t};
 const sides=stockSide==="all"?(g.sell>g.buy?["sell","buy"]:["buy","sell"]):[stockSide];
 const costs=[["buy",g.cost],["sell",g.sellCost]].filter(x=>x[1]);
 return '<div class="uii-headline"><small>近 '+stockDays+' 個交易日，'+label+'</small><strong class="'+(amount?(showSell?"uii-inst-down":"uii-inst-up"):"")+'">'+(partial&&stockSide==="sell"?"—":money(amount))+'</strong><small>'+sides.map(say).join("・")+'</small></div>'+(both&&g.buy>0&&g.sell>0?'<div class="uii-flow"><i style="width:'+100*g.buy/g.amount+'%"></i><i style="width:'+100*g.sell/g.amount+'%"></i></div>':"")+(costs.length?'<div class="uii-summary">'+costs.map(([k,c])=>'<span>'+(k==="buy"?"買進":"賣出")+'均價 <b>'+money(c)+'</b>'+(g.price!=null?'，現價比它'+(gapText((g.price/c-1)*100)==="持平"?'<b>持平</b>':'<b>'+gapText((g.price/c-1)*100)+'</b>'):"")+'</span>').join("")+'</div>':"");
}
function stock(){
 const gs=stockCatalog();if(!gs.length)return '<p>尚無可選個股資料。</p>';if(!gs.some(x=>x.key===ticker)){const old=String(ticker||"").split("|");const key=securityIdentity({ticker:old[0],security_class:old[1],security:old.slice(2).join("|")});ticker=gs.find(x=>x.key===key)?.key||gs.find(x=>x.ticker===old[0])?.key||gs[0].key;}
 const g=stockGroup();ensurePrices(g.ticker);const start=windowStart(stockDays),prices=start?(data.prices?.[g.ticker]||[]).filter(x=>x.date>=start&&x.date<=data.as_of):[];
 const saleReady=!!data.classification_version;
 const select=(field,opts,v)=>'<select data-field="'+field+'">'+opts.map(([k,t])=>'<option value="'+esc(k)+'" '+(String(k)===String(v)?"selected":"")+'>'+esc(t)+'</option>').join("")+'</select>';
 const controls='<div class="uii-stockfilters">'+stockPicker(gs,ticker)+'<div class="uii-side">'+[["buy","買進"],["sell","賣出"],["all","全部"]].map(([v,t])=>'<button data-stock-side="'+v+'" aria-pressed="'+(stockSide===v)+'">'+t+'</button>').join("")+'</div><div class="uii-stockgrid">'+select("stockDays",[5,10,20,60,120,240].map(n=>[n,"近 "+n+" 日"]),stockDays)+select("stockKind",[["research_buy","一般交易"],["scheduled_plan","預定交易"],["private_purchase","協議交易"],["","全部交易"]],stockKind)+select("stockRole",["","CEO","CFO","董事","高階主管","大股東"].map(x=>[x,x||"全部身分"]),stockRole)+'</div><details class="uii-stockhelp"><summary>交易類型說明</summary><p>一般交易：公開市場及性質未確認的一般買賣。預定交易：明確依10b5-1計畫。協議交易：私人協議或認購。全部交易包含計畫歸屬未確認的買賣，不含員工購股、獎勵、贈與及抵稅。</p></details></div>';
 if(!g.ready)return '<section class="uii-card"><h2>個股追蹤</h2>'+controls+'<p class="uii-warning">尚未取得足夠交易日曆，不能判定此期間交易金額。</p></section>';
 return '<section class="uii-card uii-shared-panel uii-stock-workspace">'+controls+'</section><section class="uii-card"><div class="uii-cardhead"><h2>'+esc(stockLabel(g,gs))+' <span>'+esc(companyNames[g.ticker]||"")+'</span></h2><span>'+(g.price!=null?"現價 "+money(g.price):g.comparable?"現價未取得":"證券不同，不比現價")+'</span></div>'+stockHeadline(g,saleReady)+(prices.length>=2?chart(prices,g.comparable?g:{...g,cost:null,sellCost:null,priceOnly:true}):(priceBusy.has(g.ticker)?'<p>載入個股走勢中…</p>':priceFailed.has(g.ticker)?'<p class="uii-warning">股價載入失敗 <button data-price-retry>重新載入</button></p>':'<p>此期間尚未取得足夠股價資料。</p>'))+(data.other_issuers?.[g.ticker]?'<p class="uii-note">另有 '+data.other_issuers[g.ticker]+' 筆是這家公司買賣其他公司的股票，未計入。</p>':'')+'</section>'+stockPeople(g)+'<section class="uii-card" data-stock-history>'+stockHistory(g,chartIndex>=0&&chartIndex<prices.length-1?prices[chartIndex]?.date||"":"")+'</section>'
}
function chartReadout(p,g,i){
 const v=p[i];if(!v)return "";const rr=g.rows.filter(r=>r.date===v.date&&(stockSide==="all"||sideOf(r)===stockSide));
 return v.date+"　收盤 $"+num(v.close)+["buy","sell"].map(k=>{const q=rr.filter(r=>sideOf(r)===k);const amt=q.reduce((a,r)=>a+r.amount,0),sh=q.reduce((a,r)=>a+r.shares,0);return q.length?"　"+(k==="buy"?"買進 ":"賣出 ")+money(amt)+" · 均價 "+money(sh?amt/sh:null)+" · "+q.length+"筆":""}).join("")+(g.rows.some(r=>r.filed===v.date&&(stockSide==="all"||sideOf(r)===stockSide))?"　SEC申報日":"");
}
let stockViewport={key:"",start:0,count:0};
function chartWindow(p,g){const key=[g.key,stockDays,p[0]?.date,p.at(-1)?.date].join("|");if(stockViewport.key!==key)stockViewport={key,start:0,count:p.length};const count=Math.max(Math.min(10,p.length),Math.min(p.length,stockViewport.count||p.length));const start=Math.max(0,Math.min(p.length-count,stockViewport.start));return {start,count};}
function chart(p,g){
 if(p.length<2)return '<p>此期間歷史行情不足。</p>';
 const full=p,view=chartWindow(full,g),offset=view.start;p=full.slice(offset,offset+view.count);
 const daily=new Map();
 for(const r of g.rows){if(stockSide!=="all"&&sideOf(r)!==stockSide)continue;const k=r.date+"|"+sideOf(r),v=daily.get(k)||{date:r.date,side:sideOf(r),shares:0,amount:0,n:0};v.shares+=r.shares;v.amount+=r.amount;v.n++;daily.set(k,v)}
 const marks=[...daily.values()].filter(v=>v.shares>0).map(v=>({...v,price:v.amount/v.shares,i:p.findIndex(x=>x.date===v.date)})).filter(v=>v.i>=0).map(v=>({...v,plotPrice:g.priceOnly?p[v.i].close:v.price}));
 const vals=[...p.map(x=>x.close),...marks.map(x=>x.plotPrice)].filter(v=>Number.isFinite(v)&&v>0),lo=Math.min(...vals)*.98,hi=Math.max(...vals)*1.02;
 const X=i=>44+i*544/(p.length-1),Y=v=>264-(v-lo)/(hi-lo)*236,idx=chartIndex<0?full.length-1:Math.min(chartIndex,full.length-1),localIdx=idx-offset;
 const max=Math.max(1,...marks.map(x=>x.amount)),ticks=[...new Set([0,Math.round((p.length-1)/3),Math.round((p.length-1)*2/3),p.length-1])],filing=new Set(g.rows.filter(r=>stockSide==="all"||sideOf(r)===stockSide).map(x=>x.filed));
 const color=k=>k==="buy"?"#269b62":"#c53b40";
 return '<div class="uii-chart"><small>'+(g.priceOnly?"藍：ADR收盤價 · 綠點：買進 · 紅點：賣出。點位為交易日收盤價，非成交價；不疊合不同證券口徑的成交成本。":"藍線收盤價・綠點買進・紅點賣出・虛線均價・灰線申報日")+'</small><div class="uii-chart-range" '+(p.length===full.length?"hidden":"")+'><small data-chart-window>'+esc(p[0].date)+' ～ '+esc(p.at(-1).date)+'</small><button type="button" data-chart-reset>恢復全圖</button></div><svg data-price-chart style="touch-action:none;user-select:none;-webkit-user-select:none" viewBox="0 0 612 310" role="img" aria-label="近'+stockDays+'交易日股價與內部人成本">'+
 [0,1,2,3,4].map(i=>{const v=lo+(hi-lo)*i/4;return '<line x1="44" x2="588" y1="'+Y(v)+'" y2="'+Y(v)+'" stroke="currentColor" opacity=".15"/><text x="38" y="'+Y(v)+'" text-anchor="end" fill="currentColor" font-size="14">'+num(v,0)+'</text>'}).join("")+
 '<polyline fill="none" stroke="#648fcf" stroke-width="2.5" points="'+p.map((v,i)=>X(i)+","+Y(v.close)).join(" ")+'"/>'+
 [["buy",g.cost],["sell",g.sellCost]].filter(x=>(stockSide==="all"||x[0]===stockSide)&&Number.isFinite(x[1])&&x[1]>=lo&&x[1]<=hi).map(([k,v])=>'<line x1="44" x2="588" y1="'+Y(v)+'" y2="'+Y(v)+'" stroke="'+color(k)+'" stroke-width="1.5" stroke-dasharray="5 4"/>').join("")+
 p.map((v,i)=>filing.has(v.date)?'<line x1="'+X(i)+'" x2="'+X(i)+'" y1="26" y2="264" stroke="currentColor" opacity=".25" stroke-dasharray="2 5"/>':"").join("")+
 marks.map(v=>'<circle data-trade-index="'+(v.i+offset)+'" data-trade-side="'+v.side+'" cx="'+(X(v.i)+(g.priceOnly&&marks.some(w=>w.i===v.i&&w.side!==v.side)?(v.side==="buy"?-5:5):0))+'" cy="'+Y(v.plotPrice)+'" r="'+(4+6*Math.sqrt(v.amount/max))+'" fill="'+color(v.side)+'" stroke="white" stroke-width="1"><title>'+esc(v.date+" "+(v.side==="buy"?"買進":"賣出")+" "+money(v.amount)+" · 均價 "+money(v.price))+'</title></circle>').join("")+
 '<line pointer-events="none" data-crosshair visibility="'+(localIdx>=0&&localIdx<p.length?"visible":"hidden")+'" x1="'+X(localIdx)+'" x2="'+X(localIdx)+'" y1="26" y2="264" stroke="currentColor" stroke-dasharray="3 3"/>'+
 ticks.map(i=>'<text x="'+X(i)+'" y="291" text-anchor="'+(i===0?'start':i===p.length-1?'end':'middle')+'" fill="currentColor" font-size="14">'+esc(p[i].date.slice(5).replace("-","/"))+'</text>').join("")+
 '</svg><input type="range" data-chart min="0" max="'+(full.length-1)+'" value="'+idx+'" aria-label="查價線"><div class="uii-chart-readout" data-chart-readout>'+esc(chartReadout(full,g,idx))+'</div></div>'
}
let testMetric="mean",testTicker="",testFactor="amount",testDetail=null;
const horizons=[5,10,20,60];
function researchEvents(){
 const m=new Map();
 for(const r of data?.transactions||[]){
  if(!r.research_eligible||!r.owner_id||!r.filed)continue;
  const k=JSON.stringify([r.ticker,r.owner_id,r.filed]);let e=m.get(k);
  if(!e)m.set(k,e={ticker:r.ticker,owner:r.owner,owner_id:r.owner_id,filed:r.filed,amount:0,rows:[]});
  e.amount+=r.amount;e.rows.push(r);
 }
 const events=[...m.values()];
 for(const e of events){
  const p=data.prices?.[e.ticker]||[],i=p.findIndex(x=>x.date>e.filed);
  e.entry=i>=0?p[i]:null;e.outcomes={};
  for(const h of horizons){const q=i>=0?p[i+h-1]:null;e.outcomes[h]=q&&e.entry.open>0?{date:q.date,close:q.close,ret:(q.close/e.entry.open-1)*100}:null}
  const changes=e.rows.map(holdingChange).filter(Boolean).map(x=>x.pct).filter(Number.isFinite);e.holding=changes.length?Math.max(...changes):null;
  const prior=new Date(Date.parse(e.filed)-13*86400000).toISOString().slice(0,10);
  e.cluster=new Set(events.filter(x=>x.ticker===e.ticker&&x.filed>=prior&&x.filed<=e.filed).map(x=>x.owner_id)).size;
  const known=p.filter(x=>x.date<e.filed).slice(-120);e.drawdown=known.length>=20?(1-known.at(-1).close/Math.max(...known.map(x=>x.close)))*100:null;
 }
 return events;
}
function backtest(){
 const all=researchEvents(), events=all.filter(e=>!testTicker||e.ticker===testTicker);
 const defs={amount:[100000,250000,500000,1000000,2000000,5000000,10000000],holding:[5,10,20,50],cluster:[2,3,5],drawdown:[10,20,30]};
 const labels={amount:"買進金額",holding:"單列持股增加率",cluster:"14日公告同步人數",drawdown:"距近120交易日高點跌幅"};
 const metrics=[["mean","平均報酬"],["median","中位數"],["win","勝率"],["n","有效樣本"]];
 const label=t=>testFactor==="amount"?(t>=1e6?"$"+t/1e6+"M":"$"+t/1e3+"K"):t+(testFactor==="cluster"?"人":"%");
 const group=t=>events.filter(e=>e[testFactor]!=null&&e[testFactor]>=t);
 const stats=(g,h)=>{const r=g.map(e=>e.outcomes[h]?.ret).filter(Number.isFinite).sort((a,b)=>a-b),n=r.length;return {n,mean:n?r.reduce((a,b)=>a+b,0)/n:null,median:n?(r[Math.floor((n-1)/2)]+r[Math.floor(n/2)])/2:null,win:n?100*r.filter(x=>x>0).length/n:null}};
 const cell=(t,h,g)=>{const r=stats(g,h),v=r[testMetric];return '<button class="uii-detail-link" data-test-detail="'+t+':'+h+'">'+(testMetric==="n"?num(v,0):v==null?"—":testMetric==="win"?num(v,1)+"%":gain(v))+'</button>'+(testMetric!=="n"&&r.n?'<small>n='+r.n+'</small>':"")};
 const select=(field,values,value)=>'<select data-field="'+field+'">'+values.map(([v,t])=>'<option value="'+esc(v)+'" '+(value===v?"selected":"")+'>'+esc(t)+'</option>').join("")+'</select>';
 let detail="";
 if(testDetail){const [t,h]=testDetail.split(":").map(Number),g=group(t).filter(e=>!h||e.outcomes[h]).sort((a,b)=>b.filed.localeCompare(a.filed));detail='<section class="uii-research" id="uiiEventDetail"><div class="uii-cardhead"><h2>'+esc(label(t))+'以上 · '+(h?h+'日有效樣本':'全部次數')+'</h2><button data-close-detail>收合</button></div>'+g.map(e=>'<details class="uii-person"><summary><span><strong>'+esc(e.ticker)+' · '+esc(e.owner)+'</strong><small>公告 '+esc(e.filed)+'</small></span><span><strong>'+money(e.amount)+'</strong><small>'+(h?gain(e.outcomes[h].ret):e.rows.length+'筆')+'</small></span></summary><div class="uii-person-body"><p>買進日期 '+esc([...new Set(e.rows.map(r=>r.date))].sort().join("、"))+'</p><p>回測進場 '+esc(e.entry?.date||"尚未進場")+' · $'+num(e.entry?.open)+'</p>'+horizons.map(k=>'<p>'+k+'日：'+(e.outcomes[k]?esc(e.outcomes[k].date)+' · $'+num(e.outcomes[k].close)+' · '+gain(e.outcomes[k].ret):"未滿觀察期")+'</p>').join("")+e.rows.map(r=>'<p>'+esc(r.date)+' · '+num(r.raw_shares,0)+'股 · $'+num(r.raw_price)+' · '+money(r.amount)+(String(r.url).startsWith("https://www.sec.gov/")?' · <a href="'+esc(r.url)+'" target="_blank" rel="noopener">SEC</a>':"")+'</p>').join("")+'</div></details>').join("")+(g.length?"":"<p>尚無符合的有效樣本。</p>")+'</section>'}
 return '<section class="uii-card"><div class="uii-cardhead"><h2>買進訊號績效</h2><span>'+esc(data?.start||"—")+' ～ '+esc(data?.as_of||"—")+'</span></div><div class="uii-rank-controls"><label>股票 '+select("testTicker",[["","全部追蹤股票"],...[...new Set(all.map(e=>e.ticker))].sort().map(t=>[t,t])],testTicker)+'</label><label>研究因子 '+select("testFactor",Object.entries(labels),testFactor)+'</label></div><div class="uii-test-tabs">'+metrics.map(([k,t])=>'<button data-test-metric="'+k+'" aria-pressed="'+(testMetric===k)+'">'+t+'</button>').join("")+'</div><div class="uii-scroll uii-matrix"><table><thead><tr><th>門檻</th><th>次數</th>'+horizons.map(h=>'<th>'+h+'日</th>').join("")+'</tr></thead><tbody>'+defs[testFactor].map(t=>{const g=group(t);return '<tr><td><strong>'+label(t)+'</strong></td><td><button class="uii-detail-link" data-test-detail="'+t+':0">'+g.length+'</button></td>'+horizons.map(h=>'<td>'+cell(t,h,g)+'</td>').join("")+'</tr>'}).join("")+'</tbody></table></div><p class="uii-note">點次數或績效可查明細。樣本少僅供探索，門檻重疊。僅使用公告日前已知資料；持股因子取事件內可計算的最大單列增加率，非總持股增加率；跌幅採公告日前最多120個交易日（至少20日）。</p>'+detail+'</section>';
}
function bind(){const filters=root.querySelector("[data-filters]");if(filters)filters.onclick=()=>{filtersOpen=!filtersOpen;filters.setAttribute("aria-expanded",String(filtersOpen));root.querySelector("#uiiFilters").hidden=!filtersOpen};const people=root.querySelector("[data-people-more]");if(people)people.onclick=()=>{peopleOpen=!peopleOpen;const rest=root.querySelector("[data-people-rest]");rest.hidden=!peopleOpen;people.setAttribute("aria-expanded",String(peopleOpen));people.textContent=peopleOpen?"收合":"其餘 "+rest.children.length+" 位"};const pr=root.querySelector("[data-price-retry]");if(pr)pr.onclick=()=>{const t=stockGroup()?.ticker;if(t){priceFailed.delete(t);render()}};bindStockPicker();const history=root.querySelector("[data-stock-history]");if(history)history.onclick=e=>{if(e.target.closest("[data-history-clear]")){chartIndex=-1;render()}else if(e.target.closest("[data-history-more]")&&lastHistory){historyLimit+=10;history.innerHTML=stockHistory(...lastHistory.args)}};root.querySelectorAll("[data-inst-side]").forEach(b=>b.onclick=()=>{instSide=b.dataset.instSide;instDesc=true;render()});const instDir=root.querySelector("[data-inst-dir]");if(instDir)instDir.onclick=()=>{instDesc=!instDesc;render()};root.querySelectorAll("[data-stock-side]").forEach(b=>b.onclick=()=>{stockSide=b.dataset.stockSide;chartIndex=-1;render()});root.querySelectorAll("[data-side]").forEach(b=>b.onclick=()=>{tradeSide=b.dataset.side;rankSort="filed";rankDesc=true;render()});root.querySelectorAll("[data-sort]").forEach(b=>b.onclick=()=>{rankDesc=rankSort===b.dataset.sort?!rankDesc:true;rankSort=b.dataset.sort;render()});const dir=root.querySelector("[data-sort-dir]");if(dir)dir.onclick=()=>{rankDesc=!rankDesc;render()};bindInstitution(); const help=root.querySelector("[data-purchase-help]"),panel=root.querySelector("#uiiPurchaseHelp"),helpClose=root.querySelector("[data-purchase-help-close]");if(help&&panel){const toggle=show=>{panel.hidden=!show;help.setAttribute("aria-expanded",String(show))};help.onclick=()=>toggle(panel.hidden);if(helpClose)helpClose.onclick=()=>{toggle(false);help.focus({preventScroll:true})};panel.onkeydown=help.onkeydown=e=>{if(e.key==="Escape"&&!panel.hidden){e.preventDefault();toggle(false);help.focus({preventScroll:true})}};}const retry=root.querySelector("[data-extra-retry]");if(retry)retry.onclick=()=>{extra[tab]=null;render()};root.querySelectorAll("[data-test-detail]").forEach(b=>b.onclick=()=>{if(testDetail!==b.dataset.testDetail)window.StockCrossNav?.recordView();testDetail=b.dataset.testDetail;render();root.querySelector("#uiiEventDetail")?.scrollIntoView({block:"nearest"})});const close=root.querySelector("[data-close-detail]");if(close)close.onclick=()=>{testDetail=null;render()};root.querySelectorAll("[data-test-metric]").forEach(b=>b.onclick=()=>{testMetric=b.dataset.testMetric;render()});root.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>{if(tab!==b.dataset.tab)window.StockCrossNav?.recordView();tab=b.dataset.tab;extraTicker="";extraPeriod="";render()});root.querySelectorAll("[data-stock]").forEach(b=>b.onclick=()=>{if(tab!=="stock"||ticker!==b.dataset.stock)window.StockCrossNav?.recordView();ticker=b.dataset.stock;tab="stock";chartIndex=-1;render()});root.querySelectorAll("[data-field]").forEach(el=>el.onchange=()=>{switch(el.dataset.field){case"stockDays":stockDays=+el.value;chartIndex=-1;break;case"stockKind":stockKind=el.value;chartIndex=-1;break;case"stockRole":stockRole=el.value;chartIndex=-1;break;case"extraTicker":extraTicker=el.value;if(tab!=="buybacks")extraPeriod="";break;case"instSort":instSort=el.value;instDesc=true;break;case"extraPeriod":extraPeriod=el.value;break;case"testTicker":testTicker=el.value;testDetail=null;break;case"testFactor":testFactor=el.value;testDetail=null;break;case"rankSort":rankSort=el.value;rankDesc=true;break;case"clusterDays":clusterDays=+el.value;break;case"days":days=+el.value;chartIndex=-1;break;case"threshold":threshold=+el.value;break;case"role":role=el.value;break;case"purchase":purchase=el.value;chartIndex=-1;break;case"search":search=el.value;break;case"ticker":if(ticker!==el.value)window.StockCrossNav?.recordView();ticker=el.value;chartIndex=-1;break}render()});bindStockChart();}
function bindStockChart(){
 const svg=root.querySelector("[data-price-chart]"),slider=root.querySelector("[data-chart]");if(!svg||!slider)return;
 const g=stockGroup(),start=windowStart(stockDays),p=(data.prices[g.ticker]||[]).filter(x=>x.date>=start&&x.date<=data.as_of);if(p.length<2)return;
 const cg=g.comparable?g:{...g,cost:null,sellCost:null,priceOnly:true};
 const history=root.querySelector("[data-stock-history]"),readout=root.querySelector("[data-chart-readout]");
 let selected=null,gesture=null,pinch=null,frame=0;const pointers=new Map();
 const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
 const current=()=>Number(slider.value);
 const view=()=>chartWindow(p,cg);
 function paintSelection(){const v=view(),i=selected?selected.i:current(),j=i-v.start,line=svg.querySelector("[data-crosshair]"),x=44+j*544/(v.count-1);
  if(line){line.setAttribute("visibility",j>=0&&j<v.count?"visible":"hidden");line.setAttribute("x1",x);line.setAttribute("x2",x);line.setAttribute("stroke-width",selected?"2":"1");line.setAttribute("stroke",selected?"#648fcf":"currentColor")}
  for(const el of svg.querySelectorAll("[data-trade-index]")){if(!el.dataset.baseRadius)el.dataset.baseRadius=el.getAttribute("r");const active=selected&&+el.dataset.tradeIndex===selected.i&&el.dataset.tradeSide===selected.side;el.setAttribute("r",+el.dataset.baseRadius+(active?4:0));el.setAttribute("stroke-width",active?"3":"1");if(active)el.setAttribute("filter","drop-shadow(0px 0px 3px #15273c)");else el.removeAttribute("filter")}
 }
 function showSelection(){const i=selected?selected.i:current();readout.textContent=(selected?"選取交易日　":"")+chartReadout(p,g,i);history.innerHTML=selected?stockHistory(g,p[i].date,"day"):stockHistory(g,chartIndex>=0&&i<p.length-1?p[i].date:"");paintSelection()}
 function draw(){frame=0;if(!svg.isConnected)return;const tmp=document.createElement("div");tmp.innerHTML=chart(p,cg);const next=tmp.querySelector("[data-price-chart]");svg.innerHTML=next.innerHTML;root.querySelector("[data-chart-window]").textContent=tmp.querySelector("[data-chart-window]").textContent;root.querySelector(".uii-chart-range").hidden=tmp.querySelector(".uii-chart-range").hidden;paintSelection()}
 function schedule(){if(!frame)frame=requestAnimationFrame(draw)}
 function setView(start,count){count=clamp(Math.round(count),Math.min(10,p.length),p.length);stockViewport.start=clamp(Math.round(start),0,p.length-count);stockViewport.count=count;schedule()}
 function anchor(x){const r=svg.getBoundingClientRect();return clamp((x-r.left-r.width*44/612)/(r.width*544/612),0,1)}
 function zoom(f,x){const v=view(),a=anchor(x),n=clamp(Math.round(v.count*f),Math.min(10,p.length),p.length);setView(v.start+a*(v.count-n),n)}
 function pick(x,y){const hits=[...svg.querySelectorAll("[data-trade-index]")].map(el=>{const m=el.getScreenCTM();if(!m)return null;const pt=new DOMPoint(+el.getAttribute("cx"),+el.getAttribute("cy")).matrixTransform(m);return {el,d:Math.hypot(pt.x-x,pt.y-y)}}).filter(Boolean).sort((a,b)=>a.d-b.d);if(!hits.length||hits[0].d>24)return;const el=hits[0].el,i=+el.dataset.tradeIndex,side=el.dataset.tradeSide;selected=selected?.i===i&&selected?.side===side?null:{i,side};showSelection()}
 slider.oninput=()=>{selected=null;chartIndex=current();const v=view();if(chartIndex<v.start)setView(chartIndex,v.count);else if(chartIndex>=v.start+v.count)setView(chartIndex-v.count+1,v.count);showSelection()};
 root.querySelector("[data-chart-reset]").onclick=()=>setView(0,p.length);
 svg.onpointerdown=e=>{if(e.pointerType==="mouse"&&e.button!==0)return;e.preventDefault();try{svg.setPointerCapture(e.pointerId)}catch(_){}pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pointers.size===2){const [a,b]=[...pointers.values()],v=view(),f=anchor((a.x+b.x)/2);pinch={distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),count:v.count,pivot:v.start+f*v.count};gesture=null}else if(pointers.size===1){gesture={id:e.pointerId,x:e.clientX,y:e.clientY,...view(),moved:false}}};
 svg.onpointermove=e=>{if(!pointers.has(e.pointerId))return;pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});if(pinch&&pointers.size>=2){const [a,b]=[...pointers.values()],n=clamp(Math.round(pinch.count*pinch.distance/Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))),Math.min(10,p.length),p.length);setView(pinch.pivot-anchor((a.x+b.x)/2)*n,n);return}if(!gesture||gesture.id!==e.pointerId)return;const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;if(Math.hypot(dx,dy)>7)gesture.moved=true;if(gesture.moved){const w=svg.getBoundingClientRect().width*544/612;setView(gesture.start-dx*gesture.count/Math.max(1,w),gesture.count)}};
 function release(e){if(!pointers.has(e.pointerId))return;pointers.delete(e.pointerId);if(pinch){if(pointers.size<2)pinch=null;gesture=null;return}if(gesture?.id===e.pointerId){if(!gesture.moved&&e.type==="pointerup")pick(e.clientX,e.clientY);gesture=null}}
 svg.onpointerup=release;svg.onpointercancel=release;svg.onlostpointercapture=release;
 svg.addEventListener("wheel",e=>{e.preventDefault();zoom(e.deltaY>0?1.15:1/1.15,e.clientX)},{passive:false});svg.oncontextmenu=e=>e.preventDefault();
}
// Pages may publish a compact copy of the same snapshot. Restore both arrays
// before any filters, sorts or calculations run. Older deployments omit the marker.
function expandInsiderNotes(snapshot, manifest) {
  const pool = snapshot.note_pool_v1;
  const counts = manifest.note_pool_v1;
  if (snapshot.ui_version !== manifest.version || snapshot.ui_row_shards || !snapshot.prices ||
      !Array.isArray(pool) || pool.length !== counts.size || !pool.every(s => typeof s === "string")) {
    throw Error("Invalid insider note dictionary");
  }
  function lookup(index) {
    if (!Number.isInteger(index) || index < 0 || index >= pool.length) {
      throw Error("Invalid insider note index");
    }
    return pool[index];
  }
  for (const key of ["transactions", "sales"]) {
    const rows = snapshot[key];
    if (!Array.isArray(rows) || rows.length !== counts[key]) throw Error("Insider row count mismatch");
    for (const row of rows) {
      for (const field of ["filing_footnotes", "footnotes"]) {
        if (!Array.isArray(row[field])) throw Error("Invalid insider note list");
        row[field] = row[field].map(lookup);
      }
    }
  }
  delete snapshot.note_pool_v1;
  return snapshot;
}
async function loadVersionedSnapshot(manifest, v) {
  if (manifest.note_pool_v1 && typeof DecompressionStream === "function") {
    try {
      const snapshot = await getJson("./data/us_insider/notes_pooled_v1.json.gz" + v, "force-cache");
      return expandInsiderNotes(snapshot, manifest);
    } catch (error) {
      // A stale or incomplete compact asset must not block the normal load path.
      console.warn("Insider snapshot fallback", error.message);
    }
  }
  try {
    return await getJson("./data/us_insider/ui_latest.json.gz" + v, "force-cache");
  } catch {
    return getJson("./data/us_insider/ui_latest.json" + v, "force-cache");
  }
}
async function load(){
 if(loading||data)return;loading=true;loadError="";render();
 try{
  let manifest=null;try{manifest=await getJson("./data/us_insider/ui_manifest.json")}catch(e){if(e.status!==404&&e instanceof SyntaxError===false)throw e}
  let d;
  if(manifest?.version){
   const v="?v="+encodeURIComponent(manifest.version);
   d=await loadVersionedSnapshot(manifest,v);
   if(d.ui_version!==manifest.version){d=await getJson("./data/us_insider/ui_latest.json"+v,"reload");if(d.ui_version!==manifest.version)throw Error("資料版本不同步")}
  }else{
   try{d=await getJson("./data/us_insider/latest.json.gz")}catch(e){d=await getJson("./data/us_insider/latest.json")}
  }
  if(d.ui_row_shards){
   for(const key of ["transactions","sales"]){
    const rows=[];
    for(const m of d.ui_row_shards[key]||[]){
     const part=await getJson("./data/us_insider/"+m.file+"?v="+encodeURIComponent(m.version),"force-cache");
     if(!Array.isArray(part)||part.length!==m.count)throw Error("交易分檔不完整");
     for(const row of part)rows.push(row);
    }
    d[key]=rows;
   }
  }
  if(!Array.isArray(d.transactions)||!Array.isArray(d.sales)||!d.prices)throw Error("資料格式異常");
  dropOtherIssuers(d);data=d;render();
 }catch(e){data=null;loadError=e.name==="AbortError"?"連線逾時":String(e.message||e);console.error("ownership load",e);render()}
 finally{loading=false}
}

window.StockNavInsider={capture:()=>({tab,ticker,days,threshold,search,role,purchase,chartIndex,rankSort,clusterDays,person,testMetric,testTicker,testFactor,testDetail,extraTicker,extraPeriod,tradeSide,rankDesc,stockDays,stockKind,stockRole,stockSide}),restore:v=>{({tab,ticker,days,threshold,search,role,purchase="",chartIndex,rankSort="filed",clusterDays,person,testMetric,testTicker,testFactor,testDetail,extraTicker,extraPeriod,tradeSide="buy",rankDesc=true,stockDays=240,stockKind="",stockRole="",stockSide="all"}=v);if(data)render();}};
new MutationObserver(()=>{if(section.classList.contains("active"))load()}).observe(section,{attributes:true,attributeFilter:["class"]});if(section.classList.contains("active"))load();
})();
