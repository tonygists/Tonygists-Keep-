-- Tonygists Keep v8: Authoritative per-user session versions, active sessions, and global revocation state

CREATE TABLE IF NOT EXISTS app_runtime_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_session_state (
  uid TEXT PRIMARY KEY,
  session_version INTEGER NOT NULL DEFAULT 1,
  revoked_before_ms INTEGER NOT NULL DEFAULT 0,
  min_iat_sec INTEGER NOT NULL DEFAULT 0,
  last_logout_reason TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_auth_sessions (
  session_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  refresh_token_hash TEXT NOT NULL,
  session_version INTEGER NOT NULL DEFAULT 1,
  device_label TEXT NOT NULL DEFAULT 'web',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoke_reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_user_auth_sessions_uid_active
  ON user_auth_sessions(uid, revoked_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_user_auth_sessions_refresh_hash
  ON user_auth_sessions(refresh_token_hash);
