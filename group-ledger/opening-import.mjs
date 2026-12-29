// Temporary transfer handler, only packaged during a time-limited enrolment.
// Authorization covers the entire HTTPS request, including a random 32-byte
// nonce kept off-repo. No configurable queries, recipient IDs or read API.
import {portfolio} from './portfolio.mjs';

export async function stageOpening(request,env,grant,now=Date.now()){
  const reply=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
  if(request.url!==grant.url||now>=grant.until)return reply(404);
  if(request.method!=='POST')return reply(405);
  const length=Number(request.headers.get('content-length'));
  if(!Number.isSafeInteger(length)||length<=0||length>32768||
      request.headers.get('content-type')!=='application/json')return reply(400);
  const bytes=await request.arrayBuffer();
  if(bytes.byteLength!==length)return reply(400);
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  const digest=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
  if(digest!==grant.commitment)return reply(403);
  const {nonce,opening}=JSON.parse(new TextDecoder().decode(bytes));
  if(!/^[a-f0-9]{64}$/.test(nonce)||opening.date!==new Date(now+8*3600000).toISOString().slice(0,10))
    return reply(422);
  portfolio(opening,[],opening.market,{asOf:opening.date,rate:opening.rate,etfRate:opening.etfRate});
  const payload=JSON.stringify({...opening,commitment:digest});
  const row=await env.DB.prepare(`INSERT INTO opening(generation,payload,enabled)
    SELECT generation,?,0 FROM binding b WHERE b.singleton=1 AND b.generation=?
      AND NOT EXISTS(SELECT 1 FROM tickets t WHERE t.generation=b.generation AND (t.action IS NULL OR t.action!='cancel'))
      AND NOT EXISTS(SELECT 1 FROM reports r WHERE r.generation=b.generation)
    ON CONFLICT(generation) DO NOTHING RETURNING 1 AS staged`).bind(payload,grant.generation).first();
  return reply(row?201:409);
}
