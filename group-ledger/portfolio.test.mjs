import test from 'node:test';
import assert from 'node:assert/strict';
import {portfolio} from './portfolio.mjs';

const start = '2026-06-01', end = '2026-06-03';
const first = {date:start,capital:10000,members:4,cash:8070,closedCost:3000,realized:50,dividends:20,
  positions:[{ticker:'1234',name:'模擬甲',shares:100,cost:2000}],taiexBase:20000,etfBase:20,etfDistributions:0.25};
const market = {date:end, taiex:19000, etf:21, etfDistributions:0.5,
  quotes:{1234:{close:30,date:end},2345:{name:'模擬乙',close:11,session:end}}};
const event = (action,shares,amount,ticker='1234') => ({day:end,action,data:{ticker,shares,amount}});
const tickets = [
  {...event('buy',100,3000),day:'2026-06-02'},
  {day:end,action:'sell',data:JSON.stringify({ticker:'1234',shares:50,side:'sell',amount:1400})},
  event('buy',100,1000,'2345')
];
const fees = {rate:0.01,asOf:end};
const near = (a,b)=>assert.ok(Math.abs(a-b) < 1e-9, a+' != '+b);
test('replay at moving average, net proceeds once, estimate liquidation only on remaining shares',()=>{
  const before = structuredClone([first,tickets,market]);
  const r = portfolio(first,tickets,market,fees);
  assert.deepEqual([first,tickets,market],before);
  const [a,b] = r.positions;
  assert.equal(a.name,'模擬甲');
  assert.equal(b.name,'模擬乙');
  assert.deepEqual([a.shares,a.cost,a.average,a.marketValue,a.estimatedFees,a.netValue,a.pnl],
    [150,3750,25,4500,45,4455,705]);
  near(a.returnPct,18.8);
  assert.deepEqual([b.shares,b.cost,b.average,b.netValue,b.pnl],[100,1000,10,1089,89]);
  near(a.weightPct+b.weightPct,100);
  assert.deepEqual([r.cash,r.closedCost,r.realized,r.dividends],[5470,4250,200,20]);
  assert.deepEqual([r.heldDividends,r.closedDividends,r.heldPnl,r.closedPnl],[0,20,794,220]);
  assert.deepEqual([r.heldCost,r.marketValue,r.estimatedFees,r.netValue,r.unrealized],[4750,5600,56,5544,794]);
  assert.deepEqual([r.assets,r.totalPnl,r.totalCost,r.perMember,r.perMemberCapital],[11014,1014,9000,253.5,2500]);
  near(r.realizedPct,200/4250*100);
  near(r.unrealizedPct,794/4750*100);
  near(r.capitalReturnPct,10.14);
  near(r.costReturnPct,1014/9000*100);
  near(r.index,110.14);
  near(r.exposurePct,5544/11014*100);
  near(r.turnoverPct,90);
  near(r.taiexReturnPct,-5);
  near(r.etfReturnPct,7.5);
});

test('classified payouts follow an open position through additions and partial sales, but not a new position',()=>{
  const source={...first,positions:[{...first.positions[0],dividends:12.125}]};
  const r=portfolio(source,tickets,market,fees);
  const [a,b]=r.positions;
  assert.deepEqual([a.dividends,a.pnl,b.dividends,b.pnl],[12.125,717.125,0,89]);
  near(a.returnPct,717.125/3750*100);
  assert.deepEqual([r.heldDividends,r.closedDividends,r.heldPnl,r.closedPnl],[12.125,7.875,806.125,207.875]);
  assert.equal(r.totalPnl,r.heldPnl+r.closedPnl);
  near(r.heldReturnPct,806.125/4750*100);
  near(r.closedReturnPct,207.875/4250*100);
  const close=[...tickets,event('sell',150,4000)];
  const closed=portfolio(source,close,market,fees);
  assert.deepEqual([closed.heldDividends,closed.closedDividends,closed.closedPnl],[0,20,470]);
  const reopened=[...close,event('buy',30,900)];
  const fresh=portfolio(source,reopened,market,fees);
  assert.equal(fresh.positions.find(p=>p.ticker==='1234').dividends,0);
  assert.deepEqual(fresh,portfolio(first,reopened,market,fees));
  const unassigned=portfolio(first,tickets,market,fees);
  for(const field of ['cash','heldCost','closedCost','realized','unrealized','netValue','assets','index','totalPnl'])
    assert.equal(r[field],unassigned[field],field);
});

