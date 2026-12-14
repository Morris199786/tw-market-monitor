// Taiwan index rebound tracker. Uses the existing daily FZ14 risk after the close.
// The risk map and legacy FZ14 trial signal remain read-only.
const Fz14Support = (() => {
  'use strict';
  const pct = (a,b) => 100*(b/a-1);
  const avg = a => a.reduce((s,v)=>s+v,0)/a.length;
  const num = Number.isFinite;
  // Published index quotes have two decimals. Never round a ceiling upward.
  const cap = low => Math.floor(low*105+1e-7)/100;
  function checkPrice(low,value) {
    if(!num(low)||low<=0||!num(value)||value<=0)return null;
    const limit=cap(low);
    return {limit,rise:pct(low,value),toFloor:pct(value,low),
      position:value<low?'below':value>limit?'above':'inside'};
  }
  function build(rows,risks,futuresFrom){
    const states=new Map(), p=[], d=[];
    let peak=null,swing=null,swingPeak=null,falling=false;
    let active=null,used=-1,last=-Infinity,segment=0,validRisk=0;
    const ma=(i,k)=>avg(p.slice(i-k+1,i+1));
    for(const [i,v] of rows.entries()){
      const {date,index,pct20:b,advances:u,declines:n,foreign}=v;
      if(i&&date<=rows[i-1].date)throw Error('Expected ascending, unique trading dates');
      const q=risks.get(date);
      const priced=num(index)&&index>0;
      const complete=priced&&v.complete&&num(b)&&b>=0&&b<=100&&num(foreign)&&
        num(u)&&num(n)&&u>=0&&n>=0&&u+n>0;
      // Before futures coverage the documented baseline is valid. Later, a
      // temporary fallback score must not create a new confirmation.
      const missingFutures=futuresFrom && date>=futuresFrom && q?.futuresReady===false;
      const good=complete&&!missingFutures&&num(q?.score)&&[0,1,2,3].includes(q?.level);
      p.push(index);
      validRisk=good?validRisk+1:0;
      const row={date,index,b,score:q?.score};
      d.push(row);
      // A close can only instruct the following session. No open is known here.
      const put=(status,reason,extra={})=>states.set(date,{
        date,index,status,reason,...extra,exitNextOpen:status==='failed'
      });
      if(!priced){peak=swing=swingPeak=null;falling=false;segment=i+1;}
      if(priced){
        if(peak==null)peak=i;
        if(!falling){
          if(index>=p[peak])peak=i;
          if(index<=p[peak]*.95){swing=i;swingPeak=peak;falling=true;}
        }else{
          if(index<=p[swing])swing=i;
          if(index>=p[swing]*1.05){falling=false;peak=i;}
        }
      }
      row.ma5=i-segment>=4?ma(i,5):null;
      // An active price boundary never disappears on a risk/breadth data gap.
      if(active){
        const a=active,day=i-a.i;
        const info={...a.info,entryDate:d[a.i].date,entryPrice:p[a.i],day,ma5:row.ma5,ma10:ma(i,10),
          rise:priced?pct(a.info.low,index):null,loss:priced?pct(p[a.i],index):null};
        if(!priced){
          put('missing','指數缺漏，這次追蹤中斷，請核對收盤資料。',info);
          active=null;last=i;continue;
        }
        if(index<a.info.low){
          put('failed','收盤跌破確認時的前低，這次反彈追蹤結束。',{...info,alertDate:date});
          active=null;continue;
        }
        const weakReasons=[];
        if(good && index<row.ma5){
          if(q.level===3)weakReasons.push('大盤亮紅燈');
          if(b<=d[a.i].b-5)weakReasons.push('月線廣度減少至少 5 個百分點');
          if(q.score>=d[a.i].score+10)weakReasons.push('風險增加至少 10 分');
        }
        if(day===20){
          put('ended','追蹤滿 20 個交易日，未收破前低。',info);active=null;
        }else if(!good)put('missing','收盤仍守住前低。廣度或風險資料不完整，暫無法判斷轉弱。',info);
        else if(weakReasons.length)put('warning','收盤低於五日線，'+weakReasons.join('、')+'。尚未收破前低。',{...info,alertDate:date});
        else put('active','收盤守住前低，繼續追蹤這次反彈。',info);
        continue;
      }
      if(!complete)segment=i+1;
      if(i<128||validRisk<4||i-segment<21||!good){
        put('missing',missingFutures?'期貨資料不足，暫停確認反彈。請稍後重新整理。':'指數、廣度、外資或風險資料不足。');continue;
      }
      let l=i;
      for(let k=i-1;k>=i-19;k--)if(p[k]<p[l])l=k;
      const age=i-l,low=p[l],rise=pct(low,index),adv=100*u/(u+n);
      const info={low,lowDate:d[l].date,age,rise,limit:cap(low),ma5:row.ma5,ma10:ma(i,10),
        breadthGain:b-d[l].b,adv,drop3:d[i-3].score-q.score,
        correction:swing===l?pct(p[swingPeak],low)*-1:null};
      if(swing!==l||age>15){
        const reason=swing===null?'等待大盤從高點回檔至少 5%。':
          age>15?'前低距今已超過 15 個交易日，等待新一輪回檔。':
          '本波低點與近 20 日最低收盤不同，尚未符合確認條件。';
        put('idle',reason,{...info, swingLow:falling?p[swing]:null});continue;
      }
      if(used===l||i-last<=10){
        put('cooldown','同一前低不重複確認，兩次確認至少間隔 11 個交易日。',info);continue;
      }
      if(Math.max(...p.slice(l))>low*1.05+1e-8){
        put('late','本波收盤曾反彈超過 5%，回落後也不補發訊號。',info);continue;
      }
      const yesterday=d[i-1],up=index>yesterday.index;
      const gain=info.breadthGain, push=adv>=70&&b>yesterday.b;
      // This is a day-level observation, not an event. It never consumes an entry.
      info.fast=up&&age>=1&&age<=3&&rise>=2.5-1e-9&&push&&gain>=5;
      if(!age||!up||rise<3-1e-9){
        put(info.fast?'quick':'watch',info.fast?'雖然多數股票上漲，指數反彈幅度仍未達 3%。':'等待大盤收漲，且距前低反彈 3% 至 5%。',info);continue;
      }
      const hold=age>=2&&index>row.ma5&&yesterday.index>yesterday.ma5;
      const rms=Math.sqrt(avg(p.slice(i-20,i).map((v,k)=>pct(p[i-21+k],v)**2)));
      const surge=adv>=75&&b>yesterday.b&&index>ma(i,3)&&pct(yesterday.index,index)>=Math.max(2,1.25*rms);
      const fall=q.score<=d[i-3].score-10;
      Object.assign(info,{hold,surge,fall});
      const observe=info.fast?'quick':'watch';
      if(!hold&&!surge){put(observe,'尚未連續兩天收上五日線，也未達強勢普漲條件。',info);continue;}
      if(gain<5&&!push){put(observe,'站上月線的股票占比或上漲家數仍不足。',info);continue;}
      if(!fall){put(observe,'風險分數較 3 個交易日前下降不足 10 分。',info);continue;}
      if(q.level===3){
        put('risk','價格和廣度已回升，等待大盤解除紅燈。',info);continue;
      }
      last=i;used=l;active={i,info};
      put('confirm','價格與市場廣度已回升，大盤風險也已下降。',
        {...info,entryDate:date,entryPrice:index,day:0,loss:0});
    }
    return states;
  }
  function align(funds,breadth){
    const byDate=new Map(breadth.map(x=>[x.date,x]));
    return funds.map(({date,index,foreign})=>{
      const b=byDate.get(date);
      return {date,index,foreign,pct20:b?.pct20,complete:b?.complete,
        advances:b?.advances,declines:b?.declines};
    });
  }
  return Object.freeze({checkPrice,build,align});
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Fz14Support;
