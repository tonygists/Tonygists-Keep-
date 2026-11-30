import crypto from 'crypto';
import type express from 'express';
import { db } from './db';
import type { FirebaseUserIdentity } from './auth';

export const PRIMARY_ADMIN_EMAIL = 'tonygists@gmail.com';
export const PREMIUM_PRICE_KOBO = 100000; // ₦1,000.00 / month
export const PREMIUM_PRICE_NGN = 1000;
export const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const PIN_LOCKOUT_THRESHOLD = 5;
export const PIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

// Salted SHA-256 hashes of authorized administrator PINs ('tgk-pin-v1:' + pin)
const DEFAULT_PIN_HASHES: Array<{ slot: string; hash: string }> = [
  { slot: 'pin_slot_1', hash: 'd86b8a0d815f9d563f45bc725e617e8a1bcbe646b9fe7c91630d362276dc51ed' },
  { slot: 'pin_slot_2', hash: 'ff7b6af86f8c7d9401bd7ad12a06df490e118bf7edcb448d98d1709b531df5f7' },
  { slot: 'pin_slot_3', hash: '232f142fd9dd884e70819f559d3d9e3edade5f182db046f2056b8996d01c1571' },
];

export type AccessTier = 'free' | 'premium' | 'admin';

export interface ResolvedUserAccess {
  tier: AccessTier;
  hasPremiumAccess: boolean;
  isAdmin: boolean;
  isAdminEmail: boolean;
  isAdminPinSession: boolean;
  label: string;
  currentPeriodEndMs: number | null;
  subscription: {
    status: string;
    planCode: string;
    subscriptionCode: string;
    amountKobo: number;
    currency: string;
    startDate: number | null;
    expirationDate: number | null;
    nextBillingDate: number | null;
    paymentReference: string;
  } | null;
}

function hashSha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function getAuthorizedPinHashes(): Array<{ slot: string; hash: string }> {
  const custom = (process.env.ADMIN_PIN_HASHES || '').trim();
  if (custom) {
    const parsed = custom
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[a-f0-9]{64}$/.test(s))
      .map((hash, idx) => ({ slot: `env_slot_${idx + 1}`, hash }));
    if (parsed.length > 0) return parsed;
  }
  return DEFAULT_PIN_HASHES;
}

