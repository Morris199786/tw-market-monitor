import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {plan} from '../scripts/strategy/engine.mjs';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const client=read('assets/ai_portfolio.js');
const date='2026-11-24';
function ledger({confirm=false,rapid=false,first=true,positions=[],journal=[]}={}){
  const rebound={date,state:confirm?'confirm':'idle',episode:confirm?date:null,low:10000,close:10400,
    dayReturn:rapid ? .042 : 0,drawdown:-.17,rapid,first,wave:'2026-11-19'};
  const signal={date,rebound,stocks:{},scores:[71,46],score_dates:['2026-11-23',date],
    margin_model:'VC-P2',etf00992A:{date,close:13.5}};
  const cash=6000000-positions.reduce((v,p)=>v+p.shares*p.mark,0);
  const preview=plan({mode:'margin',cash,positions},signal);
  return {schema:7,model:'M7',model_version:'VC-P2',date,start:'2026-11-19',initial:6000000,equity:6000000,
    cash,positions,journal,next_decision:{signal_date:date,rebound,preview}};
}

// Load the production renderer with local JSON only, without accessing personal accounts or external services.
async function render(data){
  const tabs=['plan','hold','trades'].map(m7Tab=>({dataset:{m7Tab}}));
  const node={querySelector:()=>null,querySelectorAll:q=>q==='[data-m7-tab]'?tabs:[]};
  const document={getElementById:id=>id==='aiPortfolioRoot'?node:null};
  const window={};
  const fetch=async path=>({ok:true,json:async()=>path.endsWith('live.json')?data:{rows:[]}});
  runInNewContext(client,{window,document,fetch});
  await window.renderAiPortfolio();
  return async id=>{await tabs.find(b=>b.dataset.m7Tab===id).onclick();return node.innerHTML};
}

for(const [name,options,phrase] of [
  ['FZ14',{confirm:true},'FZ14 反彈確認'],
  ['rapid',{rapid:true},'當日上漲 4.20%'],
  ['both',{confirm:true,rapid:true},'FZ14 反彈確認，且大盤']
])test('AI page shows '+name+' entry, quantity and next-open cap separately',async()=>{
  const view=await render(ledger(options));
  for(const tab of ['plan','hold']){
    const html=await view(tab);
    assert.ok(html.includes(phrase));
    assert.match(html,/委買價：次日開盤，預估上限 14\.85 元/);
    assert.match(html,/66,000 股/);
    assert.match(html,/含費預算 900,000 元/);
    assert.doesNotMatch(html,/0050|上方 5%|20 個交易日，於下一個/);
  }
});
test('repeat wave has no new 00992A order or limit',async()=>{
  const view=await render(ledger({rapid:true,first:false}));
  const html=await view('plan');
  assert.match(html,/不重複加碼/);
  assert.doesNotMatch(html,/委買價：次日開盤/);
});
test('holding and journal distinguish 00992A stop, actual fills, and legacy 0050 history',async()=>{
  const lot={ticker:'00992A',name:'主動群益科技創新',rebound:true,shares:1000,
    mark:13.5,entry_price:13.45,entry_adjusted:13.45,entry_date:'2026-11-23',rebound_trigger:'rapid',
    rebound_date:'2026-11-20',cost_basis:13470};
  const view=await render(ledger({positions:[lot],journal:[
    {ticker:'0050',date,rebound:true,kind:'buy',reason:'rebound_buy'},
    {...lot,date,kind:'buy',price:13.45,limit_price:14.85,reason:'rebound_buy',reason_detail:{trigger:'rapid'}},
    {...lot,date,kind:'sell',reason:'rebound_exit',price_basis:'intraday',reason_detail:{trigger:'stop'}},
  ]}));
  const held=await view('hold');
  assert.match(held,/0 \/ 6 檔個股 ＋ 00992A/);
  assert.match(held,/停損門檻 12\.105 元/);
  assert.doesNotMatch(held,/加權指數固定前低/);
  const html=await view('trades');
  for(const text of ['現金買進 0050','原委買上限','14.85 元','13.45','停損觸價']){
    assert.ok(html.includes(text),text);
  }
});
test('strategy guides agree on 00992A sizing, execution, drawdown, stop and expiration',()=>{
  assert.match(read('index.html'),/00992A 現金反彈單/);
  for(const [file,unit] of [['c6','100 股'],['vcp2','1,000 股']]){
    const content=read(file+'-strategy-guide.html');
    const block=content.match(/<section id="rebound">([\s\S]*?)<\/section>/)[1];
    for(const expected of ['00992A',unit,'15%','FZ14','至少 3%','漲停價','90%','第 11 個交易日'])assert.ok(block.includes(expected),expected);
    assert.doesNotMatch(content,/0050/);
  }
});

test('paper holdings and plan distinguish a verified suspension from a current price and a hold decision',async()=>{
  const data=ledger();
  const suspension={ticker:'6870',date,market:'tpex',name:'騰雲',mark_date:'2026-11-23',mark:531};
  const position={ticker:'6870',name:'騰雲',shares:1000,mark:531,principal:366000,cost_basis:610000,suspension};
  data.positions=[position];
  data.next_decision.stocks={'6870':{suspension}};
  const view=await render(data);
  for(const tab of ['hold','plan']){
    const html=await view(tab);
    assert.match(html,/停牌/);
    assert.match(html,/按 11\/23 收盤價 531\.00 元估值/);
    assert.doesNotMatch(html,/<b>續抱<\/b>|<strong>531\.00<\/strong>/);
  }
  delete position.suspension;
  delete data.next_decision.stocks['6870'].suspension;
  assert.match(await view('plan'),/<b>續抱<\/b>/);
  const html=await view('hold');
  assert.match(html,/<strong>531\.00<\/strong>/);
  assert.doesNotMatch(html,/停牌/);
});

test('plan leads with whether any order is due and the money it moves',async()=>{
  const idle=await (await render(ledger()))('plan');
  assert.match(idle,/沒有預計交易/);
  assert.match(idle,/現金，維持不變/);
  assert.doesNotMatch(idle,/預計買入|新增融資/);
  const active=await (await render(ledger({confirm:true})))('plan');
  assert.match(active,/預計買進 1 檔/);
  assert.match(active,/預計買入/);
  const first=active.match(/data-plan="(\w+)"/)[1];
  assert.equal(first,'act');
});
test('trade journal groups fills by date and shows the exit reason without opening a row',async()=>{
  const base={ticker:'6140',name:'訊達',shares:1000,gross:40000,fee:20,tax:0,principal:0,interest:0};
  const html=await (await render(ledger({journal:[
    {...base,date:'2026-11-23',kind:'buy',price:44,reason:'entry'},
    {...base,date,kind:'sell',price:36,reason:'stop',realized_pnl:-8000},
    {...base,ticker:'2471',date,kind:'sell',price:36,reason:'exit',realized_pnl:500},
  ]})))('trades');
  assert.equal(html.match(/class="m7-trade-day"/g).length,2);
  assert.match(html,/2026\/11\/24（二）/);
  assert.match(html,/現賣 · 停損/);
  assert.match(html,/賣出 2 筆，獲利 1 筆/);
});
