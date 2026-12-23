// CI only. A deploy can run after the stock list was edited during trading,
// while the daily export still describes the preceding close.
import {isDeepStrictEqual as equal} from 'node:util';
import {validateSignal} from './ingest.mjs';

export function sessionOpened(day,now=new Date()){
 const local=new Date(now.getTime()+8*3600000).toISOString();
 return local.slice(0,10)===day&&local.slice(11,16)>='09:00';
}

// A change in constituents also changes cross-sectional scores and the
// breakdown of D500 members. Never apply those changes to a live session.
function fixedInputs({stocks,margin_stocks,margin_pool,...meta}){
 if(!margin_pool)return meta;
 const {heatmap_count,extra_count,universe,...pool}=margin_pool;
 return {...meta,margin_pool:pool};
}
function fixedQuote({score,hold_score,...quote}){return quote;}

export function membershipOnly(stored,incoming,execution){
 if(!equal(fixedInputs(stored),fixedInputs(incoming)))return false;
 let changed=false;
 for(const field of ['stocks','margin_stocks']){
   const before=stored[field],after=incoming[field];
   if(!before&&!after)continue;
   if(!before||!after)return false;
   const common=Object.keys(before).filter(t=>Object.hasOwn(after,t));
   if(!common.length||!common.every(t=>equal(fixedQuote(before[t]),fixedQuote(after[t]))))return false;
   if(common.length!==Object.keys(before).length||common.length!==Object.keys(after).length)changed=true;
 }
 if(!changed)return false;
 validateSignal(stored,execution);
 validateSignal(incoming,execution);
 return true;
}

// Keep one base throughout all warm-up ticks and final captures. A damaged
// or incompatible stored base must fail validation, never look verified.
export function verifyActiveBase(stored,incoming){
 const {stocks:before,...prior}=stored;
 const {stocks:after,...next}=incoming;
 if(!equal(prior,next)||!before||!after||!['cash','margin'].every(mode=>
     Object.keys(before).filter(t=>before[t][mode]===true&&after[t]?.[mode]===true).length>=100))
   throw Error('Active ranking input conflict');
 for(const [ticker,old] of Object.entries(before)){
   if(typeof old.cash!=='boolean'||typeof old.margin!=='boolean'||
      (old.margin&&(!Number.isInteger(old.top10)||old.top10<0||old.top10>9))||
      old.prices?.length!==20||old.volumes?.length!==19||old.highs?.length!==2||old.lows?.length!==2)
     throw Error('Invalid stored ranking history');
   const fresh=after[ticker];
   if(!fresh)continue;
   for(const key of ['market','prices','volumes','highs','lows']){
     if(!equal(old[key],fresh[key]))throw Error('Active ranking history conflict');
   }
 }
}
