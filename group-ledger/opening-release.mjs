// Runs in the dedicated release job, never in the public request handler.
// Every commit to a new private snapshot requires a separate one-time grant.
import {dataForImage,render} from './report.mjs';
import {reportReply} from './delivery.mjs';
import {holdingsReply} from './holdings.mjs';
import {setTimeout as wait} from 'node:timers/promises';

const commitment='9303b1337a8ed10c230bdd08f96e23459ceb738eb4125bc0ed7d9b7907a8e55a';
const deadline=Date.parse('2026-12-29T12:30:00Z');
export async function transfer(query,origin,publish){
  if(Date.now()>=deadline)return false;
  const [target]=await query(`SELECT b.generation,o.enabled,json_extract(o.payload,'$.commitment') AS tag
    FROM binding b LEFT JOIN opening o ON b.generation=o.generation WHERE b.singleton=1`);
  if(!target||target.enabled===1||(target.enabled===0&&target.tag!==commitment))return false;
  const {generation}=target;
  const grant={generation,url:origin+'/internal/opening',commitment,until:Math.min(deadline,Date.now()+240000)};
  if(target.enabled==null)await publish(grant);
  for(let i=0;i<51;i++){
    const [row]=await query(`SELECT payload FROM opening JOIN binding USING(generation)
      WHERE generation=? AND enabled=0 AND json_extract(payload,'$.commitment')=?`,[generation,commitment]);
    if(row){
      await seed(query,origin,generation,row.payload);
      return true;
    }
    if(Date.now()>grant.until)break;
    await wait(5000);
  }
  throw Error('Transfer window closed');
}

export async function seed(query,origin,generation,payload){
  const opening=JSON.parse(payload),day=opening.date;
  const {session,table}=dataForImage(opening,[],opening.market,[],day);
  const last=opening.history.at(-1);
  if(last?.day!==day||JSON.stringify(last.session)!==JSON.stringify(session))
    throw Error('Opening history mismatch');
  const png=render(table).toString('base64');
  const now=Date.now();
  // Keep the image inaccessible until the snapshot and rendered output agree.
  await query(`INSERT INTO reports(generation,day,key,png,expires,summary,stamp,retry_key)
    SELECT generation,?,?,?,?,?,0,? FROM opening JOIN binding USING(generation)
    WHERE generation=? AND enabled=0 AND payload=?
    ON CONFLICT(generation,day) DO NOTHING`,
    [day,crypto.randomUUID(),png,now+48*3600000,JSON.stringify(session),crypto.randomUUID(),generation,payload]);
  const [enabled]=await query(`UPDATE opening SET enabled=1
    WHERE generation=? AND enabled=0 AND payload=?
    AND EXISTS(SELECT 1 FROM binding WHERE generation=opening.generation)
    AND NOT EXISTS(SELECT 1 FROM tickets WHERE generation=opening.generation AND (action IS NULL OR action!='cancel'))
    AND EXISTS(SELECT 1 FROM reports WHERE generation=opening.generation AND day=? AND stamp=0 AND png=? AND summary=?)
    RETURNING 1 AS ready`,[generation,payload,day,png,JSON.stringify(session)]);
  if(!enabled)throw Error('Snapshot unavailable');
  // Exercise the actual group reads privately. Do not deliver a LINE message.
  const [current]=await query('SELECT group_id FROM binding WHERE generation=?',[generation]);
  const DB={prepare:q=>({bind:(...p)=>({first:async()=>(await query(q,p))[0],all:async()=>({results:await query(q,p)})})})};
  const holdings=await holdingsReply(DB,current.group_id,generation,day);
  const result=await reportReply({DB,REPORT_ORIGIN:origin},current.group_id,now);
  if(!holdings.text.includes('群組持股')||result.type!=='image')throw Error('Opening query mismatch');
}
