// Rehydrate a blank, style-only layout with the authenticated book's own
// immutable source cells. This path has no network, storage or file picker.
import * as layout from './book-layout.js';
import {archive} from './book-export.js';
import {updatePortfolio,updateReserves,updateTrend} from './book-cells.js';

const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const names=['1','2','Me','chart'];
const escape=value=>String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const links=pairs=>'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+pairs.map(([type,path],i)=>
 '<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+type+'" Target="'+path+'"/>').join('')+'</Relationships>';
const index=letter=>letter.length*1000+letter.charCodeAt(0)*26+(letter.charCodeAt(1)||0);
const literal=v=>'<t xml:space="preserve">'+escape(v)+'</t>';
const rich=(v,font,charset='')=>'<r><rPr><sz val="12"/><color theme="1"/><rFont val="'+font+'"/><family val="2"/>'+charset+'</rPr>'+literal(v)+'</r>';

function renderCell(ref,style,[value,formula]=[],portfolio){
 let attrs=' r="'+ref+'"'+(style?' s="'+style+'"':'');
 if(!formula&&(value===''||value===undefined))return '<c'+attrs+'/>';
 const numeric=typeof value==='number';
 let body='';
 if(formula){
  // Retain the template's two shared vertical formula ranges when unchanged.
  const match=portfolio&&ref.match(/^([UV])(6[6-9]|7[0-2])$/);
  if(match&&formula==='T'+match[2]+'/'+(match[1]==='U'?'T$75':'$X$77')){
   const col=match[1],si=col==='U'?0:1;
   body=match[2]==='66'?'<f t="shared" ref="'+col+'66:'+col+'72" si="'+si+'">'+formula+'</f>':'<f t="shared" si="'+si+'"/>';
  }else body='<f>'+escape(formula)+'</f>';
  if(!numeric)attrs+=' t="str"';
 }
 if(numeric||formula){
  if(numeric&&!Number.isFinite(value))throw Error('請先核對 '+ref+' 的數值。');
  body+='<v>'+escape(value)+'</v>';
 }else{
  attrs+=' t="inlineStr"';
  // S67 is the one two-run rich label in the original.
  const chars=Array.from(String(value));
  const label=portfolio&&ref==='S67'&&chars.length===2?
   rich(chars[0],'WenQuanYi Zen Hei')+rich(chars[1],'新細明體','<charset val="134"/>'):literal(value);
  body='<is>'+label+'</is>';
 }
 return '<c'+attrs+'>'+body+'</c>';
}

function worksheet(number,original){
 const name=names[number-1];
 if(!original?.cells?.length)throw Error('找不到原表「'+name+'」。');
 const source=new Map(original.cells.map(c=>[c[0],c]));
 const cells=new Map(),rows=new Map();
 for(const [r,style,spans,entries] of layout['rows'+number])rows.set(r,{style,spans,cols:new Map(entries)});
 function put(ref,value,formula,copyFrom){
  const m=ref.match(/^([A-Z]{1,3})([1-9]\d{0,6})$/);
  if(!m||Number(m[2])>1048576)throw Error('原表儲存格位置不符。');
  const col=m[1],r=Number(m[2]);
  if(!rows.has(r))rows.set(r,{style:0,spans:'',cols:new Map()});
  const slots=rows.get(r).cols;
  if(!slots.has(col)||copyFrom&&!slots.get(col)){
   const from=copyFrom?.match(/^([A-Z]+)(\d+)$/);
   slots.set(col,from&&rows.get(Number(from[2]))?.cols.get(from[1])||0);
  }
  const old=cells.get(ref);
  // Keep the exact imported cache when the only difference is FP noise.
  if(old&&typeof value==='number'&&typeof old[0]==='number'&&Math.abs(value-old[0])<1e-8)value=old[0];
  cells.set(ref,[value,formula===undefined?old?.[1]:formula]);
 }
 for(const [ref,value,expr] of source.values()){
  if(expr&&(!expr.startsWith('=')||expr.startsWith('=共用公式')))throw Error('原表有無法展開的共用公式。');
  put(ref,value,expr?expr.slice(1):null);
 }
 function xml(){
  let head=layout['head'+number];
  const keys=Array.from(rows.keys()).sort((a,b)=>a-b);
  if(number===4)head=head.replace(/ref="B3:C\d+"/,'ref="B3:C'+keys.at(-1)+'"');
  const data=keys.map(r=>{
   const {style,spans,cols}=rows.get(r);
   const attrs=(style?' s="'+style+'" customFormat="1"':'')+(spans?' spans="'+spans+'"':'');
   return '<row r="'+r+'"'+attrs+'>'+Array.from(cols.keys()).sort((a,b)=>index(a)-index(b)).map(c=>
    renderCell(c+r,cols.get(c),cells.get(c+r),number<=2)).join('')+'</row>';
  });
  return head+data.join('')+layout['foot'+number];
 }
 return {source,name,put,xml,get:ref=>cells.get(ref)?.[0]??'',formula:ref=>cells.get(ref)?.[1]||'',computed:ref=>!!cells.get(ref)?.[1]};
}

