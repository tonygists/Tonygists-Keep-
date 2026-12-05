import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);

let resolvedAuth: ReturnType<typeof getAuth> | null = null;
try {
  resolvedAuth = getAuth(app);
} catch (err) {
  console.error('Firebase Auth initialization warning:', err);
}
export const firebaseAuth = resolvedAuth as ReturnType<typeof getAuth>;

export type FirestoreDbKey = 'android' | 'default';

export interface FirestoreDbHealth {
  status: 'unknown' | 'healthy' | 'unhealthy';
  code?: string;
  checkedAt: number;
}

export const FIREBASE_PROJECT_ID: string = String((firebaseConfig as any).projectId || '');

export const ANDROID_FIRESTORE_DB_ID =
  (firebaseConfig as any).firestoreDatabaseId ||
  'ai-studio-android-keep-88f411c5-3b2b-4137-98b5-d4096028e306';

export const hasConfiguredAndroidDb = Boolean((firebaseConfig as any).firestoreDatabaseId);

export function getDatabaseIdForKey(key: FirestoreDbKey): string {
  return key === 'android' ? ANDROID_FIRESTORE_DB_ID : '(default)';
}

const dbHealth: Record<FirestoreDbKey, FirestoreDbHealth> = {
  android: { status: 'unknown', checkedAt: 0 },
  default: { status: 'unknown', checkedAt: 0 },
};

export function markFirestoreDbHealthy(key: FirestoreDbKey): void {
  dbHealth[key] = { status: 'healthy', checkedAt: Date.now() };
}

export function markFirestoreDbUnhealthy(key: FirestoreDbKey, code?: string): void {
  dbHealth[key] = { status: 'unhealthy', code, checkedAt: Date.now() };
}

export function getFirestoreDbHealth(): Record<FirestoreDbKey, FirestoreDbHealth> {
  return {
    android: { ...dbHealth.android },
    default: { ...dbHealth.default },
  };
}

export function resetFirestoreDbHealth(): void {
  dbHealth.android = { status: 'unknown', checkedAt: 0 };
  dbHealth.default = { status: 'unknown', checkedAt: 0 };
  inFlightHealthProbe = null;
}

function initFirestoreDb(databaseId?: string): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        experimentalAutoDetectLongPolling: true,
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      databaseId
    );
  } catch {
    return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  }
}

// Connect to both the Android Keep named Firestore database and the (default) Firestore database
export const androidDb = initFirestoreDb(ANDROID_FIRESTORE_DB_ID);
export const defaultDb = initFirestoreDb(undefined);
export const db = androidDb;

let inFlightHealthProbe: Promise<Record<FirestoreDbKey, FirestoreDbHealth>> | null = null;

async function probeTargetViaRest(key: FirestoreDbKey, timeoutMs: number): Promise<void> {
  const dbId = getDatabaseIdForKey(key);
  if (typeof fetch !== 'function' || !FIREBASE_PROJECT_ID) {
    const targetDb = key === 'android' ? androidDb : defaultDb;
    try {
      await getDocFromServer(doc(targetDb, 'test', 'connection'));
      markFirestoreDbHealthy(key);
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      if (code === 'permission-denied' || code === 'unauthenticated') {
        markFirestoreDbHealthy(key);
      } else if (
        code === 'not-found' ||
        code === 'failed-precondition' ||
        code === 'unimplemented' ||
        code === 'deadline-exceeded' ||
        code === 'unavailable'
      ) {
        markFirestoreDbUnhealthy(key, code);
      }
    }
    return;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => {
    controller?.abort();
  }, Math.max(400, timeoutMs));

  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIREBASE_PROJECT_ID
    )}/databases/${encodeURIComponent(dbId)}/documents/test/connection`;
    const res = await fetch(url, {
      method: 'GET',
      signal: controller?.signal,
    });
    if (res.status === 200 || res.status === 401 || res.status === 403) {
      markFirestoreDbHealthy(key);
      return;
    }
    if (res.status === 404) {
      const text = await res.text().catch(() => '');
      const lower = text.toLowerCase();
      // Non-existent Firestore database returns 404 mentioning "database" / "does not exist"
      if (lower.includes('database') || !lower.includes('document')) {
        markFirestoreDbUnhealthy(key, 'not-found');
      } else {
        markFirestoreDbHealthy(key);
      }
      return;
    }
    if (res.status >= 500) {
      markFirestoreDbUnhealthy(key, 'unavailable');
    }
  } catch {
    // Do not poison database health on transient offline abort
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Performs a fast REST connectivity check against both Firestore databases so dead/404
 * databases (such as an unprovisioned "(default)" database) are skipped immediately.
 */
export async function ensureFirestoreDbHealthProbed(
  timeoutMs = 2_000
): Promise<Record<FirestoreDbKey, FirestoreDbHealth>> {
  const now = Date.now();
  const current = getFirestoreDbHealth();
  const bothKnownFresh =
    current.android.status !== 'unknown' &&
    current.default.status !== 'unknown' &&
    now - Math.min(current.android.checkedAt, current.default.checkedAt) < 60_000;
  if (bothKnownFresh) {
    return current;
  }
  if (inFlightHealthProbe) {
    return inFlightHealthProbe;
  }

  inFlightHealthProbe = Promise.allSettled([
    probeTargetViaRest('android', timeoutMs),
    probeTargetViaRest('default', timeoutMs),
  ])
    .then(() => {
      const snapshot = getFirestoreDbHealth();
      console.info('[Firestore] Connectivity probe:', snapshot);
      return snapshot;
    })
    .finally(() => {
      inFlightHealthProbe = null;
    });

  return inFlightHealthProbe;
}

if (typeof window !== 'undefined') {
  ensureFirestoreDbHealthProbed(2_000).catch(() => {});
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function signInWithGoogleIdentity(): Promise<User> {
  const result = await signInWithPopup(firebaseAuth, googleProvider);
  return result.user;
}

export async function signOutGoogleIdentity(): Promise<void> {
  try {
    await firebaseSignOut(firebaseAuth);
  } catch {
    // Ignore client sign-out error
  }
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = firebaseAuth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}
