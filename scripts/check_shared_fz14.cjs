const fs=require('fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const read=p=>JSON.parse(fs.readFileSync(p));
const old=fs.readFileSync('/tmp/legacy-fz14.cjs','utf8');
const start=old.indexOf('function applyCombinedMargin'),end=old.indexOf('const f=read(');
const oldApi=new Function("const TW_FZ14_START='2018-09-12';"+old.slice(start,end)+";return {applyCombinedMargin,buildTwRisk,buildTwFz14,buildTwRecovery}")();
const api=require('../assets/fz14-core.js');
const f=read('data/market_monitor.json'),h=read('data/history/monitor-funds-2008-2023.json'),o=read('data/market_margin_tpex.json'),b=read('data/market_breadth.json'),future=read('data/history/foreign-futures-tx.json');
const rows=[...new Map([...(Array.isArray(h)?h:h.rows||[]),...f.rows].map(x=>[x.date,x])).values()];
function run(a){const funds=a.applyCombinedMargin(rows,o.rows),risk=a.buildTwFz14(funds,b.series.all,future.rows,a.buildTwRisk(funds,b.series.all)),rec=a.buildTwRecovery(funds,b.series.all,risk);return {funds,risk:[...risk],recovery:[...rec.states],events:rec.events};}
const before=run(oldApi),after=run(api);assert.deepEqual(after,before);console.log('FZ14_EXACT_PARITY',after.risk.length,after.risk.at(-1)?.[0],after.risk.at(-1)?.[1]?.score);
const ctx=vm.createContext({module:undefined});vm.runInContext(fs.readFileSync('assets/fz14-core.js','utf8'),ctx);assert.equal(vm.runInContext('typeof buildTwFz14',ctx),'function');
