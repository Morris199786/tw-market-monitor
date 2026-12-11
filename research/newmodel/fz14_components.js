// Recompute FZ14 with per-component breakdown (dev period only is analysed downstream).
const fs=require('fs');const core=require('../../assets/fz14-core.js');
const H='data/history/';
const funds=JSON.parse(fs.readFileSync(H+'monitor-funds-2008-2023.json'));
const breadth=JSON.parse(fs.readFileSync(H+'monitor-breadth-2008-2023.json')).all;
const fut=JSON.parse(fs.readFileSync(H+'foreign-futures-tx.json')).rows;
const out=core.buildTwFz14(funds,breadth,fut);
const res={};
for(const [d,r] of out){ if(d<'2018-01-01'||d>'2022-12-31')continue;
  res[d]={score:r.score,level:r.level,base:r.baseScore,comp:r.components,dd:r.dd,pct20:r.pct20,drop5:r.drop5,drop10:r.drop10,
    fut:r.futures?{fz:r.futures.fz,acc:r.futures.acc,div:r.futures.div,cashDiv:r.futures.cashDiv,hold:r.futures.remain>0,z3:r.futures.z3,b5:r.futures.breadth5}:null,
    fw5:r.foreignWarn5,fr5:r.foreignRed5,z5:r.z5};}
fs.writeFileSync(process.argv[2],JSON.stringify(res));console.log(Object.keys(res).length);
