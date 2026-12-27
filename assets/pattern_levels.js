// Read-only annotations for the scanner's frozen setup and the matching daily bars.
(function () {
  'use strict';
  const positive = x => Number.isFinite(x) && x > 0;
  const equal = (a, b) => Number.isFinite(a) && Math.abs(a - b) < 1e-8;

  // Taiwan ordinary-share quotations. The +5% warning is intentionally NOT a quote.
  function nextQuote(price) {
    if (!positive(price)) return null;
    const step = price < 10 ? 1 : price < 50 ? 5 : price < 100 ? 10 :
      price < 500 ? 50 : price < 1000 ? 100 : 500;
    return (Math.floor((price * 100 + 1e-7) / step) + 1) * step / 100;
  }

  function total50(bars, end, field) {
    if (end < 50) return null;
    let sum = 0;
    for (let i = end - 50; i < end; i++) {
      const x = bars[i][field];
      if (!Number.isFinite(x) || x < 0 || (field === 'close' && !x)) return null;
      sum += x;
    }
    return sum || null;
  }

  // Look for two distinct visits within 0.4%, separated by a full bar away.
  // A subsequent breach cancels the zone. Prefer more visits, then tighter levels.
  function repeatZone(bars, first, field, floor, ceiling) {
    const support = field === 'low';
    const candidates = [];
    for (let i = first; i < bars.length; i++) {
      const x = bars[i][field];
      if (!(floor < x && x < ceiling)) continue;
      const indices = [];
      let visits = 0;
      for (let j = i; j < bars.length; j++) {
        const v = bars[j][field];
        if (!positive(v) || (support ? v < x : v > x)) { visits = 0; break; }
        if (floor < v && v < ceiling && Math.abs(v - x) <= x * 0.004) {
          if (!indices.length || j > indices[indices.length - 1] + 1) visits++;
          indices.push(j);
        }
      }
      if (visits < 2) continue;
      const points = indices.map(j => bars[j][field]);
      const price = Math.min(...points), high = Math.max(...points);
      candidates.push({ price, high, indices, visits, width: high - price });
    }
    return candidates.sort((a, b) => b.visits - a.visits || a.width - b.width ||
      b.indices[b.indices.length - 1] - a.indices[a.indices.length - 1] ||
      (support ? b.price - a.price : a.price - b.price))[0];
  }

  function analyze(s, bars) {
    const { pivot, stop } = s;
    const levels = [];
    const last = bars.length - 1;
    const close = bars[last]?.close;
    const end = s.end_date ? bars.findIndex(b => b.time === s.end_date) : s.end;
    const start = Math.max(0, s.start ?? 0);
    const br = s.breakout_date ? bars.findIndex(b => b.time === s.breakout_date) : -1;
    const volume = total50(bars, bars.length, 'volume');
    const previous = total50(bars, br, 'volume');
    const provisional = last >= 0 && last === end && equal(bars[last].low, stop);
    const date = i => {
      const day = bars[i].time;
      return (day.slice(0, 4) === bars[last].time.slice(0, 4) ? day.slice(5) : day).replace(/-/g, '/');
    };
    const dates = ids => ids.length ? ids.map(date).join('、') : '掃描紀錄';
    function add(id, label, price, indices, reason, high) {
      if (!positive(price)) return;
      const row = { id, label, price, indices, reason };
      if (high > price) row.high = high;
      levels.push(row);
    }
    function touches(from, key, price) {
      const found = [];
      for (let i = from; i <= end && i <= last; i++) {
        if (equal(bars[i][key], price)) found.push(i);
      }
      return found;
    }
    const peaks = touches(s.pivot_at ?? start, 'high', pivot);
    const lows = touches(s.pattern === 'flat' ? start : (s.pivot_at ?? start) + 1, 'low', stop);
    add('pivot', '主要突破', pivot, peaks, dates(peaks) + ' 高點。' +
      (br >= 0 ? date(br) + ' 收盤突破。' : '收盤須高於此價，另查量能。'));
    add('stop', '結構失效', stop, lows, dates(lows) + ' ' + (s.stop_label || '結構低點') +
      (provisional ? '。最新一根仍在測低，尚未止穩。' : '。收盤跌破須重新評估型態。'));
    add('extended', '追價警戒', Number((pivot * 1.05).toFixed(6)), peaks,
      dates(peaks) + ' 樞紐上方 5%。超過此線為延伸，僅作距離參考。');

    const first = Math.max(start, last - 9);
    function repeated(id, label, field, floor, ceiling) {
      const z = repeatZone(bars, first, field, floor, ceiling);
      if (z) add(id, label, z.price, z.indices, dates(z.indices) +
        (field === 'low' ? ' 低點' : ' 高點') + '。近 10 根內分次接觸，相差不超過 0.4%。', z.high);
    }
    if (br >= 0) {
      const sum = total50(bars, bars.length, 'close');
      const ma = sum && Number((sum / 50).toFixed(2));
      const useMA = ma && ma > stop && ma < pivot && ma >= pivot * 0.98;
      add('retest', '回測觀察', useMA ? ma : pivot,
        [...new Set([...peaks, br, ...(useMA ? [last] : [])])],
        date(br) + ' 收盤突破。' + (useMA ?
          date(last) + ' 的 50 日線距樞紐 2% 內，觀察兩者之間能否守穩。' :
          '以原樞紐至上方 1% 作觀察帶，尚須量價確認。'),
        useMA ? pivot : Number((pivot * 1.01).toFixed(6)));
      // A recent upside gap can be tested later. Never claim it has held.
      let lowest = Infinity, lowestAt = last;
      for (let i = last; i >= Math.max(1, br); i--) {
        if (!positive(bars[i].low)) break;
        if (bars[i].low <= lowest) {
          lowest = bars[i].low;
          lowestAt = i;
        }
        const prevHigh = bars[i - 1].high;
        if (prevHigh > stop && prevHigh < lowest && lowest <= close) {
          const note = lowestAt === i ? '' : '，' + date(lowestAt) + ' 已回補部分';
          add('support', '缺口觀察', prevHigh, [...new Set([i - 1, i, lowestAt])],
            date(i - 1) + ' 高點至 ' + date(i) + ' 低點的向上缺口' + note + '。僅標未回補部分，支撐待確認。', lowest);
          break;
        }
      }
      const recent = bars.slice(br);
      const high = Math.max(...recent.map(b => b.high));
      const idx = br + recent.findIndex(b => b.high === high);
      if (high > close) add('resistance', '突破後高點', high, [idx],
        date(idx) + ' 為突破後最高價，能否形成壓力仍待確認。');
      else {
        // When price closes on its high, look back for a still-unbroken swing high.
        let ceiling = high;
        for (let i = br - 1; i >= Math.max(start + 2, last - 34); i--) {
          const h = bars[i].high;
          if (h > ceiling && i + 2 <= last && h >= bars[i - 1].high && h >= bars[i - 2].high) {
            add('resistance', '前波壓力', h, [i], date(i) + ' 高點不低於前後各兩根，至今未越過。');
            break;
          }
          ceiling = Math.max(ceiling, h);
        }
      }
    } else {
      repeated('resistance', '次要壓力', 'high', close, pivot);
    }
    if (!levels.some(z => z.id === 'support')) {
      repeated('support', '短線支撐', 'low', br >= 0 ? pivot : stop, close);
    }
    return {
      levels, provisional, triggerPrice: nextQuote(pivot),
      thresholdShares: volume ? Math.ceil(volume * 3 / 100) : null,
      riskPct: positive(close) && positive(stop) ? (close - stop) * 100 / close : null,
      breakoutRatio: previous && Number.isFinite(bars[br].volume) ? bars[br].volume * 50 / previous : null,
      formationClose: bars[end]?.close ?? null,
      breakoutClose: bars[br]?.close ?? null
    };
  }
  const api = { analyze };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.PatternLevels = api;
})();
