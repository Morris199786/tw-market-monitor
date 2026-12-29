function epsNewsSourceNote(x) {
  if (x.source !== "news_backup") return "";
  const esc = v => String(v || "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  let link = "";
  try {
    const u = new URL(x.source_url);
    if (u.protocol === "https:" && u.hostname === "news.google.com") {
      link = ' · <a href="' + esc(u.href) + '" target="_blank" rel="noopener noreferrer">查看新聞</a>';
    }
  } catch (_) {}
  return '<div class="muted" style="margin:8px 0">' + esc(x.source_label || "新聞備援") + '｜待官方公告核對' + link + '</div>';
}

const featureItems = [
  ["heat", "市場熱力圖", "heat", "red", "37族群・2分鐘"],
  ["selfReports", "財報追蹤", "earnings", "amber", "今日資料載入中…"],
  ["flows", "籌碼日報", "flow", "blue", "法人"],
  ["volume", "突然放量", "bolt", "amber", "科技股"],
  ["turnover", "成交排行", "chart", "blue", "TOP30"],
  ["marginLending", "融資／借券", "swap", "violet", "科技股"],
  ["reports", "產業資料庫", "report", "amber", "memo 讀取中…"],
  ["holders", "大戶籌碼", "holders", "violet", "週更"],
  ["marketMonitor", "大盤監控", "revenue", "blue", "外資／融資燈號"],
  ["patterns", "型態選股", "chart", "blue", "型態掃描"],
  ["ai", "AI選股", "spark", "green", "每天18:00"]
];

let revenueSectorSelected = "all";
let revenueMomSort = false;
let selfReportSearch = "";
let selfReportDate = "";

// 預設公告日期：台灣時間平日當天，週末顯示最近的週五。
function defaultSelfReportDate() {
  const today = taiwanToday();
  const date = new Date(`${today}T12:00:00+08:00`);
  const weekday = date.getUTCDay(); // 台灣中午換算 UTC 仍為同一天
  const daysBack = weekday === 6 ? 1 : weekday === 0 ? 2 : 0;
  date.setUTCDate(date.getUTCDate() - daysBack);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

selfReportDate = defaultSelfReportDate();

function taiwanToday() {
  const parts =
    new Intl.DateTimeFormat(
      "en-US",
      {
        timeZone: "Asia/Taipei",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }
    ).formatToParts(
      new Date()
    );

  const get =
    type =>
      parts.find(
        x =>
          x.type === type
      )?.value || "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function normalizeSelfReportDate(value) {
  return String(
    value || ""
  )
    .trim()
    .slice(
      0,
      10
    )
    .replace(
      /\//g,
      "-"
    );
}

function featureIcon(name) {
  const icons = {
    heat: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="2"></rect>
      <rect x="14" y="3" width="7" height="7" rx="2"></rect>
      <rect x="3" y="14" width="7" height="7" rx="2"></rect>
      <rect x="14" y="14" width="7" height="7" rx="2"></rect>
    </svg>`,

    earnings: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 20V10"></path>
      <path d="M10 20V4"></path>
      <path d="M15 20v-7"></path>
      <path d="M20 20V7"></path>
      <path d="M3 20h19"></path>
    </svg>`,

    flow: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 7h12"></path>
      <path d="m13 4 3 3-3 3"></path>
      <path d="M20 17H8"></path>
      <path d="m11 14-3 3 3 3"></path>
    </svg>`,

    bolt: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M13 2 5 14h6l-1 8 9-13h-6z"></path>
    </svg>`,

    chart: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 20V10"></path>
      <path d="M10 20V4"></path>
      <path d="M16 20v-7"></path>
      <path d="M22 20H2"></path>
    </svg>`,

    swap: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 7h12l-3-3"></path>
      <path d="m19 7-3 3"></path>
      <path d="M17 17H5l3 3"></path>
      <path d="m5 17 3-3"></path>
    </svg>`,

    spark: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m12 2 1.8 5.2L19 9l-5.2 1.8L12 16l-1.8-5.2L5 9l5.2-1.8z"></path>
      <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"></path>
    </svg>`,

    report: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 3h9l4 4v14H6z"></path>
      <path d="M15 3v5h5"></path>
      <path d="M9 12h7"></path>
      <path d="M9 16h7"></path>
    </svg>`,

    holders: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="9" cy="8" r="3"></circle>
      <circle cx="17" cy="9" r="2"></circle>
      <path d="M3 20c0-4 2.5-6 6-6s6 2 6 6"></path>
      <path d="M15 15c3 0 5 1.5 5 5"></path>
    </svg>`,

    revenue: `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 19V5"></path>
      <path d="M4 19h16"></path>
      <path d="m7 15 4-4 3 2 5-6"></path>
      <path d="M16 7h3v3"></path>
    </svg>`
  };

  return icons[name] || icons.chart;
}

function buildFeatureRail() {
  const box = $("#featureRail");

  if (!box) return;

  box.innerHTML = featureItems.map((x, i) => `
    <button
      class="feature-card"
      data-feature="${x[0]}"
      data-tone="${x[3]}"
      aria-label="${x[1]}"
    >
      <div class="feature-card-top">
        <div class="feature-icon">
          ${featureIcon(x[2])}
        </div>

        <span class="feature-index">
          ${String(i + 1).padStart(2, "0")}
        </span>
      </div>

      <div class="feature-copy">
        <b>${x[1]}</b>
        <small>${x[4]}</small>
      </div>

      <span class="feature-arrow">→</span>
    </button>
  `).join("");

  $$("[data-feature]").forEach(b => {
    b.onclick = () => page(b.dataset.feature);
  });
}

function fmtNum(v, d = 2) {
  if (
    v === null ||
    v === undefined ||
    Number.isNaN(Number(v))
  ) {
    return "—";
  }

  return Number(v).toLocaleString(
    "zh-TW",
    {
      minimumFractionDigits: d,
      maximumFractionDigits: d
    }
  );
}

function selfMetric(label, value, suffix = "") {
  const empty =
    value === null ||
    value === undefined ||
    value === "";

  return `
    <div class="metric-box">
      <small>${label}</small>
      <strong>
        ${empty ? "—" : value}${empty ? "" : suffix}
      </strong>
    </div>
  `;
}

/* -------------------------------------------------
   Browser history
------------------------------------------------- */

function setupPageHistory() {
  if (typeof page !== "function") {
    return;
  }

  const originalPage = page;
  let fromPopState = false;

  page = function(id) {
    originalPage(id);

    if (!fromPopState) {
      const nextHash =
        id === "home"
          ? "#home"
          : `#${id}`;

      const current =
        history.state?.twPage;

      if (current !== id) {
        history.pushState(
          {
            twPage: id,
            twPreviousPage: current || null
          },
          "",
          nextHash
        );
      }
    }
  };

  const initial =
    location.hash.replace("#", "") ||
    "home";

  history.replaceState(
    {
      twPage: initial
    },
    "",
    `#${initial}`
  );

  if (
    initial &&
    document.getElementById(initial)
  ) {
    originalPage(initial);
  }

  window.addEventListener(
    "popstate",
    e => {
      fromPopState = true;

      const target =
        e.state?.twPage ||
        location.hash.replace("#", "") ||
        "home";

      originalPage(
        document.getElementById(target)
          ? target
          : "home"
      );

      fromPopState = false;
    }
  );
}

/* -------------------------------------------------
   首頁 Market Pulse
------------------------------------------------- */

function ensureMarketPulse() {
  const rail = $("#featureRail");

  if (!rail) {
    return null;
  }

  let pulse = $("#marketPulse");

  if (pulse) {
    return pulse;
  }

  pulse = document.createElement("section");

  pulse.id = "marketPulse";

  pulse.className =
    "market-pulse market-pulse-pro";

  pulse.innerHTML = `
    <div class="market-data-notice" data-pulse-error role="status" hidden>
      <span></span> <button class="market-retry" type="button">重試</button>
    </div>

    <div class="ts-panel">
    <div class="ts-head"><h3>強勢族群</h3><span class="pulse-live" role="status">讀取行情中</span></div>
    <button type="button" class="ts-list ts-sectors" data-pulse-target="heat" aria-label="強勢族群前五名，查看熱力圖">
      <span data-pulse-strong><span class="ts-empty">載入中</span></span>
      <span class="ts-more">看全部族群 →</span>
    </button>
    </div>

    <div class="ts-panel">
      <div class="ts-head"><h3>大盤燈號</h3><span data-pulse-market-day></span></div>
      <button type="button" class="ts-list ts-market" data-pulse-target="marketMonitor" data-pulse-market>
        <span class="ts-empty">載入中</span>
      </button>
    </div>

    <div class="ts-panel">
      <div class="ts-head"><h3>雙法人同步</h3><span data-pulse-dual-day></span></div>
      <div class="ts-list ts-dual" data-pulse-dual><span class="ts-empty">載入中</span></div>
    </div>

    <div class="ts-panel">
      <div class="ts-head"><h3>今日異動</h3><span data-pulse-day></span></div>
      <div class="ts-list ts-signals">
        <button type="button" class="ts-row" data-pulse-target="reports">
          <span class="ts-icon ts-blue" aria-hidden="true"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/></svg></span>
          <span class="ts-name">產業資料庫<small>今日新增篇數</small></span>
          <span class="ts-stats">
            <span><b data-pulse-broker>—</b><small>券商報告</small></span>
            <span><b data-pulse-business>—</b><small>業務報告</small></span>
            <span><b data-pulse-memo>—</b><small>memo</small></span>
          </span>
        </button>
        <button type="button" class="ts-row" data-pulse-target="selfReports">
          <span class="ts-icon ts-green" aria-hidden="true"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16M7 16v-5M12 16V6M17 16v-8"/></svg></span>
          <span class="ts-name">財報追蹤<small>今日公告家數</small></span>
          <span class="ts-stats">
            <span><b data-pulse-self-companies>—</b><small>自結</small></span>
            <span><b data-pulse-quarter-companies>—</b><small>季報</small></span>
          </span>
        </button>
      </div>
    </div>
  `;

  pulse.insertAdjacentHTML("beforeend",
    '<div class="market-data-notice" data-counts-error role="status" hidden>部分研究或財報統計暫時無法取得 <button type="button" data-counts-retry class="market-retry">重試</button></div>');
  pulse.querySelector("[data-pulse-error] button").onclick = () => buildMarketPulse(true);

  rail.insertAdjacentElement(
    "afterend",
    pulse
  );

  pulse
    .querySelectorAll(
      "[data-pulse-target]"
    )
    .forEach(
      b => {
        b.onclick =
          () =>
            page(
              b.dataset.pulseTarget
            );
      }
    );

  return pulse;
}

// 與大盤監控同一套 FZ14 結果，由 export_tw_risk.cjs 寫入小檔，總覽不必載入完整歷史。
function renderPulseMarket(pulse, d) {
  const box = pulse.querySelector("[data-pulse-market]");
  const label = pulse.querySelector("[data-pulse-market-day]");
  const risk = d?.risk;
  const names = ["綠燈", "黃燈", "橘燈", "紅燈"];
  if (!risk || !names[risk.level] || !Number.isFinite(risk.score) || !Array.isArray(risk.history)) {
    box.innerHTML = '<span class="ts-empty">燈號資料待更新</span>';
    label.textContent = "";
    return false;
  }
  const short = day => String(day).slice(5).replace("-", "/");
  const signed = (v, digits) => !Number.isFinite(v) ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") +
    Math.abs(v).toLocaleString("zh-TW", {minimumFractionDigits: digits, maximumFractionDigits: digits});
  const tone = v => !Number.isFinite(v) || !v ? "" : v > 0 ? "ts-up" : "ts-down";
  label.textContent = short(risk.date) + " 收盤";

  const levels = risk.history.map(x => x.level);
  let greens = 0;
  while (greens < levels.length && levels[levels.length - 1 - greens] === 0) greens++;
  const status = greens >= 3 || greens === levels.length ? "目前沒有未解除的警戒"
    : greens ? `警戒尚未解除，還需連續 ${3 - greens} 個綠燈日` : "警戒中，連續 3 個綠燈日才解除";
  const max = Math.max(...risk.history.map(x => x.score), 1);
  const day = (d.days || []).find(x => x.date === risk.date) || {};
  const stat = (name, value, unit, note, cls) => `<span><small>${name}</small><b class="${cls}">${value}<em>${value === "—" ? "" : unit}</em></b><small>${note}</small></span>`;
  box.innerHTML = `
    <span class="ts-light" data-level="${risk.level}">
      <span class="ts-light-main"><i aria-hidden="true"></i><b>${names[risk.level]}</b><span>${risk.score.toFixed(1)} 分</span></span>
      <span class="ts-light-change">1 日 ${signed(risk.chg1, 1)}　5 日 ${signed(risk.chg5, 1)}</span>
    </span>
    <span class="ts-status">${status}</span>
    <span class="ts-history" role="img" aria-label="近 ${levels.length} 個交易日燈號，由舊到新：${levels.map(x => names[x]?.[0]).join("")}">${risk.history.map(x =>
      `<i data-level="${x.level}" style="height:${Math.max(12, Math.round(x.score / max * 100))}%"></i>`).join("")}</span>
    <span class="ts-axis"><small>${short(risk.history[0].date)}</small><small>風險分數，越高越危險</small><small>${short(risk.date)}</small></span>
    <span class="ts-grid">
      ${stat("外資買賣超", signed(day.foreign_spot_yi, 2), " 億", "現貨", tone(day.foreign_spot_yi))}
      ${stat("外資期貨", signed(day.futures_net, 0), " 口", "日變化 " + signed(day.futures_change, 0), tone(day.futures_net))}
      ${stat("融資增減", signed(day.margin_change_yi, 2), " 億", "上市＋上櫃", tone(day.margin_change_yi))}
      ${stat("融資維持率", Number.isFinite(day.maintenance_ratio) ? day.maintenance_ratio.toFixed(2) : "—", "%", "整體市場", "")}
    </span>
    <span class="ts-more">看大盤監控 →</span>`;
  return true;
}

// 投信、外資近 20 日買超都超過股本 1%。發布時已算好小檔；沒有小檔才讀完整籌碼。
async function loadPulseDual(force) {
  const small = force ? null : await window.siteExtra?.("dual_flows.json");
  if (small?.schema === 1 && Array.isArray(small.items)) return small;
  const path = "./data/market_flows.json";
  const [data, model] = await Promise.all([J(path, {force}), import("./advanced_flows_model.mjs?v=20261229-dual-1")]);
  return model.dualSummary(data);
}

function renderPulseDual(pulse, d) {
  const box = pulse.querySelector("[data-pulse-dual]");
  const esc = selfReportEscape;
  const short = day => String(day).slice(5).replace("-", "/");
  const shown = d.items.slice(0, 8);
  const fresh = d.items.filter(x => x.fresh).length;
  pulse.querySelector("[data-pulse-dual-day]").textContent = short(d.date) + " 收盤";
  box.innerHTML = `
    <div class="ts-dual-note">近 20 日買超都超過股本 ${d.threshold}%，共 ${d.items.length} 檔${fresh ? `，<em>新入選 ${fresh} 檔</em>` : ""}</div>
    ${shown.length ? `<div class="ts-dual-row ts-dual-head" aria-hidden="true"><span>股票</span><span>投信</span><span>外資</span></div>` : ""}
    ${shown.map(x => `<button type="button" class="ts-dual-row" data-dual-stock="${esc(x.ticker)}">
      <span><b>${esc(x.name)}</b> <small>${esc(x.ticker)}</small>${x.fresh ? '<em class="ts-new">NEW</em>' : ""}</span>
      <span>${x.trust.toFixed(2)}%</span><span>${x.foreign.toFixed(2)}%</span></button>`).join("")}
    <button type="button" class="ts-more" data-dual-all>${d.items.length > shown.length ? `看全部 ${d.items.length} 檔` : "看進階籌碼"} →</button>`;
  const list = d.items.map(x => ({ticker: x.ticker, sector: ""}));
  box.querySelectorAll("[data-dual-stock]").forEach(b => {
    b.onclick = () => window.StockNavChart?.openChips(b.dataset.dualStock, list);
  });
  box.querySelector("[data-dual-all]").onclick = () => window.openDualFlows ? window.openDualFlows() : page("flows");
}

let pulseRevision = 0;
async function buildMarketPulse(force = false) {
  const pulse =
    ensureMarketPulse();

  if (!pulse) {
    return;
  }

  const revision = ++pulseRevision;
  const notice = pulse.querySelector("[data-pulse-error]");
  const retry = notice.querySelector("button");
  const stamp = pulse.querySelector(".pulse-live");
  retry.disabled = true;
  const missing = new Set();
  const updateNotice = () => {
    if (revision !== pulseRevision) return;
    notice.hidden = missing.size === 0;
    notice.querySelector("span").textContent = missing.size
      ? [...missing].join("、") + "暫時無法更新" : "";
  };
  const heatPath = "./data/heatmap.json";
  const marketPath = "./data/tw_widget.json";
  const heatTask = J(heatPath, {force}).then(heatData => {
        if (revision !== pulseRevision) return;
        const available = Array.isArray(heatData?.sectors) && heatData.sectors.length > 0;
        const stale = window.isJsonStale?.(heatPath) || !available;
        if (stale) missing.add("族群行情");
        const date = String(heatData?.updated_at || "").trim();
        stamp.textContent = available && date
          ? (stale ? "上次資料 " : "資料 ") + date.replace(/^\d{4}\//, "")
          : (available ? "未提供資料時間" : "行情待更新");
        updateNotice();
        if (!available) {
          pulse.querySelector("[data-pulse-strong]").textContent = "族群資料暫時無法取得";
          return;
        }
        const sectors =
          [
            ...(heatData.sectors || [])
          ]
            .filter(
              x =>
                x.change_pct !== null &&
                x.change_pct !== undefined
            )
            .sort(
              (a, b) =>
                Number(
                  b.change_pct
                ) -
                Number(
                  a.change_pct
                )
            );

        const list = pulse.querySelector("[data-pulse-strong]");
        const top = sectors.slice(0, 5);
        const max = Math.max(...top.map(x => Math.abs(Number(x.change_pct))), 0.01);
        list.innerHTML = top.map((x, i) => `
          <span class="ts-sector">
            <span class="ts-rank">${i + 1}</span>
            <span class="ts-sector-name">${x.name}<i class="${cl(x.change_pct)}" style="width:${Math.round(Math.abs(Number(x.change_pct)) / max * 100)}%"></i></span>
            <b class="${cl(x.change_pct)}">${pct(x.change_pct)}</b>
          </span>`).join("") || '<span class="ts-empty">尚無族群資料</span>';
  });

  const marketTask = J(marketPath, {force}).then(d => {
    if (revision !== pulseRevision) return;
    const ok = renderPulseMarket(pulse, d);
    if (!ok || window.isJsonStale?.(marketPath)) missing.add("大盤燈號");
    updateNotice();
  });
  const dualTask = loadPulseDual(force).then(d => {
    if (revision === pulseRevision) renderPulseDual(pulse, d);
  }).catch(() => {
    if (revision !== pulseRevision) return;
    missing.add("雙法人同步");
    if (!pulse.querySelector("[data-dual-all]")) pulse.querySelector("[data-pulse-dual]").innerHTML = '<span class="ts-empty">名單暫時無法取得</span>';
    updateNotice();
  });
  try {
    await Promise.all([heatTask, marketTask, dualTask]);
  } finally {
    if (revision === pulseRevision) retry.disabled = false;
  }
}

/* -------------------------------------------------
   自結頁
------------------------------------------------- */

function selfReportEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

function selfReportPeriod(row, kind) {
  const period = String(row[kind + "_period"] || "");
  const published = normalizeSelfReportDate(row.publish_date);
  const day = new Date(published + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== published) return "";
  const month = /^20\d{2}-(?:0[1-9]|1[0-2])$/;
  const closed = p => {
    const [year, number] = p.split("-").map(Number);
    return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) <= published;
  };
  if (kind === "quarter") {
    if (!/^20\d{2}-Q[1-4]$/.test(period)) return "";
    const end = period.slice(0, 5) + String(Number(period[6]) * 3).padStart(2, "0");
    return closed(end) ? period : "";
  }
  if (!month.test(period) || !closed(period)) return "";
  if (kind === "previous_month") {
    const latest = selfReportPeriod(row, "monthly");
    const index = p => Number(p.slice(0, 4)) * 12 + Number(p.slice(5));
    if (!latest || index(latest) - index(period) !== 1) return "";
  }
  return period;
}

// 搜尋仍顯示每家公司最近有公告的季度，保留尚未確認月份的公告。
function selfReportSearchRows(rows, query, selected) {
  const normalize = s => String(s || "").replace(/\s+/g, "").toLowerCase();
  const matches = rows.filter(x =>
    (!selected || normalizeSelfReportDate(x.publish_date) === selected) &&
    (normalize(x.ticker).includes(query) || normalize(x.name).includes(query)));
  const latest = new Map(), used = new Set();
  const period = x => selfReportPeriod(x, "monthly");
  const stamp = x => String(x.publish_date || "") + (x.publish_time || "");
  matches.sort((a, b) => period(b).localeCompare(period(a)) || stamp(b).localeCompare(stamp(a)));
  return matches.filter(x => {
    const month = period(x);
    if (!month) return true;
    const quarter = month.slice(0, 4) + "-Q" + Math.ceil(Number(month.slice(5)) / 3);
    const key = x.ticker + "|" + month;
    if (!latest.has(x.ticker)) latest.set(x.ticker, quarter);
    if (used.has(key) || (!selected && latest.get(x.ticker) !== quarter)) return false;
    used.add(key);
    return true;
  });
}

function selfNumeric(v) {
  return (typeof v === "number" || (typeof v === "string" && v.trim() !== "")) && Number.isFinite(Number(v));
}

function selfEpsText(value) {
  const n = Number(value);
  return Number(n.toFixed(2)) === n ? n.toFixed(2) : String(n);
}

function selfEpsMetric(x, kind, label) {
  const previous = kind === "previous_month";
  const period = selfReportPeriod(x, kind);
  const valid = !!period && selfNumeric(x[kind + "_eps"]) && ["parsed", "partial"].includes(x.eps_parse_status);
  if (previous && !valid) return null;
  const year = period.slice(0,4);
  const unit = kind === "quarter" ? period.slice(-2) : Number(period.slice(-2)) + "月";
  const url = previous ? x.previous_month_source_url : x.source_url;
  const prior = x[kind + "_eps_prior"];
  return {
    kind, period, valid, unit, previous,
    value: valid ? Number(x[kind + "_eps"]) : null,
    prior: valid && !previous && selfNumeric(prior) ? Number(prior) : null,
    sameYear: year === String(x.publish_date).slice(0,4),
    short: period ? (year === String(x.publish_date).slice(0,4) ? "" : year + "/") + unit + " EPS" : label,
    full: label + (period ? "（" + period + "）" : ""),
    url: kind !== "quarter" && /^https:\/\/(?:mops|mopsov)\.twse\.com\.tw\//.test(url || "") ? url : ""
  };
}

function selfGrowth(rate) {
  const size = Math.abs(rate);
  const text = size < 0.05 && size ? String(size) : size.toFixed(size < 10 ? 1 : 0).replace(/\.0$/, "");
  return {text: (rate < 0 ? "年減 " : rate > 0 ? "年增 " : "年增減 ") + text + "%", tone: rate > 0 ? "rise" : rate < 0 ? "fall" : ""};
}

/* 有去年同期數字時，盈虧轉折直接寫明。只有百分比時沿用公告的數字，不推測去年是盈是虧。 */
function selfEpsChange(x, metric) {
  if (!metric.valid) return {text: "—", tone: ""};
  const {value, prior} = metric;
  if (prior !== null) {
    if (prior > 0 && value < 0) return {text: "盈轉虧", tone: "fall"};
    if (prior < 0 && value > 0) return {text: "虧轉盈", tone: "rise"};
    if (prior < 0 && value < 0 && prior !== value) {
      return value < prior ? {text: "虧損擴大", tone: "fall"} : {text: "虧損縮小", tone: "rise"};
    }
  }
  const rate = x[metric.kind + "_eps_yoy"];
  if (!selfNumeric(rate)) return {text: x[metric.kind + "_eps_yoy_text"] || "—", tone: ""};
  if (value < 0) {
    const n = Number(rate);
    return {text: "年增 " + (n > 0 ? "+" : "") + Number(n.toFixed(2)) + "%", tone: selfGrowth(n).tone};
  }
  return selfGrowth(Number(rate));
}

function selfSourceLink(metric, text, arrow = true) {
  const esc = selfReportEscape;
  if (!metric.url) return `<span title="${esc(metric.full)}">${esc(text)}</span>`;
  return `<a href="${esc(metric.url)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(metric.full)}，${metric.previous ? "前月" : "本次"}公告（另開視窗）">${esc(text)}${arrow ? '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M3 13 13 3M4 3h9v9"/></svg>' : ""}</a>`;
}

/* 整季和單月共用同一把尺，整季另用外框和分隔線標示。 */
function selfEpsChart(month, before, quarter) {
  const esc = selfReportEscape;
  const bars = [];
  if (quarter.valid) bars.push({type: "quarter", value: quarter.value, label: quarter.unit + "整季", full: quarter.full});
  if (month.prior !== null) bars.push({type: "", value: month.prior,
    label: month.sameYear ? "去年" + month.unit : "去年同月", full: "去年同月 EPS"});
  if (before) bars.push({type: "", value: before.value, label: before.unit, full: before.full, metric: before});
  if (!month.valid || !bars.length) return "";
  bars.push({type: "current", value: month.value, label: month.unit, full: month.full});

  const height = 64, gap = 16;
  const high = Math.max(0, ...bars.map(b => b.value)), low = Math.min(0, ...bars.map(b => b.value));
  const scale = high === low ? 0 : (height - (high > 0 ? gap : 0) - (low < 0 ? gap : 0)) / (high - low);
  const zero = high > 0 || !low ? gap + high * scale : 0;
  const px = n => Number(n.toFixed(1)) + "px";
  return `<div class="sr-chart" role="group" aria-label="EPS 比較，單位元">${bars.map(b => {
    const size = b.value ? Math.max(2, Math.abs(b.value) * scale) : 0;
    const down = b.value < 0;
    const label = b.metric ? selfSourceLink(b.metric, b.label) : `<span title="${esc(b.full)}">${esc(b.label)}</span>`;
    return `<div class="sr-bar${b.type ? " is-" + b.type : ""}${down ? " is-loss" : ""}">
      <div class="sr-plot" style="height:${height}px"><i style="top:${px(down ? zero : zero - size)};height:${px(size)}"></i><hr style="top:${px(zero)}">
        <b style="${down ? "top:" + px(zero + size + 1) : "bottom:" + px(height - zero + size + 1)}">${esc(selfEpsText(b.value))}</b></div>
      <div class="sr-bar-label">${label}</div></div>`;
  }).join("")}</div>`;
}

function selfReportRow(x, selected) {
  const esc = selfReportEscape;
  const month = selfEpsMetric(x, "monthly", "單月 EPS");
  const before = selfEpsMetric(x, "previous_month", "前月 EPS");
  const quarter = selfEpsMetric(x, "quarter", "單季 EPS");
  const change = selfEpsChange(x, month), quarterChange = selfEpsChange(x, quarter);
  const chart = selfEpsChart(month, before, quarter);
  const revenue = month.valid && selfNumeric(x.monthly_revenue_yoy) ? selfGrowth(Number(x.monthly_revenue_yoy)) : null;
  const exact = m => m.valid && selfNumeric(x[m.kind + "_eps_yoy"]) ? ` title="公告年增 ${esc(x[m.kind + "_eps_yoy"])}%"` : "";
  // Keep the original period, number and filing date for the broker lookup.
  const broker = [month, quarter].filter(m => m.valid).map(m =>
    `<div class="sr-comparison" data-broker-kind="${m.kind}" data-broker-period="${esc(m.period)}" data-broker-value="${esc(x[m.kind + "_eps"])}"><b>${esc(m.full)}</b></div>`).join("");
  const stamp = [x.publish_date, x.publish_time].filter(Boolean).join(" ");
  const time = String(x.publish_time || "");
  // Keep a machine-readable full date for comparisons, even with a date filter.
  return `<article class="self-report-card">
    <div class="sr-line">
      <div class="titleline"><b>${esc(x.name || x.ticker)}</b><span>${esc(x.ticker)}</span></div>
      <time class="eyebrow" title="${esc(stamp)}" aria-label="${esc(stamp)}"><span${selected ? " hidden" : ""}>${esc(x.publish_date)} </span>${esc(time.slice(0,5))}<span hidden>${esc(time.slice(5))}</span></time>
      <span data-stock-nav-code="${esc(x.ticker)}" data-stock-nav-name="${esc(x.name)}"></span>
    </div>
    ${epsNewsSourceNote(x)}
    <div class="sr-main">
      <div class="sr-figure${month.valid ? "" : " is-pending"}" role="group" aria-label="${esc(month.full)}">
        <div class="sr-label">${selfSourceLink(month, month.short)}</div>
        <strong>${month.valid ? esc(selfEpsText(month.value)) + "<small> 元</small>" : "待確認"}</strong>
        ${month.valid ? `<span class="sr-tag ${change.tone}"${exact(month)}>${esc(change.text)}</span>` : ""}
      </div>
      ${chart}
    </div>
    <div class="sr-foot">
      ${revenue ? `<span>${esc(month.unit)}營收 <b class="${revenue.tone}">${esc(revenue.text)}</b></span>` : ""}
      <span>${esc(quarter.short)} ${quarter.valid ? `<b class="${quarterChange.tone}"${exact(quarter)}>${esc(quarterChange.text)}</b>` : "<b>待確認</b>"}</span>
    </div>
    <details class="sr-analysis"><summary>券商預估比較</summary>${broker}</details>
  </article>`;
}

// 每個資料來源保留各自的更新時間，分頁切換或背景更新時只顯示當前來源。
function earningsStamp(view, value, warning = '') {
  const page = document.getElementById('selfReports');
  const meta = document.getElementById('earningsAsOf');
  if (!page || !meta) return;
  if (value !== undefined) {
    const stamp = value ? formatUpdateTime(value).slice(0, 16).replace(/-/g, '/') : '';
    const cadence = view === 'forecast' ? '' : '每 30 分鐘檢查 · ';
    meta.dataset[view] = warning || (stamp ? cadence + stamp + ' 更新' : '尚無更新紀錄');
  }
  const current = page.dataset.earningsView || 'self';
  if (view === current) meta.textContent = meta.dataset[view] || '讀取中…';
}

// 用現有日期事件更新篩選，保留原來的日期預設、搜尋及跨頁返回狀態。
function chooseSelfDate(source, date) {
  source.dispatchEvent(new CustomEvent('tw-self-date', {bubbles: true, detail: {date}}));
}

function selfEmptyDates(box, days, rows) {
  const recent = document.createElement('div');
  recent.className = 'self-recent';
  recent.innerHTML = '<h2>近期自結公告</h2>';
  for (const date of days.slice(0, 3)) {
    const entries = rows.filter(x => normalizeSelfReportDate(x.publish_date) === date);
    const names = entries.slice(0, 3).map(x => x.name || x.ticker).join('、');
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.innerHTML = '<time></time><span></span><strong></strong><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m7 4 6 6-6 6"/></svg>';
    jump.querySelector('time').dateTime = date;
    jump.querySelector('time').textContent = date.slice(0, 4) === taiwanToday().slice(0, 4)
      ? date.slice(5).replace('-', '/') : date.replace(/-/g,'/');
    jump.querySelector('span').textContent = names + (entries.length > 3 ? '等' : '');
    jump.querySelector('strong').textContent = entries.length + ' 筆';
    jump.setAttribute('aria-label', '查看 ' + date + ' 的 ' + entries.length + ' 筆自結公告');
    jump.onclick = () => chooseSelfDate(jump, date);
    recent.appendChild(jump);
  }
  box.appendChild(recent);
}

async function selfReports(force = false) {
  const path = "./data/self_reports.json";
  const d = await J(path, {force});
  const stale = window.isJsonStale?.(path);
  const missing = !Array.isArray(d?.items);
  document.getElementById('selfReports').dataset.selfUnavailable = String(missing);
  const status = $("#selfStatus");
  const box = $("#selfReportCards");
  const resultMeta = $("#selfReportSearchMeta");
  const health = $("#selfReportHealth");
  earningsStamp('self', d?.updated_at ?? '', missing ? '讀取失敗，請重新載入' : '');
  if (missing) {
    if (health) health.textContent = '';
    if (resultMeta) resultMeta.textContent = '';
    if (box) box.innerHTML = '<div class="card empty self-empty">無法讀取自結公告，請用右上角的重新載入按鈕重試。</div>';
    return;
  }

  const {mops, twse, tpex} = d.source_status || {};
  const sourceIssue = stale || !mops?.ok || !twse?.ok || !tpex?.ok || !d.updated_at;
  if (health && status) {
    const sources = [["公開資訊觀測站", mops], ["上市", twse], ["上櫃", tpex]];
    const state = entry => entry?.ok ? "正常" : entry?.ok === false ? "來源異常" : "狀態未提供";
    const issues = sources.filter(([, r]) => !r?.ok).map(([name,r]) => name + state(r));
    const summary = stale ? "更新失敗，顯示上次資料" : !d.updated_at ? "尚無更新紀錄"
      : issues.length > 1 ? issues.length + " 個來源待確認" : issues[0] || "資料來源正常";
    status.classList.toggle("self-source-issue", !!sourceIssue);
    health.innerHTML = `<summary>${summary}</summary><div>${sources.map(([name,r]) => name + state(r)).join(" · ")}<br>僅推播新公告</div>`;
  }

  const allItems = d.items.filter(x => x?.match_reason === 'attention_trading');

  /*
   * 所有有資料的公告日期
   * 新日期排在最前面
   */
  const availableDates =
    [
      ...new Set(
        allItems
          .map(
            x =>
              normalizeSelfReportDate(
                x.publish_date
              )
          )
          .filter(
            Boolean
          )
      )
    ]
      .sort(
        (a, b) =>
          b.localeCompare(a)
      );

  // 初次進入預設當天（週末為週五）；手動選擇或清除日期後尊重使用者操作。
  selfReportDate = window.__twSelfChosenDate ?? selfReportDate;

  // 月曆與快速日期使用相同的資料；輸入公司名稱時不重建整個控制列。
  const searchInput = $("#selfReportSearchInput");
  const toggle = $("#selfSearchToggle");
  if (toggle && selfReportSearch) setSelfSearchOpen(toggle, true);
  let dateWrap = $("#selfReportDateFilter");
  if (!dateWrap && searchInput) {
    dateWrap = document.createElement('div');
    dateWrap.id = 'selfReportDateFilter';
    dateWrap.innerHTML = '<select id="selfReportDateSelect" aria-label="篩選自結公告日期"></select>' +
      '<button type="button" data-self-range="today">今天</button>' +
      '<button type="button" data-self-range="all">全部日期</button>';
    (toggle || searchInput.parentElement).before(dateWrap);
    for (const b of dateWrap.querySelectorAll('[data-self-range]')) {
      b.onclick = () => chooseSelfDate(b, b.dataset.selfRange === 'today' ? taiwanToday() : '');
    }
  }
  if (dateWrap) {
    const select = $("#selfReportDateSelect");
    const dateOptions = [new Option('全部日期', '')];
    if (selfReportDate && !availableDates.includes(selfReportDate)) {
      dateOptions.push(new Option(selfReportDate, selfReportDate));
    }
    for (const date of availableDates) {
      const option = new Option(date, date);
      option.dataset.hasReport = 'true';
      dateOptions.push(option);
    }
    select.replaceChildren(...dateOptions);
    select.value = selfReportDate;
    select.onchange = () => chooseSelfDate(select, select.value);
    dateWrap.querySelector('[data-self-range="today"]').setAttribute('aria-pressed', selfReportDate === taiwanToday());
    dateWrap.querySelector('[data-self-range="all"]').setAttribute('aria-pressed', selfReportDate === '');
  }

  /*
   * 第一層：
   * 先依公告日期篩選
   */
  const dateItems =
    selfReportDate
      ? allItems.filter(
          x =>
            normalizeSelfReportDate(
              x.publish_date
            ) ===
            selfReportDate
        )
      : allItems;

  const normalizeSearch =
    value =>
      String(
        value ||
        ""
      )
        .trim()
        .toLowerCase()
        .replace(
          /\s+/g,
          ""
        );

  const keyword =
    normalizeSearch(
      selfReportSearch
    );

  // 未手動選擇日期時，搜尋跨公告日；選定日期後只看該日。
  const selected = window.__twSelfChosenDate || "";
  const arr = keyword ? selfReportSearchRows(allItems, keyword, selected) : dateItems;

  const input =
    $("#selfReportSearchInput");

  if (
    input &&
    input.value !==
      selfReportSearch
  ) {
    input.value =
      selfReportSearch;
  }

  const clearBtn =
    $("#selfReportSearchClear");

  if (clearBtn) {
    clearBtn.style.display =
      selfReportSearch
        ? "inline-flex"
        : "none";
  }

  if (resultMeta) {
    resultMeta.setAttribute('role', 'status');
    resultMeta.textContent = keyword
      ? `${selected || '最近有自結的季度'} · ${arr.length} 筆`
      : dateItems.length ? '共 ' + dateItems.length + ' 筆自結公告' : '';
  }
  if (!box) return;
  if (!arr.length) {
    const title = keyword ? (sourceIssue ? '目前查無資料，公告可能不完整' : '查無符合的自結公告')
      : sourceIssue ? '目前查無資料，公告可能不完整'
      : selfReportDate ? (selfReportDate === taiwanToday() ? '今天' : (selfReportDate + ' ')) + '尚無自結公告'
      : '目前尚無自結公告';
    box.innerHTML = '<div class="card empty self-empty"><div class="self-empty-heading">' +
      '<svg viewBox="0 0 24 24" width="23" height="23" stroke="currentColor" fill="none" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="4" y="4" width="16" height="17" rx="3"/><path d="M8 2v4m8-4v4M4 9h16m-11 6h6"/></svg><b></b></div></div>';
    const panel = box.firstElementChild;
    panel.querySelector('b').textContent = title;
    if (!keyword && availableDates.length) selfEmptyDates(panel, availableDates, allItems);
    return;
  }

  box.innerHTML = arr.map(x => selfReportRow(x, keyword ? selected : selfReportDate)).join("");
}

function setSelfSearchOpen(toggle, open) {
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "關閉並清除搜尋" : "搜尋股票名稱或代號");
}

