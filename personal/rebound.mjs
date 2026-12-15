// Same module in personal/ and scripts/strategy/ for the isolated Worker and the CLI.
// Keep these byte-identical; tests/rebound-0050.test.mjs checks the deployment copies.
import {commission,costs} from './costs.mjs';

const ETF='0050', LOT=1000, TAX=.001;
const positive=n=>Number.isFinite(n)&&n>0;
const isProbe=p=>p.ticker===ETF&&p.rebound===true;
const reasons=new Set(['failed','low','warning','green','timeout']);
const labels={failed:'反彈失敗',low:'跌破確認時的前低',warning:'反彈減弱',green:'綠燈且已解除防禦',timeout:'追蹤滿 20 個交易日'};
const fresh=s=>s.rebound?.date===s.date;
function exitReason(p,s,defensive){
  if(reasons.has(p.rebound_exit))return p.rebound_exit;
  const r=fresh(s)?s.rebound:{};
  if(r.state==='failed')return 'failed';
  if(positive(p.rebound_low)&&positive(r.close)&&r.close<p.rebound_low)return 'low';
  if(r.state==='warning')return 'warning';
  if(r.level===0&&!defensive)return 'green';
  const dates=s.score_dates||[],start=dates.indexOf(p.rebound_date);
  const end=dates.indexOf(s.date);
  if(start!==-1 && end-start>=20)return 'timeout';
  // A rolling date window may no longer contain the original confirmation.
  if(start===-1&&p.rebound_date&&dates.filter(d=>d>p.rebound_date&&d<=s.date).length>=20)return 'timeout';
  return null;
}
export function trigger(p,s,risk){
  if(!isProbe(p)||!s?.date)return null;
  return exitReason(p,s,!s.scores?.length||risk(s.scores,'cash').defensive);
}

function order(side,qty,price,reason,detail,terms,fee,when){
  const gross=qty*price;
  return {ticker:ETF,name:'元大台灣50',side,shares:qty,price,gross,fee:fee(gross),tax:side==='sell'?gross*TAX:0,
    principal:0,interest:0,tactical:false,rebound:true,...terms,reason,reason_detail:{code:reason,...detail},
    order_type:when,conditional:reason!=='rebound_exit'};
}

