import {readSnapshot, classify, sectorChoices, momentum, selectScope} from "./advanced_flows_model.mjs?v=20261221-4";

const page = document.getElementById("flows");
const modes = document.getElementById("flowMode");
const panel = document.getElementById("advancedFlows");
const find = selector => panel.querySelector(selector);
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const labels = {trust: "投信", foreign: "外資"};
const source = "./data/advanced_flows.json";
const lots = new Intl.NumberFormat("zh-TW", {maximumFractionDigits: 0, signDisplay: "exceptZero"});
const pct = (n, boundaries = [scope.threshold]) => {
  if (n === null) return "—";
  if (n !== 0 && Math.abs(n) < 0.0001) return n > 0 ? "&lt;0.0001%" : "&gt;−0.0001%";
  // Rounded labels must not put a stock on the wrong side of a cutoff.
  const boundary = boundaries.find(b => n !== b && Number(n.toFixed(2)) === b);
  if (boundary !== undefined && Number(n.toFixed(4)) === boundary) {
    return (n > boundary ? "＞" : "＜") + boundary + "%";
  }
  return n.toFixed(boundary !== undefined || (n !== 0 && Math.abs(n) < 0.01) ? 4 : 2) + "%";
};
const color = n => n > 0 ? "af-buy" : n < 0 ? "af-sell" : "";
const scope = {type: "custom", sectors: null, threshold: 1};
// Null in custom mode follows the full list, including newly added sectors.
const activeSectors = () => scope.type === "all" ? null : scope.sectors ?? sectorNames;
const defaults = {investor: "trust", group: "strong", signal: "", query: "", sort: "pct"};
const filters = {...defaults};
let snapshot, universe, selected, sectorNames;
let request = 0;

function matches(row, investor, group) {
  if (group === "all") return true;
  if (group === "dual") return Math.min(row.trust.pct, row.foreign.pct) > scope.threshold;
  if (group === "both") return Math.min(row.trust.pct, row.foreign.pct) > 0;
  return classify(row, investor, scope.threshold) === group;
}

function counts(rows) {
  const count = (investor, group) => rows.filter(row => matches(row, investor, group)).length;
  return {
    trust: count("trust", "strong"), watch: count("trust", "watch"),
    foreign: count("foreign", "strong"), dual: count("trust", "dual")
  };
}

function summary(rows) {
  const n = counts(rows);
  const cards = [
    ["trust", "strong", "投信高強度", n.trust, "＞" + scope.threshold + "%"],
    ["trust", "watch", "投信觀察", n.watch, "0 ～ " + scope.threshold + "% 之間"],
    ["foreign", "strong", "外資高強度", n.foreign, "＞" + scope.threshold + "%"],
    ["trust", "dual", "雙法人同步", n.dual, "雙方皆 ＞" + scope.threshold + "%"]
  ];
  return cards.map(([investor, group, label, total, rule]) => `
    <button type="button" data-investor="${investor}" data-group="${group}">
      <span>${label}</span><b>${total}<small> 檔</small></b><small>${rule}</small>
    </button>`).join("");
}

function leaders(rows, investor, scale) {
  const top = rows.filter(row => row[investor].pct > 0)
    .sort((a, b) => b[investor].pct - a[investor].pct).slice(0, 5);
  return `<div class="af-box af-${investor}">
    <h3>${labels[investor]}買超前五 <small>20 日占股本</small></h3>
    ${top.map(row => `<button class="af-bar" type="button" data-stock="${esc(row.ticker)}">
      <span>${esc(row.name)}</span><span class="af-track"><i style="width:${row[investor].pct * 100 / scale}%"></i></span>
      <b>${pct(row[investor].pct)}</b></button>`).join("") || '<p>無正買超個股</p>'}
  </div>`;
}

function sectorStats(rows) {
  return (scope.sectors ?? sectorNames).map(name => {
    const members = rows.filter(row => row.sectors.includes(name));
    return {name, total: members.length, ...counts(members)};
  }).sort((a,b) => (b.trust + b.foreign) - (a.trust + a.foreign));
}

