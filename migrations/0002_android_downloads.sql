-- Tonygists Keep Android App Download Management Schema (SQLite & Cloudflare D1)

CREATE TABLE IF NOT EXISTS android_app_config (
  id TEXT PRIMARY KEY,
  app_name TEXT NOT NULL DEFAULT 'Tonygists Keep',
  app_version TEXT NOT NULL DEFAULT '1.0.0',
  version_code INTEGER NOT NULL DEFAULT 1,
  file_size_bytes INTEGER NOT NULL DEFAULT 0,
  release_date TEXT NOT NULL DEFAULT '',
  release_notes TEXT NOT NULL DEFAULT '',
  download_source TEXT NOT NULL DEFAULT 'url', -- 'url' | 'apk'
  download_url TEXT NOT NULL DEFAULT '',
  r2_object_key TEXT NOT NULL DEFAULT '',
  apk_filename TEXT NOT NULL DEFAULT '',
  button_text TEXT NOT NULL DEFAULT 'Download Tonygists Keep for Android',
  is_active INTEGER NOT NULL DEFAULT 0,
  uploaded_at INTEGER,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS android_app_releases (
  id TEXT PRIMARY KEY,
  app_version TEXT NOT NULL,
  version_code INTEGER NOT NULL DEFAULT 1,
  file_size_bytes INTEGER NOT NULL DEFAULT 0,
  download_source TEXT NOT NULL,
  download_url TEXT NOT NULL DEFAULT '',
  r2_object_key TEXT NOT NULL DEFAULT '',
  apk_filename TEXT NOT NULL DEFAULT '',
  release_notes TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS android_download_events (
  id TEXT PRIMARY KEY,
  release_id TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  download_source TEXT NOT NULL DEFAULT '',
  dedup_key TEXT NOT NULL DEFAULT '',
  downloaded_at INTEGER NOT NULL,
  bytes_served INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_android_dl_time ON android_download_events(downloaded_at);
CREATE INDEX IF NOT EXISTS idx_android_dl_dedup ON android_download_events(dedup_key, downloaded_at);
