import { createRemoteJWKSet, jwtVerify } from 'jose';

interface D1PreparedStatement {
  bind(...values: any[]): D1PreparedStatement;
  first<T = any>(colName?: string): Promise<T | null>;
  all<T = any>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<any[]>;
}

interface R2ObjectBody {
  body: ReadableStream;
  size: number;
  httpEtag?: string;
}

interface R2Bucket {
  head(key: string): Promise<{ size: number } | null>;
  get(key: string, options?: { range?: { offset?: number; length?: number } }): Promise<R2ObjectBody | null>;
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null, options?: { httpMetadata?: { contentType?: string; contentDisposition?: string } }): Promise<any>;
  delete(keys: string | string[]): Promise<void>;
}

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  APK_BUCKET?: R2Bucket;
  MEDIA_BUCKET?: R2Bucket;
  BUCKET?: R2Bucket;
  R2_BUCKET?: R2Bucket;
  STORAGE_BUCKET?: R2Bucket;
  KEEP_BUCKET?: R2Bucket;
  ATTACHMENTS_BUCKET?: R2Bucket;
  ASSETS?: Fetcher;
  PAYSTACK_SECRET_KEY?: string;
  PAYSTACK_PUBLIC_KEY?: string;
  R2_PUBLIC_URL?: string;
  R2_ACCOUNT_ID?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CF_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  ADMIN_PIN_HASHES?: string;
  [key: string]: any;
}

function isR2BucketLike(val: unknown): val is R2Bucket {
  if (!val || typeof val !== 'object') return false;
  const v = val as any;
  try {
    // Reject Cloudflare Fetcher (env.ASSETS / service bindings), D1, KV, Durable Objects, and Queue/AI bindings
    if (
      typeof v.fetch === 'function' ||
      typeof v.prepare === 'function' ||
      typeof v.batch === 'function' ||
      typeof v.exec === 'function' ||
      typeof v.dump === 'function' ||
      typeof v.getWithMetadata === 'function' ||
      typeof v.idFromName === 'function' ||
      typeof v.idFromString === 'function' ||
      typeof v.newUniqueId === 'function' ||
      typeof v.getByName === 'function'
    ) {
      return false;
    }
    // Reject Cloudflare workerd JSRPC RpcStub / Fetcher Proxy bindings whose `get` trap synthesizes
    // a wrapper function for ANY accessed property name (which previously triggered "RPC receiver does not implement 'put'").
    if (typeof v.__tgk_nonexistent_rpc_probe__ === 'function') {
      return false;
    }
    return (
      typeof v.put === 'function' &&
      typeof v.get === 'function' &&
      typeof v.head === 'function' &&
      typeof v.delete === 'function'
    );
  } catch {
    return false;
  }
}

function cleanWorkerSecretValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let val = raw.trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1).trim();
  }
  return val;
}

function readWorkerEnvVar(env: Env, key: string): string {
  const direct = env && typeof env === 'object' ? cleanWorkerSecretValue((env as any)[key]) : '';
  if (direct) return direct;
  try {
    const procEnv = (globalThis as any)?.process?.env;
    if (procEnv) {
      const fromProc = cleanWorkerSecretValue(procEnv[key]);
      if (fromProc) return fromProc;
    }
  } catch {
    // Ignore when process.env is unavailable
  }
  return '';
}

function resolveWorkerEnvWithAliases(
  env: Env,
  aliases: string[],
  fuzzyMatcher?: (upperKey: string, val: string) => boolean
): string {
  for (const key of aliases) {
    const val = readWorkerEnvVar(env, key);
    if (val) return val;
  }
  const upperAliases = new Set(aliases.map((a) => a.toUpperCase()));
  const sources: Array<Record<string, any>> = [];
  if (env && typeof env === 'object') sources.push(env as any);
  try {
    const procEnv = (globalThis as any)?.process?.env;
    if (procEnv && typeof procEnv === 'object') sources.push(procEnv);
  } catch {
    // Ignore
  }
  for (const src of sources) {
    for (const key of Object.keys(src)) {
      const val = cleanWorkerSecretValue(src[key]);
      if (!val) continue;
      const upper = key.trim().toUpperCase();
      if (upperAliases.has(upper) || (fuzzyMatcher && fuzzyMatcher(upper, val))) {
        return val;
      }
    }
  }
  return '';
}

function getWorkerPaystackSecretKey(env: Env): string {
  return resolveWorkerEnvWithAliases(
    env,
    [
      'PAYSTACK_SECRET_KEY',
      'PAYSTACK_SECRET',
      'PAYSTACK_LIVE_SECRET_KEY',
      'PAYSTACK_TEST_SECRET_KEY',
      'PAYSTACK_API_SECRET',
      'PAYSTACK_API_KEY',
      'PAYSTACK_SK',
    ],
    (upper, val) =>
      upper.includes('PAYSTACK') &&
      (upper.includes('SECRET') || val.startsWith('sk_')) &&
      !upper.includes('PUBLIC') &&
      !val.startsWith('pk_')
  );
}

function getWorkerPaystackPublicKey(env: Env): string {
  return resolveWorkerEnvWithAliases(
    env,
    [
      'PAYSTACK_PUBLIC_KEY',
      'PAYSTACK_PK',
      'PAYSTACK_LIVE_PUBLIC_KEY',
      'PAYSTACK_TEST_PUBLIC_KEY',
      'VITE_PAYSTACK_PUBLIC_KEY',
    ],
    (upper, val) =>
      upper.includes('PAYSTACK') &&
      (upper.includes('PUBLIC') || val.startsWith('pk_'))
  );
}

function encodeWorkerS3Path(bucket: string, key: string): string {
  const segments = [bucket, ...key.replace(/^\/+/, '').split('/')].map((seg) =>
    encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  );
  return `/${segments.join('/')}`;
}

async function hmacSha256Bytes(key: BufferSource | string, data: string): Promise<ArrayBuffer> {
  const keyBytes = typeof key === 'string' ? new TextEncoder().encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
}

async function sha256BytesHex(data: BufferSource | string): Promise<string> {
  const raw = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function toUint8ArrayBody(
  value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null
): Promise<Uint8Array> {
  if (value == null) return new Uint8Array(0);
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  const arr = await new Response(value).arrayBuffer();
  return new Uint8Array(arr);
}

function createWorkerR2S3Adapter(env: Env): R2Bucket | null {
  const accountId =
    readWorkerEnvVar(env, 'R2_ACCOUNT_ID') ||
    readWorkerEnvVar(env, 'CLOUDFLARE_ACCOUNT_ID') ||
    readWorkerEnvVar(env, 'CF_ACCOUNT_ID');
  const accessKeyId = readWorkerEnvVar(env, 'R2_ACCESS_KEY_ID');
  const secretAccessKey = readWorkerEnvVar(env, 'R2_SECRET_ACCESS_KEY');
  const bucketName =
    readWorkerEnvVar(env, 'R2_BUCKET_NAME') || 'tonygists-keep-apk';

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }

  const signedFetch = async (params: {
    method: 'HEAD' | 'GET' | 'PUT' | 'DELETE';
    key: string;
    body?: Uint8Array;
    contentType?: string;
    rangeHeader?: string;
  }): Promise<Response> => {
    const host = `${accountId}.r2.cloudflarestorage.com`;
    const canonicalUri = encodeWorkerS3Path(bucketName, params.key);
    const endpointUrl = `https://${host}${canonicalUri}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const region = 'auto';
    const service = 's3';
    const payloadBuf = params.body || new Uint8Array(0);
    const payloadHash = await sha256BytesHex(payloadBuf as unknown as BufferSource);

    const headerMap: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (params.contentType) headerMap['content-type'] = params.contentType;
    if (params.rangeHeader) headerMap['range'] = params.rangeHeader;

    const sortedKeys = Object.keys(headerMap).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [
      params.method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      await sha256BytesHex(canonicalRequest),
    ].join('\n');

    const kDate = await hmacSha256Bytes(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = await hmacSha256Bytes(kDate, region);
    const kService = await hmacSha256Bytes(kRegion, service);
    const kSigning = await hmacSha256Bytes(kService, 'aws4_request');
    const sigBuf = await hmacSha256Bytes(kSigning, stringToSign);
    const signature = Array.from(new Uint8Array(sigBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const headers: Record<string, string> = {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
    if (params.contentType) headers['Content-Type'] = params.contentType;
    if (params.rangeHeader) headers['Range'] = params.rangeHeader;

    return fetch(endpointUrl, {
      method: params.method,
      headers,
      body: params.method === 'PUT' ? (payloadBuf as unknown as BodyInit) : undefined,
    });
  };

  return {
    async head(key: string) {
      const res = await signedFetch({ method: 'HEAD', key });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 HEAD failed (${res.status}) for ${key}`);
      const size = Number(res.headers.get('content-length') || 0);
      return { size: Number.isFinite(size) ? size : 0 };
    },
    async get(key: string, options?: { range?: { offset?: number; length?: number } }) {
      let rangeHeader: string | undefined;
      if (options?.range && typeof options.range.offset === 'number') {
        const start = Math.max(0, options.range.offset);
        if (typeof options.range.length === 'number' && options.range.length > 0) {
          rangeHeader = `bytes=${start}-${start + options.range.length - 1}`;
        } else {
          rangeHeader = `bytes=${start}-`;
        }
      }
      const res = await signedFetch({ method: 'GET', key, rangeHeader });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`R2 GET failed (${res.status}) for ${key}`);
      const size = Number(res.headers.get('content-length') || 0);
      if (!res.body) return null;
      return {
        body: res.body,
        size: Number.isFinite(size) ? size : 0,
        httpEtag: res.headers.get('etag') || undefined,
      };
    },
    async put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null, options?: { httpMetadata?: { contentType?: string } }) {
      const bytes = await toUint8ArrayBody(value);
      const res = await signedFetch({
        method: 'PUT',
        key,
        body: bytes,
        contentType: options?.httpMetadata?.contentType,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`R2 PUT failed (${res.status}): ${text.slice(0, 200)}`);
      }
      return { key, size: bytes.byteLength };
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        const res = await signedFetch({ method: 'DELETE', key: k });
        if (!res.ok && res.status !== 404 && res.status !== 204) {
          throw new Error(`R2 DELETE failed (${res.status}) for ${k}`);
        }
      }
    },
  };
}

const PREFERRED_R2_BINDING_NAMES = [
  'APK_BUCKET',
  'MEDIA_BUCKET',
  'BUCKET',
  'R2_BUCKET',
  'STORAGE_BUCKET',
  'KEEP_BUCKET',
  'ATTACHMENTS_BUCKET',
  'NOTES_BUCKET',
  'TONYGISTS_KEEP_STORAGE',
  'TONYGISTS_KEEP_APK',
  'R2',
  'STORAGE',
  'FILES',
];

const NON_R2_BINDING_NAMES = new Set([
  'ASSETS',
  'DB',
  'D1',
  'KV',
  'AI',
  'QUEUE',
  'ANALYTICS',
  'BROWSER',
  'VECTORIZE',
  'HYPERDRIVE',
  'SEND_EMAIL',
  'RATE_LIMITER',
  'IMAGES',
  'CF_PAGES',
  'CF_PAGES_BRANCH',
  'CF_PAGES_COMMIT_SHA',
  'CF_PAGES_URL',
]);

function resolveWorkerR2(env: Env): { bucket: R2Bucket | null; source: 'binding' | 's3' | 'none' } {
  if (env && typeof env === 'object') {
    for (const name of PREFERRED_R2_BINDING_NAMES) {
      try {
        const candidate = (env as any)[name];
        if (isR2BucketLike(candidate)) {
          return { bucket: candidate, source: 'binding' };
        }
      } catch {
        // Ignore getter errors
      }
    }

    const discoveredKeys = new Set<string>();
    try {
      for (const k of Object.keys(env)) discoveredKeys.add(k);
    } catch {
      // Ignore proxy enumeration restrictions
    }
    try {
      for (const k of Object.getOwnPropertyNames(env)) discoveredKeys.add(k);
    } catch {
      // Ignore ownPropertyNames restrictions
    }
    try {
      for (const k in env) discoveredKeys.add(k);
    } catch {
      // Ignore for-in restrictions
    }

    const lowerPreferred = new Set(PREFERRED_R2_BINDING_NAMES.map((n) => n.toLowerCase()));
    for (const k of discoveredKeys) {
      if (NON_R2_BINDING_NAMES.has(k.toUpperCase())) continue;
      if (lowerPreferred.has(k.toLowerCase())) {
        try {
          const candidate = (env as any)[k];
          if (isR2BucketLike(candidate)) {
            return { bucket: candidate, source: 'binding' };
          }
        } catch {
          // Ignore getter errors
        }
      }
    }

    for (const k of discoveredKeys) {
      if (NON_R2_BINDING_NAMES.has(k.toUpperCase())) continue;
      try {
        const candidate = (env as any)[k];
        if (isR2BucketLike(candidate)) {
          return { bucket: candidate, source: 'binding' };
        }
      } catch {
        // Ignore getter errors
      }
    }
  }

  const s3Adapter = createWorkerR2S3Adapter(env);
  if (s3Adapter) {
    return { bucket: s3Adapter, source: 's3' };
  }

  return { bucket: null, source: 'none' };
}

function getWorkerR2Bucket(env: Env): R2Bucket | null {
  return resolveWorkerR2(env).bucket;
}

interface FirebaseIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string;
}

const ADMIN_EMAIL = 'tonygists@gmail.com';
const DEFAULT_LABELS = ['Personal', 'Work', 'Ideas', 'Shopping'];
const PREMIUM_PRICE_KOBO = 100000;
const PREMIUM_PRICE_NGN = 1000;
const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PIN_LOCKOUT_THRESHOLD = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;
const DEFAULT_PIN_HASHES: Array<{ slot: string; hash: string }> = [
  { slot: 'pin_slot_1', hash: 'd86b8a0d815f9d563f45bc725e617e8a1bcbe646b9fe7c91630d362276dc51ed' },
  { slot: 'pin_slot_2', hash: 'ff7b6af86f8c7d9401bd7ad12a06df490e118bf7edcb448d98d1709b531df5f7' },
  { slot: 'pin_slot_3', hash: '232f142fd9dd884e70819f559d3d9e3edade5f182db046f2056b8996d01c1571' },
];

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Keep-Session, X-Admin-Session, X-APK-Filename, X-App-Name, X-App-Version, X-Version-Code, X-Release-Date, X-Release-Notes, X-Button-Text, X-Is-Active',
      ...extraHeaders,
    },
  });
}

async function verifyFirebaseAuth(request: Request, env: Env): Promise<FirebaseIdentity | null> {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const projectId = 'gen-lang-client-0985958594';
  const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
  });

  const uid = String(payload.user_id || payload.sub || '');
  if (!uid) return null;

  return {
    uid,
    email: String(payload.email || ''),
    emailVerified: Boolean(payload.email_verified),
    name: String(payload.name || payload.email || 'Tonygists Keep User'),
    avatarUrl: String(payload.picture || ''),
  };
}

function isAuthorizedAdmin(user: FirebaseIdentity | null): boolean {
  return Boolean(user && user.emailVerified && user.email.trim().toLowerCase() === ADMIN_EMAIL);
}

