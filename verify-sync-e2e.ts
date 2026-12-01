import assert from 'node:assert/strict';
import {
  computeSafeKeepTombstoneDocId,
  mergeSyncedNotesSnapshot,
  parseDocToNote,
} from './src/lib/firestoreNotes';
import {
  applyOfflineQueueToNotes,
  cancelQueuedMutationsForNote,
  clearOfflineMutationQueue,
  enqueueCreateMutation,
  enqueueDeleteForeverMutation,
  enqueueUpdateMutation,
  getCachedSyncedLabels,
  getLocalCachedNotes,
  getLocalKeepTombstones,
  getLocalNoteTombstones,
  getOfflineMutationQueue,
  recordLocalKeepTombstone,
  recordLocalNoteTombstone,
  resolveUpdateConflict,
  saveCachedSyncedLabels,
  saveLocalCachedNotes,
  setOfflineSyncStorageAdapter,
  type StorageAdapter,
} from './src/lib/offlineSyncQueue';
import { importParsedKeepNotes, type ParsedKeepNote } from './src/lib/googleKeepImport';
import type { Note, NoteTombstone } from './src/types';

class MemoryStorage implements StorageAdapter {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  get length(): number {
    return this.map.size;
  }
}

function makeNote(overrides: Partial<Note> & { id: string; userId: string }): Note {
  return {
    title: 'Note Title',
    content: 'Note Body',
    color: '#FFFFFF',
    isPinned: false,
    isStarred: false,
    isArchived: false,
    isInTrash: false,
    trashDeletedAt: null,
    labels: [],
    checklist: [],
    imageUris: [],
    drawingUris: [],
    audioUris: [],
    reminderTime: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

async function runAllTests() {
  const storage = new MemoryStorage();
  setOfflineSyncStorageAdapter(storage);

  const UID_A = 'google_uid_account_A_12345';
  const UID_B = 'google_uid_account_B_67890';

  // ---------------------------------------------------------------------------
  // TEST 1: Universal Multi-Account Isolation (Account A vs Account B)
  // ---------------------------------------------------------------------------
  const noteA1 = makeNote({ id: 'a_note_1', userId: UID_A, title: 'Account A Secret', isStarred: true });
  const noteB1 = makeNote({ id: 'b_note_1', userId: UID_B, title: 'Account B Secret', isPinned: true });
  saveLocalCachedNotes(UID_A, [noteA1]);
  saveLocalCachedNotes(UID_B, [noteB1]);
  saveCachedSyncedLabels(UID_A, ['WorkA']);
  saveCachedSyncedLabels(UID_B, ['PersonalB']);
  enqueueCreateMutation(UID_A, 'a_offline_1', { title: 'Offline A' });
  enqueueCreateMutation(UID_B, 'b_offline_1', { title: 'Offline B' });

  assert.equal(getLocalCachedNotes(UID_A).length, 1);
  assert.equal(getLocalCachedNotes(UID_A)[0].id, 'a_note_1');
  assert.equal(getLocalCachedNotes(UID_B).length, 1);
  assert.equal(getLocalCachedNotes(UID_B)[0].id, 'b_note_1');
  assert.deepEqual(getCachedSyncedLabels(UID_A), ['WorkA']);
  assert.deepEqual(getCachedSyncedLabels(UID_B), ['PersonalB']);
  assert.equal(getOfflineMutationQueue(UID_A).length, 1);
  assert.equal(getOfflineMutationQueue(UID_A)[0].noteId, 'a_offline_1');
  assert.equal(getOfflineMutationQueue(UID_B).length, 1);
  assert.equal(getOfflineMutationQueue(UID_B)[0].noteId, 'b_offline_1');

  // Cross-UID snapshot protection in mergeSyncedNotesSnapshot
  const leakedToB = new Map<string, Note>([
    ['a_note_1', noteA1],
    ['b_note_1', noteB1],
  ]);
  const mergeB = mergeSyncedNotesSnapshot({
    uid: UID_B,
    androidNotes: leakedToB,
    defaultNotes: new Map(),
    remoteTombstones: new Map(),
    localTombstones: {},
  });
  assert.deepEqual(
    mergeB.notes.map((n) => n.id),
    ['b_note_1'],
    'Account B must never render notes owned by Account A'
  );

  // ---------------------------------------------------------------------------
  // TEST 2: Mobile Delete -> Web Immediate Disappearance + No Resurrection
  //         (Even when split-brain ghost copy lingers in defaultDb!)
  // ---------------------------------------------------------------------------
  const sharedId = 'mobile_deleted_note_1';
  const ghostCopy = makeNote({
    id: sharedId,
    userId: UID_A,
    title: 'Created on Web, Deleted on Mobile',
    externalKeepId: 'keep_abc/123',
    updatedAt: 1700000100000,
  });

  const deleteMerge = mergeSyncedNotesSnapshot({
    uid: UID_A,
    androidNotes: new Map(), // Deleted from Android DB!
    defaultNotes: new Map([[sharedId, ghostCopy]]), // Lingering ghost in default DB!
    remoteTombstones: new Map(),
    localTombstones: {},
    androidRemovedIds: new Set([sharedId]),
    nowMs: 1700000200000,
  });

  assert.equal(deleteMerge.notes.length, 0, 'Deleted-on-mobile note must vanish from merged Web list immediately');
  assert.equal(deleteMerge.detectedDeletedIds.length, 1);
  assert.equal(deleteMerge.detectedDeletedIds[0].noteId, sharedId);
  assert.equal(deleteMerge.detectedDeletedIds[0].externalKeepId, 'keep_abc/123');
  assert.deepEqual(deleteMerge.orphanDeleteFromDefault, [sharedId], 'Orphan ghost in defaultDb must be scheduled for purge');

  // Subsequent reload / reconnect sees remoteTombstone -> stays gone forever
  const reloadMerge = mergeSyncedNotesSnapshot({
    uid: UID_A,
    androidNotes: new Map(),
    defaultNotes: new Map([[sharedId, ghostCopy]]),
    remoteTombstones: new Map([[sharedId, deleteMerge.mergedTombstones[sharedId]]]),
    localTombstones: deleteMerge.mergedTombstones,
    nowMs: 1700000300000,
  });
  assert.equal(reloadMerge.notes.length, 0, 'Ghost copy must stay suppressed across reloads by tombstone');

  // ---------------------------------------------------------------------------
  // TEST 3: Mobile Soft-Permanent-Delete Flags (isDeleted + !isInTrash, permanentlyDeleted)
  // ---------------------------------------------------------------------------
  const softDelNote = parseDocToNote('soft_del_1', {
    uid: UID_A,
    title: 'Android soft permanently deleted',
    permanentlyDeleted: true,
    updatedAt: 1700000400000,
  });
  assert.equal(softDelNote.isPermanentlyDeleted, true);
  const softMerge = mergeSyncedNotesSnapshot({
    uid: UID_A,
    androidNotes: new Map([['soft_del_1', softDelNote]]),
    defaultNotes: new Map(),
    remoteTombstones: new Map(),
    localTombstones: {},
    nowMs: 1700000450000,
  });
  assert.equal(softMerge.notes.length, 0);
  assert.deepEqual(softMerge.orphanDeleteFromAndroid, ['soft_del_1']);

  // ---------------------------------------------------------------------------
  // TEST 4: Android <-> Web Field Compatibility (Star/Favourite, Pin, Trash, Color, Checklist, Attachments)
  // ---------------------------------------------------------------------------
  const androidDoc = parseDocToNote('and_fields_1', {
    uid: UID_A,
    title: 'Android Note',
    body: 'Hello from mobile',
    pinned: true,
    starred: true,
    archived: false,
    inTrash: false,
    color: '#F28B82',
    labels: ['Travel', 'Urgent'],
    checklistItems: [{ id: 'c1', text: 'Pack bag', checked: true }],
    images: ['https://cdn.example.com/photo.jpg'],
    drawings: ['https://cdn.example.com/sketch.png'],
    audios: ['https://cdn.example.com/voice.m4a'],
    reminderAt: 1700005000000,
    externalKeepId: 'takeout:999',
    createdAt: 1700000000000,
    updatedAt: 1700000050000,
  });
  assert.equal(androidDoc.userId, UID_A);
  assert.equal(androidDoc.content, 'Hello from mobile');
  assert.equal(androidDoc.isPinned, true);
  assert.equal(androidDoc.isStarred, true);
  assert.equal(androidDoc.isArchived, false);
  assert.equal(androidDoc.isInTrash, false);
  assert.equal(androidDoc.color, '#F28B82');
  assert.deepEqual(androidDoc.labels, ['Travel', 'Urgent']);
  assert.deepEqual(androidDoc.checklist, [{ id: 'c1', text: 'Pack bag', isChecked: true }]);
  assert.deepEqual(androidDoc.imageUris, ['https://cdn.example.com/photo.jpg']);
  assert.deepEqual(androidDoc.drawingUris, ['https://cdn.example.com/sketch.png']);
  assert.deepEqual(androidDoc.audioUris, ['https://cdn.example.com/voice.m4a']);
  assert.equal(androidDoc.reminderTime, 1700005000000);
  assert.equal(androidDoc.externalKeepId, 'takeout:999');

  // ---------------------------------------------------------------------------
  // TEST 5: Offline Queue Persistence & Timestamp / Tombstone Conflict Resolution
  // ---------------------------------------------------------------------------
  clearOfflineMutationQueue(UID_A);
  const editNoteId = 'sync_conflict_note';
  const baseRemoteNote = makeNote({
    id: editNoteId,
    userId: UID_A,
    title: 'Original Title',
    updatedAt: 1700001000000,
  });
  // Queued offline edit at 1700001005000 (based on remote version 1700001000000)
  const queueAfterEdit = enqueueUpdateMutation(
    UID_A,
    editNoteId,
    { title: 'Offline Edit', isStarred: true },
    baseRemoteNote.updatedAt,
    1700001005000
  );
  const queuedEdit = queueAfterEdit[0];
  if (queuedEdit.type !== 'update') throw new Error('Expected update mutation');

  // Scenario 5a: Replaying offline edit before remote changed -> APPLY
  const resApply = resolveUpdateConflict(queuedEdit, baseRemoteNote, null);
  assert.equal(resApply.action, 'apply');

  // Scenario 5b: Remote was updated MORE RECENTLY (e.g. from mobile at 1700001099000) -> DROP stale offline edit
  const newerRemoteNote = { ...baseRemoteNote, title: 'Mobile Newer Edit', updatedAt: 1700001099000 };
  const resDropNewer = resolveUpdateConflict(queuedEdit, newerRemoteNote, null);
  assert.equal(resDropNewer.action, 'drop');
  assert.match(resDropNewer.reason || '', /Newer remote changes/i);

  // Scenario 5c: Remote was permanently DELETED while offline -> DROP offline update (no resurrection!)
  const remoteTomb: NoteTombstone = {
    noteId: editNoteId,
    userId: UID_A,
    deletedAt: 1700001020000,
    deletedByPlatform: 'android',
  };
  const resDropDeleted = resolveUpdateConflict(queuedEdit, null, remoteTomb);
  assert.equal(resDropDeleted.action, 'drop');
  assert.match(resDropDeleted.reason || '', /Deleted more recently/i);

  // Scenario 5d: Offline permanent delete hides note immediately via applyOfflineQueueToNotes
  enqueueDeleteForeverMutation(UID_A, editNoteId, [], 'keep_xyz');
  const overlaid = applyOfflineQueueToNotes(UID_A, [baseRemoteNote], {});
  assert.equal(overlaid.length, 0, 'Queued delete_forever must immediately hide note in UI overlay');
  cancelQueuedMutationsForNote(UID_A, editNoteId);
  clearOfflineMutationQueue(UID_A);

  // ---------------------------------------------------------------------------
  // TEST 6: Keep Tombstone Doc ID Safety + No Re-Import After Delete + 150-Note 100% Queue Non-Regression
  // ---------------------------------------------------------------------------
  const safeId1 = computeSafeKeepTombstoneDocId('notes/1700000000000.abcdef/xyz:123');
  assert.match(safeId1, /^[a-zA-Z0-9_-]+$/);
  assert.ok(safeId1.length <= 128);

  const parsedBatch: ParsedKeepNote[] = Array.from({ length: 150 }, (_, idx) => ({
    externalKeepId: `keep_ext_${idx}`,
    title: `Keep Note ${idx}`,
    content: `Content body ${idx}`,
    color: '#FFFFFF',
    isPinned: idx % 10 === 0,
    isArchived: false,
    isInTrash: false,
    labels: ['Imported'],
    checklist: [],
    attachments: [],
    createdAt: 1700000000000 + idx,
    updatedAt: 1700000000000 + idx,
    method: 'google_takeout',
  }));

  // Suppose 10 Keep notes were previously deleted forever (stored in keepTombstones)
  const deletedKeepIds = new Set<string>(
    Array.from({ length: 10 }, (_, idx) => `keep_ext_${idx}`)
  );

  // Record tombstone locally for User A and confirm User B's keepTombstones remain empty
  recordLocalNoteTombstone(UID_A, {
    noteId: 'n_k_0',
    userId: UID_A,
    deletedAt: 1700002000000,
    deletedByPlatform: 'web',
    externalKeepId: 'keep_ext_0',
  });
  recordLocalKeepTombstone(UID_A, {
    externalKeepId: 'keep_ext_0',
    noteId: 'n_k_0',
    userId: UID_A,
    deletedAt: 1700002000000,
  });
  assert.ok(getLocalNoteTombstones(UID_A)['n_k_0']);
  assert.ok(getLocalKeepTombstones(UID_A)['keep_ext_0']);
  assert.equal(Object.keys(getLocalKeepTombstones(UID_B)).length, 0);

  const createdIds: string[] = [];
  let lastProgress = 0;
  const importRes = await importParsedKeepNotes({
    uid: UID_B, // Test on Account B so any account works!
    userEmail: 'accountb@gmail.com',
    parsedNotes: parsedBatch,
    existingNotes: [],
    deletedKeepIds,
    respectDeletedTombstones: true,
    concurrency: 6,
    batchSize: 5,
    onProgress: (p) => {
      lastProgress = p.progressPct;
    },
    adapters: {
      persistBatch: async (_uid, items) => {
        for (const it of items) {
          createdIds.push(it.data.externalKeepId || it.id);
        }
      },
      persistSingleCreate: async (_uid, initial) => {
        createdIds.push(initial.externalKeepId || 'single');
        return initial.id || 'single';
      },
      persistSingleUpdate: async () => {},
      uploadAttachment: async ({ attachment }) => ({ kind: attachment.kind, url: 'https://example.com/att.jpg' }),
    },
  });

  assert.equal(importRes.totalDiscovered, 150);
  assert.equal(importRes.importedCount, 140, '10 tombstoned Keep notes must NOT be recreated');
  assert.equal(createdIds.length, 140);
  assert.ok(!createdIds.includes('keep_ext_0'), 'Tombstoned Keep note must be skipped');
  assert.ok(!createdIds.includes('keep_ext_9'), 'Tombstoned Keep note must be skipped');
  assert.equal(lastProgress, 100, 'Queue must complete to 100% without stalling');

  console.log('PASS: All universal multi-account bidirectional sync, tombstone suppression, conflict resolution, and 150-note Keep import tests passed!');
}

runAllTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
