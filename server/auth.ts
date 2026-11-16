import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import fs from 'fs';
import path from 'path';

let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || '';
if (!firebaseProjectId) {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      firebaseProjectId = cfg.projectId || '';
    }
  } catch {
    // Ignore config read error
  }
}

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export interface FirebaseUserIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<FirebaseUserIdentity> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase ID token');
  }
  if (!firebaseProjectId) {
    throw new Error('Firebase projectId is not configured');
  }

  const { payload } = await jwtVerify(idToken, FIREBASE_JWKS, {
    issuer: `https://securetoken.google.com/${firebaseProjectId}`,
    audience: firebaseProjectId,
  });

  const uid = String(payload.user_id || payload.sub || '');
  if (!uid) {
    throw new Error('Invalid Firebase token subject');
  }

  return {
    uid,
    email: String(payload.email || ''),
    emailVerified: Boolean(payload.email_verified),
    name: String(payload.name || payload.email || 'Tonygists Keep User'),
    avatarUrl: String(payload.picture || ''),
  };
}

export interface FirebaseAuthedRequest extends Request {
  firebaseUser?: FirebaseUserIdentity;
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export async function requireFirebaseAuth(
  req: FirebaseAuthedRequest,
  res: Response,
  next: NextFunction
) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    req.firebaseUser = await verifyFirebaseIdToken(token);
    next();
  } catch (err: any) {
    res.status(401).json({ error: err?.message || 'Invalid or expired Firebase token' });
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
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    const user = await verifyFirebaseIdToken(token);
    req.firebaseUser = user;
    if (!isAuthorizedAdmin(user)) {
      res.status(403).json({ error: 'Administrator access restricted to tonygists@gmail.com' });
      return;
    }
    next();
  } catch (err: any) {
    res.status(401).json({ error: err?.message || 'Invalid or expired Firebase token' });
  }
}

export async function optionalFirebaseAuth(
  req: FirebaseAuthedRequest,
  _res: Response,
  next: NextFunction
) {
  const token = extractBearerToken(req);
  if (token) {
    try {
      req.firebaseUser = await verifyFirebaseIdToken(token);
    } catch {
      // Ignore invalid optional token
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
