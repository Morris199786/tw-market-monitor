// Use the sector membership and the trading calendar of the same close snapshot.
export function sectorChoices({sectorNames, sectorReturns5d}) {
  // Keep the original order on ties. A missing quote is different from a flat return.
  return sectorNames.map(name => {
    const value = sectorReturns5d?.[name];
    return {name, change: Number.isFinite(value) ? value : null};
  }).sort((a, b) => {
    if (a.change === b.change) return 0;
    if (a.change === null) return 1;
    if (b.change === null) return -1;
    return b.change - a.change;
  });
}

function validDates(dates, asOf) {
  return Array.isArray(dates) && dates.length === 20 && dates[19] === asOf &&
    dates.every((day, i) => /^\d{4}-\d{2}-\d{2}$/.test(day) && (!i || day > dates[i - 1]));
}

function metrics(days, investor, issued) {
  // The feed has three decimal places in lots. Sum whole shares before testing thresholds.
  const shares = days.map(day => Math.round(day[investor + "_lots"] * 1000));
  const sum = values => values.reduce((a, b) => a + b, 0);
  return fromShares(sum(shares), sum(shares.slice(-5)), issued);
}

function fromShares(month, week, issued) {
  return {
    month: month / 1000, week: week / 1000,
    pct: month * 100 / issued,
    pace: month > 0 ? week * 100 / month : null
  };
}

// The close job sums integer shares. The UI only derives ratios for the selected filter.
export function readSnapshot(data) {
  if (data?.schema !== 1 || !validDates(data.dates, data.as_of_date) ||
      !data.rows?.length || !data.sectorNames?.length ||
      !Array.isArray(data.excluded)) throw new Error("進階籌碼資料格式不完整");
  if (data.scope === "twse_tpex") {
    const all = [...data.rows, ...data.excluded];
    const tickers = new Set(all.map(r => r.ticker));
    if (tickers.size !== all.length || all.some(r => !["twse", "tpex"].includes(r.market)) ||
        data.excluded.some(r => !Number.isInteger(r.availableDays) || r.availableDays < 0 || r.availableDays > 20)) {
      throw new Error("上市櫃籌碼資料格式不完整");
    }
  }
  const rows = data.rows.map(({ticker, name, sectors, market, issued, trust, foreign, prev}) => {
    if (!(Number.isSafeInteger(issued) && issued > 0) ||
        ![trust, foreign].every(a => Array.isArray(a) && a.length === 2 && a.every(Number.isSafeInteger))) {
      throw new Error("缺少發行股數或法人資料");
    }
    return {ticker, name, sectors, ...(market && {market}),
      trust: fromShares(...trust, issued), foreign: fromShares(...foreign, issued),
      // Same share count for both days, so a capital change alone never looks like a new entry.
      ...(Array.isArray(prev) && prev.length === 2 && prev.every(Number.isSafeInteger) &&
        {prev: {trust: {pct: prev[0] * 100 / issued}, foreign: {pct: prev[1] * 100 / issued}}})};
  });
  return {dates:data.dates, rows, excluded:data.excluded,
    ...(data.previous_date === data.dates[18] && {previousDate: data.previous_date})};
}

export function buildUniverse(detail, master) {
  const dates = detail?.dates_by_period?.[20];
  if (!validDates(dates, detail?.as_of_date)) {
    throw new Error("交易日序列不完整，需有截至同一收盤日的 20 個交易日。");
  }
  if (!Object.keys(detail.stocks || {}).length || !Object.keys(master?.stocks || {}).length) {
    throw new Error("缺少個股逐日籌碼或發行股數資料。");
  }
  const rows = [], excluded = [];
  for (const [ticker, stock] of Object.entries(detail.stocks)) {
    const issued = master.stocks[ticker]?.shares_issued;
    const row = {ticker, name: stock.name || ticker, sectors: stock.sectors || []};
    const byDate = new Map();
    for (const day of stock.institutional || []) {
      // Duplicated observations are ambiguous even when one record looks valid.
      byDate.set(day.date, byDate.has(day.date) ? null : day);
    }
    const days = dates.map(d => byDate.get(d));
    const missing = dates.filter((date, i) => {
      const day = days[i];
      return day?.available !== true || !Number.isFinite(day.trust_lots) || !Number.isFinite(day.foreign_lots);
    });
    const reasons = [];
    if (!Number.isSafeInteger(issued) || issued <= 0) reasons.push("缺有效發行股數");
    if (missing.length) reasons.push("法人資料缺漏或重複 " + missing.map(d => d.slice(5)).join("、"));
    if (reasons.length) {
      excluded.push({...row, reason: reasons.join("，")});
    } else {
      rows.push({...row, trust: metrics(days, "trust", issued), foreign: metrics(days, "foreign", issued)});
    }
  }
  return {dates, rows, excluded};
}

export function selectScope(universe, sectors) {
  const include = row => sectors === null || row.sectors.some(name => sectors.includes(name));
  return {rows: universe.rows.filter(include), excluded: universe.excluded.filter(include)};
}

export function classify(row, investor, threshold) {
  const pct = row[investor].pct;
  if (pct > threshold) return "strong";
  if (pct > 0 && pct < threshold) return "watch";
  return "other";
}

export function inGroup(row, investor, group, threshold) {
  if (group === "all") return true;
  if (group === "dual") return Math.min(row.trust.pct, row.foreign.pct) > threshold;
  if (group === "both") return Math.min(row.trust.pct, row.foreign.pct) > 0;
  return classify(row, investor, threshold) === group;
}

// In the group today but not on the prior session. Unknown history is not new.
// The full list has no entry rule of its own, so it flags new high-intensity stocks.
export function isNew(row, investor, group, threshold) {
  if (!row.prev) return false;
  if (group === "all") group = "strong";
  if (!inGroup(row, investor, group, threshold)) return false;
  // Falling back from high intensity is not an entry to the watch list.
  if (group === "watch") return row.prev[investor].pct <= 0;
  return !inGroup(row.prev, investor, group, threshold);
}

// Overview list: the same rule as the page's dual group at 1%. New entries come first.
export function dualSummary(data, threshold = 1) {
  if (data?.scope !== "twse_tpex") throw new Error("籌碼範圍錯誤");
  const {rows, previousDate} = readSnapshot(data);
  const lower = row => Math.min(row.trust.pct, row.foreign.pct);
  const list = rows.filter(row => inGroup(row, "trust", "dual", threshold))
    .map(row => ({row, fresh: Boolean(previousDate) && isNew(row, "trust", "dual", threshold)}))
    .sort((a, b) => b.fresh - a.fresh || lower(b.row) - lower(a.row))
    .map(({row, fresh}) => ({ticker: row.ticker, name: row.name,
      trust: row.trust.pct, foreign: row.foreign.pct, fresh}));
  return {schema: 1, date: data.as_of_date, previous_date: previousDate ?? null, threshold, items: list};
}

export function momentum({month, week, pace}) {
  if (month <= 0) return null;
  if (week < 0) return "近週轉賣";
  if (week === 0) return "近週持平";
  if (pace > 100) return "由賣轉買";
  if (pace >= 50) return "近週集中";
  return "週買超未過半";
}
