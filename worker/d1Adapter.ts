import type { D1PreparedStatement } from '@cloudflare/workers-types';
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
} from '../server/core/types';
import { signWorkerMediaKey, type WorkerEnv } from './auth';

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class D1StorageAdapter implements StorageAdapter {
  private env: WorkerEnv;
  private baseOrigin: string;

  constructor(env: WorkerEnv, baseOrigin = '') {
    this.env = env;
    this.baseOrigin = baseOrigin;
  }

  private get db() {
    return this.env.DB;
  }

  async upsertUser(identity: {
    uid: string;
    email: string;
    name: string;
    avatarUrl: string;
    authProvider?: string;
  }): Promise<void> {
    const now = Date.now();
    await this.db
      .prepare(
        `INSERT INTO users (uid, email, name, avatar_url, auth_provider, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(uid) DO UPDATE SET
           email = COALESCE(NULLIF(excluded.email, ''), users.email),
           name = COALESCE(NULLIF(excluded.name, ''), users.name),
           avatar_url = COALESCE(NULLIF(excluded.avatar_url, ''), users.avatar_url),
           updated_at = excluded.updated_at`
      )
      .bind(
        identity.uid,
        identity.email,
        identity.name,
        identity.avatarUrl,
        identity.authProvider || 'google',
        now,
        now
      )
      .run();
  }

  async getConnection(userId: string): Promise<GoogleConnectionRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM google_connections WHERE user_id = ?1')
      .bind(userId)
      .first<any>();
    if (!row) return null;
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

  async saveConnection(conn: GoogleConnectionRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO google_connections (
           id, user_id, google_email, account_domain, eligibility_status, eligibility_reason,
           scopes_json, auto_sync_enabled, sync_frequency_minutes, sync_direction,
           last_sync_at, last_error, pending_changes_count, connected_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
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
      )
      .bind(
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
      )
      .run();
  }

  async deleteConnection(userId: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM google_connections WHERE user_id = ?1')
      .bind(userId)
      .run();
  }

  private async hydrateNote(row: any): Promise<StoredNoteRecord> {
    const checklistRes = await this.db
      .prepare(
        'SELECT id, text, is_checked FROM checklist_items WHERE user_id = ?1 AND note_id = ?2 ORDER BY position ASC'
      )
      .bind(row.user_id, row.id)
      .all<any>();
    const attRes = await this.db
      .prepare(
        'SELECT kind, url FROM note_attachments WHERE user_id = ?1 AND note_id = ?2 ORDER BY created_at ASC'
      )
      .bind(row.user_id, row.id)
      .all<any>();
    const labelRes = await this.db
      .prepare(
        `SELECT l.name FROM labels l
         INNER JOIN note_labels nl ON nl.label_id = l.id
         WHERE nl.note_id = ?1`
      )
      .bind(row.id)
      .all<any>();

    const checklist: ChecklistItemRecord[] = (checklistRes.results || []).map((c) => ({
      id: c.id,
      text: c.text,
      isChecked: Boolean(c.is_checked),
    }));

    const imageUris: string[] = [];
    const drawingUris: string[] = [];
    const audioUris: string[] = [];
    for (const att of attRes.results || []) {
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
      labels: (labelRes.results || []).map((l) => String(l.name)),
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

  async listNotes(userId: string): Promise<StoredNoteRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM notes WHERE user_id = ?1 ORDER BY is_pinned DESC, updated_at DESC')
      .bind(userId)
      .all<any>();
    const out: StoredNoteRecord[] = [];
    for (const r of res.results || []) {
      out.push(await this.hydrateNote(r));
    }
    return out;
  }

  async getNote(userId: string, noteId: string): Promise<StoredNoteRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM notes WHERE user_id = ?1 AND id = ?2')
      .bind(userId, noteId)
      .first<any>();
    return row ? this.hydrateNote(row) : null;
  }

  async upsertNote(note: StoredNoteRecord): Promise<void> {
    const stmts: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO notes (
             id, user_id, title, content, color, is_pinned, is_archived, is_in_trash,
             trash_deleted_at, reminder_time, content_hash, source, created_at, updated_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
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
        )
        .bind(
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
        ),
      this.db
        .prepare('DELETE FROM checklist_items WHERE note_id = ?1 AND user_id = ?2')
        .bind(note.id, note.userId),
      this.db.prepare('DELETE FROM note_labels WHERE note_id = ?1').bind(note.id),
    ];

    note.checklist.forEach((item, idx) => {
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO checklist_items (id, note_id, user_id, position, text, is_checked, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
          )
          .bind(
            item.id || crypto.randomUUID(),
            note.id,
            note.userId,
            idx,
            item.text || '',
            item.isChecked ? 1 : 0,
            note.updatedAt
          )
      );
    });

    await this.db.batch(stmts);

    for (const lblName of note.labels || []) {
      const clean = String(lblName).trim();
      if (!clean) continue;
      let lblRow = await this.db
        .prepare('SELECT id FROM labels WHERE user_id = ?1 AND name = ?2')
        .bind(note.userId, clean)
        .first<{ id: string }>();
      if (!lblRow) {
        const lblId = crypto.randomUUID();
        await this.db
          .prepare('INSERT OR IGNORE INTO labels (id, user_id, name, created_at) VALUES (?1, ?2, ?3, ?4)')
          .bind(lblId, note.userId, clean, Date.now())
          .run();
        lblRow = await this.db
          .prepare('SELECT id FROM labels WHERE user_id = ?1 AND name = ?2')
          .bind(note.userId, clean)
          .first<{ id: string }>();
      }
      if (lblRow) {
        await this.db
          .prepare('INSERT OR IGNORE INTO note_labels (note_id, label_id) VALUES (?1, ?2)')
          .bind(note.id, lblRow.id)
          .run();
      }
    }
  }

  async deleteNote(userId: string, noteId: string): Promise<void> {
    await this.db.batch([
      this.db
        .prepare('DELETE FROM checklist_items WHERE note_id = ?1 AND user_id = ?2')
        .bind(noteId, userId),
      this.db.prepare('DELETE FROM note_labels WHERE note_id = ?1').bind(noteId),
      this.db
        .prepare('DELETE FROM note_attachments WHERE note_id = ?1 AND user_id = ?2')
        .bind(noteId, userId),
      this.db.prepare('DELETE FROM notes WHERE id = ?1 AND user_id = ?2').bind(noteId, userId),
    ]);
  }

  async listMappings(userId: string): Promise<KeepMappingRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM google_keep_mappings WHERE user_id = ?1')
      .bind(userId)
      .all<any>();
    return (res.results || []).map((row) => ({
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
    }));
  }

  async getMappingByExternal(
    userId: string,
    externalKeepName: string
  ): Promise<KeepMappingRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM google_keep_mappings WHERE user_id = ?1 AND external_keep_name = ?2')
      .bind(userId, externalKeepName)
      .first<any>();
    if (!row) return null;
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

  async getMappingByLocal(userId: string, localNoteId: string): Promise<KeepMappingRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM google_keep_mappings WHERE user_id = ?1 AND local_note_id = ?2')
      .bind(userId, localNoteId)
      .first<any>();
    if (!row) return null;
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

  async upsertMapping(m: KeepMappingRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO google_keep_mappings (
           id, user_id, local_note_id, external_keep_name, source_type,
           last_local_hash, last_remote_hash, last_local_updated_at,
           last_remote_updated_at, last_synced_at, sync_state
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(user_id, external_keep_name) DO UPDATE SET
           local_note_id = excluded.local_note_id,
           last_local_hash = excluded.last_local_hash,
           last_remote_hash = excluded.last_remote_hash,
           last_local_updated_at = excluded.last_local_updated_at,
           last_remote_updated_at = excluded.last_remote_updated_at,
           last_synced_at = excluded.last_synced_at,
           sync_state = excluded.sync_state`
      )
      .bind(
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
      )
      .run();
  }

  async enqueueSync(item: SyncQueueRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sync_queue (
           id, user_id, local_note_id, external_keep_name, direction, operation,
           payload_json, attempts, max_attempts, next_retry_at, status, last_error, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`
      )
      .bind(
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
      )
      .run();
  }

  async listPendingQueue(userId: string, now = Date.now()): Promise<SyncQueueRecord[]> {
    const res = await this.db
      .prepare(
        `SELECT * FROM sync_queue
         WHERE user_id = ?1 AND status = 'pending' AND next_retry_at <= ?2
         ORDER BY created_at ASC`
      )
      .bind(userId, now)
      .all<any>();
    return (res.results || []).map((r) => ({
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
    const res = await this.db
      .prepare("SELECT DISTINCT user_id FROM sync_queue WHERE status = 'pending'")
      .all<{ user_id: string }>();
    return (res.results || []).map((r) => r.user_id);
  }

  async updateQueueItem(item: SyncQueueRecord): Promise<void> {
    await this.db
      .prepare(
        `UPDATE sync_queue
         SET external_keep_name = ?1, attempts = ?2, next_retry_at = ?3, status = ?4, last_error = ?5, updated_at = ?6
         WHERE id = ?7`
      )
      .bind(
        item.externalKeepName,
        item.attempts,
        item.nextRetryAt,
        item.status,
        item.lastError,
        item.updatedAt,
        item.id
      )
      .run();
  }

  async countPendingQueue(userId: string): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS cnt FROM sync_queue WHERE user_id = ?1 AND status = 'pending'")
      .bind(userId)
      .first<{ cnt: number }>();
    return Number(row?.cnt || 0);
  }

  async addSyncLog(log: SyncLogRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sync_logs (
           id, user_id, direction, action, status, notes_processed, notes_imported,
           notes_pushed, conflicts_detected, failures_count, details_json, started_at, finished_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`
      )
      .bind(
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
      )
      .run();
  }

  async listSyncLogs(userId: string, limit = 50): Promise<SyncLogRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM sync_logs WHERE user_id = ?1 ORDER BY started_at DESC LIMIT ?2')
      .bind(userId, limit)
      .all<any>();
    return (res.results || []).map((r) => ({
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
    await this.db
      .prepare(
        `INSERT INTO conflict_records (
           id, user_id, local_note_id, external_keep_name, title,
           local_snapshot_json, remote_snapshot_json, local_updated_at,
           remote_updated_at, status, resolution_note, resolved_at, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`
      )
      .bind(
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
      )
      .run();
  }

  async listConflicts(userId: string, includeResolved = true): Promise<ConflictRecord[]> {
    const sql = includeResolved
      ? 'SELECT * FROM conflict_records WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 100'
      : "SELECT * FROM conflict_records WHERE user_id = ?1 AND status = 'unresolved' ORDER BY created_at DESC LIMIT 100";
    const res = await this.db.prepare(sql).bind(userId).all<any>();
    return (res.results || []).map((r) => ({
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
    const r = await this.db
      .prepare('SELECT * FROM conflict_records WHERE user_id = ?1 AND id = ?2')
      .bind(userId, conflictId)
      .first<any>();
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
    await this.db
      .prepare(
        `UPDATE conflict_records
         SET status = ?1, resolution_note = ?2, resolved_at = ?3
         WHERE id = ?4 AND user_id = ?5`
      )
      .bind(c.status, c.resolutionNote, c.resolvedAt, c.id, c.userId)
      .run();
  }

  async addImportHistory(record: ImportHistoryRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO import_history (
           id, user_id, source, filename, total_found, imported_count,
           skipped_duplicates, failed_count, failures_json, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`
      )
      .bind(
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
      )
      .run();
  }

  async listImportHistory(userId: string, limit = 30): Promise<ImportHistoryRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM import_history WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2')
      .bind(userId, limit)
      .all<any>();
    return (res.results || []).map((r) => ({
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
            : input.mimeType.includes('m4a') || input.mimeType.includes('audio/mp4')
              ? 'm4a'
              : input.mimeType.includes('ogg')
                ? 'ogg'
                : input.mimeType.includes('wav')
                  ? 'wav'
                  : input.mimeType.includes('mpeg')
                    ? 'mp3'
                    : 'bin';
    const storedFilename = `${mediaId}.${ext}`;
    const storageKey = `${input.userId}/${storedFilename}`;

    await this.env.MEDIA_BUCKET.put(storageKey, input.data, {
      httpMetadata: { contentType: input.mimeType },
    });

    const now = Date.now();
    const sig = await signWorkerMediaKey(this.env, input.userId, storedFilename);
    const origin = (this.env.APP_URL || this.baseOrigin || '').replace(/\/$/, '');
    const url = `${origin}/api/media/${encodeURIComponent(input.userId)}/${encodeURIComponent(storedFilename)}?sig=${encodeURIComponent(sig)}`;

    const safeFilename = (input.filename || storedFilename).split('/').pop()?.slice(0, 140) || storedFilename;

    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO media_objects (id, uid, note_id, kind, filename, mime_type, size_bytes, storage_key, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
        )
        .bind(
          mediaId,
          input.userId,
          input.noteId,
          input.kind,
          safeFilename,
          input.mimeType,
          input.data.byteLength,
          storageKey,
          now
        ),
      this.db
        .prepare(
          `INSERT INTO note_attachments (id, note_id, user_id, kind, filename, mime_type, size_bytes, storage_key, url, external_attachment_name, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '', ?10)`
        )
        .bind(
          mediaId,
          input.noteId,
          input.userId,
          input.kind,
          safeFilename,
          input.mimeType,
          input.data.byteLength,
          storageKey,
          url,
          now
        ),
    ]);

    return { id: mediaId, url, sizeBytes: input.data.byteLength };
  }
}
