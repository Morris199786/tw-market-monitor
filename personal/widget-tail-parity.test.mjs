import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import worker from './worker.mjs';
import {settlePending} from './settlement.mjs';
import {initial} from './ledger.mjs';
import {flexMessage} from './flex.mjs';
import {message} from './push.mjs';
import {recoverMarginPreview} from './rank-files.mjs';
import {marginInputsHash} from './intraday-rank.mjs';

const previous='2026-12-18',day='2026-12-21',next='2026-12-22';
const holdings=['2330','2454','2317','2308','1301'],top=['6614','8272','6231','8234','3147'];
const price=k=>k==='6614'?110:k==='8272'?116:100,upper=k=>k==='6614'?110:125;
const token='m7w_'+'b'.repeat(64);

function database(sql){
  for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
  sql.exec('ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0; ALTER TABLE accounts ADD COLUMN push_both INTEGER DEFAULT 0');
  return {
    prepare(query){
      const stmt=sql.prepare(query);
      const bind=(...args)=>({first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),run:()=>({meta:stmt.run(...args)})});
      return {...bind(),bind};
    },
    batch(statements){
      sql.exec('BEGIN');
      try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results}
      catch(e){sql.exec('ROLLBACK');throw e}
    }
  };
}

function market(sql,date,selected){
  const stocks=Object.fromEntries([...holdings,...top].map(k=>{
    const eligible=selected.includes(k);
    return [k,{name:k,eligible,vc_eligible:eligible,close:price(k),score:eligible?100-selected.indexOf(k):0}];
  }));
  const signal={schema:1,date,stocks,scores:[35],score_dates:[date],cash_model:'F-H2.5',margin_model:'VC-P2'};
  sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)')
    .run(date,date===day?next:day,JSON.stringify(signal));
}

