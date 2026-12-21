/* =========================================================
   市場熱力圖：族群下拉 + 細分類 + 個股資訊
   個股視窗：5 / 10 / 20 日共用期間

   籌碼：
   - 長條圖依 5 / 10 / 20 日切換
   - 長條圖下方固定顯示近 5 日明細
   - 顯示更多後可看最多 20 日
   - 手機支援上下滑動查看更早資料

   走勢圖微調：
   - 高度 345
   - 日期、百分比座標字體 12
   - 不放大整個彈出視窗
   ========================================================= */

(() => {
  "use strict";

  const PERIODS = [5, 10, 20];
  const DEFAULT_PERIOD = 5;

  let sectorConfig = null;
  let activeSector = "";
  let activeSubgroup = "";

  let stockDetailData = null;
  let activeDetailData = null;
  let stockDetailPromise = null;
  // Independent data/cache for the trend tab; the original detail data stays intact.
  let stockTrendData = null;
  let stockTrendPromise = null;
  let stockTrendLoadedAt = 0;
  let stockTrendError = "";
  let stockTrendStatus = null;

  let activeTicker = "";
  let detailOrigin = "heatmap";
  let marketFlow = false;
  let activePeriod = DEFAULT_PERIOD;
  let activeDetailTab = "trend";

  let detailList = [];
  let detailRequest = 0;
  let flowExpanded = false;
  let flowTouchStartY = null;

  const $ = (selector, root = document) =>
    root.querySelector(selector);

  const $$ = (selector, root = document) =>
    Array.from(root.querySelectorAll(selector));

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function num(value) {
    if (
      value === null ||
      value === undefined ||
      value === ""
    ) {
      return null;
    }

    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function fmtPct(value) {
    const n = num(value);

    if (n === null) return "—";

    return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
  }

  function fmtLots(value) {
    if (value === null || value === undefined) {
      return "待補";
    }

    const n = num(value);

    if (n === null) return "—";

    const rounded = Math.round(n);

    return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString(
      "zh-TW",
      {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0
      }
    )}`;
  }

  function valueClass(value) {
    const n = num(value);

    if (n === null) return "";
    if (n > 0) return "is-up";
    if (n < 0) return "is-down";

    return "";
  }

  function latestValue(arr) {
    return Array.isArray(arr) && arr.length ? num(arr[arr.length - 1]) : null;
  }

  async function fetchJson(url) {
    const sep = url.includes("?") ? "&" : "?";

    const res = await fetch(
      `${url}${sep}v=${Date.now()}`,
      {
        cache: "no-store"
      }
    );

    if (!res.ok) {
      throw new Error(`${url} ${res.status}`);
    }

    return res.json();
  }

  async function loadSectorConfig() {
    if (sectorConfig) return sectorConfig;

    try {
      sectorConfig = await fetchJson(
        "./data/sectors.json"
      );
    } catch (error) {
      console.error(
        "[heatmap sector]",
        error
      );

      sectorConfig = {
        sectors: []
      };
    }

    return sectorConfig;
  }

  // Read the published flows window only when opening a stock from 籌碼日報.
  // The heatmap may already have a newer price date before the 18:00 close job.
  async function loadFlowStock(ticker, allMarket) {
    const path = allMarket
      ? `./data/market_flow_history_${ticker.slice(-1)}.json`
      : "./data/flow_history.json";
    const displayedDate = () => document.querySelector(
      allMarket ? "#advancedFlows" : "#flows.advanced-mode #advancedFlows, #flows:not(.advanced-mode) #flowDate"
    )?.dataset.date;
    let data = await window.J(path);
    if (displayedDate() && data.as_of_date !== displayedDate()) {
      data = await window.J(path, {force:true});
      if (data.as_of_date > displayedDate()) await window.flows(true);
      if (data.as_of_date !== displayedDate()) throw new Error("無法取得同一交易日的籌碼明細");
    }
    const stock = data.stocks?.[ticker];
    if (!stock) return {stocks:{}};
    if (allMarket && (data.dates?.length !== 20 || data.dates[19] !== data.as_of_date ||
        stock.history?.length !== 20)) throw new Error("全台股籌碼交易日不完整");
    const institutional = data.dates.map((day, i) => {
      const row = stock.history[i];
      return {date:day, date_label:day.slice(5).replace("-", "/"), available:!!row,
        foreign_lots:row?.[0] ?? null, trust_lots:row?.[1] ?? null,
        dealer_lots:row?.[2] ?? null, total_lots:row?.[3] ?? null};
    });
    return {as_of_date:data.as_of_date, stocks:{[ticker]:{...stock, institutional}}};
  }

  async function loadStockDetail() {
    if (stockDetailData) return stockDetailData;
    if (stockDetailPromise) return stockDetailPromise;

    stockDetailPromise = (typeof window.J === "function"
      ? window.J("./data/stock_detail.json")
      : fetchJson("./data/stock_detail.json"))
      .then(data => {
        if (!data || !Object.keys(data).length) throw new Error("個股明細暫時無法載入");
        stockDetailData = data;
        return data;
      })
      .finally(() => {
        stockDetailPromise = null;
      });

    return stockDetailPromise;
  }

  function loadStockTrend(force = false) {
    if (stockTrendPromise) return stockTrendPromise;
    if (!force && stockTrendData && Date.now() - stockTrendLoadedAt < 60000) return Promise.resolve(stockTrendData);
    stockTrendPromise = Promise.all([
      fetchJson("./data/stock_trend.json"),
      fetchJson("./data/stock_trend_status.json").catch(() => null)
    ]).then(([data, status]) => {
      if (data.schema !== 1 || data.price_mode !== "completed_close") throw new Error("走勢資料版本不符");
      stockTrendData = data;
      stockTrendStatus = status;
      stockTrendLoadedAt = Date.now();
      stockTrendError = "";
      return data;
    }).catch(error => {
      stockTrendError = error.message;
      throw error;
    }).finally(() => { stockTrendPromise = null; });
    return stockTrendPromise;
  }

  function refreshStockTrend() {
    return loadStockTrend(true).catch(error => console.error("[stock trend]", error)).finally(() => {
      if (activeDetailTab === "trend" && $("#stockDetailModal")?.classList.contains("open")) renderStockDetail();
    });
  }

  function updateTrendDate() {
    const subtitle = $("#stockDetailSubtitle");
    if (!subtitle || !activeDetailData) return;
    const origin = activeSector || (detailOrigin === "chips" ? "籌碼日報" : "市場熱力圖");
    if (activeDetailTab === "kline") {
      updateKlineDate($("#dailyKHost"), true);
      return;
    }
    if (activeDetailTab !== "trend") {
      subtitle.textContent = `${origin}｜資料截至 ${activeDetailData.as_of_date || "—"}`;
      return;
    }
    const expected = stockTrendStatus?.expected_as_of_date;
    const actual = stockTrendData?.as_of_date;
    subtitle.textContent = `${origin}｜走勢收盤截至 ${actual || "載入中"}${expected && actual && expected > actual ? `｜待補至 ${expected}` : ""}`;
  }

  function updateKlineDate(host, loading = false) {
    // The quote header is populated from the last validated K bar, not the cursor.
    if (!host || !host.isConnected || activeDetailTab !== "kline" || host !== $("#dailyKHost")) return;
    const subtitle = $("#stockDetailSubtitle");
    if (!subtitle) return;
    const date = host.querySelector(".dk-quote-date")?.textContent?.match(/行情日期\s+(\d{4}-\d{2}-\d{2})/)?.[1];
    const origin = activeSector || (detailOrigin === "chips" ? "籌碼日報" : "市場熱力圖");
    subtitle.textContent = `${origin}｜日 K 資料截至 ${date || (loading ? "載入中" : "未提供")}`;
  }

  function sectorList() {
    return Array.isArray(sectorConfig?.sectors)
      ? sectorConfig.sectors
      : [];
  }

  function sectorByName(name) {
    return sectorList().find(
      sec =>
        String(sec?.name || "") ===
        String(name || "")
    ) || null;
  }

  function heatGrid() {
    return $("#heatGrid");
  }

  function directHeatButtons() {
    const grid = heatGrid();

    if (!grid) return [];

    return $$(".heat-stock", grid);
  }

  function tickerFromRow(row) {
    if (!row) return "";

    const candidates = [
      row.dataset?.ticker,
      row.getAttribute("data-ticker"),
      row.querySelector("[data-ticker]")?.getAttribute(
        "data-ticker"
      ),
      row.querySelector(".ticker")?.textContent
    ];

    for (const candidate of candidates) {
      const text = String(candidate || "").trim();

      const match = text.match(/\b\d{4,6}\b/);

      if (match) return match[0];
    }

    const text = String(row.textContent || "");
    const match = text.match(/\b\d{4,6}\b/);

    return match ? match[0] : "";
  }

  function sectorFromRow(row) {
    if (!row) return activeSector || "";

    return (
      row.dataset?.sector ||
      row.getAttribute("data-sector") ||
      activeSector ||
      ""
    );
  }

  function ensureControls() {
    const grid = heatGrid();

    if (!grid) return;

    let wrap = $("#heatSectorControls");

    if (!wrap) {
      wrap = document.createElement("div");

      wrap.id = "heatSectorControls";
      wrap.className = "heat-sector-controls";

      grid.parentNode?.insertBefore(
        wrap,
        grid
      );
    }

    if (!$("#heatSectorSelect")) {
      const select = document.createElement(
        "select"
      );

      select.id = "heatSectorSelect";
      select.className = "heat-sector-select";

      select.setAttribute(
        "aria-label",
        "選擇族群"
      );

      select.innerHTML = `
        <option value="">全部族群</option>

        ${sectorList().map(sec => `
          <option value="${escapeHtml(sec.name || "")}">
            ${escapeHtml(sec.name || "")}
          </option>
        `).join("")}
      `;

      select.addEventListener(
        "change",
        () => {
          activeSector = select.value || "";
          activeSubgroup = "";

          renderSubgroupSelect();
          applySectorFilter();
        }
      );

      wrap.appendChild(select);
    }

    if (!$("#heatSubgroupHost")) {
      const host = document.createElement(
        "div"
      );

      host.id = "heatSubgroupHost";
      host.className = "heat-subgroup-host";

      wrap.appendChild(host);
    }

    renderSubgroupSelect();
  }

  function renderSubgroupSelect() {
    const host = $("#heatSubgroupHost");

    if (!host) return;

    host.innerHTML = "";

    if (!activeSector) return;

    const sec = sectorByName(activeSector);

    const subgroups = Array.isArray(sec?.subgroups)
      ? sec.subgroups
      : [];

    if (!subgroups.length) return;

    const select = document.createElement(
      "select"
    );

    select.id = "heatSubgroupSelect";

    select.className =
      "heat-sector-select heat-subgroup-select";

    select.setAttribute(
      "aria-label",
      "選擇細分類"
    );

    select.innerHTML = `
      <option value="">全部細分類</option>

      ${subgroups.map(group => `
        <option value="${escapeHtml(group.name || "")}">
          ${escapeHtml(group.name || "")}
        </option>
      `).join("")}
    `;

    select.value = activeSubgroup;

    select.addEventListener(
      "change",
      () => {
        activeSubgroup = select.value || "";
        applySectorFilter();
      }
    );

    host.appendChild(select);
  }

  function applySectorFilter() {
    /*
     * 保留原本熱力圖的族群展開與收合
     * 不對整個 #heatGrid 的個股設定 hidden
     */
    decorateHeatStocks();
  }

  function decorateHeatStocks() {
    directHeatButtons().forEach(row => {
      if (
        row.dataset.stockDetailReady === "1"
      ) {
        return;
      }

      row.dataset.stockDetailReady = "1";

      if (!row.hasAttribute("tabindex")) {
        row.tabIndex = 0;
      }

      row.setAttribute("role", "button");
    });
  }

  function updateStaticLabels() {
    decorateHeatStocks();
  }

  function observeHeatmap() {
    const grid = heatGrid();

    if (
      !grid ||
      grid.dataset.sectorObserverReady === "1"
    ) {
      return;
    }

    grid.dataset.sectorObserverReady = "1";

    const observer = new MutationObserver(
      () => {
        decorateHeatStocks();
        applySectorFilter();
      }
    );

    observer.observe(grid, {
      childList: true,
      subtree: false
    });
  }

  function injectStockDetailStyles() {
    let style = $("#stockDetailStyles");

    if (!style) {
      style = document.createElement("style");
      style.id = "stockDetailStyles";

      document.head.appendChild(style);
    }

    style.textContent = `
      .heat-sector-controls{
        display:flex;
        align-items:center;
        gap:8px;
        flex-wrap:wrap;
        margin:0 0 12px
      }

      .heat-sector-select{
        appearance:none;
        min-width:160px;
        max-width:100%;
        min-height:40px;
        padding:0 36px 0 12px;
        border:1px solid var(--line,#d9dee8);
        border-radius:12px;
        background:var(--card,#fff);
        color:var(--ink,#111827);
        font-size:13px;
        font-weight:800
      }

      .stock-detail-modal{
        position:fixed;
        inset:0;
        z-index:99999;
        display:none;
        align-items:flex-end;
        justify-content:center;
        background:rgba(15,23,42,.52);
        backdrop-filter:blur(3px)
      }

      .stock-detail-modal.open{
        display:flex
      }

      .stock-detail-sheet{
        width:min(760px,100%);
        max-height:92vh;
        overflow:auto;
        overscroll-behavior:contain;
        -webkit-overflow-scrolling:touch;
        border-radius:24px 24px 0 0;
        background:var(--bg,#f8fafc);
        color:var(--ink,#111827);
        box-shadow:0 -20px 60px rgba(15,23,42,.25)
      }

      .stock-detail-head{
        position:sticky;
        top:0;
        z-index:20;
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:12px;
        padding:14px 16px 10px;
        border-bottom:1px solid var(--line,#e5e7eb);
        background:var(--bg,#f8fafc);
        color:var(--ink,#111827);
        backdrop-filter:blur(14px)
      }

      .stock-detail-title{
        min-width:0
      }
      .stock-detail-head .stock-detail-step{
        flex:0 0 32px;width:32px;height:44px;padding:0;
        border:0;background:transparent;color:var(--ink,#111827);
        display:grid;place-items:center;cursor:pointer;
      }
      .stock-detail-head .stock-detail-step[hidden]{display:none}
      .stock-detail-head .stock-detail-step:disabled{opacity:.25;cursor:default}
      .stock-detail-head .stock-detail-step svg{width:20px;height:20px}
      .stock-detail-head:has(.stock-detail-step:not([hidden])){gap:4px}
      .stock-detail-head:has(.stock-detail-step:not([hidden])) .stock-cross-title-menu{margin-right:2px}
      @media(max-width:420px){
        .stock-detail-head .stock-detail-step{flex-basis:26px;width:26px}
      }

      .stock-detail-title strong{
        display:block;
        overflow:hidden;
        text-overflow:ellipsis;
        white-space:nowrap;
        color:var(--ink,#111827)!important;
        font-size:17px;
        line-height:1.35
      }

      .stock-detail-title small{
        display:block;
        margin-top:2px;
        color:var(--muted,#64748b)!important;
        font-size:11px;
        font-weight:700
      }

      .stock-detail-close{
        flex:0 0 auto;
        width:38px;
        height:38px;
        border:1px solid var(--line,#e5e7eb);
        border-radius:50%;
        background:var(--card,#fff);
        color:var(--ink,#111827);
        font-size:20px;
        cursor:pointer
      }

      .stock-detail-body{
        padding:14px 14px 28px
      }

      .stock-detail-periods{
        display:grid;
        grid-template-columns:repeat(3,1fr);
        gap:6px;
        margin-bottom:10px;
        padding:4px;
        border:1px solid var(--line,#e5e7eb);
        border-radius:14px;
        background:var(--card,#fff)
      }

      .stock-detail-period{
        min-height:38px;
        border:0;
        border-radius:10px;
        background:transparent;
        color:var(--muted,#64748b);
        font-size:12px;
        font-weight:900;
        cursor:pointer
      }

      .stock-detail-period.active{
        background:var(--ink,#111827);
        color:var(--card,#fff)
      }

      .stock-detail-tabs{
        display:grid;
        grid-template-columns:repeat(3,1fr);
        gap:6px;
        margin-bottom:14px
      }

      .stock-detail-tab{
        min-height:42px;
        border:1px solid var(--line,#e5e7eb);
        border-radius:13px;
        background:var(--card,#fff);
        color:var(--muted,#64748b);
        font-size:13px;
        font-weight:900;
        cursor:pointer
      }

      .stock-detail-tab.active{
        border-color:var(--ink,#111827);
        color:var(--ink,#111827)
      }

      .stock-detail-card{
        padding:14px;
        border:1px solid var(--line,#e5e7eb);
        border-radius:18px;
        background:var(--card,#fff)
      }

      .stock-detail-section-title{
        display:flex;
        justify-content:space-between;
        align-items:flex-start;
        gap:12px;
        margin-bottom:12px
      }

      .stock-detail-section-title strong{
        font-size:14px
      }

      .stock-detail-section-title small{
        color:var(--muted,#64748b);
        font-size:10px;
        font-weight:750;
        text-align:right
      }

      .stock-detail-kpis{
        display:grid;
        grid-template-columns:repeat(3,1fr);
        gap:8px;
        margin-bottom:14px
      }

      .stock-detail-kpi{
        min-width:0;
        padding:11px 10px;
        border:1px solid var(--line,#e5e7eb);
        border-radius:14px;
        background:var(--soft,#f8fafc)
      }

      .stock-detail-kpi span{
        display:block;
        margin-bottom:5px;
        color:var(--muted,#64748b);
        font-size:9px;
        font-weight:800
      }

      .stock-detail-kpi strong{
        display:block;
        overflow:hidden;
        text-overflow:ellipsis;
        white-space:nowrap;
        font-size:17px;
        font-variant-numeric:tabular-nums
      }

      .stock-detail-chart{
        width:100%;
        overflow:hidden
      }

      .stock-detail-chart svg{
        display:block;
        width:100%;
        height:auto
      }

      .stock-detail-note{
        margin:0 0 8px;
        color:var(--muted,#64748b);
        font-size:10px;
        font-weight:700;
        line-height:1.5
      }

      .stock-detail-legend{
        display:flex;
        align-items:center;
        justify-content:center;
        flex-wrap:wrap;
        gap:15px;
        margin-top:9px;
        color:var(--muted,#64748b);
        font-size:11px;
        font-weight:750
      }

      .stock-detail-legend span{
        display:flex;
        align-items:center;
        gap:5px
      }

      .stock-detail-dot{
        display:inline-block;
        width:8px;
        height:8px;
        border-radius:50%
      }

      .stock-detail-dot.stock{
        background:#2563eb
      }

      .stock-detail-dot.sector{
        background:#f59e0b
      }

      .stock-detail-dot.index{
        background:#64748b
      }

      .stock-flow-summary{
        display:flex;
        justify-content:space-between;
        align-items:center;
        gap:12px;
        margin:2px 2px 14px;
        padding:13px 14px;
        border:1px solid var(--line,#e5e7eb);
        border-radius:15px;
        background:linear-gradient(
          180deg,
          var(--card,#fff),
          var(--soft,#f8fafc)
        )
      }

      .stock-flow-summary span{
        color:var(--muted,#64748b);
        font-size:11px;
        font-weight:750
      }

      .stock-flow-summary strong{
        font-size:22px;
        font-variant-numeric:tabular-nums
      }

      .stock-flow-stage{
        position:relative
      }

      .stock-flow-chart-wrap{
        transition:opacity .18s ease,transform .18s ease
      }

      .stock-flow-table-caption{
        margin:12px 2px 7px;
        color:var(--muted,#64748b);
        font-size:10px;
        font-weight:850
      }

      .stock-flow-table-wrap{
        display:block;
        margin-top:2px;
        overflow:hidden;
        border:1px solid var(--line,#e5e7eb);
        border-radius:16px;
        background:var(--card,#fff)
      }

      .stock-flow-table-scroll{
        overflow:hidden;
        overscroll-behavior:contain;
        -webkit-overflow-scrolling:touch
      }

      .stock-flow-stage.expanded .stock-flow-table-scroll{
        max-height:min(330px,42vh);
        overflow-y:auto;
        touch-action:pan-y
      }

      .stock-flow-table{
        width:100%;
        min-width:0;
        table-layout:fixed;
        border-collapse:separate;
        border-spacing:0
      }

      .stock-flow-table th,
      .stock-flow-table td{
        padding:12px 4px;
        border-bottom:1px solid var(--line,#e5e7eb);
        text-align:center;
        white-space:nowrap;
        font-size:11px;
        font-variant-numeric:tabular-nums
      }

      .stock-flow-table th{
        position:sticky;
        top:0;
        z-index:2;
        background:var(--soft,#f8fafc);
        color:var(--muted,#64748b);
        font-size:10px;
        font-weight:900;
        letter-spacing:.02em
      }

      .stock-flow-table th:nth-child(1),
      .stock-flow-table td:nth-child(1){
        width:16%;
        text-align:left;
        padding-left:12px
      }

      .stock-flow-table th:nth-child(2),
      .stock-flow-table td:nth-child(2){
        width:21%
      }

      .stock-flow-table th:nth-child(3),
      .stock-flow-table td:nth-child(3){
        width:18%
      }

      .stock-flow-table th:nth-child(4),
      .stock-flow-table td:nth-child(4){
        width:21%
      }

      .stock-flow-table th:nth-child(5),
      .stock-flow-table td:nth-child(5){
        width:24%;
        padding-right:8px;
        font-weight:900
      }

      .stock-flow-table tbody tr:last-child td{
        border-bottom:0
      }

      .stock-flow-table tbody tr:nth-child(even){
        background:color-mix(
          in srgb,
          var(--soft,#f8fafc) 55%,
          transparent
        )
      }

      .stock-flow-pull{
        display:flex;
        align-items:center;
        justify-content:center;
        width:100%;
        min-height:46px;
        margin:8px 0 0;
        border:0;
        background:transparent;
        color:var(--ink,#111827);
        cursor:pointer;
        touch-action:pan-y
      }

      .stock-flow-pull-icon{
        display:block;
        width:16px;
        height:16px;
        border-left:4px solid currentColor;
        border-top:4px solid currentColor;
        transform:rotate(45deg);
        border-radius:2px
      }

      .stock-flow-stage.expanded .stock-flow-pull-icon{
        transform:rotate(225deg)
      }

      .stock-flow-pull-label{
        margin-left:12px;
        color:var(--muted,#64748b);
        font-size:10px;
        font-weight:800
      }

      .stock-detail-loading,
      .stock-detail-empty{
        padding:30px 12px;
        color:var(--muted,#64748b);
        text-align:center;
        font-size:12px;
        font-weight:750
      }

      .is-up{
        color:#dc2626!important
      }

      .is-down{
        color:#168357!important
      }

      @media(min-width:700px){
        .stock-detail-modal{
          align-items:center;
          padding:24px
        }

        .stock-detail-sheet{
          border-radius:24px;
          max-height:88vh
        }
      }

      @media(max-width:520px){
        .stock-detail-body{
          padding:12px 10px calc(24px + env(safe-area-inset-bottom))
        }

        .stock-detail-card{
          padding:12px 9px
        }

        .stock-detail-kpis{
          gap:5px
        }

        .stock-detail-kpi{
          padding:10px 7px
        }

        .stock-detail-kpi strong{
          font-size:15px
        }

        .stock-detail-section-title{
          gap:7px
        }

        .stock-flow-table th,
        .stock-flow-table td{
          padding:11px 2px;
          font-size:10px
        }

        .stock-flow-table th:nth-child(1),
        .stock-flow-table td:nth-child(1){
          padding-left:7px
        }

        .stock-flow-table th:nth-child(5),
        .stock-flow-table td:nth-child(5){
          padding-right:5px
        }

        .stock-flow-stage.expanded .stock-flow-table-scroll{
          max-height:38vh
        }
      }
    `;
  }

  function listFromRow(row, origin) {
    const parent = origin === "chips"
      ? row.closest("#buyRows,#sellRows")
      : row.closest(".heat-stock-list");
    if (!parent) return [];
    const seen = new Set();
    return $$(origin === "chips" ? "[data-chip-ticker]" : ".heat-stock", parent)
      .map(item => ({
        ticker: origin === "chips" ? String(item.dataset.chipTicker || "") : tickerFromRow(item),
        sector: origin === "chips" ? "" : sectorFromRow(item)
      }))
      .filter(item => item.ticker && !seen.has(item.ticker) && seen.add(item.ticker));
  }

  function updateDetailSteps() {
    const index = detailList.findIndex(item => item.ticker === activeTicker);
    for (const button of $$(".stock-detail-step")) {
      const next = index + Number(button.dataset.stockStep);
      button.hidden = detailList.length < 2 || index < 0;
      button.disabled = button.hidden || next < 0 || next >= detailList.length;
    }
  }

  function prefetchDetailNeighbors() {
    const index = detailList.findIndex(item => item.ticker === activeTicker);
    if (index < 0) return;
    for (const neighbor of [detailList[index - 1], detailList[index + 1]]) {
      if (neighbor) window.DailyK?.prefetch?.(neighbor.ticker);
    }
  }

  function stepStock(delta) {
    const index = detailList.findIndex(item => item.ticker === activeTicker);
    const next = index < 0 ? null : detailList[index + delta];
    if (!next) return;
    openStockDetail(next.ticker, next.sector, detailOrigin, detailList, {
      period: activePeriod, tab: activeDetailTab, flow: flowExpanded, marketFlow,
      kline: window.DailyK?.captureSettings?.()
    });
  }

  function ensureStockDetailModal() {
    let modal = $("#stockDetailModal");

    if (modal) return modal;

    modal = document.createElement("div");

    modal.id = "stockDetailModal";
    modal.className = "stock-detail-modal";

    modal.setAttribute(
      "aria-hidden",
      "true"
    );

    modal.innerHTML = `
      <section
        class="stock-detail-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="個股詳細資訊"
      >
        <header class="stock-detail-head">
          <button class="stock-detail-step" type="button" data-stock-step="-1" aria-label="上一檔" title="上一檔" hidden disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
          <div class="stock-detail-title">
            <strong id="stockDetailTitle">
              個股資訊
            </strong>

            <small id="stockDetailSubtitle"></small>
          </div>
          <button class="stock-detail-step" type="button" data-stock-step="1" aria-label="下一檔" title="下一檔" hidden disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>

          <button
            class="stock-detail-close"
            id="stockDetailClose"
            type="button"
            aria-label="關閉"
          >
            ×
          </button>
        </header>

        <div
          class="stock-detail-body"
          id="stockDetailBody"
        ></div>
      </section>
    `;

    document.body.appendChild(modal);
    $$(".stock-detail-step", modal).forEach(button => {
      button.addEventListener("click", () => stepStock(Number(button.dataset.stockStep)));
    });

    const close = () => {
      window.DailyK?.destroy();

      modal.classList.remove("open");

      modal.setAttribute(
        "aria-hidden",
        "true"
      );

      document.documentElement.style.overflow = "";

      ++detailRequest;
      detailList = [];
      activeTicker = "";
      updateDetailSteps();
      activePeriod = DEFAULT_PERIOD;
      activeDetailTab = "trend";
      flowExpanded = false;
    };

    $("#stockDetailClose", modal)?.addEventListener(
      "click",
      close
    );

    modal.addEventListener(
      "click",
      e => {
        if (e.target === modal) {
          close();
        }
      }
    );

    document.addEventListener(
      "keydown",
      e => {
        if (
          e.key === "Escape" &&
          modal.classList.contains("open")
        ) {
          close();
        }
      }
    );

    return modal;
  }

  async function openStockDetail(
    ticker,
    sectorName = "",
    origin = "heatmap",
    list = [],
    preserve = null
  ) {
    ticker = String(ticker || "").trim();

    if (!ticker) return;

    const request = ++detailRequest;
    window.DailyK?.destroy();
    detailList = list.slice();
    activeTicker = ticker;
    detailOrigin = origin;
    marketFlow = origin === "chips" && (preserve?.marketFlow ??
      Boolean($('#flows.advanced-mode #advancedFlows[data-universe="all"]')));
    activeSector = sectorName || "";

    activePeriod =
      detailOrigin === "chips"
        ? 20
        : DEFAULT_PERIOD;

    activeDetailTab = marketFlow ? "flow" : "kline";
    flowExpanded = detailOrigin === "chips";
    if (preserve) {
      activePeriod = preserve.period;
      activeDetailTab = preserve.tab;
      flowExpanded = preserve.flow;
    }

    const modal = ensureStockDetailModal();
    updateDetailSteps();

    modal.classList.add("open");

    modal.setAttribute(
      "aria-hidden",
      "false"
    );

    document.documentElement.style.overflow = "hidden";

    const body = $("#stockDetailBody");
    const title = $("#stockDetailTitle");
    const subtitle = $("#stockDetailSubtitle");

    if (title) title.textContent = ticker;

    if (subtitle) {
      subtitle.textContent = activeSector || "";
    }

    if (body) {
      body.innerHTML = `
        <div class="stock-detail-loading">
          載入個股資料中…
        </div>
      `;
    }

    try {
      const data = origin === "chips" ? await loadFlowStock(ticker, marketFlow) : await loadStockDetail();

      if (request !== detailRequest || activeTicker !== ticker) return;

      activeDetailData = data;
      const stock = data?.stocks?.[ticker];

      if (!stock) {
        if (body) {
          body.innerHTML = `
            <div class="stock-detail-empty">
              目前沒有 ${escapeHtml(ticker)} 的個股詳細資料
            </div>
          `;
        }

        return;
      }

      if (
        !activeSector ||
        !data?.sectors?.[activeSector]
      ) {
        const candidates = Array.isArray(stock.sectors)
          ? stock.sectors
          : [];

        const fallbackSector =
          stock.primary_sector &&
          data?.sectors?.[stock.primary_sector]
            ? stock.primary_sector
            : candidates.find(
                name => data?.sectors?.[name]
              );

        if (fallbackSector) {
          activeSector = fallbackSector;
        }
      }

      if (title) {
        title.textContent =
          `${stock.name || ticker} ${ticker}`;
      }

      if (subtitle) {
        subtitle.textContent = `${
          activeSector ||
          (
            detailOrigin === "chips"
              ? "籌碼日報"
              : "市場熱力圖"
          )
        }｜資料截至 ${
          data.as_of_date || "—"
        }`;
      }

      renderStockDetail(preserve?.kline);
      // A neighboring market-wide result may not have a daily K file.
      if (!marketFlow) prefetchDetailNeighbors();
    } catch (error) {
      if (request !== detailRequest || activeTicker !== ticker) return;
      console.error(
        "[stock detail]",
        error
      );

      if (body) {
        body.innerHTML = `
          <div class="stock-detail-empty">
            個股資料載入失敗
          </div>
        `;
      }
    }
  }

  window.StockNavChart={
    capture:()=>{const modal=$("#stockDetailModal");return modal?.classList.contains('open')?{ticker:activeTicker,sector:activeSector,origin:detailOrigin,marketFlow,list:detailList.slice(),period:activePeriod,tab:activeDetailTab,flow:flowExpanded,scroll:$("#stockDetailBody")?.scrollTop||0}:null;},
    hide:()=>{const modal=$("#stockDetailModal");if(modal){modal.classList.remove('open');modal.setAttribute('aria-hidden','true');}document.documentElement.style.overflow='';},
    restore: async saved => {
      if (!saved) return;
      if (activeTicker !== saved.ticker || detailOrigin !== saved.origin ||
          marketFlow !== saved.marketFlow || activePeriod !== saved.period || activeDetailTab !== saved.tab ||
          (marketFlow && activeDetailData?.as_of_date !== $("#advancedFlows")?.dataset.date)) {
        await openStockDetail(saved.ticker, saved.sector, saved.origin, saved.list || [], saved);
        if (activeTicker !== saved.ticker) return;
      }
      detailList = saved.list || [];
      updateDetailSteps();
      const modal = ensureStockDetailModal();
      modal.classList.add("open");
      modal.setAttribute("aria-hidden", "false");
      document.documentElement.style.overflow = "hidden";
      const body = $("#stockDetailBody");
      if (body) body.scrollTop = saved.scroll;
    },
    openChips:(code,list)=>openStockDetail(code, "", "chips", list),
    open:(code,sector='',list=[])=>openStockDetail(code,sector,'heatmap',list)
  };
  function renderStockDetail(klineSettings = null) {
    const body = $("#stockDetailBody");

    if (
      !body ||
      !activeDetailData ||
      !activeTicker
    ) {
      return;
    }

    const stock =
      activeDetailData?.stocks?.[activeTicker];

    if (!stock) return;

    const hasKline = !marketFlow || stock.has_kline === true;
    if (!hasKline) activeDetailTab = "flow";
    window.DailyK?.destroy();

    body.innerHTML = `
      <div data-stock-nav-code="${escapeHtml(activeTicker)}" data-stock-nav-name="${escapeHtml(stock.name||'')}"></div>
      <div class="stock-detail-periods">
        ${PERIODS.map(period => `
          <button
            class="stock-detail-period ${
              activePeriod === period
                ? "active"
                : ""
            }"
            type="button"
            data-period="${period}"
          >
            ${period}日
          </button>
        `).join("")}
      </div>

      <div class="stock-detail-tabs">
        <button
          type="button"
          class="stock-detail-tab ${
            activeDetailTab === "kline"
              ? "active"
              : ""
          }"
          data-detail-tab="kline"
        >
          日 K
        </button>

        <button
          class="stock-detail-tab ${
            activeDetailTab === "trend"
              ? "active"
              : ""
          }"
          type="button"
          data-detail-tab="trend"
        >
          走勢
        </button>

        <button
          class="stock-detail-tab ${
            activeDetailTab === "flow"
              ? "active"
              : ""
          }"
          type="button"
          data-detail-tab="flow"
        >
          籌碼
        </button>
      </div>

      <div class="stock-detail-card">
        ${
          activeDetailTab === "kline"
            ? '<div id="dailyKHost"></div>'
            : activeDetailTab === "trend"
              ? renderTrendPanel(stock)
              : renderFlowPanel(stock)
        }
      </div>
    `;

    updateTrendDate();

    $$(".stock-detail-period", body).forEach(
      button => {
        button.addEventListener(
          "click",
          () => {
            const period = Number(
              button.dataset.period
            );

            if (!PERIODS.includes(period)) {
              return;
            }

            activePeriod = period;

            flowExpanded =
              detailOrigin === "chips";

            renderStockDetail();
          }
        );
      }
    );

    $$(".stock-detail-tab", body).forEach(
      button => {
        button.addEventListener(
          "click",
          () => {
            activeDetailTab = [
              "flow",
              "kline"
            ].includes(button.dataset.detailTab)
              ? button.dataset.detailTab
              : "trend";

            flowExpanded =
              detailOrigin === "chips";

            renderStockDetail();
          }
        );
      }
    );

    if (detailOrigin === "chips") {
      const periods = body.querySelector(
        ".stock-detail-periods"
      );

      if (periods) {
        periods.hidden = true;
        periods.style.display = "none";
      }

      body.querySelector(
        '[data-detail-tab="trend"]'
      )?.remove();
      if (!hasKline) body.querySelector('[data-detail-tab="kline"]')?.remove();

      const flowTab = body.querySelector(
        '[data-detail-tab="flow"]'
      );

      if (flowTab) {
        flowTab.textContent = "20日法人籌碼";
      }

      const tabs = body.querySelector(
        ".stock-detail-tabs"
      );

      if (tabs) {
        tabs.style.gridTemplateColumns = hasKline ? "repeat(2, minmax(0, 1fr))" : "1fr";
      }

      body.querySelector(
        "#stockFlowPull"
      )?.remove();
    } else if (
      activeDetailTab === "flow"
    ) {
      bindFlowPull(body);
    }

    if (activeDetailTab === "kline") {
      const host = body.querySelector(
        "#dailyKHost"
      );

      if (window.DailyK) {
        Promise.resolve(window.DailyK.mount(
          host,
          activeTicker,
          klineSettings
        )).then(() => {if(host?.isConnected) updateKlineDate(host);})
          .catch(() => {if(host?.isConnected) updateKlineDate(host);});
      } else if (host) {
        host.textContent =
          "日 K 元件未載入，請重新整理";
      }
    }
  }

  function periodValues(object, period) {
    const byPeriod = object?.returns_by_period;

    if (
      byPeriod &&
      Array.isArray(byPeriod[String(period)])
    ) {
      return byPeriod[String(period)];
    }

    if (
      period === 5 &&
      Array.isArray(object?.returns)
    ) {
      return object.returns;
    }

    return [];
  }

  function periodLabels(period) {
    const byPeriod =
      stockTrendData?.date_labels_by_period;

    if (
      byPeriod &&
      Array.isArray(byPeriod[String(period)])
    ) {
      return byPeriod[String(period)];
    }

    if (
      period === 5 &&
      Array.isArray(
        stockTrendData?.date_labels
      )
    ) {
      return stockTrendData.date_labels;
    }

    return [];
  }

  function renderTrendPanel(previousStock) {
    if ((!stockTrendData || Date.now() - stockTrendLoadedAt >= 60000) && !stockTrendPromise && !stockTrendError) refreshStockTrend();
    if (!stockTrendData) return `<div class="stock-detail-empty">${stockTrendError ? '走勢資料載入失敗，請確認已上傳 stock_trend.json。<button type="button" data-retry-trend>重試</button>' : '載入最新收盤走勢…'}</div>`;
    const stock = stockTrendData.stocks?.[activeTicker];
    if (!stock) return '<div class="stock-detail-empty">此股票尚無可用的走勢資料。</div>';
    if (
      stock &&
      (
        !activeSector ||
        !stockTrendData?.sectors?.[activeSector]
      )
    ) {
      const candidates =
        Array.isArray(stock.sectors)
          ? stock.sectors
          : [];

      const fallbackSector =
        stock.primary_sector &&
        stockTrendData?.sectors?.[
          stock.primary_sector
        ]
          ? stock.primary_sector
          : candidates.find(
              name =>
                stockTrendData?.sectors?.[name]
            );

      if (fallbackSector) {
        activeSector = fallbackSector;
      }
    }

    const sector =
      stockTrendData?.sectors?.[activeSector] ||
      {};

    const bench =
      stockTrendData?.benchmark ||
      {};

    const stockValues = periodValues(
      stock,
      activePeriod
    );

    const sectorValues = periodValues(
      sector,
      activePeriod
    );

    const benchValues = periodValues(
      bench,
      activePeriod
    );

    const labels = periodLabels(
      activePeriod
    );

    const stockLast = latestValue(
      stockValues
    );

    const sectorLast = latestValue(
      sectorValues
    );

    const benchLast = latestValue(
      benchValues
    );

    const vsSector =
      stockLast !== null &&
      sectorLast !== null
        ? stockLast - sectorLast
        : null;

    const vsMarket =
      stockLast !== null &&
      benchLast !== null
        ? stockLast - benchLast
        : null;

    return `
      <div class="stock-detail-section-title">
        <strong>
          近${activePeriod}日相對走勢
        </strong>

        <small>
          截至 ${escapeHtml(stockTrendData.as_of_date || "—")} 收盤
        </small>
      </div>

      <div class="stock-detail-kpis">
        <div class="stock-detail-kpi">
          <span>個股</span>

          <strong class="${valueClass(stockLast)}">
            ${fmtPct(stockLast)}
          </strong>
        </div>

        <div class="stock-detail-kpi">
          <span>相對族群</span>

          <strong class="${valueClass(vsSector)}">
            ${fmtPct(vsSector)}
          </strong>
        </div>

        <div class="stock-detail-kpi">
          <span>相對大盤</span>

          <strong class="${valueClass(vsMarket)}">
            ${fmtPct(vsMarket)}
          </strong>
        </div>
      </div>

      <div class="stock-detail-note">
        近${activePeriod} 個交易日，基準日 ${escapeHtml(stockTrendData.base_dates_by_period?.[String(activePeriod)] || "—")} 收盤＝0%。盤後更新。
        ${escapeHtml(sector?.notes_by_period?.[activePeriod] || "")}
        ${stockTrendStatus?.expected_as_of_date > stockTrendData.as_of_date ? `資料待補：應截至 ${escapeHtml(stockTrendStatus.expected_as_of_date)}。` : ""}
        ${stockTrendError || stockTrendStatus?.ok === false ? '最新走勢更新未完成，以上仍為標示日期的收盤資料。' : ""}
      </div>
      <div class="stock-detail-chart">
        ${lineChartSvg(
          labels,
          [
            {
              values: stockValues,
              color: "#2563eb"
            },
            {
              values: sectorValues,
              color: "#f59e0b"
            },
            {
              values: benchValues,
              color: "#64748b"
            }
          ]
        )}
      </div>

      <div class="stock-detail-legend">
        <span>
          <i class="stock-detail-dot stock"></i>
          個股
        </span>

        <span>
          <i class="stock-detail-dot sector"></i>
          ${escapeHtml(
            activeSector || "同族群"
          )}
        </span>

        <span>
          <i class="stock-detail-dot index"></i>
          ${escapeHtml(
            bench.name || "上市加權指數"
          )}
        </span>
      </div>
    `;
  }

  function lineChartSvg(labels, series) {
    const width = 680;
    const height = 345;

    const pad = {
      left: 58,
      right: 22,
      top: 22,
      bottom: 48
    };

    const values = series
      .flatMap(s => s.values || [])
      .filter(
        v =>
          v !== null &&
          v !== undefined &&
          !Number.isNaN(Number(v))
      )
      .map(Number);

    if (!values.length || !labels.length) {
      return `
        <div class="stock-detail-empty">
          暫無完整走勢資料
        </div>
      `;
    }

    let min = Math.min(0, ...values);
    let max = Math.max(0, ...values);

    if (Math.abs(max - min) < 0.5) {
      max += 1;
      min -= 1;
    }

    const span = max - min;

    max += span * 0.14;
    min -= span * 0.14;

    const plotW =
      width - pad.left - pad.right;

    const plotH =
      height - pad.top - pad.bottom;

    const xAt = i =>
      pad.left +
      (
        labels.length <= 1
          ? plotW / 2
          : (
              i /
              (labels.length - 1)
            ) * plotW
      );

    const yAt = v =>
      pad.top +
      (
        (max - Number(v)) /
        (max - min)
      ) * plotH;

    const ticks = Array.from(
      { length: 5 },
      (_, i) =>
        max -
        (
          (max - min) *
          i /
          4
        )
    );

    const grid = ticks.map(v => `
      <g>
        <line
          x1="${pad.left}"
          x2="${width - pad.right}"
          y1="${yAt(v)}"
          y2="${yAt(v)}"
          stroke="currentColor"
          opacity=".10"
        />

        <text
          x="${pad.left - 9}"
          y="${yAt(v) + 4}"
          text-anchor="end"
          fill="currentColor"
          opacity=".65"
          font-size="13"
        >
          ${v.toFixed(1)}%
        </text>
      </g>
    `).join("");

    const paths = series.map(s => {
      let d = "";
      let drawing = false;

      (s.values || []).forEach(
        (v, i) => {
          if (
            v === null ||
            v === undefined ||
            Number.isNaN(Number(v))
          ) {
            drawing = false;
            return;
          }

          d += `${
            drawing ? " L" : "M"
          } ${
            xAt(i).toFixed(1)
          } ${
            yAt(v).toFixed(1)
          }`;

          drawing = true;
        }
      );

      return `
        <path
          d="${d}"
          fill="none"
          stroke="${s.color}"
          stroke-width="3"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      `;
    }).join("");

    const maxLabels =
      activePeriod >= 20
        ? 6
        : 5;

    const step = Math.max(
      1,
      Math.ceil(
        labels.length / maxLabels
      )
    );

    const xLabels = labels.map(
      (label, i) => {
        if (
          i !== 0 &&
          i !== labels.length - 1 &&
          i % step !== 0
        ) {
          return "";
        }

        return `
          <text
            x="${xAt(i)}"
            y="${height - 16}"
            text-anchor="middle"
            fill="currentColor"
            opacity=".70"
            font-size="13"
          >
            ${escapeHtml(label)}
          </text>
        `;
      }
    ).join("");

    const zero =
      min <= 0 && max >= 0
        ? `
          <line
            x1="${pad.left}"
            x2="${width - pad.right}"
            y1="${yAt(0)}"
            y2="${yAt(0)}"
            stroke="currentColor"
            opacity=".28"
            stroke-dasharray="4 4"
          />
        `
        : "";

    return `
      <svg
        viewBox="0 0 ${width} ${height}"
        preserveAspectRatio="xMidYMid meet"
        aria-label="近${activePeriod}日相對走勢"
      >
        ${grid}
        ${zero}
        ${paths}
        ${xLabels}
      </svg>
    `;
  }

  function allFlowRows(stock) {
    const rows =
      Array.isArray(stock?.institutional)
        ? stock.institutional
        : [];

    return rows.slice(-20);
  }

  function flowTableHtml(rows) {
    const newestFirst = [...rows].reverse();

    return `
      <table class="stock-flow-table">
        <thead>
          <tr>
            <th>日期</th>
            <th>外資</th>
            <th>投信</th>
            <th>自營商</th>
            <th>合計</th>
          </tr>
        </thead>

        <tbody>
          ${newestFirst.map(row => `
            <tr>
              <td>
                ${escapeHtml(
                  row.date_label || "—"
                )}
              </td>

              <td class="${valueClass(row.foreign_lots)}">
                ${fmtLots(row.foreign_lots)}
              </td>

              <td class="${valueClass(row.trust_lots)}">
                ${fmtLots(row.trust_lots)}
              </td>

              <td class="${valueClass(row.dealer_lots)}">
                ${fmtLots(row.dealer_lots)}
              </td>

              <td class="${valueClass(row.total_lots)}">
                ${fmtLots(row.total_lots)}
              </td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
  }

  function renderFlowPanel(stock) {
    const allRows = allFlowRows(stock);

    if (!allRows.length) {
      return `
        <div class="stock-detail-empty">
          目前沒有法人籌碼資料
        </div>
      `;
    }

    const chartRows =
      allRows.slice(-activePeriod);

    const recent5 =
      allRows.slice(-5);

    const missingCount = chartRows.filter(
      row =>
        row.available === false ||
        num(row.total_lots) === null
    ).length;

    const complete =
      chartRows.length === activePeriod &&
      missingCount === 0;

    const total = complete
      ? chartRows.reduce(
          (sum, row) =>
            sum + Number(row.total_lots),
          0
        )
      : null;

    const tableRows =
      flowExpanded
        ? allRows
        : recent5;

    return `
      <div class="stock-detail-section-title">
        <strong>
          近${activePeriod}日法人籌碼
        </strong>

        <small>
          ${
            complete
              ? "長條圖看合計｜下方可查看每日明細"
              : `資料待補：已取得 ${
                  chartRows.length - missingCount
                }/${activePeriod} 日，不顯示完整期間合計`
          }
        </small>
      </div>

      <div class="stock-flow-summary">
        <span>
          近${activePeriod}日三大法人合計
        </span>

        <strong class="${valueClass(total)}">
          ${fmtLots(total)}
        </strong>
      </div>

      <div
        class="stock-flow-stage ${
          flowExpanded ? "expanded" : ""
        }"
        id="stockFlowStage"
      >
        <div class="stock-flow-chart-wrap">
          <div class="stock-detail-note">
            長條圖僅顯示外資＋投信＋自營商「合計」買賣超｜單位：張
          </div>

          <div class="stock-detail-chart">
            ${flowBarChartSvg(chartRows)}
          </div>
        </div>

        <div class="stock-flow-table-caption">
          ${
            flowExpanded
              ? `近${allRows.length}日籌碼明細｜上下滑動可看更早日期`
              : "近5日籌碼明細"
          }
        </div>

        <div class="stock-flow-table-wrap">
          <div class="stock-flow-table-scroll">
            ${flowTableHtml(tableRows)}
          </div>
        </div>

        ${
          allRows.length > 5
            ? `
              <button
                class="stock-flow-pull"
                id="stockFlowPull"
                type="button"
                aria-expanded="${
                  flowExpanded ? "true" : "false"
                }"
                aria-label="${
                  flowExpanded
                    ? "收回近5日籌碼"
                    : "顯示更多籌碼"
                }"
              >
                <span class="stock-flow-pull-icon"></span>

                <span class="stock-flow-pull-label">
                  ${
                    flowExpanded
                      ? "收回近5日"
                      : "顯示更多"
                  }
                </span>
              </button>
            `
            : ""
        }
      </div>
    `;
  }

  function bindFlowPull(body) {
    const stage = body.querySelector(
      "#stockFlowStage"
    );

    const pull = body.querySelector(
      "#stockFlowPull"
    );

    if (!stage || !pull) return;

    const applyState = () => {
      stage.classList.toggle(
        "expanded",
        flowExpanded
      );

      pull.setAttribute(
        "aria-expanded",
        flowExpanded ? "true" : "false"
      );

      pull.setAttribute(
        "aria-label",
        flowExpanded
          ? "收回近5日籌碼"
          : "顯示更多籌碼"
      );

      renderStockDetail();
    };

    pull.addEventListener(
      "click",
      () => {
        flowExpanded = !flowExpanded;
        applyState();
      }
    );

    pull.addEventListener(
      "touchstart",
      e => {
        flowTouchStartY =
          e.touches?.[0]?.clientY ??
          null;
      },
      {
        passive: true
      }
    );

    pull.addEventListener(
      "touchend",
      e => {
        if (flowTouchStartY === null) {
          return;
        }

        const endY =
          e.changedTouches?.[0]?.clientY;

        if (endY === undefined) {
          flowTouchStartY = null;
          return;
        }

        const delta =
          endY - flowTouchStartY;

        if (
          delta < -24 &&
          !flowExpanded
        ) {
          flowExpanded = true;
          applyState();
        } else if (
          delta > 24 &&
          flowExpanded
        ) {
          flowExpanded = false;
          applyState();
        }

        flowTouchStartY = null;
      },
      {
        passive: true
      }
    );
  }

  function flowBarChartSvg(rows) {
    const width = 680;
    const height = 260;

    const pad = {
      left: 52,
      right: 18,
      top: 22,
      bottom: 44
    };

    const vals = rows.map(
      x => Number(x.total_lots || 0)
    );

    const maxAbs = Math.max(
      1,
      ...vals.map(v => Math.abs(v))
    );

    const plotW =
      width - pad.left - pad.right;

    const plotH =
      height - pad.top - pad.bottom;

    const zeroY =
      pad.top + plotH / 2;

    const yAt = v =>
      zeroY -
      (
        Number(v) / maxAbs
      ) * (
        plotH / 2 - 8
      );

    const slot =
      plotW / Math.max(1, rows.length);

    const barW = Math.max(
      6,
      Math.min(44, slot * 0.56)
    );

    const maxLabels =
      rows.length >= 20
        ? 6
        : rows.length >= 10
          ? 5
          : rows.length;

    const labelStep = Math.max(
      1,
      Math.ceil(
        rows.length /
        Math.max(1, maxLabels)
      )
    );

    const bars = rows.map(
      (row, i) => {
        if (
          row.available === false ||
          num(row.total_lots) === null
        ) {
          return "";
        }

        const v = Number(
          row.total_lots || 0
        );

        const x =
          pad.left +
          slot * i +
          (slot - barW) / 2;

        const y =
          v >= 0
            ? yAt(v)
            : zeroY;

        const h = Math.max(
          1.5,
          Math.abs(
            yAt(v) - zeroY
          )
        );

        const color =
          v >= 0
            ? "#dc2626"
            : "#168357";

        const showLabel =
          i === 0 ||
          i === rows.length - 1 ||
          i % labelStep === 0;

        return `
          <rect
            x="${x}"
            y="${y}"
            width="${barW}"
            height="${h}"
            rx="4"
            fill="${color}"
          />

          ${
            showLabel
              ? `
                <text
                  x="${x + barW / 2}"
                  y="${height - 15}"
                  text-anchor="middle"
                  font-size="10"
                  fill="currentColor"
                  opacity=".65"
                >
                  ${escapeHtml(
                    row.date_label || ""
                  )}
                </text>
              `
              : ""
          }
        `;
      }
    ).join("");

    return `
      <svg
        viewBox="0 0 ${width} ${height}"
        aria-label="近${activePeriod}日三大法人合計買賣超"
      >
        <line
          x1="${pad.left}"
          y1="${zeroY}"
          x2="${width - pad.right}"
          y2="${zeroY}"
          stroke="currentColor"
          opacity=".3"
        />

        <text
          x="${pad.left - 8}"
          y="${pad.top + 4}"
          text-anchor="end"
          font-size="10"
          fill="currentColor"
          opacity=".58"
        >
          +${Math.round(maxAbs).toLocaleString("zh-TW")}
        </text>

        <text
          x="${pad.left - 8}"
          y="${height - pad.bottom}"
          text-anchor="end"
          font-size="10"
          fill="currentColor"
          opacity=".58"
        >
          -${Math.round(maxAbs).toLocaleString("zh-TW")}
        </text>

        ${bars}
      </svg>
    `;
  }

  function bindStockDetailEvents() {
    function chipRow(event) {
      return event.target.closest?.(
        "#buyRows [data-chip-ticker], #sellRows [data-chip-ticker]"
      );
    }

    document.addEventListener(
      "click",
      event => {
        const row = chipRow(event);

        if (row) {
          openStockDetail(
            row.dataset.chipTicker,
            "",
            "chips",
            listFromRow(row, "chips")
          );
        }
      }
    );

    document.addEventListener(
      "keydown",
      event => {
        const row = chipRow(event);

        if (
          row &&
          ["Enter", " "].includes(event.key)
        ) {
          event.preventDefault();

          openStockDetail(
            row.dataset.chipTicker,
            "",
            "chips",
            listFromRow(row, "chips")
          );
        }
      }
    );

    document.addEventListener(
      "click",
      e => {
        const row = e.target.closest?.(
          "#heatGrid .heat-stock"
        );

        if (!row) return;

        openStockDetail(
          tickerFromRow(row),
          sectorFromRow(row),
          "heatmap",
          listFromRow(row, "heatmap")
        );
      }
    );

    document.addEventListener(
      "keydown",
      e => {
        if (
          e.key !== "Enter" &&
          e.key !== " "
        ) {
          return;
        }

        const row = e.target.closest?.(
          "#heatGrid .heat-stock"
        );

        if (!row) return;

        e.preventDefault();

        openStockDetail(
          tickerFromRow(row),
          sectorFromRow(row),
          "heatmap",
          listFromRow(row, "heatmap")
        );
      }
    );
  }

  async function init() {
    injectStockDetailStyles();
    ensureStockDetailModal();
    bindStockDetailEvents();

    document.addEventListener("click", event => {
      if (event.target.closest?.("[data-retry-trend]")) {
        stockTrendError = "";
        refreshStockTrend();
      }
    });
    setInterval(() => {
      if (!document.hidden && activeDetailTab === "trend" && $("#stockDetailModal")?.classList.contains("open")) refreshStockTrend();
    }, 60000);

    await loadSectorConfig();

    ensureControls();
    updateStaticLabels();
    observeHeatmap();

    let tries = 0;

    const wait = setInterval(
      () => {
        tries += 1;

        ensureControls();
        updateStaticLabels();
        decorateHeatStocks();

        if (directHeatButtons().length) {
          applySectorFilter();
          clearInterval(wait);
        }

        if (tries > 30) {
          clearInterval(wait);
        }
      },
      150
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      init
    );
  } else {
    init();
  }
})();