function setupSelfReportSearch() {
  const input =
    $("#selfReportSearchInput");

  const clearBtn =
    $("#selfReportSearchClear");

  if (!input) {
    return;
  }

  const toggle = $("#selfSearchToggle");
  if (toggle) {
    toggle.onclick = () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      setSelfSearchOpen(toggle, open);
      if (open) input.focus();
      else if (input.value) {
        input.value = "";
        input.dispatchEvent(new Event("input"));
      }
    };
  }

  let timer =
    null;

  input.addEventListener(
    "input",
    () => {
      selfReportSearch =
        input.value;

      clearTimeout(
        timer
      );

      timer =
        setTimeout(
          () => {
            selfReports(false);
          },
          120
        );
    }
  );

  input.addEventListener(
    "keydown",
    e => {
      if (
        e.key ===
        "Escape"
      ) {
        selfReportSearch = "";
        input.value = "";

        selfReports(false);

        if (toggle?.offsetWidth) {
          setSelfSearchOpen(toggle, false);
          toggle.focus();
        } else input.blur();
      }
    }
  );

  if (clearBtn) {
    clearBtn.onclick =
      () => {
        selfReportSearch = "";
        input.value = "";

        selfReports(false);

        input.focus();
      };
  }
}

/* -------------------------------------------------
   月營收卡片
------------------------------------------------- */

