import {readFileSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {release,imageDigest} from './line-menu.mjs';

export const releaseSchema=`CREATE TABLE IF NOT EXISTS line_menu_release(
 name TEXT PRIMARY KEY, ticket TEXT, expires INTEGER NOT NULL,
 previous TEXT, candidate TEXT, published INTEGER NOT NULL DEFAULT 0)`;

// A one-use ticket allows a deployment to install the reviewed menu without
// copying the Worker LINE token into CI. No trading or notification tables are touched.
export async function installMenu(query){
 const image=readFileSync(new URL('./line-menu.png',import.meta.url));
 if(createHash('sha256').update(image).digest('hex')!==imageDigest)throw Error('Incorrect menu image');
 await query(releaseSchema);
 const token=randomBytes(32).toString('hex');
 const hash=createHash('sha256').update(token).digest('hex');
 const claim=await query(`INSERT INTO line_menu_release(name,ticket,expires) VALUES (?,?,?)
  ON CONFLICT(name) DO UPDATE SET ticket=excluded.ticket,expires=excluded.expires WHERE published=0`,
  [release,hash,Math.floor(Date.now()/1000)+180]);
 if(!claim.meta.changes){
  console.log('LINE_MENU already installed, leaving the current default unchanged');
  return;
 }
 const endpoint='https://m7-personal.morris860910.workers.dev/internal/line-menu';
 for(let i=0;i<6;i++){
  const r=await fetch(endpoint,{method:'POST',redirect:'error',body:image,
   headers:{'Content-Type':'image/png',Authorization:'Bearer '+token}});
  if(r.status===404&&i<5){await delay(4000);continue} // Worker propagation
  const result=await r.json().catch(()=>({}));
  if(!r.ok||result.status!=='active'||result.verifiedAreas!==4||
     !result.imageVerified||result.cardsValidated!==2){
   const step=/^[a-z-]{1,25}$/.test(result.stage)?result.stage:'unknown';
   throw Error('LINE_MENU failed '+r.status+' step='+step+' LINE_HTTP='+Number(result.http||0));
  }
  const previous=['none','manager','api'].includes(result.previous)?result.previous:'unknown';
  console.log('LINE_MENU active verifiedAreas=4 imageVerified=true cardsValidated=2 previous='+previous);
  return;
 }
}