function highlights(rows, sectors) {
  const notes = [];
  if (sectors.length > 1) {
    for (const [key, label] of Object.entries(labels)) {
      const max = Math.max(...sectors.map(s => s[key]));
      if (!max) continue;
      const leaders = sectors.filter(s => s[key] === max);
      const names = leaders.slice(0, 2).map(s => esc(s.name)).join("、");
      const tie = leaders.length > 2 ? "等 " + leaders.length + " 個族群" : "";
      notes.push(`${label}高強度以${names}${tie}最多（${leaders.length > 1 ? "各 " : ""}${max} 檔）`);
    }
  }
  const dual = rows.filter(row => matches(row, "trust", "dual"))
    .sort((a,b) => Math.min(b.trust.pct, b.foreign.pct) - Math.min(a.trust.pct, a.foreign.pct));
  if (dual.length) {
    const names = dual.slice(0,3).map(r => esc(r.name)).join("、");
    notes.push(`<strong>${names}</strong>${dual.length > 3 ? "等 " + dual.length + " 檔" : ""}獲雙法人同步買超逾 ${scope.threshold}% 股本`);
  }
  return notes.length ? `<div class="af-highlights">${notes.join("。")}。</div>` : "";
}

function comparison(sectors) {
  return `<div class="af-box af-sectors">
    <h3>族群比較 <small>各族群符合條件的檔數</small></h3>
    <div class="af-sector"><span>族群</span><span>有效</span><span>投信</span><button type="button" data-watch-help aria-haspopup="dialog" aria-label="投信觀察的說明">投信觀察<span aria-hidden="true">!</span></button><span>外資</span></div>
    <div class="af-sector-list">
    ${sectors.map(s => `<button type="button" class="af-sector" data-sector="${esc(s.name)}">
      <span>${esc(s.name)}</span><span>${s.total}</span>
      <b class="af-trust">${s.total ? s.trust : "—"}</b><span>${s.total ? s.watch : "—"}</span><b class="af-foreign">${s.total ? s.foreign : "—"}</b>
    </button>`).join("")}
    </div>
  </div>`;
}

function signals(rows) {
  const links = [];
  for (const investor of Object.keys(labels)) {
    const strong = rows.filter(row => matches(row, investor, "strong"));
    for (const signal of ["近週集中", "由賣轉買", "近週轉賣"]) {
      const count = strong.filter(r => momentum(r[investor]) === signal).length;
      if (count) links.push(`<button type="button" data-group="strong" data-investor="${investor}" data-signal="${signal}">
        ${labels[investor]}${signal} <b>${count}</b></button>`);
    }
  }
  return links.length ? `<div class="af-signals"><strong>高強度動向</strong>${links.join("")}</div>` : "";
}

function range(n) {
  const dates = universe.dates;
  return dates.at(-n).slice(5).replace("-", "/") + "–" + dates.at(-1).slice(5).replace("-", "/");
}

function coverage() {
  const {rows, excluded} = selected;
  const dates = universe.dates;
  return `<div class="af-meta">
    <div class="af-asof"><span>籌碼截至 <strong>${dates[19]}</strong></span>
      <span>最後更新 <strong>${esc(window.flowCache.time(snapshot.updated_at))}</strong></span></div>
    <span>20 日 ${range(20)}　5 日 ${range(5)}</span>
    ${scope.type === "custom" ? `<span>已選 ${activeSectors().length} 個族群</span>` : ""}
    <span>納入 ${rows.length} / ${rows.length + excluded.length} 檔</span>
    <span id="afFreshness" role="status"></span>
  </div>`;
}

function options(entries, value) {
  return Object.entries(entries).map(([k, v]) =>
    `<option value="${esc(k)}"${k === String(value) ? " selected" : ""}>${esc(v)}</option>`).join("");
}

