import {readSnapshot, inGroup, isNew, sectorChoices, momentum, selectScope} from "./advanced_flows_model.mjs?v=20261229-dual-1";

const page = document.getElementById("flows");
const modes = document.getElementById("flowMode");
const panel = document.getElementById("advancedFlows");
const find = selector => panel.querySelector(selector);
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const labels = {trust: "投信", foreign: "外資"};
const sources = {custom: "./data/advanced_flows.json", all: "./data/market_flows.json"};
const marketNames = {twse: "上市", tpex: "上櫃"};
const comparisonColumns = {total: "納入檔數", trust: "投信高強度", watch: "投信觀察", foreign: "外資高強度"};
const comparisonSort = {custom: null, all: null};
const pageSize = 50;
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
  return inGroup(row, investor, group, scope.threshold);
}

const entered = (row, investor, group) => Boolean(universe.previousDate) && isNew(row, investor, group, scope.threshold);
const shortDate = day => day.slice(5).replace("-", "/");
const groupNames = {strong: "高強度", watch: "觀察", dual: "雙法人同步", both: "共同買超"};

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
  return cards.map(([investor, group, label, total, rule]) => {
    const added = rows.filter(row => entered(row, investor, group)).length;
    return `
    <button type="button" data-investor="${investor}" data-group="${group}">
      <span>${label}</span><b>${total}<small> 檔</small></b><small>${rule}${added ? `<em class="af-added">新入選 ${added}</em>` : ""}</small>
    </button>`;
  }).join("");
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
  if (scope.type === "all") {
    return Object.entries(marketNames).map(([market, name]) => {
      const members = rows.filter(row => row.market === market);
      const total = members.length + selected.excluded.filter(row => row.market === market).length;
      return {name, total: members.length, listed: total, ...counts(members)};
    });
  }
  return (scope.sectors ?? sectorNames).map(name => {
    const members = rows.filter(row => row.sectors.includes(name));
    return {name, total: members.length, ...counts(members)};
  }).sort((a,b) => (b.trust + b.foreign) - (a.trust + a.foreign));
}

