import {appendFileSync} from 'node:fs';
import {trigger} from './dispatch.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import {spawnSync} from 'node:child_process';
import {build} from './report.mjs';

// Public Actions logs must never contain holdings, D1 results, group identifiers,
// image links, credentials or errors containing raw market/ledger data.
async function run(){
  const now=Date.now(), clock=new Date(now+8*3600000);
  if([0,6].includes(clock.getUTCDay()) || clock.getUTCHours()<14 || clock.getUTCHours()>18)return 'outside closing window';
  const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
  if(!account||!token)throw Error();
  const url='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account);
  async function cf(path,body){
    const r=await fetch(url+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(40000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
    if(!r.ok)throw Error();
    const v=await r.json();if(!v.success)throw Error();
    return v.result;
  }
  const databases=await cf('/d1/database?name=ai-group-ledger');
  const db=databases.find(d=>d.name==='ai-group-ledger');
  if(!db||!/^[-0-9a-f]{36}$/i.test(db.uuid))throw Error();
  const query=async(sql,params=[])=>{
    const [r]=await cf('/d1/database/'+db.uuid+'/query',{sql,params});if(!r?.success)throw Error();
    return r.results;
  };
  const marketData=day=>{
    // Cached images and inactive ledgers need no Python packages or fonts.
    if(process.argv.includes('--preflight')){
      appendFileSync(process.env.GITHUB_OUTPUT,'prepare=true\n');
      return null;
    }
    // Always request the full market. No account inputs, tokens or portfolio
    // identifiers go to the price loader, chart renderer or external sites.
    const r=spawnSync('/usr/bin/python3',['-B','-c','from market import load_market;import sys,json;print(json.dumps(load_market(sys.argv[1]),allow_nan=False))',day],
      {timeout:90000,maxBuffer:5000000,env:{PATH:process.env.PATH,LANG:'C.UTF-8',PYTHONPATH:'../scripts'}});
    if(r.status!==0)return null;
    return JSON.parse(r.stdout.toString('utf8'));
  };
  const status=await build({query,marketData,day:clock.toISOString().slice(0,10),now});
  if(status==='report ready'||status==='delivery already started'){
    const delay=Date.parse(clock.toISOString().slice(0,10)+'T15:00:00+08:00')-Date.now();
    if(delay>0&&delay<=300000)await wait(delay);
    if(delay<=300000){
      const {subdomain}=await cf('/workers/subdomain');
      await trigger(query,'https://ai-group-ledger.'+subdomain+'.workers.dev','daily');
    }
  }
  return status;
}
try{console.log('Group report:',await run())}catch{console.error('Group report unavailable. Check approved inputs and market coverage privately.');process.exitCode=1}
