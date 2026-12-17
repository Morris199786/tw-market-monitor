import test from 'node:test';
import assert from 'node:assert/strict';
import {flexMessage} from './flex.mjs';
import {message} from './push.mjs';

const session='2026-12-18',url='https://example.test/',account={mode:'cash',label:'現金帳戶'};
const frozen={ticker:'6870',name:'騰雲',shares:1000,price:531,asOf:'2026-12-16',
 reason:'suspended',resume:'2026-12-28',split:4};
const stock={ticker:'2330',name:'台積電',shares:300,price:100,side:'buy',limit_price:102.5};
const base={model_version:'F-H2.5',signal_date:'2026-12-17',score:32,target:100,
 before:{equity:800000},projected:{cash:238000},orders:[stock],holds:[],valuationHolds:[frozen]};

test('suspension notice uses the dated close only as a valuation and preserves other orders',()=>{
 for(const referenceOnly of [false,true]){
  const plan={...base,referenceOnly,referenceNote:referenceOnly?'前日尚未結算':undefined};
  const card=flexMessage(account,plan,session,url);
  assert.match(card.altText,/賣 0 買 1 續抱 0 僅估值 1/);
  for(const text of [JSON.stringify(card.contents),message(account,plan,session,url)]){
   assert.equal(text.includes('前日尚未結算'),referenceOnly);
   assert.match(text,/2330.*102\.5/);
   assert.equal(text.match(/6870/g).length,1);
   assert.match(text,/6870 騰雲 · 暫停交易/);
   assert.match(text,/換股前 1,000 股，依 2026-12-16 收盤價 531 元暫估/);
   assert.match(text,/預計 2026-12-28 復牌。1 股換 4 股/);
   assert.doesNotMatch(text,/依前一日收盤估算|依 2026-12-17 收盤估算|買入 6870|賣出 6870/);
  }
 }
});

test('reopening and unknown quotes are distinct, and a portfolio with only marked holdings is not empty',()=>{
 for(const reason of ['resuming','unquoted']){
  const reopening=reason==='resuming',date=reopening?frozen.resume:session;
  const plan={...base,signal_date:reopening?'2026-12-24':base.signal_date,
   orders:[],valuationHolds:[{...frozen,reason}]};
  for(const text of [JSON.stringify(flexMessage(account,plan,date,url)),message(account,plan,date,url)]){
   assert.doesNotMatch(text,/空手觀望|暫停交易|預計.*復牌/);
   assert.match(text,/暫不提供買賣建議/);
   if(reopening)assert.match(text,/復牌日.*換股前.*1 股換 4 股/s);
   else{
    assert.match(text,/尚無當日收盤價/);
    assert.doesNotMatch(text,/復牌|換股/);
   }
  }
 }
});

test('a reopening preview uses current post-split shares and labels the converted historical price',()=>{
 const plan={...base,signal_date:'2026-12-24',referenceOnly:true,referenceNote:'待核對',
  valuationHolds:[{...frozen,reason:'resuming',splitAdjusted:true,shares:4300,price:132.75}]};
 for(const text of [JSON.stringify(flexMessage(account,plan,frozen.resume,url)),message(account,plan,frozen.resume,url)]){
  assert.match(text,/換股後 4,300 股，依 2026-12-16 收盤價換算每股 132\.75 元暫估/);
  assert.doesNotMatch(text,/換股前|收盤價 132\.75|暫停交易/);
 }
});

test('compact LINE cards keep trades and valuation warnings under 30 KB',()=>{
 for(const n of [20,100]){
  const plan={...base,referenceOnly:true,referenceNote:'尚未結算，請核對帳務。',
   orders:Array.from({length:n},(_,i)=>({...stock,side:i%2?'buy':'sell',ticker:String(1000+i),name:'元大台灣50正2'})),
   valuationHolds:[frozen,...Array.from({length:8},(_,i)=>({...frozen,ticker:String(3000+i),reason:'unquoted'}))]};
  const body=JSON.stringify(flexMessage(account,plan,session,url,{test:true}).contents);
  assert.ok(new TextEncoder().encode(body).length<30000);
  for(const order of plan.orders)assert.ok(body.includes(order.ticker));
  assert.match(body,/6870 騰雲 · 暫停交易/);
  assert.match(body,/另有 4 檔/);
 }
});
