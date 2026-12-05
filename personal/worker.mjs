import {handle} from './api.mjs';
import {internal} from './ingest.mjs';
import {daily} from './push.mjs';
export default {async fetch(req,env){const p=new URL(req.url).pathname;if(p.startsWith('/internal/'))return internal(req,env);if(p.startsWith('/api/'))return handle(req,env);return env.ASSETS.fetch(req)},async scheduled(event,env,ctx){ctx.waitUntil(daily(env).then(r=>console.log('M7_PERSONAL_PUSH',JSON.stringify(r))))}};
