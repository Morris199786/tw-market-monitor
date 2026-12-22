import {recoverMorning} from './morning-recovery.mjs';
import {handle} from './api.mjs';
import {internal} from './ingest.mjs';
import {settlePending} from './settlement.mjs';
import {daily} from './push.mjs';
import {correctionRequest,pendingCorrections} from './strategy-correction.mjs';
import {dispatchRank} from './rank-push.mjs';
import {dispatchDualStop} from './dual-stop-alert.mjs';
import {captureRankFiles,rankFileResponse,rankQuoteLoader} from './rank-files.mjs';

const combined='19,20,30 0,5 * * MON-FRI';
export function scheduledTask(event){
 const d=new Date(event.scheduledTime),h=d.getUTCHours(),m=d.getUTCMinutes();
 if(event.cron===combined || event.cron==='20,30 0,5 * * MON-FRI'){
  if(h===5 && m===19 && event.cron===combined)return 'rank-files';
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
  if(task==='rank-files' || (task==='intraday' && event.cron===combined)){
   options.quoteLoader=rankQuoteLoader(env.DB);
   const files=captureRankFiles(env,options)
    .then(r=>console.log('TOP5_FILES_1320',JSON.stringify(r)));
   if(task==='rank-files')return files;
   ctx.waitUntil(files);
  }
  if(task==='intraday'){
   ctx.waitUntil(dispatchDualStop(env,{scheduledTime:event.scheduledTime}).then(r=>console.log('PERSONAL_DUAL_STOP',JSON.stringify(r))));
   ctx.waitUntil(dispatchRank(env,options).then(r=>console.log('PERSONAL_RANK_PREVIEW',JSON.stringify(r))));
   return;
  }
  ctx.waitUntil((async()=>{
   const r=await settlePending(env);
   console.log('M7_PERSONAL_CLOSE',JSON.stringify(r));
   await pendingCorrections(env);
   const slot=['morning','evening'].includes(task)?task:null;
   if(slot)console.log('M7_PERSONAL_PUSH',slot,JSON.stringify(await daily(env,slot,event.scheduledTime)));
  })());
 }
};