function revenueCard(x) {
  const mom =
    Number(
      x.mom
    );

  const isMomHot =
    Number.isFinite(
      mom
    ) &&
    mom > 10;

  return `
    <div
      class="
        revenue-card
        ${
          isMomHot
            ? "mom-hot"
            : ""
        }
      "
    >

      ${
        isMomHot
          ? `
            <div class="mom-hot-glow"></div>
          `
          : ""
      }

      <div class="top">

        <div>

          <span class="stock-name">
            ${
              x.name ||
              x.ticker
            }
          </span>

          <span class="ticker">
            ${
              x.ticker ||
              ""
            }
          </span>

        </div>

        ${
          isMomHot
            ? `
              <span class="mom-hot-badge">
                MoM &gt; 10%
              </span>
            `
            : ""
        }

      </div>

      <div class="rev">
        ${
          fmtNum(
            x.revenue_100m,
            2
          )
        }
        億
      </div>

      <div class="rev-label">
        單月營收
      </div>

      <div class="changes">

        <span>
          <small>
            MoM
          </small>

          <b
            class="${
              cl(
                x.mom
              )
            }"
          >
            ${
              pct(
                x.mom
              )
            }
          </b>
        </span>

        <span>
          <small>
            YoY
          </small>

          <b
            class="${
              cl(
                x.yoy
              )
            }"
          >
            ${
              pct(
                x.yoy
              )
            }
          </b>
        </span>

      </div>

    </div>
  `;
}

