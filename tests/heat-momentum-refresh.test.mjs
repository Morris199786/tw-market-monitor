import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {test} from "node:test";
import assert from "node:assert/strict";
import {setImmediate as tick} from "node:timers/promises";

const script = readFileSync(new URL("../index.html",import.meta.url),"utf8")
  .split('<script id="heat-momentum-script">')[1].split("</script>")[0];
const day = "2026-12-29", prev = "2026-12-28";
function trend(as_of_date, name, preview=false) {
  const returns_by_period = Object.fromEntries([5,10,20].map(n=>[n,Array(n).fill(10)]));
  const model = {model:"M7",as_of_date};
  const stocks = {"5388":{name,sectors:["網通"],returns_by_period,
    strength:{eligible:true,score:95.3,vc_p2:{eligible:true}}}};
  return {as_of_date,price_mode:preview?"intraday_preview":"completed_close",
    updated_at:as_of_date+"T16:14+08:00",captured_at:preview?as_of_date+"T13:21+08:00":undefined,
    stocks,margin_stocks:stocks,benchmark:{returns_by_period},strength_model:model,
    margin_strength_model:{...model,model:"VC-P2",ready:true}};
}

async function ui(preview=null,initial={}) {
  const nodes = {};
  class Element extends EventTarget {
    classList = new class extends Set {remove(name){this.delete(name)} contains(name){return this.has(name)}}();
    setAttribute(){}
    set innerHTML(value){this.html=value;for(const id of ["hmRules","hmSector","hmSort"])nodes[id]=new Element()}
    get innerHTML(){return this.html}
    querySelectorAll(){return []}
    appendChild(b){nodes[b.id] = b}
    fire(event,value){this.value=value;this.dispatchEvent(new Event(event))}
  }
  for (const id of ["heat","heatMomentum","heatPvSwitch","hmRules","hmSector","hmSort"])nodes[id]=new Element();
  nodes.heat.classList.add("active");
  const document = Object.assign(new Element(),{
    getElementById:id=>nodes[id],createElement:()=>new Element()
  });
  const data={close:trend(prev,"舊名單"),status:prev,checks:0,loads:0,...initial};
  const window=Object.assign(new Element(),{
    async J(path){
      if(path.endsWith("/heatmap.json"))return {sectors:[{name:"網通",stocks:[{ticker:"5388",name:"中磊"}]}]};
      if(path.endsWith("/strength_preview.json"))return preview;
      if(path.endsWith("/vcp2_top5.json"))return data.widget;
      assert.equal(path,"./data/stock_trend.json");
      data.loads++;
      return data.close;
    }
  });
  let poll;
  runInNewContext(script,{
    window,document,MutationObserver:class {observe(){}},
    Date:class extends Date {constructor(){super("2026-12-29T08:16:00Z")}},
    setInterval(fn,ms){assert.equal(ms,60000);poll=fn},
    async fetch(path,opts){
      assert.match(path,/stock_trend_status\.json\?v=/);
      assert.equal(opts.cache,"no-store");
      data.checks++;
      return {ok:true,json:async()=>({ok:true,as_of_date:data.status,price_mode:"completed_close"})};
    }
  });
  nodes.heatMomentumTab.fire("click");
  await tick();
  nodes.hmSort.fire("change","margin");
  nodes.hmSector.fire("change","網通");
  return {data,nodes,document,window,poll,html:()=>nodes.heatMomentum.innerHTML};
}

test("visible minute check only reloads when close advances, preserving selections",async()=>{
  const {data,poll,html}=await ui();
  assert.match(html(),/舊名單/);
  await poll();
  assert.equal(data.loads,1);
  data.status=day;
  data.close=trend(day,"新名單");
  await Promise.all([poll(),poll()]);
  assert.equal(data.loads,2);
  assert.match(html(),/新名單/);
  assert.match(html(),/2026-12-29 收盤正式/);
  assert.match(html(),/value="網通" selected/);
  assert.match(html(),/value="margin" selected/);
  assert.match(html(),/aria-sort="descending">強度 ↓/);
});
test("hidden tabs and inactive heat pages do not poll, resume checks immediately",async()=>{
  const {nodes,document,data,poll,html}=await ui();
  data.status=day;
  data.close=trend(day,"新名單");
  document.hidden=true;
  await poll();
  document.hidden=false;
  nodes.heat.classList.delete("active");
  await poll();
  assert.equal(data.checks,0);
  nodes.heat.classList.add("active");
  document.fire("visibilitychange");
  await tick();
  assert.match(html(),/新名單/);
});
test("formal close replaces same-day preview and survives stale, broken or unready data",async()=>{
  const {data,window,html}=await ui(trend(day,"預覽",true));
  assert.match(html(),/盤中暫定/);
  data.status=day;
  data.close=trend(day,"新名單");
  window.fire("pageshow");
  await tick();
  assert.match(html(),/新名單/);
  const unready=trend(day,"未產出");
  unready.margin_strength_model.ready=false;
  for(const bad of [trend(prev,"舊名單"),{},unready,{...trend(day,"舊版"),updated_at:day+"T15:14+08:00"}]){
    data.close=bad;
    window.fire("heatmap:data-updated");
    await tick();
    assert.match(html(),/新名單/);
    assert.match(html(),/2026-12-29 收盤正式/);
  }
});

