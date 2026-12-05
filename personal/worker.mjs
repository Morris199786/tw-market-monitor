import {handle} from './api.mjs';
export default {async fetch(req,env){const p=new URL(req.url).pathname;if(p.startsWith('/api/'))return handle(req,env);return env.ASSETS.fetch(req)}};