async function signMediaKey(_env: Env, uid: string, filename: string): Promise<string> {
  const secret = 'tonygists-keep-gen-lang-client-0985958594-r2-media-v1';
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${uid}/${filename}`));
  return btoa(String.fromCharCode(...new Uint8Array(sigBuf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function verifyMediaSig(env: Env, uid: string, filename: string, sig: string | null): Promise<boolean> {
  if (!sig) return false;
  const expected = await signMediaKey(env, uid, filename);
  return sig === expected;
}

function validateHttpsUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: false, error: 'Download URL is required.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS or HTTP download URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Download URL must start with https:// or http://' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return { ok: false, error: 'Localhost URLs cannot be used as public Android download links.' };
  }
  return { ok: true, url: parsed.toString() };
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.split(',')[1] : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha512Hex(secret: string, data: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, data as BufferSource);
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getWorkerR2PublicBase(env: Env): string {
  return String(env.R2_PUBLIC_URL || 'https://download.tonygists.name.ng').trim().replace(/\/+$/, '');
}

function buildWorkerR2PublicUrl(env: Env, key: string): string {
  return `${getWorkerR2PublicBase(env)}/${key.replace(/^\/+/, '')}`;
}

async function resolveWorkerUserAccess(env: Env, user: FirebaseIdentity, adminSessionToken = '') {
  const now = Date.now();
  const isAdminEmail =
    Boolean(user.emailVerified) && user.email.trim().toLowerCase() === ADMIN_EMAIL;

  let isAdminPinSession = false;
  if (adminSessionToken && env.DB) {
    const tokenHash = await sha256Hex(adminSessionToken);
    const sess = await env.DB.prepare(
      `SELECT id FROM admin_sessions WHERE user_id = ? AND token_hash = ? AND is_active = 1 AND expires_at > ? LIMIT 1`
    )
      .bind(user.uid, tokenHash, now)
      .first<any>()
      .catch(() => null);
    if (sess) isAdminPinSession = true;
  }

  const latestSub = env.DB
    ? await env.DB.prepare(
        `SELECT * FROM subscriptions WHERE user_id = ? AND status != 'pending' ORDER BY updated_at DESC LIMIT 1`
      )
        .bind(user.uid)
        .first<any>()
        .catch(() => null)
    : null;

  let isSubscriptionActive = Boolean(
    latestSub &&
      (latestSub.status === 'active' || latestSub.status === 'non_renewing') &&
      Number(latestSub.expiration_date || 0) > now
  );

  if (
    env.DB &&
    latestSub &&
    (latestSub.status === 'active' || latestSub.status === 'non_renewing') &&
    Number(latestSub.expiration_date || 0) > 0 &&
    Number(latestSub.expiration_date || 0) <= now
  ) {
    await env.DB.prepare(`UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ?`)
      .bind(now, latestSub.id)
      .run()
      .catch(() => {});
    isSubscriptionActive = false;
    latestSub.status = 'expired';
  }

  const isAdmin = isAdminEmail || isAdminPinSession;
  const tier = isAdmin ? 'admin' : isSubscriptionActive ? 'premium' : 'free';
  const hasPremiumAccess = isAdmin || isSubscriptionActive;

  if (env.DB) {
    await env.DB.prepare(
      `INSERT INTO user_accounts (uid, email, name, role, has_premium_access, admin_pin_verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uid) DO UPDATE SET
         email = COALESCE(NULLIF(excluded.email, ''), user_accounts.email),
         name = COALESCE(NULLIF(excluded.name, ''), user_accounts.name),
         role = excluded.role,
         has_premium_access = excluded.has_premium_access,
         admin_pin_verified = excluded.admin_pin_verified,
         updated_at = excluded.updated_at`
    )
      .bind(user.uid, user.email || '', user.name || '', tier, hasPremiumAccess ? 1 : 0, isAdminPinSession ? 1 : 0, now, now)
      .run()
      .catch(() => {});
  }

  return {
    tier,
    hasPremiumAccess,
    isAdmin,
    isAdminEmail,
    isAdminPinSession,
    label: isAdmin
      ? isAdminEmail
        ? 'Admin · Permanent Premium Access'
        : 'Admin PIN · Permanent Premium Access'
      : isSubscriptionActive
        ? latestSub.status === 'non_renewing'
          ? 'Premium (Cancels at Period End)'
          : 'Premium · ₦1,000/month'
        : 'Free Plan (Text, Drawing & Checklists)',
    currentPeriodEndMs: isSubscriptionActive ? Number(latestSub.expiration_date) : null,
    subscription: latestSub
      ? {
          status: latestSub.status,
          planCode: latestSub.plan_code || '',
          subscriptionCode: latestSub.paystack_subscription_code || '',
          amountKobo: Number(latestSub.amount_kobo) || PREMIUM_PRICE_KOBO,
          currency: latestSub.currency || 'NGN',
          startDate: latestSub.start_date ? Number(latestSub.start_date) : null,
          expirationDate: latestSub.expiration_date ? Number(latestSub.expiration_date) : null,
          nextBillingDate: latestSub.next_billing_date ? Number(latestSub.next_billing_date) : null,
          paymentReference: latestSub.payment_reference || '',
        }
      : null,
  };
}

async function getAnalytics(db: D1Database, cfg: any) {
  const now = Date.now();
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const monthAgo = now - 30 * 24 * 60 * 60 * 1000;

  const totalRow = await db.prepare('SELECT COUNT(*) AS c FROM android_download_events').first<{ c: number }>();
  const todayRow = await db
    .prepare('SELECT COUNT(*) AS c FROM android_download_events WHERE downloaded_at >= ?')
    .bind(todayStart.getTime())
    .first<{ c: number }>();
  const weekRow = await db
    .prepare('SELECT COUNT(*) AS c FROM android_download_events WHERE downloaded_at >= ?')
    .bind(weekAgo)
    .first<{ c: number }>();
  const monthRow = await db
    .prepare('SELECT COUNT(*) AS c FROM android_download_events WHERE downloaded_at >= ?')
    .bind(monthAgo)
    .first<{ c: number }>();

  let statusLabel = 'Not configured';
  if (cfg) {
    if (!cfg.is_active) statusLabel = 'Disabled';
    else if (cfg.download_source === 'apk' && cfg.r2_object_key) statusLabel = 'Active (Uploaded APK)';
    else if (cfg.download_source === 'url' && cfg.download_url) statusLabel = 'Active (HTTPS URL)';
    else statusLabel = 'Incomplete configuration';
  }

  return {
    totalDownloads: totalRow?.c || 0,
    downloadsToday: todayRow?.c || 0,
    downloadsThisWeek: weekRow?.c || 0,
    downloadsThisMonth: monthRow?.c || 0,
    activeVersion: cfg?.app_version || null,
    fileSizeBytes: cfg?.file_size_bytes || 0,
    lastUploadAt: cfg?.uploaded_at || null,
    statusLabel,
  };
}

async function recordDownload(request: Request, db: D1Database, cfg: any, bytesServed: number) {
  try {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const ua = request.headers.get('User-Agent') || 'unknown';
    const bucket = Math.floor(Date.now() / (30 * 60 * 1000));
    const dedupKey = (await sha256Hex(`${ip}|${ua}|${cfg.app_version}|${bucket}`)).slice(0, 32);
    const cutoff = Date.now() - 30 * 60 * 1000;
    const existing = await db
      .prepare('SELECT id FROM android_download_events WHERE dedup_key = ? AND downloaded_at >= ? LIMIT 1')
      .bind(dedupKey, cutoff)
      .first();
    if (existing) return;

    await db
      .prepare(
        `INSERT INTO android_download_events (id, release_id, app_version, download_source, dedup_key, downloaded_at, bytes_served)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        crypto.randomUUID(),
        String(cfg.id || 'active'),
        String(cfg.app_version || ''),
        String(cfg.download_source || 'url'),
        dedupKey,
        Date.now(),
        bytesServed
      )
      .run();
  } catch {
    // Non-fatal analytics failure
  }
}

function resolveMimeExtension(mimeType: string, filename = '', safeKind = 'image'): string {
  const lower = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (lower === 'image/png') return 'png';
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'jpg';
  if (lower === 'image/webp') return 'webp';
  if (lower === 'image/gif') return 'gif';
  if (lower === 'image/svg+xml') return 'svg';
  if (lower.includes('heic') || lower.includes('heif')) return 'heic';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('flac')) return 'flac';
  if (lower.includes('3gpp')) return '3gp';
  if (lower.includes('amr')) return 'amr';
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = filename.slice(dotIdx + 1).toLowerCase();
    if (/^[a-z0-9]{2,5}$/.test(ext)) return ext;
  }
  return safeKind === 'audio' ? 'mp3' : 'bin';
}

function inferContentTypeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a') || lower.endsWith('.aac')) return 'audio/mp4';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.ogg') || lower.endsWith('.opus')) return 'audio/ogg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.3gp')) return 'audio/3gpp';
  if (lower.endsWith('.amr')) return 'audio/amr';
  return 'application/octet-stream';
}

interface WorkerCleanupTarget {
  attachmentId: string;
  r2ObjectKey: string;
  thumbnailR2Key?: string;
}

async function deleteR2ObjectAndVerify(bucket: R2Bucket, key: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!key) return { ok: true };
  try {
    await bucket.delete(key);
    const stillExists = await bucket.head(key);
    if (stillExists) {
      return { ok: false, error: `R2 verification failed: ${key} still exists after delete` };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || `Failed to delete R2 object ${key}` };
  }
}

