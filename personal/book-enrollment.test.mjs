import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {excelLinkURL} from './public/book.js';

const html=readFileSync(new URL('./public/index.html',import.meta.url),'utf8');
const script=html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
const navigation=script.slice(script.indexOf('let bookAccount='),script.indexOf('async function openBook('));
const entryFrom=new Function(script.slice(script.indexOf('function entryFrom('),script.indexOf('async function openEntry('))+';return entryFrom')();

// Exercise the shipped navigation with a simulated LINE status, without opening
// the book or asking the Worker for any private records.
async function launch(active,hasStrategy,query=''){
 const entry=entryFrom(query);
 const button={hidden:true},options=[],messages=[],requests=[];
 const select={options,append:option=>options.push(option)};
 let opened=0,download;
 const run=new Function('document','$','Option','api','openBook','status','current','launchEntry',
  'let queuedNavigation=false;\n'+navigation+
  '\nreturn async()=>{await loadBookStatus(launchEntry?.view==="book");bookOption();return queuedNavigation}');
 const refresh=await run(
  {querySelectorAll:()=>[button]},()=>select,class {constructor(text,value){this.text=text;this.value=value}},
  async path=>{requests.push(path);return {active,label:'測試帳本'}},
  action=>{opened++;download=action},message=>messages.push(message),hasStrategy?{id:'account'}:null,entry
 )();
 assert.deepEqual(requests,[entry?.excel||entry?.excelLink?'books/status?excel=1':'books/status']);
 return {button,options,messages,opened,refresh,download};
}

