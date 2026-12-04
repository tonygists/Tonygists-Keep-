import type { Note, KeepTombstone, NoteTombstone } from '../types';

export interface StorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

let activeStorageAdapter: StorageAdapter | null = null;

export function setOfflineSyncStorageAdapter(adapter: StorageAdapter | null): void {
  activeStorageAdapter = adapter;
}

const memoryNotesCache = new Map<string, Note[]>();
const memoryNoteTombstones = new Map<string, Record<string, NoteTombstone>>();
const memoryKeepTombstones = new Map<string, Record<string, KeepTombstone>>();
const memoryKnownIds = new Map<string, Set<string>>();
const memoryQueuedMutations = new Map<string, Array<{ type: string; noteId: string; payload?: any }>>();
const memorySyncedLabels = new Map<string, string[]>();

function readSyncStorage(key: string): string | null {
  try {
    if (activeStorageAdapter) {
      const val = activeStorageAdapter.getItem(key);
      return typeof val === 'string' ? val : null;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(key);
    }
  } catch {}
  return null;
}

function writeSyncStorage(key: string, value: string): void {
  try {
    if (activeStorageAdapter) {
      activeStorageAdapter.setItem(key, value);
      return;
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {}
}

function removeSyncStorage(key: string): void {
  try {
    if (activeStorageAdapter) {
      activeStorageAdapter.removeItem(key);
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {}
}

export function saveLocalCachedNotes(uid: string, notes: Note[]): void {
  memoryNotesCache.set(uid, notes);
  writeSyncStorage(`tgk_notes_${uid}`, JSON.stringify(notes.slice(0, 500)));
}

export function getLocalCachedNotes(uid: string): Note[] {
  if (memoryNotesCache.has(uid)) {
    return memoryNotesCache.get(uid)!;
  }
  try {
    const raw = readSyncStorage(`tgk_notes_${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memoryNotesCache.set(uid, parsed);
        return parsed;
      }
    }
  } catch {}
  return [];
}

export function recordLocalNoteTombstone(uid: string, tomb: NoteTombstone): void {
  let map = memoryNoteTombstones.get(uid);
  if (!map) {
    map = { ...getLocalNoteTombstones(uid) };
    memoryNoteTombstones.set(uid, map);
  }
  map[tomb.noteId] = tomb;
  writeSyncStorage(`tgk_note_tombs_${uid}`, JSON.stringify(map));
}

export function getLocalNoteTombstones(uid: string): Record<string, NoteTombstone> {
  if (memoryNoteTombstones.has(uid)) {
    return memoryNoteTombstones.get(uid)!;
  }
  try {
    const raw = readSyncStorage(`tgk_note_tombs_${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        memoryNoteTombstones.set(uid, parsed);
        return parsed;
      }
    }
  } catch {}
  return {};
}

export function removeLocalNoteTombstones(uid: string, noteIds: string[]): void {
  if (noteIds.length === 0) return;
  const map = { ...getLocalNoteTombstones(uid) };
  let changed = false;
  for (const id of noteIds) {
    if (id && map[id]) {
      delete map[id];
      changed = true;
    }
  }
  if (!changed) return;
  memoryNoteTombstones.set(uid, map);
  writeSyncStorage(`tgk_note_tombs_${uid}`, JSON.stringify(map));
}

export function removeLocalKeepTombstones(uid: string, externalKeepIds: string[]): void {
  if (externalKeepIds.length === 0) return;
  const map = { ...getLocalKeepTombstones(uid) };
  let changed = false;
  for (const extId of externalKeepIds) {
    if (extId && map[extId]) {
      delete map[extId];
      changed = true;
    }
  }
  if (!changed) return;
  memoryKeepTombstones.set(uid, map);
  writeSyncStorage(`tgk_keep_tombs_${uid}`, JSON.stringify(map));
}

export function recordLocalKeepTombstone(uid: string, tomb: KeepTombstone): void {
  let map = memoryKeepTombstones.get(uid);
  if (!map) {
    map = { ...getLocalKeepTombstones(uid) };
    memoryKeepTombstones.set(uid, map);
  }
  map[tomb.externalKeepId] = tomb;
  writeSyncStorage(`tgk_keep_tombs_${uid}`, JSON.stringify(map));
}

export function getLocalKeepTombstones(uid: string): Record<string, KeepTombstone> {
  if (memoryKeepTombstones.has(uid)) {
    return memoryKeepTombstones.get(uid)!;
  }
  try {
    const raw = readSyncStorage(`tgk_keep_tombs_${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        memoryKeepTombstones.set(uid, parsed);
        return parsed;
      }
    }
  } catch {}
  return {};
}

export function getKnownDbIds(uid: string, dbKey: 'android' | 'default'): Set<string> {
  const key = `${uid}:${dbKey}`;
  if (memoryKnownIds.has(key)) return memoryKnownIds.get(key)!;
  const set = new Set<string>();
  memoryKnownIds.set(key, set);
  return set;
}

export function saveKnownDbIds(uid: string, dbKey: 'android' | 'default', ids: Set<string>): void {
  memoryKnownIds.set(`${uid}:${dbKey}`, new Set(ids));
}

export function getQueuedCreateOrUpdateNoteIds(uid: string): Set<string> {
  const q = memoryQueuedMutations.get(uid) || [];
  return new Set(q.map((m) => m.noteId));
}

export function getOfflineMutationQueue(uid: string): Array<{ type: string; noteId: string; payload?: any }> {
  return memoryQueuedMutations.get(uid) || [];
}

export function clearOfflineMutationQueue(uid: string): void {
  memoryQueuedMutations.set(uid, []);
}

export function enqueueCreateMutation(
  uid: string,
  noteIdOrNote: string | Note,
  initial: Partial<Note> = {}
): Array<{ type: string; noteId: string; payload?: any }> {
  const noteId = typeof noteIdOrNote === 'string' ? noteIdOrNote : noteIdOrNote.id;
  const payload = typeof noteIdOrNote === 'string' ? { id: noteIdOrNote, ...initial } : noteIdOrNote;
  const q = memoryQueuedMutations.get(uid) || [];
  q.push({ type: 'create', noteId, payload });
  memoryQueuedMutations.set(uid, q);
  return q;
}

export function enqueueUpdateMutation(
  uid: string,
  noteId: string,
  patch: Partial<Note>,
  baseUpdatedAt?: number,
  clientUpdatedAt?: number
): Array<{ type: string; noteId: string; payload?: any }> {
  const q = memoryQueuedMutations.get(uid) || [];
  q.push({ type: 'update', noteId, payload: { patch, baseUpdatedAt, clientUpdatedAt } });
  memoryQueuedMutations.set(uid, q);
  return q;
}

export function enqueueDeleteForeverMutation(
  uid: string,
  noteId: string,
  mediaUrls: string[] = [],
  externalKeepId?: string
): Array<{ type: string; noteId: string; payload?: any }> {
  recordLocalNoteTombstone(uid, {
    noteId,
    userId: uid,
    deletedAt: Date.now(),
    deletedByPlatform: 'web',
    externalKeepId,
  });
  if (externalKeepId) {
    recordLocalKeepTombstone(uid, {
      externalKeepId,
      noteId,
      userId: uid,
      deletedAt: Date.now(),
    });
  }
  const q = memoryQueuedMutations.get(uid) || [];
  q.push({ type: 'delete_forever', noteId, payload: { mediaUrls, externalKeepId } });
  memoryQueuedMutations.set(uid, q);
  return q;
}

export function cancelQueuedMutationsForNote(uid: string, noteId: string): void {
  const q = memoryQueuedMutations.get(uid);
  if (q) {
    memoryQueuedMutations.set(
      uid,
      q.filter((m) => m.noteId !== noteId)
    );
  }
}

export function removeNoteFromLocalCache(uid: string, noteId: string): void {
  const notes = getLocalCachedNotes(uid);
  if (notes.length > 0) {
    const filtered = notes.filter((n) => n.id !== noteId);
    if (filtered.length !== notes.length) {
      saveLocalCachedNotes(uid, filtered);
    }
  }
}

export function getCachedSyncedLabels(uid: string): string[] {
  if (memorySyncedLabels.has(uid)) {
    return memorySyncedLabels.get(uid)!;
  }
  try {
    const raw = readSyncStorage(`tgk_labels_${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memorySyncedLabels.set(uid, parsed);
        return parsed;
      }
    }
  } catch {}
  return [];
}

export function saveCachedSyncedLabels(uid: string, labels: string[]): void {
  memorySyncedLabels.set(uid, labels);
  writeSyncStorage(`tgk_labels_${uid}`, JSON.stringify(labels));
}

export function resolveUpdateConflict(
  queuedEdit: { payload?: { clientUpdatedAt?: number; baseUpdatedAt?: number } },
  remote: Note | null,
  tombstone: NoteTombstone | null
): { action: 'apply' | 'drop'; reason: string } {
  if (tombstone) {
    return { action: 'drop', reason: 'Deleted more recently by tombstone' };
  }
  if (!remote) {
    return { action: 'drop', reason: 'Remote note not found' };
  }
  const clientTime = queuedEdit?.payload?.clientUpdatedAt || 0;
  if (remote.updatedAt > clientTime) {
    return { action: 'drop', reason: 'Newer remote changes detected' };
  }
  return { action: 'apply', reason: 'Local client edit is newer or valid' };
}

export function applyOfflineQueueToNotes(
  uid: string,
  notes: Note[],
  tombstones: Record<string, NoteTombstone>
): Note[] {
  const tombs = { ...getLocalNoteTombstones(uid), ...tombstones };
  return notes.filter((n) => !tombs[n.id]);
}

export function clearUserOfflineMemoryState(uid: string): void {
  if (!uid) return;
  memoryNotesCache.delete(uid);
  memoryNoteTombstones.delete(uid);
  memoryKeepTombstones.delete(uid);
  memoryKnownIds.delete(`${uid}:android`);
  memoryKnownIds.delete(`${uid}:default`);
  memoryQueuedMutations.delete(uid);
  memorySyncedLabels.delete(uid);
  for (const prefix of [
    'tgk_notes_',
    'tgk_note_tombs_',
    'tgk_keep_tombs_',
    'tgk_sync_queue_',
    'tgk_labels_',
    'tgk_keep_ckpt_',
    'tgk_keep_failed_att_',
  ]) {
    removeSyncStorage(`${prefix}${uid}`);
  }
}

