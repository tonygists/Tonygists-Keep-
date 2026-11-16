import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  optionalFirebaseAuth,
  rateLimit,
  requireAdminAuth,
  requireFirebaseAuth,
  type FirebaseAuthedRequest,
} from './auth';
import { generateToken, signMediaKey, verifyMediaSignature } from './crypto';
import { APKS_DIR, db, getOrCreateUserPreferences, UPLOADS_DIR } from './db';

import {
  collectNoteAttachmentsForCleanup,
  enqueueAndExecuteR2Cleanup,
  extractStorageKeyFromUrl,
  processPendingR2CleanupQueue,
} from './r2Cleanup';

let cleanupLoopStarted = false;

function ensurePeriodicCleanupLoop() {
  if (cleanupLoopStarted) return;
  cleanupLoopStarted = true;
  const timer = setInterval(() => {
    try {
      processPendingR2CleanupQueue();
    } catch {
      // Non-fatal background retry error
    }
  }, 60_000);
  if (typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }
}

function resolveMimeExtension(mimeType: string): string {
  const lowerMime = String(mimeType || '').toLowerCase();
  if (lowerMime === 'image/png') return 'png';
  if (lowerMime === 'image/jpeg' || lowerMime === 'image/jpg') return 'jpg';
  if (lowerMime === 'image/webp') return 'webp';
  if (lowerMime === 'image/gif') return 'gif';
  if (lowerMime === 'image/svg+xml') return 'svg';
  if (lowerMime.includes('webm')) return 'webm';
  if (lowerMime.includes('mp4') || lowerMime.includes('m4a') || lowerMime.includes('aac')) return 'm4a';
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) return 'mp3';
  if (lowerMime.includes('ogg')) return 'ogg';
  if (lowerMime.includes('wav')) return 'wav';
  return 'bin';
}

