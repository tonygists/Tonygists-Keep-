-- Tonygists Keep Companion Auxiliary Schema (Compatible with SQLite & Cloudflare D1)
-- Primary notes, checklists, reminders, and labels live in shared Cloud Firestore (/users/{uid}/notes/{noteId}).

CREATE TABLE IF NOT EXISTS user_preferences (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'system',
  default_view TEXT NOT NULL DEFAULT 'grid',
  notifications_enabled INTEGER NOT NULL DEFAULT 1,
  trash_retention_period TEXT NOT NULL DEFAULT 'Keep for 30 Days',
  custom_labels_json TEXT NOT NULL DEFAULT '["Personal","Work","Ideas","Shopping"]',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_objects (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  note_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_uid ON media_objects(uid, note_id);

CREATE TABLE IF NOT EXISTS shared_notes (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  owner_uid TEXT NOT NULL,
  owner_name TEXT NOT NULL DEFAULT '',
  owner_email TEXT NOT NULL DEFAULT '',
  share_token TEXT NOT NULL UNIQUE,
  access_mode TEXT NOT NULL DEFAULT 'restricted',
  allowed_emails_json TEXT NOT NULL DEFAULT '[]',
  note_snapshot_json TEXT NOT NULL,
  is_revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner_uid, note_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_notes_token ON shared_notes(share_token);

CREATE TABLE IF NOT EXISTS apk_releases (
  id TEXT PRIMARY KEY,
  app_name TEXT NOT NULL DEFAULT 'Tonygists Keep',
  version TEXT NOT NULL DEFAULT '1.0.0',
  version_code INTEGER NOT NULL DEFAULT 1,
  file_size INTEGER NOT NULL DEFAULT 0,
  release_date TEXT NOT NULL,
  release_notes TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'url', -- 'url' or 'upload'
  download_url TEXT NOT NULL DEFAULT '',
  button_text TEXT NOT NULL DEFAULT 'Download Tonygists Keep for Android',
  is_active INTEGER NOT NULL DEFAULT 1,
  storage_key TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL DEFAULT '',
  downloads_count INTEGER NOT NULL DEFAULT 0,
  downloads_today INTEGER NOT NULL DEFAULT 0,
  downloads_week INTEGER NOT NULL DEFAULT 0,
  downloads_month INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
