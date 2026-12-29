import {normalizeTicker,validTicker} from './ticker.mjs';
// Only return an explicitly date-matched, positive, unadjusted official opening price.
export function isoDay(value){const m=String(value??'').replace(/[*＊]/g,'').trim().match(/^(\d{2,4})[/-](\d{1,2})[/-](\d{1,2})$/);if(!m)return null;const y=Number(m[1])+(m[1].length<4?1911:0);return String(y).padStart(4,'0')+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');}
function positive(x){const s=String(x??'').trim().replaceAll(',','');if(!/^\d+(?:\.\d+)?$/.test(s))return null;const n=Number(s);return Number.isFinite(n)&&n>0?n:null;}
export function historicalOpening(payload,session){
 const tables=Array.isArray(payload?.tables)?payload.tables:[payload];
 const found=[];
 for(const t of tables){const fields=t?.fields??t?.columns;const rows=t?.data??t?.aaData;if(!Array.isArray(fields)||!Array.isArray(rows))continue;
 const d=fields.findIndex(x=>/^(日期|交易日期|年月日)$/.test(String(x).replace(/\s/g,''))),o=fields.findIndex(x=>/^開盤(?:價)?(?:\(元\)|（元）)?$/.test(String(x).replace(/\s/g,'')));
 if(d<0||o<0)continue;
 for(const row of rows){if(Array.isArray(row)&&isoDay(row[d])===session){const p=positive(row[o]);if(p!==null)found.push(p);}}
 }
 return found.length&&found.every(x=>x===found[0])?found[0]:null;
}
async function get(url,fetcher){
 const headers={accept:'application/json','user-agent':'Mozilla/5.0'};
 if(url.hostname==='mis.twse.com.tw')headers.referer='https://mis.twse.com.tw/stock/fibest.jsp';
 try{
  const r=await fetcher(url,{headers,signal:AbortSignal.timeout(6500)});
  return r.ok?await r.json():null;
 }catch{return null}
}
export async function verifiedOpening(ticker,session,today,fetcher=fetch){
 ticker=normalizeTicker(ticker);
 if(!validTicker(ticker)||!/^\d{4}-\d{2}-\d{2}$/.test(session)||session>today)return null;
 if(session===today){
 const url=new URL('https://mis.twse.com.tw/stock/api/getStockInfo.jsp');
 url.search=new URLSearchParams({ex_ch:'tse_'+ticker+'.tw|otc_'+ticker+'.tw',json:'1',delay:'0',_:Date.now()});
 const j=await get(url,fetcher);
 const live=Array.isArray(j?.msgArray)&&(j.rtcode==null||j.rtcode==='0000')?j.msgArray:[];
 const rows=live.filter(q=>q?.c===ticker&&['tse','otc'].includes(q.ex)&&q.d===session.replaceAll('-','')&&
   positive(q.o)!==null&&(q.v==null||positive(q.v)!==null)&&
   (q.t==null||(/^(09|1[0-3]):[0-5]\d:[0-5]\d$/.test(q.t)&&q.t<='13:30:00'&&
    Date.parse(session+'T'+q.t+'+08:00')<=Date.now())));
 if(rows.length===1)return {price:positive(rows[0].o),source:'TWSE MIS'};
 }
 const twse=new URL('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY');twse.search=new URLSearchParams({date:session.slice(0,7).replaceAll('-','')+'01',stockNo:ticker,response:'json'});
 const tpex=new URL('https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock');tpex.search=new URLSearchParams({date:session.slice(0,7).replaceAll('-','/')+'/01',code:ticker,id:'',response:'json'});
 const [a,b]=await Promise.all([get(twse,fetcher),get(tpex,fetcher)]);
 const p=historicalOpening(a,session),q=historicalOpening(b,session);
 if(p!==null&&q!==null&&p!==q)return null;
 if(p!==null)return {price:p,source:'TWSE STOCK_DAY'};
 if(q!==null)return {price:q,source:'TPEx tradingStock'};
 return null;
}
