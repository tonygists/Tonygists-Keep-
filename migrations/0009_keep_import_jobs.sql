-- Durable Google Keep Import Jobs & Per-Note Diagnostic Logs
CREATE TABLE IF NOT EXISTS keep_import_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'google_takeout',
  method TEXT NOT NULL DEFAULT 'google_takeout',
  account_email TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL DEFAULT '',
  reimport_mode TEXT NOT NULL DEFAULT 'skip_existing',
  status TEXT NOT NULL DEFAULT 'running',
  total_discovered INTEGER NOT NULL DEFAULT 0,
  total_eligible INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  attachments_total INTEGER NOT NULL DEFAULT 0,
  attachments_completed INTEGER NOT NULL DEFAULT 0,
  attachments_failed INTEGER NOT NULL DEFAULT 0,
  processed_keep_ids_json TEXT NOT NULL DEFAULT '[]',
  failed_records_json TEXT NOT NULL DEFAULT '[]',
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_keep_import_jobs_user_updated
  ON keep_import_jobs(user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_keep_import_jobs_user_status
  ON keep_import_jobs(user_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS keep_import_diagnostics (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  account_email TEXT NOT NULL DEFAULT '',
  note_id TEXT NOT NULL DEFAULT '',
  external_keep_id TEXT NOT NULL DEFAULT '',
  note_title TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  error_response TEXT NOT NULL DEFAULT '',
  attempt_count INTEGER NOT NULL DEFAULT 1,
  can_retry INTEGER NOT NULL DEFAULT 1,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_keep_import_diag_user_created
  ON keep_import_diagnostics(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_keep_import_diag_job
  ON keep_import_diagnostics(job_id, created_at DESC);
