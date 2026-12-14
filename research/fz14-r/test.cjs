const test=require('node:test');
const assert=require('node:assert/strict');
const {buildFz14R,FZ14_R_PARAMS}=require('../../assets/fz14-r.js');
const {evaluate,turns}=require('./evaluate.cjs');
const {load}=require('./data.cjs');
const {rows,original}=load('2026-12-11');
const states=buildFz14R(rows,original);

test('training selection matches frozen parameters',()=>{
  assert.deepEqual(require('./train.cjs').selected,FZ14_R_PARAMS);
});
test('future rows cannot change a signal',()=>{
  for(let n=126;n<rows.length;n+=81) {
    const short=buildFz14R(rows.slice(0,n),original);
    assert.deepEqual(short.get(rows[n-1].date),states.get(rows[n-1].date));
  }
});
test('warmup, incomplete sessions and ordering',()=>{
  assert.equal(states.size,rows.length-125);
  const short=rows.slice(0,150);
  short[143]={...short[143],complete:false};
  const partial=buildFz14R(short,original);
  for(let i=143;i<=148;i++)assert.equal(partial.has(short[i].date),false);
  assert.ok(partial.has(short[149].date));
  assert.throws(()=>buildFz14R(short.concat(short.at(-1)),original));
  assert.equal(buildFz14R(short,new Map()).get(short[149].date).red,null);
});
test('red subset and independent watch cooldown',()=>{
  let last=-Infinity;
  rows.forEach(({date},i)=>{
    const s=states.get(date);
    if(s?.red)assert.equal(original.get(date).level,3);
    if(s?.rebound){
      assert.ok(i-last>10);
      assert.ok(s.recentDD>=5 && s.index>s.shortMA && s.rise>=5);
      last=i;
    }
  });
});
test('directional changes and exclusion of late signals',()=>{
  const fake=Array.from({length:170},(_,i)=>({
    date:String(1000+i),index:i<140?100:i===140?94:i===141?90:i===142?92:96
  }));
  assert.deepEqual(turns(fake),{falls:[{high:139,cross:140}],rallies:[{low:141,cross:143}]});
  const check=(r,b,end='1169')=>evaluate(fake,new Map([
    [String(1000+r),{red:true}],[String(1000+b),{rebound:true}]
  ]),'1000',end).metrics;
  assert.equal(check(139,142).warned,1);
  assert.equal(check(139,142).caught,1);
  assert.equal(check(140,143).warned,0);
  assert.equal(check(140,143).caught,0);
  assert.equal(check(139,142,'1145').pendingAlerts,1);
  assert.equal(check(139,142,'1145').rebounds,0);
});
test('snapshot reproduces website and holdout counts',()=>{
  const end='2026-12-11';
  assert.equal(original.get(end).score.toFixed(1),'83.3');
  assert.equal(states.get(end).red,true);
  assert.equal(states.get(end).rebound,false);
  for(const [signals,expected] of [[original,[32,46,19,8,15,7,34]],[states,[26,42,17,13,20,18,55]]]){
    const m=evaluate(rows,signals,'2019',end).metrics;
    assert.deepEqual([m.false,m.alerts,m.warned,m.caught,m.successful,m.adverse,m.watches],expected);
  }
});
