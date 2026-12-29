import {confirmedHoldings} from './portfolio.mjs';

const say=text=>({type:'text',text});
const format=n=>n.toLocaleString('zh-TW',{maximumFractionDigits:2});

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
  const {cash,positions}=state;
  const lines=[day+' 群組持股（'+positions.length+' 檔）','剩餘現金 '+format(cash)+' 元','僅計入已確認成交'];
  if(!positions.length)lines.push('目前沒有持股。');
  for(const {ticker,name,shares,average} of positions.slice(0,40)){
    const label=name&&name!==ticker?' '+name.replace(/\s+/gu,' ').slice(0,16):'';
    lines.push(ticker+label+'\n'+format(shares)+' 股 • 均價 '+average.toFixed(2)+' 元');
  }
  if(positions.length>40)lines.push('僅列出前 40 檔。');
  return say(lines.join('\n'));
}
