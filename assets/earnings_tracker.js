(() => {
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const PAGE_SIZE = 30;

// One preference per browser, shared by all quarterly comparison cards.
const METRIC_ORDER_KEY = 'tw-earnings-metric-order-v1';
const METRIC_LABELS = {eps:'EPS', gross_margin:'毛利率', operating_margin:'OPM'};
const DEFAULT_METRIC_ORDER = Object.keys(METRIC_LABELS);
function validMetricOrder(value) {
  return Array.isArray(value) && value.length === 3 && new Set(value).size === 3 &&
    value.every(key => DEFAULT_METRIC_ORDER.includes(key));
}
function loadMetricOrder() {
  try { const value=JSON.parse(localStorage.getItem(METRIC_ORDER_KEY));
    if(validMetricOrder(value)) return value.slice();
  } catch (_) {}
  return DEFAULT_METRIC_ORDER.slice();
}
let metricOrder = loadMetricOrder();
function reorderMetricTables() {
  document.querySelectorAll('.ec-table tbody').forEach(body => {
    const rows=new Map([...body.children].map(row => [row.dataset.earningsMetric,row]));
    if(metricOrder.every(key => rows.has(key))) metricOrder.forEach(key => body.appendChild(rows.get(key)));
  });
}
function setupMetricOrder() {
  const anchor=document.getElementById('earningsCompanySearchWrap');
  if(!anchor || document.getElementById('earningsMetricOrder')) return;
  const panel=document.createElement('div');panel.id='earningsMetricOrder';panel.className='earnings-metric-order';
  panel.hidden=mode!=='reports';
  panel.innerHTML='<button type="button" class="emo-trigger" aria-haspopup="dialog" aria-controls="earningsOrderDialog" title="調整所有財報指標順序"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14"/><circle cx="7" cy="5" r="2" fill="var(--card)"/><circle cx="13" cy="10" r="2" fill="var(--card)"/><circle cx="8" cy="15" r="2" fill="var(--card)"/></svg>顯示順序</button><dialog id="earningsOrderDialog" aria-labelledby="emo-title"><div class="emo-heading"><h2 id="emo-title">財報指標順序</h2><button type="button" data-order-close aria-label="關閉排序設定">×</button></div><p class="emo-intro">套用所有公司 · 僅儲存在此瀏覽器</p><ol class="emo-list"></ol><div class="emo-actions"><button type="button" data-order-reset>恢復預設</button><button type="button" data-order-save>套用</button></div><p class="emo-status" role="status" aria-live="polite"></p><span data-order-current hidden></span></dialog>';
  const statusRow=document.getElementById('quarterlyEarningsStatus');
  if(statusRow){const toolbar=document.createElement('div');toolbar.className='earnings-view-toolbar';statusRow.before(toolbar);toolbar.append(statusRow,panel);}
  else anchor.after(panel);
  const dialog=panel.querySelector('dialog'),trigger=panel.querySelector('.emo-trigger');
  function closeDialog(){if(typeof dialog.close==='function')dialog.close();else dialog.removeAttribute('open');trigger.focus();}
  trigger.onclick=()=>{draft=metricOrder.slice();paint();status.textContent='';if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');};
  dialog.addEventListener('click',event=>{if(event.target===dialog)closeDialog();});
  let draft=metricOrder.slice();
  const status=panel.querySelector('.emo-status');
  function paint(focusKey, direction) {
    panel.querySelector('[data-order-current]').textContent=metricOrder.map(key=>METRIC_LABELS[key]).join(' → ');
    trigger.title='目前：'+metricOrder.map(key=>METRIC_LABELS[key]).join(' → ');
    panel.querySelector('.emo-list').innerHTML=draft.map((key,i)=>`<li><span>${i+1}. ${METRIC_LABELS[key]}</span><div><button type="button" data-order-key="${key}" data-order-move="-1" aria-label="${METRIC_LABELS[key]}上移" ${i===0?'disabled':''}>↑</button><button type="button" data-order-key="${key}" data-order-move="1" aria-label="${METRIC_LABELS[key]}下移" ${i===2?'disabled':''}>↓</button></div></li>`).join('');
    if(focusKey){const button=panel.querySelector(`[data-order-key="${focusKey}"][data-order-move="${direction}"]`);
      const alternative=panel.querySelector(`[data-order-key="${focusKey}"]:not(:disabled)`);
      (button&&!button.disabled?button:alternative)?.focus();}
  }
  panel.addEventListener('click',event=>{
    if(event.target.closest('[data-order-close]')){closeDialog();return;}
    const move=event.target.closest('[data-order-move]');
    if(move){
      const from=draft.indexOf(move.dataset.orderKey),to=from+Number(move.dataset.orderMove);
      if(from>=0&&to>=0&&to<draft.length){[draft[from],draft[to]]=[draft[to],draft[from]];paint(move.dataset.orderKey,move.dataset.orderMove);status.textContent='尚未儲存，按「套用」完成設定。';}
    }
    if(event.target.closest('[data-order-reset]')){draft=DEFAULT_METRIC_ORDER.slice();paint();status.textContent='已還原預設順序，請按「套用」。';}
    if(event.target.closest('[data-order-save]')){
      metricOrder=draft.slice();let saved=true;
      try{localStorage.setItem(METRIC_ORDER_KEY,JSON.stringify(metricOrder));}catch(_){saved=false;}
      reorderMetricTables();paint();status.textContent=saved?'已儲存，所有公司財報已套用此順序。':'本次頁面已套用；瀏覽器無法儲存設定，重新開啟後需再設定。';
      if(saved)closeDialog();
    }
  });
  window.addEventListener('storage',event=>{
    if(event.key!==METRIC_ORDER_KEY&&event.key!==null)return;
    metricOrder=loadMetricOrder();draft=metricOrder.slice();paint();reorderMetricTables();
    status.textContent='已同步此瀏覽器的指標順序。';
  });
  paint();
}


let mode = "self";
let cache = null;
let loadedAt = 0;
let loadingPromise = null;
let filter = "all";
let pickedDate = "";
let reportLimit = PAGE_SIZE;
let renderToken = 0;
let earningsQuery = "";
let financialHistory = null;
let upcomingSearchQuery = "";
let upcomingStockUniverse = null;
let upcomingStockLoading = null;
const upcomingDateOverrides = new Map();
let upcomingDefaultDay = "";

const esc = v =>
  String(v ?? "").replace(
    /[&<>"']/g,
    c => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[c]
  );

const n2 = v =>
  v == null || Number.isNaN(Number(v))
    ? "—"
    : Number(v).toFixed(2);

const pct = v =>
  v == null || Number.isNaN(Number(v))
    ? "—"
    : `${Number(v).toFixed(2)}%`;

const dateOnly = v =>
  String(v || "").slice(0, 10);

const localISO = d =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const todayISO = () =>
  localISO(new Date());

const fmtFull = v => {
  const s = dateOnly(v);

  if (!s) return "—";

  const [y, m, d] = s.split("-");

  return `${y}/${m}/${d}`;
};

function addDays(s, n) {
  const d = new Date(`${s}T12:00:00`);

  d.setDate(d.getDate() + n);

  return localISO(d);
}

function weekRange(off = 0) {
  const d = new Date();
  const day = (d.getDay() + 6) % 7;

  const a = new Date(d);
  a.setDate(d.getDate() - day + off * 7);

  const b = new Date(a);
  b.setDate(a.getDate() + 6);

  return [
    localISO(a),
    localISO(b)
  ];
}

function reportDate(x) {
  return dateOnly(
    x.publish_date ||
    x.report_date ||
    x.date ||
    x.updated_at ||
    ""
  );
}

function reportTimestamp(x) {
  return reportDate(x) + "T" + String(x.publish_time || "00:00:00").padStart(8, "0");
}

function passes(d) {
  if (filter === "all") return true;
  if (!d) return false;

  const t = todayISO();

  if (filter === "today") {
    return d === t;
  }

  if (filter === "tomorrow") {
    return d === addDays(t, 1);
  }

  if (filter === "date") {
    return d === pickedDate;
  }

  const [a, b] =
    weekRange(
      filter === "nextweek"
        ? 1
        : 0
    );

  return d >= a && d <= b;
}


/* =========================================================
   自結區

   這版不再建立 selfLegacyArea
   不搬 DOM
   只控制既有自結元件顯示 / 隱藏
   ========================================================= */

function getSelfNodes() {
  const page =
    $("#selfReports");

  if (!page) return [];

  return [
    $(".self-report-search-card", page),
    $("#selfStatus"),
    $("#selfReportCards")
  ].filter(Boolean);
}


function showSelf(show) {
  getSelfNodes().forEach(el => {

    el.hidden = !show;

    if (show) {
      el.style.removeProperty(
        "display"
      );
    } else {
      el.style.setProperty(
        "display",
        "none",
        "important"
      );
    }

  });
}


function removeOldWrapper() {
  const wrap =
    $("#selfLegacyArea");

  if (!wrap) return;

  const parent =
    wrap.parentNode;

  if (!parent) return;

  while (
    wrap.firstChild
  ) {
    parent.insertBefore(
      wrap.firstChild,
      wrap
    );
  }

  wrap.remove();
}


function removePushoverText() {
  const page =
    $("#selfReports");

  if (!page) return;

  const walker =
    document.createTreeWalker(
      page,
      NodeFilter.SHOW_TEXT
    );

  const nodes = [];

  while (
    walker.nextNode()
  ) {
    if (
      /Pushover/i.test(
        walker.currentNode.nodeValue || ""
      )
    ) {
      nodes.push(
        walker.currentNode
      );
    }
  }

  nodes.forEach(n => {

    n.nodeValue =
      (n.nodeValue || "")
        .replace(
          /\s*[·｜]?\s*Pushover\s*已啟用/gi,
          ""
        );

  });
}


/* =========================================================
   財報資料
   只有真正點擊財報頁籤才抓
   ========================================================= */

async function load(force = false) {
  if (
    cache && Date.now() - loadedAt < 60000 &&
    !force
  ) {
    return cache;
  }

  if (
    loadingPromise &&
    !force
  ) {
    return loadingPromise;
  }

  // Independent supplements download concurrently; merge precedence stays unchanged.
  const recoveredRequest = fetch('./data/quarterly_earnings_recovered.json', {cache:'no-store'}).catch(error=>{console.warn('歷史公告補回資料讀取失敗',error);return null;});
  const opmRequest = fetch('./data/quarterly_opm.json?v=' + Date.now(), {cache:'no-store'}).catch(error=>{console.warn('OPM 補充資料暫不可用',error);return null;});
  loadingPromise =
    fetch(
      `./data/quarterly_earnings.json?v=${Date.now()}`,
      {
        cache: "no-store"
      }
    )
    .then(r => {

      if (!r.ok) {
        throw new Error(
          `HTTP ${r.status}`
        );
      }

      return r.json();

    })
    .then(async d => {

      // Recover previously captured announcements; current records always win.
      try {
        const response = await recoveredRequest;
        if (response?.ok) {
          const seed = await response.json();
          const merged = new Map();
          for (const row of [...(seed.reports||[]), ...(d.reports||[])]) {
            const key = `${row.ticker}|${row.period}`;
             const prev = merged.get(key);
             merged.set(key, prev ? {...prev, ...row, eps: row.eps ?? prev.eps, gross_margin: row.gross_margin ?? prev.gross_margin, prev_eps: row.prev_eps ?? prev.prev_eps, prev_gross_margin: row.prev_gross_margin ?? prev.prev_gross_margin} : row);
          }
          d = {...d, reports:[...merged.values()]};
        }
      } catch (error) { console.warn('歷史公告補回資料讀取失敗', error); }

      // OPM is additive: never replace existing EPS/GM or announcement records.
      try {
        const response = await opmRequest;
        if (response?.ok) {
          const opm = await response.json();
          if (opm.schema === 1 && opm.metrics) {
            const prevPeriod = p => {const m=String(p||'').match(/^(\d{4})-Q([1-4])$/);return m ? (+m[2]>1 ? `${m[1]}-Q${+m[2]-1}` : `${+m[1]-1}-Q4`) : '';};
            d = {...d, reports:(d.reports||[]).map(row => {
              const cur=opm.metrics[`${row.ticker}|${row.period}`];
              const prev=opm.metrics[`${row.ticker}|${row.prev_period||prevPeriod(row.period)}`];
              return {...row, operating_margin:cur?.value ?? row.operating_margin ?? null,
                prev_operating_margin:prev?.value ?? row.prev_operating_margin ?? null,
                operating_margin_source:cur || row.operating_margin_source,
                prev_operating_margin_source:prev || row.prev_operating_margin_source};
            })};
          }
        }
      } catch(error) { console.warn('OPM 補充資料暫不可用', error); }

      cache = d; loadedAt = Date.now();

      return d;

    })
    .finally(() => {

      loadingPromise = null;

    });

  return loadingPromise;
}


/* 搜尋未公告公司時使用網站既有的股票池；不把「沒有排程」當成已公告財報。 */
async function ensureUpcomingStockUniverse() {
  if (upcomingStockUniverse) return upcomingStockUniverse;
  if (upcomingStockLoading) return upcomingStockLoading;
  upcomingStockLoading = (async () => {
    const map = new Map();
    const add = (ticker, name) => {
      const id = String(ticker ?? "").trim();
      const label = String(name ?? "").trim();
      if (!/^\d{4,6}$/.test(id)) return;
      if (!map.has(id) || (label && label !== id && map.get(id) === id)) map.set(id, label || id);
    };
    const walk = (value, depth = 0) => {
      if (!value || depth > 9) return;
      if (Array.isArray(value)) { value.forEach(v => walk(v, depth + 1)); return; }
      if (typeof value !== 'object') return;
      const id = value.ticker ?? value.stock_id ?? value.stockId ?? value.code ?? value.companyId ?? value.stock_code;
      const name = value.name_zh ?? value.chinese_name ?? value.companyName ?? value.stock_name ?? value.name ?? value.company;
      if (id != null) add(id, name);
      for (const [key, child] of Object.entries(value)) {
        if (/^\d{4,6}$/.test(key)) {
          if (typeof child === 'string') add(key, child);
          else if (child && typeof child === 'object') add(key, child.name_zh ?? child.chinese_name ?? child.name ?? child.companyName ?? key);
        }
        if (child && typeof child === 'object') walk(child, depth + 1);
      }
    };
    const paths = ['./data/stock_detail.json', './data/sectors.json', './data/report_company_registry_audited.json'];
    const results = await Promise.allSettled(paths.map(async url => {
      const res = await fetch(url, {cache:'no-store'});
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      walk(await res.json());
    }));
    if (results.every(x => x.status === 'rejected')) console.warn('公司名單來源暫時無法取得');
    upcomingStockUniverse = map;
    return map;
  })().finally(() => { upcomingStockLoading = null; });
  return upcomingStockLoading;
}

function upcomingSearchHTML(rows, universe) {
  const query = upcomingSearchQuery.trim().toLowerCase().replace(/\s+/g, '');
  if (!query) return upcomingHTML(rows);
  const known = new Map(universe || []);
  for (const x of rows) known.set(String(x.ticker), String(x.name || known.get(String(x.ticker)) || x.ticker));
  const matched = [...known].filter(([id, name]) => `${id} ${name}`.toLowerCase().replace(/\s+/g,'').includes(query)).slice(0, 50);
  if (!matched.length) return '<div class="earnings-empty">查無符合的公司，請確認名稱或股票代號</div>';
  return matched.map(([id,name]) => {
    const plans = rows.filter(x => String(x.ticker) === id && dateOnly(x.planned_date) >= todayISO())
      .sort((a,b) => dateOnly(a.planned_date).localeCompare(dateOnly(b.planned_date)));
    const dateText = plans.length ? plans.map(x => `${fmtFull(x.planned_date)}${x.period ? '（'+esc(x.period)+'）' : ''}`).join('、') : '尚未公告';
    return `<div class="earnings-lookup-row"><div class="earnings-company"><b>${esc(name)}</b><span>${esc(id)}</span></div><div class="earnings-lookup-date ${plans.length ? 'is-scheduled' : 'is-unannounced'}">${plans.length ? '預計開財報：' : ''}${plans.length ? dateText : '尚未公告'}</div></div>`;
  }).join('');
}

/* =========================================================
   即將開財報
   ========================================================= */

function upcomingHTML(arr) {
  const groups = {};

  arr.forEach(x => {

    const d =
      dateOnly(
        x.planned_date
      );

    if (!passes(d)) {
      return;
    }

    (
      groups[d || "未定"] ||=
      []
    ).push(x);

  });

  const keys =
    Object.keys(groups)
      .sort((a, b) => {

        if (a === "未定")
          return 1;

        if (b === "未定")
          return -1;

        return a.localeCompare(b);

      });

  if (!keys.length) {

    return `
      <div class="earnings-empty">
        <b>這段期間尚無預定財報</b>
        <span>可輸入股票名稱或代號，查詢個別公司的預計公布日。</span>
      </div>
    `;

  }

  return keys.map(d => `

    <section class="earnings-day">

      <button type="button" class="earnings-day-head earnings-day-toggle" aria-expanded="true" aria-label="收合或展開 ${esc(d === "未定" ? "日期未定" : fmtFull(d))} 的財報名單">

        <b>
          ${
            d === "未定"
              ? "日期未定"
              : fmtFull(d)
          }
        </b>

        <span>
          ${groups[d].length} 檔
         </span>
         <span class="earnings-day-arrow" aria-hidden="true">⌄</span>
       </button>

       <div class="earnings-compact-list">

        ${groups[d].map(x => `

          <details class="earnings-row">

            <summary>

              <div class="earnings-company">

                <b>
                  ${esc(
                    x.name ||
                    x.ticker
                  )}
                </b>

                <span>
                  ${esc(x.ticker)}
                </span>

              </div>

              <div class="earnings-row-right">

                <span class="earnings-period">
                  ${esc(
                    x.period ||
                    ""
                  )}
                </span>

                <span class="earnings-chevron">
                  ›
                </span>

              </div>

            </summary>

            <div class="earnings-detail">

              <div>

                <small>
                  上一季 EPS
                </small>

                <b>
                  ${n2(
                    x.prev_eps
                  )} 元
                </b>

              </div>

              <div>

                <small>
                  上一季毛利率
                </small>

                <b>
                  ${pct(
                    x.prev_gross_margin
                  )}
                </b>

              </div>

            </div>

          </details>

        `).join("")}

      </div>

    </section>

  `).join("");
}


/* =========================================================
   財報
   ========================================================= */

function earningsNumber(value) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "") || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function earningsChange(current, previous, rate = false) {
  const a = earningsNumber(current), b = earningsNumber(previous);
  if (a === null || b === null) return {value:null, text:"—", tone:"neutral"};
  const value = Math.round((a - b) * 100) / 100;
  return {value, text:`${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)} ${rate ? "百分點" : "元"}`,
    tone:value > 0 ? "improved" : value < 0 ? "declined" : "neutral"};
}
function earningsComparison(x) {
  const definitions = {
    eps:["EPS", x.eps, x.prev_eps, false],
    gross_margin:["毛利率", x.gross_margin, x.prev_gross_margin, true],
    operating_margin:["OPM", x.operating_margin, x.prev_operating_margin, true]
  };
  const metrics = metricOrder.map(key => definitions[key]);
  const chips = [];
  const a = earningsNumber(x.eps), b = earningsNumber(x.prev_eps);
  if (a !== null && b !== null) {
    const delta = earningsChange(a,b);
    if (a > 0 && b < 0) chips.push(["轉虧為盈","improved"]);
    else if (a < 0 && b > 0) chips.push(["盈轉虧","declined"]);
    else if (a < 0 && b <= 0 && delta.value < 0) chips.push(["虧損擴大","declined"]);
    else if (a <= 0 && b < 0 && delta.value > 0) chips.push(["虧損收斂","improved"]);
    else if (delta.value !== 0) chips.push([delta.value > 0 ? "EPS 改善" : "EPS 衰退",delta.tone]);
  }
  const gm = earningsChange(x.gross_margin,x.prev_gross_margin,true);
  if (gm.value !== null && gm.value !== 0) chips.push([gm.value > 0 ? "毛利率改善" : "毛利率下滑",gm.tone]);
  if (earningsNumber(x.operating_margin) === null || earningsNumber(x.prev_operating_margin) === null) chips.push(["OPM 待補","pending"]);
  else {
    const opm = earningsChange(x.operating_margin,x.prev_operating_margin,true);
    if (opm.value !== 0) chips.push([opm.value > 0 ? "OPM 改善" : "OPM 下滑",opm.tone]);
  }
  const valueCell = (value,rate,current) => {
    const n = earningsNumber(value);
    return n === null ? '<span class="ec-pending">待補</span>' : `<${current ? "strong" : "span"}>${n.toFixed(2)}${rate ? "%" : "<small> 元</small>"}</${current ? "strong" : "span"}>`;
  };
  const period = p => {
    const match = String(p||"").match(/^(\d{4})-Q([1-4])$/);
    return match ? `<span class="ec-quarter">Q${match[2]}</span><small>${match[1]}</small>` : `<span>${esc(p||"未提供")}</span>`;
  };
  const rows = metrics.map(([name,current,previous,rate], index) => {
    const delta = earningsChange(current,previous,rate);
    const title = name === "OPM" ? ' title="營業利益率"' : "";
    return `<tr data-earnings-metric="${metricOrder[index]}"><th scope="row"${title}>${name}</th><td class="ec-current">${valueCell(current,rate,true)}</td><td class="ec-previous">${valueCell(previous,rate,false)}</td><td class="ec-delta ec-${delta.tone}">${delta.value === null ? '—' : `<span>${delta.value > 0 ? "+" : delta.value < 0 ? "−" : ""}${Math.abs(delta.value).toFixed(2)}</span><small>${rate ? "百分點" : "元"}</small>`}</td></tr>`;
  }).join("");
  const pending = metrics.some(([,a,b]) => earningsNumber(a) === null || earningsNumber(b) === null);
  return `${chips.length ? `<div class="ec-signals" aria-label="本季與上季比較">${chips.map(([text,tone])=>`<span class="ec-signal ec-${tone}">${esc(text)}</span>`).join("")}</div>` : ""}
    <div class="ec-table-wrap"><table class="ec-table" aria-label="${esc(x.name || x.ticker)} 本季與上季財報比較"><thead><tr><th scope="col">指標</th><th scope="col"><span>本季</span>${period(x.period)}</th><th scope="col"><span>上季</span>${period(x.prev_period)}</th><th scope="col">季變化</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${pending ? '<p class="ec-footnote">待補欄位會持續核對官方資料與備援來源；尚未確認的數字保留待補。</p>' : ""}`;
}

function reportItem(x) {
  const estimated = [x.eps_basis, x.prev_eps_basis].includes("cumulative_difference");
  const news = x.eps_basis === "news_reported_single";
  const newsSource = x.eps_news_source || x;
  const isPublishedToday = dateOnly(x.publish_date) === new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  return `<article class="earnings-report-row earnings-comparison-card${isPublishedToday ? " earnings-published-today" : ""}" data-broker-ticker="${esc(x.ticker)}" data-broker-period="${esc(x.period)}" data-broker-date="${esc(dateOnly(x.publish_date))}">
    <div class="earnings-result-head"><div class="earnings-company"><b>${esc(x.name || x.ticker)}</b><span>${esc(x.ticker)}</span></div>
    <span class="earnings-period">公布 ${esc(fmtFull(x.publish_date))}</span></div>
    ${earningsComparison(x)}
    <details class="earnings-source"><summary>公告內容與資料來源</summary><p>${esc(x.subject)}</p>
    ${[x.operating_margin_source,x.prev_operating_margin_source].filter(Boolean).map((v,i)=>`<p class="earnings-note">OPM：${v.basis==='same_year_ytd_difference'?'以同年度累計營業利益及營收差額計算單季比率':v.basis==='issuer_reported_single'?'公司官網文件公布的單季營業利益率':v.basis==='financial_news_reported_single'?'財訊快報內文確認的單季營業利益率':v.basis==='news_confirmed_single'?'不同新聞來源一致的單季營業利益率':'官方單季營業利益 ÷ 單季營收'}。</p>${(v.sources||[]).filter(url=>/^https:\/\//.test(url)&&(['issuer_reported_single','financial_news_reported_single','news_confirmed_single'].includes(v.basis)||/^https:\/\/(?:(?:mops|mopsov)\.twse\.com\.tw|openapi\.twse\.com\.tw|www\.tpex\.org\.tw)\//.test(url))).map(url=>`<a href="${esc(url)}" target="_blank" rel="noopener">OPM ${v.basis==='financial_news_reported_single'?'財訊快報':v.basis==='news_confirmed_single'?'新聞備援':'官方資料'}來源 ↗</a>`).join('')}`).join('')}
    ${['eps','gross_margin','prev_eps','prev_gross_margin'].map(field=>{const v=x[field+'_backup_source'];if(!v||!['company_ir','financial_news','news_agreement'].includes(v.source_type))return '';return `<p class="earnings-note">${field.startsWith('prev_')?'上季':'本季'} ${field.endsWith('gross_margin')?'毛利率':field.endsWith('operating_margin')?'OPM':'EPS'}：${v.source_type==='company_ir'?'公司官網文件公布的單季數值':v.source_type==='financial_news'?'財訊快報內文確認的單季數值':'不同新聞來源一致的單季數值'}。</p>${(v.sources||[v.source_url]).filter(url=>/^https:\/\//.test(url||'')).map(url=>`<a href="${esc(url)}" target="_blank" rel="noopener">財務備援來源 ↗</a>`).join('')}`;}).join('')}
    ${news && /^https:\/\/news\.google\.com\//.test(newsSource.source_url || '') ? `<a href="${esc(newsSource.source_url)}" target="_blank" rel="noopener">${esc(newsSource.source_label || "新聞備援來源")} ↗</a>` : ''}
    ${/^https:\/\/(?:(?:mops|mopsov)\.twse\.com\.tw|www\.largan\.com\.tw)\//.test(x.source_url || '') ? `<a href="${esc(x.source_url)}" target="_blank" rel="noopener">${esc(x.source_label || "官方資料來源")} ↗</a>` : ''}</details>
  </article>`;
}


async function fetchFinancialHistory() {
  if (financialHistory) return financialHistory;
  const response = await fetch("./data/quarterly_earnings_history.json", {cache:"no-store"});
  if (!response.ok) throw new Error("歷史財報 HTTP " + response.status);
  const json = await response.json();
  financialHistory = Array.isArray(json.rows) ? json.rows : [];
  return financialHistory;
}
function quarterRank(p) {
  const m = String(p||"").match(/^(\d{4})[-/]?Q([1-4])$/i);
  return m ? +m[1]*4 + +m[2] : -1;
}
function currentReportingPeriod() {
  const parts = new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Taipei',year:'numeric',month:'numeric'}).formatToParts(new Date());
  const year = Number(parts.find(x=>x.type==='year').value);
  const month = Number(parts.find(x=>x.type==='month').value);
  return month<=3 ? `${year-1}-Q4` : `${year}-Q${Math.floor((month-1)/3)}`;
}
const knownStockNames = {'2330':'台積電','2317':'鴻海','2454':'聯發科','2308':'台達電','2383':'台光電','6213':'聯茂'};
let stockNamePromise = null;
async function ensureStockNames() {
  if (!stockNamePromise) stockNamePromise = fetch('./data/self_reports_history.json',{cache:'no-store'})
    .then(r=>r.ok?r.json():{items:[]}).then(d=>{for(const x of (d.items||[])) if(x.ticker&&x.name&&!/^\d+$/.test(x.name))knownStockNames[String(x.ticker)]=x.name;})
    .catch(e=>console.warn('公司名稱對照資料讀取失敗',e));
  await stockNamePromise;
}
function displayStockName(x){
  const id=String(x.ticker||'');
  const name=String(x.name||'').trim();
  return name && name!==id && !/^\d+$/.test(name) ? name : (knownStockNames[id]||id);
}
function searchLatestReports(reports, history, term) {
  const period=currentReportingPeriod();
  const query=String(term||'').trim().toLowerCase().replace(/\s+/g,'');
  const matching=(reports||[]).filter(x=>{
    if(String(x.period||'').replace(/\s/g,'').toUpperCase()!==period)return false;
    // 只顯示真正公告的季度財報，歷史累計數字不算。
    if(x.history_financial_only)return false;
    if(filter==='date' && pickedDate && dateOnly(reportDate(x))!==pickedDate)return false;
    const name=displayStockName(x);
    return !query || `${x.ticker||''} ${name} ${x.name||''}`.toLowerCase().replace(/\s+/g,'').includes(query);
  });
  const unique=new Map();
  for(const x of matching){const id=String(x.ticker||'');const old=unique.get(id);if(!old||reportTimestamp(x)>reportTimestamp(old))unique.set(id,{...x,name:displayStockName(x)});}
  return [...unique.values()].sort((a,b)=>reportTimestamp(b).localeCompare(reportTimestamp(a)));
}
function searchReportHTML(x) {
  if (!x.history_financial_only) return reportItem(x);
  return `<article class="earnings-report-row"><div class="earnings-result-head"><div class="earnings-company"><b>${esc(x.name)}</b><span>${esc(x.ticker)}</span></div><span class="earnings-period">${esc(x.period)}</span></div>
  <p class="earnings-note">歷史官方累計財務數字（非單季 EPS），資料庫未記錄公告日期。</p>
  <div class="earnings-detail"><div><small>${esc(x.period)} 累計 EPS</small><b>${n2(x.cum_eps)} 元</b></div><div><small>${esc(x.period)} 累計毛利率</small><b>${pct(x.gross_margin)}</b></div></div></article>`;
}
/* Upcoming-to-actual reconciliation is informational only. */
function earningsReconcileRows(data) {
  const roster = [
    ...(Array.isArray(data.expected_roster) ? data.expected_roster : []),
    ...(Array.isArray(data.upcoming) ? data.upcoming : [])
  ];
  const actual = new Map();
  for (const x of data.reports || []) {
    if (x.history_financial_only || !x.publish_date) continue;
    const key = `${String(x.ticker)}|${String(x.period).toUpperCase()}`;
    const old = actual.get(key);
    if (!old || reportDate(x) > reportDate(old)) actual.set(key, x);
  }
  const unique = new Map();
  for (const x of roster) {
    const date = dateOnly(x.planned_date);
    if (!date || !passes(date)) continue;
    const id = String(x.ticker || '');
    const period = String(x.period || '').toUpperCase();
    if (!id) continue;
    const query = earningsQuery.trim().toLowerCase().replace(/\s+/g, '');
    const name = displayStockName(x);
    if (query && !`${id} ${name}`.toLowerCase().replace(/\s+/g, '').includes(query)) continue;
    const matched = period ? actual.get(`${id}|${period}`) : [...actual.values()].find(a => String(a.ticker) === id && dateOnly(a.publish_date) === date);
    unique.set(`${date}|${id}|${period}`, { ...x, name, actual: matched });
  }
  return [...unique.values()].sort((a,b) =>
    String(b.planned_date).localeCompare(String(a.planned_date)) || String(a.ticker).localeCompare(String(b.ticker)));
}
function earningsReconcileHTML(data) {
  const rows = earningsReconcileRows(data);
  if (!rows.length) return filter === 'date' && pickedDate
    ? `<section class="earnings-reconcile"><h3>預計開財報核對</h3><p class="earnings-reconcile-hint">${esc(fmtFull(pickedDate))} 尚無留存的預計名單；下方仍顯示該日已公告的財報。</p></section>`
    : '';
  const groups = new Map();
  for (const x of rows) {
    const date = dateOnly(x.planned_date);
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(x);
  }
  const today = todayISO();
  const todayRows = groups.get(today) || [];
  const todayPublished = todayRows.filter(x => x.actual).length;
  const expanded = Boolean(earningsQuery.trim() || (filter === 'date' && pickedDate));
  const orderedGroups = [...groups].sort((a,b) => {
    if (filter === 'date') return a[0].localeCompare(b[0]);
    const af = a[0] >= today, bf = b[0] >= today;
    return af !== bf ? (af ? -1 : 1) : a[0].localeCompare(b[0]);
  });
  return `<details class="earnings-reconcile" aria-label="預計與實際財報核對" ${expanded ? 'open' : ''}>
    <summary class="earnings-reconcile-summary"><b>預計開財報核對</b><span>今日預計 ${todayRows.length} 檔｜已公布 ${todayPublished} 檔</span></summary>
    ${orderedGroups.map(([date, items]) => {
      const published = items.filter(x => x.actual);
      const complete = published.filter(x => x.actual.eps != null && x.actual.gross_margin != null);
      return `<details class="earnings-reconcile-day" ${filter === 'date' ? 'open' : ''}>
        <summary><b>${esc(fmtFull(date))}</b><span>預計 ${items.length} 檔｜已公布 ${published.length} 檔｜待確認 ${items.length - published.length} 檔</span></summary>
        <div class="earnings-reconcile-list">${items.map(x => {
          const a = x.actual;
          const state = !a ? '⏳ 尚未確認公告' :
            a.eps == null || a.gross_margin == null ? '🟡 已公布，數值待補齊' : '✓ 已公布，EPS／毛利率完整';
          return `<div class="earnings-reconcile-row"><span><b>${esc(x.name)}</b> ${esc(x.ticker)} <small>${esc(x.period)}</small></span><span>${state}</span></div>`;
        }).join('')}</div>
      </details>`;
    }).join('')}
    <p class="earnings-reconcile-hint">以預計名單的股票代號及財報季度核對；「待確認」不代表公司尚未公告。僅統計已留存的預計名單。</p>
  </details>`;
}

function reportHTML(arr) {
  const filtered = searchLatestReports(arr, [], earningsQuery);

  if (!filtered.length) {

    return `<div class="earnings-empty">${esc(currentReportingPeriod())} ${earningsQuery.trim() ? '查無符合的公司財報' : pickedDate ? '所選日期暫無財報' : '暫無財報'}</div>`;

  }

  const shown =
    filtered.slice(
      0,
      reportLimit
    );

  return (
    shown
      .map(searchReportHTML)
      .join("")
    +
    (
      shown.length <
      filtered.length

        ? `<div class="earnings-load-more-wrap"><button type="button" id="earningsLoadMore" class="earnings-load-more">載入更多 · ${shown.length} / ${filtered.length}</button></div>`

        : ""
    )
  );
}


/* =========================================================
   Render
   ========================================================= */

async function render(force = false) {
  if (
    mode === "self"
  ) {
    return;
  }

  const status =
    $("#quarterlyEarningsStatus");

  const cards =
    $("#quarterlyEarningsCards");

  if (
    !status ||
    !cards
  ) {
    return;
  }

  const token =
    ++renderToken;

  if (!cache) {
    status.textContent =
      "讀取中…";
  }

  try {

    const d =
      await load(force);

    if (
      token !== renderToken ||
      mode === "self"
    ) {
      return;
    }

    if (mode === 'upcoming' && !Array.isArray(d.upcoming)) {
      throw new Error('未提供預定財報資料');
    }
    if (mode === "upcoming" && upcomingSearchQuery.trim()) {
      await ensureUpcomingStockUniverse();
      if (token !== renderToken || mode !== "upcoming") return;
    }
    if (mode === "reports") {
      await ensureStockNames();
      if (token !== renderToken || mode !== "reports") return;
    }
    const arr =
      mode === "upcoming"

        ? (
            d.upcoming ||
            []
          )

        : (
            d.reports ||
            []
          );

    const count =
      mode === "upcoming"

        ? arr.filter(x =>
            passes(
              dateOnly(
                x.planned_date
              )
            )
          ).length

        : searchLatestReports(arr,[],earningsQuery).length;

    const rosterCount = mode === 'reports' ? earningsReconcileRows(d).length : 0;
    earningsStamp(mode, d.updated_at || '');
    status.setAttribute('role', 'status');
    status.innerHTML = mode === 'reports'
      ? `<b>${esc(currentReportingPeriod())}</b><span>${count} 檔${rosterCount ? ` · 預計名單 ${rosterCount} 檔` : ''}</span>`
      : upcomingSearchQuery.trim() ? '依公司查詢，顯示今天起的預定日期' : `<b>預計開財報</b><span>${count} 檔</span>`;

    if(mode === 'reports') {
      window.__twReportAnnouncementDates = [...new Set((arr||[]).filter(x=>String(x.period||'').toUpperCase()===currentReportingPeriod()&&!x.history_financial_only).map(x=>dateOnly(reportDate(x))).filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)))];
    } else {
      window.__twReportAnnouncementDates = [...new Set(arr.map(x => dateOnly(x.planned_date)).filter(Boolean))];
    }
    document.dispatchEvent(new Event('tw-report-dates-updated'));
    cards.innerHTML =
      mode === "upcoming"
        ? (upcomingSearchQuery.trim() ? upcomingSearchHTML(arr, upcomingStockUniverse) : upcomingHTML(arr))
        : earningsReconcileHTML(d) + reportHTML(arr);

    // Date sections are collapsible, independently; preserve user choices on refresh.
    if (mode === "upcoming") {
      cards.querySelectorAll(".earnings-day").forEach(day => {
        const toggle = day.querySelector(".earnings-day-toggle");
        const body = day.querySelector(".earnings-compact-list");
        if (!toggle || !body) return;
        const key = day.querySelector(".earnings-day-head b")?.textContent.trim() || "";
        const currentDay = todayISO();
        if (upcomingDefaultDay !== currentDay) { upcomingDateOverrides.clear(); upcomingDefaultDay = currentDay; }
        const dateKey = day.dataset.date || key;
        const closed = upcomingDateOverrides.has(dateKey) ? upcomingDateOverrides.get(dateKey) : key !== fmtFull(currentDay);
        day.classList.toggle("is-collapsed", closed);
        body.hidden = closed;
        toggle.setAttribute("aria-expanded", String(!closed));
        toggle.addEventListener("click", () => {
          const next = !day.classList.contains("is-collapsed");
          day.classList.toggle("is-collapsed", next);
          body.hidden = next;
          toggle.setAttribute("aria-expanded", String(!next));
          upcomingDateOverrides.set(dateKey, next);
        });
      });
    }
    bindLoadMore(arr);

  } catch (e) {

    if (
      token !== renderToken
    ) {
      return;
    }

    earningsStamp(mode, '', '讀取失敗，請重新載入');
    status.textContent = '';
    cards.innerHTML = '<div class="earnings-empty">無法讀取財報資料，請用右上角的重新載入按鈕重試。</div>';

    console.error(e);

  }
}


function bindLoadMore(arr) {
  const more =
    $("#earningsLoadMore");

  if (!more) return;

  more.onclick = () => {

    reportLimit +=
      PAGE_SIZE;

    const cards =
      $("#quarterlyEarningsCards");

    if (!cards) return;

    // Preserve reconciliation and warning blocks when loading additional reports.
    render(false);
  };
}


/* =========================================================
   Mode
   ========================================================= */

function switchMode(next) {
  const orderSettings=document.getElementById('earningsMetricOrder');
  if(orderSettings){orderSettings.hidden=next!=='reports';const dialog=orderSettings.querySelector('dialog');if(next!=='reports'&&dialog?.open){if(typeof dialog.close==='function')dialog.close();else dialog.removeAttribute('open');}}
  mode = next;
  const page = $("#selfReports");
  page.dataset.earningsView = next;
  // Includes stock links and history restoration, not just clicks on the tab strip.
  page.dispatchEvent(new Event('tw-earnings-mode'));
  earningsStamp(next);
  for (const b of $$('#earningsModeTabs button')) {
    b.setAttribute('aria-pressed', String(b.dataset.earningsMode === next));
  }

  reportLimit =
    PAGE_SIZE;

  $$(
    "[data-earnings-mode]"
  ).forEach(b => {

    b.classList.toggle(
      "active",
      b.dataset.earningsMode ===
        next
    );

  });

  const panel =
    $("#quarterlyEarningsPanel");

  if (
    next === "self"
  ) {

    if (panel) {

      panel.hidden = true;

      panel.style.setProperty(
        "display",
        "none",
        "important"
      );

    }

    showSelf(true);
    const selfDate = $("#selfReportDateFilter");
    if (selfDate) selfDate.hidden = false;
    return;
  }

  showSelf(false);
  const searchBox = $("#earningsCompanySearchWrap");
  const quick = $("#earningsFilters .earnings-quick");
  if(quick) quick.hidden=(mode==='reports');
  const filters = $("#earningsFilters");
  const dateRow = $("#earningsFilters .earnings-date-picker") || $("#earningsCompanySearchWrap .earnings-date-picker");
  // 財報與即將開財報共用同一張搜尋／日期卡片；快速日期篩選保留在卡片下方。
  if (searchBox && filters) {
    if (searchBox.nextElementSibling !== filters) filters.before(searchBox);
    if (dateRow && dateRow.parentElement !== searchBox) searchBox.appendChild(dateRow);
    // 搜尋與月曆永遠共用同一張卡片，避免切換分頁後日期欄掉到下一列。
    if (dateRow) {
      dateRow.querySelectorAll(':scope > span').forEach(label => label.remove());
      dateRow.style.removeProperty('display');
    }
    searchBox.classList.toggle('earnings-upcoming-search', next === 'upcoming');
    filters.classList.toggle('earnings-upcoming-filters', next === 'upcoming');
    if (dateRow) {
      const label = dateRow.querySelector(':scope > span');
      if (label) label.hidden = true;
    }
  }
  if (searchBox) searchBox.hidden = next !== "reports" && next !== "upcoming";
  const searchInput = $("#earningsCompanySearch");
  if (searchInput) {
    searchInput.placeholder = "股票或代號";
    searchInput.setAttribute('aria-label', next === 'upcoming' ? '搜尋公司預計開財報日期' : '搜尋公司財報');
    searchInput.value = next === "upcoming" ? upcomingSearchQuery : earningsQuery;
    const clear = $("#earningsCompanySearchClear");
    if (clear) clear.hidden = !searchInput.value;
  }
  // 自結頁面以外，原始自結內容一律不可顯示。
  const selfDate = $("#selfReportDateFilter");
  if (selfDate) selfDate.hidden = true;
  if (panel) {

    panel.hidden = false;

    panel.style.setProperty(
      "display",
      "block",
      "important"
    );

  }

  render(false);
}


/* =========================================================
   強制固定三顆按鈕在 HERO 正下方
   ========================================================= */

function forceTabsBelowHero() {
  const page =
    $("#selfReports");

  if (!page) return;

  const hero =
    page.querySelector(
      ".mv-head"
    );

  const tabs =
    $("#earningsModeTabs");

  const panel =
    $("#quarterlyEarningsPanel");

  if (
    !hero ||
    !tabs
  ) {
    return;
  }

  /*
   * 不管其他 JS 怎麼改 DOM
   * 都重新把 tabs 移到 hero 正後方
   */
  if (
    hero.nextElementSibling !==
    tabs
  ) {

    hero.insertAdjacentElement(
      "afterend",
      tabs
    );

  }

  /*
   * panel 必須緊接在 tabs 後面
   */
  if (
    panel &&
    tabs.nextElementSibling !==
    panel
  ) {

    tabs.insertAdjacentElement(
      "afterend",
      panel
    );

  }
}


/* =========================================================
   Setup
   ========================================================= */

function setup() {
  const page =
    $("#selfReports");

  if (!page) return;

  /*
   * 清掉舊版 wrapper
   */
  removeOldWrapper();


  $$(
    '[data-p="selfReports"]'
  ).forEach(x => {

    x.textContent =
      "財報追蹤";

  });


  const opt =
    $(
      '#mobileNav option[value="selfReports"]'
    );

  if (opt) {
    opt.textContent =
      "財報追蹤";
  }


  const reload = $("#earningsReload");
  if (reload) reload.onclick = async () => {
    if (reload.disabled) return;
    reload.disabled = true;
    reload.setAttribute('aria-busy', 'true');
    try {
      if (mode === 'self') {
        document.dispatchEvent(new Event('tw-self-reload'));
        await selfReports(true);
      } else {
        await render(true);
      }
    } finally {
      reload.disabled = false;
      reload.removeAttribute('aria-busy');
    }
  };

  /*
   * 建立 tabs
   */
  if (
    !$("#earningsModeTabs")
  ) {

    const hero =
      page.querySelector(
        ".mv-head"
      );

    if (hero) {

      hero.insertAdjacentHTML(
        "afterend",
        `

        <div
          id="earningsModeTabs"
          class="earnings-mode-tabs mv-tabs" role="group" aria-label="財報追蹤分類"
        >

          <button
            type="button"
            class="earnings-mode active"
            data-earnings-mode="self"
          >
            自結公布
          </button>

          <button
            type="button"
            class="earnings-mode"
            data-earnings-mode="upcoming"
          >
            財報預告
          </button>

          <button
            type="button"
            class="earnings-mode"
            data-earnings-mode="reports"
          >
            季度財報
          </button>

        </div>


        <div
          id="quarterlyEarningsPanel"
          hidden
        >

          <div id="earningsCompanySearchWrap" class="earnings-company-search" hidden>
            <input id="earningsCompanySearch" type="search" placeholder="搜尋公司名稱或股票代號" autocomplete="off" aria-label="搜尋最新財報">
          </div>
          <div
            id="earningsFilters"
            class="earnings-filters"
          >

            <div class="earnings-quick">

              <button
                type="button"
                data-date-filter="all"
                class="active"
              >
                全部
              </button>

              <button
                type="button"
                data-date-filter="today"
              >
                今天
              </button>

              <button
                type="button"
                data-date-filter="tomorrow"
              >
                明天
              </button>

              <button
                type="button"
                data-date-filter="week"
              >
                本週
              </button>

              <button
                type="button"
                data-date-filter="nextweek"
              >
                下週
              </button>

            </div>


            <label
              class="earnings-date-picker"
            >

              <span>
                選擇日期
              </span>

              <input
                id="earningsDatePicker"
                type="date"
              >

            </label>

          </div>


          <div
            id="quarterlyEarningsStatus"
            class="earnings-status"
          ></div>


          <div
            id="quarterlyEarningsCards"
            class="earnings-list"
          ></div>

        </div>

        `
      );

    }
  }


  setupMetricOrder();
  const reportSearch = $("#earningsCompanySearch");
  const reportSearchWrap = $("#earningsCompanySearchWrap");
  if (reportSearchWrap) reportSearchWrap.classList.add('tw-filter-card');
  if (reportSearch && !reportSearch.closest('.earnings-search-field')) {
    const field = document.createElement('div');
    field.className = 'earnings-search-field';
    reportSearch.before(field); field.appendChild(reportSearch);
  }
  if (reportSearch && !$("#earningsCompanySearchClear")) {
    reportSearch.insertAdjacentHTML('afterend','<button type="button" id="earningsCompanySearchClear" class="tw-search-clear" hidden>清除</button>');
    $("#earningsCompanySearchClear").onclick=()=>{reportSearch.value='';if(mode==='upcoming')upcomingSearchQuery='';else earningsQuery='';$("#earningsCompanySearchClear").hidden=true;reportLimit=PAGE_SIZE;render(false);reportSearch.focus();};
  }
  if (reportSearch) reportSearch.oninput = () => {
    const clear=$("#earningsCompanySearchClear");if(clear)clear.hidden=!reportSearch.value;

    if (mode === 'upcoming') upcomingSearchQuery = reportSearch.value;
    else earningsQuery = reportSearch.value;
    reportLimit = PAGE_SIZE;
    render(false);
  };
  /*
   * 再強制校正一次位置
   */
  forceTabsBelowHero();


  $$(
    "[data-earnings-mode]"
  ).forEach(b => {

    b.onclick = () => {

      forceTabsBelowHero();

      switchMode(
        b.dataset.earningsMode
      );

    };

  });


  $$(
    "[data-date-filter]"
  ).forEach(b => {

    b.onclick = () => {

      filter =
        b.dataset.dateFilter;

      pickedDate = "";

      reportLimit =
        PAGE_SIZE;

      const dp =
        $("#earningsDatePicker");

      if (dp) {
        dp.value = "";
        dp.dispatchEvent(new Event('earnings-calendar-sync'));
      }

      $$(
        "[data-date-filter]"
      ).forEach(x => {

        x.classList.toggle(
          "active",
          x === b
        );

      });

      render(false);

    };

  });


  const dp =
    $("#earningsDatePicker");

  if (dp) {

    dp.onchange = () => {

      pickedDate =
        dp.value;

      filter = pickedDate ? "date" : "all";

      reportLimit =
        PAGE_SIZE;

      $$(
        "[data-date-filter]"
      ).forEach(x => {

        x.classList.remove(
          "active"
        );

      });

      dp.dispatchEvent(new Event('earnings-calendar-sync'));
      render(false);

    };

  }
}


/* =========================================================
   防止其他 JS 再把 tabs 推到底部

   監聽 selfReports DOM
   如果位置被改掉就搬回 HERO 下方
   ========================================================= */

function setupPositionGuard() {
  const page =
    $("#selfReports");

  if (!page) return;

  let scheduled = false;

  const observer =
    new MutationObserver(() => {

      if (scheduled) {
        return;
      }

      scheduled = true;

      requestAnimationFrame(() => {

        scheduled = false;

        forceTabsBelowHero();

        if (
          mode !== "self"
        ) {
          showSelf(false);
        }

      });

    });

  observer.observe(
    page,
    {
      childList: true
    }
  );
}


/* =========================================================
   Boot
   ========================================================= */

function boot() {
  setup();

  removePushoverText();

  forceTabsBelowHero();

  switchMode("self");

  setupPositionGuard();


  /*
   * ui_v2.js 可能延後建立自結內容
   * 再確認一次位置即可
   *
   * 不 fetch 財報 JSON
   */
  setTimeout(() => {

    removeOldWrapper();

    forceTabsBelowHero();

    removePushoverText();

    if (
      mode === "self" && !$('#srForecastTab')?.classList.contains('active')
    ) {
      showSelf(true);
    } else {
      showSelf(false);
    }

  }, 800);
}


if (
  document.readyState ===
  "loading"
) {

  document.addEventListener(
    "DOMContentLoaded",
    boot,
    {
      once: true
    }
  );

} else {

  boot();

}


/* =========================================================
   refresh_controller.js 使用
   ========================================================= */

// 只在可見的財報頁背景同步。保留原卡片，不顯示載入遮罩。
let earningsBackgroundBusy = false;
async function refreshEarningsInBackground() {
  if (earningsBackgroundBusy || mode === "self" || $('#selfReports')?.dataset.earningsView === 'forecast' || document.hidden ||
      !$("#selfReports")?.classList.contains("active")) return;
  earningsBackgroundBusy = true;
  try {
    const before = cache;
    const signature = d => JSON.stringify([
      d?.updated_at,
      (d?.reports || []).map(x => [x.ticker,x.period,x.publish_date,x.publish_time,x.eps,x.gross_margin,x.operating_margin,x.prev_operating_margin]),
      (d?.upcoming || []).map(x => [x.ticker,x.period,x.planned_date])
    ]);
    const previousSignature = signature(before);
    const fresh = await load(true);
    if (mode !== "self" && signature(fresh) !== previousSignature) render(false);
  } catch (error) {
    console.warn("財報背景更新失敗，保留原畫面", error);
  } finally {
    earningsBackgroundBusy = false;
  }
}
setInterval(refreshEarningsInBackground, 45000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshEarningsInBackground();
});
window.addEventListener("pageshow", refreshEarningsInBackground);

window.StockNavEarnings={
 capture:()=>({mode,forecast:$('#selfReports').dataset.earningsView==='forecast',filter,pickedDate,reportLimit,earningsQuery,upcomingSearchQuery,selfQuery:document.getElementById('selfReportSearchInput')?.value||'',selfDate:window.__twSelfChosenDate}),
 restore:async saved=>{filter=saved.filter;pickedDate=saved.pickedDate;earningsQuery=saved.earningsQuery;upcomingSearchQuery=saved.upcomingSearchQuery;switchMode(saved.mode);if (saved.forecast) $('#srForecastTab')?.click();reportLimit=saved.reportLimit;window.__twSelfChosenDate=saved.selfDate;const input=document.getElementById('selfReportSearchInput');if(input){input.value=saved.selfQuery;input.dispatchEvent(new Event('input',{bubbles:true}));}await render(false);},
 open:async(code,next)=>{filter='all';pickedDate='';earningsQuery=code;upcomingSearchQuery=code;upcomingDefaultDay='';window.__twSelfChosenDate='';switchMode(next);if(next==='self'){if(!window.StockNavSelf)throw Error('自結搜尋尚未載入');await window.StockNavSelf.open(code);}else{await render(false);const input=document.getElementById('earningsCompanySearch');if(input)input.value=code;}}
};
window.refreshQuarterlyReports =
  async () => {

    try {

      await load(true);

      if (
        mode !== "self"
      ) {

        render(false);

      }

    } catch (e) {

      console.error(e);

    }

  };

})();




/* 僅擴充原有自結搜尋與公告日期；不新增搜尋區塊或改動卡片容器。 */
(() => {
 "use strict";
 const $ = q => document.querySelector(q);
 let historyPromise = null, searchSerial=0;
 document.addEventListener('tw-self-reload', () => { historyPromise=null; searchSerial++; });
 const escape = x => String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 const val = n => n==null||!Number.isFinite(Number(n))?"—":Number(n).toFixed(2);
 const quarter = p => {const m=String(p||"").match(/^(\d{4})-(\d{2})$/);return m?m[1]+"-Q"+(Math.floor((+m[2]-1)/3)+1):"";};
 async function history() {
   if (!historyPromise) historyPromise=fetch("./data/self_reports_history.json",{cache:"no-store"}).then(r=>{if(!r.ok)throw Error("HTTP "+r.status);return r.json();}).then(d=>{if(!Array.isArray(d?.items))throw Error("歷史自結格式不符");return d.items;}).catch(e=>{historyPromise=null;throw e;});
   return historyPromise;
 }
 function card(x) {
   // 與原本 self-report-card 相同 DOM 結構；保留既有比較腳本的選取器。
   const date=escape((x.publish_date||"")+" "+(x.publish_time||""));
   const monthly=escape(x.monthly_period||"月份未註明");
   const last=escape(x.quarter_period||x.prev_quarter_period||"上一季");
   const a=x.monthly_eps??x.eps, b=x.quarter_eps;
   return `<div class="card data-card self-report-card" data-quarter-search="1"><div class="card-accent"></div>
     <div class="eyebrow">${date}</div><div class="titleline"><b>${escape(x.name||x.ticker)}</b><span>${escape(x.ticker)}</span></div>
     <div class="metric-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));gap:12px">
     ${typeof selfEpsMetric === "function" ? selfEpsMetric(x,"monthly","當月 EPS") : `<div class="metric"><small>當月 EPS（${monthly}）</small><b>${val(a)} 元</b></div>`}
     ${typeof selfEpsMetric === "function" ? selfEpsMetric(x,"quarter","上一季 EPS") : `<div class="metric"><small>上一季 EPS（${last}）</small><b>${val(b)} 元</b></div>`}</div></div>`;
 }
 async function searchQuarter() {
   const input=$("#selfReportSearchInput"), box=$("#selfReportCards"), meta=$("#selfReportSearchMeta");
   if (!input||!box) return;
   const q=input.value.trim().toLowerCase(), token=++searchSerial;
   if (!q||document.getElementById('selfReports')?.dataset.selfUnavailable==='true') return; // 沒搜尋時交還原本自結程式。
   try {
     const rows=await history();
     if (token!==searchSerial || input.value.trim().toLowerCase()!==q || document.getElementById('selfReports')?.dataset.selfUnavailable==='true') return;
     const selected=window.__twSelfChosenDate||'';
     const matching=rows.filter(x=>`${x.ticker||""} ${x.name||""}`.toLowerCase().includes(q)&&quarter(x.monthly_period)&&(!selected||String(x.publish_date||'').slice(0,10)===selected));
     const groups=new Map();
     for(const x of matching){const key=String(x.ticker||x.name);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(x);}
     const out=[];
     for(const list of groups.values()){
       list.sort((a,b)=>String(b.monthly_period||"").localeCompare(String(a.monthly_period||""))||String(b.publish_date||"").localeCompare(String(a.publish_date||"")));
       const latest=quarter(list[0].monthly_period);
       const used=new Set();
       for(const x of list){if(quarter(x.monthly_period)!==latest||used.has(x.monthly_period))continue;used.add(x.monthly_period);out.push(x);}
     }
     out.sort((a,b)=>String(b.monthly_period).localeCompare(String(a.monthly_period))||String(b.publish_date).localeCompare(String(a.publish_date)));
     box.dataset.quarterWritten="1";
     box.innerHTML=out.length ? out.map(card).join("") :
       '<div class="card empty self-empty"><b>查無符合的自結公告</b><span>' +
       (selected ? '試試全部日期，或調整股票名稱與代號。' : '請確認股票名稱或代號，或清除搜尋查看當日公告。') + '</span></div>';
     if(meta)meta.textContent=`${selected || '最近有自結的季度'} · ${out.length} 筆`;
   }catch(e){
     if(token!==searchSerial || input.value.trim().toLowerCase()!==q) return;
     console.warn("自結季度搜尋失敗",e);
     if(meta)meta.textContent="歷史自結資料讀取失敗，請重新載入";
     if(!box.querySelector('.self-report-card')){
       box.dataset.quarterWritten="1";
       box.innerHTML='<div class="card empty self-empty">目前無法查詢歷史自結資料。</div>';
     }
   }
 }
 function calendar() {
   const wrap=$("#selfReportDateFilter"),select=$("#selfReportDateSelect");
   if(wrap){const label=wrap.querySelector('label[for="selfReportDateSelect"]');if(label&&label.textContent.trim()!=='選擇日期')label.textContent='選擇日期';}
   if(!wrap||!select)return;
   // 原本 ui_v2.js 會更新日期下拉；只替換日期控制本身，不移動搜尋框。
   if(!wrap.querySelector("#selfReportCalendarWidget")){
     const widget=document.createElement("div");widget.id="selfReportCalendarWidget";widget.className="self-cal";
     widget.innerHTML=`<button type="button" class="self-cal-trigger" aria-label="開啟自結公告日期月曆" aria-expanded="false"><span class="self-cal-trigger-date"></span><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/></svg></button><div class="self-cal-pop" hidden><div class="self-cal-head"><button type="button" class="self-cal-prev" aria-label="上個月">‹</button><button type="button" class="self-cal-month" aria-label="選擇年月"></button><button type="button" class="self-cal-next" aria-label="下個月">›</button></div><div class="self-cal-grid self-cal-week"></div><div class="self-cal-grid self-cal-days"></div><div class="self-cal-foot"><button type="button" class="self-cal-today">今天</button><button type="button" class="self-cal-reset">清除</button><button type="button" class="self-cal-close">完成</button></div></div>`;
     select.insertAdjacentElement("afterend",widget);
     const trigger=widget.querySelector(".self-cal-trigger"),pop=widget.querySelector(".self-cal-pop");
     let cursor=(select.value||new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'})).slice(0,7);
     const dayKeys=['日','一','二','三','四','五','六'];
     widget.querySelector('.self-cal-week').innerHTML=dayKeys.map(x=>`<span>${x}</span>`).join('');
     function paint(){
       const selected=select.value||'';widget.querySelector('.self-cal-trigger-date').textContent=(selected||'全部日期');trigger.setAttribute('aria-label','公告日期，'+(selected||'全部日期'));
       const [y,m]=cursor.split('-').map(Number);widget.querySelector('.self-cal-month').textContent=`${y} 年 ${m} 月`;
       const first=new Date(y,m-1,1).getDay(),days=new Date(y,m,0).getDate();
       const available=new Set([...select.options].filter(o=>o.dataset.hasReport).map(o=>o.value));
       const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'});
       let html='';for(let i=0;i<first;i++)html+='<span class="self-cal-blank"></span>';
       for(let d=1;d<=days;d++){
         const iso=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
         const classes=['self-cal-day',iso===selected?'is-selected':'',iso===today?'is-today':''].filter(Boolean).join(' ');
         html+=`<button type="button" class="${classes}" data-date="${iso}" aria-label="${iso}" aria-pressed="${iso===selected}">${d}${available.has(iso)?'<i aria-label="有公告"></i>':''}</button>`;
       }
       widget.querySelector('.self-cal-days').innerHTML=html;
     }
     function close(){pop.hidden=true;trigger.setAttribute('aria-expanded','false');}
     function choose(value){
       let opt=[...select.options].find(o=>o.value===value);
       if(!opt){opt=document.createElement('option');opt.value=value;opt.textContent=value;select.add(opt);}
       select.value=value;window.__twSelfChosenDate=value;select.dispatchEvent(new CustomEvent('tw-self-date',{bubbles:true,detail:{date:value}}));paint();close();
     }
     trigger.onclick=()=>{pop.hidden=!pop.hidden;trigger.setAttribute('aria-expanded',String(!pop.hidden));if(!pop.hidden){cursor=(select.value||cursor).slice(0,7);paint();}};
     widget.querySelector('.self-cal-prev').onclick=()=>{const [y,m]=cursor.split('-').map(Number),dt=new Date(y,m-2,1);cursor=`${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}`;paint();};
     widget.querySelector('.self-cal-next').onclick=()=>{const [y,m]=cursor.split('-').map(Number),dt=new Date(y,m,1);cursor=`${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}`;paint();};
     widget.querySelector('.self-cal-month').onclick=()=>{
       const raw=widget.querySelector('.self-cal-month-pick');
       if(raw){raw.hidden=!raw.hidden;return;}
       const picker=document.createElement('div');picker.className='self-cal-month-pick';
       const [yy,mm]=cursor.split('-').map(Number);
       picker.innerHTML=`<select aria-label="年份">${Array.from({length:12},(_,i)=>yy-6+i).map(y=>`<option value="${y}" ${y===yy?'selected':''}>${y} 年</option>`).join('')}</select><select aria-label="月份">${Array.from({length:12},(_,i)=>i+1).map(m=>`<option value="${m}" ${m===mm?'selected':''}>${m} 月</option>`).join('')}</select>`;
       widget.querySelector('.self-cal-head').insertAdjacentElement('afterend',picker);
       picker.onchange=()=>{cursor=`${picker.children[0].value}-${String(picker.children[1].value).padStart(2,'0')}`;paint();};
     };
     widget.querySelector('.self-cal-days').onclick=e=>{const day=e.target.closest('[data-date]');if(day)choose(day.dataset.date);};
     widget.querySelector('.self-cal-today').onclick=()=>choose(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'}));
     widget.querySelector('.self-cal-reset').onclick=()=>choose('');
     widget.querySelector('.self-cal-close').onclick=close;
     // The widget persists between renders. Dismiss with keyboard or outside tap.
     document.addEventListener('pointerdown',e=>{if(!pop.hidden && !widget.contains(e.target))close();});
     document.addEventListener('keydown',e=>{if(!pop.hidden && e.key==='Escape'){close();trigger.focus();}});
     widget.sync=paint;paint();
   }
   if(window.__twSelfChosenDate!==undefined && select.value!==window.__twSelfChosenDate){if(window.__twSelfChosenDate){const v=window.__twSelfChosenDate;if(![...select.options].some(o=>o.value===v)){const opt=document.createElement('option');opt.value=v;opt.textContent=v;select.add(opt);}select.value=v;}else{select.value='';}}
   select.style.display='none';
   const widget=wrap.querySelector('#selfReportCalendarWidget');
   if(widget?.sync){
     const signature=select.value+'|'+[...select.options].filter(o=>o.dataset.hasReport).map(o=>o.value).join(',');
     if(widget.dataset.syncSignature!==signature){widget.dataset.syncSignature=signature;widget.sync();}
   }
 }
 function init(){
   const input=$("#selfReportSearchInput"),clear=$("#selfReportSearchClear"),page=$("#selfReports");
   if(!page)return;
   if(input){let t;input.addEventListener("input",()=>{clearTimeout(t);t=setTimeout(searchQuarter,260);});}
   if(clear)clear.addEventListener("click",()=>{searchSerial++;setTimeout(()=>{const page=$("#selfReports");if(page)page.dispatchEvent(new CustomEvent('tw-self-date',{bubbles:true,detail:{date:window.__twSelfChosenDate??$("#selfReportDateSelect")?.value??''}}));},220);});
   // 日期選擇由自訂月曆單獨管理，避免舊版下拉選單重置日期。
   page.addEventListener('tw-self-date',e=>{
     const selected=e.detail.date;
     const box=$("#selfReportCards"),meta=$("#selfReportSearchMeta");
     if(!box)return;
     if(input?.value.trim()){searchQuarter();return;}
     history().then(rows=>{
       if(input?.value.trim() || window.__twSelfChosenDate!==selected)return;
       const dated=rows.filter(x=>!selected||String(x.publish_date||'').slice(0,10)===selected);
       const unique=new Map();for(const x of dated){const key=`${x.ticker}-${x.monthly_period||x.publish_time}`;if(!unique.has(key))unique.set(key,x);}
       box.dataset.quarterWritten='1';
       box.innerHTML=unique.size?[...unique.values()].map(card).join(''):`<div class="card empty self-empty">${selected?selected+' 沒有自結公告':'目前沒有自結公告'}</div>`;
       if(meta)meta.textContent=`${selected||'不限日期'}｜共 ${unique.size} 筆自結`;
     }).catch(console.warn);
   });
   const observer=new MutationObserver(()=>{calendar();});
   observer.observe(page,{childList:true,subtree:true});
   const box=$("#selfReportCards");
   if(box) new MutationObserver(()=>{
     if(box.dataset.quarterWritten==="1") { delete box.dataset.quarterWritten; return; }
     if(input?.value.trim()) setTimeout(searchQuarter,180);
   }).observe(box,{childList:true});
   calendar();
 }
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();

/* 財報日期：替換 Safari 原生日期面板，不影響原本篩選事件。 */
(() => {
  'use strict';
  function initFinanceCalendar() {
    const input=document.getElementById('earningsDatePicker');
    if(!input||document.getElementById('earningsFinanceCalendar'))return;
    input.style.display='none';
    const wrap=document.createElement('div');wrap.id='earningsFinanceCalendar';wrap.className='self-cal';
    wrap.innerHTML='<button type="button" class="self-cal-trigger"><span>選擇日期</span><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/></svg></button><div class="self-cal-pop" hidden><div class="self-cal-head"><button type="button" class="self-cal-prev" aria-label="上個月">‹</button><button type="button" class="self-cal-month"></button><button type="button" class="self-cal-next" aria-label="下個月">›</button></div><div class="self-cal-month-pick" hidden></div><div class="self-cal-grid self-cal-week">'+['日','一','二','三','四','五','六'].map(x=>`<span>${x}</span>`).join('')+'</div><div class="self-cal-grid self-cal-days"></div><div class="self-cal-foot"><button type="button" class="self-cal-reset">清除</button><button type="button" class="self-cal-close">完成</button></div></div>';
    input.insertAdjacentElement('afterend',wrap);
    const $=s=>wrap.querySelector(s),pop=$('.self-cal-pop'),trigger=$('.self-cal-trigger');
    let cursor=(input.value||new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'})).slice(0,7);
    function paint(){
      const [y,m]=cursor.split('-').map(Number),start=new Date(y,m-1,1).getDay(),total=new Date(y,m,0).getDate();
      $('.self-cal-month').textContent=`${y} 年 ${m} 月`;
      trigger.firstElementChild.textContent=input.value||'選擇日期';
      trigger.setAttribute('aria-label','財報日期，'+(input.value||'選擇日期'));
      trigger.setAttribute('aria-expanded',String(!pop.hidden));
      const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'});
      $('.self-cal-days').innerHTML='<span class="self-cal-blank"></span>'.repeat(start)+Array.from({length:total},(_,i)=>{
        const date=`${cursor}-${String(i+1).padStart(2,'0')}`;
        return `<button type="button" class="self-cal-day ${date===input.value?'is-selected':''} ${date===today?'is-today':''}" data-date="${date}" aria-label="${date}" aria-pressed="${date===input.value}">${i+1}${(window.__twReportAnnouncementDates||[]).includes(date)?'<i aria-label="有財報公告"></i>':''}</button>`;
      }).join('');
    }
    function close(){pop.hidden=true;trigger.setAttribute('aria-expanded','false');}
    trigger.onclick=()=>{pop.hidden=!pop.hidden;trigger.setAttribute('aria-expanded',String(!pop.hidden));paint();};
    $('.self-cal-prev').onclick=()=>{const [y,m]=cursor.split('-').map(Number),d=new Date(y,m-2,1);cursor=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;paint();};
    $('.self-cal-next').onclick=()=>{const [y,m]=cursor.split('-').map(Number),d=new Date(y,m,1);cursor=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;paint();};
    $('.self-cal-month').onclick=()=>{
      const pick=$('.self-cal-month-pick');pick.hidden=!pick.hidden;
      const [y,m]=cursor.split('-').map(Number);
      pick.innerHTML=`<select aria-label="年份">${Array.from({length:12},(_,i)=>y-6+i).map(v=>`<option value="${v}" ${v===y?'selected':''}>${v} 年</option>`).join('')}</select><select aria-label="月份">${Array.from({length:12},(_,i)=>i+1).map(v=>`<option value="${v}" ${v===m?'selected':''}>${v} 月</option>`).join('')}</select>`;
      pick.onchange=()=>{cursor=`${pick.children[0].value}-${String(pick.children[1].value).padStart(2,'0')}`;paint();};
    };
    $('.self-cal-days').onclick=e=>{const btn=e.target.closest('[data-date]');if(!btn)return;input.value=btn.dataset.date;input.dispatchEvent(new Event('change',{bubbles:true}));paint();close();};
    $('.self-cal-reset').onclick=()=>{input.value='';input.dispatchEvent(new Event('change',{bubbles:true}));paint();close();};
    $('.self-cal-close').onclick=close;
    document.addEventListener('pointerdown',e=>{if(!wrap.contains(e.target))close();});
    document.addEventListener('keydown',e=>{if(!pop.hidden && e.key==='Escape'){close();trigger.focus();}});
    document.addEventListener('tw-report-dates-updated',paint);
    input.addEventListener('earnings-calendar-sync',paint);
    new MutationObserver(paint).observe(input,{attributes:true,attributeFilter:['value']});
    paint();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initFinanceCalendar,{once:true});else initFinanceCalendar();
})();

/* V7: 統一自結與財報搜尋／日期控制版型（不更動資料卡片）。 */
(() => {function align(){
 const self=document.querySelector('.self-report-search-card');if(self)self.classList.add('tw-filter-card');
 const search=document.getElementById('earningsCompanySearchWrap'),date=document.querySelector('#earningsFilters .earnings-date-picker');
 if(search)search.classList.add('tw-filter-card');
 const input=document.getElementById('selfReportSearchInput');if(input){const clear=document.getElementById('selfReportSearchClear');if(clear)clear.classList.add('tw-search-clear');}
 const quick=document.querySelector('#earningsFilters .earnings-quick');if(quick&&document.querySelector('[data-earnings-mode="reports"].active'))quick.hidden=true;
}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',align);else align();})();