function scenario(t,mode,printTime='13:20:00'){
  const stamp=(time,date=day)=>Date.parse(date+'T'+time+'+08:00');
  t.mock.timers.enable({apis:['Date'],now:stamp('10:00:00')});
  const unexpected=[];
  t.mock.method(globalThis,'fetch',async url=>{
    if(url==='https://api.line.me/oauth2/v2.1/verify')
      return Response.json({iss:'https://access.line.me',aud:'mock',sub:'owner',exp:Date.now()/1000+7200});
    if(new URL(url).hostname!=='mis.twse.com.tw'){unexpected.push(url);throw Error('Unexpected request')}
    return Response.json({msgArray:[...top,...holdings].map(c=>({c,y:100,ex:'tse',d:day.replaceAll('-',''),t:printTime,z:price(c),u:upper(c),v:1000,h:price(c),l:98}))});
  });
  t.after(()=>assert.deepEqual(unexpected,[]));
  return async function run({readWidget=true,purchase=null,qualifies=false,afterSale}={}){
    t.mock.timers.setTime(stamp('10:00:00'));
    const sql=new DatabaseSync(':memory:');
    t.after(()=>sql.close());
    const env={DB:database(sql),LINE_LOGIN_CHANNEL_ID:'mock'};
    const state=initial(mode,3000000);
    state.last_close=previous;
    for(const ticker of holdings){
      const principal=mode==='margin'?300000:0;
      state.positions.push({ticker,shares:5000,entry_adjusted:100,entry_date:previous,mark:100,cost_basis:500000,principal,interest:0});
      state.cash-=500000-principal;
    }
    sql.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state,created_at) VALUES('a','owner','A',?,'manual',?,'2026-12-10 15:00:00')").run(mode,JSON.stringify(state));
    sql.prepare("INSERT INTO widget_access(account_id,token_hash) VALUES('a',?)").run(createHash('sha256').update(token).digest('hex'));
    market(sql,previous,holdings);
    const top5=top.map((ticker,i)=>({ticker,name:ticker,rank:i+1,score:98-i,price:price(ticker),close:price(ticker),
      limit_up:price(ticker)===upper(ticker),limit_up_price:upper(ticker),quote_time:day+'T13:19:49+08:00'}));
    const snap={as_of_date:day,updated_at:day+'T13:19:50+08:00',model:mode==='cash'?'F-H2.5':'VC-P2',
      price_mode:'intraday_preview',status:'ok',next_trading_day:next,covered:340,universe:344,top5};
    sql.prepare('INSERT INTO rank_1320_files(session,mode,payload) VALUES(?,?,?)').run(day,mode,JSON.stringify(snap));
    async function api(path,body,headers={},expected=200){
      const req=new Request('https://example.test/api/'+path,{
        headers:{authorization:'Bearer '+(path.startsWith('widget')?token:'mock-login'),...headers},
        ...(body?{method:'POST',body:JSON.stringify(body)}:{})
      });
      const res=await worker.fetch(req,env);
      const data=await res.json();
      assert.equal(res.status,expected,path+' '+(data.error||''));
      return data;
    }
    assert.ok((await api('accounts/a/plan')).locked);
    let {revision}=await api('accounts/a/fill',{requestId:'sale',revision:0,
      fill:{session:day,side:'sell',ticker:'2330',shares:5000,price:100,source:'manual_sell'}});
    if(afterSale)return afterSale({api,stamp,sql,env,revision});
    if(readWidget){
      // Even a temporary reservation or an insert followed by a rollback must fail.
      sql.exec('PRAGMA query_only=ON');
      t.mock.timers.setTime(stamp('13:20:01'));
      const legacy=await api('widget/plan');
      assert.ok(!legacy.tail);
      for(const [path,headers] of [['widget/plan',{'X-M7-Tail':'1'}],['widget/plan?tail=1',{}]]){
        const {tail,...ordinary}=await api(path,null,headers);
        assert.deepEqual(ordinary,legacy);
        assert.equal(tail.status,'ready');
        assert.deepEqual(tail.rows.filter(r=>r.shares).map(r=>[r.ticker,r.shares]),[['8272',mode==='cash'?4300:4000]]);
      }
      sql.exec('PRAGMA query_only=OFF');
    }
    if(purchase){
      t.mock.timers.setTime(stamp('13:23:00'));
      const result=await api('accounts/a/fill',{requestId:'purchase',revision,
        fill:{session:day,side:'buy',ticker:'8272',shares:2000,price:116,source:'manual_buy',
          ...(purchase==='tagged'?{tailReplacement:true}:{})}});
      revision=result.revision;
      assert.equal(result.state.positions.find(p=>p.ticker==='8272').shares,2000);
      assert.ok(!(await api('widget/plan?tail=1')).tail);
    }
    if(readWidget){
      t.mock.timers.setTime(stamp('13:25:00'));
      assert.ok(!(await api('widget/plan?tail=1')).tail);
    }
    t.mock.timers.setTime(stamp('15:30:00'));
    // The close may retain the preview pick or replace it with another stock.
    market(sql,day,[...holdings.slice(1,-1),'6231',qualifies?'8272':'8234']);
    const quotes=Object.fromEntries([...holdings,'8272'].map(k=>[k,{session:day,close:price(k),previousClose:price(k),reference:price(k),corporateAction:false}]));
    sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)')
      .run(day,JSON.stringify({session:day,previousSession:previous,quotes,taiex:40000,previousTaiex:39500}));
    const settled=await api('accounts/a/reconcile',{revision,requestId:'close',session:day,confirmed:true,terms:[]});
    assert.equal(settled.settlement,'settled');
    assert.equal(sql.prepare("SELECT COUNT(*) n FROM ledger WHERE kind='buy'").get().n,purchase?1:0);
    const preview=await api('accounts/a/plan');
    t.mock.timers.setTime(stamp('08:30:00',next));
    const plan=await api('accounts/a/plan');
    assert.ok(plan.locked);
    assert.equal(plan.execution_session,next);
    const frozen=sql.prepare('SELECT payload FROM plans WHERE execution_session=?').get(next).payload;
    const widget=await api('widget/plan?tail=1');
    const output={state:settled.state,preview,plan,frozen,widget};
    if(!purchase)return output;
    assert.equal(settled.state.positions.find(p=>p.ticker==='8272').shares,2000);
    const buys=plan.orders.filter(o=>o.ticker==='8272'&&o.side==='buy');
    if(!qualifies||purchase!=='tagged'){
      assert.equal(buys.length,0);
      assert.ok(!plan.orders.some(o=>o.reason==='tail_topup'));
      if(!qualifies)assert.ok(plan.orders.some(o=>o.ticker==='8272'&&o.side==='sell'));
      return output;
    }
    assert.equal(buys.length,1);
    const [buy]=buys,lot=mode==='cash'?100:1000;
    assert.equal(buy.reason,'tail_topup');
    assert.deepEqual(preview.orders,plan.orders);
    const label={mode,label:'測試'};
    assert.match(JSON.stringify(flexMessage(label,plan,next,'https://example.test/').contents),/尾盤補差額/);
    assert.match(message(label,plan,next,'https://example.test/'),/8272.*尾盤補差額/);
    assert.ok(buy.shares>lot&&buy.shares%lot===0);
    assert.equal(widget.orders.filter(o=>o.side==='buy'&&o.ticker==='8272').length,1);
    // Report two real broker fills against the frozen order for an existing holding.
    t.mock.timers.setTime(stamp('09:02:00',next));
    revision=settled.revision;
    let done=0;
    for(const shares of [lot,buy.shares-lot]){
      const result=await api('accounts/a/fill',{requestId:'buy-'+done,revision,
        fill:{session:next,side:'buy',ticker:'8272',shares,price:116}});
      revision=result.revision;
      done+=shares;
      const positions=result.state.positions.filter(p=>p.ticker==='8272');
      assert.equal(positions.length,1);
      assert.equal(positions[0].shares,2000+done);
      const progress=(await api('accounts/a/plan')).progress.filter(o=>o.side==='buy'&&o.ticker==='8272');
      assert.equal(progress.length,1);
      assert.equal(progress[0].remaining,buy.shares-done);
    }
    assert.ok(!(await api('widget/plan?tail=1')).orders.some(o=>o.ticker==='8272'&&o.side==='buy'));
    return output;
  };
}

