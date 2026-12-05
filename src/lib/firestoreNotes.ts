import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import type {
  ChecklistItem,
  EntitlementState,
  KeepTombstone,
  Note,
  NoteTombstone,
} from '../types';
import { normalizeHexColor } from './colors';
import { safeRandomId } from './id';
import {
  androidDb,
  db,
  defaultDb,
  ensureFirestoreDbHealthProbed,
  FIREBASE_PROJECT_ID,
  getDatabaseIdForKey,
  getFirebaseIdToken,
  getFirestoreDbHealth,
  handleFirestoreError,
  markFirestoreDbHealthy,
  markFirestoreDbUnhealthy,
  OperationType,
  type FirestoreDbKey,
} from './firebase';
import {
  applyOfflineQueueToNotes,
  cancelQueuedMutationsForNote,
  getKnownDbIds,
  getLocalCachedNotes,
  getLocalKeepTombstones,
  getLocalNoteTombstones,
  getQueuedCreateOrUpdateNoteIds,
  recordLocalKeepTombstone,
  recordLocalNoteTombstone,
  removeLocalKeepTombstones,
  removeLocalNoteTombstones,
  removeNoteFromLocalCache,
  saveCachedSyncedLabels,
  saveKnownDbIds,
  saveLocalCachedNotes,
} from './offlineSyncQueue';
export { saveLocalCachedNotes } from './offlineSyncQueue';

function toEpochMs(value: unknown, fallback = Date.now()): number {
  if (value == null) return fallback;
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof (value as any)?.toMillis === 'function') {
    return (value as any).toMillis();
  }
  if (typeof (value as any)?.seconds === 'number') {
    return Math.round(
      (value as any).seconds * 1000 + Number((value as any).nanoseconds || 0) / 1e6
    );
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 && value < 1_000_000_000_000 ? Math.round(value * 1000) : value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n > 0 && n < 1_000_000_000_000 ? n * 1000 : n;
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallback;
}

function extractStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        return String(
          (item as any).url ||
            (item as any).downloadUrl ||
            (item as any).r2Url ||
            (item as any).uri ||
            ''
        );
      }
      return '';
    })
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Produces a deterministic Firestore-safe document ID (matching ^[a-zA-Z0-9_-]+$)
 * from any Google Keep externalKeepId (such as "notes/abc123" or "takeout:deadbeef").
 */
export function computeSafeKeepTombstoneDocId(externalKeepId: string): string {
  const clean = String(externalKeepId || '').trim();
  const slug = clean
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  let h1 = 2166136261;
  let h2 = 3735928559;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 16777619);
    h2 ^= code + i;
    h2 = Math.imul(h2, 2246822519);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return slug ? `keep_${slug}_${hex1}${hex2}` : `keep_${hex1}${hex2}`;
}

export function parseDocToNote(
  id: string,
  data: DocumentData,
  hasPendingWrites = false
): Note {
  const isPinned = Boolean(data.isPinned ?? data.pinned ?? false);
  const isStarred = Boolean(
    data.isStarred ?? data.starred ?? data.isFavorite ?? data.favorite ?? false
  );
  const isArchived = Boolean(data.isArchived ?? data.archived ?? false);

  const explicitPermanentDelete = Boolean(
    data.permanentlyDeleted === true ||
      data.isPermanentlyDeleted === true ||
      data.deletedForever === true ||
      data.status === 'deleted' ||
      ((data.isDeleted === true || data.deleted === true) &&
        (data.isInTrash === false || data.inTrash === false))
  );

  const isInTrash = explicitPermanentDelete
    ? false
    : Boolean(
        data.isInTrash ??
          data.inTrash ??
          data.isTrashed ??
          data.trashed ??
          data.isDeleted ??
          data.deleted ??
          false
      );

  const rawChecklist = Array.isArray(data.checklist)
    ? data.checklist
    : Array.isArray(data.checklistItems)
      ? data.checklistItems
      : Array.isArray(data.items)
        ? data.items
        : [];

  const checklist: ChecklistItem[] = rawChecklist.map((item: any, idx: number) => ({
    id: String(item?.id || `${id}_ci_${idx}`),
    text: String(item?.text ?? item?.title ?? ''),
    isChecked: Boolean(item?.isChecked ?? item?.checked ?? item?.completed ?? false),
  }));

  const imageUrisSet = new Set<string>([
    ...extractStringArray(data.imageUris),
    ...extractStringArray(data.images),
  ]);
  const drawingUrisSet = new Set<string>([
    ...extractStringArray(data.drawingUris),
    ...extractStringArray(data.drawings),
  ]);
  const audioUrisSet = new Set<string>([
    ...extractStringArray(data.audioUris),
    ...extractStringArray(data.audios),
  ]);

  if (Array.isArray(data.attachments)) {
    for (const att of data.attachments) {
      if (!att || typeof att !== 'object') continue;
      const uri = String(att.url || att.downloadUrl || att.r2Url || att.uri || '').trim();
      if (!uri) continue;
      const kind = String(att.kind || att.type || 'image').toLowerCase();
      if (kind.includes('draw')) drawingUrisSet.add(uri);
      else if (kind.includes('audio') || kind.includes('voice')) audioUrisSet.add(uri);
      else imageUrisSet.add(uri);
    }
  }

  const rawReminder = data.reminderTime ?? data.reminderAt ?? null;
  const parsedReminder = rawReminder != null ? toEpochMs(rawReminder, 0) || null : null;

  const rawTrashAt = data.trashDeletedAt ?? data.deletedAt ?? null;
  const parsedTrashAt = rawTrashAt != null ? toEpochMs(rawTrashAt, 0) || null : null;

  const parsedDeletedAt =
    data.deletedAt != null ? toEpochMs(data.deletedAt, 0) || null : null;

  return {
    id,
    userId: String(data.userId || data.uid || ''),
    title: String(data.title || ''),
    content: String(data.content ?? data.body ?? data.text ?? ''),
    color: normalizeHexColor(data.color),
    isPinned,
    isStarred,
    isArchived,
    isInTrash,
    trashDeletedAt: parsedTrashAt,
    deletedAt: parsedDeletedAt,
    isPermanentlyDeleted: explicitPermanentDelete,
    labels: Array.isArray(data.labels) ? data.labels.map(String).filter(Boolean) : [],
    checklist,
    imageUris: Array.from(imageUrisSet),
    drawingUris: Array.from(drawingUrisSet),
    audioUris: Array.from(audioUrisSet),
    reminderTime: parsedReminder,
    createdAt: toEpochMs(data.createdAt, Date.now()),
    updatedAt: toEpochMs(data.updatedAt, Date.now()),
    syncVersion:
      typeof data.syncVersion === 'number' && Number.isFinite(data.syncVersion)
        ? data.syncVersion
        : undefined,
    sourcePlatform:
      data.sourcePlatform === 'android' || data.sourcePlatform === 'web'
        ? data.sourcePlatform
        : undefined,
    importSource: data.importSource === 'google_keep' ? 'google_keep' : undefined,
    externalKeepId: data.externalKeepId ? String(data.externalKeepId) : undefined,
    importedAt:
      data.importedAt != null ? toEpochMs(data.importedAt, 0) || undefined : undefined,
    lastSyncedAt:
      data.lastSyncedAt != null ? toEpochMs(data.lastSyncedAt, 0) || undefined : undefined,
    importedFromEmail: data.importedFromEmail ? String(data.importedFromEmail) : undefined,
    importedMethod:
      data.importedMethod === 'google_keep_api' || data.importedMethod === 'google_takeout'
        ? data.importedMethod
        : undefined,
    hasPendingWrites,
  };
}

function parseDocToNoteTombstone(id: string, data: DocumentData): NoteTombstone {
  const deletedAt = toEpochMs(data.deletedAtMs ?? data.deletedAt, Date.now());
  return {
    noteId: String(data.noteId || id),
    userId: String(data.userId || data.uid || ''),
    deletedAt,
    deletedByPlatform: data.deletedByPlatform === 'web' ? 'web' : 'android',
    externalKeepId: data.externalKeepId ? String(data.externalKeepId) : undefined,
    noteUpdatedAt:
      data.noteUpdatedAt != null ? toEpochMs(data.noteUpdatedAt, 0) || undefined : undefined,
  };
}

// Tracks which Firestore database(s) hold each noteId so edits/deletes update all copies
const noteDbTracker = new Map<string, Set<FirestoreDbKey>>();

let preferredDbKey: FirestoreDbKey | null = null;

export function getPreferredFirestoreDbKey(): FirestoreDbKey | null {
  return preferredDbKey;
}

export function setPreferredFirestoreDbKey(key: FirestoreDbKey | null): void {
  preferredDbKey = key;
}

function getOrderedDbTargets(): Array<{ key: FirestoreDbKey; db: Firestore }> {
  const health = getFirestoreDbHealth();
  const androidUnhealthy = health.android.status === 'unhealthy';
  const defaultUnhealthy = health.default.status === 'unhealthy';

  if (androidUnhealthy && !defaultUnhealthy) {
    return [
      { key: 'default', db: defaultDb },
      { key: 'android', db: androidDb },
    ];
  }
  if (defaultUnhealthy && !androidUnhealthy) {
    return [
      { key: 'android', db: androidDb },
      { key: 'default', db: defaultDb },
    ];
  }
  if (preferredDbKey === 'default' && health.default.status !== 'unhealthy') {
    return [
      { key: 'default', db: defaultDb },
      { key: 'android', db: androidDb },
    ];
  }
  if (preferredDbKey === 'android' && health.android.status !== 'unhealthy') {
    return [
      { key: 'android', db: androidDb },
      { key: 'default', db: defaultDb },
    ];
  }
  if (health.android.status === 'healthy') {
    return [
      { key: 'android', db: androidDb },
      { key: 'default', db: defaultDb },
    ];
  }
  if (health.default.status === 'healthy') {
    return [
      { key: 'default', db: defaultDb },
      { key: 'android', db: androidDb },
    ];
  }
  return [
    { key: 'android', db: androidDb },
    { key: 'default', db: defaultDb },
  ];
}

function getHealthyDbTargets(): Array<{ key: FirestoreDbKey; db: Firestore }> {
  const ordered = getOrderedDbTargets();
  const health = getFirestoreDbHealth();
  const healthy = ordered.filter((t) => health[t.key].status !== 'unhealthy');
  return healthy.length > 0 ? healthy : ordered.slice(0, 1);
}

function getTargetDbsForNote(noteId: string): Array<{ key: FirestoreDbKey; db: Firestore }> {
  const ordered = getOrderedDbTargets();
  const health = getFirestoreDbHealth();
  const tracked = noteDbTracker.get(noteId);
  if (!tracked || tracked.size === 0) {
    return ordered.slice(0, 1);
  }
  const healthyTracked = ordered.filter((t) => tracked.has(t.key) && health[t.key].status !== 'unhealthy');
  if (healthyTracked.length > 0) return healthyTracked;
  const targets = ordered.filter((t) => tracked.has(t.key));
  return targets.length > 0 ? targets : ordered.slice(0, 1);
}

function markDbHealthFromError(
  key: FirestoreDbKey,
  err: unknown,
  context: 'doc' | 'db' = 'db'
): void {
  const code = String((err as any)?.code || '').toLowerCase();
  const msg = String((err as any)?.message || '').toLowerCase();
  const isTimeout = Boolean((err as any)?.isTimeout) || code === 'deadline-exceeded' || msg.includes('timed out');
  const peerKey: FirestoreDbKey = key === 'android' ? 'default' : 'android';
  const peerStatus = getFirestoreDbHealth()[peerKey].status;
  // Never mark our only non-unhealthy DB unhealthy on a single transient timeout
  if (isTimeout && peerStatus === 'unhealthy') {
    return;
  }
  if (
    isTimeout ||
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    code === 'unimplemented' ||
    (context === 'db' && code === 'not-found') ||
    (code === 'not-found' && msg.includes('database'))
  ) {
    markFirestoreDbUnhealthy(key, code || (isTimeout ? 'deadline-exceeded' : 'unavailable'));
  }
}

export interface MergeSnapshotInput {
  uid: string;
  androidNotes: Map<string, Note>;
  defaultNotes: Map<string, Note>;
  remoteTombstones: Map<string, NoteTombstone>;
  localTombstones: Record<string, NoteTombstone>;
  androidRemovedIds?: Set<string>;
  defaultRemovedIds?: Set<string>;
  activeLocalPendingIds?: Set<string>;
  nowMs?: number;
}

export interface DetectedDeletedNoteInfo {
  noteId: string;
  deletedAt: number;
  deletedByPlatform: 'android' | 'web';
  externalKeepId?: string;
  source: 'android' | 'default' | 'flag' | 'tombstone';
}

export interface MergeSnapshotResult {
  notes: Note[];
  detectedDeletedIds: DetectedDeletedNoteInfo[];
  orphanDeleteFromAndroid: string[];
  orphanDeleteFromDefault: string[];
  mergedTombstones: Record<string, NoteTombstone>;
  trackerUpdates: Array<{ noteId: string; dbs: Set<'android' | 'default'> }>;
}

/**
 * Deterministic multi-DB reconciliation helper.
 * Prevents split-brain ghost copies across androidDb / defaultDb from resurrecting
 * a note deleted on the Android mobile app or another web client.
 */
export function mergeSyncedNotesSnapshot(input: MergeSnapshotInput): MergeSnapshotResult {
  const {
    uid,
    androidNotes,
    defaultNotes,
    remoteTombstones,
    localTombstones,
    androidRemovedIds = new Set<string>(),
    defaultRemovedIds = new Set<string>(),
    activeLocalPendingIds = new Set<string>(),
    nowMs = Date.now(),
  } = input;

  const mergedTombstones: Record<string, NoteTombstone> = { ...localTombstones };
  for (const [id, rt] of remoteTombstones.entries()) {
    const existing = mergedTombstones[id];
    if (!existing || rt.deletedAt >= existing.deletedAt) {
      mergedTombstones[id] = rt;
    }
  }

  const detectedMap = new Map<string, DetectedDeletedNoteInfo>();
  const orphanAndroidSet = new Set<string>();
  const orphanDefaultSet = new Set<string>();

  const registerDeleted = (
    noteId: string,
    info: DetectedDeletedNoteInfo
  ) => {
    const prev = mergedTombstones[noteId];
    if (!prev || info.deletedAt >= prev.deletedAt) {
      mergedTombstones[noteId] = {
        noteId,
        userId: uid,
        deletedAt: info.deletedAt,
        deletedByPlatform: info.deletedByPlatform,
        externalKeepId: info.externalKeepId || prev?.externalKeepId,
      };
    }
    if (!detectedMap.has(noteId)) {
      detectedMap.set(noteId, info);
    }
  };

  for (const id of androidRemovedIds) {
    if (activeLocalPendingIds.has(id)) continue;
    const ghostDefault = defaultNotes.get(id);
    const existingTomb = mergedTombstones[id];
    const deletedAt = Math.max(
      existingTomb?.deletedAt || 0,
      ghostDefault?.updatedAt ? ghostDefault.updatedAt + 1 : 0,
      nowMs
    );
    registerDeleted(id, {
      noteId: id,
      deletedAt,
      deletedByPlatform: 'android',
      externalKeepId: ghostDefault?.externalKeepId || existingTomb?.externalKeepId,
      source: 'android',
    });
    if (ghostDefault) {
      orphanDefaultSet.add(id);
    }
  }

  for (const id of defaultRemovedIds) {
    if (activeLocalPendingIds.has(id)) continue;
    const ghostAndroid = androidNotes.get(id);
    const existingTomb = mergedTombstones[id];
    const deletedAt = Math.max(
      existingTomb?.deletedAt || 0,
      ghostAndroid?.updatedAt ? ghostAndroid.updatedAt + 1 : 0,
      nowMs
    );
    registerDeleted(id, {
      noteId: id,
      deletedAt,
      deletedByPlatform: 'android',
      externalKeepId: ghostAndroid?.externalKeepId || existingTomb?.externalKeepId,
      source: 'default',
    });
    if (ghostAndroid) {
      orphanAndroidSet.add(id);
    }
  }

  const allIds = new Set([...androidNotes.keys(), ...defaultNotes.keys()]);
  const merged = new Map<string, Note>();
  const trackerUpdates: Array<{ noteId: string; dbs: Set<'android' | 'default'> }> = [];

  for (const id of allIds) {
    const a = androidNotes.get(id);
    const d = defaultNotes.get(id);

    // Check explicit soft permanent-delete markers from mobile/legacy docs
    const aFlagDeleted = Boolean(a?.isPermanentlyDeleted);
    const dFlagDeleted = Boolean(d?.isPermanentlyDeleted);
    if (aFlagDeleted || dFlagDeleted) {
      const refNote = aFlagDeleted ? a! : d!;
      const deletedAt = Math.max(
        refNote.deletedAt || 0,
        refNote.updatedAt || 0,
        nowMs
      );
      registerDeleted(id, {
        noteId: id,
        deletedAt,
        deletedByPlatform: 'android',
        externalKeepId: a?.externalKeepId || d?.externalKeepId,
        source: 'flag',
      });
      if (a) orphanAndroidSet.add(id);
      if (d) orphanDefaultSet.add(id);
      continue;
    }

    const best =
      a && d ? (a.updatedAt >= d.updatedAt ? a : d) : (a || d)!;

    // Cross-user isolation guard
    if (best.userId && best.userId !== uid) {
      continue;
    }

    const tomb = mergedTombstones[id];
    const wasRemoved = androidRemovedIds.has(id) || defaultRemovedIds.has(id);
    if (
      wasRemoved ||
      (tomb && tomb.deletedAt >= best.updatedAt && !best.hasPendingWrites && !activeLocalPendingIds.has(id))
    ) {
      if (a) orphanAndroidSet.add(id);
      if (d) orphanDefaultSet.add(id);
      registerDeleted(id, {
        noteId: id,
        deletedAt: tomb?.deletedAt || nowMs,
        deletedByPlatform: tomb?.deletedByPlatform || 'android',
        externalKeepId: best.externalKeepId || tomb?.externalKeepId,
        source: tomb ? 'tombstone' : 'android',
      });
      continue;
    }

    const dbs = new Set<'android' | 'default'>();
    if (a) dbs.add('android');
    if (d) dbs.add('default');
    trackerUpdates.push({ noteId: id, dbs });

    merged.set(id, best);
  }

  const notes = Array.from(merged.values());
  notes.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  return {
    notes,
    detectedDeletedIds: Array.from(detectedMap.values()),
    orphanDeleteFromAndroid: Array.from(orphanAndroidSet),
    orphanDeleteFromDefault: Array.from(orphanDefaultSet),
    mergedTombstones,
    trackerUpdates,
  };
}

