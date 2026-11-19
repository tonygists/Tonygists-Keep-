# Tonygists Keep — Architecture & Cloudflare Deployment Guide

## 1. Unified Firebase Auth & Cloud Firestore
Both the **Tonygists Keep Android application** and the **Tonygists Keep Web companion** connect to the same Firebase project and Cloud Firestore database configured in `firebase-applet-config.json`:

- **Firebase Project**: `gen-lang-client-0985958594`
- **Firestore Database ID**: `ai-studio-android-keep-88f411c5-3b2b-4137-98b5-d4096028e306`
- **Primary Notes Collection**: `/users/{uid}/notes/{noteId}`
- **Authentication**: Firebase Authentication with Google Sign-In (`GoogleAuthProvider`), keeping notes, checklists, labels, reminders, pins, archive, and trash synchronized in real time.

## 2. Cloudflare Deployment (Pages Functions OR Workers + Static Assets)

### Option A: Cloudflare Pages (`keep.tonygists.name.ng` / `tonygists-keep.pages.dev`)
Because `keep.tonygists.name.ng` is hosted on Cloudflare Pages, `/functions/api/[[path]].ts` and `public/_routes.json` (`include: ["/api/*"]`) route all `/api/*` requests to the server-side Cloudflare handler:

1. **Build settings** (Cloudflare Pages Dashboard → Settings → Builds & deployments):
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
2. **Required Bindings** (Cloudflare Pages Dashboard → Settings → Functions):
   - **D1 database binding**: Variable name `DB` → Database `tonygists-keep-db`
   - **R2 bucket binding**: Variable name `APK_BUCKET` → Bucket `tonygists-keep-storage`
3. **Required Environment Variables / Secrets** (Cloudflare Pages Dashboard → Settings → Environment variables, Production & Preview):
   - `GEMINI_API_KEY` *(Secret / Encrypted)* — enables primary Gemini translation (`gemini-4-hydrogen`); when omitted, `/api/translate` uses the server-side MyMemory machine translation fallback.
   - `R2_PUBLIC_URL` *(Plaintext)* — `https://download.tonygists.name.ng`
   - *(If using Paystack billing)*: `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY`
4. **Apply D1 Migrations**:
   ```bash
   npx wrangler d1 migrations apply tonygists-keep-db --remote
   ```
5. **Deploy**: Push to your connected Git branch or run:
   ```bash
   npm run build && npx wrangler pages deploy dist --project-name=tonygists-keep
   ```

### Option B: Cloudflare Workers with Static Assets (`wrangler.toml`)
The project also includes `wrangler.toml` and `worker/index.ts`:

1. **Create D1 Database & R2 Bucket** (one-time in Cloudflare):
   ```bash
   npx wrangler d1 create tonygists-keep-db
   npx wrangler r2 bucket create tonygists-keep-storage
   ```
2. **Update `wrangler.toml`**:
   - Set `database_id` under `[[d1_databases]]` to the ID returned by `wrangler d1 create`.
3. **Run D1 Migrations**:
   ```bash
   npx wrangler d1 migrations apply tonygists-keep-db --remote
   ```
   This applies:
   - `migrations/0001_initial.sql`: user preferences, legacy media index, and shared notes.
   - `migrations/0002_android_downloads.sql`: Android APK configuration, release history, and deduplicated download analytics events.
   - `migrations/0003_attachments_sync_cleanup.sql`: two-way `cloud_notes`, rich `note_attachments` metadata, durable `r2_cleanup_queue`, and `r2_cleanup_audit` verification logs.
   - `migrations/0004_promotions.sql`: homepage announcement/promotion banner configuration.
   - `migrations/0005_premium_r2_billing.sql`: subscriptions, user accounts, admin sessions, and `attachment_public_urls`.
4. **Set Worker Secret**:
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   ```
5. **Deploy**:
   ```bash
   npm run build && npx wrangler deploy
   ```
   Cloudflare Cron (`*/5 * * * *`) automatically retries and verifies any deferred R2 attachment deletions in `r2_cleanup_queue`.

## 3. Administrator Android Download Management
- Protected server-side by verified Firebase ID Token matching `tonygists@gmail.com`.
- Supports **HTTPS Download URL** mode and **Direct APK Upload** mode (stored in Cloudflare R2 / persistent storage, streamed with `application/vnd.android.package-archive`, `Content-Disposition`, and HTTP `Range` support).
- Public homepage automatically fetches `GET /api/android-app` (`Cache-Control: no-store`) and displays or hides the download card based on the active configuration.
