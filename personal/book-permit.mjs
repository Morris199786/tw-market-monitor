// Deployment only. Both Workers retain separate D1 bindings. No LINE ID,
// book key, account label or financial data is copied to the bot's D1.
import {createHash,randomBytes} from 'node:crypto';

// Match the approved book title once in the closed (no sign-ups) registry.
// Never use a display name, title or first requester as a runtime credential.
const expected='18c1b40960ed9d21b794fc6507aa712bc9dcc9148023e04792b1628c9d70c391';
const fingerprint=s=>createHash('sha256').update(s).digest('hex');
export async function installExcelPermit(personal,group,approved=expected){
 const [current]=await personal('SELECT 1 AS pinned FROM investment_excel_permit WHERE singleton=1');
 if(!current){
  const titles=await personal('SELECT lower(trim(label)) AS title FROM investment_books');
  const matches=titles.filter(r=>fingerprint(r.title)===approved);
  if(matches.length!==1)return 'NOT_UNIQUE';
  const title=matches[0].title;
  // Recheck uniqueness atomically. A previous subscription must belong
  // to this exact owner. Preserve the random alias of an existing link.
  await personal(`INSERT OR IGNORE INTO investment_excel_permit(singleton,book,owner,recipient)
   SELECT 1,b.id,b.owner,COALESCE(s.recipient,?) FROM investment_books b
    LEFT JOIN investment_excel_subscriptions s ON s.book=b.id
   WHERE lower(trim(b.label))=? AND b.active=1 AND length(b.owner)=33
    AND substr(b.owner,1,1)='U' AND substr(b.owner,2) NOT GLOB '*[^a-fA-F0-9]*'
    AND (s.book IS NULL OR (s.owner=b.owner AND NOT EXISTS(
      SELECT 1 FROM investment_excel_subscriptions x WHERE x.book<>b.id AND x.recipient=s.recipient)))
    AND (SELECT count(*) FROM investment_books WHERE lower(trim(label))=?)=1`,
    [randomBytes(32).toString('hex'),title,title]);
 }
 const [grant]=await personal(`SELECT p.recipient FROM investment_excel_permit p
  JOIN investment_books b ON b.id=p.book AND b.owner=p.owner AND b.active=1
  WHERE p.singleton=1 AND NOT EXISTS (
   SELECT 1 FROM investment_excel_subscriptions s WHERE s.book=p.book AND (s.owner<>p.owner OR s.recipient<>p.recipient)
  )`);
 if(!grant||!/^[a-f0-9]{64}$/.test(grant.recipient))return 'NO_OWNER';
 await group('INSERT OR IGNORE INTO excel_permit(singleton,alias) VALUES(1,?)',[grant.recipient]);
 const [result]=await group(`SELECT EXISTS(SELECT 1 FROM excel_recipients r WHERE r.alias=p.alias AND r.enabled=1
   AND NOT EXISTS(SELECT 1 FROM excel_unfollows f WHERE f.recipient=r.recipient AND f.changed_at>=r.changed_at)
   ) AS linked FROM excel_permit p WHERE p.singleton=1 AND p.alias=?`,[grant.recipient]);
 return !result?'MISMATCH':result.linked?'LINKED':'READY';
}
