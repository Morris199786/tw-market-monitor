const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);

const st = {
  period: "1d",
  flowRank: "amount",
  inst: "foreign",
  market: "twse",
  turn: "twse",
  hm: "twse",
  hk: "400",
  aim: "twse",
  advanced: false,
  openSector: null,
  heatPeriod: "1",
  heatWeightMode: "market"
};

const cache = {};
const shortNames = {};

/* =========================================================
   全站 JSON 共用快取
   - 同一 URL 同時間只送一個 request
   - 一般資料 60 秒記憶體快取
   - sectors 10 分鐘
   - stock_detail 5 分鐘
   - force=true 才真正重新抓
========================================================= */

const jsonCache = new Map();
const jsonInflight = new Map();
const failedJsonPaths = new Set();
window.isJsonStale = path => failedJsonPaths.has(path);
// Share only concurrent downloads, not mutable parsed objects or stale responses.
const sharedJsonDownloads = new Map();
window.fetchSharedJson = async function(path) {
  const key = new URL(path, document.baseURI).href;
  let task = sharedJsonDownloads.get(key);
  if (!task) {
    task = window.siteFetch(path).then(r=>{
      if (!r.ok) throw new Error('HTTP '+r.status+' ('+path+')');
      return r.text();
    });
    sharedJsonDownloads.set(key,task);
    const clear=()=>{if(sharedJsonDownloads.get(key)===task)sharedJsonDownloads.delete(key);};
    task.then(clear,clear);
  }
  return JSON.parse(await task);
};

// Revalidate the small public feeds with the server. Show the dated, last good
// copy while loading on a return visit, including in browsers with a slow radio.
const dailyFlowPath = "./data/institutional_compact.json";
const flowPaths = new Set([
  dailyFlowPath, "./data/advanced_flows.json", "./data/flow_history.json", "./data/market_flows.json",
  ...Array.from({length: 10}, (_, i) => "./data/market_flow_history_" + i + ".json")
]);
const lastSavedFlow = new Map();
window.flowCache = {
  read(path) {
    try { return JSON.parse(localStorage.getItem("tw:flows:v1:" + path)); }
    catch { return null; }
  },
  save(path, data) {
    if (lastSavedFlow.get(path) === data) return;
    // The feeds ship together. Do not reuse a second tab from an older run.
    for (const other of flowPaths) {
      const cached = jsonCache.get(other)?.data;
      if (other !== path && cached && ((cached.as_of_date || cached.date) < (data.as_of_date || data.date)
          || (cached.updated_at && cached.updated_at < data.updated_at))) {
        jsonCache.delete(other);
      }
    }
    try {
      localStorage.setItem("tw:flows:v1:" + path, JSON.stringify(data));
      lastSavedFlow.set(path, data);
    } catch { /* private browsing or storage quota */ }
  },
  time(value) {
    if (!value || !Number.isFinite(Date.parse(value))) return "—";
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone:"Asia/Taipei", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23"
    }).formatToParts(new Date(value));
    const part = name => parts.find(p => p.type === name).value;
    return part("month") + "/" + part("day") + " " + part("hour") + ":" + part("minute");
  }
};

function jsonTtl(p) {
  if (p.includes("sectors.json")) return 10 * 60 * 1000;
  if (p.includes("stock_detail.json")) return 5 * 60 * 1000;
  return 60 * 1000;
}

async function J(p, options = {}) {
  const force = options === true || options?.force === true;
  const now = Date.now();
  const hit = jsonCache.get(p);

  if (!force && hit && !failedJsonPaths.has(p) && now - hit.at < jsonTtl(p)) {
    return hit.data;
  }

  if (jsonInflight.has(p)) {
    return jsonInflight.get(p);
  }

  const promise = (async () => {
    try {
      // The merged report index and page metadata can request this file
      // together. Share only a pending download, never a forced refresh.
      let data;
      if (!force && p === "./data/reports.json" && window.fetchSharedJson) {
        data = await window.fetchSharedJson(p);
      } else {
        const conditional = flowPaths.has(p) && !force;
        const r = await (conditional ? fetch(p, { cache: "no-cache" })
          : p === "./data/self_reports.json" ? window.siteFetch(p, { fresh: force })
          : fetch(p + (p.includes("?") ? "&" : "?") + "v=" + Date.now(), { cache: "no-store" }));
        if (!r.ok) throw new Error("HTTP " + r.status);
        data = await r.json();
      }
      failedJsonPaths.delete(p);
      jsonCache.set(p, { data, at: Date.now() });
      return data;
    } catch (e) {
      failedJsonPaths.add(p);
      console.error("JSON load failed:", p, e);
      return hit?.data || {};
    } finally {
      jsonInflight.delete(p);
    }
  })();

  jsonInflight.set(p, promise);
  return promise;
}

window.J = J;

window.invalidateJson = function (p) {
  if (p) jsonCache.delete(p);
  else jsonCache.clear();
};

function pct(v) {
  if (
    v === null ||
    v === undefined ||
    Number.isNaN(Number(v))
  ) return "—";

  v = Number(v);
  return (v > 0 ? "+" : "") + v.toFixed(2) + "%";
}

function cl(v) {
  return Number(v) >= 0 ? "up" : "down";
}

function money(v) {
  if (v === null || v === undefined) return "—";
  return (Number(v) > 0 ? "+" : "") +
    Number(v).toFixed(2) +
    "億";
}

