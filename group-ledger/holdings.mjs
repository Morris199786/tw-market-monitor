import {confirmedHoldings} from './portfolio.mjs';

const say=text=>({type:'text',text});
const format=n=>n.toLocaleString('zh-TW',{maximumFractionDigits:2});
const ink='#142C42',muted='#53697E',teal='#006B65';
const box=(layout,contents,options)=>({type:'box',layout,contents,...options});
const label=(text,size,color,options)=>({type:'text',text,size,color,...options});
const metric=(title,value,color)=>box('vertical',[
  label(title,'12px','#BDD1DF'),
  label(format(value),'17px',color,{weight:'bold',margin:'xs',adjustMode:'shrink-to-fit',wrap:true})
],{flex:1});

function row(position,i){
  const {ticker,name,shares,average}=position||{};
  const company=name&&name!==ticker?Array.from(name.replace(/\s+/gu,' ')).slice(0,16).join(''):'—';
  const values=position?[ticker,company,format(shares),average.toFixed(2)]:['代號','股票','股數','均價'];
  const cells=values.map((s,j)=>label(s,!position||j===0?'12px':'14px',
    !position||j===0?muted:j===3?teal:ink,{
      flex:[19,33,21,27][j],
      ...(j>=2&&{align:'end'}),
      ...(position&&(j===1||j===3)&&{weight:'bold'}),
      ...(j!==1&&{adjustMode:'shrink-to-fit',wrap:true})
    }));
  return box('horizontal',cells,{alignItems:'center',paddingTop:'7px',paddingBottom:'7px',paddingStart:'12px',paddingEnd:'12px',
    backgroundColor:!position?'#E7EFF4':i%2?'#F3F7FA':'#FFFFFF'});
}

// One compact table per ten holdings. Extra pages stay within one LINE reply.
export function holdingsCard({cash,heldCost,positions},day){
  const count=positions.length, shown=positions.slice(0,40);
  const pages=Math.max(1,Math.ceil(shown.length/10));
  const bubbles=Array.from({length:pages},(_,i)=>{
    const head=box('vertical',[
      box('horizontal',[
        label('群組持股','17px','#FFFFFF',{weight:'bold',flex:0}),
        label(count+' 檔','13px','#70E8D0',{weight:'bold',margin:'sm',flex:0}),
        label(day.replaceAll('-','/'),'13px','#BDD1DF',{align:'end',flex:1})
      ],{alignItems:'center'}),
      {type:'separator',color:'#315065',margin:'md'},
      box('horizontal',[
        metric('剩餘現金',cash,'#70E8D0'),
        metric('持股成本',heldCost,'#FFFFFF')
      ],{margin:'md',spacing:'sm'})
    ],{paddingAll:'12px',backgroundColor:'#0B253B'});
    const rows=count?[row(),...shown.slice(i*10,i*10+10).map(row)]:
      [label('目前沒有持股。','14px',ink,{align:'center',margin:'lg'})];
    const note=['新台幣元','僅計已確認成交'];
    if(count>shown.length)note.push('僅列前 40 檔');
    if(pages>1)note.push((i+1)+'/'+pages);
    const foot=box('vertical',[label(note.join(' · '),'11px',muted,{align:'center',wrap:true})],
      {paddingAll:'10px',backgroundColor:'#FFFFFF'});
    return {type:'bubble',size:'mega',body:box('vertical',[head,...rows,foot],
      {paddingAll:'0px',backgroundColor:'#FFFFFF'})};
  });
  return {type:'flex',altText:day+' 群組持股｜'+count+' 檔，僅計入已確認成交',
    contents:pages===1?bubbles[0]:{type:'carousel',contents:bubbles}};
}

export async function holdingsReply(db,groupId,generation,day){
  // Read the approved snapshot and its fills in one statement. The NULL day
  // sorts the single opening row first, without repeating its payload per fill.
  const {results}=await db.prepare(`WITH active AS (
    SELECT o.generation,o.payload FROM binding b JOIN opening o ON o.generation=b.generation
    WHERE b.group_id=? AND b.generation=? AND o.enabled=1
  )
  SELECT NULL AS day,NULL AS seq,NULL AS id,NULL AS action,payload AS data FROM active
  UNION ALL
  SELECT t.day,t.rowid,t.id,t.action,t.data FROM active a JOIN tickets t ON t.generation=a.generation
    WHERE t.action IN ('buy','sell') AND t.day>json_extract(a.payload,'$.date') AND t.day<=?
  ORDER BY day,seq`).bind(groupId,generation,day).all();
  if(!results.length)return say('尚無已核對的期初帳務，暫時無法查詢持股。');
  let state;
  try{
    state=confirmedHoldings(JSON.parse(results[0].data),results.slice(1),day);
  }catch{
    return say('持股資料待核對，請管理員檢查期初帳務與已確認成交。');
  }
  return holdingsCard(state,day);
}
