// Use the sector membership and the trading calendar of the same close snapshot.
export const focusSectors = [
  "低軌衛星", "機器人／自動化", "網通／交換器", "工業電腦／Edge AI",
  "AI 與應用軟體／資安", "系統整合／雲端服務"
];

function metrics(days, investor, issued) {
  // The feed has three decimal places in lots. Sum whole shares before testing thresholds.
  const shares = days.map(day => Math.round(day[investor + "_lots"] * 1000));
  const sum = values => values.reduce((a, b) => a + b, 0);
  const month = sum(shares);
  const week = sum(shares.slice(-5));
  return {
    month: month / 1000, week: week / 1000,
    pct: month * 100 / issued,
    pace: month > 0 ? week * 100 / month : null
  };
}

export function buildUniverse(detail, master) {
  const dates = detail?.dates_by_period?.[20];
  if (!Array.isArray(dates) || dates.length !== 20 || dates[19] !== detail.as_of_date ||
      dates.some((d, i) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || (i && d <= dates[i - 1]))) {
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

export function momentum({month, week, pace}) {
  if (month <= 0) return null;
  if (week < 0) return "近週轉賣";
  if (week === 0) return "近週持平";
  if (pace > 100) return "由賣轉買";
  if (pace >= 50) return "近週集中";
  return "週買超未過半";
}
