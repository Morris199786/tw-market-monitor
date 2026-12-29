import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build,dataForImage,marketEnv,render,reportClock,refreshOpeningImage} from './report.mjs';
import worker from './worker.mjs';
const day='2026-06-03',now=Date.parse(day+'T15:00:00+08:00');
const opening={date:'2026-06-01',benchmark:'2026-05-29',capital:12000,members:3,cash:10000,
  positions:[{ticker:'1234',shares:100,cost:2000}],realized:0,dividends:0,closedCost:0,
  rate:0.01,etfRate:0.002,taiexBase:25000,etfBase:20,etfDistributions:0.1};
const market={date:day,quotes:{1234:{name:'範例甲',close:25},'00001A':{close:15}},taiex:26000,etf:21};
const buy={action:'buy',day,data:{ticker:'00001A',shares:100,amount:1000}};

test('daily image uses net cash once, separate ETF costs and a distribution-adjusted benchmark',()=>{
  const {table,session}=dataForImage(opening,[buy],market,[],day);
  assert.equal(table.cash,9000);
  assert.equal(table.equity,12972);
  assert.deepEqual(table.positions.map(p=>p[5]),[475,497]);
  assert.equal(session[5],21.1);
  assert.equal(session[6],5.5);
  assert.equal(table.totals[2][5],32.4);
  assert.equal(session[4],8.1);
  assert.throws(()=>dataForImage({...opening,etfRate:undefined},[buy],market,[],day));
});

const closeRow=(day,taiex=25000)=>({day,session:['date',taiex,0,100,0,20,0]});

test('shareholder index starts at 100, separate from return, per-person dollars and turnover',()=>{
  const seed={...opening,cash:12000,positions:[]};
  for(const [close,index,profit] of [[20,100,0],[26,105,200],[14,95,-200]]){
    const {table,session}=dataForImage({...seed,rate:0},[
      {action:'buy',day,data:{ticker:'1234',shares:100,amount:2000}}
    ],{...market,quotes:{1234:{close,exchange:'TPEx'}}},[],day);
    assert.equal(table.history[0][3],100);
    assert.equal(session[3],index);
    assert.equal(session[4],index-100);
    assert.equal(table.perPerson,profit);
    assert.equal(table.totals[2][5],(index-100)*6);
    assert.equal(table.positions[0][8],'TPEx');
  }
});

test('worksheet dates preserve the year and distribution returns stay separate from price changes',()=>{
  const date='2027-01-04';
  const {table}=dataForImage({...opening,benchmark:'2026-12-30',date:'2026-12-31',
      positions:[],cash:12150,realized:100,closedCost:1000,dividends:50},
    [],{...market,date},[closeRow('2026-12-31')],date);
  assert.deepEqual(table.historyDates,['2026-12-30','2026-12-31','2027-01-04']);
  assert.deepEqual(table.priceRates,[null,10,10]);
  assert.deepEqual(table.totals[0].slice(3),[0,0,null]);
  assert.deepEqual(table.totals[1].slice(3),[50,150,15]);
  assert.equal(table.totals[2][5],15);
});

test('worksheet splits holding and closed payouts without adding them to cash or benchmark twice',()=>{
  const state={...opening,cash:10150,realized:100,closedCost:1000,dividends:50};
  const seed={...state,positions:[{...opening.positions[0],dividends:25}]};
  const {table,session}=dataForImage(seed,[],market,[],day);
  assert.deepEqual(table.totals[0],['目前持股',2000,475,25,500,25]);
  assert.deepEqual(table.totals[1],['已結算',1000,100,25,125,12.5]);
  assert.deepEqual(table.totals[2],['累計',3000,575,50,625,62500/3000]);
  assert.deepEqual(table.priceRates,[23.75,10,57500/3000]);
  assert.deepEqual(table.positions[0].slice(5,8),[500,25,100]);
  assert.deepEqual([table.cash,table.equity],[10150,12625]);
  assert.deepEqual(session,dataForImage(state,[],market,[],day).session);
});

