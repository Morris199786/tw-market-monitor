// Audit the exact browser security grouping against every published transaction.
const fs=require("fs"),zlib=require("zlib"),assert=require("assert/strict");
const base="data/us_insider/";
const d=JSON.parse(zlib.gunzipSync(fs.readFileSync(base+"latest.json.gz")));
const js=fs.readFileSync("assets/us_insider.js","utf8");
const a=js.indexOf("function securityIdentity("),b=js.indexOf("function stockLabel(",a);
assert(a>=0&&b>a);
const identity=new Function(js.slice(a,b)+";return securityIdentity;")();
const rows=[...d.transactions,...d.sales],catalog=new Map(),totals=new Map(),legacy=new Map(),aliases=[];
for(const r of rows){
 const k=identity(r),old=[r.ticker,r.security_class,r.security].join("|");
 if(!catalog.has(k))catalog.set(k,{ticker:r.ticker,security_class:r.security_class,names:new Map(),buy:0,sell:0,buyShares:0,sellShares:0,rows:0,ciks:new Set(),comparable:new Set()});
 const g=catalog.get(k);g.names.set(r.security,(g.names.get(r.security)||0)+1);g.ciks.add(r.issuer_cik);g.comparable.add(r.price_comparable);g.rows++;
 g[r.side]+=r.amount;g[r.side+"Shares"]+=r.shares;
 const t=totals.get(r.ticker)||{buy:0,sell:0,rows:0};t[r.side]+=r.amount;t.rows++;totals.set(r.ticker,t);
 legacy.set(old,(legacy.get(old)||0)+1);
}
let issues=[];
for(const [k,g] of catalog){
 const v={key:k,ticker:g.ticker,security_class:g.security_class,names:Object.fromEntries(g.names),buy:g.buy,sell:g.sell,buyShares:g.buyShares,sellShares:g.sellShares,buyAverage:g.buyShares?g.buy/g.buyShares:null,sellAverage:g.sellShares?g.sell/g.sellShares:null,rows:g.rows,ciks:[...g.ciks],comparable:[...g.comparable]};
 if(g.names.size>1)aliases.push(v);
 if(g.ciks.size!==1||g.comparable.size!==1)issues.push({key:k,reason:"mixed issuer or price basis"});
}
const byTicker={};
for(const t of Object.keys(d.coverage)){
 const groups=[...catalog.entries()].filter(([k,g])=>g.ticker===t);
 const v=totals.get(t)||{buy:0,sell:0,rows:0};
 const sum=k=>groups.reduce((s,[_,g])=>s+g[k],0);
 if(Math.abs(sum("buy")-v.buy)>Math.max(.01,Math.abs(v.buy)*1e-10)||Math.abs(sum("sell")-v.sell)>Math.max(.01,Math.abs(v.sell)*1e-10)||sum("rows")!==v.rows)issues.push({ticker:t,reason:"conservation failure"});
 byTicker[t]={...v,groups:groups.map(([k,g])=>({key:k,names:Object.fromEntries(g.names),rows:g.rows,buy:g.buy,sell:g.sell,buyAverage:g.buyShares?g.buy/g.buyShares:null,sellAverage:g.sellShares?g.sell/g.sellShares:null}))};
}
const report={updated_at:d.updated_at,rows:rows.length,tickers:Object.keys(byTicker).length,legacy_groups:legacy.size,canonical_groups:catalog.size,merged_aliases:aliases,remaining_multi_security:Object.entries(byTicker).filter(([t,g])=>g.groups.length>1).map(([t,g])=>({ticker:t,groups:g.groups})),issues,byTicker};
fs.writeFileSync(base+"security_identity_audit.json",JSON.stringify(report,null,1));
console.log("SECURITY_AUDIT",JSON.stringify({rows:report.rows,tickers:report.tickers,legacy_groups:report.legacy_groups,canonical_groups:report.canonical_groups,merged_aliases:aliases.length,remaining_multi_security:report.remaining_multi_security.length,issues,examples:Object.fromEntries(["NVDA","ADI","AAOI"].map(t=>[t,byTicker[t]]))}));
assert(!issues.length);
