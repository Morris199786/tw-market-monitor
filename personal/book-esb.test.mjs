import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {parseEsb,syncEsb} from './book-esb.mjs';

const session='2026-12-18',clock={session,minute:910};
const sample=fields=>({
 Date:'1151218',Time:'163005',SecuritiesCompanyCode:'1234',CompanyName:'測試甲',
 BuyingPrice:'31',SellingPrice:'34',Highest:'33',Lowest:'30',LatestPrice:'32.50',
 Average:'32',PreviousAveragePrice:'29',TransactionVolume:'2,005',...fields
});
const expected={'1234':{close:32.5,market:'esb',name:'測試甲',session}};
function fixture(t){
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 sql.exec(readFileSync(new URL('./intraday-schema.sql',import.meta.url),'utf8'));
 const db={prepare(query){
  const stmt=sql.prepare(query);
  return {bind:(...args)=>({first:()=>stmt.get(...args)??null,run:()=>({meta:stmt.run(...args)})})};
 }};
 const stored=()=>sql.prepare('SELECT quotes FROM investment_esb_closes WHERE session=?').get(session)?.quotes;
 return {db,stored};
}

test('ESB accepts dated ROC and Gregorian final executions and ignores non-trades',()=>{
 assert.deepEqual(parseEsb([sample()],session),expected);
 assert.deepEqual(parseEsb([sample({Date:'20261218',Time:'150000'})],session),expected);
 for(const [key,values] of Object.entries({
  LatestPrice:['--',null,'0','-10','NaN','Infinity',true,[32],'3,2.5',29,34],
  TransactionVolume:['','0',-1,0.5,null,'1,2'],
  CompanyName:[' ',null],SecuritiesCompanyCode:['',null,'１２３４','12345']
 })){
  for(const value of values){
   const invalid=sample({SecuritiesCompanyCode:'7654',[key]:value});
   assert.deepEqual(parseEsb([sample(),invalid],session),expected);
  }
 }
});

test('ESB fails closed on stale, mixed, intraday, duplicate or empty snapshots',()=>{
 for(const bad of [sample({Date:'1151217'}),sample({Date:''}),sample({Time:'145959'}),
  sample({Time:'156000'}),sample({Time:''}),sample(),null]){
  assert.throws(()=>parseEsb([sample(),bad],session));
 }
 for(const rows of [[],{},null,[sample({TransactionVolume:'0'})]])assert.throws(()=>parseEsb(rows,session));
 assert.throws(()=>parseEsb([sample({Date:'20270230'})],'2027-02-30'));
});

test('ESB only runs on trading days from Taipei 15:10 and sends no account inputs',async t=>{
 const {db,stored}=fixture(t),calls=[];
 const fetcher=async(...args)=>{calls.push(args);return Response.json([sample()])};
 for(const invalid of [{session,minute:909},{session,minute:1440},{session},{...clock,session:'2026-12-19'},
  {...clock,session:'2026-12-25'},{...clock,session:'2026-12-32'}]){
  assert.equal(await syncEsb(db,invalid,fetcher),'skip');
 }
 assert.equal(calls.length,0);
 assert.equal(await syncEsb(db,clock,fetcher),'saved');
 assert.deepEqual(JSON.parse(stored()),expected);
 assert.equal(await syncEsb(db,clock,fetcher),'existing');
 assert.equal(calls.length,1);
 const [[url,options]]=calls;
 assert.equal(url,'https://www.tpex.org.tw/openapi/v1/tpex_esb_latest_statistics');
 assert.ok(options.signal instanceof AbortSignal);
 assert.deepEqual(options,{redirect:'manual',signal:options.signal});
});

test('ESB concurrent inserts cannot replace a saved snapshot',async t=>{
 const {db,stored}=fixture(t);
 const result=await syncEsb(db,clock,async()=>{
  await db.prepare('INSERT INTO investment_esb_closes(session,quotes) VALUES(?,?)')
   .bind(session,JSON.stringify(expected)).run();
  return Response.json([sample({LatestPrice:'31'})]);
 });
 assert.equal(result,'existing');
 assert.deepEqual(JSON.parse(stored()),expected);
});

test('ESB network, data and D1 failures are nonfatal and permit retry',async t=>{
 const {db,stored}=fixture(t);
 for(const fetcher of [async()=>{throw Error('timeout')},async()=>new Response('bad JSON'),
  async()=>Response.json([sample()],{status:503}),async()=>Response.json([sample({Date:'1151217'})])]){
  assert.equal(await syncEsb(db,clock,fetcher),'unavailable');
  assert.equal(stored(),undefined);
 }
 const valid=async()=>Response.json([sample()]);
 assert.equal(await syncEsb({prepare(){throw Error('D1')}},clock,valid),'unavailable');
 assert.equal(await syncEsb(db,clock,valid),'saved');
});
