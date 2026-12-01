/**
 * Security Rules Specification Verification Runner (Phase 0 TDD)
 * Validates all 12 "Dirty Dozen" adversarial payloads and legitimate Web/Android
 * sync operations against the exact invariants codified in /firestore.rules.
 */

interface AuthContext {
  uid: string;
  email?: string;
  email_verified?: boolean;
}

type Operation = 'get' | 'list' | 'create' | 'update' | 'delete';

const ALLOWED_NOTE_KEYS = new Set([
  'userId',
  'uid',
  'title',
  'content',
  'body',
  'text',
  'color',
  'isPinned',
  'pinned',
  'isStarred',
  'starred',
  'isFavorite',
  'favorite',
  'isArchived',
  'archived',
  'isInTrash',
  'inTrash',
  'isTrashed',
  'trashed',
  'isDeleted',
  'deleted',
  'permanentlyDeleted',
  'isPermanentlyDeleted',
  'deletedForever',
  'status',
  'trashDeletedAt',
  'deletedAt',
  'labels',
  'checklist',
  'checklistItems',
  'items',
  'imageUris',
  'images',
  'drawingUris',
  'drawings',
  'audioUris',
  'audios',
  'attachments',
  'reminderTime',
  'reminderAt',
  'sourcePlatform',
  'importSource',
  'externalKeepId',
  'importedAt',
  'lastSyncedAt',
  'importedFromEmail',
  'importedMethod',
  'syncVersion',
  'createdAt',
  'updatedAt',
]);

const MUTABLE_NOTE_KEYS = new Set(
  Array.from(ALLOWED_NOTE_KEYS).filter((k) => k !== 'createdAt')
);

function isValidId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

function isTimestampOrEpoch(val: unknown): boolean {
  if (typeof val === 'number') return Number.isFinite(val) && val >= 0;
  if (val && typeof val === 'object' && 'seconds' in (val as any)) return true;
  return false;
}

function isOptStr(data: Record<string, unknown>, field: string, maxLen: number): boolean {
  return !(field in data) || (typeof data[field] === 'string' && (data[field] as string).length <= maxLen);
}

function isOptBool(data: Record<string, unknown>, field: string): boolean {
  return !(field in data) || typeof data[field] === 'boolean';
}

function isOptNum(data: Record<string, unknown>, field: string): boolean {
  return !(field in data) || (typeof data[field] === 'number' && Number.isFinite(data[field] as number));
}

function isOptTsOrNull(data: Record<string, unknown>, field: string): boolean {
  return !(field in data) || data[field] === null || isTimestampOrEpoch(data[field]);
}

function isOptStrArr(data: Record<string, unknown>, field: string, maxLen: number): boolean {
  if (!(field in data)) return true;
  const val = data[field];
  return (
    Array.isArray(val) &&
    val.length <= maxLen &&
    (val.length === 0 || typeof val[0] === 'string')
  );
}

function isOptList(data: Record<string, unknown>, field: string, maxLen: number): boolean {
  return !(field in data) || (Array.isArray(data[field]) && (data[field] as unknown[]).length <= maxLen);
}

function isAdminAuth(auth: AuthContext | null, adminsSet: Set<string>): boolean {
  if (!auth || auth.email_verified !== true) return false;
  return auth.email === 'tonygists@gmail.com' || adminsSet.has(auth.uid);
}

