// Shared LINE Flex renderer. No external calls, account mutation or order placement.
const C={bg:'#101B2B',white:'#F0F5FC',muted:'#A6B8CE',line:'#344258',buy:'#F38E91',sell:'#72C9B1',blue:'#527EAE'};
const money=x=>Math.round(x).toLocaleString('en-US');
export function quantityLabel(mode,shares){
 const lots=(shares/1000).toLocaleString('en-US',{maximumFractionDigits:3})+'張';
 if(mode!=='cash'||shares%1000===0)return lots;
 return money(shares)+'股'+(shares>1000?'（'+lots+'）':'');
}
export function cashBudgetNote(p){
 if(p.model_version!=='F-H2.5')return '';
 const skipped=(p.unallocated||[]).filter(o=>Number.isFinite(o.limit_price)&&o.budget<100*o.limit_price);
 return skipped.length?skipped.map(o=>o.ticker).join('、')+' 依限價不足 100 股，保留現金。':'';
}
const t=(text,options={})=>({type:'text',text:String(text),size:'sm',color:C.white,wrap:true,...options});
const box=(contents,options={})=>({type:'box',layout:'vertical',contents,spacing:'sm',...options});
const sep=()=>({type:'separator',color:C.line,margin:'md'});
const pair=(label,value)=>box([t(label,{color:C.muted,size:'xs',flex:5}),t(value,{align:'end',weight:'bold',flex:5})],{layout:'horizontal',alignItems:'center'});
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
export function reboundOrder(o){
 const d=o.reason_detail||{},code=o.reason||d.code;
 if(o.ticker!=='0050'||!(o.rebound===true||['rebound_buy','rebound_exit','rebound_trim'].includes(code)))return null;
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
export function flexMessage(a,p,session,url,{test=false,correction=false}={}){
 const orders=p.orders||[],buys=orders.filter(o=>o.side==='buy'),sells=orders.filter(o=>o.side==='sell');
 const holds=p.holds||[];
 const gross=o=>o.shares*o.price,sum=(rows,fn)=>rows.reduce((v,o)=>v+fn(o),0);
 const market=marketLabel(p),rebound=reboundStatus(p);
 const etfOrder=orders.map(reboundOrder).find(Boolean);
 const principal=o=>reboundOrder(o)?0:o.principal??gross(o)*.6;
 const title=p.referenceOnly?'參考試算':'每日交易計畫';
 const tag=test?'測試':correction||p.correction?'更正版':'';
 const warning=p.referenceOnly?[t(p.referenceNote,{size:'sm',weight:'bold',color:'#FFDE95'})]:[];
 const header=box([t('MY PERSONAL · '+(a.mode==='cash'?'現金 '+(p.model_version||'C6'):'融資 '+(p.model_version||'N7')),{size:'xs',color:C.muted,weight:'bold'}),t(title+(tag?'｜'+tag:''),{size:'xl',weight:'bold'}),t(session,{size:'sm',color:C.muted}),...warning,sep(),t(a.label+'｜預估帳戶淨值',{size:'xs',color:C.muted}),t('NT$ '+num(p.before.equity),{size:'xxl',weight:'bold'}),pair('大盤燈號',market),pair('風險分數',p.score.toFixed(2)),pair('反彈訊號',rebound.label),pair('策略狀態',strategyLabel(p)),pair(buys.some(o=>reboundOrder(o))?'個股目標水位':'目標持股水位',Number(p.target.toFixed(2))+'%'),box([box([{type:'filler'}],{width:Math.min(100,Math.max(0,p.target))+'%',height:'6px',backgroundColor:p.defensive?C.buy:C.blue,cornerRadius:'3px'})],{height:'6px',backgroundColor:C.line,cornerRadius:'3px'})],{backgroundColor:C.bg,paddingAll:'18px'});
 const orderRows=(o,kind)=>{
  const etf=reboundOrder(o);
  const orderPrice=etf?.price??(kind==='buy'?(a.mode==='cash'?(Number.isFinite(o.limit_price)?o.limit_price+'元':'待確認'):'開盤價'):kind==='sell'?'開盤價':String(o.price));
  const row=box([
   t(o.ticker+' '+(o.name||(etf?'元大台灣50':'')),{flex:4,size:'sm'}),
   t((etf?.conditional?'最多 ':'')+quantityLabel(a.mode,o.shares),{flex:3,align:'end'}),
   t(orderPrice,{flex:3,align:'end',color:C.muted})
  ],{layout:'horizontal',alignItems:'center',margin:'md'});
  if(!etf)return [row];
  const detail=box([
   t(etf.title,{weight:'bold',size:'xs'}),
   t(etf.note,{size:'xs',color:C.white})
  ],{backgroundColor:'#21364D',cornerRadius:'8px',paddingAll:'10px',spacing:'xs'});
  return [row,detail];
 };
 const section=(rows,title,color,kind)=>[
  box([t(title,{weight:'bold',color,flex:4}),t(rows.length+' 檔',{color:C.muted,size:'xs',align:'end',flex:2})],{layout:'horizontal'}),
  ...(rows.length?[
   box([t('標的',{size:'xs',color:C.muted,flex:4}),t('數量',{size:'xs',color:C.muted,align:'end',flex:3}),t(kind==='buy'||kind==='sell'?'委託價':'參考價',{size:'xs',color:C.muted,align:'end',flex:3})],{layout:'horizontal'}),
   ...rows.flatMap(o=>orderRows(o,kind))
  ]:[t('無',{size:'xs',color:C.muted})])
 ];
 const hasStockBuy=buys.some(o=>!reboundOrder(o));
 const budgetNote=cashBudgetNote(p);
 const stockInstruction=p.model_version==='F-H2.5'?'個股採當日限價，未成交保留現金。':'個股按開盤價買入，金額依前收估算。';
 const body=box([
  ...section(sells,p.referenceOnly?'賣出試算':'賣出計畫',C.sell,'sell'),sep(),
  ...section(buys,p.referenceOnly?'買入試算':'買入計畫',C.buy,'buy'),
  ...(hasStockBuy?[t(stockInstruction,{size:'xs',color:C.muted})]:[]),
  ...(budgetNote?[t(budgetNote,{size:'xs',color:C.muted})]:[]),
  ...(rebound.note&&!etfOrder?[t(rebound.note,{size:'xs',color:C.muted})]:[]),
  sep(),
  ...(Array.isArray(p.holds)?section(holds,p.referenceOnly?'續抱試算':'續抱計畫',C.blue):[t('續抱明細請開啟 Tool 核對',{color:C.muted})]),
  ...(!orders.length?[t(p.referenceOnly?'試算結果無新增買賣，請先核對實際持股。':holds.length?'策略已生成・本次續抱，無須交易':p.unresolved?.length?'策略已生成・持股待核對':Array.isArray(p.holds)?'策略已生成・空手觀望':'策略已生成・無新增買賣',{color:C.muted})]:[]),
  ...(p.unresolved?.length?[t('持股待核對：'+p.unresolved.join('、'),{color:C.muted})]:[]),
  sep(),
  ...(etfOrder?.conditional?[t('下列金額按試單計畫估算，請核對實際成交。',{size:'xs',color:C.muted})]:[]),
  pair('預估賣出金額',money(sum(sells,gross))),
  pair('預估買入金額',money(sum(buys,gross))),
  ...(a.mode==='margin'?[pair('預估新增融資本金',money(sum(buys,principal))),pair('買入自備款（含費）',money(sum(buys,o=>gross(o)-principal(o)+(o.fee||0))))]:[]),
  ...((a.mode==='margin'||etfOrder)&&Number.isFinite(p.projected.exposure)?[pair('預估持股水位',Number(p.projected.exposure.toFixed(2))+'%')]:[]),
  pair('預估剩餘現金',num(p.projected.cash))
 ],{backgroundColor:C.bg,paddingAll:'18px',spacing:'md'});
 const footer=box([{type:'button',style:'primary',color:C.blue,height:'sm',action:{type:'uri',label:p.referenceOnly?'查看試算與核對帳務':'查看完整交易計畫',uri:url}},t('依 '+p.signal_date+' 收盤估算・非實際成交',{size:'xxs',color:C.muted,align:'center'}),...(test?[t('測試訊息・不建立成交或正式推播紀錄',{size:'xxs',color:C.muted,align:'center'})]:[])],{backgroundColor:C.bg,paddingAll:'16px'});
 return {type:'flex',altText:(tag?'【'+tag+'】':'')+(p.referenceOnly?'【參考試算・待核對】':'')+'My Personal｜'+session+'｜'+a.label+'｜'+rebound.label+(etfOrder?'・0050 '+etfOrder.action:'')+'｜買 '+buys.length+' 賣 '+sells.length+(Array.isArray(p.holds)?' 續抱 '+holds.length:''),contents:{type:'bubble',size:'mega',header,body,footer}};
}
