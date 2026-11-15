# Tonygists Keep — Deployment & Architecture Guide

Tonygists Keep supports **both**:
1. **Google AI Studio Companion Runtime** (Express + SQLite + shared Cloud Firestore with Tonygists Keep Android).
2. **Cloudflare Workers + D1 + R2 Production Deployment** (`Google AI Studio → GitHub → Cloudflare`) with zero Firebase/Firestore runtime dependency required on Cloudflare.

---

## 1. Google AI Studio → GitHub → Cloudflare Deployment Workflow

### Step 1: Push to GitHub
Commit and push this repository from AI Studio / local workspace to your GitHub repository.

### Step 2: Create Cloudflare D1 Database & R2 Bucket
Run via Cloudflare Dashboard or Wrangler CLI:

```bash
# 1. Authenticate Wrangler with your Cloudflare account
npx wrangler login

# 2. Create Cloudflare D1 database
npx wrangler d1 create tonygists-keep-db

# 3. Copy the returned database_id into wrangler.toml under [[d1_databases]]

# 4. Apply SQL migrations (0001_initial.sql + 0002_keep_sync_and_cloudflare.sql)
npx wrangler d1 migrations apply tonygists-keep-db --remote

# 5. Create Cloudflare R2 bucket for images, drawings, and audio memos
npx wrangler r2 bucket create tonygists-keep-media
```

### Step 3: Configure Optional Worker Secrets in Cloudflare
Set only what you use via Cloudflare Dashboard (`Workers & Pages → Settings → Variables and Secrets`) or Wrangler (never commit secrets into Git):

```bash
npx wrangler secret put MEDIA_SIGNING_KEY
npx wrangler secret put GEMINI_API_KEY       # Optional: only if enabling AI note translation
```

### Step 4: Build Frontend & Deploy Worker
```bash
npm install
npm run build
npx wrangler deploy
```

### Automatic Background Cron Triggers
`wrangler.toml` enables Cloudflare Cron Triggers:
- `[triggers] crons = ["*/15 * * * *"]`
- Executes the `scheduled()` handler in `worker/index.ts` every 15 minutes to check pending outbound sync queues and record scheduled status logs in D1 (`sync_logs`).

---

## 2. Database Tables (`migrations/0001_initial.sql` & `0002_keep_sync_and_cloudflare.sql`)
Compatible with both `better-sqlite3` (AI Studio Node.js) and **Cloudflare D1**:
- `users`, `user_preferences`, `device_sessions`
- `notes`, `note_attachments`, `media_objects`, `checklist_items`, `labels`, `note_labels`, `shared_notes`
- `google_connections`, `google_keep_mappings`, `sync_queue`, `sync_logs`, `conflict_records`, `import_history`

---

## 3. Google Keep API vs. Google Takeout Behavior
- **Official Google Keep API (`keep.googleapis.com/v1`)**: Restricted by Google to eligible **Google Workspace Enterprise** accounts. Supports `notes.list`, `notes.get`, `notes.create`, `notes.delete`, and `media.download` (Google Keep API v1 has no `PATCH` update endpoint).
- **Consumer `@gmail.com` Accounts**: Automatically detected as ineligible for the Enterprise Keep API and routed smoothly to **Import Keep Backup (Google Takeout)** (`.zip` or `.json`), which imports titles, note text, checked/unchecked checklists, labels, colors, pins, archives, timestamps, and attachments with full duplicate prevention.
- **Polling & Cron Synchronization**: Sync uses explicit scheduled polling / Cloudflare Cron triggers (no fake Google Keep webhooks). Simultaneous edits on both sides create recoverable `conflict_records` so users can choose Tonygists Keep, Google Keep, or Keep Both Copies.