function cleanLegalName(name = "") {
  return String(name)
    .replace(/&#\d+;/g, "")
    .replace(/股份有限公司/g, "")
    .replace(/有限公司/g, "")
    .trim();
}

function displayName(x = {}) {
  const t = String(x.ticker || "");

  if (shortNames[t]) return shortNames[t];

  const raw = cleanLegalName(x.name || "");

  return raw || t || "—";
}

function stock(x, rank) {
  const name = displayName(x);

  return `
    <span style="display:inline-flex;align-items:center;min-width:0">
      ${
        rank
          ? `<span class="rank">${rank}</span>`
          : ""
      }

      <span class="stock">
        <b>${name}</b>
        <span>${x.ticker || ""}</span>
      </span>
    </span>
  `;
}

function emptyRow(text = "目前沒有符合條件的資料") {
  return `
    <tr>
      <td colspan="8">
        <div class="empty">${text}</div>
      </td>
    </tr>
  `;
}

/* ----------------------------- 股票簡稱 ----------------------------- */

async function loadShortNames() {
  const sectors = await J("./data/sectors.json");

  (sectors.sectors || []).forEach(sec => {
    (sec.stocks || []).forEach(x => {
      if (x.ticker && x.name) {
        shortNames[String(x.ticker)] = x.name;
      }
    });
  });
}

/* ----------------------------- 導覽 ----------------------------- */

function page(id) {
  $$(".page").forEach(x =>
    x.classList.toggle("active", x.id === id)
  );

  $$(".nav").forEach(x =>
    x.classList.toggle("active", x.dataset.p === id)
  );

  const nav = $("#mobileNav");

  if (nav) nav.value = id;

  window.scrollTo(0, 0);
}

$$(".nav").forEach(b => {
  b.onclick = () => page(b.dataset.p);
});

if ($("#mobileNav")) {
  $("#mobileNav").onchange = e =>
    page(e.target.value);
}

/* ----------------------------- 時鐘 ----------------------------- */

function clock() {
  const el = $("#clock");

  if (!el) return;

  el.textContent = new Intl.DateTimeFormat(
    "zh-TW",
    {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    }
  ).format(new Date());
}

clock();

setInterval(clock, 30000);

/* ----------------------------- 深色模式 ----------------------------- */

function setupTheme() {
  let theme =
    localStorage.getItem("tw-market-theme") ||
    "light";

  document.documentElement.dataset.theme = theme;

  let actions = $(".header-actions");

  if (!actions) {
    actions = document.createElement("div");
    actions.className = "header-actions";

    const clockEl = $("#clock");

    if (clockEl && clockEl.parentNode) {
      clockEl.parentNode.insertBefore(
        actions,
        clockEl.nextSibling
      );
    }
  }

  const btn = document.createElement("button");

  btn.className = "icon-btn";
  btn.id = "themeToggle";
  btn.title = "切換深色模式";

  function icon() {
    btn.textContent =
      document.documentElement.dataset.theme === "dark"
        ? "☀︎"
        : "◐";
  }

  icon();

  btn.onclick = () => {
    const next =
      document.documentElement.dataset.theme === "dark"
        ? "light"
        : "dark";

    document.documentElement.dataset.theme = next;

    localStorage.setItem(
      "tw-market-theme",
      next
    );

    icon();
  };

  actions.appendChild(btn);
}

/* ----------------------------- 回到最上方 ----------------------------- */

function setupToTop() {
  const btn = document.createElement("button");

  btn.id = "toTop";
  btn.innerHTML = "↑";

  btn.setAttribute(
    "aria-label",
    "回到最上方"
  );

  document.body.appendChild(btn);

  window.addEventListener(
    "scroll",
    () => {
      btn.classList.toggle(
        "show",
        window.scrollY > 500
      );
    },
    { passive: true }
  );

  btn.onclick = () =>
    window.scrollTo({
      top: 0,
      behavior: "smooth"
    });
}

/* ----------------------------- 熱力圖顏色 ----------------------------- */

function heatClass(v) {
  if (v === null || v === undefined) {
    return "gray";
  }

  const a = Math.abs(Number(v));

  if (Number(v) >= 0) {
    return a >= 3
      ? "r4"
      : a >= 2
        ? "r3"
        : a >= 1
          ? "r2"
          : "r1";
  }

  return a >= 3
    ? "g4"
    : a >= 2
      ? "g3"
      : a >= 1
        ? "g2"
        : "g1";
}

/* ----------------------------- 總覽 ----------------------------- */

async function home(force = false) {
  if ($("#homeCards")?.style.display === "none" && $("#topSectors")?.style.display === "none") return;
  const [h, a, ho] = await Promise.all([
    J("./data/heatmap.json", { force }),
    J("./data/ai_m7_live.json", { force }).catch(() => ({positions:{}})),
    J("./data/holders.json", { force })
  ]);

  const sectors = [...(h.sectors || [])]
    .filter(
      x =>
        x.change_pct !== null &&
        x.change_pct !== undefined
    )
    .sort(
      (x, y) =>
        Number(y.change_pct) -
        Number(x.change_pct)
    );

  const top = sectors.slice(0, 3);

  const cards = $("#homeCards");

  if (cards) {
    cards.innerHTML = `
      <div class="card metric">
        <small>市場熱力圖</small>
        <strong>
          ${h.sectors?.length || 0} 族群
        </strong>
        <small>盤中每 5 分鐘更新</small>
      </div>

      <div class="card metric">
        <small>M7 模擬持倉</small>
        <strong>
          ${
            Object.keys(a.positions || {}).length
          } 檔
        </strong>
        <small>交易日收盤後更新</small>
      </div>

      <div class="card metric">
        <small>大戶籌碼</small>
        <strong>
          ${ho.complete ? "完整" : "待補"}
        </strong>
        <small>每週六 15:00</small>
      </div>

      <div class="card metric">
        <small>目前最強族群</small>
        <strong>
          ${top[0]?.name || "—"}
        </strong>
        <small class="${cl(top[0]?.change_pct)}">
          ${
            top[0]
              ? pct(top[0].change_pct)
              : "—"
          }
        </small>
      </div>
    `;
  }

  const box = $("#topSectors");

  if (box) {
    box.innerHTML = top
      .map(
        (x, i) => `
          <div class="card metric">
            <small>
              0${i + 1} ${x.name}
            </small>

            <strong class="${cl(x.change_pct)}">
              ${pct(x.change_pct)}
            </strong>

            <small>
              ${
                x.complete
                  ? "完整市值加權"
                  : "部分市值資料待補"
              }
            </small>
          </div>
        `
      )
      .join("");
  }
}

/* 籌碼日報：排行分區與精簡說明（僅前端呈現） */
function setupFlowPresentation() {
  if (document.getElementById("flowPresentationStyle")) return;
  const style = document.createElement("style");
  style.id = "flowPresentationStyle";
  style.textContent = `
    #flows .flow-section-title {display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin:0 0 12px;padding:12px 14px;border-radius:12px;font-weight:750;font-size:16px;line-height:1.45;border:1px solid rgba(148,163,184,.23);background:rgba(148,163,184,.08);color:inherit}
    #flows .flow-section-title .flow-section-dot {width:9px;height:9px;border-radius:50%;flex:none;background:#dc4545}
    #flows .flow-section-title.flow-sell .flow-section-dot {background:#15966a}
    #flows .flow-section-title .flow-section-context {font-size:12px;font-weight:500;opacity:.72;margin-left:auto}
    #flows .flow-rank-card {min-width:0}
    #flows .flow-info-line {display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin:10px 0 16px;font-size:13px;color:inherit;opacity:.82}
    #flows .flow-info-button {border:1px solid rgba(148,163,184,.38);border-radius:50%;width:23px;height:23px;padding:0;background:rgba(148,163,184,.12);color:inherit;font-size:13px;font-weight:700;cursor:pointer;line-height:1}
    #flows .flow-info-detail {padding:12px 14px;margin:-7px 0 16px;border:1px solid rgba(148,163,184,.27);border-radius:12px;background:rgba(148,163,184,.07);font-size:13px;line-height:1.85;color:inherit}
    #flows .flow-info-detail[hidden] {display:none}
    #flows #flowRankNote {display:none !important}
    #flows #flowStatus {margin:0}
    @media(max-width:760px){#flows .flow-section-title {margin-bottom:10px}#flows .flow-section-title.flow-sell {margin-top:22px}#flows .flow-section-title .flow-section-context {width:100%;margin-left:18px}#flows .flow-info-line {margin:10px 0 14px}}
  `;
  document.head.appendChild(style);

  const page = document.getElementById("flows");
  if (!page) return;
  const status = document.getElementById("flowStatus");
  if (status && !document.getElementById("flowInfoLine")) {
    const line = document.createElement("div");
    line.id = "flowInfoLine";
    line.className = "flow-info-line";
    status.parentNode.insertBefore(line, status);
    line.appendChild(status);
    const button = document.createElement("button");
    button.id = "flowInfoButton";
    button.className = "flow-info-button";
    button.type = "button";
    button.textContent = "i";
    button.setAttribute("aria-label", "查看籌碼日報計算說明");
    button.setAttribute("aria-expanded", "false");
    line.appendChild(button);
    const detail = document.createElement("div");
    detail.id = "flowInfoDetail";
    detail.className = "flow-info-detail";
    detail.hidden = true;
    line.insertAdjacentElement("afterend", detail);
    button.onclick = () => {
      detail.hidden = !detail.hidden;
      button.setAttribute("aria-expanded", String(!detail.hidden));
    };
  }
  for (const [id, side, className] of [["buyRows", "買超", "flow-buy"], ["sellRows", "賣超", "flow-sell"]]) {
    const card = document.getElementById(id)?.closest(".card");
    if (!card || card.querySelector(".flow-section-title")) continue;
    card.classList.add("flow-rank-card");
    const title = document.createElement("div");
    title.className = "flow-section-title " + className;
    title.innerHTML = `<span class="flow-section-dot" aria-hidden="true"></span><span class="flow-section-name"></span><span class="flow-section-context"></span>`;
    card.insertAdjacentElement("beforebegin", title);
    // grid two 原本的兩欄卡片結構不變：將標題包入卡片頂端以維持排列
    card.insertBefore(title, card.firstChild);
  }
}

/* ----------------------------- 籌碼日報 ----------------------------- */

async function flows(force = false) {
  if ($("#flows").classList.contains("advanced-mode")) {
    return window.refreshAdvancedFlows(force);
  }
  setupFlowPresentation();
  if (!$("#buyRows").children.length) {
    const previous = window.flowCache.read(dailyFlowPath);
    if (previous?.periods && previous.date) renderDailyFlow(previous, " · 上次資料，更新中…");
    else {
      $("#flowStatus").textContent = "載入法人排行…";
      for (const side of ["buyRows", "sellRows"]) {
        document.getElementById(side).innerHTML = '<tr><td colspan="4" class="af-loading">載入中…</td></tr>';
      }
    }
  }
  const data = await J(dailyFlowPath, {force});
  if (!data?.periods || !data.date || window.isJsonStale(dailyFlowPath)) {
    const previous = data?.periods ? data : window.flowCache.read(dailyFlowPath);
    if (previous?.periods && previous.date) renderDailyFlow(previous, " · 上次資料");
    else for (const side of ["buyRows", "sellRows"]) document.getElementById(side).innerHTML = emptyRow("暫無排行");
    $("#flowStatus").innerHTML = '排行更新失敗 <button type="button">重試</button>';
    $("#flowStatus button").onclick = () => flows(true);
    return;
  }
  window.flowCache.save(dailyFlowPath, data);
  renderDailyFlow(data, "");
}

function renderDailyFlow(d, notice) {
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;", "'":"&#39;"}[c]));
  if ($("#flowDate")) {
    $("#flowDate").textContent =
      d.date
        ? `截至 ${d.date}${notice}`
        : "尚無資料";
  }

  $("#flowDate").dataset.date = d.date;
  const g =
    d.periods?.[st.period]?.[st.market]?.[
      st.inst
    ] || {
      buy: [],
      sell: [],
      complete: false,
      days_used: 0
    };

  const ratioMode = st.flowRank === "market_cap";
  const ranking = ratioMode ? g.market_cap_ranking : g;
  for (const [id, side] of [["buyRows", "買超"], ["sellRows", "賣超"]]) {
    const heads = $("#" + id)?.closest("table")?.querySelectorAll("thead th");
    if (heads?.length >= 4) {
      heads[1].textContent = ratioMode ? "預估金額" : "估算金額";
      heads[2].textContent = ratioMode ? side + "占市值" : "張數";
      heads[3].textContent = ratioMode ? "漲跌幅" : "漲跌";
    }
  }
  const note = $("#flowRankNote");
  if (note) note.hidden = true;
  const detail = $("#flowInfoDetail");
  if (detail) {
    detail.innerHTML = ratioMode
      ? `<strong>占市值比例計算方式</strong><br>所選期間預估淨買賣超金額 ÷ 最新收盤市值 × 100%<br>預估金額＝每日法人淨買賣超股數 × 當日收盤價後加總<br>最新收盤市值＝最新收盤價 × 已發行股數`
      : `<strong>絕對金額計算方式</strong><br>預估金額＝每日法人淨買賣超股數 × 當日收盤價後加總<br>多日數據為所選交易日的合計`;
  }
  const kindLabel = ({foreign:"外資",trust:"投信",dealer:"自營商",total:"三大法人合計"})[st.inst] || "法人";
  const periodLabel = ({"1d":"當天","3d":"近三日","5d":"近五日"})[st.period] || "";
  const rankLabel = ratioMode ? "占市值比例" : "絕對金額";
  for (const [id, side] of [["buyRows", "買超"], ["sellRows", "賣超"]]) {
    const card = $("#" + id)?.closest(".card");
    const title = card?.querySelector(".flow-section-title");
    if (!title) continue;
    title.querySelector(".flow-section-name").textContent = `${kindLabel}${side} TOP 20`;
    title.querySelector(".flow-section-context").textContent = `${periodLabel} · ${rankLabel}`;
  }

  const need =
    st.period === "1d"
      ? 1
      : st.period === "3d"
        ? 3
        : 5;

  const status = $("#flowStatus");

  if (status) {
    status.className =
      "status" +
      (g.complete ? "" : " warn");

    status.textContent = g.complete
      ? `資料完整 · ${g.days_used} 個交易日`
      : `目前 ${g.days_used || 0} / ${need} 個交易日`;
  }

  if (ratioMode && status) {
    if (!ranking) {
      status.className = "status warn";
      status.textContent = g.complete ? "占市值排行待下次籌碼更新產生" : status.textContent;
    } else if (ranking.missing_market_cap) {
      status.className = "status warn";
      status.textContent += ` · ${ranking.missing_market_cap} 檔缺少有效市值，未納入比例排行`;
    }
  }

  function rows(arr, side) {
    if (!(arr || []).length) {
      return emptyRow();
    }

    return arr
      .map(
        (x, i) => `
          <tr data-chip-ticker="${esc(x.ticker)}" tabindex="0" role="button" aria-label="${esc(x.name || x.ticker)} 日K與20日法人籌碼" style="cursor:pointer" class="${
            x.change_pct < 0
              ? "negative-row"
              : ""
          }">
            <td>
              ${stock(x, i + 1)}

              <div class="mobile-meta">
                ${Math.round(
                  (x.shares || 0) / 1000
                ).toLocaleString()} 張
              </div>
            </td>

            <td
              data-label="${ratioMode ? "預估金額" : "估算金額"}"
              class="${
                x.amount_100m >= 0
                  ? "up"
                  : "down"
              }"
            >
              ${money(x.amount_100m)}
            </td>

            <td data-label="${ratioMode ? side + '占市值' : '張數'}" class="${ratioMode ? cl(x.market_cap_pct) : ''}">
              ${ratioMode
                ? (Number.isFinite(x.market_cap_pct)
                    ? Math.abs(x.market_cap_pct).toFixed(2) + '%' : '—')
                : Math.round((x.shares || 0) / 1000).toLocaleString()}
            </td>

            <td
              data-label="${ratioMode ? "漲跌幅" : "漲跌"}"
              class="${cl(x.change_pct)}"
            >
              ${pct(x.change_pct)}
            </td>
          </tr>
        `
      )
      .join("");
  }

  if ($("#buyRows")) {
    $("#buyRows").innerHTML =
      rows(ranking?.buy, "買超");
  }

  if ($("#sellRows")) {
    $("#sellRows").innerHTML =
      rows(ranking?.sell, "賣超");
  }
}

$$("[data-period]").forEach(b => {
  b.onclick = () => {
    $$("[data-period]").forEach(x =>
      x.classList.remove("active")
    );

    b.classList.add("active");
    st.period = b.dataset.period;

    flows();
  };
});

$$("[data-inst]").forEach(b => {
  b.onclick = () => {
    $$("[data-inst]").forEach(x =>
      x.classList.remove("active")
    );

    b.classList.add("active");
    st.inst = b.dataset.inst;

    flows();
  };
});

$$("[data-market]").forEach(b => {
  b.onclick = () => {
    $$("[data-market]").forEach(x =>
      x.classList.remove("active")
    );

    b.classList.add("active");
    st.market = b.dataset.market;

    flows();
  };
});

$$("[data-flow-rank]").forEach(b => {
  b.onclick = () => {
    st.flowRank = b.dataset.flowRank;
    $$("[data-flow-rank]").forEach(x => {
      const selected = x === b;
      x.classList.toggle("active", selected);
      x.setAttribute("aria-pressed", String(selected));
    });
    flows();
  };
});

/* ----------------------------- 突然放量 ----------------------------- */

function ensureVolumeCriteria() {
  if ($("#volumeCriteria")) return;

  const status = $("#volStatus");

  if (!status) return;

  const box =
    document.createElement("div");

  box.id = "volumeCriteria";
  box.className = "criteria";

  status.insertAdjacentElement(
    "afterend",
    box
  );
}

function renderVolumeCriteria() {
  ensureVolumeCriteria();

  const box = $("#volumeCriteria");

  if (!box) return;

  if (!st.advanced) {
    box.innerHTML = `
      <b>篩選依據</b>

      <p>
        依「今日成交量 ÷ 前 5 個交易日平均成交量」排序
      </p>

      <div class="criteria-grid">
        <span class="criterion">
          僅追蹤自訂科技股
        </span>

        <span class="criterion">
          量比越高排名越前
        </span>
      </div>
    `;

    return;
  }

  box.innerHTML = `
    <b>進階篩選條件</b>

    <div class="criteria-grid">
      <span class="criterion">
        今日量 ≥ 20日均量 1.3倍
      </span>

      <span class="criterion">
        今日量 ≤ 20日均量 2倍
      </span>

      <span class="criterion">
        3日均量 ＞ 5日均量 ＞ 10日均量
      </span>

      <span class="criterion">
        今日成交量 ≥ 1,000張
      </span>
    </div>

    <p>
      「短期均量多頭排列」代表近期成交熱度持續升高，而不是單日突然爆量
    </p>
  `;
}

async function volume(force = false) {
  const [v, s] = await Promise.all([
    J("./data/volume.json", { force }),
    J("./data/screener.json", { force })
  ]);

  if ($("#volDate")) {
    $("#volDate").textContent =
      v.date || "尚無資料";
  }

  const d =
    st.advanced
      ? s.items || []
      : v.items || [];

  const status = $("#volStatus");

  if (status) {
    status.className =
      "status" +
      (
        (
          st.advanced
            ? !s.complete
            : !v.complete
        )
          ? " warn"
          : ""
      );

    status.textContent =
      st.advanced
        ? (
            s.complete
              ? "20日歷史完整"
              : `進階篩選需要 21 個交易日，目前 ${s.history_days || 0}`
          )
        : (
            v.complete
              ? "前 5 日歷史完整"
              : `突然放量需要 6 個交易日，目前 ${v.history_days || 0}`
          );
  }

  renderVolumeCriteria();

  const rows = $("#volRows");

  if (!rows) return;

  if (!d.length) {
    rows.innerHTML =
      emptyRow(
        "目前沒有符合篩選條件的股票"
      );

    return;
  }

  rows.innerHTML = d
    .map((x, i) => {
      const advText =
        st.advanced
          ? `20日量比 ${Number(
              x.volume_ratio_20d || 0
            ).toFixed(2)}x`
          : "";

      const trendText =
        st.advanced
          ? `3日 ${Number(
              x.avg3 || 0
            ).toLocaleString()} ＞ 5日 ${Number(
              x.avg5 || 0
            ).toLocaleString()} ＞ 10日 ${Number(
              x.avg10 || 0
            ).toLocaleString()}`
          : "";

      return `
        <tr class="${
          x.change_pct < 0
            ? "negative-row"
            : ""
        }">
          <td>
            ${stock(x, i + 1)}

            <div class="mobile-meta">
              今日量
              ${Math.round(
                (x.volume || 0) / 1000
              ).toLocaleString()}張
            </div>
          </td>

          <td
            data-label="漲跌"
            class="${cl(x.change_pct)}"
          >
            ${pct(x.change_pct)}
          </td>

          <td data-label="今日量">
            ${Math.round(
              Number(x.volume || 0) / 1000
            ).toLocaleString()}張
          </td>

          <td data-label="5日量比">
            ${Number(
              x.volume_ratio_5d || 0
            ).toFixed(2)}x
          </td>

          <td
            data-label="${
              st.advanced
                ? "進階條件"
                : "訊號"
            }"
          >
            ${
              st.advanced
                ? `
                  <div>${advText}</div>
                  <div
                    style="
                      font-size:10px;
                      color:var(--muted);
                      margin-top:3px
                    "
                  >
                    ${trendText}
                  </div>
                `
                : (
                    x.low_base
                      ? "低基期"
                      : "—"
                  )
            }
          </td>
        </tr>
      `;
    })
    .join("");
}

if ($("#advanced")) {
  $("#advanced").onclick = () => {
    st.advanced = !st.advanced;

    $("#advanced").classList.toggle(
      "active",
      st.advanced
    );

    $("#advanced").textContent =
      st.advanced
        ? "進階篩選 ✓"
        : "進階篩選 ＋";

    volume();
  };
}

/* ----------------------------- 成交排行 ----------------------------- */

async function turnover(force = false) {
  const d = await J(
    "./data/turnover.json",
    { force }
  );

  if ($("#turnDate")) {
    $("#turnDate").textContent =
      d.date || "尚無資料";
  }

  const arr = d[st.turn] || [];

  const rows = $("#turnRows");

  if (!rows) return;

  if (!arr.length) {
    rows.innerHTML = emptyRow();
    return;
  }

  rows.innerHTML = arr
    .map(
      (x, i) => `
        <tr class="${
          x.change_pct < 0
            ? "negative-row"
            : ""
        }">
          <td>
            ${stock(x, i + 1)}

            <div class="mobile-meta">
              ${x.price || "—"} ·
              ${pct(x.change_pct)}
            </div>
          </td>

          <td data-label="成交金額">
            ${(
              Number(x.turnover || 0) /
              1e8
            ).toFixed(2)}億
          </td>

          <td data-label="成交張數">
            ${Math.round(
              Number(x.volume || 0) /
              1000
            ).toLocaleString()}
          </td>

          <td data-label="收盤">
            ${x.price || "—"}
          </td>

          <td
            data-label="漲跌"
            class="${cl(x.change_pct)}"
          >
            ${pct(x.change_pct)}
          </td>
        </tr>
      `
    )
    .join("");
}

$$("[data-turn]").forEach(b => {
  b.onclick = () => {
    $$("[data-turn]").forEach(x =>
      x.classList.remove("active")
    );

    b.classList.add("active");
    st.turn = b.dataset.turn;

    turnover();
  };
});

/* ----------------------------- 大戶籌碼 ----------------------------- */

/* 大戶近兩個月週資料；沿用 holders.json 的實際集保快照 */
function holderEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function holderHistoryPoints(data, ticker, threshold) {
  const stamp = d => /^\d{8}$/.test(d) ? Date.UTC(+d.slice(0,4), +d.slice(4,6)-1, +d.slice(6,8)) : NaN;
  const latest=stamp(String(data.date || ''));
  const raw=Array.isArray(data.holder_history?.[ticker]) ? data.holder_history[ticker] : [];
  const byDate=new Map(raw.map(p=>[String(p.date),p]));
  const dates=[...new Set([...(data.holder_history_dates || []),...byDate.keys()].map(String))]
    .filter(d=>Number.isFinite(stamp(d)) && stamp(d)<=latest && stamp(d)>=latest-62*86400000).sort();
  return dates.map(date=>{
    const rawValue=byDate.get(date)?.[threshold];
    const value=rawValue === null || rawValue === undefined || rawValue === '' ? null : Number(rawValue);
    return {date,time:stamp(date),value:Number.isFinite(value) && value>=0 && value<=100 ? value : null};
  });
}
function holderChartStyle() {
  if(document.getElementById('holderChartStyle')) return;
  const style=document.createElement('style');style.id='holderChartStyle';
  style.textContent=`
    #holderRows .holder-open{border:0;background:transparent;color:inherit;padding:0;text-align:left;cursor:pointer;font:inherit;max-width:100%}
    #holderRows .holder-open:focus-visible{outline:2px solid #278bc7;outline-offset:5px;border-radius:8px}
    #holderRows .holder-open b{text-decoration:underline;text-decoration-color:#a6b8c8;text-underline-offset:5px}
    #holderChartDialog{--hc-bg:#fff;--hc-text:#182332;--hc-muted:#64748b;--hc-line:#dbe3eb;--hc-blue:#176faf;background:var(--hc-bg);color:var(--hc-text);border:1px solid var(--hc-line);border-radius:22px;width:min(690px,calc(100vw - 24px));max-width:690px;max-height:90dvh;padding:0;box-sizing:border-box;overscroll-behavior:contain;box-shadow:0 22px 80px #0005}
    #holderChartDialog::backdrop{background:#07101db3}
    [data-theme="dark"] #holderChartDialog{--hc-bg:#152031;--hc-text:#ecf3fb;--hc-muted:#a4b5c9;--hc-line:#35465b;--hc-blue:#68c5ff}
    #holderChartDialog *{box-sizing:border-box}
    #holderChartDialog .hc-head{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:18px 20px;border-bottom:1px solid var(--hc-line)}
    #holderChartDialog h2{font-size:22px;margin:0;color:var(--hc-text)}
    #holderChartDialog .hc-close{font:inherit;font-size:24px;min-width:44px;height:44px;border:1px solid var(--hc-line);border-radius:50%;color:var(--hc-text);background:var(--hc-bg);cursor:pointer}
    #holderChartDialog .hc-body{padding:18px 20px}
    #holderChartDialog .hc-tabs{display:flex;gap:8px;margin:14px 0}
    #holderChartDialog .hc-tabs button{flex:1;font:inherit;font-size:15px;padding:11px 6px;border-radius:12px;border:1px solid var(--hc-line);background:var(--hc-bg);color:var(--hc-text);cursor:pointer}
    #holderChartDialog .hc-tabs button[aria-pressed="true"]{background:var(--hc-blue);color:var(--hc-bg);font-weight:700}
    #holderChartDialog .hc-note{font-size:13px;color:var(--hc-muted);line-height:1.7;margin:6px 0}
    #holderChartDialog .hc-latest{font-size:30px;font-weight:750;color:var(--hc-blue);margin:12px 0 0}
    #holderChartDialog svg{display:block;width:100%;height:auto;overflow:visible;color:var(--hc-muted);touch-action:pan-y}
    #holderChartDialog .hc-inspect{padding:10px;border:1px solid var(--hc-line);border-radius:10px;font-size:14px;text-align:center;margin:8px 0}
    #holderChartDialog input[type="range"]{display:block;width:100%;margin:14px 0;accent-color:var(--hc-blue)}
    #holderChartDialog .hc-table-wrap{max-height:300px;overflow:auto;margin-top:16px}
    #holderChartDialog table{display:table;width:100%;border-collapse:collapse;font-size:14px;min-width:0;background:transparent}
    #holderChartDialog thead{display:table-header-group} #holderChartDialog tbody{display:table-row-group}
    #holderChartDialog tr{display:table-row;background:transparent}
    #holderChartDialog th,#holderChartDialog td{display:table-cell;padding:12px 5px;text-align:right;border:0;border-bottom:1px solid var(--hc-line);color:var(--hc-text);white-space:nowrap}
    #holderChartDialog td::before{display:none!important}
    #holderChartDialog th:first-child,#holderChartDialog td:first-child{text-align:left}
    #holderChartDialog th{position:sticky;top:0;background:var(--hc-bg);color:var(--hc-muted)}
    #holderChartDialog .hc-up{color:#d93646} #holderChartDialog .hc-down{color:#14895c}
    [data-theme="dark"] #holderChartDialog .hc-up{color:#ff7883} [data-theme="dark"] #holderChartDialog .hc-down{color:#54d59b}
    @media(max-width:480px){#holderChartDialog .hc-body{padding:12px}#holderChartDialog .hc-head{padding:14px}#holderChartDialog h2{font-size:20px}}
  `;document.head.appendChild(style);
}
function openHolderChart(data, stockRow, initialThreshold) {
  holderChartStyle();
  let dialog=document.getElementById('holderChartDialog');
  if(!dialog){dialog=document.createElement('dialog');dialog.id='holderChartDialog';document.body.appendChild(dialog);}
  const origin=document.activeElement;
  dialog.setAttribute('aria-labelledby','holderChartTitle');
  dialog.innerHTML=`<div class="hc-head"><h2 id="holderChartTitle">${holderEscape(displayName(stockRow))} <small>${holderEscape(stockRow.ticker)}</small></h2><button class="hc-close" aria-label="關閉大戶走勢">×</button></div><div class="hc-body"><div class="hc-note">近兩個月大戶持股比例｜集保週資料</div><div class="hc-tabs"><button data-hc="400">400 張以上</button><button data-hc="1000">千張以上</button></div><div id="holderChartContent"></div></div>`;
  dialog.querySelector('.hc-close').onclick=()=>dialog.close();
  dialog.onclose=()=>origin?.focus();
  dialog.onclick=e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}};
  const formatDate=d=>`${d.slice(0,4)}/${d.slice(4,6)}/${d.slice(6,8)}`;
  const delta=(a,b)=>a?.value!=null && b?.value!=null && a.time-b.time<=10*86400000 ? a.value-b.value : null;
  const changeHtml=v=>v==null?'—':`<span class="${v>0?'hc-up':v<0?'hc-down':''}">${v>0?'+':''}${v.toFixed(2)} 百分點</span>`;
  const render=threshold=>{
    dialog.querySelectorAll('[data-hc]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.hc===threshold)));
    const points=holderHistoryPoints(data,String(stockRow.ticker),threshold);
    const valid=points.filter(p=>p.value!=null);
    const content=dialog.querySelector('#holderChartContent');
    if(!valid.length){content.innerHTML='<p class="hc-note">此個股目前沒有可用的近兩個月持股資料，無法繪圖</p>';return;}
    const first=valid[0],last=valid[valid.length-1], tail=points[points.length-1];
    const low=Math.min(...valid.map(p=>p.value)),high=Math.max(...valid.map(p=>p.value));
    const pad=Math.max(1,(high-low)*.15),min=Math.max(0,low-pad),max=Math.min(100,high+pad);
    const x=p=>46+(p.time-points[0].time)/Math.max(86400000,points[points.length-1].time-points[0].time)*360;
    const y=p=>210-(p.value-min)/(max-min)*180;
    const segments=[];let segment=[];
    points.forEach((p,i)=>{if(p.value==null || (i && p.time-points[i-1].time>10*86400000)){if(segment.length)segments.push(segment);segment=[];}if(p.value!=null)segment.push(p);});
    if(segment.length)segments.push(segment);
    const paths=segments.map(s=>{const line=s.map((p,i)=>`${i?'L':'M'}${x(p).toFixed(2)},${y(p).toFixed(2)}`).join(' ');return `<path d="${line} L${x(s[s.length-1])},210 L${x(s[0])},210 Z" fill="var(--hc-blue)" opacity=".15"/><path d="${line}" fill="none" stroke="var(--hc-blue)" stroke-width="2.5"/>`;}).join('');
    const grid=Array.from({length:5},(_,i)=>{const value=min+(max-min)*i/4,py=210-i*45;return `<line x1="46" y1="${py}" x2="406" y2="${py}" stroke="var(--hc-line)"/><text x="40" y="${py+4}" text-anchor="end" fill="currentColor" font-size="12">${value.toFixed(1)}</text>`;}).join('');
    const ticks=points.map((p,i)=>`<text x="${x(p)}" y="230" transform="rotate(-45 ${x(p)} 230)" text-anchor="end" fill="currentColor" font-size="12">${p.date.slice(4,6)}/${p.date.slice(6)}</text>`).join('');
    content.innerHTML=`<div class="hc-latest">${last.value.toFixed(2)}%</div><div class="hc-note">${formatDate(last.date)}｜${threshold==='400'?'400 張':'千張'}以上持股比例</div><div class="hc-note">${formatDate(first.date)}～${formatDate(last.date)} 共 ${valid.length} 期｜期間增減 ${changeHtml(last.value-first.value)}</div>${tail.value==null?'<p class="hc-note">最新一期資料缺漏，上方顯示最後可用一期</p>':''}<svg viewBox="0 0 430 275" role="img" aria-label="近兩個月大戶持股比例折線圖，詳細數值見下方表格"><text x="46" y="17" fill="currentColor" font-size="12">持股比例 %</text>${grid}${paths}${points.map((p,i)=>p.value==null?'':`<circle cx="${x(p)}" cy="${y(p)}" r="4" fill="var(--hc-blue)"><title>${formatDate(p.date)} ${p.value.toFixed(2)}%</title></circle>`).join('')}${ticks}<circle id="holderChartMarker" r="6" fill="var(--hc-bg)" stroke="var(--hc-blue)" stroke-width="3"/></svg><div class="hc-inspect" aria-live="polite"></div><label class="hc-note" for="holderChartRange">滑動查看各期資料</label><input id="holderChartRange" type="range" min="0" max="${points.length-1}" value="${points.length-1}" step="1" ${points.length===1?'disabled':''}><div class="hc-table-wrap"><table><thead><tr><th scope="col">日期</th><th scope="col">持股比例</th><th scope="col">較前期增減</th></tr></thead><tbody>${points.map((p,i)=>`<tr><td>${formatDate(p.date)}</td><td>${p.value==null?'缺資料':p.value.toFixed(2)+'%'}</td><td>${changeHtml(delta(p,points[i-1]))}</td></tr>`).reverse().join('')}</tbody></table></div><p class="hc-note">每個點代表一個實際集保資料日，非每日資料<br>增減以百分點（ppt）表示；缺漏不補零，間隔超過 10 天不連線</p>`;
    const inspect=index=>{const p=points[index],marker=content.querySelector('#holderChartMarker');marker.style.display=p.value==null?'none':'';if(p.value!=null){marker.setAttribute('cx',x(p));marker.setAttribute('cy',y(p));}content.querySelector('.hc-inspect').innerHTML=`${formatDate(p.date)}　${p.value==null?'缺資料':p.value.toFixed(2)+'%'}　${changeHtml(delta(p,points[index-1]))}`;};
    const slider=content.querySelector('input');slider.oninput=()=>inspect(Number(slider.value));inspect(points.length-1);
  };
  dialog.querySelectorAll('[data-hc]').forEach(b=>b.onclick=()=>render(b.dataset.hc));
  render(initialThreshold==='1000'?'1000':'400');
  if(!dialog.open)dialog.showModal();
}

