'use strict';

// Chronological, completed TAIEX closes only. A 10% rebound ends the wave
// AFTER evaluating that close; neither the final low nor tomorrow's open is known.
function reboundWaves(funds, tracker) {
  const result = new Map();
  let peak = 0, trough = 0, previous = null, start = null, used = false;
  for (const {date, index: close} of funds) {
    if (!Number.isFinite(close) || close <= 0) {
      previous = null;  // Never interpret a multi-session move as a daily return.
      continue;
    }
    const dayReturn = previous === null ? 0 : close / previous - 1;
    previous = close;
    if (!start) {
      peak = Math.max(peak, close);
      if (close < peak * .90) {
        start = date;
        trough = close;
        used = false;
      }
    }
    if (start) trough = Math.min(trough, close);
    const rapid = !!start && dayReturn >= .03 - 1e-10;
    const confirm = tracker.get(date)?.status === 'confirm';
    const first = (rapid || confirm) && (!start || !used);
    result.set(date, {
      wave: start || date, dayReturn, drawdown: (start ? trough : close) / peak - 1,
      rapid, first
    });
    if (start && first) used = true;
    if (start && close >= trough * 1.10) {
      start = null;
      peak = close;
    }
  }
  return result;
}

module.exports = {reboundWaves};
