// Exact substring search for the read-only MCP. Index only immutable original
// text. Company metadata, broker analysis and rendered AI stay live at query time.
export const ROOT = "mcp-search:prefix-v1";
export const PARTS = 64;
export const EXPAND = 64;
export const DEPTH = 6;
export const canonical = v => String(v ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
export function flatten(v) {
  return typeof v === "string" ? v : Array.isArray(v) ? v.map(flatten).join("\n") :
    v && typeof v === "object" ? Object.entries(v).map(([k,x]) => k + ": " + flatten(x)).join("\n") :
    v == null ? "" : String(v);
}
export function part(term) {
  return (term.charCodeAt(0) * 31 + (term.charCodeAt(1) || 0)) % PARTS;
}
export function pdfRevision(m) {
  return JSON.stringify([m.source_fingerprint, m.extracted_at, m.characters, m.extractor_version]);
}
export function originals(d) {
  const a = [];
  if (d.sheet_file) a.push({key:d.id, rev:d.sheet_file, path:"business_report_text/"+d.sheet_file});
  else if (d.source_path.startsWith("research_shards/"))
    a.push({key:d.id, rev:d.source_path, path:d.source_path});
  if (d.text_info?.characters > 0) a.push({key:"pdf:"+d.text_id, rev:pdfRevision(d.text_info), path:d.text_info.file, pdf:true});
  return a;
}

export async function digest(buffer) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",buffer));
  return Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("");
}

// A short posting is only a candidate when its prefix is shorter than the
// keyword. Verify these candidates against the original, including stale rows.
async function lookup(kv, terms) {
  const head = await kv.get(ROOT, "json");
  if (head?.schema !== 1 || !head.docs || !head.parts || ![0,1,2].includes(head.slot))
    throw Error("index unavailable");
  const buckets = new Map(), found = new Map();
  for (const term of new Set(terms)) {
    if (!term) continue;
    const n = part(term);
    if (!buckets.has(n)) buckets.set(n, []);
    buckets.get(n).push(term);
  }
  // Limit peak memory even for unusually long multi-word queries.
  const pending = Array.from(buckets);
  async function read() {
    while (pending.length) {
      const [n, keys] = pending.pop();
      const bytes = await kv.get(ROOT+":"+head.slot+":"+n,"arrayBuffer");
      if (!bytes || await digest(bytes) !== head.parts[n]) throw Error("index in transit");
      const stream = new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"));
      // Scan complete posting lines as they arrive. A decoded bucket can be
      // tens of MB in UTF-16, so never buffer multiple decompressed tables.
      const needles = new Map();
      for (const term of keys) {
        for (let len=Math.min(2,term.length);len<=Math.min(DEPTH,term.length);len++) {
          const tag = "\n"+JSON.stringify(term.slice(0,len))+"\t";
          needles.set(tag,null);
        }
      }
      const reader=stream.getReader(), decoder=new TextDecoder();
      let tail="";
      while (true) {
        const {value,done}=await reader.read();
        const chunk=tail+decoder.decode(value,{stream:!done});
        const last=chunk.lastIndexOf("\n");
        if(last>0) {
          for (const [tag,found] of needles) {
            if(found) continue;
            const start=chunk.indexOf(tag);
            if(start<0 || start>=last) continue;
            const end=chunk.indexOf("\n",start+1);
            needles.set(tag,chunk.slice(start+tag.length,end).split(",").map(Number));
          }
          tail=chunk.slice(last);
        } else tail=chunk;
        if (done) break;
      }
      if(tail!=="\n") throw Error("incomplete index");
      for (const term of keys) {
        let len = Math.min(2,term.length);
        while (true) {
          const tag = "\n"+JSON.stringify(term.slice(0,len))+"\t";
          const hits=needles.get(tag)||[];
          if (len < term.length && len < DEPTH && hits.length > EXPAND) { len++; continue; }
          found.set(term,{hits:new Set(hits),exact:len===term.length});
          break;
        }
      }
    }
  }
  await Promise.all([read(),read()]);
  return {head,found};
}

// Read only the necessary shards, group repeated references, and never keep
// a parsed shard in the request cache while moving to the next batch.
async function visit(reader, tasks, visitRow) {
  const groups = new Map();
  for (const task of tasks) {
    if (!groups.has(task.ref.path)) groups.set(task.ref.path,[]);
    groups.get(task.ref.path).push(task);
  }
  async function group([path, batch]) {
    const data = await reader.optional(path);
    reader.cache.delete(path);
    if (!data) return;
    const items = new Map((data.items || []).map(x=>[x.id,x]));
    for (const task of batch) {
      const {d,ref} = task;
      const r = items.get(ref.pdf ? d.text_id : d.source_id);
      if (!r || (ref.pdf && r.source_fingerprint !== d.text_info.source_fingerprint)) {
        reader.errors.push({path,message:"Original changed or missing. Retry the search."});
        continue;
      }
      visitRow(task,r);
    }
  }
  const privateFiles = [];
  for (const entry of groups) {
    if (entry[0].startsWith("business_report_text/")) privateFiles.push(entry);
    else await group(entry);
  }
  for(let i=0;i<privateFiles.length;i+=2) await Promise.all(privateFiles.slice(i,i+2).map(group));
}

