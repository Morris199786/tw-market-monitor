// Variables used by Scriptable.
// icon-color: deep-blue; icon-glyph: chart-line;
// 台股大盤監控 • 中型 • 1.0
// 加入主畫面時選本腳本，不用填參數。點小工具可立即重抓並預覽。
// 資料僅來自公開市場快照，不讀個人帳戶、持倉或交易策略。
const small = false, file = "tw_widget.json"
const lightColors = ["#56DF99","#FFCC58","#FF9751","#FF737B"]
function validate(d) {
  const a=d.days, r=d.risk
  if (!Array.isArray(a) || a.length < 2 || !r || r.date !== d.as_of_date ||
      !finite(r.score) || r.score<0 || r.score>100 || !finite(r.chg1) ||
      r.futures_ready !== true || !Number.isInteger(r.level) || !lightColors[r.level] ||
      !a.every((v,i)=>validDay(v.date)&&(!i||a[i-1].date<v.date))) return false
  const last=a[a.length-1], prev=a[a.length-2]
  return last.date===d.as_of_date && [prev.maintenance_ratio,last.maintenance_ratio,
    last.margin_change_yi,last.foreign_spot_yi,last.futures_net,last.futures_change].every(finite)
}
function num(v,digits=0,sign=true) {
  const p=Math.abs(v).toFixed(digits).split(".")
  p[0]=p[0].replace(/\B(?=(\d{3})+(?!\d))/g,",")
  return (Number(p.join("."))===0?"":v<0?"-":sign?"+":"")+p.join(".")
}
function movement(v) { return v>0?colors.red:v<0?colors.green:colors.muted }
function stroke(points,color,width) {
  const path=new Path()
  points.forEach(([x,y],i)=>i?path.addLine(new Point(x,y)):path.move(new Point(x,y)))
  ctx.addPath(path)
  ctx.setStrokeColor(new Color(color))
  ctx.setLineWidth(width)
  ctx.strokePath()
}
function refreshIcon() {
  const points=[]
  for(let i=0;i<=35;i++){
    const a=(42+i*7.85)*Math.PI/180
    points.push([310+6.4*Math.cos(a),35.2+6.4*Math.sin(a)])
  }
  stroke(points,colors.muted,1.2)
  stroke([[316.1,28.3],[316.1,33],[311.4,33]],colors.muted,1.2)
}
function line(values,x,y,w,h) {
  const real=values.filter(finite)
  if(!real.length) return
  const lo=Math.min(...real),hi=Math.max(...real)
  const points=values.map((v,i)=>finite(v)?[x+i*w/(values.length-1),y+(hi===lo?0.5:(hi-v)/(hi-lo))*h]:null)
  // Smooth between adjacent readings only. Never draw across a missing day.
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i]
    if(!a||!b)continue
    const delta=b[1]-a[1]
    function slope(v){return !v||delta*v<0?0:2*v*delta/(v+delta)}
    const m1=points[i-2]?slope(a[1]-points[i-2][1]):delta
    const m2=points[i+1]?slope(points[i+1][1]-b[1]):delta
    const part=[]
    for(let j=0;j<=6;j++){
      const t=j/6
      part.push([a[0]+(b[0]-a[0])*t,a[1]+(3-2*t)*t*t*delta+t*(1-t)*((1-t)*m1-t*m2)])
    }
    stroke(part,colors.yellow,2.3)
    dot(a[0],a[1],1.15,colors.yellow)
  }
  const end=points[points.length-1]
  if(end){dot(end[0],end[1],5,colors.yellow,0.22);dot(end[0],end[1],2.6,colors.yellow)}
}
function bars(values,x,y,w,h) {
  const high=Math.max(...values.filter(finite).map(Math.abs),0.01)
  const step=w/values.length, radius=Math.min(1.38,step*0.36)
  values.forEach((v,i)=>{
    if(!finite(v)||v===0)return
    const color=movement(v),cx=x+(i+0.5)*step,base=y+h/2
    const len=Math.max(2*radius,Math.abs(v)/high*(h/2-0.5))
    const top=base+(v<0?0:-len)
    ctx.setFillColor(new Color(color))
    ctx.fillRect(new Rect(cx-radius,top+radius,2*radius,Math.max(0.01,len-2*radius)))
    dot(cx,top+radius,radius,color)
    dot(cx,top+len-radius,radius,color)
  })
}
function draw(data) {
  const a=data.days.slice(-10), last=a[a.length-1], risk=data.risk
  const light=lightColors[risk.level]
  const change=Number((last.maintenance_ratio-a[a.length-2].maintenance_ratio).toFixed(2))
  const compact=data.as_of_date.slice(5).replace("-","/")
  const name=["綠燈","黃燈","橘燈","紅燈"][risk.level]
  dot(23.5,35.2,4.8,light)
  const headline=name+" "+num(risk.score,1,false)+" 分"
  label(headline,35,25.3,100,14.2,light,true)
  label(num(risk.chg1,1),risk.score>=100?134:124,27.5,70,12.4,movement(risk.chg1),true)
  label(compact,232,26.8,51,12.8,colors.muted,false,true)
  refreshIcon()
  label("維持率",19,57,43,12.7,colors.muted)
  label(num(change,2)+"pp",62,57.4,63,12.3,movement(change),true)
  label(num(last.maintenance_ratio,2,false)+"%",19,74,101,15.2,colors.text,true)
  line(a.map(t=>t.maintenance_ratio),128,65,30,20)
  label("上市櫃融資",178,57,99,12.7,colors.muted)
  label(num(last.margin_change_yi,1)+" 億",178,74,100,15.2,movement(last.margin_change_yi),true)
  bars(a.map(t=>t.margin_change_yi),281,62,39,27)
  label("外資現貨",19,102,93,12.7,colors.muted)
  label(num(last.foreign_spot_yi,1)+" 億",19,119,102,15.2,movement(last.foreign_spot_yi),true)
  bars(a.map(t=>t.foreign_spot_yi),121,106,40,28)
  label("外資期貨",178,102,54,12.7,colors.muted)
  label(num(last.futures_change),234,102.5,56,12.1,movement(last.futures_change),true)
  label(num(last.futures_net,0,false)+" 口",178,119,104,15.2,colors.text,true)
  line(a.map(t=>t.futures_net),287,122,29,10)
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
