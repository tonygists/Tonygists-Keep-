# Tonygists Keep — Architecture & Cloudflare Deployment Guide

## 1. Unified Firebase Auth & Cloud Firestore
Both the **Tonygists Keep Android application** and the **Tonygists Keep Web companion** connect to the same Firebase project and Cloud Firestore database configured in `firebase-applet-config.json`:

- **Firebase Project**: `gen-lang-client-0985958594`
- **Firestore Database ID**: `ai-studio-android-keep-88f411c5-3b2b-4137-98b5-d4096028e306`
- **Primary Notes Collection**: `/users/{uid}/notes/{noteId}`
- **Authentication**: Firebase Authentication with Google Sign-In (`GoogleAuthProvider`), keeping notes, checklists, labels, reminders, pins, archive, and trash synchronized in real time.

## 2. Cloudflare D1, R2 & Workers Setup (GitHub → Cloudflare)
The project includes `wrangler.toml`, `worker/index.ts`, and SQL migrations in `migrations/`:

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
   - `migrations/0003_attachments_sync_cleanup.sql`: two-way `cloud_notes`, rich `note_attachments` metadata (`users/{userId}/notes/{noteId}/attachments/{attachmentId}`), durable `r2_cleanup_queue`, and `r2_cleanup_audit` verification logs.
4. **Set Worker Secrets** (recommended):
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put MEDIA_SIGNING_SECRET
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
