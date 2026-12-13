const TW_FZ14_START='2018-09-12';
function applyCombinedMargin(funds, otc) {
  const sorted = [...new Map(funds.map(r => [r.date, r])).values()]
    .sort((a, b) => a.date.localeCompare(b.date));
  const valid = n => Number.isSafeInteger(n) && n > 0;
  const combined = [];
  for (const original of sorted) {
    const pair = otc[original.date];
    const prior = Array.isArray(pair) ? pair[0] : null;
    const current = Array.isArray(pair) ? pair[1] : null;
    const r = {...original, twseMargin: original.margin, twseMarginPrevious: original.margin_previous, tpexMargin: current, tpexMarginPrevious: prior,
      margin: valid(original.margin) && valid(current) ? original.margin + current : null,
      margin_previous: valid(original.margin_previous) && valid(prior) ? original.margin_previous + prior : null,
      relative: null, relative5: null, relative20: null, margin_light: null, intersection: null};
    combined.push(r);
    for (const [days, field] of [[1, 'relative'], [5, 'relative5'], [20, 'relative20']]) {
      const w = combined.slice(-days - 1);
      if (w.length === days + 1 && w.every(x => valid(x.margin) && Number.isFinite(x.index) && x.index > 0)) {
        r[field] = (r.margin / w[0].margin - r.index / w[0].index) * 100;
      }
    }
    if (r.relative5 != null && r.relative20 != null) {
      r.margin_light = r.relative5 >= 5 || r.relative20 >= 9 ? 'red'
        : r.relative5 >= 3.5 || r.relative20 >= 7.5 ? 'yellow' : 'normal';
      const f = r.foreign_light, m = r.margin_light;
      if (['normal', 'yellow', 'red'].includes(f)) {
        r.intersection = f === 'normal' || m === 'normal' ? 'normal'
          : f === 'red' || m === 'red' ? 'red' : 'yellow';
      }
    }
  }
  return combined;
}

// Auxiliary breadth-and-relative-margin improvement monitor; NOT confirmation of price rebound. V12 never reads this map.
// Every offset refers to an existing trading-day row, never to a future trough.
const TW_RECOVERY_RULE = Object.freeze({redLookback:15,breadthRise5:15,marginLookback:10,
  marginRelative5:-3,observeDays:10,
  dailyDeleverage:-2});
const isStrongDailyDeleverage=f=>Number.isFinite(f?.relative)&&f.relative<=TW_RECOVERY_RULE.dailyDeleverage
  && Number.isFinite(f.margin)&&Number.isFinite(f.margin_previous)&&f.margin<f.margin_previous;
function buildTwRecovery(funds,breadth,risks){
  const rows=[...funds].sort((a,b)=>a.date.localeCompare(b.date));
  const bmap=new Map(breadth.map(x=>[x.date,x]));
  const states=new Map(),events=[];
  let active=null,lastEventIndex=-Infinity;
  for(let i=0;i<rows.length;i++){
    const f=rows[i],b=bmap.get(f.date),r=risks.get(f.date);
    const prev5=i>=5?bmap.get(rows[i-5].date):null;
    const completeBreadth=!!b?.complete&&!!prev5?.complete&&Number.isFinite(b?.pct20)&&Number.isFinite(prev5?.pct20)
      && rows.slice(Math.max(0,i-5),i+1).every(x=>bmap.get(x.date)?.complete);
    const breadth5=completeBreadth?b.pct20-prev5.pct20:null;
    const redHistory=rows.slice(Math.max(0,i-TW_RECOVERY_RULE.redLookback),i)
      .some(x=>risks.get(x.date)?.level===3);
    const recentMargins=rows.slice(Math.max(0,i-TW_RECOVERY_RULE.marginLookback+1),i+1);
    const marginEvidence=[...recentMargins].reverse().find(x=>Number.isFinite(x.relative5)&&x.relative5<=TW_RECOVERY_RULE.marginRelative5);
    const marginHistory=!!marginEvidence;
    const qualified=!!r&&redHistory&&Number.isFinite(breadth5)
      &&breadth5>=TW_RECOVERY_RULE.breadthRise5&&marginHistory;
    if(active&&i-active.index>TW_RECOVERY_RULE.observeDays){
      active.event.endDate=rows[i-1].date;
      active=null;
    }
    // Do not stack confirmations while the first 10-day observation remains in progress.
    if(!active&&qualified&&i-lastEventIndex>TW_RECOVERY_RULE.observeDays){
      const event={date:f.date,endDate:null,score:r.score,breadth5,marginRelative5:marginEvidence?.relative5??null,marginDate:marginEvidence?.date??null};
      events.push(event);active={index:i,event};lastEventIndex=i;
      states.set(f.date,{status:'confirmed',eventDate:event.date,breadth5,redHistory,marginHistory,
        trigger:true,confirmScore:event.score,signalBreadth5:event.breadth5,signalMarginRelative5:event.marginRelative5,signalMarginDate:event.marginDate});
      continue;
    }
    if(active){
      const event=active.event;
      states.set(f.date,{status:'confirmed',eventDate:event.date,
        breadth5,redHistory,marginHistory,trigger:false,
        confirmScore:event.score,signalBreadth5:event.breadth5,signalMarginRelative5:event.marginRelative5,signalMarginDate:event.marginDate});
    }else{
      states.set(f.date,{status:'none',breadth5,redHistory,marginHistory,trigger:false});
    }
  }
  // Expiry has no special warning; the first day after the 10-session window is neutral.
  return {states,events};
}

