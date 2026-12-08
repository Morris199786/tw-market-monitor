// Shared LINE Flex renderer. No external calls, account mutation or order placement.
const C={bg:'#101B2B',white:'#F0F5FC',muted:'#A6B8CE',line:'#344258',buy:'#F38E91',sell:'#72C9B1',blue:'#527EAE'};
const money=x=>Math.round(x).toLocaleString('en-US');
const qty=x=>(x/1000).toLocaleString('en-US',{maximumFractionDigits:3});
const t=(text,options={})=>({type:'text',text:String(text),size:'sm',color:C.white,wrap:true,...options});
const box=(contents,options={})=>({type:'box',layout:'vertical',contents,spacing:'sm',...options});
const sep=()=>({type:'separator',color:C.line,margin:'md'});
const pair=(label,value)=>box([t(label,{color:C.muted,size:'xs',flex:5}),t(value,{align:'end',weight:'bold',flex:5})],{layout:'horizontal',alignItems:'center'});
const num=(x)=>Number.isFinite(x)?money(x):'—';
export function flexMessage(a,p,session,url,{test=false}={}){
 const orders=p.orders||[],buys=orders.filter(o=>o.side==='buy'),sells=orders.filter(o=>o.side==='sell');
 const holds=p.holds||[];
 const gross=o=>o.shares*o.price,sum=(rows,fn)=>rows.reduce((v,o)=>v+fn(o),0);
 const market=p.defensive?'紅燈・防禦': '依模型目標操作';
 const header=box([t('MY PERSONAL · '+(a.mode==='cash'?'現金 '+(p.model_version||'C6'):'融資 '+(p.model_version||'N7')),{size:'xs',color:C.muted,weight:'bold'}),t(test?'每日交易計畫｜測試':'每日交易計畫',{size:'xl',weight:'bold'}),t(session,{size:'sm',color:C.muted}),sep(),t(a.label+'｜預估帳戶淨值',{size:'xs',color:C.muted}),t('NT$ '+num(p.before.equity),{size:'xxl',weight:'bold'}),pair('市場狀態',market),pair('風險分數',p.score.toFixed(2)),pair('目標持股水位',Number(p.target.toFixed(2))+'%'),box([box([{type:'filler'}],{width:Math.min(100,Math.max(0,p.target))+'%',height:'6px',backgroundColor:p.defensive?C.buy:C.blue,cornerRadius:'3px'})],{height:'6px',backgroundColor:C.line,cornerRadius:'3px'})],{backgroundColor:C.bg,paddingAll:'18px'});
 const section=(rows,title,color)=>[box([t(title,{weight:'bold',color,flex:4}),t(rows.length+' 檔',{color:C.muted,size:'xs',align:'end',flex:2})],{layout:'horizontal'}),...(rows.length?[box([t('股票',{size:'xs',color:C.muted,flex:5}),t('張數',{size:'xs',color:C.muted,align:'end',flex:2}),t(rows.some(o=>o.limit_price)?'委託價':'參考價',{size:'xs',color:C.muted,align:'end',flex:3})],{layout:'horizontal'}),...rows.map(o=>box([t(o.ticker+' '+(o.name||''),{flex:5,size:'sm'}),t(qty(o.shares),{flex:2,align:'end'}),t(String(o.price),{flex:3,align:'end',color:C.muted})],{layout:'horizontal',alignItems:'center',margin:'md'}))]:[t('無',{size:'xs',color:C.muted})])];
 const body=box([...section(sells,'賣出計畫',C.sell),sep(),...section(buys,'買入計畫',C.buy),...(p.model_version==='F-H2.5'?[t('當日限價委託；未成交保留現金，不追價。',{size:'xs',color:C.muted})]:[]),sep(),...(Array.isArray(p.holds)?section(holds,'續抱計畫',C.blue):[t('續抱明細請開啟 Tool 核對',{color:C.muted})]),...(!orders.length?[t(holds.length?'策略已生成・本次續抱，無須交易':p.unresolved?.length?'策略已生成・持股待核對':Array.isArray(p.holds)?'策略已生成・空手觀望':'策略已生成・無新增買賣',{color:C.muted})]:[]),...(p.unresolved?.length?[t('持股待核對：'+p.unresolved.join('、'),{color:C.muted})]:[]),sep(),pair('預估賣出金額',money(sum(sells,gross))),pair('預估買入金額',money(sum(buys,gross))),...(a.mode==='margin'?[pair('預估新增融資本金',money(sum(buys,o=>o.principal??gross(o)*.6))),pair('買入自備款（含費）',money(sum(buys,o=>gross(o)-(o.principal??gross(o)*.6)+(o.fee||0)))),pair('預估持股水位',Number(p.projected.exposure.toFixed(2))+'%')]:[]),pair('預估剩餘現金',num(p.projected.cash))],{backgroundColor:C.bg,paddingAll:'18px',spacing:'md'});
 const footer=box([{type:'button',style:'primary',color:C.blue,height:'sm',action:{type:'uri',label:'查看完整交易計畫',uri:url}},t('依 '+p.signal_date+' 收盤估算・非實際成交',{size:'xxs',color:C.muted,align:'center'}),...(test?[t('測試訊息・不建立成交或正式推播紀錄',{size:'xxs',color:C.muted,align:'center'})]:[])],{backgroundColor:C.bg,paddingAll:'16px'});
 return {type:'flex',altText:(test?'【測試】':'')+'My Personal｜'+session+'｜'+a.label+'｜買 '+buys.length+' 賣 '+sells.length+(Array.isArray(p.holds)?' 續抱 '+holds.length:''),contents:{type:'bubble',size:'mega',header,body,footer}};
}
