import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db, UPLOADS_DIR } from './db';

export interface QueuedCleanupTarget {
  attachmentId: string;
  r2ObjectKey: string;
  thumbnailR2Key?: string;
}

export interface CleanupExecutionResult {
  auditId: string;
  noteId: string;
  expectedCount: number;
  deletedCount: number;
  failedCount: number;
  verifiedClean: boolean;
  failures: Array<{ r2ObjectKey: string; error: string }>;
}

function safeUploadPath(objectKey: string): string {
  const normalized = objectKey.replace(/^\/+/, '').replace(/\.\./g, '');
  return path.join(UPLOADS_DIR, normalized);
}

export function extractStorageKeyFromUrl(uri: string): string | null {
  if (!uri) return null;
  const v2Match = uri.match(/\/api\/attachments\/([^/?#]+)/);
  if (v2Match) {
    const id = decodeURIComponent(v2Match[1]);
    const row = db
      .prepare('SELECT r2_object_key FROM note_attachments WHERE id = ?')
      .get(id) as { r2_object_key: string } | undefined;
    if (row?.r2_object_key) return row.r2_object_key;
  }

  const v1Match = uri.match(/\/api\/media\/([^/]+)\/([^/?#]+)/);
  if (v1Match) {
    const uid = decodeURIComponent(v1Match[1]);
    const filename = path.basename(decodeURIComponent(v1Match[2]));
    return `${uid}/${filename}`;
  }

  return null;
}

export function deleteLocalObjectAndVerify(
  objectKey: string,
  simulateFailureKeys?: Set<string>
): { ok: true } | { ok: false; error: string } {
  if (!objectKey) return { ok: true };
  if (simulateFailureKeys && simulateFailureKeys.has(objectKey)) {
    return { ok: false, error: `Simulated R2 deletion failure for ${objectKey}` };
  }

  const filePath = safeUploadPath(objectKey);
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    // Verify the object no longer exists on storage
    if (fs.existsSync(filePath)) {
      return { ok: false, error: `Verification failed: ${objectKey} still present on storage` };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || `Failed to delete ${objectKey}` };
  }
}

export function collectNoteAttachmentsForCleanup(
  uid: string,
  noteId: string,
  extraUrls: string[] = []
): QueuedCleanupTarget[] {
  const byKey = new Map<string, QueuedCleanupTarget>();

  const attRows = db
    .prepare(
      'SELECT id, r2_object_key, thumbnail_r2_key FROM note_attachments WHERE user_id = ? AND note_id = ?'
    )
    .all(uid, noteId) as Array<{ id: string; r2_object_key: string; thumbnail_r2_key: string }>;

  for (const r of attRows) {
    if (r.r2_object_key) {
      byKey.set(r.r2_object_key, {
        attachmentId: r.id,
        r2ObjectKey: r.r2_object_key,
        thumbnailR2Key: r.thumbnail_r2_key || '',
      });
    }
  }

  const legacyRows = db
    .prepare('SELECT id, storage_key FROM media_objects WHERE uid = ? AND note_id = ?')
    .all(uid, noteId) as Array<{ id: string; storage_key: string }>;

  for (const r of legacyRows) {
    if (r.storage_key && !byKey.has(r.storage_key)) {
      byKey.set(r.storage_key, {
        attachmentId: r.id,
        r2ObjectKey: r.storage_key,
        thumbnailR2Key: '',
      });
    }
  }

  // Also resolve any attachment URLs passed from Firestore that might belong to this user
  for (const url of extraUrls) {
    const v2Match = String(url).match(/\/api\/attachments\/([^/?#]+)/);
    if (v2Match) {
      const attId = decodeURIComponent(v2Match[1]);
      const row = db
        .prepare(
          'SELECT id, r2_object_key, thumbnail_r2_key FROM note_attachments WHERE id = ? AND user_id = ?'
        )
        .get(attId, uid) as
        | { id: string; r2_object_key: string; thumbnail_r2_key: string }
        | undefined;
      if (row?.r2_object_key && !byKey.has(row.r2_object_key)) {
        byKey.set(row.r2_object_key, {
          attachmentId: row.id,
          r2ObjectKey: row.r2_object_key,
          thumbnailR2Key: row.thumbnail_r2_key || '',
        });
      }
    }

    const v1Match = String(url).match(/\/api\/media\/([^/]+)\/([^/?#]+)/);
    if (v1Match) {
      const urlUid = decodeURIComponent(v1Match[1]);
      const filename = path.basename(decodeURIComponent(v1Match[2]));
      if (urlUid === uid) {
        const key = `${uid}/${filename}`;
        if (!byKey.has(key)) {
          byKey.set(key, {
            attachmentId: '',
            r2ObjectKey: key,
            thumbnailR2Key: '',
          });
        }
      }
    }
  }

  return Array.from(byKey.values());
}

export function enqueueAndExecuteR2Cleanup(params: {
  uid: string;
  noteId: string;
  targets: QueuedCleanupTarget[];
  reason: 'note_deleted' | 'attachment_deleted' | 'trash_emptied' | 'trash_expired';
  simulateFailureKeys?: Set<string>;
}): CleanupExecutionResult {
  const { uid, noteId, targets, reason, simulateFailureKeys } = params;
  const now = Date.now();
  const auditId = crypto.randomUUID();

  if (targets.length === 0) {
    db.prepare(
      `INSERT INTO r2_cleanup_audit (id, user_id, note_id, trigger_action, expected_count, deleted_count, failed_count, verified_clean, details_json, created_at)
       VALUES (?, ?, ?, ?, 0, 0, 0, 1, '{}', ?)`
    ).run(auditId, uid, noteId, reason, now);

    return {
      auditId,
      noteId,
      expectedCount: 0,
      deletedCount: 0,
      failedCount: 0,
      verifiedClean: true,
      failures: [],
    };
  }

  // Step 1: Durably enqueue all object keys BEFORE attempting deletion
  const insertQueue = db.prepare(
    `INSERT INTO r2_cleanup_queue (id, user_id, note_id, attachment_id, r2_object_key, thumbnail_r2_key, reason, status, attempts, last_error, next_retry_at, verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, '', ?, NULL, ?, ?)`
  );

  const queueEntries = targets.map((t) => ({
    queueId: crypto.randomUUID(),
    ...t,
  }));

  const enqueueTx = db.transaction(() => {
    for (const item of queueEntries) {
      insertQueue.run(
        item.queueId,
        uid,
        noteId,
        item.attachmentId || '',
        item.r2ObjectKey,
        item.thumbnailR2Key || '',
        reason,
        now,
        now,
        now
      );
    }
  });
  enqueueTx();

  // Step 2: Execute deletion & verify each object is actually removed
  let deletedCount = 0;
  let failedCount = 0;
  const failures: Array<{ r2ObjectKey: string; error: string }> = [];

  for (const item of queueEntries) {
    const mainRes = deleteLocalObjectAndVerify(item.r2ObjectKey, simulateFailureKeys);
    const thumbRes = item.thumbnailR2Key
      ? deleteLocalObjectAndVerify(item.thumbnailR2Key, simulateFailureKeys)
      : ({ ok: true } as const);

    const stepTime = Date.now();
    if (mainRes.ok && thumbRes.ok) {
      deletedCount += 1;
      db.prepare(
        `UPDATE r2_cleanup_queue
         SET status = 'verified_deleted', attempts = attempts + 1, last_error = '', verified_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(stepTime, stepTime, item.queueId);

      // Remove metadata ONLY after physical deletion is verified
      if (item.attachmentId) {
        db.prepare('DELETE FROM note_attachments WHERE id = ? AND user_id = ?').run(
          item.attachmentId,
          uid
        );
      }
      db.prepare('DELETE FROM note_attachments WHERE r2_object_key = ? AND user_id = ?').run(
        item.r2ObjectKey,
        uid
      );
      db.prepare('DELETE FROM media_objects WHERE storage_key = ? AND uid = ?').run(
        item.r2ObjectKey,
        uid
      );
    } else {
      failedCount += 1;
      const errMsg = !mainRes.ok ? mainRes.error : !thumbRes.ok ? thumbRes.error : 'Unknown deletion error';
      failures.push({ r2ObjectKey: item.r2ObjectKey, error: errMsg });

      const retryDelayMs = 15_000; // Initial fast retry backoff
      db.prepare(
        `UPDATE r2_cleanup_queue
         SET status = 'retrying', attempts = attempts + 1, last_error = ?, next_retry_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(errMsg, stepTime + retryDelayMs, stepTime, item.queueId);
    }
  }

  const verifiedClean = failedCount === 0;
  db.prepare(
    `INSERT INTO r2_cleanup_audit (id, user_id, note_id, trigger_action, expected_count, deleted_count, failed_count, verified_clean, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    auditId,
    uid,
    noteId,
    reason,
    targets.length,
    deletedCount,
    failedCount,
    verifiedClean ? 1 : 0,
    JSON.stringify({ failures }),
    Date.now()
  );

  return {
    auditId,
    noteId,
    expectedCount: targets.length,
    deletedCount,
    failedCount,
    verifiedClean,
    failures,
  };
}

export function processPendingR2CleanupQueue(options?: {
  uid?: string;
  forceNow?: boolean;
  simulateFailureKeys?: Set<string>;
  limit?: number;
}): { processed: number; verifiedDeleted: number; stillFailing: number } {
  const now = Date.now();
  const limit = options?.limit ?? 50;

  const rows = options?.uid
    ? (db
        .prepare(
          `SELECT * FROM r2_cleanup_queue
           WHERE user_id = ? AND status IN ('pending', 'retrying') ${options?.forceNow ? '' : 'AND next_retry_at <= ?'}
           ORDER BY next_retry_at ASC LIMIT ?`
        )
        .all(...(options?.forceNow ? [options.uid, limit] : [options.uid, now, limit])) as any[])
    : (db
        .prepare(
          `SELECT * FROM r2_cleanup_queue
           WHERE status IN ('pending', 'retrying') ${options?.forceNow ? '' : 'AND next_retry_at <= ?'}
           ORDER BY next_retry_at ASC LIMIT ?`
        )
        .all(...(options?.forceNow ? [limit] : [now, limit])) as any[]);

  let verifiedDeleted = 0;
  let stillFailing = 0;

  for (const row of rows) {
    const mainRes = deleteLocalObjectAndVerify(row.r2_object_key, options?.simulateFailureKeys);
    const thumbRes = row.thumbnail_r2_key
      ? deleteLocalObjectAndVerify(row.thumbnail_r2_key, options?.simulateFailureKeys)
      : ({ ok: true } as const);

    const stepTime = Date.now();
    if (mainRes.ok && thumbRes.ok) {
      verifiedDeleted += 1;
      db.prepare(
        `UPDATE r2_cleanup_queue
         SET status = 'verified_deleted', attempts = attempts + 1, last_error = '', verified_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(stepTime, stepTime, row.id);

      if (row.attachment_id) {
        db.prepare('DELETE FROM note_attachments WHERE id = ? AND user_id = ?').run(
          row.attachment_id,
          row.user_id
        );
      }
      db.prepare('DELETE FROM note_attachments WHERE r2_object_key = ? AND user_id = ?').run(
        row.r2_object_key,
        row.user_id
      );
      db.prepare('DELETE FROM media_objects WHERE storage_key = ? AND uid = ?').run(
        row.r2_object_key,
        row.user_id
      );
    } else {
      stillFailing += 1;
      const errMsg = !mainRes.ok ? mainRes.error : !thumbRes.ok ? thumbRes.error : 'Retry failed';
      const nextAttempts = Number(row.attempts || 0) + 1;
      const backoffMs = Math.min(3600_000, 15_000 * Math.pow(2, Math.min(nextAttempts, 8)));
      const nextStatus = nextAttempts >= 20 ? 'failed' : 'retrying';

      db.prepare(
        `UPDATE r2_cleanup_queue
         SET status = ?, attempts = ?, last_error = ?, next_retry_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextStatus, nextAttempts, errMsg, stepTime + backoffMs, stepTime, row.id);
    }
  }

  return {
    processed: rows.length,
    verifiedDeleted,
    stillFailing,
  };
}
