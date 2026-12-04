import crypto from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import type express from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { WebSocketServer, type WebSocket } from 'ws';
import { db } from './db';

export const SESSION_REVOKED_CODE = 'SESSION_REVOKED';
export const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface SessionUserIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string;
}

export interface UserSessionStateRow {
  uid: string;
  session_version: number;
  revoked_before_ms: number;
  min_iat_sec: number;
  last_logout_reason: string;
  updated_at: number;
}

export interface IssuedKeepSession {
  sessionToken: string;
  refreshToken: string;
  sessionId: string;
  sessionVersion: number;
  expiresAt: number;
  revokedBeforeMs: number;
}

export class SessionRevokedError extends Error {
  readonly code = SESSION_REVOKED_CODE;
  readonly status = 401;

  constructor(message = 'Your account has been signed out from all active sessions.') {
    super(message);
    this.name = 'SessionRevokedError';
  }
}

function hashSha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

let cachedSecretBytes: Uint8Array | null = null;

function getSessionSecretBytes(): Uint8Array {
  if (cachedSecretBytes) return cachedSecretBytes;
  const fromEnv = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (fromEnv && fromEnv.length >= 16) {
    cachedSecretBytes = new TextEncoder().encode(fromEnv);
    return cachedSecretBytes;
  }

  const row = db
    .prepare("SELECT value FROM app_runtime_secrets WHERE key = 'auth_session_secret'")
    .get() as { value: string } | undefined;

  if (row?.value) {
    cachedSecretBytes = new TextEncoder().encode(row.value);
    return cachedSecretBytes;
  }

  const generated = crypto.randomBytes(32).toString('base64url');
  db.prepare(
    `INSERT OR IGNORE INTO app_runtime_secrets (key, value, updated_at) VALUES ('auth_session_secret', ?, ?)`
  ).run(generated, Date.now());

  const persisted = db
    .prepare("SELECT value FROM app_runtime_secrets WHERE key = 'auth_session_secret'")
    .get() as { value: string } | undefined;

  cachedSecretBytes = new TextEncoder().encode(persisted?.value || generated);
  return cachedSecretBytes;
}

export function isServerSessionJwt(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson);
    return payload?.typ === 'tgk_session' && payload?.iss === 'tonygists-keep';
  } catch {
    return false;
  }
}

export function getOrCreateUserSessionState(uid: string): UserSessionStateRow {
  const existing = db
    .prepare('SELECT * FROM user_session_state WHERE uid = ?')
    .get(uid) as UserSessionStateRow | undefined;
  if (existing) return existing;

  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO user_session_state (uid, session_version, revoked_before_ms, min_iat_sec, last_logout_reason, updated_at)
     VALUES (?, 1, 0, 0, '', ?)`
  ).run(uid, now);

  return (
    (db
      .prepare('SELECT * FROM user_session_state WHERE uid = ?')
      .get(uid) as UserSessionStateRow | undefined) || {
      uid,
      session_version: 1,
      revoked_before_ms: 0,
      min_iat_sec: 0,
      last_logout_reason: '',
      updated_at: now,
    }
  );
}

export function checkFirebaseTokenAgainstSessionState(
  uid: string,
  payload: { iat?: number; auth_time?: number },
  options?: { allowInteractiveGrace?: boolean }
): UserSessionStateRow {
  const state = getOrCreateUserSessionState(uid);
  const iatSec = Number(payload?.iat || 0);
  if (state.min_iat_sec > 0 && iatSec > 0) {
    const threshold = options?.allowInteractiveGrace
      ? state.min_iat_sec - 1
      : state.min_iat_sec;
    if (iatSec < threshold) {
      throw new SessionRevokedError(
        'Your session has been signed out from another tab, browser, or device.'
      );
    }
  }
  return state;
}

async function signServerSessionJwt(params: {
  user: SessionUserIdentity;
  sessionId: string;
  sessionVersion: number;
}): Promise<string> {
  const secret = getSessionSecretBytes();
  return new SignJWT({
    typ: 'tgk_session',
    uid: params.user.uid,
    email: params.user.email,
    emailVerified: Boolean(params.user.emailVerified),
    name: params.user.name,
    avatarUrl: params.user.avatarUrl,
    sid: params.sessionId,
    sv: params.sessionVersion,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer('tonygists-keep')
    .setAudience('tonygists-keep-session')
    .setSubject(params.user.uid)
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SEC}s`)
    .sign(secret);
}

