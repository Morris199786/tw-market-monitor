import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeTicker,validTicker,etfTaxDefault} from './ticker.mjs';
import {verifiedOpening} from './opening.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
import {normalizeFill,reboundTicker} from './costs.mjs';

test('ETF symbols are strings and only the final character may be a letter',()=>{
 for(const [raw,ticker] of [[' ００９８０ａ  ','00980A'],['00981a','00981A'],['00947','00947'],['006208','006208'],['00631l','00631L']]){
  assert.equal(normalizeTicker(raw),ticker);
  assert.ok(validTicker(ticker));
  const legacyNumeric=/^\d+$/.test(ticker);
  assert.equal(etfTaxDefault(ticker),!legacyNumeric);
  assert.ok(!reboundTicker(ticker));
  const f={side:'sell',shares:1000,price:25,ticker:raw};
  assert.equal(normalizeFill({},f).tax,legacyNumeric?75:25);
  assert.equal(normalizeFill({},{...f,tax:24}).tax,24);
 }
 assert.equal(normalizeFill({},{ticker:'2330',side:'sell',shares:1000,price:25}).tax,75);
 for(const bad of [null,980,{},['2330'],'00980⁴','00980AA','00980.A','00980 a','A1234','12345A','2330.tw']){
  assert.ok(!validTicker(normalizeTicker(bad)));
 }
});

test('manual ETF opening uses canonical identifier and verified date, never a different ticker',async()=>{
 const requests=[];
 const quote=await verifiedOpening('00980a','2026-12-16','2026-12-17',async url=>{
  requests.push(url.searchParams.get('stockNo')??url.searchParams.get('code'));
  return Response.json(url.hostname.includes('tpex')?{}:{fields:['日期','開盤價'],data:[['115/12/16','12.45']]});
 });
 assert.equal(quote.price,12.45);
 assert.deepEqual(requests,['00980A','00980A']);
});

test('additional ledger ETFs stay outside the stock signal and need independent closing evidence',async()=>{
 const date='2026-12-16',signal={date,stocks:{}},state={positions:[{ticker:'00980A'}]};
 const quotes={};
 const db={prepare:()=>({bind:()=>({first:async()=>({payload:JSON.stringify({quotes})})})})};
 await assert.rejects(withHeldQuotes(db,state,signal),/00980A/);
 quotes['00980A']={session:date,close:13.2,name:'測試 ETF'};
 const held=await withHeldQuotes(db,state,signal);
 assert.equal(held.stocks['00980A'].eligible,false);
 assert.equal(held.stocks['00980A'].close,13.2);
 assert.equal(held.stocks['00980A'].name,'測試 ETF');
 assert.deepEqual(signal.stocks,{});
});
