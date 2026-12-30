// Every return is a fraction after fees. Round only when displaying the results.
const horizons = [3, 5];
const slots = 5;

function describe(values) {
  const n = values.length;
  if (!n) return {n, wins: 0, winRate: null, mean: null, median: null};
  const wins = values.filter(value => value > 0).length;
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(n / 2);
  const median = n % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return {n, wins, winRate: wins / n, mean, median};
}

const positive = price => Number.isFinite(price) && price > 0;

// Missing quotes invalidate the portfolio, while intentionally unused slots keep cash.
function measure(batch, horizon, skipLimit) {
  const exit = batch.exits[horizon];
  const trades = [];
  if (!batch.entry || !exit || exit <= batch.entry) return {trades, net: null};
  let complete = batch.picks.length > 0;
  let sum = 0;
  for (const pick of batch.picks) {
    if (skipLimit && pick.limitUp === true) continue;
    const result = pick.results[horizon];
    if ((skipLimit && pick.limitUp !== false) || !positive(pick.open) ||
        !positive(result?.price) || !Number.isFinite(result.net)) {
      complete = false;
      continue;
    }
    sum += result.net;
    trades.push({rank: pick.rank, net: result.net});
  }
  return {trades, net: complete ? sum / slots : null};
}

export function summarize(batches, {matched = false, skipLimit = false} = {}) {
  const samples = Object.fromEntries(horizons.map(h => [h, {
    stock: [], portfolio: [], ranks: Array.from({length: slots}, () => [])
  }]));
  const days = batches.map(batch => {
    const results = horizons.map(h => measure(batch, h, skipLimit));
    const included = !matched || results.every(result => result.net !== null);
    const returns = {};
    horizons.forEach((h, i) => {
      const {trades, net} = results[i];
      returns[h] = net;
      if (!included) return;
      if (net !== null) samples[h].portfolio.push(net);
      for (const trade of trades) {
        samples[h].stock.push(trade.net);
        samples[h].ranks[trade.rank - 1].push(trade.net);
      }
    });
    return {...batch, returns, included};
  });
  const stats = {};
  for (const h of horizons) {
    const {stock, portfolio, ranks} = samples[h];
    stats[h] = {stock: describe(stock), portfolio: describe(portfolio), ranks: ranks.map(describe)};
  }
  return {days, stats};
}
