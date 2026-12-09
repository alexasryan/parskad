CREATE TABLE IF NOT EXISTS quotas (
  month TEXT PRIMARY KEY NOT NULL,
  used INTEGER NOT NULL CHECK(used >= 0)
);

CREATE TABLE IF NOT EXISTS monitor (
  id INTEGER PRIMARY KEY CHECK(id=1),
  lease TEXT,
  lease_expires INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'idle',
  last_attempt TEXT,
  last_success TEXT,
  court TEXT,
  start_day TEXT,
  new_cases INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO monitor(id) VALUES(1);

CREATE TABLE IF NOT EXISTS seen (
  court TEXT NOT NULL,
  number TEXT NOT NULL,
  registration_date TEXT NOT NULL,
  category TEXT NOT NULL,
  url TEXT NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0 CHECK(delivered IN (0,1)),
  PRIMARY KEY(court,number)
);
CREATE INDEX IF NOT EXISTS seen_delivery ON seen(court,delivered,registration_date);