test('account creation offers cash and margin only, with no enrollment fields or requests',()=>{
 const form=html.match(/<form id="newform"[\s\S]*?<\/form>/)[0];
 const mode=form.match(/<select name="mode"[^>]*>(.*?)<\/select>/)[1];
 assert.deepEqual([...mode.matchAll(/<option value="([^"]+)"/g)].map(m=>m[1]),['cash','margin']);
 for(const name of ['label','capital'])assert.match(form,new RegExp('<input name="'+name+'"[^>]*required'));
 assert.doesNotMatch(form,/帳本|密碼|book/i);
 assert.doesNotMatch(script,/books\/create|bookpassword|showBookForm|newMode\(/);
 assert.match(html,/<button [^>]*data-invest-book[^>]*hidden/);
});

test('book owners can reopen their own ledger without changing their default strategy',async()=>{
 const mixed=await launch(true,true);
 assert.equal(mixed.button.hidden,false);
 assert.equal(mixed.options.length,1);
 assert.equal(mixed.options[0].value,'__investment_book__');
 assert.equal(mixed.opened,0);
 assert.equal((await launch(true,true,'?view=book')).opened,1);
 assert.equal((await launch(true,true,'?liff.state=%3Fview%3Dbook')).opened,1);
 const only=await launch(true,false);
 assert.equal(only.opened,1);
 assert.equal(only.button.hidden,false);
});

test('old direct links cannot enroll a different LINE user or expose a book shortcut',async()=>{
 for(const hasStrategy of [true,false]){
  for(const query of ['','?view=book']){
   const r=await launch(false,hasStrategy,query);
   assert.equal(r.opened,0);
   assert.equal(r.button.hidden,true);
   assert.equal(r.options.length,0);
   assert.equal(r.refresh,hasStrategy&&!!query);
   if(query)assert.match(r.messages[0],/確認登入身分/);
   else assert.deepEqual(r.messages,[]);
  }
 }
});

test('LINE Excel launch keeps only the format and optional day, after a positive owner status',async()=>{
 for(const excel of ['original','standard']){
  for(const day of [undefined,'2028-02-29']){
   const entry=day?{view:'book',excel,day}:{view:'book',excel};
   const query='?'+new URLSearchParams(entry);
   for(const url of [query,'?liff.state='+encodeURIComponent('/'+query),'?liff.state='+encodeURIComponent(query)]){
    assert.deepEqual(entryFrom(url+'&code=fixture&state=discard&next=discard'),entry);
    for(const hasStrategy of [true,false]){
     const owner=await launch(true,hasStrategy,url);
     assert.equal(owner.opened,1);
     assert.deepEqual(owner.download,entry);
     const other=await launch(false,hasStrategy,url);
     assert.equal(other.opened,0);
     assert.match(other.messages[0],/登入身分/);
    }
   }
  }
 }
 assert.equal((await launch(true,false,'?view=book')).download,null);
});

test('ambiguous, invalid or identity-bearing Excel links never start a download',async()=>{
 const q='?view=book&excel=original',wrapped='?liff.state='+encodeURIComponent(q);
 for(const url of [
  '?excel=original','?view=book&day=2026-12-30','?view=fill&excel=standard','?view=book&excel=other',
  q+'&excel=standard',q+'&view=book',q+'&ref=abc',q+'&session=2026-12-30',
  q+'&day=2026-02-29',q+'&day=2026-2-01',q+'&day=',q+'&day=2026-01-01&day=2026-01-01',
  q+'&userId=other',q+'&owner=other',q+'&bookId=other',q+'&account=other',
  wrapped+'&user=other',wrapped+'&day=2026-12-30',wrapped+'&excel=standard',wrapped+'&liff.state=',
  '?liff.state='+encodeURIComponent(q+'&accountId=other'),
  '?liff.state='+encodeURIComponent(q+'&liff.state='),
  '?liff.state='+encodeURIComponent('//example.test/'+q)
 ]){
  assert.equal(entryFrom(url),false,url);
  assert.equal((await launch(true,false,url)).opened,0,url);
 }
 assert.deepEqual(entryFrom('?view=performance'),{view:'performance'});
 const plan={view:'plan',session:'2026-12-28',ref:'a'.repeat(24)};
 assert.deepEqual(entryFrom('?'+new URLSearchParams(plan)),plan);
});

test('account linking keeps an opaque LINE token through the LIFF and login redirects',async()=>{
 for(const excelLink of ['!', 'fake+/%#&x=?=42', 'a'.repeat(512)]){
  const entry={view:'book',excelLink};
  const plain='?'+new URLSearchParams(entry);
  for(const query of [plain,plain+'&code=fixture&state=opaque','?liff.state='+encodeURIComponent('/'+plain)]){
   assert.deepEqual(entryFrom(query),entry);
   assert.deepEqual((await launch(true,true,query)).download,entry);
   assert.equal((await launch(false,false,query)).opened,0);
  }
 }
});

test('account linking rejects mixed actions, identities, extra parameters and malformed tokens',async()=>{
 const q='?view=book&excelLink=fixture';
 for(const extra of ['&excel=original','&day=2026-12-21','&userId=a','&account=a','&session=a','&ref=a',
  '&excelLink=second','&next=elsewhere','&nonce=abc','&view=plan']){
  for(const query of [q+extra,'?liff.state='+encodeURIComponent(q+extra),'?liff.state='+encodeURIComponent(q)+extra]){
   assert.equal(entryFrom(query),false);
   assert.equal((await launch(true,false,query)).opened,0);
  }
 }
 assert.equal(entryFrom('?view=plan&excelLink=fixture'),false);
 for(const excelLink of ['', 'A B', 'A\n','\x7f','中','x'.repeat(513)]){
  assert.equal(entryFrom('?'+new URLSearchParams({view:'book',excelLink})),false);
  let sent=false;
  await assert.rejects(excelLinkURL(()=>{sent=true},excelLink));
  assert.equal(sent,false);
 }
});

test('only the fixed LINE dialog receives the token and an authenticated single-use nonce',async()=>{
 const token='fake+/%#&nonce=custom?=',nonce='abc1'.repeat(16),calls=[];
 const url=await excelLinkURL(async(...args)=>{calls.push(args);return {nonce}},token);
 assert.deepEqual(calls,[['books/excel-link','POST',{}]]);
 const target=new URL(url);
 assert.equal(target.origin+target.pathname,'https://access.line.me/dialog/bot/accountLink');
 assert.deepEqual([...target.searchParams],[['linkToken',token],['nonce',nonce]]);
 assert.equal(target.hash,'');
 for(const bad of [null,{}, {nonce:[nonce]}, {nonce:nonce.toUpperCase()}, {nonce:nonce.slice(1)}, {nonce:nonce+'0'}])
  await assert.rejects(excelLinkURL(async()=>bad,token));
});
