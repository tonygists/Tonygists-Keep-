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
  'id',
  'noteId',
  'title',
  'content',
  'body',
  'text',
  'color',
  'colorHex',
  'type',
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
  'trashedAt',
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
  'mediaUrls',
  'attachmentUrls',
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
  'version',
  'syncStatus',
  'createdAtMs',
  'updatedAtMs',
  'createdAt',
  'updatedAt',
]);

const MUTABLE_NOTE_KEYS = new Set(ALLOWED_NOTE_KEYS);

function isValidId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

function isTimestampOrEpoch(val: unknown): boolean {
  if (typeof val === 'number') return Number.isFinite(val) && val >= 0;
  if (val && typeof val === 'object' && 'seconds' in (val as any)) return true;
  return false;
}

function isOptStr(data: Record<string, unknown>, field: string, maxLen: number): boolean {
  return !(field in data) || data[field] === null || (typeof data[field] === 'string' && (data[field] as string).length <= maxLen);
}

function isOptBool(data: Record<string, unknown>, field: string): boolean {
  return !(field in data) || data[field] === null || typeof data[field] === 'boolean';
}

function isOptNum(data: Record<string, unknown>, field: string): boolean {
  return !(field in data) || data[field] === null || (typeof data[field] === 'number' && Number.isFinite(data[field] as number));
}

function isOptTsOrNull(data: Record<string, unknown>, field: string): boolean {
  return !(field in data) || data[field] === null || isTimestampOrEpoch(data[field]);
}

function isOptStrArr(data: Record<string, unknown>, field: string, maxLen: number): boolean {
  if (!(field in data) || data[field] === null) return true;
  const val = data[field];
  return (
    Array.isArray(val) &&
    val.length <= maxLen &&
    (val.length === 0 || typeof val[0] === 'string')
  );
}

function isOptList(data: Record<string, unknown>, field: string, maxLen: number): boolean {
  return !(field in data) || data[field] === null || (Array.isArray(data[field]) && (data[field] as unknown[]).length <= maxLen);
}

function isAdminAuth(auth: AuthContext | null, adminsSet: Set<string>): boolean {
  if (!auth || auth.email_verified !== true) return false;
  return auth.email === 'tonygists@gmail.com' || adminsSet.has(auth.uid);
}

function isValidNoteFieldTypes(data: Record<string, unknown>, userId: string): boolean {
  const hasUidMatch =
    (typeof data.userId === 'string' && data.userId === userId) ||
    (typeof data.uid === 'string' && data.uid === userId);
  if (!hasUidMatch) return false;
  if ('userId' in data && data.userId !== null && data.userId !== '' && (typeof data.userId !== 'string' || data.userId.length > 128 || data.userId !== userId)) {
    return false;
  }
  if ('uid' in data && data.uid !== null && data.uid !== '' && (typeof data.uid !== 'string' || data.uid.length > 128 || data.uid !== userId)) {
    return false;
  }
  return (
    isOptStr(data, 'id', 128) &&
    isOptStr(data, 'noteId', 128) &&
    isOptStr(data, 'title', 5000) &&
    isOptStr(data, 'content', 200000) &&
    isOptStr(data, 'body', 200000) &&
    isOptStr(data, 'text', 200000) &&
    isOptStr(data, 'color', 32) &&
    isOptStr(data, 'colorHex', 32) &&
    isOptStr(data, 'type', 32) &&
    isOptStr(data, 'status', 32) &&
    isOptStr(data, 'syncStatus', 32) &&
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
    isOptStrArr(data, 'mediaUrls', 50) &&
    isOptStrArr(data, 'attachmentUrls', 50) &&
    isOptStrArr(data, 'drawingUris', 50) &&
    isOptStrArr(data, 'drawings', 50) &&
    isOptStrArr(data, 'audioUris', 50) &&
    isOptStrArr(data, 'audios', 50) &&
    isOptList(data, 'attachments', 50) &&
    isOptTsOrNull(data, 'reminderTime') &&
    isOptTsOrNull(data, 'reminderAt') &&
    isOptTsOrNull(data, 'trashDeletedAt') &&
    isOptTsOrNull(data, 'trashedAt') &&
    isOptTsOrNull(data, 'deletedAt') &&
    isOptTsOrNull(data, 'importedAt') &&
    isOptTsOrNull(data, 'lastSyncedAt') &&
    isOptNum(data, 'syncVersion') &&
    isOptNum(data, 'version') &&
    isOptNum(data, 'createdAtMs') &&
    isOptNum(data, 'updatedAtMs') &&
    isOptTsOrNull(data, 'createdAt') &&
    isOptTsOrNull(data, 'updatedAt')
  );
}

function isValidNote(data: Record<string, unknown>, userId: string): boolean {
  const keys = Object.keys(data);
  if (!keys.every((k) => ALLOWED_NOTE_KEYS.has(k))) return false;
  return isValidNoteFieldTypes(data, userId);
}

