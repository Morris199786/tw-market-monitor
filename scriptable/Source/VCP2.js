// Variables used by Scriptable.
// icon-color: deep-blue; icon-glyph: list-ol;
// VCP2 前五名 • 小型 • 1.0
// 加入主畫面時選本腳本，不用填參數。點小工具可立即重抓並預覽。
// 資料僅來自公開市場快照，不讀個人帳戶、持倉或交易策略。
// 參數 1320 可單獨保留當天的明日預測，留空則在正式收盤更新後切回收盤名單。
const small = true, file = "vcp2_top5.json"
function validate(d) {
  return Array.isArray(d.top5) && d.top5.length <= 5 &&
    new Set(d.top5.map(x=>x.ticker)).size === d.top5.length &&
    d.top5.every((x,i)=>x.rank===i+1 && /^\d{4,6}[A-Z]?$/.test(x.ticker) &&
      typeof x.name==="string" && !!x.name.trim() && finite(x.score) && x.score>=0 && x.score<=100)
}
function draw(d) {
  const parts = d.as_of_date.split("-")
  label("VCP2",18.5,17.8,51,14.9,colors.yellow,true)
  label(Number(parts[1])+"月"+Number(parts[2])+"日",65,17.8,75,14.7,colors.muted,false,true)
  if (!d.top5.length) label("今日無符合個股",18.5,66,128,13,colors.muted)
  d.top5.forEach((row,i)=>{
    const y=41.2+i*19.3
    label(row.rank,18.5,y,13,13.2,colors.yellow,true)
    label(row.ticker,35.5,y,40,Math.min(13.2,62/row.ticker.length),colors.muted)
    const units=Array.from(row.name).reduce((n,c)=>n+(/^[ -~]$/.test(c)?0.65:1),0)
    const size=Math.min(13.2,67/units)
    label(row.name,76,y+(13.2-size)*0.56,71,size,colors.text,true)
  })
}