function renderPanel() {
  selected = selectScope(universe, activeSectors());
  const {rows} = selected;
  const sectors = sectorStats(rows);
  const scale = Math.max(0, ...rows.map(r => Math.max(r.trust.pct, r.foreign.pct)));
  const groups = {strong: "高強度", watch: "觀察", dual: "雙法人同步", both: "共同買超", all: "全部個股"};
  panel.innerHTML = `
    <div class="af-tools">
      <div class="af-scope" role="group" aria-label="研究範圍">
        <button type="button" data-scope="custom" aria-haspopup="dialog" aria-label="自選族群" aria-pressed="${scope.type === "custom"}">自選族群 ▾</button>
        <button type="button" data-scope="all" aria-pressed="${scope.type === "all"}">全部追蹤股</button>
      </div>
      <label>20 日淨買超占股本門檻 <select id="afThreshold">${[0.5,1,2,3].map(n => `<option value="${n}"${n === scope.threshold ? " selected" : ""}>${n}%</option>`).join("")}</select></label>
    </div>
    ${coverage()}
    ${!rows.length ? '<p role="status">此範圍沒有可計算的個股，請切換族群。</p>' : `
    <div class="af-kpis">${summary(rows)}</div>
    ${highlights(rows, sectors)}
    <div class="af-overview">
      ${leaders(rows, "trust", scale)}${leaders(rows, "foreign", scale)}${comparison(sectors)}
    </div>
    ${signals(rows)}
    <div class="af-box af-detail" tabindex="-1">
      <h3>個股明細 <small id="afCount" aria-live="polite"></small></h3>
      <div class="af-filters">
        <select aria-label="法人" data-filter="investor">${options(labels, filters.investor)}</select>
        <select aria-label="強度" data-filter="group">${options(groups, filters.group)}</select>
        <select aria-label="近期動向" data-filter="signal">${options({"":"全部動向", "近週集中":"近週集中", "由賣轉買":"由賣轉買", "近週轉賣":"近週轉賣", "近週持平":"近週持平", "週買超未過半":"0＜近 5 日占比＜50%"}, filters.signal)}</select>
        <select aria-label="排序" data-filter="sort">${options({pct:"占股本最高",week:"5 日買超最多",month:"20 日買超最多",pace:"近 5 日占比最高"}, filters.sort)}</select>
        <input type="search" placeholder="代號或名稱" aria-label="搜尋明細內的股票" value="${esc(filters.query)}">
      </div>
      <div id="afResults"></div>
    </div>`}`;
  if (rows.length) renderTable();
}

function paceButton(row, investor) {
  const value = pct(row[investor].pace, [50, 100]);
  return `<button type="button" data-pace="${esc(row.ticker)}" aria-haspopup="dialog"
    aria-label="查看${esc(row.name)}${labels[investor]}近 5 日占比 ${value} 的說明">${value}<span aria-hidden="true">!</span></button>`;
}

function showWatchHelp() {
  const names = selected.rows.filter(row => matches(row, "trust", "watch"))
    .sort((a, b) => b.trust.pct - a.trust.pct);
  const dialog = document.createElement("dialog");
  dialog.className = "af-watch-help";
  dialog.setAttribute("aria-labelledby", "afWatchTitle");
  dialog.innerHTML = `<h3 id="afWatchTitle">哪些股票列入投信觀察？</h3>
    <p>近 20 個交易日投信合計買超，且淨買超占發行股數的比例大於 0%、低於目前門檻 ${scope.threshold}%。</p>
    <div class="af-example"><strong>目前選取範圍共 ${names.length} 檔</strong>
      <div>${names.slice(0,3).map(row => esc(row.name) + " " + pct(row.trust.pct)).join("、")}${names.length > 3 ? " 等" : ""}</div>
    </div>
    <p>表中的「投信」和「外資」只計入超過 ${scope.threshold}% 的股票。一檔股票可能同時符合投信觀察和外資高強度。</p>
    <form method="dialog"><button autofocus>關閉</button>
      ${names.length ? '<button value="view">查看投信觀察名單</button>' : ""}</form>`;
  panel.append(dialog);
  dialog.onclose = () => {
    dialog.remove();
    if (dialog.returnValue === "view") find(".af-kpis [data-group=watch]").click();
  };
  dialog.showModal();
}

function showPaceHelp(ticker) {
  const row = selected.rows.find(r => r.ticker === ticker);
  const investor = labels[filters.investor];
  const {month, week, pace} = row[filters.investor];
  const volume = n => Math.abs(n) < 0.5 && n !== 0 ? "不到 1 張" : lots.format(Math.abs(n)).replace(/^\+/, "") + " 張";
  let explanation;
  if (pace === null) {
    explanation = "近 20 日合計沒有淨買超，因此不計算占比。";
  } else if (week < 0) {
    explanation = `近 20 日合計買超 ${volume(month)}，但最近 5 日已轉為賣超 ${volume(week)}。`;
  } else if (pace > 100) {
    explanation = `前 15 日合計賣超 ${volume(week - month)}，最近 5 日買超 ${volume(week)}，抵銷賣超後，20 日合計買超 ${volume(month)}。`;
  } else {
    explanation = `近 20 日合計買超 ${volume(month)}，其中最近 5 日淨買超 ${volume(week)}。`;
  }

  const dialog = document.createElement("dialog");
  dialog.className = "af-pace-help";
  dialog.setAttribute("aria-labelledby", "afPaceTitle");
  dialog.innerHTML = `<h3 id="afPaceTitle">近 5 日占比怎麼看？</h3>
    <div class="af-example"><strong>${esc(row.name)} · ${investor}　${pct(pace, [50, 100])}</strong>
      <div>${explanation}</div></div>
    <p>近 5 日淨買超 ÷ 近 20 日淨買超 × 100%。以交易日計算，最近 5 日包含在這 20 日內。</p>
    <ul>
      <li><b>50% 至 100%</b>　至少一半的淨買超集中在最近 5 日。</li>
      <li><b>超過 100%</b>　前 15 日合計賣超，最近 5 日轉買，抵銷賣超後仍有買超。</li>
      <li><b>負值</b>　近 20 日合計買超，但最近 5 日轉為賣超。</li>
    </ul>
    <small>張數四捨五入至整張，占比用原始股數計算。近 20 日淨買超為零或負數時顯示「—」。</small>
    <form method="dialog"><button autofocus>關閉</button></form>`;
  panel.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
}

