import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {widgetSummary} from './widget.mjs';
import {flexMessage} from './flex.mjs';
import {message} from './push.mjs';

// Run the exact installer script with simulated Scriptable primitives, an
// existing keychain entry, and a Taipei clock independent of the host zone.
const source=readFileSync(new URL('./public/M7.js',import.meta.url),'utf8');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const day='2026-12-21';
const at=time=>Date.parse(day+'T'+time+'+08:00');
function plan(model='VC-P2'){
  const rows=['6614','8272','6231','8234','5258'].map((ticker,i)=>({
    rank:i+1,ticker,name:i===1?'全景軟體':'範例',quoteTime:'13:20:01',price:116,
    shares:i===1?(model==='VC-P2'?4000:4300):0,reason:['漲停','','已持有','今日賣出','名額已滿'][i]
  }));
  return {session:day,model,status:'ready',updated:'13:20',
    orders:[{ticker:'2330',name:'台積電',side:'sell',shares:1000,kind:'open',price:1000,note:'停損'}],
    tail:{status:'ready',session:day,asOf:'13:20:03',expires:'13:25',message:'',rows}};
}
async function run(reply,family='small',time='13:20:04'){
  const labels=[],requests=[];
  let widget,table;
  class Box{
    addStack(){return new Box()}
    addText(...strings){labels.push(...strings);return {}}
    addButton(){return {rightAligned(){}}}
    addRow(){} async present(){table=true}
    addSpacer(){} setPadding(){} layoutHorizontally(){} centerAlignContent(){} layoutVertically(){}
  }
  const api={
    Date:class extends Date{static now(){return at(time)}},
    Request:class{
      constructor(url){this.url=url}
      async loadJSON(){requests.push(this);this.response={statusCode:200};return structuredClone(reply)}
    },
    Keychain:{contains:k=>k==='m7.strategy.widget.v1.2',get:k=>'token-for-'+k},
    config:{runsInWidget:!!family,widgetFamily:family},
    args:family?{widgetParameter:'2'}:{queryParameters:{view:'orders',slot:'2'}},
    URLScheme:{forRunningScript:()=>'scriptable:///run?scriptName=M7'},
    Script:{complete(){},setWidget:w=>widget=w},Font:{mediumSystemFont(){},boldSystemFont(){}},
    UITable:Box,UITableRow:Box,ListWidget:Box,Color:Box,LinearGradient:Box,Point:Box,Size:Box
  };
  await new AsyncFunction(...Object.keys(api),source)(...Object.values(api));
  assert.equal(requests.length,1);
  const [req]=requests;
  assert.equal(req.url,'https://m7-personal.morris860910.workers.dev/api/widget/plan');
  assert.equal(req.method??'GET','GET');
  assert.equal(req.headers.Authorization,'Bearer token-for-m7.strategy.widget.v1.2');
  assert.equal(req.headers['X-M7-Tail'],'1');
  assert.equal(req.headers['X-M7-Plan'],'1');
  if(family)assert.match(widget.url,/slot=2&view=orders$/);
  else assert.ok(table);
  return {text:labels.join(' '),refresh:+widget?.refreshAfterDate};
}

function withWarning(model='VC-P2'){
  const data=plan(model);
  data.tail.exits=[{ticker:'2454',name:'聯發科',price:85,quoteTime:'13:20:02',
    shares:model==='VC-P2'?3000:3100,holdReturn:-15,dayReturn:-8}];
  data.tail.rows[1].conditional=true;
  return data;
}

test('early warnings precede conditional replacements, with official orders separately accessible',async()=>{
  for (const model of ['F-H2.5','VC-P2']){
    const data=withWarning(model);
    for(const size of ['small','medium','large',null]){
      const {text}=await run(data,size);
      assert.match(text,/尾盤預擬.*停損預警.*2454\s+聯發科/);
      assert.match(text,model==='VC-P2'?/3 張/:/3,100 股/);
      assert.match(text,/持股 -15\.0+% · 今日 -8\.0+%/);
      if(size)assert.match(text,/賣出後試算.*8272.*116 元.*(?:49\.88 萬|46\.4 萬|498,800 元|464,000 元)/);
      else {
        assert.match(text,/13:20 尾盤預擬交易計畫/);
        assert.match(text,/確認賣出成交後再換入.*8272.*賣出後試算.*原交易計畫.*賣出 2330/);
      }
    }
    data.tail.rows=[];
    data.tail.missing=1;
    data.tail.message='預估榜尚未備妥';
    for(const size of ['small','medium','large',null]){
      const {text}=await run(data,size);
      assert.match(text,/停損預警.*2454.*預估榜尚未備妥/s);
      assert.match(text,size?/1 檔待查/:/1 檔持股行情待確認/);
      assert.doesNotMatch(text,/換入|8272/);
    }
  }
});

