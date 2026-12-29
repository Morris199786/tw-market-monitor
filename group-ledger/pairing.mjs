// Pairing deadlines are measured from issue, never from approval or deploy.
const hours=2;
export const pairingMs=hours*60*60*1000;
export const pairingText=code=>'配對代碼 '+code+'（'+hours+' 小時有效）。待管理員核准，尚未開始記帳。';
export function approvalCode(env){
  const code=env.AI_GROUP_APPROVAL_CODE?.trim().toUpperCase();
  return /^[A-F0-9]{8}$/.test(code||'')?code:null;
}

// In v6, expires was written exactly ten minutes after issue. A NULL
// issued_at denotes an old request, even if v6 writes during the rollout.
export async function upgradePairRequests(query,now=Date.now()){
  const legacyMs=10*60*1000;
  const columns=await query('PRAGMA table_info(pair_requests)');
  if(!columns.some(c=>c.name==='issued_at'))
    await query('ALTER TABLE pair_requests ADD COLUMN issued_at INTEGER');
  await query(`UPDATE pair_requests SET issued_at=expires-?, expires=expires+?
    WHERE issued_at IS NULL AND expires>? AND expires<=?
    AND NOT EXISTS(SELECT 1 FROM binding)`,
    [legacyMs,pairingMs-legacyMs,now-pairingMs+legacyMs,now+legacyMs]);
}

// Authenticated deploy probe only. No codes, timestamps or LINE identifiers
// leave the Worker. Never accept a candidate code from the probe caller.
export async function approvalReadiness(env,now=Date.now()){
  const code=approvalCode(env);
  if(!code||!env.DB)return 'READY';
  const row=await env.DB.prepare(`SELECT p.expires=MIN(r.expires) AND MAX(r.expires)>p.expires AS earliest
    FROM pair_requests p JOIN pair_requests r ON r.group_id=p.group_id AND r.actor=p.actor
    WHERE p.code=? AND p.expires>? AND r.expires>? AND NOT EXISTS(SELECT 1 FROM binding)
    GROUP BY p.expires`).bind(code,now,now).first();
  return row?(row.earliest?'READY_FIRST':'READY_MATCH'):'READY';
}