function renderTable() {
  const {investor, group, signal, sort, query} = filters;
  const other = investor === "trust" ? "foreign" : "trust";
  const search = query.trim().toLowerCase();
  const rows = selected.rows.filter(r => matches(r, investor, group) &&
    (!signal || momentum(r[investor]) === signal) &&
    (r.ticker + r.name).toLowerCase().includes(search));
  const score = r => r[investor][sort] ?? -Infinity;
  rows.sort((a,b) => score(b) - score(a) || b[investor].pct - a[investor].pct);
  const headings = ["股票／族群", "20 日淨張數", "5 日淨張數", labels[investor] + "買超占股本", "近 5 日占比", "近期動向", labels[other] + "買超占股本"];
  find("#afCount").textContent = labels[investor] + " · " + rows.length + " 檔";
  find("#afResults").innerHTML = rows.length ? `<table>
    <thead><tr>${headings.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(row => {
      const m = row[investor];
      const cells = [lots.format(m.month), lots.format(m.week), pct(m.pct), paceButton(row, investor), momentum(m) || "—", pct(row[other].pct)];
      const colors = [color(m.month), color(m.week), color(m.pct), "", "", color(row[other].pct)];
      return `<tr>
        <td><button type="button" data-stock="${esc(row.ticker)}">${esc(row.name)} <small>${esc(row.ticker)}</small></button>
        <small>${esc(row.sectors.join("、") || "未分類")}</small></td>
        ${cells.map((value,i) => `<td class="${colors[i]}" data-label="${headings[i+1]}">${value}</td>`).join("")}
      </tr>`;
    }).join("")}</tbody></table>` : '<p>沒有符合條件的個股，請調整篩選或搜尋內容。</p>';
  panel.querySelectorAll(".af-kpis button").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.group === group &&
      (group === "dual" || button.dataset.investor === investor)));
  });
}

function changeScope(type, sectors) {
  scope.type = type;
  scope.sectors = type === "custom" && sectors.length === sectorNames.length ? null : sectors;
  const investor = filters.investor;
  Object.assign(filters, defaults);
  if (type === "custom") {
    const n = counts(selectScope(universe, sectors).rows);
    if (n[investor]) filters.investor = investor;
    else if (n.foreign) filters.investor = "foreign";
    else if (!n.trust) filters.group = "all";
  }
  renderPanel();
}

function chooseSectors() {
  const dialog = document.createElement("dialog");
  dialog.className = "af-picker";
  dialog.setAttribute("aria-label", "自選族群");
  dialog.innerHTML = `<h3>自選族群 <span class="af-bulk">
    <button type="button" data-select-all>全選</button><button type="button" data-clear>取消全選</button></span></h3>
    <div class="af-return-header"><span>${range(5)}</span><span>近 5 日漲跌幅 ↓</span></div>
    <div class="af-checks">${sectorChoices(snapshot).map(({name, change}) => `
      <label><input type="checkbox" value="${esc(name)}" ${(!scope.sectors || scope.sectors.includes(name)) ? "checked" : ""}>
        <span>${esc(name)}</span><b class="${color(change)}">${change === null ? "—" : (change > 0 ? "+" : "") + change.toFixed(2) + "%"}</b>
      </label>
    `).join("")}</div>
    <footer><button type="button" data-cancel>取消</button><button type="button" data-apply></button></footer>`;
  panel.append(dialog);
  const apply = find("[data-apply]");
  const checked = () => [...dialog.querySelectorAll("input:checked")].map(box => box.value);
  const update = () => {
    const n = checked().length;
    apply.disabled = !n;
    dialog.querySelector("[data-select-all]").disabled = n === sectorNames.length;
    dialog.querySelector("[data-clear]").disabled = !n;
    apply.textContent = "套用 " + n + " 個族群";
  };
  dialog.onchange = update;
  const checkAll = value => {
    dialog.querySelectorAll("input").forEach(box => box.checked = value);
    update();
  };
  dialog.querySelector("[data-select-all]").onclick = () => checkAll(true);
  dialog.querySelector("[data-clear]").onclick = () => checkAll(false);
  find("[data-cancel]").onclick = () => dialog.close();
  apply.onclick = () => {
    const names = checked();
    dialog.close();
    changeScope("custom", names);
  };
  dialog.onclose = () => dialog.remove();
  update();
  dialog.showModal();
}

