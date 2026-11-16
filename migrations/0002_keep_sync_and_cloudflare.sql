-- Tonygists Keep Migration 0002: Google Keep Sync, Takeout Deduplication & Cloudflare D1 Full Schema
-- Compatible with both better-sqlite3 (Node.js) and Cloudflare D1 (SQLite).

CREATE TABLE IF NOT EXISTS _schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  auth_provider TEXT NOT NULL DEFAULT 'google',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#FFFFFF',
  is_pinned INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  is_in_trash INTEGER NOT NULL DEFAULT 0,
  trash_deleted_at INTEGER,
  reminder_time INTEGER,
  content_hash TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'app',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_user_hash ON notes(user_id, content_hash);

CREATE TABLE IF NOT EXISTS note_attachments (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_key TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  external_attachment_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_note_attachments_note ON note_attachments(user_id, note_id);

CREATE TABLE IF NOT EXISTS checklist_items (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL DEFAULT '',
  is_checked INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_checklist_note ON checklist_items(user_id, note_id, position);

CREATE TABLE IF NOT EXISTS labels (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS note_labels (
  note_id TEXT NOT NULL,
  label_id TEXT NOT NULL,
  PRIMARY KEY (note_id, label_id)
);

CREATE TABLE IF NOT EXISTS google_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  google_email TEXT NOT NULL DEFAULT '',
  account_domain TEXT NOT NULL DEFAULT '',
  eligibility_status TEXT NOT NULL DEFAULT 'disconnected',
  eligibility_reason TEXT NOT NULL DEFAULT '',
  scopes_json TEXT NOT NULL DEFAULT '[]',
  auto_sync_enabled INTEGER NOT NULL DEFAULT 0,
  sync_frequency_minutes INTEGER NOT NULL DEFAULT 15,
  sync_direction TEXT NOT NULL DEFAULT 'both',
  last_sync_at INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  pending_changes_count INTEGER NOT NULL DEFAULT 0,
  connected_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS google_keep_mappings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  local_note_id TEXT NOT NULL,
  external_keep_name TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'keep_api',
  last_local_hash TEXT NOT NULL DEFAULT '',
  last_remote_hash TEXT NOT NULL DEFAULT '',
  last_local_updated_at INTEGER NOT NULL DEFAULT 0,
  last_remote_updated_at INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER NOT NULL,
  sync_state TEXT NOT NULL DEFAULT 'synced',
  UNIQUE(user_id, external_keep_name),
  UNIQUE(user_id, local_note_id)
);

CREATE INDEX IF NOT EXISTS idx_keep_mappings_user ON google_keep_mappings(user_id, external_keep_name);

CREATE TABLE IF NOT EXISTS sync_queue (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  local_note_id TEXT NOT NULL,
  external_keep_name TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL DEFAULT 'app_to_keep',
  operation TEXT NOT NULL DEFAULT 'upsert',
  payload_json TEXT NOT NULL DEFAULT '{}',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_queue_pending ON sync_queue(user_id, status, next_retry_at);

CREATE TABLE IF NOT EXISTS sync_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  notes_processed INTEGER NOT NULL DEFAULT 0,
  notes_imported INTEGER NOT NULL DEFAULT 0,
  notes_pushed INTEGER NOT NULL DEFAULT 0,
  conflicts_detected INTEGER NOT NULL DEFAULT 0,
  failures_count INTEGER NOT NULL DEFAULT 0,
  details_json TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_logs_user ON sync_logs(user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS conflict_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  local_note_id TEXT NOT NULL,
  external_keep_name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  local_snapshot_json TEXT NOT NULL,
  remote_snapshot_json TEXT NOT NULL,
  local_updated_at INTEGER NOT NULL,
  remote_updated_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'unresolved',
  resolution_note TEXT NOT NULL DEFAULT '',
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conflicts_user_status ON conflict_records(user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS import_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  filename TEXT NOT NULL DEFAULT '',
  total_found INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  failures_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_import_history_user ON import_history(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS device_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'web',
  session_token_hash TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_device_sessions_user ON device_sessions(user_id, expires_at);
