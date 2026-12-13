// FZ14 base score (no futures layer: futures data starts 2018-06) for dates up to END only; inputs are cut at END first.
const fs=require('fs');const core=require('../../assets/fz14-core.js');
const END=process.argv[3]||'2015-12-31';const H='data/history/';
const funds=JSON.parse(fs.readFileSync(H+'monitor-funds-2008-2023.json')).filter(r=>r.date<=END);
const breadth=JSON.parse(fs.readFileSync(H+'monitor-breadth-2008-2023.json')).all.filter(r=>r.date<=END);
const out=core.buildTwRisk(funds,breadth);const res={};
for(const f of funds){const r=out.get(f.date);res[f.date]={index:f.index,score:r?r.score:null,comp:r?r.components:null,pct20:r?r.pct20:null,dd:r?r.dd:null};}
fs.writeFileSync(process.argv[2],JSON.stringify(res));
const v=Object.values(res).filter(x=>x.score!=null);console.log(Object.keys(res).length,v.length,Object.keys(res)[0],Object.keys(res).at(-1));