test('validate position payouts against the opening total before replay, even for holdings sold later',()=>{
  for(const dividends of [-1,null,'11',0.0000005,21]){
    const positions=[{...first.positions[0],dividends}];
    assert.throws(()=>portfolio({...first,positions},[event('sell',100,3000)],market,fees),/配息/);
  }
  const positions=['1234','2345'].map(ticker=>({ticker,shares:100,cost:1000,dividends:10.000001}));
  assert.throws(()=>portfolio({...first,positions},[],market,fees),/超過累計已領配息/);
});

test('rounding an average does not strand any basis on final liquidation',()=>{
  const state={...first,positions:[{ticker:'1234',shares:3,cost:2000}]};
  const r=portfolio(state,[event('sell',1,750.01),event('sell',1,650),event('sell',1,700.09)],
    {...market,quotes:{}},fees);
  assert.deepEqual(r.positions,[]);
  assert.deepEqual([r.cash,r.closedCost,r.realized,r.unrealized,r.estimatedFees,r.assets,r.totalPnl],
    [10170.1,5000,150.1,0,0,10170.1,170.1]);
  assert.equal(r.unrealizedPct,null);
  near(r.exposurePct,0);
});

test('closing an empty account does not invent returns, explicit zero cost rate allowed',()=>{
  const state={...first,positions:[],cash:10000,closedCost:0,realized:0,dividends:0};
  const r=portfolio(state,[],{...market,quotes:{},etfDistributions:undefined},{rate:0});
  assert.deepEqual([r.totalPnl,r.index,r.realizedPct,r.costReturnPct,r.etfReturnPct],[0,100,null,null,6.25]);
  const initial=portfolio(first,[],{...market,date:start,quotes:{1234:{close:20}}},{rate:0});
  assert.equal(initial.realized,50);
  assert.equal(initial.estimatedFees,0);
  assert.equal(initial.totalPnl,70);
});

test('reject incomplete quotes, inconsistent quote date and benchmark gaps',()=>{
  for (const quote of [undefined,{close:0},{close:'30'},{close:30,date:start},{close:30,session:start}])
    assert.throws(()=>portfolio(first,[],{...market,quotes:{1234:quote}},fees),/當日收盤價 1234/);
  assert.throws(()=>portfolio(first,[],{...market,date:start},fees),/行情日期/);
  assert.throws(()=>portfolio(first,[],{...market,etf:null},fees),/ETF/);
  assert.throws(()=>portfolio(first,[],{...market,taiex:0},fees),/大盤/);
  assert.throws(()=>portfolio(first,[],{...market,date:'2026-02-29'},fees),/日期格式/);
});

test('reject duplicated opening trades, duplicate IDs, inventory shortfalls and invalid snapshots',()=>{
  const buy=event('buy',1,30);
  for (const [changes,re] of [
    [[{...buy,day:start}],/期初/],[[buy,{...buy,day:'2026-06-02'}],/順序/],
    [[{...buy,id:'a'},{...buy,id:'a'}],/重複成交/],
    [[event('sell',101,500)],/超賣/],[[event('sell',1,2,'2345')],/超賣/],
    [[event('buy',500,10000)],/現金不足/],[[event('cancel',1,2)],/方向/],
    [[event('buy',1.2,30)],/股數/],[[event('sell',10,-100)],/金額/],
    [[{...buy,data:{...buy.data,side:'sell'}}],/方向/]
  ]) assert.throws(()=>portfolio(first,changes,market,fees),re);
  assert.throws(()=>portfolio({...first,positions:[...first.positions,...first.positions]},[],market,fees),/重複持股/);
  assert.throws(()=>portfolio({...first,cash:0},[],market,fees),/不平衡/);
  for (const rate of [undefined,null,-1,1,'0.01']) assert.throws(()=>portfolio(first,[],market,{rate}),/費用率/);
});
