ALTER TABLE users ADD COLUMN on_since TEXT DEFAULT NULL;
CREATE INDEX IF NOT EXISTS idx_users_on_since ON users(eligibility_status, on_since);