export async function createOrResumeSessionForUser(params: {
  user: SessionUserIdentity;
  firebasePayload: { iat?: number; auth_time?: number };
  mode?: 'login' | 'resume';
  existingSessionToken?: string;
  deviceLabel?: string;
  ipAddress?: string;
  userAgent?: string;
}): Promise<IssuedKeepSession> {
  const mode = params.mode === 'login' ? 'login' : 'resume';

  // If resuming with an existing server session token, validate it strictly first!
  if (mode === 'resume' && params.existingSessionToken) {
    const verified = await verifyServerSessionToken(params.existingSessionToken);
    if (verified.identity.uid !== params.user.uid) {
      throw new SessionRevokedError('Session does not match the signed-in account.');
    }
    const state = getOrCreateUserSessionState(params.user.uid);
    return {
      sessionToken: params.existingSessionToken,
      refreshToken: '',
      sessionId: verified.sessionId,
      sessionVersion: verified.sessionVersion,
      expiresAt: verified.expiresAt,
      revokedBeforeMs: state.revoked_before_ms,
    };
  }

  // On explicit login allow same-second token, on silent resume disallow pre-revocation tokens strictly
  const state = checkFirebaseTokenAgainstSessionState(params.user.uid, params.firebasePayload, {
    allowInteractiveGrace: mode === 'login',
  });

  if (mode === 'resume' && state.revoked_before_ms > 0) {
    const iatMs = Number(params.firebasePayload?.iat || 0) * 1000;
    const authTimeMs = Number(params.firebasePayload?.auth_time || 0) * 1000;
    if (authTimeMs > 0 && authTimeMs + 999 < state.revoked_before_ms && iatMs < state.min_iat_sec * 1000) {
      throw new SessionRevokedError('Your previous session was signed out globally.');
    }
  }

  const now = Date.now();
  const sessionId = `sess_${crypto.randomUUID()}`;
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const refreshHash = hashSha256(refreshToken);
  const accessExpiresAt = now + ACCESS_TOKEN_TTL_SEC * 1000;
  const sessionExpiresAt = now + REFRESH_TOKEN_TTL_MS;

  db.prepare(
    `INSERT INTO user_auth_sessions (
       session_id, uid, email, refresh_token_hash, session_version,
       device_label, ip_address, user_agent, created_at, last_seen_at, expires_at, revoked_at, revoke_reason
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '')`
  ).run(
    sessionId,
    params.user.uid,
    params.user.email || '',
    refreshHash,
    state.session_version,
    String(params.deviceLabel || 'web').slice(0, 80),
    String(params.ipAddress || '').slice(0, 80),
    String(params.userAgent || '').slice(0, 300),
    now,
    now,
    sessionExpiresAt
  );

  const sessionToken = await signServerSessionJwt({
    user: params.user,
    sessionId,
    sessionVersion: state.session_version,
  });

  return {
    sessionToken,
    refreshToken,
    sessionId,
    sessionVersion: state.session_version,
    expiresAt: accessExpiresAt,
    revokedBeforeMs: state.revoked_before_ms,
  };
}

