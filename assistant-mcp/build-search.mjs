// Runs on a trusted checkout only. Never persist or log private source text.
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { ROOT,PARTS,EXPAND,DEPTH,canonical,flatten,part,pdfRevision,digest } from "./search-index.mjs";

const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function pool(items, work, count=4) {
  let next=0;
  await Promise.all(Array.from({length:count},async()=>{
    while(next<items.length) await work(items[next++]);
  }));
}

// Store document IDs once per prefix. Index unigrams and bigrams, then expand
// only common prefixes. A rare longer term costs at most EXPAND verifications
// per prefix. Frequent long terms are verified without truncating candidates.
export function postings(rows) {
  const blocks = Array.from({length:PARTS},()=>[]);
  let parents;
  for(let len=1;len<=DEPTH;len++) {
    const lists=new Map();
    for(let id=0;id<rows.length;id++) {
      const s=rows[id];
      for(let i=0; i<=s.length-len; i++) {
        if (len>2 && !parents.has(s.slice(i,i+len-1))) continue;
        const term=s.slice(i,i+len);
        const ids=lists.get(term);
        if (!ids) lists.set(term,[id]);
        else if(ids[ids.length-1]!==id) ids.push(id);
      }
    }
    parents=new Set();
    for(const [term,ids] of lists) {
      blocks[part(term)].push(JSON.stringify(term)+"\t"+ids.join(","));
      if (ids.length>EXPAND) parents.add(term);
    }
    if (len>=2 && !parents.size) break;
  }
  return blocks.map(lines=>{
    const data="\n"+lines.join("\n")+"\n";
    if (Buffer.byteLength(data)>16*1024*1024) throw Error("Search bucket too large, retaining prior index");
    return gzipSync(data,{level:4});
  });
}

async function connect() {
  const account=process.env.CLOUDFLARE_ACCOUNT_ID?.trim(), token=process.env.CLOUDFLARE_API_TOKEN?.trim();
  if(!/^[a-f0-9]{32}$/i.test(account) || !token) throw Error("Missing KV configuration");
  const base="https://api.cloudflare.com/client/v4/accounts/"+account+"/storage/kv/namespaces";
  const request=async(path,body,optional=false)=>{
    for(let i=0;i<4;i++) {
      const r=await fetch(base+path,{method:body ? "PUT":"GET",redirect:"error",signal:AbortSignal.timeout(60000),
        headers:{Authorization:"Bearer "+token,...(body ? {"Content-Type":"application/octet-stream"}:{})},body});
      if(r.ok) return r;
      if(optional && r.status===404) return null;
      if((r.status!==429 && r.status<500) || i===3) throw Error("KV "+(body?"write":"read")+" failed, HTTP "+r.status);
      await pause(1500*2**i);
    }
  };
  let ns;
  for(let page=1;page<=20;page++){
    const {result}=await (await request("?per_page=100&page="+page)).json();
    ns=result.find(x=>x.title==="tw-market-research-oauth");
    if(ns || result.length<100) break;
  }
  if(!ns) throw Error("Existing private KV namespace not found");
  const path=k=>"/"+ns.id+"/values/"+encodeURIComponent(k);
  return {
    async load(key,optional=false) {
      const r=await request(path(key),null,optional);
      return r ? r.json() : null;
    },
    async save(key,bytes) {
      if(key!==ROOT && !key.startsWith(ROOT+":")) throw Error("Invalid index key");
      const response=await (await request(path(key),bytes)).json();
      if(!response.success) throw Error("KV publication failed");
    }
  };
}

export async function build(store, read=async name=>JSON.parse(await readFile(new URL("../data/"+name,import.meta.url),"utf8"))) {
  const [pdf,sheet,research,prior] = await Promise.all([store.load("pdf-text:index.json"),
    store.load("pdf-text:sheet-index.json"), read("research_manifest.json"), store.load(ROOT,true)]);
  if(!pdf?.documents || !sheet?.items?.length || !research?.shards?.length) throw Error("Missing catalog, refusing to publish");
  const privateFiles=new Set();
  const plan=[];
  for(const [id,m] of Object.entries(pdf.documents)) {
    if(!(m.characters>0)) continue;
    if (!/^business_report_text\/shards\/[a-f0-9]{64}\.json$/.test(m.file)) throw Error("Unexpected PDF path");
    privateFiles.add(m.file.slice("business_report_text/".length));
    plan.push(["pdf:"+id,pdfRevision(m)]);
  }
  for (const m of sheet.items) {
    if (!/^sheet-shards\/[a-f0-9]{64}\.json$/.test(m.file)) throw Error("Unexpected Sheet path");
    privateFiles.add(m.file);
    plan.push(["sheet:"+m.id,m.file]);
  }
  const source=await digest(Buffer.from(JSON.stringify([plan,research.shards.map(x=>x.file),PARTS,DEPTH,EXPAND])));
  if (prior?.source===source && process.env.REBUILD_SEARCH!=="true") {
    console.log("Search inputs unchanged. No KV writes."); return prior;
  }
  const bodies=new Map();
  for (const shard of research.shards) {
    if(!/^[\w-]+\.json$/.test(shard.file)) throw Error("Unexpected research path");
    const path="research_shards/"+shard.file;
    const data=await read(path);
    if (!data?.items?.length || data.items.length!==shard.count) throw Error("Research row count mismatch");
    for (const r of data.items) bodies.set("research:"+r.id,[path,canonical(flatten(r))]);
  }
  await pool(Array.from(privateFiles),async name=>{
    const data=await store.load("pdf-text:"+name);
    for (const r of data.items) {
      if(name.startsWith("sheet-shards/")) bodies.set("sheet:"+r.id,[name,canonical(flatten(r))]);
      else {
        const m=pdf.documents[r.id];
        if(m?.source_fingerprint===r.source_fingerprint && m?.characters>0)
          bodies.set("pdf:"+r.id,[pdfRevision(m),canonical(r.full_text)]);
      }
    }
  });
  for (const [key,rev] of plan) if (bodies.get(key)?.[0]!==rev) throw Error("Snapshot mismatch. Retaining previous version.");
  const docs={},rows=[];
  for(const key of [...bodies.keys()].sort()) {
    const [rev,text]=bodies.get(key);
    docs[key]=[rows.length,rev]; rows.push(text);
  }
  bodies.clear();
  console.log("Building private search index for "+rows.length+" originals");
  const blocks=postings(rows);
  const parts=await Promise.all(blocks.map(digest));
  const slot=prior ? (prior.slot+1)%3 : 0;
  const head={schema:1,source,built_at:new Date().toISOString(),docs,parts,slot};
  // Readers pin one manifest. During KV propagation they verify checksums,
  // then fall back to the originals if a bucket is missing or mismatched.
  await pool(blocks.map((_,i)=>i),i=>store.save(ROOT+":"+slot+":"+i,blocks[i]));
  await store.save(ROOT,JSON.stringify(head));
  console.log("Published "+blocks.length+" private search buckets, "+blocks.reduce((sum,b)=>sum+b.length,0)+" compressed bytes");
  return head;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  await build(await connect());
}
