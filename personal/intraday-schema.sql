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

-- These isolated ledgers cannot receive strategies or notifications.
CREATE TABLE IF NOT EXISTS investment_books (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE,
 label TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 0, sheets TEXT NOT NULL,
 last_event TEXT, latest TEXT, closed TEXT
);
CREATE INDEX IF NOT EXISTS book_refresh ON investment_books(active,closed);
CREATE TABLE IF NOT EXISTS investment_days (
 book TEXT NOT NULL REFERENCES investment_books(id) ON DELETE CASCADE,
 day TEXT NOT NULL, state TEXT NOT NULL, summary TEXT NOT NULL,
 PRIMARY KEY(book,day)
);
CREATE TABLE IF NOT EXISTS investment_events (
 book TEXT NOT NULL REFERENCES investment_books(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, request TEXT NOT NULL, day TEXT NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(book,revision), UNIQUE(book,request)
);

-- TPEx whole-market last executions, isolated from strategy evidence.
CREATE TABLE IF NOT EXISTS investment_esb_closes (
 session TEXT PRIMARY KEY, quotes TEXT NOT NULL CHECK(json_valid(quotes))
);

-- Single write-only, sealed opening template. No plaintext registration secrets.
CREATE TABLE IF NOT EXISTS investment_templates (
 digest TEXT PRIMARY KEY, sealed TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS investment_attempts (
 bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
);

-- Only a verified owner can opt in. The recipient is an opaque linking
-- alias. The other provider's LINE identity stays with its own Worker.
CREATE TABLE IF NOT EXISTS investment_excel_subscriptions (
 book TEXT PRIMARY KEY REFERENCES investment_books(id) ON DELETE CASCADE,
 owner TEXT NOT NULL,
 recipient TEXT NOT NULL CHECK(length(recipient)=64 AND recipient NOT GLOB '*[^0-9a-f]*'),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 changed_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS investment_excel_deliveries (
 book TEXT NOT NULL REFERENCES investment_books(id) ON DELETE CASCADE,
 day TEXT NOT NULL, owner TEXT NOT NULL,
 recipient TEXT NOT NULL CHECK(length(recipient)=64 AND recipient NOT GLOB '*[^0-9a-f]*'),
 retry_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL CHECK(status IN ('claimed','sent','uncertain','failed','inactive','quota_deferred')),
 attempted_at INTEGER NOT NULL,
 PRIMARY KEY(book,day)
);

-- A deployment-only, immutable owner grant. No account, display name or
-- chat command supplied at runtime can claim or reassign it.
CREATE TABLE IF NOT EXISTS investment_excel_permit(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 book TEXT NOT NULL, owner TEXT NOT NULL,
 recipient TEXT NOT NULL UNIQUE CHECK(length(recipient)=64 AND recipient NOT GLOB '*[^0-9a-f]*')
);