async function writeTombstonesToDbs(
  uid: string,
  items: DetectedDeletedNoteInfo[]
): Promise<void> {
  if (items.length === 0) return;
  const nowTs = Timestamp.now();
  for (const { db: targetDb, key } of getHealthyDbTargets()) {
    try {
      const batch = writeBatch(targetDb);
      let ops = 0;
      for (const item of items.slice(0, 150)) {
        const tombRef = doc(targetDb, 'users', uid, 'noteTombstones', item.noteId);
        batch.set(
          tombRef,
          {
            noteId: item.noteId,
            userId: uid,
            deletedAt: Timestamp.fromMillis(item.deletedAt),
            deletedAtMs: item.deletedAt,
            deletedByPlatform: item.deletedByPlatform,
            updatedAt: nowTs,
            ...(item.externalKeepId ? { externalKeepId: item.externalKeepId } : {}),
          },
          { merge: true }
        );
        ops++;
        if (item.externalKeepId) {
          const keepDocId = computeSafeKeepTombstoneDocId(item.externalKeepId);
          const keepRef = doc(targetDb, 'users', uid, 'keepTombstones', keepDocId);
          batch.set(
            keepRef,
            {
              externalKeepId: item.externalKeepId,
              noteId: item.noteId,
              userId: uid,
              deletedAt: Timestamp.fromMillis(item.deletedAt),
              deletedAtMs: item.deletedAt,
            },
            { merge: true }
          );
          ops++;
        }
      }
      if (ops > 0) await batch.commit();
      markFirestoreDbHealthy(key);
    } catch (err) {
      markDbHealthFromError(key, err, 'db');
    }
  }
}

async function deleteOrphanCopiesFromDb(
  uid: string,
  targetDb: Firestore,
  noteIds: string[]
): Promise<void> {
  if (noteIds.length === 0) return;
  try {
    const batch = writeBatch(targetDb);
    for (const id of noteIds.slice(0, 300)) {
      batch.delete(doc(targetDb, 'users', uid, 'notes', id));
    }
    await batch.commit();
  } catch {
    // Non-fatal orphan cleanup
  }
}

// Registry for active subscription listeners & tracked tombstone doc IDs so recovery
// immediately purges in-memory tombstones and legacy noteTombstone IDs without waiting for snapshots.
const activeNotesTombstoneClearListeners = new Map<
  string,
  Set<(noteIds: string[], extIds: string[]) => void>
>();
const activeKeepTombstoneClearListeners = new Map<
  string,
  Set<(extIds: string[]) => void>
>();
const trackedKeepTombstoneDocIdsByExtId = new Map<string, Map<string, Set<string>>>();
const trackedNoteTombstoneIdsByExtId = new Map<string, Map<string, Set<string>>>();
// Guards against stale IndexedDB/onSnapshot replays resurrecting tombstones right after recovery clear
const recentlyClearedNoteTombstones = new Map<string, Map<string, number>>();
const recentlyClearedKeepTombstones = new Map<string, Map<string, number>>();

function markTombstonesClearedGuard(
  uid: string,
  noteIds: string[],
  extIds: string[],
  clearedAtMs: number
): void {
  if (!uid) return;
  if (noteIds.length > 0) {
    let noteMap = recentlyClearedNoteTombstones.get(uid);
    if (!noteMap) {
      noteMap = new Map();
      recentlyClearedNoteTombstones.set(uid, noteMap);
    }
    for (const id of noteIds) {
      if (id) noteMap.set(id, clearedAtMs);
    }
  }
  if (extIds.length > 0) {
    let extMap = recentlyClearedKeepTombstones.get(uid);
    if (!extMap) {
      extMap = new Map();
      recentlyClearedKeepTombstones.set(uid, extMap);
    }
    for (const extId of extIds) {
      if (extId) extMap.set(extId, clearedAtMs);
    }
  }
}

function unmarkTombstonesClearedGuard(
  uid: string,
  noteId?: string,
  extId?: string
): void {
  if (!uid) return;
  if (noteId) recentlyClearedNoteTombstones.get(uid)?.delete(noteId);
  if (extId) recentlyClearedKeepTombstones.get(uid)?.delete(extId);
}

function trackKeepTombstoneDocId(uid: string, extId: string, docId: string): void {
  if (!uid || !extId || !docId) return;
  let userMap = trackedKeepTombstoneDocIdsByExtId.get(uid);
  if (!userMap) {
    userMap = new Map();
    trackedKeepTombstoneDocIdsByExtId.set(uid, userMap);
  }
  let docSet = userMap.get(extId);
  if (!docSet) {
    docSet = new Set();
    userMap.set(extId, docSet);
  }
  docSet.add(docId);
}

function trackNoteTombstoneIdForExt(uid: string, extId: string, noteId: string): void {
  if (!uid || !extId || !noteId) return;
  let userMap = trackedNoteTombstoneIdsByExtId.get(uid);
  if (!userMap) {
    userMap = new Map();
    trackedNoteTombstoneIdsByExtId.set(uid, userMap);
  }
  let idSet = userMap.get(extId);
  if (!idSet) {
    idSet = new Set();
    userMap.set(extId, idSet);
  }
  idSet.add(noteId);
}

/**
 * Removes noteTombstones and keepTombstones locally, in active memory listeners,
 * and across all Firestore databases (including legacy random oldNoteId tombstones)
 * when a user explicitly chooses to re-import / recover previously deleted Google Keep notes.
 */
export async function clearTombstonesForNotesInFirestore(
  uid: string,
  items: Array<{ noteId: string; externalKeepId?: string }>
): Promise<void> {
  if (!uid || items.length === 0) return;

  const noteIdSet = new Set<string>(items.map((i) => i.noteId).filter(Boolean));
  const extIdSet = new Set<string>(
    items
      .map((i) => (i.externalKeepId ? String(i.externalKeepId).trim() : ''))
      .filter(Boolean)
  );
  const keepDocIdSet = new Set<string>();
  for (const extId of extIdSet) {
    keepDocIdSet.add(computeSafeKeepTombstoneDocId(extId));
  }

  // Include any legacy/alias noteId or keepTombstone docId known locally or tracked by listeners
  const localNoteTombs = getLocalNoteTombstones(uid);
  for (const [nId, tomb] of Object.entries(localNoteTombs)) {
    if (tomb?.externalKeepId && extIdSet.has(tomb.externalKeepId.trim())) {
      noteIdSet.add(nId);
      if (tomb.noteId) noteIdSet.add(tomb.noteId);
    }
  }
  const localKeepTombs = getLocalKeepTombstones(uid);
  for (const extId of extIdSet) {
    const kTomb = localKeepTombs[extId];
    if (kTomb?.noteId) noteIdSet.add(kTomb.noteId);
    const trackedNotes = trackedNoteTombstoneIdsByExtId.get(uid)?.get(extId);
    if (trackedNotes) {
      for (const nId of trackedNotes) noteIdSet.add(nId);
    }
    const trackedKeepDocs = trackedKeepTombstoneDocIdsByExtId.get(uid)?.get(extId);
    if (trackedKeepDocs) {
      for (const kd of trackedKeepDocs) keepDocIdSet.add(kd);
    }
  }

  await ensureFirestoreDbHealthProbed(1_500);
  const orderedTargets = getOrderedDbTargets();
  const health = getFirestoreDbHealth();
  const scanTargets = orderedTargets.filter((t) => health[t.key].status !== 'unhealthy');
  const activeScanTargets = scanTargets.length > 0 ? scanTargets : orderedTargets.slice(0, 1);

  const remoteExistingNoteIdsByDb = new Map<FirestoreDbKey, Set<string>>();
  const remoteExistingKeepDocIdsByDb = new Map<FirestoreDbKey, Set<string>>();

  // Query Firestore tombstone collections on healthy DBs to discover only remotely existing docs to delete
  await Promise.allSettled(
    activeScanTargets.map(async ({ db: targetDb, key }) => {
      try {
        let noteSnap;
        let keepSnap;
        try {
          [noteSnap, keepSnap] = await Promise.all([
            withFirestoreTimeout(
              getDocsFromServer(collection(targetDb, 'users', uid, 'noteTombstones')),
              4_000,
              'Scan noteTombstones server for recovery'
            ),
            withFirestoreTimeout(
              getDocsFromServer(collection(targetDb, 'users', uid, 'keepTombstones')),
              4_000,
              'Scan keepTombstones server for recovery'
            ),
          ]);
        } catch {
          [noteSnap, keepSnap] = await Promise.all([
            withFirestoreTimeout(
              getDocs(collection(targetDb, 'users', uid, 'noteTombstones')),
              4_000,
              'Scan noteTombstones cache for recovery'
            ),
            withFirestoreTimeout(
              getDocs(collection(targetDb, 'users', uid, 'keepTombstones')),
              4_000,
              'Scan keepTombstones cache for recovery'
            ),
          ]);
        }
        markFirestoreDbHealthy(key);
        const existingNoteDocs = new Set<string>();
        const existingKeepDocs = new Set<string>();
        for (const d of noteSnap.docs) {
          const data = d.data();
          const extId = String(data.externalKeepId || '').trim();
          const nId = String(data.noteId || d.id);
          if ((extId && extIdSet.has(extId)) || noteIdSet.has(nId) || noteIdSet.has(d.id)) {
            existingNoteDocs.add(d.id);
            noteIdSet.add(d.id);
            if (nId) noteIdSet.add(nId);
          }
        }
        for (const d of keepSnap.docs) {
          const data = d.data();
          const extId = String(data.externalKeepId || '').trim();
          const nId = String(data.noteId || '');
          if ((extId && extIdSet.has(extId)) || (nId && noteIdSet.has(nId))) {
            existingKeepDocs.add(d.id);
            keepDocIdSet.add(d.id);
            if (nId) noteIdSet.add(nId);
          }
        }
        remoteExistingNoteIdsByDb.set(key, existingNoteDocs);
        remoteExistingKeepDocIdsByDb.set(key, existingKeepDocs);
      } catch (err) {
        markDbHealthFromError(key, err, 'db');
      }
    })
  );

  const allNoteIds = Array.from(noteIdSet);
  const allExtIds = Array.from(extIdSet);
  const clearedAtMs = Date.now();

  // Purge local, tracked, and guard caches immediately
  markTombstonesClearedGuard(uid, allNoteIds, allExtIds, clearedAtMs);
  removeLocalNoteTombstones(uid, allNoteIds);
  removeLocalKeepTombstones(uid, allExtIds);
  const userTrackedKeep = trackedKeepTombstoneDocIdsByExtId.get(uid);
  const userTrackedNotes = trackedNoteTombstoneIdsByExtId.get(uid);
  for (const extId of allExtIds) {
    userTrackedKeep?.delete(extId);
    userTrackedNotes?.delete(extId);
  }

  // Notify active subscribers immediately so in-memory tombstones & deletedKeepIds drop right away
  const noteListeners = activeNotesTombstoneClearListeners.get(uid);
  if (noteListeners) {
    for (const cb of noteListeners) {
      try {
        cb(allNoteIds, allExtIds);
      } catch {}
    }
  }
  const keepListeners = activeKeepTombstoneClearListeners.get(uid);
  if (keepListeners) {
    for (const cb of keepListeners) {
      try {
        cb(allExtIds);
      } catch {}
    }
  }

  // Only commit remote deletes for tombstone documents that actually exist in each DB
  await Promise.allSettled(
    activeScanTargets.map(async ({ db: targetDb, key }) => {
      const existingNoteDocs = Array.from(remoteExistingNoteIdsByDb.get(key) || []);
      const existingKeepDocs = Array.from(remoteExistingKeepDocIdsByDb.get(key) || []);
      const ops: Array<{ type: 'note' | 'keep'; docId: string }> = [
        ...existingNoteDocs.map((docId) => ({ type: 'note' as const, docId })),
        ...existingKeepDocs.map((docId) => ({ type: 'keep' as const, docId })),
      ];
      if (ops.length === 0) return;

      for (let i = 0; i < ops.length; i += 200) {
        const chunk = ops.slice(i, i + 200);
        const batch = writeBatch(targetDb);
        for (const op of chunk) {
          const ref =
            op.type === 'note'
              ? doc(targetDb, 'users', uid, 'noteTombstones', op.docId)
              : doc(targetDb, 'users', uid, 'keepTombstones', op.docId);
          batch.delete(ref);
        }
        try {
          await withFirestoreTimeout(
            batch.commit(),
            6_000,
            'Clear Keep recovery tombstones'
          );
        } catch {
          await Promise.allSettled(
            chunk.map((op) => {
              const ref =
                op.type === 'note'
                  ? doc(targetDb, 'users', uid, 'noteTombstones', op.docId)
                  : doc(targetDb, 'users', uid, 'keepTombstones', op.docId);
              return withFirestoreTimeout(
                deleteDoc(ref),
                3_000,
                `Clear Keep recovery tombstone (${op.docId})`
              );
            })
          );
        }
      }
    })
  );
}

export interface SubscribeToNotesOptions {
  onNotesRemovedRemotely?: (removedNoteIds: string[]) => void;
}

