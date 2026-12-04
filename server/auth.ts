import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import fs from 'fs';
import path from 'path';
import {
  checkFirebaseTokenAgainstSessionState,
  getOrCreateUserSessionState,
  isServerSessionJwt,
  SESSION_REVOKED_CODE,
  SessionRevokedError,
  verifyServerSessionToken,
} from './sessionManager';

let firebaseProjectId = 'gen-lang-client-0985958594';
try {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (cfg.projectId) {
      firebaseProjectId = cfg.projectId;
    }
  }
} catch {
  // Ignore config read error
}

const DEFAULT_FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

let activeFirebaseJwks: ReturnType<typeof createRemoteJWKSet> = DEFAULT_FIREBASE_JWKS;

export function setFirebaseJwksForTesting(
  customJwks: ReturnType<typeof createRemoteJWKSet> | null
) {
  activeFirebaseJwks = customJwks || DEFAULT_FIREBASE_JWKS;
}

export interface FirebaseUserIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string;
}

export interface RawVerifiedFirebaseToken {
  identity: FirebaseUserIdentity;
  payload: {
    iat?: number;
    auth_time?: number;
    exp?: number;
  };
}

export async function verifyFirebaseIdTokenRaw(
  idToken: string
): Promise<RawVerifiedFirebaseToken> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase ID token');
  }
  if (!firebaseProjectId) {
    throw new Error('Firebase projectId is not configured');
  }

  const { payload } = await jwtVerify(idToken, activeFirebaseJwks, {
    issuer: `https://securetoken.google.com/${firebaseProjectId}`,
    audience: firebaseProjectId,
  });

  const uid = String(payload.user_id || payload.sub || '');
  if (!uid) {
    throw new Error('Invalid Firebase token subject');
  }

  return {
    identity: {
      uid,
      email: String(payload.email || ''),
      emailVerified: Boolean(payload.email_verified),
      name: String(payload.name || payload.email || 'Tonygists Keep User'),
      avatarUrl: String(payload.picture || ''),
    },
    payload: {
      iat: typeof payload.iat === 'number' ? payload.iat : undefined,
      auth_time: typeof payload.auth_time === 'number' ? payload.auth_time : undefined,
      exp: typeof payload.exp === 'number' ? payload.exp : undefined,
    },
  };
}

export interface VerifiedAuthContext {
  identity: FirebaseUserIdentity;
  sessionId?: string;
  sessionVersion: number;
  revokedBeforeMs: number;
}

export async function verifyAuthTokenAndSession(
  primaryToken: string,
  keepSessionToken?: string | null
): Promise<VerifiedAuthContext> {
  if (!primaryToken) {
    throw new Error('Missing authentication token');
  }

  if (isServerSessionJwt(primaryToken)) {
    const verified = await verifyServerSessionToken(primaryToken);
    const state = getOrCreateUserSessionState(verified.identity.uid);
    return {
      identity: verified.identity,
      sessionId: verified.sessionId,
      sessionVersion: verified.sessionVersion,
      revokedBeforeMs: state.revoked_before_ms,
    };
  }

  const rawFb = await verifyFirebaseIdTokenRaw(primaryToken);

  if (keepSessionToken && keepSessionToken.trim()) {
    const verifiedSess = await verifyServerSessionToken(keepSessionToken.trim());
    if (verifiedSess.identity.uid !== rawFb.identity.uid) {
      throw new SessionRevokedError('Session account mismatch.');
    }
    const state = getOrCreateUserSessionState(rawFb.identity.uid);
    return {
      identity: rawFb.identity,
      sessionId: verifiedSess.sessionId,
      sessionVersion: verifiedSess.sessionVersion,
      revokedBeforeMs: state.revoked_before_ms,
    };
  }

  const state = checkFirebaseTokenAgainstSessionState(rawFb.identity.uid, rawFb.payload);
  return {
    identity: rawFb.identity,
    sessionVersion: state.session_version,
    revokedBeforeMs: state.revoked_before_ms,
  };
}

export async function verifyFirebaseIdToken(idToken: string): Promise<FirebaseUserIdentity> {
  const ctx = await verifyAuthTokenAndSession(idToken);
  return ctx.identity;
}

export interface FirebaseAuthedRequest extends Request {
  firebaseUser?: FirebaseUserIdentity;
  authSession?: {
    sessionId?: string;
    sessionVersion: number;
    revokedBeforeMs: number;
  };
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export function extractKeepSessionHeader(req: Request): string | null {
  const hdr = req.headers['x-keep-session'];
  if (typeof hdr === 'string' && hdr.trim()) {
    return hdr.trim();
  }
  return null;
}

function sendAuthError(res: Response, err: any, fallbackMessage: string) {
  if (err instanceof SessionRevokedError || err?.code === SESSION_REVOKED_CODE) {
    res.status(401).json({
      error: err?.message || 'Your session has been signed out across all devices.',
      code: SESSION_REVOKED_CODE,
    });
    return;
  }
  res.status(401).json({ error: err?.message || fallbackMessage });
}

export async function requireFirebaseAuth(
  req: FirebaseAuthedRequest,
  res: Response,
  next: NextFunction
) {
  const token = extractBearerToken(req);
  const keepSess = extractKeepSessionHeader(req);
  if (!token && !keepSess) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    const ctx = await verifyAuthTokenAndSession(token || keepSess!, token ? keepSess : null);
    req.firebaseUser = ctx.identity;
    req.authSession = {
      sessionId: ctx.sessionId,
      sessionVersion: ctx.sessionVersion,
      revokedBeforeMs: ctx.revokedBeforeMs,
    };
    next();
  } catch (err: any) {
    sendAuthError(res, err, 'Invalid or expired authentication token');
  }
}

export const ADMIN_EMAIL = 'tonygists@gmail.com';

export function isAuthorizedAdmin(user?: FirebaseUserIdentity | null): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      user.email.trim().toLowerCase() === ADMIN_EMAIL
  );
}

export async function requireAdminAuth(
  req: FirebaseAuthedRequest,
  res: Response,
  next: NextFunction
) {
  const token = extractBearerToken(req);
  const keepSess = extractKeepSessionHeader(req);
  if (!token && !keepSess) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    const ctx = await verifyAuthTokenAndSession(token || keepSess!, token ? keepSess : null);
    req.firebaseUser = ctx.identity;
    req.authSession = {
      sessionId: ctx.sessionId,
      sessionVersion: ctx.sessionVersion,
      revokedBeforeMs: ctx.revokedBeforeMs,
    };
    if (!isAuthorizedAdmin(ctx.identity)) {
      res.status(403).json({ error: 'Administrator access restricted to tonygists@gmail.com' });
      return;
    }
    next();
  } catch (err: any) {
    sendAuthError(res, err, 'Invalid or expired authentication token');
  }
}

export async function optionalFirebaseAuth(
  req: FirebaseAuthedRequest,
  _res: Response,
  next: NextFunction
) {
  const token = extractBearerToken(req);
  const keepSess = extractKeepSessionHeader(req);
  if (token || keepSess) {
    try {
      const ctx = await verifyAuthTokenAndSession(token || keepSess!, token ? keepSess : null);
      req.firebaseUser = ctx.identity;
      req.authSession = {
        sessionId: ctx.sessionId,
        sessionVersion: ctx.sessionVersion,
        revokedBeforeMs: ctx.revokedBeforeMs,
      };
    } catch {
      // Ignore invalid/revoked optional token
    }
  }
  next();
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || 'anon'}:${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      res.status(429).json({ error: 'Too many requests, please try again shortly.' });
      return;
    }
    next();
  };
}