// Optional widget parameter "1320" keeps the preview visible after the close.
const previewOnly = String(args.widgetParameter || args.queryParameters?.mode || "").trim() === "1320"
const previewKey = "vcp2_top5_1320.json"
const previewURL = "https://m7-personal.morris860910.workers.dev/api/" + previewKey
function validPreview(d, day) {
  if (!d || d.as_of_date !== day || d.price_mode !== "intraday_preview" ||
      d.status !== "ok" || d.model !== "VC-P2" || !validate(d) ||
      !Number.isInteger(d.universe) || d.universe<=0 || !Number.isInteger(d.covered) ||
      d.covered < 0.95*d.universe || d.covered>d.universe || d.top5.length>d.covered) return false
  const next=d.next_trading_day
  if(!/^\d{4}-\d{2}-\d{2}$/.test(next) || next<=day || !finite(Date.parse(next)) ||
     new Date(next+"T00:00:00Z").toISOString().slice(0,10)!==next) return false
  const at = Date.parse(d.updated_at)
  const start = Date.parse(day+"T13:20:00+08:00")
  if (!finite(at) || at<start-60000 || at>=start+120000 || at>Date.now() ||
      !d.updated_at.startsWith(day+"T") || !d.updated_at.endsWith("+08:00")) return false
  return d.top5.every(row => {
    const stamp=Date.parse(row.quote_time)
    return row.price===row.close && finite(row.price) && row.price>0 &&
      stamp>=start-1200000 && stamp<=at && at-stamp<=1200000
  })
}
async function forecast(day) {
  const path=fm.joinPath(fm.libraryDirectory(),"twmarket-v1-"+previewKey)
  let cached
  try {
    if(fm.fileExists(path)) cached=JSON.parse(fm.readString(path))
    if(!validPreview(cached,day))cached=null
  } catch(_){cached=null}
  const direct=async()=>{
    const r=new Request(previewURL)
    r.headers={"User-Agent":"tw-market-monitor/1.0 (+https://github.com/Morris199786/tw-market-monitor)","Cache-Control":"no-cache","Accept":"application/json"}
    r.timeoutInterval=3
    const v=await r.loadJSON()
    if (r.response && r.response.statusCode!==200) return null
    return v
  }
  // Read the public Worker and the independent GitHub mirror in parallel.
  const attempts=await Promise.all([direct().catch(()=>null),readJSON(previewKey,false,3).catch(()=>null)])
  const found=attempts.find(d=>{try{return validPreview(d,day)}catch(_){return false}})
  if (found && !cached) {try{fm.writeString(path,JSON.stringify(found))}catch(_){}}
  return {data:cached||found, offline:!!cached&&!found}
}
function drawPreview(d) {
  label("VCP2",14,11.8,52,14,colors.yellow,true)
  label("明日預測",65,12,80,13.4,colors.yellow,true,true)
  label(d.updated_at.slice(11,19)+" 盤中 → "+d.next_trading_day.slice(5).replace("-","/"),14,31,134,10.6,"#C6CEDE")
  if(!d.top5.length)label("當下無符合個股",14,75,130,13,colors.text)
  d.top5.forEach((row,i)=>{
    const y=50+i*18.2
    const px=String(row.price)
    label(row.rank,14,y,9.5,11.5,colors.yellow,true)
    label(row.ticker,25,y,31,Math.min(11.4,48/row.ticker.length),colors.muted)
    const units=Array.from(row.name).reduce((n,c)=>n+(/^[ -~]$/.test(c)?0.62:1),0)
    const size=Math.min(11.8,52/units)
    label(row.name,57,y+(11.8-size)*0.6,54,size,colors.text,true)
    label(px,111,y,35.5,Math.min(11.2,55/px.length),colors.text,true,true)
  })
}
async function renderRanking() {
  const now=taipei(), day=now.slice(0,10), clock=now.slice(11,16)
  const active=clock>="13:20" && new Date(now).getUTCDay()%6!==0
  const [final,pred]=await Promise.all([previewOnly?null:loadLatest(),active?forecast(day):null])
  if(final?.data?.as_of_date===day){draw(final.data);return final}
  if(pred?.data){drawPreview(pred.data);return pred}
  const status=clock<"13:20"?"等待 13:20":clock<"13:22"?"13:20 取價中":"13:20 無有效預測"
  if (final?.data) {
    draw(final.data)
    if(active)label(status+" · 上次收盤",15,138,131,9,colors.yellow)
    return final
  }
  if(!previewOnly){empty();return {data:null}}
  label("VCP2",15,17,50,14,colors.yellow,true)
  label("明日預測",68,17,76,13.3,colors.yellow,true,true)
  label(day.slice(5).replace("-","/")+"  盤中",15,49,130,11,colors.muted)
  label(active?status:clock<"13:20"?status:"今日無盤中預測",15,74,132,13.4,colors.text,true)
  label("點一下重新整理",15,114,128,11,colors.muted)
  return {data:null}
}

const repo = "Morris199786/tw-market-monitor"
const taipei = () => new Date(Date.now() + 8 * 3600000).toISOString()
const finite = x => typeof x === "number" && Number.isFinite(x)
const validDay = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)
  && d <= taipei().slice(0,10) && new Date(d+"T00:00:00Z").toISOString().slice(0,10) === d
const colors = {yellow:"#FFCC58", red:"#FF737B", green:"#56DF99", text:"#F3F5FE", muted:"#A9AFC1"}
const fm = FileManager.local()
const cache = fm.joinPath(fm.libraryDirectory(), "twmarket-v1-" + file)
const width = small ? 160 : 340
const ctx = new DrawContext()
ctx.size = new Size(width,160)
ctx.opaque = true
ctx.respectScreenScale = true

