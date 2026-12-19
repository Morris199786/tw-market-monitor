import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import worker from './worker.mjs';
import {initial} from './ledger.mjs';

const day='2026-12-21',previous='2026-12-18',next='2026-12-22';
const stamp=time=>Date.parse(day+'T'+time+'+08:00');
const token='m7w_'+'e'.repeat(64);
const v14={'X-M7-Tail':'1'},v15={...v14,'X-M7-Plan':'1'};
const picks=tail=>tail.rows.filter(r=>r.shares).map(r=>[r.ticker,r.price,r.shares]);

function database(sql){
  for(const file of ['schema.sql','intraday-schema.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));
  sql.exec('ALTER TABLE accounts ADD COLUMN archived INTEGER DEFAULT 0; ALTER TABLE accounts ADD COLUMN push_both INTEGER DEFAULT 0');
  return {
    prepare(query){
      const stmt=sql.prepare(query);
      const bind=(...a)=>({first:()=>stmt.get(...a),all:()=>({results:stmt.all(...a)}),run:()=>({meta:stmt.run(...a)})});
      return {...bind(),bind};
    },
    batch(statements){
      sql.exec('BEGIN');
      try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results}
      catch(e){sql.exec('ROLLBACK');throw e}
    }
  };
}

for(const mode of ['cash','margin']){
  test(mode+' 13:20 stops before a reported sale are read-only, and only real sales become funded replacements',async t=>{
    const sql=new DatabaseSync(':memory:');
    t.after(()=>sql.close());
    const env={DB:database(sql),LINE_LOGIN_CHANNEL_ID:'mock'};
    const state=initial(mode,3000000),stocks={},quotes=new Map(),unexpected=[];
    state.last_close=previous;
    // 2330 meets both tests, 2454 only the daily loss, 2317 only the holding loss.
    const quote=(c,y,z,u)=>quotes.set(c,{c,n:c,d:'20261221',t:'13:20:00',ex:'tse',
      y,z,u,v:5000,o:y,h:Math.max(y,z),l:Math.min(y,z)});
    for(const [ticker,mark,price] of [['2330',92,84],['2454',100,91],['2317',90,84],['2308',100,100],['1301',100,100]]){
      const principal=mode==='margin'?300000:0;
      state.positions.push({ticker,shares:5000,entry_adjusted:100,entry_date:'2026-12-01',mark,cost_basis:500000,principal,interest:0});
      state.cash-=500000-principal;
      stocks[ticker]={name:ticker,eligible:true,vc_eligible:true,close:mark,score:90};
      quote(ticker,mark,price,Math.floor(mark*1.1));
    }
    const signal={schema:1,date:previous,stocks,scores:[35],score_dates:[previous],cash_model:'F-H2.5',margin_model:'VC-P2'};
    sql.prepare('INSERT INTO signals(session,execution_session,payload) VALUES(?,?,?)').run(previous,day,JSON.stringify(signal));
    sql.prepare("INSERT INTO accounts(id,owner,label,mode,tracking,state,created_at) VALUES('a','owner','A',?,'manual',?,'2026-12-01 08:00:00')").run(mode,JSON.stringify(state));
    sql.prepare("INSERT INTO widget_access(account_id,token_hash) VALUES('a',?)").run(createHash('sha256').update(token).digest('hex'));
    const top5=['6614','8272','6231','8234','3147'].map((ticker,i)=>{
      const price=i===0?110:101;
      quote(ticker,100,price,110);
      return {ticker,name:ticker,rank:i+1,score:98-i,price,close:price,limit_up:i===0,limit_up_price:110,quote_time:day+'T13:19:49+08:00'};
    });
    const snap={as_of_date:day,updated_at:day+'T13:19:50+08:00',model:mode==='cash'?'F-H2.5':'VC-P2',
      price_mode:'intraday_preview',status:'ok',next_trading_day:next,covered:340,universe:344,top5};
    sql.prepare('INSERT INTO rank_1320_files(session,mode,payload) VALUES(?,?,?)').run(day,mode,JSON.stringify(snap));

    t.mock.timers.enable({apis:['Date'],now:stamp('13:19:59')});
    t.mock.method(globalThis,'fetch',async (url,options)=>{
      if(url==='https://api.line.me/oauth2/v2.1/verify')
        return Response.json({iss:'https://access.line.me',aud:'mock',sub:'owner',exp:Date.now()/1000+7200});
      const {hostname,searchParams}=new URL(url);
      if(hostname!=='mis.twse.com.tw'||options?.body||options?.headers?.Authorization){
        unexpected.push(url);throw Error('Unexpected request');
      }
      const channels=searchParams.get('ex_ch').split('|');
      return Response.json({rtcode:'0000',msgArray:[...quotes.values()].filter(q=>channels.includes('tse_'+q.c+'.tw'))});
    });
    async function api(path,headers={},body){
      const authorization='Bearer '+(path==='widget/plan'?token:'mock-login');
      const res=await worker.fetch(new Request('https://example.test/api/'+path,{headers:{authorization,...headers},
        ...(body?{method:'POST',body:JSON.stringify(body)}:{})}),env);
      const data=await res.json();
      assert.equal(res.status,200,path+' '+(data.error||''));
      return data;
    }
    const widget=headers=>api('widget/plan',headers);
    const plan=await api('accounts/a/plan');
    assert.ok(plan.locked);
    assert.deepEqual(plan.orders,[]);
    sql.exec('PRAGMA query_only=ON');
    assert.deepEqual(await widget(v15),await widget());
    t.mock.timers.setTime(stamp('13:20:03'));
    const legacy=await widget();
    assert.deepEqual(await widget(v14),legacy);
    const {tail,...regular}=await widget(v15);
    assert.deepEqual(regular,legacy);
    assert.equal(tail?.status,'ready');
    assert.doesNotMatch(JSON.stringify(tail),/positions|cost_basis|principal|owner|2454|2317|2308|1301/);
    assert.deepEqual(tail.exits.map(x=>[x.ticker,x.price,x.shares,x.quoteTime]),[['2330',84,5000,'13:20:00']]);
    assert.ok(Math.abs(tail.exits[0].holdReturn+16)<.01);
    assert.ok(Math.abs(tail.exits[0].dayReturn+8.696)<.01);
    assert.equal(tail.rows[0].reason,'漲停');
    assert.deepEqual(picks(tail),[['8272',101,mode==='cash'?4100:4000]]);
    assert.equal(tail.rows[1].conditional,true);
    // A new print above the thresholds must withdraw both the alert and its assumed sale.
    t.mock.timers.setTime(stamp('13:20:20'));
    quote('2330',92,88,101);
    quotes.get('2330').t='13:20:19';
    const refreshed=await widget(v15);
    assert.ok(!refreshed.tail?.exits?.length&&!refreshed.tail?.rows?.some(x=>x.shares));
    assert.deepEqual(await api('accounts/a/plan'),plan);
    assert.deepEqual(JSON.parse(sql.prepare("SELECT state FROM accounts WHERE id='a'").get().state),state);
    assert.equal(sql.prepare('SELECT COUNT(*) n FROM ledger').get().n,0);

    sql.exec('PRAGMA query_only=OFF');
    await api('accounts/a/fill',{}, {requestId:'real-sale',revision:0,
      fill:{session:day,side:'sell',ticker:'2330',shares:5000,price:88,source:'manual_sell'}});
    sql.exec('PRAGMA query_only=ON');
    const funded=(await widget(v15)).tail;
    assert.ok(!funded.exits?.length);
    assert.ok(!funded.rows[1].conditional);
    assert.deepEqual(picks(funded),picks((await widget(v14)).tail));
    assert.deepEqual(picks(funded),[['8272',101,mode==='cash'?4300:4000]]);
    t.mock.timers.setTime(stamp('13:25:00'));
    assert.deepEqual(await widget(v15),await widget());
    assert.deepEqual(unexpected,[]);
  });
}
