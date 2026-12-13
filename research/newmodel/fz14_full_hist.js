// Full FZ14 (base + futures layer from 2018-09-12) for 2008..END, merging the site's 2008-2023 archive with live files,
// the same way assets/market_monitor.js does. Inputs are cut at END. Usage: node fz14_full_hist.js out.json 2024-12-31
const fs=require('fs');const core=require('../../assets/fz14-core.js');
const END=process.argv[3]||'2024-12-31';const H='data/history/';
const merge=(a,b)=>[...new Map([...a,...b].map(r=>[r.date,r])).values()].filter(r=>r.date<=END).sort((x,y)=>x.date.localeCompare(y.date));
const funds=merge(JSON.parse(fs.readFileSync(H+'monitor-funds-2008-2023.json')),JSON.parse(fs.readFileSync('data/market_monitor.json')).rows);
const breadth=merge(JSON.parse(fs.readFileSync(H+'monitor-breadth-2008-2023.json')).all,JSON.parse(fs.readFileSync('data/market_breadth.json')).series.all);
const fut=JSON.parse(fs.readFileSync(H+'foreign-futures-tx.json')).rows;const futures={};for(const [d,v] of Object.entries(fut))if(d<=END)futures[d]=v;
const base=core.buildTwRisk(funds,breadth);const full=core.buildTwFz14(funds,breadth,futures,base);
const bmap=new Map(breadth.map(r=>[r.date,r]));const res={};
for(const f of funds){const r=full.get(f.date);res[f.date]={index:f.index,otc:bmap.get(f.date)?.index_tpex??null,base:r?r.baseScore:null,score:r?r.score:null,level:r?r.level:null,fut:r?!!r.futuresReady:false};}
fs.writeFileSync(process.argv[2],JSON.stringify(res));
const v=Object.values(res);console.log(Object.keys(res).length,v.filter(x=>x.score!=null).length,'futuresReady',v.filter(x=>x.fut).length,Object.keys(res)[0],Object.keys(res).at(-1),'otc missing',v.filter(x=>x.otc==null).length);
