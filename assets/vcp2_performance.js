import {summarize} from './vcp2_stats.mjs?v=1';

const $ = id => document.getElementById(id);
const periods = [3, 5];
const colors = {3:'three', 5:'five'};
const metrics = ['winRate', 'median', 'mean'];
const esc = value => String(value).replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const pct = (n, sign = true) => Number.isFinite(n) ?
  (sign && n > 0 ? '+' : '') + (100*n).toFixed(2) + '%' : '—';
const short = day => day ? day.slice(5).replace('-', '/') : '—';
const full = day => day ? day.replaceAll('-', '/') : '—';
const tone = n => n > 0 ? 'up' : n < 0 ? 'down' : '';
const price = n => Number.isFinite(n) ? n.toLocaleString('zh-TW',{maximumFractionDigits:4}) : '—';
const state = {unit:'stock', metric:'mean', matched:false, skipLimit:false};
let report, stats, days, chartDays, selected, offset=0;

function summary() {
  const portfolio = state.unit === 'portfolio';
  $('summary').innerHTML = periods.map(h => {
    const s = stats[h][state.unit];
    return `<article class="period ${colors[h]}">
      <h3>持有 ${h} 日 <small>${s.wins} 勝 / ${s.n} ${portfolio?'批':'筆'}</small></h3>
      <div class="kpis">
        <div><span>平均淨報酬</span><b class="${tone(s.mean)}">${pct(s.mean)}</b></div>
        <div><span>勝率</span><b>${pct(s.winRate,false)}</b></div>
        <div><span>中位數</span><b class="${tone(s.median)}">${pct(s.median)}</b></div>
      </div></article>`;
  }).join('');
  $('caption').textContent = (portfolio ? '每個進場日算一批，單檔各占 20%。' : '每次入榜各算一筆，次日開盤買進。') +
    (state.matched ? '僅比較兩種持有期都到期的完整批次。' : '各自統計已到期樣本。') +
    '已扣買賣手續費、賣出稅，不計融資利息。' + (state.skipLimit ? '開盤漲停不買，該份保留現金。' : '');
}

function ranking() {
  const key = state.metric, signed = key !== 'winRate';
  const values = periods.flatMap(h => stats[h].ranks.map(s => s[key])).filter(Number.isFinite);
  const low = Math.min(0,...values);
  const high = signed ? Math.max(0,...values) : 1;
  const span = high-low || 1, zero = -low*100/span;
  const indices = [0,1,2,3,4];
  $('rankChart').innerHTML = indices.map(i => {
    const scores = periods.map(h => stats[h].ranks[i][key]);
    const bars = scores.map((v,j) => {
      const start = zero + Math.min(0,v || 0)*100/span;
      const width = Math.abs(v || 0)*100/span;
      return `<div class="line"><div class="track" style="--zero:${zero}%"><div class="fill ${colors[periods[j]]}"
        style="left:${start}%;width:${width}%"></div></div></div>`;
    }).join('');
    return `<div class="rank-line"><strong>第${i+1}名</strong><div>${bars}</div>
      <div>${scores.map((v,j)=>`<b class="${colors[periods[j]]}">${pct(v,signed)}</b>`).join('')}</div></div>`;
  }).join('');
  $('rankTable').innerHTML = `<table aria-label="各名次淨報酬統計"><thead><tr><th>名次</th>
    <th>持有</th><th>勝/總</th><th>勝率</th><th>中位數</th><th>平均</th></tr></thead>` +
    indices.map(i => '<tbody>' + periods.map(h => {
      const s = stats[h].ranks[i];
      return `<tr class="${colors[h]}">${h===3?`<td rowspan="2">第${i+1}名</td>`:''}
        <td>${h} 日</td><td>${s.wins}/${s.n}</td>` + metrics.map(k =>
        `<td class="${k===key?'focus':''} ${k==='winRate'?'':tone(s[k])}">${pct(s[k],k!=='winRate')}</td>`).join('')+'</tr>';
    }).join('')+'</tbody>').join('')+'</table>';
  const metricName = $('metric').querySelector('[aria-pressed=true]').textContent;
  const leaders = periods.map(h => {
    const scores = stats[h].ranks.map(s=>s[key]);
    if (!scores.every(Number.isFinite)) return '';
    const best = Math.max(...scores);
    const ranks = scores.flatMap((v,i)=>v===best ? [i+1] : []);
    if (ranks.length===5) return '';
    return h+' 日'+metricName+'最高為第 '+ranks.join('、')+' 名（'+pct(best,signed)+'）。';
  }).join('');
  $('rankNote').textContent = leaders + '同一檔股票可能連續入榜，樣本會重疊，請搭配筆數判讀。';
}

