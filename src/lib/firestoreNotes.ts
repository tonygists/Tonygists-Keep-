import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import type { ChecklistItem, EntitlementState, Note } from '../types';
import { normalizeHexColor } from './colors';
import { safeRandomId } from './id';
import { androidDb, db, defaultDb, handleFirestoreError, OperationType } from './firebase';

function toEpochMs(value: unknown, fallback = Date.now()): number {
  if (value == null) return fallback;
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof (value as any)?.toMillis === 'function') {
    return (value as any).toMillis();
  }
  if (typeof (value as any)?.seconds === 'number') {
    return Math.round((value as any).seconds * 1000 + Number((value as any).nanoseconds || 0) / 1e6);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Treat epoch seconds (< 1e12) as seconds and convert to ms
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

export function parseDocToNote(
  id: string,
  data: DocumentData,
  hasPendingWrites = false
): Note {
  const isPinned = Boolean(data.isPinned ?? data.pinned ?? false);
  const isArchived = Boolean(data.isArchived ?? data.archived ?? false);
  const isInTrash = Boolean(data.isInTrash ?? data.inTrash ?? data.isDeleted ?? data.deleted ?? false);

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

  // Collect images from both direct fields and structured attachments array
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
  const parsedReminder =
    rawReminder != null ? toEpochMs(rawReminder, 0) || null : null;

  const rawTrashAt = data.trashDeletedAt ?? data.deletedAt ?? null;
  const parsedTrashAt =
    rawTrashAt != null ? toEpochMs(rawTrashAt, 0) || null : null;

  return {
    id,
    userId: String(data.userId || data.uid || ''),
    title: String(data.title || ''),
    content: String(data.content ?? data.body ?? data.text ?? ''),
    color: normalizeHexColor(data.color),
    isPinned,
    isArchived,
    isInTrash,
    trashDeletedAt: parsedTrashAt,
    labels: Array.isArray(data.labels) ? data.labels.map(String).filter(Boolean) : [],
    checklist,
    imageUris: Array.from(imageUrisSet),
    drawingUris: Array.from(drawingUrisSet),
    audioUris: Array.from(audioUrisSet),
    reminderTime: parsedReminder,
    createdAt: toEpochMs(data.createdAt, Date.now()),
    updatedAt: toEpochMs(data.updatedAt, Date.now()),
    sourcePlatform: data.sourcePlatform === 'android' ? 'android' : undefined,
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

// Tracks which Firestore database(s) hold each noteId so edits/deletes update all copies
const noteDbTracker = new Map<string, Set<'android' | 'default'>>();

// Caches whichever Firestore database is confirmed reachable/configured for this client
// so bulk imports don't burn 15s timeouts repeatedly on a missing/unreachable database.
let preferredDbKey: 'android' | 'default' | null = null;

export function getPreferredFirestoreDbKey(): 'android' | 'default' | null {
  return preferredDbKey;
}

function getOrderedDbTargets(): Array<{ key: 'android' | 'default'; db: Firestore }> {
  if (preferredDbKey === 'default') {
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

function getTargetDbsForNote(noteId: string): Firestore[] {
  const tracked = noteDbTracker.get(noteId);
  if (!tracked || tracked.size === 0) {
    return preferredDbKey === 'default' ? [defaultDb] : [androidDb];
  }
  const targets: Firestore[] = [];
  if (tracked.has('android')) targets.push(androidDb);
  if (tracked.has('default')) targets.push(defaultDb);
  return targets.length > 0 ? targets : [preferredDbKey === 'default' ? defaultDb : androidDb];
}

export function subscribeToNotes(
  uid: string,
  onNotes: (notes: Note[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = `users/${uid}/notes`;
  const androidMap = new Map<string, Note>();
  const defaultMap = new Map<string, Note>();
  let androidReady = false;
  let defaultReady = false;
  let androidErrored = false;
  let defaultErrored = false;

  const emitMerged = () => {
    const merged = new Map<string, Note>();
    const allIds = new Set([...androidMap.keys(), ...defaultMap.keys()]);

    for (const id of allIds) {
      const a = androidMap.get(id);
      const d = defaultMap.get(id);
      const set = new Set<'android' | 'default'>();
      if (a) set.add('android');
      if (d) set.add('default');
      noteDbTracker.set(id, set);

      if (a && !d) {
        merged.set(id, a);
      } else if (!a && d) {
        merged.set(id, d);
      } else if (a && d) {
        merged.set(id, a.updatedAt >= d.updatedAt ? a : d);
      }
    }

    const list = Array.from(merged.values());
    list.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    onNotes(list);
  };

  const unsubAndroid = onSnapshot(
    collection(androidDb, 'users', uid, 'notes'),
    { includeMetadataChanges: true },
    (snapshot) => {
      androidMap.clear();
      for (const d of snapshot.docs) {
        androidMap.set(d.id, parseDocToNote(d.id, d.data(), d.metadata.hasPendingWrites));
      }
      androidReady = true;
      androidErrored = false;
      if (snapshot.docs.length > 0 || defaultErrored || preferredDbKey === null) {
        preferredDbKey = 'android';
      }
      emitMerged();
    },
    (error) => {
      androidErrored = true;
      if (defaultReady) {
        preferredDbKey = 'default';
      }
      if (defaultErrored || defaultReady) {
        try {
          handleFirestoreError(error, OperationType.LIST, path);
        } catch (e: any) {
          if (defaultErrored) onError?.(e);
        }
      }
    }
  );

  const unsubDefault = onSnapshot(
    collection(defaultDb, 'users', uid, 'notes'),
    { includeMetadataChanges: true },
    (snapshot) => {
      defaultMap.clear();
      for (const d of snapshot.docs) {
        defaultMap.set(d.id, parseDocToNote(d.id, d.data(), d.metadata.hasPendingWrites));
      }
      defaultReady = true;
      defaultErrored = false;
      if (androidErrored || (snapshot.docs.length > 0 && androidMap.size === 0)) {
        preferredDbKey = 'default';
      }
      emitMerged();
    },
    (error) => {
      defaultErrored = true;
      if (androidReady) {
        preferredDbKey = 'android';
      }
      // Only raise error if BOTH Android named DB and (default) DB failed
      if (androidErrored) {
        try {
          handleFirestoreError(error, OperationType.LIST, path);
        } catch (e: any) {
          onError?.(e);
        }
      } else if (!androidReady && defaultMap.size === 0) {
        emitMerged();
      }
    }
  );

  return () => {
    unsubAndroid();
    unsubDefault();
  };
}

export function subscribeToEntitlement(
  uid: string,
  email: string | null | undefined,
  emailVerified: boolean,
  onUpdate: (state: EntitlementState) => void
): () => void {
  let adminUnlocked = false;
  let subActive = false;
  let subPeriodEndMs: number | null = null;

  const isAdminEmail =
    Boolean(emailVerified) && (email || '').toLowerCase() === 'tonygists@gmail.com';

  const emit = () => {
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

  const unsubAdmin = onSnapshot(
    doc(db, 'users', uid, 'adminAccess', 'current'),
    (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        adminUnlocked = d.unlocked === true && d.revokedAtMs == null;
      } else {
        adminUnlocked = false;
      }
      emit();
    },
    () => {
      adminUnlocked = false;
      emit();
    }
  );

  const unsubSub = onSnapshot(
    doc(db, 'users', uid, 'subscription', 'current'),
    (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        const status = String(d.status || 'inactive');
        const endMs = typeof d.currentPeriodEndMs === 'number' ? d.currentPeriodEndMs : 0;
        subPeriodEndMs = endMs || null;
        subActive = ['active', 'non_renewing'].includes(status) && endMs > Date.now();
      } else {
        subActive = false;
        subPeriodEndMs = null;
      }
      emit();
    },
    () => {
      subActive = false;
      emit();
    }
  );

  return () => {
    unsubAdmin();
    unsubSub();
  };
}

function sanitizeNotePayload(uid: string, patch: Partial<Note>) {
  const payload: Record<string, any> = {
    userId: uid,
    updatedAt: serverTimestamp(),
  };

  if (patch.title !== undefined) payload.title = String(patch.title).slice(0, 5000);
  if (patch.content !== undefined) payload.content = String(patch.content).slice(0, 200000);
  if (patch.color !== undefined) payload.color = normalizeHexColor(patch.color).slice(0, 32);

  if (patch.isPinned !== undefined) {
    payload.isPinned = Boolean(patch.isPinned);
    payload.pinned = Boolean(patch.isPinned);
  }
  if (patch.isArchived !== undefined) {
    payload.isArchived = Boolean(patch.isArchived);
    payload.archived = Boolean(patch.isArchived);
  }
  if (patch.isInTrash !== undefined) {
    payload.isInTrash = Boolean(patch.isInTrash);
    payload.inTrash = Boolean(patch.isInTrash);
    if (patch.isInTrash) {
      payload.trashDeletedAt = Timestamp.now();
      payload.isPinned = false;
      payload.pinned = false;
    } else {
      payload.trashDeletedAt = deleteField();
    }
  }
  if (patch.labels !== undefined) {
    payload.labels = patch.labels.map(String).filter(Boolean).slice(0, 50);
  }
  if (patch.checklist !== undefined) {
    payload.checklist = patch.checklist.slice(0, 500).map((c) => ({
      id: String(c.id),
      text: String(c.text || ''),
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
    payload.reminderTime = patch.reminderTime;
  }
  if (patch.importSource !== undefined) {
    payload.importSource = patch.importSource;
  }
  if (patch.externalKeepId !== undefined) {
    payload.externalKeepId = String(patch.externalKeepId).slice(0, 512);
  }
  if (patch.importedAt !== undefined) {
    payload.importedAt = patch.importedAt;
  }
  if (patch.lastSyncedAt !== undefined) {
    payload.lastSyncedAt = patch.lastSyncedAt;
  }
  if (patch.importedFromEmail !== undefined) {
    payload.importedFromEmail = String(patch.importedFromEmail).slice(0, 320);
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

export function buildCreateNotePayload(uid: string, initial: Partial<Note> & { id?: string } = {}) {
  const isInTrash = Boolean(initial.isInTrash);
  return {
    userId: uid,
    title: String(initial.title || '').slice(0, 5000),
    content: String(initial.content || '').slice(0, 200000),
    color: normalizeHexColor(initial.color).slice(0, 32),
    isPinned: isInTrash ? false : Boolean(initial.isPinned),
    pinned: isInTrash ? false : Boolean(initial.isPinned),
    isArchived: isInTrash ? false : Boolean(initial.isArchived),
    archived: isInTrash ? false : Boolean(initial.isArchived),
    isInTrash,
    inTrash: isInTrash,
    trashDeletedAt: isInTrash ? Timestamp.now() : null,
    labels: (initial.labels || []).map(String).filter(Boolean).slice(0, 50),
    checklist: (initial.checklist || []).slice(0, 500).map((c) => ({
      id: String(c.id),
      text: String(c.text || ''),
      isChecked: Boolean(c.isChecked),
    })),
    imageUris: (initial.imageUris || []).map(String).filter(Boolean).slice(0, 50),
    drawingUris: (initial.drawingUris || []).map(String).filter(Boolean).slice(0, 50),
    audioUris: (initial.audioUris || []).map(String).filter(Boolean).slice(0, 50),
    reminderTime: initial.reminderTime ?? null,
    ...(initial.importSource ? { importSource: initial.importSource } : {}),
    ...(initial.externalKeepId
      ? { externalKeepId: String(initial.externalKeepId).slice(0, 512) }
      : {}),
    ...(initial.importedAt ? { importedAt: initial.importedAt } : {}),
    ...(initial.lastSyncedAt ? { lastSyncedAt: initial.lastSyncedAt } : {}),
    ...(initial.importedFromEmail
      ? { importedFromEmail: String(initial.importedFromEmail).slice(0, 320) }
      : {}),
    ...(initial.importedMethod ? { importedMethod: initial.importedMethod } : {}),
    createdAt:
      typeof initial.createdAt === 'number' && Number.isFinite(initial.createdAt)
        ? Timestamp.fromMillis(initial.createdAt)
        : serverTimestamp(),
    updatedAt:
      typeof initial.updatedAt === 'number' && Number.isFinite(initial.updatedAt)
        ? Timestamp.fromMillis(initial.updatedAt)
        : serverTimestamp(),
  };
}

export interface BatchUpsertNoteItem {
  id: string;
  mode: 'create' | 'update';
  data: Partial<Note>;
}

/**
 * Bulk writes up to 400 notes per Firestore WriteBatch with hard timeout protection
 * and smart cached routing between androidDb and defaultDb.
 */
export async function batchUpsertNotesInFirestore(
  uid: string,
  items: BatchUpsertNoteItem[],
  timeoutMs = 8_000
): Promise<void> {
  if (items.length === 0) return;
  const path = `users/${uid}/notes`;
  const MAX_OPS_PER_BATCH = 400;

  for (let offset = 0; offset < items.length; offset += MAX_OPS_PER_BATCH) {
    const chunk = items.slice(offset, offset + MAX_OPS_PER_BATCH);

    const commitToDb = async (targetDb: Firestore, dbKey: 'android' | 'default') => {
      const batch = writeBatch(targetDb);
      for (const entry of chunk) {
        const ref = doc(targetDb, 'users', uid, 'notes', entry.id);
        const payload =
          entry.mode === 'create'
            ? buildCreateNotePayload(uid, { ...entry.data, id: entry.id })
            : sanitizeNotePayload(uid, entry.data);
        batch.set(ref, payload, { merge: true });
      }
      await withFirestoreTimeout(
        batch.commit(),
        timeoutMs,
        `Firestore batch upsert (${chunk.length} notes)`
      );
      preferredDbKey = dbKey;
      for (const entry of chunk) {
        const existing = noteDbTracker.get(entry.id) || new Set<'android' | 'default'>();
        existing.add(dbKey);
        noteDbTracker.set(entry.id, existing);
      }
    };

    const [primary, secondary] = getOrderedDbTargets();
    try {
      await commitToDb(primary.db, primary.key);
    } catch (primaryError) {
      try {
        await commitToDb(secondary.db, secondary.key);
      } catch {
        handleFirestoreError(primaryError, OperationType.WRITE, path);
      }
    }
  }
}

export async function createNoteInFirestore(
  uid: string,
  initial: Partial<Note> & { id?: string } = {},
  timeoutMs = 8_000
): Promise<string> {
  const noteId = initial.id || safeRandomId();
  const path = `users/${uid}/notes/${noteId}`;
  const payload = buildCreateNotePayload(uid, { ...initial, id: noteId });

  const runCreate = async () => {
    const [primary, secondary] = getOrderedDbTargets();
    try {
      await withFirestoreTimeout(
        setDoc(doc(primary.db, 'users', uid, 'notes', noteId), payload, { merge: true }),
        timeoutMs,
        'Firestore note create'
      );
      preferredDbKey = primary.key;
      noteDbTracker.set(noteId, new Set([primary.key]));
    } catch (primaryError) {
      try {
        await withFirestoreTimeout(
          setDoc(doc(secondary.db, 'users', uid, 'notes', noteId), payload, { merge: true }),
          timeoutMs,
          'Firestore fallback note create'
        );
        preferredDbKey = secondary.key;
        noteDbTracker.set(noteId, new Set([secondary.key]));
      } catch {
        handleFirestoreError(primaryError, OperationType.CREATE, path);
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

export async function updateNoteInFirestore(
  uid: string,
  noteId: string,
  patch: Partial<Note>,
  timeoutMs = 8_000
): Promise<void> {
  const pendingCreate = inFlightNoteCreations.get(noteId);
  if (pendingCreate) {
    await pendingCreate.catch(() => {});
  }
  const path = `users/${uid}/notes/${noteId}`;
  const payload = sanitizeNotePayload(uid, patch);
  const targets = getTargetDbsForNote(noteId);
  let lastError: unknown = null;
  let succeeded = false;

  for (const targetDb of targets) {
    try {
      await withFirestoreTimeout(
        setDoc(doc(targetDb, 'users', uid, 'notes', noteId), payload, { merge: true }),
        timeoutMs,
        'Firestore note update'
      );
      succeeded = true;
    } catch (err) {
      lastError = err;
    }
  }

  if (!succeeded && lastError) {
    handleFirestoreError(lastError, OperationType.UPDATE, path);
  }
}

export async function deleteNoteForeverInFirestore(uid: string, noteId: string): Promise<void> {
  const path = `users/${uid}/notes/${noteId}`;
  const targets = getTargetDbsForNote(noteId);
  let lastError: unknown = null;
  let succeeded = false;

  for (const targetDb of targets) {
    try {
      await deleteDoc(doc(targetDb, 'users', uid, 'notes', noteId));
      succeeded = true;
    } catch (err) {
      lastError = err;
    }
  }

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

  const byDb = new Map<Firestore, string[]>();
  for (const id of noteIds) {
    for (const tdb of getTargetDbsForNote(id)) {
      if (!byDb.has(tdb)) byDb.set(tdb, []);
      byDb.get(tdb)!.push(id);
    }
  }

  try {
    for (const [tdb, ids] of byDb.entries()) {
      const batch = writeBatch(tdb);
      for (const id of ids) {
        batch.set(doc(tdb, 'users', uid, 'notes', id), payload, { merge: true });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function batchDeleteNotesForeverInFirestore(
  uid: string,
  noteIds: string[]
): Promise<void> {
  if (noteIds.length === 0) return;
  const path = `users/${uid}/notes`;

  const byDb = new Map<Firestore, string[]>();
  for (const id of noteIds) {
    for (const tdb of getTargetDbsForNote(id)) {
      if (!byDb.has(tdb)) byDb.set(tdb, []);
      byDb.get(tdb)!.push(id);
    }
  }

  try {
    for (const [tdb, ids] of byDb.entries()) {
      const batch = writeBatch(tdb);
      for (const id of ids) {
        batch.delete(doc(tdb, 'users', uid, 'notes', id));
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function emptyTrashInFirestore(uid: string, trashedIds: string[]): Promise<void> {
  return batchDeleteNotesForeverInFirestore(uid, trashedIds);
}

export async function restoreAllTrashInFirestore(uid: string, trashedIds: string[]): Promise<void> {
  return batchUpdateNotesInFirestore(uid, trashedIds, {
    isInTrash: false,
    isPinned: false,
  });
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
  const expiredIds = notes
    .filter((n) => {
      if (!n.isInTrash) return false;
      const deletedAt = n.trashDeletedAt ?? n.updatedAt;
      return durationMs === 0 || now - deletedAt >= durationMs;
    })
    .map((n) => n.id);

  if (expiredIds.length === 0) return [];
  await batchDeleteNotesForeverInFirestore(uid, expiredIds);
  return expiredIds;
}

export async function renameLabelAcrossNotesInFirestore(
  uid: string,
  oldName: string,
  newName: string
): Promise<void> {
  const path = `users/${uid}/notes`;
  for (const targetDb of [androidDb, defaultDb]) {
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
          batch.update(d.ref, { labels: nextLabels, updatedAt: serverTimestamp() });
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
  for (const targetDb of [androidDb, defaultDb]) {
    try {
      const snap = await getDocs(collection(targetDb, 'users', uid, 'notes'));
      const batch = writeBatch(targetDb);
      let count = 0;
      for (const d of snap.docs) {
        const labels: string[] = Array.isArray(d.data().labels) ? d.data().labels : [];
        if (labels.includes(labelName)) {
          batch.update(d.ref, {
            labels: arrayRemove(labelName),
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
    for (const targetDb of [androidDb]) {
      const batch = writeBatch(targetDb);
      for (const id of noteIds) {
        batch.update(doc(targetDb, 'users', uid, 'notes', id), {
          labels: arrayUnion(labelName.trim()),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
