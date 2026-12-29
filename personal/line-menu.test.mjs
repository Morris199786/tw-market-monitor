import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import worker from './worker.mjs';
import {installMenu,releaseSchema} from './install-line-menu.mjs';
import {menuDefinition,release,imageDigest} from './line-menu.mjs';

const url='https://m7-personal.morris860910.workers.dev/internal/line-menu';
const app='https://liff.line.me/2013012923-nYuE7evg';
const png=readFileSync(new URL('./line-menu.png',import.meta.url));
const id='richmenu-'+'1'.repeat(32),old='richmenu-'+'2'.repeat(32);

test('four compact areas align with the compact PNG and the four direct LIFF destinations',()=>{
 const menu=menuDefinition();
 assert.equal(createHash('sha256').update(png).digest('hex'),imageDigest);
 assert.equal(png.subarray(1,4).toString(),'PNG');
 assert.ok(png.length<1000000);
 assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[2500,843]);
 assert.deepEqual(menu.size,{width:2500,height:843});
 assert.equal(menu.selected,true);
 assert.equal(menu.chatBarText,'功能選單');
 const titles=['今日策略','成交回報','我的持股','個人績效'];
 assert.equal(menu.areas.length,4);
 for(const [i,view] of ['plan','fill','holding','performance'].entries()){
  const {bounds,action}=menu.areas[i];
  assert.deepEqual(bounds,{width:1250,height:i>1?421:422,x:i%2?1250:0,y:i>1?422:0});
  assert.deepEqual(action,{type:'uri',label:titles[i],uri:app+'?view='+view});
 }
});

test('every pixel of the compact menu has exactly one destination, including both seams',()=>{
 const {areas,size:{width,height}}=menuDefinition();
 const hits=new Uint8Array(width*height);
 for(const [i,{bounds:b}] of areas.entries()){
  for(let y=b.y;y<b.y+b.height;y++)for(let x=b.x;x<b.x+b.width;x++){
   const pos=y*width+x;
   if(hits[pos])assert.fail('overlapping areas');
   hits[pos]=i+1;
  }
 }
 assert.ok(!hits.includes(0));
 for(const [y,left,right] of [[0,1,2],[421,1,2],[422,3,4],[842,3,4]]){
  assert.deepEqual([0,1249,1250,2499].map(x=>hits[y*width+x]),[left,left,right,right]);
 }
});