export function subscribeToNotes(
  uid: string,
  onNotes: (notes: Note[]) => void,
  onError?: (err: Error) => void,
  options?: SubscribeToNotesOptions
): () => void {
  const path = `users/${uid}/notes`;
  const androidMap = new Map<string, Note>();
  const defaultMap = new Map<string, Note>();
  const remoteTombstonesMap = new Map<string, NoteTombstone>();
  const androidKnownIds = new Set<string>(getKnownDbIds(uid, 'android'));
  const defaultKnownIds = new Set<string>(getKnownDbIds(uid, 'default'));
  const sessionCleanedOrphans = new Set<string>();
  const sessionPropagatedTombs = new Set<string>();

  let androidReady = false;
  let defaultReady = false;
  let androidErrored = false;
  let defaultErrored = false;

  const reconcileAndEmit = (
    androidRemovedIds = new Set<string>(),
    defaultRemovedIds = new Set<string>()
  ) => {
    const activeLocalPendingIds = new Set<string>([
      ...Array.from(inFlightNoteCreations.keys()),
      ...Array.from(getQueuedCreateOrUpdateNoteIds(uid)),
    ]);

    const result = mergeSyncedNotesSnapshot({
      uid,
      androidNotes: androidMap,
      defaultNotes: defaultMap,
      remoteTombstones: remoteTombstonesMap,
      localTombstones: getLocalNoteTombstones(uid),
      androidRemovedIds,
      defaultRemovedIds,
      activeLocalPendingIds,
    });

    for (const { noteId, dbs } of result.trackerUpdates) {
      noteDbTracker.set(noteId, dbs);
    }

    // Persist newly detected deletions & suppress stale local mutations/caches
    const newlyPropagatable: DetectedDeletedNoteInfo[] = [];
    const removedForUiCallback: string[] = [];

    for (const del of result.detectedDeletedIds) {
      noteDbTracker.delete(del.noteId);
      cancelQueuedMutationsForNote(uid, del.noteId);
      removeNoteFromLocalCache(uid, del.noteId);
      recordLocalNoteTombstone(uid, {
        noteId: del.noteId,
        userId: uid,
        deletedAt: del.deletedAt,
        deletedByPlatform: del.deletedByPlatform,
        externalKeepId: del.externalKeepId,
      });
      if (del.externalKeepId) {
        recordLocalKeepTombstone(uid, {
          externalKeepId: del.externalKeepId,
          noteId: del.noteId,
          userId: uid,
          deletedAt: del.deletedAt,
        });
      }
      if (!sessionPropagatedTombs.has(del.noteId)) {
        sessionPropagatedTombs.add(del.noteId);
        newlyPropagatable.push(del);
      }
      removedForUiCallback.push(del.noteId);
    }

    if (newlyPropagatable.length > 0) {
      writeTombstonesToDbs(uid, newlyPropagatable).catch(() => {});
    }

    const toCleanAndroid = result.orphanDeleteFromAndroid.filter(
      (id) => !sessionCleanedOrphans.has(`a:${id}`)
    );
    const toCleanDefault = result.orphanDeleteFromDefault.filter(
      (id) => !sessionCleanedOrphans.has(`d:${id}`)
    );
    for (const id of toCleanAndroid) {
      sessionCleanedOrphans.add(`a:${id}`);
      androidMap.delete(id);
    }
    for (const id of toCleanDefault) {
      sessionCleanedOrphans.add(`d:${id}`);
      defaultMap.delete(id);
    }
    if (toCleanAndroid.length > 0) {
      deleteOrphanCopiesFromDb(uid, androidDb, toCleanAndroid).catch(() => {});
    }
    if (toCleanDefault.length > 0) {
      deleteOrphanCopiesFromDb(uid, defaultDb, toCleanDefault).catch(() => {});
    }

    if (removedForUiCallback.length > 0) {
      options?.onNotesRemovedRemotely?.(removedForUiCallback);
    }

    // Cache authoritative server-merged snapshot and overlay offline queue so offline mutations never vanish
    saveLocalCachedNotes(uid, result.notes);
    const effectiveList = applyOfflineQueueToNotes(uid, result.notes, result.mergedTombstones);
    onNotes(effectiveList);
  };

  const unsubAndroid = onSnapshot(
    collection(androidDb, 'users', uid, 'notes'),
    { includeMetadataChanges: true },
    (snapshot) => {
      const removedIds = new Set<string>();
      const isServerBacked = !snapshot.metadata.fromCache;

      if (isServerBacked) {
        for (const change of snapshot.docChanges()) {
          if (change.type === 'removed' && !change.doc.metadata.hasPendingWrites) {
            removedIds.add(change.doc.id);
          }
        }
      }

      androidMap.clear();
      const currentIds = new Set<string>();
      for (const d of snapshot.docs) {
        currentIds.add(d.id);
        androidMap.set(d.id, parseDocToNote(d.id, d.data(), d.metadata.hasPendingWrites));
      }

      if (isServerBacked) {
        markFirestoreDbHealthy('android');
        const pendingIds = getQueuedCreateOrUpdateNoteIds(uid);
        for (const prevId of androidKnownIds) {
          if (
            !currentIds.has(prevId) &&
            !pendingIds.has(prevId) &&
            !inFlightNoteCreations.has(prevId)
          ) {
            removedIds.add(prevId);
          }
        }
        androidKnownIds.clear();
        for (const cid of currentIds) androidKnownIds.add(cid);
        saveKnownDbIds(uid, 'android', currentIds);
      }

      androidReady = true;
      androidErrored = false;
      if (
        isServerBacked &&
        (snapshot.docs.length > 0 || defaultErrored || getFirestoreDbHealth().default.status === 'unhealthy')
      ) {
        preferredDbKey = 'android';
      }
      reconcileAndEmit(removedIds, new Set());
    },
    (error) => {
      androidErrored = true;
      markDbHealthFromError('android', error, 'db');
      if (defaultReady) {
        preferredDbKey = 'default';
        reconcileAndEmit();
      }
      if (defaultErrored) {
        try {
          handleFirestoreError(error, OperationType.LIST, path);
        } catch (e: any) {
          onError?.(e);
        }
      }
    }
  );

  const initialHealth = getFirestoreDbHealth();
  const skipDefaultDb = initialHealth.default.status === 'unhealthy';
  let unsubDefault: () => void = () => {};

  if (!skipDefaultDb) {
    unsubDefault = onSnapshot(
      collection(defaultDb, 'users', uid, 'notes'),
      { includeMetadataChanges: true },
      (snapshot) => {
        const removedIds = new Set<string>();
        const isServerBacked = !snapshot.metadata.fromCache;

        if (isServerBacked) {
          for (const change of snapshot.docChanges()) {
            if (change.type === 'removed' && !change.doc.metadata.hasPendingWrites) {
              removedIds.add(change.doc.id);
            }
          }
        }

        defaultMap.clear();
        const currentIds = new Set<string>();
        for (const d of snapshot.docs) {
          currentIds.add(d.id);
          defaultMap.set(d.id, parseDocToNote(d.id, d.data(), d.metadata.hasPendingWrites));
        }

        if (isServerBacked) {
          markFirestoreDbHealthy('default');
          const pendingIds = getQueuedCreateOrUpdateNoteIds(uid);
          for (const prevId of defaultKnownIds) {
            if (
              !currentIds.has(prevId) &&
              !pendingIds.has(prevId) &&
              !inFlightNoteCreations.has(prevId)
            ) {
              removedIds.add(prevId);
            }
          }
          defaultKnownIds.clear();
          for (const cid of currentIds) defaultKnownIds.add(cid);
          saveKnownDbIds(uid, 'default', currentIds);
        }

        defaultReady = true;
        defaultErrored = false;
        const health = getFirestoreDbHealth();
        if (
          androidErrored ||
          health.android.status === 'unhealthy' ||
          (isServerBacked && snapshot.docs.length > 0 && androidMap.size === 0)
        ) {
          preferredDbKey = 'default';
        }
        reconcileAndEmit(new Set(), removedIds);
      },
      (error) => {
        defaultErrored = true;
        markDbHealthFromError('default', error, 'db');
        if (androidReady) {
          preferredDbKey = 'android';
        }
        if (androidErrored) {
          try {
            handleFirestoreError(error, OperationType.LIST, path);
          } catch (e: any) {
            onError?.(e);
          }
        } else if (!androidReady && defaultMap.size === 0) {
          reconcileAndEmit();
        }
      }
    );
  }

  const handleTombstoneSnap = (snapshot: {
    docs: Array<{ id: string; data: () => DocumentData; metadata: { hasPendingWrites: boolean } }>;
    docChanges: () => Array<{
      type: 'added' | 'modified' | 'removed';
      doc: { id: string; data: () => DocumentData; metadata: { hasPendingWrites: boolean } };
    }>;
  }) => {
    let changed = false;
    const removedNoteIds: string[] = [];
    for (const change of snapshot.docChanges()) {
      if (change.type === 'removed' && !change.doc.metadata.hasPendingWrites) {
        const parsedRemoved = parseDocToNoteTombstone(change.doc.id, change.doc.data());
        if (remoteTombstonesMap.delete(parsedRemoved.noteId)) {
          changed = true;
        }
        removedNoteIds.push(parsedRemoved.noteId);
      }
    }
    if (removedNoteIds.length > 0) {
      removeLocalNoteTombstones(uid, removedNoteIds);
    }

    for (const d of snapshot.docs) {
      // Ignore un-acked optimistic local writes so a failing Delete Forever / Empty Trash batch never hides UI notes prematurely
      if (d.metadata.hasPendingWrites) continue;
      const parsed = parseDocToNoteTombstone(d.id, d.data());
      const clearedNoteAt = recentlyClearedNoteTombstones.get(uid)?.get(parsed.noteId) ?? 0;
      const clearedExtAt = parsed.externalKeepId
        ? recentlyClearedKeepTombstones.get(uid)?.get(parsed.externalKeepId) ?? 0
        : 0;
      if (parsed.deletedAt <= Math.max(clearedNoteAt, clearedExtAt)) {
        continue;
      }
      if (parsed.externalKeepId) {
        trackNoteTombstoneIdForExt(uid, parsed.externalKeepId, parsed.noteId);
      }
      const existing = remoteTombstonesMap.get(parsed.noteId);
      if (!existing || parsed.deletedAt > existing.deletedAt) {
        remoteTombstonesMap.set(parsed.noteId, parsed);
        recordLocalNoteTombstone(uid, parsed);
        if (parsed.externalKeepId) {
          recordLocalKeepTombstone(uid, {
            externalKeepId: parsed.externalKeepId,
            noteId: parsed.noteId,
            userId: uid,
            deletedAt: parsed.deletedAt,
          });
        }
        changed = true;
      }
    }
    if (changed && (androidReady || defaultReady)) {
      reconcileAndEmit();
    }
  };

  const handleExplicitClear = (clearedNoteIds: string[], clearedExtIds: string[]) => {
    const idSet = new Set(clearedNoteIds);
    const extSet = new Set(clearedExtIds);
    let changed = false;
    for (const id of idSet) {
      if (remoteTombstonesMap.delete(id)) changed = true;
      sessionPropagatedTombs.delete(id);
      sessionCleanedOrphans.delete(`a:${id}`);
      sessionCleanedOrphans.delete(`d:${id}`);
    }
    for (const [id, tomb] of Array.from(remoteTombstonesMap.entries())) {
      if (tomb.externalKeepId && extSet.has(tomb.externalKeepId)) {
        remoteTombstonesMap.delete(id);
        sessionPropagatedTombs.delete(id);
        sessionCleanedOrphans.delete(`a:${id}`);
        sessionCleanedOrphans.delete(`d:${id}`);
        changed = true;
      }
    }
    if (changed && (androidReady || defaultReady)) {
      reconcileAndEmit();
    }
  };

  let noteClearSet = activeNotesTombstoneClearListeners.get(uid);
  if (!noteClearSet) {
    noteClearSet = new Set();
    activeNotesTombstoneClearListeners.set(uid, noteClearSet);
  }
  noteClearSet.add(handleExplicitClear);

  const unsubAndroidTombstones = onSnapshot(
    collection(androidDb, 'users', uid, 'noteTombstones'),
    { includeMetadataChanges: true },
    (snap) => handleTombstoneSnap(snap as any),
    () => {}
  );

  const unsubDefaultTombstones = skipDefaultDb
    ? () => {}
    : onSnapshot(
        collection(defaultDb, 'users', uid, 'noteTombstones'),
        { includeMetadataChanges: true },
        (snap) => handleTombstoneSnap(snap as any),
        () => {}
      );

  return () => {
    noteClearSet?.delete(handleExplicitClear);
    unsubAndroid();
    unsubDefault();
    unsubAndroidTombstones();
    unsubDefaultTombstones();
  };
}

export function subscribeToKeepTombstones(
  uid: string,
  onUpdate: (deletedKeepIds: Set<string>) => void
): () => void {
  const deletedMap = new Map<string, KeepTombstone>(
    Object.entries(getLocalKeepTombstones(uid))
  );

  const emit = () => {
    onUpdate(new Set(deletedMap.keys()));
  };
  emit();

  const handleExplicitClear = (clearedExtIds: string[]) => {
    let changed = false;
    for (const extId of clearedExtIds) {
      if (deletedMap.delete(extId)) changed = true;
    }
    if (changed) emit();
  };

  let keepClearSet = activeKeepTombstoneClearListeners.get(uid);
  if (!keepClearSet) {
    keepClearSet = new Set();
    activeKeepTombstoneClearListeners.set(uid, keepClearSet);
  }
  keepClearSet.add(handleExplicitClear);

  const handleSnap = (snapshot: {
    docs: Array<{ id: string; data: () => DocumentData; metadata: { hasPendingWrites: boolean } }>;
    docChanges: () => Array<{
      type: 'added' | 'modified' | 'removed';
      doc: { id: string; data: () => DocumentData; metadata: { hasPendingWrites: boolean } };
    }>;
  }) => {
    let changed = false;
    const removedExtIds: string[] = [];
    for (const change of snapshot.docChanges()) {
      if (change.type === 'removed' && !change.doc.metadata.hasPendingWrites) {
        const extId = String(change.doc.data().externalKeepId || '').trim();
        if (extId && deletedMap.delete(extId)) {
          changed = true;
        }
        if (extId) removedExtIds.push(extId);
      }
    }
    if (removedExtIds.length > 0) {
      removeLocalKeepTombstones(uid, removedExtIds);
    }

    for (const d of snapshot.docs) {
      if (d.metadata.hasPendingWrites) continue;
      const data = d.data();
      const extId = String(data.externalKeepId || '').trim();
      if (!extId) continue;
      const tomb: KeepTombstone = {
        externalKeepId: extId,
        noteId: String(data.noteId || ''),
        userId: String(data.userId || uid),
        deletedAt: toEpochMs(data.deletedAtMs ?? data.deletedAt, Date.now()),
      };
      const clearedExtAt = recentlyClearedKeepTombstones.get(uid)?.get(extId) ?? 0;
      const clearedNoteAt = tomb.noteId
        ? recentlyClearedNoteTombstones.get(uid)?.get(tomb.noteId) ?? 0
        : 0;
      if (tomb.deletedAt <= Math.max(clearedExtAt, clearedNoteAt)) {
        continue;
      }
      trackKeepTombstoneDocId(uid, extId, d.id);
      const prev = deletedMap.get(extId);
      if (!prev || tomb.deletedAt > prev.deletedAt) {
        deletedMap.set(extId, tomb);
        recordLocalKeepTombstone(uid, tomb);
        changed = true;
      }
    }
    if (changed) emit();
  };

  const unsubAndroid = onSnapshot(
    collection(androidDb, 'users', uid, 'keepTombstones'),
    { includeMetadataChanges: true },
    (snap) => handleSnap(snap as any),
    () => {}
  );
  const unsubDefault =
    getFirestoreDbHealth().default.status === 'unhealthy'
      ? () => {}
      : onSnapshot(
          collection(defaultDb, 'users', uid, 'keepTombstones'),
          { includeMetadataChanges: true },
          (snap) => handleSnap(snap as any),
          () => {}
        );

  return () => {
    keepClearSet?.delete(handleExplicitClear);
    unsubAndroid();
    unsubDefault();
  };
}

export function subscribeToSyncedLabels(
  uid: string,
  onUpdate: (labels: string[]) => void
): () => void {
  let latestMs = 0;

  const handleDoc = (data: DocumentData | undefined) => {
    if (!data || !Array.isArray(data.labels)) return;
    const updatedMs = toEpochMs(data.updatedAtMs ?? data.updatedAt, Date.now());
    if (updatedMs < latestMs) return;
    latestMs = updatedMs;
    const clean = Array.from(new Set(data.labels.map(String).map((s) => s.trim()).filter(Boolean)));
    saveCachedSyncedLabels(uid, clean);
    onUpdate(clean);
  };

  const unsubAndroid = onSnapshot(
    doc(androidDb, 'users', uid, 'syncMeta', 'labels'),
    (snap) => {
      if (snap.exists()) handleDoc(snap.data());
    },
    () => {}
  );
  const unsubDefault =
    getFirestoreDbHealth().default.status === 'unhealthy'
      ? () => {}
      : onSnapshot(
          doc(defaultDb, 'users', uid, 'syncMeta', 'labels'),
          (snap) => {
            if (snap.exists()) handleDoc(snap.data());
          },
          () => {}
        );

  return () => {
    unsubAndroid();
    unsubDefault();
  };
}

export async function saveSyncedLabelsToFirestore(
  uid: string,
  labels: string[]
): Promise<void> {
  const clean = Array.from(
    new Set(labels.map(String).map((s) => s.trim()).filter(Boolean))
  ).slice(0, 100);
  saveCachedSyncedLabels(uid, clean);
  const payload = {
    userId: uid,
    labels: clean,
    updatedAtMs: Date.now(),
    updatedAt: serverTimestamp(),
  };

  const [primary, secondary] = getOrderedDbTargets();
  const skipSecondary = getFirestoreDbHealth()[secondary.key].status === 'unhealthy';
  try {
    await setDoc(doc(primary.db, 'users', uid, 'syncMeta', 'labels'), payload, { merge: true });
    if (!skipSecondary) {
      setDoc(doc(secondary.db, 'users', uid, 'syncMeta', 'labels'), payload, { merge: true }).catch(
        () => {}
      );
    }
  } catch (err) {
    if (skipSecondary) {
      handleFirestoreError(err, OperationType.WRITE, `users/${uid}/syncMeta/labels`);
    }
    try {
      await setDoc(doc(secondary.db, 'users', uid, 'syncMeta', 'labels'), payload, {
        merge: true,
      });
    } catch {
      handleFirestoreError(err, OperationType.WRITE, `users/${uid}/syncMeta/labels`);
    }
  }
}

