// Post-test diagnostics. These do not feed training or change the locked model.
const {load}=require('./data.cjs');
const {evaluate}=require('./evaluate.cjs');
const {buildFz14R}=require('../../assets/fz14-r.js');
const core=require('../../assets/fz14-core.js');
const start='2019-01-01',end='2026-12-11';
const {rows,original}=load(end);
const candidate=buildFz14R(rows,original);
const metrics=states=>evaluate(rows,states,start,end);
function annual({alerts,drops,rebounds,watches}) {
  const series=[];
  for(let year=2019;year<=2026;year++) {
    const belongs=x=>x.date.startsWith(String(year));
    const [a,d,b,w]=[alerts,drops,rebounds,watches].map(xs=>xs.filter(belongs));
    series.push([year,a.filter(x=>x.worst>-3).length,a.length,d.filter(x=>x.warned).length,
      d.length,b.filter(x=>x.signal).length,b.length,w.filter(x=>x.upFirst).length,
      w.filter(x=>x.downFirst).length,w.length]);
  }
  return series;
}
const before=annual(metrics(original)),after=annual(metrics(candidate));
// Paired year-block resampling to show year dependence, not an IID significance test.
let seed=814;
function draw(){
  seed=(Math.imul(1664525,seed)+1013904223)>>>0;
  return seed>>>29;
}
const pairs=[[1,2],[3,4],[5,6],[7,9],[8,9]];
const changes=pairs.map(()=>[]);
for(let i=0;i<10000;i++){
  const years=Array.from({length:8},draw);
  const sum=(series,j)=>years.reduce((s,k)=>s+series[k][j],0);
  pairs.forEach(([a,b],k)=>{
    if(sum(after,b)&&sum(before,b))
      changes[k].push(100*(sum(after,a)/sum(after,b)-sum(before,a)/sum(before,b)));
  });
}
const ranges=changes.map(xs=>{
  xs.sort((a,b)=>a-b);
  return [.025,.975].map(q=>xs[Math.floor(q*xs.length)]);
});
// Archived balances may be corrected in the next day's report.
// Test the old recovery rule with margin evidence delayed by one session.
const history=require('../../data/history/monitor-funds-2008-2023.json');
const funds=core.applyCombinedMargin([...(history.rows??history),...require('../../data/market_monitor.json').rows]
  .filter(x=>x.date<=end),require('../../data/market_margin_tpex.json').rows);
const lagged=funds.map((f,i)=>({...f,relative5:funds[i-1]?.relative5??null}));
const rec=core.buildTwRecovery(lagged,rows,original).states;
const delayed=metrics(new Map([...original].map(([date,s])=>[date,{...s,rebound:rec.get(date).trigger}]))).metrics;
console.log(JSON.stringify({before,after,ranges,delayed},null,2));
