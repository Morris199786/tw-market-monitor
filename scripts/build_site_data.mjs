// 由 build_cloudflare_pages.py 在發布時執行：用 data/ 產生瀏覽器用的小檔案，寫入 data/site/。
// 只整理既有資料，不改動來源檔；產生的檔案只隨網站發布，不提交回 repo。
//   manifest.json        各資料檔的內容雜湊；內容沒變，瀏覽器就不重新下載
//   home.json            總覽「今日篇數／家數」需要的欄位，僅保留近期資料
//   reports_recent.json  產業資料庫最新幾天的完整報告，供首屏先顯示
//   dual_flows.json      總覽「雙法人同步」名單，由全台股籌碼算出
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {dualSummary} from '../assets/advanced_flows_model.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RECENT_DAYS = 14;
const PREVIEW_GROUPS = 2;

export const VERSIONED = [
  'reports.json', 'research_meta.json', 'research_manifest.json', 'business_reports.json',
  'business_reports_ai.json', 'report_company_registry.json', 'research_ai_render.json', 'shared_financial_v1.json',
  'self_reports.json', 'self_reports_history.json', 'self_report_forecast.json',
  'quarterly_earnings.json', 'quarterly_earnings_recovered.json', 'quarterly_opm.json',
  'market_monitor.json', 'market_margin_tpex.json', 'market_breadth.json',
  'history/foreign-futures-tx.json', 'history/monitor-breadth-2008-2023.json',
  'history/monitor-funds-2008-2023.json', 'us_sentiment_history.json', 'us_market_monitor.json',
  'soxl_rebound.json', 'history/sox-history.json',
  'etf-flow-v2/market-prices.json', 'stocks.json'
];

const DATE_FIELDS = ['date', 'publish_date', 'original_date', 'group_date', 'received_at'];
const pick = (row, fields) => Object.fromEntries(fields.filter(k => row[k] != null).map(k => [k, row[k]]));
const isoDay = value => String(value ?? '').trim().replaceAll('/', '-').slice(0, 10);

function daysBefore(day, count) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - count);
  return d.toISOString().slice(0, 10);
}

export function reportDates(root = ROOT) {
  const context = {};
  vm.runInNewContext(readFileSync(resolve(root, 'assets/report_dates.js'), 'utf8'), context);
  return context.ReportDates;
}

// Keep the original schemas, so the page can run exactly the same counting code.
export function homeIndex(sources, today) {
  const since = daysBefore(today, RECENT_DAYS);
  const recent = row => DATE_FIELDS.some(k => isoDay(row[k]) >= since);
  const out = {};
  const add = (name, list, fields, wrap) => {
    if (Array.isArray(list)) out['./data/' + name] = wrap(list.filter(recent).map(r => pick(r, fields)));
  };
  const id = ['id', 'source_file_id', 'file_id', 'title', 'ticker', 'broker'];
  add('reports.json', sources['reports.json']?.items, [...id, ...DATE_FIELDS, 'report_type'], items => ({items}));
  add('business_reports.json', sources['business_reports.json']?.items, [...id, 'date', 'publish_date'], items => ({items}));
  add('research_meta.json', sources['research_meta.json'], [...id, 'date', 'publish_date', 'market', 'original_type', 'category'], rows => rows);
  add('self_reports.json', sources['self_reports.json']?.items, ['ticker', 'name', 'publish_date'], items => ({items}));

  // A current record replaces the recovered one for the same company and
  // quarter, so an older current record has to stay whenever its twin does.
  const quarters = ['quarterly_earnings.json', 'quarterly_earnings_recovered.json'].map(n => sources[n]?.reports);
  const key = r => r.ticker + '|' + r.period;
  const kept = new Set(quarters.flatMap(list => (list || []).filter(recent).map(key)));
  quarters.forEach((list, i) => {
    if (!Array.isArray(list)) return;
    const name = i ? 'quarterly_earnings_recovered.json' : 'quarterly_earnings.json';
    out['./data/' + name] = {reports: list.filter(r => kept.has(key(r))).map(r => pick(r, ['ticker', 'name', 'period', 'publish_date']))};
  });
  return {schema: 1, since, sources: out};
}

