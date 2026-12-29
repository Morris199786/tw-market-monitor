// Shared LINE Flex renderer. No external calls, account mutation or order placement.
const C={
 bg:'#0B1220',panel:'#152236',white:'#F4F7FC',muted:'#B1C2D8',line:'#334660',
 buy:'#FF858D',sell:'#4CDBB1',blue:'#83BBFF',amber:'#F8C873'
};
const money=x=>Math.round(x).toLocaleString('en-US');
const lots=shares=>(shares/1000).toLocaleString('en-US',{maximumFractionDigits:3})+'張';
export function quantityLabel(mode,shares){
 if(mode!=='cash'||shares%1000===0)return lots(shares);
 return money(shares)+'股'+(shares>1000?'（'+lots(shares)+'）':'');
}
export function cashBudgetNote(p){
 if(p.model_version!=='F-H2.5')return '';
 const skipped=(p.unallocated||[]).filter(o=>Number.isFinite(o.limit_price)&&o.budget<100*o.limit_price);
 return skipped.length?skipped.map(o=>o.ticker).join('、')+' 依限價不足 100 股，保留現金。':'';
}
// Keep stale marks separate from trade instructions and today's prices.
export function valuationNotice(p){
 const rows=p.valuationHolds||[];
 if(!rows.length)return [];
 const lines=rows.slice(0,5).map(h=>{
  const name=h.name&&h.name!==h.ticker?' '+h.name:'';
  const suspended=h.reason==='suspended',resuming=h.reason==='resuming';
  const reason=suspended?'暫停交易':resuming?'復牌日':'尚無當日收盤價';
  const resume=suspended&&h.resume?'預計 '+h.resume+' 復牌。':'';
  const split=(suspended||resuming)&&h.split>1?'1 股換 '+h.split+' 股，請核對換股後股數。':'';
  const adjusted=h.splitAdjusted===true;
  const quantity=(adjusted?'換股後 ':split?'換股前 ':'')+money(h.shares)+' 股';
  const basis=adjusted?'收盤價換算每股':'收盤價';
  return h.ticker+name+' · '+reason+'\n'+quantity+'，依 '+h.asOf+' '+basis+' '+h.price+' 元暫估。'+resume+split;
 });
 if(rows.length>lines.length)lines.push('另有 '+(rows.length-lines.length)+' 檔，請開啟工具查看。');
 return ['以下持股僅供估值，暫不提供買賣建議',...lines];
}
const t=(text,options={})=>({type:'text',text:String(text),size:'sm',color:C.white,wrap:true,...options});
const box=(contents,options={})=>({type:'box',layout:'vertical',contents,spacing:'sm',...options});
const panel=(contents,options={})=>box(contents,{backgroundColor:C.panel,cornerRadius:'12px',paddingAll:'12px',...options});
const row=(contents,options={})=>box(contents,{layout:'horizontal',alignItems:'center',...options});
const sep=()=>({type:'separator',color:C.line});
const pair=(label,value,options={})=>row([
 t(label,{color:C.muted,size:'xs',flex:5}),
 t(value,{align:'end',weight:'bold',flex:5,...options})
]);
const num=(x)=>Number.isFinite(x)?money(x):'—';
function marketLevel(p){if(Number.isInteger(p.market_level)&&p.market_level>=0&&p.market_level<=3)return p.market_level;const s=p.score;if(!Number.isFinite(s)||(s>=60&&s<65))return null;return s>=65?3:s>=52?2:s>=38?1:0;}
export function marketLabel(p){const l=marketLevel(p);return l===null?'待核對':['🟢 綠燈','🟡 黃燈','🟠 橘燈','🔴 紅燈'][l];}
function strategyLabel(p){return p.defensive?'防禦中（'+(Number.isInteger(p.confirmation)?p.confirmation+'/3 日':'確認中')+'）':'正常配置';}
// Daily, test and corrected cards always describe the signal frozen with this plan.
const reboundLabels = new Map([
 ['confirm','反彈確認'], ['active','反彈追蹤中'], ['warning','反彈減弱'],
 ['failed','反彈失敗'], ['watch','尚未確認']
]);
const exitLabels = new Map([
 ['warning','反彈減弱'], ['failed','反彈失敗'], ['low','收盤跌破本波前低'],
 ['green','綠燈且解除防禦'], ['timeout','追蹤滿 20 個交易日'], ['excess','超過目標水位']
]);
export function reboundStatus(p){
 const r=p.rebound;
 const current=!!r?.date&&r.date===p.signal_date;
 const label=current?reboundLabels.get(r.state):null;
 const note=current&&typeof r.note==='string'?r.note.trim():'';
 return {label:label||'待核對',note};
}
const indexQuote=x=>x.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function triggerLabel(trigger){
 const rapid='大盤波段跌幅超過 10% 後，單日上漲至少 3%';
 return {confirm:'FZ14 反彈確認',rapid,both:'FZ14 反彈確認，且'+rapid}[trigger]||'觸發條件待核對';
}
function activeETFOrder(o,d,mode){
 const ticker=o.ticker;
 if(o.side==='buy'){
  const limit=Number.isFinite(o.limit_price)&&o.limit_price>0?o.limit_price.toFixed(2)+' 元':null;
  const budget=Number.isFinite(d.budget)&&d.budget>0?'含費預算 '+money(Math.floor(d.budget))+' 元':'預算待核對';
  const cash=mode==='cash'||(mode!=='margin'&&d.lot===100),lot=cash?100:1000;
  // A null recalculation after a fill invalidates the original ceiling quantity.
  const cap=Object.hasOwn(o,'max_at_limit')?o.max_at_limit:o.filled?null:d.shares_at_limit;
  const valid=limit&&Number.isSafeInteger(cap)&&cap>0&&cap%lot===0&&cap<=(o.remaining??o.shares)&&!o.budget_exhausted;
  const qty=valid?'最多 '+(cash?money(cap)+'股':lots(cap)):'暫不下單';
  const instruction=valid?'依次日開盤價調整數量。按上限 '+limit+'，'+qty+'，未含費 '+money(cap*o.limit_price)+' 元。':
   o.budget_exhausted?'預算已用完，無須再買。':cap===0&&limit?'按上限 '+limit+' 不足一單位，暫不下單。':'價格或數量待核對，暫不下單。';
  return {ticker,action:valid?'反彈單':'暫不下單',price:valid?'上限 '+limit:'—',qty,conditional:true,
   title:'00992A 現金反彈單・'+triggerLabel(d.trigger),
   note:instruction+'個股優先，淨值 15%，'+budget+'。每 '+money(lot)+' 股一單位。'+
    (cash?'零股另撮合。':'')+'跌 10% 停損，滿 10 個交易日後次日開盤賣出。'};
 }
 if(o.side==='sell'){
  const label={reserve:'優先保留個股買款',stop:'觸及買入價下方 10% 停損',timeout:'已持滿 10 個交易日'}[d.trigger]||'出場原因待核對';
  return {ticker,action:'反彈出場',price:'開盤價',conditional:false,title:'00992A 反彈出場・'+label,
   note:'僅賣剩餘股數，確認賣款可用後再買個股。'};
 }
 const days=Number.isInteger(o.held_days)?'已持有 '+o.held_days+' 個交易日，':'';
 const stop=Number.isFinite(o.stop_price)&&o.stop_price>0?'（約 '+o.stop_price.toFixed(3)+' 元）':'';
 return {ticker,action:'反彈續抱',price:String(o.price),conditional:false,title:'00992A 反彈部位・現金續抱',
  note:triggerLabel(o.rebound_trigger)+'。跌 10% 停損'+stop+'。'+days+'滿 10 個交易日後次日開盤賣出。'};
}
export function reboundOrder(o,mode){
 const d=o.reason_detail||{},code=o.reason||d.code;
 if(!(o.rebound===true||['rebound_buy','rebound_exit','rebound_trim'].includes(code)))return null;
 if(o.ticker==='00992A')return activeETFOrder(o,d,mode);
 if(o.ticker!=='0050')return null;
 const low=d.low??o.rebound_low;
 const valid=Number.isFinite(low)&&low>0;
 if(o.side==='buy'){
  // Taiwan's index is quoted to hundredths. Never round the allowed ceiling up.
  const cap=Math.min(low*1.05,Number.isFinite(d.ceiling)?d.ceiling:Infinity);
  const gate=valid&&cap>=low?'大盤開盤須在 '+indexQuote(low)+'～'+indexQuote(Math.floor(cap*100+1e-6)/100)+' 點（前低至 +5%）。':'開盤範圍待核對，暫不買入。';
  const budget=Number.isFinite(d.budget)&&d.budget>0?'預算上限 NT$ '+money(Math.floor(d.budget))+'。':'';
  return {action:'反彈試單',price:'開盤後確認',conditional:true,
   title:'反彈確認・0050 現金試單',
   note:gate+budget+'區間外不買。先留個股資金，再依報價整張買入。試單上限為淨值 10%，買入後總水位不超過 50%。'};
 }
 if(o.side==='sell'){
  if(code==='rebound_trim'||d.trigger==='excess'){
   return {action:'反彈減碼',price:'收盤前核對',conditional:true,
    title:'0050 反彈部位・只減超額',
    note:'依開盤實際成交重算水位，超過目標才於收盤減碼。最多賣出計畫張數，未超額就續抱。'};
  }
  return {action:'反彈出場',price:'開盤價',conditional:false,
   title:'0050 反彈出場・'+(exitLabels.get(d.trigger)||'請核對退出原因'),
   note:'開盤賣出反彈部位，確認成交及可用資金後再買個股。'};
 }
 return {action:'反彈續抱',price:String(o.price),conditional:false,
  title:'0050 反彈部位・現金續抱',
  note:valid?'本波固定前低 '+indexQuote(low)+' 點。':'前低待核對。'};
}
// Keep column widths identical for every section, even for mixed lots and long names.
function orderRows(o,kind,color,mode,compact){
 const etf=reboundOrder(o,mode);
 const name=o.name||(etf?.ticker==='00992A'?'主動群益科技創新':etf?'元大台灣50':'');
 const price=etf?.price??(kind==='hold'?String(o.price):kind==='buy'&&mode==='cash'?
  (Number.isFinite(o.limit_price)?o.limit_price+'元':'待確認'):'開盤價');
 const topup=kind==='buy'&&o.reason==='tail_topup'?'尾盤補差額':'';
 if(compact&&!etf)return [t([o.ticker,name,quantityLabel(mode,o.shares),price,topup].filter(Boolean).join('　'))];
 const mixed=!etf?.qty&&mode==='cash'&&o.shares>1000&&o.shares%1000!==0;
 const qty=etf?.qty??(etf?.conditional?'最多 ':'')+(mixed||etf?.ticker==='00992A'&&mode==='cash'?money(o.shares)+'股':quantityLabel(mode,o.shares));
 const line=row([
  box([t(o.ticker,{weight:'bold'}),...(name&&name!==o.ticker?[t(name,{size:'xs',color:C.muted})]:[])],{flex:4,spacing:'xs'}),
  box([t(qty,{color,weight:'bold',align:'end'}),
   ...(mixed?[t(lots(o.shares),{size:'xs',align:'end',color:C.muted})]:[])
  ],{flex:3,spacing:'xs'}),
  t(price,{flex:3,align:'end',color:price==='待確認'?C.amber:C.white})
 ]);
 if(topup)return [line,t(topup,{size:'xs',color:C.blue})];
 if(!etf)return [line];
 return [line,box([
  t(etf.title,{weight:'bold',size:'xs',color:etf.conditional?C.amber:C.blue}),
  t(etf.note,{size:'xs'})
 ],{backgroundColor:C.bg,cornerRadius:'8px',paddingAll:'10px',spacing:'xs'})];
}
function section(rows,kind,label,color,a,p){
 if(!rows.length)return [];
 // Many manually entered positions can exceed the normal strategy's ten
 // holdings. Use fewer Flex components to stay under the 30 KB bubble limit.
 const compact=(p.orders?.length||0)+(p.holds?.length||0)>(p.valuationHolds?.length?18:24);
 return [panel([
  row([
   t(label+(p.referenceOnly?'試算':'計畫'),{weight:'bold',color,flex:4}),
   t('數量',{size:'xs',color:C.muted,align:'end',flex:3}),
   t(kind==='hold'?'參考價':'委託價',{size:'xs',color:C.muted,align:'end',flex:3})
  ]),
  ...rows.flatMap(o=>[sep(),...orderRows(o,kind,color,a.mode,compact)])
 ])];
}
function emptySummary(p){
 if(p.referenceOnly)return '試算無新增買賣，請先核對實際持股。';
 if(p.unresolved?.length)return '本次無新增買賣，持股待核對。';
 if(p.valuationHolds?.length)return '本次無新增買賣。';
 if(p.holds?.length)return '本次續抱，無須交易。';
 return Array.isArray(p.holds)?'本次空手觀望。':'本次無新增買賣。';
}
// The session-specific reference only selects an account within the authenticated
// user's own list. No account label, database ID or LINE identity goes into the URL.
export async function accountFlexMessage(account,plan,session,url,options={}){
 if(!account.id||!/^\d{4}-\d{2}-\d{2}$/.test(session))throw Error('missing report context');
 const input=new TextEncoder().encode('m7-entry:'+account.id+':'+session);
 const hash=await crypto.subtle.digest('SHA-256',input);
 const ref=Array.from(new Uint8Array(hash,0,12),n=>n.toString(16).padStart(2,'0')).join('');
 return flexMessage(account,plan,session,url,{...options,ref});
}

