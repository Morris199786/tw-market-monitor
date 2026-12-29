// The comparison belongs to the response only. Replaying a historical trade
// checks the exact saved performance object, including its original keys.
import {isTradingDay,nextTradingDay} from './calendar.mjs';

const positive=x=>Number.isFinite(x)&&x>0;

export async function withOtcBenchmark(db,performance){
 const rows=performance?.curve;
 if(!rows?.length||!positive(performance.benchmarkBase))return performance;
 // Early settlements can predate the first verified TAIEX comparison.
 // Use the prior session that actually supplied its base, never the first
 // available OTC price, a calendar-day offset, or today's latest quote.
 const first=rows.find(row=>Number.isFinite(row.benchmarkReturn));
 if(!first)return performance;
 const evidence=await db.prepare(`SELECT json_extract(payload,'$.previousSession') AS baseDay,
   json_extract(payload,'$.previousTaiex') AS baseLevel
   FROM close_evidence WHERE session=? AND json_extract(payload,'$.session')=session`)
   .bind(first.session).first();
 if(!evidence||evidence.baseLevel!==performance.benchmarkBase||
    !isTradingDay(evidence.baseDay)||nextTradingDay(evidence.baseDay)!==first.session)return performance;
 const {baseDay}=evidence;
 const {results}=await db.prepare('SELECT session,level FROM otc_index_close WHERE session BETWEEN ? AND ?')
   .bind(baseDay,rows.at(-1).session).all();
 const levels=new Map(results.filter(r=>positive(r.level)).map(r=>[r.session,r.level]));
 const base=levels.get(baseDay);
 if(!base)return performance;
 return {...performance,otcBaseSession:baseDay,curve:rows.map(row=>{
   const level=levels.get(row.session);
   return {...row,otcReturn:level?100*(level/base-1):null};
 })};
}
