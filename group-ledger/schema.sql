-- Dedicated D1. Never point this binding at the personal portfolio database.
CREATE TABLE IF NOT EXISTS pair_requests(
  code TEXT PRIMARY KEY, group_id TEXT NOT NULL, actor TEXT NOT NULL,
  expires INTEGER NOT NULL, event_id TEXT NOT NULL UNIQUE, issued_at INTEGER
);
CREATE TABLE IF NOT EXISTS binding(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), group_id TEXT NOT NULL,
  actor TEXT NOT NULL, generation TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS tickets(
  id TEXT PRIMARY KEY, generation TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE,
  day TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL,
  action TEXT CHECK(action IN ('buy','sell','cancel')),
  confirmed INTEGER, event_id TEXT UNIQUE,
  CHECK((action IS NULL AND confirmed IS NULL AND event_id IS NULL)
    OR (action IS NOT NULL AND confirmed IS NOT NULL AND event_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS tickets_day ON tickets(generation, day, confirmed);
CREATE TABLE IF NOT EXISTS opening(
  generation TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS reports(
  generation TEXT NOT NULL, day TEXT NOT NULL, key TEXT UNIQUE NOT NULL,
  png TEXT, expires INTEGER NOT NULL, summary TEXT NOT NULL, stamp INTEGER NOT NULL,
  retry_key TEXT NOT NULL, sending INTEGER, sent INTEGER,
  PRIMARY KEY(generation,day)
);
-- Single-use, short-lived permissions for the runner. No account or message
-- parameters are accepted by the dispatch endpoint.
CREATE TABLE IF NOT EXISTS dispatch_grants(
  id TEXT PRIMARY KEY, expires INTEGER NOT NULL,
  intent TEXT NOT NULL CHECK(intent IN ('probe','daily'))
);
