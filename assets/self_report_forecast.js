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
        <div>
          <h2>盤後可能公布自結</h2>
          <span id="srForecastDate"></span>
        </div>
        <p>僅預測因注意交易而公布自結的公司，上市、上櫃各選 0 至 10 檔。</p>
      </div>
      <div id="srForecastStatus" class="earnings-status" role="status"></div>

      <div id="srForecastPicks"></div>

      <details class="sr-forecast-history">

        <summary>
          正式預測績效<small>自 2026/10/21 起</small>
        </summary>

        <div id="srForecastMetrics"></div>

        <p class="sr-forecast-note">

          <b>命中率（Precision）</b>
          ＝命中檔數 ÷ 推薦檔數
          <br>

          → 推薦的股票，有多少真的公布自結。

          <br>

          <b>召回率（Recall）</b>
          ＝命中檔數 ÷ 實際公布檔數
          <br>

          → 真正公布自結的股票，有多少被提前預測到。

          <br>

          <b>統計範圍：</b>
          僅計算注意交易觸發的自結，
          不含自主公告及季報。

        </p>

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

      $('#srForecastDate').textContent =
        data.prediction_date
          ? '預測 ' + data.prediction_date
          : '尚未執行預測';

      const a = Array.isArray(data.picks)
        ? data.picks
        : [];

      earningsStamp('forecast', data.updated_at || '');
      status.textContent = data.prediction_date ? '預測名單 · ' + a.length + ' 檔' : '尚未設定自動排程';

      if (!data.prediction_date) {
        picks.innerHTML = `
          <div class="earnings-empty">
            尚未執行最新預測。
            自動更新時間尚未設定，
            不會自行抓取注意交易資料。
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

      /*
       * 正式績效
       *
       * 僅使用後端輸出的 backtest 欄位。
       * 後端必須確保此欄位只包含
       * 2026/10/21 起的正式預測結果。
       *
       * 不將歷史回測混入正式績效。
       */

      const m = data.backtest || {};

      const fmt = v =>
        typeof v === 'number'
          ? (v * 100).toFixed(1) + '%'
          : '—';

      const row = (name, x) => `
        <tr>
          <th>${name}</th>

          <td>
            ${x?.predictions ?? '—'}
          </td>

          <td>${x?.actual ?? '—'}</td>

          <td>
            ${x?.hits ?? '—'}
          </td>

          <td>
            ${fmt(x?.precision)}
          </td>

          <td>
            ${fmt(x?.recall)}
          </td>
        </tr>
      `;

      const markets = [m.twse, m.tpex];
      const sum = key => markets.reduce((v, x) => v + (x?.[key] || 0), 0);
      const predictions = sum('predictions'), hits = sum('hits'), actual = sum('actual');
      const total = {predictions, actual, hits, precision: predictions ? hits/predictions : null,
        recall: actual ? hits/actual : null};
      const exact = sum('month_hits');
      const checked = markets.every(x => Number.isInteger(x?.month_hits));
      const misses = (data.backtest_detail?.daily || []).slice().reverse().map(day => {
        const tickers = [['上市', day.twse], ['上櫃', day.tpex]]
          .filter(([, x]) => x?.missed_tickers?.length)
          .map(([market, x]) => market + ' ' + esc(x.missed_tickers.join('、')));
        return tickers.length ? '<p>' + esc(day.date) + '　' + tickers.join(' ／ ') + '</p>' : '';
      }).join('');
      metrics.innerHTML = `
        <p>
          正式績效期間：
          ${esc(m.start || '2026-10-21')}
          ～
          ${esc(m.end || '待結算')}

          ${data.backtest_detail?.includes_provisional ? '（含當日暫結，公告更新後會重算）' : '（依網站已解析單月自結公告核對）'}
          <br>已結算 ${esc(m.twse?.settled_days ?? '—')} 個觀察窗
          ${data.missing_forecast_dates?.length ? '<br>缺少封存預測，未計入：' + esc(data.missing_forecast_dates.join('、')) : ''}
          <br>${esc(data.evaluation_policy || '')}
          ${data.pending_dates?.length ? `<br>待結算觀察窗：${esc(data.pending_dates.join('、'))}` : ''}
        </p>

        <div class="sr-forecast-scroll">

          <table>

            <thead>
              <tr>
                <th>市場</th>
                <th>推薦</th>
                <th>實際</th>
                <th>命中</th>
                <th>命中率</th>
                <th>召回率</th>
              </tr>
            </thead>

            <tbody>
              ${row('上市', m.twse)}
              ${row('上櫃', m.tpex)}
              ${markets.every(Boolean) ? row('合計', total) : ''}
            </tbody>

          </table>
        </div>
        ${checked && predictions && actual ? `<p><b>若自結月份也須相符</b><br>
          上市 ${m.twse.month_hits} 次、上櫃 ${m.tpex.month_hits} 次，共 ${exact} 次。
          命中率 ${fmt(exact/predictions)}，召回率 ${fmt(exact/actual)}。</p>` : ''}
        ${misses ? `<details><summary>實際公布但未推薦（${actual-hits} 次）</summary>${misses}</details>` : ''}
      `;

    } catch (e) {
      earningsStamp('forecast', '', '讀取失敗，請重新載入');
      status.textContent = '';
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
