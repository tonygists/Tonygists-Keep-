import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  extractBearerToken,
  extractKeepSessionHeader,
  optionalFirebaseAuth,
  rateLimit,
  requireFirebaseAuth,
  verifyAuthTokenAndSession,
  verifyFirebaseIdTokenRaw,
  type FirebaseAuthedRequest,
} from './auth';
import {
  createOrResumeSessionForUser,
  getOrCreateUserSessionState,
  isServerSessionJwt,
  refreshServerSession,
  registerSessionSseClient,
  revokeAllSessionsForUid,
  SESSION_REVOKED_CODE,
  SessionRevokedError,
  verifyServerSessionSignatureOnly,
} from './sessionManager';
import { generateToken, signMediaKey, verifyMediaSignature } from './crypto';
import { db, getOrCreateUserPreferences, UPLOADS_DIR, PROMOS_DIR } from './db';
import {
  buildR2PublicUrl,
  getR2Object,
  getR2PublicBaseUrl,
  headR2Object,
  isR2S3Configured,
  putR2ObjectAndVerify,
} from './r2Client';
import {
  collectNoteAttachmentsForCleanup,
  enqueueAndExecuteR2Cleanup,
  processPendingR2CleanupQueue,
} from './r2Cleanup';
import {
  cancelPaystackSubscription,
  extractAdminSessionToken,
  getPaystackPublicKey,
  getPaystackSecretKey,
  handlePaystackWebhookEvent,
  initializePaystackCheckout,
  PREMIUM_PRICE_NGN,
  resolveUserAccess,
  restoreBillingSubscription,
  revokeAdminPinSession,
  verifyAndIssueAdminPinSession,
  verifyPaystackReference,
  verifyPaystackWebhookSignature,
} from './billing';