// Keep the ETF out of stock ranking, replacement sales, financing and margin collateral.
// Preview uses reference prices. Only the public simulator supplies reboundExecution.
// Previews are conditional orders, never proof of a fill.
export function overlay(account,signal,stockPlan,risk){
  const positions=account.positions||[],held=positions.find(isProbe);
  const enabled=account.mode==='cash'||signal.margin_model==='VC-P2';
  if(!held&&(!enabled||!signal.rebound))return stockPlan(account,signal);
  const quote=signal.etf0050,ref=quote?.date===signal.date&&positive(quote.close)?quote.close:null;
  const r=fresh(signal)?{...signal.rebound}:{date:signal.date,state:'unknown'};
  const x=signal.reboundExecution;
  const tradePx=x?x.etfOpen:ref;
  const fee=g=>commission(g,costs(account.costs));
  const clean={...signal};
  for(const key of ['stocks','margin_stocks']){
    if(signal[key]?.[ETF]&&(held||!positions.some(p=>p.ticker===ETF))){
      clean[key]={...signal[key]};
      delete clean[key][ETF];
    }
  }
  let a=account,exit=null,sale=null,marked=0,px;
  if(held){
    if(!Number.isInteger(held.shares)||held.shares<=0||Number(held.principal||0)!==0||
       Number(held.interest||held.accrued||0)!==0||positions.filter(p=>p.ticker===ETF).length!==1)
      throw Error('0050 反彈部位須為獨立現股');
    px=positive(tradePx)?tradePx:ref||held.mark;
    if(!positive(px))throw Error('0050 缺少核對價格');
    marked=held.shares*px;
    exit=trigger(held,signal,risk);
    r.trigger=exit;
    r.fixedLow=held.rebound_low;
    a={...account,positions:positions.filter(p=>!isProbe(p))};
    if(exit&&positive(tradePx)&&x?.sellable!==false){
      sale=order('sell',held.shares,px,'rebound_exit',{trigger:exit,low:held.rebound_low},
        {rebound_date:held.rebound_date,rebound_low:held.rebound_low},fee,'next_open');
      // Full sale first. Stock purchases can only spend net cash actually released.
      a.cash=Number(a.cash)+sale.gross-sale.tax-sale.fee;
    } else {
      // The retained ETF counts in NAV and the leverage ceiling but is not spendable.
      a.receivables=Number(a.receivables||0)+marked;
    }
  }
  const p=stockPlan(a,clean,held&&!sale?marked:0);
  const z=p.projected;
  p.rebound=r;
  const finish=note=>{
    r.note=note;
    z.exposure=100*z.stock/z.equity;
    return p;
  };
  if(held){
    p.before.stock+=marked;
    if(sale){
      p.before.cash=Number(account.cash);
      p.before.equity+=sale.fee+sale.tax;
      p.orders.unshift(sale);
      return finish(labels[exit]+'，先賣出 0050，成交後再動用款項。');
    }
    z.stock+=marked;
    const tag={rebound_date:held.rebound_date,rebound_low:held.rebound_low};
    const keep=(shares,note)=>{
      if(shares>0&&p.holds)p.holds.push({ticker:ETF,name:'元大台灣50',price:px,shares,rebound:true,...tag});
      return finish(note);
    };
    if(exit)return keep(held.shares,labels[exit]+'，待可交易時優先退出 0050。');
    if(!positive(tradePx))return keep(held.shares,'0050 行情待核對，暫停調整。');
    const over=z.stock-z.equity*p.target/100;
    if(!p.defensive&&over>1e-7){
      // Size using only opening fills. Close is used solely as the sale price.
      const qty=Math.min(held.shares,Math.ceil(over/(px*LOT)-1e-9)*LOT);
      const fill=x?x.etfClose:px;
      if(!positive(fill)||x?.sellable===false||x?.closeSellable===false)
        return keep(held.shares,'0050 超額，收盤成交條件未滿足，待重算。');
      if(qty>0){
        const cut=order('sell',qty,fill,'rebound_trim',{trigger:'excess',low:held.rebound_low,target:p.target},tag,fee,'session_close');
        z.cash+=cut.gross-cut.fee-cut.tax;
        z.stock-=qty*px;
        z.equity+=qty*(fill-px)-cut.fee-cut.tax;
        p.orders.push(cut);
        return keep(held.shares-qty,'解除防禦後核對實際水位，收盤僅減 0050 超額部分。');
      }
    }
    return keep(held.shares,p.defensive?'持有 0050 反彈部位。':'持有 0050，開盤買股後若超額，收盤僅減超額部分。');
  }
  if(r.state!=='confirm')return finish(r.state==='unknown'?'反彈資料待核對。':'');
  if(positions.some(v=>v.ticker===ETF))return finish('已有其他 0050 持股，不重複建立反彈部位。');
  if(!p.defensive||!(p.score<70))return finish('未符合防禦期加碼條件。');
  if(r.episode&&r.episode!==signal.date)return finish('非本次確認日，不追買。');
  if(!positive(r.low)||!positive(r.close))return finish('指數或固定前低待核對。');
  const ceiling=r.low*1.05;
  r.ceiling=ceiling;
  const inside=v=>positive(v)&&v>=r.low&&v<=ceiling+1e-8;
  if(!inside(r.close))return finish('確認日收盤未在前低至其上方 5% 內。');
  if(x&&!inside(x.indexOpen))return finish(positive(x.indexOpen)?'大盤開盤超出前低至其上方 5%，取消試單。':'缺少已核對的大盤開盤價，跳過試單。');
  if(!ref||!positive(tradePx)||x?.buyable===false)return finish('0050 無可用報價或無法買進，跳過試單。');
  if(p.core.length!==5||p.orders.some(o=>['market_trim','maintenance','opening_cap'].includes(o.reason))
     ||(account.prior_maintenance!=null&&account.prior_maintenance<1.2))
    return finish('優先處理核心選股及風險調整，略過 0050。');
  const rate=.001425*costs(a.costs).discount/10;
  const budget=Math.max(0,Math.min(.10*z.equity,.50*z.equity-z.stock,z.cash-costs(a.costs).minFee,z.cash/(1+rate)));
  const cap=x?(Number.isSafeInteger(x.maxShares)&&x.maxShares>0?x.maxShares:0):Infinity;
  let qty=LOT*Math.floor(Math.min(budget/tradePx,cap)/LOT);
  // Respect the caps after commission as well as before it.
  while(qty>0){
    const g=qty*tradePx,c=fee(g);
    if(g+c<=z.cash&&g<=.10*(z.equity-c)&&z.stock+g<=.50*(z.equity-c))break;
    qty-=LOT;
  }
  if(!qty)return finish(cap===0?'前一日無核准試單。':'保留個股預算後，現金或水位不足一張 0050。');
  const buy=order('buy',qty,tradePx,'rebound_buy',{low:r.low,ceiling,budget,trigger:'confirm'},
    {rebound_low:r.low,rebound_date:signal.date},fee,'conditional_open');
  p.orders.push(buy);
  z.cash-=buy.gross+buy.fee;
  z.stock+=buy.gross;
  z.equity-=buy.fee;
  return finish(x?'反彈確認，依開盤條件模擬買入 0050。':'反彈確認，次日開盤核對前低與 5% 上限，僅用剩餘現金。');
}
