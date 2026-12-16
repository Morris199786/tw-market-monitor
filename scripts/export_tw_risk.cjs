#!/usr/bin/env node
// Adds the FZ14 composite light and score, and the daily tags (試單機會, 廣度改善...),
// to data/tw_widget.json. It runs the site's own assets/fz14-core.js with the same
// inputs the page builds in assets/market_monitor.js, so the numbers match the site.
'use strict';
const fs = require('fs');
const path = require('path');
const { applyCombinedMargin, buildTwRisk, buildTwFz14, buildTwRecovery } = require('../assets/fz14-core.js');

const DATA = path.join(__dirname, '..', 'data');
const read = p => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8'));
const readOptional = p => (fs.existsSync(path.join(DATA, p)) ? read(p) : null);
const NAMES = ['綠燈', '黃燈', '橘燈', '紅燈'];
const round = (v, d) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);

// Same merge as market_monitor.js: archive rows first, recent rows win on the same date.
const monitor = read('market_monitor.json');
const archive = readOptional('history/monitor-funds-2008-2023.json');
const oldRows = Array.isArray(archive) ? archive : Array.isArray(archive?.rows) ? archive.rows : [];
const allRows = [...new Map([...oldRows, ...monitor.rows]
  .filter(r => r && /^20\d{2}-\d{2}-\d{2}$/.test(r.date)).map(r => [r.date, r])).values()]
  .sort((a, b) => a.date.localeCompare(b.date));
const otc = read('market_margin_tpex.json').rows || {};
const funds = applyCombinedMargin(allRows, otc);

// Same as joinTwBreadth(current, history).series.all
const current = read('market_breadth.json');
const history = readOptional('history/monitor-breadth-2008-2023.json') || {};
const breadth = [...new Map([...(Array.isArray(history.all) ? history.all : []), ...current.series.all]
  .map(r => [r.date, r])).values()].sort((a, b) => a.date.localeCompare(b.date));

const futures = readOptional('history/foreign-futures-tx.json')?.rows || {};
const v12 = buildTwRisk(funds, breadth);
const risks = buildTwFz14(funds, breadth, futures, v12);
const recovery = buildTwRecovery(funds, breadth, risks);
const states = recovery?.states || new Map();

// Same rules as twDailySignal(date) in market_monitor.js
function dailyTags(date) {
  const state = states.get(date), fund = funds.find(r => r.date === date);
  const breadth5 = Number.isFinite(state?.breadth5) ? state.breadth5 : null;
  const margin5 = Number.isFinite(fund?.relative5) ? fund.relative5 : null;
  const ok = n => Number.isSafeInteger(n) && n > 0;
  const complete = fund && ok(fund.twseMargin) && ok(fund.tpexMargin) && ok(fund.twseMarginPrevious) && ok(fund.tpexMarginPrevious)
    && fund.margin === fund.twseMargin + fund.tpexMargin && fund.margin_previous === fund.twseMarginPrevious + fund.tpexMarginPrevious;
  const change = complete ? (fund.margin - fund.margin_previous) / 1e8 : null;
  const tags = [];
  if (state?.trigger === true) return [{ name: '試單機會', kind: 'trial' }];
  if (breadth5 !== null && breadth5 >= 15) tags.push({ name: '廣度改善', kind: 'positive' });
  else if (breadth5 !== null && breadth5 <= -15) tags.push({ name: '廣度惡化', kind: 'negative' });
  if (margin5 !== null && margin5 <= -3 && change !== null && change < 0) tags.push({ name: '去槓桿加速', kind: 'positive' });
  else if (margin5 !== null && margin5 >= 3 && change !== null) {
    if (change > 0) tags.push({ name: '槓桿加速', kind: 'negative' });
    else if (change < 0) tags.push({ name: '去槓桿不足', kind: 'warning' });
  }
  return tags;
}

const dates = [...risks.keys()].sort();
const latest = dates[dates.length - 1];
if (!latest) { console.error('TW_RISK_EMPTY'); process.exit(1); }
const r = risks.get(latest);
const risk = {
  date: latest,
  level: r.level,
  name: NAMES[r.level] || null,
  score: round(r.score, 1),
  chg1: Number.isFinite(r.prevScore1) ? round(r.score - r.prevScore1, 1) : null,
  chg5: Number.isFinite(r.prevScore5) ? round(r.score - r.prevScore5, 1) : null,
  futures_ready: r.futuresReady === true,
  tags: dailyTags(latest),
  history: dates.slice(-20).map(d => ({ date: d, score: round(risks.get(d).score, 1), level: risks.get(d).level })),
};

const target = path.join(DATA, 'tw_widget.json');
const widget = JSON.parse(fs.readFileSync(target, 'utf8'));
widget.risk = risk;
fs.writeFileSync(target, JSON.stringify(widget, null, 2) + '\n');
console.log('TW_RISK_UPDATED', latest, risk.name, risk.score, risk.tags.map(t => t.name).join(',') || '-');