export function subscribeToEntitlement(
  uid: string,
  email: string | null | undefined,
  emailVerified: boolean,
  onUpdate: (state: EntitlementState) => void
): () => void {
  let adminAndroid = false;
  let adminDefault = false;
  let subAndroidActive = false;
  let subDefaultActive = false;
  let subAndroidEndMs: number | null = null;
  let subDefaultEndMs: number | null = null;

  const isAdminEmail =
    Boolean(emailVerified) && (email || '').toLowerCase() === 'tonygists@gmail.com';

  const emit = () => {
    const adminUnlocked = adminAndroid || adminDefault;
    const subActive = subAndroidActive || subDefaultActive;
    const subPeriodEndMs =
      subAndroidEndMs && subDefaultEndMs
        ? Math.max(subAndroidEndMs, subDefaultEndMs)
        : subDefaultEndMs ?? subAndroidEndMs ?? null;
    if (isAdminEmail || adminUnlocked) {
      onUpdate({
        tier: 'admin',
        hasPremiumAccess: true,
        label: isAdminEmail ? 'Verified Admin' : 'Admin Access',
        currentPeriodEndMs: subPeriodEndMs,
      });
    } else if (subActive) {
      onUpdate({
        tier: 'premium',
        hasPremiumAccess: true,
        label: 'Premium Plan',
        currentPeriodEndMs: subPeriodEndMs,
      });
    } else {
      onUpdate({
        tier: 'free',
        hasPremiumAccess: false,
        label: 'Standard Plan',
        currentPeriodEndMs: null,
      });
    }
  };

  emit();

  const listenAdmin = (targetDb: Firestore, isDefault: boolean) =>
    onSnapshot(
      doc(targetDb, 'users', uid, 'adminAccess', 'current'),
      (snap) => {
        const unlocked = snap.exists()
          ? snap.data().unlocked === true && snap.data().revokedAtMs == null
          : false;
        if (isDefault) adminDefault = unlocked;
        else adminAndroid = unlocked;
        emit();
      },
      () => {
        if (isDefault) adminDefault = false;
        else adminAndroid = false;
        emit();
      }
    );

  const listenSub = (targetDb: Firestore, isDefault: boolean) =>
    onSnapshot(
      doc(targetDb, 'users', uid, 'subscription', 'current'),
      (snap) => {
        let active = false;
        let endMsVal: number | null = null;
        if (snap.exists()) {
          const d = snap.data();
          const status = String(d.status || 'inactive');
          const endMs = typeof d.currentPeriodEndMs === 'number' ? d.currentPeriodEndMs : 0;
          endMsVal = endMs || null;
          active = ['active', 'non_renewing'].includes(status) && endMs > Date.now();
        }
        if (isDefault) {
          subDefaultActive = active;
          subDefaultEndMs = endMsVal;
        } else {
          subAndroidActive = active;
          subAndroidEndMs = endMsVal;
        }
        emit();
      },
      () => {
        if (isDefault) subDefaultActive = false;
        else subAndroidActive = false;
        emit();
      }
    );

  const skipDefaultEnt = getFirestoreDbHealth().default.status === 'unhealthy';
  const unsubAdminAndroid = listenAdmin(androidDb, false);
  const unsubAdminDefault = skipDefaultEnt ? () => {} : listenAdmin(defaultDb, true);
  const unsubSubAndroid = listenSub(androidDb, false);
  const unsubSubDefault = skipDefaultEnt ? () => {} : listenSub(defaultDb, true);

  return () => {
    unsubAdminAndroid();
    unsubAdminDefault();
    unsubSubAndroid();
    unsubSubDefault();
  };
}

export function truncateUtf8(input: string, maxBytes: number): string {
  const str = String(input || '');
  if (maxBytes <= 0 || !str) return '';
  if (typeof TextEncoder === 'undefined') {
    return str.slice(0, maxBytes);
  }
  const encoder = new TextEncoder();
  if (encoder.encode(str).length <= maxBytes) {
    return str;
  }
  // Binary search UTF-16 slice length that fits cleanly within maxBytes without splitting surrogates
  let low = 0;
  let high = str.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encoder.encode(str.slice(0, mid)).length <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  let end = low;
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
  }
  return str.slice(0, end);
}

function clampNonNegativeMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.round(value));
}

function sanitizeNotePayload(uid: string, patch: Partial<Note>) {
  const payload: Record<string, any> = {
    userId: uid,
    sourcePlatform: 'web',
    updatedAt: serverTimestamp(),
  };

  if (patch.title !== undefined) payload.title = truncateUtf8(String(patch.title), 5000);
  if (patch.content !== undefined) payload.content = truncateUtf8(String(patch.content), 200000);
  if (patch.color !== undefined) payload.color = truncateUtf8(normalizeHexColor(patch.color), 32);

  if (patch.isPinned !== undefined) {
    payload.isPinned = Boolean(patch.isPinned);
    payload.pinned = Boolean(patch.isPinned);
  }
  if (patch.isStarred !== undefined) {
    payload.isStarred = Boolean(patch.isStarred);
    payload.starred = Boolean(patch.isStarred);
  }
  if (patch.isArchived !== undefined) {
    payload.isArchived = Boolean(patch.isArchived);
    payload.archived = Boolean(patch.isArchived);
  }
  if (patch.isInTrash !== undefined) {
    const trashed = Boolean(patch.isInTrash);
    payload.isInTrash = trashed;
    payload.inTrash = trashed;
    payload.isTrashed = trashed;
    payload.trashed = trashed;
    if (trashed) {
      payload.trashDeletedAt = Timestamp.now();
      payload.status = 'trashed';
      payload.isPinned = false;
      payload.pinned = false;
    } else {
      payload.isDeleted = false;
      payload.deleted = false;
      payload.permanentlyDeleted = false;
      payload.isPermanentlyDeleted = false;
      payload.deletedForever = false;
      payload.status = 'active';
      payload.deletedAt = null;
      payload.trashDeletedAt = deleteField();
      payload.trashedAt = deleteField();
    }
  }
  if (patch.labels !== undefined) {
    payload.labels = patch.labels.map(String).filter(Boolean).slice(0, 50);
  }
  if (patch.checklist !== undefined) {
    payload.checklist = patch.checklist.slice(0, 500).map((c) => ({
      id: truncateUtf8(String(c.id), 128),
      text: truncateUtf8(String(c.text || ''), 4000),
      isChecked: Boolean(c.isChecked),
    }));
  }
  if (patch.imageUris !== undefined) {
    payload.imageUris = patch.imageUris.map(String).filter(Boolean).slice(0, 50);
  }
  if (patch.drawingUris !== undefined) {
    payload.drawingUris = patch.drawingUris.map(String).filter(Boolean).slice(0, 50);
  }
  if (patch.audioUris !== undefined) {
    payload.audioUris = patch.audioUris.map(String).filter(Boolean).slice(0, 50);
  }
  if (patch.reminderTime !== undefined) {
    payload.reminderTime =
      patch.reminderTime === null ? null : clampNonNegativeMs(patch.reminderTime);
  }
  if (patch.importSource !== undefined) {
    payload.importSource = patch.importSource;
  }
  if (patch.externalKeepId !== undefined) {
    payload.externalKeepId = truncateUtf8(String(patch.externalKeepId), 512);
  }
  if (patch.importedAt !== undefined) {
    payload.importedAt = clampNonNegativeMs(patch.importedAt) ?? Date.now();
  }
  if (patch.lastSyncedAt !== undefined) {
    payload.lastSyncedAt = clampNonNegativeMs(patch.lastSyncedAt) ?? Date.now();
  }
  if (patch.importedFromEmail !== undefined) {
    payload.importedFromEmail = truncateUtf8(String(patch.importedFromEmail), 320);
  }
  if (patch.importedMethod !== undefined) {
    payload.importedMethod = patch.importedMethod;
  }

  return payload;
}

const inFlightNoteCreations = new Map<string, Promise<void>>();

async function withFirestoreTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err: any = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
          err.isTimeout = true;
          err.code = 'deadline-exceeded';
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function buildCreateNotePayload(
  uid: string,
  initial: Partial<Note> & { id?: string } = {}
) {
  const isInTrash = Boolean(initial.isInTrash);
  const isStarred = Boolean(initial.isStarred);
  const safeCreatedAtMs = clampNonNegativeMs(initial.createdAt);
  const safeUpdatedAtMs = clampNonNegativeMs(initial.updatedAt);
  const safeReminder =
    initial.reminderTime === null || initial.reminderTime === undefined
      ? null
      : clampNonNegativeMs(initial.reminderTime);
  const safeImportedAt =
    initial.importedAt !== undefined ? clampNonNegativeMs(initial.importedAt) : null;
  const safeLastSyncedAt =
    initial.lastSyncedAt !== undefined ? clampNonNegativeMs(initial.lastSyncedAt) : null;

  return {
    userId: uid,
    sourcePlatform: initial.sourcePlatform || 'web',
    title: truncateUtf8(String(initial.title || ''), 5000),
    content: truncateUtf8(String(initial.content || ''), 200000),
    color: truncateUtf8(normalizeHexColor(initial.color), 32),
    isPinned: isInTrash ? false : Boolean(initial.isPinned),
    pinned: isInTrash ? false : Boolean(initial.isPinned),
    isStarred,
    starred: isStarred,
    isArchived: isInTrash ? false : Boolean(initial.isArchived),
    archived: isInTrash ? false : Boolean(initial.isArchived),
    isInTrash,
    inTrash: isInTrash,
    isTrashed: isInTrash,
    trashed: isInTrash,
    isDeleted: false,
    deleted: false,
    permanentlyDeleted: false,
    isPermanentlyDeleted: false,
    deletedForever: false,
    deletedAt: isInTrash ? Timestamp.now() : null,
    status: isInTrash ? 'trashed' : 'active',
    trashDeletedAt: isInTrash ? Timestamp.now() : null,
    labels: (initial.labels || []).map(String).filter(Boolean).slice(0, 50),
    checklist: (initial.checklist || []).slice(0, 500).map((c) => ({
      id: truncateUtf8(String(c.id), 128),
      text: truncateUtf8(String(c.text || ''), 4000),
      isChecked: Boolean(c.isChecked),
    })),
    imageUris: (initial.imageUris || []).map(String).filter(Boolean).slice(0, 50),
    drawingUris: (initial.drawingUris || []).map(String).filter(Boolean).slice(0, 50),
    audioUris: (initial.audioUris || []).map(String).filter(Boolean).slice(0, 50),
    reminderTime: safeReminder,
    ...(initial.importSource ? { importSource: initial.importSource } : {}),
    ...(initial.externalKeepId
      ? { externalKeepId: truncateUtf8(String(initial.externalKeepId), 512) }
      : {}),
    ...(safeImportedAt !== null ? { importedAt: safeImportedAt } : {}),
    ...(safeLastSyncedAt !== null ? { lastSyncedAt: safeLastSyncedAt } : {}),
    ...(initial.importedFromEmail
      ? { importedFromEmail: truncateUtf8(String(initial.importedFromEmail), 320) }
      : {}),
    ...(initial.importedMethod ? { importedMethod: initial.importedMethod } : {}),
    createdAtMs: safeCreatedAtMs ?? Date.now(),
    updatedAtMs: safeUpdatedAtMs ?? Date.now(),
    createdAt:
      safeCreatedAtMs !== null
        ? Timestamp.fromMillis(safeCreatedAtMs)
        : serverTimestamp(),
    updatedAt:
      safeUpdatedAtMs !== null
        ? Timestamp.fromMillis(safeUpdatedAtMs)
        : serverTimestamp(),
  };
}

export interface BatchUpsertNoteItem {
  id: string;
  mode: 'create' | 'update';
  data: Partial<Note>;
}

const SERVER_TIMESTAMP_SENTINEL = JSON.stringify(serverTimestamp());
const DELETE_FIELD_SENTINEL = JSON.stringify(deleteField());

function isServerTimestampSentinel(val: unknown): boolean {
  if (!val || typeof val !== 'object') return false;
  if ((val as any)?._methodName === 'serverTimestamp') return true;
  try {
    return JSON.stringify(val) === SERVER_TIMESTAMP_SENTINEL;
  } catch {
    return false;
  }
}

function isDeleteFieldSentinel(val: unknown): boolean {
  if (!val || typeof val !== 'object') return false;
  if ((val as any)?._methodName === 'deleteField') return true;
  try {
    return JSON.stringify(val) === DELETE_FIELD_SENTINEL;
  } catch {
    return false;
  }
}

