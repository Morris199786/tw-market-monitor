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

function collect(row, wanted, day, now, result) {
  if (!row || String(row.d).replace(/[-/]/g, '') !== day.replaceAll('-', '')) return;
  const ticker = String(row.c), channel = row.ex + '_' + ticker + '.tw';
  if (!wanted.has(channel) || !/^13:[0-5]\d:[0-5]\d$/.test(row.t)) return;
  const time = Date.parse(day + 'T' + row.t + '+08:00');
  const price = value(row.z);
  if (!price || !Number.isFinite(time) || time > now || row.t >= '13:22:00') return;
  if (channel === INDEX) {
    if (row.t >= '13:19:00' && now - time <= INDEX_AGE && time >= result.asOf) {
      result.index = price;
      result.asOf = time;
    }
    return;
  }
  const lots = value(row.v), high = value(row.h), low = value(row.l);
  if (now - time > TRADE_AGE || !lots || !Number.isSafeInteger(lots * 1000) ||
      !high || !low || price > high || price < low) return;
  const old = result.stocks.get(ticker);
  // MIS v counts lots, while the official historical series counts shares.
  if (!old || old.time < time) result.stocks.set(ticker, {price, volume: lots * 1000, high, low, time});
}

export async function fetchRankQuotes(base, {request = fetch, clock = Date.now, pause = wait} = {}) {
  const day = base.date;
  const start = Date.parse(day + 'T13:20:00+08:00'), deadline = start + 120_000;
  const now = clock();
  if (!(now >= start && now <= start + 90_000)) throw Error('outside 13:20 rank window');
  const channels = channelsFor(base.stocks);
  const result = {index: null, stocks: new Map(), asOf: 0};
  let remaining = MAX_REQUESTS;
  // A partial response or a trade temporarily showing "-" is common. Retry
  // missing instruments only, refreshing the index alongside each retry.
  // Space retries across MIS refreshes. A second request in the same
  // refresh can return the same missing trade for a less liquid ticker.
  for (let attempt=0; attempt<5; attempt++) {
    const delay = attempt ? 5200 : 0;
    if (remaining <= 0 || clock() + delay >= deadline) break;
    const missing = channels.filter(ch => !result.stocks.has(ch.slice(4, -3)));
    if (result.index && (!missing.length || (attempt >= 2 && missing.length <= channels.length * .01))) break;
    if (delay) await pause(delay);
    const pending = [INDEX, ...missing];
    const batchCount = Math.min(remaining, Math.ceil(pending.length / BATCH));
    remaining -= batchCount;
    const batches = Array.from({length: batchCount}, (_, i) => pending.slice(i * BATCH, (i + 1) * BATCH));
    async function load() {
      while (batches.length) {
        const batch = batches.shift(), stamp = clock();
        if (stamp >= deadline) return;
        const url = MIS + '?ex_ch=' + encodeURIComponent(batch.join('|')) + '&json=1&delay=0&_=' + stamp;
        try {
          const res = await request(url, {
            headers: {accept: 'application/json', referer: 'https://mis.twse.com.tw/stock/fibest.jsp', 'user-agent': 'Mozilla/5.0'},
            signal: AbortSignal.timeout(Math.min(8000, deadline - stamp))
          });
          if (!res.ok) { await res.body?.cancel(); continue; }
          const data = await res.json();
          if (!Array.isArray(data?.msgArray)) continue;
          const requested = new Set(batch), received = clock();
          for (const row of data.msgArray) collect(row, requested, day, received, result);
        } catch {
          // Retry missing rows. The ranking engine checks each model's own
          // coverage, so one partial market cannot silently change the pool.
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(PARALLEL, batchCount)}, load));
  }
  const finished = clock();
  if (!result.index || finished >= deadline || finished - result.asOf > INDEX_AGE) {
    throw Error('13:20 TAIEX missing or stale');
  }
  for (const [ticker, q] of result.stocks) {
    if (finished - q.time > TRADE_AGE) result.stocks.delete(ticker);
  }
  return result;
}