function dedupeRevenueStocks(
  sectors
) {
  return [
    ...new Map(
      (sectors || [])
        .flatMap(
          sec =>
            sec.stocks ||
            []
        )
        .map(
          x => [
            x.ticker,
            x
          ]
        )
    ).values()
  ];
}

/* -------------------------------------------------
   月營收頁
------------------------------------------------- */

async function monthlyRevenue(force = false) {
  const d =
    await J(
      "./data/monthly_revenue.json",
      { force }
    );

  if ($("#revenueMonthBadge")) {
    $("#revenueMonthBadge")
      .textContent =
        d.month_label
          ? `目前顯示 ${d.month_label}`
          : "尚無資料";
  }

  const revenueHeroP =
    $("#monthlyRevenue .hero p");

  if (revenueHeroP) {
    revenueHeroP.textContent =
      "19 個科技族群｜最新已公布月份｜營收、MoM、YoY";
  }

  if ($("#revenueStatus")) {
    $("#revenueStatus")
      .textContent =
        d.updated_at
          ? `最後更新 ${d.updated_at}｜MoM > 10%：金色標示`
          : "尚未產生月營收資料";
  }

  const sectors =
    d.sectors ||
    [];

  const tabs =
    $("#revenueSectorTabs");

  let selector =
    document.querySelector(
      "#revenueSectorPicker"
    );

  if (
    !selector &&
    tabs
  ) {
    selector =
      document.createElement(
        "div"
      );

    selector.id =
      "revenueSectorPicker";

    selector.className =
      "revenue-sector-picker";

    tabs.before(
      selector
    );
  }

  if (selector) {
    selector.innerHTML = `
      <label for="revenueSectorSelect">
        選擇族群
      </label>

      <div class="revenue-select-wrap">

        <select id="revenueSectorSelect">

          <option value="all">
            全部族群
          </option>

          ${
            sectors
              .map(
                s => `
                  <option value="${s.name}">
                    ${s.name}
                  </option>
                `
              )
              .join("")
          }

        </select>

        <span class="revenue-select-arrow">
          ⌄
        </span>

      </div>
    `;

    const sectorSelect =
      selector.querySelector(
        "#revenueSectorSelect"
      );

    if (sectorSelect) {
      sectorSelect.value =
        revenueSectorSelected;

      sectorSelect.onchange =
        () => {
          revenueSectorSelected =
            sectorSelect.value;

          monthlyRevenue(false);
        };
    }
  }

  let sortBox =
    document.querySelector(
      "#revenueMomSort"
    );

  if (
    !sortBox &&
    tabs
  ) {
    sortBox =
      document.createElement(
        "div"
      );

    sortBox.id =
      "revenueMomSort";

    sortBox.className =
      "revenue-sort-row";

    tabs.before(
      sortBox
    );
  }

  if (sortBox) {
    sortBox.innerHTML = `
      <button
        type="button"
        class="
          week-pill
          revenue-sort-pill
          ${
            revenueMomSort
              ? "active"
              : ""
          }
        "
        aria-pressed="${revenueMomSort}"
      >
        ↓ MoM 高→低
      </button>

      <span class="revenue-sort-note">
        ${
          revenueMomSort
            ? "再次點擊恢復族群原排序"
            : "MoM > 10% 個股會以金色標示"
        }
      </span>
    `;

    sortBox
      .querySelector(
        "button"
      )
      .onclick =
      () => {
        revenueMomSort =
          !revenueMomSort;

        monthlyRevenue(false);
      };
  }

  if (tabs) {
    tabs.innerHTML = `

      <button
        class="
          week-pill
          ${
            revenueSectorSelected === "all"
              ? "active"
              : ""
          }
        "
        data-rev-sec="all"
      >
        全部族群
      </button>

      ${
        sectors
          .map(
            s => `
              <button
                class="
                  week-pill
                  ${
                    revenueSectorSelected === s.name
                      ? "active"
                      : ""
                  }
                "
                data-rev-sec="${s.name}"
              >
                ${s.name}
              </button>
            `
          )
          .join("")
      }

    `;

    $$(
      "[data-rev-sec]"
    )
      .forEach(
        b => {
          b.onclick =
            () => {
              revenueSectorSelected =
                b.dataset.revSec;

              monthlyRevenue(false);
            };
        }
      );
  }

  const selectedSectors =
    revenueSectorSelected === "all"
      ? sectors
      : sectors.filter(
          s =>
            s.name ===
            revenueSectorSelected
        );

  let list;

  if (revenueMomSort) {
    let stocks;

    if (
      revenueSectorSelected ===
      "all"
    ) {
      stocks =
        dedupeRevenueStocks(
          selectedSectors
        );
    } else {
      stocks = [
        ...(
          selectedSectors[0]
            ?.stocks ||
          []
        )
      ];
    }

    stocks.sort(
      (a, b) =>
        Number(
          b.mom ||
          0
        ) -
        Number(
          a.mom ||
          0
        )
    );

    list =
      stocks.length
        ? [
            {
              name:
                revenueSectorSelected ===
                "all"
                  ? "MoM 排序"
                  : selectedSectors[0]
                      ?.name ||
                    "MoM 排序",

              stocks
            }
          ]
        : [];

  } else {
    list =
      selectedSectors;
  }

  const box =
    $("#revenueSections");

  if (!box) {
    return;
  }

  if (!list.length) {
    box.innerHTML = `
      <div class="card empty">
        目前沒有月營收資料
      </div>
    `;

    return;
  }

  box.innerHTML =
    list
      .map(
        sec => {

          const hotCount =
            (
              sec.stocks ||
              []
            )
              .filter(
                x =>
                  Number(
                    x.mom
                  ) > 10
              )
              .length;

          return `
            <section class="sector-revenue">

              <div class="sector-revenue-head">

                <div>

                  <h2>
                    ${sec.name}
                  </h2>

                  ${
                    hotCount
                    ? `
                        <span class="sector-mom-count">
                          ${hotCount}
                          檔 MoM &gt; 10%
                        </span>
                      `
                      : ""
                  }

                </div>

                <span>
                  ${
                    (
                      sec.stocks ||
                      []
                    ).length
                  }
                  檔
                </span>

              </div>
              <div class="revenue-grid">

                ${
                  (
                    sec.stocks ||
                    []
                  )
                    .map(
                      revenueCard
                    )
                    .join("")
                }

              </div>

            </section>
          `;
        }
      )
      .join("");
}