export function extractAdminSessionToken(req: express.Request): string {
  const hdr = req.headers['x-admin-session'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  return '';
}

export function syncUserRecord(
  user: FirebaseUserIdentity,
  role: AccessTier,
  hasPremiumAccess: boolean,
  adminPinVerified: boolean
) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO user_accounts (uid, email, name, role, has_premium_access, admin_pin_verified, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(uid) DO UPDATE SET
       email = COALESCE(NULLIF(excluded.email, ''), user_accounts.email),
       name = COALESCE(NULLIF(excluded.name, ''), user_accounts.name),
       role = excluded.role,
       has_premium_access = excluded.has_premium_access,
       admin_pin_verified = excluded.admin_pin_verified,
       updated_at = excluded.updated_at`
  ).run(
    user.uid,
    user.email || '',
    user.name || '',
    role,
    hasPremiumAccess ? 1 : 0,
    adminPinVerified ? 1 : 0,
    now,
    now
  );
}

export function resolveUserAccess(
  user: FirebaseUserIdentity,
  adminSessionToken?: string
): ResolvedUserAccess {
  const now = Date.now();
  const isAdminEmail =
    Boolean(user.emailVerified) &&
    (user.email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL;

  let isAdminPinSession = false;
  if (adminSessionToken) {
    const tokenHash = hashSha256(adminSessionToken);
    const sess = db
      .prepare(
        `SELECT id, expires_at FROM admin_sessions
         WHERE user_id = ? AND token_hash = ? AND is_active = 1 AND expires_at > ? LIMIT 1`
      )
      .get(user.uid, tokenHash, now) as { id: string; expires_at: number } | undefined;
    if (sess) {
      isAdminPinSession = true;
    }
  }

  const latestSub = db
    .prepare(
      `SELECT * FROM subscriptions
       WHERE user_id = ? AND status != 'pending'
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(user.uid) as any;

  const isSubscriptionActive = Boolean(
    latestSub &&
      (latestSub.status === 'active' || latestSub.status === 'non_renewing') &&
      Number(latestSub.expiration_date || 0) > now
  );

  // Auto-mark expired if date passed
  if (
    latestSub &&
    (latestSub.status === 'active' || latestSub.status === 'non_renewing') &&
    Number(latestSub.expiration_date || 0) > 0 &&
    Number(latestSub.expiration_date || 0) <= now
  ) {
    db.prepare(`UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ?`).run(
      now,
      latestSub.id
    );
    latestSub.status = 'expired';
  }

  const isAdmin = isAdminEmail || isAdminPinSession;
  const tier: AccessTier = isAdmin ? 'admin' : isSubscriptionActive ? 'premium' : 'free';
  const hasPremiumAccess = isAdmin || isSubscriptionActive;

  syncUserRecord(user, tier, hasPremiumAccess, isAdminPinSession);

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

export function verifyAndIssueAdminPinSession(params: {
  user: FirebaseUserIdentity;
  pin: string;
  ip: string;
}):
  | { ok: true; sessionToken: string; expiresAt: number; access: ResolvedUserAccess }
  | { ok: false; status: number; error: string; retryAfterSeconds?: number } {
  const { user, pin, ip } = params;
  const now = Date.now();
  const cleanPin = String(pin || '').trim();
  const attemptKey = `pin:${user.uid}`;

  const attemptRow = db
    .prepare('SELECT failures, locked_until FROM admin_pin_attempts WHERE attempt_key = ?')
    .get(attemptKey) as { failures: number; locked_until: number } | undefined;

  if (attemptRow && attemptRow.locked_until > now) {
    const retryAfterSeconds = Math.ceil((attemptRow.locked_until - now) / 1000);
    db.prepare(
      `INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at)
       VALUES (?, ?, ?, ?, 'pin_verify', 0, 'rate_limited_lockout', ?)`
    ).run(crypto.randomUUID(), user.uid, user.email, ip, now);

    return {
      ok: false,
      status: 429,
      error: `Too many failed PIN attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
      retryAfterSeconds,
    };
  }

  const submittedHash = hashSha256(`tgk-pin-v1:${cleanPin}`);
  const matched = getAuthorizedPinHashes().find((entry) => timingSafeHexEqual(submittedHash, entry.hash));

  if (!matched) {
    const prevFailures =
      attemptRow && attemptRow.locked_until <= now ? Number(attemptRow.failures || 0) : 0;
    const nextFailures = prevFailures + 1;
    const shouldLock = nextFailures >= PIN_LOCKOUT_THRESHOLD;
    const lockedUntil = shouldLock ? now + PIN_LOCKOUT_MS : 0;

    db.prepare(
      `INSERT INTO admin_pin_attempts (attempt_key, failures, locked_until, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(attempt_key) DO UPDATE SET
         failures = excluded.failures,
         locked_until = excluded.locked_until,
         updated_at = excluded.updated_at`
    ).run(attemptKey, shouldLock ? 0 : nextFailures, lockedUntil, now);

    db.prepare(
      `INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at)
       VALUES (?, ?, ?, ?, 'pin_verify', 0, 'invalid_pin', ?)`
    ).run(crypto.randomUUID(), user.uid, user.email, ip, now);

    const remaining = Math.max(0, PIN_LOCKOUT_THRESHOLD - nextFailures);
    return {
      ok: false,
      status: shouldLock ? 429 : 403,
      error: shouldLock
        ? 'Invalid Admin PIN. Security lockout activated for 15 minutes.'
        : `Invalid Admin PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before lockout.`,
      retryAfterSeconds: shouldLock ? Math.ceil(PIN_LOCKOUT_MS / 1000) : undefined,
    };
  }

  // Clear attempts on success
  db.prepare('DELETE FROM admin_pin_attempts WHERE attempt_key = ?').run(attemptKey);

  // Deactivate previous PIN sessions for this user and create a new session
  db.prepare(
    `UPDATE admin_sessions SET is_active = 0, revoked_at = ? WHERE user_id = ? AND is_active = 1`
  ).run(now, user.uid);

  const sessionToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSha256(sessionToken);
  const expiresAt = now + ADMIN_SESSION_TTL_MS;

  db.prepare(
    `INSERT INTO admin_sessions (id, user_id, email, token_hash, pin_slot, is_active, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL)`
  ).run(crypto.randomUUID(), user.uid, user.email, tokenHash, matched.slot, now, expiresAt);

  db.prepare(
    `INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at)
     VALUES (?, ?, ?, ?, 'pin_verify', 1, ?, ?)`
  ).run(crypto.randomUUID(), user.uid, user.email, ip, `verified:${matched.slot}`, now);

  const access = resolveUserAccess(user, sessionToken);
  return { ok: true, sessionToken, expiresAt, access };
}

export function revokeAdminPinSession(
  user: FirebaseUserIdentity,
  adminSessionToken: string,
  ip: string
) {
  const now = Date.now();
  if (adminSessionToken) {
    const tokenHash = hashSha256(adminSessionToken);
    db.prepare(
      `UPDATE admin_sessions SET is_active = 0, revoked_at = ? WHERE user_id = ? AND token_hash = ?`
    ).run(now, user.uid, tokenHash);
  } else {
    db.prepare(
      `UPDATE admin_sessions SET is_active = 0, revoked_at = ? WHERE user_id = ? AND is_active = 1`
    ).run(now, user.uid);
  }
  db.prepare(
    `INSERT INTO admin_auth_logs (id, user_id, email, ip, action, success, reason, created_at)
     VALUES (?, ?, ?, ?, 'pin_logout', 1, 'admin_locked', ?)`
  ).run(crypto.randomUUID(), user.uid, user.email, ip, now);

  return resolveUserAccess(user);
}

// ============================================================
// PAYSTACK API INTEGRATION
// ============================================================

function cleanEnvSecretValue(raw: unknown): string {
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

function resolveEnvVarWithAliases(
  aliases: string[],
  fuzzyMatcher?: (upperKey: string, val: string) => boolean
): string {
  for (const key of aliases) {
    const val = cleanEnvSecretValue(process.env[key]);
    if (val) return val;
  }
  const upperAliases = new Set(aliases.map((a) => a.toUpperCase()));
  for (const [k, rawVal] of Object.entries(process.env)) {
    const val = cleanEnvSecretValue(rawVal);
    if (!val) continue;
    const upper = k.trim().toUpperCase();
    if (upperAliases.has(upper) || (fuzzyMatcher && fuzzyMatcher(upper, val))) {
      return val;
    }
  }
  return '';
}

export function getPaystackSecretKey(): string {
  return resolveEnvVarWithAliases(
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

export function getPaystackPublicKey(): string {
  return resolveEnvVarWithAliases(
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

async function resolveOrCreateMonthlyPlan(secretKey: string): Promise<string> {
  const configured = resolveEnvVarWithAliases(['PAYSTACK_PLAN_CODE', 'PAYSTACK_PLAN']);
  if (configured) return configured;

  // Check existing plans first so we don't duplicate plans
  const listRes = await fetch('https://api.paystack.co/plan?interval=monthly&amount=100000', {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  if (listRes.ok) {
    const listJson = (await listRes.json()) as any;
    const found = Array.isArray(listJson?.data)
      ? listJson.data.find(
          (p: any) =>
            p.interval === 'monthly' &&
            Number(p.amount) === PREMIUM_PRICE_KOBO &&
            p.currency === 'NGN' &&
            !p.is_deleted &&
            !p.is_archived
        )
      : null;
    if (found?.plan_code) return found.plan_code;
  }

  const createRes = await fetch('https://api.paystack.co/plan', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Tonygists Keep Premium Monthly',
      amount: PREMIUM_PRICE_KOBO,
      interval: 'monthly',
      currency: 'NGN',
      description: 'Monthly access to Image Uploads & Audio Recording in Tonygists Keep.',
    }),
  });
  if (createRes.ok) {
    const createJson = (await createRes.json()) as any;
    if (createJson?.data?.plan_code) return createJson.data.plan_code;
  }
  return '';
}

export async function initializePaystackCheckout(params: {
  user: FirebaseUserIdentity;
  callbackUrl: string;
}): Promise<{
  authorizationUrl: string;
  accessCode: string;
  reference: string;
  planCode: string;
}> {
  const secretKey = getPaystackSecretKey();
  if (!secretKey) {
    throw new Error(
      'Paystack payments are not yet configured on this server (missing PAYSTACK_SECRET_KEY). If you just added it in AI Studio Secrets, restart/redeploy the app so the server reloads environment secrets.'
    );
  }
  if (secretKey.startsWith('pk_')) {
    throw new Error(
      'PAYSTACK_SECRET_KEY is set to a Paystack public key (pk_...). Please set your Paystack secret key (sk_live_... or sk_test_...) instead.'
    );
  }
  const email = (params.user.email || '').trim();
  if (!email) {
    throw new Error('A verified Google account email is required to subscribe.');
  }

  const planCode = await resolveOrCreateMonthlyPlan(secretKey).catch(() => '');
  const reference = `TGK_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

  const payload: Record<string, any> = {
    email,
    amount: PREMIUM_PRICE_KOBO,
    currency: 'NGN',
    reference,
    callback_url: params.callbackUrl,
    metadata: {
      userId: params.user.uid,
      email,
      app: 'tonygists-keep',
      tier: 'premium_monthly',
    },
  };
  if (planCode) {
    payload.plan = planCode;
  }

  const res = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.status || !data?.data?.authorization_url) {
    throw new Error(data?.message || 'Failed to initialize Paystack checkout.');
  }

  const now = Date.now();
  db.prepare(
    `INSERT INTO subscriptions (id, user_id, email, payment_reference, plan_code, status, amount_kobo, currency, last_event, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, 'NGN', 'initialize', ?, ?)`
  ).run(crypto.randomUUID(), params.user.uid, email, reference, planCode, PREMIUM_PRICE_KOBO, now, now);

  return {
    authorizationUrl: data.data.authorization_url,
    accessCode: data.data.access_code || '',
    reference: data.data.reference || reference,
    planCode,
  };
}

export async function verifyPaystackReference(params: {
  user: FirebaseUserIdentity;
  reference: string;
  adminSessionToken?: string;
}): Promise<{ verified: boolean; message: string; access: ResolvedUserAccess }> {
  const secretKey = getPaystackSecretKey();
  if (!secretKey) {
    throw new Error('Paystack secret key is not configured on the server.');
  }

  const cleanRef = String(params.reference || '').trim();
  if (!cleanRef) {
    throw new Error('Payment reference is required.');
  }

  const res = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(cleanRef)}`,
    {
      headers: { Authorization: `Bearer ${secretKey}` },
    }
  );
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !body?.status || !body?.data) {
    throw new Error(body?.message || 'Unable to verify transaction with Paystack.');
  }

  const tx = body.data;
  const metaUserId = String(tx?.metadata?.userId || '');
  const txEmail = String(tx?.customer?.email || '').trim().toLowerCase();
  const userEmail = (params.user.email || '').trim().toLowerCase();

  if (metaUserId && metaUserId !== params.user.uid) {
    throw new Error('This payment reference belongs to another user account.');
  }
  if (!metaUserId && txEmail && userEmail && txEmail !== userEmail) {
    throw new Error('Payment email does not match signed-in account.');
  }

  if (tx.status !== 'success') {
    const now = Date.now();
    db.prepare(
      `UPDATE subscriptions SET status = 'failed', last_event = ?, updated_at = ? WHERE payment_reference = ?`
    ).run(`verify:${tx.status}`, now, cleanRef);
    return {
      verified: false,
      message: `Payment status is ${tx.status || 'incomplete'}.`,
      access: resolveUserAccess(params.user, params.adminSessionToken),
    };
  }

  if (Number(tx.amount) < PREMIUM_PRICE_KOBO || String(tx.currency || '').toUpperCase() !== 'NGN') {
    throw new Error('Verified transaction amount or currency does not match ₦1,000 NGN plan.');
  }

  const now = Date.now();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  const paidAt = tx.paid_at ? new Date(tx.paid_at).getTime() : now;
  const expirationDate = (Number.isFinite(paidAt) ? paidAt : now) + thirtyDaysMs;
  const customerCode = String(tx?.customer?.customer_code || '');
  const planCode = String(tx?.plan_object?.plan_code || tx?.plan || '');
  let subscriptionCode = '';
  let emailToken = '';

  // Look up active subscription code for customer if plan was used
  if (customerCode) {
    try {
      const subRes = await fetch(
        `https://api.paystack.co/subscription?customer=${encodeURIComponent(customerCode)}`,
        { headers: { Authorization: `Bearer ${secretKey}` } }
      );
      if (subRes.ok) {
        const subJson = (await subRes.json()) as any;
        const activeSub = Array.isArray(subJson?.data)
          ? subJson.data.find((s: any) => s.status === 'active' || s.status === 'non-renewing')
          : null;
        if (activeSub) {
          subscriptionCode = String(activeSub.subscription_code || '');
          emailToken = String(activeSub.email_token || '');
        }
      }
    } catch {
      // Non-fatal
    }
  }

  const existing = db
    .prepare('SELECT id FROM subscriptions WHERE payment_reference = ?')
    .get(cleanRef) as { id: string } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE subscriptions
       SET user_id = ?, email = ?, paystack_customer_code = ?, paystack_subscription_code = COALESCE(NULLIF(?, ''), paystack_subscription_code),
           paystack_email_token = COALESCE(NULLIF(?, ''), paystack_email_token), plan_code = COALESCE(NULLIF(?, ''), plan_code),
           status = 'active', amount_kobo = ?, currency = 'NGN', start_date = ?, expiration_date = ?, next_billing_date = ?,
           last_event = 'verify_success', updated_at = ?
       WHERE id = ?`
    ).run(
      params.user.uid,
      params.user.email || txEmail,
      customerCode,
      subscriptionCode,
      emailToken,
      planCode,
      Number(tx.amount),
      paidAt,
      expirationDate,
      expirationDate,
      now,
      existing.id
    );
  } else {
    db.prepare(
      `INSERT INTO subscriptions
        (id, user_id, email, paystack_customer_code, paystack_subscription_code, paystack_email_token, payment_reference, plan_code, status, amount_kobo, currency, start_date, expiration_date, next_billing_date, last_event, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'NGN', ?, ?, ?, 'verify_success', ?, ?)`
    ).run(
      crypto.randomUUID(),
      params.user.uid,
      params.user.email || txEmail,
      customerCode,
      subscriptionCode,
      emailToken,
      cleanRef,
      planCode,
      Number(tx.amount),
      paidAt,
      expirationDate,
      expirationDate,
      now,
      now
    );
  }

  return {
    verified: true,
    message: 'Payment verified. Premium features unlocked!',
    access: resolveUserAccess(params.user, params.adminSessionToken),
  };
}

export function verifyPaystackWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean {
  const secretKey = getPaystackSecretKey();
  if (!secretKey || !signature) return false;
  const expected = crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
  return timingSafeHexEqual(expected, signature.trim().toLowerCase());
}

export function handlePaystackWebhookEvent(eventPayload: any): { handled: boolean; event: string } {
  const event = String(eventPayload?.event || '');
  const data = eventPayload?.data || {};
  const now = Date.now();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

  const metaUserId = String(data?.metadata?.userId || '');
  const email = String(data?.customer?.email || '').trim().toLowerCase();
  const customerCode = String(data?.customer?.customer_code || '');
  const subscriptionCode = String(data?.subscription_code || data?.subscription?.subscription_code || '');
  const emailToken = String(data?.email_token || '');
  const reference = String(data?.reference || '');
  const planCode = String(data?.plan?.plan_code || '');

  // Resolve local user_id via metadata, reference, subscription_code, or users.email
  let userId = metaUserId;
  if (!userId && reference) {
    const r = db.prepare('SELECT user_id FROM subscriptions WHERE payment_reference = ?').get(reference) as any;
    if (r?.user_id) userId = r.user_id;
  }
  if (!userId && subscriptionCode) {
    const r = db
      .prepare('SELECT user_id FROM subscriptions WHERE paystack_subscription_code = ?')
      .get(subscriptionCode) as any;
    if (r?.user_id) userId = r.user_id;
  }
  if (!userId && email) {
    const r = db.prepare('SELECT uid FROM user_accounts WHERE LOWER(email) = ? LIMIT 1').get(email) as any;
    if (r?.uid) userId = r.uid;
  }

  if (!userId) {
    return { handled: false, event };
  }

  if (event === 'charge.success') {
    if (Number(data.amount || 0) < PREMIUM_PRICE_KOBO) {
      return { handled: false, event };
    }
    const paidAt = data.paid_at ? new Date(data.paid_at).getTime() : now;
    const exp = (Number.isFinite(paidAt) ? paidAt : now) + thirtyDaysMs;
    const existing = reference
      ? (db.prepare('SELECT id FROM subscriptions WHERE payment_reference = ?').get(reference) as any)
      : null;

    if (existing) {
      db.prepare(
        `UPDATE subscriptions
         SET status = 'active', paystack_customer_code = COALESCE(NULLIF(?, ''), paystack_customer_code),
             start_date = ?, expiration_date = ?, next_billing_date = ?, last_event = 'webhook:charge.success', updated_at = ?
         WHERE id = ?`
      ).run(customerCode, paidAt, exp, exp, now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO subscriptions
          (id, user_id, email, paystack_customer_code, paystack_subscription_code, paystack_email_token, payment_reference, plan_code, status, amount_kobo, currency, start_date, expiration_date, next_billing_date, last_event, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'NGN', ?, ?, ?, 'webhook:charge.success', ?, ?)`
      ).run(
        crypto.randomUUID(),
        userId,
        email,
        customerCode,
        subscriptionCode,
        emailToken,
        reference || `wh_${now}`,
        planCode,
        Number(data.amount || PREMIUM_PRICE_KOBO),
        paidAt,
        exp,
        exp,
        now,
        now
      );
    }
    db.prepare(
      `UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'premium' END, has_premium_access = 1, updated_at = ? WHERE uid = ?`
    ).run(now, userId);
    return { handled: true, event };
  }

  if (event === 'subscription.create') {
    const nextBilling = data.next_payment_date ? new Date(data.next_payment_date).getTime() : now + thirtyDaysMs;
    const existing = db
      .prepare('SELECT id FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(userId) as any;
    if (existing) {
      db.prepare(
        `UPDATE subscriptions
         SET paystack_customer_code = COALESCE(NULLIF(?, ''), paystack_customer_code),
             paystack_subscription_code = COALESCE(NULLIF(?, ''), paystack_subscription_code),
             paystack_email_token = COALESCE(NULLIF(?, ''), paystack_email_token),
             plan_code = COALESCE(NULLIF(?, ''), plan_code),
             status = 'active',
             next_billing_date = ?,
             expiration_date = MAX(COALESCE(expiration_date, 0), ?),
             last_event = 'webhook:subscription.create',
             updated_at = ?
         WHERE id = ?`
      ).run(customerCode, subscriptionCode, emailToken, planCode, nextBilling, nextBilling, now, existing.id);
    }
    return { handled: true, event };
  }

  if (event === 'subscription.not_renew' || event === 'subscription.disable') {
    const nextStatus = event === 'subscription.disable' ? 'cancelled' : 'non_renewing';
    db.prepare(
      `UPDATE subscriptions SET status = ?, last_event = ?, updated_at = ?
       WHERE user_id = ? AND (paystack_subscription_code = ? OR status IN ('active', 'non_renewing'))`
    ).run(nextStatus, `webhook:${event}`, now, userId, subscriptionCode);

    if (event === 'subscription.disable') {
      db.prepare(
        `UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'free' END,
         has_premium_access = CASE WHEN role = 'admin' THEN 1 ELSE 0 END, updated_at = ? WHERE uid = ?`
      ).run(now, userId);
    }
    return { handled: true, event };
  }

  if (event === 'invoice.payment_failed') {
    db.prepare(
      `UPDATE subscriptions SET status = 'failed', last_event = 'webhook:invoice.payment_failed', updated_at = ?
       WHERE user_id = ? AND status IN ('active', 'non_renewing')`
    ).run(now, userId);
    db.prepare(
      `UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'free' END,
       has_premium_access = CASE WHEN role = 'admin' THEN 1 ELSE 0 END, updated_at = ? WHERE uid = ?`
    ).run(now, userId);
    return { handled: true, event };
  }

  return { handled: false, event };
}