test('the landscape PNG fits LINE for empty and extended holdings tables',()=>{
  for(const n of [0,30]){
    const quotes={},positions=[];
    for(let i=0;i<n;i++){
      const ticker=String(1000+i);
      quotes[ticker]={name:'示範股份有限公司',exchange:i%2?'TWSE':'TPEx',close:1200.25+i};
      positions.push({ticker,shares:103456,cost:103456000});
    }
    const date='2026-06-15';
    const history=['02','03','04','05','08','09','10'].map(dd=>closeRow('2026-06-'+dd));
    const {table}=dataForImage({...opening,positions,capital:opening.cash+n*103456000},[],
      {...market,date,quotes},history,date);
    const png=render(table);
    assert.equal(png.readUInt32BE(16),2560);
    assert.equal(png.readUInt32BE(20),n?2334:1454);
    assert.ok(png.length<1000000);
  }
});

test('market subprocess environment excludes deploy credentials',()=>{
  const env=marketEnv();
  assert.equal(env.PYTHONPATH,'../scripts');
  assert.ok(Object.keys(env).every(key=>/^(PATH|LANG|PYTHONPATH|REQUESTS_CA_BUNDLE|SSL_CERT_FILE|(HTTPS?|NO)_PROXY)$/i.test(key)));
});

test('short history shows available closes once, including a single row on the benchmark date',()=>{
  const {table,session}=dataForImage(opening,[],market,[
    closeRow(day),closeRow(opening.benchmark),closeRow('2026-06-04'),closeRow('2026-06-01')
  ],day);
  assert.deepEqual(table.history.map(row=>row[0]),['05/29','06/01','06/03']);
  assert.deepEqual(table.history.at(-1),session);
  const first=dataForImage({...opening,date:day,benchmark:day},[],market,[],day);
  assert.deepEqual(first.table.history,[first.session]);
});

test('pin the benchmark and roll the last eight distinct trading days across opening and saved reports',()=>{
  const seed={...opening,date:'2026-06-08',history:['01','02','03','04','05','08'].map(dd=>closeRow('2026-06-'+dd))};
  const reports=['12','11','10','09','08'].map(dd=>closeRow('2026-06-'+dd,25100));
  const rowsFor=date=>dataForImage(seed,[],{...market,date},reports,date).table.history;
  const rows=rowsFor('2026-06-15');
  assert.deepEqual(rows.map(row=>row[0]),['05/29','06/04','06/05','06/08','06/09','06/10','06/11','06/12','06/15']);
  assert.equal(rows[3][1],25100);
  reports.unshift(closeRow('2026-06-15'));
  assert.deepEqual(rowsFor('2026-06-16').map(row=>row[0]),['05/29','06/05','06/08','06/09','06/10','06/11','06/12','06/15','06/16']);
});

test('mock group with an approved opening produces a dated PNG, stable on retry, inaccessible after unlink',async t=>{
  const s=new DatabaseSync(':memory:');t.after(()=>s.close());
  s.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(q,p=[])=>s.prepare(q).all(...p);
  const DB={prepare(q){return {bind(...p){return {first:()=>query(q,p)[0]}}}}};
  const options={query,marketData:()=>market,day,now};
  assert.match(await build(options),/waiting/);
  query("INSERT INTO binding VALUES(1,'room','operator','generation')");
  query("INSERT INTO opening VALUES('generation',?,1)",[JSON.stringify(opening)]);
  assert.match(await build({...options,marketData:()=>null}),/not ready/);
  assert.equal(query('SELECT * FROM reports').length,0);
  assert.equal(await build(options),'report ready');
  const first=query('SELECT key,retry_key FROM reports')[0];
  assert.equal(await build({...options,makePNG:()=>assert.fail()}),'report ready');
  assert.deepEqual(query('SELECT key,retry_key FROM reports')[0],first);
  const get=()=>worker.fetch(new Request('https://example.invalid/reports/'+day+'/'+first.key+'.png'),{DB});
  // Give the synthetic URL a fresh lifetime without changing the report date.
  query('UPDATE reports SET expires=?',[Date.now()+60000]);
  const response=await get();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Content-Type'),'image/png');
  assert.ok((await response.arrayBuffer()).byteLength>10000);
  query("DELETE FROM binding");
  assert.equal((await get()).status,404);
});

