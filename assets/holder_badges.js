/* 大戶警示共用同一份週資料。熱力圖只標同時觸發兩項的股票。 */
(() => {
  'use strict';
  const alerts = window.HolderAlerts;
  if (!alerts) return;
  const pulse = document.getElementById('marketPulse');
  const grid = document.getElementById('heatGrid');
  const momentum = document.getElementById('heatMomentum');
  const homeLink = document.createElement('button');
  homeLink.type = 'button';
  homeLink.id = 'holderAlertSummary';
  homeLink.className = 'ts-row';
  homeLink.innerHTML = '<span class="ts-icon ts-purple" aria-hidden="true"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4 2.5 20h19zM12 10v4M12 17v.01"/></svg></span>' +
    '<span class="ts-name">大戶雙重警示<small></small></span><span class="ts-stats"><span><b>—</b><small>檔</small></span></span>';
  homeLink.addEventListener('click', () => alerts.show());

  let feed, currentWeek;
  let doubles = new Set();

  // Compare against the site's last trading data, not the device clock.
  // A signal is for the following trading week only.
  function expired(day) {
    const market = (typeof cache !== 'undefined' && cache.heat) ||
      (typeof jsonCache !== 'undefined' && jsonCache.get('./data/heatmap.json')?.data);
    const stamp = String(market?.date || market?.updated_at || '').replace(/[-/]/g, '').slice(0, 8);
    if (!/^\d{8}$/.test(stamp)) return false;
    const utc = s => Date.UTC(+s.slice(0,4), +s.slice(4,6)-1, +s.slice(6));
    const start = utc(day);
    const weekday = (new Date(start).getUTCDay() + 6) % 7;
    return utc(stamp) >= start + (14 - weekday) * 86400000;
  }

  function mark(anchor, ticker) {
    if (!doubles.has(ticker)) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'holder-double-badge';
    button.textContent = '雙重警示';
    button.title = ticker + ' 大戶雙重警示，查看原因與歷史表現';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-haspopup', 'dialog');
    // The stock detail listener handles both keydown and click on the parent row.
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });
    button.addEventListener('click', event => {
      event.stopPropagation();
      alerts.open(ticker);
    });
    anchor.after(button);
  }

  function decorate() {
    if (!doubles.size) return;
    grid?.querySelectorAll('.heat-stock[data-ticker]').forEach(row => {
      const name = row.querySelector('.n');
      if (!name || !doubles.has(row.dataset.ticker)) return;
      if (!row.querySelector('.holder-double-badge')) mark(name, row.dataset.ticker);
      // Move the existing row's keyboard target to its stock name. The two
      // buttons must be siblings for keyboard and screen-reader navigation.
      if (row.getAttribute('role') === 'button') {
        row.setAttribute('role', 'group');
        row.removeAttribute('tabindex');
        name.setAttribute('role', 'button');
        name.tabIndex = 0;
      }
    });
    grid?.querySelectorAll('.turnover-stock-name').forEach(name => {
      const ticker = name.querySelector('small')?.textContent.trim();
      if (!name.nextElementSibling?.classList.contains('holder-double-badge')) mark(name, ticker);
    });
    momentum?.querySelectorAll('button[data-hm-id]').forEach(stock => {
      if (!stock.nextElementSibling?.classList.contains('holder-double-badge')) mark(stock, stock.dataset.hmId);
    });
  }

  function render(data) {
    const week = data?.weeks?.[0];
    const valid = /^\d{8}$/.test(week?.date) && week.date === data.date &&
      !week.unavailable && Array.isArray(week.rows) && !expired(week.date);
    const next = valid ? week : null;
    if (feed === data && currentWeek === next) return;
    feed = data;
    currentWeek = next;
    doubles = new Set((next?.rows || []).filter(row => row?.tag === 'both' && row.ticker)
      .map(row => String(row.ticker)));
    document.querySelectorAll('#heat .holder-double-badge').forEach(button => {
      const row = button.closest('.heat-stock[role="group"]');
      if (row) {
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
        const name = row.querySelector('.n');
        name?.removeAttribute('role');
        name?.removeAttribute('tabindex');
      }
      button.remove();
    });
    const count = homeLink.querySelector('b');
    count.textContent = valid ? doubles.size : '—';
    count.classList.toggle('is-zero', !doubles.size);
    homeLink.classList.toggle('has-signals', doubles.size > 0);
    homeLink.querySelector('small').textContent = valid
      ? next.date.slice(4,6) + '/' + next.date.slice(6) + ' 集保 · 上市櫃'
      : '週資料待更新';
    if (pulse && !homeLink.isConnected) (pulse.querySelector('.ts-signals') || pulse).appendChild(homeLink);
    decorate();
  }

  // Heat views replace their row markup on sorting, filtering and sector expansion.
  // Ignore inner stock labels, including changes made by our own badge buttons.
  const rows = new MutationObserver(records => {
    if (records.some(({target}) => target === grid || target === momentum ||
      target.id === 'turnoverDetail' || target.matches('.heat-stock[role="button"]'))) {
      render(feed);
      decorate();
    }
  });
  for (const node of [grid, momentum]) {
    if (node) rows.observe(node, {childList:true, subtree:true, attributeFilter:['role']});
  }
  function refresh() {
    if (document.hidden || !document.querySelector('#home.active, #heat.active')) return;
    alerts.load().then(render, () => render(null));
  }
  const active = new MutationObserver(refresh);
  for (const page of document.querySelectorAll('#home,#heat')) {
    active.observe(page, {attributes:true, attributeFilter:['class']});
  }
  window.addEventListener('holderalerts:updated', event => render(event.detail));
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('tw-market:refresh-home', refresh);
  setInterval(refresh, 60 * 60 * 1000);
  refresh();
})();