function highlights(rows, sectors) {
  const notes = [];
  if (scope.type === "custom" && sectors.length > 1) {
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

function comparisonHeading(key, label) {
  const sort = comparisonSort[scope.type];
  const active = sort?.key === key;
  const descending = active && sort.descending;
  const direction = active ? (descending ? "desc" : "asc") : "none";
  const current = active ? (descending ? "目前由多到少，" : "目前由少到多，") : "";
  const action = descending ? "由少到多" : "由多到少";
  return `<button type="button" data-comparison-sort="${key}" aria-pressed="${active}"
    aria-label="${label}，${current}按檔數${action}排序">${label.slice(0,2)}<span>${label.slice(2)}</span><i aria-hidden="true" data-direction="${direction}"></i></button>`;
}

function comparison(sectors) {
  const all = scope.type === "all";
  const label = all ? "市場" : "族群";
  const sort = comparisonSort[scope.type];
  // Keep the default order for ties and the original list for the summary.
  const ordered = sort ? [...sectors].sort((a, b) => {
    if (sort.key !== "total" && (!a.total || !b.total)) return b.total - a.total;
    return (a[sort.key] - b[sort.key]) * (sort.descending ? -1 : 1);
  }) : sectors;
  return `<div class="af-box af-sectors">
    <h3>${label}比較
      ${sort ? '<button type="button" data-reset-comparison>恢復預設排序</button>' :
        `<small>${all ? "上市、上櫃普通股" : "依高強度合計排序"}</small>`}
      <button type="button" data-watch-help aria-haspopup="dialog"><span aria-hidden="true">!</span>指標說明</button>
    </h3>
    <p class="af-comparison-rule">高強度＝近 20 日淨買超占股本超過 <b>${scope.threshold}%</b> 的檔數</p>
    <div class="af-sector af-sector-head"><span>${label}${all ? "" : ` (${sectors.length})`}</span>
      ${Object.entries(comparisonColumns).map(([key, title]) => comparisonHeading(key, title)).join("")}
    </div>
    <div class="af-sector-window">
      <div class="af-sector-list" id="afComparisonList" role="region" aria-label="${label}比較清單">
      ${ordered.map(s => {
        const values = `<span>${s.total}</span><b class="af-trust">${s.total ? s.trust : "—"}</b>
          <span>${s.total ? s.watch : "—"}</span><b class="af-foreign">${s.total ? s.foreign : "—"}</b>`;
        return all
          ? `<div class="af-sector af-exchange"><span>${s.name} <small>${s.listed.toLocaleString("zh-TW")} 檔</small></span>${values}</div>`
          : `<button type="button" class="af-sector" data-sector="${esc(s.name)}"><span>${esc(s.name)}</span>${values}</button>`;
      }).join("")}
      </div>
      <span class="af-sector-rail" aria-hidden="true" hidden><i></i></span>
    </div>
    ${all ? "" : `<div class="af-sector-nav" hidden>
      <span class="af-sector-range"></span>
      <span id="afScrollHint">可上下滑動</span>
      <button type="button" data-sector-more aria-controls="afComparisonList">看更多</button>
    </div>`}
  </div>`;
}

let sectorResize;
function bindSectorScroll() {
  sectorResize?.disconnect();
  sectorResize = null;
  const nav = find(".af-sector-nav");
  if (!nav) return;
  const list = find(".af-sector-list");
  const rows = [...list.children];
  const range = find(".af-sector-range");
  const hint = find("#afScrollHint");
  const more = find("[data-sector-more]");
  const rail = find(".af-sector-rail");
  const thumb = rail.firstElementChild;
  let centers, height, maxScroll, thumbHeight;

  function update() {
    if (nav.hidden) return;
    // Clamp overscroll on iOS. Count a wrapped row when its middle is visible.
    const top = Math.max(0, Math.min(list.scrollTop, maxScroll));
    const first = centers.findIndex(center => center >= top) + 1;
    const next = centers.findIndex(center => center >= top + height);
    const text = `${first}–${next < 0 ? rows.length : next} / ${rows.length}`;
    if (range.textContent !== text) range.textContent = text;
    thumb.style.transform = `translateY(${(height - thumbHeight) * top / maxScroll}px)`;
    const end = maxScroll - top < 1;
    if (end !== nav.hasAttribute("data-end")) {
      nav.toggleAttribute("data-end", end);
      hint.textContent = end ? "已到最後" : "可上下滑動";
      more.textContent = end ? "回到頂端" : "看更多";
    }
  }

  function measure() {
    height = list.clientHeight;
    maxScroll = list.scrollHeight - height;
    rail.hidden = nav.hidden = !height || maxScroll <= 0;
    list.tabIndex = nav.hidden ? -1 : 0;
    if (nav.hidden) return;
    centers = rows.map(row => row.offsetTop + row.offsetHeight / 2);
    thumbHeight = Math.max(22, height * height / list.scrollHeight);
    thumb.style.height = thumbHeight + "px";
    update();
  }

  more.onclick = () => {
    const bottom = list.scrollTop + height;
    const next = rows.find(row => row.offsetTop + row.offsetHeight > bottom + 1);
    const top = nav.hasAttribute("data-end") ? 0 : (next?.offsetTop ?? maxScroll);
    list.scrollTo({top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
  };
  list.addEventListener("scroll", update, {passive:true});
  sectorResize = new ResizeObserver(measure);
  sectorResize.observe(list);
  for (const row of rows) sectorResize.observe(row);
  measure();
}

function sortComparison(key) {
  const previous = comparisonSort[scope.type];
  comparisonSort[scope.type] = key ? {key, descending: previous?.key !== key || !previous.descending} : null;
  find(".af-sectors").outerHTML = comparison(sectorStats(selected.rows));
  bindSectorScroll();
  find(`[data-comparison-sort="${key || "total"}"]`).focus({preventScroll:true});
}

function signals(rows) {
  const links = [];
  for (const investor of Object.keys(labels)) {
    const strong = rows.filter(row => matches(row, investor, "strong"));
    const buttons = [];
    for (const signal of ["近週集中", "由賣轉買", "近週轉賣"]) {
      const count = strong.filter(r => momentum(r[investor]) === signal).length;
      if (count) buttons.push(`<button type="button" data-group="strong" data-investor="${investor}" data-signal="${signal}"
        aria-label="${labels[investor]}${signal} ${count} 檔"><span class="af-wide">${labels[investor]}</span>${signal} <b>${count}</b></button>`);
    }
    // Phones show the investor once per row instead of in every button.
    if (buttons.length) links.push(`<span class="af-signal-row"><em aria-hidden="true">${labels[investor]}</em>${buttons.join("")}</span>`);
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
    ${scope.type === "custom" ? `<span>已選 ${activeSectors().length} 個族群</span>` : "<span>上市、上櫃普通股</span>"}
    <span>納入 ${rows.length.toLocaleString("zh-TW")} / ${(rows.length + excluded.length).toLocaleString("zh-TW")} 檔</span>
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
        <button type="button" data-scope="all" aria-pressed="${scope.type === "all"}">全台股</button>
      </div>
      <label><span><span class="af-wide">20 日淨買超占股本</span>門檻</span> <select id="afThreshold" aria-label="20 日淨買超占股本門檻">${[0.5,1,2,3].map(n => `<option value="${n}"${n === scope.threshold ? " selected" : ""}>${n}%</option>`).join("")}</select></label>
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
        <select aria-label="近期動向" data-filter="signal">${options({"":"全部動向", "近週集中":"近週集中", "由賣轉買":"由賣轉買", "近週轉賣":"近週轉賣", "近週持平":"近週持平", "new":"只看新入選", "週買超未過半":"0＜近 5 日占比＜50%"}, filters.signal)}</select>
        <select aria-label="排序" data-filter="sort">${options({pct:"占股本最高",week:"5 日買超最多",month:"20 日買超最多",pace:"近 5 日占比最高"}, filters.sort)}</select>
        <input type="search" placeholder="代號或名稱" aria-label="搜尋明細內的股票" value="${esc(filters.query)}">
      </div>
      <div id="afResults"></div>
    </div>`}`;
  bindSectorScroll();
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
  dialog.innerHTML = `<h3 id="afWatchTitle">${scope.type === "all" ? "市場" : "族群"}比較怎麼看？</h3>
    <p>表格顯示股票檔數。高強度衡量近期的淨買超力道，無法據此判斷持股集中度。</p>
    <p><b>納入檔數</b>　近 20 個交易日法人資料完整且有發行股數的股票檔數。</p>
    <p><b>投信高強度、外資高強度</b>　分別計算投信、外資近 20 個交易日淨買超股數占發行股數超過 ${scope.threshold}% 的股票檔數。同一檔股票可同時計入兩欄。</p>
    <p><b>投信觀察</b>　投信同期淨買超占股本大於 0% 且低於 ${scope.threshold}% 的股票。剛好等於門檻時，觀察和高強度都不計入。</p>
    <div class="af-example"><strong>目前範圍內有 ${names.length} 檔列入投信觀察</strong>
      <div>${names.slice(0,3).map(row => esc(row.name) + " " + pct(row.trust.pct)).join("、")}${names.length > 3 ? " 等" : ""}</div>
    </div>
    <p>${scope.type === "custom" ? "預設將投信和外資高強度檔數相加，由多到少排列。" : ""}點數字欄的欄名可由多到少排序，再點一次改為由少到多。</p>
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

function stockCell(row, fresh = false) {
  const tags = [marketNames[row.market], ...row.sectors].filter(Boolean);
  return `<td><button type="button" data-stock="${esc(row.ticker)}">${esc(row.name)} <small>${esc(row.ticker)}</small></button>${fresh ? '<span class="af-new">NEW</span>' : ""}
    <small>${esc(tags.join("、") || "未分類")}</small></td>`;
}

function renderTable(pageNumber = 0) {
  const {investor, group, signal, sort, query} = filters;
  const other = investor === "trust" ? "foreign" : "trust";
  const search = query.trim().toLowerCase();
  const rows = selected.rows.filter(r => matches(r, investor, group) &&
    (!signal || (signal === "new" ? entered(r, investor, group) : momentum(r[investor]) === signal)) &&
    (r.ticker + r.name).toLowerCase().includes(search));
  const score = r => r[investor][sort] ?? -Infinity;
  rows.sort((a,b) => score(b) - score(a) || b[investor].pct - a[investor].pct);
  // Keep incomplete stocks searchable without ranking them as zero net buying.
  const rankingCount = rows.length;
  if (scope.type === "all" && group === "all" && !signal) {
    rows.push(...selected.excluded.filter(r => (r.ticker + r.name).toLowerCase().includes(search)));
  }
  const pages = scope.type === "all" ? Math.ceil(rows.length / pageSize) : 1;
  const visible = pages > 1 ? rows.slice(pageNumber * pageSize, (pageNumber + 1) * pageSize) : rows;
  const share = key => `${labels[key]}<span class="af-wide">買超</span>占股本`;
  const lotsHeading = days => `${days} 日<span class="af-wide">淨</span>張數`;
  const headings = ["股票／族群", lotsHeading(20), lotsHeading(5), share(investor), "近 5 日占比", "近期動向", share(other)];
  find("#afCount").textContent = labels[investor] + " · " + rows.length.toLocaleString("zh-TW") + " 檔" +
    (rows.length > rankingCount ? "（" + (rows.length - rankingCount) + " 檔未排名）" : "");
  const freshCount = rows.filter(r => !("availableDays" in r) && entered(r, investor, group)).length;
  const groupLabel = group === "dual" || group === "both" ? groupNames[group] : labels[investor] + groupNames[group === "all" ? "strong" : group];
  const legend = freshCount ? `<p class="af-new-note"><span class="af-new">NEW</span>${shortDate(universe.dates[19])} 新入選「${groupLabel}」${freshCount} 檔（對比 ${shortDate(universe.previousDate)}）</p>` : "";
  find("#afResults").innerHTML = rows.length ? `${legend}<table>
    <thead><tr>${headings.map(h => `<th scope="col">${h}</th>`).join("")}</tr></thead>
    <tbody>${visible.map(row => {
      if (row.availableDays !== undefined) {
        const note = row.availableDays < 20 ? `法人資料 ${row.availableDays} / 20 日` : "缺發行股數";
        return `<tr>${stockCell(row)}<td colspan="6" class="af-incomplete">${note}，未列入排名</td></tr>`;
      }
      const m = row[investor];
      const cells = [lots.format(m.month), lots.format(m.week), pct(m.pct), paceButton(row, investor), momentum(m) || "—", pct(row[other].pct)];
      const colors = [color(m.month), color(m.week), color(m.pct), "", "", color(row[other].pct)];
      return `<tr>
        ${stockCell(row, entered(row, investor, group))}
        ${cells.map((value,i) => `<td class="${colors[i]}">${value}</td>`).join("")}
      </tr>`;
    }).join("")}</tbody></table>` : '<p>沒有符合條件的個股，請調整篩選或搜尋內容。</p>';
  if (pages > 1) {
    find("#afResults").insertAdjacentHTML("beforeend", `<div class="af-pagination">
      <button data-af-page="${pageNumber - 1}" ${pageNumber === 0 ? "disabled" : ""}>上一頁</button>
      <span>${pageNumber + 1} / ${pages} 頁</span>
      <button data-af-page="${pageNumber + 1}" ${pageNumber + 1 >= pages ? "disabled" : ""}>下一頁</button>
    </div>`);
  }
  panel.querySelectorAll(".af-kpis button").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.group === group &&
      (group === "dual" || button.dataset.investor === investor)));
  });
}

function changeScope(type, sectors) {
  const switching = type !== scope.type;
  scope.type = type;
  if (type === "custom") scope.sectors = sectors.length === sectorNames.length ? null : sectors;
  const investor = filters.investor;
  Object.assign(filters, defaults);
  if (type === "all") {
    filters.group = "all";
  } else if (universe) {
    const n = counts(selectScope(universe, sectors).rows);
    if (n[investor]) filters.investor = investor;
    else if (n.foreign) filters.investor = "foreign";
    else if (!n.trust) filters.group = "all";
  }
  if (switching) {
    // A cached watchlist must never be shown under the full-market label.
    snapshot = universe = selected = null;
    delete panel.dataset.date;
    refresh();
  } else renderPanel();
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
  if (button.dataset.afPage !== undefined) {
    renderTable(Number(button.dataset.afPage));
    find(".af-detail").scrollIntoView({block:"start"});
  } else if (button.hasAttribute("data-return-custom")) {
    changeScope("custom", scope.sectors ?? sectorNames);
  } else if (button.dataset.comparisonSort || button.hasAttribute("data-reset-comparison")) {
    sortComparison(button.dataset.comparisonSort);
  } else if (button.hasAttribute("data-watch-help")) showWatchHelp();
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
  if ((data?.scope === "twse_tpex") !== (scope.type === "all")) throw new Error("籌碼範圍錯誤");
  const sameRun = snapshot?.sectorReturns5d && data?.updated_at && data.updated_at === snapshot.updated_at &&
    data.as_of_date === snapshot.as_of_date && data.master_updated_at === snapshot.master_updated_at &&
    data.previous_date === snapshot.previous_date;
  if (!universe || (data !== snapshot && !sameRun)) {
    universe = readSnapshot(data);
    sectorNames = data.sectorNames;
    snapshot = data;
    renderPanel();
  }
  find("#afFreshness").textContent = note;
  panel.dataset.date = data.as_of_date;
  panel.dataset.universe = scope.type;
}

async function refresh(force = false) {
  const id = ++request;
  const source = sources[scope.type];
  const back = scope.type === "all" ? '<button data-return-custom>返回自選族群</button>' : "";
  if (!universe) {
    sectorResize?.disconnect();
    sectorResize = null;
    panel.innerHTML = `<div class="af-loading" role="status">載入${scope.type === "all" ? "全台股" : "進階籌碼"}…${back}</div>`;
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
    else panel.innerHTML = `<p role="alert">無法載入進階籌碼。${retry} ${back}</p>`;
  }
}

window.refreshAdvancedFlows = refresh;
// From the overview: the full-market dual list at the same 1% threshold.
window.openDualFlows = async () => {
  if (scope.type !== "all") {
    scope.type = "all";
    snapshot = universe = selected = null;
    delete panel.dataset.date;
  }
  scope.threshold = 1;
  Object.assign(filters, defaults, {group: "dual"});
  page.classList.add("advanced-mode");
  panel.hidden = false;
  for (const item of modes.children) item.setAttribute("aria-pressed", String(item.dataset.mode === "advanced"));
  if (universe) renderPanel();
  window.page("flows");
  const show = () => find(".af-detail")?.scrollIntoView({block:"start"});
  const loading = refresh();
  show();
  await loading;
  if (page.classList.contains("active") && filters.group === "dual") show();
};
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
