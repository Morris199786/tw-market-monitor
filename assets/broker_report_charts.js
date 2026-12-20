/* Broker Report visualizations — optional, read-only renderer.
 * AI output contract: report.visualizations = [{type,title,labels,values,unit,series?,headers?,rows?}]
 * This file never fetches reports, invokes APIs, or mutates report data.
 * Integration: BrokerReportCharts.render(container, report.visualizations)
 */
(function (global) {
  'use strict';
  const renderers = {table, bar:chart, line:chart, pie, donut:pie, kpi, stacked_bar:chart,
    waterfall, dual_axis:chart, timeline, flow, scatter, heatmap};
  const NS = 'http://www.w3.org/2000/svg';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = v => (typeof v === 'number' || (typeof v === 'string' && v.trim())) && Number.isFinite(Number(v)) ? Number(v) : null;
  const fmt = v => { const n = number(v); return n === null ? String(v ?? '—') : n.toLocaleString('zh-TW', {maximumFractionDigits: 3}); };
  const palette = ['#2563eb','#d97706','#059669','#7c3aed','#dc2626','#0891b2','#be185d','#64748b'];
  function svgEl(tag, attrs, text) {
    const el = document.createElementNS(NS, tag);
    for (const [k,v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = String(text);
    return el;
  }
  function normalized(item) {
    if (!item || typeof item !== 'object' || typeof item.type !== 'string' || !Object.hasOwn(renderers, item.type)) return null;
    const labels = Array.isArray(item.labels) ? item.labels.slice(0,32).map(String) : [];
    const values = Array.isArray(item.values) ? item.values.slice(0,32).map(number) : [];
    const series = Array.isArray(item.series) ? item.series.slice(0,6).map(s => ({name:String(s.name||''), unit:String(s.unit||item.unit||''), values:Array.isArray(s.values)?s.values.slice(0,32).map(number):[]})) : [];
    return {...item, labels, values, series};
  }
  function table(box, item) {
    const headers = Array.isArray(item.headers) ? item.headers.slice(0,16) : [];
    const rows = Array.isArray(item.rows) ? item.rows.slice(0,80) : [];
    if (!headers.length || !rows.length) return;
    const wrap = document.createElement('div'); wrap.className = 'brv-scroll';
    const t = document.createElement('table'); t.className = 'brv-table';
    const thead = t.createTHead(), tr = thead.insertRow();
    headers.forEach(h => { const th=document.createElement('th'); th.textContent=String(h??''); tr.appendChild(th); });
    const body=t.createTBody();
    rows.forEach(row => { if (!Array.isArray(row)) return; const tr=body.insertRow(); row.slice(0,headers.length).forEach(v=>{ const td=tr.insertCell(); td.textContent=fmt(v); }); });
    wrap.appendChild(t);box.appendChild(wrap);
  }
  function kpi(box,item) {
    const values=Array.isArray(item.items)?item.items.slice(0,8):[];
    if (!values.length) return;
    const grid=document.createElement('div');grid.className='brv-kpis';
    values.forEach(v=>{const c=document.createElement('div');c.className='brv-kpi';const name=document.createElement('small');name.textContent=String(v.label??'');const val=document.createElement('strong');val.textContent=fmt(v.value)+(v.unit?' '+v.unit:'');c.append(name,val);grid.appendChild(c);});
    box.appendChild(grid);
  }
  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  const color = i => `var(--brv-series-${i},${palette[i % palette.length]})`;
  const seriesName = (s, i) => s.name || `系列 ${i + 1}`;
  function key(name, i, value) {
    const entry = element('span', 'brv-key');
    const swatch = element('i', 'brv-swatch');
    swatch.style.background = color(i);
    entry.append(swatch, document.createTextNode(name));
    if (value != null) entry.append(element('b', 'brv-number', fmt(value)));
    return entry;
  }
  function track() {
    const rail = element('div', 'brv-track');
    rail.setAttribute('aria-hidden', 'true');
    return rail;
  }
  function segment(rail, seriesIndex, start, width) {
    const fill = element('div', 'brv-fill');
    fill.style.background = color(seriesIndex);
    fill.style.left = start + '%';
    fill.style.width = width + '%';
    rail.append(fill);
  }
  function bars(box, labels, series, stacked) {
    const grouped = !stacked && series.length > 1;
    const data = series.flatMap(s => s.values).filter(Number.isFinite);
    if (stacked && data.some(v => v < 0)) return;
    const limits = stacked ? labels.map((_, i) => series.reduce((sum, s) => sum + s.values[i], 0)) : data;
    const min = Math.min(0, ...data);
    const max = Math.max(0, ...limits);
    // One zero baseline and one scale for all rows, including losses and all-zero series.
    const scale = v => 100 * v / (max - min || 1);
    const chart = element('div', 'brv-bars');
    chart.style.setProperty('--brv-zero', scale(-min) + '%');
    if (min < 0 && max > 0) chart.classList.add('brv-mixed');
    if (grouped) {
      const keys = element('div', 'brv-keys');
      series.forEach((s, j) => keys.append(key(seriesName(s, j), j)));
      chart.append(keys);
    }
    labels.forEach((label, i) => {
      const row = element('div', 'brv-row');
      row.append(element('span', 'brv-label', label));
      if (stacked) {
        const rail = track(), keys = element('div', 'brv-keys');
        let sum = 0;
        series.forEach((s, j) => {
          segment(rail, j, scale(sum), scale(s.values[i]));
          keys.append(key(seriesName(s, j), j, s.values[i]));
          sum += s.values[i];
        });
        row.append(rail, keys);
      } else {
        if (grouped) row.classList.add('brv-group');
        series.forEach((s, j) => {
          const value = s.values[i], rail = track();
          if (value === null) rail.classList.add('brv-missing');
          else segment(rail, j, scale(Math.min(0, value) - min), scale(Math.abs(value)));
          const number = element('b', 'brv-number', value === null ? '未列示' : fmt(value));
          if (grouped) {
            number.prepend(element('span', 'brv-sr', seriesName(s, j) + ' '));
            row.append(rail, number);
          } else {
            row.append(number, rail);
          }
        });
      }
      chart.append(row);
    });
    box.append(chart);
  }

  // Round to readable grid intervals, including zero. Each axis spans four intervals.
  function axis(values) {
    const data = values.filter(Number.isFinite);
    const low = Math.min(0, ...data), high = Math.max(0, ...data);
    const raw = (high - low || 1) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 15, 20]
      .map(n => n * magnitude)
      .find(n => Math.ceil(high / n) + Math.ceil(-low / n) <= 4);
    const bottom = high === 0 && low < 0 ? -4 * step : Math.floor(low / step) * step;
    return {ticks: [4, 3, 2, 1, 0].map(n => fmt(bottom + n * step)),
      y: v => 100 - (v - bottom) / step * 25};
  }
  function trend(box, item, series) {
    const dual = item.type === 'dual_axis';
    const labels = item.labels, last = labels.length - 1;
    // Keep full labels in the readout and shorten quarter names only at the ends of the axis.
    const tickLabel = label => label.replace(/(\d{4})年第([1-4])季/, '$1 Q$2');
    const scales = dual ? series.map(s => axis(s.values)) : [axis(series.flatMap(s => s.values))];
    const chart = element('div', 'brv-trend');
    const header = element('div', 'brv-period');
    const keys = element('div', 'brv-keys');
    const grid = element('div', 'brv-grid');
    const plot = element('div', 'brv-plot');
    const ends = element('div', 'brv-ends');
    ends.append(element('span', '', tickLabel(labels[0])));
    if (last) ends.append(element('span', '', tickLabel(labels[last])));
    scales.forEach((scale, j) => {
      const ticks = element('div', 'brv-ticks');
      if (dual) ticks.style.color = color(j);
      scale.ticks.forEach(t => ticks.append(element('span', '', t)));
      grid.append(ticks);
    });
    const svg = svgEl('svg', {viewBox:'0 0 100 100', preserveAspectRatio:'none', 'aria-hidden':true});
    plot.append(svg);
    const x = i => last ? i / last * 100 : 50;
    const periods = labels.map((label, i) => ({label, x:x(i), points:[]}));
    series.forEach((s, j) => {
      const scale = scales[dual ? j : 0];
      // Start a new path after a gap. Never draw a missing value as zero.
      const path = s.values.map((v, i) => {
        if (v === null) {
          periods[i].points.push({value:'未列示', y:null});
          return '';
        }
        const y = scale.y(v);
        periods[i].points.push({value:fmt(v), y});
        const start = i === 0 || s.values[i - 1] === null;
        return (start ? 'M' : 'L') + x(i) + ',' + y + (start ? 'l0,0' : '');
      });
      svg.append(svgEl('path', {d:path.join(' '), fill:'none', stroke:color(j), 'stroke-linecap':'round',
        'vector-effect':'non-scaling-stroke', 'stroke-width':2.4, 'stroke-linejoin':'round'}));
      const dot = element('i', 'brv-dot');
      dot.style.background = color(j);
      plot.append(dot);
      const unit = s.unit && (dual || s.unit !== item.unit) ? `（${s.unit}）` : '';
      keys.append(key((item.series.length ? seriesName(s, j) : '') + unit, j, s.values[last] ?? '未列示'));
    });
    grid.append(plot, ends);
    header.append(element('b', 'brv-date'));
    if (last) {
      header.append(element('span', 'brv-hint', '左右滑動查看'));
      const slider = element('input', 'brv-slider');
      slider.type = 'range';
      slider.min = 0;
      slider.max = last;
      slider.defaultValue = last;
      slider.setAttribute('aria-label', (item.title || '圖表') + '，選擇期間');
      slider.dataset.periods = JSON.stringify(periods);
      plot.append(slider);
    }
    chart.append(header, keys, grid);
    selectPeriod(chart, periods[last]);
    box.append(chart);
  }

  function selectPeriod(chart, period) {
    chart.style.setProperty('--brv-x', period.x + '%');
    chart.querySelector('.brv-date').textContent = period.label;
    const dots = chart.querySelectorAll('.brv-dot');
    chart.querySelectorAll('.brv-number').forEach((el, j) => {
      el.textContent = period.points[j].value;
      dots[j].hidden = period.points[j].y === null;
      if (!dots[j].hidden) dots[j].style.top = period.points[j].y + '%';
    });
    chart.querySelector('.brv-slider')?.setAttribute('aria-valuetext',
      period.label + '，' + [...chart.querySelectorAll('.brv-key')].map(el => el.textContent).join('，'));
  }
  // Legacy report modals copy the chart markup, so handle their inputs too.
  document.addEventListener('input', event => {
    const slider = event.target;
    if (slider.matches?.('.brv-trend .brv-slider')) {
      selectPeriod(slider.closest('.brv-trend'), JSON.parse(slider.dataset.periods)[slider.valueAsNumber]);
    }
  });
  function chart(box, item) {
    const series = item.series.length ? item.series : [{values:item.values}];
    if (!item.labels.length || series.some(s => s.values.length !== item.labels.length || !s.values.some(Number.isFinite))) return;
    if (item.type === 'dual_axis' && series.length !== 2) return;
    if (item.type === 'stacked_bar' && (!item.series.length || series.some(s => s.values.includes(null)))) return;
    if (item.type === 'bar' || item.type === 'stacked_bar') {
      bars(box, item.labels, series, item.type === 'stacked_bar');
    } else {
      trend(box, item, series);
    }
  }
  function pie(box,item){
    const a=item.values;if(!item.labels.length || item.labels.length!==a.length || a.some(v=>v===null||v<0))return;
    const sum=a.reduce((p,c)=>p+c,0);if(sum<=0)return;
    let cursor=-Math.PI/2;const svg=svgEl('svg',{viewBox:'30 10 250 250',role:'img','aria-label':item.title||'占比',style:'width:100%;max-width:190px;height:auto;display:block;margin:auto'});
    a.forEach((v,i)=>{if(v===0)return;const start=cursor,end=cursor+v/sum*Math.PI*2;cursor=end;const cx=155,cy=135,r=108;const pt=t=>[cx+r*Math.cos(t),cy+r*Math.sin(t)];const p1=pt(start),p2=pt(end),large=end-start>Math.PI?1:0;const path=v===sum?`M ${cx-r} ${cy} a ${r} ${r} 0 1 0 ${r*2} 0 a ${r} ${r} 0 1 0 ${-r*2} 0`:`M ${cx} ${cy} L ${p1[0]} ${p1[1]} A ${r} ${r} 0 ${large} 1 ${p2[0]} ${p2[1]} Z`;svg.appendChild(svgEl('path',{d:path,fill:palette[i%palette.length]}));});
    if(item.type==='donut')svg.appendChild(svgEl('circle',{cx:155,cy:135,r:56,fill:'var(--card,#fff)'}));box.appendChild(svg);const legend=document.createElement('div');legend.className='brv-legend';item.labels.forEach((lab,i)=>{const e=document.createElement('span');e.innerHTML=`<i style="background:${palette[i%palette.length]}"></i>${esc(lab)}：${item.unit==='%'?fmt(a[i])+'%':(a[i]/sum*100).toFixed(1)+'%'}`;legend.appendChild(e);});box.appendChild(legend);
  }

  // Extended visualizations: all data must be explicitly supplied by the AI.
  const svgBase=(title,w=760,h=330)=>svgEl('svg',{viewBox:`0 0 ${w} ${h}`,role:'img','aria-label':title||'圖表',style:'width:100%;height:auto;display:block'});
  const txt=(svg,x,y,t,extra={})=>svg.appendChild(svgEl('text',{x,y,'font-size':12,fill:'currentColor',...extra},String(t).slice(0,45)));
  const line=(svg,x1,y1,x2,y2,extra={})=>svg.appendChild(svgEl('line',{x1,y1,x2,y2,stroke:'currentColor','stroke-opacity':'.22',...extra}));
  function waterfall(box,item){
    const labs=item.labels,vals=item.values;if(!labs.length||labs.length!==vals.length||vals.some(v=>v===null))return;
    const starts=[],ends=[];let acc=0;vals.forEach((v,i)=>{const total=Array.isArray(item.totals)&&item.totals[i]===true;starts.push(total?0:acc);ends.push(total?v:acc+v);acc=ends[i];});
    const lo=Math.min(0,...starts,...ends),hi=Math.max(1,...starts,...ends),svg=svgBase(item.title),left=65,base=268,plot=220,w=670/labs.length,y=v=>base-(v-lo)/(hi-lo||1)*plot;
    line(svg,left,y(0),745,y(0));labs.forEach((lab,i)=>{const top=Math.min(y(starts[i]),y(ends[i])),h=Math.abs(y(starts[i])-y(ends[i]));svg.appendChild(svgEl('rect',{x:left+i*w+w*.18,y:top,width:w*.64,height:Math.max(h,1),fill:Array.isArray(item.totals)&&item.totals[i]===true?palette[0]:vals[i]>=0?palette[2]:palette[4]}));txt(svg,left+(i+.5)*w,top-6,fmt(vals[i]),{'text-anchor':'middle'});txt(svg,left+(i+.5)*w,292,lab,{'text-anchor':'middle'});});box.appendChild(svg);
  }
  function timeline(box,item){
    const events=Array.isArray(item.events)?item.events:[];if(!events.length)return;const list=document.createElement('ol');list.className='brv-timeline';events.slice(0,40).forEach(e=>{if(!e||!e.date||!e.label)return;const li=document.createElement('li'),date=document.createElement('time'),strong=document.createElement('strong');date.textContent=String(e.date);strong.textContent=String(e.label);li.append(date,strong);if(e.description){const p=document.createElement('p');p.textContent=String(e.description);li.append(p);}list.appendChild(li);});if(list.children.length)box.appendChild(list);
  }
  function flow(box,item){
    const nodes=Array.isArray(item.nodes)?item.nodes:[],links=Array.isArray(item.links)?item.links:[];if(!nodes.length)return;
    const map=new Map(nodes.slice(0,30).filter(n=>n&&n.id&&n.label).map(n=>[String(n.id),n]));if(!map.size)return;
    const wrap=document.createElement('div');wrap.className='brv-flow';for(const n of map.values()){const card=document.createElement('div');card.className='brv-flow-node';const head=document.createElement('strong');head.textContent=String(n.label);card.appendChild(head);if(n.description){const sub=document.createElement('small');sub.textContent=String(n.description);card.appendChild(sub);}wrap.appendChild(card);}
    const valid=links.filter(l=>l&&map.has(String(l.from))&&map.has(String(l.to))).slice(0,50);if(valid.length){const title=document.createElement('p');title.className='brv-note';title.textContent='關係（僅列報告明確描述者）';box.appendChild(title);const ul=document.createElement('ul');ul.className='brv-flow-links';valid.forEach(l=>{const li=document.createElement('li');li.textContent=`${map.get(String(l.from)).label} → ${map.get(String(l.to)).label}${l.label?'：'+l.label:''}`;ul.appendChild(li);});box.append(wrap,ul);}else box.appendChild(wrap);
  }
  function scatter(box,item){
    const points=Array.isArray(item.points)?item.points:[];const a=points.slice(0,120).filter(p=>p&&number(p.x)!==null&&number(p.y)!==null);if(!a.length)return;
    const xs=a.map(p=>Number(p.x)),ys=a.map(p=>Number(p.y)),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys),svg=svgBase(item.title),left=65,right=725,top=28,bottom=270;
    const x=v=>left+(v-xmin)/(xmax-xmin||1)*(right-left),y=v=>bottom-(v-ymin)/(ymax-ymin||1)*(bottom-top);line(svg,left,bottom,right,bottom);line(svg,left,top,left,bottom);
    a.forEach(p=>{const c=svgEl('circle',{cx:x(Number(p.x)),cy:y(Number(p.y)),r:5,fill:palette[0],opacity:.75});const t=svgEl('title',{},`${p.label||''}: (${fmt(p.x)}, ${fmt(p.y)})`);c.appendChild(t);svg.appendChild(c);});txt(svg,395,312,item.x_label||'X',{'text-anchor':'middle'});txt(svg,15,20,item.y_label||'Y');box.appendChild(svg);
  }
  function heatmap(box,item){
    const cols=Array.isArray(item.columns)?item.columns:[],rows=Array.isArray(item.rows)?item.rows:[];if(!cols.length||!rows.length)return;const nums=rows.flatMap(r=>Array.isArray(r.values)?r.values.map(number).filter(v=>v!==null):[]);if(!nums.length)return;const lo=Math.min(...nums),hi=Math.max(...nums),table=document.createElement('table');table.className='brv-table brv-heatmap';const thead=table.createTHead(),tr=thead.insertRow();tr.insertCell().textContent='';cols.slice(0,20).forEach(c=>{const th=document.createElement('th');th.textContent=String(c);tr.appendChild(th);});const tbody=table.createTBody();rows.slice(0,40).forEach(r=>{if(!r||!Array.isArray(r.values))return;const row=tbody.insertRow();row.insertCell().textContent=String(r.label||'');r.values.slice(0,cols.length).forEach(raw=>{const td=row.insertCell(),v=number(raw);td.textContent=v===null?'—':fmt(v);if(v!==null){const t=(v-lo)/(hi-lo||1);td.style.background=`rgba(37,99,235,${(.08+.5*t).toFixed(2)})`;}});});const wrap=document.createElement('div');wrap.className='brv-scroll';wrap.appendChild(table);box.appendChild(wrap);
  }

  function render(container,visualizations){
    if(typeof container==='string')container=document.querySelector(container);
    if(!(container instanceof Element))return 0;
    container.querySelectorAll(':scope > .brv-root').forEach(n=>n.remove());
    if(!Array.isArray(visualizations)||!visualizations.length)return 0;
    const root = element('section', 'brv-root');
    let count = 0;
    visualizations.forEach(raw => {
      try {
        const item = normalized(raw);
        if (!item) return;
        const card = element('section', 'brv-card');
        const title = element('h4', 'brv-heading', item.title || '數據視覺化');
        // Some reports supply the unit as a separate sentence at the start of the note.
        const prefix = !item.unit && typeof item.note === 'string' && item.note.match(/^單位為([^。，；]{1,12})。/);
        const unit = item.unit || (prefix && prefix[1].trim());
        if (unit && item.type !== 'dual_axis') {
          title.append(element('span', 'brv-unit', unit));
          if (prefix) item.note = item.note.slice(prefix[0].length);
        }
        card.append(title);
        renderers[item.type](card, item);
        if (card.childElementCount === 1) {
          card.append(element('p', 'brv-note', '圖表資料不足或格式不符，未繪製。'));
        } else {
          if (item.note) card.append(element('p', 'brv-note', item.note));
          count++;
        }
        root.append(card);
      } catch (error) {
        console.warn('[report chart] rendering failed', raw?.type, error);
        root.append(element('p', 'brv-note', (raw?.title || '圖表') + '：圖表暫時無法顯示'));
      }
    });
    if(root.childElementCount){
      root.querySelectorAll('.brv-card > svg').forEach(svg=>{
        const wrap=document.createElement('div');wrap.className='brv-plot-scroll';
        svg.parentNode.insertBefore(wrap,svg);wrap.appendChild(svg);
        if(Number(svg.getAttribute('viewBox')?.split(/\s+/)[2])>=700)svg.style.minWidth='540px';
      });
      container.appendChild(root);
    }return count;
  }
  const scope = ':is(#reports,#researchMergedPanel,#rmReader,#ruModalBody)';
  const style=document.createElement('style');style.textContent=`
    ${scope} .brv-root{display:grid;gap:14px;margin:18px 0}
    ${scope} .brv-card{min-width:0;padding:16px;border:1px solid var(--line,#d9e0e8);border-radius:14px;background:var(--card,#fff);color:var(--ink,#17202b)}
    ${scope} .brv-card h4{margin:0 0 14px;font-size:15px;font-weight:750}
    ${scope} .brv-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
    ${scope} .brv-table{border-collapse:collapse;font-size:13px}
    ${scope} .brv-table th,${scope} .brv-table td{padding:9px 11px;border-bottom:1px solid var(--line,#e5e7eb);text-align:right;white-space:nowrap}
    ${scope} .brv-table th:first-child,${scope} .brv-table td:first-child{text-align:left}
    ${scope} .brv-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(125px,100%),1fr));gap:10px}
    ${scope} .brv-kpi{padding:13px;border-radius:10px;background:var(--soft,#f2f5f8);display:grid;gap:6px}
    ${scope} .brv-kpi small{font-size:12px;opacity:.7}${scope} .brv-kpi strong{font-size:19px}
    ${scope} .brv-legend{display:flex;gap:12px;flex-wrap:wrap;justify-content:center;margin-top:8px;font-size:12px}
    ${scope} .brv-legend span{display:inline-flex;gap:5px;align-items:center}
    ${scope} .brv-legend i{width:10px;height:10px;border-radius:3px;display:inline-block}
    ${scope} .brv-timeline{margin:0;padding-left:24px;border-left:2px solid var(--line,#d9e0e8);list-style:none}
    ${scope} .brv-timeline li{position:relative;margin:0 0 16px;display:grid;gap:3px}
    ${scope} .brv-timeline li:before{content:'';position:absolute;left:-31px;top:6px;width:11px;height:11px;border-radius:50%;background:#2563eb}
    ${scope} .brv-timeline time{font-size:12px;color:var(--muted,#64748b)}
    ${scope} .brv-timeline p{margin:0;font-size:13px;line-height:1.6}
    ${scope} .brv-flow{display:flex;flex-wrap:wrap;gap:10px}
    ${scope} .brv-flow-node{display:grid;gap:5px;padding:12px;border:1px solid var(--line,#d9e0e8);border-radius:10px;flex:1 1 150px;min-width:0}
    ${scope} .brv-flow-node small{line-height:1.5;color:var(--muted,#64748b)}
    ${scope} .brv-flow-links{font-size:13px;line-height:1.7;padding-left:20px}
    ${scope} .brv-heatmap td{min-width:62px}
    ${scope} .brv-note{line-height:1.6;margin:10px 0 0;color:var(--brv-muted);font-size:12.5px}
    ${scope} .brv-root{grid-template-columns:minmax(0,1fr);min-width:0;max-width:100%}
    :is(#reports,#researchMergedPanel,#ruModalBody) .brv-root{display:flex;flex-wrap:wrap}
    .brv-root>.brv-card{flex:1 1 100%}
    .brv-root>.brv-card:has(.brv-bars,.brv-trend,.brv-legend){flex-basis:455px;display:flex;flex-direction:column}
    .brv-root .brv-bars{flex:1;align-content:space-evenly}
    ${scope} .brv-card{box-sizing:border-box;max-width:100%;overflow-wrap:anywhere}
    ${scope} .brv-scroll,${scope} .brv-plot-scroll{min-width:0;max-width:100%;overflow-x:auto;overscroll-behavior-x:contain}
    ${scope} .brv-table{width:max-content!important;min-width:100%!important;max-width:none!important;table-layout:auto!important}
    ${scope} .brv-table th,${scope} .brv-table td{width:auto!important;min-width:64px;max-width:240px;white-space:normal!important;overflow-wrap:anywhere;vertical-align:top}
    ${scope} .brv-legend span{min-width:0;overflow-wrap:anywhere}
    .brv-root {
      --brv-series-0:#2264c9; --brv-series-1:#b9600c; --brv-series-2:#008276;
      --brv-muted:var(--research-muted,#56667b); --brv-rail:#eaf0f7;
    }
    html[data-theme="dark"] .brv-root {
      --brv-series-0:#73afff; --brv-series-1:#ffb56c; --brv-series-2:#42d4bf;
      --brv-series-3:#bc9cff; --brv-series-4:#ff8181; --brv-series-5:#41cde7;
      --brv-muted:#b5c4d8; --brv-rail:#303e52;
    }
    .brv-root .brv-heading,.brv-period{display:flex;align-items:baseline;justify-content:space-between;gap:4px 10px;flex-wrap:wrap}
    .brv-root .brv-heading{line-height:1.45;text-wrap:pretty}
    .brv-unit,.brv-hint{font-size:12px;font-weight:500;color:var(--brv-muted)}
    .brv-bars,.brv-trend{font-size:14px;font-variant-numeric:tabular-nums;line-height:1.45}
    .brv-bars{display:grid;grid-template-columns:minmax(0,1fr) fit-content(50%);gap:14px 12px}
    .brv-row,.brv-keys{grid-column:1/-1}
    .brv-row{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-columns:subgrid;align-items:center;row-gap:5px}
    .brv-label{font-weight:500;color:var(--research-text,var(--ink))}
    .brv-number{font-size:16px;text-align:right;font-weight:700}
    .brv-track{position:relative;height:9px;border-radius:5px;overflow:hidden;background:var(--brv-rail)}
    .brv-row:not(.brv-group) .brv-track,.brv-group .brv-label{grid-column:1/-1}
    .brv-mixed .brv-track:after{content:"";position:absolute;inset:0 auto 0 var(--brv-zero);width:1px;background:currentColor}
    .brv-fill{position:absolute;top:0;bottom:0}
    .brv-fill:only-child{border-radius:inherit}
    .brv-track.brv-missing{visibility:hidden}
    .brv-group{row-gap:3px}
    .brv-group .brv-label{font-weight:650}
    .brv-group .brv-track{height:7px}
    .brv-group .brv-number,.brv-key .brv-number{font-size:14px}
    .brv-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    .brv-keys{display:flex;gap:4px 16px;flex-wrap:wrap;align-items:center;font-size:13px}
    .brv-key{display:inline-flex;gap:5px;align-items:baseline;min-width:0}
    .brv-swatch{width:9px;height:9px;border-radius:3px;flex-shrink:0}
    .brv-trend .brv-keys{margin:6px 0 18px}
    .brv-grid{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;color:var(--brv-muted);font-size:12px}
    .brv-ticks{grid-row:1;display:flex;flex-direction:column;justify-content:space-between;text-align:right;line-height:0}
    .brv-ticks:nth-child(2){grid-column:3;text-align:left}
    .brv-plot{grid-area:1/2;position:relative;height:clamp(132px,37vw,215px);border-bottom:1px solid var(--brv-rail);
      background:linear-gradient(var(--brv-rail) 1px,transparent 1px) 0 0 / 100% 25%}
    .brv-plot svg{display:block;width:100%;height:100%;overflow:visible}
    .brv-plot:before{content:"";position:absolute;top:0;bottom:0;left:var(--brv-x);border-left:1px dashed var(--brv-muted)}
    .brv-dot{position:absolute;left:var(--brv-x);transform:translate(-50%,-50%);border-radius:50%;width:10px;height:10px;border:2px solid var(--card,#fff)}
    .brv-plot .brv-slider{position:absolute;inset:0;width:100%;height:100%;margin:0;cursor:ew-resize;opacity:0;touch-action:pan-y}
    .brv-plot:focus-within{outline:2px solid var(--brv-series-0);outline-offset:5px}
    .brv-ends{grid-column:2;display:flex;justify-content:space-between;gap:10px}
    .brv-ends span{text-wrap:balance}
    .brv-ends span+span{text-align:right}
    ${scope} .brv-root .brv-card .brv-note{text-wrap:balance;border-top:1px solid var(--brv-rail);padding-top:9px;margin:14px 0 0}
    @media(max-width:650px){${scope} .brv-card{padding:12px}${scope} .brv-card h4{font-size:15px}}
  `;
  (document.head||document.documentElement).appendChild(style);
  global.BrokerReportCharts=Object.freeze({render});
})(window);
