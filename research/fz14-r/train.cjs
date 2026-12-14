const {load}=require('./data.cjs');
const {evaluate}=require('./evaluate.cjs');
const {buildFz14R}=require('../../assets/fz14-r.js');
const end='2018-12-28';
const {rows,original}=load(end);
const cuts=[['2008','2011-12-31'],['2012','2015-12-31'],['2016',end]];
const mean=xs=>xs.reduce((s,x)=>s+x,0)/xs.length;
function check(states) {
  const folds=cuts.map(([a,b])=>evaluate(rows,states,a,b).metrics);
  const all=evaluate(rows,states,'2008',end).metrics;
  return {folds,all};
}
const baseline=check(original);
const options=[];
for(const volFloor of [0.75,1,1.25]) for(const weakBreadth of [20,30,40])
  options.push({volFloor,weakBreadth,decline:0});
for(const decline of [1,2,3]) for(const volFloor of [0,0.75])
  options.push({volFloor,weakBreadth:30,decline});
for(const decline of [0,1,2,3])
  options.push({volFloor:0.75,weakBreadth:30,decline,trend:true});
const rallies=[];
for(const average of [3,5]) for(const breadthGain of [2,5,8])
  rallies.push({average,breadthGain});
function standalone(states) {
  return new Map([...states].map(([d,r])=>[d,{...r,red:r.pressureOn}]));
}
function rank(grid,score,other) {
  return grid.map(params=>{
    const result=check(standalone(buildFz14R(rows,original,{...params,...other})));
    const utility=mean(result.folds.map(score));
    return {params,utility,...result};
  }).sort((a,b)=>b.utility-a.utility);
}
const risk=rank(options,m=>(1-(m.falseShare??1))+m.coverage,rallies[0]);
const rebound=rank(rallies,m=>m.capture+(m.win??0)-(m.loss??1),options[0]);
// Choose the pressure filter independently. Do not sacrifice coverage or
// increase the total number of false warnings on the calibration period.
const preferred=risk.find(({all})=>all.false<=baseline.all.false &&
  all.falseShare<baseline.all.falseShare && all.warned>=baseline.all.warned);
if(!preferred) throw Error('No eligible pressure rule');
const selected={...preferred.params,...rebound[0].params};
const combined=[0,1,2,3].map(decline=>{
  const params={...selected,decline};
  return {params,...check(buildFz14R(rows,original,params))};
});
const training=check(buildFz14R(rows,original,selected));
if(require.main===module) console.log(JSON.stringify({end,cuts,selected,baseline,training,risk,rebound,combined},null,2));
module.exports={selected};
