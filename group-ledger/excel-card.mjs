// The same safe card can be forwarded. Files are built from the viewer's
// authenticated book in LIFF. Never embed an owner, a bearer URL or a balance.
const liff='https://liff.line.me/2013012923-nYuE7evg';
export function excelCard(session=null){
 if(session!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(session)||new Date(session).toISOString().slice(0,10)!==session))throw Error('invalid session');
 const title=session?session.replaceAll('-','/')+' 收盤報表':'最新帳本';
 const button=(format,label)=>({
  type:'button',height:'sm',style:format==='original'?'primary':'secondary',
  ...(format==='original'?{color:'#08796E'}:{}),
  action:{type:'uri',label,uri:liff+'?view=book&excel='+format+(session?'&day='+session:'')}
 });
 return {
  type:'flex',altText:'投資帳本｜'+title+'・下載 Excel',
  contents:{type:'bubble',
   header:{type:'box',layout:'vertical',backgroundColor:'#0D2238',spacing:'sm',contents:[
    {type:'text',text:'投資帳本   /   EXCEL',color:'#7BE1CB',size:'sm',weight:'bold'},
    {type:'text',text:title,color:'#FFFFFF',size:'xl',weight:'bold',wrap:true}
   ]},
   body:{type:'box',layout:'vertical',spacing:'md',contents:[
    button('original','下載原格式 Excel'),button('standard','下載標準版 Excel'),
    {type:'text',text:'以 LINE 登入後，只能下載自己的帳本。',size:'xs',color:'#53677C',wrap:true}
   ]}
  }
 };
}