function isValidNote(data: Record<string, unknown>, userId: string): boolean {
  const keys = Object.keys(data);
  if (!keys.every((k) => ALLOWED_NOTE_KEYS.has(k))) return false;
  const hasUidMatch =
    (typeof data.userId === 'string' && data.userId === userId) ||
    (typeof data.uid === 'string' && data.uid === userId);
  if (!hasUidMatch) return false;
  if ('userId' in data && (typeof data.userId !== 'string' || data.userId.length > 128 || data.userId !== userId)) {
    return false;
  }
  if ('uid' in data && (typeof data.uid !== 'string' || data.uid.length > 128 || data.uid !== userId)) {
    return false;
  }
  return (
    isOptStr(data, 'title', 5000) &&
    isOptStr(data, 'content', 200000) &&
    isOptStr(data, 'body', 200000) &&
    isOptStr(data, 'text', 200000) &&
    isOptStr(data, 'color', 32) &&
    isOptStr(data, 'status', 32) &&
    isOptStr(data, 'sourcePlatform', 32) &&
    isOptStr(data, 'importSource', 64) &&
    isOptStr(data, 'externalKeepId', 512) &&
    isOptStr(data, 'importedFromEmail', 320) &&
    isOptStr(data, 'importedMethod', 64) &&
    isOptBool(data, 'isPinned') &&
    isOptBool(data, 'pinned') &&
    isOptBool(data, 'isStarred') &&
    isOptBool(data, 'starred') &&
    isOptBool(data, 'isFavorite') &&
    isOptBool(data, 'favorite') &&
    isOptBool(data, 'isArchived') &&
    isOptBool(data, 'archived') &&
    isOptBool(data, 'isInTrash') &&
    isOptBool(data, 'inTrash') &&
    isOptBool(data, 'isTrashed') &&
    isOptBool(data, 'trashed') &&
    isOptBool(data, 'isDeleted') &&
    isOptBool(data, 'deleted') &&
    isOptBool(data, 'permanentlyDeleted') &&
    isOptBool(data, 'isPermanentlyDeleted') &&
    isOptBool(data, 'deletedForever') &&
    isOptStrArr(data, 'labels', 50) &&
    isOptList(data, 'checklist', 500) &&
    isOptList(data, 'checklistItems', 500) &&
    isOptList(data, 'items', 500) &&
    isOptStrArr(data, 'imageUris', 50) &&
    isOptStrArr(data, 'images', 50) &&
    isOptStrArr(data, 'drawingUris', 50) &&
    isOptStrArr(data, 'drawings', 50) &&
    isOptStrArr(data, 'audioUris', 50) &&
    isOptStrArr(data, 'audios', 50) &&
    isOptList(data, 'attachments', 50) &&
    isOptTsOrNull(data, 'reminderTime') &&
    isOptTsOrNull(data, 'reminderAt') &&
    isOptTsOrNull(data, 'trashDeletedAt') &&
    isOptTsOrNull(data, 'deletedAt') &&
    isOptNum(data, 'importedAt') &&
    isOptNum(data, 'lastSyncedAt') &&
    isOptNum(data, 'syncVersion') &&
    isOptTsOrNull(data, 'createdAt') &&
    isOptTsOrNull(data, 'updatedAt')
  );
}

function affectedKeys(existing: Record<string, unknown>, incoming: Record<string, unknown>): string[] {
  const all = new Set([...Object.keys(existing), ...Object.keys(incoming)]);
  const changed: string[] = [];
  for (const k of all) {
    if (JSON.stringify(existing[k]) !== JSON.stringify(incoming[k])) {
      changed.push(k);
    }
  }
  return changed;
}

