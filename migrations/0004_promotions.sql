-- Tonygists Keep Homepage Promotions Schema (SQLite & Cloudflare D1)

CREATE TABLE IF NOT EXISTS homepage_promotions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!',
  description TEXT NOT NULL DEFAULT 'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.',
  button_text TEXT NOT NULL DEFAULT 'DOWNLOAD NOW',
  download_url TEXT NOT NULL DEFAULT 'https://appstore.tonygists.name.ng/app/keep',
  banner_image_url TEXT NOT NULL DEFAULT '',
  badge_text TEXT NOT NULL DEFAULT 'OFFICIAL ANDROID APP',
  is_active INTEGER NOT NULL DEFAULT 1,
  clicks_count INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO homepage_promotions (
  id, title, description, button_text, download_url, banner_image_url, badge_text, is_active, clicks_count, updated_by, updated_at
) VALUES (
  'active',
  'DOWNLOAD TONY GISTS KEEP ANDROID APP TODAY!',
  'Take TonyGists with you everywhere. Enjoy a better and more convenient mobile experience.',
  'DOWNLOAD NOW',
  'https://appstore.tonygists.name.ng/app/keep',
  '',
  'OFFICIAL ANDROID APP',
  1,
  0,
  'tonygists@gmail.com',
  1773728000000
);