const narrow = matchMedia('(max-width:620px)');
function windowSize() { return narrow.matches ? 6 : 12; }
function showChart() {
  const end = chartDays.length - offset;
  const slice = chartDays.slice(Math.max(0,end-windowSize()),end);
  $('older').disabled = end <= windowSize();
  $('newer').disabled = offset === 0;
  $('window').textContent = slice.length ? short(slice[0].entry)+' – '+short(slice.at(-1).entry) : '尚無完整樣本';
  if (!slice.length) {
    $('dayChart').innerHTML = '';
    return;
  }
  const values = slice.flatMap(b=>Object.values(b.returns)).filter(Number.isFinite);
  const min = Math.min(0,...values), max = Math.max(0,...values);
  const step = [1,2,5,10,20,25,50,100,200].map(n=>n/100).find(v=>v >= (max-min)/5) || Math.ceil((max-min)/5);
  const bottom = Math.floor(min/step), top = Math.ceil(max/step) || (bottom === 0 ? 1 : 0);
  const span = (top-bottom)*step;
  const zero = top*step*100/span;
  let guides = '';
  for(let i=bottom; i<=top; i++){
    guides += `<div class="guide ${i===0?'zero':''}" style="top:${100*(top-i)/(top-bottom)}%">
      <span>${Math.round(i*step*100)}%</span></div>`;
  }
  $('dayChart').innerHTML = guides+'<div class="days">'+slice.map(b=>{
    const bars = periods.map(h=>{
      const val = b.returns[h];
      if(!Number.isFinite(val)) return '';
      const height = Math.abs(val)*100/span;
      return `<i class="${colors[h]}" style="top:${val>0?zero-height:zero}%;height:max(1px,${height}%)"></i>`;
    }).join('');
    const label = full(b.entry)+' 進場，3 日 '+resultLabel(b,3)+'，5 日 '+resultLabel(b,5);
    return `<button class="day" data-signal="${b.signal}" aria-pressed="${selected===b.signal}"
      title="${label}" aria-label="${label}">${bars}<span>${short(b.entry)}</span></button>`;
  }).join('')+'</div>';
}

function resultLabel(b,h) {
  if (!b.available) return '缺排名';
  if (!b.picks.length) return '未入選';
  if (!b.exits[h]) return '未到期';
  return Number.isFinite(b.returns[h]) ? pct(b.returns[h]) : '缺報價';
}

