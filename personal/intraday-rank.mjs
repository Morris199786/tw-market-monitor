// Mirror scripts/update_stock_trend.py using the last 20 completed sessions and
// today's time-checked MIS snapshot. These are entry candidates, never orders.
const positive = x => Number.isFinite(x) && x > 0;
const series = (values, n) => Array.isArray(values) && values.length === n;
const mean = xs => xs.reduce((total, x) => total + x, 0) / xs.length;
const returns = (history, current) => [5, 10, 20].map(n => current / history.at(-n) - 1);

// The public sampler and the Worker may build their histories hours apart.
// Compare the exact VC-P2 inputs, independent of object key order and cash-only changes.
export async function marginInputsHash(base) {
  const rows = Object.keys(base.stocks).sort()
    .filter(t => base.stocks[t]?.margin === true && t !== '0050' && t !== '00992A')
    .map(t => {
      const s = base.stocks[t];
      return [t,s.name,s.market,s.prices,s.volumes,s.highs,s.lows,s.top10];
    });
  const input = JSON.stringify(['VC-P2',base.schema,base.date,base.previous,base.index,rows]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
}

function strength(stock, quote, benchmark) {
  if (!series(stock.prices, 20) || !series(stock.volumes, 19)) return null;
  const prices = [...stock.prices, quote.price];
  if (!prices.every(positive) || stock.prices.some((p, i) => Math.abs(prices[i+1]/p - 1) > .22)) return null;
  const changes = returns(stock.prices, quote.price);
  if (changes.some((r, i) => r <= Math.max(0, benchmark[i])) || quote.price/Math.max(...prices) - 1 < -.125) return null;
  const volumes = [...stock.volumes, quote.volume];
  const v5 = volumes.slice(-5).filter(positive), v20 = volumes.filter(positive);
  if (v5.length < 4 || v20.length < 18) return null;
  return {
    momentum: changes[0]*.25 + changes[1]*.35 + changes[2]*.40,
    volumeRatio: mean(v5)/mean(v20)
  };
}

// Ties receive the average one-based percentile of their entire group.
function percentiles(rows, key) {
  const sorted = [...rows].sort((a,b) => a[key] - b[key]);
  const ranks = new Map();
  for (let i = 0, j; i < sorted.length; i = j) {
    j = i + 1;
    while (j < sorted.length && sorted[j][key] === sorted[i][key]) j++;
    const rank = (i + 1 + j) / (2 * sorted.length);
    for (let k = i; k < j; k++) ranks.set(sorted[k].ticker, rank);
  }
  return ranks;
}

function marginEntry(stock, quote, rank) {
  if (!Number.isInteger(stock.top10) || stock.top10 < 0 || stock.top10 > 9 ||
      stock.top10 + Number(rank <= 10) < 2) return false;
  if (!stock.volumes.every(positive) || !series(stock.highs, 2) || !series(stock.lows, 2)) return false;
  const prices = [...stock.prices, quote.price], volumes = [...stock.volumes, quote.volume];
  let up = 0, down = 0;
  for (let i = 0; i < volumes.length; i++) {
    if (prices[i+1] > prices[i]) up += volumes[i];
    if (prices[i+1] < prices[i]) down += volumes[i];
  }
  const highs = [...stock.highs, quote.high], lows = [...stock.lows, quote.low];
  const locations = [];
  for (let i = 0; i < 3; i++) {
    const high = highs[i], low = lows[i];
    if (!positive(low) || !positive(high) || high < low) return false;
    if (high > low) locations.push(Math.max(0, Math.min(1, (prices[18+i] - low)/(high - low))));
  }
  // A flat but complete candle counts towards coverage, not the CLV mean.
  return !(up + down > 0 && up/(up + down) < .60 && locations.length >= 2 && mean(locations) < .60);
}

export function rankCandidates(base, quotes, mode) {
  if (mode !== 'cash' && mode !== 'margin') throw Error('Invalid ranking mode');
  if (base?.schema !== 1 || !base.stocks || !/^\d{4}-\d{2}-\d{2}$/.test(base.date) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(base.previous) || base.previous >= base.date) throw Error('Invalid ranking history');
  if (!series(base.index, 20) || !base.index.every(positive) || !positive(quotes?.index)) throw Error('Missing ranking benchmark');
  if (!(quotes.stocks instanceof Map)) throw Error('Missing intraday quotes');
  const benchmark = returns(base.index, quotes.index);
  const eligible = [];
  let covered = 0, universe = 0;
  for (const [ticker, stock] of Object.entries(base.stocks)) {
    if (stock?.[mode] !== true || ticker === '0050' || ticker === '00992A') continue;
    universe++;
    const quote = quotes.stocks.get(ticker);
    if (!positive(quote?.price) || !positive(quote.volume)) continue;
    if (mode === 'margin' && (!positive(quote.high) || !positive(quote.low) ||
        quote.low > quote.price || quote.price > quote.high)) continue;
    covered++;
    const values = strength(stock, quote, benchmark);
    if (values) eligible.push({ticker, ...values});
  }
  if (!universe) throw Error('Ranking pool unavailable');
  if (covered < .95 * universe) throw Error('Insufficient quote coverage: ' + covered + '/' + universe);
  const momentum = percentiles(eligible, 'momentum'), volume = percentiles(eligible, 'volumeRatio');
  const ranked = eligible.map(({ticker}) => ({
    ticker, name:base.stocks[ticker].name || ticker, price:quotes.stocks.get(ticker).price,
    score:100 * (.85*momentum.get(ticker) + .15*volume.get(ticker))
  })).sort((a,b) => b.score - a.score || (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0));
  // VC-P2 counts today's top ten *before* applying its new-entry gates.
  const entries = mode === 'cash' ? ranked : ranked.filter(({ticker}, i) =>
    marginEntry(base.stocks[ticker], quotes.stocks.get(ticker), i + 1));
  return {top:entries.slice(0, 5), covered, universe};
}
