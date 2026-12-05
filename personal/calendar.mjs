// TWSE 115 and TPEx 116 published stock-market holiday schedules, checked 2026-12-05.
// Calendar coverage deliberately stops at end of 2027; unknown dates fail closed.
export const closed=new Set([
 '2026-12-25',
 '2027-01-01','2027-02-02','2027-02-03','2027-02-04','2027-02-05','2027-02-08','2027-02-09','2027-02-10',
 '2027-03-01','2027-04-05','2027-04-06','2027-04-30','2027-06-09','2027-09-15','2027-09-28','2027-10-11','2027-10-25','2027-12-24','2027-12-31'
]);
export function isTradingDay(d){
 if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)||d<'2026-12-01'||d>'2027-12-31')return false;
 const t=new Date(d+'T00:00:00Z');if(!Number.isFinite(+t)||t.toISOString().slice(0,10)!==d)return false;
 return t.getUTCDay()!==0&&t.getUTCDay()!==6&&!closed.has(d);
}
export function nextTradingDay(d){
 if(typeof d!=='string'||d<'2026-12-01'||d>'2027-12-31')return null;
 const t=new Date(d+'T00:00:00Z');if(!Number.isFinite(+t)||t.toISOString().slice(0,10)!==d)return null;
 for(let i=0;i<31;i++){t.setUTCDate(t.getUTCDate()+1);const day=t.toISOString().slice(0,10);if(day>'2027-12-31')return null;if(isTradingDay(day))return day;}return null;
}