export function recentReports(sources, dates) {
  const reports = sources['reports.json']?.items;
  const research = sources['research_meta.json'];
  const business = sources['business_reports.json']?.items;
  const analyses = sources['business_reports_ai.json']?.items;
  if (![reports, research, business, analyses].every(Array.isArray)) return null;

  const groups = [
    [reports, r => dates.group(r)],
    [research.filter(r => r.source_kind !== 'broker'), r => dates.original(r.date)],
    [business, r => dates.original(r.date || r.createdTime || r.created_time)]
  ].map(([list, day]) => list.map(row => [day(row), row]).filter(([d]) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  const days = [...new Set(groups.flat().map(([d]) => d))].sort().reverse().slice(0, PREVIEW_GROUPS);
  const since = days.at(-1);
  if (!since) return null;
  const [liveRows, researchRows, businessItems] = groups.map(list => list.filter(([d]) => d >= since).map(([, row]) => row));
  const ids = new Set(businessItems.map(r => String(r.id || r.file_id || '')));
  // The page recognises some US reports from every file name in the full list.
  const usTickers = [...new Set(business.filter(r => {
    const name = String(r.filename || r.name || r.title || '');
    return /_US(?:\.pdf)?$/i.test(name) || /[（(][A-Z][A-Z0-9.-]{0,9}\s+US[）)]/i.test(name);
  }).map(r => String(r.ticker || '').trim().toUpperCase()).filter(t => /^[A-Z][A-Z0-9.-]{0,9}$/.test(t)))];
  return {
    schema: 1, since,
    reports: {items: liveRows}, research: researchRows, business: {items: businessItems},
    business_ai: {items: analyses.filter(r => ids.has(String(r?.id || '')))}, us_tickers: usTickers
  };
}

function dualFlows(body) {
  try { return body && dualSummary(JSON.parse(body)); }
  catch (error) { console.warn('雙法人名單略過：' + error.message); return null; }
}

// 個股視角第一屏只需要各 ETF 最近 5 個資料日與最新持股，不必下載全部歷史。
export function etfRecent(folder) {
  try {
    const load = file => JSON.parse(readFileSync(resolve(folder, file), 'utf8'));
    const {path} = load('manifest.json');
    const funds = {};
    for (const {code} of load(path + 'meta.json').funds) {
      const e = load(`${path}etfs/${code}.json`);
      const days = new Set(e.dates.slice(-5));
      funds[code] = {fund: {code}, dates: [...new Set([...e.dates.slice(0, 1), ...days])], holdings: e.holdings,
        events: e.events.filter(v => days.has(v.date)).map(({date, code, name, delta}) => ({date, code, name, delta}))};
    }
    return {schema: 1, path, funds};
  } catch (error) { console.warn('ETF 近期摘要略過：' + error.message); return null; }
}

export function build(root = ROOT, now = new Date()) {
  const data = resolve(root, 'data'), out = resolve(data, 'site');
  const read = name => {
    try { return readFileSync(resolve(data, name)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const hash = body => createHash('sha256').update(body).digest('hex').slice(0, 16);
  const files = {}, sources = {};
  for (const name of VERSIONED) {
    const body = read(name);
    if (!body) { console.warn('略過不存在的資料檔：' + name); continue; }
    files['./data/' + name] = hash(body);
    // A file that is damaged stays out of the small indexes; the page then uses its normal path.
    try { sources[name] = JSON.parse(body); }
    catch { console.warn('JSON 格式錯誤，不納入小檔：' + name); }
  }
  mkdirSync(out, {recursive: true});
  const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Taipei'}).format(now);
  const outputs = {'home.json': homeIndex(sources, today), 'reports_recent.json': recentReports(sources, reportDates(root)),
    'dual_flows.json': dualFlows(read('market_flows.json')),
    'etf_recent.json': etfRecent(resolve(root, 'data/etf-flow-v2'))};
  for (const [name, value] of Object.entries(outputs)) {
    if (!value) continue;
    const body = JSON.stringify(value);
    writeFileSync(resolve(out, name), body);
    files['./data/site/' + name] = hash(body);
    console.log(name, (Buffer.byteLength(body) / 1024).toFixed(0) + ' KB');
  }
  writeFileSync(resolve(out, 'manifest.json'), JSON.stringify({schema: 1, files}));
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) build(process.argv[2] ? resolve(process.argv[2]) : ROOT);
