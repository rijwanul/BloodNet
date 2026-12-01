-- Migration: developers + API keys (ডেভেলপারস). Run ONCE; safe to re-run.

CREATE TABLE IF NOT EXISTS developers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL UNIQUE REFERENCES users(id),
  name            TEXT NOT NULL,
  mobile          TEXT NOT NULL,
  facebook_url    TEXT NOT NULL,
  other_links     TEXT,
  purpose         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  reject_reason   TEXT,
  max_keys        INTEGER,
  limit_month     INTEGER,
  limit_total     INTEGER,
  endpoint_limits TEXT,
  created_at      TEXT NOT NULL,
  approved_at     TEXT,
  updated_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_developers_status ON developers(status);

CREATE TABLE IF NOT EXISTS api_keys (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  developer_id INTEGER NOT NULL REFERENCES developers(id),
  name         TEXT NOT NULL,
  key_hash     TEXT UNIQUE,
  key_enc      TEXT,
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  ended_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_keys_dev ON api_keys(developer_id);

CREATE TABLE IF NOT EXISTS api_usage_day (
  day          TEXT NOT NULL,
  key_id       INTEGER NOT NULL,
  developer_id INTEGER NOT NULL,
  endpoint     TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key_id, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_api_usage_day_dev ON api_usage_day(developer_id);

CREATE TABLE IF NOT EXISTS api_usage_month (
  month        TEXT NOT NULL,
  developer_id INTEGER NOT NULL,
  endpoint     TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, developer_id, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_api_usage_month_dev ON api_usage_month(developer_id);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('dev_enabled', '1'),
  ('dev_auto_approve', '1'),
  ('dev_default_max_keys', '10'),
  ('dev_default_limit_month', '10000'),
  ('dev_default_limit_total', '0'),
  ('dev_default_endpoint_month', '0'),
  ('dev_default_endpoint_total', '0');
