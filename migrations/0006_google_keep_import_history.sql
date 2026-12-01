-- Tonygists Keep v6: Persistent per-user Google Keep import history (no OAuth tokens stored)

CREATE TABLE IF NOT EXISTS google_keep_import_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'google_takeout',
  method TEXT NOT NULL DEFAULT 'google_takeout',
  account_email TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL DEFAULT '',
  reimport_mode TEXT NOT NULL DEFAULT 'skip_existing',
  total_found INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_keep_import_history_user ON google_keep_import_history(user_id, created_at DESC);
