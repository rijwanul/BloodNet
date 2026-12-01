-- Migration: resources (রিসোর্সেস)
-- Run ONCE against the D1 database (the ALTER TABLE lines fail if run twice).

CREATE TABLE IF NOT EXISTS resource_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE external_sources ADD COLUMN description TEXT;
ALTER TABLE external_sources ADD COLUMN logo_url TEXT;
ALTER TABLE external_sources ADD COLUMN category_id INTEGER;
ALTER TABLE external_sources ADD COLUMN division TEXT NOT NULL DEFAULT 'সমগ্র বাংলাদেশ';
ALTER TABLE external_sources ADD COLUMN area TEXT;
ALTER TABLE external_sources ADD COLUMN show_in_seek INTEGER NOT NULL DEFAULT 0;
ALTER TABLE external_sources ADD COLUMN status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE external_sources ADD COLUMN submitted_by INTEGER;
ALTER TABLE external_sources ADD COLUMN approved_at TEXT;
ALTER TABLE external_sources ADD COLUMN ever_approved INTEGER NOT NULL DEFAULT 1;
ALTER TABLE external_sources ADD COLUMN pending_edit TEXT;
ALTER TABLE external_sources ADD COLUMN reject_reason TEXT;
ALTER TABLE external_sources ADD COLUMN created_at TEXT;
ALTER TABLE external_sources ADD COLUMN updated_at TEXT;

INSERT INTO resource_categories (name, sort_order) VALUES
  ('Android App', 1), ('iOS App', 2), ('App', 3), ('Website', 4),
  ('Initiative', 5), ('Club', 6), ('Organization', 7), ('অন্যান্য', 8);

UPDATE external_sources SET show_in_seek = 1, created_at = datetime('now'), updated_at = datetime('now'),
  category_id = (SELECT id FROM resource_categories WHERE name = 'অন্যান্য');

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('resources_default_sort', 'latest_bottom'),
  ('resources_new_days', '15'),
  ('resources_default_image', '');

CREATE INDEX IF NOT EXISTS idx_external_sources_status ON external_sources(status);
CREATE INDEX IF NOT EXISTS idx_external_sources_owner ON external_sources(submitted_by);
