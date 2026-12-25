/* 共用資料下載：內容沒變就用瀏覽器已有的檔案，內容一變立即換新。
   data/site/manifest.json 在網站發布時產生；沒有它時，照原本方式每次重新下載。 */
(function(root){
  'use strict';
  const TTL=30000;
  let files=null,at=0,pending=null;
  function manifest(fresh){
    if(pending)return pending;
    if(!fresh&&at&&Date.now()-at<TTL)return Promise.resolve(files);
    pending=fetch('./data/site/manifest.json?v='+Date.now(),{cache:'no-store'})
      .then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();})
      .then(j=>j?.schema===1&&j.files&&typeof j.files==='object'?j.files:null)
      .catch(()=>null)
      .then(next=>{files=next;at=Date.now();pending=null;return files;});
    return pending;
  }
  // Same Response interface as fetch(). `fresh` re-reads the manifest first,
  // for a manual reload or a background check for new data.
  async function siteFetch(path,{fresh=false,signal}={}){
    const version=(await manifest(fresh))?.[path];
    return version?fetch(path+'?v='+version,{signal}):fetch(path+'?v='+Date.now(),{cache:'no-store',signal});
  }
  // Small files that exist only on the published site. Resolves to null without one.
  async function siteExtra(name){
    const path='./data/site/'+name;
    try{
      const version=(await manifest(false))?.[path];
      if(!version)return null;
      const r=await fetch(path+'?v='+version);
      return r.ok?await r.json():null;
    }catch{return null;}
  }
  root.siteFetch=siteFetch;root.siteExtra=siteExtra;
  void manifest(false);
})(window);