async function holders(force = false) {
  const d = await J(
    "./data/holders.json",
    { force }
  );

  if ($("#holderDate")) {
    $("#holderDate").textContent =
      d.date
        ? `${d.date}｜週六 15:00`
        : "週六 15:00";
  }

  const status = $("#holderStatus");

  if (status) {
    status.className =
      "status" +
      (d.complete ? "" : " warn");

    status.textContent =
      d.complete
        ? `比較 ${d.previous_date} → ${d.date}`
        : "需要兩期集保資料才能計算大戶增加";
  }

  const arr =
    d[st.hm]?.[st.hk] || [];

  const rows = $("#holderRows");

  if (!rows) return;

  if (!arr.length) {
    rows.innerHTML = emptyRow();
    return;
  }

  rows.innerHTML = arr
    .map(
      (x, i) => `
        <tr class="${
          x.week_change_pct < 0
            ? "negative-row"
            : ""
        }">
          <td>
            <button class="holder-open" data-holder-index="${i}" type="button" aria-label="查看 ${holderEscape(displayName(x))} 近兩個月大戶走勢">${stock(x, i + 1)}</button>

            <div class="mobile-meta">
              大戶比
              ${Number(
                x.ratio || 0
              ).toFixed(2)}%
            </div>
          </td>

          <td
            data-label="大戶增加"
            class="up"
          >
            +${Number(
              x.delta || 0
            ).toFixed(2)} 百分點
          </td>

          <td
            data-label="本週漲跌幅"
            class="${cl(
              x.week_change_pct
            )}"
          >
            ${pct(
              x.week_change_pct
            )}
          </td>

          <td data-label="大戶比率" class="holder-ratio">
            ${Number(
              x.ratio || 0
            ).toFixed(2)}%
          </td>
        </tr>
      `
    )
    .join("");
  holderChartStyle();
  rows.querySelectorAll('[data-holder-index]').forEach(button=>{
    button.onclick=event=>{event.stopPropagation();openHolderChart(d,arr[Number(button.dataset.holderIndex)],st.hk);};
  });
}