async function enqueueAndExecuteWorkerCleanup(
  env: Env,
  uid: string,
  noteId: string,
  targets: WorkerCleanupTarget[],
  reason: 'note_deleted' | 'attachment_deleted' | 'trash_emptied' | 'trash_expired'
) {
  const now = Date.now();
  const auditId = crypto.randomUUID();
  const r2Bucket = getWorkerR2Bucket(env);
  if (targets.length === 0) {
    if (env.DB) {
      await env.DB.prepare(
        `INSERT INTO r2_cleanup_audit (id, user_id, note_id, trigger_action, expected_count, deleted_count, failed_count, verified_clean, details_json, created_at)
         VALUES (?, ?, ?, ?, 0, 0, 0, 1, '{}', ?)`
      )
        .bind(auditId, uid, noteId, reason, now)
        .run()
        .catch(() => {});
    }
    return { auditId, noteId, expectedCount: 0, deletedCount: 0, failedCount: 0, verifiedClean: true, failures: [] as any[] };
  }

  if (!r2Bucket) {
    return {
      auditId,
      noteId,
      expectedCount: targets.length,
      deletedCount: 0,
      failedCount: targets.length,
      verifiedClean: false,
      failures: targets.map((t) => ({ r2ObjectKey: t.r2ObjectKey, error: 'R2 bucket binding not configured' })),
    };
  }

  const entries = targets.map((t) => ({ queueId: crypto.randomUUID(), ...t }));
  if (env.DB) {
    await env.DB.batch(
      entries.map((item) =>
        env.DB!.prepare(
          `INSERT INTO r2_cleanup_queue (id, user_id, note_id, attachment_id, r2_object_key, thumbnail_r2_key, reason, status, attempts, last_error, next_retry_at, verified_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, '', ?, NULL, ?, ?)`
        ).bind(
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
        )
      )
    ).catch(() => {});
  }

  let deletedCount = 0;
  let failedCount = 0;
  const failures: Array<{ r2ObjectKey: string; error: string }> = [];

  for (const item of entries) {
    const referencedMain = await isWorkerObjectReferencedElsewhere(env, item.r2ObjectKey, item.attachmentId, noteId);
    const referencedThumb = item.thumbnailR2Key
      ? await isWorkerObjectReferencedElsewhere(env, item.thumbnailR2Key, item.attachmentId, noteId)
      : false;

    const mainRes = referencedMain
      ? ({ ok: true } as const)
      : await deleteR2ObjectAndVerify(r2Bucket, item.r2ObjectKey);
    const thumbRes =
      item.thumbnailR2Key && !referencedThumb
        ? await deleteR2ObjectAndVerify(r2Bucket, item.thumbnailR2Key)
        : ({ ok: true } as const);

    const stepTime = Date.now();
    if (mainRes.ok && thumbRes.ok) {
      deletedCount += 1;
      if (env.DB) {
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE r2_cleanup_queue SET status = 'verified_deleted', attempts = attempts + 1, last_error = ?, verified_at = ?, updated_at = ? WHERE id = ?`
          ).bind(referencedMain ? 'skipped_referenced_elsewhere' : '', stepTime, stepTime, item.queueId),
          env.DB.prepare(`DELETE FROM note_attachments WHERE (id = ? OR (r2_object_key = ? AND note_id = ?)) AND user_id = ?`).bind(
            item.attachmentId || '__none__',
            item.r2ObjectKey,
            noteId,
            uid
          ),
          env.DB.prepare(`DELETE FROM media_objects WHERE storage_key = ? AND uid = ?`).bind(item.r2ObjectKey, uid),
        ]).catch(() => {});
      }
    } else {
      failedCount += 1;
      const errMsg = !mainRes.ok ? mainRes.error : !thumbRes.ok ? thumbRes.error : 'R2 deletion error';
      failures.push({ r2ObjectKey: item.r2ObjectKey, error: errMsg });
      if (env.DB) {
        await env.DB.prepare(
          `UPDATE r2_cleanup_queue SET status = 'retrying', attempts = attempts + 1, last_error = ?, next_retry_at = ?, updated_at = ? WHERE id = ?`
        )
          .bind(errMsg, stepTime + 30_000, stepTime, item.queueId)
          .run()
          .catch(() => {});
      }
    }
  }

  const verifiedClean = failedCount === 0;
  if (env.DB) {
    await env.DB.prepare(
      `INSERT INTO r2_cleanup_audit (id, user_id, note_id, trigger_action, expected_count, deleted_count, failed_count, verified_clean, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(auditId, uid, noteId, reason, targets.length, deletedCount, failedCount, verifiedClean ? 1 : 0, JSON.stringify({ failures }), Date.now())
      .run()
      .catch(() => {});
  }

  return { auditId, noteId, expectedCount: targets.length, deletedCount, failedCount, verifiedClean, failures };
}

async function isWorkerObjectReferencedElsewhere(
  env: Env,
  objectKey: string,
  excludingAttachmentId: string,
  excludingNoteId: string
): Promise<boolean> {
  if (!objectKey || !env.DB) return false;
  if (excludingAttachmentId) {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS c FROM note_attachments
       WHERE (r2_object_key = ? OR thumbnail_r2_key = ?)
         AND id != ?`
    )
      .bind(objectKey, objectKey, excludingAttachmentId)
      .first<{ c: number }>()
      .catch(() => ({ c: 0 }));
    return (row?.c || 0) > 0;
  }
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM note_attachments
     WHERE (r2_object_key = ? OR thumbnail_r2_key = ?)
       AND note_id != ?`
  )
    .bind(objectKey, objectKey, excludingNoteId || '')
    .first<{ c: number }>()
    .catch(() => ({ c: 0 }));
  return (row?.c || 0) > 0;
}

async function processWorkerCleanupQueue(env: Env, uid?: string, forceNow = false) {
  const r2Bucket = getWorkerR2Bucket(env);
  if (!env.DB || !r2Bucket) return { processed: 0, verifiedDeleted: 0, stillFailing: 0 };
  const now = Date.now();
  const stmt = uid
    ? env.DB.prepare(
        `SELECT * FROM r2_cleanup_queue WHERE user_id = ? AND status IN ('pending', 'retrying') ${
          forceNow ? '' : 'AND next_retry_at <= ?'
        } ORDER BY next_retry_at ASC LIMIT 50`
      ).bind(...(forceNow ? [uid] : [uid, now]))
    : env.DB.prepare(
        `SELECT * FROM r2_cleanup_queue WHERE status IN ('pending', 'retrying') ${
          forceNow ? '' : 'AND next_retry_at <= ?'
        } ORDER BY next_retry_at ASC LIMIT 50`
      ).bind(...(forceNow ? [] : [now]));

  const rows = (await stmt.all<any>()).results || [];
  let verifiedDeleted = 0;
  let stillFailing = 0;

  for (const row of rows) {
    const referencedMain = await isWorkerObjectReferencedElsewhere(env, row.r2_object_key, row.attachment_id, row.note_id);
    const referencedThumb = row.thumbnail_r2_key
      ? await isWorkerObjectReferencedElsewhere(env, row.thumbnail_r2_key, row.attachment_id, row.note_id)
      : false;

    const mainRes = referencedMain
      ? ({ ok: true } as const)
      : await deleteR2ObjectAndVerify(r2Bucket, row.r2_object_key);
    const thumbRes =
      row.thumbnail_r2_key && !referencedThumb
        ? await deleteR2ObjectAndVerify(r2Bucket, row.thumbnail_r2_key)
        : ({ ok: true } as const);
    const stepTime = Date.now();

    if (mainRes.ok && thumbRes.ok) {
      verifiedDeleted += 1;
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE r2_cleanup_queue SET status = 'verified_deleted', attempts = attempts + 1, last_error = ?, verified_at = ?, updated_at = ? WHERE id = ?`
        ).bind(referencedMain ? 'skipped_referenced_elsewhere' : '', stepTime, stepTime, row.id),
        env.DB.prepare(`DELETE FROM note_attachments WHERE (id = ? OR (r2_object_key = ? AND note_id = ?)) AND user_id = ?`).bind(
          row.attachment_id || '__none__',
          row.r2_object_key,
          row.note_id,
          row.user_id
        ),
        env.DB.prepare(`DELETE FROM media_objects WHERE storage_key = ? AND uid = ?`).bind(row.r2_object_key, row.user_id),
      ]);
    } else {
      stillFailing += 1;
      const errMsg = !mainRes.ok ? mainRes.error : !thumbRes.ok ? thumbRes.error : 'Retry failed';
      const nextAttempts = Number(row.attempts || 0) + 1;
      const backoffMs = Math.min(3600_000, 30_000 * Math.pow(2, Math.min(nextAttempts, 8)));
      const nextStatus = nextAttempts >= 20 ? 'failed' : 'retrying';
      await env.DB.prepare(
        `UPDATE r2_cleanup_queue SET status = ?, attempts = ?, last_error = ?, next_retry_at = ?, updated_at = ? WHERE id = ?`
      )
        .bind(nextStatus, nextAttempts, errMsg, stepTime + backoffMs, stepTime, row.id)
        .run();
    }
  }

  return { processed: rows.length, verifiedDeleted, stillFailing };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Keep-Session, X-Admin-Session, X-APK-Filename, X-App-Name, X-App-Version, X-Version-Code, X-Release-Date, X-Release-Notes, X-Button-Text, X-Is-Active',
        },
      });
    }

    try {
      const r2Resolution = resolveWorkerR2(env);
      const r2Bucket = r2Resolution.bucket;
      const url = new URL(request.url);
      const rawPathname = url.pathname;
      const pathname = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, '') : rawPathname;

      if (pathname === '/robots.txt' && request.method === 'GET') {
        return new Response(
          [
            'User-agent: *',
            'Allow: /',
            'Disallow: /api/',
            'Disallow: /android-app-download-management',
            'Disallow: /homepage-promotions',
            '',
            `Sitemap: ${url.origin}/sitemap.xml`,
          ].join('\n'),
          {
            status: 200,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'public, max-age=3600',
            },
          }
        );
      }

      if (pathname === '/sitemap.xml' && request.method === 'GET') {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${url.origin}/</loc>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${url.origin}/about</loc>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
  </url>
</urlset>`,
          {
            status: 200,
            headers: {
              'Content-Type': 'application/xml; charset=utf-8',
              'Cache-Control': 'public, max-age=3600',
            },
          }
        );
      }

      if (pathname !== '/api' && !pathname.startsWith('/api/')) {
        if (!env.ASSETS) {
          return json({ error: 'Not found' }, 404);
        }
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status === 404 && !pathname.includes('.')) {
          return env.ASSETS.fetch(new Request(new URL('/index.html', request.url).toString(), request));
        }
        return assetRes;
      }

      if (pathname === '/api/health' && request.method === 'GET') {
        return json({
          ok: true,
          timestamp: Date.now(),
          runtime: 'cloudflare-worker',
          bindings: {
            db: Boolean(env.DB),
            r2: Boolean(r2Bucket),
            r2Source: r2Resolution.source,
            r2PublicUrl: getWorkerR2PublicBase(env),
          },
        });
      }

    // ---------- PUBLIC ANDROID APP CONFIG & DOWNLOAD ----------
    if ((pathname === '/api/android-app' || pathname === '/api/public/apk') && request.method === 'GET') {
      if (!env.DB) {
        return json({ active: false, config: null, release: null }, 200, { 'Cache-Control': 'no-store' });
      }
      const cfg = await env.DB.prepare('SELECT * FROM android_app_config WHERE id = ?').bind('active').first<any>();
      const valid =
        cfg &&
        Boolean(cfg.is_active) &&
        ((cfg.download_source === 'apk' && Boolean(cfg.r2_object_key)) ||
          (cfg.download_source === 'url' && Boolean(cfg.download_url)));
      const releaseObj = valid
        ? {
            appName: cfg.app_name || 'Tonygists Keep',
            version: cfg.app_version || '1.0.0',
            versionCode: cfg.version_code || 1,
            fileSize: cfg.file_size_bytes || 0,
            releaseDate: cfg.release_date || '',
            releaseNotes: cfg.release_notes || '',
            sourceType: cfg.download_source,
            downloadUrl: cfg.download_source === 'url' ? cfg.download_url : '/api/download/apk',
            buttonText: cfg.button_text || 'Download Tonygists Keep for Android',
            isActive: Boolean(cfg.is_active),
            filename: cfg.apk_filename || 'TonygistsKeep.apk',
          }
        : null;

      if (!valid) {
        return json({ active: false, config: null, release: null }, 200, { 'Cache-Control': 'no-store' });
      }
      return json(
        {
          active: true,
          release: releaseObj,
          config: {
            appName: releaseObj!.appName,
            appVersion: releaseObj!.version,
            versionCode: releaseObj!.versionCode,
            fileSizeBytes: releaseObj!.fileSize,
            releaseDate: releaseObj!.releaseDate,
            releaseNotes: releaseObj!.releaseNotes,
            downloadSource: releaseObj!.sourceType,
            downloadEndpoint: '/api/download/apk',
            buttonText: releaseObj!.buttonText,
            updatedAt: cfg.updated_at,
          },
        },
        200,
        { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      );
    }

    if ((pathname === '/api/android-app/download' || pathname === '/api/download/apk') && request.method === 'GET') {
      if (!env.DB) {
        return json({ error: 'Tonygists Keep Android download is currently unavailable.' }, 404);
      }
      const cfg = await env.DB.prepare('SELECT * FROM android_app_config WHERE id = ?').bind('active').first<any>();
      if (!cfg || !cfg.is_active) {
        return json({ error: 'Tonygists Keep Android download is currently unavailable.' }, 404);
      }

      if (cfg.download_source === 'url') {
        const check = validateHttpsUrl(cfg.download_url);
        if (!check.ok) return json({ error: 'Configured download URL is invalid.' }, 502);
        await recordDownload(request, env.DB, cfg, 0);
        return new Response(null, {
          status: 302,
          headers: { Location: check.url, 'Cache-Control': 'no-store' },
        });
      }

      if (!cfg.r2_object_key) {
        return json({ error: 'No APK file configured.' }, 404);
      }
      if (!r2Bucket) {
        return json({ error: 'Cloudflare R2 storage binding is not configured.' }, 503);
      }

      const rangeHeader = request.headers.get('Range');
      let r2Obj: R2ObjectBody | null = null;
      let status = 200;
      const headers = new Headers();

      if (rangeHeader) {
        const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
        if (match) {
          const headObj = await r2Bucket.get(cfg.r2_object_key, { range: { offset: 0, length: 1 } });
          if (!headObj) return json({ error: 'APK file not found in R2 storage.' }, 404);
          const totalSize = headObj.size;
          const start = parseInt(match[1], 10);
          const end = match[2] ? Math.min(parseInt(match[2], 10), totalSize - 1) : totalSize - 1;
          if (start >= totalSize || start > end) {
            return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${totalSize}` } });
          }
          const len = end - start + 1;
          r2Obj = await r2Bucket.get(cfg.r2_object_key, { range: { offset: start, length: len } });
          status = 206;
          headers.set('Content-Range', `bytes ${start}-${end}/${totalSize}`);
          headers.set('Content-Length', String(len));
          if (start === 0 && r2Obj) await recordDownload(request, env.DB, cfg, len);
        }
      }

      if (!r2Obj) {
        r2Obj = await r2Bucket.get(cfg.r2_object_key);
        if (!r2Obj) return json({ error: 'APK file not found in R2 storage.' }, 404);
        headers.set('Content-Length', String(r2Obj.size));
        await recordDownload(request, env.DB, cfg, r2Obj.size);
      }

      const filename = String(cfg.apk_filename || `Tonygists-Keep-v${cfg.app_version || '1.0.0'}.apk`).replace(/[^a-zA-Z0-9._-]/g, '_');
      headers.set('Content-Type', 'application/vnd.android.package-archive');
      headers.set('Content-Disposition', `attachment; filename="${filename}"`);
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', 'private, no-cache');
      headers.set('X-Content-Type-Options', 'nosniff');

      return new Response(r2Obj.body, { status, headers });
    }

    // ---------- PUBLIC HOMEPAGE PROMOTIONS & REDIRECT ----------
    if (pathname === '/api/public/promotion' && request.method === 'GET') {
      if (!env.DB) {
        return json({ promotion: null, active: false, config: null }, 200, {
          'Cache-Control': 'no-store',
        });
      }
      let row = await env.DB.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").first<any>();
      if (!row) {
        const now = Date.now();
        await env.DB.prepare(`
          INSERT OR IGNORE INTO homepage_promotions (id, title, description, button_text, download_url, banner_image_url, badge_text, is_active, clicks_count, updated_by, updated_at)
          VALUES ('active', 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!', 'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.', 'DOWNLOAD NOW', 'https://appstore.tonygists.name.ng/app/keep', '', 'OFFICIAL ANDROID APP', 1, 0, 'tonygists@gmail.com', ?)
        `).bind(now).run().catch(() => {});
        row = await env.DB.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").first<any>().catch(() => null);
      }
      const valid = row && Boolean(row.is_active);
      const promoObj = row
        ? {
            id: row.id || 'active',
            title: row.title || 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!',
            description:
              row.description ||
              'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.',
            buttonText: row.button_text || 'DOWNLOAD NOW',
            downloadUrl: row.download_url || 'https://appstore.tonygists.name.ng/app/keep',
            bannerImageUrl: row.banner_image_url || '',
            badgeText: row.badge_text || 'OFFICIAL ANDROID APP',
            isActive: Boolean(row.is_active),
            clicksCount: Number(row.clicks_count) || 0,
            updatedBy: row.updated_by || '',
            updatedAt: row.updated_at || Date.now(),
          }
        : null;

      if (!valid) {
        return json({ promotion: null, active: false, config: promoObj }, 200, {
          'Cache-Control': 'no-store',
        });
      }
      return json(
        { promotion: promoObj, active: true, config: promoObj },
        200,
        { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
      );
    }

    if (pathname === '/api/promotions/click' && request.method === 'GET') {
      const row = env.DB
        ? await env.DB.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").first<any>().catch(() => null)
        : null;
      if (env.DB) {
        await env.DB.prepare("UPDATE homepage_promotions SET clicks_count = clicks_count + 1 WHERE id = 'active'").run().catch(() => {});
      }
      const targetUrl = row?.download_url || 'https://appstore.tonygists.name.ng/app/keep';
      return new Response(null, {
        status: 302,
        headers: { Location: targetUrl, 'Cache-Control': 'no-store' },
      });
    }

    if (pathname === '/api/promotions/click' && request.method === 'POST') {
      if (env.DB) {
        await env.DB.prepare("UPDATE homepage_promotions SET clicks_count = clicks_count + 1 WHERE id = 'active'").run().catch(() => {});
      }
      return json({ ok: true }, 200, { 'Cache-Control': 'no-store' });
    }

    if (pathname.startsWith('/api/promotions/image/') && request.method === 'GET') {
      if (!r2Bucket) return json({ error: 'Promotion image storage is unavailable' }, 404);
      const filename = pathname.replace('/api/promotions/image/', '').split('/')[0];
      const key = `promotions/${filename}`;
      const obj = await r2Bucket.get(key);
      if (!obj) return json({ error: 'Promotion image not found' }, 404);
      return new Response(obj.body, {
        status: 200,
        headers: {
          'Content-Type': filename.endsWith('.png') ? 'image/png' : filename.endsWith('.webp') ? 'image/webp' : 'image/jpeg',
          'Cache-Control': 'public, max-age=86400, immutable',
        },
      });
    }

    // ---------- PAYSTACK WEBHOOK (UNAUTHENTICATED, SIGNATURE-VERIFIED) ----------
    if (pathname === '/api/billing/webhook' && request.method === 'POST') {
      const secretKey = getWorkerPaystackSecretKey(env);
      const sig = request.headers.get('x-paystack-signature') || '';
      const rawBytes = new Uint8Array(await request.arrayBuffer());
      if (!secretKey || !sig) {
        return json({ error: 'Invalid Paystack webhook signature.' }, 401);
      }
      const expectedSig = await hmacSha512Hex(secretKey, rawBytes);
      if (!timingSafeHexEqual(expectedSig, sig.trim().toLowerCase())) {
        return json({ error: 'Invalid Paystack webhook signature.' }, 401);
      }

      const payload = JSON.parse(new TextDecoder().decode(rawBytes) || '{}') as any;
      const event = String(payload?.event || '');
      const data = payload?.data || {};
      const now = Date.now();
      const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
      const metaUserId = String(data?.metadata?.userId || '');
      const email = String(data?.customer?.email || '').trim().toLowerCase();
      const customerCode = String(data?.customer?.customer_code || '');
      const subscriptionCode = String(data?.subscription_code || data?.subscription?.subscription_code || '');
      const emailToken = String(data?.email_token || '');
      const reference = String(data?.reference || '');
      const planCode = String(data?.plan?.plan_code || '');

      let userId = metaUserId;
      if (env.DB) {
        if (!userId && reference) {
          const r = await env.DB.prepare('SELECT user_id FROM subscriptions WHERE payment_reference = ?').bind(reference).first<any>().catch(() => null);
          if (r?.user_id) userId = r.user_id;
        }
        if (!userId && subscriptionCode) {
          const r = await env.DB.prepare('SELECT user_id FROM subscriptions WHERE paystack_subscription_code = ?').bind(subscriptionCode).first<any>().catch(() => null);
          if (r?.user_id) userId = r.user_id;
        }
        if (!userId && email) {
          const r = await env.DB.prepare('SELECT uid FROM user_accounts WHERE LOWER(email) = ? LIMIT 1').bind(email).first<any>().catch(() => null);
          if (r?.uid) userId = r.uid;
        }

        if (userId) {
          if (event === 'charge.success' && Number(data.amount || 0) >= PREMIUM_PRICE_KOBO) {
            const paidAt = data.paid_at ? new Date(data.paid_at).getTime() : now;
            const exp = (Number.isFinite(paidAt) ? paidAt : now) + thirtyDaysMs;
            const existing = reference
              ? await env.DB.prepare('SELECT id FROM subscriptions WHERE payment_reference = ?').bind(reference).first<any>().catch(() => null)
              : null;
            if (existing) {
              await env.DB.prepare(
                `UPDATE subscriptions SET status = 'active', paystack_customer_code = COALESCE(NULLIF(?, ''), paystack_customer_code),
                 start_date = ?, expiration_date = ?, next_billing_date = ?, last_event = 'webhook:charge.success', updated_at = ? WHERE id = ?`
              ).bind(customerCode, paidAt, exp, exp, now, existing.id).run().catch(() => {});
            } else {
              await env.DB.prepare(
                `INSERT INTO subscriptions (id, user_id, email, paystack_customer_code, paystack_subscription_code, paystack_email_token, payment_reference, plan_code, status, amount_kobo, currency, start_date, expiration_date, next_billing_date, last_event, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'NGN', ?, ?, ?, 'webhook:charge.success', ?, ?)`
              ).bind(crypto.randomUUID(), userId, email, customerCode, subscriptionCode, emailToken, reference || `wh_${now}`, planCode, Number(data.amount || PREMIUM_PRICE_KOBO), paidAt, exp, exp, now, now).run().catch(() => {});
            }
            await env.DB.prepare(`UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'premium' END, has_premium_access = 1, updated_at = ? WHERE uid = ?`).bind(now, userId).run().catch(() => {});
          } else if (event === 'subscription.create') {
            const nextBilling = data.next_payment_date ? new Date(data.next_payment_date).getTime() : now + thirtyDaysMs;
            const existing = await env.DB.prepare('SELECT id FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1').bind(userId).first<any>().catch(() => null);
            if (existing) {
              await env.DB.prepare(
                `UPDATE subscriptions SET paystack_customer_code = COALESCE(NULLIF(?, ''), paystack_customer_code),
                 paystack_subscription_code = COALESCE(NULLIF(?, ''), paystack_subscription_code),
                 paystack_email_token = COALESCE(NULLIF(?, ''), paystack_email_token),
                 plan_code = COALESCE(NULLIF(?, ''), plan_code), status = 'active', next_billing_date = ?,
                 expiration_date = MAX(COALESCE(expiration_date, 0), ?), last_event = 'webhook:subscription.create', updated_at = ? WHERE id = ?`
              ).bind(customerCode, subscriptionCode, emailToken, planCode, nextBilling, nextBilling, now, existing.id).run().catch(() => {});
            }
          } else if (event === 'subscription.not_renew' || event === 'subscription.disable') {
            const nextStatus = event === 'subscription.disable' ? 'cancelled' : 'non_renewing';
            await env.DB.prepare(
              `UPDATE subscriptions SET status = ?, last_event = ?, updated_at = ? WHERE user_id = ? AND (paystack_subscription_code = ? OR status IN ('active', 'non_renewing'))`
            ).bind(nextStatus, `webhook:${event}`, now, userId, subscriptionCode).run().catch(() => {});
            if (event === 'subscription.disable') {
              await env.DB.prepare(`UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'free' END, has_premium_access = CASE WHEN role = 'admin' THEN 1 ELSE 0 END, updated_at = ? WHERE uid = ?`).bind(now, userId).run().catch(() => {});
            }
          } else if (event === 'invoice.payment_failed') {
            await env.DB.prepare(`UPDATE subscriptions SET status = 'failed', last_event = 'webhook:invoice.payment_failed', updated_at = ? WHERE user_id = ? AND status IN ('active', 'non_renewing')`).bind(now, userId).run().catch(() => {});
            await env.DB.prepare(`UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'free' END, has_premium_access = CASE WHEN role = 'admin' THEN 1 ELSE 0 END, updated_at = ? WHERE uid = ?`).bind(now, userId).run().catch(() => {});
          }
        }
      }
      return json({ received: true, handled: Boolean(userId), event });
    }

    // ---------- AUTHENTICATION FOR PROTECTED ROUTES ----------
    let user: FirebaseIdentity | null = null;
    try {
      user = await verifyFirebaseAuth(request, env);
    } catch {
      user = null;
    }

    const adminSessionToken = request.headers.get('X-Admin-Session') || '';

    // ---------- BILLING, PAYSTACK & ADMIN PIN ACCESS CONTROL ----------
    if (pathname === '/api/billing/status' && request.method === 'GET') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const access = await resolveWorkerUserAccess(env, user, adminSessionToken);
      return json({
        ...access,
        monthlyPriceNgn: PREMIUM_PRICE_NGN,
        currency: 'NGN',
        paystackPublicKey: getWorkerPaystackPublicKey(env),
        paystackConfigured: Boolean(getWorkerPaystackSecretKey(env)),
        r2Configured: Boolean(r2Bucket),
        r2PublicUrl: getWorkerR2PublicBase(env),
      });
    }

    if (pathname === '/api/billing/initialize' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const secretKey = getWorkerPaystackSecretKey(env);
      if (!secretKey) {
        return json({ error: 'Paystack payments are not yet configured on this server (missing PAYSTACK_SECRET_KEY).' }, 503);
      }
      if (secretKey.startsWith('pk_')) {
        return json({ error: 'PAYSTACK_SECRET_KEY is set to a Paystack public key (pk_...). Please set your Paystack secret key (sk_live_... or sk_test_...) instead.' }, 503);
      }
      if (!user.email) {
        return json({ error: 'A verified Google account email is required to subscribe.' }, 400);
      }

      const body = (await request.json().catch(() => ({}))) as any;
      const origin =
        typeof body.callbackOrigin === 'string' && body.callbackOrigin.startsWith('http')
          ? body.callbackOrigin.replace(/\/$/, '')
          : url.origin;
      const callbackUrl = `${origin}/?paystack_callback=1`;

      let planCode = '';
      try {
        const listRes = await fetch('https://api.paystack.co/plan?interval=monthly&amount=100000', {
            headers: { Authorization: `Bearer ${secretKey}` },
          });
          if (listRes.ok) {
            const listJson = (await listRes.json()) as any;
            const found = Array.isArray(listJson?.data)
              ? listJson.data.find((p: any) => p.interval === 'monthly' && Number(p.amount) === PREMIUM_PRICE_KOBO && p.currency === 'NGN' && !p.is_deleted && !p.is_archived)
              : null;
            if (found?.plan_code) planCode = found.plan_code;
          }
          if (!planCode) {
            const createRes = await fetch('https://api.paystack.co/plan', {
              method: 'POST',
              headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: 'Tonygists Keep Premium Monthly',
                amount: PREMIUM_PRICE_KOBO,
                interval: 'monthly',
                currency: 'NGN',
              }),
            });
            if (createRes.ok) {
              const cj = (await createRes.json()) as any;
              if (cj?.data?.plan_code) planCode = cj.data.plan_code;
            }
          }
        } catch {}

      const randArr = new Uint8Array(6);
      crypto.getRandomValues(randArr);
      const randHex = Array.from(randArr).map((b) => b.toString(16).padStart(2, '0')).join('');
      const reference = `TGK_${Date.now()}_${randHex}`;

      const initRes = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: user.email,
          amount: PREMIUM_PRICE_KOBO,
          currency: 'NGN',
          reference,
          callback_url: callbackUrl,
          ...(planCode ? { plan: planCode } : {}),
          metadata: { userId: user.uid, email: user.email, app: 'tonygists-keep', tier: 'premium_monthly' },
        }),
      });
      const initJson = (await initRes.json().catch(() => ({}))) as any;
      if (!initRes.ok || !initJson?.status || !initJson?.data?.authorization_url) {
        return json({ error: initJson?.message || 'Failed to initialize Paystack checkout.' }, 400);
      }

      if (env.DB) {
        const now = Date.now();
        await env.DB.prepare(
          `INSERT INTO subscriptions (id, user_id, email, payment_reference, plan_code, status, amount_kobo, currency, last_event, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending', ?, 'NGN', 'initialize', ?, ?)`
        ).bind(crypto.randomUUID(), user.uid, user.email, reference, planCode, PREMIUM_PRICE_KOBO, now, now).run().catch(() => {});
      }

      return json({
        ok: true,
        authorizationUrl: initJson.data.authorization_url,
        accessCode: initJson.data.access_code || '',
        reference: initJson.data.reference || reference,
        planCode,
        amountNgn: PREMIUM_PRICE_NGN,
        currency: 'NGN',
      });
    }

    if (pathname === '/api/billing/verify' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const secretKey = getWorkerPaystackSecretKey(env);
      if (!secretKey) return json({ error: 'Paystack secret key is not configured on this server.' }, 503);

      const body = (await request.json().catch(() => ({}))) as any;
      const cleanRef = String(body.reference || url.searchParams.get('reference') || '').trim();
      if (!cleanRef) return json({ error: 'Payment reference is required.' }, 400);

      const verifyRes = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(cleanRef)}`, {
        headers: { Authorization: `Bearer ${secretKey}` },
      });
      const vJson = (await verifyRes.json().catch(() => ({}))) as any;
      if (!verifyRes.ok || !vJson?.status || !vJson?.data) {
        return json({ error: vJson?.message || 'Unable to verify transaction with Paystack.' }, 400);
      }

      const tx = vJson.data;
      const metaUserId = String(tx?.metadata?.userId || '');
      const txEmail = String(tx?.customer?.email || '').trim().toLowerCase();
      if (metaUserId && metaUserId !== user.uid) {
        return json({ error: 'This payment reference belongs to another account.' }, 403);
      }
      if (!metaUserId && txEmail && user.email && txEmail !== user.email.toLowerCase()) {
        return json({ error: 'Payment email does not match signed-in account.' }, 403);
      }

      const now = Date.now();
      if (tx.status !== 'success') {
        if (env.DB) {
          await env.DB.prepare(`UPDATE subscriptions SET status = 'failed', last_event = ?, updated_at = ? WHERE payment_reference = ?`)
            .bind(`verify:${tx.status}`, now, cleanRef)
            .run()
            .catch(() => {});
        }
        const access = await resolveWorkerUserAccess(env, user, adminSessionToken);
        return json({ ok: false, verified: false, message: `Payment status is ${tx.status || 'incomplete'}.`, access });
      }
      if (Number(tx.amount) < PREMIUM_PRICE_KOBO || String(tx.currency || '').toUpperCase() !== 'NGN') {
        return json({ error: 'Verified transaction amount or currency does not match ₦1,000 NGN plan.' }, 400);
      }

      const paidAt = tx.paid_at ? new Date(tx.paid_at).getTime() : now;
      const exp = (Number.isFinite(paidAt) ? paidAt : now) + 30 * 24 * 60 * 60 * 1000;
      const customerCode = String(tx?.customer?.customer_code || '');
      const planCode = String(tx?.plan_object?.plan_code || tx?.plan || '');
      let subscriptionCode = '';
      let emailToken = '';
      if (customerCode) {
        try {
          const subRes = await fetch(`https://api.paystack.co/subscription?customer=${encodeURIComponent(customerCode)}`, {
            headers: { Authorization: `Bearer ${secretKey}` },
          });
          if (subRes.ok) {
            const sj = (await subRes.json()) as any;
            const activeSub = Array.isArray(sj?.data)
              ? sj.data.find((s: any) => s.status === 'active' || s.status === 'non-renewing')
              : null;
            if (activeSub) {
              subscriptionCode = String(activeSub.subscription_code || '');
              emailToken = String(activeSub.email_token || '');
            }
          }
        } catch {}
      }

      if (env.DB) {
        const existing = await env.DB.prepare('SELECT id FROM subscriptions WHERE payment_reference = ?').bind(cleanRef).first<any>().catch(() => null);
        if (existing) {
          await env.DB.prepare(
            `UPDATE subscriptions SET user_id = ?, email = ?, paystack_customer_code = ?,
             paystack_subscription_code = COALESCE(NULLIF(?, ''), paystack_subscription_code),
             paystack_email_token = COALESCE(NULLIF(?, ''), paystack_email_token),
             plan_code = COALESCE(NULLIF(?, ''), plan_code), status = 'active', amount_kobo = ?, currency = 'NGN',
             start_date = ?, expiration_date = ?, next_billing_date = ?, last_event = 'verify_success', updated_at = ? WHERE id = ?`
          ).bind(user.uid, user.email || txEmail, customerCode, subscriptionCode, emailToken, planCode, Number(tx.amount), paidAt, exp, exp, now, existing.id).run().catch(() => {});
        } else {
          await env.DB.prepare(
            `INSERT INTO subscriptions (id, user_id, email, paystack_customer_code, paystack_subscription_code, paystack_email_token, payment_reference, plan_code, status, amount_kobo, currency, start_date, expiration_date, next_billing_date, last_event, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'NGN', ?, ?, ?, 'verify_success', ?, ?)`
          ).bind(crypto.randomUUID(), user.uid, user.email || txEmail, customerCode, subscriptionCode, emailToken, cleanRef, planCode, Number(tx.amount), paidAt, exp, exp, now, now).run().catch(() => {});
        }
      }

      const access = await resolveWorkerUserAccess(env, user, adminSessionToken);
      return json({ ok: true, verified: true, message: 'Payment verified. Premium features unlocked!', access });
    }

    if (pathname === '/api/billing/cancel' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const latestSub = env.DB
        ? await env.DB.prepare(
            `SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('active', 'non_renewing') ORDER BY updated_at DESC LIMIT 1`
          ).bind(user.uid).first<any>().catch(() => null)
        : null;
      if (!latestSub) {
        const access = await resolveWorkerUserAccess(env, user, adminSessionToken);
        return json({ ok: false, cancelled: false, message: 'No active subscription found.', access });
      }
      const secretKey = getWorkerPaystackSecretKey(env);
      if (secretKey && latestSub.paystack_subscription_code && latestSub.paystack_email_token) {
        const res = await fetch('https://api.paystack.co/subscription/disable', {
          method: 'POST',
          headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: latestSub.paystack_subscription_code, token: latestSub.paystack_email_token }),
        });
        if (!res.ok) {
          const ej = (await res.json().catch(() => ({}))) as any;
          return json({ error: ej?.message || 'Unable to cancel Paystack subscription.' }, 400);
        }
      }
      if (env.DB) {
        await env.DB.prepare(`UPDATE subscriptions SET status = 'non_renewing', last_event = 'user_cancelled', updated_at = ? WHERE id = ?`)
          .bind(Date.now(), latestSub.id)
          .run()
          .catch(() => {});
      }
      const access = await resolveWorkerUserAccess(env, user, adminSessionToken);
      return json({
        ok: true,
        cancelled: true,
        message: 'Auto-renewal disabled. Your Premium access remains active until the end of your current billing period.',
        access,
      });
    }

    if (pathname === '/api/billing/restore' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const secretKey = getWorkerPaystackSecretKey(env);
      const email = user.email?.trim().toLowerCase();
      const now = Date.now();

      let existingSub = env.DB
        ? await env.DB.prepare(
            `SELECT * FROM subscriptions WHERE (user_id = ? OR LOWER(email) = ?) AND status IN ('active', 'non_renewing') AND expiration_date > ? ORDER BY updated_at DESC LIMIT 1`
          ).bind(user.uid, email || '', now).first<any>().catch(() => null)
        : null;

      if (!existingSub && secretKey && email) {
        try {
          const custRes = await fetch(`https://api.paystack.co/customer/${encodeURIComponent(email)}`, {
            headers: { Authorization: `Bearer ${secretKey}` },
          });
          if (custRes.ok) {
            const custData = (await custRes.json().catch(() => ({}))) as any;
            const customerCode = custData?.data?.customer_code;
            if (customerCode) {
              const subRes = await fetch(
                `https://api.paystack.co/subscription?customer=${encodeURIComponent(customerCode)}`,
                { headers: { Authorization: `Bearer ${secretKey}` } }
              );
              if (subRes.ok) {
                const subData = (await subRes.json().catch(() => ({}))) as any;
                const active = Array.isArray(subData?.data)
                  ? subData.data.find((s: any) => s.status === 'active' || s.status === 'non-renewing')
                  : null;
                if (active) {
                  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
                  const exp = active.next_payment_date
                    ? new Date(active.next_payment_date).getTime()
                    : now + thirtyDaysMs;
                  if (env.DB) {
                    await env.DB.prepare(
                      `INSERT INTO subscriptions
                        (id, user_id, email, paystack_customer_code, paystack_subscription_code, paystack_email_token, payment_reference, plan_code, status, amount_kobo, currency, start_date, expiration_date, next_billing_date, last_event, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'NGN', ?, ?, ?, 'restore_verified', ?, ?)`
                    ).bind(
                      crypto.randomUUID(),
                      user.uid,
                      email,
                      customerCode,
                      active.subscription_code || '',
                      active.email_token || '',
                      active.subscription_code || `restore_${Date.now()}`,
                      active.plan?.plan_code || '',
                      Number(active.amount) || PREMIUM_PRICE_KOBO,
                      active.createdAt ? new Date(active.createdAt).getTime() : now,
                      exp,
                      exp,
                      now,
                      now
                    ).run().catch(() => {});
                  }
                  existingSub = { status: 'active', expiration_date: exp };
                }
              }
            }
          }
        } catch {}
      }

      const access = await resolveWorkerUserAccess(env, user, adminSessionToken);
      if (access.hasPremiumAccess || existingSub) {
        return json({
          restored: true,
          message: 'Your Premium membership has been restored and activated successfully!',
          access: { ...access, hasPremiumAccess: true, tier: access.tier === 'admin' ? 'admin' : 'premium' },
        });
      }

      return json({
        restored: false,
        message: 'No active Paystack subscription was found for your account. If you were recently charged, please ensure you are signed in with the same Google email address used during checkout.',
        access,
      });
    }

    if (pathname === '/api/admin/pin/verify' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as any;
      const cleanPin = String(body.pin || '').trim();
      if (!cleanPin) return json({ error: 'Administrator PIN is required.' }, 400);

      const now = Date.now();
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const attemptKey = `pin:${user.uid}`;
      const attemptRow = env.DB
        ? await env.DB.prepare('SELECT failures, locked_until FROM admin_pin_attempts WHERE attempt_key = ?')
            .bind(attemptKey)
            .first<{ failures: number; locked_until: number }>()
            .catch(() => null)
        : null;

      if (attemptRow && attemptRow.locked_until > now) {
        const retryAfterSeconds = Math.ceil((attemptRow.locked_until - now) / 1000);
        if (env.DB) {
          await env.DB.prepare(
            `INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at) VALUES (?, ?, ?, ?, 'pin_verify', 0, 'rate_limited_lockout', ?)`
          ).bind(crypto.randomUUID(), user.uid, user.email, ip, now).run().catch(() => {});
        }
        return json({ error: `Too many failed PIN attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`, retryAfterSeconds }, 429);
      }

      const customHashes = String(env.ADMIN_PIN_HASHES || '').trim();
      const pinEntries = customHashes
        ? customHashes.split(',').map((s) => s.trim().toLowerCase()).filter((s) => /^[a-f0-9]{64}$/.test(s)).map((hash, i) => ({ slot: `env_slot_${i + 1}`, hash }))
        : DEFAULT_PIN_HASHES;

      const submittedHash = await sha256Hex(`tgk-pin-v1:${cleanPin}`);
      const matched = pinEntries.find((e) => timingSafeHexEqual(submittedHash, e.hash));

      if (!matched) {
        const prevFailures = attemptRow && attemptRow.locked_until <= now ? Number(attemptRow.failures || 0) : 0;
        const nextFailures = prevFailures + 1;
        const shouldLock = nextFailures >= PIN_LOCKOUT_THRESHOLD;
        const lockedUntil = shouldLock ? now + PIN_LOCKOUT_MS : 0;
        if (env.DB) {
          await env.DB.prepare(
            `INSERT INTO admin_pin_attempts (attempt_key, failures, locked_until, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(attempt_key) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until, updated_at = excluded.updated_at`
          ).bind(attemptKey, shouldLock ? 0 : nextFailures, lockedUntil, now).run().catch(() => {});
          await env.DB.prepare(
            `INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at) VALUES (?, ?, ?, ?, 'pin_verify', 0, 'invalid_pin', ?)`
          ).bind(crypto.randomUUID(), user.uid, user.email, ip, now).run().catch(() => {});
        }
        const remaining = Math.max(0, PIN_LOCKOUT_THRESHOLD - nextFailures);
        return json({
          error: shouldLock
            ? 'Invalid Admin PIN. Security lockout activated for 15 minutes.'
            : `Invalid Admin PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before lockout.`,
        }, shouldLock ? 429 : 403);
      }

      if (env.DB) {
        await env.DB.prepare('DELETE FROM admin_pin_attempts WHERE attempt_key = ?').bind(attemptKey).run().catch(() => {});
        await env.DB.prepare(`UPDATE admin_sessions SET is_active = 0, revoked_at = ? WHERE user_id = ? AND is_active = 1`).bind(now, user.uid).run().catch(() => {});
      }

      const rand = new Uint8Array(32);
      crypto.getRandomValues(rand);
      const sessionToken = btoa(String.fromCharCode(...rand)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const tokenHash = await sha256Hex(sessionToken);
      const expiresAt = now + ADMIN_SESSION_TTL_MS;

      if (env.DB) {
        await env.DB.prepare(
          `INSERT INTO admin_sessions (id, user_id, email, token_hash, pin_slot, is_active, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL)`
        ).bind(crypto.randomUUID(), user.uid, user.email, tokenHash, matched.slot, now, expiresAt).run().catch(() => {});
        await env.DB.prepare(
          `INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at) VALUES (?, ?, ?, ?, 'pin_verify', 1, ?, ?)`
        ).bind(crypto.randomUUID(), user.uid, user.email, ip, `verified:${matched.slot}`, now).run().catch(() => {});
      }

      const access = await resolveWorkerUserAccess(env, user, sessionToken);
      return json({ ok: true, adminSessionToken: sessionToken, expiresAt, access });
    }

    if (pathname === '/api/admin/pin/logout' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const now = Date.now();
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      if (env.DB) {
        if (adminSessionToken) {
          const tokenHash = await sha256Hex(adminSessionToken);
          await env.DB.prepare(`UPDATE admin_sessions SET is_active = 0, revoked_at = ? WHERE user_id = ? AND token_hash = ?`).bind(now, user.uid, tokenHash).run().catch(() => {});
        } else {
          await env.DB.prepare(`UPDATE admin_sessions SET is_active = 0, revoked_at = ? WHERE user_id = ? AND is_active = 1`).bind(now, user.uid).run().catch(() => {});
        }
        await env.DB.prepare(`INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at) VALUES (?, ?, ?, ?, 'pin_logout', 1, 'admin_locked', ?)`)
          .bind(crypto.randomUUID(), user.uid, user.email, ip, now).run().catch(() => {});
      }
      const access = await resolveWorkerUserAccess(env, user, '');
      return json({ ok: true, access });
    }

    // ---------- ADMIN ANDROID DOWNLOAD MANAGEMENT ----------
    if (pathname.startsWith('/api/admin/apk') || pathname.startsWith('/api/admin/android-app')) {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const adminAccess = await resolveWorkerUserAccess(env, user, adminSessionToken);
      if (!adminAccess.isAdmin) {
        return json({ error: 'Administrator access required (tonygists@gmail.com or verified Admin PIN)' }, 403);
      }
      if (!env.DB) {
        return json({ error: 'Database service is currently unavailable.' }, 503);
      }

      if ((pathname === '/api/admin/apk' || pathname === '/api/admin/android-app') && request.method === 'GET') {
        const cfg = await env.DB.prepare('SELECT * FROM android_app_config WHERE id = ?').bind('active').first<any>();
        const rel = await env.DB.prepare(
          'SELECT id, app_version, version_code, file_size_bytes, download_source, apk_filename, download_url, release_notes, is_active, created_at FROM android_app_releases ORDER BY created_at DESC LIMIT 12'
        ).all<any>();
        const analytics = await getAnalytics(env.DB, cfg);
        const releaseData = cfg
          ? {
              appName: cfg.app_name,
              version: cfg.app_version,
              versionCode: cfg.version_code,
              fileSize: cfg.file_size_bytes,
              releaseDate: cfg.release_date,
              releaseNotes: cfg.release_notes,
              sourceType: cfg.download_source,
              downloadUrl: cfg.download_url,
              filename: cfg.apk_filename,
              hasUploadedFile: Boolean(cfg.r2_object_key),
              buttonText: cfg.button_text,
              isActive: Boolean(cfg.is_active),
              downloadsCount: analytics.totalDownloads,
              downloadsToday: analytics.downloadsToday,
              downloadsWeek: analytics.downloadsThisWeek,
              downloadsMonth: analytics.downloadsThisMonth,
              updatedAt: cfg.updated_at,
            }
          : null;

        return json(
          {
            release: releaseData,
            config: releaseData
              ? {
                  appName: releaseData.appName,
                  appVersion: releaseData.version,
                  versionCode: releaseData.versionCode,
                  fileSizeBytes: releaseData.fileSize,
                  releaseDate: releaseData.releaseDate,
                  releaseNotes: releaseData.releaseNotes,
                  downloadSource: releaseData.sourceType,
                  downloadUrl: releaseData.downloadUrl,
                  apkFilename: releaseData.filename,
                  hasUploadedApk: releaseData.hasUploadedFile,
                  buttonText: releaseData.buttonText,
                  isActive: releaseData.isActive,
                  uploadedAt: cfg.uploaded_at,
                  updatedAt: releaseData.updatedAt,
                }
              : null,
            releases: (rel.results || []).map((r) => ({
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
            analytics,
          },
          200,
          { 'Cache-Control': 'no-store' }
        );
      }

      if ((pathname === '/api/admin/apk' || pathname === '/api/admin/android-app') && (request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH')) {
        const body = (await request.json().catch(() => ({}))) as any;
        const existing = await env.DB.prepare('SELECT * FROM android_app_config WHERE id = ?').bind('active').first<any>();

        const downloadSource = (body.downloadSource || body.sourceType) === 'apk' || (body.downloadSource || body.sourceType) === 'upload' ? 'apk' : 'url';
        const appName = String(body.appName || existing?.app_name || 'Tonygists Keep').trim().slice(0, 80) || 'Tonygists Keep';
        const appVersion = String(body.version || body.appVersion || existing?.app_version || '1.0.0').trim().slice(0, 40);
        const versionCode = Math.max(1, parseInt(String(body.versionCode ?? existing?.version_code ?? 1), 10) || 1);
        const releaseDate = String(body.releaseDate ?? existing?.release_date ?? new Date().toISOString().slice(0, 10)).trim().slice(0, 40);
        const releaseNotes = String(body.releaseNotes ?? existing?.release_notes ?? '').trim().slice(0, 5000);
        const buttonText =
          String(body.buttonText || existing?.button_text || 'Download Tonygists Keep for Android')
            .trim()
            .slice(0, 80) || 'Download Tonygists Keep for Android';
        const isActive = typeof body.isActive === 'boolean' ? body.isActive : Boolean(existing?.is_active ?? true);

        let downloadUrl = existing?.download_url || '';
        let fileSizeBytes = Number(body.fileSize ?? body.fileSizeBytes ?? existing?.file_size_bytes ?? 0) || 0;

        if (downloadSource === 'url') {
          const candidateUrl = body.downloadUrl !== undefined ? String(body.downloadUrl) : downloadUrl;
          if (isActive || candidateUrl.trim()) {
            const check = validateHttpsUrl(candidateUrl);
            if (!check.ok) return json({ error: check.error }, 400);
            downloadUrl = check.url;
          } else {
            downloadUrl = '';
          }
          if (!fileSizeBytes) fileSizeBytes = 14 * 1024 * 1024;
        } else {
          if (!existing?.r2_object_key) {
            return json({ error: 'Upload an APK file before activating Uploaded APK download mode.' }, 400);
          }
          fileSizeBytes = existing.file_size_bytes;
        }

        const now = Date.now();
        const releaseId = crypto.randomUUID();
        const statements = [
          env.DB.prepare(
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
          ).bind(
            appName,
            appVersion,
            versionCode,
            fileSizeBytes,
            releaseDate,
            releaseNotes,
            downloadSource,
            downloadUrl,
            existing?.r2_object_key || '',
            body.filename || existing?.apk_filename || 'TonygistsKeep.apk',
            buttonText,
            isActive ? 1 : 0,
            existing?.uploaded_at || null,
            user.email,
            now
          ),
        ];

        if (downloadSource === 'url' && downloadUrl) {
          statements.push(env.DB.prepare('UPDATE android_app_releases SET is_active = 0'));
          statements.push(
            env.DB.prepare(
              `INSERT INTO android_app_releases (id, app_version, version_code, file_size_bytes, download_source, download_url, r2_object_key, apk_filename, release_notes, is_active, created_by, created_at)
               VALUES (?, ?, ?, ?, 'url', ?, '', '', ?, ?, ?, ?)`
            ).bind(releaseId, appVersion, versionCode, fileSizeBytes, downloadUrl, releaseNotes, isActive ? 1 : 0, user.email, now)
          );
        }

        await env.DB.batch(statements);
        const updated = await env.DB.prepare('SELECT * FROM android_app_config WHERE id = ?').bind('active').first<any>();
        const analytics = await getAnalytics(env.DB, updated);
        const releaseData = {
          appName: updated.app_name,
          version: updated.app_version,
          versionCode: updated.version_code,
          fileSize: updated.file_size_bytes,
          releaseDate: updated.release_date,
          releaseNotes: updated.release_notes,
          sourceType: updated.download_source,
          downloadUrl: updated.download_url,
          filename: updated.apk_filename,
          hasUploadedFile: Boolean(updated.r2_object_key),
          buttonText: updated.button_text,
          isActive: Boolean(updated.is_active),
          downloadsCount: analytics.totalDownloads,
          downloadsToday: analytics.downloadsToday,
          downloadsWeek: analytics.downloadsThisWeek,
          downloadsMonth: analytics.downloadsThisMonth,
          updatedAt: updated.updated_at,
        };
        return json({ ok: true, releaseId, release: releaseData, config: releaseData, analytics });
      }

      if ((pathname === '/api/admin/apk/upload' || pathname === '/api/admin/android-app/upload') && request.method === 'POST') {
        if (!r2Bucket) {
          return json({ error: 'Cloudflare R2 storage binding is not configured in this deployment environment.' }, 503);
        }
        const rawFilename = decodeURIComponent(request.headers.get('x-apk-filename') || 'tonygists-keep.apk');
        if (!rawFilename.toLowerCase().endsWith('.apk')) {
          return json({ error: 'Only .apk files can be uploaded.' }, 400);
        }

        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.byteLength < 100) {
          return json({ error: 'Uploaded file is empty or invalid.' }, 400);
        }
        const isZipMagic = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
        if (!isZipMagic) {
          return json({ error: 'Invalid APK binary format. Only valid Android .apk packages are accepted.' }, 400);
        }

        const existing = await env.DB.prepare('SELECT * FROM android_app_config WHERE id = ?').bind('active').first<any>();
        const decodeH = (k: string, fb: string) => {
          const v = request.headers.get(k);
          if (!v) return fb;
          try {
            return decodeURIComponent(v);
          } catch {
            return v;
          }
        };

        const appName = decodeH('x-app-name', existing?.app_name || 'Tonygists Keep').trim().slice(0, 80) || 'Tonygists Keep';
        const appVersion = decodeH('x-app-version', existing?.version || existing?.app_version || '1.0.0').trim().slice(0, 40) || '1.0.0';
        const versionCode = Math.max(1, parseInt(decodeH('x-version-code', String(existing?.version_code ?? 1)), 10) || 1);
        const releaseDate = decodeH('x-release-date', new Date().toISOString().slice(0, 10)).trim().slice(0, 40);
        const releaseNotes = decodeH('x-release-notes', existing?.release_notes || '').trim().slice(0, 5000);
        const buttonText =
          decodeH('x-button-text', existing?.button_text || 'Download Tonygists Keep for Android').trim().slice(0, 80) ||
          'Download Tonygists Keep for Android';
        const isActive = decodeH('x-is-active', 'true') !== 'false';
        const safeFilename = rawFilename.split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '_');

        const newObjectKey = `apks/apk_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.apk`;
        await r2Bucket.put(newObjectKey, bytes, {
          httpMetadata: {
            contentType: 'application/vnd.android.package-archive',
            contentDisposition: `attachment; filename="${safeFilename}"`,
          },
        });

        const now = Date.now();
        const releaseId = crypto.randomUUID();
        const oldKey = existing?.r2_object_key || '';
        try {
          await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO android_app_config
                (id, app_name, app_version, version_code, file_size_bytes, release_date, release_notes, download_source, download_url, r2_object_key, apk_filename, button_text, is_active, uploaded_at, updated_by, updated_at)
               VALUES ('active', ?, ?, ?, ?, ?, ?, 'apk', '', ?, ?, ?, ?, ?, ?, ?)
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
            ).bind(
              appName,
              appVersion,
              versionCode,
              bytes.byteLength,
              releaseDate,
              releaseNotes,
              newObjectKey,
              safeFilename,
              buttonText,
              isActive ? 1 : 0,
              now,
              user.email,
              now
            ),
            env.DB.prepare('UPDATE android_app_releases SET is_active = 0'),
            env.DB.prepare(
              `INSERT INTO android_app_releases (id, app_version, version_code, file_size_bytes, download_source, download_url, r2_object_key, apk_filename, release_notes, is_active, created_by, created_at)
               VALUES (?, ?, ?, ?, 'apk', '', ?, ?, ?, ?, ?, ?)`
            ).bind(releaseId, appVersion, versionCode, bytes.byteLength, newObjectKey, safeFilename, releaseNotes, isActive ? 1 : 0, user.email, now),
          ]);
        } catch (err: any) {
          await r2Bucket.delete(newObjectKey).catch(() => {});
          return json({ error: err?.message || 'Failed to save APK metadata to D1.' }, 500);
        }

        if (oldKey && oldKey !== newObjectKey) {
          await r2Bucket.delete(oldKey).catch(() => {});
        }

        const updated = await env.DB.prepare('SELECT * FROM android_app_config WHERE id = ?').bind('active').first<any>();
        const analytics = await getAnalytics(env.DB, updated);
        const releaseData = {
          appName: updated.app_name,
          version: updated.app_version,
          versionCode: updated.version_code,
          fileSize: updated.file_size_bytes,
          releaseDate: updated.release_date,
          releaseNotes: updated.release_notes,
          sourceType: updated.download_source,
          downloadUrl: updated.download_url,
          filename: updated.apk_filename,
          hasUploadedFile: Boolean(updated.r2_object_key),
          buttonText: updated.button_text,
          isActive: Boolean(updated.is_active),
          downloadsCount: analytics.totalDownloads,
          downloadsToday: analytics.downloadsToday,
          downloadsWeek: analytics.downloadsThisWeek,
          downloadsMonth: analytics.downloadsThisMonth,
          updatedAt: updated.updated_at,
        };
        return json({ ok: true, releaseId, release: releaseData, config: releaseData, analytics }, 201);
      }

      if ((pathname === '/api/admin/apk' || pathname === '/api/admin/android-app') && request.method === 'DELETE') {
        const existing = await env.DB.prepare('SELECT r2_object_key FROM android_app_config WHERE id = ?').bind('active').first<any>();
        const now = Date.now();
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE android_app_config SET is_active = 0, r2_object_key = '', apk_filename = '', download_url = '', file_size_bytes = 0, updated_by = ?, updated_at = ? WHERE id = 'active'`
          ).bind(user.email, now),
          env.DB.prepare('UPDATE android_app_releases SET is_active = 0'),
        ]);
        if (r2Bucket && existing?.r2_object_key) {
          await r2Bucket.delete(existing.r2_object_key).catch(() => {});
        }
        return json({ ok: true });
      }
    }

    // ---------- ADMIN HOMEPAGE PROMOTIONS MANAGEMENT ----------
    if (pathname.startsWith('/api/admin/promotion')) {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const promoAdminAccess = await resolveWorkerUserAccess(env, user, adminSessionToken);
      if (!promoAdminAccess.isAdmin) {
        return json({ error: 'Administrator access required (tonygists@gmail.com or verified Admin PIN)' }, 403);
      }
      if (!env.DB) {
        return json({ error: 'Database service is currently unavailable.' }, 503);
      }

      if (pathname === '/api/admin/promotion' && request.method === 'GET') {
        let row = await env.DB.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").first<any>().catch(() => null);
        if (!row) {
          const now = Date.now();
          await env.DB.prepare(`
            INSERT OR IGNORE INTO homepage_promotions (id, title, description, button_text, download_url, banner_image_url, badge_text, is_active, clicks_count, updated_by, updated_at)
            VALUES ('active', 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!', 'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.', 'DOWNLOAD NOW', 'https://appstore.tonygists.name.ng/app/keep', '', 'OFFICIAL ANDROID APP', 1, 0, 'tonygists@gmail.com', ?)
          `).bind(now).run().catch(() => {});
          row = await env.DB.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").first<any>().catch(() => null);
        }
        const promoObj = row
          ? {
              id: row.id || 'active',
              title: row.title || 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!',
              description:
                row.description ||
                'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.',
              buttonText: row.button_text || 'DOWNLOAD NOW',
              downloadUrl: row.download_url || 'https://appstore.tonygists.name.ng/app/keep',
              bannerImageUrl: row.banner_image_url || '',
              badgeText: row.badge_text || 'OFFICIAL ANDROID APP',
              isActive: Boolean(row.is_active),
              clicksCount: Number(row.clicks_count) || 0,
              updatedBy: row.updated_by || '',
              updatedAt: row.updated_at || Date.now(),
            }
          : null;
        return json({ promotion: promoObj });
      }

      if (
        pathname === '/api/admin/promotion' &&
        (request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH')
      ) {
        const body = (await request.json().catch(() => ({}))) as any;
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
          const check = validateHttpsUrl(validUrl);
          if (!check.ok) return json({ error: check.error }, 400);
          validUrl = check.url;
        }

        const now = Date.now();
        await env.DB.prepare(`
          INSERT INTO homepage_promotions (id, title, description, button_text, download_url, banner_image_url, badge_text, is_active, updated_by, updated_at)
          VALUES ('active', ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            description = excluded.description,
            button_text = excluded.button_text,
            download_url = excluded.download_url,
            banner_image_url = excluded.banner_image_url,
            badge_text = excluded.badge_text,
            is_active = excluded.is_active,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at
        `)
          .bind(title, description, buttonText, validUrl, bannerImageUrl, badgeText, isActive ? 1 : 0, user.email, now)
          .run();

        const updated = await env.DB.prepare("SELECT * FROM homepage_promotions WHERE id = 'active'").first<any>();
        const promoObj = {
          id: updated.id,
          title: updated.title,
          description: updated.description,
          buttonText: updated.button_text,
          downloadUrl: updated.download_url,
          bannerImageUrl: updated.banner_image_url,
          badgeText: updated.badge_text,
          isActive: Boolean(updated.is_active),
          clicksCount: Number(updated.clicks_count) || 0,
          updatedBy: updated.updated_by,
          updatedAt: updated.updated_at,
        };
        return json({ ok: true, promotion: promoObj });
      }

      if (pathname === '/api/admin/promotion/upload' && request.method === 'POST') {
        if (!r2Bucket) {
          return json({ error: 'Cloudflare R2 storage binding is not configured in this deployment environment.' }, 503);
        }
        const body = (await request.json().catch(() => ({}))) as any;
        if (!body.base64Data) return json({ error: 'base64Data is required' }, 400);
        const bytes = base64ToUint8Array(String(body.base64Data));
        if (bytes.byteLength === 0) return json({ error: 'Empty file' }, 400);
        if (bytes.byteLength > 15 * 1024 * 1024) return json({ error: 'File exceeds 15 MB' }, 413);

        const safeFilename = String(body.filename || 'promo.png')
          .split('/')
          .pop()!
          .replace(/[^a-zA-Z0-9._-]/g, '_');
        const ext = resolveMimeExtension(String(body.mimeType || 'image/png'));
        const storedName = `promo_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.${ext}`;
        const key = `promotions/${storedName}`;

        await r2Bucket.put(key, bytes, {
          httpMetadata: { contentType: body.mimeType || 'image/png' },
        });

        const imageUrl = `/api/promotions/image/${encodeURIComponent(storedName)}`;
        return json({ ok: true, imageUrl }, 201);
      }
    }

    // ---------- ATTACHMENT AUTHORIZATION, UPLOAD, CONFIRMATION & METADATA (R2 + D1) ----------
    if (pathname === '/api/attachments/authorize' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as any;
      const safeNoteId = String(body.noteId || '').split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '_');
      if (!safeNoteId) return json({ error: 'Valid noteId is required' }, 400);
      const safeKind = ['image', 'drawing', 'audio'].includes(body.kind) ? body.kind : 'image';
      const cleanId = body.attachmentId
        ? String(body.attachmentId).split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '_')
        : crypto.randomUUID();
      const ext = resolveMimeExtension(String(body.mimeType || 'image/png'), String(body.filename || ''), safeKind);
      const r2ObjectKey = `attachments/${user.uid}/${safeNoteId}/${cleanId}.${ext}`;
      return json({
        ok: true,
        attachmentId: cleanId,
        r2ObjectKey,
        publicUrl: buildWorkerR2PublicUrl(env, r2ObjectKey),
        maxBytes: 20 * 1024 * 1024,
        r2Configured: Boolean(r2Bucket),
      });
    }

    if ((pathname === '/api/attachments' || pathname === '/api/media') && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as any;
      if (!body.noteId || !body.base64Data || !body.mimeType) {
        return json({ error: 'noteId, mimeType, and base64Data are required' }, 400);
      }
      const safeNoteId = String(body.noteId).split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '_');
      if (!safeNoteId) return json({ error: 'Valid noteId is required' }, 400);

      const cleanMimeType = String(body.mimeType).split(';')[0].trim().toLowerCase() || String(body.mimeType);
      const safeKind = ['image', 'drawing', 'audio'].includes(body.kind)
        ? body.kind
        : cleanMimeType.startsWith('audio/')
          ? 'audio'
          : 'image';

      const bytes = base64ToUint8Array(String(body.base64Data));
      if (bytes.byteLength === 0) return json({ error: 'Attachment payload is empty' }, 400);
      if (bytes.byteLength > 20 * 1024 * 1024) return json({ error: 'Attachment exceeds 20 MB limit' }, 413);

      if (!r2Bucket) {
        return json(
          {
            error:
              'Cloudflare R2 storage binding is unavailable in the active deployment environment. Verify the R2 bucket binding (APK_BUCKET) is attached to your active Production/Preview environment and redeploy.',
          },
          503
        );
      }

      const attachmentId = body.attachmentId
        ? String(body.attachmentId).split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '_')
        : crypto.randomUUID();

      const existing = env.DB
        ? await env.DB.prepare('SELECT * FROM note_attachments WHERE id = ? AND user_id = ?')
            .bind(attachmentId, user.uid)
            .first<any>()
            .catch(() => null)
        : null;
      if (existing) {
        const sig = await signMediaKey(env, user.uid, existing.id);
        const relativeUrl = `/api/attachments/${encodeURIComponent(existing.id)}?sig=${encodeURIComponent(sig)}`;
        const fallbackUrl = `${url.origin}${relativeUrl}`;
        const publicUrl = buildWorkerR2PublicUrl(env, existing.r2_object_key);
        return json({
          id: existing.id,
          attachmentId: existing.id,
          noteId: existing.note_id,
          publicUrl,
          url: fallbackUrl,
          fallbackUrl: publicUrl,
          relativeUrl,
          thumbnailUrl: existing.thumbnail_r2_key ? `${relativeUrl}&thumb=1` : '',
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
      }

      const safeFilename = String(body.filename || 'attachment').split('/').pop()!.slice(0, 140);
      const ext = resolveMimeExtension(cleanMimeType, safeFilename, safeKind);
      const r2ObjectKey = `attachments/${user.uid}/${safeNoteId}/${attachmentId}.${ext}`;
      await r2Bucket.put(r2ObjectKey, bytes, {
        httpMetadata: { contentType: cleanMimeType || String(body.mimeType) },
      });
      const verifiedHead = await r2Bucket.head(r2ObjectKey);
      if (!verifiedHead) {
        return json({ error: 'R2 upload verification failed: object not found after upload.' }, 500);
      }

      let thumbnailR2Key = '';
      if (body.thumbnailBase64 && typeof body.thumbnailBase64 === 'string') {
        try {
          const thumbBytes = base64ToUint8Array(body.thumbnailBase64);
          if (thumbBytes.byteLength > 0 && thumbBytes.byteLength <= 2 * 1024 * 1024) {
            thumbnailR2Key = `attachments/${user.uid}/${safeNoteId}/${attachmentId}_thumb.webp`;
            await r2Bucket.put(thumbnailR2Key, thumbBytes, {
              httpMetadata: { contentType: 'image/webp' },
            });
          }
        } catch {
          thumbnailR2Key = '';
        }
      }

      const numWidth = Number.isFinite(Number(body.width)) && Number(body.width) > 0 ? Math.round(Number(body.width)) : null;
      const numHeight = Number.isFinite(Number(body.height)) && Number(body.height) > 0 ? Math.round(Number(body.height)) : null;
      const safePlatform = body.sourcePlatform === 'android' ? 'android' : 'web';
      const now = Date.now();
      const publicUrl = buildWorkerR2PublicUrl(env, r2ObjectKey);

      let dbPersisted = false;
      if (env.DB) {
        try {
          await env.DB.prepare(
            `INSERT INTO note_attachments
              (id, user_id, note_id, kind, original_filename, r2_object_key, thumbnail_r2_key, mime_type, file_size, width, height, sync_status, source_platform, is_in_trash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, 0, ?, ?)`
          )
            .bind(
              attachmentId,
              user.uid,
              safeNoteId,
              safeKind,
              safeFilename,
              r2ObjectKey,
              thumbnailR2Key,
              cleanMimeType || String(body.mimeType),
              bytes.byteLength,
              numWidth,
              numHeight,
              safePlatform,
              now,
              now
            )
            .run();

          await env.DB.prepare(
            `INSERT OR REPLACE INTO attachment_public_urls (attachment_id, r2_object_key, public_url, r2_verified, updated_at) VALUES (?, ?, ?, 1, ?)`
          ).bind(attachmentId, r2ObjectKey, publicUrl, now).run().catch(() => {});
          dbPersisted = true;
        } catch {
          dbPersisted = false;
        }
      }

      const sig = dbPersisted
        ? await signMediaKey(env, user.uid, attachmentId)
        : await signMediaKey(env, user.uid, r2ObjectKey);
      const relativeUrl = dbPersisted
        ? `/api/attachments/${encodeURIComponent(attachmentId)}?sig=${encodeURIComponent(sig)}`
        : `/api/r2?key=${encodeURIComponent(r2ObjectKey)}&sig=${encodeURIComponent(sig)}&uid=${encodeURIComponent(user.uid)}`;
      const fallbackUrl = `${url.origin}${relativeUrl}`;
      return json(
        {
          id: attachmentId,
          attachmentId,
          noteId: safeNoteId,
          publicUrl,
          url: fallbackUrl,
          fallbackUrl: publicUrl,
          relativeUrl,
          thumbnailUrl: thumbnailR2Key ? `${relativeUrl}&thumb=1` : '',
          r2ObjectKey,
          filename: safeFilename,
          mimeType: String(body.mimeType),
          sizeBytes: bytes.byteLength,
          width: numWidth,
          height: numHeight,
          syncStatus: 'synced',
          createdAt: now,
          updatedAt: now,
        },
        201
      );
    }

    if (pathname === '/api/attachments/confirm' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!r2Bucket) {
        return json({ error: 'Cloudflare R2 storage binding is not configured in this deployment environment.' }, 503);
      }
      const body = (await request.json().catch(() => ({}))) as any;
      if (!body.attachmentId || !body.noteId || !body.r2ObjectKey) {
        return json({ error: 'attachmentId, noteId, and r2ObjectKey are required.' }, 400);
      }
      const headObj = await r2Bucket.head(String(body.r2ObjectKey));
      if (!headObj) {
        return json({ error: 'Object does not exist in Cloudflare R2 storage yet.' }, 400);
      }
      const cleanId = String(body.attachmentId).split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '_');
      const safeNoteId = String(body.noteId).split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '_');
      const now = Date.now();
      const publicUrl = buildWorkerR2PublicUrl(env, String(body.r2ObjectKey));

      if (env.DB) {
        const existing = await env.DB.prepare('SELECT id FROM note_attachments WHERE id = ? AND user_id = ?').bind(cleanId, user.uid).first<any>();
        if (existing) {
          await env.DB.prepare(`UPDATE note_attachments SET sync_status = 'synced', file_size = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
            .bind(headObj.size, now, cleanId, user.uid).run();
        } else {
          await env.DB.prepare(
            `INSERT INTO note_attachments (id, user_id, note_id, kind, original_filename, r2_object_key, thumbnail_r2_key, mime_type, file_size, width, height, sync_status, source_platform, is_in_trash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'synced', ?, 0, ?, ?)`
          ).bind(
            cleanId,
            user.uid,
            safeNoteId,
            ['image', 'drawing', 'audio'].includes(body.kind) ? body.kind : 'image',
            String(body.filename || 'attachment').slice(0, 140),
            String(body.r2ObjectKey),
            String(body.mimeType || 'image/jpeg'),
            headObj.size,
            Number.isFinite(Number(body.width)) ? Math.round(Number(body.width)) : null,
            Number.isFinite(Number(body.height)) ? Math.round(Number(body.height)) : null,
            body.sourcePlatform === 'android' ? 'android' : 'web',
            now,
            now
          ).run();
        }
        await env.DB.prepare(
          `INSERT OR REPLACE INTO attachment_public_urls (attachment_id, r2_object_key, public_url, r2_verified, updated_at) VALUES (?, ?, ?, 1, ?)`
        ).bind(cleanId, String(body.r2ObjectKey), publicUrl, now).run().catch(() => {});
      }

      const sig = await signMediaKey(env, user.uid, cleanId);
      const relativeUrl = `/api/attachments/${encodeURIComponent(cleanId)}?sig=${encodeURIComponent(sig)}`;
      const fallbackUrl = `${url.origin}${relativeUrl}`;
      return json({
        ok: true,
        attachment: {
          id: cleanId,
          attachmentId: cleanId,
          noteId: safeNoteId,
          publicUrl,
          url: fallbackUrl,
          fallbackUrl: publicUrl,
          relativeUrl,
          r2ObjectKey: String(body.r2ObjectKey),
          fileSize: headObj.size,
          syncStatus: 'synced',
        },
      });
    }

    if (pathname === '/api/attachments' && request.method === 'GET') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) return json({ attachments: [] });
      const noteId = url.searchParams.get('noteId');
      const res = noteId
        ? await env.DB.prepare('SELECT * FROM note_attachments WHERE user_id = ? AND note_id = ? ORDER BY created_at ASC')
            .bind(user.uid, noteId)
            .all<any>()
        : await env.DB.prepare('SELECT * FROM note_attachments WHERE user_id = ? ORDER BY created_at DESC LIMIT 500')
            .bind(user.uid)
            .all<any>();

      const list = [];
      for (const r of res.results || []) {
        const sig = await signMediaKey(env, user.uid, r.id);
        const relativeUrl = `/api/attachments/${encodeURIComponent(r.id)}?sig=${encodeURIComponent(sig)}`;
        const fallbackUrl = `${url.origin}${relativeUrl}`;
        const publicUrl = buildWorkerR2PublicUrl(env, r.r2_object_key);
        list.push({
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
          publicUrl,
          url: fallbackUrl,
          fallbackUrl: publicUrl,
          relativeUrl,
          thumbnailUrl: r.thumbnail_r2_key ? `${relativeUrl}&thumb=1` : '',
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        });
      }
      return json({ attachments: list });
    }

    if (pathname === '/api/r2' && request.method === 'GET') {
      const r2Key = String(url.searchParams.get('key') || '').replace(/^\/+/, '');
      const uidParam = String(url.searchParams.get('uid') || '');
      const sig = url.searchParams.get('sig');
      if (!r2Key || !r2Bucket) return json({ error: 'Object not found' }, 404);
      const isOwner = Boolean(user && r2Key.startsWith(`attachments/${user.uid}/`));
      const isSigned = Boolean(uidParam && r2Key.startsWith(`attachments/${uidParam}/`) && (await verifyMediaSig(env, uidParam, r2Key, sig)));
      if (!isOwner && !isSigned) return json({ error: 'Access denied' }, 403);
      const rangeHeader = request.headers.get('range');
      const obj = await (r2Bucket as any).get(r2Key, rangeHeader ? { range: request.headers } : undefined);
      if (!obj) return json({ error: 'Object not found' }, 404);
      const inferredType = obj.httpMetadata?.contentType || inferContentTypeFromKey(r2Key);
      const headers: Record<string, string> = {
        'Content-Type': inferredType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
      };
      if (obj.range && typeof obj.size === 'number') {
        const offset = Number(obj.range.offset ?? 0);
        const length = Number(obj.range.length ?? Math.max(0, obj.size - offset));
        const end = Math.max(offset, offset + length - 1);
        headers['Content-Range'] = `bytes ${offset}-${end}/${obj.size}`;
        headers['Content-Length'] = String(length);
        return new Response(obj.body, { status: 206, headers });
      }
      if (typeof obj.size === 'number') headers['Content-Length'] = String(obj.size);
      return new Response(obj.body, { status: 200, headers });
    }

    if (pathname.startsWith('/api/attachments/') && request.method === 'GET') {
      const attachmentId = decodeURIComponent(pathname.replace('/api/attachments/', '').split('/')[0]);
      const sig = url.searchParams.get('sig');
      const wantThumb = url.searchParams.get('thumb') === '1';

      if (!env.DB || !r2Bucket) return json({ error: 'Attachment storage unavailable' }, 404);
      const row = await env.DB.prepare('SELECT * FROM note_attachments WHERE id = ?').bind(attachmentId).first<any>();
      if (!row) return json({ error: 'Attachment not found' }, 404);

      const isOwner = Boolean(user && user.uid === row.user_id);
      const isSigned = await verifyMediaSig(env, row.user_id, attachmentId, sig);
      if (!isOwner && !isSigned) return json({ error: 'Access denied' }, 403);

      const keyToServe = wantThumb && row.thumbnail_r2_key ? row.thumbnail_r2_key : row.r2_object_key;
      const rangeHeader = request.headers.get('range');
      const obj = await (r2Bucket as any).get(keyToServe, rangeHeader ? { range: request.headers } : undefined);
      if (!obj) return json({ error: 'Attachment file not found' }, 404);

      const headers: Record<string, string> = {
        'Content-Type': wantThumb && row.thumbnail_r2_key ? 'image/webp' : row.mime_type || inferContentTypeFromKey(keyToServe),
        'Content-Disposition': `inline; filename="${encodeURIComponent(row.original_filename || attachmentId)}"`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
      };
      if (obj.range && typeof obj.size === 'number') {
        const offset = Number(obj.range.offset ?? 0);
        const length = Number(obj.range.length ?? Math.max(0, obj.size - offset));
        const end = Math.max(offset, offset + length - 1);
        headers['Content-Range'] = `bytes ${offset}-${end}/${obj.size}`;
        headers['Content-Length'] = String(length);
        return new Response(obj.body, { status: 206, headers });
      }
      if (typeof obj.size === 'number') headers['Content-Length'] = String(obj.size);
      return new Response(obj.body, { status: 200, headers });
    }

    if (pathname.startsWith('/api/attachments/') && request.method === 'DELETE') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) return json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
      const attachmentId = decodeURIComponent(pathname.replace('/api/attachments/', '').split('/')[0]);
      const row = await env.DB.prepare('SELECT * FROM note_attachments WHERE id = ?').bind(attachmentId).first<any>().catch(() => null);
      if (!row) return json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
      if (row.user_id !== user.uid) return json({ error: 'Cannot delete attachment owned by another user' }, 403);

      const result = await enqueueAndExecuteWorkerCleanup(
        env,
        user.uid,
        row.note_id,
        [{ attachmentId: row.id, r2ObjectKey: row.r2_object_key, thumbnailR2Key: row.thumbnail_r2_key || '' }],
        'attachment_deleted'
      );
      return json({ ok: result.verifiedClean, ...result });
    }

    if (pathname.startsWith('/api/media/') && request.method === 'GET') {
      const parts = pathname.replace('/api/media/', '').split('/');
      if (parts.length < 2) return json({ error: 'Not found' }, 404);
      const uid = decodeURIComponent(parts[0]);
      const filename = decodeURIComponent(parts[1]);
      const sig = url.searchParams.get('sig');
      const isOwner = Boolean(user && user.uid === uid);
      const isSigned = await verifyMediaSig(env, uid, filename, sig);
      if (!isOwner && !isSigned) return json({ error: 'Access denied' }, 403);

      if (!r2Bucket) return json({ error: 'R2 storage unavailable' }, 404);
      const storageKey = `media/${uid}/${filename}`;
      const row = env.DB
        ? await env.DB.prepare('SELECT mime_type FROM media_objects WHERE storage_key = ?').bind(storageKey).first<any>().catch(() => null)
        : null;
      const obj = await r2Bucket.get(storageKey);
      if (!obj) return json({ error: 'Media file not found' }, 404);

      return new Response(obj.body, {
        status: 200,
        headers: {
          'Content-Type': row?.mime_type || 'application/octet-stream',
          'Cache-Control': 'private, max-age=31536000, immutable',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    if (pathname === '/api/media' && request.method === 'DELETE') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as any;
      const mediaUrl = String(body?.url || '');

      const r2ProxyMatch = mediaUrl.match(/\/api\/r2\?(?:[^#]*&)?key=([^&#]+)/);
      if (r2ProxyMatch) {
        const candidateKey = decodeURIComponent(r2ProxyMatch[1]).replace(/^\/+/, '');
        if (!candidateKey.startsWith(`attachments/${user.uid}/`)) {
          return json({ error: 'Cannot delete attachment owned by another user' }, 403);
        }
        const result = await enqueueAndExecuteWorkerCleanup(
          env,
          user.uid,
          String(body?.noteId || 'media'),
          [{ attachmentId: '', r2ObjectKey: candidateKey }],
          'attachment_deleted'
        );
        return json({ ok: result.verifiedClean, ...result });
      }

      const attMatch = mediaUrl.match(/\/api\/attachments\/([^/?#]+)/);
      if (attMatch) {
        if (!env.DB) return json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
        const attId = decodeURIComponent(attMatch[1]);
        const row = await env.DB.prepare('SELECT * FROM note_attachments WHERE id = ?').bind(attId).first<any>().catch(() => null);
        if (!row) return json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
        if (row.user_id !== user.uid) return json({ error: 'Cannot delete attachment owned by another user' }, 403);
        const result = await enqueueAndExecuteWorkerCleanup(
          env,
          user.uid,
          row.note_id,
          [{ attachmentId: row.id, r2ObjectKey: row.r2_object_key, thumbnailR2Key: row.thumbnail_r2_key || '' }],
          'attachment_deleted'
        );
        return json({ ok: result.verifiedClean, ...result });
      }

      const r2PubRow = env.DB
        ? await env.DB.prepare(
            `SELECT na.id, na.note_id, na.r2_object_key, na.thumbnail_r2_key
             FROM note_attachments na
             LEFT JOIN attachment_public_urls apu ON apu.attachment_id = na.id
             WHERE na.user_id = ? AND apu.public_url = ? LIMIT 1`
          )
            .bind(user.uid, mediaUrl)
            .first<any>()
            .catch(() => null)
        : null;
      if (r2PubRow) {
        const result = await enqueueAndExecuteWorkerCleanup(
          env,
          user.uid,
          r2PubRow.note_id,
          [{ attachmentId: r2PubRow.id, r2ObjectKey: r2PubRow.r2_object_key, thumbnailR2Key: r2PubRow.thumbnail_r2_key || '' }],
          'attachment_deleted'
        );
        return json({ ok: result.verifiedClean, ...result });
      }

      const r2KeyMatch = mediaUrl.match(/\/(attachments\/[^?#]+)/);
      if (r2KeyMatch) {
        const candidateKey = decodeURIComponent(r2KeyMatch[1]);
        if (candidateKey.startsWith(`attachments/${user.uid}/`)) {
          const byKey = env.DB
            ? await env.DB.prepare(
                'SELECT id, note_id, r2_object_key, thumbnail_r2_key FROM note_attachments WHERE user_id = ? AND r2_object_key = ? LIMIT 1'
              )
                .bind(user.uid, candidateKey)
                .first<any>()
                .catch(() => null)
            : null;
          const result = await enqueueAndExecuteWorkerCleanup(
            env,
            user.uid,
            byKey?.note_id || String(body?.noteId || 'media'),
            [{ attachmentId: byKey?.id || '', r2ObjectKey: candidateKey, thumbnailR2Key: byKey?.thumbnail_r2_key || '' }],
            'attachment_deleted'
          );
          return json({ ok: result.verifiedClean, ...result });
        }
      }

      const match = mediaUrl.match(/\/api\/media\/([^/]+)\/([^/?#]+)/);
      if (!match) return json({ ok: true, deletedCount: 0, failedCount: 0, verifiedClean: true });
      const uid = decodeURIComponent(match[1]);
      const filename = decodeURIComponent(match[2]).split('/').pop()!;
      if (uid !== user.uid) {
        return json({ error: 'Cannot delete media owned by another user' }, 403);
      }
      const storageKey = `media/${uid}/${filename}`;
      const result = await enqueueAndExecuteWorkerCleanup(
        env,
        user.uid,
        String(body?.noteId || 'media'),
        [{ attachmentId: '', r2ObjectKey: storageKey }],
        'attachment_deleted'
      );
      return json({ ok: result.verifiedClean, ...result });
    }

    // ---------- CLOUD NOTES TWO-WAY SYNC & PERMANENT R2 CLEANUP ----------
    const collectWorkerTargets = async (uid: string, noteId: string, extraUrls: string[] = []): Promise<WorkerCleanupTarget[]> => {
      const byKey = new Map<string, WorkerCleanupTarget>();
      const attRows = (await env.DB.prepare('SELECT id, r2_object_key, thumbnail_r2_key FROM note_attachments WHERE user_id = ? AND note_id = ?')
        .bind(uid, noteId)
        .all<any>()).results || [];
      for (const r of attRows) {
        if (r.r2_object_key) {
          byKey.set(r.r2_object_key, { attachmentId: r.id, r2ObjectKey: r.r2_object_key, thumbnailR2Key: r.thumbnail_r2_key || '' });
        }
      }
      const legRows = (await env.DB.prepare('SELECT id, storage_key FROM media_objects WHERE uid = ? AND note_id = ?')
        .bind(uid, noteId)
        .all<any>()).results || [];
      for (const r of legRows) {
        if (r.storage_key && !byKey.has(r.storage_key)) {
          byKey.set(r.storage_key, { attachmentId: r.id, r2ObjectKey: r.storage_key });
        }
      }
      for (const u of extraUrls) {
        const am = String(u).match(/\/api\/attachments\/([^/?#]+)/);
        if (am) {
          const row = await env.DB.prepare('SELECT id, r2_object_key, thumbnail_r2_key FROM note_attachments WHERE id = ? AND user_id = ?')
            .bind(decodeURIComponent(am[1]), uid)
            .first<any>();
          if (row?.r2_object_key && !byKey.has(row.r2_object_key)) {
            byKey.set(row.r2_object_key, { attachmentId: row.id, r2ObjectKey: row.r2_object_key, thumbnailR2Key: row.thumbnail_r2_key || '' });
          }
        }
        const lm = String(u).match(/\/api\/media\/([^/]+)\/([^/?#]+)/);
        if (lm && decodeURIComponent(lm[1]) === uid) {
          const key = `media/${uid}/${decodeURIComponent(lm[2]).split('/').pop()!}`;
          if (!byKey.has(key)) byKey.set(key, { attachmentId: '', r2ObjectKey: key });
        }
      }
      return Array.from(byKey.values());
    };

    const mapWorkerCloudNote = (r: any) => ({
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
    });

    const upsertWorkerNote = async (uid: string, noteData: any) => {
      const noteId = String(noteData.id || '');
      if (!noteId) return null;
      const existing = await env.DB.prepare('SELECT updated_at, created_at, version FROM cloud_notes WHERE user_id = ? AND id = ?')
        .bind(uid, noteId)
        .first<any>();
      const incomingUpdatedAt = Number(noteData.updatedAt) || Date.now();
      if (existing && existing.updated_at > incomingUpdatedAt && !noteData.force) {
        return await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').bind(uid, noteId).first<any>();
      }
      const now = Date.now();
      const isInTrash = Boolean(noteData.isInTrash);
      const trashDeletedAt = isInTrash ? Number(noteData.trashDeletedAt) || now : null;
      const createdAt = Number(noteData.createdAt) || existing?.created_at || now;
      const version = (existing?.version || 0) + 1;

      await env.DB.batch([
        env.DB.prepare(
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
        ).bind(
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
        ),
        env.DB.prepare('UPDATE note_attachments SET is_in_trash = ?, updated_at = ? WHERE user_id = ? AND note_id = ?').bind(
          isInTrash ? 1 : 0,
          now,
          uid,
          noteId
        ),
      ]);
      return await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').bind(uid, noteId).first<any>();
    };

    if (pathname === '/api/notes' && request.method === 'GET') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
      const since = Number(url.searchParams.get('since') || 0) || 0;
      const rows = since > 0
        ? await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND updated_at > ? ORDER BY updated_at DESC').bind(user.uid, since).all<any>()
        : await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? ORDER BY updated_at DESC').bind(user.uid).all<any>();
      return json({ notes: (rows.results || []).map(mapWorkerCloudNote), serverTime: Date.now() });
    }

    if (pathname === '/api/notes/sync' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
      const body = (await request.json().catch(() => ({}))) as any;
      if (Array.isArray(body.notes)) {
        for (const n of body.notes) await upsertWorkerNote(user.uid, n);
      }
      const since = Number(body.since || 0) || 0;
      const rows = since > 0
        ? await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND updated_at > ? ORDER BY updated_at DESC').bind(user.uid, since).all<any>()
        : await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? ORDER BY updated_at DESC').bind(user.uid).all<any>();
      return json({ notes: (rows.results || []).map(mapWorkerCloudNote), serverTime: Date.now() });
    }

    if (pathname === '/api/notes/empty-trash' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
      const body = (await request.json().catch(() => ({}))) as any;
      const passedNotes: Array<{ noteId: string; attachmentUrls?: string[] }> = Array.isArray(body.notes) ? body.notes : [];
      const dbTrashed = (await env.DB.prepare('SELECT id FROM cloud_notes WHERE user_id = ? AND is_in_trash = 1').bind(user.uid).all<any>()).results || [];

      const extraMap = new Map<string, string[]>();
      for (const item of passedNotes) {
        if (item?.noteId) extraMap.set(String(item.noteId), Array.isArray(item.attachmentUrls) ? item.attachmentUrls.map(String) : []);
      }
      for (const r of dbTrashed) {
        if (!extraMap.has(r.id)) extraMap.set(r.id, []);
      }

      const reason = body.reason === 'trash_expired' ? 'trash_expired' : 'trash_emptied';
      const results = [];
      for (const [noteId, extraUrls] of extraMap.entries()) {
        const cloudNote = await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').bind(user.uid, noteId).first<any>();
        if (cloudNote) {
          for (const col of ['image_uris_json', 'drawing_uris_json', 'audio_uris_json']) {
            try {
              const p = JSON.parse(cloudNote[col] || '[]');
              if (Array.isArray(p)) extraUrls.push(...p.map(String));
            } catch {}
          }
        }
        const targets = await collectWorkerTargets(user.uid, noteId, extraUrls);
        const cleanup = await enqueueAndExecuteWorkerCleanup(env, user.uid, noteId, targets, reason);
        await env.DB.prepare('DELETE FROM cloud_notes WHERE user_id = ? AND id = ?').bind(user.uid, noteId).run();
        results.push(cleanup);
      }

      return json({
        ok: true,
        notesDeleted: results.length,
        totalAttachmentsDeleted: results.reduce((acc, r) => acc + r.deletedCount, 0),
        totalFailed: results.reduce((acc, r) => acc + r.failedCount, 0),
        results,
      });
    }

    if (pathname.startsWith('/api/notes/')) {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const subParts = pathname.replace('/api/notes/', '').split('/');
      const noteId = decodeURIComponent(subParts[0]);
      if (subParts[1] === 'attachments' && request.method === 'GET') {
        if (!env.DB) return json({ attachments: [] });
        const res = await env.DB.prepare('SELECT * FROM note_attachments WHERE user_id = ? AND note_id = ? ORDER BY created_at ASC')
          .bind(user.uid, noteId)
          .all<any>()
          .catch(() => ({ results: [] }));
        const list = [];
        for (const r of res.results || []) {
          const sig = await signMediaKey(env, user.uid, r.id);
          const relativeUrl = `/api/attachments/${encodeURIComponent(r.id)}?sig=${encodeURIComponent(sig)}`;
          const publicUrl = buildWorkerR2PublicUrl(env, r.r2_object_key);
          list.push({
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
            publicUrl,
            url: publicUrl,
            fallbackUrl: `${url.origin}${relativeUrl}`,
            relativeUrl,
            thumbnailUrl: r.thumbnail_r2_key ? `${relativeUrl}&thumb=1` : '',
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          });
        }
        return json({ attachments: list });
      }
      if (request.method === 'PUT') {
        if (!env.DB) return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
        const body = (await request.json().catch(() => ({}))) as any;
        const saved = await upsertWorkerNote(user.uid, { ...body, id: noteId });
        if (!saved) return json({ error: 'Valid noteId is required' }, 400);
        return json({ note: mapWorkerCloudNote(saved) });
      }
      if (request.method === 'DELETE') {
        if (!env.DB) return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
        const body = (await request.json().catch(() => ({}))) as any;
        const extraUrls: string[] = Array.isArray(body.attachmentUrls) ? body.attachmentUrls.map(String) : [];
        const cloudNote = await env.DB.prepare('SELECT * FROM cloud_notes WHERE user_id = ? AND id = ?').bind(user.uid, noteId).first<any>();
        if (cloudNote) {
          for (const col of ['image_uris_json', 'drawing_uris_json', 'audio_uris_json']) {
            try {
              const p = JSON.parse(cloudNote[col] || '[]');
              if (Array.isArray(p)) extraUrls.push(...p.map(String));
            } catch {}
          }
        }
        const targets = await collectWorkerTargets(user.uid, noteId, extraUrls);
        const cleanup = await enqueueAndExecuteWorkerCleanup(
          env,
          user.uid,
          noteId,
          targets,
          body.reason === 'trash_expired' ? 'trash_expired' : 'note_deleted'
        );
        await env.DB.prepare('DELETE FROM cloud_notes WHERE user_id = ? AND id = ?').bind(user.uid, noteId).run();
        return json({ ok: true, cleanup });
      }
    }

    if (pathname === '/api/cleanup/process' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
      const summary = await processWorkerCleanupQueue(env, user.uid, true);
      return json({ ok: true, ...summary });
    }

    if (pathname === '/api/cleanup/status' && request.method === 'GET') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
      const pending = (
        await env.DB.prepare(
          `SELECT id, note_id, attachment_id, r2_object_key, reason, status, attempts, last_error, next_retry_at
           FROM r2_cleanup_queue WHERE user_id = ? AND status IN ('pending', 'retrying', 'failed') ORDER BY updated_at DESC LIMIT 100`
        )
          .bind(user.uid)
          .all()
      ).results;
      const audits = (
        await env.DB.prepare(
          `SELECT id, note_id, trigger_action, expected_count, deleted_count, failed_count, verified_clean, created_at
           FROM r2_cleanup_audit WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`
        )
          .bind(user.uid)
          .all()
      ).results;
      return json({ pending, audits });
    }

    // ---------- NOTE SHARING LINKS ----------
    if (pathname === '/api/shared' && request.method === 'POST') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const body = (await request.json().catch(() => ({}))) as any;
      const { noteId, accessMode, allowedEmails, noteSnapshot } = body;
      if (!noteId || !noteSnapshot) {
        return json({ error: 'noteId and noteSnapshot are required' }, 400);
      }
      const validMode = ['restricted', 'link_readonly', 'link_edit'].includes(accessMode)
        ? accessMode
        : 'restricted';
      const cleanEmails = Array.isArray(allowedEmails)
        ? allowedEmails.map((e: any) => String(e).trim().toLowerCase()).filter(Boolean)
        : [];
      const now = Date.now();
      const existing = await env.DB.prepare(
        'SELECT * FROM shared_notes WHERE owner_uid = ? AND note_id = ?'
      )
        .bind(user.uid, String(noteId))
        .first<any>();

      const randBytes = new Uint8Array(18);
      crypto.getRandomValues(randBytes);
      const fallbackToken = btoa(String.fromCharCode(...randBytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      const shareToken =
        existing && !existing.is_revoked ? existing.share_token : fallbackToken;

      if (existing) {
        await env.DB.prepare(
          `UPDATE shared_notes
           SET share_token = ?, owner_name = ?, owner_email = ?, access_mode = ?, allowed_emails_json = ?, note_snapshot_json = ?, is_revoked = 0, updated_at = ?
           WHERE id = ?`
        )
          .bind(
            shareToken,
            user.name,
            user.email,
            validMode,
            JSON.stringify(cleanEmails),
            JSON.stringify(noteSnapshot),
            now,
            existing.id
          )
          .run();
      } else {
        await env.DB.prepare(
          `INSERT INTO shared_notes (id, note_id, owner_uid, owner_name, owner_email, share_token, access_mode, allowed_emails_json, note_snapshot_json, is_revoked, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
          .bind(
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
          )
          .run();
      }

      return json({
        shareInfo: {
          noteId: String(noteId),
          shareToken,
          accessMode: validMode,
          allowedEmails: cleanEmails,
          isRevoked: false,
          updatedAt: now,
        },
      });
    }

    if (pathname === '/api/shared/by-owner' && request.method === 'GET') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      const rows = await env.DB.prepare(
        'SELECT note_id, share_token, access_mode, allowed_emails_json, is_revoked, updated_at FROM shared_notes WHERE owner_uid = ? AND is_revoked = 0'
      )
        .bind(user.uid)
        .all<any>();
      return json({
        shares: (rows.results || []).map((r) => ({
          noteId: r.note_id,
          shareToken: r.share_token,
          accessMode: r.access_mode,
          allowedEmails: JSON.parse(r.allowed_emails_json || '[]'),
          isRevoked: Boolean(r.is_revoked),
          updatedAt: r.updated_at,
        })),
      });
    }

    if (pathname.startsWith('/api/shared/')) {
      const param = decodeURIComponent(pathname.replace('/api/shared/', ''));
      if (request.method === 'DELETE') {
        if (!user) return json({ error: 'Authentication required' }, 401);
        await env.DB.prepare(
          'UPDATE shared_notes SET is_revoked = 1, updated_at = ? WHERE owner_uid = ? AND note_id = ?'
        )
          .bind(Date.now(), user.uid, param)
          .run();
        return json({ ok: true });
      }

      if (request.method === 'GET') {
        const row = await env.DB.prepare(
          'SELECT * FROM shared_notes WHERE share_token = ? AND is_revoked = 0'
        )
          .bind(param)
          .first<any>();
        if (!row) {
          return json({ error: 'This shared note link is invalid or has been revoked.' }, 404);
        }
        const isOwner = Boolean(user && user.uid === row.owner_uid);
        if (row.access_mode === 'restricted' && !isOwner) {
          if (!user) {
            return json(
              {
                error: 'Sign in with Google to verify access to this restricted note.',
                requiresAuth: true,
              },
              401
            );
          }
          const allowed: string[] = JSON.parse(row.allowed_emails_json || '[]');
          if (!allowed.includes(user.email.toLowerCase())) {
            return json(
              { error: 'Your Google account does not have permission to view this shared note.' },
              403
            );
          }
        }
        return json({
          note: JSON.parse(row.note_snapshot_json),
          canEdit: isOwner || row.access_mode === 'link_edit',
          accessMode: row.access_mode,
          ownerName: row.owner_name || 'Tonygists Keep User',
        });
      }

      if (request.method === 'PATCH') {
        const row = await env.DB.prepare(
          'SELECT * FROM shared_notes WHERE share_token = ? AND is_revoked = 0'
        )
          .bind(param)
          .first<any>();
        if (!row) return json({ error: 'Shared note not found or revoked' }, 404);
        const isOwner = Boolean(user && user.uid === row.owner_uid);
        if (!isOwner && row.access_mode !== 'link_edit') {
          return json({ error: 'This shared note is read-only' }, 403);
        }
        const snapshot = JSON.parse(row.note_snapshot_json);
        const body = (await request.json().catch(() => ({}))) as any;
        if (body.title !== undefined) snapshot.title = String(body.title).slice(0, 5000);
        if (body.content !== undefined) snapshot.content = String(body.content).slice(0, 200000);
        if (Array.isArray(body.checklist)) snapshot.checklist = body.checklist;
        snapshot.updatedAt = Date.now();
        await env.DB.prepare('UPDATE shared_notes SET note_snapshot_json = ?, updated_at = ? WHERE id = ?')
          .bind(JSON.stringify(snapshot), Date.now(), row.id)
          .run();
        return json({ note: snapshot });
      }
    }

    // ---------- TRANSLATION REMOVED (NO EXTERNAL TRANSLATION APIS) ----------
    if (pathname === '/api/translate' || pathname === '/api/notes/translate') {
      return json(
        {
          error: 'Automatic note translation has been removed so Tonygists Keep operates without external cloud translation APIs.',
          code: 'FEATURE_REMOVED',
        },
        410
      );
    }

    // ---------- PREFERENCES ----------
    if (pathname === '/api/preferences') {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) {
        return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
      }
      if (request.method === 'GET') {
        let row = await env.DB.prepare('SELECT * FROM user_preferences WHERE uid = ?').bind(user.uid).first<any>();
        const now = Date.now();
        if (!row) {
          await env.DB.prepare(
            `INSERT INTO user_preferences (uid, email, name, avatar_url, theme, default_view, notifications_enabled, trash_retention_period, custom_labels_json, updated_at)
             VALUES (?, ?, ?, ?, 'system', 'grid', 1, 'Keep for 30 Days', ?, ?)`
          )
            .bind(user.uid, user.email, user.name, user.avatarUrl, JSON.stringify(DEFAULT_LABELS), now)
            .run();
          row = await env.DB.prepare('SELECT * FROM user_preferences WHERE uid = ?').bind(user.uid).first<any>();
        }
        const storageRow = await env.DB.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media_objects WHERE uid = ?')
          .bind(user.uid)
          .first<{ total: number }>();
        return json({
          preferences: {
            uid: row.uid,
            email: user.email || row.email,
            name: user.name || row.name,
            avatarUrl: user.avatarUrl || row.avatar_url,
            theme: row.theme,
            defaultView: row.default_view,
            notificationsEnabled: Boolean(row.notifications_enabled),
            trashRetentionPeriod: row.trash_retention_period,
            customLabels: JSON.parse(row.custom_labels_json || '[]'),
            updatedAt: row.updated_at,
          },
          storageBytes: storageRow?.total || 0,
        });
      }
      if (request.method === 'PATCH') {
        const body = (await request.json().catch(() => ({}))) as any;
        const row = await env.DB.prepare('SELECT * FROM user_preferences WHERE uid = ?').bind(user.uid).first<any>();
        const now = Date.now();
        const theme = ['light', 'dark', 'system'].includes(body.theme) ? body.theme : row?.theme || 'system';
        const defaultView = ['grid', 'list'].includes(body.defaultView) ? body.defaultView : row?.default_view || 'grid';
        const notificationsEnabled =
          typeof body.notificationsEnabled === 'boolean' ? body.notificationsEnabled : Boolean(row?.notifications_enabled ?? 1);
        const trashRetentionPeriod = String(body.trashRetentionPeriod || row?.trash_retention_period || 'Keep for 30 Days');
        const customLabels = Array.isArray(body.customLabels)
          ? body.customLabels.map(String).filter(Boolean)
          : JSON.parse(row?.custom_labels_json || JSON.stringify(DEFAULT_LABELS));

        await env.DB.prepare(
          `UPDATE user_preferences SET theme = ?, default_view = ?, notifications_enabled = ?, trash_retention_period = ?, custom_labels_json = ?, updated_at = ? WHERE uid = ?`
        )
          .bind(theme, defaultView, notificationsEnabled ? 1 : 0, trashRetentionPeriod, JSON.stringify(customLabels), now, user.uid)
          .run();

        return json({
          preferences: {
            uid: user.uid,
            email: user.email,
            name: user.name,
            avatarUrl: user.avatarUrl,
            theme,
            defaultView,
            notificationsEnabled,
            trashRetentionPeriod,
            customLabels,
            updatedAt: now,
          },
        });
      }
    }

    // ---------- GOOGLE KEEP IMPORT HISTORY ----------
    if (pathname === '/api/import/keep/history' || pathname.startsWith('/api/import/keep/history/')) {
      if (!user) return json({ error: 'Authentication required' }, 401);
      if (!env.DB) {
        return json({ error: 'Cloudflare D1 database binding (DB) is not configured.' }, 503);
      }
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS google_keep_import_history (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'google_takeout',
          method TEXT NOT NULL DEFAULT 'google_takeout',
          account_email TEXT NOT NULL DEFAULT '',
          filename TEXT NOT NULL DEFAULT '',
          reimport_mode TEXT NOT NULL DEFAULT 'skip_existing',
          total_found INTEGER NOT NULL DEFAULT 0,
          imported_count INTEGER NOT NULL DEFAULT 0,
          updated_count INTEGER NOT NULL DEFAULT 0,
          skipped_duplicates INTEGER NOT NULL DEFAULT 0,
          failed_count INTEGER NOT NULL DEFAULT 0,
          attachments_total INTEGER NOT NULL DEFAULT 0,
          attachments_completed INTEGER NOT NULL DEFAULT 0,
          attachments_failed INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'completed',
          created_at INTEGER NOT NULL
        )`
      ).run();
      for (const col of ['attachments_total', 'attachments_completed', 'attachments_failed']) {
        await env.DB.prepare(
          `ALTER TABLE google_keep_import_history ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`
        )
          .run()
          .catch(() => {});
      }

      if (pathname === '/api/import/keep/history' && request.method === 'GET') {
        const res = await env.DB.prepare(
          `SELECT id, source, method, account_email, filename, reimport_mode,
                  total_found, imported_count, updated_count, skipped_duplicates,
                  failed_count, attachments_total, attachments_completed, attachments_failed,
                  status, created_at
           FROM google_keep_import_history
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT 25`
        )
          .bind(user.uid)
          .all<any>();
        const history = (res.results || []).map((r: any) => ({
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
        }));
        return json({ history });
      }
      if (pathname === '/api/import/keep/history' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as any;
        const id = crypto.randomUUID();
        const method = body.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout';
        const source = String(
          body.source || (method === 'google_keep_api' ? 'Google Keep API' : 'Google Takeout')
        ).slice(0, 120);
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
        await env.DB.prepare(
          `INSERT INTO google_keep_import_history
            (id, user_id, source, method, account_email, filename, reimport_mode, total_found, imported_count, updated_count, skipped_duplicates, failed_count, attachments_total, attachments_completed, attachments_failed, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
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
          )
          .run();
        return json(
          {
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
          },
          201
        );
      }
      if (pathname.startsWith('/api/import/keep/history/') && request.method === 'PATCH') {
        const recordId = decodeURIComponent(pathname.slice('/api/import/keep/history/'.length)).trim();
        if (!recordId) return json({ error: 'History record id is required' }, 400);
        const existing = await env.DB.prepare(
          'SELECT * FROM google_keep_import_history WHERE id = ? AND user_id = ?'
        )
          .bind(recordId, user.uid)
          .first<any>();
        if (!existing) return json({ error: 'Import history record not found' }, 404);
        const body = (await request.json().catch(() => ({}))) as any;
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

        await env.DB.prepare(
          `UPDATE google_keep_import_history
           SET failed_count = ?, attachments_total = ?, attachments_completed = ?, attachments_failed = ?, status = ?
           WHERE id = ? AND user_id = ?`
        )
          .bind(failedCount, attachmentsTotal, attachmentsCompleted, attachmentsFailed, status, recordId, user.uid)
          .run();

        return json({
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
      }
    }

      return json({ error: 'API route not found' }, 404);
    } catch (err: any) {
      return json({ error: err?.message || 'Internal Cloudflare worker error' }, 500);
    }
  },

  async scheduled(_event: any, env: Env, ctx: { waitUntil(p: Promise<any>): void }) {
    ctx.waitUntil(processWorkerCleanupQueue(env));
  },
};
