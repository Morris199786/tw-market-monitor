// Ranking uses public MIS quotes once across all subscribed accounts. Never
// fill an absent execution with a bid, an ask, yesterday's close, or an ETF.
const MIS = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp';
const INDEX = 'tse_t00.tw';
const BATCH = 100, MAX_REQUESTS = 16, PARALLEL = 3;
const INDEX_AGE = 90_000, TRADE_AGE = 20 * 60_000;
const wait = delay => new Promise(resolve => setTimeout(resolve, delay));

function value(raw) {
  if (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw)) raw = Number(raw);
  return Number.isFinite(raw) && raw > 0 ? raw : null;
}

function channelsFor(stocks) {
  const channels = [];
  for (const [ticker, info] of Object.entries(stocks)) {
    if (!/^[1-9]\d{3,5}$/.test(ticker) || (!info.cash && !info.margin)) continue;
    const markets = info.market == null ? ['tse', 'otc'] : [info.market];
    for (const exchange of markets) {
      if (exchange === 'tse' || exchange === 'otc') channels.push(exchange + '_' + ticker + '.tw');
    }
  }
  return channels;
}

function restore(seed, result, channels, start, now) {
  if (seed?.day !== result.day) return;
  const validTime = (time, age, earliest) => Number.isSafeInteger(time) &&
    time >= start - earliest && time <= now && now - time <= age;
  if (Number.isFinite(seed.index) && seed.index > 0 && validTime(seed.asOf, INDEX_AGE, 60_000)) {
    result.index = seed.index;
    result.asOf = seed.asOf;
  }
  if (!(seed.stocks instanceof Map)) return;
  const wanted = new Set(channels);
  for (const [ticker, q] of seed.stocks) {
    if (typeof ticker !== 'string' || !q || !['tse','otc'].includes(q.market) ||
        !wanted.has(q.market + '_' + ticker + '.tw')) continue;
    const {price, volume, high, low, time, market, limitUpPrice} = q;
    if (!validTime(time, TRADE_AGE, TRADE_AGE) || !Number.isSafeInteger(volume) || volume <= 0 ||
        ![price, high, low].every(x => Number.isFinite(x) && x > 0) || price < low || price > high ||
        (limitUpPrice !== undefined && (!Number.isFinite(limitUpPrice) || limitUpPrice < high))) continue;
    result.stocks.set(ticker, {price, volume, high, low, time, market, ...(limitUpPrice ? {limitUpPrice} : {})});
  }
}

function collect(row, wanted, day, now, result, stats) {
  if (!row || String(row.d).replace(/[-/]/g, '') !== day.replaceAll('-', '')) { stats.date++; return; }
  const ticker = String(row.c), channel = row.ex + '_' + ticker + '.tw';
  if (!wanted.has(channel) || !['tse','otc'].includes(row.ex)) return;
  if (!/^13:[0-5]\d:[0-5]\d$/.test(row.t)) { stats.time++; return; }
  const time = Date.parse(day + 'T' + row.t + '+08:00');
  const price = value(row.z);
  if (!price) { stats.noTrade++; return; }
  if (!Number.isFinite(time) || time > now || row.t >= '13:22:00') { stats.time++; return; }
  if (channel === INDEX) {
    if (row.t >= '13:19:00' && now - time <= INDEX_AGE && time >= result.asOf) {
      result.index = price;
      result.asOf = time;
    }
    return;
  }
  const lots = value(row.v), high = value(row.h), low = value(row.l);
  if (now - time > TRADE_AGE) { stats.time++; return; }
  if (!lots || !Number.isSafeInteger(lots * 1000) ||
      !high || !low || price > high || price < low) { stats.bar++; return; }
  const old = result.stocks.get(ticker);
  // MIS v counts lots, while the official historical series counts shares.
  if (!old || old.time < time) {
    const quote = {price, volume: lots * 1000, high, low, time, market:row.ex};
    const upper = value(row.u);
    if (upper && upper >= high) quote.limitUpPrice = upper;
    result.stocks.set(ticker, quote);
  }
}