export async function cancelPaystackSubscription(
  user: FirebaseUserIdentity,
  adminSessionToken?: string
): Promise<{ cancelled: boolean; message: string; access: ResolvedUserAccess }> {
  const latestSub = db
    .prepare(
      `SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('active', 'non_renewing') ORDER BY updated_at DESC LIMIT 1`
    )
    .get(user.uid) as any;

  if (!latestSub) {
    return {
      cancelled: false,
      message: 'No active Paystack subscription found for your account.',
      access: resolveUserAccess(user, adminSessionToken),
    };
  }

  const secretKey = getPaystackSecretKey();
  if (secretKey && latestSub.paystack_subscription_code && latestSub.paystack_email_token) {
    const res = await fetch('https://api.paystack.co/subscription/disable', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: latestSub.paystack_subscription_code,
        token: latestSub.paystack_email_token,
      }),
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as any;
      throw new Error(errJson?.message || 'Unable to cancel Paystack subscription right now.');
    }
  }

  const now = Date.now();
  db.prepare(
    `UPDATE subscriptions SET status = 'non_renewing', last_event = 'user_cancelled', updated_at = ? WHERE id = ?`
  ).run(now, latestSub.id);

  return {
    cancelled: true,
    message: 'Auto-renewal disabled. Your Premium access remains active until the end of your current billing period.',
    access: resolveUserAccess(user, adminSessionToken),
  };
}

