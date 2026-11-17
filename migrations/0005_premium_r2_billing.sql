-- Tonygists Keep v5: Users Access Tiers, Paystack Subscriptions, Admin PIN Sessions, Audit Logs & R2 Public URLs

CREATE TABLE IF NOT EXISTS user_accounts (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'free' CHECK (role IN ('free', 'premium', 'admin')),
  has_premium_access INTEGER NOT NULL DEFAULT 0,
  admin_pin_verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_accounts_email ON user_accounts (email);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  paystack_customer_code TEXT NOT NULL DEFAULT '',
  paystack_subscription_code TEXT NOT NULL DEFAULT '',
  paystack_email_token TEXT NOT NULL DEFAULT '',
  payment_reference TEXT NOT NULL DEFAULT '',
  plan_code TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('pending', 'inactive', 'active', 'non_renewing', 'cancelled', 'expired', 'failed')),
  amount_kobo INTEGER NOT NULL DEFAULT 100000,
  currency TEXT NOT NULL DEFAULT 'NGN',
  start_date INTEGER,
  expiration_date INTEGER,
  next_billing_date INTEGER,
  last_event TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_subscriptions_ref ON subscriptions (payment_reference);
CREATE INDEX IF NOT EXISTS idx_subscriptions_code ON subscriptions (paystack_subscription_code);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  pin_slot TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions (user_id, is_active, expires_at);

CREATE TABLE IF NOT EXISTS admin_auth_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  success INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_auth_logs_created ON admin_auth_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS admin_pin_attempts (
  attempt_key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS attachment_public_urls (
  attachment_id TEXT PRIMARY KEY,
  r2_object_key TEXT NOT NULL,
  public_url TEXT NOT NULL,
  r2_verified INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
