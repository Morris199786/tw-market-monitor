// No network, no third-party scripts. Only locally constructed expressions
// become formulas. All user input (including "=...", "+...") stays literal.
const esc=s=>String(s??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main',rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const col=i=>i<26?String.fromCharCode(65+i):col(Math.floor(i/26)-1)+col(i%26);
const day=d=>Math.round(Date.parse(d)/86400000)+25569;
const sum=rows=>rows.reduce((s,v)=>s+v,0);
export function archive(files){
 const utf=new TextEncoder(),parts=[],index=[];
 const le=(n,size=4)=>Uint8Array.from({length:size},(_,i)=>n>>>(i*8)&255);
 const pair=n=>le(n,2);
 let size=0,central=0;
 for(const [name,body] of Object.entries(files)){
  const path=utf.encode(name),data=utf.encode(body);
  let crc=-1;
  for(const b of data){
   crc^=b;
   for(let j=0;j<8;j++)crc=crc>>>1^(crc&1?0xedb88320:0);
  }
  const fields=[pair(20),pair(0),pair(0),pair(0),pair(33),le(~crc),le(data.length),le(data.length),pair(path.length),pair(0)];
  parts.push(le(0x04034b50),...fields,path,data);
  index.push(le(0x02014b50),pair(20),...fields,le(0),le(0),pair(0),le(size),path);
  central+=46+path.length;
  size+=30+path.length+data.length;
 }
 const count=Object.keys(files).length,output=new Uint8Array(size+central+22);
 let offset=0;
 for(const part of [...parts,...index,le(0x06054b50),le(0),pair(count),pair(count),le(central),le(size),pair(0)]){
  output.set(part,offset);offset+=part.length;
 }
 return output;
}

const styles=[
 // font, fill, number format (0 default, 1 title, 2 column, 3 amount, 4 %, 5 total, 6 date)
 [0,0,0],[1,2,0],[2,3,0],[0,4,164],[0,4,165],[3,5,164],[0,4,166],
 [2,6,0],[2,7,0],[2,8,0],[3,5,0],[0,4,167],[3,5,165],[0,4,0],[0,4,168],[0,4,169],[3,5,169],[0,4,170]
];
function styleXml(){
 const formats=['#,##0.00;[Red](#,##0.00);0.00','0.00%;[Red](0.00%);0.00%','yyyy-mm-dd','#,##0.000','#,##0','#,##0.00000;[Red](#,##0.00000);0.00000','#,##0.00##'];
 return '<styleSheet xmlns="'+main+'"><numFmts count="'+formats.length+'">'+formats.map((f,i)=>'<numFmt numFmtId="'+(164+i)+'" formatCode="'+f+'"/>').join('')+'</numFmts>'+
 '<fonts count="4">'+['17324B','FFFFFF','FFFFFF','005B57'].map((c,i)=>'<font>'+(i?'<b/>':'')+'<sz val="'+(i===1?15:11)+'"/><color rgb="FF'+c+'"/><name val="Microsoft JhengHei"/></font>').join('')+'</fonts>'+
 '<fills count="9"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+
 ['132E45','006F70','F2F7FA','D6EEE9','31557D','63508D','916024'].map(c=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+c+'"/><bgColor indexed="64"/></patternFill></fill>').join('')+
 '</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="'+styles.length+'">'+
 styles.map(([f,b,n])=>'<xf numFmtId="'+n+'" fontId="'+f+'" fillId="'+b+'" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" horizontal="'+(n?'right':f?'center':'left')+'" shrinkToFit="1"/></xf>').join('')+
 '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}

function page(name,widths,freeze=3){
 const rows=new Map(),merges=[],notes=[];
 function put(x,y,value,style=13,formula=''){
  if(value===null||value===undefined)return;
  if(!rows.has(y))rows.set(y,new Map());
  const addr=col(x)+y;
  const body=typeof value==='number'&&Number.isFinite(value)
   ?'>'+(formula?'<f>'+esc(formula)+'</f>':'')+'<v>'+value+'</v>'
   :' t="inlineStr"><is><t xml:space="preserve">'+esc(value)+'</t></is>';
  rows.get(y).set(x,'<c r="'+addr+'" s="'+style+'"'+body+'</c>');
 }
 function line(y,values,style=2,start=0){values.forEach((v,i)=>put(start+i,y,v,style))}
 function banner(x,y,last,value,style=1){
  if(last>x)merges.push(col(x)+y+':'+col(last)+y);
  put(x,y,value,style);
 }
 function xml(){
  const elements=[...rows.keys()].sort((a,b)=>a-b).map(r=>'<row r="'+r+'" ht="'+(r===1?33:23)+'" customHeight="1">'+
    [...rows.get(r).entries()].sort((a,b)=>a[0]-b[0]).map(e=>e[1]).join('')+'</row>').join('');
  const height=rows.size>82||Math.max(...rows.keys())>82?0:1;
  return '<worksheet xmlns="'+main+'" xmlns:r="'+rel+'"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" zoomScale="85" workbookViewId="0"><pane ySplit="'+freeze+'" topLeftCell="A'+(freeze+1)+'" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
   '<sheetFormatPr defaultRowHeight="20"/><cols>'+widths.map((w,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>').join('')+'</cols><sheetData>'+elements+'</sheetData>'+
   (merges.length?'<mergeCells count="'+merges.length+'">'+merges.map(r=>'<mergeCell ref="'+r+'"/>').join('')+'</mergeCells>':'')+
   '<pageMargins left="0.25" right="0.25" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="'+height+'"/>'+
   (notes.length?'<legacyDrawing r:id="rId2"/>':'')+'</worksheet>';
 }
 return {name,put,line,banner,xml,notes};
}

function portfolio(name,book,summary,date,source,daily){
 const w=[21,16,13,20,16,14,20,14,3];
 const widths=[...w,...w,...w.slice(0,8)];widths[16]=21;
 const p=page(name,widths);
 const {put,line,banner}=p;
 if(!book||!summary){banner(0,1,7,'尚無前一交易日資料');return p}
 const base=Object.fromEntries((source?.cells||[]).map(([k,v])=>[k,v]));
 const gs=book.groups,totals=summary.groups;
 const offsets=[0,9,18,0,9],cols=[3,12,21,3,12],letters=[3,6,9,12,15];
 const totalRef=(i,off=0)=>col(cols[i]+off)+(i<3?26:56);
 const categories=new Map(summary.categories.map(c=>[c.name,{...c,market:[],pnl:[]}]));
 const extra=Math.max(0,...gs.map((g,i)=>g.positions.length-(i<3?20:18)));
 const extraStart=85+categories.size+book.history.length;
 const headers=['股票名稱','收盤價','張數','現值（元）','買入均價','報酬率','未實現損益','持股比重'];
 banner(0,1,7,date+'    投資帳本   ｜   '+(name==='1'?'本期':'前期'));
 banner(9,1,16,'總資產    '+summary.assets.toLocaleString('zh-TW',{maximumFractionDigits:2})+' 元');
 banner(18,1,25,'累計損益    '+summary.cumulative.toLocaleString('zh-TW',{maximumFractionDigits:2})+' 元');
 gs.forEach((g,i)=>{
  const x=offsets[i],top=i<3,start=top?4:38,last=top?23:55,end=top?26:56;
  const color=[2,7,8,9,7][i];
  banner(x,top?2:36,x+4,g.name,color);
  banner(x+5,top?2:36,x+7,g.positions.length+' 筆持股',color);
  line(top?3:34,headers,10,x);
  const slots=Array.from({length:last-start+1},(_,n)=>start+n);
  const available=new Set(slots);
  const matches=g.positions.map(pos=>{
   const match=slots.find(r=>available.has(r)&&String(base[col(x)+r])===pos.name);
   if(match)available.delete(match);
   return match;
  });
  let overflow=0;
  const extraRow=extraStart+(top?0:extra+4);
  g.positions.forEach((pos,j)=>{
   let r=matches[j];
   if(!r){r=available.values().next().value;available.delete(r)}
   if(!r){
    if(!overflow){banner(x,extraRow-2,x+7,g.name+'（續）',color);line(extraRow-1,headers,10,x)}
    r=extraRow+overflow++;
   }
   const ref=k=>col(x+k)+r,m=pos.mark*pos.shares,u=(pos.mark-pos.cost)*pos.shares;
   const c=categories.get(pos.category);c.market.push(ref(3));c.pnl.push(ref(6));
   put(x,r,pos.name);put(x+1,r,pos.mark,17);put(x+2,r,pos.shares/1000,11);
   put(x+3,r,m,3,ref(1)+'*'+ref(2)+'*1000');put(x+4,r,pos.cost,17);
   put(x+5,r,pos.mark/pos.cost-1,4,'IFERROR('+ref(1)+'/'+ref(4)+'-1,0)');
   put(x+6,r,u,3,ref(3)+'-'+ref(4)+'*'+ref(2)+'*1000');
   const weights=pos.weightGroups||[i],den=sum(weights.map(k=>totals[k].value));
   put(x+7,r,den?m/den:0,4,'IFERROR('+ref(3)+'/('+weights.map(k=>totalRef(k)).join('+')+'),0)');
  });
  put(x,end,'持股合計',10);
  for(const [k,value] of [[3,totals[i].value],[6,totals[i].unrealized]]){
   const l=col(x+k);
   put(x+k,end,value,5,'SUM('+l+start+':'+l+last+(overflow?','+l+extraRow+':'+l+(extraRow+overflow-1):'')+')');
  }
  const cashRow=top?28:58,assetsRow=top?30:60;
  put(x,cashRow,'現金',10);put(x+3,cashRow,g.cash,5);
  put(x,assetsRow,'帳戶資產',10);put(x+3,assetsRow,totals[i].assets,5,totalRef(i)+'+'+col(x+3)+cashRow);
  const previous=i===3?[57,58,59].map(r=>+base['G'+r]||0):[];
  if(previous.length&&Math.abs(sum(previous)-g.realized)<.005){
   previous.forEach((v,k)=>{put(5,57+k,'調整 '+(k+1));put(6,57+k,v,3)});
  }else{put(x+5,cashRow,'已實現');put(x+6,cashRow,g.realized,3)}
 });
 if(gs.length>3){
  put(0,30,'第一、四組合計',10);put(3,30,totals[0].assets+totals[3].assets,5,'D26+D28+D56+D58');
  put(0,31,'第一組小計',10);put(3,31,totals[0].assets,5,'D26+D28');
 }
 banner(0,62,15,'分期損益    ｜    單位　萬元');
 put(0,63,'年度',2);put(1,63,'期間',2);
 gs.forEach((g,i)=>put(letters[i],63,g.name,2));
 const periods=book.history.map((h,i)=>{
  const r=i<6?64+i:80+i;
  const match=/^(\d{4}) (上|下)半年$/.exec(h.period);
  put(0,r,match?Number(match[1]):h.period);if(match)put(1,r,match[2]==='上'?'1~6':'7~12');
  h.amounts.forEach((v,j)=>put(letters[j],r,v/10000,15));return r;
 });
 put(0,70,'本期損益',10);put(0,72,'累計損益',10);
 gs.forEach((g,i)=>{
  const l=col(letters[i]),f=i===3?'SUM(G57:G59)':col(offsets[i]+6)+(i<3?28:58);
  put(letters[i],70,(totals[i].unrealized+g.realized)/10000,15,'('+totalRef(i,3)+'+'+f+')/10000');
  put(letters[i],72,totals[i].cumulative/10000,16,[...periods,70].map(r=>l+r).join('+'));
 });
 banner(9,74,11,'累計損益（萬元）',10);put(12,74,summary.cumulative/10000,16,'SUM(D72:P72)');
 if(daily!=null){
  banner(9,76,11,'較前一交易日（萬元）',10);put(12,76,daily/10000,16,"M74-'2'!M74");
 }else if(name==='2'){
  banner(9,76,11,'比較基準日（萬元）',10);put(12,76,0,16);
 }
 banner(18,64,25,'分類配置    ｜    單位　元');
 line(65,['分類','市值','持股占比','資產占比','','損益','損益／市值'],2,18);
 const order=Array.from({length:7},(_,i)=>String(base['S'+(66+i)]));
 const rank=c=>order.includes(c.name)?order.indexOf(c.name):8;
 const sorted=[...categories.values()].sort((a,b)=>rank(a)-rank(b));
 sorted.forEach((c,i)=>{
  const r=i<9?66+i:80+i;
  put(18,r,c.name);put(19,r,c.value,3,c.market.join('+'));put(23,r,c.unrealized,3,c.pnl.join('+'));
  const fixed=source?.cells?.find(([k,v,f])=>k==='Y'+r&&typeof v==='number'&&!f&&String(base['S'+r])===c.name);
  if(fixed){put(25,65,'原表固定值',2);put(25,r,fixed[1],4)}
  for(const [x,num,den,a,b] of [[20,c.value,summary.value,'T'+r,'T75'],[21,c.value,summary.assets,'T'+r,'X77'],[24,c.unrealized,c.value,'X'+r,'T'+r]])
   put(x,r,den?num/den:0,4,'IFERROR('+a+'/'+b+',0)');
 });
 put(18,75,'持股合計',10);put(19,75,summary.value,5,gs.map((_,i)=>totalRef(i)).join('+'));
 put(23,75,summary.unrealized,5,gs.map((_,i)=>totalRef(i,3)).join('+'));
 put(20,75,summary.value?1:0,12,'IF(T75>0,1,0)');
 const ratio=summary.assets?summary.value/summary.assets:0;
 put(21,75,ratio,12,'IFERROR(T75/X77,0)');put(24,74,ratio,12,'V75');
 put(22,76,'現金',10);put(23,76,summary.cash,5,'D28+M28+V28+D58+M58');
 if(periods.length===6){
  put(16,63,'原表區間小計',2);
  for(const [r,a,b] of [[65,66,67],[67,68,69],[69,70,72]]){
   const total=r===69?summary.cumulative+summary.unrealized+sum(gs.map(g=>g.realized))
     :sum(book.history.slice(a-64,b-63).map(h=>sum(h.amounts)));
   put(16,r-1,'第 '+a+'–'+b+' 列',10);put(16,r,total/10000,16,'SUM(D'+a+':P'+b+')');
  }
 }
 put(18,76,'其他部位',10);put(19,76,0,5);
 put(19,77,summary.value,5,'T75+T76');put(22,77,'總資產',10);put(23,77,summary.assets,5,'T77+X76');
 return p;
}

function reservesPage(book,source){
 const {items,rate,asOf}=book.reserves,n=Math.max(4,items.length*2);
 const p=page('Me',Array(n+1).fill(21),4);
 p.banner(0,1,Math.min(n,6),'其他資產    ｜    獨立於證券帳戶');
 p.put(0,2,asOf);p.put(0,4,'幣別／類型',2);
 ['NTD','USD','定存','利息'].forEach((v,i)=>p.put(0,5+i,v,10));
 const byRef=new Map((source?.cells||[]).map(c=>[c[0],c]));
 items.forEach((item,i)=>{
  const x=1+i*2;
  p.banner(x,4,x+1,item.name,i%2?7:2);
  ['twd','usd','deposit','interest'].forEach((k,j)=>{
   const r=j+5,addr=col(x)+r;
   p.put(x,r,item[k],3);
   const note=byRef.get(addr)?.[3];
   if(note&&byRef.get(col(x)+'4')?.[1]===item.name){
    p.put(x+1,r,note,13);p.notes.push({addr,x,r,note});
   }
  });
 });
 p.banner(0,13,3,'現金折合新台幣    ｜    定存及利息另列',7);
 p.line(14,['美元匯率','幣別','餘額']);
 p.put(0,16,rate,17);
 ['twd','usd'].forEach((k,i)=>{
  p.put(1,15+i,i?'USD':'NTD');
  p.put(2,15+i,sum(items.map(v=>v[k])),5,'SUM(B'+(5+i)+':'+col(n)+(5+i)+')');
 });
 p.put(1,18,'換算合計',10);p.put(2,18,sum(items.map(v=>v.twd+v.usd*rate)),5,'C15+C16*A16');
 return p;
}
function historyPage(data,priorDate){
 const p=page('chart',[7,21,24,22,25,23],2);
 p.banner(0,1,5,'累計損益走勢    ｜    單位　萬元');
 p.line(2,['','交易日','累計損益','本日損益','總資產','持股市值']);
 const series=new Map(data.book.trend.map(v=>[v.date,{cumulative:v.value}]));
 for(const d of data.dates||[])if(d.day<=data.day)series.set(d.day,d);
 if(priorDate&&data.priorSummary)series.set(priorDate,data.priorSummary);
 series.set(data.day,data.summary);
 const points=[...series].filter(([d])=>d<=data.day).sort(([a],[b])=>a.localeCompare(b));
 points.forEach(([date,d],i)=>{
  const r=i+3;p.put(1,r,day(date),6);
  p.put(2,r,d.cumulative/10000,15,date===data.day?"'1'!M74":date===priorDate?"'2'!M74":'');
  if(i)p.put(3,r,(d.cumulative-points[i-1][1].cumulative)/10000,15,'C'+r+'-C'+(r-1));
  if(d.assets!=null)p.put(4,r,d.assets/10000,15);
  if(d.value!=null)p.put(5,r,d.value/10000,15);
 });
 return p;
}
function details(data,events){
 const p=page('明細',[18,22,16,24,20,14,16,16,21,21,18,19,18,20,22],2);
 p.banner(0,1,9,data.day+'   ｜   持股明細');
 p.line(2,['日期','帳戶','代號','股票名稱','分類','股數','成本均價','收盤價','現值','未實現損益','價格日期','狀態','市場','證券名稱','帳戶持股占比']);
 let r=3;
 for(const [i,g] of data.book.groups.entries())for(const v of g.positions){
  const val=v.shares*v.mark;
  p.line(r,[data.day,g.name,v.ticker,v.name,v.category],13);
  p.put(5,r,v.shares,14);p.put(6,r,v.cost,17);p.put(7,r,v.mark,17);
  p.put(8,r,val,3,'F'+r+'*H'+r);p.put(9,r,val-v.shares*v.cost,3,'I'+r+'-F'+r+'*G'+r);
  p.line(r,[v.markDate||data.book.asOf,v.review?'待核對':v.estimated?'估價':!v.ticker?'待補代號':v.markDate<data.day?'沿用前值':'已更新',v.market||'',v.officialName||''],13,10);
  p.put(14,r,val/data.summary.groups[i].value,4);r++;
 }
 p.banner(0,++r,9,'帳務紀錄',7);
 p.line(++r,['交易日','帳戶','代號','股票名稱','分類','股數','單價','手續費','交易稅','金額','動作','轉入帳戶','收盤價','新名稱','備註'],7);
 const labels={buy:'買入',sell:'賣出',adjust:'校正',cash:'出入金',transfer:'轉帳',rename:'更名',dividend:'股利',reserves:'其他資產'};
 // A backfill has a newer journal revision but an earlier trade date.
 const session=e=>e.entry?.date||e.date||e.day||'';
 for(const event of [...events].sort((a,b)=>session(b).localeCompare(session(a))||(b.revision||0)-(a.revision||0))){
  const e=event.entry||event,m=event.meta||{};
  if(e.date>data.day)continue;
  p.line(++r,[e.date||event.day,m.group||data.book.groups[e.group]?.name,m.ticker||e.ticker,m.name||e.name,m.category||e.category,e.shares,e.price,e.fee,e.tax,e.amount,labels[e.type]||e.type,m.to,e.mark,e.type==='rename'?e.name:'',m.backfill?'補登':''],13);
 }
 return p;
}
function relationships(links){
 return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+links.map(([type,path],i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+type+'" Target="'+path+'"/>').join('')+'</Relationships>';
}
export function exportWorkbook(data,sheets=[],events=[]){
 const find=name=>sheets?.find(s=>s.name===name);
 const prior=data.priorBook;
 const priorDate=prior&&(data.dates?.filter(d=>d.day<data.day).at(-1)?.day||prior.asOf);
 const pages=[portfolio('1',data.book,data.summary,data.day,find('1'),prior?data.daily:null),
  portfolio('2',prior,data.priorSummary,priorDate,find('2'),null),
  reservesPage(data.book,find('Me')),historyPage(data,priorDate),details(data,events)];
 const links=pages.map((_,i)=>['worksheet','worksheets/sheet'+(i+1)+'.xml']);
 const files={'_rels/.rels':relationships([['officeDocument','xl/workbook.xml']]),
  'xl/_rels/workbook.xml.rels':relationships([...links,['styles','styles.xml']]),
  'xl/workbook.xml':'<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><bookViews><workbookView/></bookViews><sheets>'+pages.map((p,i)=>'<sheet name="'+p.name+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>',
  'xl/styles.xml':styleXml()};
 const types=[['workbook.xml','sheet.main'],['styles.xml','styles']];
 pages.forEach((p,i)=>{
  files['xl/'+links[i][1]]=p.xml();types.push([links[i][1],'worksheet']);
  if(!p.notes.length)return;
  files['xl/worksheets/_rels/sheet'+(i+1)+'.xml.rels']=relationships([['comments','../comments1.xml'],['vmlDrawing','../drawings/notes.vml']]);
  types.push(['comments1.xml','comments']);
  files['xl/comments1.xml']='<comments xmlns="'+main+'"><authors><author>帳本</author></authors><commentList>'+p.notes.map(n=>'<comment ref="'+n.addr+'" authorId="0"><text><t>'+esc(n.note)+'</t></text></comment>').join('')+'</commentList></comments>';
  files['xl/drawings/notes.vml']='<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"/>'+
   p.notes.map((n,j)=>'<v:shape id="_x0000_s'+(1025+j)+'" type="#_x0000_t202" style="position:absolute;width:160pt;height:60pt;visibility:hidden"><v:textbox><div/></v:textbox><x:ClientData ObjectType="Note"><x:Row>'+(n.r-1)+'</x:Row><x:Column>'+n.x+'</x:Column></x:ClientData></v:shape>').join('')+'</xml>';
 });
 files['[Content_Types].xml']='<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>'+
  types.map(([path,type])=>'<Override PartName="/xl/'+path+'" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.'+type+'+xml"/>').join('')+'</Types>';
 return archive(files);
}
