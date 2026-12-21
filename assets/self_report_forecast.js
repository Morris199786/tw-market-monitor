/* 台股市場監測｜自結預測獨立頁（不觸發排程或 API） */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);

  const esc = x =>
    String(x ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));

  let active = false;
  let lastFetch = 0;
  let data = null;

  function install() {
    const tabs = $('#earningsModeTabs');
    const page = $('#selfReports');

    if (!tabs || !page || $('#srForecastTab')) return;

    const btn = document.createElement('button');

    btn.type = 'button';
    btn.className = 'earnings-mode';
    btn.id = 'srForecastTab';
    btn.textContent = '盤後預測';
    btn.setAttribute('aria-label', '盤後預測，可能公布自結的公司');
    btn.setAttribute('aria-pressed', 'false');

    const upcoming = tabs.querySelector(
      '[data-earnings-mode="upcoming"]'
    );

    tabs.insertBefore(btn, upcoming || null);

    const panel = document.createElement('section');

    panel.id = 'srForecastPanel';
    panel.className = 'sr-forecast';
    panel.hidden = true;

    panel.innerHTML = `
      <div class="sr-forecast-head">
        <h2>注意交易自結預測</h2>
        <span id="srForecastStatus" role="status"></span>
      </div>
      <div id="srForecastPicks"></div>
      <details class="sr-forecast-history" open>
        <summary>正式預測績效<small id="srForecastPeriod"></small></summary>
        <div id="srForecastMetrics"></div>
      </details>
    `;

    const quarterly = $('#quarterlyEarningsPanel');

    (quarterly || tabs).insertAdjacentElement(
      'afterend',
      panel
    );

    btn.addEventListener('click', () => {
      active = true;
      page.dataset.earningsView = 'forecast';
      earningsStamp('forecast');

      tabs.querySelectorAll('.earnings-mode').forEach(x => {
        x.classList.toggle('active', x === btn);
        x.setAttribute('aria-pressed', String(x === btn));
      });

      const q = $('#quarterlyEarningsPanel');

      if (q) {
        q.hidden = true;
        q.style.setProperty(
          'display',
          'none',
          'important'
        );
      }

      [
        '#selfWeekBadge',
        '#selfWeekTabs',
        '.self-report-search-card',
        '#selfStatus',
        '#selfReportCards'
      ].forEach(s => {
        const e = $(s, page);

        if (e) {
          e.hidden = true;
          e.style.setProperty(
            'display',
            'none',
            'important'
          );
        }
      });

      panel.hidden = false;
      panel.style.display = 'block';

      render();
    });

    const reload = $('#earningsReload');
    reload?.addEventListener('click', async (e) => {
      if (!active) return;
      e.stopImmediatePropagation();
      reload.disabled = true;
      reload.setAttribute('aria-busy', 'true');
      try { await render(true); }
      finally {
        reload.disabled = false;
        reload.removeAttribute('aria-busy');
      }
    }, true);

    page.addEventListener('tw-earnings-mode', () => {
      active = false;
      btn.classList.remove('active');
      btn.setAttribute('aria-pressed', 'false');
      panel.hidden = true;
      panel.style.display = 'none';
    });
  }

  // Always use the published observation windows, including any flagged provisional results.
  function forecastPeriod(start, end) {
    const format = d => String(d).replaceAll('-', '/');
    if (!start || !end) return '待結算';
    const through = start.slice(0, 4) === end.slice(0, 4) ? end.slice(5) : end;
    return format(start) + ' – ' + format(through);
  }

  function forecastMetrics(data) {
    const m = data.backtest || {};
    const markets = [m.twse, m.tpex];
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const sum = key => markets.every(x => count(x?.[key])) ? m.twse[key] + m.tpex[key] : null;
    const total = {predictions: sum('predictions'), actual: sum('actual'), hits: sum('hits')};
    // Compute overall rates from the combined counts. Missing data is not zero.
    const rate = (hits, base) => count(hits) && count(base) && base > 0 && hits <= base
      ? (hits / base * 100).toFixed(1) + '%' : '—';
    const number = value => count(value) ? value : '—';
    const row = (label, read) => `
      <tr><th scope="row">${label}</th>${[...markets, total].map(x => `<td>${read(x)}</td>`).join('')}</tr>`;
    const daily = data.backtest_detail?.daily || [];
    const misses = daily.slice().reverse().map(day => {
      const tickers = [['上市', day.twse], ['上櫃', day.tpex]]
        .filter(([, x]) => x?.missed_tickers?.length)
        .map(([market, x]) => market + ' ' + esc(x.missed_tickers.join('、')));
      return tickers.length ? `<li><time>${esc(day.date)}</time><span>${tickers.join('<br>')}</span></li>` : '';
    }).join('');
    const missed = count(total.actual) && count(total.hits) && total.actual >= total.hits
      ? total.actual - total.hits : null;
    const provisional = data.backtest_detail?.includes_provisional;
    const days = m.twse?.settled_days;
    return `
      ${provisional ? '<p class="sr-provisional">含當日暫結，公告更新後會重算</p>' : ''}
      <table class="sr-performance" aria-label="正式預測績效">
        <thead><tr>
          <th scope="col">指標</th><th scope="col">上市</th>
          <th scope="col">上櫃</th><th scope="col">合計</th>
        </tr></thead>
        <tbody>
          ${row('推薦次數', x => number(x?.predictions))}
          ${row('實際公布', x => number(x?.actual))}
          ${row('命中次數', x => number(x?.hits))}
          ${row('命中率', x => rate(x?.hits, x?.predictions))}
          ${row('召回率', x => rate(x?.hits, x?.actual))}
        </tbody>
      </table>
      ${misses ? `
        <details class="sr-misses">
          <summary>漏判明細${missed == null ? '' : `（${missed} 次）`}</summary>
          <ul>${misses}</ul>
        </details>` : ''}
      <details class="sr-method">
        <summary>統計說明</summary>
        ${count(days) && days === m.tpex?.settled_days ? `<p>共計入 ${days} 個觀察窗。</p>` : ''}
        ${data.missing_forecast_dates?.length ? `<p>缺少封存名單，未計入　${esc(data.missing_forecast_dates.join('、'))}</p>` : ''}
        ${data.pending_dates?.length ? `<p>待結算　${esc(data.pending_dates.join('、'))}</p>` : ''}
        <p>命中率 ＝ 命中次數 ÷ 推薦次數<br>召回率 ＝ 命中次數 ÷ 實際公布次數<br>漏判 ＝ 實際公布但未推薦</p>
        <p>僅計因注意交易公布的自結，不含自主公告與季報。上市、上櫃各推薦最多 10 檔。</p>
        ${data.evaluation_policy ? `<p>${esc(data.evaluation_policy)}</p>` : ''}
      </details>`;
  }

  async function render(force = false) {
    if (!active) return;

    const status = $('#srForecastStatus');
    const picks = $('#srForecastPicks');
    const metrics = $('#srForecastMetrics');

    if (!status || !picks || !metrics) return;

    try {
      if (force || !data || Date.now() - lastFetch > 60000) {
        if (!data) status.textContent = '讀取預測中…';
        const r = await fetch(
          './data/self_report_forecast.json?v=' + Date.now(),
          {
            cache: 'no-store'
          }
        );

        if (!r.ok) {
          throw Error('HTTP ' + r.status);
        }

        data = await r.json();
        lastFetch = Date.now();
      }

      if (!active) return;

      const a = Array.isArray(data.picks) ? data.picks : [];
      earningsStamp('forecast', data.updated_at || '');
      status.textContent = data.prediction_date
        ? data.prediction_date.replaceAll('-', '/') + ' · ' + a.length + ' 檔'
        : '尚未執行預測';

      if (!data.prediction_date) {
        picks.innerHTML = `
          <div class="earnings-empty">
            目前沒有預測名單。
          </div>
        `;
      } else if (!a.length) {
        picks.innerHTML = `
          <div class="earnings-empty">
            本次沒有符合條件的公司。
          </div>
        `;
      } else {
        picks.innerHTML = a.map((p, i) => `
          <article class="sr-forecast-pick">

            <div>
              <span>${i + 1}</span>

              <strong>
                ${esc(p.name || p.ticker)}
              </strong>

              <small>
                ${esc(p.ticker)}
                ·
                ${p.market === 'tpex' ? '上櫃' : '上市'}
              </small>
            </div>

          </article>
        `).join('');
      }

      $('#srForecastPeriod').textContent = forecastPeriod(data.backtest?.start, data.backtest?.end);
      metrics.innerHTML = forecastMetrics(data);
    } catch (e) {
      earningsStamp('forecast', '', '讀取失敗，請重新載入');
      status.textContent = '';
      $('#srForecastPeriod').textContent = '';
      metrics.replaceChildren();

      picks.innerHTML = `
        <div class="earnings-empty">
          目前沒有可用的預測資料
        </div>
      `;

      console.error(e);
    }
  }

  function boot() {
    install();

    let n = 0;

    const timer = setInterval(() => {
      install();

      if ($('#srForecastTab') || ++n > 30) {
        clearInterval(timer);
      }
    }, 300);
  }

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      boot,
      { once: true }
    );
  } else {
    boot();
  }

})();
