import {installBookTemplate} from './book-access.mjs';
import {refreshBooks} from './book-api.mjs';
import {taipeiClock} from './settlement.mjs';
import {publishMenu} from './line-menu.mjs';
import {recoverMorning} from './morning-recovery.mjs';
import {handle} from './api.mjs';
import {internal} from './ingest.mjs';
import {settlePending} from './settlement.mjs';
import {daily} from './push.mjs';
import {correctionRequest,pendingCorrections} from './strategy-correction.mjs';
import {dispatchRank} from './rank-push.mjs';
import {dispatchDualStop} from './dual-stop-alert.mjs';
import {captureRankFiles,recoverMarginPreview,rankFileResponse,rankQuoteLoader} from './rank-files.mjs';

const previous='19,20,30 0,5 * * MON-FRI';
const priorCombined='0-21,30 0,5 * * MON-FRI';
const combined='0-24,30 0,5 * * MON-FRI';
export function scheduledTask(event){
 const d=new Date(event.scheduledTime),h=d.getUTCHours(),m=d.getUTCMinutes();
 const modern=event.cron===combined||event.cron===priorCombined;
 if(modern || event.cron===previous || event.cron==='20,30 0,5 * * MON-FRI'){
  if(event.cron===combined && h===5 && m>=22 && m<=24)return 'rank-recovery';
  if(modern && h===5 && m<19)return 'rank-warm';
  if(h===5 && ((m===19 && (modern||event.cron===previous)) ||
     (m===21 && modern)))return 'rank-files';
  if(h===5 && m===20)return 'intraday';
  if(h===0 && m===30)return 'morning';
  return 'skip';
 }
 if(event.cron==='20 5 * * MON-FRI')return 'intraday';
 if(event.cron==='30 0 * * MON-FRI')return 'morning';
 if(event.cron==='0 15 * * *')return 'evening';
 return 'settlement';
}
export default {
 async fetch(req,env){
  const p=new URL(req.url).pathname;
  if(p==='/internal/book-template')return installBookTemplate(req,env.DB);
  if(p==='/internal/line-menu')return publishMenu(req,env);
  if(p==='/internal/morning-recovery')return recoverMorning(req,env);
  if(p==='/internal/strategy-correction')return correctionRequest(req,env);
  if(p.startsWith('/internal/'))return internal(req,env);
  if(p.startsWith('/api/')){
   const file=rankFileResponse(req,env);
   return file || handle(req,env);
  }
  return env.ASSETS.fetch(req);
 },
 async scheduled(event,env,ctx){
  const task=scheduledTask(event);
  if(task==='skip')return;
  const options={scheduledTime:event.scheduledTime};
  async function recover(){
   const result=await recoverMarginPreview(env,options);
   console.log('TOP5_MARGIN_RECOVERY',JSON.stringify(result));
   return result;
  }
  if(task==='rank-recovery')return recover();
  if(task==='rank-warm'||task==='rank-files'||(task==='intraday'&&[combined,priorCombined,previous].includes(event.cron))){
   options.quoteLoader=rankQuoteLoader(env.DB);
   const files=captureRankFiles(env,options)
    .then(async r=>{
     console.log('TOP5_FILES_1320',JSON.stringify(r));
     if(r.margin==='unavailable')await recover();
     return r;
    });
   if(task!=='intraday')return files;
   ctx.waitUntil(files);
  }
  if(task==='intraday'){
   ctx.waitUntil(dispatchDualStop(env,{scheduledTime:event.scheduledTime}).then(r=>console.log('PERSONAL_DUAL_STOP',JSON.stringify(r))));
   ctx.waitUntil(dispatchRank(env,options).then(r=>console.log('PERSONAL_RANK_PREVIEW',JSON.stringify(r))));
   return;
  }
  // Statements are independent of settlement and never send notifications.
  if(task==='settlement'&&env.DB)ctx.waitUntil(refreshBooks(env.DB,taipeiClock(new Date(event.scheduledTime)))
   .catch(()=>console.warn('BOOK_REFRESH_DEFERRED')));
  ctx.waitUntil((async()=>{
   const r=await settlePending(env);
   console.log('M7_PERSONAL_CLOSE',JSON.stringify(r));
   await pendingCorrections(env);
   const slot=['morning','evening'].includes(task)?task:null;
   if(slot)console.log('M7_PERSONAL_PUSH',slot,JSON.stringify(await daily(env,slot,event.scheduledTime)));
  })());
 }
};
