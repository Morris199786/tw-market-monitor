// CI only. Use the latest verified market session, not a user's last close.
import {readFileSync} from 'node:fs';
import {query} from './sync-db.mjs';
import {syncOtc} from './sync-otc.mjs';
import {withOtcBenchmark} from './otc-benchmark.mjs';

const snapshot=JSON.parse(readFileSync(new URL('../data/history/official-tpex-close.json',import.meta.url),'utf8'));
const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const [{through}]=(await query('SELECT MAX(session) AS through FROM close_evidence WHERE session<=?',[today])).results;
if(through){
 const status=await syncOtc(query,snapshot,through);
 console.log('OTC_INDEX_SYNC',JSON.stringify(status));
 if(status.latest!==through)console.warn('::warning::TPEx close pending for '+through);
 // Exercise the same comparison as the read API using public indices only.
 const [first]=(await query(`SELECT session,json_extract(payload,'$.previousTaiex') AS base
   FROM close_evidence WHERE session<=? AND json_extract(payload,'$.previousTaiex')>0
   ORDER BY session LIMIT 1`,[through])).results;
 if(first){
  const db={prepare:sql=>({bind:(...args)=>({
   first:async()=>(await query(sql,args)).results[0],all:()=>query(sql,args)
  })})};
  const curve=[...new Set([first.session,through])].map(session=>({session,benchmarkReturn:0}));
  const result=await withOtcBenchmark(db,{benchmarkBase:first.base,curve});
  if(Number.isFinite(result.curve.at(-1).otcReturn))
   console.log('OTC_COMPARISON_OK',result.otcBaseSession,through,result.curve.at(-1).otcReturn.toFixed(2));
  else console.warn('::warning::TPEx comparison not available for entire history');
 }
}
