// Only aggregate pass/fail results leave D1. No owner, balance, order, ticker,
// account label or LINE credential is needed for a delivery check.
export async function morningHealth(query,day,afterPush){
 const result=await query(`SELECT s.session,
   json_extract(s.payload,'$.date')=s.session AND
   json_extract(s.payload,'$.cash_model')='F-H2.5' AND
   json_extract(s.payload,'$.margin_model')='VC-P2' AND
   json_type(s.payload,'$.stocks')='object' AND
   json_type(s.payload,'$.margin_stocks')='object' AND
   c.session IS NOT NULL AS ready
   FROM signals s LEFT JOIN close_evidence c ON c.session=s.session
   WHERE s.execution_session=?`,[day]);
 if(result.length!==1||result[0].ready!==1)throw Error('Missing verified cash/margin signal or close');
 const signal=result[0].session;
 if(!afterPush)return {signal,session:day,stage:'signal_ready'};
 const rows=await query(`WITH morning AS (
   SELECT account_id,status FROM delivery_slots WHERE execution_session=? AND slot='morning'
   UNION ALL
   SELECT account_id,status FROM reference_deliveries WHERE execution_session=? AND slot='morning'
 ), coverage AS (
   SELECT COUNT(m.status)=1 AND MAX(m.status='sent')=1 AS ok
   FROM accounts a LEFT JOIN morning m ON m.account_id=a.id
   WHERE a.archived=0 AND a.tracking='manual' AND a.enabled=1 AND (a.push_slot='morning' OR a.push_both=1)
     AND a.created_at <= ?
   GROUP BY a.id
 )
 SELECT CASE WHEN EXISTS(SELECT 1 FROM morning WHERE status<>'sent')
              OR EXISTS(SELECT 1 FROM coverage WHERE NOT ok) THEN 'incomplete'
             WHEN NOT EXISTS(SELECT 1 FROM coverage) THEN 'no_active_subscriptions'
             ELSE 'all_accepted' END AS stage`,[day,day,day+' 00:30:00']);
 return {signal,session:day,stage:rows[0].stage};
}
