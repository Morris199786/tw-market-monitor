CREATE TABLE IF NOT EXISTS intraday_preferences(account_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)));
CREATE TABLE IF NOT EXISTS intraday_deliveries(account_id TEXT NOT NULL, session TEXT NOT NULL, retry_key TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(account_id,session));

-- A report based on unconfirmed balances is never a locked trading plan.
CREATE TABLE IF NOT EXISTS reference_deliveries (
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 execution_session TEXT NOT NULL, slot TEXT NOT NULL CHECK(slot IN ('morning','evening')),
 revision INTEGER NOT NULL, retry_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL CHECK(status IN ('claimed','sent','failed','uncertain')),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(account_id,execution_session,slot)
);
