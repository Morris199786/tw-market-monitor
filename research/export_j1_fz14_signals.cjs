'use strict';
const fs = require('node:fs');
const {applyCombinedMargin, buildTwRisk, buildTwFz14, buildTwRecovery} = require('../assets/fz14-core.js');
const support = require('../assets/fz14-support.js');
const {reboundWaves} = require('../scripts/rebound_wave.cjs');
const read = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const end = process.env.M7_END || '2026-12-02';

// Same archive + current rows, date precedence and WAIT model as the market panel.
// The separate legacy recovery trial remains available to existing consumers.
const history = read('data/history/monitor-funds-2008-2023.json');
const monitor = read('data/market_monitor.json');
const funds = applyCombinedMargin([
  ...(Array.isArray(history) ? history : history.rows), ...monitor.rows
].filter(x => x && /^20\d{2}-\d{2}-\d{2}$/.test(x.date)), read('data/market_margin_tpex.json').rows);
const breadth = [...new Map([
  ...read('data/history/monitor-breadth-2008-2023.json').all,
  ...read('data/market_breadth.json').series.all
].map(x => [x.date, x])).values()].sort((a,b) => a.date.localeCompare(b.date));
const futures = read('data/history/foreign-futures-tx.json').rows;
const risk = buildTwFz14(funds, breadth, futures, buildTwRisk(funds, breadth));
const rec = buildTwRecovery(funds, breadth, risk).states;
const tracker = support.build(support.align(funds, breadth), risk, '2018-09-12');

const waves = reboundWaves(funds, tracker);

function rebound(date, r) {
  const s = tracker.get(date);
  const state = ['confirm','active','warning','failed'].includes(s?.status) ? s.status :
    ['watch','idle','cooldown','late','quick','risk','ended'].includes(s?.status) ? 'watch' : 'unknown';
  return {date, state, level:r.level, close:r.index, low:s?.low ?? null, lowDate:s?.lowDate ?? null,
    episode:s?.entryDate ?? null, day:s?.day ?? null, limit:s?.limit ?? null, status:s?.status ?? 'missing',
    ...waves.get(date)};
}

// Only the terminal session is an executable signal. Never copy its ETF price
// into an earlier risk row, or use a stale close / adjusted stock ranking.
function quote(day, ticker) {
  const path = 'data/history/stock-trend-market/' + day + '.json';
  if (!day || !fs.existsSync(path)) return null;
  const snapshot = read(path);
  const q = (ticker === '00992A' ? snapshot.rebound_etfs : snapshot.stocks)?.[ticker];
  if (snapshot.date !== day || snapshot.source !== 'date-verified official TWSE + TPEx close' ||
      q?.ticker !== ticker || q.market !== 'twse' || !Number.isFinite(q.price) || q.price <= 0) return null;
  return q;
}
function etfQuote(date, ticker) {
  const i = funds.findIndex(x => x.date === date);
  if (i < 1) return null;
  const q = quote(date, ticker), prior = quote(funds[i-1].date, ticker);
  if (!q || !prior || !Number.isFinite(q.change)) return null;
  const reference = q.price - q.change, previousClose = prior.price;
  if (!Number.isFinite(reference) || reference <= 0) return null;
  const extra = {};
  if (ticker === '00992A') {
    const {open, high, low, volume} = q;
    if (![open, high, low, volume].every(v => Number.isFinite(v) && v > 0) ||
        low > Math.min(open, q.price) || high < Math.max(open, q.price)) return null;
    Object.assign(extra, {open, high, low, volume});
  }
  return {date, close:q.price, name:q.name || (ticker === '00992A' ? '主動群益科技創新' : '元大台灣50'),
    ...extra, previousClose, reference,
    corporateAction: Math.abs(reference - previousClose) > Math.max(.011, previousClose * .00001)};
}
const out = {};
for (const [d,r] of risk) {
  if (d < '2024-11-01' || d > end) continue;
  out[d] = {score:r.score, level:r.level, ready:r.futuresReady, pct20:r.pct20, drop5:r.drop5,
    index:r.index, ma10:r.ma10, trial:rec.get(d)?.trigger===true,
    delta5:r.prevScore5==null ? null : r.score-r.prevScore5, rebound:rebound(d,r)};
  if (d === end) {
    out[d].etf0050 = etfQuote(d, '0050'); // Existing legacy positions still require prices.
    out[d].etf00992A = etfQuote(d, '00992A');
  }
}
fs.writeFileSync('fz14_research_signals.json', JSON.stringify(out));
console.log('FZ14_COVERAGE', Object.keys(out).length, Object.values(out).filter(x=>x.ready).length);
console.log('WAIT_LATEST', end, out[end]?.rebound.state, '0050', out[end]?.etf0050?.close ?? 'unavailable',
  '00992A', out[end]?.etf00992A?.close ?? 'unavailable');
