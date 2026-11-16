import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  ChecklistItemRecord,
  ConflictRecord,
  GoogleConnectionRecord,
  ImportHistoryRecord,
  KeepMappingRecord,
  MediaSaveInput,
  StorageAdapter,
  StoredNoteRecord,
  SyncLogRecord,
  SyncQueueRecord,
} from '../core/types';
import { signMediaKey } from '../crypto';
import { db, UPLOADS_DIR } from '../db';

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapConnectionRow(row: any): GoogleConnectionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    googleEmail: row.google_email || '',
    accountDomain: row.account_domain || '',
    eligibilityStatus: (row.eligibility_status || 'disconnected') as any,
    eligibilityReason: row.eligibility_reason || '',
    scopes: parseJson<string[]>(row.scopes_json, []),
    autoSyncEnabled: Boolean(row.auto_sync_enabled),
    syncFrequencyMinutes: Number(row.sync_frequency_minutes || 15),
    syncDirection: (row.sync_direction || 'both') as any,
    lastSyncAt: row.last_sync_at ? Number(row.last_sync_at) : null,
    lastError: row.last_error || '',
    pendingChangesCount: Number(row.pending_changes_count || 0),
    connectedAt: Number(row.connected_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

function mapMappingRow(row: any): KeepMappingRecord {
  return {
    id: row.id,
    userId: row.user_id,
    localNoteId: row.local_note_id,
    externalKeepName: row.external_keep_name,
    sourceType: (row.source_type || 'keep_api') as any,
    lastLocalHash: row.last_local_hash || '',
    lastRemoteHash: row.last_remote_hash || '',
    lastLocalUpdatedAt: Number(row.last_local_updated_at || 0),
    lastRemoteUpdatedAt: Number(row.last_remote_updated_at || 0),
    lastSyncedAt: Number(row.last_synced_at || 0),
    syncState: row.sync_state || 'synced',
  };
}

function hydrateNote(row: any): StoredNoteRecord {
  const checklistRows = db
    .prepare(
      'SELECT id, text, is_checked FROM checklist_items WHERE user_id = ? AND note_id = ? ORDER BY position ASC'
    )
    .all(row.user_id, row.id) as any[];
  const attachmentRows = db
    .prepare(
      'SELECT kind, url FROM note_attachments WHERE user_id = ? AND note_id = ? ORDER BY created_at ASC'
    )
    .all(row.user_id, row.id) as any[];
  const labelRows = db
    .prepare(
      `SELECT l.name FROM labels l
       INNER JOIN note_labels nl ON nl.label_id = l.id
       WHERE nl.note_id = ?`
    )
    .all(row.id) as any[];

  const checklist: ChecklistItemRecord[] = checklistRows.map((c) => ({
    id: c.id,
    text: c.text,
    isChecked: Boolean(c.is_checked),
  }));

  const imageUris: string[] = [];
  const drawingUris: string[] = [];
  const audioUris: string[] = [];
  for (const att of attachmentRows) {
    if (!att.url) continue;
    if (att.kind === 'audio') audioUris.push(att.url);
    else if (att.kind === 'drawing') drawingUris.push(att.url);
    else imageUris.push(att.url);
  }

  return {
    id: row.id,
    userId: row.user_id,
    title: row.title || '',
    content: row.content || '',
    color: row.color || '#FFFFFF',
    isPinned: Boolean(row.is_pinned),
    isArchived: Boolean(row.is_archived),
    isInTrash: Boolean(row.is_in_trash),
    trashDeletedAt: row.trash_deleted_at ? Number(row.trash_deleted_at) : null,
    labels: labelRows.map((l) => String(l.name)),
    checklist,
    imageUris,
    drawingUris,
    audioUris,
    reminderTime: row.reminder_time ? Number(row.reminder_time) : null,
    contentHash: row.content_hash || '',
    source: (row.source || 'app') as any,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class SqliteStorageAdapter implements StorageAdapter {
  private baseOrigin: string;

  constructor(baseOrigin = '') {
    this.baseOrigin = baseOrigin;
  }

  async upsertUser(identity: {
    uid: string;
    email: string;
    name: string;
    avatarUrl: string;
    authProvider?: string;
  }): Promise<void> {
    const now = Date.now();
    db.prepare(
      `INSERT INTO users (uid, email, name, avatar_url, auth_provider, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uid) DO UPDATE SET
         email = COALESCE(NULLIF(excluded.email, ''), users.email),
         name = COALESCE(NULLIF(excluded.name, ''), users.name),
         avatar_url = COALESCE(NULLIF(excluded.avatar_url, ''), users.avatar_url),
         updated_at = excluded.updated_at`
    ).run(
      identity.uid,
      identity.email,
      identity.name,
      identity.avatarUrl,
      identity.authProvider || 'google',
      now,
      now
    );
  }

  async getConnection(userId: string): Promise<GoogleConnectionRecord | null> {
    const row = db
      .prepare('SELECT * FROM google_connections WHERE user_id = ?')
      .get(userId) as any;
    return row ? mapConnectionRow(row) : null;
  }

  async saveConnection(conn: GoogleConnectionRecord): Promise<void> {
    db.prepare(
      `INSERT INTO google_connections (
         id, user_id, google_email, account_domain, eligibility_status, eligibility_reason,
         scopes_json, auto_sync_enabled, sync_frequency_minutes, sync_direction,
         last_sync_at, last_error, pending_changes_count, connected_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         google_email = excluded.google_email,
         account_domain = excluded.account_domain,
         eligibility_status = excluded.eligibility_status,
         eligibility_reason = excluded.eligibility_reason,
         scopes_json = excluded.scopes_json,
         auto_sync_enabled = excluded.auto_sync_enabled,
         sync_frequency_minutes = excluded.sync_frequency_minutes,
         sync_direction = excluded.sync_direction,
         last_sync_at = excluded.last_sync_at,
         last_error = excluded.last_error,
         pending_changes_count = excluded.pending_changes_count,
         updated_at = excluded.updated_at`
    ).run(
      conn.id,
      conn.userId,
      conn.googleEmail,
      conn.accountDomain,
      conn.eligibilityStatus,
      conn.eligibilityReason,
      JSON.stringify(conn.scopes || []),
      conn.autoSyncEnabled ? 1 : 0,
      conn.syncFrequencyMinutes,
      conn.syncDirection,
      conn.lastSyncAt,
      conn.lastError,
      conn.pendingChangesCount,
      conn.connectedAt,
      conn.updatedAt
    );
  }

  async deleteConnection(userId: string): Promise<void> {
    db.prepare('DELETE FROM google_connections WHERE user_id = ?').run(userId);
  }

  async listNotes(userId: string): Promise<StoredNoteRecord[]> {
    const rows = db
      .prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY is_pinned DESC, updated_at DESC')
      .all(userId) as any[];
    return rows.map(hydrateNote);
  }

  async getNote(userId: string, noteId: string): Promise<StoredNoteRecord | null> {
    const row = db
      .prepare('SELECT * FROM notes WHERE user_id = ? AND id = ?')
      .get(userId, noteId) as any;
    return row ? hydrateNote(row) : null;
  }

  async upsertNote(note: StoredNoteRecord): Promise<void> {
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO notes (
           id, user_id, title, content, color, is_pinned, is_archived, is_in_trash,
           trash_deleted_at, reminder_time, content_hash, source, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           content = excluded.content,
           color = excluded.color,
           is_pinned = excluded.is_pinned,
           is_archived = excluded.is_archived,
           is_in_trash = excluded.is_in_trash,
           trash_deleted_at = excluded.trash_deleted_at,
           reminder_time = excluded.reminder_time,
           content_hash = excluded.content_hash,
           source = excluded.source,
           updated_at = excluded.updated_at`
      ).run(
        note.id,
        note.userId,
        note.title || '',
        note.content || '',
        note.color || '#FFFFFF',
        note.isPinned ? 1 : 0,
        note.isArchived ? 1 : 0,
        note.isInTrash ? 1 : 0,
        note.trashDeletedAt ?? null,
        note.reminderTime ?? null,
        note.contentHash || '',
        note.source || 'app',
        note.createdAt,
        note.updatedAt
      );

      db.prepare('DELETE FROM checklist_items WHERE note_id = ? AND user_id = ?').run(
        note.id,
        note.userId
      );
      const insertChecklist = db.prepare(
        `INSERT INTO checklist_items (id, note_id, user_id, position, text, is_checked, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      note.checklist.forEach((item, idx) => {
        insertChecklist.run(
          item.id || crypto.randomUUID(),
          note.id,
          note.userId,
          idx,
          item.text || '',
          item.isChecked ? 1 : 0,
          note.updatedAt
        );
      });

      db.prepare('DELETE FROM note_labels WHERE note_id = ?').run(note.id);
      for (const lblName of note.labels || []) {
        const clean = String(lblName).trim();
        if (!clean) continue;
        let lblRow = db
          .prepare('SELECT id FROM labels WHERE user_id = ? AND name = ?')
          .get(note.userId, clean) as { id: string } | undefined;
        if (!lblRow) {
          const lblId = crypto.randomUUID();
          db.prepare(
            'INSERT OR IGNORE INTO labels (id, user_id, name, created_at) VALUES (?, ?, ?, ?)'
          ).run(lblId, note.userId, clean, Date.now());
          lblRow = db
            .prepare('SELECT id FROM labels WHERE user_id = ? AND name = ?')
            .get(note.userId, clean) as { id: string } | undefined;
        }
        if (lblRow) {
          db.prepare('INSERT OR IGNORE INTO note_labels (note_id, label_id) VALUES (?, ?)').run(
            note.id,
            lblRow.id
          );
        }
      }

      // Sync attachment URL references if not already tracked via saveMedia
      const existingAtts = db
        .prepare('SELECT url FROM note_attachments WHERE note_id = ? AND user_id = ?')
        .all(note.id, note.userId) as Array<{ url: string }>;
      const existingUrls = new Set(existingAtts.map((a) => a.url));
      const allMedia: Array<{ kind: 'image' | 'drawing' | 'audio'; url: string }> = [
        ...note.imageUris.map((url) => ({ kind: 'image' as const, url })),
        ...note.drawingUris.map((url) => ({ kind: 'drawing' as const, url })),
        ...note.audioUris.map((url) => ({ kind: 'audio' as const, url })),
      ];
      const insertAtt = db.prepare(
        `INSERT INTO note_attachments (id, note_id, user_id, kind, filename, mime_type, size_bytes, storage_key, url, external_attachment_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const m of allMedia) {
        if (!m.url || existingUrls.has(m.url)) continue;
        insertAtt.run(
          crypto.randomUUID(),
          note.id,
          note.userId,
          m.kind,
          m.url.split('/').pop()?.split('?')[0] || 'attachment',
          m.kind === 'audio' ? 'audio/webm' : 'image/jpeg',
          0,
          '',
          m.url,
          '',
          note.updatedAt
        );
      }
    });
    tx();
  }

  async deleteNote(userId: string, noteId: string): Promise<void> {
    db.prepare('DELETE FROM checklist_items WHERE note_id = ? AND user_id = ?').run(noteId, userId);
    db.prepare('DELETE FROM note_labels WHERE note_id = ?').run(noteId);
    db.prepare('DELETE FROM note_attachments WHERE note_id = ? AND user_id = ?').run(noteId, userId);
    db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(noteId, userId);
  }

  async listMappings(userId: string): Promise<KeepMappingRecord[]> {
    const rows = db
      .prepare('SELECT * FROM google_keep_mappings WHERE user_id = ?')
      .all(userId) as any[];
    return rows.map(mapMappingRow);
  }

  async getMappingByExternal(
    userId: string,
    externalKeepName: string
  ): Promise<KeepMappingRecord | null> {
    const row = db
      .prepare('SELECT * FROM google_keep_mappings WHERE user_id = ? AND external_keep_name = ?')
      .get(userId, externalKeepName) as any;
    return row ? mapMappingRow(row) : null;
  }

  async getMappingByLocal(userId: string, localNoteId: string): Promise<KeepMappingRecord | null> {
    const row = db
      .prepare('SELECT * FROM google_keep_mappings WHERE user_id = ? AND local_note_id = ?')
      .get(userId, localNoteId) as any;
    return row ? mapMappingRow(row) : null;
  }

  async upsertMapping(m: KeepMappingRecord): Promise<void> {
    db.prepare(
      `INSERT INTO google_keep_mappings (
         id, user_id, local_note_id, external_keep_name, source_type,
         last_local_hash, last_remote_hash, last_local_updated_at,
         last_remote_updated_at, last_synced_at, sync_state
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, external_keep_name) DO UPDATE SET
         local_note_id = excluded.local_note_id,
         last_local_hash = excluded.last_local_hash,
         last_remote_hash = excluded.last_remote_hash,
         last_local_updated_at = excluded.last_local_updated_at,
         last_remote_updated_at = excluded.last_remote_updated_at,
         last_synced_at = excluded.last_synced_at,
         sync_state = excluded.sync_state`
    ).run(
      m.id,
      m.userId,
      m.localNoteId,
      m.externalKeepName,
      m.sourceType,
      m.lastLocalHash,
      m.lastRemoteHash,
      m.lastLocalUpdatedAt,
      m.lastRemoteUpdatedAt,
      m.lastSyncedAt,
      m.syncState
    );
  }

  async enqueueSync(item: SyncQueueRecord): Promise<void> {
    db.prepare(
      `INSERT INTO sync_queue (
         id, user_id, local_note_id, external_keep_name, direction, operation,
         payload_json, attempts, max_attempts, next_retry_at, status, last_error, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      item.id,
      item.userId,
      item.localNoteId,
      item.externalKeepName,
      item.direction,
      item.operation,
      item.payloadJson,
      item.attempts,
      item.maxAttempts,
      item.nextRetryAt,
      item.status,
      item.lastError,
      item.createdAt,
      item.updatedAt
    );
  }

  async listPendingQueue(userId: string, now = Date.now()): Promise<SyncQueueRecord[]> {
    const rows = db
      .prepare(
        `SELECT * FROM sync_queue
         WHERE user_id = ? AND status = 'pending' AND next_retry_at <= ?
         ORDER BY created_at ASC`
      )
      .all(userId, now) as any[];
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      localNoteId: r.local_note_id,
      externalKeepName: r.external_keep_name || '',
      direction: r.direction as any,
      operation: r.operation as any,
      payloadJson: r.payload_json || '{}',
      attempts: Number(r.attempts || 0),
      maxAttempts: Number(r.max_attempts || 5),
      nextRetryAt: Number(r.next_retry_at || 0),
      status: r.status as any,
      lastError: r.last_error || '',
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  async listAllPendingUsers(): Promise<string[]> {
    const rows = db
      .prepare("SELECT DISTINCT user_id FROM sync_queue WHERE status = 'pending'")
      .all() as Array<{ user_id: string }>;
    return rows.map((r) => r.user_id);
  }

  async updateQueueItem(item: SyncQueueRecord): Promise<void> {
    db.prepare(
      `UPDATE sync_queue
       SET external_keep_name = ?, attempts = ?, next_retry_at = ?, status = ?, last_error = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      item.externalKeepName,
      item.attempts,
      item.nextRetryAt,
      item.status,
      item.lastError,
      item.updatedAt,
      item.id
    );
  }

  async countPendingQueue(userId: string): Promise<number> {
    const row = db
      .prepare("SELECT COUNT(*) AS cnt FROM sync_queue WHERE user_id = ? AND status = 'pending'")
      .get(userId) as { cnt: number };
    return Number(row?.cnt || 0);
  }

  async addSyncLog(log: SyncLogRecord): Promise<void> {
    db.prepare(
      `INSERT INTO sync_logs (
         id, user_id, direction, action, status, notes_processed, notes_imported,
         notes_pushed, conflicts_detected, failures_count, details_json, started_at, finished_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      log.id,
      log.userId,
      log.direction,
      log.action,
      log.status,
      log.notesProcessed,
      log.notesImported,
      log.notesPushed,
      log.conflictsDetected,
      log.failuresCount,
      JSON.stringify(log.details || {}),
      log.startedAt,
      log.finishedAt
    );
  }

  async listSyncLogs(userId: string, limit = 50): Promise<SyncLogRecord[]> {
    const rows = db
      .prepare('SELECT * FROM sync_logs WHERE user_id = ? ORDER BY started_at DESC LIMIT ?')
      .all(userId, limit) as any[];
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      direction: r.direction,
      action: r.action,
      status: r.status,
      notesProcessed: Number(r.notes_processed || 0),
      notesImported: Number(r.notes_imported || 0),
      notesPushed: Number(r.notes_pushed || 0),
      conflictsDetected: Number(r.conflicts_detected || 0),
      failuresCount: Number(r.failures_count || 0),
      details: parseJson<Record<string, any>>(r.details_json, {}),
      startedAt: Number(r.started_at),
      finishedAt: Number(r.finished_at),
    }));
  }

  async addConflict(c: ConflictRecord): Promise<void> {
    db.prepare(
      `INSERT INTO conflict_records (
         id, user_id, local_note_id, external_keep_name, title,
         local_snapshot_json, remote_snapshot_json, local_updated_at,
         remote_updated_at, status, resolution_note, resolved_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      c.id,
      c.userId,
      c.localNoteId,
      c.externalKeepName,
      c.title,
      JSON.stringify(c.localSnapshot),
      JSON.stringify(c.remoteSnapshot),
      c.localUpdatedAt,
      c.remoteUpdatedAt,
      c.status,
      c.resolutionNote,
      c.resolvedAt,
      c.createdAt
    );
  }

  async listConflicts(userId: string, includeResolved = true): Promise<ConflictRecord[]> {
    const sql = includeResolved
      ? 'SELECT * FROM conflict_records WHERE user_id = ? ORDER BY created_at DESC LIMIT 100'
      : "SELECT * FROM conflict_records WHERE user_id = ? AND status = 'unresolved' ORDER BY created_at DESC LIMIT 100";
    const rows = db.prepare(sql).all(userId) as any[];
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      localNoteId: r.local_note_id,
      externalKeepName: r.external_keep_name,
      title: r.title,
      localSnapshot: parseJson<any>(r.local_snapshot_json, {}),
      remoteSnapshot: parseJson<any>(r.remote_snapshot_json, {}),
      localUpdatedAt: Number(r.local_updated_at),
      remoteUpdatedAt: Number(r.remote_updated_at),
      status: r.status,
      resolutionNote: r.resolution_note || '',
      resolvedAt: r.resolved_at ? Number(r.resolved_at) : null,
      createdAt: Number(r.created_at),
    }));
  }

  async getConflict(userId: string, conflictId: string): Promise<ConflictRecord | null> {
    const r = db
      .prepare('SELECT * FROM conflict_records WHERE user_id = ? AND id = ?')
      .get(userId, conflictId) as any;
    if (!r) return null;
    return {
      id: r.id,
      userId: r.user_id,
      localNoteId: r.local_note_id,
      externalKeepName: r.external_keep_name,
      title: r.title,
      localSnapshot: parseJson<any>(r.local_snapshot_json, {}),
      remoteSnapshot: parseJson<any>(r.remote_snapshot_json, {}),
      localUpdatedAt: Number(r.local_updated_at),
      remoteUpdatedAt: Number(r.remote_updated_at),
      status: r.status,
      resolutionNote: r.resolution_note || '',
      resolvedAt: r.resolved_at ? Number(r.resolved_at) : null,
      createdAt: Number(r.created_at),
    };
  }

  async updateConflict(c: ConflictRecord): Promise<void> {
    db.prepare(
      `UPDATE conflict_records
       SET status = ?, resolution_note = ?, resolved_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(c.status, c.resolutionNote, c.resolvedAt, c.id, c.userId);
  }

  async addImportHistory(record: ImportHistoryRecord): Promise<void> {
    db.prepare(
      `INSERT INTO import_history (
         id, user_id, source, filename, total_found, imported_count,
         skipped_duplicates, failed_count, failures_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id,
      record.userId,
      record.source,
      record.filename,
      record.totalFound,
      record.importedCount,
      record.skippedDuplicates,
      record.failedCount,
      JSON.stringify(record.failures || []),
      record.createdAt
    );
  }

  async listImportHistory(userId: string, limit = 30): Promise<ImportHistoryRecord[]> {
    const rows = db
      .prepare('SELECT * FROM import_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(userId, limit) as any[];
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      source: r.source,
      filename: r.filename,
      totalFound: Number(r.total_found || 0),
      importedCount: Number(r.imported_count || 0),
      skippedDuplicates: Number(r.skipped_duplicates || 0),
      failedCount: Number(r.failed_count || 0),
      failures: parseJson<any[]>(r.failures_json, []),
      createdAt: Number(r.created_at),
    }));
  }

  async saveMedia(input: MediaSaveInput): Promise<{ id: string; url: string; sizeBytes: number }> {
    const mediaId = crypto.randomUUID();
    const ext =
      input.mimeType === 'image/png'
        ? 'png'
        : input.mimeType === 'image/jpeg'
          ? 'jpg'
          : input.mimeType === 'image/webp'
            ? 'webp'
            : input.mimeType.includes('audio/mp4') || input.mimeType.includes('m4a')
              ? 'm4a'
              : input.mimeType.includes('ogg')
                ? 'ogg'
                : input.mimeType.includes('wav')
                  ? 'wav'
                  : input.mimeType.includes('mpeg')
                    ? 'mp3'
                    : input.mimeType.includes('3gp')
                      ? '3gp'
                      : 'bin';
    const storedFilename = `${mediaId}.${ext}`;
    const userDir = path.join(UPLOADS_DIR, input.userId);
    if (!fs.existsSync(userDir)) fs.mkdirSync(userDir, { recursive: true });
    const storageKey = `${input.userId}/${storedFilename}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, storageKey), Buffer.from(input.data));

    const now = Date.now();
    db.prepare(
      `INSERT INTO media_objects (id, uid, note_id, kind, filename, mime_type, size_bytes, storage_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      mediaId,
      input.userId,
      input.noteId,
      input.kind,
      path.basename(input.filename || storedFilename).slice(0, 140),
      input.mimeType,
      input.data.byteLength,
      storageKey,
      now
    );

    const sig = signMediaKey(input.userId, storedFilename);
    const configuredAppUrl = process.env.APP_URL?.replace(/\/$/, '');
    const base =
      this.baseOrigin ||
      (configuredAppUrl && !configuredAppUrl.includes('MY_APP_URL') ? configuredAppUrl : '');
    const url = `${base}/api/media/${encodeURIComponent(input.userId)}/${encodeURIComponent(storedFilename)}?sig=${encodeURIComponent(sig)}`;

    db.prepare(
      `INSERT INTO note_attachments (id, note_id, user_id, kind, filename, mime_type, size_bytes, storage_key, url, external_attachment_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
    ).run(
      mediaId,
      input.noteId,
      input.userId,
      input.kind,
      path.basename(input.filename || storedFilename).slice(0, 140),
      input.mimeType,
      input.data.byteLength,
      storageKey,
      url,
      now
    );

    return { id: mediaId, url, sizeBytes: input.data.byteLength };
  }
}