function detail() {
  const b = days.find(d=>d.signal===selected);
  $('detail').hidden = !b;
  if (!b) return;
  const tag = b.entry ? full(b.entry)+' 進場' : '等待進場';
  const flag = !b.included ? ' · 未列入同日比較' : '';
  const pickCell = (p,h) => {
    if (state.skipLimit && p.limitUp === true) return '<td>跳過</td>';
    if (!b.exits[h]) return '<td>未到期</td>';
    const r = p.results[h];
    if (!r || (state.skipLimit && p.limitUp === null)) return '<td>缺報價</td>';
    return `<td class="${tone(r.net)}">${pct(r.net)}
      <small>${price(r.price)}${r.limitDown?'<span class="alert">跌停</span>':''}</small></td>`;
  };
  $('detail').innerHTML = `<div class="detail-title"><div><h3>${tag}</h3>
    <p class="note">${full(b.signal)} 收盤排名${flag}</p></div><div class="line">` +
    periods.map(h=>`<b class="${colors[h]}">${h} 日 ${resultLabel(b,h)}</b>`).join('')+'</div></div>' +
    (!b.picks.length ? `<p>${b.available?'當天沒有符合條件的股票。':'缺少可核對的開盤前排名，未列入統計。'}</p>` :
    `<table class="stock-list"><thead><tr><th>名次／股票</th><th>開盤價</th>` +
    periods.map(h=>`<th>${h} 日淨報酬<small>${b.exits[h]?short(b.exits[h])+' 收盤價':'未到期'}</small></th>`).join('')+
    '</tr></thead><tbody>'+b.picks.map(p=>`<tr><td>${p.rank}. ${esc(p.name)}<small>${esc(p.ticker)}</small></td>
      <td>${price(p.open)}${p.limitUp?'<small class="alert">漲停</small>':''}</td>${pickCell(p,3)}${pickCell(p,5)}</tr>`).join('')+
    '</tbody></table>');
}

function ledger() {
  $('dailyTable').innerHTML = '<div class="ledger-row"><span>進場日</span><span>3 日等權</span><span>5 日等權</span></div>' +
    [...days].reverse().map(b => `<button class="ledger-row" data-signal="${b.signal}" aria-pressed="${b.signal===selected}">
      <span>${b.entry?full(b.entry):'等待進場'}<small>訊號 ${short(b.signal)}${b.included?'':' · 未納入'}</small></span>
      ${periods.map(h=>`<b class="${tone(b.returns[h])}">${resultLabel(b,h)}</b>`).join('')}</button>`).join('');
}