export function createApiRouter() {
  ensurePeriodicCleanupLoop();
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  // ==========================================
  // USER PREFERENCES & STORAGE OVERVIEW
  // ==========================================
  router.get('/preferences', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const prefs = getOrCreateUserPreferences(user.uid, {
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
    });
    const attRow = db
      .prepare('SELECT COALESCE(SUM(file_size), 0) AS total FROM note_attachments WHERE user_id = ?')
      .get(user.uid) as { total: number };
    const legacyRow = db
      .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media_objects WHERE uid = ?')
      .get(user.uid) as { total: number };

    res.json({
      preferences: prefs,
      storageBytes: Math.max(attRow?.total || 0, legacyRow?.total || 0),
    });
  });

  router.patch('/preferences', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const current = getOrCreateUserPreferences(user.uid, {
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
    });

    const body = req.body || {};
    const theme = ['light', 'dark', 'system'].includes(body.theme)
      ? body.theme
      : current.theme;
    const defaultView = ['grid', 'list'].includes(body.defaultView)
      ? body.defaultView
      : current.defaultView;
    const notificationsEnabled =
      typeof body.notificationsEnabled === 'boolean'
        ? body.notificationsEnabled
        : current.notificationsEnabled;
    const allowedRetentions = new Set([
      'Keep for 30 Days',
      'Keep for 14 Days',
      'Keep for 7 Days',
      'Keep Forever',
      'Keep None (Delete Immediately)',
    ]);
    const trashRetentionPeriod = allowedRetentions.has(body.trashRetentionPeriod)
      ? body.trashRetentionPeriod
      : current.trashRetentionPeriod;
    const customLabels = Array.isArray(body.customLabels)
      ? Array.from(
          new Set(
            body.customLabels
              .map((l: any) => String(l).trim().slice(0, 48))
              .filter(Boolean)
          )
        )
      : current.customLabels;

    const now = Date.now();
    db.prepare(
      `UPDATE user_preferences
       SET theme = ?, default_view = ?, notifications_enabled = ?, trash_retention_period = ?, custom_labels_json = ?, updated_at = ?
       WHERE uid = ?`
    ).run(
      theme,
      defaultView,
      notificationsEnabled ? 1 : 0,
      trashRetentionPeriod,
      JSON.stringify(customLabels),
      now,
      user.uid
    );

    res.json({
      preferences: {
        ...current,
        theme,
        defaultView,
        notificationsEnabled,
        trashRetentionPeriod,
        customLabels,
        updatedAt: now,
      },
    });
  });

  // ==========================================
  // CLOUD ATTACHMENT STORAGE (ANDROID & WEB)
  // Structured path: users/{userId}/notes/{noteId}/attachments/{attachmentId}.{ext}
  // ==========================================
  function handleAttachmentUpload(req: FirebaseAuthedRequest, res: express.Response) {
    const user = req.firebaseUser!;
    const {
      attachmentId: requestedAttachmentId,
      noteId,
      kind,
      filename,
      mimeType,
      base64Data,
      thumbnailBase64,
      width,
      height,
      sourcePlatform,
    } = req.body || {};

    if (!noteId || !base64Data || !mimeType) {
      res.status(400).json({ error: 'noteId, mimeType, and base64Data are required' });
      return;
    }

    const safeNoteId = path.basename(String(noteId)).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!safeNoteId) {
      res.status(400).json({ error: 'Valid noteId is required' });
      return;
    }

    const cleanB64 = String(base64Data).includes(',')
      ? String(base64Data).split(',')[1]
      : String(base64Data);
    const buffer = Buffer.from(cleanB64, 'base64');

    if (buffer.byteLength === 0) {
      res.status(400).json({ error: 'Attachment payload is empty' });
      return;
    }
    if (buffer.byteLength > 20 * 1024 * 1024) {
      res.status(413).json({ error: 'Attachment exceeds 20 MB limit' });
      return;
    }

    const safeKind = ['image', 'drawing', 'audio'].includes(kind) ? kind : 'image';
    // Deduplicate if an attachmentId was supplied and already exists for this user + note
    const attachmentId = requestedAttachmentId
      ? path.basename(String(requestedAttachmentId)).replace(/[^a-zA-Z0-9._-]/g, '_')
      : crypto.randomUUID();

    const existing = db
      .prepare('SELECT * FROM note_attachments WHERE id = ? AND user_id = ?')
      .get(attachmentId, user.uid) as any;

    const reqOrigin = req.get('host') ? `${req.protocol}://${req.get('host')}` : '';
    const configuredAppUrl = process.env.APP_URL?.replace(/\/$/, '');
    const baseOrigin =
      reqOrigin ||
      (configuredAppUrl && !configuredAppUrl.includes('MY_APP_URL') ? configuredAppUrl : '');

    if (existing) {
      const sig = signMediaKey(user.uid, attachmentId);
      const relativeUrl = `/api/attachments/${encodeURIComponent(attachmentId)}?sig=${encodeURIComponent(sig)}`;
      const thumbnailRelativeUrl = existing.thumbnail_r2_key ? `${relativeUrl}&thumb=1` : '';
      res.status(200).json({
        id: existing.id,
        attachmentId: existing.id,
        noteId: existing.note_id,
        url: baseOrigin ? `${baseOrigin}${relativeUrl}` : relativeUrl,
        relativeUrl,
        thumbnailUrl: thumbnailRelativeUrl,
        r2ObjectKey: existing.r2_object_key,
        filename: existing.original_filename,
        mimeType: existing.mime_type,
        sizeBytes: existing.file_size,
        width: existing.width ?? null,
        height: existing.height ?? null,
        syncStatus: 'synced',
        createdAt: existing.created_at,
        updatedAt: existing.updated_at,
      });
      return;
    }

    const safeFilename = path.basename(String(filename || 'attachment')).slice(0, 140);
    const ext = resolveMimeExtension(String(mimeType));
    const attachmentDir = path.join(
      UPLOADS_DIR,
      'users',
      user.uid,
      'notes',
      safeNoteId,
      'attachments'
    );
    if (!fs.existsSync(attachmentDir)) fs.mkdirSync(attachmentDir, { recursive: true });

    const r2ObjectKey = `users/${user.uid}/notes/${safeNoteId}/attachments/${attachmentId}.${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, r2ObjectKey), buffer);

    let thumbnailR2Key = '';
    if (thumbnailBase64 && typeof thumbnailBase64 === 'string') {
      try {
        const cleanThumb = thumbnailBase64.includes(',')
          ? thumbnailBase64.split(',')[1]
          : thumbnailBase64;
        const thumbBuf = Buffer.from(cleanThumb, 'base64');
        if (thumbBuf.byteLength > 0 && thumbBuf.byteLength <= 2 * 1024 * 1024) {
          thumbnailR2Key = `users/${user.uid}/notes/${safeNoteId}/attachments/${attachmentId}_thumb.webp`;
          fs.writeFileSync(path.join(UPLOADS_DIR, thumbnailR2Key), thumbBuf);
        }
      } catch {
        thumbnailR2Key = '';
      }
    }

    const numWidth = Number.isFinite(Number(width)) && Number(width) > 0 ? Math.round(Number(width)) : null;
    const numHeight = Number.isFinite(Number(height)) && Number(height) > 0 ? Math.round(Number(height)) : null;
    const safePlatform = sourcePlatform === 'android' ? 'android' : 'web';
    const now = Date.now();

    db.prepare(
      `INSERT INTO note_attachments
        (id, user_id, note_id, kind, original_filename, r2_object_key, thumbnail_r2_key, mime_type, file_size, width, height, sync_status, source_platform, is_in_trash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, 0, ?, ?)`
    ).run(
      attachmentId,
      user.uid,
      safeNoteId,
      safeKind,
      safeFilename,
      r2ObjectKey,
      thumbnailR2Key,
      String(mimeType),
      buffer.byteLength,
      numWidth,
      numHeight,
      safePlatform,
      now,
      now
    );

    const sig = signMediaKey(user.uid, attachmentId);
    const relativeUrl = `/api/attachments/${encodeURIComponent(attachmentId)}?sig=${encodeURIComponent(sig)}`;
    const thumbnailRelativeUrl = thumbnailR2Key ? `${relativeUrl}&thumb=1` : '';
    const url = baseOrigin ? `${baseOrigin}${relativeUrl}` : relativeUrl;

    res.status(201).json({
      id: attachmentId,
      attachmentId,
      noteId: safeNoteId,
      url,
      relativeUrl,
      thumbnailUrl: thumbnailRelativeUrl,
      r2ObjectKey,
      filename: safeFilename,
      mimeType: String(mimeType),
      sizeBytes: buffer.byteLength,
      width: numWidth,
      height: numHeight,
      syncStatus: 'synced',
      createdAt: now,
      updatedAt: now,
    });
  }

  router.post('/attachments', requireFirebaseAuth, rateLimit(80, 60_000), handleAttachmentUpload);
  router.post('/media', requireFirebaseAuth, rateLimit(80, 60_000), handleAttachmentUpload);

  router.get('/attachments', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = typeof req.query.noteId === 'string' ? req.query.noteId.trim() : '';
    const rows = noteId
      ? (db
          .prepare('SELECT * FROM note_attachments WHERE user_id = ? AND note_id = ? ORDER BY created_at ASC')
          .all(user.uid, noteId) as any[])
      : (db
          .prepare('SELECT * FROM note_attachments WHERE user_id = ? ORDER BY created_at DESC LIMIT 500')
          .all(user.uid) as any[]);

    res.json({
      attachments: rows.map((r) => {
        const sig = signMediaKey(user.uid, r.id);
        const relativeUrl = `/api/attachments/${encodeURIComponent(r.id)}?sig=${encodeURIComponent(sig)}`;
        return {
          id: r.id,
          userId: r.user_id,
          noteId: r.note_id,
          kind: r.kind,
          originalFilename: r.original_filename,
          r2ObjectKey: r.r2_object_key,
          mimeType: r.mime_type,
          fileSize: r.file_size,
          width: r.width ?? null,
          height: r.height ?? null,
          syncStatus: r.sync_status,
          sourcePlatform: r.source_platform,
          isInTrash: Boolean(r.is_in_trash),
          url: relativeUrl,
          thumbnailUrl: r.thumbnail_r2_key ? `${relativeUrl}&thumb=1` : '',
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      }),
    });
  });

  router.get('/notes/:noteId/attachments', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = String(req.params.noteId || '');
    const rows = db
      .prepare('SELECT * FROM note_attachments WHERE user_id = ? AND note_id = ? ORDER BY created_at ASC')
      .all(user.uid, noteId) as any[];

    res.json({
      attachments: rows.map((r) => {
        const sig = signMediaKey(user.uid, r.id);
        const relativeUrl = `/api/attachments/${encodeURIComponent(r.id)}?sig=${encodeURIComponent(sig)}`;
        return {
          id: r.id,
          userId: r.user_id,
          noteId: r.note_id,
          kind: r.kind,
          originalFilename: r.original_filename,
          r2ObjectKey: r.r2_object_key,
          mimeType: r.mime_type,
          fileSize: r.file_size,
          width: r.width ?? null,
          height: r.height ?? null,
          syncStatus: r.sync_status,
          sourcePlatform: r.source_platform,
          isInTrash: Boolean(r.is_in_trash),
          url: relativeUrl,
          thumbnailUrl: r.thumbnail_r2_key ? `${relativeUrl}&thumb=1` : '',
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      }),
    });
  });

  router.get('/attachments/:attachmentId', optionalFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const attachmentId = path.basename(String(req.params.attachmentId || ''));
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;
    const wantThumb = req.query.thumb === '1';

    const row = db
      .prepare('SELECT * FROM note_attachments WHERE id = ?')
      .get(attachmentId) as any;

    if (!row) {
      res.status(404).json({ error: 'Attachment not found' });
      return;
    }

    const isOwner = Boolean(req.firebaseUser && req.firebaseUser.uid === row.user_id);
    const isSigned = verifyMediaSignature(row.user_id, attachmentId, sig);
    if (!isOwner && !isSigned) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const keyToServe = wantThumb && row.thumbnail_r2_key ? row.thumbnail_r2_key : row.r2_object_key;
    const filePath = path.join(UPLOADS_DIR, keyToServe);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Attachment file not found' });
      return;
    }

    res.setHeader(
      'Content-Type',
      wantThumb && row.thumbnail_r2_key ? 'image/webp' : row.mime_type || 'application/octet-stream'
    );
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(row.original_filename || attachmentId)}"`
    );
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    fs.createReadStream(filePath).pipe(res);
  });

  router.get('/media/:uid/:filename', optionalFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const uid = path.basename(String(req.params.uid || ''));
    const filename = path.basename(String(req.params.filename || ''));
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;

    const isOwner = Boolean(req.firebaseUser && req.firebaseUser.uid === uid);
    const isSigned = verifyMediaSignature(uid, filename, sig);
    if (!isOwner && !isSigned) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const storageKey = `${uid}/${filename}`;
    const mediaRow = db
      .prepare('SELECT filename, mime_type FROM media_objects WHERE storage_key = ?')
      .get(storageKey) as { filename: string; mime_type: string } | undefined;

    const filePath = path.join(UPLOADS_DIR, storageKey);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Media file not found' });
      return;
    }

    const mimeType =
      mediaRow?.mime_type ||
      (filename.endsWith('.png')
        ? 'image/png'
        : filename.endsWith('.jpg') || filename.endsWith('.jpeg')
          ? 'image/jpeg'
          : filename.endsWith('.webp')
            ? 'image/webp'
            : filename.endsWith('.gif')
              ? 'image/gif'
              : filename.endsWith('.webm')
                ? 'audio/webm'
                : filename.endsWith('.mp3')
                  ? 'audio/mpeg'
                  : filename.endsWith('.wav')
                    ? 'audio/wav'
                    : filename.endsWith('.ogg')
                      ? 'audio/ogg'
                      : filename.endsWith('.m4a')
                        ? 'audio/mp4'
                        : 'application/octet-stream');

    res.setHeader('Content-Type', mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(mediaRow?.filename || filename)}"`
    );
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    fs.createReadStream(filePath).pipe(res);
  });

  router.delete('/attachments/:attachmentId', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const attachmentId = path.basename(String(req.params.attachmentId || ''));
    const row = db
      .prepare('SELECT * FROM note_attachments WHERE id = ?')
      .get(attachmentId) as any;

    if (!row) {
      res.json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
      return;
    }
    if (row.user_id !== user.uid) {
      res.status(403).json({ error: 'Cannot delete attachment owned by another user' });
      return;
    }

    const result = enqueueAndExecuteR2Cleanup({
      uid: user.uid,
      noteId: row.note_id,
      targets: [
        {
          attachmentId: row.id,
          r2ObjectKey: row.r2_object_key,
          thumbnailR2Key: row.thumbnail_r2_key || '',
        },
      ],
      reason: 'attachment_deleted',
    });

    res.json({ ok: result.verifiedClean, ...result });
  });

  router.delete('/media', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const mediaUrl = String(req.body?.url || '');

    const attMatch = mediaUrl.match(/\/api\/attachments\/([^/?#]+)/);
    if (attMatch) {
      const attachmentId = path.basename(decodeURIComponent(attMatch[1]));
      const row = db
        .prepare('SELECT * FROM note_attachments WHERE id = ?')
        .get(attachmentId) as any;
      if (!row) {
        res.json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
        return;
      }
      if (row.user_id !== user.uid) {
        res.status(403).json({ error: 'Cannot delete attachment owned by another user' });
        return;
      }
      const result = enqueueAndExecuteR2Cleanup({
        uid: user.uid,
        noteId: row.note_id,
        targets: [
          {
            attachmentId: row.id,
            r2ObjectKey: row.r2_object_key,
            thumbnailR2Key: row.thumbnail_r2_key || '',
          },
        ],
        reason: 'attachment_deleted',
      });
      res.json({ ok: result.verifiedClean, ...result });
      return;
    }

    const match = mediaUrl.match(/\/api\/media\/([^/]+)\/([^/?#]+)/);
    if (!match) {
      res.json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
      return;
    }
    const uid = decodeURIComponent(match[1]);
    const filename = path.basename(decodeURIComponent(match[2]));
    if (uid !== user.uid) {
      res.status(403).json({ error: 'Cannot delete media owned by another user' });
      return;
    }
    const storageKey = extractStorageKeyFromUrl(mediaUrl) || `${uid}/${filename}`;
    const result = enqueueAndExecuteR2Cleanup({
      uid: user.uid,
      noteId: String(req.body?.noteId || 'media'),
      targets: [{ attachmentId: '', r2ObjectKey: storageKey }],
      reason: 'attachment_deleted',
    });
    res.json({ ok: result.verifiedClean, ...result });
  });

  // ==========================================
  // D1 CLOUD NOTES TWO-WAY SYNC & PERMANENT R2 CLEANUP
  // ==========================================
  function mapCloudNoteRow(r: any) {
    return {
      id: r.id,
      userId: r.user_id,
      title: r.title || '',
      content: r.content || '',
      color: r.color || '#FFFFFF',
      isPinned: Boolean(r.is_pinned),
      isArchived: Boolean(r.is_archived),
      isInTrash: Boolean(r.is_in_trash),
      trashDeletedAt: r.trash_deleted_at ?? null,
      labels: JSON.parse(r.labels_json || '[]'),
      checklist: JSON.parse(r.checklist_json || '[]'),
      imageUris: JSON.parse(r.image_uris_json || '[]'),
      drawingUris: JSON.parse(r.drawing_uris_json || '[]'),
      audioUris: JSON.parse(r.audio_uris_json || '[]'),
      reminderTime: r.reminder_time ?? null,
      sourcePlatform: r.source_platform || 'web',
      version: r.version || 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function upsertCloudNote(uid: string, noteData: any) {
    const noteId = String(noteData.id || '');
    if (!noteId) return null;
    const existing = db
      .prepare('SELECT updated_at, created_at, version FROM cloud_notes WHERE user_id = ? AND id = ?')
      .get(uid, noteId) as { updated_at: number; created_at: number; version: number } | undefined;

    const incomingUpdatedAt = Number(noteData.updatedAt) || Date.now();
    if (existing && existing.updated_at > incomingUpdatedAt && !noteData.force) {
      return db
        .prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?')
        .get(uid, noteId);
    }

    const now = Date.now();
    const isInTrash = Boolean(noteData.isInTrash);
    const trashDeletedAt = isInTrash ? Number(noteData.trashDeletedAt) || now : null;
    const createdAt = Number(noteData.createdAt) || existing?.created_at || now;
    const version = (existing?.version || 0) + 1;

    db.prepare(
      `INSERT INTO cloud_notes
        (id, user_id, title, content, color, is_pinned, is_archived, is_in_trash, trash_deleted_at, labels_json, checklist_json, image_uris_json, drawing_uris_json, audio_uris_json, reminder_time, source_platform, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, id) DO UPDATE SET
         title = excluded.title,
         content = excluded.content,
         color = excluded.color,
         is_pinned = excluded.is_pinned,
         is_archived = excluded.is_archived,
         is_in_trash = excluded.is_in_trash,
         trash_deleted_at = excluded.trash_deleted_at,
         labels_json = excluded.labels_json,
         checklist_json = excluded.checklist_json,
         image_uris_json = excluded.image_uris_json,
         drawing_uris_json = excluded.drawing_uris_json,
         audio_uris_json = excluded.audio_uris_json,
         reminder_time = excluded.reminder_time,
         source_platform = excluded.source_platform,
         version = excluded.version,
         updated_at = excluded.updated_at`
    ).run(
      noteId,
      uid,
      String(noteData.title || '').slice(0, 5000),
      String(noteData.content || '').slice(0, 200000),
      String(noteData.color || '#FFFFFF').slice(0, 32),
      noteData.isPinned ? 1 : 0,
      noteData.isArchived ? 1 : 0,
      isInTrash ? 1 : 0,
      trashDeletedAt,
      JSON.stringify(Array.isArray(noteData.labels) ? noteData.labels.map(String) : []),
      JSON.stringify(Array.isArray(noteData.checklist) ? noteData.checklist : []),
      JSON.stringify(Array.isArray(noteData.imageUris) ? noteData.imageUris.map(String) : []),
      JSON.stringify(Array.isArray(noteData.drawingUris) ? noteData.drawingUris.map(String) : []),
      JSON.stringify(Array.isArray(noteData.audioUris) ? noteData.audioUris.map(String) : []),
      noteData.reminderTime ?? null,
      noteData.sourcePlatform === 'android' ? 'android' : 'web',
      version,
      createdAt,
      incomingUpdatedAt
    );

    // Keep attachment trash state synchronized without deleting R2 objects when moved to Trash
    db.prepare('UPDATE note_attachments SET is_in_trash = ?, updated_at = ? WHERE user_id = ? AND note_id = ?').run(
      isInTrash ? 1 : 0,
      now,
      uid,
      noteId
    );

    return db
      .prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?')
      .get(uid, noteId);
  }

  router.get('/notes', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const since = Number(req.query.since || 0) || 0;
    const rows = since > 0
      ? (db
          .prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND updated_at > ? ORDER BY updated_at DESC')
          .all(user.uid, since) as any[])
      : (db
          .prepare('SELECT * FROM cloud_notes WHERE user_id = ? ORDER BY updated_at DESC')
          .all(user.uid) as any[]);

    res.json({
      notes: rows.map(mapCloudNoteRow),
      serverTime: Date.now(),
    });
  });

  router.put('/notes/:noteId', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = String(req.params.noteId || '');
    const saved = upsertCloudNote(user.uid, { ...(req.body || {}), id: noteId });
    if (!saved) {
      res.status(400).json({ error: 'Valid noteId is required' });
      return;
    }
    res.json({ note: mapCloudNoteRow(saved) });
  });

  router.post('/notes/sync', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const { notes: incomingNotes, since } = req.body || {};
    if (Array.isArray(incomingNotes)) {
      const tx = db.transaction(() => {
        for (const n of incomingNotes) {
          upsertCloudNote(user.uid, n);
        }
      });
      tx();
    }
    const sinceTs = Number(since || 0) || 0;
    const rows = sinceTs > 0
      ? (db
          .prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND updated_at > ? ORDER BY updated_at DESC')
          .all(user.uid, sinceTs) as any[])
      : (db
          .prepare('SELECT * FROM cloud_notes WHERE user_id = ? ORDER BY updated_at DESC')
          .all(user.uid) as any[]);

    res.json({
      notes: rows.map(mapCloudNoteRow),
      serverTime: Date.now(),
    });
  });

  router.delete('/notes/:noteId', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = String(req.params.noteId || '');
    const body = req.body || {};
    const extraUrls: string[] = Array.isArray(body.attachmentUrls) ? body.attachmentUrls.map(String) : [];

    // Also inspect any stored cloud_note URIs before deleting the note row
    const cloudNote = db
      .prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?')
      .get(user.uid, noteId) as any;
    if (cloudNote) {
      for (const col of ['image_uris_json', 'drawing_uris_json', 'audio_uris_json']) {
        try {
          const parsed = JSON.parse(cloudNote[col] || '[]');
          if (Array.isArray(parsed)) extraUrls.push(...parsed.map(String));
        } catch {
          // Ignore parse issue
        }
      }
    }

    const targets = collectNoteAttachmentsForCleanup(user.uid, noteId, extraUrls);
    const cleanup = enqueueAndExecuteR2Cleanup({
      uid: user.uid,
      noteId,
      targets,
      reason: body.reason === 'trash_expired' ? 'trash_expired' : 'note_deleted',
    });

    db.prepare('DELETE FROM cloud_notes WHERE user_id = ? AND id = ?').run(user.uid, noteId);
    res.json({ ok: true, cleanup });
  });

  router.post('/notes/empty-trash', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const body = req.body || {};
    const passedNotes: Array<{ noteId: string; attachmentUrls?: string[] }> = Array.isArray(body.notes)
      ? body.notes
      : [];

    const dbTrashed = db
      .prepare('SELECT id FROM cloud_notes WHERE user_id = ? AND is_in_trash = 1')
      .all(user.uid) as Array<{ id: string }>;

    const extraUrlsMap = new Map<string, string[]>();
    for (const item of passedNotes) {
      if (item?.noteId) {
        extraUrlsMap.set(
          String(item.noteId),
          Array.isArray(item.attachmentUrls) ? item.attachmentUrls.map(String) : []
        );
      }
    }
    for (const row of dbTrashed) {
      if (!extraUrlsMap.has(row.id)) extraUrlsMap.set(row.id, []);
    }

    const reason = body.reason === 'trash_expired' ? 'trash_expired' : 'trash_emptied';
    const results = [];

    for (const [noteId, extraUrls] of extraUrlsMap.entries()) {
      const cloudNote = db
        .prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?')
        .get(user.uid, noteId) as any;
      if (cloudNote) {
        for (const col of ['image_uris_json', 'drawing_uris_json', 'audio_uris_json']) {
          try {
            const parsed = JSON.parse(cloudNote[col] || '[]');
            if (Array.isArray(parsed)) extraUrls.push(...parsed.map(String));
          } catch {
            // Ignore
          }
        }
      }
      const targets = collectNoteAttachmentsForCleanup(user.uid, noteId, extraUrls);
      const cleanup = enqueueAndExecuteR2Cleanup({
        uid: user.uid,
        noteId,
        targets,
        reason,
      });
      db.prepare('DELETE FROM cloud_notes WHERE user_id = ? AND id = ?').run(user.uid, noteId);
      results.push(cleanup);
    }

    res.json({
      ok: true,
      notesDeleted: results.length,
      totalAttachmentsDeleted: results.reduce((acc, r) => acc + r.deletedCount, 0),
      totalFailed: results.reduce((acc, r) => acc + r.failedCount, 0),
      results,
    });
  });

  router.post('/cleanup/process', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const summary = processPendingR2CleanupQueue({ uid: user.uid, forceNow: true });
    res.json({ ok: true, ...summary });
  });

  router.get('/cleanup/status', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const pending = db
      .prepare(
        `SELECT id, note_id, attachment_id, r2_object_key, reason, status, attempts, last_error, next_retry_at
         FROM r2_cleanup_queue WHERE user_id = ? AND status IN ('pending', 'retrying', 'failed') ORDER BY updated_at DESC LIMIT 100`
      )
      .all(user.uid);
    const audits = db
      .prepare(
        `SELECT id, note_id, trigger_action, expected_count, deleted_count, failed_count, verified_clean, created_at
         FROM r2_cleanup_audit WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`
      )
      .all(user.uid);
    res.json({ pending, audits });
  });

  // ==========================================
  // NOTE SHARING LINKS
  // ==========================================
  router.post('/shared', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const { noteId, accessMode, allowedEmails, noteSnapshot } = req.body || {};
    if (!noteId || !noteSnapshot) {
      res.status(400).json({ error: 'noteId and noteSnapshot are required' });
      return;
    }
    const validMode = ['restricted', 'link_readonly', 'link_edit'].includes(accessMode)
      ? accessMode
      : 'restricted';
    const cleanEmails = Array.isArray(allowedEmails)
      ? allowedEmails.map((e: any) => String(e).trim().toLowerCase()).filter(Boolean)
      : [];

    const now = Date.now();
    const existing = db
      .prepare('SELECT * FROM shared_notes WHERE owner_uid = ? AND note_id = ?')
      .get(user.uid, String(noteId)) as any;

    let shareToken = existing && !existing.is_revoked ? existing.share_token : generateToken(18);
    if (existing) {
      db.prepare(
        `UPDATE shared_notes
         SET share_token = ?, owner_name = ?, owner_email = ?, access_mode = ?, allowed_emails_json = ?, note_snapshot_json = ?, is_revoked = 0, updated_at = ?
         WHERE id = ?`
      ).run(
        shareToken,
        user.name,
        user.email,
        validMode,
        JSON.stringify(cleanEmails),
        JSON.stringify(noteSnapshot),
        now,
        existing.id
      );
    } else {
      db.prepare(
        `INSERT INTO shared_notes (id, note_id, owner_uid, owner_name, owner_email, share_token, access_mode, allowed_emails_json, note_snapshot_json, is_revoked, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        crypto.randomUUID(),
        String(noteId),
        user.uid,
        user.name,
        user.email,
        shareToken,
        validMode,
        JSON.stringify(cleanEmails),
        JSON.stringify(noteSnapshot),
        now,
        now
      );
    }

    res.json({
      shareInfo: {
        noteId: String(noteId),
        shareToken,
        accessMode: validMode,
        allowedEmails: cleanEmails,
        isRevoked: false,
        updatedAt: now,
      },
    });
  });

  router.get('/shared/by-owner', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const rows = db
      .prepare('SELECT note_id, share_token, access_mode, allowed_emails_json, is_revoked, updated_at FROM shared_notes WHERE owner_uid = ? AND is_revoked = 0')
      .all(req.firebaseUser!.uid) as any[];
    res.json({
      shares: rows.map((r) => ({
        noteId: r.note_id,
        shareToken: r.share_token,
        accessMode: r.access_mode,
        allowedEmails: JSON.parse(r.allowed_emails_json || '[]'),
        isRevoked: Boolean(r.is_revoked),
        updatedAt: r.updated_at,
      })),
    });
  });

  router.delete('/shared/:noteId', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    db.prepare(
      'UPDATE shared_notes SET is_revoked = 1, updated_at = ? WHERE owner_uid = ? AND note_id = ?'
    ).run(Date.now(), req.firebaseUser!.uid, String(req.params.noteId));
    res.json({ ok: true });
  });

  router.get('/shared/:token', optionalFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const row = db
      .prepare('SELECT * FROM shared_notes WHERE share_token = ? AND is_revoked = 0')
      .get(String(req.params.token)) as any;

    if (!row) {
      res.status(404).json({ error: 'This shared note link is invalid or has been revoked.' });
      return;
    }

    const isOwner = Boolean(req.firebaseUser && req.firebaseUser.uid === row.owner_uid);
    if (row.access_mode === 'restricted' && !isOwner) {
      if (!req.firebaseUser) {
        res.status(401).json({
          error: 'Sign in with Google to verify access to this restricted note.',
          requiresAuth: true,
        });
        return;
      }
      const allowed: string[] = JSON.parse(row.allowed_emails_json || '[]');
      if (!allowed.includes(req.firebaseUser.email.toLowerCase())) {
        res.status(403).json({
          error: 'Your Google account does not have permission to view this shared note.',
        });
        return;
      }
    }

    res.json({
      note: JSON.parse(row.note_snapshot_json),
      canEdit: isOwner || row.access_mode === 'link_edit',
      accessMode: row.access_mode,
      ownerName: row.owner_name || 'Tonygists Keep User',
    });
  });

  router.patch('/shared/:token', optionalFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const row = db
      .prepare('SELECT * FROM shared_notes WHERE share_token = ? AND is_revoked = 0')
      .get(String(req.params.token)) as any;

    if (!row) {
      res.status(404).json({ error: 'Shared note not found or revoked' });
      return;
    }
    const isOwner = Boolean(req.firebaseUser && req.firebaseUser.uid === row.owner_uid);
    if (!isOwner && row.access_mode !== 'link_edit') {
      res.status(403).json({ error: 'This shared note is read-only' });
      return;
    }

    const snapshot = JSON.parse(row.note_snapshot_json);
    const { title, content, checklist } = req.body || {};
    if (title !== undefined) snapshot.title = String(title).slice(0, 5000);
    if (content !== undefined) snapshot.content = String(content).slice(0, 200000);
    if (Array.isArray(checklist)) snapshot.checklist = checklist;
    snapshot.updatedAt = Date.now();

    db.prepare('UPDATE shared_notes SET note_snapshot_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(snapshot),
      Date.now(),
      row.id
    );

    res.json({ note: snapshot });
  });

  // ==========================================
  // TRANSLATE NOTE ROUTE (SERVER-SIDE GEMINI)
  // ==========================================
  router.post(
    '/translate',
    requireFirebaseAuth,
    rateLimit(20, 60_000),
    async (req: FirebaseAuthedRequest, res) => {
      try {
        const { title, content, checklistItems, targetLanguage } = req.body || {};
        if (!targetLanguage) {
          res.status(400).json({ error: 'targetLanguage is required' });
          return;
        }
        if (!process.env.GEMINI_API_KEY) {
          res.status(503).json({ error: 'Translation service is not configured on this server.' });
          return;
        }

        const ai = new GoogleGenAI({
          apiKey: process.env.GEMINI_API_KEY,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: JSON.stringify({
            targetLanguage,
            title: String(title || ''),
            content: String(content || ''),
            checklistItems: Array.isArray(checklistItems) ? checklistItems.map(String) : [],
          }),
          config: {
            systemInstruction:
              'Translate the provided note fields accurately into the requested targetLanguage, preserving line breaks and tone. Return JSON matching the schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                content: { type: Type.STRING },
                checklistItems: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
            },
          },
        });

        const parsed = JSON.parse((response.text || '{}').trim());
        res.json({
          title: parsed.title ?? title,
          content: parsed.content ?? content,
          checklistItems: Array.isArray(parsed.checklistItems)
            ? parsed.checklistItems
            : checklistItems,
        });
      } catch (err: any) {
        res.status(500).json({ error: err?.message || 'Translation failed' });
      }
    }
  );

  // ==========================================
  // ANDROID APP DOWNLOAD (PUBLIC & ADMIN)
  // ==========================================
  function validateHttpsDownloadUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) return { ok: false, error: 'Download URL is required.' };
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { ok: false, error: 'Enter a valid HTTPS download URL.' };
    }
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only secure HTTPS download URLs are permitted.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return { ok: false, error: 'Localhost URLs cannot be used as public Android download links.' };
    }
    return { ok: true, url: parsed.toString() };
  }

  function recordAndroidDownloadEvent(
    req: express.Request,
    cfg: any,
    statusCode: number,
    bytesServed: number
  ) {
    try {
      const ip = String(req.ip || 'unknown');
      const ua = String(req.get('user-agent') || 'unknown');
      const bucket = Math.floor(Date.now() / (30 * 60 * 1000)); // 30-min dedup window
      const dedupKey = crypto
        .createHash('sha256')
        .update(`${ip}|${ua}|${cfg.app_version}|${bucket}`)
        .digest('hex')
        .slice(0, 32);

      const cutoff = Date.now() - 30 * 60 * 1000;
      const existing = db
        .prepare('SELECT id FROM android_download_events WHERE dedup_key = ? AND downloaded_at >= ? LIMIT 1')
        .get(dedupKey, cutoff);
      if (existing) return;

      db.prepare(
        `INSERT INTO android_download_events (id, release_id, app_version, download_source, dedup_key, downloaded_at, bytes_served)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        String(cfg.id || 'active'),
        String(cfg.app_version || ''),
        String(cfg.download_source || 'url'),
        dedupKey,
        Date.now(),
        bytesServed
      );
    } catch {
      // Never break download delivery if analytics insert fails
    }
  }

  function getActiveAndroidConfigRow() {
    return db
      .prepare('SELECT * FROM android_app_config WHERE id = ?')
      .get('active') as any | undefined;
  }

  function buildAndroidAnalytics(cfg: any | undefined) {
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
    const monthAgo = now - 30 * 24 * 60 * 60 * 1000;

    const total = (db.prepare('SELECT COUNT(*) AS c FROM android_download_events').get() as any)?.c || 0;
    const today = (
      db
        .prepare('SELECT COUNT(*) AS c FROM android_download_events WHERE downloaded_at >= ?')
        .get(startOfToday.getTime()) as any
    )?.c || 0;
    const thisWeek = (
      db
        .prepare('SELECT COUNT(*) AS c FROM android_download_events WHERE downloaded_at >= ?')
        .get(weekAgo) as any
    )?.c || 0;
    const thisMonth = (
      db
        .prepare('SELECT COUNT(*) AS c FROM android_download_events WHERE downloaded_at >= ?')
        .get(monthAgo) as any
    )?.c || 0;

    let statusLabel = 'Not configured';
    if (cfg) {
      if (!cfg.is_active) statusLabel = 'Disabled';
      else if (cfg.download_source === 'apk' && cfg.r2_object_key) statusLabel = 'Active (Uploaded APK)';
      else if (cfg.download_source === 'url' && cfg.download_url) statusLabel = 'Active (HTTPS URL)';
      else statusLabel = 'Incomplete configuration';
    }

    return {
      totalDownloads: total,
      downloadsToday: today,
      downloadsThisWeek: thisWeek,
      downloadsThisMonth: thisMonth,
      activeVersion: cfg?.app_version || null,
      fileSizeBytes: cfg?.file_size_bytes || 0,
      lastUploadAt: cfg?.uploaded_at || null,
      statusLabel,
    };
  }

  function mapPublicAndroidConfig(cfg: any | undefined) {
    if (!cfg || !cfg.is_active) return null;
    const hasApk = cfg.download_source === 'apk' && Boolean(cfg.r2_object_key);
    const hasUrl = cfg.download_source === 'url' && Boolean(cfg.download_url);
    if (!hasApk && !hasUrl) return null;

    if (hasApk) {
      const apkPath = path.join(APKS_DIR, path.basename(String(cfg.r2_object_key)));
      if (!fs.existsSync(apkPath)) return null;
    }

    return {
      appName: cfg.app_name || 'Tonygists Keep',
      appVersion: cfg.app_version || '1.0.0',
      versionCode: cfg.version_code || 1,
      fileSizeBytes: cfg.file_size_bytes || 0,
      releaseDate: cfg.release_date || '',
      releaseNotes: cfg.release_notes || '',
      downloadSource: cfg.download_source as 'url' | 'apk',
      downloadEndpoint: '/api/android-app/download',
      buttonText: cfg.button_text || 'Download Tonygists Keep for Android',
      updatedAt: cfg.updated_at,
    };
  }

  router.get('/android-app', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const row = getActiveAndroidConfigRow();
    const publicCfg = mapPublicAndroidConfig(row);
    res.json({
      active: Boolean(publicCfg),
      config: publicCfg,
    });
  });

  router.get('/android-app/download', (req, res) => {
    const row = getActiveAndroidConfigRow();
    const publicCfg = mapPublicAndroidConfig(row);
    if (!row || !publicCfg) {
      res.status(404).json({ error: 'Tonygists Keep Android download is currently unavailable.' });
      return;
    }

    if (row.download_source === 'url') {
      const check = validateHttpsDownloadUrl(row.download_url);
      if (!check.ok) {
        res.status(502).json({ error: 'Configured Android download URL is invalid.' });
        return;
      }
      recordAndroidDownloadEvent(req, row, 302, 0);
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, check.url);
      return;
    }

    const safeObjectName = path.basename(String(row.r2_object_key));
    const apkPath = path.join(APKS_DIR, safeObjectName);
    if (!fs.existsSync(apkPath)) {
      res.status(404).json({ error: 'APK file could not be found on storage.' });
      return;
    }

    const stat = fs.statSync(apkPath);
    const totalSize = stat.size;
    const downloadFilename = (row.apk_filename || `Tonygists-Keep-v${row.app_version || '1.0.0'}.apk`)
      .replace(/[^a-zA-Z0-9._-]/g, '_');

    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename}"`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;
      if (Number.isNaN(start) || start >= totalSize || end >= totalSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(chunkSize));
      const stream = fs.createReadStream(apkPath, { start, end });
      stream.on('open', () => {
        if (start === 0) recordAndroidDownloadEvent(req, row, 206, chunkSize);
      });
      stream.pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    const stream = fs.createReadStream(apkPath);
    stream.on('open', () => {
      recordAndroidDownloadEvent(req, row, 200, totalSize);
    });
    stream.pipe(res);
  });

  router.get('/admin/android-app', requireAdminAuth, (_req: FirebaseAuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const row = getActiveAndroidConfigRow();
    const releases = db
      .prepare('SELECT id, app_version, version_code, file_size_bytes, download_source, apk_filename, download_url, release_notes, is_active, created_at FROM android_app_releases ORDER BY created_at DESC LIMIT 12')
      .all() as any[];

    res.json({
      config: row
        ? {
            appName: row.app_name,
            appVersion: row.app_version,
            versionCode: row.version_code,
            fileSizeBytes: row.file_size_bytes,
            releaseDate: row.release_date,
            releaseNotes: row.release_notes,
            downloadSource: row.download_source,
            downloadUrl: row.download_url,
            apkFilename: row.apk_filename,
            hasUploadedApk: Boolean(row.r2_object_key),
            buttonText: row.button_text,
            isActive: Boolean(row.is_active),
            uploadedAt: row.uploaded_at,
            updatedAt: row.updated_at,
          }
        : null,
      releases: releases.map((r) => ({
        id: r.id,
        appVersion: r.app_version,
        versionCode: r.version_code,
        fileSizeBytes: r.file_size_bytes,
        downloadSource: r.download_source,
        apkFilename: r.apk_filename,
        downloadUrl: r.download_url,
        releaseNotes: r.release_notes,
        isActive: Boolean(r.is_active),
        createdAt: r.created_at,
      })),
      analytics: buildAndroidAnalytics(row),
    });
  });

  router.put('/admin/android-app', requireAdminAuth, (req: FirebaseAuthedRequest, res) => {
    const adminUser = req.firebaseUser!;
    const body = req.body || {};
    const existing = getActiveAndroidConfigRow();

    const downloadSource = body.downloadSource === 'apk' ? 'apk' : 'url';
    const appName = String(body.appName || existing?.app_name || 'Tonygists Keep').trim().slice(0, 80) || 'Tonygists Keep';
    const appVersion = String(body.appVersion || existing?.app_version || '1.0.0').trim().slice(0, 40);
    const versionCode = Math.max(1, parseInt(String(body.versionCode ?? existing?.version_code ?? 1), 10) || 1);
    const releaseDate = String(body.releaseDate ?? existing?.release_date ?? '').trim().slice(0, 40);
    const releaseNotes = String(body.releaseNotes ?? existing?.release_notes ?? '').trim().slice(0, 5000);
    const buttonText =
      String(body.buttonText || existing?.button_text || 'Download Tonygists Keep for Android')
        .trim()
        .slice(0, 80) || 'Download Tonygists Keep for Android';
    const isActive = typeof body.isActive === 'boolean' ? body.isActive : Boolean(existing?.is_active);

    let downloadUrl = existing?.download_url || '';
    let fileSizeBytes = Number(body.fileSizeBytes ?? existing?.file_size_bytes ?? 0) || 0;

    if (downloadSource === 'url') {
      const candidateUrl = body.downloadUrl !== undefined ? String(body.downloadUrl) : downloadUrl;
      if (isActive || candidateUrl.trim()) {
        const check = validateHttpsDownloadUrl(candidateUrl);
        if (!check.ok) {
          res.status(400).json({ error: check.error });
          return;
        }
        downloadUrl = check.url;
      } else {
        downloadUrl = '';
      }
    } else {
      if (!existing?.r2_object_key) {
        res.status(400).json({ error: 'Upload an APK file before activating Uploaded APK download mode.' });
        return;
      }
      fileSizeBytes = existing.file_size_bytes;
    }

    const now = Date.now();
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO android_app_config
          (id, app_name, app_version, version_code, file_size_bytes, release_date, release_notes, download_source, download_url, r2_object_key, apk_filename, button_text, is_active, uploaded_at, updated_by, updated_at)
         VALUES ('active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           app_name = excluded.app_name,
           app_version = excluded.app_version,
           version_code = excluded.version_code,
           file_size_bytes = excluded.file_size_bytes,
           release_date = excluded.release_date,
           release_notes = excluded.release_notes,
           download_source = excluded.download_source,
           download_url = excluded.download_url,
           button_text = excluded.button_text,
           is_active = excluded.is_active,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).run(
        appName,
        appVersion,
        versionCode,
        fileSizeBytes,
        releaseDate,
        releaseNotes,
        downloadSource,
        downloadUrl,
        existing?.r2_object_key || '',
        existing?.apk_filename || '',
        buttonText,
        isActive ? 1 : 0,
        existing?.uploaded_at || null,
        adminUser.email,
        now
      );

      if (downloadSource === 'url' && downloadUrl) {
        db.prepare('UPDATE android_app_releases SET is_active = 0').run();
        db.prepare(
          `INSERT INTO android_app_releases (id, app_version, version_code, file_size_bytes, download_source, download_url, r2_object_key, apk_filename, release_notes, is_active, created_by, created_at)
           VALUES (?, ?, ?, ?, 'url', ?, '', '', ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          appVersion,
          versionCode,
          fileSizeBytes,
          downloadUrl,
          releaseNotes,
          isActive ? 1 : 0,
          adminUser.email,
          now
        );
      }
    });
    tx();

    const updated = getActiveAndroidConfigRow();
    res.json({
      ok: true,
      config: {
        appName: updated.app_name,
        appVersion: updated.app_version,
        versionCode: updated.version_code,
        fileSizeBytes: updated.file_size_bytes,
        releaseDate: updated.release_date,
        releaseNotes: updated.release_notes,
        downloadSource: updated.download_source,
        downloadUrl: updated.download_url,
        apkFilename: updated.apk_filename,
        hasUploadedApk: Boolean(updated.r2_object_key),
        buttonText: updated.button_text,
        isActive: Boolean(updated.is_active),
        uploadedAt: updated.uploaded_at,
        updatedAt: updated.updated_at,
      },
      analytics: buildAndroidAnalytics(updated),
    });
  });

  router.post(
    '/admin/android-app/upload',
    requireAdminAuth,
    express.raw({
      type: ['application/vnd.android.package-archive', 'application/octet-stream'],
      limit: '260mb',
    }),
    (req: FirebaseAuthedRequest, res) => {
      const adminUser = req.firebaseUser!;
      const bodyBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

      if (bodyBuffer.byteLength < 100) {
        res.status(400).json({ error: 'Uploaded file is empty or too small to be a valid Android APK.' });
        return;
      }

      // Android APKs are ZIP containers starting with PK\x03\x04
      const isZipMagic =
        bodyBuffer[0] === 0x50 &&
        bodyBuffer[1] === 0x4b &&
        bodyBuffer[2] === 0x03 &&
        bodyBuffer[3] === 0x04;
      if (!isZipMagic) {
        res.status(400).json({ error: 'Invalid APK binary format. Only valid Android .apk packages are accepted.' });
        return;
      }

      const rawFilename = String(req.headers['x-apk-filename'] || 'tonygists-keep.apk');
      const decodedFilename = decodeURIComponent(rawFilename);
      if (!decodedFilename.toLowerCase().endsWith('.apk')) {
        res.status(400).json({ error: 'Only .apk files can be uploaded.' });
        return;
      }

      const safeFilename = path.basename(decodedFilename).replace(/[^a-zA-Z0-9._-]/g, '_');
      const existing = getActiveAndroidConfigRow();

      const decodeHeader = (name: string, fallback: string) => {
        const val = req.headers[name];
        if (!val) return fallback;
        try {
          return decodeURIComponent(String(val));
        } catch {
          return String(val);
        }
      };

      const appName = decodeHeader('x-app-name', existing?.app_name || 'Tonygists Keep').trim().slice(0, 80) || 'Tonygists Keep';
      const appVersion = decodeHeader('x-app-version', existing?.app_version || '1.0.0').trim().slice(0, 40) || '1.0.0';
      const versionCode = Math.max(
        1,
        parseInt(decodeHeader('x-version-code', String(existing?.version_code ?? 1)), 10) || 1
      );
      const releaseDate = decodeHeader('x-release-date', new Date().toISOString().slice(0, 10)).trim().slice(0, 40);
      const releaseNotes = decodeHeader('x-release-notes', existing?.release_notes || '').trim().slice(0, 5000);
      const buttonText =
        decodeHeader('x-button-text', existing?.button_text || 'Download Tonygists Keep for Android')
          .trim()
          .slice(0, 80) || 'Download Tonygists Keep for Android';
      const isActiveHeader = decodeHeader('x-is-active', 'true');
      const isActive = isActiveHeader !== 'false';

      const newObjectKey = `apk_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.apk`;
      const newFilePath = path.join(APKS_DIR, newObjectKey);

      try {
        fs.writeFileSync(newFilePath, bodyBuffer);
      } catch (err: any) {
        res.status(500).json({ error: err?.message || 'Failed to store uploaded APK file.' });
        return;
      }

      const now = Date.now();
      const oldObjectKey = existing?.r2_object_key || '';

      try {
        const tx = db.transaction(() => {
          db.prepare(
            `INSERT INTO android_app_config
              (id, app_name, app_version, version_code, file_size_bytes, release_date, release_notes, download_source, download_url, r2_object_key, apk_filename, button_text, is_active, uploaded_at, updated_by, updated_at)
             VALUES ('active', ?, ?, ?, ?, ?, ?, 'apk', ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               app_name = excluded.app_name,
               app_version = excluded.app_version,
               version_code = excluded.version_code,
               file_size_bytes = excluded.file_size_bytes,
               release_date = excluded.release_date,
               release_notes = excluded.release_notes,
               download_source = 'apk',
               r2_object_key = excluded.r2_object_key,
               apk_filename = excluded.apk_filename,
               button_text = excluded.button_text,
               is_active = excluded.is_active,
               uploaded_at = excluded.uploaded_at,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          ).run(
            appName,
            appVersion,
            versionCode,
            bodyBuffer.byteLength,
            releaseDate,
            releaseNotes,
            existing?.download_url || '',
            newObjectKey,
            safeFilename,
            buttonText,
            isActive ? 1 : 0,
            now,
            adminUser.email,
            now
          );

          db.prepare('UPDATE android_app_releases SET is_active = 0').run();
          db.prepare(
            `INSERT INTO android_app_releases (id, app_version, version_code, file_size_bytes, download_source, download_url, r2_object_key, apk_filename, release_notes, is_active, created_by, created_at)
             VALUES (?, ?, ?, ?, 'apk', '', ?, ?, ?, ?, ?, ?)`
          ).run(
            crypto.randomUUID(),
            appVersion,
            versionCode,
            bodyBuffer.byteLength,
            newObjectKey,
            safeFilename,
            releaseNotes,
            isActive ? 1 : 0,
            adminUser.email,
            now
          );
        });
        tx();
      } catch (err: any) {
        // Roll back newly written APK if DB transaction failed
        try {
          if (fs.existsSync(newFilePath)) fs.unlinkSync(newFilePath);
        } catch {
          // Ignore cleanup error
        }
        res.status(500).json({ error: err?.message || 'Failed to save APK release metadata.' });
        return;
      }

      // Only remove previous APK file AFTER new upload + DB update succeeded
      if (oldObjectKey && oldObjectKey !== newObjectKey) {
        const oldPath = path.join(APKS_DIR, path.basename(oldObjectKey));
        if (fs.existsSync(oldPath)) {
          try {
            fs.unlinkSync(oldPath);
          } catch {
            // Non-fatal
          }
        }
      }

      const updated = getActiveAndroidConfigRow();
      res.status(201).json({
        ok: true,
        config: {
          appName: updated.app_name,
          appVersion: updated.app_version,
          versionCode: updated.version_code,
          fileSizeBytes: updated.file_size_bytes,
          releaseDate: updated.release_date,
          releaseNotes: updated.release_notes,
          downloadSource: updated.download_source,
          downloadUrl: updated.download_url,
          apkFilename: updated.apk_filename,
          hasUploadedApk: Boolean(updated.r2_object_key),
          buttonText: updated.button_text,
          isActive: Boolean(updated.is_active),
          uploadedAt: updated.uploaded_at,
          updatedAt: updated.updated_at,
        },
        analytics: buildAndroidAnalytics(updated),
      });
    }
  );

  router.delete('/admin/android-app', requireAdminAuth, (req: FirebaseAuthedRequest, res) => {
    const adminUser = req.firebaseUser!;
    const existing = getActiveAndroidConfigRow();
    if (!existing) {
      res.json({ ok: true });
      return;
    }

    const oldObjectKey = existing.r2_object_key || '';
    const now = Date.now();
    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE android_app_config
         SET is_active = 0, r2_object_key = '', apk_filename = '', download_url = '', file_size_bytes = 0, updated_by = ?, updated_at = ?
         WHERE id = 'active'`
      ).run(adminUser.email, now);
      db.prepare('UPDATE android_app_releases SET is_active = 0').run();
    });
    tx();

    if (oldObjectKey) {
      const oldPath = path.join(APKS_DIR, path.basename(oldObjectKey));
      if (fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // Non-fatal
        }
      }
    }

    res.json({ ok: true });
  });

  return router;
}
