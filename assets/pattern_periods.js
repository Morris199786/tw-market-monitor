// Cross-period watch order is independent of the published daily qualification.
(function(host){
'use strict';
const groups={aligned:'多週期共振',near:'接近週線突破',test:'突破後回測',early:'日線先突破',
  weekly:'週線突破後觀察',waiting:'整理中',review:'型態待確認',extended:'已漲離突破價',weak:'結構偏弱'};
const unit={day:'日',week:'週',month:'月'};
const averages={day:[50,150,200],week:[10,30,50],month:[6,12,24]};
const ranges={day:[80,160,260],week:[26,52,104],month:[6,12,24]};
const px=v=>Number.isFinite(v)?String(+v.toFixed(3)):'—';

function valid(doc, model){
  if(doc?.schema!==1||doc.as_of!==model.as_of||doc.quality_version!==model.quality_version||!doc.stocks||!Array.isArray(doc.extra))return false;
  return [...model.items,...doc.extra].every(s=>['week','month'].every(period=>{
    const frame=doc.stocks[s.ticker]?.[period],last=frame?.bars?.at(-1);
    return last && last.time===s.as_of && last.close===s.price && Array.isArray(frame.levels);
  }));
}

function classify(s,ctx){
  const {week:w,month:m}=ctx;
  const p=s.price, high=w.pivot, hasDay=!s.weeklyOnly;
  const confirmedDay=hasDay && s.qualified && !!s.breakout_date && p>s.pivot;
  // Never use an unclosed candle to confirm a break of the current reference.
  if(s.quality?.tier==='weak')return 'weak';
  if(Math.round(p*100)*100>Math.round(s.pivot*100)*105)return 'extended';
  if(s.quality?.tier==='review')return 'review';
  if(w.base?.quality && w.base.quality.tier!=='ready')return 'review';
  if(confirmedDay && w.rising && m.rising && w.ceiling && m.ceiling && p>Math.max(w.ceiling,m.ceiling))return 'aligned';
  if(w.base && w.rising && !w.held && p<=high && p>=high*.95 && p>w.base.stop)return 'near';
  if(w.held && p>=w.held && p<=w.held*1.03){
    const last=w.bars.at(-1);
    const earlier=w.base && w.base.end < w.bars.length-2;
    const heldBefore=earlier || w.bars.at(-2)?.close>w.held;
    if(heldBefore && last.low<=w.held*1.01)return 'test';
  }
  if(hasDay && s.breakout_date && p>s.pivot && (w.ceiling>=p || m.ceiling>=p))return 'early';
  if(w.held && p>=w.held)return 'weekly';
  return 'waiting';
}

function rank(items,stocks,watch){
  const keys=Object.keys(groups);
  const ranked=watch.rank(items);
  const priority=s=>{
    const ctx=stocks[s.ticker];
    return [keys.indexOf(classify(s,ctx)), s.quality?.checks?.filter(c=>!c.passed).length||0, Number(!ctx.week.base?.dry),
      Number(ctx.month.rising!==true), Number(!s.qualified && !watch.dry(s)),
      Math.abs(s.price/s.pivot-1)];
  };
  const scores=new Map(ranked.map(s=>[s,priority(s)]));
  return ranked.sort((a,b)=>{
    const x=scores.get(a),y=scores.get(b);
    for(let i=0;i<x.length;i++)if(x[i]!==y[i])return x[i]-y[i];
    return a.ticker.localeCompare(b.ticker);
  });
}

function badge(frame,price){
  if(frame.base?.quality && frame.base.quality.tier!=='ready')return frame.base.quality.label;
  if(!frame.pivot)return '資料不足';
  if(!frame.complete && price>frame.pivot)return '待收盤確認';
  if(frame.crossed)return '收過 '+px(frame.pivot);
  if(frame.held && price>=frame.held)return '守住 '+px(frame.held);
  return '觀察 '+px(frame.pivot);
}
function next(s,{week:w,month:m}){
  const group=classify(s,{week:w,month:m});
  const barrier=[w.ceiling,m.ceiling].filter(x=>x>=s.price).sort((a,b)=>a-b)[0];
  if(group==='extended')return '已高出突破價逾 5%，等下一次整理。';
  if(group==='review'||group==='weak')return (s.quality?.tier==='ready'?w.base?.quality?.reason:s.quality?.reason)||'等待型態確認。';
  if(group==='near')return (w.base.dry?'週量已縮，':'週量尚未縮，')+'等週收高於 '+px(w.pivot)+' 元。';
  if(group==='early')return '日線已突破，留意上方 '+px(barrier)+' 元前高。';
  if(group==='test')return '回測 '+px(w.held)+' 元，觀察週收能否守穩。';
  if(group==='aligned')return '日線帶量突破，最近完整週、月趨勢向上。';
  if(group==='weekly')return '週線已突破 '+px(w.held)+' 元，'+(barrier?'上方前高 '+px(barrier)+' 元。':'留意回測。');
  if(w.base && !w.complete && s.price>w.pivot)return '暫越 '+px(w.pivot)+' 元，等週收確認。';
  if(w.base)return '觀察週線突破價 '+px(w.pivot)+' 元。';
  return null;
}

function hint(f,period){
  if(f.base?.quality && f.base.quality.tier!=='ready')return f.base.quality.reason+'。';
  const u=unit[period], name=period==='week'&&f.base?'突破價':'前高';
  const p=px(f.pivot);
  if(!f.pivot)return '可用資料不足，暫不判斷突破。';
  if(!f.complete)return (f.bars.at(-1).close>f.pivot?'暫越':'觀察')+name+' '+p+' 元，等'+u+'收確認。';
  if(f.crossed)return u+'收已越過'+name+' '+p+' 元，留意回測。';
  if(f.held)return '留意 '+px(f.held)+' 元能否守穩。';
  return '等'+u+'收高於'+name+' '+p+' 元。';
}

// Standalone weekly picks have no daily model signal. Offer price context only.
function dailyContext(rows){
  const bars=rows.map(b=>({...b,start:b.time,complete:true}));
  const levels=[];
  if(bars.length>=21){
    for(const [field,id,short,color,extreme] of [['high','ceiling','前高','#9c580e',Math.max],['low','floor','前低','#126d58',Math.min]]){
      const price=extreme(...bars.slice(-21,-1).map(b=>b[field]));
      const indices=bars.map((b,i)=>i>=bars.length-21&&i<bars.length-1&&b[field]===price?i:-1).filter(i=>i>=0);
      levels.push({field,id,price,short,color,indices,label:'前 20 日'+short.slice(1)+'點',
        reason:indices.map(i=>bars[i].time).join('、')+'。排除當日的前 20 個交易日，僅作日線參考。'});
    }
  }
  return {bars,levels,base:null,complete:true,volumeWindow:50};
}
// Both charts share the same absolute indices used by the frozen setup.
function qualityMarks(check, bars, offset, x, y, vy, top, bottom, step){
  if(!check)return '';
  const color=check.passed?'var(--p-green)':'var(--p-warm)';
  let marks='',prev=-Infinity;
  for(const i of [...check.indices].sort((a,b)=>a-b)){
    if(i<offset||i>=bars.length)continue;
    const cx=x(i), volume=check.field==='volume';
    const cy=volume?vy(bars[i].volume):y(bars[i][check.field]);
    if(!Number.isFinite(cy))continue;
    const width=Math.min(26,Math.max(3,step*.86));
    marks+=`<rect x="${cx-width/2}" y="${top}" width="${width}" height="${bottom-top}" fill="${color}" opacity=".10"/>`;
    if(cx-prev<9)continue;
    prev=cx;
    marks+=`<circle cx="${cx}" cy="${cy}" r="5" fill="var(--ps-card)" stroke="${color}" stroke-width="2.1"/>`;
    if(!check.passed)marks+=`<path d="M${cx-2.2},${cy-2.2}l4.4,4.4m-4.4,0l4.4,-4.4" stroke="${color}" stroke-width="1.35"/>`;
  }
  return `<g class="ps-quality-points" pointer-events="none">${marks}</g>`;
}
const api={groups,unit,averages,ranges,valid,classify,rank,badge,next,hint,dailyContext,qualityMarks};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else host.PatternPeriods=api;
})(globalThis);
