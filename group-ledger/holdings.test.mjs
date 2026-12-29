import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {holdingsReply} from './holdings.mjs';

const opening={date:'2026-06-01',capital:10000,cash:8000,members:3,closedCost:0,realized:0,dividends:0,
  positions:[{ticker:'1234',name:'示範',shares:100,cost:2000}]};
function fixture(t){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  sql.exec("INSERT INTO binding VALUES(1,'group','owner','active')");
  const db={prepare:q=>({bind:(...p)=>({all:()=>({results:sql.prepare(q).all(...p)})})})};
  const ask=(group='group',gen='active')=>holdingsReply(db,group,gen,'2026-06-03');
  const add=(gen='active',enabled=1)=>sql.prepare('INSERT INTO opening VALUES(?,?,?)').run(gen,JSON.stringify(opening),enabled);
  const fill=(action,shares,amount,day='2026-06-03',gen='active')=>sql.prepare(`INSERT INTO tickets
    (id,message_id,day,generation,data,action,expires,confirmed,event_id) VALUES(?,?,?,?,?,?,1,?,?)`)
    .run(crypto.randomUUID(),crypto.randomUUID(),day,gen,JSON.stringify({ticker:'1234',shares,amount}),
      action,action?1:null,action?crypto.randomUUID():null);
  return {sql,ask,add,fill};
}

test('holdings require an approved opening matching the current binding',async t=>{
  const {sql,ask,add}=fixture(t);
  add('old');add('active',0);
  assert.match((await ask()).text,/尚無/);
  sql.exec('UPDATE opening SET enabled=1');
  assert.match((await ask('other')).text,/尚無/);
  assert.match((await ask('group','old')).text,/尚無/);
  assert.match((await ask()).text,/100 股/);
  sql.exec('DELETE FROM binding');
  assert.match((await ask()).text,/尚無/);
});

test('holdings use only confirmed in-range fills in ledger order without any writes or quotes',async t=>{
  const {sql,ask,add,fill}=fixture(t);
  add();
  fill('buy',10,600,'2026-06-01');
  fill('buy',100,3000);
  fill('sell',50,1400);
  fill(null,1,10);
  fill('cancel',1,10);
  fill('sell',20,400,'2026-06-04');
  fill('buy',10,200,'2026-06-02','old');
  sql.exec('PRAGMA query_only=ON');
  const result=await ask();
  assert.equal(result.type,'text');
  assert.match(result.text,/2026-06-03/);
  assert.match(result.text,/1234 示範\n150 股.*25\.00 元/);
  assert.match(result.text,/6,400 元/);
});

test('full sale leaves cash only and overselling never reports partial holdings',async t=>{
  const {ask,add,fill}=fixture(t);
  add();
  fill('sell',100,2050);
  assert.match((await ask()).text,/10,050 元[\s\S]+沒有持股/);
  fill('sell',1,25);
  assert.match((await ask()).text,/待核對/);
});