export async function verifyServerSessionSignatureOnly(token: string): Promise<{
  uid: string;
  sessionId: string;
}> {
  const secret = getSessionSecretBytes();
  const verified = await jwtVerify(token, secret, {
    issuer: 'tonygists-keep',
    audience: 'tonygists-keep-session',
  });
  const payload = verified.payload as any;
  const uid = String(payload?.uid || payload?.sub || '');
  const sid = String(payload?.sid || '');
  if (!uid || !sid) {
    throw new Error('Malformed session token');
  }
  return { uid, sessionId: sid };
}

export async function verifyServerSessionToken(token: string): Promise<{
  identity: SessionUserIdentity;
  sessionId: string;
  sessionVersion: number;
  expiresAt: number;
}> {
  const secret = getSessionSecretBytes();
  let payload: any;
  try {
    const verified = await jwtVerify(token, secret, {
      issuer: 'tonygists-keep',
      audience: 'tonygists-keep-session',
    });
    payload = verified.payload;
  } catch (err: any) {
    throw new Error(err?.message || 'Invalid or expired session token');
  }

  const uid = String(payload?.uid || payload?.sub || '');
  const sid = String(payload?.sid || '');
  const sv = Number(payload?.sv || 0);
  if (!uid || !sid || !Number.isFinite(sv) || sv <= 0) {
    throw new Error('Malformed session token');
  }

  const state = getOrCreateUserSessionState(uid);
  if (state.session_version !== sv) {
    throw new SessionRevokedError('This session is no longer active. Please sign in again.');
  }

  const row = db
    .prepare('SELECT session_id, uid, session_version, expires_at, revoked_at FROM user_auth_sessions WHERE session_id = ?')
    .get(sid) as
    | {
        session_id: string;
        uid: string;
        session_version: number;
        expires_at: number;
        revoked_at: number | null;
      }
    | undefined;

  const now = Date.now();
  if (!row || row.uid !== uid || row.revoked_at !== null || row.session_version !== state.session_version) {
    throw new SessionRevokedError('This session was revoked. Please sign in again.');
  }
  if (row.expires_at <= now) {
    throw new Error('Session expired');
  }

  // Update last_seen_at opportunistically (throttled to reduce write churn)
  db.prepare('UPDATE user_auth_sessions SET last_seen_at = ? WHERE session_id = ? AND last_seen_at < ?').run(
    now,
    sid,
    now - 30_000
  );

  return {
    identity: {
      uid,
      email: String(payload.email || ''),
      emailVerified: Boolean(payload.emailVerified),
      name: String(payload.name || payload.email || 'Tonygists Keep User'),
      avatarUrl: String(payload.avatarUrl || ''),
    },
    sessionId: sid,
    sessionVersion: sv,
    expiresAt: Number(payload.exp ? payload.exp * 1000 : now + ACCESS_TOKEN_TTL_SEC * 1000),
  };
}

