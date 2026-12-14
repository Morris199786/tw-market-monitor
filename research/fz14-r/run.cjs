// Frozen evaluation. Does not call train.cjs or search over alternatives.
const {load}=require('./data.cjs');
const {evaluate}=require('./evaluate.cjs');
const {buildFz14R,FZ14_R_PARAMS}=require('../../assets/fz14-r.js');
const assert=require('node:assert/strict');
const end='2026-12-11';
const start='2019-01-01';
const {rows,original}=load(end);
const candidate=buildFz14R(rows,original);
const pre=load('2018-12-28');
assert.deepEqual(pre.rows, rows.filter(x=>x.date<start));
assert.deepEqual([...pre.original],[...original].filter(([d])=>d<start));
assert.deepEqual([...buildFz14R(pre.rows,pre.original)],[...candidate].filter(([d])=>d<start));
const stress=new Map([...candidate].map(([d,s])=>[d,{...s,red:s.pressureOn}]));
const report={start,end,params:FZ14_R_PARAMS,days:rows.length-pre.rows.length};
for (const [key,states] of Object.entries({original,candidate,stress})) {
  const main=evaluate(rows,states,start,end);
  const sensitivity={};
  for (const [h,t] of [[5,3],[20,3],[10,2],[10,5]]) {
    sensitivity[h+'d'+t+'pct']=evaluate(rows,states,start,end,h,t).metrics;
  }
  report[key]={...main,sensitivity};
}
console.log(JSON.stringify(report,null,2));