/* -------------------------------------------------
   導覽排序
------------------------------------------------- */

function reorderNavigation() {
  const nav =
    document.querySelector(
      "header nav"
    );

  if (nav) {
    const heatBtn =
      nav.querySelector(
        '[data-p="heat"]'
      );

    const selfBtn =
      nav.querySelector(
        '[data-p="selfReports"]'
      );

    if (
      heatBtn &&
      selfBtn
    ) {
      nav.insertBefore(
        heatBtn,
        selfBtn
      );
    }
  }

  const select =
    $("#mobileNav");

  if (select) {
    const heatOption =
      select.querySelector(
        'option[value="heat"]'
      );

    const selfOption =
      select.querySelector(
        'option[value="selfReports"]'
      );

    if (
      heatOption &&
      selfOption
    ) {
      select.insertBefore(
        heatOption,
        selfOption
      );
    }
  }
}

/* -------------------------------------------------
   固定返回總覽按鈕
------------------------------------------------- */

function setupBackHomeButton() {
  let btn =
    document.getElementById(
      "backHomeBtn"
    );

  if (!btn) {
    btn =
      document.createElement(
        "button"
      );

    btn.id =
      "backHomeBtn";

    btn.type =
      "button";

    btn.setAttribute(
      "aria-label",
      "返回總覽"
    );

    btn.innerHTML = `
      <span class="back-home-icon">
        ←
      </span>

      <span>
        總覽
      </span>
    `;

    document.body
      .appendChild(
        btn
      );
  }

  const refresh =
    () => {
      const active =
        document.querySelector(
          ".page.active"
        );

      const isHome =
        !active ||
        active.id ===
          "home";

      btn.classList.toggle(
        "show",
        !isHome
      );
    };

  btn.onclick =
    () => {
      if (
        typeof page ===
        "function"
      ) {
        page(
          "home"
        );
      }

      refresh();
    };

  const observer =
    new MutationObserver(
      refresh
    );

  const main =
    document.querySelector(
      "main"
    ) ||
    document.body;

  observer.observe(
    main,
    {
      subtree: true,
      attributes: true,
      attributeFilter: [
        "class"
      ]
    }
  );

  refresh();
}

