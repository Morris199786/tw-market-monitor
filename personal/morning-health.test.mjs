import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {morningHealth} from './morning-health.mjs';

test('aggregate delivery check covers reference and regular morning slots, without account data',async t=>{
 const sql=new DatabaseSync(':memory:');
 t.after(()=>sql.close());
 const day='2026-12-18',signal='2026-12-17';
 sql.exec(`CREATE TABLE signals(session,execution_session,payload);
 CREATE TABLE close_evidence(session);
 CREATE TABLE accounts(id,enabled,archived,tracking,push_slot,push_both,created_at);
 CREATE TABLE delivery_slots(account_id,execution_session,slot,status);
 CREATE TABLE reference_deliveries(account_id,execution_session,slot,status);
 INSERT INTO accounts VALUES('a',1,0,'manual','morning',0,'2026-12-12'),
  ('b',1,0,'manual','evening',1,'2026-12-12'),('c',1,0,'manual','evening',0,'2026-12-12'),
  ('d',1,0,'manual','morning',0,'2026-12-18 00:31:00'),('e',0,0,'manual','morning',0,'2026-12-12');
 INSERT INTO signals VALUES('2026-12-17','2026-12-18','{"date":"2026-12-17","cash_model":"F-H2.5","margin_model":"VC-P2","stocks":{},"margin_stocks":{}}');`);
 const query=(q,params)=>sql.prepare(q).all(...params);
 const check=async stage=>assert.deepEqual(await morningHealth(query,day,true),{signal,session:day,stage});
 await assert.rejects(morningHealth(query,day,false),/Missing/);
 sql.exec("INSERT INTO close_evidence VALUES('2026-12-17')");
 assert.equal((await morningHealth(query,day,false)).stage,'signal_ready');
 await check('incomplete');
 sql.exec(`INSERT INTO delivery_slots VALUES('a','2026-12-18','morning','sent'),('b','2026-12-18','evening','sent');
 INSERT INTO reference_deliveries VALUES('b','2026-12-18','morning','uncertain')`);
 await check('incomplete');
 sql.exec("UPDATE reference_deliveries SET status='sent'");
 await check('all_accepted');
 sql.exec("INSERT INTO delivery_slots VALUES('b','2026-12-18','morning','sent')");
 await check('incomplete');
 sql.exec("UPDATE accounts SET enabled=0");
 await check('no_active_subscriptions');
});
