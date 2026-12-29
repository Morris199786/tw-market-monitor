// Only read-only queries are allowed on a reusable, group-visible card.
// The callback carries no recipient, account, trade, or authorisation data.
const entries=[
  ['query/holdings','持股','股數與平均成本'],
  ['query/performance','績效','最新收盤績效圖'],
  ['query/trades','交易紀錄','今日已確認成交']
];

export function menuReply(){
  const rows=entries.map(([data,label,hint])=>({
    type:'box',layout:'horizontal',alignItems:'center',spacing:'sm',
    backgroundColor:'#1B3A51',cornerRadius:'12px',paddingAll:'14px',
    action:{type:'postback',label,data},
    contents:[
      {type:'text',text:label,weight:'bold',size:'md',color:'#FFFFFF',flex:0},
      {type:'text',text:hint,size:'xs',color:'#B9D2E4',align:'end',wrap:true,flex:1},
      {type:'text',text:'›',size:'xl',weight:'bold',color:'#6EEBD4',flex:0}
    ]
  }));
  return {type:'flex',altText:'群組查詢｜持股、績效、交易紀錄。輸入「選單」可再次開啟。',
    contents:{type:'bubble',size:'mega',body:{
      type:'box',layout:'vertical',backgroundColor:'#0C2235',paddingAll:'16px',
      contents:[
        {type:'text',text:'群組查詢',size:'lg',weight:'bold',color:'#70E8D0'},
        {type:'text',text:'點選後，查詢結果會顯示在群組。',size:'xs',color:'#B9D2E4',margin:'xs',wrap:true},
        {type:'box',layout:'vertical',margin:'lg',spacing:'sm',contents:rows}
      ]
    }}};
}

const normalize=s=>s.replace(/[\s\u200B-\u200D\u2060\uFEFF]/gu,'').replace(/[!！?？。]+$/u,'');
const shortcuts=new Set(['呼叫機器人','機器人','選單','功能選單']);

export function menuCommand(event,destination){
  if(event.type==='postback')return entries.find(([key])=>event.postback?.data===key)?.[1];
  const msg=event.message;
  if(event.type!=='message'||msg?.type!=='text'||typeof msg.text!=='string')return;
  const targets=msg.mention?.mentionees;
  if(targets?.length){
    // LINE offsets are UTF-16 units. Never use a display name to identify
    // a different tagged user, or treat a conversation as a command.
    if(!Array.isArray(targets)||targets.length!==1)return;
    const m=targets[0];
    if(m?.type!=='user'||!(m.isSelf===true||(destination&&m.userId===destination)))return;
    if(!Number.isSafeInteger(m.index)||!Number.isSafeInteger(m.length)||
       m.index<0||m.length<=0||m.index+m.length>msg.text.length)return;
    const rest=normalize(msg.text.slice(0,m.index)+msg.text.slice(m.index+m.length));
    if(!rest||shortcuts.has(rest))return '選單';
    return;
  }
  const key=normalize(msg.text);
  if(shortcuts.has(key)||/^[@＠]AI印鈔機$/iu.test(key))return '選單';
}
