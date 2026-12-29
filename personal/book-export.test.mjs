import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exportWorkbook} from './public/book-export.js';
import {summarize} from './book-model.mjs';

// Read the local records of this store-only ZIP. No package installation or network.
function unzip(bytes){
 assert.ok(bytes instanceof Uint8Array);
 const b=Buffer.from(bytes),files={};let i=0;
 while(b.readUInt32LE(i)===0x04034b50){
  assert.equal(b.readUInt16LE(i+8),0);
  const length=b.readUInt32LE(i+18),start=i+30+b.readUInt16LE(i+26);
  const name=b.toString('utf8',i+30,start);
  files[name]=b.toString('utf8',start,start+length);
  i=start+length;
 }
 assert.equal(b.readUInt32LE(i),0x02014b50);
 assert.equal(b.readUInt32LE(b.length-22),0x06054b50);
 assert.equal(b.readUInt16LE(b.length-12),Object.keys(files).length);
 assert.equal(b.readUInt32LE(b.length-6),i);
 return files;
}
function sample(){
 const book={asOf:'2026-04-14',groups:Array.from({length:5},(_,i)=>({
  name:'帳戶 '+i,cash:100,realized:i,positions:[]})),
  history:[{period:'2025 上半年',amounts:[10,20,30,40,50]}],trend:[],
  reserves:{asOf:'2026-04-14',rate:30,items:[{name:'甲',twd:2,usd:3,deposit:4,interest:5}]}};
 book.groups[0].positions.push({ticker:'00123X',name:'=1+2 & 測試',category:'甲',cost:10,mark:12,shares:250,markDate:book.asOf});
 const priorBook=structuredClone(book);
 priorBook.asOf='2026-04-13';
 priorBook.groups[0].positions[0].mark=11;
 return {book,day:book.asOf,priorBook,priorSummary:summarize(priorBook),summary:summarize(book),daily:250,
  dates:[{day:priorBook.asOf,...summarize(priorBook)},{day:book.asOf,...summarize(book)}]};
}
const sheet=(files,n)=>files['xl/worksheets/sheet'+n+'.xml'];
const value=(xml,address)=>Number(xml.match(new RegExp('<c r="'+address+'"[^>]*>(?:<f>[^<]*</f>)?<v>([^<]+)</v>'))[1]);
test('five worksheets include exact cached balances, formulas, notes and literal identifiers',()=>{
 const d=sample();
 const files=unzip(exportWorkbook(d,[{name:'Me',cells:[['B4','甲','',''],['B7',4,'','附註 & 核對']]}],
  [{entry:{date:d.day,type:'buy',ticker:'00123X',shares:250},meta:{group:'帳戶 0'}}]));
 for(let n=1;n<=5;n++)assert.match(sheet(files,n),/state="frozen"/);
 const s=sheet(files,1);
 assert.match(s,/=1\+2 &amp; 測試/);assert.doesNotMatch(s,/<f>=?1\+2<\/f>/);
 assert.equal(value(s,'D30'),3200);assert.equal(value(s,'M74'),0.066);
 assert.equal(value(s,'M76'),0.025);assert.equal(value(s,'X77'),3500);
 assert.equal(value(sheet(files,2),'X77'),3250);assert.equal(value(sheet(files,3),'C18'),92);
 assert.equal(value(sheet(files,4),'C4'),0.066);
 assert.match(files['xl/comments1.xml'],/附註 &amp; 核對/);
 assert.match(sheet(files,5),/00123X/);assert.match(sheet(files,5),/買入/);
});
test('overflow and new categories are kept with correct totals and no phantom prior',()=>{
 const d=sample();d.priorBook=null;d.daily=null;
 for(let i=0;i<28;i++)d.book.groups[3].positions.push({ticker:String(1400+i),name:'測試'+i,category:'個別'+i,cost:1,mark:2,shares:100});
 d.summary=summarize(d.book);
 const files=unzip(exportWorkbook(d));
 const s=sheet(files,1);
 assert.match(s,/測試27/);assert.match(s,/個別27/);assert.match(s,/SUM[(]D38:D55,D\d+:D\d+[)]/);
 assert.equal(value(s,'D56'),5600);assert.equal(value(s,'X77'),9100);
 assert.doesNotMatch(s,/r="M76"/);assert.match(sheet(files,2),/尚無前一交易日資料/);
});
test('trade dates order a backfilled record below newer trades and flag the late entry',()=>{
 const d=sample();
 const events=[
  {revision:7,entry:{date:'2026-04-13',type:'buy',ticker:'00124A'},meta:{backfill:true}},
  {revision:6,entry:{date:'2026-04-14',type:'sell',ticker:'00125A'},meta:{}}
 ];
 const xml=sheet(unzip(exportWorkbook(d,[],events)),5);
 assert.ok(xml.includes('00124A')&&xml.includes('00125A'));
 assert.ok(xml.indexOf('00125A')<xml.indexOf('00124A'));
 assert.match(xml,/補登/);
 assert.equal(events[0].revision,7);
});