// Retain only match flags and a small snippet before loading the next
// large source. Do not keep broker reports, rendered AI and originals
// in memory together.
function consider(row,text,priority,terms,hay) {
  if (!text || row.score<=priority) return;
  let at = terms.length ? text.indexOf(terms[0]) : 0;
  if (at<0 && (hay===undefined || hay.includes(terms[0]))) {
    const compact = text.normalize("NFKC").replace(/\s+/g," ").trim();
    const folded = compact.toLowerCase();
    at = folded.indexOf(terms[0]);
    if(at>=0) text = compact.length===folded.length ? compact : folded;
  }
  const score = priority + (at < 0 ? 10 : 0);
  if (row.score<=score) return;
  row.score=score;
  const snippet=text.slice(Math.max(0,at-100),Math.max(0,at-100)+650);
  row.excerpt=new TextDecoder().decode(new TextEncoder().encode(snippet));
}
function scan(s,text,priority,ctx) {
  if(!text) return;
  const hay=canonical(text);
  for (const q of s.need) if(hay.includes(q)) s.need.delete(q);
  if(!s.ticker && ((ctx.company && hay.includes(ctx.company)) || ctx.codePattern.test(text))) s.ticker=true;
  consider(s.d,text,priority,ctx.snippet,hay);
}

async function liveFields(reader,states,ctx) {
  for (const s of states) {
    const d=s.d;
    if (!d.sheet_file && !d.source_path.startsWith("research_shards/")) scan(s,flatten(d.parsed),0,ctx);
    d.hasParsedAnalysis=!!(d.parsed?.detail || d.parsed?.research_sections);
    d.parsed=null;
  }
  const rendered=await reader.optional("research_ai_render.json");
  reader.cache.delete("research_ai_render.json");
  for (const s of states) {
    const content=rendered?.items?.[s.d.source_id]?.content;
    s.d.analysis=!!content;
    if(content) scan(s,flatten(content),1,ctx);
  }
}

export async function searchOriginals(reader, docs, terms, ticker, company, codePattern) {
  if (!docs.length || (!terms.length && !ticker)) return {docs};
  const ctx={company,codePattern,snippet:terms.length?terms:[company||ticker]};
  const states=docs.map(d=>{
    const subject=canonical([d.title,d.company,d.ticker,d.broker].join(" "));
    return {d,need:new Set(terms.filter(q=>!subject.includes(q))),ticker:!ticker || ticker===d.ticker};
  });
  await liveFields(reader,states,ctx);
  const probes = [...new Set([...terms,company,canonical(ticker)].filter(Boolean))];
  const suffix = q=>q.length>2 ? q.slice(-2) : q;
  let index;
  for(let attempt=0;attempt<2;attempt++) {
    try { index = await lookup(reader.textStore, probes.concat(probes.map(suffix))); break; }
    catch { /* Retry a transient KV read before scanning the originals. */ }
  }
  const tasks=[];
  let dirty=0;
  for (const state of states) {
    const d=state.d;
    for (const ref of originals(d)) {
      if (!state.need.size && state.ticker) break;
      const entry = index?.head.docs[ref.key];
      if (!entry || entry[1] !== ref.rev) { dirty++; tasks.push({state,d,ref}); continue; }
      const id = entry[0];
      function match(q) {
        const list = index.found.get(q);
        if (!list.hits.has(id) || !index.found.get(suffix(q)).hits.has(id)) return 0;
        return list.exact ? 2 : 1;
      }
      let verify = false;
      for (const q of state.need) {
        const m = match(q);
        if (m===2) state.need.delete(q);
        if (m===1) verify = true;
      }
      if (!state.ticker) {
        const name = company ? match(company) : 0;
        if (name===2) state.ticker=true;
        else if (name || match(canonical(ticker))) verify=true;
      }
      if (verify) tasks.push({state,d,ref});
    }
  }
  const pending = tasks.filter(({state:s})=>s.need.size || !s.ticker);
  await visit(reader,pending,({state:s,ref},r)=>{
    const text = ref.pdf ? r.full_text || "" : flatten(r);
    scan(s,text,ref.pdf?2:0,ctx);
    record(s.d,ref,r);
  });
  return {docs:states.filter(s=>!s.need.size && s.ticker).map(s=>s.d),
    stats:{mode:index?"indexed":"stream",generation:index?.head.built_at || null,
      checked_originals:pending.length,unindexed_originals:dirty}};
}
function record(d,ref,r) {
  if (ref.pdf) d.verifiedPDF=true;
  else d.raw={full_text:!!(r.full_text || r.full_text_2 || r.full_text_3),ai_research:!!r.ai_research};
}

export async function fillPage(reader,rows,terms) {
  if (!rows.length) return;
  const unfiltered=rows.some(x=>x.d.analysis===undefined);
  const rendered=unfiltered ? await reader.optional("research_ai_render.json") : null;
  const tasks=[];
  for(const {d} of rows) {
    const refs=originals(d);
    if (unfiltered) {
      d.analysis=rendered?.items?.[d.source_id]?.content || null;
      if(!refs.some(x=>!x.pdf)) consider(d,flatten(d.parsed),0,terms);
      if(d.analysis) consider(d,flatten(d.analysis),1,terms);
    }
    for (const ref of refs) {
      if(ref.pdf ? (d.verifiedPDF || d.score<=1) : d.raw) continue;
      tasks.push({d,ref});
    }
  }
  await visit(reader,tasks,({d,ref},r)=>{
    record(d,ref,r);
    consider(d,ref.pdf?r.full_text:flatten(r),ref.pdf?2:0,terms);
  });
  for(const row of rows) row.excerpt=row.d.excerpt;
}
