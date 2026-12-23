// CI only. Each dataset is checked separately, using public market data only.
import fs from 'node:fs';
import {activeInputs} from './active-session.mjs';
const kind=process.argv[2];
const read=path=>JSON.parse(fs.readFileSync(path,'utf8'));
const close=read('personal/verified_close.json');
if(close.session!==process.env.PERSONAL_CLOSE_SESSION)throw Error('Wrong close session');
const query=async(...args)=>(await import('./sync-db.mjs')).query(...args);
const frozen=await activeInputs(kind,close,query,()=>read('fz14_research_signals.json'));
if(frozen)console.log(kind==='rank'?'PRESERVED_ACTIVE_RANK_BASE':'PRESERVED_ACTIVE_SIGNAL',
 close.session,frozen.day,'cash',frozen.cash,'margin',frozen.margin);
fs.appendFileSync(process.env.GITHUB_OUTPUT,'preserved='+Boolean(frozen)+'\n');