export async function fetchRankQuotes(base, {
  request = fetch, clock = Date.now, pause = wait, prepare = false, seed, keepPartial = false
} = {}) {
  const day = base.date;
  const start = Date.parse(day + 'T13:20:00+08:00');
  // Only the file job can prefetch. Leave a few seconds to rank and store.
  const deadline = start + (prepare ? 0 : 120_000) - 2500;
  const now = clock();
  if (!(now >= start - (prepare ? 60_000 : 0) && now <= start + 90_000 && now < deadline)) throw Error('outside 13:20 rank window');
  const channels = channelsFor(base.stocks);
  const pools = ['cash','margin'].map(mode => Object.keys(base.stocks).filter(k =>
    base.stocks[k][mode] === true && k !== '0050' && k !== '00992A'));
  const result = {day, index: null, stocks: new Map(), asOf: 0};
  restore(seed,result,channels,start,now);
  const stats = {requests:0, seeded:result.stocks.size, http:0, network:0, invalid:0, empty:0, date:0, time:0, noTrade:0, bar:0};
  // Smaller batches on retry if MIS rejected an entire batch.
  const batchSize = () => stats.empty || stats.http || stats.invalid ? BATCH / 2 : BATCH;
  let remaining = MAX_REQUESTS;
  async function sample(symbols,cutoff) {
    const pending = [INDEX, ...symbols];
    const size = batchSize();
    const batchCount = Math.min(remaining, Math.ceil(pending.length / size));
    remaining -= batchCount;
    const batches = Array.from({length: batchCount}, (_, i) => pending.slice(i * size, (i + 1) * size));
    async function load() {
      while (batches.length) {
        const batch = batches.shift(), stamp = clock();
        if (stamp >= cutoff) return;
        const url = MIS + '?ex_ch=' + encodeURIComponent(batch.join('|')) + '&json=1&delay=0&_=' + stamp;
        try {
          stats.requests++;
          const res = await request(url, {
            headers: {accept: 'application/json', referer: 'https://mis.twse.com.tw/stock/fibest.jsp', 'user-agent': 'Mozilla/5.0'},
            signal: AbortSignal.timeout(Math.min(8000, cutoff - stamp))
          });
          if (!res.ok) { stats.http++; await res.body?.cancel(); continue; }
          const data = await res.json();
          if (!Array.isArray(data?.msgArray) || (data.rtcode != null && data.rtcode !== '0000')) { stats.invalid++; continue; }
          if (!data.msgArray.length) { stats.empty++; continue; }
          const requested = new Set(batch), received = clock();
          for (const row of data.msgArray) collect(row, requested, day, received, result, stats);
        } catch (error) {
          if (error instanceof SyntaxError) stats.invalid++;
          else stats.network++;
          // Retry missing rows. The ranking engine checks each model's own
          // coverage, so one partial market cannot silently change the pool.
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(PARALLEL, batchCount)}, load));
  }
  // A partial response or a trade temporarily showing "-" is common. Retry
  // missing instruments only, refreshing the index alongside each retry.
  // Space retries across MIS refreshes. A second request in the same
  // refresh can return the same missing trade for a less liquid ticker.
  for (let attempt=0; remaining>0; attempt++) {
    const delay = attempt ? 5200 : 0;
    const next = clock() + delay;
    if (next >= deadline) break;
    const covered = ticker => next - result.stocks.get(ticker)?.time <= TRADE_AGE;
    const missing = channels.filter(ch => !covered(ch.slice(4,-3)));
    // Refresh the benchmark at least once even with a complete seed.
    const rounds = missing.length <= channels.length * .01 ? 2 : 5;
    if (attempt && result.index && next - result.asOf <= INDEX_AGE &&
        (!missing.length || (attempt >= rounds && pools.every(pool => pool.filter(covered).length >= pool.length * .95)))) break;
    if (delay) await pause(delay);
    await sample(missing,deadline);
  }
  // Use any remaining request budget for a final pass near publication.
  // A missing trade here must not erase a valid earlier execution.
  if (prepare && now<=start-16500 && remaining*batchSize() >= channels.length+1 && clock()<start-6500) {
    const delay=start-11000-clock();
    if (delay>0) await pause(delay);
    await sample(channels,start-4500);
  }
  const finished = clock();
  for (const [ticker, q] of result.stocks) {
    if (finished - q.time > TRADE_AGE) result.stocks.delete(ticker);
  }
  if (finished - result.asOf > INDEX_AGE) {
    result.index = null;
    result.asOf = 0;
  }
  const missing = new Set(channels.map(ch => ch.slice(4,-3))).size - result.stocks.size;
  if (missing || !result.index) console.warn('RANK_QUOTE_GAPS',day,prepare?'prepare':'live',
    JSON.stringify({...stats, missing, indexMissing:!result.index}));
  if (finished >= (prepare ? start : start + 120_000) || (!result.index && !(prepare && keepPartial))) {
    throw Error('13:20 TAIEX missing or stale');
  }
  return result;
}
