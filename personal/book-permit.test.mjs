import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {installExcelPermit} from './book-permit.mjs';

const digest=createHash('sha256').update('example summary').digest('hex');
const user='U'+'a'.repeat(32),other='U'+'c'.repeat(32),alias='e'.repeat(64);
function fixture(t){
 const db=new DatabaseSync(':memory:'),chat=new DatabaseSync(':memory:');
 t.after(()=>{db.close();chat.close()});
 db.exec(readFileSync(new URL('./intraday-schema.sql',import.meta.url),'utf8'));
 chat.exec(`CREATE TABLE excel_permit(singleton INTEGER PRIMARY KEY,alias TEXT);
 CREATE TABLE excel_recipients(alias TEXT,recipient TEXT,enabled INTEGER,changed_at INTEGER);
 CREATE TABLE excel_unfollows(recipient TEXT,changed_at INTEGER);`);
 const q=d=>(sql,params=[])=>d.prepare(sql).all(...params);
 const pin=()=>installExcelPermit(q(db),(sql,params)=>{
  assert.equal(params.length,1);
  assert.match(params[0],/^[a-f0-9]{64}$/);
  return q(chat)(sql,params);
 },digest);
 const add=(id,owner,title='Example Summary')=>db.prepare('INSERT INTO investment_books(id,owner,active,label,sheets) VALUES(?,?,1,?,?)').run(id,owner,title,'[]');
 const get=()=>db.prepare('SELECT * FROM investment_excel_permit').get();
 return {db,chat,pin,add,get};
}
test('same name, missing, inactive, or conflicting identity never automatically acquire a grant',async t=>{
 const {db,pin,add,get}=fixture(t);
 assert.equal(await pin(),'NOT_UNIQUE');
 add('a',user);add('b',other,'  EXAMPLE summary ');
 assert.equal(await pin(),'NOT_UNIQUE');
 db.exec("DELETE FROM investment_books WHERE id='b';UPDATE investment_books SET active=0");
 assert.equal(await pin(),'NO_OWNER');
 db.exec('UPDATE investment_books SET active=1');
 db.prepare("INSERT INTO investment_excel_subscriptions VALUES('a',?,?,1,0)").run(other,alias);
 assert.equal(await pin(),'NO_OWNER');
 assert.equal(get(),undefined);
});
test('existing verified identity stays pinned through label changes and never follows a reassigned book',async t=>{
 const {db,chat,pin,add,get}=fixture(t);
 add('a',user);
 db.prepare("INSERT INTO investment_excel_subscriptions VALUES('a',?,?,1,0)").run(user,alias);
 chat.prepare('INSERT INTO excel_recipients VALUES(?,?,1,3)').run(alias,other);
 assert.equal(await pin(),'LINKED');
 assert.deepEqual({...get()},{singleton:1,book:'a',owner:user,recipient:alias});
 db.exec("UPDATE investment_books SET label='revised'");
 assert.equal(await pin(),'LINKED');
 db.prepare('UPDATE investment_books SET owner=?').run(other);
 assert.equal(await pin(),'NO_OWNER');
 assert.equal(get().owner,user);
});
test('fresh enrollment shares only an opaque alias without enabling notifications or overwriting a different grant',async t=>{
 const {db,chat,pin,add,get}=fixture(t);
 add('a',user);add('b',other,'A different title');
 assert.equal(await pin(),'READY');
 const {recipient}=get();
 assert.equal(chat.prepare('SELECT alias FROM excel_permit').get().alias,recipient);
 assert.equal(db.prepare('SELECT 1 FROM investment_excel_subscriptions').get(),undefined);
 assert.equal(chat.prepare('SELECT 1 FROM excel_recipients').get(),undefined);
 assert.equal(await pin(),'READY');
 assert.equal(get().recipient,recipient);
 chat.prepare('UPDATE excel_permit SET alias=?').run(alias);
 assert.equal(await pin(),'MISMATCH');
 assert.equal(chat.prepare('SELECT alias FROM excel_permit').get().alias,alias);
});