test('13:22 recovery after a full manual exit serves the same VC-P2 ranking to a read-only widget and a tagged fill',async t=>{
  await scenario(t,'margin','13:22:00')({afterSale:async({api,stamp,sql,env,revision})=>{
    const account=()=>JSON.parse(sql.prepare("SELECT state FROM accounts WHERE id='a'").get().state);
    const state=account();
    assert.equal(state.editDay.baseline.positions.length,5);
    assert.equal(state.editDay.events[0].fill.source,'manual_sell');
    assert.ok(!state.positions.some(p=>p.ticker==='2330'));
    const readRank=()=>JSON.parse(sql.prepare("SELECT payload FROM rank_1320_files WHERE session=? AND mode='margin'").get(day).payload);
    const snap=readRank();
    snap.updated_at=day+'T13:20:30+08:00';
    // The recovery can supply a candidate but never the live replacement price.
    for(const row of snap.top5){
      row.quote_time=day+'T13:20:25+08:00';
      if(row.ticker==='8272')row.close=row.price=115;
    }
    const codes=[...holdings,...top,...Array.from({length:snap.universe-holdings.length-top.length},(_,i)=>String(4000+i))];
    const base={schema:1,date:day,previous,index:Array(20).fill(40000),
      stocks:Object.fromEntries(codes.map(name=>[name,{name,margin:true}]))};
    sql.prepare('INSERT INTO rank_base(id,session,payload) VALUES(1,?,?)').run(day,JSON.stringify(base));
    sql.prepare("UPDATE rank_1320_files SET payload=? WHERE session=? AND mode='margin'").run(JSON.stringify({
      ...snap,status:'unavailable',updated_at:day+'T13:21:57+08:00',covered:null,universe:null,top5:[]
    }),day);
    const widget=async()=>{
      sql.exec('PRAGMA query_only=ON');
      try{return await api('widget/plan',null,{'X-M7-Tail':'1','X-M7-Plan':'1'})}
      finally{sql.exec('PRAGMA query_only=OFF')}
    };
    t.mock.timers.setTime(stamp('13:22:00'));
    assert.equal((await widget()).tail?.status,'unavailable');
    await recoverMarginPreview(env,{scheduledTime:stamp('13:22:00'),clock:Date.now,
      request:async()=>Response.json({inputs_sha256:await marginInputsHash(base),snapshot:snap})});
    assert.deepEqual(readRank().top5,snap.top5);
    t.mock.timers.setTime(stamp('13:22:05'));
    const {tail}=await widget();
    assert.equal(tail?.status,'ready');
    assert.deepEqual(tail.rows.map(r=>r.ticker),top);
    assert.equal(tail.rows[0].reason,'漲停');
    const picks=tail.rows.filter(r=>r.shares);
    assert.deepEqual(picks.map(r=>[r.ticker,r.shares,r.price,r.quoteTime]),[['8272',4000,116,'13:22:00']]);
    assert.deepEqual(account(),state);
    assert.equal(sql.prepare("SELECT count(*) n FROM ledger WHERE kind='buy'").get().n,0);
    t.mock.timers.setTime(stamp('13:23:00'));
    const fill={session:day,side:'buy',source:'manual_buy',shares:2000,price:116,tailReplacement:true};
    await api('accounts/a/fill',{requestId:'off-list',revision,fill:{...fill,ticker:'9999'}},{},409);
    const result=await api('accounts/a/fill',{requestId:'replacement',revision,fill:{...fill,ticker:picks[0].ticker}});
    assert.equal(result.state.editDay.events.at(-1).fill.tailReplacement,true);
    assert.equal(result.state.positions.find(p=>p.ticker==='8272')?.shares,2000);
    assert.equal(sql.prepare("SELECT count(*) n FROM ledger WHERE kind='buy'").get().n,1);
  }});
});