export function createApiRouter() {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  // ==========================================
  // AUTHORITATIVE SESSION & GLOBAL SIGN-OUT ENDPOINTS
  // ==========================================
  router.post(
    '/auth/session',
    rateLimit(30, 60_000),
    async (req: express.Request, res: express.Response) => {
      const bearer = extractBearerToken(req);
      if (!bearer) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      const mode = req.body?.mode === 'login' ? 'login' : 'resume';
      const existingSessionToken =
        extractKeepSessionHeader(req) ||
        (typeof req.body?.existingSessionToken === 'string'
          ? req.body.existingSessionToken.trim()
          : '');
      const deviceLabel = String(req.body?.deviceLabel || 'web').slice(0, 80);

      try {
        const rawFb = await verifyFirebaseIdTokenRaw(bearer);
        const issued = await createOrResumeSessionForUser({
          user: rawFb.identity,
          firebasePayload: rawFb.payload,
          mode,
          existingSessionToken: existingSessionToken || undefined,
          deviceLabel,
          ipAddress: req.ip || '',
          userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
        });
        res.json({
          ok: true,
          ...issued,
          user: rawFb.identity,
        });
      } catch (err: any) {
        if (err instanceof SessionRevokedError || err?.code === SESSION_REVOKED_CODE) {
          res.status(401).json({
            error: err?.message || 'Your session has been signed out across all devices.',
            code: SESSION_REVOKED_CODE,
          });
          return;
        }
        res.status(401).json({ error: err?.message || 'Unable to establish session' });
      }
    }
  );

  router.post(
    '/auth/refresh',
    rateLimit(30, 60_000),
    async (req: express.Request, res: express.Response) => {
      const refreshToken = String(req.body?.refreshToken || '').trim();
      const bearer = extractBearerToken(req);
      let userFallback:
        | { email?: string; emailVerified?: boolean; name?: string; avatarUrl?: string }
        | undefined;
      if (bearer && !isServerSessionJwt(bearer)) {
        try {
          const rawFb = await verifyFirebaseIdTokenRaw(bearer);
          userFallback = {
            email: rawFb.identity.email,
            emailVerified: rawFb.identity.emailVerified,
            name: rawFb.identity.name,
            avatarUrl: rawFb.identity.avatarUrl,
          };
        } catch {
          // Ignore optional fallback metadata
        }
      }

      try {
        const rotated = await refreshServerSession({ refreshToken, userFallback });
        res.json({ ok: true, ...rotated });
      } catch (err: any) {
        if (err instanceof SessionRevokedError || err?.code === SESSION_REVOKED_CODE) {
          res.status(401).json({
            error: err?.message || 'Your session has been revoked across all devices.',
            code: SESSION_REVOKED_CODE,
          });
          return;
        }
        res.status(401).json({ error: err?.message || 'Unable to refresh session' });
      }
    }
  );

  router.get('/auth/session-status', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const state = getOrCreateUserSessionState(user.uid);
    res.json({
      ok: true,
      uid: user.uid,
      sessionId: req.authSession?.sessionId || null,
      sessionVersion: state.session_version,
      revokedBeforeMs: state.revoked_before_ms,
    });
  });

  router.post('/auth/logout-all', async (req: express.Request, res: express.Response) => {
    const bearer = extractBearerToken(req);
    const keepSess = extractKeepSessionHeader(req);
    if (!bearer && !keepSess) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    let uid = '';
    let sessionId: string | undefined;

    for (const candidate of [keepSess, bearer]) {
      if (!candidate) continue;
      try {
        if (isServerSessionJwt(candidate)) {
          const verified = await verifyServerSessionSignatureOnly(candidate);
          uid = verified.uid;
          sessionId = verified.sessionId;
          break;
        } else {
          const rawFb = await verifyFirebaseIdTokenRaw(candidate);
          uid = rawFb.identity.uid;
          break;
        }
      } catch {
        // Try next candidate
      }
    }

    if (!uid) {
      res.status(401).json({ error: 'Invalid authentication token' });
      return;
    }

    const reason = String(req.body?.reason || 'user_sign_out').slice(0, 120);
    const result = revokeAllSessionsForUid({
      uid,
      reason,
      initiatorSessionId: sessionId,
    });

    res.json({
      ok: true,
      revoked: true,
      ...result,
    });
  });

  router.get('/auth/session-stream', async (req: express.Request, res: express.Response) => {
    const querySessionToken =
      typeof req.query?.sessionToken === 'string' ? req.query.sessionToken.trim() : '';
    const queryToken = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    const queryFirebaseToken =
      typeof req.query?.firebaseToken === 'string' ? req.query.firebaseToken.trim() : '';

    const primaryToken =
      extractBearerToken(req) || queryFirebaseToken || queryToken || querySessionToken;
    const secondarySession =
      extractKeepSessionHeader(req) || (queryFirebaseToken ? querySessionToken : querySessionToken && queryToken ? querySessionToken : undefined);

    if (!primaryToken) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    let ctx;
    try {
      ctx = await verifyAuthTokenAndSession(primaryToken, secondarySession);
    } catch (err: any) {
      if (err instanceof SessionRevokedError || err?.code === SESSION_REVOKED_CODE) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        res.write(
          `event: session_revoked\ndata: ${JSON.stringify({
            type: 'GLOBAL_LOGOUT',
            reason: SESSION_REVOKED_CODE,
          })}\n\n`
        );
        res.end();
        return;
      }
      res.status(401).json({ error: err?.message || 'Invalid session token' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(
      `event: session_active\ndata: ${JSON.stringify({
        type: 'SESSION_ACTIVE',
        uid: ctx.identity.uid,
        sessionId: ctx.sessionId || null,
        sessionVersion: ctx.sessionVersion,
      })}\n\n`
    );

    const unregister = registerSessionSseClient(ctx.identity.uid, res, ctx.sessionId);
    req.on('close', unregister);
    req.on('aborted', unregister);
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
  // BILLING, PAYSTACK SUBSCRIPTIONS & ADMIN PIN ACCESS CONTROL
  // ==========================================
  router.get('/billing/status', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const adminToken = extractAdminSessionToken(req);
    const access = resolveUserAccess(user, adminToken);
    res.json({
      ...access,
      monthlyPriceNgn: PREMIUM_PRICE_NGN,
      currency: 'NGN',
      paystackPublicKey: getPaystackPublicKey(),
      paystackConfigured: Boolean(getPaystackSecretKey()),
      r2Configured: isR2S3Configured(),
      r2PublicUrl: getR2PublicBaseUrl(),
    });
  });

  router.post(
    '/billing/initialize',
    requireFirebaseAuth,
    rateLimit(15, 60_000),
    async (req: FirebaseAuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const origin =
          (typeof req.body?.callbackOrigin === 'string' && req.body.callbackOrigin.startsWith('http')
            ? req.body.callbackOrigin.replace(/\/$/, '')
            : '') ||
          process.env.APP_URL?.replace(/\/$/, '') ||
          `${req.protocol}://${req.get('host')}`;
        const callbackUrl = `${origin}/?paystack_callback=1`;
        const init = await initializePaystackCheckout({ user, callbackUrl });
        res.json({
          ok: true,
          authorizationUrl: init.authorizationUrl,
          accessCode: init.accessCode,
          reference: init.reference,
          planCode: init.planCode,
          amountNgn: PREMIUM_PRICE_NGN,
          currency: 'NGN',
        });
      } catch (err: any) {
        const msg = err?.message || 'Unable to initialize Paystack checkout.';
        const status = msg.includes('not yet configured') ? 503 : 400;
        res.status(status).json({ error: msg });
      }
    }
  );

  router.post('/billing/verify', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const reference = String(req.body?.reference || req.query?.reference || '').trim();
      const adminToken = extractAdminSessionToken(req);
      const result = await verifyPaystackReference({
        user,
        reference,
        adminSessionToken: adminToken,
      });
      res.json({
        ok: result.verified,
        verified: result.verified,
        message: result.message,
        access: result.access,
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Payment verification failed.' });
    }
  });

  router.post('/billing/cancel', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const adminToken = extractAdminSessionToken(req);
      const result = await cancelPaystackSubscription(user, adminToken);
      res.json({ ok: result.cancelled, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Unable to cancel subscription.' });
    }
  });

  router.post('/billing/restore', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const adminToken = extractAdminSessionToken(req);
      const result = await restoreBillingSubscription(user, adminToken);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Unable to restore subscription.' });
    }
  });

  router.post('/billing/webhook', (req, res) => {
    const sig = req.headers['x-paystack-signature'];
    const rawBuf: Buffer = Buffer.isBuffer((req as any).rawBody)
      ? (req as any).rawBody
      : Buffer.from(JSON.stringify(req.body || {}));

    if (!verifyPaystackWebhookSignature(rawBuf, typeof sig === 'string' ? sig : undefined)) {
      res.status(401).json({ error: 'Invalid Paystack webhook signature.' });
      return;
    }

    const result = handlePaystackWebhookEvent(req.body || {});
    res.json({ received: true, ...result });
  });

  router.post('/admin/pin/verify', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const pin = String(req.body?.pin || '').trim();
    if (!pin) {
      res.status(400).json({ error: 'Administrator PIN is required.' });
      return;
    }
    const result = verifyAndIssueAdminPinSession({
      user,
      pin,
      ip: req.ip || 'unknown',
    });
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }
    res.json({
      ok: true,
      adminSessionToken: result.sessionToken,
      expiresAt: result.expiresAt,
      access: result.access,
    });
  });

  router.post('/admin/pin/logout', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const adminToken = extractAdminSessionToken(req);
    const access = revokeAdminPinSession(user, adminToken, req.ip || 'unknown');
    res.json({ ok: true, access });
  });

  router.get('/admin/auth/status', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const adminToken = extractAdminSessionToken(req);
    const access = resolveUserAccess(user, adminToken);
    if (!access.isAdmin) {
      res.json({ isAdmin: false, access });
      return;
    }
    const recentLogs = db
      .prepare('SELECT id, email, action, success, reason, created_at FROM admin_auth_logs ORDER BY created_at DESC LIMIT 20')
      .all();
    res.json({ isAdmin: true, access, recentLogs });
  });

  // ==========================================
  // CLOUD ATTACHMENT STORAGE (R2 S3 + LOCAL FALLBACK, ANDROID & WEB)
  // ==========================================
  function resolveMimeExtension(mimeType: string, filename = '', safeKind = 'image'): string {
    const normalizedMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
    const nameExt = path.extname(filename).replace(/^\./, '').toLowerCase();
    if (normalizedMime === 'image/png') return 'png';
    if (normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg') return 'jpg';
    if (normalizedMime === 'image/webp') return 'webp';
    if (normalizedMime === 'image/gif') return 'gif';
    if (normalizedMime === 'image/svg+xml') return 'svg';
    if (normalizedMime.includes('heic') || normalizedMime.includes('heif')) return 'heic';
    if (normalizedMime.includes('mpeg') || normalizedMime.includes('mp3')) return 'mp3';
    if (normalizedMime.includes('webm')) return 'webm';
    if (normalizedMime.includes('mp4') || normalizedMime.includes('m4a') || normalizedMime.includes('aac')) return 'm4a';
    if (normalizedMime.includes('ogg') || normalizedMime.includes('opus')) return 'ogg';
    if (normalizedMime.includes('wav')) return 'wav';
    if (normalizedMime.includes('flac')) return 'flac';
    if (normalizedMime.includes('3gpp')) return '3gp';
    if (normalizedMime.includes('amr')) return 'amr';
    if (/^[a-z0-9]{2,5}$/.test(nameExt)) return nameExt;
    return safeKind === 'audio' ? 'mp3' : 'png';
  }

  function safeDiskUploadPath(key: string): string {
    const normalized = key.replace(/^\/+/, '').replace(/\.\./g, '');
    return path.join(UPLOADS_DIR, normalized);
  }

  function formatAttachmentResponse(req: express.Request, row: any) {
    const sig = signMediaKey(row.user_id, row.id);
    const relativeUrl = `/api/attachments/${encodeURIComponent(row.id)}?sig=${encodeURIComponent(sig)}`;
    const configuredAppUrl = process.env.APP_URL?.replace(/\/$/, '');
    const reqOrigin = `${req.protocol}://${req.get('host')}`;
    const baseOrigin =
      configuredAppUrl && !configuredAppUrl.includes('MY_APP_URL') ? configuredAppUrl : reqOrigin;
    const signedUrl = `${baseOrigin}${relativeUrl}`;
    const publicUrl = String(row.public_url || '').trim();
    const thumbPublicUrl =
      publicUrl && row.thumbnail_r2_key ? buildR2PublicUrl(row.thumbnail_r2_key) : '';

    return {
      id: row.id,
      attachmentId: row.id,
      userId: row.user_id,
      noteId: row.note_id,
      kind: row.kind,
      originalFilename: row.original_filename,
      filename: row.original_filename,
      r2ObjectKey: row.r2_object_key,
      mimeType: row.mime_type,
      fileSize: row.file_size,
      sizeBytes: row.file_size,
      width: row.width ?? null,
      height: row.height ?? null,
      syncStatus: row.sync_status,
      sourcePlatform: row.source_platform,
      isInTrash: Boolean(row.is_in_trash),
      publicUrl,
      url: signedUrl,
      fallbackUrl: publicUrl || signedUrl,
      relativeUrl,
      thumbnailUrl: thumbPublicUrl || (row.thumbnail_r2_key ? `${relativeUrl}&thumb=1` : ''),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function checkMediaKindEntitlement(
    _req: FirebaseAuthedRequest,
    _res: express.Response,
    _kind: string,
    _mimeType: string
  ): boolean {
    return true;
  }

  router.post('/attachments/authorize', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const { noteId, kind = 'image', mimeType = 'image/png', filename = 'attachment', attachmentId } = req.body || {};
    const safeNoteId = path.basename(String(noteId || '')).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!safeNoteId) {
      res.status(400).json({ error: 'Valid noteId is required' });
      return;
    }
    if (!checkMediaKindEntitlement(req, res, String(kind), String(mimeType))) return;

    const cleanId = attachmentId
      ? path.basename(String(attachmentId)).replace(/[^a-zA-Z0-9._-]/g, '_')
      : crypto.randomUUID();
    const safeKind = ['image', 'drawing', 'audio'].includes(kind) ? kind : 'image';
    const ext = resolveMimeExtension(String(mimeType), String(filename), safeKind);
    const r2ObjectKey = `attachments/${user.uid}/${safeNoteId}/${cleanId}.${ext}`;

    res.json({
      ok: true,
      attachmentId: cleanId,
      r2ObjectKey,
      publicUrl: buildR2PublicUrl(r2ObjectKey),
      maxBytes: 20 * 1024 * 1024,
      r2Configured: isR2S3Configured(),
    });
  });

  const handleUploadAttachment = async (req: FirebaseAuthedRequest, res: express.Response) => {
    try {
      const user = req.firebaseUser!;
      const {
        noteId,
        kind,
        filename,
        mimeType,
        base64Data,
        attachmentId: rawAttachmentId,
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

      const normalizedMime = String(mimeType).split(';')[0].trim().toLowerCase();
      const safeKind = ['image', 'drawing', 'audio'].includes(kind)
        ? kind
        : normalizedMime.startsWith('audio/')
          ? 'audio'
          : 'image';

      if (!checkMediaKindEntitlement(req, res, safeKind, normalizedMime)) return;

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

      const attachmentId = rawAttachmentId
        ? path.basename(String(rawAttachmentId)).replace(/[^a-zA-Z0-9._-]/g, '_')
        : crypto.randomUUID();

      // Idempotent duplicate protection on retries / Android sync
      const existing = db
        .prepare('SELECT * FROM note_attachments WHERE id = ? AND user_id = ?')
        .get(attachmentId, user.uid) as any;
      if (existing) {
        res.json(formatAttachmentResponse(req, existing));
        return;
      }

      const safeFilename = path.basename(String(filename || 'attachment')).slice(0, 140);
      const ext = resolveMimeExtension(normalizedMime, safeFilename, safeKind);
      const r2ObjectKey = `attachments/${user.uid}/${safeNoteId}/${attachmentId}.${ext}`;
      const contentType = normalizedMime || String(mimeType);

      let publicUrl = '';
      if (isR2S3Configured()) {
        const uploaded = await putR2ObjectAndVerify(r2ObjectKey, buffer, contentType);
        publicUrl = uploaded.publicUrl;
      } else {
        const diskPath = safeDiskUploadPath(r2ObjectKey);
        fs.mkdirSync(path.dirname(diskPath), { recursive: true });
        fs.writeFileSync(diskPath, buffer);
        if (!fs.existsSync(diskPath)) {
          res.status(500).json({ error: 'Failed to persist attachment to storage.' });
          return;
        }
      }

      let thumbnailR2Key = '';
      if (thumbnailBase64 && typeof thumbnailBase64 === 'string') {
        try {
          const thumbClean = thumbnailBase64.includes(',')
            ? thumbnailBase64.split(',')[1]
            : thumbnailBase64;
          const thumbBuf = Buffer.from(thumbClean, 'base64');
          if (thumbBuf.byteLength > 0 && thumbBuf.byteLength <= 2 * 1024 * 1024) {
            thumbnailR2Key = `attachments/${user.uid}/${safeNoteId}/${attachmentId}_thumb.webp`;
            if (isR2S3Configured()) {
              await putR2ObjectAndVerify(thumbnailR2Key, thumbBuf, 'image/webp');
            } else {
              const thumbDisk = safeDiskUploadPath(thumbnailR2Key);
              fs.mkdirSync(path.dirname(thumbDisk), { recursive: true });
              fs.writeFileSync(thumbDisk, thumbBuf);
            }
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
          (id, user_id, note_id, kind, original_filename, r2_object_key, thumbnail_r2_key, mime_type, file_size, width, height, sync_status, source_platform, is_in_trash, public_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, 0, ?, ?, ?)`
      ).run(
        attachmentId,
        user.uid,
        safeNoteId,
        safeKind,
        safeFilename,
        r2ObjectKey,
        thumbnailR2Key,
        contentType,
        buffer.byteLength,
        numWidth,
        numHeight,
        safePlatform,
        publicUrl,
        now,
        now
      );

      if (publicUrl) {
        db.prepare(
          `INSERT OR REPLACE INTO attachment_public_urls (attachment_id, r2_object_key, public_url, r2_verified, updated_at)
           VALUES (?, ?, ?, 1, ?)`
        ).run(attachmentId, r2ObjectKey, publicUrl, now);
      }

      db.prepare(
        `INSERT OR IGNORE INTO media_objects (id, uid, note_id, kind, filename, mime_type, size_bytes, storage_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        attachmentId,
        user.uid,
        safeNoteId,
        safeKind,
        safeFilename,
        contentType,
        buffer.byteLength,
        r2ObjectKey,
        now
      );

      const savedRow = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(attachmentId) as any;
      res.status(201).json(formatAttachmentResponse(req, savedRow));
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Attachment upload failed' });
    }
  };

  router.post('/attachments', requireFirebaseAuth, rateLimit(60, 60_000), handleUploadAttachment);
  router.post('/media', requireFirebaseAuth, rateLimit(60, 60_000), handleUploadAttachment);

  router.post('/attachments/confirm', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const {
        attachmentId,
        noteId,
        r2ObjectKey,
        kind = 'image',
        filename = 'attachment',
        mimeType = 'image/jpeg',
        width,
        height,
        sourcePlatform = 'android',
      } = req.body || {};

      if (!attachmentId || !noteId || !r2ObjectKey) {
        res.status(400).json({ error: 'attachmentId, noteId, and r2ObjectKey are required.' });
        return;
      }

      let verifiedSize = 0;
      let verifiedPublicUrl = '';
      if (isR2S3Configured()) {
        const head = await headR2Object(String(r2ObjectKey));
        if (!head.exists) {
          res.status(400).json({
            error: 'Object does not exist in Cloudflare R2 storage yet. Upload must finish before confirming.',
          });
          return;
        }
        verifiedSize = head.size || 0;
        verifiedPublicUrl = buildR2PublicUrl(String(r2ObjectKey));
      } else {
        const diskPath = safeDiskUploadPath(String(r2ObjectKey));
        if (!fs.existsSync(diskPath)) {
          res.status(400).json({ error: 'Uploaded attachment file not found on storage.' });
          return;
        }
        verifiedSize = fs.statSync(diskPath).size;
      }

      const safeNoteId = path.basename(String(noteId)).replace(/[^a-zA-Z0-9._-]/g, '_');
      const cleanId = path.basename(String(attachmentId)).replace(/[^a-zA-Z0-9._-]/g, '_');
      const now = Date.now();

      const existing = db
        .prepare('SELECT id FROM note_attachments WHERE id = ? AND user_id = ?')
        .get(cleanId, user.uid) as any;

      if (existing) {
        db.prepare(
          `UPDATE note_attachments
           SET sync_status = 'synced', file_size = COALESCE(NULLIF(?, 0), file_size), public_url = COALESCE(NULLIF(?, ''), public_url), updated_at = ?
           WHERE id = ? AND user_id = ?`
        ).run(verifiedSize, verifiedPublicUrl, now, cleanId, user.uid);
      } else {
        db.prepare(
          `INSERT INTO note_attachments
            (id, user_id, note_id, kind, original_filename, r2_object_key, thumbnail_r2_key, mime_type, file_size, width, height, sync_status, source_platform, is_in_trash, public_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'synced', ?, 0, ?, ?, ?)`
        ).run(
          cleanId,
          user.uid,
          safeNoteId,
          ['image', 'drawing', 'audio'].includes(kind) ? kind : 'image',
          path.basename(String(filename)).slice(0, 140),
          String(r2ObjectKey),
          String(mimeType),
          verifiedSize,
          Number.isFinite(Number(width)) ? Math.round(Number(width)) : null,
          Number.isFinite(Number(height)) ? Math.round(Number(height)) : null,
          sourcePlatform === 'android' ? 'android' : 'web',
          verifiedPublicUrl,
          now,
          now
        );
      }

      const row = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(cleanId) as any;
      res.json({ ok: true, attachment: formatAttachmentResponse(req, row) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to confirm attachment.' });
    }
  });

  router.get('/attachments', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = typeof req.query.noteId === 'string' ? req.query.noteId : '';
    const rows = noteId
      ? (db
          .prepare('SELECT * FROM note_attachments WHERE user_id = ? AND note_id = ? ORDER BY created_at ASC')
          .all(user.uid, noteId) as any[])
      : (db
          .prepare('SELECT * FROM note_attachments WHERE user_id = ? ORDER BY created_at DESC LIMIT 500')
          .all(user.uid) as any[]);
    res.json({ attachments: rows.map((r) => formatAttachmentResponse(req, r)) });
  });

  router.get('/attachments/:id', optionalFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    const attachmentId = decodeURIComponent(String(req.params.id || '').split('/')[0]);
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;
    const wantThumb = req.query.thumb === '1';

    const row = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(attachmentId) as any;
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
    const contentType = wantThumb && row.thumbnail_r2_key ? 'image/webp' : row.mime_type || 'application/octet-stream';
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';

    const parseByteRange = (totalSize: number): { start: number; end: number } | null => {
      if (!rangeHeader || !rangeHeader.startsWith('bytes=') || totalSize <= 0) return null;
      const spec = rangeHeader.slice(6).split(',')[0].trim();
      const [rawStart, rawEnd] = spec.split('-');
      let start = rawStart ? Number(rawStart) : 0;
      let end = rawEnd ? Number(rawEnd) : totalSize - 1;
      if (rawStart === '' && rawEnd) {
        const suffixLen = Number(rawEnd);
        if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
        start = Math.max(0, totalSize - suffixLen);
        end = totalSize - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
        return null;
      }
      end = Math.min(end, totalSize - 1);
      return { start, end };
    };

    if (isR2S3Configured()) {
      try {
        const obj = await getR2Object(keyToServe);
        if (obj) {
          const buf = Buffer.isBuffer(obj.body) ? obj.body : Buffer.from(obj.body as any);
          const resolvedType = obj.contentType || contentType;
          res.setHeader('Content-Type', resolvedType);
          res.setHeader(
            'Content-Disposition',
            `inline; filename="${encodeURIComponent(row.original_filename || attachmentId)}"`
          );
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
          const parsedRange = parseByteRange(buf.byteLength);
          if (parsedRange) {
            const chunk = buf.subarray(parsedRange.start, parsedRange.end + 1);
            res.status(206);
            res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${buf.byteLength}`);
            res.setHeader('Content-Length', String(chunk.byteLength));
            res.send(chunk);
            return;
          }
          res.setHeader('Content-Length', String(buf.byteLength));
          res.send(buf);
          return;
        }
      } catch {
        // Fallback to local disk below if R2 fetch failed
      }
    }

    const filePath = safeDiskUploadPath(keyToServe);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Attachment file not found' });
      return;
    }
    const stat = fs.statSync(filePath);
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(row.original_filename || attachmentId)}"`
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    const parsedRange = parseByteRange(stat.size);
    if (parsedRange) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${stat.size}`);
      res.setHeader('Content-Length', String(parsedRange.end - parsedRange.start + 1));
      fs.createReadStream(filePath, { start: parsedRange.start, end: parsedRange.end }).pipe(res);
      return;
    }
    res.setHeader('Content-Length', String(stat.size));
    fs.createReadStream(filePath).pipe(res);
  });

  router.delete('/attachments/:id', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const attachmentId = decodeURIComponent(String(req.params.id || '').split('/')[0]);
    const row = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(attachmentId) as any;
    if (!row) {
      res.json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
      return;
    }
    if (row.user_id !== user.uid) {
      res.status(403).json({ error: 'Cannot delete attachment owned by another user' });
      return;
    }

    const result = await enqueueAndExecuteR2Cleanup({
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

  router.delete('/media', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const mediaUrl = String(req.body?.url || '');

    const attMatch = mediaUrl.match(/\/api\/attachments\/([^/?#]+)/);
    if (attMatch) {
      const attId = decodeURIComponent(attMatch[1]);
      const row = db.prepare('SELECT * FROM note_attachments WHERE id = ?').get(attId) as any;
      if (!row) {
        res.json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
        return;
      }
      if (row.user_id !== user.uid) {
        res.status(403).json({ error: 'Cannot delete attachment owned by another user' });
        return;
      }
      const result = await enqueueAndExecuteR2Cleanup({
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

    // Match custom domain R2 public URLs like https://download.tonygists.name.ng/attachments/...
    const r2Row = db
      .prepare('SELECT * FROM note_attachments WHERE user_id = ? AND public_url = ? LIMIT 1')
      .get(user.uid, mediaUrl) as any;
    if (r2Row) {
      const result = await enqueueAndExecuteR2Cleanup({
        uid: user.uid,
        noteId: r2Row.note_id,
        targets: [
          {
            attachmentId: r2Row.id,
            r2ObjectKey: r2Row.r2_object_key,
            thumbnailR2Key: r2Row.thumbnail_r2_key || '',
          },
        ],
        reason: 'attachment_deleted',
      });
      res.json({ ok: result.verifiedClean, ...result });
      return;
    }

    const r2KeyMatch = mediaUrl.match(/\/(attachments\/[^?#]+)/);
    if (r2KeyMatch) {
      const candidateKey = decodeURIComponent(r2KeyMatch[1]);
      if (candidateKey.startsWith(`attachments/${user.uid}/`)) {
        const byKey = db
          .prepare('SELECT * FROM note_attachments WHERE user_id = ? AND r2_object_key = ? LIMIT 1')
          .get(user.uid, candidateKey) as any;
        const result = await enqueueAndExecuteR2Cleanup({
          uid: user.uid,
          noteId: byKey?.note_id || String(req.body?.noteId || 'media'),
          targets: [
            {
              attachmentId: byKey?.id || '',
              r2ObjectKey: candidateKey,
              thumbnailR2Key: byKey?.thumbnail_r2_key || '',
            },
          ],
          reason: 'attachment_deleted',
        });
        res.json({ ok: result.verifiedClean, ...result });
        return;
      }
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
    const storageKey = `${uid}/${filename}`;
    const result = await enqueueAndExecuteR2Cleanup({
      uid: user.uid,
      noteId: String(req.body?.noteId || 'media'),
      targets: [{ attachmentId: '', r2ObjectKey: storageKey }],
      reason: 'attachment_deleted',
    });
    res.json({ ok: result.verifiedClean, ...result });
  });

  // ==========================================
  // CLOUD NOTES SYNC & PERMANENT R2 CLEANUP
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
    const noteId = String(noteData?.id || '');
    if (!noteId) return null;
    const existing = db
      .prepare('SELECT updated_at, created_at, version FROM cloud_notes WHERE user_id = ? AND id = ?')
      .get(uid, noteId) as any;
    const incomingUpdatedAt = Number(noteData.updatedAt) || Date.now();
    if (existing && existing.updated_at > incomingUpdatedAt && !noteData.force) {
      return db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').get(uid, noteId);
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
         title = excluded.title, content = excluded.content, color = excluded.color,
         is_pinned = excluded.is_pinned, is_archived = excluded.is_archived, is_in_trash = excluded.is_in_trash,
         trash_deleted_at = excluded.trash_deleted_at, labels_json = excluded.labels_json,
         checklist_json = excluded.checklist_json, image_uris_json = excluded.image_uris_json,
         drawing_uris_json = excluded.drawing_uris_json, audio_uris_json = excluded.audio_uris_json,
         reminder_time = excluded.reminder_time, source_platform = excluded.source_platform,
         version = excluded.version, updated_at = excluded.updated_at`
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

    db.prepare('UPDATE note_attachments SET is_in_trash = ?, updated_at = ? WHERE user_id = ? AND note_id = ?').run(
      isInTrash ? 1 : 0,
      now,
      uid,
      noteId
    );
    return db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').get(uid, noteId);
  }

  router.get('/notes', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const since = Number(req.query.since || 0) || 0;
    const rows = since > 0
      ? (db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND updated_at > ? ORDER BY updated_at DESC').all(user.uid, since) as any[])
      : (db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? ORDER BY updated_at DESC').all(user.uid) as any[]);
    res.json({ notes: rows.map(mapCloudNoteRow), serverTime: Date.now() });
  });

  router.post('/notes/sync', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    if (Array.isArray(req.body?.notes)) {
      for (const n of req.body.notes) upsertCloudNote(user.uid, n);
    }
    const since = Number(req.body?.since || 0) || 0;
    const rows = since > 0
      ? (db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND updated_at > ? ORDER BY updated_at DESC').all(user.uid, since) as any[])
      : (db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? ORDER BY updated_at DESC').all(user.uid) as any[]);
    res.json({ notes: rows.map(mapCloudNoteRow), serverTime: Date.now() });
  });

  router.post('/notes/empty-trash', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const passedNotes: Array<{ noteId: string; attachmentUrls?: string[] }> = Array.isArray(req.body?.notes)
      ? req.body.notes
      : [];
    const dbTrashed = db.prepare('SELECT id FROM cloud_notes WHERE user_id = ? AND is_in_trash = 1').all(user.uid) as any[];

    const extraMap = new Map<string, string[]>();
    for (const item of passedNotes) {
      if (item?.noteId) extraMap.set(String(item.noteId), Array.isArray(item.attachmentUrls) ? item.attachmentUrls.map(String) : []);
    }
    for (const r of dbTrashed) {
      if (!extraMap.has(r.id)) extraMap.set(r.id, []);
    }

    const reason = req.body?.reason === 'trash_expired' ? 'trash_expired' : 'trash_emptied';
    const results = [];
    for (const [noteId, extraUrls] of extraMap.entries()) {
      const cloudNote = db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').get(user.uid, noteId) as any;
      if (cloudNote) {
        for (const col of ['image_uris_json', 'drawing_uris_json', 'audio_uris_json']) {
          try {
            const p = JSON.parse(cloudNote[col] || '[]');
            if (Array.isArray(p)) extraUrls.push(...p.map(String));
          } catch {}
        }
      }
      const targets = collectNoteAttachmentsForCleanup(user.uid, noteId, extraUrls);
      const cleanup = await enqueueAndExecuteR2Cleanup({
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

  router.get('/notes/:noteId/attachments', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = decodeURIComponent(String(req.params.noteId || ''));
    const rows = db
      .prepare('SELECT * FROM note_attachments WHERE user_id = ? AND note_id = ? ORDER BY created_at ASC')
      .all(user.uid, noteId) as any[];
    res.json({ attachments: rows.map((r) => formatAttachmentResponse(req, r)) });
  });

  router.put('/notes/:noteId', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = decodeURIComponent(String(req.params.noteId || ''));
    const saved = upsertCloudNote(user.uid, { ...(req.body || {}), id: noteId });
    if (!saved) {
      res.status(400).json({ error: 'Valid noteId is required' });
      return;
    }
    res.json({ note: mapCloudNoteRow(saved) });
  });

  router.delete('/notes/:noteId', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const noteId = decodeURIComponent(String(req.params.noteId || ''));
    const extraUrls: string[] = Array.isArray(req.body?.attachmentUrls) ? req.body.attachmentUrls.map(String) : [];
    const cloudNote = db.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').get(user.uid, noteId) as any;
    if (cloudNote) {
      for (const col of ['image_uris_json', 'drawing_uris_json', 'audio_uris_json']) {
        try {
          const p = JSON.parse(cloudNote[col] || '[]');
          if (Array.isArray(p)) extraUrls.push(...p.map(String));
        } catch {}
      }
    }
    const targets = collectNoteAttachmentsForCleanup(user.uid, noteId, extraUrls);
    const cleanup = await enqueueAndExecuteR2Cleanup({
      uid: user.uid,
      noteId,
      targets,
      reason: req.body?.reason === 'trash_expired' ? 'trash_expired' : 'note_deleted',
    });
    db.prepare('DELETE FROM cloud_notes WHERE user_id = ? AND id = ?').run(user.uid, noteId);
    res.json({ ok: true, cleanup });
  });

  router.post('/cleanup/process', requireFirebaseAuth, async (req: FirebaseAuthedRequest, res) => {
    const summary = await processPendingR2CleanupQueue({ uid: req.firebaseUser!.uid, forceNow: true });
    res.json({ ok: true, ...summary });
  });

  router.get('/cleanup/status', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const uid = req.firebaseUser!.uid;
    const pending = db
      .prepare(
        `SELECT id, note_id, attachment_id, r2_object_key, reason, status, attempts, last_error, next_retry_at
         FROM r2_cleanup_queue WHERE user_id = ? AND status IN ('pending', 'retrying', 'failed') ORDER BY updated_at DESC LIMIT 100`
      )
      .all(uid);
    const audits = db
      .prepare(
        `SELECT id, note_id, trigger_action, expected_count, deleted_count, failed_count, verified_clean, created_at
         FROM r2_cleanup_audit WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`
      )
      .all(uid);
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
  // TRANSLATION REMOVED (NO EXTERNAL TRANSLATION APIS)
  // ==========================================
  router.all('/translate', (_req, res) => {
    res.status(410).json({
      error: 'Automatic note translation has been removed so Tonygists Keep operates without external cloud translation APIs.',
      code: 'FEATURE_REMOVED',
    });
  });
  router.all('/notes/translate', (_req, res) => {
    res.status(410).json({
      error: 'Automatic note translation has been removed so Tonygists Keep operates without external cloud translation APIs.',
      code: 'FEATURE_REMOVED',
    });
  });

  // ==========================================
  // ANDROID APP DOWNLOAD & ADMIN MANAGEMENT
  // ==========================================
  function requireAdmin(
    req: FirebaseAuthedRequest,
    res: express.Response,
    next: express.NextFunction
  ) {
    const user = req.firebaseUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const access = resolveUserAccess(user, extractAdminSessionToken(req));
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Administrator access required (tonygists@gmail.com or verified Admin PIN)' });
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

  router.post('/promotions/click', (_req, res) => {
    db.prepare("UPDATE homepage_promotions SET clicks_count = clicks_count + 1 WHERE id = 'active'").run();
    res.json({ ok: true });
  });

  // ==========================================
  // GOOGLE KEEP IMPORT HISTORY (USER-SCOPED)
  // ==========================================
  router.get('/import/keep/history', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const rows = db
      .prepare(
        `SELECT id, source, method, account_email, filename, reimport_mode,
                total_found, imported_count, updated_count, skipped_duplicates,
                failed_count, attachments_total, attachments_completed, attachments_failed,
                status, created_at
         FROM google_keep_import_history
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .all(user.uid) as any[];

    res.json({
      history: rows.map((r) => ({
        id: String(r.id),
        source: String(r.source || 'google_takeout'),
        method: r.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout',
        accountEmail: String(r.account_email || ''),
        filename: String(r.filename || ''),
        reimportMode: r.reimport_mode === 'update_imported' ? 'update_imported' : 'skip_existing',
        totalFound: Number(r.total_found) || 0,
        importedCount: Number(r.imported_count) || 0,
        updatedCount: Number(r.updated_count) || 0,
        skippedDuplicates: Number(r.skipped_duplicates) || 0,
        failedCount: Number(r.failed_count) || 0,
        attachmentsTotal: Number(r.attachments_total) || 0,
        attachmentsCompleted: Number(r.attachments_completed) || 0,
        attachmentsFailed: Number(r.attachments_failed) || 0,
        status: ['completed', 'interrupted', 'partial', 'failed'].includes(r.status)
          ? r.status
          : 'completed',
        createdAt: Number(r.created_at) || Date.now(),
      })),
    });
  });

  router.post('/import/keep/history', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const body = req.body || {};
    const id = crypto.randomUUID();
    const method = body.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout';
    const source = String(body.source || (method === 'google_keep_api' ? 'Google Keep API' : 'Google Takeout')).slice(0, 120);
    const accountEmail = String(body.accountEmail || user.email || '').slice(0, 320);
    const filename = String(body.filename || '').slice(0, 260);
    const reimportMode =
      body.reimportMode === 'update_imported' ? 'update_imported' : 'skip_existing';
    const totalFound = Math.max(0, Math.round(Number(body.totalFound) || 0));
    const importedCount = Math.max(0, Math.round(Number(body.importedCount) || 0));
    const updatedCount = Math.max(0, Math.round(Number(body.updatedCount) || 0));
    const skippedDuplicates = Math.max(0, Math.round(Number(body.skippedDuplicates) || 0));
    const failedCount = Math.max(0, Math.round(Number(body.failedCount) || 0));
    const attachmentsTotal = Math.max(0, Math.round(Number(body.attachmentsTotal) || 0));
    const attachmentsCompleted = Math.max(0, Math.round(Number(body.attachmentsCompleted) || 0));
    const attachmentsFailed = Math.max(0, Math.round(Number(body.attachmentsFailed) || 0));
    const status = ['completed', 'interrupted', 'partial', 'failed'].includes(body.status)
      ? body.status
      : 'completed';
    const createdAt = Date.now();

    db.prepare(
      `INSERT INTO google_keep_import_history
        (id, user_id, source, method, account_email, filename, reimport_mode, total_found, imported_count, updated_count, skipped_duplicates, failed_count, attachments_total, attachments_completed, attachments_failed, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      user.uid,
      source,
      method,
      accountEmail,
      filename,
      reimportMode,
      totalFound,
      importedCount,
      updatedCount,
      skippedDuplicates,
      failedCount,
      attachmentsTotal,
      attachmentsCompleted,
      attachmentsFailed,
      status,
      createdAt
    );

    res.status(201).json({
      record: {
        id,
        source,
        method,
        accountEmail,
        filename,
        reimportMode,
        totalFound,
        importedCount,
        updatedCount,
        skippedDuplicates,
        failedCount,
        attachmentsTotal,
        attachmentsCompleted,
        attachmentsFailed,
        status,
        createdAt,
      },
    });
  });

  router.patch('/import/keep/history/:id', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'History record id is required' });
      return;
    }
    const existing = db
      .prepare('SELECT * FROM google_keep_import_history WHERE id = ? AND user_id = ?')
      .get(id, user.uid) as any;
    if (!existing) {
      res.status(404).json({ error: 'Import history record not found' });
      return;
    }

    const body = req.body || {};
    const failedCount =
      body.failedCount !== undefined
        ? Math.max(0, Math.round(Number(body.failedCount) || 0))
        : Number(existing.failed_count) || 0;
    const attachmentsTotal =
      body.attachmentsTotal !== undefined
        ? Math.max(0, Math.round(Number(body.attachmentsTotal) || 0))
        : Number(existing.attachments_total) || 0;
    const attachmentsCompleted =
      body.attachmentsCompleted !== undefined
        ? Math.max(0, Math.round(Number(body.attachmentsCompleted) || 0))
        : Number(existing.attachments_completed) || 0;
    const attachmentsFailed =
      body.attachmentsFailed !== undefined
        ? Math.max(0, Math.round(Number(body.attachmentsFailed) || 0))
        : Number(existing.attachments_failed) || 0;
    const status = ['completed', 'interrupted', 'partial', 'failed'].includes(body.status)
      ? body.status
      : existing.status;

    db.prepare(
      `UPDATE google_keep_import_history
       SET failed_count = ?, attachments_total = ?, attachments_completed = ?, attachments_failed = ?, status = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      failedCount,
      attachmentsTotal,
      attachmentsCompleted,
      attachmentsFailed,
      status,
      id,
      user.uid
    );

    res.json({
      record: {
        id: String(existing.id),
        source: String(existing.source || 'google_takeout'),
        method: existing.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout',
        accountEmail: String(existing.account_email || ''),
        filename: String(existing.filename || ''),
        reimportMode: existing.reimport_mode === 'update_imported' ? 'update_imported' : 'skip_existing',
        totalFound: Number(existing.total_found) || 0,
        importedCount: Number(existing.imported_count) || 0,
        updatedCount: Number(existing.updated_count) || 0,
        skippedDuplicates: Number(existing.skipped_duplicates) || 0,
        failedCount,
        attachmentsTotal,
        attachmentsCompleted,
        attachmentsFailed,
        status,
        createdAt: Number(existing.created_at) || Date.now(),
      },
    });
  });

  // ==========================================
  // DURABLE GOOGLE KEEP IMPORT JOBS & DIAGNOSTICS
  // ==========================================
  const VALID_IMPORT_JOB_STATUSES = new Set([
    'running',
    'paused_offline',
    'interrupted',
    'completed',
    'partial',
    'failed',
    'cancelled',
  ]);

  const safeParseJsonArray = <T>(raw: unknown): T[] => {
    if (Array.isArray(raw)) return raw as T[];
    if (typeof raw !== 'string' || !raw.trim()) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  };

  const formatKeepImportJobRow = (row: any) => {
    if (!row) return null;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      source: String(row.source || 'google_takeout'),
      method: row.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout',
      accountEmail: String(row.account_email || ''),
      filename: String(row.filename || ''),
      reimportMode: row.reimport_mode === 'update_imported' ? 'update_imported' : 'skip_existing',
      status: VALID_IMPORT_JOB_STATUSES.has(row.status) ? row.status : 'interrupted',
      totalDiscovered: Number(row.total_discovered) || 0,
      totalEligible: Number(row.total_eligible) || 0,
      importedCount: Number(row.imported_count) || 0,
      updatedCount: Number(row.updated_count) || 0,
      skippedCount: Number(row.skipped_count) || 0,
      failedCount: Number(row.failed_count) || 0,
      attachmentsTotal: Number(row.attachments_total) || 0,
      attachmentsCompleted: Number(row.attachments_completed) || 0,
      attachmentsFailed: Number(row.attachments_failed) || 0,
      processedKeepIds: safeParseJsonArray<string>(row.processed_keep_ids_json),
      failedRecords: safeParseJsonArray<any>(row.failed_records_json),
      lastError: String(row.last_error || ''),
      createdAt: Number(row.created_at) || Date.now(),
      updatedAt: Number(row.updated_at) || Date.now(),
    };
  };

  router.post('/keep-import/jobs', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const body = req.body || {};
    const jobId = String(body.id || crypto.randomUUID()).trim().slice(0, 128);
    if (!jobId) {
      res.status(400).json({ error: 'Job id is required' });
      return;
    }

    const existing = db
      .prepare('SELECT id, user_id, created_at FROM keep_import_jobs WHERE id = ?')
      .get(jobId) as { id: string; user_id: string; created_at: number } | undefined;
    if (existing && existing.user_id !== user.uid) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const method = body.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout';
    const source = String(body.source || method).slice(0, 120);
    const accountEmail = String(body.accountEmail || user.email || '').slice(0, 320);
    const filename = String(body.filename || '').slice(0, 260);
    const reimportMode = body.reimportMode === 'update_imported' ? 'update_imported' : 'skip_existing';
    const status = VALID_IMPORT_JOB_STATUSES.has(body.status) ? body.status : 'running';
    const totalDiscovered = Math.max(0, Math.round(Number(body.totalDiscovered) || 0));
    const totalEligible = Math.max(0, Math.round(Number(body.totalEligible) || 0));
    const importedCount = Math.max(0, Math.round(Number(body.importedCount) || 0));
    const updatedCount = Math.max(0, Math.round(Number(body.updatedCount) || 0));
    const skippedCount = Math.max(0, Math.round(Number(body.skippedCount) || 0));
    const failedCount = Math.max(0, Math.round(Number(body.failedCount) || 0));
    const attachmentsTotal = Math.max(0, Math.round(Number(body.attachmentsTotal) || 0));
    const attachmentsCompleted = Math.max(0, Math.round(Number(body.attachmentsCompleted) || 0));
    const attachmentsFailed = Math.max(0, Math.round(Number(body.attachmentsFailed) || 0));
    const processedKeepIds = safeParseJsonArray<string>(body.processedKeepIds)
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .slice(0, 5000);
    const failedRecords = safeParseJsonArray<any>(body.failedRecords).slice(0, 500);
    const lastError = String(body.lastError || '').slice(0, 1000);
    const now = Date.now();
    const createdAt = existing?.created_at || now;

    db.prepare(
      `INSERT INTO keep_import_jobs (
         id, user_id, source, method, account_email, filename, reimport_mode, status,
         total_discovered, total_eligible, imported_count, updated_count, skipped_count, failed_count,
         attachments_total, attachments_completed, attachments_failed,
         processed_keep_ids_json, failed_records_json, last_error, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         total_discovered = excluded.total_discovered,
         total_eligible = excluded.total_eligible,
         imported_count = excluded.imported_count,
         updated_count = excluded.updated_count,
         skipped_count = excluded.skipped_count,
         failed_count = excluded.failed_count,
         attachments_total = excluded.attachments_total,
         attachments_completed = excluded.attachments_completed,
         attachments_failed = excluded.attachments_failed,
         processed_keep_ids_json = excluded.processed_keep_ids_json,
         failed_records_json = excluded.failed_records_json,
         last_error = excluded.last_error,
         updated_at = excluded.updated_at`
    ).run(
      jobId,
      user.uid,
      source,
      method,
      accountEmail,
      filename,
      reimportMode,
      status,
      totalDiscovered,
      totalEligible,
      importedCount,
      updatedCount,
      skippedCount,
      failedCount,
      attachmentsTotal,
      attachmentsCompleted,
      attachmentsFailed,
      JSON.stringify(processedKeepIds),
      JSON.stringify(failedRecords),
      lastError,
      createdAt,
      now
    );

    const saved = db
      .prepare('SELECT * FROM keep_import_jobs WHERE id = ? AND user_id = ?')
      .get(jobId, user.uid);
    res.status(existing ? 200 : 201).json({ job: formatKeepImportJobRow(saved) });
  });

  router.get('/keep-import/jobs/active', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const activeRow = db
      .prepare(
        `SELECT * FROM keep_import_jobs
         WHERE user_id = ?
           AND (status IN ('running', 'paused_offline', 'interrupted') OR (status = 'partial' AND failed_count > 0))
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(user.uid);
    const recentRows = db
      .prepare('SELECT * FROM keep_import_jobs WHERE user_id = ? ORDER BY updated_at DESC LIMIT 10')
      .all(user.uid) as any[];

    res.json({
      activeJob: formatKeepImportJobRow(activeRow),
      jobs: recentRows.map(formatKeepImportJobRow).filter(Boolean),
    });
  });

  router.patch('/keep-import/jobs/:jobId', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const jobId = String(req.params.jobId || '').trim();
    if (!jobId) {
      res.status(400).json({ error: 'jobId is required' });
      return;
    }

    const existing = db
      .prepare('SELECT * FROM keep_import_jobs WHERE id = ? AND user_id = ?')
      .get(jobId, user.uid) as any;
    if (!existing) {
      res.status(404).json({ error: 'Import job not found' });
      return;
    }

    const body = req.body || {};
    const status = VALID_IMPORT_JOB_STATUSES.has(body.status) ? body.status : existing.status;
    const totalEligible =
      body.totalEligible !== undefined
        ? Math.max(0, Math.round(Number(body.totalEligible) || 0))
        : Number(existing.total_eligible) || 0;
    const importedCount =
      body.importedCount !== undefined
        ? Math.max(0, Math.round(Number(body.importedCount) || 0))
        : Number(existing.imported_count) || 0;
    const updatedCount =
      body.updatedCount !== undefined
        ? Math.max(0, Math.round(Number(body.updatedCount) || 0))
        : Number(existing.updated_count) || 0;
    const skippedCount =
      body.skippedCount !== undefined
        ? Math.max(0, Math.round(Number(body.skippedCount) || 0))
        : Number(existing.skipped_count) || 0;
    const failedCount =
      body.failedCount !== undefined
        ? Math.max(0, Math.round(Number(body.failedCount) || 0))
        : Number(existing.failed_count) || 0;
    const attachmentsTotal =
      body.attachmentsTotal !== undefined
        ? Math.max(0, Math.round(Number(body.attachmentsTotal) || 0))
        : Number(existing.attachments_total) || 0;
    const attachmentsCompleted =
      body.attachmentsCompleted !== undefined
        ? Math.max(0, Math.round(Number(body.attachmentsCompleted) || 0))
        : Number(existing.attachments_completed) || 0;
    const attachmentsFailed =
      body.attachmentsFailed !== undefined
        ? Math.max(0, Math.round(Number(body.attachmentsFailed) || 0))
        : Number(existing.attachments_failed) || 0;
    const processedKeepIdsJson =
      body.processedKeepIds !== undefined
        ? JSON.stringify(
            safeParseJsonArray<string>(body.processedKeepIds)
              .map((s) => String(s || '').trim())
              .filter(Boolean)
              .slice(0, 5000)
          )
        : existing.processed_keep_ids_json;
    const failedRecordsJson =
      body.failedRecords !== undefined
        ? JSON.stringify(safeParseJsonArray<any>(body.failedRecords).slice(0, 500))
        : existing.failed_records_json;
    const lastError =
      body.lastError !== undefined ? String(body.lastError || '').slice(0, 1000) : existing.last_error;
    const now = Date.now();

    db.prepare(
      `UPDATE keep_import_jobs
       SET status = ?, total_eligible = ?, imported_count = ?, updated_count = ?,
           skipped_count = ?, failed_count = ?, attachments_total = ?, attachments_completed = ?,
           attachments_failed = ?, processed_keep_ids_json = ?, failed_records_json = ?,
           last_error = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      status,
      totalEligible,
      importedCount,
      updatedCount,
      skippedCount,
      failedCount,
      attachmentsTotal,
      attachmentsCompleted,
      attachmentsFailed,
      processedKeepIdsJson,
      failedRecordsJson,
      lastError,
      now,
      jobId,
      user.uid
    );

    const updated = db
      .prepare('SELECT * FROM keep_import_jobs WHERE id = ? AND user_id = ?')
      .get(jobId, user.uid);
    res.json({ job: formatKeepImportJobRow(updated) });
  });

  router.post('/keep-import/diagnostics', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const body = req.body || {};
    const jobId = String(body.jobId || 'unknown').trim().slice(0, 128);
    const records = safeParseJsonArray<any>(body.records || (body.record ? [body.record] : [])).slice(0, 200);
    const resolvedKeepIds = safeParseJsonArray<string>(body.resolvedKeepIds)
      .map((s) => String(s || '').trim())
      .filter(Boolean)
      .slice(0, 500);
    const now = Date.now();

    if (resolvedKeepIds.length > 0) {
      const markResolved = db.prepare(
        `UPDATE keep_import_diagnostics
         SET resolved = 1, updated_at = ?
         WHERE user_id = ? AND external_keep_id = ?`
      );
      for (const extId of resolvedKeepIds) {
        markResolved.run(now, user.uid, extId.slice(0, 512));
      }
    }

    const upsertStmt = db.prepare(
      `INSERT INTO keep_import_diagnostics (
         id, job_id, user_id, account_email, note_id, external_keep_id, note_title,
         reason, error_code, error_response, attempt_count, can_retry, resolved, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         reason = excluded.reason,
         error_code = excluded.error_code,
         error_response = excluded.error_response,
         attempt_count = excluded.attempt_count,
         can_retry = excluded.can_retry,
         resolved = excluded.resolved,
         updated_at = excluded.updated_at`
    );

    for (const rec of records) {
      if (!rec || typeof rec !== 'object') continue;
      const extId = String(rec.externalKeepId || '').trim().slice(0, 512);
      const id = String(rec.id || `${jobId}_${extId || crypto.randomUUID()}`).slice(0, 180);
      upsertStmt.run(
        id,
        String(rec.jobId || jobId).slice(0, 128),
        user.uid,
        String(rec.accountEmail || user.email || '').slice(0, 320),
        String(rec.noteId || '').slice(0, 128),
        extId,
        String(rec.noteTitle || 'Untitled').slice(0, 300),
        String(rec.reason || 'Import error').slice(0, 500),
        String(rec.errorCode || 'unknown').slice(0, 120),
        String(rec.errorResponse || '').slice(0, 1200),
        Math.max(1, Math.round(Number(rec.attemptCount) || 1)),
        rec.canRetry === false ? 0 : 1,
        rec.resolved ? 1 : 0,
        Number(rec.lastAttemptedAt) || now,
        now
      );
    }

    res.status(201).json({ ok: true, count: records.length, resolvedCount: resolvedKeepIds.length });
  });

  router.get('/keep-import/diagnostics', requireFirebaseAuth, (req: FirebaseAuthedRequest, res) => {
    const user = req.firebaseUser!;
    const jobId = typeof req.query.jobId === 'string' ? req.query.jobId.trim() : '';
    const rows = jobId
      ? (db
          .prepare(
            `SELECT * FROM keep_import_diagnostics
             WHERE user_id = ? AND job_id = ?
             ORDER BY updated_at DESC LIMIT 200`
          )
          .all(user.uid, jobId) as any[])
      : (db
          .prepare(
            `SELECT * FROM keep_import_diagnostics
             WHERE user_id = ?
             ORDER BY updated_at DESC LIMIT 100`
          )
          .all(user.uid) as any[]);

    res.json({
      diagnostics: rows.map((r) => ({
        id: String(r.id),
        jobId: String(r.job_id),
        noteId: String(r.note_id || ''),
        externalKeepId: String(r.external_keep_id || ''),
        noteTitle: String(r.note_title || ''),
        reason: String(r.reason || ''),
        errorCode: String(r.error_code || ''),
        errorResponse: String(r.error_response || ''),
        attemptCount: Number(r.attempt_count) || 1,
        canRetry: Boolean(r.can_retry),
        resolved: Boolean(r.resolved),
        lastAttemptedAt: Number(r.updated_at) || Number(r.created_at) || Date.now(),
        accountEmail: String(r.account_email || ''),
        uid: String(r.user_id || ''),
      })),
    });
  });

  router.get('/admin/keep-diagnostics', requireFirebaseAuth, requireAdmin, (_req, res) => {
    const diagnosticRows = db
      .prepare('SELECT * FROM keep_import_diagnostics ORDER BY updated_at DESC LIMIT 150')
      .all() as any[];
    const jobRows = db
      .prepare('SELECT * FROM keep_import_jobs ORDER BY updated_at DESC LIMIT 50')
      .all() as any[];

    res.json({
      diagnostics: diagnosticRows.map((r) => ({
        id: String(r.id),
        jobId: String(r.job_id),
        uid: String(r.user_id),
        accountEmail: String(r.account_email || ''),
        noteId: String(r.note_id || ''),
        externalKeepId: String(r.external_keep_id || ''),
        noteTitle: String(r.note_title || ''),
        reason: String(r.reason || ''),
        errorCode: String(r.error_code || ''),
        errorResponse: String(r.error_response || ''),
        attemptCount: Number(r.attempt_count) || 1,
        canRetry: Boolean(r.can_retry),
        resolved: Boolean(r.resolved),
        lastAttemptedAt: Number(r.updated_at) || Number(r.created_at) || Date.now(),
      })),
      jobs: jobRows.map(formatKeepImportJobRow).filter(Boolean),
    });
  });

  return router;
}