function entryButton(base,view,label,session,ref){
 const primary=view==='fill',accent='#54C9FF';
 const url=new URL(base);
 url.searchParams.set('view',view);
 if(ref){
  url.searchParams.set('session',session);
  url.searchParams.set('ref',ref);
 }
 return box([t(label,{size:'md',weight:'bold',align:'center',color:primary?C.bg:'#93DEFF'})],{
  height:'48px',justifyContent:'center',alignItems:'center',cornerRadius:'8px',
  backgroundColor:primary?accent:C.bg,borderColor:primary?accent:'#83D6FF',borderWidth:'2px',
  action:{type:'uri',label,uri:url.href}
 });
}
export function flexMessage(a,p,session,url,{test=false,correction=false,ref}={}){
 const orders=p.orders||[],buys=orders.filter(o=>o.side==='buy'),sells=orders.filter(o=>o.side==='sell');
 const holds=p.holds||[],hasHolds=Array.isArray(p.holds);
 const gross=o=>o.shares*o.price,sum=(rows,fn)=>rows.reduce((v,o)=>v+fn(o),0);
 const market=marketLabel(p),rebound=reboundStatus(p);
 const etfOrder=orders.map(o=>reboundOrder(o,a.mode)).find(Boolean);
 const hasETF=!!etfOrder||holds.some(o=>!!reboundOrder(o));
 const principal=o=>reboundOrder(o)?0:o.principal??gross(o)*.6;
 const title=p.referenceOnly?'參考試算':'每日交易計畫';
 const tag=test?'測試':correction||p.correction?'更正版':'';
 const model=a.mode==='cash'?'現金 '+(p.model_version||'C6'):'融資 '+(p.model_version||'N7');
 const count=rows=>new Set(rows.map(o=>o.ticker)).size;
 const summary=(label,rows,color)=>t(label+' '+count(rows)+' 檔',{align:'center',flex:1,weight:'bold',color:rows.length?color:C.muted});
 const header=box([
  row([t(title,{weight:'bold',size:'xl',flex:1}),t(session,{weight:'bold',color:C.blue,flex:0})]),
  t((tag?'【'+tag+'】':'')+a.label+' · '+model,{color:tag?C.amber:C.muted}),
  ...(p.referenceOnly?[box([t(p.referenceNote,{color:C.amber,weight:'bold'})],{
   backgroundColor:'#302719',cornerRadius:'8px',paddingAll:'10px'
  })]:[]),
  row([
   summary('賣出',sells,C.sell),summary('買入',buys,C.buy),
   ...(hasHolds?[summary('續抱',holds,C.blue)]:[])
  ],{backgroundColor:C.panel,cornerRadius:'10px',paddingAll:'10px'}),
  row([
   t('大盤燈號 '+market,{size:'xs',flex:1}),
   t('風險分數 '+p.score.toFixed(2),{size:'xs',align:'end',flex:1})
  ]),
  row([
   t('FZ14 反彈訊號 '+rebound.label,{size:'xs',flex:1}),
   t(strategyLabel(p),{size:'xs',align:'end',flex:1,color:p.defensive?C.amber:C.white})
  ])
 ],{backgroundColor:C.bg,paddingAll:'16px',paddingBottom:'4px',spacing:'md'});
 const hasStockBuy=buys.some(o=>!reboundOrder(o));
 const budgetNote=cashBudgetNote(p);
 const [valuationTitle,...valuationRows]=valuationNotice(p);
 const stockInstruction=p.model_version==='F-H2.5'?'個股採當日限價，未成交保留現金。':'個股按開盤價買入，金額依前收估算。';
 const totals=panel([
  pair('預估帳戶淨值','NT$ '+num(p.before.equity)),
  pair(hasETF?'個股目標水位':'目標持股水位',Number(p.target.toFixed(2))+'%'),
  ...((a.mode==='margin'||hasETF)&&Number.isFinite(p.projected.exposure)?[pair(hasETF?'預估總水位（含 ETF）':'預估持股水位',Number(p.projected.exposure.toFixed(2))+'%')]:[]),
  sep(),
  ...(etfOrder?.conditional?[t(etfOrder.qty?'00992A 的帳戶金額依前收價試算，實際金額依成交結果為準。':'下列金額按試單計畫估算，請核對實際成交。',{size:'xs',color:C.amber})]:[]),
  pair('預估賣出金額',money(sum(sells,gross))),
  pair('預估買入金額',money(sum(buys,gross))),
  ...(a.mode==='margin'?[pair('預估新增融資本金',money(sum(buys,principal))),pair('買入自備款（含費）',money(sum(buys,o=>gross(o)-principal(o)+(o.fee||0))))]:[]),
  sep(),
  pair('預估剩餘現金','NT$ '+num(p.projected.cash),{color:C.blue,size:'md'})
 ]);
 const body=box([
  ...(!orders.length?[t(emptySummary(p),{weight:'bold'})]:[]),
  ...(p.unresolved?.length?[t('持股待核對：'+p.unresolved.join('、'),{color:C.amber})]:[]),
  ...(valuationTitle?[panel([
   t(valuationTitle,{color:C.amber,weight:'bold'}),
   ...valuationRows.map(line=>t(line))
  ])]:[]),
  ...section(sells,'sell','賣出',C.sell,a,p),
  ...section(buys,'buy','買入',C.buy,a,p),
  ...(hasStockBuy?[t(stockInstruction,{size:'xs',color:C.muted})]:[]),
  ...(budgetNote?[t(budgetNote,{size:'xs',color:C.amber})]:[]),
  ...(rebound.note&&!etfOrder?[t(rebound.note,{size:'xs',color:C.muted})]:[]),
  ...(hasHolds?section(holds,'hold','續抱',C.blue,a,p):[t('請開啟工具核對續抱明細。',{size:'xs',color:C.muted})]),
  totals
 ],{backgroundColor:C.bg,paddingAll:'14px',paddingBottom:'4px',spacing:'md'});
 const footer=box([
  entryButton(url,'plan',p.referenceOnly?'查看試算與核對帳務':'查看完整策略',session,ref),
  entryButton(url,'fill','立即回報成交',session,ref),
  t((valuationTitle?'訊號日 '+p.signal_date+'・部分持股採先前收盤價暫估':'依 '+p.signal_date+' 收盤估算')+'・非實際成交',{size:'xs',color:C.muted,align:'center'}),
  ...(test?[t('測試訊息・不建立成交或正式推播紀錄',{size:'xs',color:C.amber,align:'center'})]:[])
 ],{backgroundColor:C.bg,paddingAll:'16px'});
 const altText=(tag?'【'+tag+'】':'')+(p.referenceOnly?'【參考試算・待核對】':'')+session+'｜'+a.label+
  '｜賣 '+count(sells)+' 買 '+count(buys)+(hasHolds?' 續抱 '+count(holds):'')+(valuationTitle?' 僅估值 '+p.valuationHolds.length:'')+'｜FZ14 '+rebound.label+(etfOrder?'・'+(etfOrder.ticker||'0050')+' '+etfOrder.action:'');
 return {type:'flex',altText,contents:{type:'bubble',size:'mega',header,body,footer}};
}