function evaluateRule(params: {
  path: string;
  op: Operation;
  auth: AuthContext | null;
  incoming?: Record<string, unknown>;
  existing?: Record<string, unknown>;
  admins?: Set<string>;
}): boolean {
  const { path, op, auth, incoming, existing, admins = new Set() } = params;
  const parts = path.split('/').filter(Boolean);
  const isOwner = (uid: string) => Boolean(auth && auth.uid === uid);
  const isVerifiedOwner = (uid: string) => Boolean(auth && auth.uid === uid && auth.email_verified === true);
  const isAdmin = isAdminAuth(auth, admins);

  // /users/{userId}/notes or /users/{userId}/notes/{noteId}
  if (parts[0] === 'users' && parts[2] === 'notes') {
    const userId = parts[1];
    const noteId = parts[3] || '';
    if (op === 'list') return isValidId(userId) && isOwner(userId);
    if (!isValidId(userId) || !isValidId(noteId)) return false;
    if (op === 'get') return isOwner(userId) || isAdmin;
    if (op === 'delete') return isVerifiedOwner(userId) || isAdmin;
    if (op === 'create' && incoming) {
      return isVerifiedOwner(userId) && isValidNote(incoming, userId);
    }
    if (op === 'update' && incoming && existing) {
      const merged = { ...existing, ...incoming };
      if (!((isVerifiedOwner(userId) || isAdmin) && isValidNote(merged, userId))) return false;
      if (isAdmin) return true;
      const immutableOk =
        (!('userId' in existing) || merged.userId === existing.userId) &&
        (!('uid' in existing) || merged.uid === existing.uid) &&
        (!('createdAt' in existing) || JSON.stringify(merged.createdAt) === JSON.stringify(existing.createdAt));
      const changed = affectedKeys(existing, merged);
      return immutableOk && changed.every((k) => MUTABLE_NOTE_KEYS.has(k));
    }
    return false;
  }

  // /users/{userId}/noteTombstones/{noteId}
  if (parts[0] === 'users' && parts[2] === 'noteTombstones') {
    const userId = parts[1];
    const noteId = parts[3] || '';
    if (op === 'list') return isValidId(userId) && isOwner(userId);
    if (!isValidId(userId) || !isValidId(noteId)) return false;
    if (op === 'get') return isOwner(userId) || isAdmin;
    if (op === 'delete') return isVerifiedOwner(userId) || isAdmin;
    if ((op === 'create' || op === 'update') && incoming) {
      const merged = op === 'update' && existing ? { ...existing, ...incoming } : incoming;
      const allowedKeys = new Set([
        'noteId',
        'userId',
        'deletedAt',
        'deletedAtMs',
        'deletedByPlatform',
        'externalKeepId',
        'noteUpdatedAt',
        'updatedAt',
      ]);
      const valid =
        Object.keys(merged).every((k) => allowedKeys.has(k)) &&
        merged.noteId === noteId &&
        merged.userId === userId &&
        typeof merged.deletedAtMs === 'number' &&
        merged.deletedAtMs >= 0 &&
        (merged.deletedByPlatform === 'web' || merged.deletedByPlatform === 'android');
      return isVerifiedOwner(userId) && valid;
    }
    return false;
  }

  // /users/{userId}/adminAccess/{docId} & /users/{userId}/subscription/{docId}
  if (parts[0] === 'users' && (parts[2] === 'adminAccess' || parts[2] === 'subscription')) {
    const userId = parts[1];
    const docId = parts[3] || '';
    if (op === 'list') return false;
    if (!isValidId(userId) || !isValidId(docId)) return false;
    if (op === 'get') return isOwner(userId) || isAdmin;
    return isAdmin;
  }

  return false;
}

function assertDenied(name: string, allowed: boolean) {
  if (allowed) {
    throw new Error(`SECURITY FAILURE: Expected PERMISSION_DENIED for [${name}], but rule ALLOWED it.`);
  }
}

function assertAllowed(name: string, allowed: boolean) {
  if (!allowed) {
    throw new Error(`FUNCTIONAL FAILURE: Expected ALLOW for [${name}], but rule DENIED it.`);
  }
}