$$("[data-hm]").forEach(b => {
  b.onclick = () => {
    $$("[data-hm]").forEach(x =>
      x.classList.remove("active")
    );

    b.classList.add("active");
    st.hm = b.dataset.hm;

    holders();
  };
});

$$("[data-hk]").forEach(b => {
  b.onclick = () => {
    $$("[data-hk]").forEach(x =>
      x.classList.remove("active")
    );

    b.classList.add("active");
    st.hk = b.dataset.hk;

    holders();
  };
});

/* ----------------------------- AI 選股 ----------------------------- */

function ensureAiCriteria() {
  if ($("#aiCriteria")) return;

  const status = $("#aiStatus");

  if (!status) return;

  const box =
    document.createElement("div");

  box.id = "aiCriteria";
  box.className = "criteria";

  status.insertAdjacentElement(
    "afterend",
    box
  );
}

function aiFactorLabel(key) {
  const map = {
    foreign: "外資",
    trust: "投信",
    dealer: "自營商",
    holders: "大戶籌碼",
    volume_price: "量價",
    turnover: "當日成交熱度",
    turnover_5d: "近5日成交熱度"
  };

  return map[key] || key;
}

function renderAiCriteria(d) {
  ensureAiCriteria();

  const box = $("#aiCriteria");

  if (!box) return;

  const logic = d.logic || {};
  const factors = logic.factors || [];

  const dates =
    (
      logic.institutional_dates ||
      []
    ).join("、");

  const factorHtml =
    factors.length
      ? factors
          .map(
            x => `
              <span class="criterion">
                ${
                  x.label ||
                  aiFactorLabel(x.key)
                }
                ${Number(
                  x.weight_pct || 0
                ).toFixed(0)}%
              </span>
            `
          )
          .join("")
      : `
          <span class="criterion">
            外資 20%
          </span>

          <span class="criterion">
            投信 25%
          </span>

          <span class="criterion">
            自營商 10%
          </span>

          <span class="criterion">
            大戶籌碼 25%
          </span>

          <span class="criterion">
            量價 5%
          </span>

          <span class="criterion">
            成交熱度 15%
          </span>
        `;

  const details =
    logic.details || [];

  box.innerHTML = `
    <details>
      <summary
        style="
          cursor:pointer;
          list-style:none;
          display:flex;
          align-items:center;
          justify-content:space-between;
          gap:10px;
          font-size:12px;
          font-weight:800;
          color:var(--ink)
        "
      >
        <span>
          AI 選股邏輯｜
          ${
            d.mode === "sunday"
              ? "週日版"
              : "交易日版"
          }
        </span>

        <span
          style="
            font-size:10px;
            font-weight:600;
            color:var(--muted)
          "
        >
          點擊展開 ▾
        </span>
      </summary>

      <div
        style="
          margin-top:10px;
          padding-top:10px;
          border-top:1px solid var(--line)
        "
      >
        <p style="margin-top:0">
          股票池：
          ${
            logic.universe ||
            "自訂科技股"
          }
        </p>

        ${
          dates
            ? `
              <p>
                法人計算期間：
                ${dates}
              </p>
            `
            : ""
        }

        <div
          class="criteria-grid"
          style="margin-top:8px"
        >
          ${factorHtml}
        </div>

        ${
          details.length
            ? `
              <div
                style="
                  margin-top:10px;
                  padding-top:9px;
                  border-top:1px solid var(--line);
                  font-size:11px;
                  line-height:1.7;
                  color:var(--muted)
                "
              >
                ${details
                  .map(
                    (x, i) => `
                      <div
                        style="
                          margin-bottom:4px
                        "
                      >
                        ${i + 1}. ${x}
                      </div>
                    `
                  )
                  .join("")}
              </div>
            `
            : ""
        }
      </div>
    </details>
  `;

  const detail =
    box.querySelector("details");

  const hint =
    box.querySelector(
      "summary span:last-child"
    );

  if (detail && hint) {
    detail.addEventListener(
      "toggle",
      () => {
        hint.textContent =
          detail.open
            ? "收起 ▴"
            : "點擊展開 ▾";
      }
    );
  }
}

function aiFactorBreakdown(x) {
  const scores =
    x.factor_scores || {};

  const contributions =
    x.contributions || {};

  const keys =
    Object.keys(contributions);

  if (!keys.length) {
    return `
      <div class="empty">
        尚無因子拆解資料
      </div>
    `;
  }

  const rows = keys
    .map(key => ({
      key,
      label: aiFactorLabel(key),
      score: Number(
        scores[key] || 0
      ),
      contribution: Number(
        contributions[key] || 0
      )
    }))
    .sort(
      (a, b) =>
        b.contribution -
        a.contribution
    );

  return `
    <div
      style="
        margin-top:12px;
        padding-top:10px;
        border-top:1px solid var(--line)
      "
    >
      <div
        style="
          font-size:11px;
          font-weight:800;
          margin-bottom:7px
        "
      >
        因子分數拆解
      </div>

      ${rows
        .map(
          r => `
            <div
              style="
                display:grid;
                grid-template-columns:
                  minmax(88px,1fr)
                  64px
                  72px;
                gap:8px;
                align-items:center;
                padding:6px 0;
                border-bottom:
                  1px solid var(--line);
                font-size:11px
              "
            >
              <div>
                ${r.label}
              </div>

              <div
                style="
                  text-align:right;
                  color:var(--muted)
                "
              >
                ${r.score.toFixed(1)} 分
              </div>

              <div
                style="
                  text-align:right;
                  font-weight:800
                "
              >
                +${r.contribution.toFixed(1)}
              </div>
            </div>
          `
        )
        .join("")}

      <div
        style="
          margin-top:8px;
          font-size:10px;
          line-height:1.6;
          color:var(--muted)
        "
      >
        因子分數為同市場追蹤股的相對百分位分數，「貢獻」為因子分數 × 該因子權重
      </div>
    </div>
  `;
}

async function ai(force = false) {
  if (window.renderAiPortfolio) return window.renderAiPortfolio(force);
  const d = await J(
    "./data/ai_picks.json",
    { force }
  );

  const status = $("#aiStatus");

  if (status) {
    status.className =
      "status" +
      (d.complete ? "" : " warn");

    status.textContent =
      d.complete
        ? `${
            d.mode === "sunday"
              ? "週日版"
              : "交易日版"
          } · 資料完整 · ${
            d.logic?.version || ""
          }`
        : "部分來源尚未完整";
  }

  renderAiCriteria(d);

  const arr =
    d[st.aim] || [];

  const box = $("#aiCards");

  if (!box) return;

  if (!arr.length) {
    box.innerHTML = `
      <div class="card empty">
        目前沒有 AI 選股資料
      </div>
    `;

    return;
  }

  box.innerHTML = arr
    .map(
      (x, i) => `
        <div class="card aicard">
          <div class="aitop">
            <div>
              <div
                style="
                  font-size:10px;
                  color:var(--muted);
                  margin-bottom:5px
                "
              >
                #${i + 1}
              </div>

              ${stock(x)}

              <div
                style="
                  font-size:10px;
                  margin-top:6px
                "
                class="${cl(x.change_pct)}"
              >
                今日 ${pct(x.change_pct)}
              </div>
            </div>

            <div style="text-align:right">
              <div class="score">
                ${Number(
                  x.score || 0
                ).toFixed(1)}
              </div>

              <div
                style="
                  font-size:9px;
                  color:var(--muted);
                  margin-top:2px
                "
              >
                相對分數
              </div>
            </div>
          </div>

          <div class="tags">
            ${(x.tags || [])
              .map(
                t => `
                  <span class="tag">
                    ${t}
                  </span>
                `
              )
              .join("")}
          </div>

          <div class="reason">
            <div
              style="
                font-weight:800;
                color:var(--ink);
                margin-bottom:5px
              "
            >
              主要入選原因
            </div>

            <div>
              ${x.reason || "—"}
            </div>

            ${aiFactorBreakdown(x)}

            ${
              x.raw
                ? `
                  <div
                    style="
                      margin-top:10px;
                      padding-top:8px;
                      border-top:
                        1px solid var(--line);
                      font-size:10px;
                      line-height:1.7;
                      color:var(--muted)
                    "
                  >
                    ${
                      x.raw
                        .holder_delta_avg_ppt !==
                      undefined
                        ? `
                          <div>
                            大戶週增幅平均：
                            ${Number(
                              x.raw
                                .holder_delta_avg_ppt ||
                                0
                            ).toFixed(2)}
                            ppt
                          </div>
                        `
                        : ""
                    }

                    ${
                      x.raw
                        .volume_ratio_5d !==
                      undefined
                        ? `
                          <div>
                            5日量比：
                            ${Number(
                              x.raw
                                .volume_ratio_5d ||
                                0
                            ).toFixed(2)}x
                          </div>
                        `
                        : ""
                    }
                  </div>
                `
                : ""
            }

            <div
              style="
                margin-top:10px;
                font-size:10px;
                line-height:1.6;
                color:var(--muted)
              "
            >
              分數僅代表同市場追蹤股的相對強弱，不代表未來上漲機率
            </div>
          </div>
        </div>
      `
    )
    .join("");

  $$(".aicard").forEach(card => {
    card.onclick = () =>
      card.classList.toggle("open");
  });
}

