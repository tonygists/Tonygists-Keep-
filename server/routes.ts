import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  optionalFirebaseAuth,
  rateLimit,
  requireFirebaseAuth,
  type FirebaseAuthedRequest,
} from './auth';
import { generateToken, signMediaKey, verifyMediaSignature } from './crypto';
import { db, getOrCreateUserPreferences, UPLOADS_DIR } from './db';

export function createApiRouter() {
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
    const storageRow = db
      .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media_objects WHERE uid = ?')
      .get(user.uid) as { total: number };

    res.json({
      preferences: prefs,
      storageBytes: storageRow?.total || 0,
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
  // ==========================================
  router.post('/media', requireFirebaseAuth, rateLimit(60, 60_000), (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const { noteId, kind, filename, mimeType, base64Data } = req.body || {};

    if (!noteId || !base64Data || !mimeType) {
      res.status(400).json({ error: 'noteId, mimeType, and base64Data are required' });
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
    const mediaId = crypto.randomUUID();
    const safeFilename = path.basename(String(filename || 'attachment')).slice(0, 140);
    const ext =
      mimeType === 'image/png'
        ? 'png'
        : mimeType === 'image/jpeg'
          ? 'jpg'
          : mimeType === 'image/webp'
            ? 'webp'
            : mimeType.includes('webm')
              ? 'webm'
              : mimeType.includes('mp4') || mimeType.includes('m4a')
                ? 'm4a'
                : mimeType.includes('ogg')
                  ? 'ogg'
                  : mimeType.includes('wav')
                    ? 'wav'
                    : 'bin';

    const storedFilename = `${mediaId}.${ext}`;
    const userDir = path.join(UPLOADS_DIR, user.uid);
    if (!fs.existsSync(userDir)) fs.mkdirSync(userDir, { recursive: true });
    const storageKey = `${user.uid}/${storedFilename}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, storageKey), buffer);

    const now = Date.now();
    db.prepare(
      `INSERT INTO media_objects (id, uid, note_id, kind, filename, mime_type, size_bytes, storage_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      mediaId,
      user.uid,
      String(noteId),
      safeKind,
      safeFilename,
      String(mimeType),
      buffer.byteLength,
      storageKey,
      now
    );

    const sig = signMediaKey(user.uid, storedFilename);
    const configuredAppUrl = process.env.APP_URL?.replace(/\/$/, '');
    const reqOrigin = `${req.protocol}://${req.get('host')}`;
    const baseOrigin =
      configuredAppUrl && !configuredAppUrl.includes('MY_APP_URL')
        ? configuredAppUrl
        : reqOrigin;
    const url = `${baseOrigin}/api/media/${encodeURIComponent(user.uid)}/${encodeURIComponent(storedFilename)}?sig=${encodeURIComponent(sig)}`;

    res.status(201).json({
      id: mediaId,
      url,
      filename: safeFilename,
      mimeType: String(mimeType),
      sizeBytes: buffer.byteLength,
    });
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
        : filename.endsWith('.jpg')
          ? 'image/jpeg'
          : filename.endsWith('.webm')
            ? 'audio/webm'
            : filename.endsWith('.m4a')
              ? 'audio/mp4'
              : 'application/octet-stream');

    res.setHeader('Content-Type', mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(mediaRow?.filename || filename)}"`
    );
    res.setHeader('Cache-Control', 'private, max-age=86400');
    fs.createReadStream(filePath).pipe(res);
  });

  router.delete('/media', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const mediaUrl = String(req.body?.url || '');
    const match = mediaUrl.match(/\/api\/media\/([^/]+)\/([^/?#]+)/);
    if (!match) {
      res.json({ ok: true });
      return;
    }
    const uid = decodeURIComponent(match[1]);
    const filename = path.basename(decodeURIComponent(match[2]));
    if (uid !== user.uid) {
      res.status(403).json({ error: 'Cannot delete media owned by another user' });
      return;
    }
    const storageKey = `${uid}/${filename}`;
    const filePath = path.join(UPLOADS_DIR, storageKey);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore cleanup failure
      }
    }
    db.prepare('DELETE FROM media_objects WHERE storage_key = ? AND uid = ?').run(storageKey, user.uid);
    res.json({ ok: true });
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

  return router;
}
