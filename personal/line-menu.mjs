import {accountFlexMessage} from './flex.mjs';

// Only the deployment may publish this specific artwork to this bot.
// A completed release is never replayed by another Worker deployment.
export const release='M7 個人策略 20261229-v2';
export const imageDigest='8b6ba919555e207370b11041f6544c60092bdbfc5a41067f16214439169ee938';
const app='https://liff.line.me/2013012923-nYuE7evg';
const bot='@809vajpm';
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const hex=async input=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',input)),
 b=>b.toString(16).padStart(2,'0')).join('');

export function menuDefinition(){
 const tiles=[['今日策略','plan'],['成交回報','fill'],['我的持股','holding'],['個人績效','performance']];
 return {
  size:{width:2500,height:843},selected:true,name:release,chatBarText:'功能選單',
  areas:tiles.map(([label,view],i)=>({
   // The compact artwork has an odd height. The first row owns the middle pixel.
   bounds:{x:i%2*1250,y:i<2?0:422,width:1250,height:i<2?422:421},
   action:{type:'uri',label,uri:app+'?view='+view}
  }))
 };
}

function matches(menu){
 const spec=menuDefinition();
 return menu?.name===spec.name && menu.selected===true && menu.chatBarText===spec.chatBarText &&
  menu.size?.width===spec.size.width && menu.size.height===spec.size.height &&
  menu.areas?.length===4 && spec.areas.every(({bounds,action})=>menu.areas.some(tile=>
   Object.entries(bounds).every(([k,v])=>tile.bounds?.[k]===v)&&
   Object.entries(action).every(([k,v])=>tile.action?.[k]===v)));
}

function checkedId(id){
 if(!/^richmenu-[0-9a-f]{32}$/.test(id))throw Error('invalid menu ID');
 return id;
}

async function sampleCards(){
 // The validation API accepts messages without a recipient. No notification is sent.
 return Promise.all(['cash','margin'].map(mode=>accountFlexMessage(
  {id:'menu-probe-'+mode,label:'示範帳戶',mode},
  {model_version:mode==='cash'?'F-H2.5':'VC-P2',score:42,signal_date:'2026-12-28',
   target:75,before:{equity:2000000},projected:{cash:500000,exposure:75},holds:[],
   orders:[{side:'buy',ticker:'2317',name:'鴻海',shares:2000,price:200,limit_price:205}],
   ...(mode==='cash'?{referenceOnly:true,referenceNote:'尚未結算'}:{})},
  '2026-12-29',app)));
}

export async function publishMenu(req,env){
 if(req.method!=='POST')return json({error:'not found'},404);
 const token=req.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
 if(!token)return json({error:'unauthorized'},401);
 if(!env.DB||!env.LINE_CHANNEL_ACCESS_TOKEN||env.APP_URL!==app)return json({error:'configuration'},503);
 let stage='authorization',http=0;
 try{
  const digest=await hex(new TextEncoder().encode(token));
  const state=await env.DB.prepare(`UPDATE line_menu_release SET ticket=NULL
   WHERE name=? AND ticket=? AND expires>? AND published=0 RETURNING previous,candidate`)
   .bind(release,digest,Math.floor(Date.now()/1000)).first();
  if(!state)return json({error:'expired or used'},403);
  stage='artwork';
  if(req.headers.get('Content-Type')!=='image/png'||Number(req.headers.get('Content-Length'))>1000000)
   return json({error:'invalid upload'},400);
  const bytes=await req.arrayBuffer();
  if(await hex(bytes)!==imageDigest)return json({error:'unexpected artwork'},400);

  // All methods, paths, hosts and menu actions are fixed here, never provided by the client.
  async function line(step,path,{method='GET',body,data=false,optional=false}={}){
   stage=step;http=0;
   const headers={Authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN};
   if(body)headers['Content-Type']=data?'image/png':'application/json';
   // The pinned workerd only supports manual/follow. Never forward the token on redirects.
   const response=await fetch('https://'+(data?'api-data':'api')+'.line.me/v2/bot/'+path,{
    method,redirect:'manual',headers,...(body?{body:data?body:JSON.stringify(body)}:{})
   });
   http=response.status;
   if(!response.ok&&(!optional||(http>=300&&http<400))){
    await response.body?.cancel();
    throw Error('LINE request failed');
   }
   if(method==='POST'&&step!=='create')await response.body?.cancel();
   return response;
  }
  async function current(){
   const r=await line('read-default','user/all/richmenu',{optional:true});
   const value=await r.json().catch(()=>({}));
   if(r.status===404)return 'none';
   if(r.status===403&&/richmenu is owned by another channel/i.test(value.message))return 'manager';
   if(!r.ok){http=r.status;throw Error('cannot verify existing menu')}
   return checkedId(value.richMenuId);
  }

  const botResponse=await line('bot','info');
  stage='bot-response';
  const info=await botResponse.json();
  stage='bot-identity';
  if(info.basicId!==bot)throw Error('unexpected bot');
  const initial=await current();
  const spec=menuDefinition();
  await line('validate-menu','richmenu/validate',{method:'POST',body:spec});
  await line('validate-cards','message/validate/push',{method:'POST',body:{messages:await sampleCards()}});
  const db=env.DB;
  let id=state.candidate;
  if(!id){
   const created=await line('create','richmenu',{method:'POST',body:spec});
   id=checkedId((await created.json()).richMenuId);
   stage='save-previous';
   const saved=await db.prepare('UPDATE line_menu_release SET previous=?,candidate=? WHERE name=? AND candidate IS NULL')
    .bind(initial,id,release).run();
   if(saved.meta.changes!==1)throw Error('concurrent release');
  }else{
   checkedId(id);
   if(initial!==state.previous&&initial!==id)throw Error('default changed during release');
  }
  const menu='richmenu/'+id;
  const content=menu+'/content';
  if(!matches(await (await line('check-areas',menu)).json()))throw Error('incorrect tap targets');
  let artwork=state.candidate?await line('check-image',content,{data:true,optional:true}):null;
  if(!artwork||artwork.status===404){
   await artwork?.body?.cancel();
   await line('upload',content,{data:true,method:'POST',body:bytes});
   artwork=await line('check-image',content,{data:true});
  }
  if(!artwork.ok||await hex(await artwork.arrayBuffer())!==imageDigest)throw Error('incorrect image');
  if(initial!==id){
   if(await current()!==initial)throw Error('default changed during release');
   await line('set-default','user/all/richmenu/'+id,{method:'POST'});
  }
  // Preserve the prior menu and all user-specific associations. Verify LINE's read-back.
  for(const wait of [0,500,1500,3000]){
   if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
   const active=await current();
   if(active===id)break;
   if(active!==initial||wait===3000)throw Error('default not active');
  }
  stage='record';
  const saved=await db.prepare('UPDATE line_menu_release SET published=1 WHERE name=? AND candidate=?')
   .bind(release,id).run();
  if(saved.meta.changes!==1)throw Error('no release record');
  const before=state.previous||initial;
  return json({status:'active',previous:before==='none'||before==='manager'?before:'api',
   verifiedAreas:4,imageVerified:true,cardsValidated:2});
 }catch{
  // Keep bot identifiers, authorization and upstream response bodies out of the logs.
  return json({error:'menu release failed',stage,http},502);
 }
}
