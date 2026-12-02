import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const APKS_DIR = path.join(DATA_DIR, 'apks');
export const PROMOS_DIR = path.join(DATA_DIR, 'promos');
const DB_PATH = path.join(DATA_DIR, 'tonygists-keep.db');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(APKS_DIR)) fs.mkdirSync(APKS_DIR, { recursive: true });
if (!fs.existsSync(PROMOS_DIR)) fs.mkdirSync(PROMOS_DIR, { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export const DEFAULT_LABELS = ['Personal', 'Work', 'Ideas', 'Shopping'];

export function runMigrations() {
  // Drop legacy Turn-1 shared_notes if it used old schema without owner_uid
  try {
    const cols = db.prepare("PRAGMA table_info('shared_notes')").all() as Array<{ name: string }>;
    if (cols.length > 0 && !cols.some((c) => c.name === 'owner_uid')) {
      db.exec('DROP TABLE IF EXISTS shared_notes;');
    }
  } catch {
    // Ignore inspection error
  }

  // Upgrade legacy note_attachments schema (which had storage_key/filename/size_bytes instead of r2_object_key/original_filename/file_size)
  try {
    const attCols = db.prepare("PRAGMA table_info('note_attachments')").all() as Array<{ name: string }>;
    if (attCols.length > 0 && !attCols.some((c) => c.name === 'r2_object_key')) {
      db.exec(`
        ALTER TABLE note_attachments RENAME TO _legacy_note_attachments;
        CREATE TABLE note_attachments (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          note_id TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'image',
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
        INSERT INTO note_attachments (id, user_id, note_id, kind, original_filename, r2_object_key, thumbnail_r2_key, mime_type, file_size, sync_status, source_platform, is_in_trash, created_at, updated_at)
        SELECT id, user_id, note_id, kind, filename, storage_key, '', mime_type, size_bytes, 'synced', 'web', 0, created_at, created_at
        FROM _legacy_note_attachments;
        DROP TABLE _legacy_note_attachments;
      `);
    }
  } catch {
    // Ignore inspection error
  }

  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    db.exec(sql);
  }

  try {
    const attCols = db.prepare("PRAGMA table_info('note_attachments')").all() as Array<{ name: string }>;
    if (attCols.length > 0 && !attCols.some((c) => c.name === 'public_url')) {
      db.exec("ALTER TABLE note_attachments ADD COLUMN public_url TEXT NOT NULL DEFAULT '';");
    }
  } catch {
    // Ignore if already exists
  }

  try {
    const histCols = db
      .prepare("PRAGMA table_info('google_keep_import_history')")
      .all() as Array<{ name: string }>;
    if (histCols.length > 0) {
      if (!histCols.some((c) => c.name === 'attachments_total')) {
        db.exec('ALTER TABLE google_keep_import_history ADD COLUMN attachments_total INTEGER NOT NULL DEFAULT 0;');
      }
      if (!histCols.some((c) => c.name === 'attachments_completed')) {
        db.exec('ALTER TABLE google_keep_import_history ADD COLUMN attachments_completed INTEGER NOT NULL DEFAULT 0;');
      }
      if (!histCols.some((c) => c.name === 'attachments_failed')) {
        db.exec('ALTER TABLE google_keep_import_history ADD COLUMN attachments_failed INTEGER NOT NULL DEFAULT 0;');
      }
    }
  } catch {
    // Ignore if already exists
  }
}

runMigrations();

export interface StoredUserPreferences {
  uid: string;
  email: string;
  name: string;
  avatarUrl: string;
  theme: 'light' | 'dark' | 'system';
  defaultView: 'grid' | 'list';
  notificationsEnabled: boolean;
  trashRetentionPeriod: string;
  customLabels: string[];
  updatedAt: number;
}

export function getOrCreateUserPreferences(
  uid: string,
  identity?: { email?: string; name?: string; avatarUrl?: string }
): StoredUserPreferences {
  const row = db
    .prepare('SELECT * FROM user_preferences WHERE uid = ?')
    .get(uid) as any;

  const now = Date.now();
  if (!row) {
    db.prepare(
      `INSERT INTO user_preferences (uid, email, name, avatar_url, theme, default_view, notifications_enabled, trash_retention_period, custom_labels_json, updated_at)
       VALUES (?, ?, ?, ?, 'system', 'grid', 1, 'Keep for 30 Days', ?, ?)`
    ).run(
      uid,
      identity?.email || '',
      identity?.name || '',
      identity?.avatarUrl || '',
      JSON.stringify(DEFAULT_LABELS),
      now
    );

    return {
      uid,
      email: identity?.email || '',
      name: identity?.name || '',
      avatarUrl: identity?.avatarUrl || '',
      theme: 'system',
      defaultView: 'grid',
      notificationsEnabled: true,
      trashRetentionPeriod: 'Keep for 30 Days',
      customLabels: [...DEFAULT_LABELS],
      updatedAt: now,
    };
  }

  if (identity && (identity.email || identity.name || identity.avatarUrl)) {
    db.prepare(
      `UPDATE user_preferences SET email = COALESCE(NULLIF(?, ''), email), name = COALESCE(NULLIF(?, ''), name), avatar_url = COALESCE(NULLIF(?, ''), avatar_url) WHERE uid = ?`
    ).run(identity.email || '', identity.name || '', identity.avatarUrl || '', uid);
  }

  let customLabels: string[] = [...DEFAULT_LABELS];
  try {
    const parsed = JSON.parse(row.custom_labels_json || '[]');
    if (Array.isArray(parsed)) customLabels = parsed.map(String);
  } catch {
    customLabels = [...DEFAULT_LABELS];
  }

  return {
    uid: row.uid,
    email: identity?.email || row.email || '',
    name: identity?.name || row.name || '',
    avatarUrl: identity?.avatarUrl || row.avatar_url || '',
    theme: (row.theme || 'system') as 'light' | 'dark' | 'system',
    defaultView: (row.default_view || 'grid') as 'grid' | 'list',
    notificationsEnabled: Boolean(row.notifications_enabled),
    trashRetentionPeriod: row.trash_retention_period || 'Keep for 30 Days',
    customLabels,
    updatedAt: row.updated_at,
  };
}
