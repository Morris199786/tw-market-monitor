import {handle} from './api.mjs';
import {internal} from './ingest.mjs';
import {settlePending} from './settlement.mjs';
import {daily} from './push.mjs';
import {dispatchDualStop} from './dual-stop-alert.mjs';
export default {async fetch(req,env){const p=new URL(req.url).pathname;if(p.startsWith('/internal/'))return internal(req,env);if(p.startsWith('/api/'))return handle(req,env);return env.ASSETS.fetch(req)},async scheduled(event,env,ctx){ctx.waitUntil((async()=>{if(event.cron==='20 5 * * MON-FRI'){console.log('PERSONAL_DUAL_STOP',JSON.stringify(await dispatchDualStop(env,{scheduledTime:event.scheduledTime})));return;}const r=await settlePending(env);console.log('M7_PERSONAL_CLOSE',JSON.stringify(r));const slot={'30 0 * * MON-FRI':'morning','0 15 * * *':'evening'}[event.cron];if(slot)console.log('M7_PERSONAL_PUSH',slot,JSON.stringify(await daily(env,slot,event.scheduledTime)))})())}};

