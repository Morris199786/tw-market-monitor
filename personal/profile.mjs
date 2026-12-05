// Initial-capital correction is allowed only before any financial activity.
export function capitalEditable(s,financialActivity=false){
 return !financialActivity&&!s.pending_close&&!s.last_close&&!s.performance&&!s.positions.length&&!s.realized&&!s.receivables&&!(s.claims||[]).length&&s.cash===s.contributions;
}
export function profileChange(s,b,financialActivity=false){
 if(typeof b.label!=='string'||!b.label.trim()||b.label.trim().length>60)throw Error('帳戶名稱須為1至60字');
 const next=structuredClone(s);
 if(b.capital!==undefined){
  if(!capitalEditable(s,financialActivity))throw Error('已有交易、入出金或結算紀錄，請使用資金異動');
  if(typeof b.capital!=='number'||!Number.isFinite(b.capital)||b.capital<=0||b.capital>Number.MAX_SAFE_INTEGER)throw Error('初始本金須為有效正數');
  next.initialCapital=b.capital;next.cash=b.capital;next.contributions=b.capital;
  delete next.editDay; // any pre-trade cost-only checkpoint must not retain the old capital
 }
 next.revision=s.revision+1;
 return {label:b.label.trim(),next};
}