export function encodeFirestoreRestValue(val: unknown): Record<string, any> {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (val instanceof Timestamp || (typeof (val as any)?.toMillis === 'function' && typeof (val as any)?.seconds === 'number')) {
    const ms = typeof (val as any).toMillis === 'function'
      ? (val as any).toMillis()
      : Math.round((val as any).seconds * 1000 + Number((val as any).nanoseconds || 0) / 1e6);
    return { timestampValue: new Date(Math.max(0, ms)).toISOString() };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => encodeFirestoreRestValue(item)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = encodeFirestoreRestValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function buildRestCommitWrites(params: {
  projectId: string;
  databaseId: string;
  uid: string;
  items: BatchUpsertNoteItem[];
  stripCreatedAt?: boolean;
}): Array<Record<string, any>> {
  const { projectId, databaseId, uid, items, stripCreatedAt = false } = params;
  return items.map((entry) => {
    const rawPayload =
      entry.mode === 'create'
        ? buildCreateNotePayload(uid, { ...entry.data, id: entry.id })
        : sanitizeNotePayload(uid, entry.data);
    const docName = `projects/${projectId}/databases/${databaseId}/documents/users/${uid}/notes/${entry.id}`;
    const fields: Record<string, any> = {};
    const fieldPaths: string[] = [];
    const fieldTransforms: Array<Record<string, any>> = [];

    for (const [key, value] of Object.entries(rawPayload)) {
      if (value === undefined) continue;
      if (stripCreatedAt && key === 'createdAt') continue;
      if (isServerTimestampSentinel(value)) {
        fieldTransforms.push({
          fieldPath: key,
          setToServerValue: 'REQUEST_TIME',
        });
        continue;
      }
      if (isDeleteFieldSentinel(value)) {
        fieldPaths.push(key);
        continue;
      }
      fields[key] = encodeFirestoreRestValue(value);
      fieldPaths.push(key);
    }

    const write: Record<string, any> = {
      update: {
        name: docName,
        fields,
      },
      updateMask: {
        fieldPaths,
      },
    };
    if (fieldTransforms.length > 0) {
      write.updateTransforms = fieldTransforms;
    }
    return write;
  });
}

async function commitUpsertBatchViaRest(
  uid: string,
  chunk: BatchUpsertNoteItem[],
  dbKey: FirestoreDbKey,
  timeoutMs: number,
  stripCreatedAt = false
): Promise<void> {
  if (typeof fetch !== 'function' || !FIREBASE_PROJECT_ID) {
    throw Object.assign(new Error('REST transport unavailable'), { code: 'unavailable' });
  }
  let token = await getFirebaseIdToken(false);
  if (!token) {
    token = await getFirebaseIdToken(true);
  }
  if (!token) {
    throw Object.assign(new Error('Firebase auth token missing for REST commit'), { code: 'unauthenticated' });
  }

  const dbId = getDatabaseIdForKey(dbKey);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/${encodeURIComponent(dbId)}/documents:commit`;

  const doCommit = async (bearerToken: string) => {
    const writes = buildRestCommitWrites({
      projectId: FIREBASE_PROJECT_ID,
      databaseId: dbId,
      uid,
      items: chunk,
      stripCreatedAt,
    });
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), Math.max(2_000, timeoutMs));
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify({ writes }),
        signal: controller?.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const lower = errText.toLowerCase();
        let code = 'unavailable';
        if (res.status === 401) code = 'unauthenticated';
        else if (res.status === 403) code = 'permission-denied';
        else if (res.status === 404) code = 'not-found';
        else if (res.status === 400) code = 'invalid-argument';
        else if (res.status === 429) code = 'resource-exhausted';
        else if (res.status === 504 || lower.includes('deadline')) code = 'deadline-exceeded';
        throw Object.assign(new Error(`Firestore REST commit HTTP ${res.status}: ${errText.slice(0, 240)}`), {
          code,
          status: res.status,
        });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw Object.assign(new Error(`Firestore REST commit timed out after ${Math.round(timeoutMs / 1000)}s`), {
          code: 'deadline-exceeded',
          isTimeout: true,
        });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    await doCommit(token);
  } catch (err: any) {
    if (err?.code === 'unauthenticated' || err?.status === 401) {
      const refreshed = await getFirebaseIdToken(true);
      if (refreshed) {
        await doCommit(refreshed);
        return;
      }
    }
    throw err;
  }
}

/**
 * Bulk writes up to 10 notes per Firestore WriteBatch with hard timeout protection,
 * REST `:commit` fallback when WebChannel stalls, and health-aware DB routing.
 */
export async function batchUpsertNotesInFirestore(
  uid: string,
  items: BatchUpsertNoteItem[],
  timeoutMs = 20_000
): Promise<void> {
  if (items.length === 0) return;
  await ensureFirestoreDbHealthProbed(1_500);
  const path = `users/${uid}/notes`;
  const MAX_OPS_PER_BATCH = 10;

  for (let offset = 0; offset < items.length; offset += MAX_OPS_PER_BATCH) {
    const chunk = items.slice(offset, offset + MAX_OPS_PER_BATCH);

    const recordCommitSuccess = (dbKey: FirestoreDbKey) => {
      markFirestoreDbHealthy(dbKey);
      preferredDbKey = dbKey;
      for (const entry of chunk) {
        const existing = noteDbTracker.get(entry.id) || new Set<FirestoreDbKey>();
        existing.add(dbKey);
        noteDbTracker.set(entry.id, existing);
      }
    };

    const commitToDb = async (
      targetDb: Firestore,
      dbKey: FirestoreDbKey,
      stripCreatedAt = false
    ) => {
      const batch = writeBatch(targetDb);
      for (const entry of chunk) {
        const ref = doc(targetDb, 'users', uid, 'notes', entry.id);
        let payload =
          entry.mode === 'create'
            ? buildCreateNotePayload(uid, { ...entry.data, id: entry.id })
            : sanitizeNotePayload(uid, entry.data);
        if (stripCreatedAt && 'createdAt' in payload) {
          const { createdAt: _omitCreatedAt, ...rest } = payload;
          payload = rest as typeof payload;
        }
        batch.set(ref, payload, { merge: true });
      }
      await withFirestoreTimeout(
        batch.commit(),
        timeoutMs,
        `Firestore batch upsert (${chunk.length} notes)`
      );
      recordCommitSuccess(dbKey);
    };

    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    const isTransportFailure = (err: any) => {
      const code = String(err?.code || '').toLowerCase();
      return (
        Boolean(err?.isTimeout) ||
        code === 'deadline-exceeded' ||
        code === 'unavailable' ||
        String(err?.message || '').toLowerCase().includes('timed out')
      );
    };

    const [primary, secondary] = getOrderedDbTargets();
    try {
      await commitToDb(primary.db, primary.key, false);
    } catch (primaryError: any) {
      if (isOnline && isTransportFailure(primaryError) && typeof fetch === 'function') {
        try {
          await commitUpsertBatchViaRest(uid, chunk, primary.key, timeoutMs, false);
          recordCommitSuccess(primary.key);
          continue;
        } catch (restErr: any) {
          const restCode = String(restErr?.code || '').toLowerCase();
          if (restCode === 'permission-denied') {
            try {
              await commitUpsertBatchViaRest(uid, chunk, primary.key, timeoutMs, true);
              recordCommitSuccess(primary.key);
              continue;
            } catch {
              // Fall through to SDK/secondary handling
            }
          }
        }
      }

      markDbHealthFromError(primary.key, primaryError, 'db');
      const code = String(primaryError?.code || '').toLowerCase();
      const msg = String(primaryError?.message || '').toLowerCase();
      let recovered = false;
      if (
        code.includes('permission-denied') ||
        code.includes('unauthenticated') ||
        msg.includes('insufficient permissions')
      ) {
        await getFirebaseIdToken(true).catch(() => null);
        // Retry without createdAt in case existing server doc has an immutable createdAt timestamp
        try {
          await commitToDb(primary.db, primary.key, true);
          recovered = true;
        } catch (retryPrimaryErr) {
          markDbHealthFromError(primary.key, retryPrimaryErr, 'db');
        }
      }
      if (!recovered) {
        const skipDeadSecondary =
          getFirestoreDbHealth()[secondary.key].status === 'unhealthy';
        if (skipDeadSecondary) {
          handleFirestoreError(primaryError, OperationType.WRITE, path);
        }
        console.warn('[Firestore] Primary batch upsert failed, failing over to secondary DB:', {
          uid,
          path,
          count: chunk.length,
          primaryDb: primary.key,
          secondaryDb: secondary.key,
          code: code || 'unknown',
        });
        try {
          await commitToDb(secondary.db, secondary.key, false);
        } catch (secondaryError: any) {
          try {
            await commitToDb(secondary.db, secondary.key, true);
          } catch (finalSecondaryErr: any) {
            markDbHealthFromError(secondary.key, finalSecondaryErr || secondaryError, 'db');
            handleFirestoreError(finalSecondaryErr || secondaryError || primaryError, OperationType.WRITE, path);
          }
        }
      }
    }
  }
}

export async function createNoteInFirestore(
  uid: string,
  initial: Partial<Note> & { id?: string } = {},
  timeoutMs = 15_000
): Promise<string> {
  await ensureFirestoreDbHealthProbed(1_500);
  const noteId = initial.id || safeRandomId();
  const path = `users/${uid}/notes/${noteId}`;
  const payload = buildCreateNotePayload(uid, { ...initial, id: noteId });
  const { createdAt: _omitCreatedAt, ...mergeSafePayload } = payload;

  const tryCreateWithPayload = async (
    targetDb: Firestore,
    key: FirestoreDbKey,
    dataPayload: Record<string, any>
  ) => {
    await withFirestoreTimeout(
      setDoc(doc(targetDb, 'users', uid, 'notes', noteId), dataPayload, { merge: true }),
      timeoutMs,
      'Firestore note create'
    );
    markFirestoreDbHealthy(key);
    preferredDbKey = key;
    noteDbTracker.set(noteId, new Set([key]));
  };

  const runCreate = async () => {
    const [primary, secondary] = getOrderedDbTargets();
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    try {
      await tryCreateWithPayload(primary.db, primary.key, payload);
    } catch (primaryError: any) {
      const code = String(primaryError?.code || '').toLowerCase();
      const msg = String(primaryError?.message || '').toLowerCase();
      if (
        isOnline &&
        (Boolean(primaryError?.isTimeout) || code === 'deadline-exceeded' || code === 'unavailable' || msg.includes('timed out')) &&
        typeof fetch === 'function'
      ) {
        try {
          await commitUpsertBatchViaRest(
            uid,
            [{ id: noteId, mode: 'create', data: { ...initial, id: noteId } }],
            primary.key,
            timeoutMs,
            false
          );
          markFirestoreDbHealthy(primary.key);
          preferredDbKey = primary.key;
          noteDbTracker.set(noteId, new Set([primary.key]));
          return;
        } catch {
          // Fall through to standard retry/failover
        }
      }

      markDbHealthFromError(primary.key, primaryError, 'db');
      if (
        code.includes('permission-denied') ||
        code.includes('unauthenticated') ||
        msg.includes('insufficient permissions')
      ) {
        await getFirebaseIdToken(true).catch(() => null);
        try {
          await tryCreateWithPayload(primary.db, primary.key, mergeSafePayload);
          return;
        } catch (retryPrimaryErr) {
          markDbHealthFromError(primary.key, retryPrimaryErr, 'db');
        }
      }

      const skipDeadSecondary =
        getFirestoreDbHealth()[secondary.key].status === 'unhealthy';
      if (skipDeadSecondary) {
        handleFirestoreError(primaryError, OperationType.CREATE, path);
      }

      try {
        await tryCreateWithPayload(secondary.db, secondary.key, payload);
      } catch (secondaryError: any) {
        try {
          await tryCreateWithPayload(secondary.db, secondary.key, mergeSafePayload);
        } catch (finalSecondaryErr: any) {
          markDbHealthFromError(secondary.key, finalSecondaryErr || secondaryError, 'db');
          handleFirestoreError(finalSecondaryErr || secondaryError || primaryError, OperationType.CREATE, path);
        }
      }
    }
  };

  const creationPromise = runCreate().finally(() => {
    inFlightNoteCreations.delete(noteId);
  });
  inFlightNoteCreations.set(noteId, creationPromise);
  await creationPromise;
  return noteId;
}

export async function fetchRemoteNoteAndTombstone(
  uid: string,
  noteId: string
): Promise<{ note: Note | null; tombstone: NoteTombstone | null }> {
  let latestNote: Note | null = null;
  let latestTomb: NoteTombstone | null = getLocalNoteTombstones(uid)[noteId] || null;

  await Promise.allSettled(
    [androidDb, defaultDb].map(async (targetDb) => {
      const [noteSnap, tombSnap] = await Promise.all([
        getDoc(doc(targetDb, 'users', uid, 'notes', noteId)).catch(() => null),
        getDoc(doc(targetDb, 'users', uid, 'noteTombstones', noteId)).catch(() => null),
      ]);
      if (noteSnap && noteSnap.exists()) {
        const parsed = parseDocToNote(noteSnap.id, noteSnap.data(), noteSnap.metadata.hasPendingWrites);
        if (!latestNote || parsed.updatedAt >= latestNote.updatedAt) {
          latestNote = parsed;
        }
      }
      if (tombSnap && tombSnap.exists()) {
        const parsedTomb = parseDocToNoteTombstone(tombSnap.id, tombSnap.data());
        if (!latestTomb || parsedTomb.deletedAt >= latestTomb.deletedAt) {
          latestTomb = parsedTomb;
        }
      }
    })
  );

  return { note: latestNote, tombstone: latestTomb };
}

export function mergeUniqueMediaUrls(
  existing: string[] | undefined,
  additions: string[] | undefined,
  maxItems = 50
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [existing || [], additions || []]) {
    for (const raw of list) {
      const clean = String(raw || '').trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= maxItems) return out;
    }
  }
  return out;
}

export interface UpdateNoteOptions {
  skipTombstoneOnNotFound?: boolean;
  ensureNoteData?: Partial<Note>;
}

export async function updateNoteInFirestore(
  uid: string,
  noteId: string,
  patch: Partial<Note>,
  timeoutMs = 8_000,
  options?: UpdateNoteOptions
): Promise<void> {
  const pendingCreate = inFlightNoteCreations.get(noteId);
  if (pendingCreate) {
    await pendingCreate.catch(() => {});
  }

  // Tombstone guard: never update/resurrect a note permanently deleted locally or remotely
  const localTomb = getLocalNoteTombstones(uid)[noteId];
  if (localTomb) {
    return;
  }

  const path = `users/${uid}/notes/${noteId}`;
  const payload = sanitizeNotePayload(uid, patch);
  const trackedTargets = getTargetDbsForNote(noteId);
  const orderedAll = getOrderedDbTargets();
  const seenKeys = new Set(trackedTargets.map((t) => t.key));
  const fallbackTargets = orderedAll.filter((t) => !seenKeys.has(t.key));

  let lastError: unknown = null;
  let succeeded = false;
  let allNotFound = true;

  const tryTargets = async (list: typeof trackedTargets) => {
    for (const target of list) {
      try {
        await withFirestoreTimeout(
          updateDoc(doc(target.db, 'users', uid, 'notes', noteId), payload),
          timeoutMs,
          'Firestore note update'
        );
        succeeded = true;
        allNotFound = false;
        const set = noteDbTracker.get(noteId) || new Set<'android' | 'default'>();
        set.add(target.key);
        noteDbTracker.set(noteId, set);
      } catch (err: any) {
        const code = String(err?.code || '');
        if (code === 'not-found') {
          continue;
        }
        allNotFound = false;
        lastError = err;
      }
    }
  };

  await tryTargets(trackedTargets);
  if (!succeeded && fallbackTargets.length > 0) {
    await tryTargets(fallbackTargets);
  }

  if (!succeeded && allNotFound) {
    if (options?.ensureNoteData) {
      const createPayload = buildCreateNotePayload(uid, {
        ...options.ensureNoteData,
        ...patch,
        id: noteId,
      });
      for (const target of orderedAll) {
        try {
          await withFirestoreTimeout(
            setDoc(doc(target.db, 'users', uid, 'notes', noteId), createPayload, { merge: true }),
            timeoutMs,
            'Firestore note ensure-create'
          );
          preferredDbKey = target.key;
          noteDbTracker.set(noteId, new Set([target.key]));
          return;
        } catch (err) {
          lastError = err;
        }
      }
      if (lastError) {
        handleFirestoreError(lastError, OperationType.UPDATE, path);
      }
    }

    if (options?.skipTombstoneOnNotFound) {
      return;
    }

    // Confirm document is absent from all DBs and record local tombstone so UI converges cleanly
    const now = Date.now();
    noteDbTracker.delete(noteId);
    cancelQueuedMutationsForNote(uid, noteId);
    removeNoteFromLocalCache(uid, noteId);
    recordLocalNoteTombstone(uid, {
      noteId,
      userId: uid,
      deletedAt: now,
      deletedByPlatform: 'android',
    });
    return;
  }

  if (!succeeded && lastError) {
    handleFirestoreError(lastError, OperationType.UPDATE, path);
  }
}

export interface NoteAttachmentAddition {
  imageUris?: string[];
  drawingUris?: string[];
  audioUris?: string[];
}

/**
 * Safely attaches uploaded media URLs to a Firestore note document by:
 * 1) Reading existing imageUris/drawingUris/audioUris so existing attachments and note content are NEVER overwritten.
 * 2) Deduplicating URLs so retries never create duplicate attachments.
 * 3) Ensuring the note document exists first (via ensureNoteData if needed) and falling back cleanly across databases.
 */
export async function appendNoteAttachmentsInFirestore(
  uid: string,
  noteId: string,
  addition: NoteAttachmentAddition,
  options: {
    ensureNoteData?: Partial<Note>;
    timeoutMs?: number;
  } = {}
): Promise<{ imageUris: string[]; drawingUris: string[]; audioUris: string[] }> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const pendingCreate = inFlightNoteCreations.get(noteId);
  if (pendingCreate) {
    await pendingCreate.catch(() => {});
  }

  const localTomb = getLocalNoteTombstones(uid)[noteId];
  if (localTomb) {
    return { imageUris: [], drawingUris: [], audioUris: [] };
  }

  const addImages = (addition.imageUris || []).map(String).map((s) => s.trim()).filter(Boolean);
  const addDrawings = (addition.drawingUris || []).map(String).map((s) => s.trim()).filter(Boolean);
  const addAudios = (addition.audioUris || []).map(String).map((s) => s.trim()).filter(Boolean);

  const trackedTargets = getTargetDbsForNote(noteId);
  const orderedAll = getOrderedDbTargets();
  const seenKeys = new Set(trackedTargets.map((t) => t.key));
  const candidateDbs = [...trackedTargets, ...orderedAll.filter((t) => !seenKeys.has(t.key))];

  const path = `users/${uid}/notes/${noteId}`;
  let lastError: unknown = null;
  let resultArrays: { imageUris: string[]; drawingUris: string[]; audioUris: string[] } | null = null;
  let foundAnyDoc = false;
  let refreshedAuthOnce = false;
  const existingDocsByDb = new Map<'android' | 'default', DocumentData>();

  const buildMergedPatch = (existingData: DocumentData | undefined) => {
    const existingImages = mergeUniqueMediaUrls(
      extractStringArray(existingData?.imageUris),
      extractStringArray(existingData?.images),
      50
    );
    const existingDrawings = mergeUniqueMediaUrls(
      extractStringArray(existingData?.drawingUris),
      extractStringArray(existingData?.drawings),
      50
    );
    const existingAudios = mergeUniqueMediaUrls(
      extractStringArray(existingData?.audioUris),
      extractStringArray(existingData?.audios),
      50
    );
    const mergedImages = mergeUniqueMediaUrls(existingImages, addImages, 50);
    const mergedDrawings = mergeUniqueMediaUrls(existingDrawings, addDrawings, 50);
    const mergedAudios = mergeUniqueMediaUrls(existingAudios, addAudios, 50);

    const patchPayload: Record<string, any> = {
      userId: uid,
      sourcePlatform: 'web',
      lastSyncedAt: Date.now(),
      updatedAt: serverTimestamp(),
    };
    if (addImages.length > 0) patchPayload.imageUris = mergedImages;
    if (addDrawings.length > 0) patchPayload.drawingUris = mergedDrawings;
    if (addAudios.length > 0) patchPayload.audioUris = mergedAudios;
    return { mergedImages, mergedDrawings, mergedAudios, patchPayload };
  };

  for (const target of candidateDbs) {
    const attemptTargetUpdate = async (): Promise<{
      imageUris: string[];
      drawingUris: string[];
      audioUris: string[];
    } | null> => {
      const ref = doc(target.db, 'users', uid, 'notes', noteId);
      const snap = await withFirestoreTimeout(
        getDoc(ref),
        timeoutMs,
        'Firestore read note before attachment update'
      );
      if (!snap.exists()) {
        return null;
      }
      foundAnyDoc = true;
      const existingData = snap.data();
      existingDocsByDb.set(target.key, existingData);
      const { mergedImages, mergedDrawings, mergedAudios, patchPayload } =
        buildMergedPatch(existingData);

      await withFirestoreTimeout(
        updateDoc(ref, patchPayload),
        timeoutMs,
        'Firestore note attachment update'
      );

      preferredDbKey = target.key;
      const set = noteDbTracker.get(noteId) || new Set<'android' | 'default'>();
      set.add(target.key);
      noteDbTracker.set(noteId, set);

      return {
        imageUris: mergedImages,
        drawingUris: mergedDrawings,
        audioUris: mergedAudios,
      };
    };

    try {
      const updated = await attemptTargetUpdate();
      if (updated) {
        resultArrays = updated;
        break;
      }
    } catch (err: any) {
      lastError = err;
      const info = formatBulkFirestoreError(err);
      if (
        (info.code === 'permission-denied' || info.code === 'unauthenticated') &&
        !refreshedAuthOnce
      ) {
        refreshedAuthOnce = true;
        await getFirebaseIdToken(true).catch(() => null);
        try {
          const retried = await attemptTargetUpdate();
          if (retried) {
            resultArrays = retried;
            break;
          }
        } catch (retryErr) {
          lastError = retryErr;
        }
      }
    }
  }

  if (resultArrays) {
    // Best-effort sync to any other tracked DB copy
    const otherTracked = candidateDbs.filter(
      (t) => t.key !== preferredDbKey && noteDbTracker.get(noteId)?.has(t.key)
    );
    for (const other of otherTracked) {
      const otherPatch: Record<string, any> = {
        userId: uid,
        sourcePlatform: 'web',
        lastSyncedAt: Date.now(),
        updatedAt: serverTimestamp(),
      };
      if (addImages.length > 0) otherPatch.imageUris = resultArrays.imageUris;
      if (addDrawings.length > 0) otherPatch.drawingUris = resultArrays.drawingUris;
      if (addAudios.length > 0) otherPatch.audioUris = resultArrays.audioUris;
      updateDoc(doc(other.db, 'users', uid, 'notes', noteId), otherPatch).catch(() => {});
    }
    return resultArrays;
  }

  // Fallback: ensure the note exists with merged attachments on a writable DB without ever violating createdAt immutability
  if (options.ensureNoteData || !foundAnyDoc) {
    if (options.ensureNoteData) {
      const mergedImages = mergeUniqueMediaUrls(options.ensureNoteData.imageUris, addImages, 50);
      const mergedDrawings = mergeUniqueMediaUrls(options.ensureNoteData.drawingUris, addDrawings, 50);
      const mergedAudios = mergeUniqueMediaUrls(options.ensureNoteData.audioUris, addAudios, 50);
      const createPayload = buildCreateNotePayload(uid, {
        ...options.ensureNoteData,
        id: noteId,
        imageUris: mergedImages,
        drawingUris: mergedDrawings,
        audioUris: mergedAudios,
        lastSyncedAt: Date.now(),
        updatedAt: Date.now(),
      });
      const { createdAt: _omitCreatedAt, ...mergeSafePayload } = createPayload;

      for (const target of orderedAll) {
        const ref = doc(target.db, 'users', uid, 'notes', noteId);
        const alreadyExistsOnTarget = existingDocsByDb.has(target.key);
        const payloadForTarget = alreadyExistsOnTarget ? mergeSafePayload : createPayload;
        try {
          await withFirestoreTimeout(
            setDoc(ref, payloadForTarget, { merge: true }),
            timeoutMs,
            'Firestore note create-with-attachments'
          );
          preferredDbKey = target.key;
          noteDbTracker.set(noteId, new Set([target.key]));
          return {
            imageUris: mergedImages,
            drawingUris: mergedDrawings,
            audioUris: mergedAudios,
          };
        } catch (err) {
          lastError = err;
          if (!alreadyExistsOnTarget) {
            try {
              await withFirestoreTimeout(
                setDoc(ref, mergeSafePayload, { merge: true }),
                timeoutMs,
                'Firestore note merge-attachments fallback'
              );
              preferredDbKey = target.key;
              noteDbTracker.set(noteId, new Set([target.key]));
              return {
                imageUris: mergedImages,
                drawingUris: mergedDrawings,
                audioUris: mergedAudios,
              };
            } catch (mergeErr) {
              lastError = mergeErr;
            }
          }
        }
      }
    } else if (!lastError) {
      throw new Error('Note could not be found to attach media.');
    }
  }

  if (lastError) {
    handleFirestoreError(lastError, OperationType.UPDATE, path);
  }
  return { imageUris: [], drawingUris: [], audioUris: [] };
}

export async function deleteNoteForeverInFirestore(
  uid: string,
  noteId: string,
  meta?: { externalKeepId?: string }
): Promise<void> {
  const path = `users/${uid}/notes/${noteId}`;
  const now = Date.now();
  const externalKeepId = meta?.externalKeepId;

  unmarkTombstonesClearedGuard(uid, noteId, externalKeepId);
  recordLocalNoteTombstone(uid, {
    noteId,
    userId: uid,
    deletedAt: now,
    deletedByPlatform: 'web',
    externalKeepId,
  });
  if (externalKeepId) {
    recordLocalKeepTombstone(uid, {
      externalKeepId,
      noteId,
      userId: uid,
      deletedAt: now,
    });
  }
  noteDbTracker.delete(noteId);
  cancelQueuedMutationsForNote(uid, noteId);
  removeNoteFromLocalCache(uid, noteId);

  let lastError: unknown = null;
  let succeeded = false;

  await Promise.all(
    getHealthyDbTargets().map(async ({ db: targetDb }) => {
      try {
        const batch = writeBatch(targetDb);
        batch.delete(doc(targetDb, 'users', uid, 'notes', noteId));
        batch.set(
          doc(targetDb, 'users', uid, 'noteTombstones', noteId),
          {
            noteId,
            userId: uid,
            deletedAt: Timestamp.fromMillis(now),
            deletedAtMs: now,
            deletedByPlatform: 'web',
            updatedAt: serverTimestamp(),
            ...(externalKeepId ? { externalKeepId } : {}),
          },
          { merge: true }
        );
        if (externalKeepId) {
          const keepDocId = computeSafeKeepTombstoneDocId(externalKeepId);
          batch.set(
            doc(targetDb, 'users', uid, 'keepTombstones', keepDocId),
            {
              externalKeepId,
              noteId,
              userId: uid,
              deletedAt: Timestamp.fromMillis(now),
              deletedAtMs: now,
            },
            { merge: true }
          );
        }
        await batch.commit();
        succeeded = true;
      } catch (err) {
        lastError = err;
      }
    })
  );

  if (!succeeded && lastError) {
    handleFirestoreError(lastError, OperationType.DELETE, path);
  }
}

export async function batchUpdateNotesInFirestore(
  uid: string,
  noteIds: string[],
  patch: Partial<Note>
): Promise<void> {
  if (noteIds.length === 0) return;
  const path = `users/${uid}/notes`;
  const payload = sanitizeNotePayload(uid, patch);
  const localTombs = getLocalNoteTombstones(uid);

  const byDb = new Map<Firestore, string[]>();
  for (const id of noteIds) {
    if (localTombs[id]) continue;
    for (const target of getTargetDbsForNote(id)) {
      if (!byDb.has(target.db)) byDb.set(target.db, []);
      byDb.get(target.db)!.push(id);
    }
  }

  try {
    for (const [tdb, ids] of byDb.entries()) {
      for (const id of ids) {
        await updateDoc(doc(tdb, 'users', uid, 'notes', id), payload).catch((err: any) => {
          if (err?.code === 'not-found') return;
          throw err;
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface BulkNoteFailure {
  noteId: string;
  title?: string;
  error: string;
  code?: string;
  retryable: boolean;
}

export interface BulkNoteOperationProgress {
  current: number;
  succeeded: number;
  failed: number;
  total: number;
  phase: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
  lastSucceededIds?: string[];
  lastFailedItems?: BulkNoteFailure[];
}

export interface BulkNoteOperationResult {
  total: number;
  succeededIds: string[];
  failedItems: BulkNoteFailure[];
  cancelled: boolean;
  elapsedMs: number;
}

export type BulkOperationDbKey = 'android' | 'default';

export interface BulkNoteOperationOptions {
  notesById?: Map<string, Note> | Record<string, Note>;
  chunkSize?: number;
  concurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  onProgress?: (progress: BulkNoteOperationProgress) => void;
  adapters?: {
    commitChunkBatch?: (
      uid: string,
      noteIds: string[],
      targetDbKey: BulkOperationDbKey
    ) => Promise<void>;
    updateSingleNote?: (
      uid: string,
      noteId: string,
      targetDbKey: BulkOperationDbKey
    ) => Promise<void>;
    refreshAuthToken?: () => Promise<string | null>;
    getTargetsForNote?: (noteId: string) => BulkOperationDbKey[];
    getAllOrderedTargets?: () => BulkOperationDbKey[];
  };
}

function getDbByKey(key: BulkOperationDbKey): Firestore {
  return key === 'android' ? androidDb : defaultDb;
}

function resolveNotesLookup(
  notesById?: Map<string, Note> | Record<string, Note>
): Map<string, Note> {
  if (!notesById) return new Map();
  if (notesById instanceof Map) return notesById;
  return new Map(Object.entries(notesById));
}

export function formatBulkFirestoreError(err: unknown): {
  message: string;
  code: string;
  retryable: boolean;
} {
  let rawMessage = err instanceof Error ? err.message : String(err || 'Unknown error');
  let rawCode = String((err as any)?.code || '').toLowerCase();

  // Strip JSON wrapper from handleFirestoreError if present
  if (rawMessage.startsWith('{') && rawMessage.includes('"authInfo"')) {
    try {
      const parsed = JSON.parse(rawMessage);
      if (parsed?.error) rawMessage = String(parsed.error);
    } catch {
      // Keep original string
    }
  }

  const lower = `${rawCode} ${rawMessage}`.toLowerCase();

  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return {
      code: 'permission-denied',
      message: 'Permission denied. Please verify account access or sign in again.',
      retryable: false,
    };
  }
  if (lower.includes('unauthenticated') || lower.includes('auth')) {
    return {
      code: 'unauthenticated',
      message: 'Session expired. Please sign in again and retry.',
      retryable: true,
    };
  }
  if (
    (err as any)?.isTimeout ||
    lower.includes('deadline-exceeded') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      code: 'deadline-exceeded',
      message: 'Request timed out waiting for cloud sync. Check your connection and retry.',
      retryable: true,
    };
  }
  if (
    lower.includes('unavailable') ||
    lower.includes('offline') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return {
      code: 'unavailable',
      message: 'Network unavailable or offline. Reconnect and retry failed notes.',
      retryable: true,
    };
  }
  if (lower.includes('not-found') || lower.includes('no document to update')) {
    return {
      code: 'not-found',
      message: 'Note could not be found in cloud storage.',
      retryable: false,
    };
  }
  if (lower.includes('resource-exhausted') || lower.includes('quota')) {
    return {
      code: 'resource-exhausted',
      message: 'Cloud write limit temporarily reached. Wait a moment and retry.',
      retryable: true,
    };
  }
  if (lower.includes('aborted')) {
    return {
      code: 'aborted',
      message: 'Operation was interrupted. Click Retry Failed to complete remaining notes.',
      retryable: true,
    };
  }

  return {
    code: rawCode || 'unknown',
    message: rawMessage.slice(0, 180) || 'Failed to update note.',
    retryable: true,
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function runResilientBulkNoteOperation(params: {
  uid: string;
  noteIds: string[];
  optionsOrCallback?: ((progress: BulkNoteOperationProgress) => void) | BulkNoteOperationOptions;
  defaultCommitChunk: (
    uid: string,
    chunkIds: string[],
    dbKey: BulkOperationDbKey,
    timeoutMs: number
  ) => Promise<void>;
  defaultUpdateSingle: (
    uid: string,
    noteId: string,
    dbKey: BulkOperationDbKey,
    timeoutMs: number
  ) => Promise<void>;
}): Promise<BulkNoteOperationResult> {
  const { uid, noteIds, optionsOrCallback, defaultCommitChunk, defaultUpdateSingle } = params;
  const startedAt = Date.now();

  const opts: BulkNoteOperationOptions =
    typeof optionsOrCallback === 'function'
      ? { onProgress: optionsOrCallback }
      : optionsOrCallback || {};

  const uniqueIds = Array.from(new Set(noteIds.map((id) => String(id || '').trim()).filter(Boolean)));
  const total = uniqueIds.length;
  if (total === 0) {
    return { total: 0, succeededIds: [], failedItems: [], cancelled: false, elapsedMs: 0 };
  }

  const notesMap = resolveNotesLookup(opts.notesById);
  const chunkSize = Math.max(1, Math.min(200, opts.chunkSize ?? 10));
  const concurrency = Math.max(1, Math.min(10, opts.concurrency ?? 5));
  const isBrowserOffline =
    !opts.adapters && typeof navigator !== 'undefined' && navigator.onLine === false;
  const timeoutMs = isBrowserOffline ? 1_200 : opts.timeoutMs ?? 8_000;
  const maxRetries = isBrowserOffline ? 0 : opts.maxRetries ?? 2;
  const retryBaseDelayMs = opts.retryBaseDelayMs ?? 300;
  const signal = opts.signal;
  const onProgress = opts.onProgress;

  const commitChunkFn =
    opts.adapters?.commitChunkBatch ||
    ((u: string, ids: string[], key: BulkOperationDbKey) =>
      defaultCommitChunk(u, ids, key, timeoutMs));
  const updateSingleFn =
    opts.adapters?.updateSingleNote ||
    ((u: string, id: string, key: BulkOperationDbKey) =>
      defaultUpdateSingle(u, id, key, Math.min(timeoutMs, 6_000)));
  const refreshAuthTokenFn =
    opts.adapters?.refreshAuthToken || (() => getFirebaseIdToken(true));

  const getTargetsForNoteFn =
    opts.adapters?.getTargetsForNote ||
    ((id: string): BulkOperationDbKey[] => getTargetDbsForNote(id).map((t) => t.key));
  const getAllOrderedTargetsFn =
    opts.adapters?.getAllOrderedTargets ||
    ((): BulkOperationDbKey[] => getOrderedDbTargets().map((t) => t.key));

  const succeededSet = new Set<string>();
  const failedMap = new Map<string, BulkNoteFailure>();
  const deprioritizedDbs = new Set<BulkOperationDbKey>();
  if (!opts.adapters) {
    const health = getFirestoreDbHealth();
    if (health.android.status === 'unhealthy' && health.default.status !== 'unhealthy') {
      deprioritizedDbs.add('android');
    } else if (health.default.status === 'unhealthy' && health.android.status !== 'unhealthy') {
      deprioritizedDbs.add('default');
    }
  }
  let cancelled = false;
  let refreshedAuthOnce = false;

  const isTransportDegradedCode = (code: string) =>
    code === 'deadline-exceeded' ||
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    code === 'not-found';

  const markDbDegraded = (key: BulkOperationDbKey, code: string) => {
    deprioritizedDbs.add(key);
    if (!opts.adapters && isTransportDegradedCode(code)) {
      markFirestoreDbUnhealthy(key, code);
    }
  };

  const orderWithHealth = (keys: BulkOperationDbKey[]): BulkOperationDbKey[] => {
    if (deprioritizedDbs.size === 0) return keys;
    const healthy = keys.filter((k) => !deprioritizedDbs.has(k));
    const degraded = keys.filter((k) => deprioritizedDbs.has(k));
    return [...healthy, ...degraded];
  };

  const emitProgress = (
    phase: BulkNoteOperationProgress['phase'],
    lastSucceededIds?: string[],
    lastFailedItems?: BulkNoteFailure[]
  ) => {
    onProgress?.({
      current: succeededSet.size + failedMap.size,
      succeeded: succeededSet.size,
      failed: failedMap.size,
      total,
      phase,
      lastSucceededIds,
      lastFailedItems,
    });
  };

  emitProgress('running');

  const processSingleNote = async (noteId: string): Promise<void> => {
    if (signal?.aborted || succeededSet.has(noteId)) return;

    const tracked = getTargetsForNoteFn(noteId);
    const allOrdered = getAllOrderedTargetsFn();
    const rawOrderedTargets: BulkOperationDbKey[] = [];
    for (const k of [...tracked, ...allOrdered]) {
      if (!rawOrderedTargets.includes(k)) rawOrderedTargets.push(k);
    }

    let lastErr: unknown = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        cancelled = true;
        return;
      }

      if (attempt > 0) {
        await sleepAbortable(retryBaseDelayMs * Math.pow(2, attempt - 1), signal);
        if (signal?.aborted) {
          cancelled = true;
          return;
        }
      }

      const orderedTargets = orderWithHealth(rawOrderedTargets);
      let shouldRetryAttempt = false;
      const failedInAttempt: Array<{ key: BulkOperationDbKey; code: string }> = [];

      for (const dbKey of orderedTargets) {
        if (signal?.aborted) {
          cancelled = true;
          return;
        }

        try {
          await updateSingleFn(uid, noteId, dbKey);

          for (const bad of failedInAttempt) {
            if (bad.key !== dbKey) markDbDegraded(bad.key, bad.code);
          }

          // Best-effort secondary mirror if tracked on other healthy DBs
          const otherTargets = tracked.filter((k) => k !== dbKey && !deprioritizedDbs.has(k));
          for (const extraKey of otherTargets) {
            updateSingleFn(uid, noteId, extraKey).catch(() => {});
          }

          succeededSet.add(noteId);
          failedMap.delete(noteId);
          emitProgress('running', [noteId], undefined);
          return;
        } catch (err) {
          lastErr = err;
          const info = formatBulkFirestoreError(err);

          if (info.code === 'not-found') {
            failedInAttempt.push({ key: dbKey, code: info.code });
            // Try fallback DB target immediately
            continue;
          }

          if (isTransportDegradedCode(info.code)) {
            failedInAttempt.push({ key: dbKey, code: info.code });
            markDbDegraded(dbKey, info.code);
          }

          if (
            (info.code === 'permission-denied' || info.code === 'unauthenticated') &&
            !refreshedAuthOnce
          ) {
            refreshedAuthOnce = true;
            await refreshAuthTokenFn().catch(() => null);
            try {
              await updateSingleFn(uid, noteId, dbKey);
              succeededSet.add(noteId);
              failedMap.delete(noteId);
              emitProgress('running', [noteId], undefined);
              return;
            } catch (retryAuthErr) {
              lastErr = retryAuthErr;
            }
          }

          if (formatBulkFirestoreError(lastErr).retryable) {
            shouldRetryAttempt = true;
          }
        }
      }

      if (!shouldRetryAttempt) {
        break;
      }
    }

    const formatted = formatBulkFirestoreError(lastErr || new Error('Note update failed'));
    const failure: BulkNoteFailure = {
      noteId,
      title: notesMap.get(noteId)?.title || undefined,
      error: formatted.message,
      code: formatted.code,
      retryable: formatted.retryable,
    };
    failedMap.set(noteId, failure);
    emitProgress('running', undefined, [failure]);
  };

  for (let offset = 0; offset < uniqueIds.length; offset += chunkSize) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }

    const chunk = uniqueIds.slice(offset, offset + chunkSize);

    // Group chunk notes by their primary tracked DB (deprioritizing any DB that failed transport earlier)
    const groupsByPrimaryDb = new Map<BulkOperationDbKey, string[]>();
    const defaultOrdered = orderWithHealth(getAllOrderedTargetsFn());
    for (const id of chunk) {
      const targets = orderWithHealth(getTargetsForNoteFn(id));
      const primaryKey = targets[0] || defaultOrdered[0] || 'android';
      const arr = groupsByPrimaryDb.get(primaryKey) || [];
      arr.push(id);
      groupsByPrimaryDb.set(primaryKey, arr);
    }

    for (const [primaryKey, groupIds] of groupsByPrimaryDb.entries()) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }

      let chunkCommitted = false;
      let committedDbKey: BulkOperationDbKey = primaryKey;
      const failedChunkKeys: Array<{ key: BulkOperationDbKey; code: string }> = [];

      const tryCommitChunkOnKey = async (targetKey: BulkOperationDbKey): Promise<boolean> => {
        try {
          await commitChunkFn(uid, groupIds, targetKey);
          committedDbKey = targetKey;
          return true;
        } catch (chunkErr) {
          const info = formatBulkFirestoreError(chunkErr);
          const rawCode = String((chunkErr as any)?.code || info.code || '').toLowerCase();
          if (
            (info.code === 'permission-denied' || info.code === 'unauthenticated') &&
            !refreshedAuthOnce
          ) {
            refreshedAuthOnce = true;
            await refreshAuthTokenFn().catch(() => null);
            try {
              await commitChunkFn(uid, groupIds, targetKey);
              committedDbKey = targetKey;
              return true;
            } catch (retryChunkErr) {
              const retryInfo = formatBulkFirestoreError(retryChunkErr);
              failedChunkKeys.push({ key: targetKey, code: retryInfo.code });
              if (isTransportDegradedCode(retryInfo.code)) {
                markDbDegraded(targetKey, retryInfo.code);
              }
              return false;
            }
          }
          failedChunkKeys.push({ key: targetKey, code: rawCode || info.code });
          if (isTransportDegradedCode(rawCode || info.code)) {
            markDbDegraded(targetKey, rawCode || info.code);
          }
          return false;
        }
      };

      chunkCommitted = await tryCommitChunkOnKey(primaryKey);
      if (!chunkCommitted && !signal?.aborted) {
        const altTargets = orderWithHealth(getAllOrderedTargetsFn()).filter(
          (k) => k !== primaryKey
        );
        for (const altKey of altTargets) {
          if (signal?.aborted) break;
          if (await tryCommitChunkOnKey(altKey)) {
            chunkCommitted = true;
            for (const bad of failedChunkKeys) {
              if (bad.key !== altKey) markDbDegraded(bad.key, bad.code);
            }
            break;
          }
        }
      }

      if (chunkCommitted) {
        // Best-effort sync to any healthy secondary DB where notes also exist
        const secondaryIdsByDb = new Map<BulkOperationDbKey, string[]>();
        for (const id of groupIds) {
          for (const extraKey of getTargetsForNoteFn(id)) {
            if (extraKey !== committedDbKey && !deprioritizedDbs.has(extraKey)) {
              const list = secondaryIdsByDb.get(extraKey) || [];
              list.push(id);
              secondaryIdsByDb.set(extraKey, list);
            }
          }
        }
        for (const [extraKey, extraIds] of secondaryIdsByDb.entries()) {
          commitChunkFn(uid, extraIds, extraKey).catch(() => {});
        }

        for (const id of groupIds) {
          succeededSet.add(id);
          failedMap.delete(id);
        }
        emitProgress('running', groupIds, undefined);
      } else {
        // Fallback: bounded-concurrency single-note workers so 1 bad/missing/errored note never blocks the rest
        let cursor = 0;
        const workerCount = Math.min(concurrency, groupIds.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < groupIds.length) {
              if (signal?.aborted) {
                cancelled = true;
                return;
              }
              const nextId = groupIds[cursor++];
              if (nextId) {
                await processSingleNote(nextId);
              }
            }
          })
        );
      }
    }
  }

  const succeededIds = Array.from(succeededSet);
  const failedItems = Array.from(failedMap.values());
  const finalPhase: BulkNoteOperationProgress['phase'] = cancelled
    ? 'cancelled'
    : failedItems.length === 0
      ? 'completed'
      : succeededIds.length > 0
        ? 'partial'
        : 'failed';

  emitProgress(finalPhase);

  return {
    total,
    succeededIds,
    failedItems,
    cancelled,
    elapsedMs: Date.now() - startedAt,
  };
}

/**
 * Bulk moves multiple notes to Trash (soft-delete only) in safe, timeout-protected batches
 * with bounded-concurrency fallback, progress updates, and per-note failure recovery.
 * Preserves original ID, title, content, attachments, labels, colors, and metadata.
 */
export async function batchTrashNotesInFirestore(
  uid: string,
  noteIds: string[],
  optionsOrCallback?: ((progress: BulkNoteOperationProgress) => void) | BulkNoteOperationOptions
): Promise<BulkNoteOperationResult> {
  const buildTrashFields = (nowTs: Timestamp) => ({
    isInTrash: true,
    inTrash: true,
    isTrashed: true,
    trashed: true,
    isPinned: false,
    pinned: false,
    trashDeletedAt: nowTs,
    sourcePlatform: 'web',
    updatedAt: serverTimestamp(),
  });

  const result = await runResilientBulkNoteOperation({
    uid,
    noteIds,
    optionsOrCallback,
    defaultCommitChunk: async (u, chunkIds, dbKey, timeoutMs) => {
      const targetDb = getDbByKey(dbKey);
      const batch = writeBatch(targetDb);
      const nowTs = Timestamp.now();
      const fields = buildTrashFields(nowTs);
      for (const id of chunkIds) {
        batch.update(doc(targetDb, 'users', u, 'notes', id), fields);
      }
      await withFirestoreTimeout(
        batch.commit(),
        timeoutMs,
        `Move to Trash batch (${chunkIds.length} notes)`
      );
      preferredDbKey = dbKey;
    },
    defaultUpdateSingle: async (u, noteId, dbKey, timeoutMs) => {
      const targetDb = getDbByKey(dbKey);
      const nowTs = Timestamp.now();
      await withFirestoreTimeout(
        updateDoc(doc(targetDb, 'users', u, 'notes', noteId), buildTrashFields(nowTs)),
        timeoutMs,
        `Move note ${noteId} to Trash`
      );
      preferredDbKey = dbKey;
      const tracked = noteDbTracker.get(noteId) || new Set<BulkOperationDbKey>();
      tracked.add(dbKey);
      noteDbTracker.set(noteId, tracked);
    },
  });

  // Update offline cache for succeeded notes so UI & reloads stay immediately consistent
  if (result.succeededIds.length > 0) {
    const succeededSet = new Set(result.succeededIds);
    const cached = getLocalCachedNotes(uid);
    if (cached.length > 0) {
      const now = Date.now();
      saveLocalCachedNotes(
        uid,
        cached.map((n) =>
          succeededSet.has(n.id)
            ? { ...n, isInTrash: true, isPinned: false, trashDeletedAt: now, updatedAt: now }
            : n
        )
      );
    }
  }

  return result;
}

/**
 * Bulk restores multiple notes from Trash in safe, timeout-protected batches
 * while preserving original content, attachments, labels, colors, and metadata.
 */
export async function batchRestoreFromTrashInFirestore(
  uid: string,
  noteIds: string[],
  optionsOrCallback?: ((progress: BulkNoteOperationProgress) => void) | BulkNoteOperationOptions
): Promise<BulkNoteOperationResult> {
  const buildRestoreFields = () => ({
    isInTrash: false,
    inTrash: false,
    isTrashed: false,
    trashed: false,
    isDeleted: false,
    deleted: false,
    isPinned: false,
    pinned: false,
    trashDeletedAt: deleteField(),
    sourcePlatform: 'web',
    updatedAt: serverTimestamp(),
  });

  const result = await runResilientBulkNoteOperation({
    uid,
    noteIds,
    optionsOrCallback,
    defaultCommitChunk: async (u, chunkIds, dbKey, timeoutMs) => {
      const targetDb = getDbByKey(dbKey);
      const batch = writeBatch(targetDb);
      const fields = buildRestoreFields();
      for (const id of chunkIds) {
        batch.update(doc(targetDb, 'users', u, 'notes', id), fields);
      }
      await withFirestoreTimeout(
        batch.commit(),
        timeoutMs,
        `Restore from Trash batch (${chunkIds.length} notes)`
      );
      preferredDbKey = dbKey;
    },
    defaultUpdateSingle: async (u, noteId, dbKey, timeoutMs) => {
      const targetDb = getDbByKey(dbKey);
      await withFirestoreTimeout(
        updateDoc(doc(targetDb, 'users', u, 'notes', noteId), buildRestoreFields()),
        timeoutMs,
        `Restore note ${noteId} from Trash`
      );
      preferredDbKey = dbKey;
      const tracked = noteDbTracker.get(noteId) || new Set<BulkOperationDbKey>();
      tracked.add(dbKey);
      noteDbTracker.set(noteId, tracked);
    },
  });

  if (result.succeededIds.length > 0) {
    const succeededSet = new Set(result.succeededIds);
    const cached = getLocalCachedNotes(uid);
    if (cached.length > 0) {
      const now = Date.now();
      saveLocalCachedNotes(
        uid,
        cached.map((n) =>
          succeededSet.has(n.id)
            ? { ...n, isInTrash: false, trashDeletedAt: null, updatedAt: now }
            : n
        )
      );
    }
  }

  return result;
}

/**
 * Bulk permanently deletes notes forever across both androidDb and defaultDb,
 * writes noteTombstones and keepTombstones, cancels offline mutations, and
 * invokes bounded-timeout progress callbacks.
 */
export async function batchDeleteNotesForeverInFirestore(
  uid: string,
  noteIds: string[],
  notesMeta?: Array<{ id: string; externalKeepId?: string }>,
  optionsOrCallback?: ((progress: BulkNoteOperationProgress) => void) | BulkNoteOperationOptions
): Promise<BulkNoteOperationResult> {
  const extMap = new Map<string, string>();
  if (notesMeta) {
    for (const m of notesMeta) {
      const clean = m.externalKeepId ? String(m.externalKeepId).trim().slice(0, 512) : '';
      if (clean) extMap.set(m.id, clean);
    }
  }

  const normalizedOpts: BulkNoteOperationOptions =
    typeof optionsOrCallback === 'function'
      ? { onProgress: optionsOrCallback }
      : { ...(optionsOrCallback || {}) };
  if (normalizedOpts.notesById) {
    const map = resolveNotesLookup(normalizedOpts.notesById);
    for (const [id, note] of map.entries()) {
      if (!extMap.has(id) && note.externalKeepId) {
        const clean = String(note.externalKeepId).trim().slice(0, 512);
        if (clean) extMap.set(id, clean);
      }
    }
  }

  const now = Date.now();
  const recordedLocally = new Set<string>();
  const recordPermanentDeletionLocally = (idsToMark: string[]) => {
    for (const id of idsToMark) {
      if (recordedLocally.has(id)) continue;
      recordedLocally.add(id);
      const ext = extMap.get(id);
      unmarkTombstonesClearedGuard(uid, id, ext);
      recordLocalNoteTombstone(uid, {
        noteId: id,
        userId: uid,
        deletedAt: now,
        deletedByPlatform: 'web',
        externalKeepId: ext,
      });
      if (ext) {
        recordLocalKeepTombstone(uid, {
          externalKeepId: ext,
          noteId: id,
          userId: uid,
          deletedAt: now,
        });
      }
      noteDbTracker.delete(id);
      cancelQueuedMutationsForNote(uid, id);
      removeNoteFromLocalCache(uid, id);
    }
  };

  const callerOnProgress = normalizedOpts.onProgress;
  const effectiveOpts: BulkNoteOperationOptions = {
    chunkSize: 25,
    ...normalizedOpts,
    onProgress: (progress) => {
      if (progress.lastSucceededIds && progress.lastSucceededIds.length > 0) {
        recordPermanentDeletionLocally(progress.lastSucceededIds);
      }
      callerOnProgress?.(progress);
    },
  };

  const addCoreForeverOpsToBatch = (
    batch: ReturnType<typeof writeBatch>,
    targetDb: Firestore,
    u: string,
    id: string
  ) => {
    const ext = extMap.get(id);
    batch.delete(doc(targetDb, 'users', u, 'notes', id));
    batch.set(
      doc(targetDb, 'users', u, 'noteTombstones', id),
      {
        noteId: id,
        userId: u,
        deletedAt: Timestamp.fromMillis(now),
        deletedAtMs: now,
        deletedByPlatform: 'web',
        updatedAt: serverTimestamp(),
        ...(ext ? { externalKeepId: ext } : {}),
      },
      { merge: true }
    );
  };

  const addKeepTombstoneOpToBatch = (
    batch: ReturnType<typeof writeBatch>,
    targetDb: Firestore,
    u: string,
    id: string
  ) => {
    const ext = extMap.get(id);
    if (!ext) return;
    const keepDocId = computeSafeKeepTombstoneDocId(ext);
    batch.set(
      doc(targetDb, 'users', u, 'keepTombstones', keepDocId),
      {
        externalKeepId: ext,
        noteId: id,
        userId: u,
        deletedAt: Timestamp.fromMillis(now),
        deletedAtMs: now,
      },
      { merge: true }
    );
  };

  const commitForeverBatchToDb = async (
    targetDb: Firestore,
    dbKey: BulkOperationDbKey,
    u: string,
    chunkIds: string[],
    timeoutMs: number,
    label: string
  ) => {
    const batch = writeBatch(targetDb);
    for (const id of chunkIds) {
      addCoreForeverOpsToBatch(batch, targetDb, u, id);
      addKeepTombstoneOpToBatch(batch, targetDb, u, id);
    }
    try {
      await withFirestoreTimeout(batch.commit(), timeoutMs, label);
      markFirestoreDbHealthy(dbKey);
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      // If DB endpoint itself is unreachable/missing/timed out, fail over immediately to sibling DB
      if (
        Boolean(err?.isTimeout) ||
        code === 'deadline-exceeded' ||
        code === 'unavailable' ||
        code === 'not-found' ||
        code === 'failed-precondition' ||
        code === 'unimplemented'
      ) {
        markDbHealthFromError(dbKey, err, 'db');
        throw err;
      }

      // Isolate keepTombstones rule/collision errors so note deletion is NEVER blocked by keepTombstones
      const hasKeepMeta = chunkIds.some((id) => extMap.has(id));
      if (hasKeepMeta) {
        const coreBatch = writeBatch(targetDb);
        for (const id of chunkIds) {
          addCoreForeverOpsToBatch(coreBatch, targetDb, u, id);
        }
        try {
          await withFirestoreTimeout(coreBatch.commit(), timeoutMs, `${label} (core)`);
          markFirestoreDbHealthy(dbKey);
          // Write keepTombstones best-effort individually so a single conflict cannot revert note deletes
          for (const id of chunkIds) {
            const ext = extMap.get(id);
            if (!ext) continue;
            const keepDocId = computeSafeKeepTombstoneDocId(ext);
            const keepRef = doc(targetDb, 'users', u, 'keepTombstones', keepDocId);
            setDoc(
              keepRef,
              {
                externalKeepId: ext,
                noteId: id,
                userId: u,
                deletedAt: Timestamp.fromMillis(now),
                deletedAtMs: now,
              },
              { merge: true }
            ).catch(() => {});
          }
          return;
        } catch {
          // Fall through to pure note-delete fallback
        }
      }

      // Final batch safety net for permission/shape conflicts on legacy noteTombstones: delete notes first
      const notesOnlyBatch = writeBatch(targetDb);
      for (const id of chunkIds) {
        notesOnlyBatch.delete(doc(targetDb, 'users', u, 'notes', id));
      }
      await withFirestoreTimeout(notesOnlyBatch.commit(), timeoutMs, `${label} (notes-only)`);
      markFirestoreDbHealthy(dbKey);
      for (const id of chunkIds) {
        const ext = extMap.get(id);
        setDoc(
          doc(targetDb, 'users', u, 'noteTombstones', id),
          {
            noteId: id,
            userId: u,
            deletedAt: Timestamp.fromMillis(now),
            deletedAtMs: now,
            deletedByPlatform: 'web',
            updatedAt: serverTimestamp(),
            ...(ext ? { externalKeepId: ext } : {}),
          },
          { merge: true }
        ).catch(() => {});
      }
    }
  };

  const result = await runResilientBulkNoteOperation({
    uid,
    noteIds,
    optionsOrCallback: effectiveOpts,
    defaultCommitChunk: async (u, chunkIds, dbKey, timeoutMs) => {
      const targetDb = getDbByKey(dbKey);
      await commitForeverBatchToDb(
        targetDb,
        dbKey,
        u,
        chunkIds,
        timeoutMs,
        `Delete Forever batch (${chunkIds.length} notes)`
      );
      preferredDbKey = dbKey;

      // Mirror delete + tombstones to the sibling DB in background only if it is not known dead
      const otherKey: BulkOperationDbKey = dbKey === 'android' ? 'default' : 'android';
      if (getFirestoreDbHealth()[otherKey].status !== 'unhealthy') {
        commitForeverBatchToDb(
          getDbByKey(otherKey),
          otherKey,
          u,
          chunkIds,
          timeoutMs,
          `Mirror Delete Forever batch (${chunkIds.length} notes)`
        ).catch(() => {});
      }
    },
    defaultUpdateSingle: async (u, noteId, dbKey, timeoutMs) => {
      const targetDb = getDbByKey(dbKey);
      await commitForeverBatchToDb(
        targetDb,
        dbKey,
        u,
        [noteId],
        timeoutMs,
        `Delete note ${noteId} forever`
      );
      preferredDbKey = dbKey;

      const otherKey: BulkOperationDbKey = dbKey === 'android' ? 'default' : 'android';
      if (getFirestoreDbHealth()[otherKey].status !== 'unhealthy') {
        commitForeverBatchToDb(
          getDbByKey(otherKey),
          otherKey,
          u,
          [noteId],
          timeoutMs,
          `Mirror delete note ${noteId} forever`
        ).catch(() => {});
      }
    },
  });

  if (result.succeededIds.length > 0) {
    recordPermanentDeletionLocally(result.succeededIds);
  }

  return result;
}

/**
 * Permanently empties all trash notes across databases.
 */
export async function emptyTrashInFirestore(
  uid: string,
  trashedIds: string[],
  notesMeta?: Array<{ id: string; externalKeepId?: string }>,
  optionsOrCallback?: ((progress: BulkNoteOperationProgress) => void) | BulkNoteOperationOptions
): Promise<BulkNoteOperationResult> {
  return batchDeleteNotesForeverInFirestore(uid, trashedIds, notesMeta, optionsOrCallback);
}

/**
 * High-performance "Delete All Notes" operation.
 * Strictly scoped to `users/${uid}/...` so it never affects other users.
 * Supports moving all to Trash or permanently deleting forever with tombstones.
 */
export async function deleteAllNotesInFirestore(
  uid: string,
  mode: 'trash' | 'forever',
  allNotes: Note[],
  optionsOrCallback?: ((progress: BulkNoteOperationProgress) => void) | BulkNoteOperationOptions
): Promise<BulkNoteOperationResult> {
  if (!uid || allNotes.length === 0) {
    return { total: 0, succeededIds: [], failedItems: [], cancelled: false, elapsedMs: 0 };
  }
  const userNotes = allNotes.filter((n) => n.userId === uid);
  const noteIds = userNotes.map((n) => n.id);
  const notesMeta = userNotes.map((n) => ({ id: n.id, externalKeepId: n.externalKeepId }));

  if (mode === 'trash') {
    const activeIds = userNotes.filter((n) => !n.isInTrash).map((n) => n.id);
    return batchTrashNotesInFirestore(uid, activeIds, optionsOrCallback);
  } else {
    return batchDeleteNotesForeverInFirestore(uid, noteIds, notesMeta, optionsOrCallback);
  }
}

export async function restoreAllTrashInFirestore(
  uid: string,
  trashedIds: string[],
  optionsOrCallback?: ((progress: BulkNoteOperationProgress) => void) | BulkNoteOperationOptions
): Promise<BulkNoteOperationResult> {
  return batchRestoreFromTrashInFirestore(uid, trashedIds, optionsOrCallback);
}

export async function cleanupExpiredTrashInFirestore(
  uid: string,
  notes: Note[],
  retentionPeriod: string
): Promise<string[]> {
  if (retentionPeriod === 'Keep Forever') return [];
  const durationMs =
    retentionPeriod === 'Keep None (Delete Immediately)'
      ? 0
      : retentionPeriod === 'Keep for 7 Days'
        ? 7 * 24 * 60 * 60 * 1000
        : retentionPeriod === 'Keep for 14 Days'
          ? 14 * 24 * 60 * 60 * 1000
          : 30 * 24 * 60 * 60 * 1000;

  const now = Date.now();
  const expiredNotes = notes.filter((n) => {
    if (!n.isInTrash) return false;
    if (durationMs === 0) return true;
    const deletedAt = n.trashDeletedAt;
    if (typeof deletedAt !== 'number' || !Number.isFinite(deletedAt) || deletedAt <= 0) {
      return false;
    }
    return now - deletedAt >= durationMs;
  });

  if (expiredNotes.length === 0) return [];
  const expiredIds = expiredNotes.map((n) => n.id);
  await batchDeleteNotesForeverInFirestore(
    uid,
    expiredIds,
    expiredNotes.map((n) => ({ id: n.id, externalKeepId: n.externalKeepId }))
  );
  return expiredIds;
}

export async function renameLabelAcrossNotesInFirestore(
  uid: string,
  oldName: string,
  newName: string
): Promise<void> {
  const path = `users/${uid}/notes`;
  for (const { db: targetDb } of getHealthyDbTargets()) {
    try {
      const snap = await getDocs(collection(targetDb, 'users', uid, 'notes'));
      const batch = writeBatch(targetDb);
      let count = 0;
      for (const d of snap.docs) {
        const labels: string[] = Array.isArray(d.data().labels) ? d.data().labels : [];
        if (labels.includes(oldName)) {
          const nextLabels = Array.from(
            new Set(labels.map((l) => (l === oldName ? newName : l)))
          );
          batch.update(d.ref, {
            labels: nextLabels,
            sourcePlatform: 'web',
            updatedAt: serverTimestamp(),
          });
          count++;
        }
      }
      if (count > 0) await batch.commit();
    } catch (error) {
      if (targetDb === androidDb) {
        try {
          handleFirestoreError(error, OperationType.WRITE, path);
        } catch {
          // Continue to secondary DB
        }
      }
    }
  }
}

export async function removeLabelFromNotesInFirestore(
  uid: string,
  labelName: string
): Promise<void> {
  const path = `users/${uid}/notes`;
  for (const { db: targetDb } of getHealthyDbTargets()) {
    try {
      const snap = await getDocs(collection(targetDb, 'users', uid, 'notes'));
      const batch = writeBatch(targetDb);
      let count = 0;
      for (const d of snap.docs) {
        const labels: string[] = Array.isArray(d.data().labels) ? d.data().labels : [];
        if (labels.includes(labelName)) {
          batch.update(d.ref, {
            labels: arrayRemove(labelName),
            sourcePlatform: 'web',
            updatedAt: serverTimestamp(),
          });
          count++;
        }
      }
      if (count > 0) await batch.commit();
    } catch (error) {
      if (targetDb === androidDb) {
        try {
          handleFirestoreError(error, OperationType.WRITE, path);
        } catch {
          // Continue
        }
      }
    }
  }
}

export async function addLabelToNotesInFirestore(
  uid: string,
  noteIds: string[],
  labelName: string
): Promise<void> {
  if (noteIds.length === 0 || !labelName.trim()) return;
  const path = `users/${uid}/notes`;
  try {
    for (const { db: targetDb } of getHealthyDbTargets()) {
      const batch = writeBatch(targetDb);
      for (const id of noteIds) {
        batch.update(doc(targetDb, 'users', uid, 'notes', id), {
          labels: arrayUnion(labelName.trim()),
          sourcePlatform: 'web',
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit().catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Verifies that imported/restored note documents actually exist in Firestore
 * (preferring a server read via getDocsFromServer with a cached getDocs fallback when offline).
 */
export async function verifyNotesExistInFirestore(
  uid: string,
  noteIds: string[],
  timeoutMs = 8_000
): Promise<{
  verifiedIds: Set<string>;
  missingIds: string[];
  dbKey: FirestoreDbKey | null;
}> {
  const uniqueIds = Array.from(new Set(noteIds.filter(Boolean)));
  if (!uid || uniqueIds.length === 0) {
    return { verifiedIds: new Set(), missingIds: [], dbKey: preferredDbKey };
  }

  const verifiedIds = new Set<string>();
  const targets = getOrderedDbTargets();
  const health = getFirestoreDbHealth();
  const healthyTargets = targets.filter((t) => health[t.key].status !== 'unhealthy');
  const readTargets = healthyTargets.length > 0 ? healthyTargets : targets.slice(0, 1);
  let usedDbKey: FirestoreDbKey | null = null;
  let readSucceeded = false;

  for (const target of readTargets) {
    try {
      let snap;
      try {
        snap = await withFirestoreTimeout(
          getDocsFromServer(collection(target.db, 'users', uid, 'notes')),
          timeoutMs,
          `Verify notes on ${target.key} server`
        );
      } catch (serverErr: any) {
        const msg = String(serverErr?.message || '').toLowerCase();
        const code = String(serverErr?.code || '').toLowerCase();
        if (code === 'unavailable' || msg.includes('offline') || msg.includes('client is offline')) {
          snap = await withFirestoreTimeout(
            getDocs(collection(target.db, 'users', uid, 'notes')),
            timeoutMs,
            `Verify notes in ${target.key} cache`
          );
        } else {
          throw serverErr;
        }
      }

      readSucceeded = true;
      usedDbKey = target.key;
      markFirestoreDbHealthy(target.key);
      for (const d of snap.docs) {
        const parsed = parseDocToNote(d.id, d.data(), d.metadata.hasPendingWrites);
        if (!parsed.isPermanentlyDeleted && (!parsed.userId || parsed.userId === uid)) {
          verifiedIds.add(d.id);
        }
      }
      if (uniqueIds.every((id) => verifiedIds.has(id))) {
        break;
      }
    } catch (err) {
      markDbHealthFromError(target.key, err, 'db');
    }
  }

  const missingIds = readSucceeded
    ? uniqueIds.filter((id) => !verifiedIds.has(id))
    : [];

  return {
    verifiedIds: new Set(uniqueIds.filter((id) => verifiedIds.has(id))),
    missingIds,
    dbKey: usedDbKey,
  };
}

/**
 * Performs an explicit on-demand Firestore refresh for a user's notes and reconciles
 * across healthy DBs and active tombstones (used by "View My Notes" after import/restore).
 */
export async function refreshNotesForUserInFirestore(
  uid: string,
  timeoutMs = 8_000
): Promise<Note[]> {
  if (!uid) return [];
  const androidMap = new Map<string, Note>();
  const defaultMap = new Map<string, Note>();
  const remoteTombstonesMap = new Map<string, NoteTombstone>();
  const targets = getOrderedDbTargets();
  const health = getFirestoreDbHealth();
  const activeTargets = targets.filter((t) => health[t.key].status !== 'unhealthy');
  const queryTargets = activeTargets.length > 0 ? activeTargets : targets.slice(0, 1);

  let anySuccess = false;
  await Promise.allSettled(
    queryTargets.map(async ({ key, db: targetDb }) => {
      try {
        let notesSnap;
        let tombsSnap;
        try {
          [notesSnap, tombsSnap] = await Promise.all([
            withFirestoreTimeout(
              getDocsFromServer(collection(targetDb, 'users', uid, 'notes')),
              timeoutMs,
              `Refresh notes (${key} server)`
            ),
            withFirestoreTimeout(
              getDocsFromServer(collection(targetDb, 'users', uid, 'noteTombstones')),
              timeoutMs,
              `Refresh tombstones (${key} server)`
            ),
          ]);
        } catch {
          [notesSnap, tombsSnap] = await Promise.all([
            withFirestoreTimeout(
              getDocs(collection(targetDb, 'users', uid, 'notes')),
              timeoutMs,
              `Refresh notes (${key} cache)`
            ),
            withFirestoreTimeout(
              getDocs(collection(targetDb, 'users', uid, 'noteTombstones')),
              timeoutMs,
              `Refresh tombstones (${key} cache)`
            ),
          ]);
        }

        anySuccess = true;
        markFirestoreDbHealthy(key);
        const dest = key === 'android' ? androidMap : defaultMap;
        for (const d of notesSnap.docs) {
          dest.set(d.id, parseDocToNote(d.id, d.data(), d.metadata.hasPendingWrites));
        }
        for (const d of tombsSnap.docs) {
          if (d.metadata.hasPendingWrites) continue;
          const parsed = parseDocToNoteTombstone(d.id, d.data());
          const clearedNoteAt = recentlyClearedNoteTombstones.get(uid)?.get(parsed.noteId) ?? 0;
          const clearedExtAt = parsed.externalKeepId
            ? recentlyClearedKeepTombstones.get(uid)?.get(parsed.externalKeepId) ?? 0
            : 0;
          if (parsed.deletedAt <= Math.max(clearedNoteAt, clearedExtAt)) {
            continue;
          }
          const prev = remoteTombstonesMap.get(parsed.noteId);
          if (!prev || parsed.deletedAt > prev.deletedAt) {
            remoteTombstonesMap.set(parsed.noteId, parsed);
          }
        }
      } catch (err) {
        markDbHealthFromError(key, err, 'db');
      }
    })
  );

  if (!anySuccess) {
    return getLocalCachedNotes(uid);
  }

  const result = mergeSyncedNotesSnapshot({
    uid,
    androidNotes: androidMap,
    defaultNotes: defaultMap,
    remoteTombstones: remoteTombstonesMap,
    localTombstones: getLocalNoteTombstones(uid),
    activeLocalPendingIds: getQueuedCreateOrUpdateNoteIds(uid),
  });

  for (const { noteId, dbs } of result.trackerUpdates) {
    noteDbTracker.set(noteId, dbs);
  }
  saveLocalCachedNotes(uid, result.notes);
  return applyOfflineQueueToNotes(uid, result.notes, result.mergedTombstones);
}

export async function writeGlobalLogoutMarkerInFirestore(
  uid: string,
  payload: {
    sessionVersion: number;
    revokedAtMs: number;
    reason?: string;
  }
): Promise<void> {
  if (!uid) return;
  const targets = getOrderedDbTargets();
  const health = getFirestoreDbHealth();
  const healthyTargets = targets.filter((t) => health[t.key].status !== 'unhealthy');
  const writeTargets = healthyTargets.length > 0 ? healthyTargets : targets.slice(0, 1);

  const markerDoc = {
    uid,
    sessionVersion: Math.max(1, Math.floor(Number(payload.sessionVersion) || 1)),
    revokedAtMs: Math.max(0, Math.floor(Number(payload.revokedAtMs) || Date.now())),
    revokedByPlatform: 'web',
    reason: String(payload.reason || 'user_signout').slice(0, 120),
    updatedAt: serverTimestamp(),
  };

  await Promise.allSettled(
    writeTargets.map(async ({ key, db: targetDb }) => {
      try {
        await withFirestoreTimeout(
          setDoc(doc(targetDb, 'users', uid, 'sessionState', 'current'), markerDoc, {
            merge: true,
          }),
          3_000,
          `Write session revocation marker (${key})`
        );
        markFirestoreDbHealthy(key);
      } catch (err) {
        markDbHealthFromError(key, err, 'db');
      }
    })
  );
}

export function subscribeToFirestoreSessionState(
  uid: string,
  baseline: {
    sessionCreatedAtMs: number;
    sessionVersion: number;
  },
  onRevoked: (info: {
    revokedAtMs: number;
    sessionVersion: number;
    reason: string;
  }) => void
): () => void {
  if (!uid) return () => {};
  const targets = getOrderedDbTargets();
  const health = getFirestoreDbHealth();
  const activeTargets = targets.filter((t) => health[t.key].status !== 'unhealthy');
  const listenTargets = activeTargets.length > 0 ? activeTargets : targets.slice(0, 1);

  let notified = false;
  const unsubs: Array<() => void> = [];

  for (const { key, db: targetDb } of listenTargets) {
    try {
      const unsub = onSnapshot(
        doc(targetDb, 'users', uid, 'sessionState', 'current'),
        (snap) => {
          markFirestoreDbHealthy(key);
          if (notified || !snap.exists() || snap.metadata.hasPendingWrites) return;
          const data = snap.data();
          const remoteVersion = Number(data?.sessionVersion || 0);
          const remoteRevokedAtMs = Number(data?.revokedAtMs || 0);
          const versionBumped =
            Number.isFinite(remoteVersion) && remoteVersion > baseline.sessionVersion;
          const revokedAfterStart =
            Number.isFinite(remoteRevokedAtMs) &&
            remoteRevokedAtMs > baseline.sessionCreatedAtMs + 500;
          if (versionBumped || revokedAfterStart) {
            notified = true;
            onRevoked({
              revokedAtMs: remoteRevokedAtMs,
              sessionVersion: remoteVersion,
              reason: String(data?.reason || 'SESSION_REVOKED'),
            });
          }
        },
        (err) => {
          markDbHealthFromError(key, err, 'db');
        }
      );
      unsubs.push(unsub);
    } catch {
      // Ignore individual DB listener errors
    }
  }

  return () => {
    for (const unsub of unsubs) {
      try {
        unsub();
      } catch {}
    }
  };
}

