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

export const hasConfiguredAndroidDb = Boolean(
  (firebaseConfig as any).firestoreDatabaseId &&
    typeof (firebaseConfig as any).firestoreDatabaseId === 'string' &&
    (firebaseConfig as any).firestoreDatabaseId.trim().length > 0
);

export const ANDROID_FIRESTORE_DB_ID = hasConfiguredAndroidDb
  ? String((firebaseConfig as any).firestoreDatabaseId).trim()
  : '';

const dbHealth: Record<FirestoreDbKey, FirestoreDbHealth> = {
  android: hasConfiguredAndroidDb
    ? { status: 'unknown', checkedAt: 0 }
    : { status: 'unhealthy', code: 'not-configured', checkedAt: Date.now() },
  default: { status: 'healthy', checkedAt: Date.now() },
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
  dbHealth.android = hasConfiguredAndroidDb
    ? { status: 'unknown', checkedAt: 0 }
    : { status: 'unhealthy', code: 'not-configured', checkedAt: Date.now() };
  dbHealth.default = { status: 'healthy', checkedAt: Date.now() };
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

// Connect to the (default) Firestore database, and only instantiate named androidDb if configured in project
export const defaultDb = initFirestoreDb(undefined);
export const androidDb = hasConfiguredAndroidDb
  ? initFirestoreDb(ANDROID_FIRESTORE_DB_ID)
  : defaultDb;
export const db = defaultDb;

// Validate Firestore connectivity on boot (non-blocking) and record DB health for fast failover
async function testFirestoreConnection() {
  const probeTarget = async (key: FirestoreDbKey, targetDb: Firestore) => {
    try {
      await getDocFromServer(doc(targetDb, 'test', 'connection'));
      markFirestoreDbHealthy(key);
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      const msg = String(err?.message || '').toLowerCase();
      // permission-denied proves the Firestore database endpoint exists and enforced security rules
      if (code === 'permission-denied' || code === 'unauthenticated') {
        markFirestoreDbHealthy(key);
      } else if (
        code === 'not-found' ||
        code === 'failed-precondition' ||
        code === 'unimplemented' ||
        code === 'deadline-exceeded' ||
        code === 'unavailable' ||
        msg.includes('not_found') ||
        msg.includes('database')
      ) {
        markFirestoreDbUnhealthy(key, code || 'not-found');
      }
    }
  };

  try {
    const probes = [probeTarget('default', defaultDb)];
    if (hasConfiguredAndroidDb && androidDb !== defaultDb) {
      probes.push(probeTarget('android', androidDb));
    }
    await Promise.allSettled(probes);
    console.info('[Firestore] Connectivity probe:', getFirestoreDbHealth());
  } catch {
    // Non-blocking connectivity check
  }
}
if (typeof window !== 'undefined') {
  testFirestoreConnection();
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
