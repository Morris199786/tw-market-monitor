// Cloudflare Pages can lag behind the public main branch. Fetch only the two
// public ranking files. Never send the page URL, credentials or user filters.
(function (root) {
  'use strict';
  const base = 'https://raw.githubusercontent.com/Morris199786/tw-market-monitor/main/data/';
  let saved = null, pending = null, lastCheck = 0;

  function complete(t, day) {
    const m = t?.margin_strength_model, cash = t?.strength_model;
    if (t?.price_mode !== 'completed_close' || t.as_of_date !== day ||
        cash?.model !== 'M7' || cash.as_of_date !== day || !t.stocks ||
        m?.model !== 'VC-P2' || m.ready !== true || m.as_of_date !== day ||
        m.pool !== 'D500+heatmap' || m.holding_rank_version !== 'R-full-v1' ||
        ![5, 10, 20].every(n => t.dates_by_period?.[n]?.at(-1) === day &&
          Number.isFinite(t.benchmark?.returns_by_period?.[n]?.at(-1)))) return false;
    const rows = Object.values(t.margin_stocks || {});
    const valid = rows.filter(r => typeof r?.strength?.eligible === 'boolean');
    const eligible = valid.filter(r => r.strength.eligible);
    return rows.length === m.universe && valid.length > 0 && valid.length === m.valid &&
      eligible.length === m.eligible && eligible.every(r => Number.isFinite(r.strength.score) &&
        typeof r.strength.vc_p2?.eligible === 'boolean');
  }

  async function read(name, signal) {
    const r = await fetch(base + name + '?v=' + Math.floor(Date.now() / 60000), {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      redirect: 'error', signal
    });
    if (!r.ok) throw Error('HTTP ' + r.status);
    return r.json();
  }

  async function check(day, today) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const s = await read('stock_trend_status.json', controller.signal);
      const next = s?.as_of_date;
      if (s?.ok !== true || s.price_mode !== 'completed_close' || !/^\d{4}-\d{2}-\d{2}$/.test(next) ||
          next !== s.expected_as_of_date || next <= day || next > today) return;
      const data = await read('stock_trend.json', controller.signal);
      if (complete(data, next)) saved = data;
    } catch {
      // A slow network or a partial publication must leave the prior ranking visible.
    } finally {
      clearTimeout(timer);
    }
  }

  root.latestOfficialStrength = async function (local, today) {
    const latest = () => saved && saved.as_of_date > (local?.as_of_date || '') ? saved : local;
    const day = latest()?.as_of_date || '';
    if (day >= today) return latest();
    if (!pending && Date.now() - lastCheck >= 60000) {
      lastCheck = Date.now();
      pending = check(day, today).finally(() => { pending = null; });
    }
    await pending;
    return latest();
  };
})(window);