const fallback = readFileSync(new URL("../assets/official_strength.js",import.meta.url),"utf8");
const status={ok:true,price_mode:"completed_close",as_of_date:day,expected_as_of_date:day};
function published(){
  const t=trend(day,"最新名單");
  t.dates_by_period=Object.fromEntries([5,10,20].map(n=>[n,[day]]));
  Object.assign(t.margin_strength_model,{pool:"D500+heatmap",holding_rank_version:"R-full-v1",universe:1,valid:1,eligible:1});
  return t;
}
function install(window,fetch){
  runInNewContext(fallback,{window,fetch,setTimeout,clearTimeout,AbortController});
}
test("Pages still serves yesterday, fallback upgrades the open page without leaking user data", async()=>{
  const {window,html,poll}=await ui(trend(day,"盤中",true));
  let calls=[];
  install(window,async (url,opts)=>{
    calls.push([new URL(url),opts]);
    return {ok:true,json:async()=>url.includes("_status")?status:published()};
  });
  await poll();
  assert.match(html(),/2026-12-29 收盤正式/);
  assert.match(html(),/最新名單/);
  window.fire("heatmap:data-updated");
  await tick();
  assert.match(html(),/最新名單/);
  assert.equal(calls.length,2);
  for(const [url,opts] of calls){
    assert.equal(url.origin,"https://raw.githubusercontent.com");
    assert.equal(opts.credentials,"omit");
    assert.equal(opts.referrerPolicy,"no-referrer");
    assert.equal(opts.redirect,"error");
  }
});
test("invalid or delayed upstream cannot displace last usable close", async()=>{
  const local=trend(prev,"舊名單");
  for (const change of [
    s=>s.ok=false, s=>s.expected_as_of_date=prev, s=>s.as_of_date="2027-01-01",
    (_,t)=>t.price_mode="intraday_preview", (_,t)=>t.as_of_date=prev,
    (_,t)=>t.margin_strength_model.ready=false, (_,t)=>t.margin_stocks={},
    (_,t)=>delete t.margin_stocks["5388"].strength.vc_p2, ()=>{throw Error("offline")}
  ]){
    const window={},s={...status},t=published();
    install(window,async url=>{
      if(url.includes("_status"))change(s,t);
      return {ok:true,json:async()=>url.includes("_status")?s:t};
    });
    assert.equal(await window.latestOfficialStrength(local,day),local);
  }
});
test("no remote request for a current local close",async()=>{
  const window={},local=published();
  let calls=0;
  install(window,async()=>{calls++});
  assert.equal(await window.latestOfficialStrength(local,day),local);
  assert.equal(calls,0);
});

function pendingClose() {
  const close=trend(day,"現金排名");
  close.margin_stocks={};
  Object.assign(close.margin_strength_model,{ready:false,error:"D500 annual membership unavailable: 2027"});
  return close;
}
const widget={model:"VC-P2",pool_year:2026,as_of_date:day,provisional:true,
  top5:Array.from({length:5},(_,i)=>({rank:i+1,stock_name:"試算股"+i,ticker:String(2000+i),score:95-i}))};
test("year-end margin wait shows only matching temporary picks, then switches to official close",async()=>{
  const {data,nodes,html,poll}=await ui(null,{close:pendingClose(),status:day,widget});
  assert.match(html(),/等待 2027 年股票池/);
  assert.match(html(),/暫用 2026 年股票池/);
  assert.match(html(),/2004 試算股4/);
  assert.doesNotMatch(html(),/0 \/ 0 檔|收盤正式/);
  nodes.hmSort.fire("change","cash");
  assert.doesNotMatch(html(),/試算股|等待 2027/);
  nodes.hmSort.fire("change","margin");
  data.close=trend(day,"正式股票");
  await poll();
  assert.match(html(),/正式股票/);
  assert.match(html(),/收盤正式/);
  assert.doesNotMatch(html(),/試算股|2026 年股票池/);
});
test("an unavailable margin pool never displays a fake zero or stale widget",async()=>{
  for(const patch of [null,{as_of_date:prev},{pool_year:2025},{provisional:false},
                      {top5:[]},{top5:Array(5).fill(widget.top5[0])},{model:"M7"}]){
    const {html}=await ui(null,{close:pendingClose(),widget:patch&&{...widget,...patch}});
    assert.match(html(),/正式排名待更新/);
    assert.doesNotMatch(html(),/試算股|Top 0|收盤正式/);
  }
});
