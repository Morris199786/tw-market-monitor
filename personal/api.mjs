import {bookRequest} from './book-api.mjs';
import {prepareBookLink} from './book-push.mjs';
import {widgetTail,tailTagAllowed} from './widget-tail.mjs';
import {widgetSettings,pairWidget,widgetAccount,widgetSummary,withWidgetOpenings,widgetInstaller} from './widget.mjs';
import {sessionUnits} from './exchange-events.mjs';
import {normalizeTicker,validTicker} from './ticker.mjs';
import {tradeInput} from './rebound-fills.mjs';
import {referencePlan,checkedSignal} from './push.mjs';
import {historyAccess,replayInputs} from './history-access.mjs';
import {catchUpClose,historicalChange} from './historical-replay.mjs';
import {legacyBeforeClose} from './legacy-reopen.mjs';
import {verifiedOpening} from './opening.mjs';
import {capitalEditable,profileChange} from './profile.mjs';
import {accountFlexMessage} from './flex.mjs';
import {appendEvent,revise,effectiveLedger,effectiveFills} from './day-edit.mjs';
import {costs,normalizeFill} from './costs.mjs';
import {receiveDividend} from './corporate.mjs';
import {taipeiClock,reportingSession,confirmClose,processPending,previewClose,confirmedForSession} from './settlement.mjs';
import {remainingOrders,sharesAtPrice,validatePlannedFill} from './progress.mjs';
import {isTradingDay,nextTradingDay} from './calendar.mjs';
import {plan} from './engine.mjs';
import {withHeldQuotes} from './held-quotes.mjs';
import {initial,applyFill} from './ledger.mjs';
import {valuation,performanceFlow} from './accounting.mjs';
import {withOtcBenchmark} from './otc-benchmark.mjs';
import {inventoryAtClose} from './inventory.mjs';
const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const fail=(msg,status=400)=>Object.assign(new Error(msg),{status});
const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(x);
async function auth(req,env){
 const channel=env.LINE_LOGIN_CHANNEL_ID;
 if(typeof channel!=='string'||!channel||channel.trim()!==channel)throw fail('LINE login not configured',503);
 const token=req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
 if(!token||token.length>8192||/^m7w_/i.test(token)||/^[a-f0-9]{32}$/i.test(token))throw fail('authentication required',401);
 const unavailable=fail('LINE verification unavailable',503);
 let r,p;
 try{
  r=await fetch('https://api.line.me/oauth2/v2.1/verify',{
   method:'POST',body:new URLSearchParams({id_token:token,client_id:channel}),
   redirect:'manual',signal:AbortSignal.timeout(8000)
  });
  if(![200,400,401].includes(r.status)){await r.body?.cancel();throw unavailable}
  p=await r.json();
 }catch{throw unavailable}
 if(r.status!==200){
  // LINE returns 400 for rejected ID tokens as well as request/configuration errors.
  // Only explicit verification failures should prompt the user to sign in again.
  const rejection=/^(?:Invalid IdToken(?: Issuer| Audience| Nonce| Subject Identifier)?|IdToken expired)\.?$/i;
  if(p?.error==='invalid_token'||(typeof p?.error_description==='string'&&rejection.test(p.error_description)))
   throw fail('invalid LINE session',401);
  throw unavailable;
 }
 if(![p?.iss,p?.aud,p?.sub].every(v=>typeof v==='string'&&v.length&&v.trim()===v)||
    !Number.isFinite(p?.exp)||p.error!==undefined)throw unavailable;
 if(p.iss!=='https://access.line.me'||p.aud!==channel||p.exp<=Date.now()/1000)throw fail('invalid LINE identity',401);
 return p.sub;
}
async function body(req){const t=await req.text();if(t.length>32000)throw fail('request too large',413);try{return JSON.parse(t)}catch{throw fail('invalid JSON')}}
// Canonicalize before looking up an order, a position or historical close evidence.
async function tradeBody(req){
 const data=await body(req);
 if(typeof data?.fill?.ticker==='string')data.fill.ticker=normalizeTicker(data.fill.ticker);
 if(Array.isArray(data?.terms))for(const t of data.terms)if(typeof t?.ticker==='string')t.ticker=normalizeTicker(t.ticker);
 return data;
}
async function own(db,id,owner){const a=await db.prepare('SELECT * FROM accounts WHERE id=? AND owner=?').bind(id,owner).first();if(!a)throw fail('account not found',404);return a}
const unpack=a=>({id:a.id,label:a.label,mode:a.mode,tracking:a.tracking,enabled:!!a.enabled,archived:!!a.archived,pushSlot:a.push_both?'both':a.push_slot,revision:a.revision,state:sessionUnits(JSON.parse(a.state),today()),reportSession:reportingSession(taipeiClock())});
function today(){return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}
// A close can be confirmed before the strategy feed arrives. Never advance
// a plan or lock yesterday's orders while waiting for the matching signal.
function waitingForSignal(state,clock){
 const day=reportingSession({...clock,minute:clock.minute>=13*60+30?clock.minute:0});
 const execution=day&&nextTradingDay(day);
 if(!execution)throw fail('無法確認下一個交易日，暫不提供計畫。',409);
 const pending=state.pending_close;
 if((state.last_close&&(!isTradingDay(state.last_close)||state.last_close>day))||
    (pending&&(!isTradingDay(pending.session)||pending.session>day||pending.session<=state.last_close)))
  throw fail('帳務日期超出可結算範圍，請核對成交紀錄。',409);
 const confirmed=state.last_close===day||(pending?.session===day&&pending.confirmed===true);
 const message=day.slice(5).replace('-','/')+' 收盤策略尚未發布，請稍後更新。'+(confirmed?'無需重複確認成交。':'');
 return {waitingSignal:true,signal_date:day,execution_session:execution,confirmed,message,orders:[],progress:[],locked:false};
}
async function fillsFor(db,account,session){return effectiveFills(db,account,session)}
async function lockedResult(db,a,saved,session,{reportOnly=false}={}){
 const p=JSON.parse(saved.payload);
 if(!reportOnly&&a.mode==='cash'&&p.model_version!=='F-H2.5')throw fail('舊版現金計畫已鎖定，請核對既有委託及成交，禁止沿用 C6',409);
 return {...p,execution_session:session,revision:saved.revision,locked:true,account_changed:a.revision!==saved.revision,progress:remainingOrders(p,await fillsFor(db,a.id,session),JSON.parse(a.state).costs)};
}
async function currentPlan(db,a,state,clock,{freeze=false,widget=false}={}){
 const {id,owner}=a;
 const s=await db.prepare('SELECT * FROM signals WHERE execution_session>=? AND session<=? ORDER BY session DESC LIMIT 1').bind(clock.session,clock.session).first();
 if(a.tracking==='manual'&&clock.minute>=540&&clock.minute<810&&confirmedForSession(state,clock.session)){
  // Only the plan reader can ignore today's edit lock. Use actual fills,
  // never create a new locked plan or substitute tomorrow's signal here.
  state={...state};
  delete state.pending_close;
  freeze=false;
  if(s?.execution_session!==clock.session)return waitingForSignal(state,clock);
 }
 const signal=s&&checkedSignal(s);
 // At the close the widget must stop showing today's orders immediately,
 // even during the gap before the new signal lands.
 if(widget&&s?.execution_session===clock.session&&clock.minute>=810)return waitingForSignal(state,clock);
 if(!s||state.last_close>s.session||state.pending_close?.session>s.session)
  return waitingForSignal(state,clock);
 const saved=await db.prepare('SELECT * FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(id,s.execution_session).first();
 // Preview before the execution session. Freeze on the first trading-day request.
 const preview=await referencePlan(db,state,s,{signal,saved});
 if(preview)return {...preview,execution_session:s.execution_session,revision:a.revision,locked:false,account_changed:false,progress:remainingOrders(preview,[],state.costs)};
 if(saved&&!(state.invalidatedPlanThrough<s.execution_session&&saved.revision<(state.planInvalidationRevision||0)))return await lockedResult(db,a,saved,s.execution_session);
 const p=plan(state,await withHeldQuotes(db,state,signal));
 if(freeze&&today()===s.execution_session){
  await db.prepare('INSERT INTO plans(id,account_id,session,execution_session,revision,payload) SELECT ?,id,?,?,revision,? FROM accounts WHERE id=? AND owner=? AND revision=? AND NOT EXISTS(SELECT 1 FROM plans WHERE account_id=? AND execution_session=? AND revision>=?)').bind(crypto.randomUUID(),s.session,s.execution_session,JSON.stringify(p),id,owner,a.revision,id,s.execution_session,state.planInvalidationRevision||0).run();
  const frozen=await db.prepare('SELECT * FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(id,s.execution_session).first();
  if(!frozen)throw fail('帳戶已變更，請重新整理',409);
  return await lockedResult(db,a,frozen,s.execution_session);
 }
 return {...p,execution_session:s.execution_session,revision:a.revision,locked:false,account_changed:false,progress:remainingOrders(p,[],state.costs)};
}
export async function handle(req,env){
 try{
  const u=new URL(req.url),path=u.pathname,m=req.method;
  if(path==='/api/config'&&m==='GET')return json({liffId:env.LIFF_ID||null,ready:!!(env.DB&&env.LIFF_ID&&env.LINE_LOGIN_CHANNEL_ID),pushEnabled:env.ENABLE_PUSH==='true'});
  if(path==='/api/widget/M7.scriptable'&&m==='GET')return await widgetInstaller(req,env.ASSETS);
  if(!env.DB)throw fail('private database not configured',503);
  if(path==='/api/widget/pair'&&m==='POST')return json(await pairWidget(env.DB,(await body(req))?.code));
  if(path==='/api/widget/plan'&&m==='GET'){
   const account=await widgetAccount(env.DB,req),clock=taipeiClock();
   const state=JSON.parse(account.state);
   const p=await currentPlan(env.DB,account,state,clock,{widget:true});
   const summary=await withWidgetOpenings(widgetSummary(p,account.mode,clock,state.positions),clock);
   if(req.headers.get('X-M7-Tail')==='1'||u.searchParams.get('tail')==='1'){
    try{
     const includeStops=req.headers.get('X-M7-Plan')==='1';
     const tail=await widgetTail(env.DB,account,state,p,clock,{includeStops});
     if(tail){
      const view=includeStops&&summary.status==='review'?widgetSummary(p,account.mode,clock,state.positions,tail):summary;
      return json({...view,tail});
     }
    }catch{ /* An optional estimate must never suppress the original orders. */ }
   }
   return json(summary);
  }
  if(path.startsWith('/api/widget/'))throw fail('not found',404);
  const owner=await auth(req,env),db=env.DB;
  if(path==='/api/books/excel-link')return json(await prepareBookLink(req,env,owner));
  if(path==='/api/books'||path.startsWith('/api/books/'))return json(await bookRequest(req,db,owner,taipeiClock()));
  if(path==='/api/notifications/test'&&m==='POST'){
   if(!env.LINE_CHANNEL_ACCESS_TOKEN)throw fail('尚未設定LINE Token',503);
   const info=await fetch('https://api.line.me/v2/bot/info',{headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN}});
   if(!info.ok)throw fail('LINE Token 驗證失敗（HTTP '+info.status+'）',409);
   const bot=await info.json();
   if(bot.basicId!=='@809vajpm')throw fail('LINE Bot 身分不符，停止發送',409);
   const b=await body(req);if(!validId(b.accountId))throw fail('請先選擇帳戶');
   const a=await own(db,b.accountId,owner),state=JSON.parse(a.state);if(a.archived)throw fail('封存帳戶無法推播',409);
   const sig=await db.prepare('SELECT * FROM signals WHERE execution_session>=? AND session<=? ORDER BY session DESC LIMIT 1').bind(today(),today()).first();
   if(!sig||!isTradingDay(sig.execution_session)||nextTradingDay(sig.session)!==sig.execution_session)throw fail('沒有已驗證的交易計畫可供測試',409);
   const saved=await db.prepare('SELECT payload,revision FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(a.id,sig.execution_session).first();
   const preview=await referencePlan(db,state,sig,{saved});
   const p=preview??(saved&&!(state.invalidatedPlanThrough<sig.execution_session&&saved.revision<(state.planInvalidationRevision||0))?JSON.parse(saved.payload):plan(state,await withHeldQuotes(db,state,JSON.parse(sig.payload))));
   if(a.mode==='cash'&&p.model_version!=='F-H2.5')throw fail('舊版現金計畫已鎖定，請核對既有委託及成交，禁止沿用 C6',409);
   const msg=await accountFlexMessage(a,p,sig.execution_session,env.APP_URL,{test:true});
   const result=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{authorization:'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'content-type':'application/json','X-Line-Retry-Key':crypto.randomUUID()},body:JSON.stringify({to:owner,messages:[msg]})});
   if(!result.ok)throw fail('LINE卡片發送失敗（HTTP '+result.status+'）',409);
   return json({accepted:true});
  }
  if(path==='/api/accounts'){
   if(m==='GET'){const r=await db.prepare('SELECT * FROM accounts WHERE owner=? ORDER BY created_at').bind(owner).all();return json(r.results.map(unpack))}
   if(m==='POST'){
    const b=await body(req);if(typeof b.label!=='string'||!b.label.trim()||b.label.length>60||!['manual','paper'].includes(b.tracking))throw fail('invalid account settings');
    const state=initial(b.mode,b.capital),id=crypto.randomUUID();state.costs=costs(b.costs);
    await db.prepare('INSERT INTO accounts(id,owner,label,mode,tracking,state) VALUES(?,?,?,?,?,?)').bind(id,owner,b.label.trim(),b.mode,b.tracking,JSON.stringify(state)).run();
    return json({id,state,revision:0},201)
   }
  }
  const match=path.match(/^\/api\/accounts\/([a-zA-Z0-9_-]+)(?:\/(widget|plan|fill|flow|ledger|performance|reconcile|dividend|cancelclose|notifications|intraday-notifications|rank-notifications|names|costs|edit|profile|opening|lifecycle|reopenclose|history))?$/);
  if(!match)throw fail('not found',404);
  const [,id,action]=match,a=await own(db,id,owner),state=JSON.parse(a.state);
  if(!action&&m==='GET')return json(unpack(a));
  if(action==='lifecycle'&&m==='POST'){
   const b=await body(req);
   if(b.revision!==a.revision||!['archive','restore','delete'].includes(b.operation))throw fail('帳戶已變更或操作無效，請重新整理',409);
   if(b.operation==='delete'){
    if(b.confirmed!==true)throw fail('請確認是否永久刪除此帳戶');
    // Recheck ownership and revision on every statement in the same D1 transaction.
    // Delivery and ledger rows can reference plans. Intraday and correction rows have no cascading FK.
    const gate='SELECT id FROM accounts WHERE id=? AND owner=? AND revision=?';
    const tables=['widget_access','intraday_preferences','intraday_deliveries','rank_preferences','rank_deliveries','reference_deliveries',
     'correction_plans','delivery_slots','deliveries','ledger','plans'];
    const result=await db.batch([
     ...tables.map(table=>db.prepare('DELETE FROM '+table+' WHERE account_id IN ('+gate+')').bind(id,owner,b.revision)),
     db.prepare('DELETE FROM accounts WHERE id=? AND owner=? AND revision=?').bind(id,owner,b.revision)
    ]);
    if(result.at(-1).meta.changes!==1)throw fail('帳戶已變更，請重新整理',409);
    return json({deleted:true});
   }
   const archived=b.operation==='archive'?1:0;
   const active=state.positions.length||state.pending_close||state.receivables||(state.claims||[]).some(c=>c.status==='receivable');
   if(archived&&active)throw fail('請先清空持股、完成結算及股利入帳，再封存帳戶',409);
   const next={...state,revision:a.revision+1};
   const update=db.prepare('UPDATE accounts SET archived=?,enabled=0,revision=?,state=? WHERE id=? AND owner=? AND revision=? AND archived<>?').bind(archived,next.revision,JSON.stringify(next),id,owner,a.revision,archived);
   const result=archived?(await db.batch([
    db.prepare('DELETE FROM widget_access WHERE account_id IN (SELECT id FROM accounts WHERE id=? AND owner=? AND revision=? AND archived=0)').bind(id,owner,a.revision),
    update
   ]))[1]:await update.run();
   if(result.meta.changes!==1)throw fail('帳戶狀態已變更，請重新整理',409);
   return json(unpack(await own(db,id,owner)));
  }
  if(a.archived&&!(m==='GET'&&['performance','ledger','names'].includes(action)))throw fail('此帳戶已封存，請先還原',409);
  if(action==='widget')return json(await widgetSettings(db,a,m));
  if(action==='profile'&&['GET','POST'].includes(m)){
   // Audit history includes deleted trades; a locked strategy alone is not a trade.
   const activity=await db.prepare("SELECT id FROM ledger WHERE account_id=? AND (kind<>'reconcile' OR COALESCE(json_extract(payload,'$.phase'),'') NOT IN ('cost_settings','profile_settings')) LIMIT 1").bind(id).first();
   const can=capitalEditable(state,!!activity);
   if(m==='GET')return json({label:a.label,initialCapital:state.initialCapital??(can?state.contributions:null),capitalEditable:can});
   const b=await body(req);if(!validId(b.requestId)||b.revision!==a.revision)throw fail('帳戶已變更，請重新整理',409);
   let result;try{result=profileChange(state,b,!!activity)}catch(e){throw fail(e.message,409)}
   const next=result.next;
   const statements=[
    db.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) SELECT ?,id,'reconcile',?,? FROM accounts WHERE id=? AND owner=? AND revision=?").bind(b.requestId,JSON.stringify({session:today(),phase:'profile_settings',before:{label:a.label,capital:state.initialCapital??state.contributions},after:{label:result.label,capital:next.initialCapital??next.contributions}}),next.revision,id,owner,a.revision),
    db.prepare('UPDATE accounts SET state=?,label=?,revision=? WHERE id=? AND owner=? AND revision=? AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(JSON.stringify(next),result.label,next.revision,id,owner,a.revision,b.requestId,id)
   ];
   if(b.capital!==undefined){
    // Rebuild only unsent/unexecuted frozen plans. Never delete any plan referenced by a delivery.
    const delivered=await db.prepare('SELECT execution_session FROM deliveries WHERE account_id=? AND execution_session=? LIMIT 1').bind(id,today()).first();
    if(delivered)throw fail('今日策略已發送，為避免與既有通知不一致，請於下一交易日前更正本金',409);
    statements.push(db.prepare('DELETE FROM plans WHERE account_id=? AND execution_session>=? AND NOT EXISTS(SELECT 1 FROM deliveries WHERE plan_id=plans.id) AND NOT EXISTS(SELECT 1 FROM ledger WHERE plan_id=plans.id) AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND revision=?) AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(id,today(),id,next.revision,b.requestId,id));
   }else{
    // A rename does not invalidate the already locked strategy or suppress its scheduled delivery.
    statements.push(db.prepare('UPDATE plans SET revision=? WHERE account_id=? AND execution_session=? AND revision=? AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND revision=?) AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(next.revision,id,today(),a.revision,id,next.revision,b.requestId,id));
   }
   const r=await db.batch(statements);if(r[0].meta.changes!==1||r[1].meta.changes!==1)throw fail('帳戶已變更，請重新整理',409);
   return json(unpack(await own(db,id,owner)));
  }
  if(action==='costs'&&m==='POST'){
   const b=await body(req);if(!validId(b.requestId)||b.revision!==a.revision)throw fail('帳戶已變更，請重新整理',409);
   if(state.pending_close)throw fail('請先完成待結算帳務',409);
   let c;try{c=costs(b.costs)}catch(e){throw fail(e.message)}
   // Do not retroactively change interest on open financing without accrual replay.
   if(state.positions.some(p=>p.principal>0)&&c.interestRate!==costs(state.costs).interestRate)throw fail('有未清償融資時暫不支援變更利率，避免追溯修改既有利息',409);
   const next=appendEvent(state,{...state,costs:c,revision:a.revision+1},reportingSession(taipeiClock())||today(),{kind:'costs',costs:c});
   const r=await db.batch([
    db.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) SELECT ?,id,'reconcile',?,? FROM accounts WHERE id=? AND owner=? AND revision=?").bind(b.requestId,JSON.stringify({session:today(),phase:'cost_settings',before:costs(state.costs),after:c}),next.revision,id,owner,a.revision),
    db.prepare('UPDATE accounts SET state=?,revision=? WHERE id=? AND owner=? AND revision=? AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(JSON.stringify(next),next.revision,id,owner,a.revision,b.requestId,id)
   ]);if(r.some(x=>x.meta.changes!==1))throw fail('帳戶已變更，請重新整理',409);return json(unpack(await own(db,id,owner)));
  }
  if(action==='opening'&&m==='GET'){
   const clock=taipeiClock(),session=reportingSession(clock),ticker=normalizeTicker(u.searchParams.get('ticker'));
   if(!validTicker(ticker)||!isTradingDay(session)||(u.searchParams.has('session')&&u.searchParams.get('session')!==session)||(session===clock.session&&clock.minute<540))return json({price:null,session});
   const frozen=await db.prepare('SELECT payload FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(id,session).first();
   if(u.searchParams.get('manual')!=='1'&&(!frozen||!JSON.parse(frozen.payload).orders.some(o=>o.ticker===ticker)))return json({price:null,session});
   const price=await verifiedOpening(ticker,session,clock.session);
   const result={price:price?.price??null,session,source:price?.source??null};
   if(ticker==='00992A'&&frozen&&price&&u.searchParams.get('manual')!=='1'){
    const p=await lockedResult(db,a,frozen,session,{reportOnly:true});
    const buy=p.progress.find(o=>o.ticker===ticker&&o.rebound&&o.side==='buy');
    if(buy)result.shares=sharesAtPrice(buy,price.price,state.costs);
   }
   return json(result);
  }
  if(action==='names'&&m==='GET'){
   const sig=await db.prepare('SELECT payload FROM signals ORDER BY session DESC LIMIT 1').first();const v=sig?JSON.parse(sig.payload):{};const stocks={...(v.stocks||{}),...(v.margin_stocks||{}),'0050':{name:v.etf0050?.name||'元大台灣50'},'00992A':{name:v.etf00992A?.name||'主動群益科技創新'}};return json(Object.fromEntries(Object.entries(stocks).map(([k,v])=>[k,v.name||k])));
  }
  if(['intraday-notifications','rank-notifications'].includes(action)&&['GET','POST'].includes(m)){
   const ranking=action==='rank-notifications';
   const table=ranking?'rank_preferences':'intraday_preferences';
   const ready=env.ENABLE_INTRADAY_PUSH==='true';
   if(ranking&&a.tracking!=='manual')throw fail('僅實際交易帳戶可設定盤中排名');
   if(m==='GET'){
    const row=await db.prepare('SELECT enabled FROM '+table+' WHERE account_id=?').bind(id).first();
    return json({enabled:!!row?.enabled,ready});
   }
   const b=await body(req);if(typeof b?.enabled!=='boolean'||a.tracking!=='manual')throw fail('invalid preview notification setting');
   // An outstanding toggle must not recreate a preference after account deletion.
   const saved=await db.prepare(`INSERT INTO ${table}(account_id,enabled)
    SELECT id,? FROM accounts WHERE id=? AND owner=? AND archived=0 AND tracking='manual'
    ON CONFLICT(account_id) DO UPDATE SET enabled=excluded.enabled`).bind(b.enabled?1:0,id,owner).run();
   if(saved.meta.changes!==1)throw fail('帳戶狀態已變更，請重新整理',409);
   return json({enabled:b.enabled,ready});
  }
  if(action==='notifications'&&m==='POST'){
   const b=await body(req);if(typeof b.enabled!=='boolean'||a.tracking!=='manual')throw fail('invalid notification setting');
   if(b.enabled&&(env.ENABLE_PUSH!=='true'||!env.LINE_CHANNEL_ACCESS_TOKEN))throw fail('LINE推播尚未正式啟用',409);
   if(b.pushSlot!==undefined&&!['morning','evening','both'].includes(b.pushSlot))throw fail('invalid notification time');
   await db.prepare('UPDATE accounts SET enabled=?,push_slot=COALESCE(?,push_slot),push_both=COALESCE(?,push_both) WHERE id=? AND owner=?').bind(b.enabled?1:0,b.pushSlot==='both'?null:b.pushSlot??null,b.pushSlot===undefined?null:b.pushSlot==='both'?1:0,id,owner).run();return json(unpack(await own(db,id,owner)));
  }
  if(action==='performance'&&m==='GET'){
   // Older clients and accounting consumers must only see the booked curve.
   const requested=u.searchParams.get('closePreview')==='1';
   const preview=requested?await previewClose(db,a,state):null;
   const display=preview||state;
   const inventoryRequested=requested&&u.searchParams.get('inventory')==='1'&&!a.archived;
   let inventory=null;
   if(inventoryRequested){
    inventory=await inventoryAtClose(db,display);
    const active=await own(db,id,owner);
    if(active.revision!==a.revision||active.archived)return json({revision:active.revision,inventory:null});
   }
   let performance=display.performance||null;
   if(u.searchParams.get('otc')==='1'&&!inventoryRequested){
    // A delayed index publication must not block the account's own valuation.
    try{performance=await withOtcBenchmark(db,performance)}
    catch{console.warn('OTC benchmark unavailable')}
   }
   return json({
    ...(inventoryRequested?{inventory}:{}),
    asOf:display.last_close||null,valuation:valuation(display),
    performance,contributions:display.contributions,
    ...(requested?{preview:!!preview,revision:a.revision}:{}),
    ...(preview?{positions:preview.positions,cash:preview.cash,receivables:preview.receivables||0}:{})
   });
  }
  if(action==='ledger'&&m==='GET')return json((await effectiveLedger(db,id)).slice(0,100).map(r=>{const p={...r.payload};delete p.beforeClose;delete p.priorState;return {...r,payload:p}}));
  if(action==='history'&&m==='GET'){
   const {sessions,unsettled,catchUp,available}=await historyAccess(db,a,state);
   // A busy ledger can have more than 100 recent rows. Always show the
   // complete effective fill list for the date being confirmed.
   const catchUpFills=catchUp&&available?await fillsFor(db,id,catchUp):undefined;
   return json({sessions,unsettled,catchUp,available,catchUpFills});
  }
  if(action==='history'&&m==='POST'){
   const b=await tradeBody(req);
   if(a.tracking!=='manual'||!validId(b.requestId)||(b.targetId!=null&&!validId(b.targetId))||b.revision!==a.revision)throw fail('帳戶已變更或操作無效，請更新後重試',409);
   const access=await historyAccess(db,a,state);
   const settle=b.operation==='settle';
   if(!access.available)throw fail('請先到成交頁選「重新開放修改」，再補登或更正。',409);
   if(!isTradingDay(b.session)||b.session<access.created)throw fail('請選擇開戶後的交易日',409);
   if(settle){
    if(b.session!==access.catchUp||b.targetId!=null||b.fill!=null)throw fail('請依序核對最早尚未結算的交易日。',409);
   }else if(b.operation!=null||!access.sessions.includes(b.session))throw fail('僅能更正最近七日內的歷史交易，當日請使用成交回報。',409);
   const {history,evidence}=await replayInputs(db,id,b);
   const change={session:b.session,targetId:b.targetId,requestId:b.requestId,fill:b.fill,
    terms:b.terms,today:access.today,reportSession:access.reportSession};
   let result;
   try{result=(settle?catchUpClose:historicalChange)(state,history,evidence,change)}catch(e){throw fail(e.message,409)}
   if(b.preview===true){
    const fills=[...history.events.values()].filter(r=>r.day===b.session&&['buy','sell'].includes(r.kind));
    if(settle)return json({...result.preview,fillCount:fills.length,closeEquity:result.payload.valuation.equity});
    const duplicate=!b.targetId&&fills.some(r=>['ticker','side','shares','price'].every(k=>r.p[k]===result.after[k]));
    return json({...result.preview,duplicate});
   }
   if(b.confirmed!==true)throw fail('請先確認帳務更正預覽',409);
   const next=result.next;
   const payload=settle?result.payload:b.targetId?{session:b.session,phase:'day_edit',targetId:b.targetId,before:result.before,after:result.after,historical:true}:result.after;
   const r=await db.batch([
    db.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) SELECT ?,id,?,?,? FROM accounts WHERE id=? AND owner=? AND revision=?").bind(b.requestId,settle||b.targetId?'reconcile':result.after.side,JSON.stringify(payload),next.revision,id,owner,a.revision),
    db.prepare('UPDATE accounts SET state=?,revision=? WHERE id=? AND owner=? AND revision=? AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(JSON.stringify(next),next.revision,id,owner,a.revision,b.requestId,id)
   ]);if(r.some(x=>x.meta.changes!==1))throw fail('帳戶已變更，請重新整理',409);
   return json(unpack(await own(db,id,owner)));
  }
  if(action==='reopenclose'&&m==='POST'){
   const b=await body(req),session=reportingSession(taipeiClock());
   if(!validId(b.requestId)||b.revision!==a.revision||b.session!==session||b.confirmed!==true||state.last_close!==session||state.pending_close)throw fail('僅能重新開啟目前回報期限內已結算的交易日，請更新帳戶',409);
   const last=await db.prepare("SELECT payload,revision FROM ledger WHERE account_id=? AND kind='reconcile' AND revision=? AND json_extract(payload,'$.session')=?").bind(id,a.revision,session).first();
   let before=last?JSON.parse(last.payload).beforeClose:null;
   if(!before){try{before=await legacyBeforeClose(db,a,session)}catch(e){throw fail('無法安全重建舊帳務：'+e.message,409)}}
   if(!before||before.pending_close||before.last_close>=session)throw fail('結算前狀態無效',409);
   const nextDayFill=await db.prepare("SELECT id FROM ledger WHERE account_id=? AND kind IN ('buy','sell') AND json_extract(payload,'$.session')>? LIMIT 1").bind(id,session).first();
   if(nextDayFill)throw fail('次日已有成交，不能重新開啟前日',409);
   const next={...before,revision:a.revision+1,invalidatedPlanThrough:session,planInvalidationRevision:a.revision+1};
   const gate="SELECT id FROM accounts WHERE id=? AND owner=? AND revision=? AND NOT EXISTS(SELECT 1 FROM ledger WHERE account_id=accounts.id AND kind IN ('buy','sell') AND json_extract(payload,'$.session')>?)";
   const r=await db.batch([
    db.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) SELECT ?,id,'reconcile',?,? FROM ("+gate+")").bind(b.requestId,JSON.stringify({session,phase:'reopen_close',priorRevision:a.revision,priorState:state}),next.revision,id,owner,a.revision,session),
    db.prepare("UPDATE accounts SET state=?,revision=? WHERE id=? AND owner=? AND revision=? AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)").bind(JSON.stringify(next),next.revision,id,owner,a.revision,b.requestId,id)
   ]);
   if(r[0].meta.changes!==1||r[1].meta.changes!==1)throw fail('帳戶已變更，請更新後重試',409);
   return json(unpack(await own(db,id,owner)));
  }
  if(action==='edit'&&m==='POST'){
   const b=await tradeBody(req);if(!validId(b.requestId)||!validId(b.targetId)||b.revision!==a.revision)throw fail('帳戶已變更，請重新整理',409);
   const session=reportingSession(taipeiClock());if(!isTradingDay(session)||b.session!==session)throw fail('回報交易日已變更，請更新後修改',409);
   const frozen=await db.prepare('SELECT payload FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(id,session).first();
   if(!frozen&&!state.editDay?.events.some(e=>e.id===b.targetId&&['manual_sell','manual_buy'].includes(e.fill?.source)))throw fail('找不到原始交易計畫',409);
   let result;try{result=revise(state,session,b.targetId,b.fill,frozen?JSON.parse(frozen.payload):{orders:[]})}catch(e){throw fail(e.message,409)}
   if(b.preview===true)return json(result.preview);
   const next=result.next;
   const r=await db.batch([
    db.prepare("INSERT INTO ledger(id,account_id,kind,payload,revision) SELECT ?,id,'reconcile',?,? FROM accounts WHERE id=? AND owner=? AND revision=?").bind(b.requestId,JSON.stringify({session,phase:'day_edit',targetId:b.targetId,before:result.before,after:result.after}),next.revision,id,owner,a.revision),
    db.prepare('UPDATE accounts SET state=?,revision=? WHERE id=? AND owner=? AND revision=? AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(JSON.stringify(next),next.revision,id,owner,a.revision,b.requestId,id)
   ]);if(r.some(x=>x.meta.changes!==1))throw fail('帳戶已變更，請重新整理',409);return json(unpack(await own(db,id,owner)));
  }
  if(action==='plan'&&m==='GET'){
   if(u.searchParams.get('report')==='1'){
    const clock=taipeiClock(),session=reportingSession(clock);
    if(!session)throw fail('目前沒有可回報交易日',409);
    if(state.last_close&&state.last_close>=session)return json({execution_session:session,settled:true,orders:[],progress:[]});
    const saved=await db.prepare('SELECT * FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(id,session).first();
    if(saved)return json(await lockedResult(db,a,saved,session,{reportOnly:true}));
    // A user can reach 成交 straight from a read-only widget or overview.
    // Use the same official lock as 策略 only during today's trading hours.
    if(u.searchParams.get('prepare')==='1'&&a.tracking==='manual'&&!state.pending_close&&
       session===clock.session&&clock.minute>=540&&clock.minute<810){
     const p=await currentPlan(db,a,state,clock,{freeze:true});
     if(p.locked&&p.execution_session===session)return json(p);
    }
    return json({execution_session:session,noPlan:true,orders:[],progress:[]});
   }
   return json(await currentPlan(db,a,state,taipeiClock(),{freeze:u.searchParams.get('summary')!=='1'}));
  }
  if(['fill','flow','reconcile','dividend','cancelclose'].includes(action)&&m==='POST'){
   const b=await tradeBody(req);if(!validId(b.requestId)||!Number.isInteger(b.revision))throw fail('missing request or revision');
   const existing=await db.prepare('SELECT id FROM ledger WHERE id=? AND account_id=?').bind(b.requestId,id).first();
   if(existing)return json(unpack(a));
   if(b.revision!==a.revision)throw fail('account changed; refresh',409);
   let planId=null,confirmedState=null;
   const session=reportingSession(taipeiClock());
   if(['fill','reconcile'].includes(action)&&!session)throw fail('目前沒有可回報交易日',409);
   if(action==='reconcile'&&b.session!==session)throw fail('回報交易日已變更，請更新後確認',409);
   if(action==='reconcile'){
    if(b.confirmed!==true)throw fail('請先確認所有實際成交均已登錄');
    if(state.last_close===session)return json({...unpack(a),settlement:'settled'});
    if(a.tracking==='manual'){
     const {catchUp}=await historyAccess(db,a,state);
     if(catchUp)throw fail('請先在成交頁核對並補結算 '+catchUp+'，再完成本日結算。',409);
    }
    try{confirmedState=confirmClose(state,session,b.terms||[],taipeiClock())}catch(e){throw fail(e.message,409)}
   }else if(action==='cancelclose'){
    if(!state.pending_close||state.pending_close.session!==b.session)throw fail('此結算狀態已變更，請更新後重試',409);
    confirmedState={...state,revision:state.revision+1};delete confirmedState.pending_close;
   }else if(state.pending_close)throw fail('已確認成交，如需更正請先到成交頁選「重新開放修改」。',409);
   if(action==='fill'){
    if(state.last_close&&state.last_close>=session)throw fail('今日已結算，不可再新增成交',409);
    if(b.fill?.session!==session||!isTradingDay(session))throw fail('僅能回報當日交易日實際成交');
    const frozen=await db.prepare('SELECT id,payload FROM plans WHERE account_id=? AND execution_session=? ORDER BY revision DESC LIMIT 1').bind(id,session).first();
    try{
    if(typeof b.fill.ticker!=='string')throw fail('股票代號格式不正確');
    if(b.fill.source==='manual_buy'){
     if(b.fill.side!=='buy'||a.tracking!=='manual'||!validTicker(b.fill.ticker)||b.fill.ticker==='00992A'||!Number.isSafeInteger(b.fill.shares)||b.fill.shares<=0)throw fail('自主買入資料不正確',409);
     const position=state.positions.find(p=>p.ticker===b.fill.ticker);
     const tagged=b.fill.tailReplacement===true;
     if(tagged){
      let allowed=false;
      try{allowed=await tailTagAllowed(db,state,b.fill)}catch{}
      if(!allowed)throw fail('無法核對尾盤換股的賣出紀錄或當日預估榜，可取消勾選並按一般自主買入回報。',409);
     }
     b.fill=normalizeFill(state,tradeInput(b.fill,{position}));planId=null;
     if(tagged)b.fill.tailReplacement=true;
    }else if(b.fill.source==='manual_sell'){
     if(b.fill.side!=='sell'||a.tracking!=='manual'||!sessionUnits(state,session).positions.some(p=>p.ticker===b.fill.ticker&&p.shares>=b.fill.shares)||!Number.isSafeInteger(b.fill.shares)||b.fill.shares<=0)throw fail('自主賣出須為實際持股且不得超賣',409);
     const position=state.positions.find(p=>p.ticker===b.fill.ticker);
     b.fill=normalizeFill(state,tradeInput(b.fill,{position}));planId=null;
    }else{
    if(!frozen)throw fail('請先取得並鎖定當日交易計畫，再回報實際成交',409);
    const current=JSON.parse(frozen.payload);
    const order=current.orders.find(o=>o.ticker===b.fill.ticker&&o.side===b.fill.side);
    b.fill=normalizeFill(state,tradeInput(b.fill,{order,brokerFill:true}));
    validatePlannedFill(current,await fillsFor(db,id,session),b.fill,{brokerFill:true});
    if(b.fill.ticker==='0050'&&b.fill.rebound===true&&b.fill.side==='buy'){
     const evidence=await db.prepare('SELECT payload FROM close_evidence WHERE session=?').bind(session).first();
     const official=evidence&&JSON.parse(evidence.payload).taiexOpen;
     if(Number.isFinite(official)&&official>0&&Math.abs(b.fill.index_open-official)>.005)
      throw fail('開盤點位與官方加權指數資料不一致，請核對',409);
    }
    planId=frozen.id;
    }
    }catch(e){throw fail(e.message,409)}
   }
   let next;
   try{
    next=action==='dividend'?receiveDividend(state,b.claimId,b.amount,session||today()):['reconcile','cancelclose'].includes(action)?confirmedState:action==='fill'?applyFill(state,b.fill):performanceFlow(state,b.amount);
   }catch(e){if(action==='fill')throw fail(e.message,409);throw e}
   if(action==='fill'){
    if(next.last_close!==state.last_close||next.pending_close!==undefined)throw fail('單筆成交不可改變結算狀態',409);
    next=appendEvent(state,next,session,{kind:'fill',id:b.requestId,fill:b.fill});
   }
   if(action==='flow')next=appendEvent(state,next,session||today(),{kind:'flow',amount:b.amount});
   if(action==='dividend')next=appendEvent(state,next,session||today(),{kind:'dividend',claimId:b.claimId,amount:b.amount});
   const kind=action==='dividend'?'corporate_action':['reconcile','cancelclose'].includes(action)?'reconcile':action==='fill'?b.fill.side:b.amount>0?'deposit':'withdraw';
   // D1 batch is transactional. Conditional INSERT plus conditional UPDATE prevent stale writes.
   const r=await db.batch([
    db.prepare('INSERT INTO ledger(id,account_id,plan_id,kind,payload,revision) SELECT ?,id,?,?,?,? FROM accounts WHERE id=? AND owner=? AND revision=?').bind(b.requestId,planId,kind,JSON.stringify(action==='cancelclose'?{session:b.session,phase:'cancel_confirmation'}:action==='dividend'?{claimId:b.claimId,amount:b.amount,session:today()}:action==='reconcile'?{session,confirmed:true,terms:b.terms||[],phase:'confirmation'}:action==='fill'?b.fill:{amount:b.amount,session:session||today()}),next.revision,id,owner,a.revision),
    db.prepare('UPDATE accounts SET state=?,revision=? WHERE id=? AND owner=? AND revision=? AND EXISTS(SELECT 1 FROM ledger WHERE id=? AND account_id=?)').bind(JSON.stringify(next),next.revision,id,owner,a.revision,b.requestId,id)
   ]);
   if(r[0].meta.changes!==1||r[1].meta.changes!==1)throw fail('account changed; refresh',409);
   if(action==='reconcile'){
    const result=await processPending(db,{...a,state:JSON.stringify(next),revision:next.revision});
    return json({...unpack(await own(db,id,owner)),settlement:result.status,reason:result.reason||null});
   }
   return json({...unpack(a),state:next,revision:next.revision});
  }
  throw fail('not found',404);
 }catch(e){return json({error:e.status?e.message:'operation rejected; review inputs or reconcile account'},e.status||400)}
}
export default {fetch:handle};

