// Ranking uses public MIS quotes once across all subscribed accounts. Never
// fill an absent execution with a bid, an ask, yesterday's close, or an ETF.
const MIS = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp';
const INDEX = 'tse_t00.tw';
const BATCH = 30, MAX_REQUESTS = 32, PARALLEL = 5;
const READ_TIMEOUT = 18_000;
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
    const reference = value(q.reference);
    result.stocks.set(ticker, {price, volume, high, low, time, market,
      ...(reference ? {reference} : {}), ...(limitUpPrice ? {limitUpPrice} : {})});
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
    const upper = value(row.u), reference = value(row.y);
    if (reference) quote.reference = reference;
    if (upper && upper >= high) quote.limitUpPrice = upper;
    result.stocks.set(ticker, quote);
  }
}

// Rotate ties each minute. Give missing trades the first four requests in
// each wave, but always reserve room for refreshing older valid observations.
function warmChannels(channels, stocks, minute) {
  const offset = minute * (PARALLEL-1) * BATCH % (channels.length || 1);
  const missing = [], prior = [];
  const stamp = ch => stocks.get(ch.slice(4,-3))?.time;
  for (const ch of channels.slice(offset).concat(channels.slice(0,offset))) {
    (stamp(ch) ? prior : missing).push(ch);
  }
  prior.sort((a,b)=>stamp(a)-stamp(b));
  const wave = PARALLEL*BATCH;
  const limit = missing.length > wave-BATCH ? 2*wave : wave;
  const selected = [];
  while (selected.length < limit && (missing.length || prior.length)) {
    selected.push(...missing.splice(0,wave-BATCH), ...prior.splice(0,BATCH));
  }
  return selected.slice(0,limit);
}

export async function fetchRankQuotes(base, {
  request = fetch, clock = Date.now, pause = wait, prepare = false, warm = false, seed, keepPartial = false
} = {}) {
  const day = base.date;
  const start = Date.parse(day + 'T13:20:00+08:00');
  const now = clock();
  const minute = Math.floor((now - (start - TRADE_AGE))/60_000);
  // No warm-up request may run into the 13:19 publishing job. Reserve time
  // to save the batch even if the exchange stalls or a cron tick was delayed.
  const deadline = warm ? Math.min(now+48_000, (Math.floor(now/60_000)+1)*60_000-2500)
    : start + (prepare ? 0 : 120_000) - 2500;
  const allowed = warm ? !prepare && minute>=0 && minute<19
    : prepare ? now>=start-60_000 && now<start : now>=start && now<=start+90_000;
  if (!allowed || now>=deadline) throw Error('outside 13:20 rank window');
  const channels = channelsFor(base.stocks);
  const pools = ['cash','margin'].map(mode => Object.keys(base.stocks).filter(k =>
    base.stocks[k][mode] === true && k !== '0050' && k !== '00992A'));
  const result = {day, index: null, stocks: new Map(), asOf: 0};
  restore(seed,result,channels,start,now);
  const stats = {requests:0, seeded:result.stocks.size, http:0, network:0, invalid:0, empty:0, date:0, time:0, noTrade:0, bar:0};
  let remaining = MAX_REQUESTS;
  async function sample(symbols,cutoff) {
    // A slow stock response should never block the benchmark. Tiny pools
    // fit comfortably in one request even including the index.
    const separate = !warm && channels.length>20;
    const pending = warm || separate ? symbols : [INDEX, ...symbols];
    const batches = separate ? [[INDEX]] : [];
    for (let i=0; i<pending.length && batches.length<remaining; i+=BATCH) {
      batches.push(pending.slice(i,i+BATCH));
    }
    remaining -= batches.length;
    async function load() {
      while (batches.length) {
        const batch = batches.shift(), stamp = clock();
        if (stamp >= cutoff) return;
        const url = MIS + '?ex_ch=' + encodeURIComponent(batch.join('|')) + '&json=1&delay=0&_=' + stamp;
        try {
          stats.requests++;
          const res = await request(url, {
            headers: {accept: 'application/json', referer: 'https://mis.twse.com.tw/stock/fibest.jsp', 'user-agent': 'Mozilla/5.0'},
            signal: AbortSignal.timeout(Math.min(READ_TIMEOUT, cutoff - stamp))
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
    await Promise.all(Array.from({length: Math.min(PARALLEL, batches.length)}, load));
  }
  if (warm) {
    await sample(warmChannels(channels,result.stocks,minute),deadline);
    // When the first sweep fits in one wave, retry gaps after the next MIS
    // refresh. Keep the same per-minute budget even on thinly traded days.
    const spare=(2*PARALLEL-stats.requests)*BATCH;
    if(channels.length>20&&spare>0&&deadline-clock()>READ_TIMEOUT+5200){
      const gaps=channels.filter(ch=>!result.stocks.has(ch.slice(4,-3)));
      if(gaps.length){
        await pause(5200);
        await sample(gaps.slice(0,spare),deadline);
      }
    }
  }
  // A partial response or a trade temporarily showing "-" is common. Retry
  // missing instruments only, refreshing the index alongside each retry.
  // Space retries across MIS refreshes. A second request in the same
  // refresh can return the same missing trade for a less liquid ticker.
  for (let attempt=0; !warm && remaining>0 && attempt<12; attempt++) {
    const delay = attempt ? 5200 : 0;
    const next = clock() + delay;
    if (next >= deadline) break;
    const covered = ticker => next - result.stocks.get(ticker)?.time <= TRADE_AGE;
    const missing = channels.filter(ch => !covered(ch.slice(4,-3)));
    // Refresh the benchmark at least once even with a complete seed.
    const rounds = channels.length>20 ? 1 : missing.length <= channels.length * .01 ? 2 : 5;
    if (attempt && result.index && next - result.asOf <= INDEX_AGE &&
        (!missing.length || (attempt >= rounds && pools.every(pool => pool.filter(covered).length >= pool.length * .95)))) break;
    if (delay) await pause(delay);
    await sample(missing,deadline);
  }
  // Refresh one wave close to publication. Prioritize gaps and the oldest
  // prints, and don't hold up a completed ranking for a second full sweep.
  if (prepare && now<=start-16500 && remaining>=2 && clock()<start-6500) {
    const delay=start-(channels.length>20 ? READ_TIMEOUT+6000 : 11000)-clock();
    if (delay>0) await pause(delay);
    const time=ch=>result.stocks.get(ch.slice(4,-3))?.time || 0;
    const oldest=[...channels].sort((a,b)=>time(a)-time(b));
    await sample(oldest.slice(0,(PARALLEL-1)*BATCH),start-4500);
  }
  const finished = clock();
  for (const [ticker, q] of result.stocks) {
    if (finished - q.time > TRADE_AGE) result.stocks.delete(ticker);
  }
  if (warm || finished - result.asOf > INDEX_AGE) {
    result.index = null;
    result.asOf = 0;
  }
  const missing = new Set(channels.map(ch => ch.slice(4,-3))).size - result.stocks.size;
  if (missing || (!warm && !result.index)) console.warn('RANK_QUOTE_GAPS',day,warm?'warm':prepare?'prepare':'live',
    JSON.stringify({...stats, missing, indexMissing:!warm&&!result.index}));
  if (!warm && (finished >= (prepare ? start : start + 120_000) || (!result.index && !keepPartial))) {
    throw Error('13:20 TAIEX missing or stale');
  }
  result.stats=stats;
  return result;
}
