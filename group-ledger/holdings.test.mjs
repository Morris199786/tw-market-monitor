import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {holdingsCard,holdingsReply} from './holdings.mjs';

const texts=node=>node.type==='text'?[node.text]:(node.contents||[]).flatMap(texts);
const table=card=>card.contents.body.contents.slice(1,-1).map(texts);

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
  assert.deepEqual(table(await ask()).at(-1),['1234','示範','100','20.00']);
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
  assert.equal(result.type,'flex');
  assert.equal(result.contents.type,'bubble');
  assert.match(result.altText,/2026-06-03.*1 檔/);
  assert.deepEqual(texts(result.contents.body.contents[0]),['群組持股','1 檔','2026/06/03','剩餘現金','6,400','持股成本','3,750']);
  assert.deepEqual(table(result),[['代號','股票','股數','均價'],['1234','示範','150','25.00']]);
  assert.doesNotMatch(JSON.stringify(result),/action|postback|group|active|https:/);
});

test('full sale leaves cash only and overselling never reports partial holdings',async t=>{
  const {ask,add,fill}=fixture(t);
  add();
  fill('sell',100,2050);
  const empty=await ask();
  assert.match(texts(empty.contents.body).join(' '),/10,050 持股成本 0 目前沒有持股/);
  fill('sell',1,25);
  assert.match((await ask()).text,/待核對/);
});

test('holdings keep exact aggregate basis, cents, fractional-lot shares and ticker without a name',async t=>{
  const {sql,ask}=fixture(t);
  const input={...opening,cash:7999.95,positions:[{ticker:'00001A',shares:1234,cost:2000.05}]};
  sql.prepare("INSERT INTO opening VALUES('active',?,1)").run(JSON.stringify(input));
  const result=await ask();
  assert.deepEqual(texts(result.contents.body.contents[0]).slice(-4),['剩餘現金','7,999.95','持股成本','2,000.05']);
  assert.deepEqual(table(result)[1],['00001A','—','1,234','1.62']);
});

test('ten stocks fit one bubble, extra pages respect Flex byte limits and the display cap',()=>{
  const positions=Array.from({length:41},(_,i)=>({ticker:String(10000+i)+'A',name:'範例'.repeat(12),
    shares:12345678,average:1234.56}));
  const card=n=>holdingsCard({cash:12345678.99,heldCost:12345678.91,positions:positions.slice(0,n)},'2026-06-03');
  const size=x=>Buffer.byteLength(JSON.stringify(x),'utf8');
  const ten=card(10);
  assert.equal(ten.contents.type,'bubble');
  assert.equal(table(ten).length,11);
  assert.ok(size(ten.contents)<12000);
  for(const n of [11,20,40,41]){
    const result=card(n);
    assert.equal(result.contents.type,'carousel');
    assert.ok(size(result.contents)<50000);
    const pages=result.contents.contents;
    assert.equal(pages.length,Math.ceil(Math.min(n,40)/10));
    assert.ok(pages.every(b=>size(b)<12000));
    const codes=pages.flatMap(b=>table({contents:b}).slice(1).map(row=>row[0]));
    assert.deepEqual(codes,positions.slice(0,Math.min(n,40)).map(p=>p.ticker));
    assert.equal(JSON.stringify(result).includes('僅列前 40 檔'),n>40);
  }
});
