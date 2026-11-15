# Tonygists Keep — Android & Web Companion Architecture

## 1. Unified Firebase Auth & Cloud Firestore
Both the **Tonygists Keep Android application** and the **Tonygists Keep Web companion** connect to the exact same Firebase project and Cloud Firestore database configured in `firebase-applet-config.json`:

- **Firebase Project**: `gen-lang-client-0985958594`
- **Firestore Database ID**: `ai-studio-android-keep-88f411c5-3b2b-4137-98b5-d4096028e306`
- **Primary Notes Collection**: `/users/{uid}/notes/{noteId}`
- **Authentication**: Firebase Authentication with Google Sign-In (`GoogleAuthProvider`), producing the exact same `uid` across Android and Web so every note, checklist, label, reminder, pin, archive, and trash state stays synchronized in real time.

## 2. Environment Variables
The runtime automatically injects `GEMINI_API_KEY` (for server-side note translation via `POST /api/translate`) and `APP_URL` (public HTTPS origin for cross-platform attachment URLs). No manual OAuth, session, or encryption secrets need to be configured.

## 3. Cloud Attachment Storage & Note Sharing
- Uploaded images, drawings, and audio memos are authenticated via the user's Firebase ID Token (`Authorization: Bearer <token>`), stored by the Express companion backend, and served over HTTPS URLs (`${APP_URL}/api/media/...`) signed with HMAC-SHA256 so both browsers and the Android app (`Coil` / `MediaPlayer`) can load them securely.
- Companion metadata (Web UI preferences, custom labels, media index, and shared note links) is stored in `data/tonygists-keep.db` (compatible with SQLite and Cloudflare D1).