/* -------------------------------------------------
   各分頁更新資訊
------------------------------------------------- */

const pageUpdateConfig = {
  heat: {
    label:
      "交易日每 2 分鐘",

    file:
      "./data/heatmap.json"
  },

  selfReports: {
    label:
      "每 30 分鐘",

    file:
      "./data/self_reports.json"
  },

  flows: {
    label:
      "交易日收盤後",

    file:
      "./data/institutional_compact.json"
  },

  volume: {
    label:
      "交易日收盤後",

    file:
      "./data/volume.json"
  },

  turnover: {
    label:
      "交易日收盤後",

    file:
      "./data/turnover.json"
  },

  marginLending: {
    label:
      "交易日收盤後",

    file:
      "./data/margin_lending.json"
  },

  ai: {
    label: "交易日收盤後及開盤前",
    file: "./data/ai_m7_live.json"
  },

  reports: {
    label:
      "有新報告時更新",

    file:
      "./data/reports.json"
  },

  holders: {
    label:
      "週六 15:00",

    file:
      "./data/holders.json"
  },

  monthlyRevenue: {
    label:
      "每月 1–15 日定時檢查",

    file:
      "./data/monthly_revenue.json"
  }
};

function formatUpdateTime(
  raw
) {
  if (!raw) {
    return "尚無更新紀錄";
  }

  return String(raw)
    .replace(
      "T",
      " "
    )
    .replace(
      "+08:00",
      ""
    );
}