for(const mode of ['cash','margin']){
  test(mode+' intraday confirmation preserves tail eligibility, corrected sales and a single real close',async t=>{
    await scenario(t,mode)({afterSale:async({api,stamp,sql,env,revision})=>{
      const setTime=time=>t.mock.timers.setTime(stamp(time));
      const confirm=async(requestId,revision)=>{
        const r=await api('accounts/a/reconcile',{requestId,revision,session:day,confirmed:true,terms:[]});
        assert.equal(r.settlement,'waiting');
        assert.deepEqual(r.state.pending_close,{session:day,terms:[],confirmed:true});
        assert.equal(r.state.last_close,previous);
        return r;
      };
      const widget=()=>api('widget/plan',null,{'X-M7-Tail':'1','X-M7-Plan':'1'});
      const picks=async()=>{
        const p=await widget();
        assert.equal(p.session,day);
        assert.equal(p.tail?.status,'ready');
        assert.equal(p.tail.missing,0);
        return p.tail.rows.filter(r=>r.shares).map(r=>[r.ticker,r.shares]);
      };
      setTime('12:29:00');
      const first=await confirm('first',revision);
      // Retrying the same request is safe. A new one cannot overwrite terms.
      const retry=await api('accounts/a/reconcile',{requestId:'first',revision,session:day,confirmed:true,terms:[]});
      assert.equal(retry.revision,first.revision);
      await api('accounts/a/reconcile',{requestId:'second',revision:first.revision,session:day,confirmed:true,terms:[{}]},{},409);
      const fill={session:day,side:'sell',source:'manual_sell',ticker:'2330',price:90,shares:2000};
      await api('accounts/a/edit',{requestId:'premature',targetId:'sale',revision:first.revision,session:day,fill},{},409);
      setTime('13:19:59');
      assert.equal((await widget()).tail,undefined);
      setTime('13:20:01');
      sql.exec('PRAGMA query_only=ON');
      assert.deepEqual(await picks(),[['8272',mode==='cash'?4300:4000]]);
      sql.exec('PRAGMA query_only=OFF');
      const reopened=await api('accounts/a/cancelclose',{requestId:'open',revision:first.revision,session:day});
      assert.equal(reopened.state.pending_close,undefined);
      assert.deepEqual(reopened.state.editDay,first.state.editDay);
      assert.equal(reopened.state.editDay.events[0].id,'sale');
      assert.equal(reopened.state.positions.some(p=>p.ticker==='2330'),false);

      // Correct the full exit to a partial fill. A later fill clears the position again.
      const partial=await api('accounts/a/edit',{requestId:'edit',targetId:'sale',revision:reopened.revision,session:day,fill});
      assert.equal(partial.state.positions.find(p=>p.ticker==='2330').shares,3000);
      assert.equal((await widget()).tail,undefined);
      const final=await api('accounts/a/fill',{requestId:'rest',revision:partial.revision,fill:{...fill,shares:3000}});
      const again=await confirm('second',final.revision);
      assert.equal(again.state.editDay.events.length,2);
      assert.deepEqual(await picks(),[['8272',mode==='cash'?3800:3000]]);
      setTime('13:25:00');
      assert.equal((await widget()).tail,undefined);

      // Even if evidence is present early, confirmation must not advance the ledger.
      const quotes=Object.fromEntries(holdings.map(k=>[k,{session:day,close:100,previousClose:100,reference:100,corporateAction:false}]));
      sql.prepare('INSERT INTO close_evidence(session,payload) VALUES(?,?)')
        .run(day,JSON.stringify({session:day,previousSession:previous,quotes,taiex:40000,previousTaiex:39500}));
      const booked=()=>sql.prepare("SELECT COUNT(*) n FROM ledger WHERE json_extract(payload,'$.phase')='settled'").get().n;
      setTime('13:29:59');
      assert.equal((await settlePending(env)).waiting,1);
      assert.equal((await api('accounts/a/performance?closePreview=1')).preview,false);
      assert.equal(booked(),0);
      setTime('14:00:00');
      assert.equal((await settlePending(env)).settled,1);
      assert.equal((await settlePending(env)).settled,0);
      assert.equal(booked(),1);
      const {state}=await api('accounts/a');
      assert.equal(state.last_close,day);
      assert.equal(state.pending_close,undefined);
      assert.equal(state.performance.curve.length,1);
    }});
  });

  test(mode+' tail reads after a sale leave settlement and the entire next-day plan unchanged',async t=>{
    const run=scenario(t,mode);
    const control=await run({readWidget:false});
    assert.deepEqual(control.plan.orders.map(o=>o.side+' '+o.ticker),['sell 1301','buy 6231','buy 8234']);
    assert.deepEqual(await run(),control);
  });

  test(mode+' only an explicitly reported tail buy still selected at the close gets one fillable difference order',async t=>{
    const run=scenario(t,mode);
    const baseline=await run({readWidget:false,qualifies:true});
    assert.deepEqual(await run({qualifies:true}),baseline);
    const target=baseline.plan.orders.find(o=>o.ticker==='8272'&&o.side==='buy').gross;
    await run({purchase:'manual',qualifies:true});
    await run({purchase:'tagged',qualifies:false});
    const tagged=await run({purchase:'tagged',qualifies:true});
    const gap=tagged.plan.orders.find(o=>o.reason==='tail_topup');
    assert.equal(gap.reason_detail.target_gross,target);
    assert.equal(gap.reason_detail.paid_gross,232000);
    assert.equal(gap.reason_detail.difference,target-232000);
    assert.ok(gap.gross>0&&gap.gross<=target-232000);
  });
}
