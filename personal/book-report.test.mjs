import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analysis} from './public/book-report.js';
import {summarize} from './book-model.mjs';

test('worksheet cells display dates, security codes, proportions and safe read-only details',()=>{
 const archive=(name,cells)=>analysis({},'source',[{name,cells}]);
 const chart=archive('chart',[['B3',45292,'','']]);
 assert.match(chart,/2024\/01\/01/);
 assert.match(chart,/原值 45292/);
 const cells=archive('1',[['A4',2330,'=<script>alert(1)<\/script>','<img src=x>'],['H4',.126,'','']]);
 assert.match(cells,/12.60%/);
 assert.match(cells,/&lt;img src=x&gt;/);
 assert.doesNotMatch(cells,/<script>|<img |2,330/);
 assert.equal(cells.match(/data-cell-index=/g).length,2);
});

test('report separates source ratios, daily gains, asset changes, curve and other assets',()=>{
 const day='2026-12-15';
 const groups=[{name:'甲',cash:500,realized:9,positions:[
  {ticker:'00980A',name:'基金',category:'自訂',shares:100,cost:9,mark:10,markDate:day,weightGroups:[0,1]}]},
  {name:'乙',cash:500,realized:0,positions:[
  {ticker:'',name:'待核對',category:'自訂',shares:100,cost:29,mark:30,markDate:day}]}];
 const book={groups,history:[{period:'2026 上半年',amounts:[1,2]}],
  trend:[{date:day,value:200}],reserves:{asOf:day,rate:30,items:[{name:'備用',twd:400,usd:10,deposit:20,interest:4}]}};
 const summary=summarize(book);
 const data={day,latest:day,closed:day,summary,book,dates:[{day,...summary}],daily:25,change:75};
 const report=analysis(data);
 for(const part of ['25.00%','甲 ＋ 乙','+25','+75','5,000','+212','累計損益明細 · 1 日','待核對代號'])assert.ok(report.includes(part),part);
 assert.match(analysis(data,'history'),/2026 上半年/);
 const other=analysis(data,'reserves',[{name:'Me',cells:[['B4','備用','',''],['B5',400,'','測試註記']]}]);
 assert.match(other,/>700</);
 assert.match(other,/測試註記/);
 assert.doesNotMatch(other,/5,000/);
});
