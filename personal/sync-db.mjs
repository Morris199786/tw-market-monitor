// CI only. Access the isolated personal database with the deployment credential.
const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
if(!account||!token)throw Error('Missing dedicated deployment credentials');
export async function cf(path,method='GET',body){
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+path,{method,headers:{Authorization:'Bearer '+token,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const j=await r.json();
 if(!r.ok||!j.success)throw Error('D1 request failed HTTP '+r.status+' codes '+(j.errors||[]).map(e=>e.code).join(','));
 return j.result;
}
const db=(await cf('/d1/database?name=m7-personal&per_page=100')).filter(x=>x.name==='m7-personal');
if(db.length!==1||!/^[-0-9a-f]{36}$/i.test(db[0].uuid))throw Error('Database identity mismatch');
export const query=async(sql,params=[])=>{
 const r=await cf('/d1/database/'+db[0].uuid+'/query','POST',{sql,params});
 if(!r[0]?.success)throw Error('D1 query failed');return r[0];
};