function fixture(t,initial=old){
 t.mock.method(console,'log',()=>{}); // Do not emit production markers from the fake LINE server.
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec(releaseSchema);
 const query=async(sql,params=[])=>({meta:db.prepare(sql).run(...params)});
 const env={APP_URL:app,LINE_CHANNEL_ACCESS_TOKEN:'fake',DB:{
  prepare:sql=>({bind:(...params)=>({
   first:async()=>db.prepare(sql).get(...params),
   run:async()=>query(sql,params)
  })})
 }};
 const state={active:initial,requests:[],menus:0,flips:0};
 t.mock.method(globalThis,'fetch',async(input,opts)=>{
  if(input===url){
   const req=new Request(input,opts);
   state.claim=req.clone();
   return worker.fetch(req,env);
  }
  const u=new URL(input),method=opts.method,route=u.pathname.replace(/^\/v2\/bot\//,'');
  assert.equal(opts.redirect,'manual');
  if(method==='GET')assert.ok(!('body' in opts));
  assert.equal(opts.headers.Authorization,'Bearer fake');
  assert.equal(u.origin,route.endsWith('/content')?'https://api-data.line.me':'https://api.line.me');
  const op=method+' '+route;
  state.requests.push(op);
  if(op===state.redirect)return Response.redirect('https://example.invalid/',302);
  if(op===state.fail)return Response.json({message:'fake secret error'},{status:400});
  if(op==='GET info')return Response.json({basicId:state.wrongBot?'other':'@809vajpm'});
  if(op==='GET user/all/richmenu'){
   if(state.changeDuringUpload&&state.uploaded)state.active='richmenu-'+'3'.repeat(32);
   if(state.active==='manager')return Response.json({message:'The richmenu is owned by another channel'},{status:403});
   return state.active?Response.json({richMenuId:state.active}):Response.json({message:'no default richmenu'},{status:404});
  }
  if(op==='POST richmenu/validate'){
   assert.deepEqual(JSON.parse(opts.body),menuDefinition());
   return Response.json({});
  }
  if(op==='POST message/validate/push'){
   const body=JSON.parse(opts.body);
   assert.deepEqual(Object.keys(body),['messages']);
   assert.equal(body.messages.length,2);
   for(const msg of body.messages){
    const buttons=msg.contents.footer.contents.filter(x=>x.action);
    assert.deepEqual(buttons.map(b=>new URL(b.action.uri).searchParams.get('view')),['plan','fill']);
   }
   return Response.json({});
  }
  if(op==='POST richmenu'){
   state.menus++;
   assert.deepEqual(JSON.parse(opts.body),menuDefinition());
   return Response.json({richMenuId:id});
  }
  if(op==='GET richmenu/'+id){
   const menu=menuDefinition();
   if(state.mismatch)menu.areas[1].action.uri=app;
   return Response.json({...menu,richMenuId:id});
  }
  if(op==='POST richmenu/'+id+'/content'){
   assert.equal(opts.headers['Content-Type'],'image/png');
   assert.deepEqual(Buffer.from(opts.body),png);
   state.uploaded=true;
   return Response.json({});
  }
  if(op==='GET richmenu/'+id+'/content')return state.uploaded?
   new Response(state.corrupt?'bad':png):new Response(null,{status:404});
  if(op==='POST user/all/richmenu/'+id){
   assert.equal(state.uploaded,true);
   state.flips++;
   state.active=id;
   return Response.json({});
  }
  throw Error('unapproved LINE API request '+op);
 });
 return {db,env,state,query,record:()=>db.prepare('select * from line_menu_release').get()};
}

for(const initial of [null,old,'manager'])test('publish once, verify the default and preserve previous '+(initial||'none'),async t=>{
 const {env,state,query,record}=fixture(t,initial);
 await installMenu(query);
 assert.equal(state.active,id);
 assert.equal(record().previous,initial||'none');
 assert.equal(record().published,1);
 assert.equal(record().ticket,null);
 assert.equal((await worker.fetch(state.claim,env)).status,403);
 const count=state.requests.length;
 state.active=old; // A later administrator change must survive a redeploy.
 await installMenu(query);
 assert.equal(state.requests.length,count);
 assert.equal(state.flips,1);
 assert.equal(state.menus,1);
});

test('compact menu supersedes the original menu once and preserves the rollback target',async t=>{
 const {db,query,state}=fixture(t,old);
 await query("INSERT INTO line_menu_release(name,candidate,expires,published) VALUES(?,?,0,1)",['M7 個人策略 20261229-v1',old]);
 await installMenu(query);
 await installMenu(query);
 assert.equal(state.active,id);
 assert.equal(state.flips,1);
 const rows=db.prepare('SELECT name,previous,candidate,published FROM line_menu_release ORDER BY name').all();
 assert.equal(rows.length,2);
 assert.equal(rows[0].candidate,old);
 assert.equal(rows[1].name,release);
 assert.equal(rows[1].previous,old);
 assert.equal(rows[1].published,1);
});

test('reject missing, expired and wrong tickets or a substituted artwork without any LINE request',async t=>{
 const {env,state,query}=fixture(t),key='a'.repeat(64);
 const post=(token,body=png)=>worker.fetch(new Request(url,{method:'POST',body,
  headers:{authorization:'Bearer '+token,'content-type':'image/png'}}),env);
 assert.equal((await worker.fetch(new Request(url),env)).status,404);
 assert.equal((await post('no')).status,401);
 const hash=createHash('sha256').update(key).digest('hex');
 await query('INSERT INTO line_menu_release(name,ticket,expires) VALUES(?,?,0)',[release,hash]);
 assert.equal((await post(key)).status,403);
 await query('UPDATE line_menu_release SET expires=?',[Math.floor(Date.now()/1000)+60]);
 assert.equal((await post('b'.repeat(64))).status,403);
 assert.equal((await post(key,'not the menu')).status,400);
 assert.equal((await post(key)).status,403);
 assert.deepEqual(state.requests,[]);
});

for(const [op,stage] of [['GET info','bot'],['GET user/all/richmenu','read-default']])
 test('reject LINE redirects without forwarding credentials on '+op,async t=>{
  const {state,query,record}=fixture(t);
  state.redirect=op;
  await assert.rejects(installMenu(query),new RegExp('step='+stage+' LINE_HTTP=302'));
  assert.equal(state.requests.at(-1),op);
  assert.equal(state.menus,0);
  assert.equal(record().published,0);
 });

for(const name of ['wrongBot','corrupt','mismatch','changeDuringUpload','POST message/validate/push','POST richmenu/validate','GET user/all/richmenu'])
 test('stop before setting a default on '+name,async t=>{
  const {state,query,record}=fixture(t);
  if(name.includes(' '))state.fail=name;
  else state[name]=true;
  await assert.rejects(installMenu(query),e=>e.message.includes('LINE_MENU failed')&&!e.message.includes('fake'));
  assert.equal(state.flips,0);
  assert.equal(record().published,0);
  if(name==='wrongBot'||name.includes(' '))assert.equal(state.menus,0);
 });
test('a deployment retry resumes an unfinished image upload, never creates a duplicate',async t=>{
 const {state,query}=fixture(t);
 state.fail='POST richmenu/'+id+'/content';
 await assert.rejects(installMenu(query),/step=upload/);
 state.fail=null;
 await installMenu(query);
 assert.equal(state.menus,1);
 assert.equal(state.flips,1);
});
