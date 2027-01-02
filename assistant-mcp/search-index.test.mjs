import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {build} from "./build-search.mjs";
import {ROOT,part,EXPAND} from "./search-index.mjs";
import * as engine from "./search-index.mjs";

// Exercise the actual Reader without loading the Cloudflare-only OAuth runtime.
const source = await readFile(new URL("./market_reader_worker.js",import.meta.url),"utf8");
const start=source.indexOf('var VERSION = "market-research-reader-');
const end=source.indexOf("var INSTRUCTIONS =",start);
assert.ok(start>0 && end>start);
const {Reader,ResearchReader,runRead}=new Function("__name","searchPrivateOriginals","fillSearchPage",
  source.slice(start,end)+"\nreturn {Reader,ResearchReader,runRead};")(v=>v,engine.searchOriginals,engine.fillPage);
const sha="a".repeat(64), pdf="shards/"+sha+".json", sheet="sheet-shards/"+sha+".json";
const file="2026-12-000-v1.json", raw="research_shards/"+file;
const date="2026-12-21";
async function fixture() {
  const papers=Array.from({length:EXPAND+3},(_,i)=>({id:"s"+i,date,broker:"同券商",ticker:"2330",title:"市場觀察",
    full_text:"台積電供應鏈報告 "+i+(i===2?" 次日      報價\n".repeat(850)+" 金益鼎 （8390）":"")+ (i===1?" 甲乙國際子丙丁":"")}));
  const kv=new Map([
    ["pdf-text:index.json",{documents:{p:{file:"business_report_text/"+pdf,source_fingerprint:"1",characters:10,status:"ready"}}}],
    ["pdf-text:sheet-index.json",{items:papers.map(({full_text,...m})=>({...m,file:sheet,original_type:"法說"}))}],
    ["pdf-text:"+pdf,{items:[{id:"p",source_fingerprint:"1",full_text:"金益鼎 電解廢料 ＰＱＣ"}]}],
    ["pdf-text:"+sheet,{items:papers}]
  ]);
  const files={
    "master.json":{stocks:{"8390":{ticker:"8390",name:"金益鼎"},"2330":{ticker:"2330",name:"台積電"}}},
    "research_manifest.json":{shards:[{file,count:2}]},
    "research_meta.json":[{id:"a",file,date:"2026-12-22",category:"產業",title:"半導體",source:"券商甲"},
      {id:"b",file,date,category:"訪談",title:"電纜",source:"券商乙"}],
    [raw]:{items:[{id:"a",full_text:"低價庫存",full_text_2:"回收銅",ai_research:"美國"},
      {id:"b",full_text:"內文提及 8390.TWO"}]},
    "research_ai_render.json":{items:{a:{content:"AI獨有"}}},
    "reports.json":{items:[{id:"x",source_file_id:"p",date:"2026-12-23",title:"環保",broker:"券商甲",detail:"回收"}]},
    "business_reports.json":{items:[{id:"p"},{id:"q",date,title:"未解析"}]}
  };
  const store={load:async key=>kv.get(key),save:async(k,v)=>kv.set(k,typeof v==="string"?JSON.parse(v):v)};
  await build(store,async name=>files[name]);
  const reads=[];
  const get=async (key,type)=>{
    reads.push(key);
    const v=kv.get(key);
    if(!v)return null;
    return type==="json"?v:type==="arrayBuffer"?new Uint8Array(v).buffer:JSON.stringify(v);
  };
  const reader=()=>new Reader({OAUTH_KV:{get}}, {fetcher:async url=>{
    const path=new URL(url).pathname.split("/data/")[1];
    reads.push(path);
    return Response.json(files[path]||null,{status:files[path]?200:404});
  }});
  const query=async args=>(await reader().search(args)).data;
  return {query,kv,files,reader,reads};
}
test("full-text source union, NFKC, cross-field AND and stable pagination",async()=>{
  const {query,reader,reads}=await fixture();
  const a=await query({query:"金益鼎",limit:1});
  assert.equal(a.total,2);assert.equal(a.next_offset,1);assert.equal(a.results[0].id,"broker:x");
  assert.match(a.results[0].excerpt,/金益鼎/);
  assert.equal(a.full_text_index.mode,"indexed");
  assert.match((await query({query:"金益鼎",offset:1})).results[0].excerpt,/金益鼎/);
  assert.equal((await query({query:"金益鼎",offset:1})).results[0].id,"sheet:s2");
  assert.equal((await query({query:"金益鼎",full_text:false})).total,0);
  assert.equal((await query({query:"回收 pqc",category:"broker"})).total,1);
  assert.equal((await query({query:"AI獨有 回收銅 美國"})).total,1);
  assert.equal((await query({query:"甲乙丙丁"})).total,0);
  assert.equal((await query({ticker:"8390"})).total,3);
  assert.equal((await query({ticker:"2330",latest_per_broker:true})).total,1);
  assert.equal((await query({query:"台積電供應鏈",category:"memo",broker:"同券商"})).total,EXPAND+3);
  assert.equal((await query({query:"台積電供應鏈報告"})).total,EXPAND+3);
  assert.equal((await query({query:"銅"})).total,1);
  assert.equal((await query({query:"金益鼎",date_from:"2026-12-22"})).total,1);
  assert.match((await reader().document({id:"sheet:s2",section:"original"})).data.text,/金益鼎/);
  assert.match((await reader().document({id:"broker:x",section:"original"})).data.text,/廢料/);
  reads.length=0;
  const miss=await query({query:"不存在的關鍵詞"});
  assert.equal(miss.total,0); assert.equal(miss.full_text_index.checked_originals,0);
  assert.ok(!reads.some(x=>x.includes("shards/")));
});
test("changed source, stale index, missing bucket, missing original",async()=>{
  const {query,kv,reader,reads}=await fixture();
  kv.get("pdf-text:index.json").documents.p.source_fingerprint="2";
  kv.get("pdf-text:"+pdf).items=[{id:"p",source_fingerprint:"2",full_text:"新的內容"}];
  assert.equal((await query({query:"新的內容"})).total,1);
  assert.equal((await query({query:"金益鼎"})).total,1);
  kv.set(ROOT+":0:"+part("金益"),new Uint8Array([0]));
  const res=await query({query:"金益鼎"});
  assert.equal(res.full_text_index.mode,"stream"); assert.equal(res.total,1);
  kv.delete(ROOT);
  reads.length=0;
  assert.equal((await query({query:"新的內容",category:"broker"})).total,1);
  assert.ok(!reads.includes("pdf-text:"+sheet));
  kv.delete("pdf-text:"+pdf);
  assert.ok((await reader().search({query:"新的內容"})).missing_sources.length);
});
test("empty keywords, metadata-only and filters preserve fast paths",async()=>{
  const {query,reads}=await fixture();
  assert.equal((await query({query:"未解析",full_text:false})).total,1);
  assert.ok(!reads.includes(ROOT));
  assert.equal((await query({limit:1})).total,EXPAND+7);
  assert.equal((await query({category:"memo",date_to:"2020-01-01"})).total,0);
  assert.ok(!reads.includes(ROOT));
});

