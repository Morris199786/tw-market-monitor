import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html=readFileSync(new URL('./public/index.html',import.meta.url),'utf8');
const script=html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
const navigation=script.slice(script.indexOf('let bookAccount='),script.indexOf('async function openBook()'));
const entryFrom=new Function(script.slice(script.indexOf('function entryFrom('),script.indexOf('async function openEntry('))+';return entryFrom')();

// Exercise the shipped navigation with a simulated LINE status, without opening
// the book or asking the Worker for any private records.
async function launch(active,hasStrategy,query=''){
 const entry=entryFrom(query);
 const button={hidden:true},options=[],messages=[],requests=[];
 const select={options,append:option=>options.push(option)};
 let opened=0;
 const run=new Function('document','$','Option','api','openBook','status','current','launchEntry',
  'let queuedNavigation=false;\n'+navigation+
  '\nreturn async()=>{await loadBookStatus(launchEntry?.view==="book");bookOption();return queuedNavigation}');
 const refresh=await run(
  {querySelectorAll:()=>[button]},()=>select,class {constructor(text,value){this.text=text;this.value=value}},
  async path=>{requests.push(path);return {active,label:'測試帳本'}},
  ()=>{opened++},message=>messages.push(message),hasStrategy?{id:'account'}:null,entry
 )();
 assert.deepEqual(requests,['books/status']);
 return {button,options,messages,opened,refresh};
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
