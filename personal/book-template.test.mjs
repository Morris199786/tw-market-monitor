import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exportOriginal} from './public/book-template.js';
import {applyEntry,summarize} from './book-model.mjs';

function files(bytes){
 const buf=Buffer.from(bytes),parts={};
 for(let i=0;buf.readUInt32LE(i)===0x04034b50;){
  const len=buf.readUInt32LE(i+18),from=i+30,start=from+buf.readUInt16LE(i+26);
  parts[buf.toString('utf8',from,start)]=buf.toString('utf8',start,start+len);
  i=start+len;
 }
 return parts;
}
function fixture(){
 const day='2026-12-18',prior='2026-12-17';
 const groups=Array.from({length:5},(_,i)=>({name:'組'+i,cash:100,realized:0,positions:[]}));
 const p={ticker:'1234',name:'名稱甲',shares:100,mark:12,markDate:day,cost:10,category:'類別0'};
 groups[0].positions.push(p);
 groups[1].positions.push({...p,category:'類別1'});
 const book={asOf:day,groups,history:[],trend:[],previousPnl:0,reserves:{asOf:day,rate:30,items:[]}};
 const priorBook=structuredClone(book);priorBook.asOf=prior;
 const summary=summarize(book);
 const data={day,book,summary,priorBook,priorSummary:summary,daily:0,dates:[{day:prior,...summary},{day,...summary}]};
 const portfolio=[
  ['A4','名稱甲'],['B4',12],['C4',.1],['E4',10],['D4',1200,'=B4*C4*1000'],
  ['F4',.2,'=(B4-E4)/E4'],['H4',1,'=D4/D$26'],['G4',200,'=(B4-E4)*C4*1000'],
  ['J4','名稱甲'],['K4',12,'=B4'],['L4',.1],['N4',10],
  ['D26',1200,'=SUM(D1:D23)'],['D28',200,'=100+100'],['D30',1400,'=D26+D28+D56'],
  ['D70',.02,'=G26/10000'],['M74',.04,'=SUM(D72:P72)'],['M76',0,"=M74-'2'!M74"],
  ['X76',500,'=D28+M28+V28+M58'],['X77',2900,'=T77+X76'],['Y68',.07]
 ];
 for(const [i,ref] of ['D4','M4','D7','D8','V8','V9','V10'].entries()){
  const r=66+i;
  portfolio.push(['S'+r,'類別'+i],['T'+r,i<2?1200:0,'='+ref],['U'+r,0,'=T'+r+'/T$75'],['V'+r,0,'=T'+r+'/$X$77']);
 }
 const sheets=[{name:'1',cells:portfolio},{name:'2',cells:structuredClone(portfolio)},
  {name:'Me',cells:[['A2',46374],['B7','','','註記 & 備查'],['F7','','','註解'],['A16',30]]},
  {name:'chart',cells:[['B3',46373],['C3',0],['B4',46374],['C4',0]]}];
 return {sheets,data};
}
const sheet=(out,n=1)=>out['xl/worksheets/sheet'+n+'.xml'];
function cell(xml,ref){
 return xml.match(new RegExp('<c r="'+ref+'"(?: [^>]*?)?(?:/>|>.*?</c>)'))?.[0]||'';
}
test('original download restores the four source sheets, shared formulas, notes, styles and frozen historical points',()=>{
 const {data,sheets}=fixture(),before=structuredClone({data,sheets});
 const out=files(exportOriginal(data,sheets)),xml=sheet(out);
 assert.deepEqual([...out['xl/workbook.xml'].matchAll(/<sheet name="(.*?)"/g)].map(m=>m[1]),['1','2','Me','chart']);
 assert.equal(sheet(out,5),undefined);
 assert.match(out['xl/styles.xml'],/新細明體/);
 assert.match(out['xl/comments1.xml'],/註記 &amp; 備查/);
 assert.match(sheet(out,3),/<mergeCell ref="C15:D15"/);
 assert.match(cell(xml,'F4'),/<f>\(B4-E4\)\/E4<\/f>/);
 assert.match(cell(xml,'D28'),/<f>100\+100<\/f>/);
 assert.match(cell(xml,'U66'),/ref="U66:U72"/);
 assert.match(cell(xml,'U67'),/t="shared"/);
 assert.match(cell(xml,'Y68'),/<v>0.07<\/v>/);
 assert.match(cell(sheet(out,4),'C4'),/<v>0<\/v>/);
 assert.deepEqual({data,sheets},before);
});
test('same-stock price references follow the mark on the next day, with manual corrections isolated',()=>{
 const {data,sheets}=fixture();
 data.day='2026-12-21';
 for(const g of data.book.groups.slice(0,2))g.positions[0].mark=15;
 data.summary=summarize(data.book);data.daily=600;
 const out=files(exportOriginal(data,sheets));
 assert.match(cell(sheet(out),'K4'),/<f>B4<\/f><v>15<\/v>/);
 assert.match(cell(sheet(out,2),'K4'),/<f>B4<\/f><v>12<\/v>/);
 assert.match(cell(sheet(out,4),'C5'),/<v>0.1<\/v>/);
 assert.match(cell(sheet(out),'M76'),/<v>0.06<\/v>/);
 data.book.groups[1].positions[0].mark=16;
 data.summary=summarize(data.book);
 const manual=cell(sheet(files(exportOriginal(data,sheets))),'K4');
 assert.doesNotMatch(manual,/<f>/);
 assert.match(manual,/<v>16<\/v>/);
});
test('a full exit and new security update cash, category and realized profit with literal user labels',()=>{
 const {data,sheets}=fixture();
 data.book=applyEntry(data.book,{type:'sell',date:data.day,group:0,index:0,shares:100,price:13});
 data.book=applyEntry(data.book,{type:'buy',date:data.day,group:0,ticker:'4321',name:'=1+2 & 甲',price:2,shares:5});
 data.summary=summarize(data.book);
 const xml=sheet(files(exportOriginal(data,sheets)));
 assert.match(xml,/=1\+2 &amp; 甲/);
 assert.doesNotMatch(xml,/<f>=?1\+2|<f>B4<\/f>/);
 assert.match(cell(xml,'T73'),/<f>D\d+<\/f><v>10<\/v>/);
 assert.match(cell(xml,'D70'),/<v>0.03<\/v>/);
 assert.match(cell(xml,'D28'),/<v>1490<\/v>/);
 assert.match(cell(xml,'X77'),/<v>3000<\/v>/);
});
test('no output silently omits positions or makes up a previous day',()=>{
 const {data,sheets}=fixture();
 assert.throws(()=>exportOriginal({...data,priorBook:null},sheets),/前一期/);
 data.book.groups[0].positions=Array.from({length:21},(_,i)=>({...data.book.groups[0].positions[0],name:'甲'+i}));
 assert.throws(()=>exportOriginal(data,sheets),/欄位已滿/);
});