// Public snapshots only. An independent origin is used if the raw CDN is behind.
async function readJSON(path, api, seconds) {
  const target = api
    ? "https://api.github.com/repos/"+repo+"/contents/data/"+path+"?ref=main&t="
    : "https://raw.githubusercontent.com/"+repo+"/main/data/"+path+"?t="
  const r = new Request(target + Date.now())
  r.timeoutInterval = seconds
  r.headers = {"Cache-Control":"no-cache", "Accept":api ? "application/vnd.github.raw+json" : "application/json"}
  const data = await r.loadJSON()
  if (r.response && r.response.statusCode !== 200) throw Error("HTTP "+r.response.statusCode)
  return data
}
function checked(data) {
  try { return data && validDay(data.as_of_date) && finite(Date.parse(data.updated_at)) &&
      (!small || !data.price_mode || data.price_mode==="completed_close") && validate(data) ? data : null }
  catch (_) { return null }
}
function newer(a,b) {
  if (!a || !b) return a || b
  if (a.as_of_date !== b.as_of_date) return a.as_of_date > b.as_of_date ? a : b
  return Date.parse(a.updated_at) > Date.parse(b.updated_at) ? a : b
}
async function loadLatest() {
  let old = null, remote = null
  try { if (fm.fileExists(cache)) old = checked(JSON.parse(fm.readString(cache))) } catch (_) {}
  try { remote = checked(await readJSON(file,false,4)) } catch (_) {}
  const now = taipei(), hour = Number(now.slice(11,13))
  const due = hour >= 13 && hour < 24 && new Date(now).getUTCDay() % 6 !== 0
  if (!remote || !config.runsInWidget || (due && remote.as_of_date < now.slice(0,10)) ||
      (old && newer(old,remote) === old)) {
    try { remote = newer(remote,checked(await readJSON(file,true,4))) } catch (_) {}
  }
  const data = newer(old,remote)
  if (data && data === remote) {
    // Another run might have finished while this one was waiting for the network.
    try {
      const current = fm.fileExists(cache) ? checked(JSON.parse(fm.readString(cache))) : null
      if (current && newer(current,data) === current) return {data:current,offline:true}
      fm.writeString(cache,JSON.stringify(data))
    } catch (_) {}
  }
  return {data,offline:!!data && data !== remote}
}
function background() {
  const stops = [[0,29,27,46],[0.48,15,23,46],[1,13,23,49]]
  for(let i=0;i<160;i++){
    const p=i/159, j=p<stops[1][0]?0:1, a=stops[j], b=stops[j+1], k=(p-a[0])/(b[0]-a[0])
    const hex=[1,2,3].map(n=>Math.round(a[n]+(b[n]-a[n])*k).toString(16).padStart(2,"0")).join("")
    ctx.setFillColor(new Color("#"+hex))
    ctx.fillRect(new Rect(0,i,width,1.1))
  }
}
function label(str,x,y,w,size,color,bold=false,right=false) {
  ctx.setFont(bold ? Font.boldSystemFont(size) : Font.systemFont(size))
  ctx.setTextColor(new Color(color))
  if (right) ctx.setTextAlignedRight()
  else ctx.setTextAlignedLeft()
  ctx.drawTextInRect(String(str),new Rect(x,y,w,size*1.48))
}
function dot(x,y,r,color,alpha=1) {
  ctx.setFillColor(new Color(color,alpha))
  ctx.fillEllipse(new Rect(x-r,y-r,2*r,2*r))
}
function empty() {
  label(small?"VCP2":"台股大盤監控",18,19,width-36,14,colors.yellow,true)
  label("等待完整資料",18,64,width-36,15,colors.text,true)
  label("點一下重新整理",18,92,width-36,11.5,colors.muted)
}

background()
const result = small ? await renderRanking() : await loadLatest()
if (!small) {
  if (result.data) draw(result.data)
  else empty()
}
if (result.offline) dot(small?9.5:274,small?26:35,1.75,"#FF995A")
const widget = new ListWidget()
widget.setPadding(0,0,0,0)
widget.backgroundImage = ctx.getImage()
const url = URLScheme.forRunningScript()
widget.url = small && previewOnly ? url+(url.includes("?")?"&":"?")+"mode=1320" : url
// WidgetKit decides the exact wake time. A tap runs this script on demand.
const hour = Number(taipei().slice(11,13))
const minutes = result.offline || !result.data || hour >= 13 || hour < 1 ? 5 : 15
let next = Date.now()+minutes*60000
if(small){
  const release=Date.parse(taipei().slice(0,10)+"T13:20:00+08:00")
  for(const offset of [5000,70000,145000]){
    const at=release+offset
    if(at>Date.now()) next=Math.min(next,at)
  }
}
widget.refreshAfterDate = new Date(next)
Script.setWidget(widget)
if (!config.runsInWidget) {
  if (small) await widget.presentSmall()
  else await widget.presentMedium()
}
Script.complete()