test("mixed date separators, long snippets, multi-chunk decoding", async()=>{
  const {query,files,kv}=await fixture();
  files["reports.json"].items[0].date="2026/10/16";
  assert.equal((await query({query:"金益鼎",date_from:"2026-12-01"})).total,1);
  assert.equal((await query({query:"金益鼎"})).results[0].id,"sheet:s2");
  assert.match((await query({ticker:"8390"})).results.find(x=>x.id==="sheet:s2").excerpt,/金益鼎/);
  const {gzipSync,gunzipSync}=await import("node:zlib");
  const key=ROOT+":0:"+part("金益");
  const data=gunzipSync(kv.get(key)).toString();
  const offset=data.indexOf('\n"金益"');
  assert.ok(offset>=0);
  const pad="\n\"A\"\t0".repeat(Math.floor((16384*3-Buffer.byteLength(data.slice(0,offset))%16384-2)/6));
  kv.set(key,gzipSync(pad+data));
  kv.get(ROOT).parts[part("金益")]=await engine.digest(kv.get(key));
  const page=await query({query:"金益鼎"});
  assert.equal(page.total,2); assert.equal(page.full_text_index.mode,"indexed");
});

test("verified hits reuse their originals and release bulk data", async()=>{
  const {reader,reads}=await fixture();
  const session=reader();
  const res=await session.search({query:"金益鼎"});
  assert.equal(res.data.total,2);
  assert.ok(!session.cache.has("reports.json"));
  assert.ok(!session.cache.has("research_ai_render.json"));
  assert.equal(reads.filter(s=>s==="pdf-text:"+sheet).length,1);
  assert.equal(reads.filter(s=>s==="pdf-text:"+pdf).length,1);
  assert.equal(res.data.results[0].has_saved_ai_analysis,true);
  assert.equal((await session.document({id:res.data.results[0].id})).data.has_original_text,true);
});

test("internal query worker separates lanes, keeps per-request state and denies non-read methods",async()=>{
  const {kv,files}=await fixture();
  const originalFetch=globalThis.fetch;
  const lanes=new Map();
  let active=0,maxActive=0;
  globalThis.fetch=async url=>{
    active++; maxActive=Math.max(maxActive,active);
    const file=new URL(url).pathname.split("/data/")[1];
    await new Promise(resolve=>setTimeout(resolve,3));
    active--;
    return Response.json(files[file]||null,{status:files[file]?200:404});
  };
  const env={OAUTH_KV:{get:async(k,t)=>{
    const v=kv.get(k);
    return !v ? null : t==="json"?v:t==="arrayBuffer"?new Uint8Array(v).buffer:JSON.stringify(v);
  }}};
  const binding={idFromName:x=>x,get:id=>{
    if(!lanes.has(id))lanes.set(id,new ResearchReader({},env));
    return {fetch:(url,opts)=>lanes.get(id).fetch(new Request(url,opts))};
  }};
  try {
    const requests=await Promise.all(["金益鼎","台積電","無此報告"].map(query=>runRead(binding,"search",{query})));
    assert.deepEqual(requests.map(v=>v.data.total),[2,EXPAND+3,0]);
    assert.ok(maxActive<=5);
    const doc=await runRead(binding,"fetch",{id:requests[0].data.results[0].id,section:"original"});
    assert.ok(doc.data.text.includes("金益鼎"));
    assert.equal(lanes.size,2);
    await assert.rejects(runRead(binding,"delete",{}));
    await assert.rejects(runRead(binding,"fetch",{id:"invalid"}),/Unknown document/);
    assert.equal((await runRead(binding,"search",{query:"金益鼎",full_text:false})).data.total,0);
  } finally {globalThis.fetch=originalFetch;}
});