function selectDay(signal) {
  selected=signal;
  document.querySelectorAll('[data-signal]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.signal===signal)));
  detail();
}

function render() {
  ({days,stats} = summarize(report.batches,state));
  chartDays = days.filter(b=>b.included && periods.some(h=>Number.isFinite(b.returns[h])));
  const pos = chartDays.findIndex(b=>b.signal===selected);
  if (pos < 0) selected = (chartDays.at(-1) || days.at(-1))?.signal;
  offset = pos < 0 ? 0 : Math.floor((chartDays.length-1-pos)/windowSize())*windowSize();
  summary();
  ranking();
  showChart();
  detail();
  ledger();
}

function pageBy(delta) {
  offset = Math.max(0,offset + delta*windowSize());
  selectDay(chartDays.at(-1-offset).signal);
  showChart();
}

$('older').onclick = ()=>pageBy(1);
$('newer').onclick = ()=>pageBy(-1);
$('dayChart').onclick = e=>{
  const b = e.target.closest('[data-signal]');
  if (b) selectDay(b.dataset.signal);
};
$('dailyTable').onclick = e=>{
  const b = e.target.closest('[data-signal]');
  if (!b) return;
  selectDay(b.dataset.signal);
  const pos = chartDays.findIndex(d=>d.signal===selected);
  if (pos>=0) offset=Math.floor((chartDays.length-1-pos)/windowSize())*windowSize();
  showChart();
  $('detail').scrollIntoView({block:'center'});
};
narrow.addEventListener('change',()=>{if(report) render()});
for (const id of ['unit','metric']) {
  $(id).onclick = e=>{
    const button = e.target.closest('button');
    if (!button) return;
    state[id] = button.dataset.value;
    $(id).querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
    if (id==='unit') summary(); else ranking();
  };
}
$('matched').onchange = e=>{state.matched=e.target.checked;render()};
$('skip').onchange = e=>{state.skipLimit=e.target.checked;render()};

$('export').onclick = ()=>{
  const rows = [['訊號日','進場日','名次','代號','股票','開盤價','開盤漲停','第3日','3日收盤價','3日淨報酬',
    '第5日','5日收盤價','5日淨報酬','單邊手續費率','賣出稅率','同日比較','跳過漲停']];
  for (const b of days.filter(day=>day.included)) for (const p of b.picks) {
    if (state.skipLimit && p.limitUp!==false) continue;
    rows.push([b.signal,b.entry,p.rank,p.ticker,p.name,p.open,p.limitUp===null?'':p.limitUp?'是':'否',
      ...periods.flatMap(h=>[b.exits[h],p.results[h]?.price,p.results[h]?(p.results[h].net*100).toFixed(6)+'%':'']),
      report.fee,report.tax,state.matched?'是':'否',state.skipLimit?'是':'否']);
  }
  const cell = v=>{
    let value = String(v??'');
    if (/^\s*[=+@-]/.test(value) && !/^-?\d+(\.\d+)?%?$/.test(value)) value="'"+value;
    return '"'+value.replaceAll('"','""')+'"';
  };
  const csv = rows.map(r=>r.map(cell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
  a.download='VC-P2-Top5-'+report.as_of_date+'.csv';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
};

const isDay = day => /^\d{4}-\d\d-\d\d$/.test(day);
function valid(data) {
  return data?.model==='VC-P2' && data.schema===1 && isDay(data.as_of_date) &&
    Number.isFinite(data.fee) && Number.isFinite(data.tax) &&
    Array.isArray(data.batches) && data.batches.at(-1)?.signal===data.as_of_date &&
    data.batches.every(b=>isDay(b.signal) && (!b.entry || isDay(b.entry)) &&
      periods.every(h=>b.exits[h]===null || isDay(b.exits[h])) &&
      Array.isArray(b.picks) && b.picks.length<=5 &&
      b.picks.every((p,i)=>p.rank===i+1 && periods.every(h=>p.results[h]===null ||
        (Number.isFinite(p.results[h].net) && Number.isFinite(p.results[h].price)))));
}

let busy=false, lastCheck=0;
async function load() {
  if (busy) return;
  busy = $('refresh').disabled = true;
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),12000);
  try {
    const res = await fetch('./data/vcp2_performance.json',{cache:'no-store',signal:controller.signal});
    if (!res.ok) throw Error(res.status);
    const data = await res.json();
    if (!valid(data) || (report && report.as_of_date>data.as_of_date)) throw Error('invalid close');
    const missing = data.batches.filter(b=>!b.available).length;
    $('notice').hidden = !missing;
    if (missing) $('notice').textContent=missing+' 個交易日缺少可核對的排名，未計入統計。';
    if (!report || JSON.stringify(data)!==JSON.stringify(report)) {
      report=data;
      $('asof').textContent=full(data.batches[0].signal)+' – '+full(data.as_of_date)+' · 盤後自動更新';
      $('formula').textContent='單邊手續費 '+(100*report.fee).toFixed(4)+'%，賣出證交稅 '+(100*report.tax).toFixed(1)+
        '%。淨報酬 ＝ 收盤價 ×（1 − 手續費率 − 稅率）÷［開盤價 ×（1 ＋ 手續費率）］− 1。';
      $('matched').checked=state.matched;
      $('skip').checked=state.skipLimit;
      render();
      $('export').disabled = $('report').hidden = false;
    }
  } catch {
    if (!report) $('asof').textContent = '尚未取得收盤資料';
    $('notice').textContent = report?'更新失敗，保留上次成功載入的資料。':'資料暫時無法讀取，請點右上角的重新整理。';
    $('notice').hidden = false;
  } finally {
    clearTimeout(timer);
    lastCheck=Date.now();
    busy = $('refresh').disabled = false;
  }
}
$('refresh').onclick=load;
const resume=()=>{ if(!document.hidden && Date.now()-lastCheck>60000) load() };
document.addEventListener('visibilitychange',resume);
window.addEventListener('pageshow',resume);
setInterval(resume,300000);
load();
