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

-- import_initial_signal.mjs also creates this table on the first correction.
-- Provision it up front so deleting an account can always clean up its plan copies.
CREATE TABLE IF NOT EXISTS correction_plans (
 correction_id TEXT NOT NULL, account_id TEXT NOT NULL, plan_id TEXT NOT NULL,
 old_payload TEXT NOT NULL, new_payload TEXT NOT NULL, retry_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL, PRIMARY KEY(correction_id,account_id)
);

-- Rankings are informational. They require separate consent, never a position
-- or a reconciled balance, and cannot take a stop alert's delivery slot.
CREATE TABLE IF NOT EXISTS rank_preferences (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS rank_deliveries (
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 session TEXT NOT NULL, retry_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL CHECK(status IN ('claimed','sent','failed','uncertain')),
 PRIMARY KEY(account_id,session)
);
CREATE TABLE IF NOT EXISTS rank_base (
 id INTEGER PRIMARY KEY CHECK(id=1),
 session TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))
);

-- Opt-in, scoped to one account. Pairing codes and device secrets never persist in plaintext.
CREATE TABLE IF NOT EXISTS widget_access (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
 token_hash TEXT UNIQUE,
 pair_hash TEXT UNIQUE,
 pair_until INTEGER
);

-- Public intraday market snapshots. No account, order or subscription data.
CREATE TABLE IF NOT EXISTS rank_1320_files (
 session TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('cash','margin')),
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(session,mode)
);

-- One unpublished batch of verified market observations for the 13:20 retry.
-- Separate from published rankings and from all accounts and subscriptions.
CREATE TABLE IF NOT EXISTS rank_1320_samples (
 id INTEGER PRIMARY KEY CHECK(id=1),
 session TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload))
);