// UI-only daily signals. The recovery event model and V12 scores are unchanged.
// The ten-session event window suppresses duplicate trial entries, NOT display on later dates.
const TW_RISK_MODEL = Object.freeze({name:'基礎評分',yellow:38,orange:52,red:65,redExit:60,
  extremeForeignZ:-2, extremeBonus:3});
const riskClamp = x => Math.max(0,Math.min(100,x));
function buildTwRisk(funds,breadth){
  const fundMap=new Map(funds.map(x=>[x.date,x]));
  const breadMap=new Map(breadth.map(x=>[x.date,x]));
  const dates=[...fundMap.keys()].sort();
  const valid=n=>Number.isFinite(n);
  const sum=xs=>xs.reduce((a,x)=>a+x,0);
  const data=[],results=new Map();
  let lastState=0;
  for(let i=0;i<dates.length;i++){
    const date=dates[i],f=fundMap.get(date),b=breadMap.get(date);
    const fWindow=n=>dates.slice(Math.max(0,i-n+1),i+1).map(d=>fundMap.get(d));
    const bWindow=n=>dates.slice(Math.max(0,i-n+1),i+1).map(d=>breadMap.get(d));
    const prices=fWindow(120).map(x=>x?.index);
    const priorForeign=fWindow(5);
    const need=[b?.pct20,b?.pct60,f?.foreign,f?.index];
    if(i<125 || need.some(x=>!valid(x)) || !b?.complete || !['normal','yellow','red'].includes(f?.foreign_light)
      || priorForeign.length!==5 || !priorForeign.every(x=>valid(x?.foreign)&&['normal','yellow','red'].includes(x?.foreign_light))
      || prices.length<120 || prices.some(x=>!valid(x)||x<=0)
      || !bWindow(11).every(x=>x?.complete&&valid(x?.pct20))){
      data.push({date,valid:false});
      // Do not silently fabricate a green day; incomplete sessions also break the rolling signal.
      lastState=0;
      continue;
    }
    const high=Math.max(...prices),dd=100*(1-f.index/high);
    const b5=bWindow(6),b10=bWindow(11);
    const drop5=b5[0].pct20-b.pct20,drop10=b10[0].pct20-b.pct20;
    const foreign5=fWindow(5);
    const foreignWarn5=foreign5.filter(x=>x.foreign_light==='yellow'||x.foreign_light==='red').length;
    const foreignRed5=foreign5.filter(x=>x.foreign_light==='red').length;
    const speed=riskClamp(100*Math.max((drop5-5)/25,(drop10-8)/35));
    const foreignRisk=riskClamp(Math.max(100*(foreignWarn5-1)/4,100*(foreignRed5-.2)/3));
    const breadthRisk=riskClamp(100*(60-b.pct20)/45);
    const priceRisk=riskClamp(100*(dd-1)/13);
    const base=.35*speed+.25*foreignRisk+.2*breadthRisk+.2*priceRisk;
    const earlier=data.slice(Math.max(0,i-10),i);
    const accumulated=Math.min(6,earlier.filter(x=>x.valid&&x.base>=42).length)*2;
    const sequence=earlier.some(x=>x.valid&&x.foreignWarn5>=3) && drop5>=12 ? 4:0;
    // Strict prior 60 observations for the 5-day foreign balance: no current data in baseline.
    const foreignSum5=sum(foreign5.map(x=>x.foreign));
    const prior=[];
    for(let j=i-60;j<i;j++){
      if(j<4){prior.length=0;break;}
      const win=dates.slice(j-4,j+1).map(d=>fundMap.get(d)?.foreign);
      if(win.length!==5 || !win.every(valid)){prior.length=0;break;}
      prior.push(sum(win));
    }
    let z5=null;
    if(prior.length===60 && valid(foreignSum5)){
      const mu=sum(prior)/60;
      const sigma=Math.sqrt(sum(prior.map(n=>(n-mu)**2))/60);
      if(sigma>0)z5=(foreignSum5-mu)/sigma;
    }
    const bonus=z5!==null && z5<=TW_RISK_MODEL.extremeForeignZ?TW_RISK_MODEL.extremeBonus:0;
    const score=base+accumulated+sequence+bonus;
    const trigger=score>=TW_RISK_MODEL.red?3:score>=TW_RISK_MODEL.orange?2:score>=TW_RISK_MODEL.yellow?1:0;
    // Entry 65 / exit 60: hysteresis is based on the current composite score, not a fixed holding period.
    const level=lastState===3 && score>=TW_RISK_MODEL.redExit?3:trigger;
    const ma10=sum(fWindow(10).map(x=>x.index))/10;
    const marginChange=valid(f.margin)&&valid(f.margin_previous)?(f.margin-f.margin_previous)/1e8:null;
    const nets=bWindow(5).map(x=>x?.complete?x.net:null);
    const net5=nets.length===5&&nets.every(valid)?sum(nets):null;
    const components={speed:+(.35*speed).toFixed(2),foreign:+(.25*foreignRisk).toFixed(2),breadth:+(.2*breadthRisk).toFixed(2),price:+(.2*priceRisk).toFixed(2),memory:accumulated,sequence,foreignZBonus:bonus};
    const basis=`${TW_RISK_MODEL.name}｜風險 ${score.toFixed(1)} 分（速度 ${components.speed}、外資 ${components.foreign}、廣度 ${components.breadth}、價格 ${components.price}、累積 ${accumulated}、序列 ${sequence}、極端外資 ${bonus}）。外資五日 Z ${z5===null?'待齊':z5.toFixed(2)}；20 日廣度 ${b.pct20.toFixed(1)}%，5 日下降 ${drop5.toFixed(1)}pp；距 120 日高點 ${dd.toFixed(2)}%；收盤 ${f.index.toFixed(2)}、10 日線 ${ma10.toFixed(2)}。${lastState===3&&score>=60&&score<65?'紅燈維持：分數尚未低於 60。':''}`;
    const reason=level===3?`綜合風險 ${score.toFixed(1)} 分，市場處於高度警戒。`:level===2?`風險累積至 ${score.toFixed(1)} 分，進入橘燈觀察。`:level===1?`風險 ${score.toFixed(1)} 分，出現初步警訊。`:`風險 ${score.toFixed(1)} 分，暫未達警戒門檻。`;
    const prevScore1=data.at(-1)?.valid?data.at(-1).score:null;
    const prevScore5=data[i-5]?.valid?data[i-5].score:null;
    const item={date,valid:true,level,trigger,score,base,foreignWarn5,foreignRed5,prevScore1,prevScore5,reason,basis,dd,
      pct20:b.pct20,pct60:b.pct60,drop5,drop10,net:net5,foreign5:foreignSum5,z5,
      marginChange,margin:f.margin,relative5:f.relative5,relative20:f.relative20,
      index:f.index,ma10,foreign:f.foreign_light,marginLight:f.margin_light,components};
    data.push(item);results.set(date,item);lastState=level;
  }
  return results;
}

