-- Tonygists Keep Two-Way Note/Attachment Sync & Durable R2 Cleanup Schema
-- Compatible with SQLite (local/dev) & Cloudflare D1 (production)

CREATE TABLE IF NOT EXISTS cloud_notes (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#FFFFFF',
  is_pinned INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  is_in_trash INTEGER NOT NULL DEFAULT 0,
  trash_deleted_at INTEGER,
  labels_json TEXT NOT NULL DEFAULT '[]',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  image_uris_json TEXT NOT NULL DEFAULT '[]',
  drawing_uris_json TEXT NOT NULL DEFAULT '[]',
  audio_uris_json TEXT NOT NULL DEFAULT '[]',
  reminder_time INTEGER,
  source_platform TEXT NOT NULL DEFAULT 'web',
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_notes_user_updated ON cloud_notes(user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_cloud_notes_user_trash ON cloud_notes(user_id, is_in_trash);

CREATE TABLE IF NOT EXISTS note_attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image', -- 'image' | 'drawing' | 'audio'
  original_filename TEXT NOT NULL,
  r2_object_key TEXT NOT NULL,
  thumbnail_r2_key TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  sync_status TEXT NOT NULL DEFAULT 'synced',
  source_platform TEXT NOT NULL DEFAULT 'web',
  is_in_trash INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_note_attachments_user_note ON note_attachments(user_id, note_id);
CREATE INDEX IF NOT EXISTS idx_note_attachments_r2_key ON note_attachments(r2_object_key);

CREATE TABLE IF NOT EXISTS r2_cleanup_queue (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL DEFAULT '',
  r2_object_key TEXT NOT NULL,
  thumbnail_r2_key TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT 'note_deleted', -- 'note_deleted' | 'attachment_deleted' | 'trash_emptied' | 'trash_expired'
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'retrying' | 'verified_deleted' | 'failed'
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  next_retry_at INTEGER NOT NULL,
  verified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_r2_cleanup_status_retry ON r2_cleanup_queue(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_r2_cleanup_user_note ON r2_cleanup_queue(user_id, note_id);

CREATE TABLE IF NOT EXISTS r2_cleanup_audit (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  trigger_action TEXT NOT NULL,
  expected_count INTEGER NOT NULL DEFAULT 0,
  deleted_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  verified_clean INTEGER NOT NULL DEFAULT 0,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_r2_cleanup_audit_user ON r2_cleanup_audit(user_id, created_at);