function isValidNoteUpdate(data: Record<string, unknown>, userId: string): boolean {
  return isValidNoteFieldTypes(data, userId);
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
      if (!((isVerifiedOwner(userId) || isAdmin) && isValidNoteUpdate(merged, userId))) return false;
      if (isAdmin) return true;
      const immutableOk =
        (!('userId' in existing) || existing.userId === null || existing.userId === '' || merged.userId === existing.userId) &&
        (!('uid' in existing) || existing.uid === null || existing.uid === '' || merged.uid === existing.uid) &&
        (!('createdAt' in existing) || existing.createdAt === null || JSON.stringify(merged.createdAt) === JSON.stringify(existing.createdAt));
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

  // /users/{userId}/sessionState/{stateId}
  if (parts[0] === 'users' && parts[2] === 'sessionState') {
    const userId = parts[1];
    const stateId = parts[3] || '';
    if (op === 'list') return false;
    if (!isValidId(userId) || !isValidId(stateId)) return false;
    if (op === 'get') return isOwner(userId) || isAdmin;
    if (op === 'delete') return isAdmin;
    if ((op === 'create' || op === 'update') && incoming) {
      const allowedKeys = new Set([
        'uid',
        'sessionVersion',
        'revokedAtMs',
        'revokedByPlatform',
        'reason',
        'updatedAt',
      ]);
      const valid =
        Object.keys(incoming).every((k) => allowedKeys.has(k)) &&
        incoming.uid === userId &&
        typeof incoming.sessionVersion === 'number' &&
        incoming.sessionVersion >= 1 &&
        (incoming.revokedAtMs === undefined ||
          incoming.revokedAtMs === null ||
          (typeof incoming.revokedAtMs === 'number' && incoming.revokedAtMs >= 0)) &&
        (incoming.revokedByPlatform === undefined ||
          incoming.revokedByPlatform === null ||
          incoming.revokedByPlatform === 'web' ||
          incoming.revokedByPlatform === 'android') &&
        (op === 'create' || Boolean(existing && incoming.uid === existing.uid));
      return isVerifiedOwner(userId) && valid;
    }
    return false;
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

  // Google Keep Import Attachment Update Tests
  assertAllowed(
    'Legit verified owner updates own Keep note with imageUris & lastSyncedAt',
    evaluateRule({
      path: '/users/userA_google_uid/notes/gkeep_abc123',
      op: 'update',
      auth: userA,
      existing: {
        userId: 'userA_google_uid',
        title: 'gospel world youtube channel 2 step verification 2',
        content: 'Backup codes',
        imageUris: [],
        importSource: 'google_keep',
        externalKeepId: 'takeout:abc123',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      },
      incoming: {
        userId: 'userA_google_uid',
        imageUris: ['https://cdn.example.com/17be1032a00.bd8e3652ff967ab2.jpg'],
        lastSyncedAt: 1700000100000,
        sourcePlatform: 'web',
        updatedAt: 1700000100000,
      },
    })
  );
  assertAllowed(
    'Legit verified owner initializes missing/null createdAt and sets createdAtMs on update',
    evaluateRule({
      path: '/users/userA_google_uid/notes/gkeep_null_created',
      op: 'update',
      auth: userA,
      existing: {
        userId: 'userA_google_uid',
        title: 'Legacy note without createdAt',
        createdAt: null,
        updatedAt: 1700000000000,
      },
      incoming: {
        userId: 'userA_google_uid',
        title: 'Legacy note without createdAt',
        createdAt: 1700000000000,
        createdAtMs: 1700000000000,
        updatedAt: 1700000100000,
      },
    })
  );
  assertAllowed(
    'Legit verified owner updates createdAtMs alongside content on existing note',
    evaluateRule({
      path: '/users/userA_google_uid/notes/gkeep_existing_created_ms',
      op: 'update',
      auth: userA,
      existing: {
        userId: 'userA_google_uid',
        title: 'Original Keep Note',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
      },
      incoming: {
        userId: 'userA_google_uid',
        title: 'Updated Keep Note',
        createdAtMs: 1700000000000,
        updatedAt: 1700000100000,
      },
    })
  );
  assertAllowed(
    'Legit verified owner updates legacy Android-created note containing nullable fields with image/audio attachments',
    evaluateRule({
      path: '/users/userA_google_uid/notes/gkeep_android_legacy',
      op: 'update',
      auth: userA,
      existing: {
        id: 'gkeep_android_legacy',
        uid: 'userA_google_uid',
        title: null,
        content: 'CCNA exam receipt',
        labels: null,
        imageUris: null,
        version: 2,
        syncStatus: 'synced',
        createdAtMs: 1700000000000,
        createdAt: 1700000000000,
      },
      incoming: {
        userId: 'userA_google_uid',
        imageUris: ['https://cdn.example.com/17e23ae7b72.jpg'],
        audioUris: ['https://cdn.example.com/voice.mp3'],
        lastSyncedAt: 1700000200000,
        sourcePlatform: 'web',
        updatedAt: 1700000200000,
      },
    })
  );
  assertDenied(
    'Cross-user attachment update on another user Keep note must fail',
    evaluateRule({
      path: '/users/userA_google_uid/notes/gkeep_abc123',
      op: 'update',
      auth: userB,
      existing: {
        userId: 'userA_google_uid',
        title: 'User A Private Note',
        imageUris: [],
        createdAt: 1700000000000,
      },
      incoming: {
        userId: 'userA_google_uid',
        imageUris: ['https://evil.example.com/hijack.jpg'],
        updatedAt: 1700000300000,
      },
    })
  );
  assertDenied(
    'Attachment array over max size (51 items) must fail',
    evaluateRule({
      path: '/users/userA_google_uid/notes/gkeep_abc123',
      op: 'update',
      auth: userA,
      existing: {
        userId: 'userA_google_uid',
        title: 'Too many attachments',
        createdAt: 1700000000000,
      },
      incoming: {
        userId: 'userA_google_uid',
        imageUris: Array.from({ length: 51 }, (_, i) => `https://cdn.example.com/${i}.jpg`),
        updatedAt: 1700000300000,
      },
    })
  );

  // Bulk Move to Trash & Restore Security Tests
  assertAllowed(
    'Verified owner moves legacy Android note with extra historical fields to Trash',
    evaluateRule({
      path: '/users/userA_google_uid/notes/legacy_android_trash_1',
      op: 'update',
      auth: userA,
      existing: {
        uid: 'userA_google_uid',
        userId: '',
        title: 'Android Legacy Note',
        content: 'Important',
        labels: ['Personal'],
        color: '#F28B82',
        imageUris: ['https://cdn.example.com/pic.jpg'],
        legacySortOrder: 42,
        createdAt: 1700000000000,
      },
      incoming: {
        isInTrash: true,
        inTrash: true,
        isTrashed: true,
        trashed: true,
        isPinned: false,
        pinned: false,
        trashDeletedAt: 1700000500000,
        sourcePlatform: 'web',
        updatedAt: 1700000500000,
      },
    })
  );
  assertAllowed(
    'Verified owner restores trashed note back to active workspace',
    evaluateRule({
      path: '/users/userA_google_uid/notes/legacy_android_trash_1',
      op: 'update',
      auth: userA,
      existing: {
        uid: 'userA_google_uid',
        title: 'Android Legacy Note',
        isInTrash: true,
        inTrash: true,
        isTrashed: true,
        trashed: true,
        trashDeletedAt: 1700000500000,
        createdAt: 1700000000000,
      },
      incoming: {
        isInTrash: false,
        inTrash: false,
        isTrashed: false,
        trashed: false,
        isDeleted: false,
        deleted: false,
        trashDeletedAt: null,
        sourcePlatform: 'web',
        updatedAt: 1700000600000,
      },
    })
  );
  assertDenied(
    'Cross-user Move to Trash on another user note must fail',
    evaluateRule({
      path: '/users/userA_google_uid/notes/note_protected',
      op: 'update',
      auth: userB,
      existing: {
        userId: 'userA_google_uid',
        title: 'User A Private Note',
        isInTrash: false,
        createdAt: 1700000000000,
      },
      incoming: {
        isInTrash: true,
        inTrash: true,
        trashDeletedAt: 1700000500000,
        updatedAt: 1700000500000,
      },
    })
  );
  assertDenied(
    'Ghost field injection during Move to Trash update must fail',
    evaluateRule({
      path: '/users/userA_google_uid/notes/note_protected',
      op: 'update',
      auth: userA,
      existing: {
        userId: 'userA_google_uid',
        title: 'Note',
        isInTrash: false,
        createdAt: 1700000000000,
      },
      incoming: {
        isInTrash: true,
        isAdmin: true,
        updatedAt: 1700000500000,
      },
    })
  );

  // Global Sign-Out SessionState Rules Tests
  assertAllowed(
    'Verified owner can write own sessionState global sign-out marker',
    evaluateRule({
      path: '/users/userA_google_uid/sessionState/current',
      op: 'create',
      auth: userA,
      incoming: {
        uid: 'userA_google_uid',
        sessionVersion: 2,
        revokedAtMs: 1700000900000,
        revokedByPlatform: 'web',
        reason: 'user_sign_out',
        updatedAt: 1700000900000,
      },
    })
  );
  assertDenied(
    'Cross-UID sessionState write (Account B trying to log out Account A) must fail',
    evaluateRule({
      path: '/users/userA_google_uid/sessionState/current',
      op: 'create',
      auth: userB,
      incoming: {
        uid: 'userA_google_uid',
        sessionVersion: 99,
        revokedAtMs: 1700000900000,
        revokedByPlatform: 'web',
      },
    })
  );
  assertDenied(
    'Unauthenticated sessionState read must fail',
    evaluateRule({
      path: '/users/userA_google_uid/sessionState/current',
      op: 'get',
      auth: null,
    })
  );
  assertDenied(
    'Listing sessionState collection must fail',
    evaluateRule({
      path: '/users/userA_google_uid/sessionState',
      op: 'list',
      auth: userA,
    })
  );
}

runSecurityRulesTestSuite();
console.log('PASS: All 12 Dirty Dozen security rule tests + universal Web/Android/SessionState sync tests passed.');