test('ETF stop uses the observed touch, no replacement budget or implied sale',async()=>{
  const data=withWarning();
  data.tail.exits=[{ticker:'00992A',rebound:true,shares:5400,quoteTime:'13:20:00',price:99,cost:100,observed:90}];
  for(const size of ['small',null]){
    const {text}=await run(data,size);
    assert.match(text,/停損預警.*00992A.*反彈單.*5,400 股/);
    assert.doesNotMatch(text,/賣出後試算|確認賣出成交後再換入|4 張/);
    if(!size)assert.match(text,/觸及 90 元.*現價 99 元/s);
  }
});

test('mixed projected and confirmed proceeds remain distinct, old response never implies a sale',async()=>{
  const data=withWarning();
  Object.assign(data.tail.rows[0],{shares:1000,reason:''});
  const detail=(await run(data,null)).text;
  assert.match(detail,/6614.*已賣出試算.*8272.*賣出後試算/);
  delete data.tail.exits;
  assert.doesNotMatch((await run(data)).text,/8272/);
  const actual=plan();
  actual.tail.exits=[];
  assert.match((await run(actual)).text,/尾盤預擬.*8272.*買 4 張/);
  assert.doesNotMatch((await run(actual,null)).text,/停損預警|確認賣出成交後再換入/);
});

test('expired or unconfirmed warnings never fund a purchase, stale buys never hide a fresh stop',async()=>{
  for(const change of [{dayReturn:-7.99},{holdReturn:-14.99},{quoteTime:'13:20:05'},{quoteTime:'13:18:33'},{shares:0}]){
    const data=withWarning();
    Object.assign(data.tail.exits[0],change);
    for(const size of ['small',null]){
      const {text}=await run(data,size);
      assert.doesNotMatch(text,/預警|2454|8272/);
      assert.match(text,/2330/);
    }
  }
  const data=withWarning();
  data.tail.rows[1].quoteTime='13:18:33';
  assert.match((await run(data)).text,/停損預警.*2454/);
  assert.doesNotMatch((await run(data)).text,/8272|4 張/);
  assert.doesNotMatch((await run(data,null,'13:25:00')).text,/預警|2454|8272/);
  Object.assign(data.tail,{exits:[],rows:[],missing:2,status:'unavailable'});
  assert.match((await run(data)).text,/2330/);
  assert.match((await run(data,null)).text,/2 檔持股行情待確認.*原交易計畫.*2330/);
});

test('both models show executable units, fallback and explicit expiry in every widget size',async()=>{
  for(const model of ['VC-P2','F-H2.5']){
    const data=plan(model);
    for(const family of ['small','medium','large']){
      const {text}=await run(data,family);
      assert.match(text,/尾盤換股・試算.*8272.*全景軟體/);
      assert.match(text,model==='VC-P2'?/買 4 張.*116 元.*(46\.4 萬|464,000 元)/:/買 4,300 股.*116 元.*(49\.88 萬|498,800 元)/);
      assert.match(text,/第 1 名漲停，遞補第 2 名.*原計畫 1 筆.*點開.*13:20:03.*13:25 前/);
    }
    const detail=(await run(data,null)).text;
    assert.match(detail,/6614.*漲停.*8272.*全景軟體.*6231.*8234.*5258.*原交易計畫.*賣出 2330/);
    assert.match(detail,model==='VC-P2'?/4 張.*464,000 元/:/4,300 股.*498,800 元/);
    // A fresh tap can return a different candidate or a withdrawn preview.
    delete data.tail;
    assert.doesNotMatch((await run(data,null)).text,/8272|尾盤/);
  }
});

test('request refresh at the window boundaries, never display an expired or stale preview',async()=>{
  const data=plan();
  for(const [time,next] of [['13:17:44','13:20:00'],['13:19:59','13:20:00'],
      ['13:20:00','13:21:00'],['13:24:58','13:25:00'],['13:25:00','13:30:00']]){
    data.tail.asOf=time;
    const {text,refresh}=await run(data,'small',time);
    assert.equal(refresh,at(next));
    assert.equal(text.includes('8272'),time>='13:20:00'&&time<'13:25:00');
  }
  for(const change of [{session:'2026-12-18'},{asOf:'13:20:00'},{asOf:'13:24:59'},{expires:'13:30'}]){
    const stale=plan();
    Object.assign(stale.tail,{asOf:'13:24:20'},change);
    for(const family of ['small',null]){
      const {text}=await run(stale,family,'13:24:25');
      assert.doesNotMatch(text,/8272|尾盤/);
      assert.match(text,/2330/);
    }
  }
});

