import { classifyMemo } from './classify.mjs';

const utf8 = new TextEncoder();
export async function fingerprint(text) {
  const hash = await crypto.subtle.digest('SHA-256', utf8.encode(text));
  return Array.from(new Uint8Array(hash), n=>n.toString(16).padStart(2,'0')).join('');
}

export function inWindow(day, today) {
  const [y,m,d] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m-1, 0)).getUTCDate();
  const first = new Date(Date.UTC(y, m-2, Math.min(d, last))).toISOString().slice(0,10);
  return first <= day && day <= today;
}

async function verifiedBody(request, secret) {
  const signature = request.headers.get('x-line-signature');
  if (!secret || !signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return null;
  const bytes = await request.arrayBuffer();
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret),
    {name:'HMAC',hash:'SHA-256'},false,['verify']);
  const ok = await crypto.subtle.verify('HMAC',key,
    Uint8Array.from(atob(signature), c=>c.charCodeAt(0)),bytes);
  if (!ok) return null;
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { return null; }
}

// The authenticated LINE source is the scope. Never store sender, group, tokens,
// message IDs or unrelated events. One self-contained memo per message.
export async function collect(request, env, now=Date.now()) {
  const packet = await verifiedBody(request, env.LINE_CHANNEL_SECRET);
  if (!Array.isArray(packet?.events)) return;
  const today = new Date(now + 8*3600000).toISOString().slice(0,10);
  const memos = new Set();
  for (const e of packet.events) {
    if (e?.type !== 'message' || e.mode === 'standby' ||
        e.source?.type !== 'group' || !e.source.groupId || e.message?.type !== 'text') continue;
    const text = e.message.text;
    if (typeof text !== 'string' || text.length > 20000) continue;
    const memo = classifyMemo(text);
    if (memo && inWindow(memo.date,today)) memos.add(text);
  }
  for (const text of memos) {
    const key = 'memo1:' + await fingerprint(text);
    // Repeated deliveries resolve to the same key, including during KV propagation.
    if (!await env.COMPANY_MEMOS.get(key)) {
      await env.COMPANY_MEMOS.put(key,text,{expirationTtl:35*86400});
    }
  }
}

export function withMemos(original) {
  return {
    ...original,
    fetch(request,env,ctx) {
      if (request.method === 'POST' && request.headers.has('x-line-signature')) {
        // Always pass the untouched request to the PDF handler. Never log bodies.
        const copy = request.clone();
        ctx.waitUntil(collect(copy,env).catch(()=>console.error('MEMO_INTAKE_FAILED')));
      }
      return original.fetch(request,env,ctx);
    }
  };
}
