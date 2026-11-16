import type { D1Database, Fetcher, R2Bucket } from '@cloudflare/workers-types';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface WorkerEnv {
  DB: D1Database;
  MEDIA_BUCKET: R2Bucket;
  ASSETS?: Fetcher;
  GEMINI_API_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
  GOOGLE_CLIENT_ID?: string;
  MEDIA_SIGNING_KEY?: string;
  APP_URL?: string;
}

export interface AuthedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string;
}

const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export async function verifyBearerUser(
  authHeader: string | null,
  env: WorkerEnv
): Promise<AuthedUser> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Authentication required');
  }
  const token = authHeader.slice(7).trim();
  if (!token) throw new Error('Missing token');

  // 1. Try Firebase ID token when FIREBASE_PROJECT_ID is configured
  if (env.FIREBASE_PROJECT_ID) {
    try {
      const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
        issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
        audience: env.FIREBASE_PROJECT_ID,
      });
      const uid = String(payload.user_id || payload.sub || '');
      if (uid) {
        return {
          uid,
          email: String(payload.email || ''),
          emailVerified: Boolean(payload.email_verified),
          name: String(payload.name || payload.email || 'Tonygists Keep User'),
          avatarUrl: String(payload.picture || ''),
        };
      }
    } catch {
      // Fall through to Google ID token verification for standalone Cloudflare mode
    }
  }

  // 2. Standalone Cloudflare mode: verify Google OAuth ID token directly (no Firebase needed!)
  try {
    const verifyOpts: any = {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
    };
    if (env.GOOGLE_CLIENT_ID) {
      verifyOpts.audience = env.GOOGLE_CLIENT_ID;
    }
    const { payload } = await jwtVerify(token, GOOGLE_JWKS, verifyOpts);
    const uid = String(payload.sub || '');
    if (!uid) throw new Error('Missing subject claim');
    return {
      uid,
      email: String(payload.email || ''),
      emailVerified: Boolean(payload.email_verified),
      name: String(payload.name || payload.email || 'Tonygists Keep User'),
      avatarUrl: String(payload.picture || ''),
    };
  } catch (err: any) {
    throw new Error(err?.message || 'Invalid or expired authentication token');
  }
}

async function importHmacKey(secretSeed: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(secretSeed);
  const hashed = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', hashed, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

function getSigningSeed(env: WorkerEnv): string {
  return env.MEDIA_SIGNING_KEY || `tonygists-keep-worker-default:${env.FIREBASE_PROJECT_ID || 'd1'}`;
}

export async function signWorkerMediaKey(
  env: WorkerEnv,
  uid: string,
  filename: string
): Promise<string> {
  const key = await importHmacKey(getSigningSeed(env));
  const msg = new TextEncoder().encode(`${uid}/${filename}`);
  const sig = await crypto.subtle.sign('HMAC', key, msg);
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

export async function verifyWorkerMediaSig(
  env: WorkerEnv,
  uid: string,
  filename: string,
  sig: string | null
): Promise<boolean> {
  if (!sig) return false;
  const expected = await signWorkerMediaKey(env, uid, filename);
  return expected === sig;
}