function addNotes(files,sheet){
 const notes=Array.from(sheet.source.values()).filter(c=>c[3]);
 if(!notes.length)return '';
 files['xl/worksheets/_rels/sheet3.xml.rels']=links([['vmlDrawing','../drawings/vmlDrawing1.vml'],['comments','../comments1.xml']]);
 files['xl/drawings/vmlDrawing1.vml']=layout.noteDrawing;
 files['xl/comments1.xml']='<comments xmlns="'+main+'"><authors><author>帳本</author></authors><commentList>'+
  notes.map(([ref,,,note])=>'<comment ref="'+ref+'" authorId="0" shapeId="0"><text><r><rPr><sz val="10"/><rFont val="WenQuanYi Zen Hei"/><family val="2"/></rPr>'+
   literal(note)+'</r></text></comment>').join('')+'</commentList></comments>';
 return '<Override PartName="/xl/comments1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>';
}

export function exportOriginal(data,sheets){
 const source=name=>sheets.find(s=>s.name===name);
 const before=data.dates?.filter(d=>d.day<data.day).at(-1)?.day;
 if(!before||!data.priorBook||!data.priorSummary)throw Error('這一天沒有前一期可供對照，請改用標準版。');
 const current=worksheet(1,source('1'));
 // From the first roll-forward the former current statement becomes the prior
 // one. Its positions and linked prices must retain their original row numbers.
 const prior=worksheet(2,source(before>=data.book.asOf?'1':'2'));
 const reserves=worksheet(3,source('Me')),chart=worksheet(4,source('chart'));
 updatePortfolio(current,data.book,data.summary,data.daily);
 updatePortfolio(prior,data.priorBook,data.priorSummary,0);
 updateReserves(reserves,data.book.reserves);
 updateTrend(chart,data,before);
 const pages=[current,prior,reserves,chart];
 const files={
  '_rels/.rels':links([['officeDocument','xl/workbook.xml']]),
  'xl/styles.xml':layout.styles,'xl/theme/theme1.xml':layout.theme,
  'xl/workbook.xml':'<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><workbookPr/><bookViews><workbookView/></bookViews><sheets>'+
   names.map((key,i)=>'<sheet name="'+key+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+
   '</sheets><calcPr calcId="152511" fullCalcOnLoad="1" iterateDelta="1E-4"/></workbook>',
  'xl/_rels/workbook.xml.rels':links([...pages.map((_,i)=>['worksheet','worksheets/sheet'+(i+1)+'.xml']),['styles','styles.xml'],['theme','theme/theme1.xml']])
 };
 let types='<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>'+
  '<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'+
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
 const notes=addNotes(files,reserves);
 for(const [i,p] of pages.entries()){
  const path='xl/worksheets/sheet'+(i+1)+'.xml';
  const xml=p.xml();
  files[path]=notes?xml:xml.replace('<legacyDrawing r:id="rId1"/>','');
  types+='<Override PartName="/'+path+'" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
 }
 files['[Content_Types].xml']=types+notes+'</Types>';
 return archive(files);
}