export async function restoreBillingSubscription(
  user: FirebaseUserIdentity,
  adminSessionToken?: string
): Promise<{
  restored: boolean;
  message: string;
  access: ResolvedUserAccess;
}> {
  const email = (user.email || '').trim().toLowerCase();
  const now = Date.now();

  // 1. Check local database for active subscriptions by user_id
  let existingSub = db
    .prepare(
      `SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('active', 'non_renewing') AND expiration_date > ? ORDER BY updated_at DESC LIMIT 1`
    )
    .get(user.uid, now) as any;

  // 2. If not found by user_id, check by verified email
  if (!existingSub && email) {
    existingSub = db
      .prepare(
        `SELECT * FROM subscriptions WHERE LOWER(email) = ? AND status IN ('active', 'non_renewing') AND expiration_date > ? ORDER BY updated_at DESC LIMIT 1`
      )
      .get(email, now) as any;

    if (existingSub) {
      db.prepare(`UPDATE subscriptions SET user_id = ?, updated_at = ? WHERE id = ?`).run(
        user.uid,
        now,
        existingSub.id
      );
      db.prepare(
        `UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'premium' END, has_premium_access = 1, updated_at = ? WHERE uid = ?`
      ).run(now, user.uid);
    }
  }

  // 3. Query Paystack if secret key is configured
  const secretKey = getPaystackSecretKey();
  if (!existingSub && secretKey && email) {
    try {
      const custRes = await fetch(`https://api.paystack.co/customer/${encodeURIComponent(email)}`, {
        headers: { Authorization: `Bearer ${secretKey}` },
      });
      if (custRes.ok) {
        const custData = (await custRes.json()) as any;
        const customerCode = custData?.data?.customer_code;
        if (customerCode) {
          const subRes = await fetch(
            `https://api.paystack.co/subscription?customer=${encodeURIComponent(customerCode)}`,
            { headers: { Authorization: `Bearer ${secretKey}` } }
          );
          if (subRes.ok) {
            const subData = (await subRes.json()) as any;
            const active = Array.isArray(subData?.data)
              ? subData.data.find((s: any) => s.status === 'active' || s.status === 'non-renewing')
              : null;
            if (active) {
              const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
              const exp = active.next_payment_date
                ? new Date(active.next_payment_date).getTime()
                : now + thirtyDaysMs;
              const subId = crypto.randomUUID();
              db.prepare(
                `INSERT INTO subscriptions
                  (id, user_id, email, paystack_customer_code, paystack_subscription_code, paystack_email_token, payment_reference, plan_code, status, amount_kobo, currency, start_date, expiration_date, next_billing_date, last_event, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'NGN', ?, ?, ?, 'restore_verified', ?, ?)`
              ).run(
                subId,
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
              );
              db.prepare(
                `UPDATE user_accounts SET role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'premium' END, has_premium_access = 1, updated_at = ? WHERE uid = ?`
              ).run(now, user.uid);
              existingSub = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(subId) as any;
            }
          }
        }
      }
    } catch (err) {
      console.error('Error verifying customer with Paystack during restore:', err);
    }
  }

  const access = resolveUserAccess(user, adminSessionToken);
  if (access.hasPremiumAccess) {
    return {
      restored: true,
      message: 'Your Premium membership has been restored and activated successfully!',
      access,
    };
  }

  return {
    restored: false,
    message: 'No active Paystack subscription was found for your account. If you were recently charged, please ensure you are signed in with the same Google email address used during checkout.',
    access,
  };
}

