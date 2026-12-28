/* 大戶籌碼。沿用原排行、共用讀檔快取和個股集保走勢。 */
(() => {
  'use strict';
  const path = './data/history/holders/alerts/index.json';
  const host = document.getElementById('holders');
  const modes = {rank:'大戶增加', alerts:'追高警示', rebound:'反彈觀察', results:'績效追蹤'};
  const tags = {both:'雙重警示', turn:'400 張轉減持', whale:'千張減碼', rebound:'反彈觀察'};
  const rules = {
    both: '本週股價漲至少 10%。400 張持股比上週變動幅度小於 0.1 點，本週減少至少 0.1 點、未滿 1 點。千張持股比本週減少至少 1 點。',
    turn: '本週股價漲至少 10%。400 張持股比上週變動幅度小於 0.1 點，本週減少至少 0.1 點。',
    whale: '本週股價漲至少 5%。千張持股比本週減少至少 1 點，400 張持股比本週變動幅度小於 1 點。',
    rebound: '本週股價跌逾 10%，千張持股比本週增加至少 0.25 點。僅供觀察，少數市場反彈週影響很大。'
  };
  // Fixed research cohorts. The live ledger below never contributes to these.
  const study = {
    both:{n:140, avg:-2.71, med:-3.24, rate:67.9},
    turn:{n:1951, avg:-1.17, med:-2.22, rate:62.1},
    whale:{n:2115, avg:-0.99, med:-1.55, rate:59.1},
    rebound:{n:2118, avg:3.15, med:2.37, rate:61.8}
  };
  const escape = holderEscape;
  const fmtDate = value => String(value || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1/$2/$3') || '—';
  const number = value => Number.isFinite(value) ? value.toLocaleString('zh-TW') : '—';
  const market = row => ({twse:'上市',tpex:'上櫃'})[row.market] || '';
  const pill = key => `<span class="ha-pill ha-${escape(key)}">${escape(tags[key])}</span>`;
  const pct = (value, digits = 2) => Number.isFinite(value)
    ? `<b class="${value < 0 ? 'ha-neg' : value > 0 ? 'ha-pos' : ''}">${value > 0 ? '+' : ''}${value.toFixed(digits)}${digits === 2 ? '%' : ''}</b>` : '—';
  const segment = (labels, attr, selected) => Object.entries(labels).map(([key,label]) =>
    `<button type="button" data-ha-${attr}="${key}" aria-pressed="${key === selected}">${label}</button>`
  ).join('');
  const isRebound = key => key === 'rebound';
  let mode = 'rank', query = '', date = '', historyDate = '', origin = 'live';
  let data = null, requestId = 0;
  const panel = document.createElement('div');
  panel.id = 'holderAlerts';
  panel.hidden = true;
  const nav = document.createElement('div');
  nav.id = 'holderModes';
  nav.setAttribute('role','group');
  nav.setAttribute('aria-label','大戶籌碼檢視');
  nav.innerHTML = segment(modes,'mode','rank') +
    `<button type="button" data-ha-help aria-label="查看警示與回測說明" title="警示與回測說明" aria-haspopup="dialog" aria-controls="holderSignalDialog">
      <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="9.5"/><path d="M12 7v6"/><circle cx="12" cy="16.6" r="1.15" fill="currentColor" stroke="none"/>
      </svg>
    </button>`;
  const dialog = document.createElement('dialog');
  dialog.id = 'holderSignalDialog';
  dialog.setAttribute('aria-labelledby','ha-title');
  document.body.appendChild(dialog);

  let lastFeed;
  async function load(force = false) {
    let feed = await J(path, {force});
    if (window.isJsonStale?.(path) || !Array.isArray(feed?.weeks) ||
        !feed.date || feed.weeks[0]?.date !== feed.date || !Array.isArray(feed.weeks[0].rows)) feed = null;
    if (feed !== lastFeed) {
      lastFeed = feed;
      window.dispatchEvent(new CustomEvent('holderalerts:updated', {detail:feed}));
    }
    return feed;
  }

  function metrics(key, stat) {
    const items = [
      ['筆數', number(stat.n)],
      [isRebound(key) ? '上漲率' : '下跌率', Number.isFinite(stat.rate) ? stat.rate.toFixed(1)+'%' : '—'],
      ['平均報酬', pct(stat.avg)], ['中位數', pct(stat.med)]
    ];
    return `<div class="ha-stats">${items.map(([k,v]) =>
      `<span><small>${k}</small><strong>${v}</strong></span>`).join('')}</div>`;
  }

  function studyNote(key) {
    if (key === 'both') return '140 筆分布於 114 週，95 筆下跌、44 筆上漲、1 筆平盤。';
    if (isRebound(key)) return '移除訊號最集中的五週後，歷史上漲率降至 53.2%。';
    return '這一組只計單獨符合該條件的股票，不重複計入雙重警示。';
  }

  function rowsOfRules(keys) {
    return keys.map(key => `<div class="ha-rule">${pill(key)}<p>${rules[key]}</p></div>`).join('');
  }

  function modal(title, html) {
    dialog.innerHTML = `<div class="ha-modal-head"><h2 id="ha-title">${escape(title)}</h2>
      <button type="button" data-ha-close aria-label="關閉說明">×</button></div>
      <div class="ha-modal-content">${html}</div>`;
    dialog.querySelector('[data-ha-close]').onclick = () => dialog.close();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const {left,right,top,bottom} = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  };
  function help() {
    modal('警示與追蹤方式', `
      <p>同時符合「400 張轉減持」與「千張減碼」時，只列入雙重警示。熱力圖只標示雙重警示。</p>
      ${rowsOfRules(Object.keys(tags))}
      <h3>範圍與單位</h3>
      <p>增持排行榜限科技股。追高警示與反彈觀察掃描上市櫃普通股，近五個交易日平均成交額至少 1,000 萬元。持股比變動以百分點表示，門檻以畫面四捨五入前的數值判斷。持股比變化不等於大戶買賣量。</p>
      <p>400 張採集保第 12 至 15 級，千張採第 15 級。兩者重疊，不能相加。「持平」指變動幅度未達門檻。</p>
      <h3>下週績效</h3>
      <p>從下一週首個交易日開盤到該週最後交易日收盤，逐筆等權計算。平盤不算漲跌，待結算和缺價不計入統計。未扣交易成本，未還原除權息。</p>
      <p>歷史回測使用 2019/07 至 2026/12 的 357 個訊號週。歷史補算與上線後追蹤分開顯示。同類統計無法預測單一個股，請勿單憑警示交易。</p>`);
  }
  function outcome(row, week) {
    if (!week.settled) return '待結算';
    if (!week.entry_date && !week.exit_date) return '休市';
    return Number.isFinite(row.result) ? pct(row.result) : '缺價';
  }
  function explain(feed, week, row) {
    const key = row.tag;
    const hasChart = feed.holder_history?.[row.ticker]?.some(p => p.date === week.date);
    const fields = [['本週股價',pct(row.w)],['上週 400 張',pct(row.lx,4)],['本週 400 張',pct(row.x,4)],['本週千張',pct(row.b,4)]];
    modal(row.name+' '+row.ticker, `
      <div class="ha-between">${pill(key)}<small>訊號週 ${escape(fmtDate(week.date))} · ${market(row)}</small></div>
      <div class="ha-stats">${fields.map(([name,val]) =>
        `<span><small>${name}</small><strong>${val}</strong></span>`).join('')}</div>
      <p class="ha-note">持股比增減以百分點表示。</p>
      ${hasChart ? '<button type="button" class="ha-graph">查看近兩個月大戶走勢</button>' : ''}
      <h3>為什麼出現在名單？</h3><p>${rules[key]}</p>
      <h3>這筆訊號的下週表現　${outcome(row,week)}</h3>
      ${week.entry_date ? `<p>開盤 ${escape(fmtDate(week.entry_date))} · ${number(row.open)} 元<br>收盤 ${escape(fmtDate(week.exit_date))} · ${number(row.close)} 元</p>` : ''}
      <h3>同類歷史回測 · 2019/07 至 2026/12</h3>
      ${metrics(key,study[key])}
      <p class="ha-note">${studyNote(key)}歷史比率不代表這檔股票的下週漲跌機率。</p>`);
    const chart = dialog.querySelector('.ha-graph');
    if (chart) chart.onclick = () => openHolderChart({...feed,date:week.date}, row, key === 'turn' ? '400' : '1000');
  }
  async function open(ticker) {
    const feed = await load();
    const week = feed?.weeks[0];
    const row = week?.rows.find(r => r.tag === 'both' && String(r.ticker) === String(ticker));
    if (row) explain(feed, week, row);
    else modal('追高警示', feed ? '最新一期沒有這檔股票的雙重警示，請重新整理名單。' : '目前無法取得警示資料，請稍後重試。');
  }

  function weekSelector(weeks, active) {
    return `<label class="ha-picker">訊號週
      <select data-ha-week aria-label="選擇訊號週">${weeks.map(w =>
        `<option value="${escape(w.date)}" ${w.date===active.date?'selected':''}>${escape(fmtDate(w.date))}${w.date===data.date?' 最新':''}</option>`
      ).join('')}</select>
      </label>`;
  }

  function renderRows(week, rows, performance) {
    if (week.unavailable) return `<p class="ha-empty">${escape(week.unavailable)}，本週未產生訊號。</p>`;
    if (!rows.length) return '<p class="ha-empty">這一期沒有符合目前條件的股票。</p>';
    const headings = performance
      ? ['股票','類別','本週漲跌','下週開盤','下週收盤','下週報酬']
      : ['股票','類別','本週漲跌','上週 400 張','本週 400 張','本週千張'];
    return `<div class="ha-list ${performance?'ha-settlement':''}">
      <div class="ha-row ha-head">${headings.map(t=>`<span>${t}</span>`).join('')}</div>
      ${rows.map(row => {
        const values = performance ? [number(row.open), number(row.close), outcome(row,week)]
          : [pct(row.lx,4),pct(row.x,4),pct(row.b,4)];
        return `<button type="button" class="ha-row" data-ha-stock="${escape(row.ticker)}" aria-haspopup="dialog">
          <span><b>${escape(row.name)}</b><small>${escape(row.ticker)} · ${market(row)}</small></span>
          <span>${pill(row.tag)}</span>
          <span>${pct(row.w)}</span>${values.map(v=>`<span>${v}</span>`).join('')}
          <span aria-hidden="true">›</span></button>`;
      }).join('')}</div>`;
  }
  function currentWeek() {
    return data.weeks.find(w => w.date === date) || data.weeks[0];
  }
  function displayAlerts() {
    const week = currentWeek();
    const rebound = mode === 'rebound';
    if (week.unavailable) {
      panel.innerHTML = weekSelector(data.weeks,week) + renderRows(week,[],false);
      return;
    }
    const rows = week.rows.filter(row => isRebound(row.tag) === rebound);
    const order = Object.keys(tags);
    rows.sort((a,b) => order.indexOf(a.tag)-order.indexOf(b.tag) || (rebound ? a.w-b.w : b.w-a.w));
    const descriptions = {both:'兩項條件同時符合',turn:'只符合 400 張轉減持',whale:'只符合千張減碼'};
    panel.innerHTML = `
      <div class="ha-between">
        ${weekSelector(data.weeks,week)}
        <small>全上市櫃 · ${number(week.eligible)} 檔通過資料與成交額篩選</small>
      </div>
      ${rebound ? `<div class="ha-box ha-intro">${pill('rebound')} ${rules.rebound}</div>` :
        `<div class="ha-cards" role="group" aria-label="當週警示統計">${Object.entries(descriptions).map(([key,desc]) =>
          `<div class="ha-box">${pill(key)}<strong>${number(rows.filter(r => r.tag === key).length)}</strong><small>${desc}</small></div>`
        ).join('')}</div>`}
      <div class="ha-box">
        <div class="ha-search">
          <label>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
              <circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>
            </svg>
            <input type="search" aria-label="搜尋名稱或代號" placeholder="搜尋名稱或代號" value="${escape(query)}">
          </label>
          <small class="ha-count" aria-live="polite"></small>
        </div>
        <div class="ha-body"></div>
      </div>
      <p class="ha-note">點選個股查看原因及歷史表現。大戶持股比變動以百分點計。</p>`;
    const search = panel.querySelector('input');
    function renderSearch() {
      query = search.value;
      const q = query.trim().toLowerCase();
      const shown = q ? rows.filter(r => (r.ticker+' '+r.name).toLowerCase().includes(q)) : rows;
      panel.querySelector('.ha-count').textContent = q ? `${shown.length} / ${rows.length} 檔` : `共 ${rows.length} 檔`;
      panel.querySelector('.ha-body').innerHTML = q && !shown.length
        ? '<p class="ha-empty">找不到符合的股票，請試試其他名稱或代號。</p>'
        : renderRows(week,shown,false);
    }
    search.oninput = renderSearch;
    renderSearch();
  }

  function summarize(rows,key) {
    const values = rows.map(r=>r.result).filter(Number.isFinite).sort((a,b)=>a-b);
    const n = values.length;
    if (!n) return {n};
    const mid = Math.floor(n/2);
    return {
      n, avg: values.reduce((s,v)=>s+v,0) / n,
      med: (values[mid]+values[Math.floor((n-1)/2)]) / 2,
      rate: values.filter(v=>isRebound(key) ? v>0 : v<0).length * 100 / n
    };
  }
  function resultWeeks() {
    return data.weeks.filter(w=>w.origin===origin);
  }
  function selectedResult() {
    const weeks = resultWeeks();
    return weeks.find(w=>w.date===historyDate) || weeks[0];
  }
  function displayResults() {
    const isStudy = origin === 'study';
    const weeks = resultWeeks();
    const week = selectedResult();
    const all = weeks.flatMap(w => w.rows || []);
    const settled = weeks.filter(w=>w.settled && w.entry_date && w.exit_date).flatMap(w=>w.rows || []);
    const stats = Object.keys(tags).map(key => {
      const rows = all.filter(r=>r.tag===key);
      const stat = isStudy ? study[key] : summarize(settled.filter(r=>r.tag===key),key);
      const note = isStudy ? studyNote(key) : `共 ${number(rows.length)} 筆訊號 · 已結算 ${number(stat.n)} 筆`;
      return `<div class="ha-box ha-summary">${pill(key)}${metrics(key,stat)}<small>${note}</small></div>`;
    }).join('');
    const selected = week && !isStudy ? `
      <div class="ha-between">
        ${weekSelector(weeks,week)}
        <small>${week.unavailable ? '無法篩選' : !week.settled ? '等待下一週行情完成' :
          !week.entry_date && !week.exit_date ? '下週休市，不納入統計' :
          '結算區間 '+escape(fmtDate(week.entry_date))+' 至 '+escape(fmtDate(week.exit_date))}</small>
      </div>
      <div class="ha-box">${renderRows(week,week.rows,true)}</div>` : '';
    panel.innerHTML = `
      <div class="ha-controls">${segment({live:'上線後追蹤',backfill:'歷史補算',study:'357 週回測'},'origin',origin)}</div>
      <p class="ha-note">${isStudy ? '2019/07 至 2026/12 的全市場歷史研究。以下數據不含上線後績效。'
        : `${origin==='live'?'只計上線後記錄的警示與觀察。':'由過去資料回推，不計入上線後績效。'}累計 ${weeks.length} 週。點選下方個股查看觸發原因。`}</p>
      ${week || isStudy ? `<div class="ha-grid">${stats}</div>` :
        '<p class="ha-empty">本區尚未累積訊號，可切換查看其他期間。</p>'}
      ${selected}
      <p class="ha-note">下週首日開盤至最後交易日收盤，未扣成本。逐筆等權，平盤不算漲跌，未結算與缺價不計。各區資料分開統計，請勿合併加總。</p>`;
  }
  function render() {
    if (mode === 'results') displayResults();
    else if (mode !== 'rank') displayAlerts();
  }
  async function select(next, force = false) {
    mode = next;
    const current = ++requestId;
    const rank = mode === 'rank';
    query = ''; date = ''; historyDate = ''; origin = 'live';
    nav.querySelectorAll('[data-ha-mode]').forEach(b =>
      b.setAttribute('aria-pressed', String(b.dataset.haMode === mode)));
    host.classList.toggle('ha-active', !rank);
    host.querySelector('.hero h1').textContent = rank ? rankingTitle : '大戶籌碼 · '+modes[next];
    panel.hidden = rank;
    if (rank) return;
    panel.innerHTML = '<p class="ha-empty" role="status">讀取集保週資料中…</p>';
    const feed = await load(force);
    if (current !== requestId) return;
    data = feed;
    if (data) render();
    else panel.innerHTML = '<p class="ha-empty" role="alert">警示資料暫時無法讀取。 <button type="button" data-ha-retry>重試</button></p>';
  }
  nav.onclick = e => {
    const b = e.target.closest('button');
    if (b?.dataset.haMode) select(b.dataset.haMode);
    else if (b?.hasAttribute('data-ha-help')) help();
  };
  panel.onchange = e => {
    if (!e.target.hasAttribute('data-ha-week')) return;
    if (mode === 'results') historyDate = e.target.value;
    else {date = e.target.value; query = '';}
    render();
  };
  panel.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const {haStock,haOrigin} = b.dataset;
    if (b.hasAttribute('data-ha-retry')) return select(mode,true);
    if (haStock) {
      const week = mode === 'results' ? selectedResult() : currentWeek();
      const row = week.rows.find(r=>String(r.ticker)===haStock);
      if (row) explain(data,week,row);
    } else if (haOrigin) {
      origin = haOrigin;
      historyDate = '';
      displayResults();
    }
  };

  const rankingTitle = host.querySelector('.hero h1').textContent;
  const subtitle = host.querySelector('.hero p');
  if (subtitle) subtitle.textContent = '科技普通股增持排行 · 追高警示與反彈觀察另涵蓋上市櫃普通股';
  host.querySelector('.toolbar').before(nav, panel);
  // Refresh the active view when returning after a weekly update. Preserve an
  // explicitly selected historical date, and follow the latest by default.
  async function refresh() {
    if (document.hidden || !host.classList.contains('active') || mode === 'rank') return;
    const current = requestId;
    const feed = await load();
    if (current === requestId && data && feed && feed.date !== data.date) {
      data = feed;
      render();
    }
  }
  new MutationObserver(refresh).observe(host,{attributes:true,attributeFilter:['class']});
  document.addEventListener('visibilitychange',refresh);
  window.HolderAlerts = {load, open, show() {page('holders'); return select('alerts');}};
  if (location.hash === '#holders') {
    const tab = new URLSearchParams(location.search).get('holdersTab');
    if (['alerts','results','rebound'].includes(tab)) select(tab);
  }
})();
