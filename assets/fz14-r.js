// FZ14-R. End-of-day filter for FZ14 red and an independent rebound watch.
const FZ14_R_PARAMS = Object.freeze({
  volFloor:0.75, weakBreadth:30, decline:2, average:5, breadthGain:5
});
// Input is one ascending, date-aligned row per trading session. No future prices.
function buildFz14R(rows, risks, config = FZ14_R_PARAMS) {
  const {volFloor, weakBreadth, decline, trend, average, breadthGain} = config;
  let pressureOn = false, lastWatch = -Infinity;
  const states = new Map();
  const positive = n => Number.isFinite(n) && n > 0;
  const valid = r => positive(r.index) && r.complete === true &&
    Number.isFinite(r.pct20) && r.pct20 >= 0 && r.pct20 <= 100;
  const mean = xs => xs.reduce((s, x) => s+x, 0) / xs.length;
  const pastPrice = rows.map(r => r.index);
  const drawdowns = [];
  for (let i=0; i<rows.length; i++) {
    const {date, index, pct20} = rows[i];
    if (i && date <= rows[i-1].date) throw Error('Expected unique ascending sessions');
    const high = Math.max(...pastPrice.slice(Math.max(0,i-59), i+1));
    drawdowns.push(100*(1-index/high));
    // Match the production warm-up. Never compress a missing session.
    if (i<125 || !rows.slice(i-5,i+1).every(valid) ||
        !pastPrice.slice(i-69,i+1).every(positive)) {
      pressureOn = false;
      continue;
    }
    const daily = pastPrice.slice(i-19,i+1).map((x,j) => 100*(x/pastPrice[i-20+j]-1));
    const rms = Math.sqrt(mean(daily.map(x => x*x)));
    const ma = n => mean(pastPrice.slice(i+1-n,i+1));
    const ma10 = ma(10);
    const change5 = pct20 - rows[i-5].pct20;
    const pressure = pct20 <= weakBreadth || change5 <= -10;
    const shock = daily.at(-1) <= -2;
    const fall5 = 100*(1-index/Math.max(...pastPrice.slice(i-5,i+1)));
    const ma60 = ma(60);
    const enter = index < ma10 && (!trend || index < ma60) && pressure && ((rms >= volFloor && fall5 >= decline) || shock);
    pressureOn = enter || (pressureOn && index < ma10 && pct20 <= weakBreadth + 10);

    const recentDD = Math.max(...drawdowns.slice(i-10,i));
    const rise = pct20 - rows[i-1].pct20;
    const shortMA = ma(average);
    const rebound = i-lastWatch>10 && recentDD>=5 && daily.at(-1)>0 &&
      index>shortMA && rise>=breadthGain;
    if (rebound) lastWatch = i;
    const base = risks.get(date);
    const red = base ? base.level===3 && pressureOn : null;
    states.set(date, {date, red, pressureOn, rebound, fall5, ma60, rms, ma10, change5, pct20, shock,
      recentDD, rise, shortMA, change:daily.at(-1), index});
  }
  return states;
}
if (typeof module !== 'undefined') module.exports = {buildFz14R, FZ14_R_PARAMS};
