/* Prioritize the published snapshot for review. Never change scanner eligibility. */
((host) => {
  'use strict';
  const groups = [
    ['near', '即將突破', '已量縮，距樞紐 5% 內，等收盤確認。'],
    ['retest', '突破後等待回測', '已收過樞紐，分開核對突破量及整理期量縮。'],
    ['forming', '型態逐漸成熟', '仍需收斂、止穩或接近突破價。'],
    ['review','待確認','型態仍有條件未通過。'],
    ['extended', '已漲離原始買點', '高於原樞紐逾 5%，追蹤新整理。'],
    ['weak','結構偏弱','只保留判讀依據，不列優先。']
  ];
  const dry = s => s.conditions?.some(c => c.label === '右側量縮' && c.passed) === true;
  const freshLow = s => s.pattern === 'vcp' && !!s.as_of && s.segments?.at(-1)?.end_date === s.as_of;
  // Compare tick prices in cents so an exact 5% boundary remains inside.
  function group(s) {
    const close = Math.round(s.price * 100), pivot = Math.round(s.pivot * 100);
    if (s.quality?.tier === 'weak') return 'weak';
    if (close * 100 > pivot * 105) return 'extended';
    if (s.quality?.tier === 'review') return 'review';
    if (s.breakout_date) return 'retest';
    if (!freshLow(s) && dry(s) && close * 100 >= pivot * 95 && close <= pivot) return 'near';
    return 'forming';
  }
  const distance = s => Math.abs(s.price / s.pivot - 1);
  function compare(a, b) {
    const priority = s => groups.findIndex(g => g[0] === group(s));
    const sub = s => group(s) === 'forming'
      ? (freshLow(s) ? 2 : 0) + (dry(s) ? 0 : 1)
      : Number(!s.qualified);
    return priority(a) - priority(b) || sub(a) - sub(b) ||
      (freshLow(a) && freshLow(b) ? (a.dry_ratio ?? Infinity) - (b.dry_ratio ?? Infinity) : 0) ||
      distance(a) - distance(b) || (b.rs || 0) - (a.rs || 0) || a.ticker.localeCompare(b.ticker);
  }
  function rank(items) {
    const seen = new Set();
    return items.filter(s => s.status !== 'failed' && s.pivot > 0 && s.price > 0).sort(compare)
      .filter(s => {
        if (seen.has(s.ticker)) return false;
        seen.add(s.ticker);
        return true;
      });
  }
  function next(s) {
    const p = s.pivot;
    if (group(s) === 'extended') return '已超過 5% 警戒線，等新的整理和樞紐。';
    if (s.quality && s.quality.tier !== 'ready') return s.quality.reason+'。';
    if (s.breakout_date) {
      const missing = [];
      if (!dry(s)) missing.push('突破前未量縮');
      if (!s.breakout_volume_confirmed) missing.push('突破量不足');
      return (missing.length ? missing.join('、') + '。' : '原突破量價已確認。') +
        '回測時看 ' + p + ' 能否量縮守穩。';
    }
    if (freshLow(s)) return '末段剛創低 ' + s.stop + '，' + (dry(s) ? '量已縮，等低點守穩。' : '等止穩及量縮。');
    if (!dry(s)) return '整理量尚未縮，先等量縮，再看 ' + p + '。';
    if (group(s) === 'near') return '已量縮，等收盤高過 ' + p + ' 且量達前 50 日均量的 1.5 倍。';
    return '已量縮，等股價靠近 ' + p + ' 並維持收斂。';
  }
  const api = {groups, group, rank, next, dry, freshLow};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else host.PatternWatch = api;
})(globalThis);
