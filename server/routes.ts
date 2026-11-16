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
import { db, getOrCreateUserPreferences, UPLOADS_DIR, PROMOS_DIR } from './db';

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
    const normalizedMime = String(mimeType).split(';')[0].trim().toLowerCase();
    const nameExt = path.extname(safeFilename).replace(/^\./, '').toLowerCase();
    const ext =
      normalizedMime === 'image/png'
        ? 'png'
        : normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg'
          ? 'jpg'
          : normalizedMime === 'image/webp'
            ? 'webp'
            : normalizedMime === 'image/gif'
              ? 'gif'
              : normalizedMime === 'image/svg+xml'
                ? 'svg'
                : normalizedMime.includes('heic') || normalizedMime.includes('heif')
                  ? 'heic'
                  : normalizedMime.includes('mpeg') || normalizedMime.includes('mp3')
                    ? 'mp3'
                    : normalizedMime.includes('webm')
                      ? 'webm'
                      : normalizedMime.includes('mp4') || normalizedMime.includes('m4a') || normalizedMime.includes('aac')
                        ? 'm4a'
                        : normalizedMime.includes('ogg')
                          ? 'ogg'
                          : normalizedMime.includes('wav')
                            ? 'wav'
                            : normalizedMime.includes('flac')
                              ? 'flac'
                              : /^[a-z0-9]{2,5}$/.test(nameExt)
                                ? nameExt
                                : safeKind === 'audio'
                                  ? 'mp3'
                                  : 'png';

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
      normalizedMime || String(mimeType),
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
      thumbnailUrl: url,
      filename: safeFilename,
      mimeType: normalizedMime || String(mimeType),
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
        : filename.endsWith('.jpg') || filename.endsWith('.jpeg')
          ? 'image/jpeg'
          : filename.endsWith('.webp')
            ? 'image/webp'
            : filename.endsWith('.gif')
              ? 'image/gif'
              : filename.endsWith('.svg')
                ? 'image/svg+xml'
                : filename.endsWith('.mp3')
                  ? 'audio/mpeg'
                  : filename.endsWith('.webm')
                    ? 'audio/webm'
                    : filename.endsWith('.m4a')
                      ? 'audio/mp4'
                      : filename.endsWith('.ogg')
                        ? 'audio/ogg'
                        : filename.endsWith('.wav')
                          ? 'audio/wav'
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

  // ==========================================
  // ANDROID APP DOWNLOAD & ADMIN MANAGEMENT
  // ==========================================
  function requireAdmin(
    req: FirebaseAuthedRequest,
    res: express.Response,
    next: express.NextFunction
  ) {
    const user = req.firebaseUser;
    if (!user || (user.email || '').toLowerCase() !== 'tonygists@gmail.com') {
      res.status(403).json({ error: 'Administrator access required (tonygists@gmail.com)' });
      return;
    }
    next();
  }

  const APK_STORAGE_DIR = path.join(path.resolve(process.cwd(), 'data'), 'apks');
  if (!fs.existsSync(APK_STORAGE_DIR)) fs.mkdirSync(APK_STORAGE_DIR, { recursive: true });

  function getLatestApkRow() {
    return db
      .prepare('SELECT * FROM apk_releases ORDER BY updated_at DESC LIMIT 1')
      .get() as any;
  }

  function formatPublicApk(row: any) {
    if (!row) return null;
    return {
      appName: row.app_name,
      version: row.version,
      versionCode: row.version_code,
      fileSize: row.file_size,
      releaseDate: row.release_date,
      releaseNotes: row.release_notes,
      sourceType: row.source_type,
      downloadUrl: row.source_type === 'url' ? row.download_url : '/api/download/apk',
      buttonText: row.button_text,
      isActive: Boolean(row.is_active),
      filename: row.filename,
    };
  }

  function formatAdminApk(row: any) {
    if (!row) return null;
    return {
      appName: row.app_name,
      version: row.version,
      versionCode: row.version_code,
      fileSize: row.file_size,
      releaseDate: row.release_date,
      releaseNotes: row.release_notes,
      sourceType: row.source_type,
      downloadUrl: row.download_url,
      buttonText: row.button_text,
      isActive: Boolean(row.is_active),
      filename: row.filename,
      hasUploadedFile: Boolean(row.storage_key),
      downloadsCount: row.downloads_count,
      downloadsToday: row.downloads_today,
      downloadsWeek: row.downloads_week,
      downloadsMonth: row.downloads_month,
      updatedAt: row.updated_at,
    };
  }

  const handleGetPublicApk = (_req: express.Request, res: express.Response) => {
    const row = db
      .prepare('SELECT * FROM apk_releases WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1')
      .get() as any;
    if (!row) {
      res.json({ release: null, active: false, config: null });
      return;
    }
    const release = formatPublicApk(row);
    res.json({ release, active: Boolean(row.is_active), config: release });
  };

  router.get('/public/apk', handleGetPublicApk);
  router.get('/android-app', handleGetPublicApk);

  const handleGetAdminApk = (_req: express.Request, res: express.Response) => {
    const row = getLatestApkRow();
    res.json({ release: formatAdminApk(row) });
  };

  router.get('/admin/apk', requireFirebaseAuth, requireAdmin, handleGetAdminApk);
  router.get('/admin/android-app', requireFirebaseAuth, requireAdmin, handleGetAdminApk);

  const handleSaveAdminApk = (req: express.Request, res: express.Response) => {
    const body = req.body || {};
    const appName = String(body.appName || 'Tonygists Keep').trim();
    const version = String(body.version || body.appVersion || '1.0.0').trim();
    const versionCode = Number(body.versionCode) || 1;
    const releaseDate = String(body.releaseDate || new Date().toISOString().slice(0, 10)).trim();
    const releaseNotes = String(body.releaseNotes || '');
    const sourceType: 'url' | 'upload' =
      (body.sourceType || body.downloadSource) === 'upload' ? 'upload' : 'url';
    const rawDownloadUrl = String(body.downloadUrl || '').trim();
    const buttonText = String(body.buttonText || 'Download Tonygists Keep for Android').trim();
    const isActive = body.isActive !== false;
    const apkBase64 = body.apkBase64;
    const filename = body.filename;

    const existing = getLatestApkRow();
    const now = Date.now();
    const releaseId = existing?.id || crypto.randomUUID();

    let storageKey = existing?.storage_key || '';
    let finalFilename = String(filename || existing?.filename || 'TonygistsKeep.apk');
    let fileSize = Number(body.fileSize ?? body.fileSizeBytes ?? existing?.file_size ?? 0) || 0;

    if (sourceType === 'upload' && apkBase64) {
      const cleanB64 = String(apkBase64).includes(',')
        ? String(apkBase64).split(',')[1]
        : String(apkBase64);
      const buffer = Buffer.from(cleanB64, 'base64');
      if (buffer.byteLength === 0) {
        res.status(400).json({ error: 'Uploaded APK file is empty' });
        return;
      }
      if (buffer.byteLength > 100 * 1024 * 1024) {
        res.status(413).json({ error: 'APK exceeds 100 MB limit' });
        return;
      }
      fileSize = buffer.byteLength;
      finalFilename = path.basename(finalFilename).slice(0, 160) || 'TonygistsKeep.apk';
      storageKey = `${Date.now()}_${finalFilename}`;
      fs.writeFileSync(path.join(APK_STORAGE_DIR, storageKey), buffer);
    } else if (sourceType === 'upload') {
      if (!storageKey || !fs.existsSync(path.join(APK_STORAGE_DIR, storageKey))) {
        res.status(400).json({ error: 'Please select and upload an Android .apk file first' });
        return;
      }
    } else if (sourceType === 'url') {
      if (!rawDownloadUrl) {
        res.status(400).json({ error: 'Download URL is required when using URL source type' });
        return;
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawDownloadUrl);
      } catch {
        res.status(400).json({ error: 'Please enter a valid download URL (e.g. https://...)' });
        return;
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        res.status(400).json({ error: 'Download URL must start with https:// or http://' });
        return;
      }
      if (!fileSize) {
        fileSize = 14 * 1024 * 1024;
      }
    }

    if (existing) {
      db.prepare('UPDATE apk_releases SET is_active = 0 WHERE id != ?').run(existing.id);
      db.prepare(
        `UPDATE apk_releases
         SET app_name = ?, version = ?, version_code = ?, file_size = ?, release_date = ?, release_notes = ?,
             source_type = ?, download_url = ?, button_text = ?, is_active = ?, storage_key = ?, filename = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        appName || 'Tonygists Keep',
        version || '1.0.0',
        versionCode,
        fileSize,
        releaseDate,
        releaseNotes,
        sourceType,
        rawDownloadUrl,
        buttonText || 'Download Tonygists Keep for Android',
        isActive ? 1 : 0,
        storageKey,
        finalFilename,
        now,
        existing.id
      );
    } else {
      db.prepare('UPDATE apk_releases SET is_active = 0').run();
      db.prepare(
        `INSERT INTO apk_releases (id, app_name, version, version_code, file_size, release_date, release_notes, source_type, download_url, button_text, is_active, storage_key, filename, downloads_count, downloads_today, downloads_week, downloads_month, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)`
      ).run(
        releaseId,
        appName || 'Tonygists Keep',
        version || '1.0.0',
        versionCode,
        fileSize,
        releaseDate,
        releaseNotes,
        sourceType,
        rawDownloadUrl,
        buttonText || 'Download Tonygists Keep for Android',
        isActive ? 1 : 0,
        storageKey,
        finalFilename,
        now
      );
    }

    const updatedRow = getLatestApkRow();
    res.json({ ok: true, releaseId, release: formatAdminApk(updatedRow) });
  };

  router.post('/admin/apk', requireFirebaseAuth, requireAdmin, handleSaveAdminApk);
  router.put('/admin/apk', requireFirebaseAuth, requireAdmin, handleSaveAdminApk);
  router.patch('/admin/apk', requireFirebaseAuth, requireAdmin, handleSaveAdminApk);
  router.post('/admin/android-app', requireFirebaseAuth, requireAdmin, handleSaveAdminApk);
  router.put('/admin/android-app', requireFirebaseAuth, requireAdmin, handleSaveAdminApk);
  router.patch('/admin/android-app', requireFirebaseAuth, requireAdmin, handleSaveAdminApk);

  const handleUploadAdminApk = (req: express.Request, res: express.Response) => {
    const buffer = req.body as Buffer;
    if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
      res.status(400).json({ error: 'Uploaded APK binary payload is empty' });
      return;
    }
    if (buffer.byteLength > 100 * 1024 * 1024) {
      res.status(413).json({ error: 'APK file exceeds 100 MB limit' });
      return;
    }

    const decodeHeader = (name: string, fallback = '') => {
      const val = req.headers[name];
      if (!val) return fallback;
      try {
        return decodeURIComponent(String(val));
      } catch {
        return String(val);
      }
    };

    const rawName = decodeHeader('x-apk-filename', 'TonygistsKeep.apk');
    const finalFilename = path.basename(rawName).slice(0, 160) || 'TonygistsKeep.apk';
    if (!finalFilename.toLowerCase().endsWith('.apk')) {
      res.status(400).json({ error: 'Only .apk Android package files are allowed' });
      return;
    }

    const existing = getLatestApkRow();
    const now = Date.now();
    const releaseId = existing?.id || crypto.randomUUID();
    const storageKey = `${now}_${finalFilename}`;
    fs.writeFileSync(path.join(APK_STORAGE_DIR, storageKey), buffer);

    const appName = decodeHeader('x-app-name', existing?.app_name || 'Tonygists Keep').trim();
    const version = decodeHeader('x-app-version', existing?.version || '1.0.0').trim();
    const versionCode = Number(decodeHeader('x-version-code', String(existing?.version_code || 1))) || 1;
    const releaseDate = decodeHeader(
      'x-release-date',
      existing?.release_date || new Date().toISOString().slice(0, 10)
    ).trim();
    const releaseNotes = decodeHeader('x-release-notes', existing?.release_notes || '');
    const buttonText = decodeHeader(
      'x-button-text',
      existing?.button_text || 'Download Tonygists Keep for Android'
    ).trim();
    const isActiveHeader = decodeHeader('x-is-active', 'true');
    const isActive = isActiveHeader !== 'false' && isActiveHeader !== '0';

    if (existing) {
      db.prepare('UPDATE apk_releases SET is_active = 0 WHERE id != ?').run(existing.id);
      db.prepare(
        `UPDATE apk_releases
         SET app_name = ?, version = ?, version_code = ?, file_size = ?, release_date = ?, release_notes = ?,
             source_type = 'upload', button_text = ?, is_active = ?, storage_key = ?, filename = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        appName || 'Tonygists Keep',
        version || '1.0.0',
        versionCode,
        buffer.byteLength,
        releaseDate,
        releaseNotes,
        buttonText || 'Download Tonygists Keep for Android',
        isActive ? 1 : 0,
        storageKey,
        finalFilename,
        now,
        existing.id
      );
    } else {
      db.prepare('UPDATE apk_releases SET is_active = 0').run();
      db.prepare(
        `INSERT INTO apk_releases (id, app_name, version, version_code, file_size, release_date, release_notes, source_type, download_url, button_text, is_active, storage_key, filename, downloads_count, downloads_today, downloads_week, downloads_month, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'upload', '', ?, ?, ?, ?, 0, 0, 0, 0, ?)`
      ).run(
        releaseId,
        appName || 'Tonygists Keep',
        version || '1.0.0',
        versionCode,
        buffer.byteLength,
        releaseDate,
        releaseNotes,
        buttonText || 'Download Tonygists Keep for Android',
        isActive ? 1 : 0,
        storageKey,
        finalFilename,
        now
      );
    }

    const updatedRow = getLatestApkRow();
    res.json({ ok: true, releaseId, release: formatAdminApk(updatedRow) });
  };

  router.post(
    '/admin/apk/upload',
    requireFirebaseAuth,
    requireAdmin,
    express.raw({ type: '*/*', limit: '105mb' }),
    handleUploadAdminApk
  );
  router.post(
    '/admin/android-app/upload',
    requireFirebaseAuth,
    requireAdmin,
    express.raw({ type: '*/*', limit: '105mb' }),
    handleUploadAdminApk
  );

  const handleDownloadApk = (_req: express.Request, res: express.Response) => {
    const row = db
      .prepare('SELECT * FROM apk_releases WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1')
      .get() as any;
    if (!row) {
      res.status(404).json({ error: 'No active Android APK release is currently configured' });
      return;
    }

    db.prepare(
      'UPDATE apk_releases SET downloads_count = downloads_count + 1, downloads_today = downloads_today + 1, downloads_week = downloads_week + 1, downloads_month = downloads_month + 1 WHERE id = ?'
    ).run(row.id);

    if (row.source_type === 'url' && row.download_url) {
      res.redirect(row.download_url);
      return;
    }

    if (row.source_type === 'upload' && row.storage_key) {
      const filePath = path.join(APK_STORAGE_DIR, row.storage_key);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'APK binary file not found on server storage' });
        return;
      }
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${encodeURIComponent(row.filename || 'TonygistsKeep.apk')}"`
      );
      res.setHeader('Cache-Control', 'public, max-age=3600');
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    res.status(404).json({ error: 'APK download is not properly configured' });
  };

  router.get('/download/apk', handleDownloadApk);
  router.get('/android-app/download', handleDownloadApk);

  const handleDeleteAdminApk = (_req: express.Request, res: express.Response) => {
    db.prepare("UPDATE apk_releases SET is_active = 0, download_url = '', storage_key = '', updated_at = ?").run(
      Date.now()
    );
    res.json({ ok: true });
  };
  router.delete('/admin/apk', requireFirebaseAuth, requireAdmin, handleDeleteAdminApk);
  router.delete('/admin/android-app', requireFirebaseAuth, requireAdmin, handleDeleteAdminApk);

  // ==========================================
  // HOMEPAGE PROMOTIONS / APP PROMOTION SYSTEM
  // ==========================================
  function getLatestPromotionRow() {
    let row = db.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").get() as any;
    if (!row) {
      const now = Date.now();
      db.prepare(`
        INSERT OR IGNORE INTO homepage_promotions (id, title, description, button_text, download_url, banner_image_url, badge_text, is_active, clicks_count, updated_by, updated_at)
        VALUES ('active', 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!', 'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.', 'DOWNLOAD NOW', 'https://appstore.tonygists.name.ng/app/keep', '', 'OFFICIAL ANDROID APP', 1, 0, 'tonygists@gmail.com', ?)
      `).run(now);
      row = db.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").get() as any;
    }
    return row;
  }

  function formatPromotion(row: any) {
    if (!row) return null;
    return {
      id: row.id || 'active',
      title: row.title || 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!',
      description: row.description || 'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.',
      buttonText: row.button_text || 'DOWNLOAD NOW',
      downloadUrl: row.download_url || 'https://appstore.tonygists.name.ng/app/keep',
      bannerImageUrl: row.banner_image_url || '',
      badgeText: row.badge_text || 'OFFICIAL ANDROID APP',
      isActive: Boolean(row.is_active),
      clicksCount: Number(row.clicks_count) || 0,
      updatedBy: row.updated_by || '',
      updatedAt: Number(row.updated_at) || Date.now(),
    };
  }

  router.get('/public/promotion', (_req, res) => {
    const row = getLatestPromotionRow();
    const promo = formatPromotion(row);
    if (!promo || !promo.isActive) {
      res.json({ promotion: null, active: false, config: promo });
      return;
    }
    res.json({ promotion: promo, active: true, config: promo });
  });

  router.get('/admin/promotion', requireFirebaseAuth, requireAdmin, (_req, res) => {
    const row = getLatestPromotionRow();
    res.json({ promotion: formatPromotion(row) });
  });

  const handleSavePromotion = (req: express.Request, res: express.Response) => {
    const body = req.body || {};
    const title = String(body.title || 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!').trim().slice(0, 200);
    const description = String(
      body.description ||
        'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.'
    )
      .trim()
      .slice(0, 2000);
    const buttonText = String(body.buttonText || 'DOWNLOAD NOW').trim().slice(0, 100);
    const rawDownloadUrl = String(body.downloadUrl || 'https://appstore.tonygists.name.ng/app/keep').trim();
    const bannerImageUrl = String(body.bannerImageUrl || '').trim();
    const badgeText = String(body.badgeText || 'OFFICIAL ANDROID APP').trim().slice(0, 100);
    const isActive = body.isActive !== false && body.isActive !== 0 && body.isActive !== 'false';

    let validUrl = rawDownloadUrl;
    if (!validUrl) {
      validUrl = 'https://appstore.tonygists.name.ng/app/keep';
    } else {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(validUrl);
      } catch {
        res.status(400).json({ error: 'Please enter a valid download URL (e.g. https://...)' });
        return;
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        res.status(400).json({ error: 'Download URL must start with https:// or http://' });
        return;
      }
    }

    const now = Date.now();
    const existing = getLatestPromotionRow();
    const adminEmail = (req as any).firebaseUser?.email || 'tonygists@gmail.com';

    if (existing) {
      db.prepare(`
        UPDATE homepage_promotions
        SET title = ?, description = ?, button_text = ?, download_url = ?, banner_image_url = ?, badge_text = ?, is_active = ?, updated_by = ?, updated_at = ?
        WHERE id = 'active'
      `).run(
        title,
        description,
        buttonText,
        validUrl,
        bannerImageUrl,
        badgeText,
        isActive ? 1 : 0,
        adminEmail,
        now
      );
    } else {
      db.prepare(`
        INSERT INTO homepage_promotions (id, title, description, button_text, download_url, banner_image_url, badge_text, is_active, clicks_count, updated_by, updated_at)
        VALUES ('active', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        title,
        description,
        buttonText,
        validUrl,
        bannerImageUrl,
        badgeText,
        isActive ? 1 : 0,
        adminEmail,
        now
      );
    }

    const updatedRow = getLatestPromotionRow();
    res.json({ ok: true, promotion: formatPromotion(updatedRow) });
  };

  router.post('/admin/promotion', requireFirebaseAuth, requireAdmin, handleSavePromotion);
  router.put('/admin/promotion', requireFirebaseAuth, requireAdmin, handleSavePromotion);
  router.patch('/admin/promotion', requireFirebaseAuth, requireAdmin, handleSavePromotion);

  router.post('/admin/promotion/upload', requireFirebaseAuth, requireAdmin, (req: FirebaseAuthedRequest, res) => {
    const { base64Data, filename } = req.body || {};
    if (!base64Data) {
      res.status(400).json({ error: 'base64Data is required' });
      return;
    }
    const cleanB64 = String(base64Data).includes(',')
      ? String(base64Data).split(',')[1]
      : String(base64Data);
    const buffer = Buffer.from(cleanB64, 'base64');
    if (buffer.byteLength === 0) {
      res.status(400).json({ error: 'Uploaded image file is empty' });
      return;
    }
    if (buffer.byteLength > 15 * 1024 * 1024) {
      res.status(413).json({ error: 'Image exceeds 15 MB limit' });
      return;
    }

    const safeFilename = path.basename(String(filename || 'promo-banner.png')).slice(0, 100);
    const ext = path.extname(safeFilename).replace(/^\./, '').toLowerCase() || 'png';
    const storedName = `promo_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.${ext}`;
    fs.writeFileSync(path.join(PROMOS_DIR, storedName), buffer);

    const imageUrl = `/api/promotions/image/${encodeURIComponent(storedName)}`;
    res.json({ ok: true, imageUrl });
  });

  router.get('/promotions/image/:filename', (req, res) => {
    const filename = path.basename(String(req.params.filename || ''));
    const filePath = path.join(PROMOS_DIR, filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Promotion image not found' });
      return;
    }
    const ext = path.extname(filename).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.gif'
              ? 'image/gif'
              : 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(filePath).pipe(res);
  });

  router.get('/promotions/click', (_req, res) => {
    const row = getLatestPromotionRow();
    db.prepare("UPDATE homepage_promotions SET clicks_count = clicks_count + 1 WHERE id = 'active'").run();
    const targetUrl = row?.download_url || 'https://appstore.tonygists.name.ng/app/keep';
    res.redirect(targetUrl);
  });

  return router;
}