test('pending or unusable previews cannot replace outstanding orders or invent share counts',async()=>{
  for(const status of ['pending','unavailable','empty']){
    const data=plan();
    Object.assign(data.tail,{status,rows:[],message:'請稍後查詢'});
    assert.match((await run(data)).text,/2330/);
    data.status='done';
    data.orders=[];
    const {text}=await run(data);
    assert.match(text,/尾盤換股.*請稍後查詢/);
    assert.doesNotMatch(text,/買 [0-9]/);
  }
  for(const bad of [{shares:4300},{shares:-1000},{price:null},{price:0}]){
    const data=plan();
    Object.assign(data.tail.rows[1],bad);
    assert.doesNotMatch((await run(data)).text,/8272|尾盤/);
  }
});

test('only official top-up buys carry the reason through the widget, LINE Flex and text renderers',async()=>{
  for(const mode of ['cash','margin']){
    const cash=mode==='cash';
    const order={ticker:'8272',name:'全景軟體',side:'buy',price:cash?102.5:100,
      ...(cash?{limit_price:102.5,reference_price:100}:{}),shares:cash?1900:2000,
      reason:'tail_topup',reason_detail:{code:'tail_topup',target_gross:400000,paid_gross:200000,difference:200000,rank:2}};
    const account={label:'測試',mode},url='https://example.org/plan';
    const plan={execution_session:day,signal_date:'2026-12-18',model_version:cash?'F-H2.5':'VC-P2',
      score:40,target:100,before:{equity:2000000},projected:{cash:1000000},orders:[order],holds:[],
      progress:[{...order,remaining:order.shares}]};
    const view=widgetSummary(plan,mode,{minute:540});
    assert.equal(view.orders[0].note,'尾盤補差額');
    assert.equal(view.orders[0].shares,order.shares);
    assert.doesNotMatch(JSON.stringify(view),/target_gross|paid_gross|difference|tailGap/);
    for(const family of ['small','medium','large',null]){
      const {text}=await run(view,family,'09:00:00');
      assert.match(text,/8272/);
      assert.match(text,cash?/限價 102\.5/:/開盤價/);
      assert.match(text,family?/補買/:/尾盤補差額/);
      assert.doesNotMatch(text,/試算|點開看差額/);
    }
    for(const n of [1,25]){
      const others=Array.from({length:n},(_,i)=>({...order,ticker:String(3000+i),reason:'entry',reason_detail:{code:'core_entry'}}));
      const regular={...plan,orders:others},mixed={...plan,orders:[order,...others]};
      const render=p=>[JSON.stringify(flexMessage(account,p,day,url)),message(account,p,day,url)];
      for(const text of render(regular))assert.doesNotMatch(text,/尾盤補差額/);
      for(const text of render(mixed)){
        assert.equal(text.match(/尾盤補差額/g)?.length,1);
        assert.match(text,cash?/102\.5元/:/開盤價/);
        assert.match(text,/8272/);
      }
    }
  }
});

test('a zero-share ETF budget review never hides a live tail or becomes a buy',async()=>{
  for(const mode of ['cash','margin']){
    const {tail}=withWarning(mode==='cash'?'F-H2.5':'VC-P2');
    const clock={session:day,minute:800};
    const p={execution_session:day,progress:[{ticker:'00992A',side:'buy',rebound:true,
      remaining:1000,max_at_limit:0,limit_price:13.58,price:12.35}]};
    assert.equal(widgetSummary(p,mode,clock,[]).status,'review');
    assert.equal(widgetSummary(p,mode,clock,[],{...tail,rows:[],exits:[]}).status,'review');
    assert.equal(widgetSummary(p,mode,clock,[],{...tail,session:'2026-12-18'}).status,'review');
    const data={...widgetSummary(p,mode,clock,[],tail),tail};
    assert.equal(data.status,'ready');
    assert.equal(data.orders[0].shares,0);
    for(const size of ['small','medium','large',null]){
      const {text}=await run(data,size);
      assert.match(text,/停損預警.*2454/);
      if(!size)assert.match(text,/請核對預算 00992A/);
      assert.doesNotMatch(text,/買 00992A/);
    }
  }
});