$$("[data-aim]").forEach(b => {
  b.onclick = () => {
    $$("[data-aim]").forEach(x =>
      x.classList.remove("active")
    );

    b.classList.add("active");
    st.aim = b.dataset.aim;

    ai();
  };
});
/* ----------------------------- 市場熱力圖 ----------------------------- */
/*
 * 期間：
 * 當日 / 5日 / 10日 / 20日
 *
 * 權重：
 * 市值加權 / 權重上限
 *
 * 預設：
 * 當日 + 市值加權
 *
 * 市值加權：
 * 完全按照各公司 market_cap 比例
 *
 * 權重上限：
 * 依族群股票家數動態限制單一個股最高權重
 *
 * 1檔     100%
 * 2檔      65%
 * 3檔      50%
 * 4檔      40%
 * 5～6檔   35%
 * 7～9檔   30%
 * 10檔以上 25%
 */

let heatDetailData = null;
let heatDetailPromise = null;

const HEAT_PERIODS = [
  ["1", "當日"],
  ["5", "5日"],
  ["10", "10日"],
  ["20", "20日"]
];

const HEAT_WEIGHT_MODES = [
  ["market", "市值加權"],
  ["capped", "權重上限"]
];

function heatPeriodLabel(
  period = st.heatPeriod
) {
  return period === "1"
    ? "當日"
    : `近${period}日`;
}

function heatWeightModeLabel(
  mode = st.heatWeightMode
) {
  return mode === "capped"
    ? "權重上限"
    : "市值加權";
}

function heatLastNumber(values) {
  if (!Array.isArray(values)) {
    return null;
  }

  for (
    let i = values.length - 1;
    i >= 0;
    i -= 1
  ) {
    const value = values[i];

    if (
      value === null ||
      value === undefined ||
      value === ""
    ) {
      continue;
    }

    const n = Number(value);

    if (Number.isFinite(n)) {
      return n;
    }
  }

  return null;
}

function heatValidNumber(value) {
  if (
    value === null ||
    value === undefined ||
    value === ""
  ) {
    return null;
  }

  const n = Number(value);

  return Number.isFinite(n)
    ? n
    : null;
}

async function loadHeatDetail(
  force = false
) {
  if (!force && heatDetailData) {
    return heatDetailData;
  }

  if (heatDetailPromise) {
    return heatDetailPromise;
  }

  heatDetailPromise = J(
    "./data/stock_detail.json",
    { force }
  )
    .then(data => {
      if (
        data &&
        typeof data === "object" &&
        Object.keys(data).length
      ) {
        heatDetailData = data;
      }

      return heatDetailData || {};
    })
    .finally(() => {
      heatDetailPromise = null;
    });

  return heatDetailPromise;
}

/* -------------------- 權重計算 -------------------- */

function heatWeightCap(n) {
  if (n <= 1) return 1;
  if (n === 2) return 0.65;
  if (n === 3) return 0.50;
  if (n === 4) return 0.40;
  if (n <= 6) return 0.35;
  if (n <= 9) return 0.30;

  return 0.25;
}

/*
 * 原始市值加權
 * 不做任何 cap
 */

function heatMarketWeights(items) {
  const valid = items.filter(
    x =>
      Number.isFinite(x.cap) &&
      x.cap > 0
  );

  const out = new Map();

  const sum = valid.reduce(
    (total, x) =>
      total + x.cap,
    0
  );

  if (!(sum > 0)) {
    return out;
  }

  valid.forEach(x => {
    out.set(
      x.ticker,
      x.cap / sum
    );
  });

  return out;
}

/*
 * 權重上限模式
 *
 * 超過 cap 的股票先固定在 cap
 * 剩餘權重依其餘股票市值重新分配
 * 持續重算直到沒有股票超過 cap
 */

function heatCappedWeights(items) {
  const valid = items.filter(
    x =>
      Number.isFinite(x.cap) &&
      x.cap > 0
  );

  const out = new Map();

  if (!valid.length) {
    return out;
  }

  const limit =
    heatWeightCap(valid.length);

  let rest = [...valid];
  let left = 1;

  while (
    rest.length &&
    left > 1e-12
  ) {
    const sum = rest.reduce(
      (total, x) =>
        total + x.cap,
      0
    );

    if (!(sum > 0)) {
      const w =
        left / rest.length;

      rest.forEach(x =>
        out.set(
          x.ticker,
          w
        )
      );

      break;
    }

    const over = rest.filter(
      x =>
        (
          left *
          x.cap /
          sum
        ) >
        limit +
        1e-12
    );

    if (!over.length) {
      rest.forEach(x =>
        out.set(
          x.ticker,
          left *
          x.cap /
          sum
        )
      );

      break;
    }

    over.forEach(x =>
      out.set(
        x.ticker,
        limit
      )
    );

    left -=
      limit *
      over.length;

    rest = rest.filter(
      x => !over.includes(x)
    );
  }

  return out;
}

/* -------------------- 個股期間漲跌幅 -------------------- */

function heatStockReturn(
  stock,
  period = st.heatPeriod
) {
  if (!stock) return null;

  if (period === "1") {
    return heatValidNumber(
      stock.change_pct
    );
  }

  const ticker =
    String(stock.ticker || "");

  const detail =
    heatDetailData?.stocks?.[
      ticker
    ];

  if (!detail) return null;

  const values =
    detail
      .returns_by_period?.[
        period
      ] ||
    (
      period === "5"
        ? detail.returns
        : null
    );

  return heatLastNumber(values);
}

/* -------------------- 族群期間漲跌幅 -------------------- */

function heatSectorReturn(
  sector,
  period = st.heatPeriod,
  weightMode = st.heatWeightMode
) {
  // Compare the same basket as the orange chart line, not closing market caps
  // reweighted after the move. Intraday, capped and filtered baskets are local.
  if (weightMode === "market" && ["5", "10", "20"].includes(String(period))) {
    const history = heatDetailData?.sectors?.[sector?.name];
    const members = history?.member_tickers;
    const values = history?.returns_by_period?.[period];
    if (Array.isArray(members) && members.length === sector?.stocks?.length &&
        sector.stocks.every(stock => members.includes(String(stock.ticker))) &&
        Array.isArray(values) && values.length === Number(period)) {
      return heatValidNumber(values.at(-1));
    }
  }
  const usable =
    (sector?.stocks || [])
      .map(stock => ({
        ticker:
          String(
            stock.ticker || ""
          ),

        cap:
          Number(
            stock.market_cap
          ),

        value:
          heatStockReturn(
            stock,
            period
          )
      }))
      .filter(
        x =>
          x.ticker &&
          Number.isFinite(x.cap) &&
          x.cap > 0 &&
          x.value !== null &&
          Number.isFinite(x.value)
      );

  if (!usable.length) {
    return null;
  }

  const weights =
    weightMode === "capped"
      ? heatCappedWeights(
          usable
        )
      : heatMarketWeights(
          usable
        );

  let total = 0;
  let used = 0;

  usable.forEach(x => {
    const w =
      Number(
        weights.get(x.ticker)
      );

    if (
      !Number.isFinite(w) ||
      w <= 0
    ) {
      return;
    }

    total +=
      x.value * w;

    used += w;
  });

  return used > 0
    ? total / used
    : null;
}

/* -------------------- 大盤／OTC 同期漲跌幅 -------------------- */

/*
 * 當日：
 * 優先使用 heatmap.json 的盤中即時指數
 *
 * 5 / 10 / 20 日：
 * 若後端提供對應期間基準價，
 * 使用最新指數直接計算
 *
 * 若沒有基準價：
 * 使用原本歷史報酬率資料
 *
 * 不使用昨天的當日漲跌幅冒充盤中數字
 */

function heatBenchmarkReturn(
  period = st.heatPeriod,
  market = "twse"
) {
  const live =
    cache.heat?.indices?.[market];

  const benchmark =
    heatDetailData?.benchmark;

  const history =
    market === "twse"
      ? benchmark
      : (
          heatDetailData?.tpex_benchmark ||
          heatDetailData?.otc_benchmark ||
          heatDetailData?.benchmark_tpex
        );

  if (period === "1") {
    return heatValidNumber(
      live?.change_pct
    );
  }

  const livePrice =
    heatValidNumber(
      live?.price ??
      live?.index ??
      live?.value
    );

  const basePrice =
    heatValidNumber(
      history?.base_prices?.[period]
    );

  if (
    livePrice !== null &&
    livePrice > 0 &&
    basePrice !== null &&
    basePrice > 0
  ) {
    return (
      livePrice / basePrice - 1
    ) * 100;
  }

  const values =
    history
      ?.returns_by_period?.[
        period
      ] ||
    (
      period === "5"
        ? history?.returns
        : null
    );

  return heatLastNumber(values);
}

/* -------------------- 期間顏色 -------------------- */

function heatPeriodThresholds(
  period = st.heatPeriod
) {
  if (period === "1") {
    return [0.5, 1, 2, 3];
  }

  if (period === "5") {
    return [1, 2.5, 5, 8];
  }

  if (period === "10") {
    return [2, 5, 10, 15];
  }

  return [3, 7, 14, 22];
}

function heatPeriodClass(
  value,
  period = st.heatPeriod
) {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(
      Number(value)
    )
  ) {
    return "gray";
  }

  const n = Number(value);
  const a = Math.abs(n);

  const t =
    heatPeriodThresholds(
      period
    );

  const level =
    a >= t[3]
      ? 4
      : a >= t[2]
        ? 3
        : a >= t[1]
          ? 2
          : 1;

  return n >= 0
    ? `r${level}`
    : `g${level}`;
}

/* -------------------- 熱力圖控制列 -------------------- */

