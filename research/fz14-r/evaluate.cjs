// Outcomes only. This file must never be imported by the signal engine.
const ratio = (a,b) => b ? a/b : null;
function turns(rows) {
  // Alternating 5% directional changes. First crossing per leg, no hand-picked crises.
  const falls=[], rallies=[];
  let high=0, low=null;
  for (let i=1; i<rows.length; i++) {
    const p=rows[i].index;
    if (low===null) {
      if (p>=rows[high].index) high=i;
      if (p<=rows[high].index*0.95) {
        falls.push({high,cross:i});
        low=i;
      }
    } else {
      if (p<=rows[low].index) low=i;
      if (p>=rows[low].index*1.05) {
        if (i-low<=20) rallies.push({low,cross:i});
        low=null;
        high=i;
      }
    }
  }
  return {falls,rallies};
}
function evaluate(rows, states, start, end, horizon=10, target=3) {
  const first=rows.findIndex(x=>x.date>=start), last=rows.findLastIndex(x=>x.date<=end);
  if (first<0 || last<=first) throw Error('Empty period');
  const day=i=>rows[i].date;
  const red=rows.map(x=>!!states.get(x.date)?.red);
  const watch=rows.map(x=>!!states.get(x.date)?.rebound);
  const alerts=[], watches=[], entries=[];
  let pendingAlerts=0, pendingWatches=0;
  function forward(i) {
    const returns=rows.slice(i+1,i+horizon+1).map(x=>100*(x.index/rows[i].index-1));
    const firstBarrier=returns.find(x=>Math.abs(x)>=target);
    return {date:day(i), worst:Math.min(...returns), best:Math.max(...returns),
      end:returns.at(-1), upFirst:firstBarrier>0, downFirst:firstBarrier<0};
  }
  for(let i=first; i<=last; i++) {
    const entry=red[i] && !red[i-1];
    const newAlert=entry && !red[i-2] && !red[i-3];
    if(i+horizon>last) {
      if(newAlert) pendingAlerts++;
      if(watch[i]) pendingWatches++;
      continue;
    }
    if(entry) entries.push(forward(i));
    if(newAlert) alerts.push(entries.at(-1));
    if(watch[i]) watches.push(forward(i));
  }
  const {falls,rallies}=turns(rows.slice(0,last+1));
  const drops=falls.filter(x=>x.cross>=Math.max(125,first)+10).map(({high,cross})=>{
    const seen=red.indexOf(true,cross-10);
    return {peak:day(high),date:day(cross),warned:seen>=0 && seen<cross ? day(seen) : null};
  });
  const rebounds=rallies.filter(x=>x.low>=Math.max(125,first) && x.low+20<=last).map(({low,cross})=>{
    const seen=watch.indexOf(true,low);
    const caught=seen>=low && seen<=low+5 && seen<cross;
    return {date:day(low),confirmed:day(cross),signal:caught?day(seen):null,
      delay:caught?seen-low:null, remaining:caught?100*(rows[cross].index/rows[seen].index-1):null};
  });
  const misses=events=>events.filter(x=>x.worst > -target).length;
  const warned=drops.filter(x=>x.warned).length;
  const caught=rebounds.filter(x=>x.signal).length;
  const successful=watches.filter(x=>x.upFirst).length;
  const adverse=watches.filter(x=>x.downFirst).length;
  const metrics={
    alerts:alerts.length, false:misses(alerts), falseShare:ratio(misses(alerts),alerts.length),
    entries:entries.length, entryFalse:misses(entries),pendingAlerts,
    redDays:red.slice(first,last+1).filter(Boolean).length,
    drops:drops.length,warned,coverage:ratio(warned,drops.length),
    rebounds:rebounds.length,caught,capture:ratio(caught,rebounds.length),
    watches:watches.length,successful,adverse,win:ratio(successful,watches.length),
    loss:ratio(adverse,watches.length),pendingWatches
  };
  return {metrics,alerts,entries,watches,drops,rebounds};
}
module.exports={evaluate,turns};
