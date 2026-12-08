CREATE TABLE IF NOT EXISTS intraday_preferences(account_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)));
CREATE TABLE IF NOT EXISTS intraday_deliveries(account_id TEXT NOT NULL, session TEXT NOT NULL, retry_key TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(account_id,session));