function ensureHeatPeriodUi() {
  const grid =
    $("#heatGrid");

  if (!grid) return;

  let wrap =
    $("#heatPeriodWrap");

  if (!wrap) {
    wrap =
      document.createElement(
        "div"
      );

    wrap.id =
      "heatPeriodWrap";

    wrap.className =
      "heat-period-wrap";

    wrap.innerHTML = `
      <div class="heat-control-row">

        <div
          class="heat-period-tabs"
          role="tablist"
          aria-label="熱力圖期間"
        >
          ${HEAT_PERIODS
            .map(
              ([key, label]) => `
                <button
                  type="button"
                  class="heat-period-btn"
                  data-heat-period="${key}"
                >
                  ${label}
                </button>
              `
            )
            .join("")}
        </div>

        <div
          class="heat-weight-tabs"
          role="tablist"
          aria-label="熱力圖權重模式"
        >
          ${HEAT_WEIGHT_MODES
            .map(
              ([key, label]) => `
                <button
                  type="button"
                  class="heat-weight-btn"
                  data-heat-weight="${key}"
                >
                  ${label}
                </button>
              `
            )
            .join("")}
        </div>

      </div>

      <div class="heat-period-meta">
        <span
          id="heatWeightDescription"
        ></span>

        <span
          id="heatPeriodBenchmark"
          class="heat-period-benchmark"
        ></span>
      </div>
    `;

    grid.parentNode.insertBefore(
      wrap,
      grid
    );

    wrap.addEventListener(
      "click",
      async event => {

        /* ---------- 期間切換 ---------- */

        const periodButton =
          event.target.closest(
            "[data-heat-period]"
          );

        if (periodButton) {
          const next =
            String(
              periodButton
                .dataset
                .heatPeriod ||
              "1"
            );

          if (
            !HEAT_PERIODS.some(
              ([key]) =>
                key === next
            )
          ) {
            return;
          }

          if (
            next ===
            st.heatPeriod
          ) {
            return;
          }

          st.heatPeriod = next;

          if (
            next !== "1" &&
            !heatDetailData
          ) {
            await loadHeatDetail(
              false
            );
          }

          renderHeat(
            cache.heat || {}
          );

          window.dispatchEvent(
            new CustomEvent(
              "heatmap:period-changed",
              {
                detail: {
                  period:
                    st.heatPeriod,

                  label:
                    heatPeriodLabel(),

                  weightMode:
                    st.heatWeightMode
                }
              }
            )
          );

          return;
        }

        /* ---------- 權重模式切換 ---------- */

        const weightButton =
          event.target.closest(
            "[data-heat-weight]"
          );

        if (weightButton) {
          const nextMode =
            String(
              weightButton
                .dataset
                .heatWeight ||
              "market"
            );

          if (
            !HEAT_WEIGHT_MODES.some(
              ([key]) =>
                key === nextMode
            )
          ) {
            return;
          }

          if (
            nextMode ===
            st.heatWeightMode
          ) {
            return;
          }

          st.heatWeightMode =
            nextMode;

          renderHeat(
            cache.heat || {}
          );

          window.dispatchEvent(
            new CustomEvent(
              "heatmap:weight-changed",
              {
                detail: {
                  period:
                    st.heatPeriod,

                  weightMode:
                    st.heatWeightMode,

                  label:
                    heatWeightModeLabel()
                }
              }
            )
          );
        }
      }
    );
  }

  wrap
    .querySelectorAll(
      "[data-heat-period]"
    )
    .forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset
          .heatPeriod ===
          st.heatPeriod
      );
    });

  wrap
    .querySelectorAll(
      "[data-heat-weight]"
    )
    .forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset
          .heatWeight ===
          st.heatWeightMode
      );
    });

  const description =
    $("#heatWeightDescription");

  if (description) {
    description.textContent =
      st.heatWeightMode ===
      "capped"
        ? "權重上限｜依族群家數限制單一個股最高權重"
        : "市值加權｜完全依公司實際市值占比計算";
  }

  const benchmark =
    $("#heatPeriodBenchmark");

  if (benchmark) {
    const twse =
      heatBenchmarkReturn(
        st.heatPeriod,
        "twse"
      );

    const tpex =
      heatBenchmarkReturn(
        st.heatPeriod,
        "tpex"
      );

    const color = value =>
      value === null
        ? ""
        : value > 0
          ? "up"
          : value < 0
            ? "down"
            : "";

    benchmark.innerHTML = `
      <span>
        大盤${heatPeriodLabel()}漲幅

        <strong class="${color(twse)}">
          ${pct(twse)}
        </strong>
      </span>

      <span style="margin-left:12px">
        OTC${heatPeriodLabel()}漲幅

        <strong class="${color(tpex)}">
          ${pct(tpex)}
        </strong>
      </span>
    `;
  }
}

/* -------------------- 展開族群個股 -------------------- */

function heatDetail(
  sec,
  sectorValue
) {
  const period =
    st.heatPeriod;

  const stocks =
    [...(sec.stocks || [])]
      .map(stock => ({
        ...stock,

        _periodReturn:
          heatStockReturn(
            stock,
            period
          )
      }))
      .sort((a, b) => {
        const av =
          a._periodReturn !== null &&
          Number.isFinite(
            Number(
              a._periodReturn
            )
          )
            ? Number(
                a._periodReturn
              )
            : -999999;

        const bv =
          b._periodReturn !== null &&
          Number.isFinite(
            Number(
              b._periodReturn
            )
          )
            ? Number(
                b._periodReturn
              )
            : -999999;

        return bv - av;
      });

  return `
    <div
      class="heat-detail"
      data-sector="${sec.name}"
    >
      <div class="heat-detail-head">

        <b>
          ${sec.name}

          <span
            class="${cl(
              sectorValue
            )}"
          >
            ${pct(
              sectorValue
            )}
          </span>
        </b>

        <span>
          ${stocks.length} 檔｜
          依${heatPeriodLabel(
            period
          )}漲跌幅排序｜
          ${heatWeightModeLabel()}
        </span>

      </div>

      <div class="heat-stock-list">

        ${stocks
          .map(
            x => `
              <div
                class="heat-stock"
                data-ticker="${x.ticker}"
                data-sector="${sec.name}"
                data-period-return="${
                  x._periodReturn !== null &&
                  Number.isFinite(
                    Number(
                      x._periodReturn
                    )
                  )
                    ? x._periodReturn
                    : ""
                }"
              >
                <div>
                  <span class="n">
                    ${displayName(x)}
                  </span>
                  ${(x.tags || []).includes("光通封測") ? '<span style="display:inline-block;font-size:11px;font-weight:700;padding:2px 6px;border-radius:6px;background:rgba(37,99,235,.12);color:#3b82f6;margin-left:4px">光通封測</span>' : ""}

                  <span class="t">
                    ${x.ticker}
                  </span>
                </div>

                <span
                  class="v ${
                    x._periodReturn === null
                      ? ""
                      : cl(x._periodReturn)
                  }"
                >
                  ${pct(
                    x._periodReturn
                  )}
                </span>
              </div>
            `
          )
          .join("")}

      </div>
    </div>
  `;
}

/* 多期間表格：使用原本 heatSectorReturn 與市值權重公式 */
let heatTableSort = { key:"1", desc:true };
function heatTableStyles(){
  if(document.getElementById("heat-table-style"))return;
  const stl=document.createElement("style"); stl.id="heat-table-style";
  stl.textContent=`
  /* 族群行情表：參考窄行距、等寬報酬欄、固定左欄，保留網站自身色系 */
  #heatGrid.heat-sector-table-mode{display:block!important;width:100%;min-width:0}
  #heatGrid .heat-table-scroll{width:100%;max-width:100%;overflow-x:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:3px}
  #heatGrid .heat-sector-table{border-collapse:separate;border-spacing:0;table-layout:fixed;width:max-content;min-width:100%;background:var(--card);color:var(--ink)}
  #heatGrid .heat-sector-table col.heat-col-sector{width:155px}
  #heatGrid .heat-sector-table col.heat-col-count{width:48px}
  #heatGrid .heat-sector-table col.heat-col-return{width:77px}
  #heatGrid .heat-sector-table thead{display:table-header-group!important}
  #heatGrid .heat-sector-table tbody{display:table-row-group!important}
  #heatGrid .heat-sector-table tr{display:table-row!important}
  #heatGrid .heat-sector-table th,#heatGrid .heat-sector-table td{display:table-cell!important;float:none!important;box-sizing:border-box;height:40px!important;min-height:0!important;padding:5px 8px!important;border:0;border-right:1px solid var(--line);border-bottom:1px solid var(--line);white-space:nowrap;line-height:1.25!important;font-size:13px!important;font-weight:400!important;vertical-align:middle;letter-spacing:0!important}
  #heatGrid .heat-sector-table th{background:var(--soft);font-weight:500!important;text-align:right;position:sticky!important;top:0;z-index:2}
  #heatGrid .heat-sector-table th:first-child,#heatGrid .heat-sector-table td:first-child{text-align:left;position:sticky!important;left:0;z-index:3;background:var(--card)}
  #heatGrid .heat-sector-table th:first-child{z-index:4;background:var(--soft)}
  #heatGrid .heat-sector-table tbody tr:nth-child(even):not(.heat-table-detail) td:first-child{background:var(--soft)}
  #heatGrid .heat-sector-table td:nth-child(n+2){text-align:right;font-variant-numeric:tabular-nums}
  #heatGrid .heat-sector-table td::before{display:none!important}
  #heatGrid .heat-sector-table .heat-sort{display:block!important;width:100%;border:0!important;background:transparent!important;color:inherit!important;font:inherit!important;font-weight:500!important;cursor:pointer;padding:0!important;white-space:nowrap;text-align:inherit;line-height:1.2!important}
  #heatGrid .heat-sector-table .heat-table-open{display:block!important;width:100%;border:0!important;background:transparent!important;color:var(--ink)!important;font:inherit!important;font-weight:450!important;cursor:pointer;text-align:left;padding:0!important;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.3!important}
  /* 展開區塊維持原本字級及行距，只修正橫向位置 */
  #heatGrid .heat-sector-table .heat-table-detail td{padding:0!important;white-space:normal!important;position:static!important;left:auto!important;z-index:auto!important;background:var(--card)!important;height:auto!important;vertical-align:top!important}
  #heatGrid .heat-sector-table .heat-table-detail .heat-detail{display:block!important;width:var(--heat-detail-viewport,100%);max-width:var(--heat-detail-viewport,100%);min-width:0!important;box-sizing:border-box!important;margin:0!important;overflow:hidden!important;grid-column:auto!important}
  #heatGrid .heat-sector-table .heat-table-detail .heat-stock-list{min-width:0!important;max-width:100%!important}
  #heatGrid .heat-sector-table .heat-table-detail .heat-stock{min-width:0!important;max-width:100%!important;box-sizing:border-box!important}
  /* iOS Safari 會對寬表格內的展開文字做自動放大；只在展開明細取消自動放大 */
  #heatGrid .heat-sector-table .heat-table-detail .heat-detail,
  #heatGrid .heat-sector-table .heat-table-detail .heat-detail *{
    -webkit-text-size-adjust:100%!important;
    text-size-adjust:100%!important;
  }
  /* 手機個股列：左側名稱與標籤，右側漲跌幅固定對齊 */
  @media(max-width:720px){
    #heatGrid .heat-sector-table .heat-table-detail .heat-detail{padding:8px!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-stock-list{display:grid!important;grid-template-columns:minmax(0,1fr)!important;gap:5px!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-stock{display:flex!important;align-items:center!important;justify-content:space-between!important;gap:8px!important;padding:6px 8px!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-stock>div{flex:1 1 auto!important;min-width:0!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-stock>.v{flex:0 0 auto!important;margin-left:auto!important;white-space:nowrap!important;text-align:right!important;font-variant-numeric:tabular-nums!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-detail-head{flex-wrap:wrap!important}
    /* 原始 styles.css 字級：名稱 12px、代號 9px、漲跌幅 12px；不受表格 td 字級影響 */
    #heatGrid .heat-sector-table .heat-table-detail .heat-stock .n{font-size:12px!important;font-weight:700!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-stock .t{font-size:9px!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-stock .v{font-size:12px!important;font-weight:800!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-detail-head b{font-size:15px!important}
    #heatGrid .heat-sector-table .heat-table-detail .heat-detail-head span{font-size:11px!important}
  }
  #heatGrid .heat-sector-table .heat-table-cell.up{background:rgba(220,38,38,.15);color:var(--up,#dc2626);font-weight:450!important}
  #heatGrid .heat-sector-table .heat-table-cell.down{background:rgba(5,150,105,.16);color:var(--down,#059669);font-weight:450!important}
  #heatGrid .heat-table-hint{display:none!important}
  /* 台積電單一成分族群：視覺上比照 OTC 基準線，不改數值或排序 */
  #heatGrid .heat-sector-table tr.heat-tsmc-benchmark td{background:var(--soft)!important;color:#2879d0!important;font-weight:600!important;border-top:2px solid #5b95e8!important;border-bottom:2px solid #5b95e8!important}
  html[data-theme="dark"] #heatGrid .heat-sector-table tr.heat-tsmc-benchmark td{color:#79baff!important}
  #heatGrid .heat-sector-table tr.heat-tsmc-benchmark td:first-child{position:sticky!important;left:0!important;z-index:3!important}
  #heatGrid .heat-sector-table tr.heat-tsmc-benchmark .heat-table-open{color:inherit!important;font-weight:600!important}
  #heatGrid .heat-sector-table tr.heat-otc-benchmark td{background:var(--soft)!important;color:#2879d0!important;font-weight:600!important;border-top:2px solid #5b95e8!important;border-bottom:2px solid #5b95e8!important}
  html[data-theme="dark"] #heatGrid .heat-sector-table tr.heat-otc-benchmark td{color:#79baff!important}
  #heatGrid .heat-sector-table tr.heat-otc-benchmark td:first-child{position:sticky!important;left:0!important;z-index:3!important}
  #heatGrid .heat-sector-table tr.heat-otc-benchmark td.heat-otc-selected{color:#5b95e8!important}
  #heatGrid .heat-sector-table .heat-sort[aria-pressed="true"]{color:#4b8fef!important}
  /* 期間按鈕已由多欄表格取代，權重切換仍保留 */
  #heatPeriodWrap .heat-period-tabs{display:none!important}
  #heatPeriodWrap .heat-control-row{display:block!important}
  #heatPeriodWrap .heat-weight-tabs{width:100%}
  @media(max-width:720px){
    #heatGrid .heat-sector-table th,#heatGrid .heat-sector-table td{height:38px!important;padding:5px 6px!important;font-size:12px!important}
    #heatGrid .heat-sector-table col.heat-col-sector{width:142px}
    #heatGrid .heat-sector-table col.heat-col-count{width:44px}
    #heatGrid .heat-sector-table col.heat-col-return{width:73px}
  }
  `;
  document.head.appendChild(stl);
}
/* 昨日漲幅：以最近已完成的交易日收盤價計算，不以日曆昨天判斷。
   優先使用 stock_detail 快照，缺漏才併發查日K；整批完成才重繪一次，避免數值逐列跳動。 */
