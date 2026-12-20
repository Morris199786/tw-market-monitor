/* Daily K charts — Taiwan stock market */
(function () {
  'use strict';

  const periods = [5, 10, 20, 60, 120, 240];

  const colors = [
    '#ffd54a',
    '#f574dd',
    '#55e4e8',
    '#f5ae7e',
    '#9e99ff',
    '#eb7582'
  ];

  const volumePeriods = [5, 20, 60];

  const volumeColors = [
    '#ffd54a',
    '#f574dd',
    '#55e4e8'
  ];

  const CHART_HEIGHT = 500;
  const INITIAL_BARS = 65;
  const LONG_PRESS_MS = 350;
  const MOVE_THRESHOLD = 8;

  let active = null;

  const cache = new Map();
  const branchCache = new Map();
  const pendingDaily = new Map();

  function movingAverage(bars, n, gaps = []) {
    let sum = 0;
    let queue = [];

    return bars.map((b, i) => {
      if (
        i &&
        gaps.some(
          d => d > bars[i - 1].time && d < b.time
        )
      ) {
        sum = 0;
        queue = [];
      }

      sum += b.close;
      queue.push(b.close);

      if (queue.length > n) {
        sum -= queue.shift();
      }

      return queue.length === n ? sum / n : null;
    });
  }

  function validBars(input) {
    if (!Array.isArray(input)) return [];

    let last = '';

    return input.filter(b => {
      const ok =
        /^\d{4}-\d{2}-\d{2}$/.test(b.time) &&
        b.time > last &&
        ['open', 'high', 'low', 'close', 'volume'].every(
          k =>
            typeof b[k] === 'number' &&
            Number.isFinite(b[k])
        ) &&
        b.low > 0 &&
        b.volume >= 0 &&
        b.low <= Math.min(b.open, b.close) &&
        b.high >= Math.max(b.open, b.close);

      if (ok) last = b.time;

      return ok;
    });
  }

  function destroy() {
    if (active) {
      active.cleanup();
      active = null;
    }
  }

  function style() {
    if (document.getElementById('dailyKStyle')) return;

    const el = document.createElement('style');

    el.id = 'dailyKStyle';

    el.textContent = `
      #dailyKHost {
        min-width: 0;
        color: #eef3ff;
        background: #101826;
        border-radius: 12px;
        padding: 6px;
        overflow: hidden;
      }

      #dailyKHost * {
        box-sizing: border-box;
      }

      #dailyKHost .dk-stock-header {
        padding: 8px 10px;
        margin-bottom: 5px;
        border: 1px solid #35445a;
        border-radius: 9px;
        background: #172337;
      }

      #dailyKHost .dk-stock-top {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 5px 10px;
      }

      #dailyKHost .dk-stock-name {
        font-size: 17px;
        font-weight: 700;
        color: #f2f6ff;
      }

      #dailyKHost .dk-stock-code {
        font-size: 12px;
        color: #a9b8ce;
        margin-left: 4px;
      }

      #dailyKHost .dk-price-row {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 3px 9px;
        font-variant-numeric: tabular-nums;
      }

      #dailyKHost .dk-latest-price {
        font-size: 27px;
        line-height: 1.15;
        font-weight: 750;
      }

      #dailyKHost .dk-price-change {
        font-size: 15px;
        font-weight: 700;
      }

      #dailyKHost .dk-up {
        color: #ff5268;
      }

      #dailyKHost .dk-down {
        color: #43cb8b;
      }

      #dailyKHost .dk-flat {
        color: #d4deeb;
      }

      #dailyKHost .dk-quote-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 4px 7px;
        margin-top: 7px;
        padding-top: 6px;
        border-top: 1px solid #35445a;
      }

      #dailyKHost .dk-quote-item {
        display: flex;
        align-items: baseline;
        gap: 4px;
        min-width: 0;
        white-space: nowrap;
      }

      #dailyKHost .dk-quote-label {
        font-size: 11px;
        color: #9baec5;
        flex-shrink: 0;
      }

      #dailyKHost .dk-quote-value {
        font-size: 12px;
        font-weight: 650;
        font-variant-numeric: tabular-nums;
      }

      #dailyKHost .dk-quote-date {
        margin-top: 5px;
        font-size: 10px;
        color: #9baec5;
      }

      #dailyKHost .dk-info {
        display: none;
        font-size: 11px;
        line-height: 1.45;
        padding: 4px 3px;
        margin-bottom: 3px;
        color: #eef3ff;
        background: #1c2a3d;
        border-radius: 5px;
        font-variant-numeric: tabular-nums;
      }

      #dailyKHost .dk-info.visible {
        display: block;
      }

      #dailyKHost .dk-ma {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 2px 4px;
        font-size: 10px;
        line-height: 1.45;
        margin: 4px 0;
      }

      #dailyKHost .dk-ma label {
        white-space: nowrap;
        overflow: hidden;
      }

      #dailyKHost .dk-ma input {
        accent-color: currentColor;
        vertical-align: middle;
        margin: 0 2px 0 0;
        width: 11px;
        height: 11px;
      }

      #dailyKHost .dk-tools {
        display: grid;
        grid-template-columns:
          repeat(4, minmax(0, 1fr));
        gap: 4px;
        margin: 5px 0 2px;
      }

      #dailyKHost button {
        font: inherit;
        font-size: 11px;
        min-height: 30px;
        border: 1px solid #536078;
        border-radius: 6px;
        padding: 4px 3px;
        background: #202d40;
        color: #fff;
        cursor: pointer;
      }

      #dailyKHost button:active {
        background: #315b88;
      }

      #dailyKHost canvas {
        display: block;
        width: 100%;
        height: 500px;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
        outline: none;
        cursor: grab;
      }

      #dailyKHost canvas:active {
        cursor: grabbing;
      }

      #dailyKHost canvas:focus-visible {
        outline: 2px solid #80c9ff;
      }

      #dailyKHost .dk-note {
        font-size: 10px;
        line-height: 1.4;
        color: #b2bfd1;
        margin-top: 3px;
      }

      #dailyKHost .dk-warning {
        color: #ffdc88;
        font-size: 13px;
      }

      #stockDetailBody:has(#dailyKHost)
      .stock-detail-periods {
        display: none;
      }

      #stockDetailBody .stock-detail-tabs {
        grid-template-columns:
          repeat(3, minmax(0, 1fr));
      }

      @media (max-width: 480px) {
        #stockDetailBody:has(#dailyKHost)
        .stock-detail-card {
          padding: 3px;
        }

        #dailyKHost {
          padding: 5px;
        }

        #dailyKHost canvas {
          height: 500px;
        }

        #dailyKHost .dk-stock-header {
          padding: 7px 8px;
        }

        #dailyKHost .dk-latest-price {
          font-size: 25px;
        }

        #dailyKHost .dk-price-change {
          font-size: 14px;
        }

        #dailyKHost .dk-tools {
          gap: 3px;
        }

        #dailyKHost button {
          font-size: 11px;
          padding: 3px 2px;
        }
      }

      /* Compact daily-K screen; keep browser safe areas and an accessible scroll fallback. */
      .stock-detail-sheet:has(#dailyKHost) {
        max-height: calc(100dvh - env(safe-area-inset-top, 0px));
      }
      .stock-detail-sheet:has(#dailyKHost) .stock-detail-head {
        padding: 5px 10px; gap: 6px;
      }
      .stock-detail-sheet:has(#dailyKHost) .stock-detail-title strong {
        font-size: 15px; color: var(--ink, #111827);
      }
      .stock-detail-sheet:has(#dailyKHost) .stock-detail-title small {font-size:10px;margin:0}
      .stock-detail-sheet:has(#dailyKHost) .stock-detail-close {width:32px;height:32px}
      #stockDetailBody:has(#dailyKHost) {padding:4px 5px calc(4px + env(safe-area-inset-bottom, 0px))}
      #stockDetailBody:has(#dailyKHost) .stock-detail-tabs {margin-bottom:4px;gap:4px}
      #stockDetailBody:has(#dailyKHost) .stock-detail-tab {min-height:32px;border-radius:8px}
      #stockDetailBody:has(#dailyKHost) .stock-detail-card {padding:2px;border-radius:10px}
      #dailyKHost .dk-stock-header {padding:5px 7px;margin-bottom:2px}
      #dailyKHost .dk-stock-name {font-size:15px}
      #dailyKHost .dk-latest-price {font-size:23px}
      #dailyKHost .dk-price-change {font-size:13px}
      #dailyKHost .dk-quote-grid {margin-top:3px;padding-top:3px;gap:1px 5px}
      #dailyKHost .dk-quote-date, #dailyKHost > .dk-note {display:none}
      #dailyKHost .dk-info {display:block;min-height:17px;margin:0;padding:1px 3px;line-height:15px}
      #dailyKHost .dk-ma {margin:2px 0}
      #dailyKHost .dk-tools {margin:2px 0}
      #dailyKHost button {min-height:28px;padding:2px}
      #dailyKHost .dk-branch-controls {padding:2px 0!important}
      #dailyKHost .dk-branch-controls label {font-size:0!important;margin:0!important}
      #dailyKHost .dk-branch-select {margin:0!important;padding:5px 7px!important;font-size:14px!important;height:34px}
      #dailyKHost .dk-branch-readout {min-height:20px!important;font-size:12px!important;line-height:20px!important}
      #dailyKHost .dk-branch-status:empty {display:none}
      @media(max-width:699px) {
        .stock-detail-modal:has(#dailyKHost) {padding:env(safe-area-inset-top, 0px) 0 0;align-items:flex-end}
        .stock-detail-sheet:has(#dailyKHost) {
          height:calc(100dvh - env(safe-area-inset-top, 0px));
          max-height:calc(100dvh - env(safe-area-inset-top, 0px));
          border-radius:12px 12px 0 0;
        }
      }
    `;

    document.head.appendChild(el);
  }

  function fmt(v, d = 2) {
    if (v == null || !Number.isFinite(v)) {
      return '—';
    }

    return v.toLocaleString('zh-TW', {
      minimumFractionDigits: d,
      maximumFractionDigits: d
    });
  }

  function priceFmt(v) {
    if (v == null || !Number.isFinite(v)) {
      return '—';
    }

    return v.toLocaleString('zh-TW', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    });
  }

  function resolveStockName(ticker, metadata, host) {
    const candidates = [
      metadata.name,
      metadata.stock_name,
      metadata.company_name,
      metadata.company,
      metadata.short_name,
      metadata.shortName,
      metadata.longName,
      host.dataset.stockName,
      host.dataset.name
    ];

    const name = candidates.find(
      x => typeof x === 'string' && x.trim()
    );

    return name ? name.trim() : String(ticker);
  }

  function renderQuote(host, ticker, metadata, bars) {
    const latest = bars[bars.length - 1];

    const previous =
      bars.length > 1 ? bars[bars.length - 2] : null;

    const change = previous
      ? latest.close - previous.close
      : null;

    const changePct =
      previous && previous.close !== 0
        ? change / previous.close * 100
        : null;

    const direction =
      change == null
        ? 'dk-flat'
        : change > 0
          ? 'dk-up'
          : change < 0
            ? 'dk-down'
            : 'dk-flat';

    const arrow =
      change == null
        ? ''
        : change > 0
          ? '▲'
          : change < 0
            ? '▼'
            : '—';

    const changeText =
      change == null
        ? '漲跌 —'
        : `${arrow} ${priceFmt(Math.abs(change))}`;

    const pctText =
      changePct == null
        ? '—'
        : `${changePct > 0 ? '+' : ''}${fmt(changePct, 2)}%`;

    const stockName =
      resolveStockName(ticker, metadata, host);

    const header = host.querySelector('.dk-stock-header');

    const setText = (selector, value) => {
      const element = header.querySelector(selector);

      if (element) element.textContent = value;
    };

    setText('.dk-stock-name', stockName);
    setText('.dk-stock-code', ticker);

    const priceEl = header.querySelector('.dk-latest-price');
    const changeEl = header.querySelector('.dk-price-change');

    priceEl.textContent = priceFmt(latest.close);
    changeEl.textContent = `${changeText}　${pctText}`;

    priceEl.className = `dk-latest-price ${direction}`;
    changeEl.className = `dk-price-change ${direction}`;

    setText('[data-quote="open"]', priceFmt(latest.open));
    setText('[data-quote="high"]', priceFmt(latest.high));
    setText('[data-quote="low"]', priceFmt(latest.low));
    setText('[data-quote="close"]', priceFmt(latest.close));

    setText(
      '[data-quote="volume"]',
      `${fmt(latest.volume / 1000, 0)} 張`
    );

    setText(
      '[data-quote="previous"]',
      previous ? priceFmt(previous.close) : '—'
    );

    setText(
      '.dk-quote-date',
      `行情日期 ${latest.time}｜收盤日 K，非即時報價`
    );
  }

  function loadDaily(ticker) {
    const cached = cache.get(ticker);
    if (cached && Date.now() - cached.at < 300000) return Promise.resolve(cached.data);
    if (pendingDaily.has(ticker)) return pendingDaily.get(ticker);
    const request = fetch('./data/daily_k/' + encodeURIComponent(ticker) +
      '.json?v=' + new Date().toISOString().slice(0, 10), {cache:'no-cache'})
      .then(response => {
        if (!response.ok) throw new Error('行情檔尚未建立或讀取失敗');
        return response.json();
      }).then(result => {
        if (String(result.ticker) !== String(ticker)) throw new Error('股票代號不符');
        cache.set(ticker, {at:Date.now(),data:result});
        return result;
      }).finally(() => pendingDaily.delete(ticker));
    pendingDaily.set(ticker, request);
    return request;
  }

  async function mount(host, ticker, settings = null) {
    destroy();
    style();

    const token = {
      dead: false,
      cleanup: () => {
        token.dead = true;
      }
    };

    active = token;

    host.innerHTML =
      '<div class="dk-note">載入日 K 行情…</div>';

    try {
      const result = await loadDaily(ticker);

      if (token.dead || !host.isConnected) return;

      if (String(result.ticker) !== String(ticker)) {
        throw new Error('股票代號不符');
      }

      const bars = validBars(result.bars);

      if (
        !bars.length ||
        bars.length !== result.bars.length
      ) {
        throw new Error('開高低收資料不完整');
      }

      create(host, ticker, bars, result, token, settings);

    } catch (e) {
      if (!token.dead && host.isConnected) {
        host.replaceChildren();

        const p = document.createElement('p');
        p.className = 'dk-warning';

        p.textContent =
          '日 K 暫時無法顯示：' +
          e.message +
          '，請確認 Daily K charts 已執行成功';

        host.append(p);
      }
    }
  }

  function create(host, ticker, bars, metadata, token, settings = null) {
    const gaps = metadata.missing_dates || [];

    const ma = Object.fromEntries(
      periods.map(n => [
        n,
        movingAverage(bars, n, gaps)
      ])
    );

    const volumeBars = bars.map(b => ({
      ...b,
      close: b.volume / 1000
    }));

    const vma = Object.fromEntries(
      volumePeriods.map(n => [
        n,
        movingAverage(volumeBars, n, gaps)
      ])
    );

    const enabled = new Set(Array.isArray(settings?.enabled) ? periods.filter(n => settings.enabled.includes(n)) : periods);
    const branchAbort = new AbortController();
    let branchData = null;
    let branch = null;
    let branchDays = new Map();

    let count = Math.min(Math.max(10, settings?.count || INITIAL_BARS), bars.length);
    token.captureSettings = () => ({enabled:[...enabled], count});
    let end = bars.length;

    let selected = bars.length - 1;
    let inspecting = false;

    let size = {
      w: 400,
      h: CHART_HEIGHT
    };

    let frame = 0;

    const pointers = new Map();

    let gesture = null;
    let longPressTimer = null;
    let pinch = null;

    host.innerHTML = `
      <div class="dk-stock-header">
        <div class="dk-stock-top">
          <div>
            <span class="dk-stock-name"></span>
            <span class="dk-stock-code"></span>
          </div>

          <div class="dk-price-row">
            <span class="dk-latest-price"></span>
            <span class="dk-price-change"></span>
          </div>
        </div>

        <div class="dk-quote-grid">
          <div class="dk-quote-item">
            <span class="dk-quote-label">開</span>
            <span class="dk-quote-value" data-quote="open"></span>
          </div>

          <div class="dk-quote-item">
            <span class="dk-quote-label">高</span>
            <span class="dk-quote-value" data-quote="high"></span>
          </div>

          <div class="dk-quote-item">
            <span class="dk-quote-label">低</span>
            <span class="dk-quote-value" data-quote="low"></span>
          </div>

          <div class="dk-quote-item">
            <span class="dk-quote-label">收</span>
            <span class="dk-quote-value" data-quote="close"></span>
          </div>

          <div class="dk-quote-item">
            <span class="dk-quote-label">量</span>
            <span class="dk-quote-value" data-quote="volume"></span>
          </div>

          <div class="dk-quote-item">
            <span class="dk-quote-label">前收</span>
            <span class="dk-quote-value" data-quote="previous"></span>
          </div>
        </div>

        <div class="dk-quote-date"></div>
      </div>

      <div class="dk-info" aria-live="off"></div>

      <div class="dk-ma">
        ${periods.map((n, i) => `
          <label style="color:${colors[i]}">
            <input
              type="checkbox"
              data-ma="${n}"
              ${enabled.has(n) ? 'checked' : ''}
            >
            MA${n}
            <span data-value="${n}">—</span>
          </label>
        `).join('')}
      </div>

      <div class="dk-tools">
        <button data-tool="in" aria-label="放大日K">
          ＋ 放大
        </button>

        <button data-tool="out" aria-label="縮小日K">
          － 縮小
        </button>

        <button data-tool="reset">
          最新
        </button>

        <button data-tool="clear">
          清除查價
        </button>
      </div>

      <div class="dk-branch-controls" style="padding:8px 0">
        <label style="display:block;font-size:13px;margin-bottom:5px">
          近60日分點買賣超（張）
          <select class="dk-branch-select" aria-label="選擇近60日前五大買超或賣超分點"
            style="display:block;width:100%;max-width:100%;margin-top:5px;padding:9px;background:#192638;color:#fff;border:1px solid #526079;border-radius:8px;font-size:14px" disabled>
            <option>載入分點資料…</option>
          </select>
        </label>
        <div class="dk-branch-status" style="font-size:12px;color:#b2bfd1;line-height:1.5"></div>
        <div class="dk-branch-readout" style="font-size:13px;line-height:1.5;min-height:40px" aria-live="off"></div>
      </div>
      <canvas
        tabindex="0"
        aria-label="日K、成交量及分點買賣超，左右滑動平移，長按十字查價，雙指縮放"
      ></canvas>

      <div class="dk-note"></div>
    `;

    renderQuote(host, ticker, metadata, bars);

    const info = host.querySelector('.dk-info');
    const note = host.querySelector('.dk-note');

    note.textContent =
      `資料截至 ${bars.at(-1).time}` +
      `｜${metadata.source || 'Yahoo Finance'}` +
      `｜成交量：張`;

    const canvas = host.querySelector('canvas');
    const ctx = canvas.getContext('2d');

    function bounds() {
      const minCount = Math.min(10, bars.length);

      count = Math.max(
        minCount,
        Math.min(bars.length, Math.round(count))
      );

      end = Math.max(
        count,
        Math.min(bars.length, Math.round(end))
      );
    }

    function schedule() {
      if (token.dead) return;

      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          draw();
        });
      }
    }

    function niceStep(v) {
      if (!(v > 0)) return 1;

      const exp = Math.pow(
        10,
        Math.floor(Math.log10(v))
      );

      const x = v / exp;

      return (
        x <= 1 ? 1 :
        x <= 2 ? 2 :
        x <= 2.5 ? 2.5 :
        x <= 5 ? 5 : 10
      ) * exp;
    }

    function geometry() {
      const left = 7;
      const right = size.w - 54;
      const top = 10;

      const bottom = Math.round(size.h * 0.56);
      const vtop = bottom + 20;
      const vbottom = Math.round(size.h * 0.76) - 8;
      const btop = vbottom + 24;
      const bbottom = size.h - 23;
      const branchMax = Math.max(1, ...bars.slice(end - count, end)
        .map(b => Math.abs(branchDays.get(b.time)?.net || 0)));

      const start = end - count;
      const visible = bars.slice(start, end);

      let lo = Math.min(...visible.map(b => b.low));
      let hi = Math.max(...visible.map(b => b.high));

      for (const n of enabled) {
        for (let i = start; i < end; i++) {
          const v = ma[n][i];

          if (v != null) {
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
          }
        }
      }

      const pad = Math.max(
        (hi - lo) * 0.06,
        hi * 0.003,
        0.01
      );

      lo = Math.max(0, lo - pad);
      hi += pad;

      const tick = niceStep((hi - lo) / 5);

      lo = Math.max(
        0,
        Math.floor(lo / tick) * tick
      );

      hi = Math.ceil(hi / tick) * tick;

      const maxVol = Math.max(
        1,
        ...visible.map(b => b.volume / 1000),
        ...volumePeriods.flatMap(n =>
          vma[n]
            .slice(start, end)
            .filter(Number.isFinite)
        )
      );

      return {
        left,
        right,
        top,
        bottom,
        vtop,
        vbottom,
        start,
        lo,
        hi,
        step: (right - left) / count,
        maxVol,
        btop, bbottom, branchMax,
        tick
      };
    }

    function draw() {
      if (token.dead || !host.isConnected) return;

      bounds();

      const g = geometry();

      const {
        left,
        right,
        top,
        bottom,
        vtop,
        vbottom,
        start,
        lo,
        hi,
        step
      } = g;

      ctx.clearRect(0, 0, size.w, size.h);

      ctx.fillStyle = '#101826';
      ctx.fillRect(0, 0, size.w, size.h);

      ctx.font = '11px system-ui';
      ctx.textBaseline = 'middle';

      const px = i =>
        left + (i - start + 0.5) * step;

      const py = v =>
        bottom -
        (v - lo) / (hi - lo) *
        (bottom - top);

      const vy = v =>
        vbottom -
        v / g.maxVol *
        (vbottom - vtop);

      ctx.strokeStyle = '#334052';
      ctx.fillStyle = '#b2bfd1';
      ctx.lineWidth = 1;

      for (
        let v = Math.ceil(lo / g.tick) * g.tick;
        v <= hi + g.tick * 0.001;
        v += g.tick
      ) {
        const y = py(v);

        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();

        ctx.fillText(fmt(v, 0), right + 4, y);
      }

      ctx.fillText(
        fmt(g.maxVol, 0),
        right + 3,
        vtop
      );

      ctx.save();

      ctx.beginPath();

      ctx.rect(
        left,
        top,
        right - left,
        vbottom - top
      );

      ctx.clip();

      for (let i = start; i < end; i++) {
        const b = bars[i];
        const x = px(i);

        const color =
          b.close >= b.open
            ? '#ff485c'
            : '#45c787';

        const width = Math.max(
          2,
          Math.min(step * 0.82, 13)
        );

        ctx.strokeStyle = color;
        ctx.fillStyle = color;

        ctx.lineWidth = Math.max(
          1,
          Math.min(1.5, step * 0.18)
        );

        ctx.beginPath();
        ctx.moveTo(x, py(b.high));
        ctx.lineTo(x, py(b.low));
        ctx.stroke();

        ctx.fillRect(
          x - width / 2,
          Math.min(py(b.open), py(b.close)),
          width,
          Math.max(
            1,
            Math.abs(
              py(b.open) - py(b.close)
            )
          )
        );

        ctx.fillRect(
          x - width / 2,
          vy(b.volume / 1000),
          width,
          vbottom - vy(b.volume / 1000)
        );
      }

      periods.forEach((n, j) => {
        if (!enabled.has(n)) return;

        ctx.strokeStyle = colors[j];
        ctx.lineWidth = n <= 20 ? 1.8 : 1.45;
        ctx.beginPath();

        let started = false;

        for (let i = start; i < end; i++) {
          if (ma[n][i] == null) {
            started = false;
            continue;
          }

          if (!started) {
            ctx.moveTo(px(i), py(ma[n][i]));
            started = true;
          } else {
            ctx.lineTo(px(i), py(ma[n][i]));
          }
        }

        ctx.stroke();
      });

      volumePeriods.forEach((n, j) => {
        ctx.strokeStyle = volumeColors[j];
        ctx.lineWidth = 1.4;
        ctx.beginPath();

        let started = false;

        for (let i = start; i < end; i++) {
          if (vma[n][i] == null) {
            started = false;
            continue;
          }

          if (!started) {
            ctx.moveTo(px(i), vy(vma[n][i]));
            started = true;
          } else {
            ctx.lineTo(px(i), vy(vma[n][i]));
          }
        }

        ctx.stroke();
      });

      ctx.restore();

      // Shared x-axis: branch bars use exactly the same dates and zoom as candles.
      const zeroY = (g.btop + g.bbottom) / 2;
      const by = v => zeroY - v / g.branchMax * (g.bbottom - g.btop) / 2;
      ctx.strokeStyle = '#526079';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(left, zeroY); ctx.lineTo(right, zeroY); ctx.stroke();
      ctx.fillStyle = '#b2bfd1'; ctx.textAlign = 'left';
      ctx.fillText('分點買賣超（張）｜紅買超／綠賣超', left, g.btop - 12);
      ctx.fillText(fmt(g.branchMax, 0), right + 3, g.btop + 4);
      ctx.fillText('0', right + 3, zeroY);
      ctx.fillText(fmt(-g.branchMax, 0), right + 3, g.bbottom - 4);
      if (branch) {
        for (let i = start; i < end; i++) {
          const row = branchDays.get(bars[i].time);
          if (!row) {
            if (branchData && bars[i].time >= branchData.start && bars[i].time <= branchData.date) {
              // A gray mark means no source row, NOT a zero-trade bar.
              ctx.fillStyle = '#8592a5';
              ctx.fillRect(px(i) - 1, g.bbottom - 3, 2, 3);
            }
            continue;
          }
          ctx.fillStyle = row.net > 0 ? '#ff4865' : row.net < 0 ? '#36c587' : '#a8b5c8';
          const bw = Math.max(1, Math.min(18, step * 0.7));
          ctx.fillRect(px(i) - bw / 2, Math.min(zeroY, by(row.net)), bw,
            Math.max(1, Math.abs(by(row.net) - zeroY)));
        }
      }

      ctx.fillStyle = '#b2bfd1';
      ctx.textAlign = 'center';

      for (let j = 0; j < 4; j++) {
        const i = Math.min(
          end - 1,
          start + Math.round((count - 1) * j / 3)
        );

        ctx.fillText(
          bars[i].time.slice(5),
          px(i),
          size.h - 10
        );
      }

      ctx.textAlign = 'left';

      if (
        inspecting &&
        selected >= start &&
        selected < end
      ) {
        const b = bars[selected];
        const x = px(selected);

        // Snap the crosshair to the selected candle's close on every redraw.
        const cy = py(b.close);

        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);

        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, g.bbottom);

        ctx.moveTo(left, cy);
        ctx.lineTo(right, cy);

        ctx.stroke();
        ctx.setLineDash([]);

        const label = priceFmt(b.close);

        if (label) {
          ctx.font = '11px system-ui';

          const lw = Math.max(
            54,
            ctx.measureText(label).width + 9
          );

          ctx.fillStyle = '#edf3ff';
          ctx.fillRect(right, cy - 9, lw, 18);

          ctx.fillStyle = '#101826';
          ctx.fillText(label, right + 3, cy);
        }

        ctx.fillStyle = '#edf3ff';

        const tx = Math.max(
          0,
          Math.min(size.w - 90, x - 45)
        );

        ctx.fillRect(tx, size.h - 21, 90, 21);

        ctx.fillStyle = '#101826';
        ctx.fillText(
          b.time,
          tx + 3,
          size.h - 10
        );
      }

      const b = inspecting ? bars[selected] : bars.at(-1);
      const volumeLabel = `成交量 ${fmt(b.volume / 1000, 0)} 張`;
      // Draw over the crosshair so it cannot cut through the volume readout.
      ctx.fillStyle = '#101826';
      ctx.fillRect(left, vtop - 19, ctx.measureText(volumeLabel).width + 4, 18);
      ctx.fillStyle = '#eef3ff';
      ctx.fillText(volumeLabel, left, vtop - 10);
      canvas.setAttribute('aria-label', `日K，${b.time} ${volumeLabel}，分點買賣超，左右滑動平移，長按十字查價，雙指縮放`);

      const day = inspecting ? b.time : (branchData?.date || b.time);
      const flow = branchDays.get(day);
      const readout = host.querySelector('.dk-branch-readout');
      readout.textContent = branch
        ? `${day}｜` + (flow
          ? `買賣超 ${flow.net > 0 ? '+' : ''}${fmt(flow.net, 0)} 張`
          : (day < branchData.start || day > branchData.date ? '不在分點資料區間' : '來源未提供當日明細'))
        : '分點資料未就緒；K線與成交量仍可使用';
      readout.style.color = flow ? (flow.net > 0 ? '#ff667d' : flow.net < 0 ? '#48d59a' : '#d3dfef') : '#b2bfd1';

      info.classList.toggle('visible', inspecting);
      info.textContent = `${b.time}｜開 ${fmt(b.open)} 高 ${fmt(b.high)} 低 ${fmt(b.low)} 收 ${fmt(b.close)}`;

      periods.forEach(n => {
        host.querySelector(
          `[data-value="${n}"]`
        ).textContent = fmt(ma[n][selected]);
      });
    }

    function zoom(factor, anchor = 0.5) {
      bounds();

      const oldCount = count;
      const oldStart = end - count;

      const a = Math.max(0, Math.min(1, anchor));

      const pivot = oldStart + oldCount * a;

      count = Math.max(
        Math.min(10, bars.length),
        Math.min(
          bars.length,
          Math.round(oldCount * factor)
        )
      );

      end = Math.round(
        pivot + count * (1 - a)
      );

      bounds();

      if (inspecting) {
        const start = end - count;

        if (selected < start || selected >= end) {
          inspecting = false;
        }
      }

      schedule();
    }

    function panByPixels(deltaX, originEnd, originCount) {
      const plotWidth = Math.max(1, size.w - 61);
      const pixelsPerBar = plotWidth / originCount;

      /*
       * 手指往右：看更早的行情，end 減少
       * 手指往左：看更新的行情，end 增加
       *
       * 固定使用拖動開始時的比例，避免跳動
       */
      const barsMoved = Math.round(
        deltaX / pixelsPerBar
      );

      end = originEnd - barsMoved;

      bounds();

      schedule();
    }

    const local = e => {
      const r = canvas.getBoundingClientRect();

      return {
        x: e.clientX - r.left,
        y: e.clientY - r.top
      };
    };

    function inspect(p) {
      bounds();

      const g = geometry();

      selected = Math.max(
        g.start,
        Math.min(
          end - 1,
          g.start +
          Math.floor((p.x - g.left) / g.step)
        )
      );

      inspecting = true;

      schedule();
    }

    function clearLongPress() {
      if (longPressTimer != null) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    }

    function clearInspect() {
      inspecting = false;

      schedule();
    }

    function startLongPress(pointerId) {
      clearLongPress();

      longPressTimer = setTimeout(() => {
        longPressTimer = null;

        if (
          token.dead ||
          !gesture ||
          pointers.size !== 1 ||
          gesture.pointerId !== pointerId ||
          gesture.moved
        ) {
          return;
        }

        gesture.type = 'inspect';

        const p = pointers.get(pointerId);

        if (p) inspect(p);

      }, LONG_PRESS_MS);
    }

    function pointerDistance(a, b) {
      return Math.hypot(
        a.x - b.x,
        a.y - b.y
      );
    }

    function beginPinch() {
      clearLongPress();

      if (pointers.size < 2) return;

      const points = [...pointers.values()];

      const distance = pointerDistance(
        points[0],
        points[1]
      );

      const midpointX =
        (points[0].x + points[1].x) / 2;

      const g = geometry();

      const anchor = Math.max(
        0,
        Math.min(
          1,
          (midpointX - g.left) /
          Math.max(1, g.right - g.left)
        )
      );

      pinch = {
        distance: Math.max(1, distance),
        count,
        end,
        anchor,
        pivot: (end - count) + count * anchor
      };

      gesture = null;

      clearInspect();
    }

    function updatePinch() {
      if (!pinch || pointers.size < 2) return;

      const points = [...pointers.values()];

      const distance = pointerDistance(
        points[0],
        points[1]
      );

      if (distance <= 1) return;

      const minCount = Math.min(10, bars.length);

      count = Math.max(
        minCount,
        Math.min(
          bars.length,
          Math.round(
            pinch.count *
            pinch.distance /
            distance
          )
        )
      );

      end = Math.round(
        pinch.pivot +
        count * (1 - pinch.anchor)
      );

      bounds();

      schedule();
    }

    canvas.onpointerdown = e => {
      if (token.dead) return;

      e.preventDefault();

      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const p = local(e);

      pointers.set(e.pointerId, p);

      if (pointers.size >= 2) {
        beginPinch();
        return;
      }

      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }

      gesture = {
        pointerId: e.pointerId,
        startX: p.x,
        startY: p.y,
        originEnd: end,
        originCount: count,
        type: 'pending',
        moved: false
      };

      /*
       * 手機：長按查價
       * 滑動：直接平移
       */
      if (e.pointerType !== 'mouse') {
        startLongPress(e.pointerId);
      }
    };

    canvas.onpointermove = e => {
      if (token.dead) return;

      const p = local(e);

      const hasPointer = pointers.has(e.pointerId);

      if (hasPointer) {
        pointers.set(e.pointerId, p);
      }

      if (pointers.size >= 2) {
        updatePinch();
        return;
      }

      /*
       * 桌面滑鼠未按下時：
       * 保留滑鼠移動查價的便利性
       */
      if (
        !hasPointer &&
        e.pointerType === 'mouse'
      ) {
        inspect(p);
        return;
      }

      if (
        !gesture ||
        gesture.pointerId !== e.pointerId
      ) {
        return;
      }

      const dx = p.x - gesture.startX;
      const dy = p.y - gesture.startY;

      if (gesture.type === 'inspect') {
        inspect(p);
        return;
      }

      if (
        gesture.type === 'pending' &&
        Math.hypot(dx, dy) >= MOVE_THRESHOLD
      ) {
        gesture.moved = true;
        gesture.type = 'pan';

        clearLongPress();

        /*
         * 開始平移時移除舊十字線，
         * 避免十字線停在畫面中央
         */
        inspecting = false;
      }

      if (gesture.type === 'pan') {
        panByPixels(
          dx,
          gesture.originEnd,
          gesture.originCount
        );
      }
    };

    function releasePointer(e) {
      clearLongPress();

      const p = pointers.get(e.pointerId);

      pointers.delete(e.pointerId);

      if (pinch) {
        if (pointers.size < 2) {
          pinch = null;
        }

        if (pointers.size === 1) {
          const [id, remaining] =
            [...pointers.entries()][0];

          gesture = {
            pointerId: id,
            startX: remaining.x,
            startY: remaining.y,
            originEnd: end,
            originCount: count,
            type: 'pending',
            moved: false
          };
        }

        return;
      }

      if (
        gesture &&
        gesture.pointerId === e.pointerId
      ) {
        /*
         * 單擊 K 線：
         * 顯示該根 K 棒的查價資料
         *
         * 長按查價後放開：
         * 保留十字線
         *
         * 平移後放開：
         * 保留目前圖表位置
         */
        if (
          gesture.type === 'pending' &&
          p &&
          e.type !== 'pointercancel'
        ) {
          inspect(p);
        }

        gesture = null;
      }

      schedule();
    }

    canvas.onpointerup = releasePointer;
    canvas.onpointercancel = releasePointer;

    /*
     * 防止 iPhone Safari 長按時
     * 出現系統選取選單
     */
    const preventContextMenu = e => {
      e.preventDefault();
    };

    canvas.addEventListener(
      'contextmenu',
      preventContextMenu
    );

    /*
     * 桌面滑鼠滾輪縮放
     */
    const wheel = e => {
      e.preventDefault();

      const g = geometry();
      const p = local(e);

      const anchor = Math.max(
        0,
        Math.min(
          1,
          (p.x - g.left) /
          Math.max(1, g.right - g.left)
        )
      );

      zoom(
        e.deltaY > 0 ? 1.15 : 1 / 1.15,
        anchor
      );
    };

    canvas.addEventListener(
      'wheel',
      wheel,
      { passive: false }
    );

    /*
     * 鍵盤操作：
     * 左右方向鍵移動查價位置
     * ＋／－縮放
     */
    canvas.onkeydown = e => {
      if (
        ![
          'ArrowLeft',
          'ArrowRight',
          '+',
          '-',
          '='
        ].includes(e.key)
      ) {
        return;
      }

      e.preventDefault();

      if (
        e.key === '+' ||
        e.key === '='
      ) {
        zoom(0.8);
        return;
      }

      if (e.key === '-') {
        zoom(1.25);
        return;
      }

      selected = Math.max(
        0,
        Math.min(
          bars.length - 1,
          selected +
          (e.key === 'ArrowLeft' ? -1 : 1)
        )
      );

      if (selected < end - count) {
        end = selected + count;
      }

      if (selected >= end) {
        end = selected + 1;
      }

      bounds();

      inspecting = true;

      schedule();
    };

    /*
     * 按鈕：
     * 不再有十字線／平移模式切換
     */
    host.querySelectorAll(
      '[data-tool]'
    ).forEach(button => {
      button.onclick = () => {
        const t = button.dataset.tool;

        if (t === 'in') {
          zoom(0.8);
          return;
        }

        if (t === 'out') {
          zoom(1.25);
          return;
        }

        if (t === 'reset') {
          count = Math.min(
            INITIAL_BARS,
            bars.length
          );

          end = bars.length;
          selected = bars.length - 1;

          inspecting = false;

          bounds();
          schedule();

          return;
        }

        if (t === 'clear') {
          clearInspect();
        }
      };
    });

    /*
     * 均線開關
     */
    host.querySelectorAll(
      '[data-ma]'
    ).forEach(button => {
      button.onchange = () => {
        const n = Number(button.dataset.ma);

        if (button.checked) {
          enabled.add(n);
        } else {
          enabled.delete(n);
        }

        schedule();
      };
    });

    /*
     * Canvas 尺寸
     */
    function fitCanvas() {
      if (token.dead) return;
      const sheet = host.closest('.stock-detail-sheet');
      const viewportHeight = window.visualViewport?.height || window.innerHeight || 800;
      let height = CHART_HEIGHT;
      if (sheet && window.innerWidth < 700) {
        const sheetTop = sheet.getBoundingClientRect().top;
        const offset = canvas.getBoundingClientRect().top - sheetTop + sheet.scrollTop;
        const body = host.closest('.stock-detail-body');
        const bottomPad = body ? parseFloat(getComputedStyle(body).paddingBottom) || 0 : 8;
        height = Math.max(240, Math.min(600, Math.floor(Math.min(sheet.clientHeight, viewportHeight - sheetTop) - offset - bottomPad - 8)));
      }
      const width = Math.max(220, canvas.clientWidth);
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        size = {w:width, h:height};
        canvas.style.height = height + 'px';
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr,0,0,dpr,0,0);
      }
      schedule();
    }
    const resize = new ResizeObserver(fitCanvas);
    resize.observe(host);
    window.addEventListener('resize', fitCanvas);
    window.visualViewport?.addEventListener('resize', fitCanvas);
    fitCanvas();

    const branchSelect = host.querySelector('.dk-branch-select');
    const branchStatus = host.querySelector('.dk-branch-status');
    function chooseBranch() {
      branch = branchData.branches.find(b => b.id === branchSelect.value) || null;
      branchDays = new Map((branch?.days || []).map(d => [d.time, d]));
      const dateWarning = branchData.date !== bars.at(-1).time
        ? `｜K線截至 ${bars.at(-1).time}，分點日期不同` : '';
      branchStatus.textContent = dateWarning ? `分點截至 ${branchData.date}｜K線截至 ${bars.at(-1).time}` : '';
      // Source notes remain available on demand without consuming vertical space.
      branchSelect.title = `${branchData.start}～${branchData.date}｜富邦 / MoneyDJ｜缺列不補零`;
      fitCanvas();
      schedule();
    }
    branchSelect.onchange = chooseBranch;
    async function loadBranches() {
      try {
        /*
         * 每次開啟個股都重新取得最新分點資料
         *
         * 不使用舊的 branchCache
         * 避免 GitHub 更新後仍顯示前一次的資料
         *
         * 時間戳記確保瀏覽器與 CDN
         * 不會直接回傳相同 URL 的舊快取
         */
        const url =
          './data/broker_branches/' +
          encodeURIComponent(ticker) +
          '.json?_=' +
          Date.now();

        const response = await fetch(url, {
          cache: 'no-store',
          signal: branchAbort.signal
        });

        if (!response.ok) {
          throw new Error(
            '尚未建立分點資料，請確認 Broker branch charts 已執行成功'
          );
        }

        const data = await response.json();

        if (token.dead || !host.isConnected) {
          return;
        }

        /*
         * 驗證股票代號、期間及資料格式
         */
        if (
          String(data.ticker) !== String(ticker) ||
          data.period !== 60 ||
          !Array.isArray(data.branches) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(data.start) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(data.date)
        ) {
          throw new Error(
            '分點資料格式或股票代號不符'
          );
        }

        /*
         * 驗證每個分點的每日交易明細
         *
         * 缺少資料的日期不補零
         * 避免把沒有來源資料誤判成零交易
         */
        const usable = data.branches.filter(b =>
          b.status === 'ok' &&
          Array.isArray(b.days) &&
          b.days.length > 0 &&
          b.days.every(d =>
            /^\d{4}-\d{2}-\d{2}$/.test(d.time) &&
            d.time >= data.start &&
            d.time <= data.date &&
            ['buy', 'sell', 'net'].every(
              k => Number.isFinite(d[k])
            )
          ) &&
          new Set(
            b.days.map(d => d.time)
          ).size === b.days.length
        );

        if (!usable.length) {
          throw new Error(
            '分點明細尚未取得，請查看 Broker branch charts 執行紀錄'
          );
        }

        /*
         * 使用這次實際取得的最新資料
         */
        branchData = data;

        branchSelect.replaceChildren();

        /*
         * 建立前五大買超、前五大賣超選單
         */
        for (
          const [side, label] of [
            ['buy', '近60日前五大買超'],
            ['sell', '近60日前五大賣超']
          ]
        ) {
          const group = document.createElement('optgroup');

          group.label = label;

          for (
            const b of data.branches.filter(
              b => b.side === side
            )
          ) {
            const option = document.createElement('option');

            option.value = b.id;

            option.disabled = !usable.includes(b);

            option.textContent =
              `${b.rank}. ${b.name}（` +
              `${b.net_lots > 0 ? '+' : ''}` +
              `${fmt(b.net_lots, 0)}張）` +
              (
                option.disabled
                  ? '－明細待補'
                  : ''
              );

            group.append(option);
          }

          branchSelect.append(group);
        }

        branchSelect.disabled = false;

        /*
         * 預設選擇第一個有完整明細的分點
         */
        branchSelect.value = usable[0].id;

        /*
         * 更新圖表及分點日期
         */
        chooseBranch();

      } catch (e) {
        if (
          token.dead ||
          e.name === 'AbortError'
        ) {
          return;
        }

        branchSelect.disabled = true;

        branchSelect.replaceChildren();

        const option = document.createElement('option');

        option.textContent = '分點資料暫不可用';

        branchSelect.append(option);

        branchStatus.textContent = e.message;

        fitCanvas();
      }
    }

    loadBranches();



    /*
     * 關閉個股視窗時，
     * 清除計時器、事件與繪圖排程
     */
    token.cleanup = () => {
      token.dead = true;

      clearLongPress();
      branchAbort.abort();
      branchSelect.onchange = null;

      resize.disconnect();
      window.removeEventListener('resize', fitCanvas);
      window.visualViewport?.removeEventListener('resize', fitCanvas);

      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }

      canvas.removeEventListener(
        'wheel',
        wheel
      );

      canvas.removeEventListener(
        'contextmenu',
        preventContextMenu
      );

      canvas.onpointerdown = null;
      canvas.onpointermove = null;
      canvas.onpointerup = null;
      canvas.onpointercancel = null;
      canvas.onkeydown = null;

      pointers.clear();

      gesture = null;
      pinch = null;
    };
  }

  window.DailyK = {
    mount,
    destroy,
    prefetch: ticker => loadDaily(ticker).catch(() => {}),
    captureSettings: () => active?.captureSettings?.() || null,
    movingAverage,
    validBars
  };
})();



