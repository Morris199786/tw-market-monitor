// Weekly and monthly candles use their own price levels and completed periods.
(function (host) {
  'use strict';
  const escape = v => String(v ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const price = v => v.toLocaleString('zh-TW', {maximumFractionDigits: 4});
  const palette = {6:'#d97706', 10:'#d97706', 12:'#2876bf', 30:'#2876bf', 24:'#955ab4', 50:'#955ab4',150:'#2876bf',200:'#955ab4'};
  const ink = level => /^#[a-f0-9]{3,8}$/i.test(level.color) ? level.color : '#3f74b5';

  // Use pre-range history, without including the current volume in its own reference.
  function movingMean(bars, field, n, prior) {
    const queue = [];
    let sum = 0;
    const mean = () => queue.length === n ? sum / n : null;
    return bars.map(bar => {
      const before = mean();
      if (bar.complete && Number.isFinite(bar[field])) {
        sum += bar[field];
        queue.push(bar[field]);
        if (queue.length > n) sum -= queue.shift();
      }
      return prior ? before : bar.complete ? mean() : null;
    });
  }

  // Keep the tags aligned with their own leader lines even for nearby highs.
  function layout(levels, y, top, bottom) {
    const tags = levels.map(level => ({...level, cy:y(level.price)})).sort((a,b) => a.cy - b.cy);
    let limit = top + 10;
    for (const t of tags) {
      t.ty = Math.max(limit, t.cy);
      limit = t.ty + 25;
    }
    limit = bottom - 10;
    for (let i = tags.length - 1; i >= 0; i--) {
      tags[i].ty = Math.min(limit, tags[i].ty);
      limit = tags[i].ty - 25;
    }
    return tags;
  }

  function draw({svg, frame, period, span, mas=[], levels=true, overlay=false, focus=null, active, check=null}) {
    // Keep history for moving averages and absolute indices, but exclude future bars.
    const all = frame.bars.slice(0, span.end);
    const w = Math.max(220, svg.parentElement.clientWidth), h = w < 530 ? 302 : 364;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    if (!all.length) {
      svg.innerHTML = `<text x="${w/2}" y="${h/2}" text-anchor="middle">暫無此週期資料</text>`;
      return;
    }

    const unit = period === 'week' ? '週' : period === 'day' ? '日' : '月';
    const offset = span.start;
    const rows = all.slice(offset), last = all.length - 1;
    const guides = levels ? frame.levels : [];
    const means = mas.map(n => ({n, values:movingMean(all, 'close', n, false).slice(offset)}));
    const volumeN = frame.volumeWindow;
    const reference = movingMean(all, 'volume', volumeN, true).slice(offset);
    const left = 7, top = 24, right = w - (guides.length ? 96 : 57), bottom = h - 84;
    const volumeTop = h - 70, volumeBottom = h - 24;
    const step = (right-left)/rows.length;
    const x = i => left+(i-offset+.5)*step;
    const prices = rows.flatMap(b => [b.high, b.low]);
    for (const ma of means) prices.push(...ma.values.filter(Number.isFinite));
    for (const l of guides) prices.push(l.price, l.high ?? l.price);
    const low = Math.min(...prices), high = Math.max(...prices);
    const padding = (high-low || Math.abs(high)*.1 || 1)*.09;
    const y = p => top+(high+padding-p)/(high-low+2*padding)*(bottom-top);
    const peak = Math.max(1, ...reference.filter(Number.isFinite), ...rows.map(b => b.volume));
    const vy = v => volumeBottom-(v/peak)*(volumeBottom-volumeTop);
    const partial = !all[last].complete;
    const title = unit+' K'+(partial?'，最後一根尚未收盤':'');
    const summary = guides.map(l => l.label+' '+price(l.price)+(l.high?'–'+price(l.high):'')).join('、');
    let plot = `<title>${title}</title><desc>${escape(summary)}</desc>`;
    let marks = '', targets = '', tags = '';

    let legendX = left;
    for (const {n, values} of means) {
      if (!values.some(Number.isFinite)) continue;
      plot += `<path d="M${legendX},11h11" stroke="${palette[n]}" stroke-width="2"/><text x="${legendX+14}" y="15">${n}${unit}</text>`;
      legendX += 48;
    }
    if (partial) {
      plot += `<rect x="${w-72}" y="1" width="71" height="19" rx="5" fill="#b46b1f" opacity=".14"/><text x="${w-37}" y="15" text-anchor="middle" style="fill:var(--p-warm)">本${unit}未收盤</text>`;
      plot += `<path d="M${x(last)},${top}V${volumeBottom}" stroke="#b46b1f" stroke-width="${Math.max(3,step)}" opacity=".13"/>`;
    }
    for (let i = 0; i <= 4; i++) {
      const p = high === low ? high+padding*(i/2-1) : low+(high-low)*i/4;
      plot += `<path d="M${left},${y(p)}H${right}" stroke="currentColor" opacity=".09"/>`;
      if (!guides.length) plot += `<text x="${right+5}" y="${y(p)+4}" opacity=".75">${price(+p.toFixed(2))}</text>`;
    }
    if (active >= offset && active <= last && active < frame.bars.length-1) {
      plot += `<path d="M${x(active)},${top}V${volumeBottom}" stroke="currentColor" stroke-dasharray="3 3" opacity=".5"/>`;
    }

    for (const l of layout(guides,y,top,bottom)) {
      const id = escape(l.id), color = ink(l);
      const chosen = l.id === focus;
      const d = `M${left},${l.cy}H${right}`+(l.high?`M${left},${y(l.high)}H${right}`:'');
      plot += `<g opacity="${focus && !chosen ? .2 : 1}">`;
      if (l.high > l.price) plot += `<rect x="${left}" y="${y(l.high)}" width="${right-left}" height="${Math.max(2,l.cy-y(l.high))}" fill="${color}" opacity=".12"/>`;
      plot += `<path d="${d}" fill="none" stroke="${color}" stroke-width="${chosen?2.25:1.3}" stroke-dasharray="${chosen?'none':'4 3'}"/></g>`;
      targets += `<path data-ps-level="${id}" d="${d}" fill="none" stroke="transparent" stroke-width="9" pointer-events="stroke"/>`;
      tags += `<g data-ps-level="${id}" class="ps-key-tag" opacity="${focus && !chosen ? .68 : 1}">
        <path d="M${right},${l.cy}L${right+8},${l.ty}" stroke="${color}"/>
        <rect x="${right+7}" y="${l.ty-11}" width="${w-right-8}" height="22" rx="5" fill="${color}"/>
        <text x="${right+11}" y="${l.ty+4}" style="fill:#fff">${escape(l.short)}</text>
        <text x="${w-5}" y="${l.ty+4}" text-anchor="end" style="fill:#fff">${price(l.price)}</text></g>`;
    }
    for (let i = offset; i <= last; i++) {
      const b = all[i], cx = x(i), bw = Math.min(22, Math.max(.8,step*.63));
      const color = b.close >= b.open ? '#c44459' : '#22876d';
      plot += `<g opacity="${b.complete?1:.7}">
        <path d="M${cx},${y(b.high)}V${y(b.low)}" stroke="${color}"/>
        <rect x="${cx-bw/2}" y="${y(Math.max(b.open,b.close))}" width="${bw}" height="${Math.max(1,Math.abs(y(b.open)-y(b.close)))}" fill="${color}"/>
        <rect x="${cx-bw/2}" y="${vy(b.volume)}" width="${bw}" height="${volumeBottom-vy(b.volume)}" fill="${color}" opacity=".75"/></g>`;
      plot += `<rect data-bar="${i}" x="${cx-step/2}" y="${top}" width="${step}" height="${volumeBottom-top}" fill="transparent"/>`;
    }
    const points = (series, scale) => series.map((v,k) =>
      Number.isFinite(v) ? x(offset+k)+','+scale(v) : '').filter(Boolean).join(' ');
    if (reference.some(Number.isFinite)) {
      marks += `<polyline points="${points(reference,vy)}" stroke="currentColor" stroke-dasharray="4 3" opacity=".75" stroke-width="1.3"/>`;
      marks += `<text x="${right+5}" y="${volumeTop+28}" opacity=".75">┄ ${volumeN}${unit}均量</text>`;
    }
    marks += `<text x="${right+5}" y="${volumeTop+11}" opacity=".75">成交量</text>`;
    for (const {n,values} of means) {
      marks += `<polyline points="${points(values,y)}" stroke="${palette[n]}" stroke-width="1.5"/>`;
    }

    const base = frame.base;
    if (overlay && !focus && base && base.end >= offset && base.start <= last) {
      const start = Math.max(offset, base.start);
      const end = Math.min(last, base.end);
      const section = all.slice(start,end+1);
      const roof = y(Math.max(...section.map(b => b.high)));
      const floor = y(Math.min(...section.map(b => b.low)));
      marks += `<rect x="${x(start)-step/2}" y="${roof}" width="${(end-start+1)*step}" height="${Math.max(2,floor-roof)}" fill="#3f74b5" fill-opacity=".09" stroke="#3f74b5" stroke-dasharray="4 3"/>`;
      for (const leg of base.segments || []) {
        if (leg.start < offset || leg.end > last) continue;
        marks += `<path d="M${x(leg.start)},${y(all[leg.start].high)}L${x(leg.end)},${y(all[leg.end].low)}" stroke="#3f74b5" stroke-width="2"/>`;
      }
    }
    for (const level of frame.levels) {
      if (focus ? level.id !== focus : !overlay || base) continue;
      for (const i of level.indices || []) {
        if (i < offset || i > last) continue;
        const v = all[i][level.field];
        if (!Number.isFinite(v)) continue;
        const color = ink(level);
        if (focus) marks += `<path d="M${x(i)},${top}V${bottom}" stroke="${color}" opacity=".55" stroke-dasharray="3 3"/>`;
        marks += `<circle cx="${x(i)}" cy="${y(v)}" r="${focus?5:3}" fill="var(--ps-card)" stroke="${color}" stroke-width="2"/>`;
      }
    }
    const ticks = Math.min(rows.length, Math.max(2,Math.floor((right-left)/100)+1));
    for (let k = 0; k < ticks; k++) {
      const i = offset+Math.round((rows.length-1)*k/Math.max(1,ticks-1));
      const anchor = ticks === 1 ? 'middle' : k === 0 ? 'start' : k === ticks-1 ? 'end' : 'middle';
      const date = (period !== 'month' ? all[i].time.slice(2) : all[i].time.slice(0,7)).replaceAll('-','/');
      plot += `<text x="${x(i)}" y="${h-9}" text-anchor="${anchor}" opacity=".8">${escape(date)}</text>`;
    }
    const highlights=host.PatternPeriods.qualityMarks(check,all,offset,x,y,vy,top,volumeBottom,step);
    svg.innerHTML = plot+`<g fill="none" pointer-events="none">${marks}</g>`+targets+tags+highlights;
  }
  host.PatternFrameChart = {draw};
})(window);