const heatYesterdayCache = new Map();
const heatYesterdayFailures = new Map();
let heatYesterdayLoading = false;
let heatYesterdayLoadedDate = "";
let heatYesterdayRetryTimer = null;
function heatTaiwanDate(){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const get=k=>parts.find(p=>p.type===k).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function heatDateIso(value){
  const v=String(value??"").trim();
  if(/^\d{8}$/.test(v))return `${v.slice(0,4)}-${v.slice(4,6)}-${v.slice(6,8)}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(v)?v:null;
}
function heatYesterdayFromBars(bars,today){
  const rows=(bars||[]).map(b=>({time:heatDateIso(b.time??b.date),close:heatValidNumber(b.close)}))
    .filter(b=>b.time&&b.time<today).sort((a,b)=>a.time.localeCompare(b.time));
  if(rows.length<2)return null;
  // 最後兩個「已完成」交易日，缺價不跨越跳算兩日報酬。
  const previous=rows[rows.length-2].close,close=rows[rows.length-1].close;
  return previous!==null&&previous>0&&close!==null&&close>0?(close/previous-1)*100:null;
}
function heatYesterdayBulk(stock,today){
  const ticker=String(stock?.ticker||"");
  const detail=heatDetailData?.stocks?.[ticker];
  const dates=heatDetailData?.dates_by_period?.["20"],prices=detail?.prices;
  const asOf=heatDateIso(heatDetailData?.as_of_date);
  if(!asOf||asOf>today||!Array.isArray(dates)||!Array.isArray(prices)||dates.length!==prices.length)return null;
  // 排除陳舊快照；週一允許週五，連假留十日緩衝。
  const age=(Date.parse(today+"T00:00:00Z")-Date.parse(asOf+"T00:00:00Z"))/86400000;
  if(!Number.isFinite(age)||age>10||heatDateIso(dates[dates.length-1])!==asOf)return null;
  return heatYesterdayFromBars(dates.map((time,i)=>({time,close:prices[i]})),today);
}
function heatYesterdayStock(stock){
  const today=heatTaiwanDate();
  const bulk=heatYesterdayBulk(stock,today);
  if(bulk!==null)return bulk;
  if(heatYesterdayLoadedDate!==today)return null;
  const cached=heatYesterdayCache.get(String(stock?.ticker||""));
  return cached===undefined?null:cached;
}
async function heatLoadYesterday(sectors){
  const today=heatTaiwanDate();
  if(heatYesterdayLoading)return;
  if(heatYesterdayLoadedDate!==today){
    heatYesterdayCache.clear();heatYesterdayFailures.clear();heatYesterdayLoadedDate=today;
    clearTimeout(heatYesterdayRetryTimer);heatYesterdayRetryTimer=null;
  }
  const stocks=new Map(sectors.flatMap(sec=>(sec.stocks||[]).map(x=>[String(x.ticker||""),x])));
  const tickers=[...stocks.keys()].filter(t=>{
    const failure=heatYesterdayFailures.get(t);
    return t&&heatYesterdayBulk(stocks.get(t),today)===null&&!heatYesterdayCache.has(t)&&
      (!failure||(failure.attempts<3&&Date.now()>=failure.retryAt));
  });
  if(!tickers.length)return;
  heatYesterdayLoading=true;
  let next=0;
  const worker=async()=>{
    while(next<tickers.length){
      const ticker=tickers[next++];
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),8000);
      try{
        const response=await fetch("./data/daily_k/"+encodeURIComponent(ticker)+".json?v="+today,{cache:heatYesterdayFailures.has(ticker)?"reload":"force-cache",signal:controller.signal});
        if(!response.ok)throw new Error("HTTP "+response.status);
        const data=await response.json();
        const value=heatYesterdayFromBars(Array.isArray(data.bars)?data.bars:[],today);
        if(value===null)throw new Error("缺少前兩個交易日收盤價");
        if(today===heatTaiwanDate()){
          heatYesterdayCache.set(ticker,value);heatYesterdayFailures.delete(ticker);
        }
      }catch(e){
        const attempts=(heatYesterdayFailures.get(ticker)?.attempts||0)+1;
        heatYesterdayFailures.set(ticker,{attempts,retryAt:Date.now()+15000});
        console.debug("昨日K線無法取得",ticker,e);
      }finally{clearTimeout(timeout);}
    }
  };
  try{await Promise.all(Array.from({length:Math.min(12,tickers.length)},worker));}
  finally{
    heatYesterdayLoading=false;
    // 待所有缺漏股票嘗試完成後一次更新；不再每完成一檔就重建整張表。
    if(cache.heat&&document.querySelector("#heatGrid")&&
       (!window.getHeatmapDisplayMode||window.getHeatmapDisplayMode()==="price"))renderHeat(cache.heat);
    const pending=[...heatYesterdayFailures.values()].filter(x=>x.attempts<3);
    if(pending.length&&heatYesterdayRetryTimer===null){
      heatYesterdayRetryTimer=setTimeout(()=>{
        heatYesterdayRetryTimer=null;
        if(cache.heat)void heatLoadYesterday(cache.heat.sectors||[]);
      },Math.max(0,Math.min(...pending.map(x=>x.retryAt))-Date.now()));
    }
  }
}
function heatYesterdaySector(sec){
  const eligible=(sec?.stocks||[]).map(x=>({ticker:String(x.ticker||""),cap:Number(x.market_cap),value:heatYesterdayStock(x)}))
    .filter(x=>x.ticker&&Number.isFinite(x.cap)&&x.cap>0);
  if(!eligible.length)return null;
  // 載入時不公開部分成分股計算的族群漲幅，避免數值看似已完整卻持續變化。
  if(heatYesterdayLoading&&eligible.some(x=>x.value===null))return null;
  const stocks=eligible.filter(x=>x.value!==null);
  if(!stocks.length)return null;
  const weights=st.heatWeightMode==="capped"?heatCappedWeights(stocks):heatMarketWeights(stocks);
  let total=0,used=0;
  stocks.forEach(x=>{const w=Number(weights.get(x.ticker));if(Number.isFinite(w)&&w>0){total+=x.value*w;used+=w;}});
  return used>0?total/used:null;
}
/* OTC 基準：當日與多日沿用站內指數計算；昨日取已完成的兩根日收盤 */
function heatOtcReturn(period){
  if(period!=="yesterday")return heatBenchmarkReturn(period,"tpex");
  const history=heatDetailData?.tpex_benchmark||heatDetailData?.otc_benchmark||heatDetailData?.benchmark_tpex;
  const dates=history?.price_dates,prices=history?.close_prices;
  if(!Array.isArray(dates)||!Array.isArray(prices)||dates.length!==prices.length)return null;
  const today=heatTaiwanDate().replace(/-/g,"");
  const rows=dates.map((date,i)=>({date:String(date).replace(/[^0-9]/g,""),close:heatValidNumber(prices[i])}))
    .filter(x=>x.date.length===8&&x.date<today&&x.close!==null&&x.close>0)
    .sort((a,b)=>a.date.localeCompare(b.date));
  if(rows.length<2)return null;
  return (rows[rows.length-1].close/rows[rows.length-2].close-1)*100;
}
function heatTablePct(value){
  if(value===null||value===undefined||!Number.isFinite(Number(value)))return "—";
  const n=Number(value);return (n>0?"+":"")+n.toFixed(1)+"%";
}
function renderHeatTable(box,sectors,d){
  heatTableStyles();box.classList.add("heat-sector-table-mode");
  const periods=["1","yesterday","5","10","20"];
  const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const metric=(x,key)=>key==="name"?x.name:key==="count"?(x.stocks?.length||0):key==="yesterday"?heatYesterdaySector(x):heatSectorReturn(x,key,st.heatWeightMode);
  const key=heatTableSort.key;
  const sorted=[...sectors];
  if(!key){
    const order=new Map((d?.sectors||[]).map((x,i)=>[x.name,i]));
    sorted.sort((a,b)=>(order.get(a.name)??9999)-(order.get(b.name)??9999));
  }
  if(key)sorted.sort((a,b)=>{
    const av=metric(a,key),bv=metric(b,key);
    if(av===null||av===undefined||!Number.isFinite(Number(av))&&key!=="name")return bv===null||bv===undefined?0:1;
    if(bv===null||bv===undefined||!Number.isFinite(Number(bv))&&key!=="name")return -1;
    const diff=key==="name"?String(av).localeCompare(String(bv),"zh-Hant"):Number(av)-Number(bv);
    return (heatTableSort.desc?-diff:diff)||a.name.localeCompare(b.name,"zh-Hant");
  });
  const head=(k,label)=>`<button type="button" class="heat-sort" data-heat-sort="${k}" aria-pressed="${key===k}" aria-label="按${label}排序">${label}${key===k?(heatTableSort.desc?" ▼":" ▲"):""}</button>`;
  const baseline=periods.includes(key)?heatOtcReturn(key):null;
  const baselineValid=baseline!==null&&baseline!==undefined&&Number.isFinite(Number(baseline));
  let inserted=false;
  const otcRow=()=>`<tr class="heat-otc-benchmark"><td>OTC 基準線</td><td>—</td>${periods.map(k=>{
    const v=heatOtcReturn(k);return `<td class="${k===key?"heat-otc-selected":""}">${v===null?"—":heatTablePct(v)}</td>`;
  }).join("")}</tr>`;
  const row=(x)=>`<tr class="${(x.stocks||[]).some(stock=>String(stock.ticker)==="2330") && (x.stocks||[]).length===1?"heat-tsmc-benchmark":""}"><td><button type="button" class="heat-table-open" data-sec="${esc(x.name)}" aria-expanded="${st.openSector===x.name}">${esc(x.name)} <span aria-hidden="true">${st.openSector===x.name?"▴":"▾"}</span></button></td>
  <td>${x.stocks?.length||0}</td>
  ${periods.map(k=>{const v=metric(x,k);return `<td class="heat-table-cell ${v===null?"":cl(v)}">${heatTablePct(v)}</td>`;}).join("")}
  </tr>${st.openSector===x.name?`<tr class="heat-table-detail"><td colspan="7">${heatDetail(x,heatSectorReturn(x,st.heatPeriod,st.heatWeightMode))}</td></tr>`:""}`;
  let rows="";
  for(const x of sorted){
    const v=key?metric(x,key):null;
    if(!inserted&&baselineValid&&key&&(
      v===null||v===undefined||!Number.isFinite(Number(v))||
      (heatTableSort.desc?Number(v)<baseline:Number(v)>baseline)
    )){rows+=otcRow();inserted=true;}
    rows+=row(x);
  }
  if(baselineValid&&!inserted)rows+=otcRow();
  const previousScrollLeft=box.querySelector(".heat-table-scroll")?.scrollLeft ?? 0;
  box.innerHTML=`<div class="heat-table-scroll"><table class="heat-sector-table"><colgroup><col class="heat-col-sector"><col class="heat-col-count">${periods.map(()=>`<col class="heat-col-return">`).join("")}</colgroup><thead><tr>
  <th>${head("name","族群")}</th><th>${head("count","檔數")}</th>
  ${periods.map(k=>`<th>${head(k,({"1":"當日","yesterday":"昨日","5":"5日","10":"10日","20":"20日"})[k])}</th>`).join("")}
  </tr></thead><tbody>${rows}</tbody></table></div>`;
  const newScroll=box.querySelector(".heat-table-scroll");
  if(newScroll){
    // 使用容器可視寬度，而不是整張表格的 scrollWidth
    newScroll.style.setProperty("--heat-detail-viewport",newScroll.clientWidth+"px");
    newScroll.scrollLeft=previousScrollLeft;
    // colspan=7 的明細原本跟著整張表格的左緣，橫向滑動後會被裁掉。
    // 只將展開內容平移至可視區，不改表格欄位、排序及文字尺寸。
    const detail=newScroll.querySelector(".heat-table-detail .heat-detail");
    if(detail){
      const syncDetail=()=>{
        detail.style.transform=`translate3d(${newScroll.scrollLeft}px,0,0)`;
      };
      syncDetail();
      newScroll.addEventListener("scroll",syncDetail,{passive:true});
    }
  }
  box.querySelectorAll("[data-heat-sort]").forEach(b=>b.onclick=()=>{
    const k=b.dataset.heatSort;
    if(heatTableSort.key!==k){heatTableSort.key=k;heatTableSort.desc=true;}
    else if(heatTableSort.desc){heatTableSort.desc=false;}
    else{heatTableSort.key=null;heatTableSort.desc=true;}
    renderHeat(d);
  });
  box.querySelectorAll(".heat-table-open").forEach(b=>b.onclick=()=>{
    st.openSector=st.openSector===b.dataset.sec?null:b.dataset.sec;renderHeat(d);
    window.dispatchEvent(new CustomEvent("heatmap:detail-rendered",{detail:{period:st.heatPeriod,weightMode:st.heatWeightMode,sector:st.openSector}}));
  });
}

/* -------------------- 熱力圖 render -------------------- */

function renderHeat(
  d,
  options = {}
) {
  if (
    !d ||
    !Array.isArray(d.sectors) ||
    !d.sectors.length
  ) {
    return;
  }

  cache.heat = d;

  if ($("#heatTime")) {
    $("#heatTime").textContent =
      d.updated_at ||
      "尚無資料";
  }

  const box =
    $("#heatGrid");

  if (!box) return;

  ensureHeatPeriodUi();

  const mobileHeat =
    window.matchMedia(
      "(max-width: 720px)"
    ).matches;

  box.style.gridAutoRows =
    mobileHeat &&
    st.openSector
      ? "auto"
      : "";

  /*
   * 先記錄目前畫面上的族群順序
   *
   * 點擊展開/收合時使用
   * 避免族群位置跳動
   */

  const currentOrder =
    [
      ...box.querySelectorAll(
        "button.heat[data-sec]"
      )
    ]
      .map(
        button =>
          button.dataset.sec
      )
      .filter(Boolean);

  let sectors =
    [...(d.sectors || [])]
      .map(sec => ({
        ...sec,

        _periodReturn:
          heatSectorReturn(
            sec,
            st.heatPeriod,
            st.heatWeightMode
          )
      }));

  /*
   * 只有展開/收合時 preserveOrder
   *
   * 切換：
   * - 當日 / 5日 / 10日 / 20日
   * - 市值加權 / 權重上限
   *
   * 都會依新的族群漲跌幅重新排序
   */

  if (
    options.preserveOrder &&
    currentOrder.length
  ) {
    const orderMap =
      new Map(
        currentOrder.map(
          (name, index) => [
            name,
            index
          ]
        )
      );

    sectors.sort(
      (a, b) => {
        const ai =
          orderMap.has(a.name)
            ? orderMap.get(a.name)
            : Number
                .MAX_SAFE_INTEGER;

        const bi =
          orderMap.has(b.name)
            ? orderMap.get(b.name)
            : Number
                .MAX_SAFE_INTEGER;

        if (ai !== bi) {
          return ai - bi;
        }

        const av =
          a._periodReturn !== null &&
          Number.isFinite(
            Number(
              a._periodReturn
            )
          )
            ? Number(
                a._periodReturn
              )
            : -999999;

        const bv =
          b._periodReturn !== null &&
          Number.isFinite(
            Number(
              b._periodReturn
            )
          )
            ? Number(
                b._periodReturn
              )
            : -999999;

        return bv - av;
      }
    );
  } else {
    sectors.sort(
      (a, b) => {
        const av =
          a._periodReturn !== null &&
          Number.isFinite(
            Number(
              a._periodReturn
            )
          )
            ? Number(
                a._periodReturn
              )
            : -999999;

        const bv =
          b._periodReturn !== null &&
          Number.isFinite(
            Number(
              b._periodReturn
            )
          )
            ? Number(
                b._periodReturn
              )
            : -999999;

        return bv - av;
      }
    );
  }

  if (!sectors.length) {
    box.innerHTML = `
      <div class="empty">
        目前沒有熱力圖資料
      </div>
    `;

    return;
  }

  // Do not fan out hundreds of daily-K requests while the bulk detail is loading.
  if(heatDetailData && !heatYesterdayLoading)void heatLoadYesterday(sectors);
  renderHeatTable(box, sectors, d);
  return;

  /*
   * 點族群只展開/收合
   * 不重新改變族群順序
   */

  box
    .querySelectorAll(
      "button.heat[data-sec]"
    )
    .forEach(button => {
      button.onclick = () => {
        st.openSector =
          st.openSector ===
          button.dataset.sec
            ? null
            : button.dataset.sec;

        renderHeat(
          cache.heat || d,
          {
            preserveOrder: true
          }
        );

        window.dispatchEvent(
          new CustomEvent(
            "heatmap:detail-rendered",
            {
              detail: {
                period:
                  st.heatPeriod,

                weightMode:
                  st.heatWeightMode,

                sector:
                  st.openSector
              }
            }
          )
        );
      };
    });

  const oldSection =
    $("#heatTitle")
      ?.closest(".section");

  if (oldSection) {
    oldSection.style.display =
      "none";
  }

  const oldTable =
    $("#heatRows")
      ?.closest(".card");

  if (oldTable) {
    oldTable.style.display =
      "none";
  }
}

/* -------------------- 熱力圖資料載入 -------------------- */

// Price snapshot is independent of the large historical detail payload.
function heatPriceActive() {
  return !!document.querySelector("#heat.active") &&
    (!window.getHeatmapDisplayMode || window.getHeatmapDisplayMode() === "price");
}
function validHeatSnapshot(d) { return Array.isArray(d?.sectors) && d.sectors.length > 0; }
const HEAT_SNAPSHOT_KEY = "tw-market-heat-snapshot-v1";
function readHeatSnapshot() {
  try {
    const entry = JSON.parse(localStorage.getItem(HEAT_SNAPSHOT_KEY) || "null");
    if (entry && Date.now() - entry.savedAt < 10*86400000 && validHeatSnapshot(entry.data)) return entry.data;
  } catch (_) {}
  return null;
}
function storeHeatSnapshot(d) {
  if (!validHeatSnapshot(d)) return;
  try { localStorage.setItem(HEAT_SNAPSHOT_KEY, JSON.stringify({savedAt:Date.now(),data:d})); } catch (_) {}
}
async function heat(force = false) {
  const box = $("#heatGrid");
  const previous = validHeatSnapshot(cache.heat) ? cache.heat : readHeatSnapshot();
  if (previous && heatPriceActive()) renderHeat(previous);
  else if (box && heatPriceActive() && !box.children.length) box.innerHTML = '<div class="empty" role="status">熱力圖載入中…</div>';
  // Do not initiate historical downloads until the small price snapshot has rendered.
  const d = await J("./data/heatmap.json", {force});
  if (validHeatSnapshot(d)) {
    cache.heat = d;
    storeHeatSnapshot(d);
    if (heatPriceActive()) renderHeat(d);
  } else if (!previous) {
    if (box && heatPriceActive()) {
      box.innerHTML = '<div class="empty">熱力圖暫時無法載入。 <button type="button">重試</button></div>';
      box.querySelector("button").onclick = () => { void heat(true).catch(console.warn); };
    }
    throw Error("heatmap snapshot unavailable");
  }
  // A frame boundary allows the first price table to paint before heavy JSON parsing.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    void loadHeatDetail(force).then(() => {
      if (heatPriceActive() && validHeatSnapshot(cache.heat)) renderHeat(cache.heat);
    }).catch(e => console.warn("[heat detail]",e));
  }));
}

/*
 * 給其他 heatmap module 使用
 */

window.getHeatmapActivePeriod =
  () =>
    String(
      st.heatPeriod || "1"
    );

window.getHeatmapWeightMode =
  () =>
    String(
      st.heatWeightMode ||
      "market"
    );

window.renderHeatCurrentPeriod =
  () =>
    renderHeat(
      cache.heat || {}
    );

/* ----------------------------- 券商報告 ----------------------------- */

async function reports(force = false) {
  const d = await J(
    "./data/reports.json",
    { force }
  );

  // The v3 renderer owns this DOM. Forward data after async fetch, including late responses.
  if (window.__brokerReportsRenderer === 'v3') {
    window.dispatchEvent(new CustomEvent('broker-reports-data', { detail: d }));
    return;
  }

  const map = {
    upgrade: "上調",
    downgrade: "下調",
    initiate: "初評",
    maintain: "維持"
  };

  const box = $("#reportList");

  if (!box) return;

  if (!(d.items || []).length) {
    box.innerHTML = `
      <div class="report">
        <div class="rmain">
          <div class="rtitle">
            尚無券商報告
          </div>

          <div class="rmeta">
            收到 PDF 或連結後即會整理至此
          </div>
        </div>
      </div>
    `;

    return;
  }

  box.innerHTML = d.items
    .map(
      r => `
        <div class="report">

          <div class="broker">
            ${r.broker || ""}
          </div>

          <div class="rmain">

            <div class="rtitle">
              ${r.broker || ""}
              ${map[r.action] || r.action || ""}
              ${r.name || ""}
              ${r.ticker || ""}
            </div>

            <div class="rmeta">
              ${r.summary || ""}
              ${
                r.date
                  ? ` · ${r.date}`
                  : ""
              }
            </div>

          </div>

          <div class="tp">
            ${
              r.target_price
                ? `目標價 ${r.target_price}`
                : ""
            }
          </div>

        </div>
      `
    )
    .join("");
}

/* ----------------------------- Lazy Load ----------------------------- */

const pageLoaders = {
  home,
  flows,
  volume,
  turnover,
  holders,
  ai,
  heat,
  reports
};

const loadedPages =
  new Set();

const loadingPages =
  new Map();

async function loadPageOnce(id) {
  const fn =
    pageLoaders[id];

  if (
    !fn ||
    (id !== "flows" && loadedPages.has(id))
  ) {
    return;
  }

  if (
    loadingPages.has(id)
  ) {
    return loadingPages.get(id);
  }

  const promise =
    Promise.resolve()
      .then(() => fn())
      .then(() => {
        loadedPages.add(id);
      })
      .catch(err => {
        console.error(
          "[lazy page]",
          id,
          err
        );
      })
      .finally(() => {
        loadingPages.delete(id);
      });

  loadingPages.set(
    id,
    promise
  );

  return promise;
}

function loadCurrentPage() {
  const active =
    document.querySelector(
      ".page.active"
    );

  if (active) {
    loadPageOnce(
      active.id
    );
  }
}

const originalPage = page;

page = function (id) {
  originalPage(id);

  requestAnimationFrame(
    () => loadPageOnce(id)
  );
};

window.markPageLoaded =
  function (id) {
    if (id) {
      loadedPages.add(id);
    }
  };

window.invalidatePage =
  function (id) {
    if (id) {
      loadedPages.delete(id);
    }
  };

/* ----------------------------- 熱力圖每 5 分鐘更新 ----------------------------- */

/*
 * 只重新抓 heatmap.json
 *
 * 不重複執行其他頁面
 * 不重新抓全部資料
 * 不影響其他功能
 *
 * 當頁面重新回到前景時，
 * 如果距離上次更新已超過 5 分鐘，
 * 才補抓一次
 */

let heatRefreshing = false;
let lastHeatRefresh = 0;

const HEAT_REFRESH_INTERVAL =
  5 * 60 * 1000;

async function refreshHeatmapLive(
  force = false
) {
  if (heatRefreshing) {
    return;
  }

  if (document.hidden) {
    return;
  }

  const now = Date.now();

  if (
    !force &&
    now - lastHeatRefresh <
      HEAT_REFRESH_INTERVAL
  ) {
    return;
  }

  heatRefreshing = true;

  try {
    const d = await J(
      "./data/heatmap.json",
      { force: true }
    );

    if (
      !Array.isArray(d?.sectors) ||
      !d.sectors.length
    ) {
      return;
    }

    lastHeatRefresh = Date.now();

    cache.heat = d;
    storeHeatSnapshot(d);

    const activePage =
      document.querySelector(
        ".page.active"
      );

    if (activePage?.id === "heat" && heatPriceActive()) {
      renderHeat(d);
    }

    window.dispatchEvent(
      new CustomEvent(
        "heatmap:data-updated",
        {
          detail: {
            updatedAt:
              d.updated_at || null,

            indices:
              d.indices || null,

            period:
              st.heatPeriod,

            weightMode:
              st.heatWeightMode
          }
        }
      )
    );
  } catch (error) {
    console.warn(
      "[heatmap refresh]",
      error
    );
  } finally {
    heatRefreshing = false;
  }
}

setInterval(
  () => {
    refreshHeatmapLive();
  },
  HEAT_REFRESH_INTERVAL
);

document.addEventListener(
  "visibilitychange",
  () => {
    if (!document.hidden) {
      refreshHeatmapLive();
    }
  }
);

/* ----------------------------- 啟動 ----------------------------- */

async function init() {
  setupTheme();
  setupToTop();

  /*
   * 先載入目前頁面
   * 不再等待 sectors.json
   * 避免整個網站首屏卡住
   */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", loadCurrentPage, {once:true});
  } else loadCurrentPage();

  // Warm only heatmap data, without rendering or changing live refresh cadence.
  const warmHeatmap = () => {
    if (document.hidden || navigator.connection?.saveData || !document.querySelector('#home.active')) return;
    void J('./data/heatmap.json').then(storeHeatSnapshot);
  };
  window.addEventListener("load", () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(warmHeatmap, {timeout: 3500});
    else setTimeout(warmHeatmap, 1200);
  }, {once:true});

  /*
   * 股票簡稱背景載入
   */
  loadShortNames()
    .catch(err => {
      console.warn(
        "[short names]",
        err
      );
    });
}

init();