/* FZ14: preserve V12 scoring; use the same fixed parameters as the research backtest.
   Trading-calendar offsets are never compressed when a futures session is missing. */
function buildTwFz14(funds,breadth,futures,baseline){
  const v12=baseline||buildTwRisk(funds,breadth);
  const rows=[...new Map(funds.map(r=>[r.date,r])).values()].sort((a,b)=>a.date.localeCompare(b.date));
  const bmap=new Map(breadth.map(r=>[r.date,r]));
  const finite=Number.isFinite, pos=r=>r&&Number.isInteger(r.long)&&Number.isInteger(r.short)&&r.long>=0&&r.short>=0&&r.net===r.long-r.short;
  const net=rows.map(r=>pos(futures?.[r.date])?futures[r.date].net:null);
  const delta=(a,i,n)=>i>=n&&a.slice(i-n,i+1).every(finite)?a[i]-a[i-n]:null;
  const d3=rows.map((r,i)=>delta(net,i,3)),d5=rows.map((r,i)=>delta(net,i,5));
  const accel=rows.map((r,i)=>delta(d5,i,5));
  function z(a,i){
    if(i<60||!finite(a[i]))return null;
    const p=a.slice(i-60,i);if(p.length!==60||!p.every(finite))return null;
    const m=p.reduce((s,x)=>s+x,0)/60,sd=Math.sqrt(p.reduce((s,x)=>s+(x-m)**2,0)/60);
    return sd>0?(a[i]-m)/sd:null;
  }
  const out=new Map();let prev=0,lastHit=-Infinity;
  for(let i=0;i<rows.length;i++){
    const f=rows[i],r=v12.get(f.date);
    if(!r){prev=0;lastHit=-Infinity;continue;}
    const z3=z(d3,i),z5=z(d5,i),za=z(accel,i);
    const b5=-r.drop5,p5=i>=5?f.index-rows[i-5].index:null;
    const cash=i>=2?rows.slice(i-2,i+1).map(x=>x.foreign):[];
    const cash3=cash.length===3&&cash.every(finite)?cash.reduce((s,x)=>s+x,0):null;
    const ready=f.date>=TW_FZ14_START&&[z3,z5,za,b5,p5,cash3].every(finite);
    if(!ready){
      lastHit=-Infinity;prev=r.level;
      const note=f.date<TW_FZ14_START?'歷史期貨資料不足':'期貨資料不足';
      out.set(f.date,{...r,model:note,futuresReady:false,baseScore:r.score,baseLevel:r.level,basis:r.basis+'｜'+note});
      continue;
    }
    const fz=z3<=-1.5&&b5<=-8,acc=za<=-2,div=z5<=-1.5&&p5>0,cashDiv=z3<=-1&&cash3>0;
    if(fz)lastHit=i;
    const remain=Math.max(0,5-(i-lastHit)),hold=remain>0;
    const add=fz||acc||div||cashDiv||hold?10:0;
    const recovery=prev===3&&z3>=1.5&&b5>=0,sub=recovery?5:0;
    const score=r.score+add-sub,trigger=score>=65?3:score>=52?2:score>=38?1:0;
    const level=prev===3&&score>=60?3:trigger;
    const reason=level===3?'高度警戒':level===2?'橘燈觀察':level===1?'初步警訊':'暫未達警戒門檻';
    const label='FZ14｜風險 '+score.toFixed(1)+' 分，'+reason+'。';
    const basis='基礎評分 '+r.score.toFixed(2)+' 分；期貨預警／延續 +'+add+'；回補 −'+sub+'。'+r.basis+(prev===3&&score>=60&&score<65?' FZ14 紅燈維持：分數尚未低於60。':'');
    out.set(f.date,{...r,model:'FZ14',futuresReady:true,baseScore:r.score,baseLevel:r.level,score,trigger,level,reason:label,basis,
      prevScore1:out.get(rows[i-1]?.date)?.score??null,prevScore5:out.get(rows[i-5]?.date)?.score??null,
      components:{...r.components,futuresWarning:add,futuresRecovery:-sub},
      futures:{net:net[i],d3:d3[i],d5:d5[i],z3,z5,accelerationZ:za,breadth5:b5,price5:p5,cash3,fz,acc,div,cashDiv,remain,recovery,add,sub}});
    prev=level;
  }
  return out;
}

