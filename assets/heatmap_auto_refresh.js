/* =========================================================
   Heatmap Auto Refresh / 價量切換
   2026-10-08

   量：
   - 盤中依累積成交額 / 五日全天均額（不預估）；盤後依較5日均
   - 一行一個族群，預設依成交倍率排名，可改依金額或漲跌幅
   - 點族群在該行下方展開個股
   ========================================================= */
(function(){
"use strict";

const CACHE_MS=60000;

const state={
  mode:"price",
  detail:null,
  detailAt:0,
  turnover:null,
  turnoverAt:0,
  renderingVolume:false,
  volumeRenderToken:0,
  observer:null,
  goldTimer:null,
  selectedSector:null,
  volumeSort:"ratio",
  volumeDesc:true
};

const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>[...r.querySelectorAll(s)];

function n(v){
  if(v===null||v===undefined||v==="")return null;
  const x=Number(v);
  return Number.isFinite(x)?x:null
}

function esc(v){
  return String(v??"")
    .replace(/&/g,"&amp;")
    .replace(/</g,"&lt;")
    .replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;")
}

function grid(){
  return document.getElementById("heatGrid")
}

function activePeriod(){
  return typeof window.getHeatmapActivePeriod==="function"
    ?String(window.getHeatmapActivePeriod()||"1")
    :"1"
}

async function fetchJson(path,force=false){
  if(typeof window.J==="function")return window.J(path,{force});

  const r=await fetch(
    path+(path.includes("?")?"&":"?")+"v="+Date.now(),
    {cache:"no-store"}
  );

  if(!r.ok)throw new Error(`${path} HTTP ${r.status}`);
  return r.json()
}

async function loadDetail(force=false){
  if(
    !force &&
    state.detail &&
    Date.now()-state.detailAt<300000
  )return state.detail;

  state.detail=await fetchJson("./data/stock_detail.json",force);
  state.detailAt=Date.now();
  return state.detail
}

async function loadTurnover(force=false){
  if(
    !force &&
    state.turnover &&
    Date.now()-state.turnoverAt<CACHE_MS
  )return state.turnover;

  state.turnover=await fetchJson("./data/sector_turnover.json",force);
  state.turnoverAt=Date.now();
  return state.turnover
}


/* =========================================================
   STYLE
   ========================================================= */

function injectStyle(){

if($("#heatPvStyle"))return;

const s=document.createElement("style");

s.id="heatPvStyle";

s.textContent=`

#heatPvSwitch{
  display:flex;
  width:max-content;
  gap:3px;
  padding:3px;
  margin:0 0 12px;
  border:1px solid var(--line);
  border-radius:12px;
  background:var(--soft)
}

#heatPvSwitch button{
  min-width:72px;
  min-height:36px;
  padding:7px 18px;
  border:0;
  border-radius:9px;
  background:transparent;
  color:var(--muted);
  font:inherit;
  font-size:13px;
  font-weight:900;
  cursor:pointer
}

#heatPvSwitch button.active{
  background:var(--card);
  color:var(--ink);
  box-shadow:0 2px 8px rgba(15,23,42,.10)
}

#heatStrengthNote{
  display:flex;
  align-items:center;
  gap:7px;
  width:max-content;
  max-width:100%;
  margin:0 0 10px;
  padding:6px 9px;
  border:1px solid rgba(202,138,4,.25);
  border-radius:9px;
  background:rgba(254,243,199,.58);
  color:#765314;
  font-size:10px;
  font-weight:800
}

#heatStrengthNote i{
  display:block;
  width:10px;
  height:10px;
  border-radius:3px;
  background:#f5d76e
}

#heatGrid .heat-stock.heat-stock-top2{
  border-color:rgba(202,138,4,.42)!important;
  background:
    linear-gradient(
      135deg,
      rgba(254,243,199,.90),
      rgba(253,230,138,.60)
    )!important
}

#heatGrid .heat-strength-rank{
  display:inline-flex;
  margin-left:5px;
  padding:3px 6px;
  border:1px solid rgba(180,83,9,.24);
  border-radius:999px;
  background:rgba(255,251,235,.94);
  color:#92400e;
  font-size:9px;
  font-weight:900;
  line-height:1;
  white-space:nowrap
}

.tv-page{color:var(--ink);font-size:14px}
.tv-page .up{color:var(--up,#b3202c)}
.tv-page .down{color:var(--down,#12694a)}
.tv-head{margin-top:10px;padding:14px 16px;border:1px solid var(--line);border-radius:14px;background:var(--card)}
.tv-head strong{display:block;font-size:19px;line-height:1.35}
.tv-head small{display:block;margin-top:3px;color:var(--muted);font-size:13px;line-height:1.5}
.tv-split{display:flex;gap:2px;height:8px;margin-top:10px;border-radius:4px;overflow:hidden;background:var(--line)}
.tv-split i{background:#2563c9}
.tv-sort{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 4px}
#heat .tv-sort button{min-height:38px;padding:6px 13px;border:1px solid var(--line);border-radius:99px;background:var(--card);color:var(--ink);font:inherit;font-size:13px}
#heat .tv-sort button[aria-pressed=true]{border-color:#2563c9;background:rgba(37,99,201,.13);font-weight:700}
.tv-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(58px,auto) 104px;gap:0 12px;align-items:center;text-align:right}
.tv-grid>:first-child{text-align:left}
.tv-labels{padding:6px 4px;border-bottom:1px solid var(--line);color:var(--muted);font-size:12px}
#heat .turnover-map button.tv-row{width:100%;min-height:0;margin:0;padding:8px 4px;border:0;border-bottom:1px solid var(--line);border-radius:0;background:none;box-shadow:none;color:inherit;font:inherit;cursor:pointer}
#heat .turnover-map button.tv-row[aria-expanded=true]{border-bottom-color:transparent}
.tv-name strong{display:block;font-size:15px;line-height:1.3;overflow-wrap:anywhere}
.tv-name small{display:block;margin-top:1px;color:var(--muted);font-size:12.5px}
.tv-row b{font-size:15px}
.tv-bar{display:block;position:relative;height:5px;margin-top:4px;border-radius:3px;background:var(--line)}
.tv-bar i{position:absolute;inset:0 auto 0 0;border-radius:3px;background:#8796ae}
.tv-bar i.hot{background:#2563c9}
.tv-bar u{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--ink)}
.turnover-explain{margin-top:14px;color:var(--muted);font-size:13px;line-height:1.7}
.turnover-explain summary{padding:8px 0;cursor:pointer;color:var(--ink)}
.turnover-explain p{margin:0 0 8px}
.turnover-status{padding:28px 16px;color:var(--muted);text-align:center;font-size:13px}
#heat:has(#heatGrid.heat-volume-mode) #heatSectorControls{display:none!important}
#heatGrid.heat-volume-mode>.tv-page{display:block;width:100%;grid-column:1/-1;min-width:0}

.turnover-detail{margin:0 0 4px;padding:2px 0 6px 10px;border-left:3px solid #2563c9;border-bottom:1px solid var(--line)}
.turnover-detail>small{display:block;padding:2px 4px 6px;color:var(--muted);font-size:12.5px}
.turnover-stock{padding:7px 4px;border-top:1px solid var(--line)}
.turnover-stock-name{font-weight:600;font-size:14px;overflow-wrap:anywhere}
.turnover-stock-name small{margin-left:4px;color:var(--muted);font-size:12px;font-weight:400}
.turnover-stock-name span{display:inline-block;margin-left:4px;padding:1px 6px;border-radius:6px;background:rgba(37,99,235,.12);color:#3b82f6;font-size:11px}
.turnover-stock-flow{color:var(--muted);font-size:12.5px}

`;

document.head.appendChild(s)

}


/* =========================================================
   PRICE / VOLUME SWITCH
   ========================================================= */

function ensureSwitch(){

const g=grid();

if(!g)return;

let w=$("#heatPvSwitch");

if(!w){

  w=document.createElement("div");

  w.id="heatPvSwitch";

  w.innerHTML=`
    <button data-heat-pv="price">價</button>
    <button data-heat-pv="volume">量</button>
  `;

  const p=$("#heatPeriodWrap");

  if(p&&p.parentNode===g.parentNode){
    g.parentNode.insertBefore(w,p)
  }else{
    g.parentNode.insertBefore(w,g)
  }

  w.addEventListener("click",e=>{

    const b=e.target.closest("[data-heat-pv]");

    if(b)setMode(b.dataset.heatPv)

  })

}

$$("[data-heat-pv]",w).forEach(b=>{
  b.classList.toggle(
    "active",
    b.dataset.heatPv===state.mode
  )
})

}


function setPriceControlsVisible(show){

const p=$("#heatPeriodWrap");

if(p)p.style.display=show?"":"none";

const note=$("#heatStrengthNote");

if(note&&!show)note.style.display="none"

}


function ensureStrengthNote(){

const g=grid();

if(!g)return;

let note=$("#heatStrengthNote");

if(!note){

  note=document.createElement("div");

  note.id="heatStrengthNote";

  note.innerHTML=`
    <i></i>
    <span>金色＝各族群近5日累積漲幅前2強</span>
  `;

  g.parentNode.insertBefore(note,g)

}

note.style.display=
  state.mode==="price"&&activePeriod()==="1"
    ?""
    :"none"

}


function clearGold(){

$$("#heatGrid .heat-stock-top2")
  .forEach(x=>x.classList.remove("heat-stock-top2"));

$$("#heatGrid .heat-strength-rank")
  .forEach(x=>x.remove())

}


function latest(a){

if(!Array.isArray(a))return null;

for(let i=a.length-1;i>=0;i--){

  const v=n(a[i]);

  if(v!==null)return v

}

return null

}


async function applyGold(force=false){

if(
  state.mode!=="price" ||
  activePeriod()!=="1"
){

  clearGold();
  ensureStrengthNote();
  return

}

const details=$$("#heatGrid .heat-detail");

if(!details.length)return;

let data;

try{

  data=await loadDetail(force)

}catch(e){

  return

}

clearGold();

details.forEach(d=>{

  $$(".heat-stock",d)
    .map(row=>{

      const t=
        row.dataset.ticker ||
        row.querySelector(".t")?.textContent?.trim() ||
        "";

      const s=data?.stocks?.[t];

      return{
        row,
        value:latest(
          s?.returns_by_period?.["5"] ||
          s?.returns
        )
      }

    })
    .filter(x=>x.value!==null)
    .sort((a,b)=>b.value-a.value)
    .slice(0,2)
    .forEach((x,i)=>{

      x.row.classList.add("heat-stock-top2");

      const el=x.row.querySelector(".t");

      if(el){

        const tag=document.createElement("span");

        tag.className="heat-strength-rank";

        tag.textContent=`近5日漲幅第${i+1}`;

        el.insertAdjacentElement(
          "afterend",
          tag
        )

      }

    })

});

ensureStrengthNote()

}


/* =========================================================
   FORMAT / METRIC
   ========================================================= */

function fmtYi(v){

v=n(v);

if(v===null)return"—";

const y=v/1e8;

return y>=100
  ?`${Math.round(y).toLocaleString("zh-TW")}億`
  :y>=10
    ?`${y.toFixed(0)}億`
    :`${y.toFixed(1)}億`

}


function fmtPct(v,d=1){

v=n(v);

return v===null
  ?"—"
  :`${v>0?"+":""}${v.toFixed(d)}%`

}


function flowRatio(t,a){

t=n(t);
a=n(a);

return t===null||a===null||a<=0
  ?null
  :t/a

}


function isIntraday(d){

if(typeof d?.intraday==="boolean"){
  return d.intraday
}

return !!d?.estimated

}


function metric(row,intra){
// Recalculate from raw amounts, including old cached JSON with linear estimates.
const r=flowRatio(row?.turnover,row?.avg5_turnover);
return {ratio:r,pct:r===null?null:(intra?r*100:(r-1)*100)}
}

function label(intra){
  return intra?"達成率":"較5日均"
}

function fmtMetric(v,intra){
  const x=n(v);
  return x===null?"—":intra?`${x.toFixed(1)}%`:fmtPct(x)
}

function sectorMap(h){
return new Map((h?.sectors||[]).map(s=>[s.name,s]))
}

function tone(v){return v>0?"up":v<0?"down":""}

const VOLUME_SORTS=[["ratio","量能變化"],["turnover","成交金額"],["change","漲跌幅"]];

// Missing values stay last in either direction.
function sortVolume(items){
  const key=state.volumeSort,dir=state.volumeDesc?-1:1;
  return [...items].sort((a,b)=>{
    const x=n(a[key]),y=n(b[key]);
    if(x===null||y===null)return (x===null)-(y===null)||String(a.name).localeCompare(String(b.name),"zh-Hant");
    return dir*(x-y)||String(a.name).localeCompare(String(b.name),"zh-Hant");
  });
}

// One scale for every bar; the tick marks the five-day average.
function barScale(items){return Math.min(3,Math.max(1.5,...items.map(x=>x.ratio||0)))}
function bar(ratio,scale){
  return `<span class="tv-bar" aria-hidden="true">${ratio===null?"":`<i class="${ratio>1?"hot":""}" style="width:${Math.min(100,ratio/scale*100)}%"></i>`}<u style="left:${100/scale}%"></u></span>`
}
function volumeCells(x,intra,scale){
  return `<span class="${tone(x.change)}">${fmtPct(x.change,2)}</span><span><b>${fmtMetric(x.pct,intra)}</b>${bar(x.ratio,scale)}</span>`
}

function volumeSummary(items,t,intra){
  const total=items.length,hot=items.filter(x=>x.ratio>1).length;
  const seen=new Map((t.stocks||[]).map(x=>[String(x.ticker),x]));
  const stocks=[...seen.values()].filter(x=>n(x.turnover)!==null&&n(x.avg5_turnover)>0);
  const now=stocks.reduce((a,x)=>a+n(x.turnover),0),avg=stocks.reduce((a,x)=>a+n(x.avg5_turnover),0);
  const title=intra?`${total} 個族群，${hot} 個已超過 5 日均全天量`
    :hot===0?`${total} 個族群全部縮量`
    :hot===total?`${total} 個族群全部放量`
    :`${total} 個族群，${hot/total<=.25?"只有 ":""}${hot} 個放量`;
  const diff=avg>0?(now/avg-1)*100:null;
  const text=diff===null?"成交金額資料待更新"
    :`追蹤的 ${stocks.length} 檔合計成交 ${fmtYi(now)}，`+(intra?`為 5 日均全天的 ${(now/avg*100).toFixed(0)}%`
      :Math.abs(diff)<.5?"和 5 日均相當":`比 5 日均${diff>0?"多":"少"} ${Math.abs(diff).toFixed(0)}%`);
  return `<div class="tv-head"><strong>${title}</strong><small>${text}</small><div class="tv-split" aria-hidden="true"><i style="width:${hot/total*100}%"></i></div></div>`
}

/* =========================================================
   SECTOR DETAIL
   ========================================================= */

function renderSectorDetail(d,sector,t,h,scale){
const intra=isIntraday(t);
const quotes=new Map((t?.stocks||[]).map(x=>[String(x.ticker),x]));
const rows=(sectorMap(h).get(sector.name)?.stocks||[]).map(s=>{
  const q=quotes.get(String(s.ticker)),m=metric(q,intra);
  return {...s,turnover:n(q?.turnover),ratio:m.ratio,pct:m.pct,change:n(s.change_pct)}
}).sort((a,b)=>(b.ratio??-Infinity)-(a.ratio??-Infinity)||(b.turnover||0)-(a.turnover||0));

d.innerHTML=`<small>5 日均 ${fmtYi(sector.avg5_turnover)}，個股依${label(intra)}排序</small>`+(rows.map(r=>`
<div class="turnover-stock tv-grid">
  <div>
    <div class="turnover-stock-name">${esc(r.name||r.ticker)}<small>${esc(r.ticker)}</small>${(r.tags||[]).includes("光通封測")?"<span>光通封測</span>":""}</div>
    <div class="turnover-stock-flow">成交 ${fmtYi(r.turnover)}</div>
  </div>
  ${volumeCells(r,intra,scale)}
</div>`).join("")||'<small>目前沒有個股資料</small>');
}


/* =========================================================
   VOLUME MODE
   ========================================================= */

async function renderVolume(force=false){

if(state.mode!=="volume"){
  return
}

const g=grid();

if(!g)return;

g.classList.add(
  "heat-volume-mode"
);

const token=
  ++state.volumeRenderToken;

state.renderingVolume=true;

setPriceControlsVisible(false);

clearGold();

// A background refresh keeps the list on screen until new data arrives.
if(!g.querySelector(".turnover-map"))g.innerHTML=`
  <div class="turnover-status">
    成交金額資料載入中…
  </div>
`;

try{

  const[t,h]=await Promise.all([
    loadTurnover(force),
    fetchJson(
      "./data/heatmap.json",
      force
    )
  ]);

  if(
    state.mode!=="volume" ||
    token!==state.volumeRenderToken
  )return;

  const intra=isIntraday(t);

  const hm=sectorMap(h);


  const items=(t?.sectors||[]).map(s=>{
    const m=metric(s,intra);
    return {...s,ratio:m.ratio,pct:m.pct,change:n(hm.get(s.name)?.change_pct)}
  });

  if(!items.length){
    g.innerHTML='<div class="turnover-status">目前沒有成交金額資料</div>';
    return
  }

  const scale=barScale(items);
  const explain=g.querySelector(".turnover-explain")?.open;

  g.innerHTML=`<div class="tv-page">
    ${volumeSummary(items,t,intra)}
    <div class="tv-sort" role="group" aria-label="排序"></div>
    <div class="tv-grid tv-labels"><span>族群</span><span>今日漲跌</span><span>${label(intra)}</span></div>
    <div class="turnover-map" id="turnoverMap"></div>
    <details class="turnover-explain"${explain?" open":""}>
      <summary>怎麼看這張表</summary>
      <p><b>較5日均</b>：今日成交金額和前 5 個交易日平均全天成交金額相比，+20% 代表多兩成。盤中改顯示<b>達成率</b>，是目前累積金額占 5 日均全天的比例，不推估全天。</p>
      <p><b>橫條</b>：直線是 5 日均的位置，超過直線為藍色，也就是放量。</p>
      <p><b>紅綠字</b>：只表示今日族群漲跌，和量能增減無關。</p>
      <p>缺資料顯示「—」並排在最後。盤中金額為價格乘累積成交量的估值。成交放大不代表資金淨流入，也不是買賣建議。</p>
    </details>
  </div>`;

  const map=$("#turnoverMap",g),sorts=$(".tv-sort",g);

  function renderList(){
    sorts.innerHTML=VOLUME_SORTS.map(([key,text])=>{
      const on=key===state.volumeSort;
      return `<button type="button" data-tv-sort="${key}" aria-pressed="${on}">${text}${on?(state.volumeDesc?" ↓":" ↑"):""}</button>`
    }).join("");
    map.innerHTML=sortVolume(items).map(x=>`<button type="button" class="tv-row tv-grid" data-turnover-sector="${esc(x.name)}" aria-expanded="false">
      <span class="tv-name"><strong>${esc(x.name)}</strong><small>成交 ${fmtYi(x.turnover)}</small></span>
      ${volumeCells(x,intra,scale)}
    </button>`).join("");
    openSector()
  }

  function openSector(){
    $("#turnoverDetail",map)?.remove();
    $$(".tv-row",map).forEach(b=>{
      const open=b.dataset.turnoverSector===state.selectedSector;
      b.setAttribute("aria-expanded",String(open));
      if(!open)return;
      const d=document.createElement("div");
      d.id="turnoverDetail";
      d.className="turnover-detail";
      b.after(d);
      renderSectorDetail(d,items.find(x=>x.name===state.selectedSector),t,h,scale)
    })
  }

  sorts.addEventListener("click",e=>{
    const key=e.target.closest("[data-tv-sort]")?.dataset.tvSort;
    if(!key)return;
    state.volumeDesc=key===state.volumeSort?!state.volumeDesc:true;
    state.volumeSort=key;
    renderList();
    $(`[data-tv-sort="${key}"]`,sorts)?.focus({preventScroll:true})
  });

  map.addEventListener("click",e=>{
    const b=e.target.closest(".tv-row");
    if(!b)return;
    const top=b.getBoundingClientRect().top;
    state.selectedSector=b.dataset.turnoverSector===state.selectedSector?null:b.dataset.turnoverSector;
    openSector();
    // Closing a row above must not move the one just tapped.
    window.scrollBy({top:b.getBoundingClientRect().top-top,behavior:"instant"})
  });

  renderList();


}catch(e){

  console.error(
    "[turnover heatmap]",
    e
  );

  if(
    state.mode==="volume" &&
    token===state.volumeRenderToken &&
    !g.querySelector(".turnover-map")
  ){

    g.innerHTML=`
      <div class="turnover-status">
        成交金額資料讀取失敗
      </div>
    `

  }

}finally{

  state.renderingVolume=false

}

}


/* =========================================================
   PRICE MODE
   ========================================================= */

function restorePrice(){

state.volumeRenderToken++;

state.selectedSector=null;

const g=grid();

if(g){
  g.classList.remove(
    "heat-volume-mode"
  )
}

setPriceControlsVisible(true);

if(
  typeof window.renderHeatCurrentPeriod===
  "function"
){
  window.renderHeatCurrentPeriod()
}

requestAnimationFrame(()=>{

  ensureSwitch();

  ensureStrengthNote();

  setTimeout(
    ()=>applyGold(false),
    80
  )

})

}


function setMode(m){

if(
  !["price","volume"].includes(m)
)return;

state.mode=m;

ensureSwitch();

if(m==="volume"){

  renderVolume(true)

}else{

  restorePrice()

}

}


/* =========================================================
   OBSERVER
   ========================================================= */

function observeGrid(){

const g=grid();

if(!g)return;

state.observer?.disconnect();

state.observer=
  new MutationObserver(()=>{

    if(state.renderingVolume){
      return
    }

    if(state.mode==="volume"){

      if(
        !g.querySelector(
          ".turnover-map"
        )
      ){
        renderVolume(false)
      }

      return

    }

    clearTimeout(
      state.goldTimer
    );

    state.goldTimer=
      setTimeout(
        ()=>applyGold(false),
        80
      )

  });

state.observer.observe(
  g,
  {
    childList:true,
    subtree:true
  }
)

}


/* =========================================================
   BIND
   ========================================================= */

function bind(){

injectStyle();

ensureSwitch();

ensureStrengthNote();

observeGrid();


window.addEventListener(
  "heatmap:period-changed",
  ()=>{

    if(state.mode==="price"){

      setTimeout(
        ()=>applyGold(false),
        60
      )

    }

  }
);


window.addEventListener(
  "heatmap:data-updated",
  ()=>{

    state.detail=null;
    state.turnover=null;

    if(state.mode==="volume"){

      renderVolume(true)

    }else{

      setTimeout(
        ()=>applyGold(true),
        80
      )

    }

  }
);


/*
   量模式每分鐘更新
*/

setInterval(
  ()=>{

    if(state.mode==="volume"){

      state.turnover=null;

      renderVolume(true)

    }

  },
  60000
);


setTimeout(
  ()=>applyGold(false),
  200
)

}


if(
  document.readyState==="loading"
){

document.addEventListener(
  "DOMContentLoaded",
  bind,
  {
    once:true
  }
)

}else{

bind()

}


/* =========================================================
   EXPOSE
   ========================================================= */

window.getHeatmapDisplayMode=
  ()=>state.mode;

window.setHeatmapDisplayMode=
  setMode;

window.refreshTurnoverHeatmap=
  f=>renderVolume(!!f);

window.refreshHeatStrength=
  f=>applyGold(!!f);

})();



