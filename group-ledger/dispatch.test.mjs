import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
import {dispatch,trigger} from './dispatch.mjs';

test('private scheduler grant is single use, cannot change targets, and expires',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(readFileSync(new URL('schema.sql',import.meta.url),'utf8'));
  const query=(sql,p=[])=>db.prepare(sql).all(...p);
  const env={DB:{prepare(sql){return {bind(...p){return {first:()=>query(sql,p)[0]}}}}}};
  const origin='https://ai-group-ledger.fixture.workers.dev';
  let last;
  t.mock.method(globalThis,'fetch',(url,init)=>{
    last=new Request(url,init);
    return worker.fetch(last,env);
  });
  assert.equal((await worker.fetch(new Request(origin+'/internal/dispatch',{method:'POST'}),env)).status,404);
  await assert.rejects(trigger(query,'https://example.invalid','daily'));
  await trigger(query,origin,'probe');
  assert.equal((await worker.fetch(last,env)).status,404);
  await trigger(query,origin,'daily');
  assert.equal(query('SELECT * FROM dispatch_grants').length,0);
  await assert.rejects(trigger(query,origin,'daily',Date.now()-120000));
  assert.equal((await dispatch(last,env)).status,404);
});
