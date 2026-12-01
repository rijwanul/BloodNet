-- Migration: footer, primary site and About page data on multisite_brands.
-- Run ONCE (the ALTER TABLE lines fail if run twice).

ALTER TABLE multisite_brands ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
ALTER TABLE multisite_brands ADD COLUMN email1 TEXT;
ALTER TABLE multisite_brands ADD COLUMN email2 TEXT;
ALTER TABLE multisite_brands ADD COLUMN social_json TEXT;
ALTER TABLE multisite_brands ADD COLUMN description TEXT;
ALTER TABLE multisite_brands ADD COLUMN show_in_about INTEGER NOT NULL DEFAULT 1;
