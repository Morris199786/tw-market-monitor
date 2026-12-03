// Execute actual production risk logic from repository, not an approximation.
const fs=require('fs');const vm=require('vm');
const source=fs.readFileSync('assets/market_monitor.js','utf8');
function cut(a,b){const i=source.indexOf(a),j=source.indexOf(b,i);if(i<0||j<0)throw Error('Missing production function marker '+a);return source.slice(i,j)}
const read=p=>JSON.parse(fs.readFileSync('data/'+p,'utf8'));
const recent=read('market_monitor.json').rows, old=read('history/monitor-funds-2008-2023.json');
const funds=[...new Map([...old,...recent].map(r=>[r.date,r])).values()].sort((a,b)=>a.date.localeCompare(b.date));
const breadth=read('history/monitor-breadth-2008-2023.json').all.concat(read('market_breadth.json').series.all);
const otc=read('market_margin_tpex.json').rows, futures=read('history/foreign-futures-tx.json').rows;
const context={funds,breadth,otc,futures};vm.createContext(context);
vm.runInContext(cut('const TW_FZ14_START','let twBreadthRequest')+cut('function applyCombinedMargin','// Auxiliary breadth')+cut('const TW_RISK_MODEL','function paintTwRisk')+'\nconst f=applyCombinedMargin(funds,otc);const v=buildTwRisk(f,breadth);const r=buildTwFz14(f,breadth,futures,v);output=[...r.values()].map(x=>({date:x.date,level:x.level,score:x.score,futuresReady:x.futuresReady}));',context);
fs.mkdirSync('strength_deep_output',{recursive:true});fs.writeFileSync('strength_deep_output/risk.json',JSON.stringify(context.output));console.log('RISK',context.output.length,JSON.stringify(context.output.slice(-3)));