async function setupPageUpdateMeta(
  pageId
) {
  const id =
    pageId ||
    document.querySelector(
      ".page.active"
    )?.id;

  const cfg =
    pageUpdateConfig[id];

  if (!cfg) {
    return;
  }

  const section =
    document.getElementById(
      id
    );

  if (!section) {
    return;
  }

  const hero =
    section.querySelector(
      ".hero"
    );

  if (!hero) {
    return;
  }

  let data =
    {};

  try {
    data =
      await J(
        cfg.file
      );
  } catch (e) {
    data = {};
  }

  const actual =
    data.updated_at ||
    data.date ||
    data.month_label ||
    "";

  let meta =
    section.querySelector(
      ".page-update-meta"
    );

  if (!meta) {
    meta =
      document.createElement(
        "div"
      );

    meta.className =
      "page-update-meta";

    hero.insertAdjacentElement(
      "afterend",
      meta
    );
  }

  if (id === "reports") {
    meta.innerHTML = `<span><b>最後更新</b> ${formatUpdateTime(actual)}</span>`;
    return;
  }

  meta.innerHTML = `
    <span class="page-update-dot"></span>

    <span>
      <b>
        更新頻率
      </b>

      ${cfg.label}
    </span>

    <span class="page-update-separator">
      ·
    </span>

    <span>
      <b>
        ${id === "ai" ? "最新訊號日" : "最後更新"}
      </b>

      ${
        formatUpdateTime(
          actual
        )
      }
    </span>
  `;
}

/* -------------------------------------------------
   字體大小控制
------------------------------------------------- */

const FONT_LEVELS = [
  0.95,
  1,
  1.1,
  1.2
];

function applyFontScale(
  scale
) {
  const safeScale =
    FONT_LEVELS.includes(
      scale
    )
      ? scale
      : 1;

  document.documentElement
    .style.setProperty(
      "--user-font-scale",
      safeScale
    );

  localStorage.setItem(
    "tw-font-scale",
    String(
      safeScale
    )
  );

  const value =
    document.querySelector(
      "#fontScaleValue"
    );

  if (value) {
    value.textContent =
      `${
        Math.round(
          safeScale *
          100
        )
      }%`;
  }
}

function setupFontScaleControl() {
  const headerActions =
    document.querySelector(
      ".header-actions"
    );

  if (!headerActions) {
    return;
  }

  if (
    document.getElementById(
      "fontScaleControl"
    )
  ) {
    return;
  }

  const saved =
    Number(
      localStorage.getItem(
        "tw-font-scale"
      ) ||
      1
    );

  applyFontScale(
    FONT_LEVELS.includes(
      saved
    )
      ? saved
      : 1
  );

  const wrap =
    document.createElement(
      "div"
    );

  wrap.id =
    "fontScaleControl";

  wrap.className =
    "font-scale-control";

  wrap.innerHTML = `
    <button
      type="button"
      id="fontScaleToggle"
      class="font-scale-toggle"
      aria-label="調整字體大小"
    >
      Aa
    </button>

    <div
      id="fontScaleMenu"
      class="font-scale-menu"
    >

      <button
        type="button"
        data-font-action="minus"
        aria-label="縮小字體"
      >
        A−
      </button>

      <span id="fontScaleValue">
        100%
      </span>

      <button
        type="button"
        data-font-action="plus"
        aria-label="放大字體"
      >
        A+
      </button>

    </div>
  `;

  headerActions.prepend(
    wrap
  );

  const toggle =
    wrap.querySelector(
      "#fontScaleToggle"
    );

  const menu =
    wrap.querySelector(
      "#fontScaleMenu"
    );

  toggle.onclick =
    e => {
      e.stopPropagation();

      menu.classList.toggle(
        "show"
      );
    };

  wrap
    .querySelector(
      '[data-font-action="minus"]'
    )
    .onclick =
      e => {
        e.stopPropagation();

        const current =
          Number(
            localStorage.getItem(
              "tw-font-scale"
            ) ||
            1
          );

        const index =
          Math.max(
            0,
            FONT_LEVELS.indexOf(
              current
            )
          );

        applyFontScale(
          FONT_LEVELS[
            Math.max(
              0,
              index - 1
            )
          ]
        );
      };

  wrap
    .querySelector(
      '[data-font-action="plus"]'
    )
    .onclick =
      e => {
        e.stopPropagation();

        const current =
          Number(
            localStorage.getItem(
              "tw-font-scale"
            ) ||
            1
          );

        const index =
          Math.max(
            0,
            FONT_LEVELS.indexOf(
              current
            )
          );

        applyFontScale(
          FONT_LEVELS[
            Math.min(
              FONT_LEVELS.length -
              1,
              index + 1
            )
          ]
        );
      };

  document.addEventListener(
    "click",
    e => {
      if (
        !wrap.contains(
          e.target
        )
      ) {
        menu.classList.remove(
          "show"
        );
      }
    }
  );

  applyFontScale(
    FONT_LEVELS.includes(
      saved
    )
      ? saved
      : 1
  );
}