/* Display-only red hold (frozen 2026-12-13, research/newmodel/fz14_light_v2_preregistration.md):
   after a red light, the alert is released only when score < 60 AND TAIEX closes above its 60-day average.
   While waiting for that, days the score rule would show below red are shown as orange "紅燈延續".
   Scores are unchanged. Returns a new Map; the input map is not modified. */
function applyTwMa60Hold(risks,funds){
  const rows=[...new Map(funds.map(r=>[r.date,r])).values()].sort((a,b)=>a.date.localeCompare(b.date));
  const out=new Map();let held=false;
  for(let i=0;i<rows.length;i++){
    const f=rows[i],r=risks.get(f.date);
    if(!r){held=false;continue;}
    const w=rows.slice(Math.max(0,i-59),i+1).map(x=>x.index);
    const ma60=w.length===60&&w.every(Number.isFinite)?w.reduce((a,x)=>a+x,0)/60:null;
    if(r.level===3){held=true;out.set(f.date,{...r,ma60,hold60:false});continue;}
    if(held&&r.score<60&&ma60!==null&&f.index>ma60)held=false;
    if(held&&r.level<3){
      const note='紅燈延續：分數 '+r.score.toFixed(1)+' 已降，等加權指數站回季線（'+(ma60===null?'季線待齊':ma60.toFixed(2))+'）才解除。';
      out.set(f.date,{...r,ma60,hold60:true,scoreLevel:r.level,level:2,reason:'FZ14｜'+note,basis:r.basis+'｜'+note});
      continue;
    }
    out.set(f.date,{...r,ma60,hold60:false});
  }
  return out;
}

if(typeof module!=='undefined'&&module.exports)module.exports={applyCombinedMargin,buildTwRisk,buildTwFz14,buildTwRecovery,applyTwMa60Hold};