panel.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const {scope: type, sector, investor, group, stock, signal} = button.dataset;
  if (button.hasAttribute("data-watch-help")) showWatchHelp();
  else if (button.dataset.pace) showPaceHelp(button.dataset.pace);
  else if (type === "custom") chooseSectors();
  else if (type === "all") changeScope("all", null);
  else if (sector) changeScope("custom", [sector]);
  else if (group) {
    Object.assign(filters, defaults, {investor, group, signal: signal || ""});
    for (const field of panel.querySelectorAll("[data-filter]")) field.value = filters[field.dataset.filter];
    find("input[type=search]").value = "";
    renderTable();
    find(".af-detail").focus({preventScroll:true});
    find(".af-detail").scrollIntoView({block:"start"});
  } else if (stock) {
    const list = [...button.closest(".af-box").querySelectorAll("[data-stock]")].map(el => ({
      ticker: el.dataset.stock, sector: ""
    }));
    window.StockNavChart.openChips(stock, list);
  } else if (button.hasAttribute("data-retry")) {
    refresh(true);
  }
});

panel.addEventListener("change", ({target}) => {
  if (target.id === "afThreshold") {
    scope.threshold = Number(target.value);
    renderPanel();
  } else if (target.dataset.filter) {
    filters[target.dataset.filter] = target.value;
    renderTable();
  }
});

panel.addEventListener("input", ({target}) => {
  if (target.type === "search") {
    filters.query = target.value;
    renderTable();
  }
});

function display(data, note) {
  const sameRun = snapshot?.sectorReturns5d && data?.updated_at && data.updated_at === snapshot.updated_at &&
    data.as_of_date === snapshot.as_of_date && data.master_updated_at === snapshot.master_updated_at;
  if (!universe || (data !== snapshot && !sameRun)) {
    universe = readSnapshot(data);
    sectorNames = data.sectorNames;
    snapshot = data;
    renderPanel();
  }
  find("#afFreshness").textContent = note;
  panel.dataset.date = data.as_of_date;
}

async function refresh(force = false) {
  const id = ++request;
  if (!universe) {
    panel.innerHTML = '<div class="af-loading" role="status">載入進階籌碼…</div>';
    const cached = window.flowCache.read(source);
    if (cached) {
      try { display(cached, "上次資料，更新中…"); } catch { universe = null; }
    }
  }
  try {
    const data = await window.J(source, {force});
    if (id !== request) return;
    if (window.isJsonStale(source)) throw new Error("下載失敗");
    const dialog = find("dialog[open]");
    if (dialog) {
      dialog.addEventListener("close", () => { if (id === request) refresh(); }, {once:true});
      return;
    }
    display(data, "");
    window.flowCache.save(source, data);
  } catch {
    const retry = '<button data-retry>重試</button>';
    if (universe) find("#afFreshness").innerHTML = "更新失敗，顯示上次資料 " + retry;
    else panel.innerHTML = `<p role="alert">無法載入進階籌碼。${retry}</p>`;
  }
}

window.refreshAdvancedFlows = refresh;
modes.hidden = false;
modes.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button || button.getAttribute("aria-pressed") === "true") return;
  const advanced = button.dataset.mode === "advanced";
  page.classList.toggle("advanced-mode", advanced);
  panel.hidden = !advanced;
  for (const item of modes.children) item.setAttribute("aria-pressed", String(item === button));
  if (advanced) refresh();
  else window.flows();
});