/* -------------------------------------------------
   首頁版面順序
------------------------------------------------- */

function setupHomeOrder() {
  const home =
    document.getElementById(
      "home"
    );

  const hero =
    home?.querySelector(
      ".hero"
    );

  const rail =
    document.getElementById(
      "featureRail"
    );

  if (
    !home ||
    !hero ||
    !rail
  ) {
    return;
  }

  home.insertBefore(
    rail,
    hero
  );

  const homeCards =
    document.getElementById(
      "homeCards"
    );

  const topSectors =
    document.getElementById(
      "topSectors"
    );

  if (homeCards) {
    homeCards.style.display =
      "none";
  }

  if (topSectors) {
    topSectors.style.display =
      "none";

    const oldSection =
      topSectors
        .previousElementSibling;

    if (
      oldSection &&
      oldSection.classList.contains(
        "section"
      )
    ) {
      oldSection.style.display =
        "none";
    }
  }
}

/* -------------------------------------------------
   自結 / 月營收 Lazy Load
------------------------------------------------- */

const extraLoading =
  new Map();

function loadExtraPage(id) {
  let fn =
    null;

  if (
    id ===
    "selfReports"
  ) {
    fn =
      selfReports;
  }

  if (
    id ===
    "monthlyRevenue"
  ) {
    fn =
      monthlyRevenue;
  }

  if (!fn) {
    return;
  }

  if (
    extraLoading.has(
      id
    )
  ) {
    return extraLoading.get(
      id
    );
  }

  const promise =
    Promise.resolve()
      .then(
        () =>
          fn(false)
      )
      .finally(
        () => {
          extraLoading.delete(
            id
          );
        }
      );

  extraLoading.set(
    id,
    promise
  );

  return promise;
}

function bindExtraLazyPages() {
  if (
    typeof page !==
    "function"
  ) {
    return;
  }

  const originalPage =
    page;

  page =
    function(id) {

      originalPage(id);

      requestAnimationFrame(
        () => {

          loadExtraPage(id);

          setupPageUpdateMeta(
            id
          );

        }
      );
    };
}

/* -------------------------------------------------
   啟動
------------------------------------------------- */

setupPageHistory();

reorderNavigation();

buildFeatureRail();

setupHomeOrder();

/*
 * 首頁先直接建立 Market Pulse 外框
 * 不等任何 JSON
 */
ensureMarketPulse();

// Apply deep links before deciding whether the home pulse is needed.
function prepareHomePulse() {
  const home = document.getElementById("home");
  if (!home) return;
  const onHome = new MutationObserver(start);
  function start() {
    if (!home.classList.contains("active")) return;
    onHome.disconnect();
    buildMarketPulse(false);
  }
  onHome.observe(home, {attributes:true, attributeFilter:["class"]});
  start();
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", prepareHomePulse, {once:true});
} else prepareHomePulse();

setupSelfReportSearch();

setupFontScaleControl();

setupBackHomeButton();

bindExtraLazyPages();

/*
 * 只處理目前真的正在看的分頁
 */
requestAnimationFrame(
  () => {

    const id =
      document.querySelector(
        ".page.active"
      )?.id ||
      "home";

    loadExtraPage(
      id
    );

    setupPageUpdateMeta(
      id
    );

  }
);

console.log(
  "[UI] performance module ready"
);


/* Keep shared navigation inside the visible viewport on mobile browsers. */
(function setupVisibleViewportNavigation() {
  const style = document.createElement("style");
  style.id = "visibleViewportNavigationStyle";
  style.textContent = `
    #backHomeBtn, #toTop {
      position:fixed!important;
      bottom:calc(16px + env(safe-area-inset-bottom,0px));
      transition:opacity .18s ease, transform .18s ease!important;
    }
  `;
  document.head.appendChild(style);

  let frame = 0;
  function update() {
    frame = 0;
    const viewport = window.visualViewport;
    const visibleHeight = viewport?.height || window.innerHeight;
    const visibleWidth = viewport?.width || window.innerWidth;
    const offsetTop = viewport?.offsetTop || 0;
    const offsetLeft = viewport?.offsetLeft || 0;
    const bottom = offsetTop + visibleHeight;
    for (const id of ["backHomeBtn", "toTop"]) {
      const button = document.getElementById(id);
      if (!button || button.closest("header")) continue;
      const rect = button.getBoundingClientRect();
      const height = rect.height || button.offsetHeight;
      const width = rect.width || button.offsetWidth;
      if (!height || !width) continue;
      const values = {
        bottom: "auto",
        top: `calc(${bottom - height}px - 16px - env(safe-area-inset-bottom, 0px))`,
        right: "auto",
        left: id === "backHomeBtn"
          ? `calc(${offsetLeft + 16}px + env(safe-area-inset-left, 0px))`
          : `calc(${offsetLeft + visibleWidth - width - 16}px - env(safe-area-inset-right, 0px))`
      };
      for (const [name, value] of Object.entries(values)) {
        if (button.style.getPropertyValue(name) !== value)
          button.style.setProperty(name, value, "important");
      }
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  for (const event of ["resize", "scroll", "orientationchange", "pageshow"])
    window.addEventListener(event, schedule, {passive:true});
  window.visualViewport?.addEventListener("resize", schedule, {passive:true});
  window.visualViewport?.addEventListener("scroll", schedule, {passive:true});
  document.addEventListener("visibilitychange", schedule);
  // The two existing modules may create their buttons after this script loads.
  new MutationObserver(schedule).observe(document.body, {childList:true});
  if (window.ResizeObserver) {
    const sizes = new ResizeObserver(schedule);
    const watch = () => {
      for (const id of ["backHomeBtn", "toTop"]) {
        const button = document.getElementById(id);
        if (button) sizes.observe(button);
      }
    };
    watch();
    new MutationObserver(watch).observe(document.body, {childList:true});
  }
  schedule();
})();




/* V10: Single owner for self-report date and EPS cards.
 * Calendar emits tw-self-date; ui_v2.js alone updates state and cards.
 */
(function installSelfReportDateBridge() {
  document.addEventListener('tw-self-date', function (event) {
    if (!event.target?.closest?.('#selfReports')) return;
    event.stopImmediatePropagation();
    const value = String(event.detail?.date ?? '');
    window.__twSelfChosenDate = value;
    selfReportDate = value;
    const select = document.getElementById('selfReportDateSelect');
    if (select && select.value !== value) {
      if (value && !Array.from(select.options).some(o => o.value === value)) {
        select.add(new Option(value, value));
      }
      select.value = value;
    }
    selfReports(false).catch(console.warn);
  }, true);
})();


// Cross-page stock navigation: reuse the self-report renderer and date owner.
window.StockNavSelf={
 capture:()=>({query:selfReportSearch,date:selfReportDate,chosen:window.__twSelfChosenDate}),
 restore:async saved=>{selfReportSearch=saved.query;selfReportDate=saved.date;window.__twSelfChosenDate=saved.chosen;const input=document.getElementById('selfReportSearchInput');if(input)input.value=selfReportSearch;await selfReports(false);},
 open:async code=>{selfReportSearch=code;selfReportDate='';window.__twSelfChosenDate='';const input=document.getElementById('selfReportSearchInput');if(input)input.value=code;await selfReports(false);}
};