test('a newer ticket or a first delivery claim prevents stale overwrite',async t=>{
  const s=new DatabaseSync(':memory:');t.after(()=>s.close());
  s.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(q,p=[])=>s.prepare(q).all(...p);
  query("INSERT INTO binding VALUES(1,'room','operator','v')");
  query("INSERT INTO opening VALUES('v',?,1)",[JSON.stringify(opening)]);
  const options={query,marketData:()=>market,day,now,makePNG:()=>Buffer.from('fixture')};
  assert.equal(await build({...options,makePNG:()=>{
    query("INSERT INTO tickets VALUES('a','v','msg',?,?,0,'buy',?,'event')",[day,JSON.stringify(buy.data),now]);
    return Buffer.from('fixture');
  }}),'inputs changed');
  assert.equal(await build(options),'report ready');
  const [r]=query('SELECT stamp,key FROM reports');
  assert.equal(r.stamp,1);
  query('UPDATE reports SET sending=?',[now]);
  assert.match(await build(options),/started/);
  assert.equal(query('SELECT key FROM reports')[0].key,r.key);
});

test('reformat just the live unsent opening from frozen quotes, keeping the ledger, expiry and delivery state',async t=>{
  const s=new DatabaseSync(':memory:');t.after(()=>s.close());
  s.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(q,p=[])=>s.prepare(q).all(...p);
  const seed={...opening,date:day,market};
  const {session}=dataForImage(seed,[],market,[],day);
  query("INSERT INTO binding VALUES(1,'room','operator','gen')");
  query("INSERT INTO opening VALUES('gen',?,1)",[JSON.stringify(seed)]);
  query("INSERT INTO reports VALUES('gen',?,'old','old-image',?,?,0,'retry',NULL,NULL)",[day,now+1000,JSON.stringify(session)]);
  const refresh=(fn=()=>Buffer.from('new-image'))=>refreshOpeningImage(query,now,fn);
  const report=()=>query('SELECT * FROM reports')[0];
  const original=report();
  assert.equal(await refresh(),'updated');
  const updated=report();
  assert.notEqual(updated.key,original.key);
  assert.deepEqual({...updated},{...original,key:updated.key,png:Buffer.from('new-image').toString('base64')});
  assert.equal(await refresh(),'unchanged');
  assert.deepEqual(report(),updated);
  assert.equal(await refreshOpeningImage(query,now+1000,()=>assert.fail()),'inactive');
  assert.equal(await refresh(()=>{
    query('UPDATE reports SET sending=?',[now]);
    return Buffer.from('stale');
  }),'inputs changed');
  assert.equal(await refresh(()=>assert.fail()),'inactive');
  assert.equal(report().key,updated.key);
  query("UPDATE reports SET sending=NULL,summary='[]'");
  await assert.rejects(refresh(),/summary mismatch/);
  assert.deepEqual(JSON.parse(query('SELECT payload FROM opening')[0].payload),seed);
});

test('backup checks prepare after 14:30 Taipei, target 15:00 and stop at 19:00',()=>{
  const check=minute=>reportClock(now+minute*60000);
  assert.equal(check(-31),null);
  for(const m of [-30,-10,-4,0,1,230,239])assert.deepEqual(check(m),{day,deliverAt:now});
  assert.equal(check(240),null);
  assert.equal(reportClock(Date.parse('2026-06-06T15:00:00+08:00')),null);
});
