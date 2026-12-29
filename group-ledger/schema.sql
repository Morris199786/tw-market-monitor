-- Dedicated D1. Never point this binding at the personal portfolio database.
CREATE TABLE IF NOT EXISTS pair_requests(
  code TEXT PRIMARY KEY, group_id TEXT NOT NULL, actor TEXT NOT NULL,
  expires INTEGER NOT NULL, event_id TEXT NOT NULL UNIQUE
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
