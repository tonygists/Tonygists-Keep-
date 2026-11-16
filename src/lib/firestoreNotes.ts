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
} from 'firebase/firestore';
import type { ChecklistItem, EntitlementState, Note } from '../types';
import { normalizeHexColor } from './colors';
import { db, handleFirestoreError, OperationType } from './firebase';

function toEpochMs(value: unknown, fallback = Date.now()): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (value && typeof (value as any).toMillis === 'function') {
    return (value as any).toMillis();
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return fallback;
}

function parseDocToNote(id: string, data: DocumentData, hasPendingWrites: boolean): Note {
  const isPinned = Boolean(data.isPinned ?? data.pinned ?? false);
  const isArchived = Boolean(data.isArchived ?? data.archived ?? false);
  const isInTrash = Boolean(data.isInTrash ?? data.inTrash ?? false);

  const rawChecklist = Array.isArray(data.checklist) ? data.checklist : [];
  const checklist: ChecklistItem[] = rawChecklist.map((item: any, idx: number) => ({
    id: String(item?.id || `${id}_ci_${idx}`),
    text: String(item?.text || ''),
    isChecked: Boolean(item?.isChecked ?? item?.checked ?? false),
  }));

  return {
    id,
    userId: String(data.userId || ''),
    title: String(data.title || ''),
    content: String(data.content || ''),
    color: normalizeHexColor(data.color),
    isPinned,
    isArchived,
    isInTrash,
    trashDeletedAt: data.trashDeletedAt ? toEpochMs(data.trashDeletedAt, 0) || null : null,
    labels: Array.isArray(data.labels) ? data.labels.map(String).filter(Boolean) : [],
    checklist,
    imageUris: Array.isArray(data.imageUris) ? data.imageUris.map(String).filter(Boolean) : [],
    drawingUris: Array.isArray(data.drawingUris) ? data.drawingUris.map(String).filter(Boolean) : [],
    audioUris: Array.isArray(data.audioUris) ? data.audioUris.map(String).filter(Boolean) : [],
    reminderTime:
      typeof data.reminderTime === 'number' && Number.isFinite(data.reminderTime)
        ? data.reminderTime
        : null,
    createdAt: toEpochMs(data.createdAt, Date.now()),
    updatedAt: toEpochMs(data.updatedAt, Date.now()),
    hasPendingWrites,
  };
}

export function subscribeToNotes(
  uid: string,
  onNotes: (notes: Note[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = `users/${uid}/notes`;
  const colRef = collection(db, 'users', uid, 'notes');
  return onSnapshot(
    colRef,
    { includeMetadataChanges: true },
    (snapshot) => {
      const notes = snapshot.docs.map((d) =>
        parseDocToNote(d.id, d.data(), d.metadata.hasPendingWrites)
      );
      notes.sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      });
      onNotes(notes);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (e: any) {
        onError?.(e);
      }
    }
  );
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
        adminUnlocked = d.unlocked === true && (d.revokedAtMs == null);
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

  return payload;
}

