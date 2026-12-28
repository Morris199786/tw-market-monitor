const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../assets/pattern_periods');
const watch = require('../assets/pattern_watch');

const day = {ticker:'1234',id:'1234-flat',pattern:'flat',pivot:100,price:102,qualified:true,breakout_date:'2026-01-09'};
function full(){
  return {week:{rising:true,complete:true,ceiling:99,pivot:99,bars:[{close:98},{close:102,low:97}]},
    month:{rising:true,complete:false,ceiling:101,pivot:101,bars:[{close:102}]}};
}
test('trend alignment is not confirmation of an open monthly candle',()=>{
  const ctx=full();
  assert.equal(P.classify(day,ctx),'aligned');
  assert.match(P.badge(ctx.month,102),/待收盤/);
  assert.match(P.hint(ctx.month,'month'),/等月收/);
  ctx.month.ceiling=103;
  assert.equal(P.classify(day,ctx),'early');
  ctx.month.rising=null;
  ctx.month.ceiling=null;
  assert.equal(P.classify(day,ctx),'waiting');
});
test('a close 5% above is inside, one tick above remains extended',()=>{
  assert.equal(P.classify({...day,price:105},full()),'aligned');
  assert.equal(P.classify({...day,price:105.5},full()),'extended');
});
test('weekly proximity requires a real base, re-test requires a prior break',()=>{
  const ctx=full();
  const s={...day,weeklyOnly:true,qualified:false,price:97,breakout_date:null};
  assert.equal(P.classify(s,ctx),'waiting');
  ctx.week.base={end:1,stop:90};
  assert.equal(P.classify(s,ctx),'near');
  ctx.week.held=99;
  s.price=100;
  assert.equal(P.classify(s,ctx),'weekly');
  ctx.week.bars.unshift({close:95});
  ctx.week.bars.at(-2).close=100;
  assert.equal(P.classify(s,ctx),'test');
  s.price=94;
  assert.equal(P.classify(s,ctx),'waiting');
});
test('mixed qualification is not assigned to daily-only results and ranking does not mutate',()=>{
  const a={...day,ticker:'1111',price:110};
  const b={...day,ticker:'2222',price:96,weeklyOnly:true,qualified:false,breakout_date:null};
  const stocks={1111:full(),2222:full()};
  stocks['2222'].week.base={stop:80,dry:true};
  const items=[a,b,{...a}];
  assert.deepEqual(P.rank(items,stocks,watch),[b,a]);
  assert.equal(items[0],a);
  assert.equal(b.qualified,false);
});
test('the current daily price cannot move a weekly-only stock’s 20-day range',()=>{
  const rows=Array.from({length:21},(_,i)=>({time:String(i),high:i+5,low:i+1}));
  rows[20].low=0.5;
  const view=P.dailyContext(rows);
  assert.deepEqual(view.levels.map(l=>l.price),[24,1]);
  assert.equal(view.base,null);
});
test('mixed-date or mismatched close disables the new view',()=>{
  const s={...day,as_of:'2026-01-09'};
  const snapshot={as_of:s.as_of,items:[s]};
  const frames={as_of:s.as_of,schema:1,stocks:{1234:full()},extra:[]};
  for(const f of Object.values(frames.stocks['1234'])){
    f.bars.at(-1).time=s.as_of; f.levels=[];
  }
  assert.equal(P.valid(frames,snapshot),true);
  frames.stocks['1234'].month.bars.at(-1).close=101;
  assert.equal(P.valid(frames,snapshot),false);
  assert.equal(P.valid({...frames,as_of:'2026-01-08'},snapshot),false);
});

test('a weak rebound cannot lead the weekly or daily breakout sections',()=>{
  const ctx=full();
  ctx.week.base={stop:81, dry:false, quality:{tier:'weak',reason:'反彈前未站穩中線'}};
  ctx.week.pivot=94;
  const s={ticker:'2535',weeklyOnly:true,price:92.6,pivot:94,quality:ctx.week.base.quality};
  assert.equal(P.classify(s,ctx),'weak');
  assert.equal(watch.group(s),'weak');
  assert.match(P.next(s,ctx),/反彈/);
  const underReview={...s,price:93,quality:{tier:'review'}};
  assert.equal(P.classify(underReview,ctx),'review');
  assert.equal(watch.group(underReview),'review');
});
test('price and volume annotations use only the selected window',()=>{
  const rows=[{low:85,volume:3},{low:81,volume:12}];
  const check={passed:false,field:'volume',indices:[0,1,2]};
  const markup=P.qualityMarks(check,rows,1,i=>i*10,v=>100-v,v=>400-v,5,400,10);
  assert.match(markup,/cy="388"/);
  assert.doesNotMatch(markup,/cy="397"|NaN|undefined/);
});
