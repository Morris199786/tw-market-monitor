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

// Keep the original ranking visible, but never expose a return for an unfilled trade.
function trade(batch, pick) {
  const entered = batch.available !== false && !!batch.entry &&
    positive(pick.open) && pick.limitUp === false;
  const results = {};
  for (const h of horizons) {
    const r = pick.results[h];
    const valid = entered && batch.exits[h] > batch.entry &&
      positive(r?.price) && Number.isFinite(r.net);
    results[h] = valid ? r : null;
  }
  return {...pick, entered, results};
}

export function summarize(batches) {
  const samples = Object.fromEntries(horizons.map(h => [h, {
    stock: [], ranks: Array.from({length: slots}, () => [])
  }]));
  const days = batches.map(batch => {
    const picks = batch.picks.map(pick => trade(batch, pick));
    const daily = {};
    for (const h of horizons) {
      const values = [];
      for (const pick of picks) {
        const result = pick.results[h];
        if (!result) continue;
        values.push(result.net);
        samples[h].ranks[pick.rank - 1].push(result.net);
      }
      // Group by entry day only for the chart. Every trade counts once overall.
      daily[h] = describe(values);
      samples[h].stock.push(...values);
    }
    return {...batch, picks, daily};
  });
  const stats = {};
  for (const h of horizons) {
    const {stock, ranks} = samples[h];
    stats[h] = {stock: describe(stock), ranks: ranks.map(describe)};
  }
  return {days, stats};
}