export async function refreshServerSession(params: {
  refreshToken: string;
  userFallback?: Partial<SessionUserIdentity>;
}): Promise<IssuedKeepSession> {
  const cleanRefresh = String(params.refreshToken || '').trim();
  if (!cleanRefresh) {
    throw new SessionRevokedError('Missing refresh token.');
  }

  const refreshHash = hashSha256(cleanRefresh);
  const row = db
    .prepare('SELECT * FROM user_auth_sessions WHERE refresh_token_hash = ? LIMIT 1')
    .get(refreshHash) as any;

  if (!row) {
    throw new SessionRevokedError('Refresh token is invalid or revoked.');
  }

  const state = getOrCreateUserSessionState(String(row.uid));
  const now = Date.now();
  if (row.revoked_at !== null || Number(row.session_version) !== state.session_version) {
    throw new SessionRevokedError('Your session has been revoked across all devices.');
  }
  if (Number(row.expires_at) <= now) {
    throw new SessionRevokedError('Your session has expired. Please sign in again.');
  }

  const nextRefresh = crypto.randomBytes(32).toString('base64url');
  const nextRefreshHash = hashSha256(nextRefresh);
  const nextExpiresAt = now + REFRESH_TOKEN_TTL_MS;

  db.prepare(
    `UPDATE user_auth_sessions
     SET refresh_token_hash = ?, last_seen_at = ?, expires_at = ?
     WHERE session_id = ? AND revoked_at IS NULL`
  ).run(nextRefreshHash, now, nextExpiresAt, row.session_id);

  const prefs = db
    .prepare('SELECT email, name, avatar_url FROM user_preferences WHERE uid = ?')
    .get(row.uid) as { email?: string; name?: string; avatar_url?: string } | undefined;

  const identity: SessionUserIdentity = {
    uid: String(row.uid),
    email: params.userFallback?.email || row.email || prefs?.email || '',
    emailVerified: params.userFallback?.emailVerified ?? true,
    name: params.userFallback?.name || prefs?.name || row.email || 'Tonygists Keep User',
    avatarUrl: params.userFallback?.avatarUrl || prefs?.avatar_url || '',
  };

  const sessionToken = await signServerSessionJwt({
    user: identity,
    sessionId: String(row.session_id),
    sessionVersion: state.session_version,
  });

  return {
    sessionToken,
    refreshToken: nextRefresh,
    sessionId: String(row.session_id),
    sessionVersion: state.session_version,
    expiresAt: now + ACCESS_TOKEN_TTL_SEC * 1000,
    revokedBeforeMs: state.revoked_before_ms,
  };
}

// ============================================================
// REAL-TIME PUSH HUB (SSE + WEBSOCKET) PER UID
// ============================================================

interface SseClient {
  res: express.Response;
  sessionId?: string;
}

interface WsClient {
  ws: WebSocket;
  sessionId?: string;
}

const sseClientsByUid = new Map<string, Set<SseClient>>();
const wsClientsByUid = new Map<string, Set<WsClient>>();

export function registerSessionSseClient(
  uid: string,
  res: express.Response,
  sessionId?: string
): () => void {
  const entry: SseClient = { res, sessionId };
  let set = sseClientsByUid.get(uid);
  if (!set) {
    set = new Set();
    sseClientsByUid.set(uid, set);
  }
  set.add(entry);

  const pingInterval = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      clearInterval(pingInterval);
    }
  }, 25_000);

  return () => {
    clearInterval(pingInterval);
    const bucket = sseClientsByUid.get(uid);
    if (bucket) {
      bucket.delete(entry);
      if (bucket.size === 0) {
        sseClientsByUid.delete(uid);
      }
    }
  };
}

function registerSessionWsClient(uid: string, ws: WebSocket, sessionId?: string): () => void {
  const entry: WsClient = { ws, sessionId };
  let set = wsClientsByUid.get(uid);
  if (!set) {
    set = new Set();
    wsClientsByUid.set(uid, set);
  }
  set.add(entry);

  return () => {
    const bucket = wsClientsByUid.get(uid);
    if (bucket) {
      bucket.delete(entry);
      if (bucket.size === 0) {
        wsClientsByUid.delete(uid);
      }
    }
  };
}

function broadcastRevocationToUid(
  uid: string,
  payload: {
    type: 'GLOBAL_LOGOUT';
    reason: string;
    uid: string;
    sessionVersion: number;
    revokedAtMs: number;
    initiatorSessionId?: string;
  }
) {
  const serialized = JSON.stringify(payload);

  const sseBucket = sseClientsByUid.get(uid);
  if (sseBucket && sseBucket.size > 0) {
    for (const client of Array.from(sseBucket)) {
      try {
        client.res.write(`event: session_revoked\ndata: ${serialized}\n\n`);
        client.res.end();
      } catch {
        // Ignore closed stream
      }
      sseBucket.delete(client);
    }
    sseClientsByUid.delete(uid);
  }

  const wsBucket = wsClientsByUid.get(uid);
  if (wsBucket && wsBucket.size > 0) {
    for (const client of Array.from(wsBucket)) {
      try {
        if (client.ws.readyState === 1) {
          client.ws.send(serialized);
        }
        client.ws.close(4401, SESSION_REVOKED_CODE);
      } catch {
        // Ignore closed socket
      }
      wsBucket.delete(client);
    }
    wsClientsByUid.delete(uid);
  }
}