export function runSecurityRulesTestSuite(): void {
  const userA: AuthContext = { uid: 'userA_google_uid', email: 'userA@gmail.com', email_verified: true };
  const userB: AuthContext = { uid: 'userB_google_uid', email: 'userB@gmail.com', email_verified: true };
  const unverifiedA: AuthContext = { uid: 'userA_google_uid', email: 'userA@gmail.com', email_verified: false };

  // Dirty Dozen Adversarial Tests
  assertDenied('1. Unauthenticated read', evaluateRule({ path: '/users/userA_google_uid/notes/note1', op: 'get', auth: null }));
  assertDenied('2. Cross-UID note read', evaluateRule({ path: '/users/userA_google_uid/notes/note1', op: 'get', auth: userB }));
  assertDenied('3. Cross-UID note list scrape', evaluateRule({ path: '/users/userA_google_uid/notes', op: 'list', auth: userB }));
  assertDenied(
    '4. Cross-UID note create injection',
    evaluateRule({
      path: '/users/userB_google_uid/notes/noteX',
      op: 'create',
      auth: userA,
      incoming: { userId: 'userA_google_uid', title: 'pwn' },
    })
  );
  assertDenied(
    '5. Owner spoofing inside own path',
    evaluateRule({
      path: '/users/userA_google_uid/notes/note1',
      op: 'create',
      auth: userA,
      incoming: { userId: 'userB_google_uid', title: 'spoof' },
    })
  );
  assertDenied(
    '6. Shadow ghost field injection',
    evaluateRule({
      path: '/users/userA_google_uid/notes/note1',
      op: 'create',
      auth: userA,
      incoming: { userId: 'userA_google_uid', isVerified: true, role: 'admin' },
    })
  );
  assertDenied(
    '7. Unverified email bypass',
    evaluateRule({
      path: '/users/userA_google_uid/notes/note1',
      op: 'create',
      auth: unverifiedA,
      incoming: { userId: 'userA_google_uid', title: 'unverified' },
    })
  );
  assertDenied(
    '8. Immutable createdAt / userId tamper',
    evaluateRule({
      path: '/users/userA_google_uid/notes/note1',
      op: 'update',
      auth: userA,
      existing: { userId: 'userA_google_uid', title: 'orig', createdAt: 1000 },
      incoming: { title: 'edited', createdAt: 2000 },
    })
  );
  assertDenied(
    '9. Resource exhaustion oversized title/content/labels',
    evaluateRule({
      path: '/users/userA_google_uid/notes/note1',
      op: 'create',
      auth: userA,
      incoming: { userId: 'userA_google_uid', title: 'x'.repeat(6000) },
    })
  );
  assertDenied(
    '10. Document ID path poisoning',
    evaluateRule({
      path: '/users/userA_google_uid/notes/bad.id..$1',
      op: 'create',
      auth: userA,
      incoming: { userId: 'userA_google_uid', title: 'bad path' },
    })
  );
  assertDenied(
    '11. Client-side adminAccess self-grant',
    evaluateRule({
      path: '/users/userA_google_uid/adminAccess/current',
      op: 'create',
      auth: userA,
      incoming: { uid: 'userA_google_uid', unlocked: true },
    })
  );
  assertDenied(
    '12. Cross-user tombstone forgery',
    evaluateRule({
      path: '/users/userB_google_uid/noteTombstones/note1',
      op: 'create',
      auth: userA,
      incoming: { noteId: 'note1', userId: 'userA_google_uid', deletedAtMs: 999999, deletedByPlatform: 'web' },
    })
  );

  // Legitimate Bidirectional Web & Android Operations (Universal for Any User)
  assertAllowed(
    'Legit User B list own notes',
    evaluateRule({ path: '/users/userB_google_uid/notes', op: 'list', auth: userB })
  );
  assertAllowed(
    'Legit User B create starred note on web',
    evaluateRule({
      path: '/users/userB_google_uid/notes/note_123',
      op: 'create',
      auth: userB,
      incoming: {
        userId: 'userB_google_uid',
        title: 'Universal Note',
        content: 'Sync test',
        isStarred: true,
        starred: true,
        sourcePlatform: 'web',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      },
    })
  );
  assertAllowed(
    'Legit User B web update on Android-created doc missing userId',
    evaluateRule({
      path: '/users/userB_google_uid/notes/android_note_1',
      op: 'update',
      auth: userB,
      existing: { uid: 'userB_google_uid', title: 'From Android', createdAt: 1700000000000 },
      incoming: { userId: 'userB_google_uid', title: 'Edited on Web', updatedAt: 1700000005000 },
    })
  );
  assertAllowed(
    'Legit User B delete note + create tombstone',
    evaluateRule({ path: '/users/userB_google_uid/notes/note_123', op: 'delete', auth: userB }) &&
      evaluateRule({
        path: '/users/userB_google_uid/noteTombstones/note_123',
        op: 'create',
        auth: userB,
        incoming: {
          noteId: 'note_123',
          userId: 'userB_google_uid',
          deletedAtMs: 1700000010000,
          deletedByPlatform: 'web',
        },
      })
  );
}

runSecurityRulesTestSuite();
console.log('PASS: All 12 Dirty Dozen security rule tests + universal Web/Android sync tests passed.');
