// CI only. Official TPEx *price* index levels are independent of account
// settlement. Missing sessions stay missing; no forward-filling or re-basing.
export const OTC_SCHEMA='CREATE TABLE IF NOT EXISTS otc_index_close(session TEXT PRIMARY KEY, level REAL NOT NULL CHECK(level>0))';
const source='TPEx indexSummary date-verified closing price index';
const positive=x=>Number.isFinite(x)&&x>0;
function checkDay(day){
  const time=typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)?Date.parse(day):NaN;
  if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==day||[0,6].includes(new Date(time).getUTCDay()))
    throw Error('Invalid TPEx session');
}

// Endpoint returns Gregorian YYYYMM01 in both headers and ROC dates per row.
async function monthLevels(through,fetcher){
  const month=through.slice(0,7),start=month.replace('-','')+'01';
  const url=new URL('https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingIndex');
  url.searchParams.set('date',month.replace('-','/')+'/01');
  url.searchParams.set('response','json');
  let data;
  try{
    const response=await fetcher(url.href,{redirect:'manual',signal:AbortSignal.timeout(12000)});
    if(response.status!==200)return [];
    data=await response.json();
  }catch{return []}
  if(data?.stat?.toLowerCase()!=='ok')return [];
  const tables=data.tables?.filter(t=>t.title==='日成交量值指數');
  const t=tables?.[0];
  if(data.date!==start||tables?.length!==1||t.date!==start||!Array.isArray(t.data)||
     t.totalCount!==t.data.length||!Array.isArray(t.fields))throw Error('Invalid TPEx monthly report');
  const fields=t.fields.map(v=>String(v).trim());
  const date=fields.indexOf('日期'),level=fields.indexOf('櫃買指數');
  if(date<0||level<0||fields.lastIndexOf('日期')!==date||fields.lastIndexOf('櫃買指數')!==level)
    throw Error('Missing or ambiguous TPEx price index');
  const rows=new Map();
  for(const row of t.data){
    const match=/^(\d{3})\/(\d{2})\/(\d{2})$/.exec(String(row[date]).trim());
    if(!match)throw Error('Invalid TPEx ROC date');
    const day=String(Number(match[1])+1911)+'-'+match[2]+'-'+match[3];
    checkDay(day);
    if(!day.startsWith(month+'-')||rows.has(day))throw Error('Unexpected or duplicate TPEx session');
    if(day>through)continue;
    const raw=row[level];
    const value=typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw.trim())?Number(raw):raw;
    if(!positive(value))throw Error('Invalid monthly TPEx price index');
    rows.set(day,value);
  }
  return rows;
}

export async function syncOtc(query,snapshot,through,fetcher=fetch){
  checkDay(through);
  if(snapshot?.schema!==1||snapshot.source!==source||!snapshot.rows||
     typeof snapshot.rows!=='object'||Array.isArray(snapshot.rows))throw Error('Invalid TPEx index snapshot');
  const rows=new Map();
  for(const [day,level] of Object.entries(snapshot.rows)){
    checkDay(day);
    if(day>through)continue;
    if(!positive(level))throw Error('Invalid TPEx price index');
    rows.set(day,level);
  }
  await query(OTC_SCHEMA);
  let usedFallback=false;
  if(!rows.has(through)){
    const [prior]=(await query('SELECT level FROM otc_index_close WHERE session=?',[through])).results;
    if(prior&&positive(prior.level))rows.set(through,prior.level);
    else for(const [day,level] of await monthLevels(through,fetcher)){
      if(rows.has(day)&&rows.get(day)!==level)throw Error('Conflicting TPEx price index on '+day);
      if(!rows.has(day))usedFallback=true;
      rows.set(day,level);
    }
  }
  if(rows.size){
    const payload=JSON.stringify(Object.fromEntries(rows));
    await query(`INSERT INTO otc_index_close(session,level)
      SELECT key,value FROM json_each(?) WHERE 1
      ON CONFLICT(session) DO UPDATE SET level=excluded.level WHERE otc_index_close.level<>excluded.level`,[payload]);
    const saved=await query('SELECT session,level FROM otc_index_close WHERE session IN (SELECT key FROM json_each(?))',[payload]);
    const actual=new Map(saved.results.map(r=>[r.session,r.level]));
    for(const [day,level] of rows)if(actual.get(day)!==level)throw Error('TPEx index readback mismatch on '+day);
  }
  return {through,count:rows.size,latest:[...rows.keys()].sort().at(-1)??null,usedFallback};
}
