PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS accounts (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, label TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('cash','margin')),
 tracking TEXT NOT NULL CHECK(tracking IN ('manual','paper')), state TEXT NOT NULL CHECK(json_valid(state)), revision INTEGER NOT NULL DEFAULT 0,
 push_slot TEXT NOT NULL DEFAULT 'morning' CHECK(push_slot IN ('morning','evening')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS account_owner ON accounts(owner);
CREATE TABLE IF NOT EXISTS signals (
 session TEXT PRIMARY KEY, execution_session TEXT NOT NULL UNIQUE, payload TEXT NOT NULL CHECK(json_valid(payload)), received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS plans (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), session TEXT NOT NULL REFERENCES signals(session),
 execution_session TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
 UNIQUE(account_id,execution_session,revision)
);
CREATE TABLE IF NOT EXISTS ledger (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), plan_id TEXT REFERENCES plans(id),
 kind TEXT NOT NULL CHECK(kind IN ('buy','sell','deposit','withdraw','corporate_action','interest','reconcile')),
 payload TEXT NOT NULL CHECK(json_valid(payload)), revision INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(account_id,revision)
);
CREATE TABLE IF NOT EXISTS deliveries (
 account_id TEXT NOT NULL REFERENCES accounts(id), execution_session TEXT NOT NULL,
 retry_key TEXT NOT NULL UNIQUE, plan_id TEXT NOT NULL REFERENCES plans(id),
 status TEXT NOT NULL CHECK(status IN ('claimed','sent','uncertain','failed')),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(account_id,execution_session)
);

CREATE TABLE IF NOT EXISTS close_evidence (session TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)), received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS notification_tests (id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);


CREATE TABLE IF NOT EXISTS delivery_slots (account_id TEXT NOT NULL REFERENCES accounts(id), execution_session TEXT NOT NULL, slot TEXT NOT NULL CHECK(slot IN ('morning','evening')), retry_key TEXT NOT NULL UNIQUE, plan_id TEXT NOT NULL REFERENCES plans(id), status TEXT NOT NULL CHECK(status IN ('claimed','sent','uncertain','failed')), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(account_id,execution_session,slot));