export async function createNoteInFirestore(
  uid: string,
  initial: Partial<Note> & { id?: string } = {}
): Promise<string> {
  const noteId = initial.id || crypto.randomUUID();
  const path = `users/${uid}/notes/${noteId}`;
  const docRef = doc(db, 'users', uid, 'notes', noteId);

  const payload = {
    userId: uid,
    title: String(initial.title || '').slice(0, 5000),
    content: String(initial.content || '').slice(0, 200000),
    color: normalizeHexColor(initial.color),
    isPinned: Boolean(initial.isPinned),
    pinned: Boolean(initial.isPinned),
    isArchived: Boolean(initial.isArchived),
    archived: Boolean(initial.isArchived),
    isInTrash: false,
    inTrash: false,
    trashDeletedAt: null,
    labels: (initial.labels || []).slice(0, 50),
    checklist: (initial.checklist || []).slice(0, 500).map((c) => ({
      id: String(c.id),
      text: String(c.text || ''),
      isChecked: Boolean(c.isChecked),
    })),
    imageUris: (initial.imageUris || []).slice(0, 50),
    drawingUris: (initial.drawingUris || []).slice(0, 50),
    audioUris: (initial.audioUris || []).slice(0, 50),
    reminderTime: initial.reminderTime ?? null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(docRef, payload);
    return noteId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateNoteInFirestore(
  uid: string,
  noteId: string,
  patch: Partial<Note>
): Promise<void> {
  const path = `users/${uid}/notes/${noteId}`;
  const docRef = doc(db, 'users', uid, 'notes', noteId);
  const payload = sanitizeNotePayload(uid, patch);
  try {
    await setDoc(docRef, payload, { merge: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteNoteForeverInFirestore(uid: string, noteId: string): Promise<void> {
  const path = `users/${uid}/notes/${noteId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'notes', noteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function batchUpdateNotesInFirestore(
  uid: string,
  noteIds: string[],
  patch: Partial<Note>
): Promise<void> {
  if (noteIds.length === 0) return;
  const path = `users/${uid}/notes`;
  const batch = writeBatch(db);
  const payload = sanitizeNotePayload(uid, patch);
  for (const id of noteIds) {
    batch.update(doc(db, 'users', uid, 'notes', id), payload);
  }
  try {
    await batch.commit();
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
  const batch = writeBatch(db);
  for (const id of noteIds) {
    batch.delete(doc(db, 'users', uid, 'notes', id));
  }
  try {
    await batch.commit();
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
): Promise<number> {
  if (retentionPeriod === 'Keep Forever') return 0;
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

  if (expiredIds.length === 0) return 0;
  await batchDeleteNotesForeverInFirestore(uid, expiredIds);
  return expiredIds.length;
}

export async function renameLabelAcrossNotesInFirestore(
  uid: string,
  oldName: string,
  newName: string
): Promise<void> {
  const path = `users/${uid}/notes`;
  try {
    const snap = await getDocs(collection(db, 'users', uid, 'notes'));
    const batch = writeBatch(db);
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
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeLabelFromNotesInFirestore(
  uid: string,
  labelName: string
): Promise<void> {
  const path = `users/${uid}/notes`;
  try {
    const snap = await getDocs(collection(db, 'users', uid, 'notes'));
    const batch = writeBatch(db);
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
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function addLabelToNotesInFirestore(
  uid: string,
  noteIds: string[],
  labelName: string
): Promise<void> {
  if (noteIds.length === 0 || !labelName.trim()) return;
  const path = `users/${uid}/notes`;
  const batch = writeBatch(db);
  for (const id of noteIds) {
    batch.update(doc(db, 'users', uid, 'notes', id), {
      labels: arrayUnion(labelName.trim()),
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertImportedNotesBatchInFirestore(
  uid: string,
  notes: Note[]
): Promise<void> {
  if (notes.length === 0) return;
  const path = `users/${uid}/notes`;
  const CHUNK_SIZE = 350;
  try {
    for (let i = 0; i < notes.length; i += CHUNK_SIZE) {
      const slice = notes.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const n of slice) {
        const ref = doc(db, 'users', uid, 'notes', n.id);
        batch.set(
          ref,
          {
            userId: uid,
            title: String(n.title || '').slice(0, 5000),
            content: String(n.content || '').slice(0, 200000),
            color: normalizeHexColor(n.color).slice(0, 32),
            isPinned: Boolean(n.isPinned),
            pinned: Boolean(n.isPinned),
            isArchived: Boolean(n.isArchived),
            archived: Boolean(n.isArchived),
            isInTrash: Boolean(n.isInTrash),
            inTrash: Boolean(n.isInTrash),
            trashDeletedAt: n.trashDeletedAt ? Timestamp.fromMillis(n.trashDeletedAt) : null,
            labels: (n.labels || []).slice(0, 50),
            checklist: (n.checklist || []).slice(0, 500).map((c) => ({
              id: String(c.id),
              text: String(c.text || ''),
              isChecked: Boolean(c.isChecked),
            })),
            imageUris: (n.imageUris || []).slice(0, 50),
            drawingUris: (n.drawingUris || []).slice(0, 50),
            audioUris: (n.audioUris || []).slice(0, 50),
            reminderTime: n.reminderTime ?? null,
            createdAt: Timestamp.fromMillis(n.createdAt || Date.now()),
            updatedAt: Timestamp.fromMillis(n.updatedAt || Date.now()),
          },
          { merge: true }
        );
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
