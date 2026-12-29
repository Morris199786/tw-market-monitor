// Offline initialization and legacy-template checks only. The deployed
// Worker has no import of this module and never accepts new registrations.
import {putDay} from './book-api.mjs';
import {isTradingDay} from './calendar.mjs';
import {validateBook,summarize} from './book-model.mjs';
const positions=b=>b.groups.flatMap(g=>g.positions);
const str=JSON.stringify;

// Public code pins only the digest of the randomized, encrypted private template.
// The envelope stays in D1. No endpoint serves it or a password verifier.
const templateId='eb89dd08527616ade7b739b464658b901b535e991bd93e09cd5701c2219b31e3';
const encoder=new TextEncoder();
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
async function digest(bytes){
 const hash=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function installBookTemplate(req,db){
 const reply=status=>new Response(null,{status,headers:{'cache-control':'no-store'}});
 if(req.method!=='POST'||Number(req.headers.get('content-length'))>300000)return reply(404);
 const payload=await req.arrayBuffer();
 if(payload.byteLength>300000||await digest(payload)!==templateId)return reply(403);
 const sealed=new TextDecoder().decode(payload);
 await db.prepare('INSERT OR IGNORE INTO investment_templates(digest,sealed) VALUES(?,?)').bind(templateId,sealed).run();
 const stored=await db.prepare('SELECT sealed FROM investment_templates WHERE digest=?').bind(templateId).first();
 return reply(stored?.sealed===sealed?204:503);
}
async function attempt(db,bucket,limit){
 const now=Date.now();
 const result=await db.prepare(`INSERT INTO investment_attempts(bucket,expires,attempts) VALUES(?,?,1)
 ON CONFLICT(bucket) DO UPDATE SET
 attempts=CASE WHEN expires<=? THEN 1 ELSE attempts+1 END,
 expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END
 WHERE attempts<? OR expires<=?`).bind(bucket,now+900000,now,now,limit,now).run();
 if(!result.meta.changes)fail('嘗試次數過多，請於 15 分鐘後再試。',429);
}
export async function readTemplate(db,owner,password){
 if(typeof password!=='string'||!password.length||password.length>128)fail('請輸入帳本建立密碼。',400);
 const row=await db.prepare('SELECT sealed FROM investment_templates WHERE digest=?').bind(templateId).first();
 if(!row)fail('專屬名單尚未就緒，請稍後再試。',503);
 const bucket=await digest(encoder.encode(owner));
 await attempt(db,bucket,5);
 await attempt(db,'all',40);
 const bytes=Uint8Array.from(atob(row.sealed),c=>c.charCodeAt(0));
 const material=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey']);
 const key=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',iterations:100000,salt:bytes.slice(0,16)},
  material,{name:'AES-GCM',length:256},false,['decrypt']);
 let result;
 try{
  result=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(16,28),additionalData:encoder.encode('personal-book-v1')},key,bytes.slice(28));
 }catch{fail('建立密碼不正確，請重新輸入。',403)}
 await db.prepare('DELETE FROM investment_attempts WHERE bucket=? OR expires<=?').bind(bucket,Date.now()).run();
 return JSON.parse(new TextDecoder().decode(result));
}

// Values are inert text/numbers. Never execute spreadsheet expressions.
function archive(arr){
 if(!Array.isArray(arr)||arr.length!==4)fail('需要四張工作表的原始資料');
 return arr.map((s,i)=>{
  if(s?.name!==['1','2','Me','chart'][i]||!Array.isArray(s.cells)||!s.cells.length||s.cells.length>5000)fail('原始工作表格式錯誤');
  const seen=new Set();
  const cells=s.cells.map(c=>{
   if(!Array.isArray(c)||c.length!==4||typeof c[0]!=='string'||!/^([A-Z]|A[A-Z])[1-9]\d{0,2}$/.test(c[0])||seen.has(c[0])||
    ![1,2,3].every(k=>typeof c[k]==='string'&&c[k].length<=2000||k===1&&Number.isFinite(c[k])))fail('原始儲存格格式錯誤');
   seen.add(c[0]);return c;
  });
  return {name:s.name,cells};
 });
}
export async function createBook(db,owner,b,clock){
 const title=typeof b.label==='string'?b.label.trim():'';
 if(!title||title.length>60)fail('請填寫帳戶名稱。',400);
 const data=await readTemplate(db,owner,b.password);
 const book=validateBook(data),previous=validateBook(data.previousBook),sheets=archive(data.sourceSheets);
 if(!isTradingDay(book.asOf)||book.asOf>clock.session||previous.asOf>=book.asOf||
  previous.groups.length!==book.groups.length||Math.abs(summarize(previous).cumulative-book.previousPnl)>.01||
  positions(book).some(p=>p.markDate>book.asOf||p.checkedThrough>book.asOf))
  fail('請核對期初日、前期日期及累計損益');
 const id=crypto.randomUUID();
 const r=await db.batch([
  db.prepare(`INSERT INTO investment_books(id,owner,active,label,revision,latest,closed,last_event,sheets)
   VALUES(?,?,1,?,1,?,?,?,?) ON CONFLICT(owner) DO NOTHING`)
   .bind(id,owner,title,book.asOf,book.asOf,book.asOf,str(sheets)),
  putDay(db,id,previous.asOf,previous,1),putDay(db,id,book.asOf,book,1)
 ]);
 if(!r.every(x=>x.meta.changes===1))fail('此 LINE 帳號已建立帳本，請直接開啟。',409);
 return {active:true,label:title};
}