export function revokeAllSessionsForUid(params: {
  uid: string;
  reason?: string;
  initiatorSessionId?: string;
}): {
  uid: string;
  sessionVersion: number;
  revokedAtMs: number;
  revokedCount: number;
} {
  const { uid, reason = 'user_sign_out', initiatorSessionId } = params;
  const now = Date.now();
  const minIatSec = Math.floor(now / 1000) + 1;

  const txResult = db.transaction(() => {
    const state = getOrCreateUserSessionState(uid);
    const nextVersion = state.session_version + 1;

    db.prepare(
      `UPDATE user_session_state
       SET session_version = ?,
           revoked_before_ms = MAX(revoked_before_ms, ?),
           min_iat_sec = MAX(min_iat_sec, ?),
           last_logout_reason = ?,
           updated_at = ?
       WHERE uid = ?`
    ).run(nextVersion, now, minIatSec, String(reason).slice(0, 120), now, uid);

    const sessionUpdate = db
      .prepare(
        `UPDATE user_auth_sessions
         SET revoked_at = ?, revoke_reason = ?
         WHERE uid = ? AND revoked_at IS NULL`
      )
      .run(now, String(reason).slice(0, 120), uid);

    db.prepare(
      `UPDATE admin_sessions
       SET is_active = 0, revoked_at = ?
       WHERE user_id = ? AND is_active = 1`
    ).run(now, uid);

    return {
      sessionVersion: nextVersion,
      revokedCount: Number(sessionUpdate.changes || 0),
    };
  })();

  broadcastRevocationToUid(uid, {
    type: 'GLOBAL_LOGOUT',
    reason: SESSION_REVOKED_CODE,
    uid,
    sessionVersion: txResult.sessionVersion,
    revokedAtMs: now,
    initiatorSessionId,
  });

  return {
    uid,
    sessionVersion: txResult.sessionVersion,
    revokedAtMs: now,
    revokedCount: txResult.revokedCount,
  };
}

export function attachSessionWebSocketServer(
  httpServer: HttpServer,
  verifyAnyToken: (
    token: string,
    sessionToken?: string
  ) => Promise<{ identity: SessionUserIdentity; sessionId?: string; sessionVersion: number }>
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
    const rawUrl = req.url || '';
    const pathname = rawUrl.split('?')[0];
    if (pathname !== '/ws/auth-session') {
      return;
    }

    const parsedUrl = new URL(rawUrl, 'http://localhost');
    const token =
      parsedUrl.searchParams.get('sessionToken') ||
      parsedUrl.searchParams.get('token') ||
      '';
    const firebaseToken = parsedUrl.searchParams.get('firebaseToken') || '';

    const primaryToken = firebaseToken || token;
    const secondarySession = firebaseToken ? token : undefined;

    if (!primaryToken) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    verifyAnyToken(primaryToken, secondarySession)
      .then((verified) => {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req, verified);
        });
      })
      .catch(() => {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
      });
  });

  wss.on(
    'connection',
    (
      ws: WebSocket,
      _req: IncomingMessage,
      verified: { identity: SessionUserIdentity; sessionId?: string; sessionVersion: number }
    ) => {
      const unregister = registerSessionWsClient(verified.identity.uid, ws, verified.sessionId);
      try {
        ws.send(
          JSON.stringify({
            type: 'SESSION_ACTIVE',
            uid: verified.identity.uid,
            sessionId: verified.sessionId || null,
            sessionVersion: verified.sessionVersion,
          })
        );
      } catch {
        // Ignore
      }
      ws.on('close', unregister);
      ws.on('error', unregister);
    }
  );

  return wss;
}
