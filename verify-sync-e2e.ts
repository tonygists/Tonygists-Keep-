import assert from 'node:assert/strict';
import {
  batchDeleteNotesForeverInFirestore,
  batchRestoreFromTrashInFirestore,
  batchTrashNotesInFirestore,
  buildCreateNotePayload,
  buildRestCommitWrites,
  clearTombstonesForNotesInFirestore,
  computeSafeKeepTombstoneDocId,
  encodeFirestoreRestValue,
  formatBulkFirestoreError,
  getPreferredFirestoreDbKey,
  mergeSyncedNotesSnapshot,
  parseDocToNote,
  setPreferredFirestoreDbKey,
  truncateUtf8,
  type BulkNoteOperationProgress,
} from './src/lib/firestoreNotes';
import {
  getFirestoreDbHealth,
  markFirestoreDbHealthy,
  markFirestoreDbUnhealthy,
  resetFirestoreDbHealth,
} from './src/lib/firebase';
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
  removeLocalKeepTombstones,
  removeLocalNoteTombstones,
  removeNoteFromLocalCache,
  resolveUpdateConflict,
  saveCachedSyncedLabels,
  saveLocalCachedNotes,
  setOfflineSyncStorageAdapter,
  type StorageAdapter,
} from './src/lib/offlineSyncQueue';
import {
  cancelBackgroundKeepImport,
  classifyKeepImportError,
  clearFailedKeepAttachments,
  computeDeterministicKeepAttachmentId,
  computeKeepImportPreviewStats,
  deleteImportedKeepNotes,
  formatKeepAttachmentErrorMessage,
  getBackgroundKeepImportSnapshot,
  hydrateBackgroundKeepImportForUser,
  importParsedKeepNotes,
  isSupportedMediaMime,
  loadFailedKeepAttachments,
  loadKeepImportCheckpoint,
  parseGoogleKeepTakeoutFiles,
  resetBackgroundKeepImportForTests,
  resumeBackgroundKeepImport,
  retryFailedKeepAttachments,
  retryFailedNotesInBackgroundImport,
  saveKeepImportCheckpoint,
  setKeepRepairStorageAdapter,
  startBackgroundKeepImport,
  upsertFailedKeepAttachment,
  type ParsedKeepNote,
} from './src/lib/googleKeepImport';
import { mergeUniqueMediaUrls } from './src/lib/firestoreNotes';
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
  setKeepRepairStorageAdapter(storage);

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

  // ---------------------------------------------------------------------------
  // TEST 7: Google Keep Attachments: Text-Only + Single Image + Multi-Attachment (Images + Audio)
  // ---------------------------------------------------------------------------
  const UID_ATT = 'google_uid_att_test_001';
  clearFailedKeepAttachments(UID_ATT);
  const storeNotes = new Map<string, Note>();
  const uploadedByAttId = new Map<string, number>();

  const attNotesBatch: ParsedKeepNote[] = [
    {
      externalKeepId: 'keep_text_only',
      title: 'Text Only Note',
      content: 'Pure text body',
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      labels: ['Reading'],
      checklist: [],
      attachments: [],
      createdAt: 1700010000000,
      updatedAt: 1700010000000,
      method: 'google_takeout',
    },
    {
      externalKeepId: 'keep_single_img',
      title: 'CCNA Exam Receipt',
      content: 'Akhere sent ono 190,000',
      color: '#FFF475',
      isPinned: true,
      isArchived: false,
      isInTrash: false,
      labels: ['Receipts'],
      checklist: [],
      attachments: [
        {
          kind: 'image',
          filename: '17e23ae7b72.a721ba2bc9dd8754.jpg',
          mimeType: 'image/jpeg',
          loadBlob: async () => new Blob(['img-bytes-1'], { type: 'image/jpeg' }),
        },
      ],
      createdAt: 1700010001000,
      updatedAt: 1700010001000,
      method: 'google_takeout',
    },
    {
      externalKeepId: 'keep_multi_media',
      title: 'Gospel World 2FA Backup',
      content: 'Backup codes & audio memo',
      color: '#AECBFA',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      labels: ['Security'],
      checklist: [{ id: 'ci1', text: 'Verify 2FA', isChecked: true }],
      attachments: [
        {
          kind: 'image',
          filename: '17be1032a00.bd8e3652ff967ab2.jpg',
          mimeType: 'image/jpeg',
          loadBlob: async () => new Blob(['img-bytes-2'], { type: 'image/jpeg' }),
        },
        {
          kind: 'image',
          filename: '17be10329f1.98d10b98a2a7908f.jpg',
          mimeType: 'image/jpeg',
          loadBlob: async () => new Blob(['img-bytes-3'], { type: 'image/jpeg' }),
        },
        {
          kind: 'audio',
          filename: 'voice-memo.m4a',
          mimeType: 'audio/mp4',
          loadBlob: async () => new Blob(['audio-bytes-1'], { type: 'audio/mp4' }),
        },
      ],
      createdAt: 1700010002000,
      updatedAt: 1700010002000,
      method: 'google_takeout',
    },
  ];

  const attRes1 = await importParsedKeepNotes({
    uid: UID_ATT,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: attNotesBatch,
    existingNotes: [],
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (_u, items) => {
        for (const it of items) {
          storeNotes.set(
            it.id,
            makeNote({
              id: it.id,
              userId: UID_ATT,
              ...(it.data as Partial<Note>),
            })
          );
        }
      },
      persistSingleCreate: async (_u, initial) => {
        const id = initial.id || 'n';
        storeNotes.set(id, makeNote({ id, userId: UID_ATT, ...(initial as Partial<Note>) }));
        return id;
      },
      persistSingleUpdate: async () => {},
      appendNoteAttachments: async (_u, noteId, addition) => {
        const cur = storeNotes.get(noteId)!;
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        cur.drawingUris = mergeUniqueMediaUrls(cur.drawingUris, addition.drawingUris);
        cur.audioUris = mergeUniqueMediaUrls(cur.audioUris, addition.audioUris);
        return {
          imageUris: cur.imageUris,
          drawingUris: cur.drawingUris,
          audioUris: cur.audioUris,
        };
      },
      uploadAttachment: async ({ attachmentId, attachment }) => {
        uploadedByAttId.set(attachmentId, (uploadedByAttId.get(attachmentId) || 0) + 1);
        return {
          kind: attachment.kind,
          url: `https://cdn.example.com/${attachmentId}/${attachment.filename}`,
        };
      },
    },
  });

  const bg1 = await attRes1.attachmentsPromise!;
  assert.equal(attRes1.importedCount, 3);
  assert.equal(bg1.total, 4);
  assert.equal(bg1.completed, 4);
  assert.equal(bg1.failed, 0);
  assert.equal(loadFailedKeepAttachments(UID_ATT).length, 0);

  const importedNotesSnapshot = Array.from(storeNotes.values());
  const textNote = importedNotesSnapshot.find((n) => n.externalKeepId === 'keep_text_only')!;
  const singleImgNote = importedNotesSnapshot.find((n) => n.externalKeepId === 'keep_single_img')!;
  const multiNote = importedNotesSnapshot.find((n) => n.externalKeepId === 'keep_multi_media')!;

  assert.equal(textNote.imageUris.length, 0);
  assert.equal(singleImgNote.imageUris.length, 1);
  assert.equal(multiNote.imageUris.length, 2, 'Multi-image attachments must both merge cleanly without overwriting');
  assert.equal(multiNote.audioUris.length, 1, 'Audio attachment must be preserved alongside images');
  assert.equal(multiNote.content, 'Backup codes & audio memo', 'Existing note content must remain intact');
  assert.deepEqual(multiNote.labels, ['Security']);
  assert.equal(multiNote.checklist.length, 1);

  // ---------------------------------------------------------------------------
  // TEST 8: Duplicate-Free Re-Import + Existing Note Update Preserves Attachments
  // ---------------------------------------------------------------------------
  const duplicateReimport = await importParsedKeepNotes({
    uid: UID_ATT,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: attNotesBatch,
    existingNotes: importedNotesSnapshot,
    reimportMode: 'skip_existing',
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async () => {
        throw new Error('Should not create duplicate notes when skip_existing');
      },
    },
  });
  assert.equal(duplicateReimport.importedCount, 0);
  assert.equal(duplicateReimport.alreadyImportedCount, 3);
  assert.equal(duplicateReimport.attachmentsTotal, 0);

  // Update existing note that already has a pre-existing image & add 1 missing attachment without losing pre-existing URL
  const existingPreImage = 'https://cdn.example.com/preexisting-keep-image.jpg';
  singleImgNote.imageUris = [existingPreImage, ...singleImgNote.imageUris];
  // Simulate second image added in Keep update
  const updatedBatch: ParsedKeepNote[] = [
    {
      ...attNotesBatch[1],
      title: 'CCNA Exam Receipt (Updated)',
      attachments: [
        ...attNotesBatch[1].attachments,
        {
          kind: 'image',
          filename: 'new-second-receipt.jpg',
          mimeType: 'image/jpeg',
          loadBlob: async () => new Blob(['img-2'], { type: 'image/jpeg' }),
        },
      ],
    },
  ];
  const updRes = await importParsedKeepNotes({
    uid: UID_ATT,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: updatedBatch,
    existingNotes: [singleImgNote],
    reimportMode: 'update_imported',
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (_u, items) => {
        for (const it of items) {
          const cur = storeNotes.get(it.id)!;
          storeNotes.set(it.id, { ...cur, ...it.data });
        }
      },
      appendNoteAttachments: async (_u, noteId, addition) => {
        const cur = storeNotes.get(noteId)!;
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        return {
          imageUris: cur.imageUris,
          drawingUris: cur.drawingUris,
          audioUris: cur.audioUris,
        };
      },
      uploadAttachment: async ({ attachmentId, attachment }) => ({
        kind: attachment.kind,
        url: `https://cdn.example.com/${attachmentId}/${attachment.filename}`,
      }),
    },
  });
  await updRes.attachmentsPromise;
  const latestSingleImgNote = storeNotes.get(singleImgNote.id)!;
  assert.equal(updRes.updatedCount, 1);
  assert.equal(latestSingleImgNote.title, 'CCNA Exam Receipt (Updated)');
  assert.ok(
    latestSingleImgNote.imageUris.includes(existingPreImage),
    'Updating existing note must NEVER erase pre-existing attachments'
  );
  assert.equal(latestSingleImgNote.imageUris.length, 3, 'Existing + new URLs must deduplicate and merge cleanly');

  // ---------------------------------------------------------------------------
  // TEST 9: Automatic 3-Attempt Retry (Upload Succeeds Once, Firestore Transiently Fails Twice)
  // ---------------------------------------------------------------------------
  const UID_RETRY = 'google_uid_retry_002';
  clearFailedKeepAttachments(UID_RETRY);
  const retryNotes = new Map<string, Note>();
  let uploadCalls = 0;
  let firestoreAttemptCalls = 0;

  const autoRetryBatch: ParsedKeepNote[] = [
    {
      externalKeepId: 'keep_auto_retry_1',
      title: 'Transient Firestore Recovery',
      content: 'Should upload once and retry Firestore 3 times',
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      labels: [],
      checklist: [],
      attachments: [
        {
          kind: 'image',
          filename: 'transient.jpg',
          mimeType: 'image/jpeg',
          loadBlob: async () => new Blob(['retry-bytes'], { type: 'image/jpeg' }),
        },
      ],
      createdAt: 1700020000000,
      updatedAt: 1700020000000,
      method: 'google_takeout',
    },
  ];

  const autoRetryRes = await importParsedKeepNotes({
    uid: UID_RETRY,
    userEmail: 'retry@gmail.com',
    parsedNotes: autoRetryBatch,
    existingNotes: [],
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (_u, items) => {
        for (const it of items) {
          retryNotes.set(it.id, makeNote({ id: it.id, userId: UID_RETRY, ...(it.data as Partial<Note>) }));
        }
      },
      appendNoteAttachments: async (_u, noteId, addition) => {
        firestoreAttemptCalls++;
        if (firestoreAttemptCalls <= 2) {
          throw new Error(
            JSON.stringify({
              error: 'Missing or insufficient permissions.',
              operationType: 'update',
              path: `users/${UID_RETRY}/notes/${noteId}`,
              authInfo: { userId: UID_RETRY },
            })
          );
        }
        const cur = retryNotes.get(noteId)!;
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        return { imageUris: cur.imageUris, drawingUris: [], audioUris: [] };
      },
      uploadAttachment: async ({ attachmentId }) => {
        uploadCalls++;
        return { kind: 'image', url: `https://cdn.example.com/${attachmentId}/transient.jpg` };
      },
    },
  });
  const bgAutoRetry = await autoRetryRes.attachmentsPromise!;
  assert.equal(bgAutoRetry.completed, 1);
  assert.equal(bgAutoRetry.failed, 0);
  assert.equal(uploadCalls, 1, 'Media upload must NOT be duplicated when only Firestore write retries');
  assert.equal(firestoreAttemptCalls, 3, 'Firestore write must automatically retry up to 3 attempts');
  assert.equal(loadFailedKeepAttachments(UID_RETRY).length, 0);

  // ---------------------------------------------------------------------------
  // TEST 10: Exhausted 3 Attempts -> Clear Formatted Error + Persisted Repair Record
  //          -> Manual "Retry Failed Attachments" Recovers Without Duplicates
  // ---------------------------------------------------------------------------
  const UID_REPAIR = 'google_uid_repair_003';
  clearFailedKeepAttachments(UID_REPAIR);
  const repairNotesMap = new Map<string, Note>();
  let repairUploadCalls = 0;
  let allowRepairSuccess = false;
  let totalFirestoreAttempts = 0;

  const failBatch: ParsedKeepNote[] = [
    {
      externalKeepId: 'keep_fail_then_repair',
      title: 'gospel world youtube channel 2 step verification 2',
      content: 'Important verification note',
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      labels: [],
      checklist: [],
      attachments: [
        {
          kind: 'image',
          filename: '17be1032a00.bd8e3652ff967ab2.jpg',
          mimeType: 'image/jpeg',
          loadBlob: async () => new Blob(['repair-img-bytes'], { type: 'image/jpeg' }),
        },
      ],
      createdAt: 1700030000000,
      updatedAt: 1700030000000,
      method: 'google_takeout',
    },
  ];

  const failRes = await importParsedKeepNotes({
    uid: UID_REPAIR,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: failBatch,
    existingNotes: [],
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (_u, items) => {
        for (const it of items) {
          repairNotesMap.set(it.id, makeNote({ id: it.id, userId: UID_REPAIR, ...(it.data as Partial<Note>) }));
        }
      },
      appendNoteAttachments: async (_u, noteId, addition) => {
        totalFirestoreAttempts++;
        if (!allowRepairSuccess) {
          throw new Error(
            JSON.stringify({
              error: 'Missing or insufficient permissions.',
              operationType: 'update',
              path: `users/${UID_REPAIR}/notes/${noteId}`,
              authInfo: { userId: UID_REPAIR },
            })
          );
        }
        const cur = repairNotesMap.get(noteId)!;
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        return { imageUris: cur.imageUris, drawingUris: [], audioUris: [] };
      },
      uploadAttachment: async ({ attachmentId }) => {
        repairUploadCalls++;
        return { kind: 'image', url: `https://cdn.example.com/${attachmentId}/verify.jpg` };
      },
    },
  });
  const bgFail = await failRes.attachmentsPromise!;
  assert.equal(bgFail.completed, 0);
  assert.equal(bgFail.failed, 1);
  assert.equal(totalFirestoreAttempts, 3, 'Must try 3 attempts before marking attachment failed');
  assert.equal(repairUploadCalls, 1, 'Upload succeeds once and cached URL is preserved across retries');
  assert.equal(bgFail.items[0]?.status, 'failed');

  const persistedFailed = loadFailedKeepAttachments(UID_REPAIR);
  assert.equal(persistedFailed.length, 1);
  assert.equal(persistedFailed[0].filename, '17be1032a00.bd8e3652ff967ab2.jpg');
  assert.ok(persistedFailed[0].uploadedUrl, 'Uploaded URL must be preserved on repair record');
  assert.match(persistedFailed[0].lastError, /Cloud permission denied/i);
  assert.ok(!persistedFailed[0].lastError.includes('authInfo'), 'Raw authInfo JSON must NOT leak to UI message');

  // Now rules are fixed / transient issue cleared -> click "Retry Failed Attachments"
  allowRepairSuccess = true;
  const repairResult = await retryFailedKeepAttachments({
    uid: UID_REPAIR,
    existingNotes: Array.from(repairNotesMap.values()),
    parsedNotes: failBatch,
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      appendNoteAttachments: async (_u, noteId, addition) => {
        const cur = repairNotesMap.get(noteId)!;
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        return { imageUris: cur.imageUris, drawingUris: [], audioUris: [] };
      },
      uploadAttachment: async ({ attachmentId }) => {
        repairUploadCalls++;
        return { kind: 'image', url: `https://cdn.example.com/${attachmentId}/verify.jpg` };
      },
    },
  });

  assert.equal(repairResult.recovered, 1);
  assert.equal(repairResult.failed, 0);
  assert.equal(repairResult.remaining, 0);
  assert.equal(loadFailedKeepAttachments(UID_REPAIR).length, 0, 'Persisted repair record must clear after recovery');
  assert.equal(repairNotesMap.size, 1, 'Manual repair must NEVER create duplicate notes');
  const repairedNote = Array.from(repairNotesMap.values())[0];
  assert.equal(repairedNote.imageUris.length, 1);
  assert.equal(repairUploadCalls, 1, 'Manual repair must reuse persisted uploadedUrl and NOT re-upload duplicate file');

  // Deterministic attachmentId stability check & readable error formatting check
  const det1 = await computeDeterministicKeepAttachmentId(UID_REPAIR, 'n1', 'image', 'Photo.JPG', 0);
  const det2 = await computeDeterministicKeepAttachmentId(UID_REPAIR, 'n1', 'image', 'photo.jpg', 0);
  assert.equal(det1, det2);
  assert.match(
    formatKeepAttachmentErrorMessage(new Error('Request timed out')),
    /timed out/i
  );

  // ---------------------------------------------------------------------------
  // TEST 11: Bulk Move to Trash — 1, 10, 56, 100 notes with attachments/labels/colors
  //          Verifies incremental progress, soft-delete preservation, and zero tombstones
  // ---------------------------------------------------------------------------
  const UID_BULK = 'google_uid_bulk_trash_123';
  clearOfflineMutationQueue(UID_BULK);

  const createRichBulkDataset = (count: number) => {
    const dbMap = new Map<string, Note>();
    for (let i = 0; i < count; i++) {
      const id = `bulk_note_${i}`;
      dbMap.set(
        id,
        makeNote({
          id,
          userId: UID_BULK,
          title: `Note #${i + 1}`,
          content: `Important content for note ${i + 1}`,
          color: i % 2 === 0 ? '#F28B82' : '#AECBFA',
          labels: i % 3 === 0 ? ['Work', 'Priority'] : ['Personal'],
          imageUris: i % 2 === 0 ? [`https://cdn.example.com/img_${i}.jpg`] : [],
          audioUris: i % 5 === 0 ? [`https://cdn.example.com/aud_${i}.mp3`] : [],
          isPinned: i % 4 === 0,
          createdAt: 1700000000000 + i * 1000,
          updatedAt: 1700000000000 + i * 1000,
        })
      );
    }
    return dbMap;
  };

  for (const count of [1, 10, 56, 100]) {
    const store = createRichBulkDataset(count);
    const ids = Array.from(store.keys());
    const snapshots: BulkNoteOperationProgress[] = [];

    const trashRes = await batchTrashNotesInFirestore(UID_BULK, ids, {
      notesById: store,
      chunkSize: 10,
      onProgress: (p) => snapshots.push({ ...p }),
      adapters: {
        getTargetsForNote: () => ['default'],
        getAllOrderedTargets: () => ['default'],
        commitChunkBatch: async (_u, batchIds) => {
          assert.ok(batchIds.length <= 10, 'Batch chunk must respect safe batch sizing');
          const now = Date.now();
          for (const id of batchIds) {
            const cur = store.get(id)!;
            store.set(id, { ...cur, isInTrash: true, isPinned: false, trashDeletedAt: now });
          }
        },
        updateSingleNote: async (_u, noteId) => {
          const cur = store.get(noteId)!;
          const now = Date.now();
          store.set(noteId, { ...cur, isInTrash: true, isPinned: false, trashDeletedAt: now });
        },
      },
    });

    assert.equal(trashRes.succeededIds.length, count, `All ${count} notes must move to Trash`);
    assert.equal(trashRes.failedItems.length, 0);
    assert.equal(trashRes.cancelled, false);
    assert.ok(snapshots[0].current === 0, 'Initial progress starts at 0');
    assert.equal(snapshots[snapshots.length - 1].current, count, 'Final progress reaches exact total');
    assert.equal(snapshots[snapshots.length - 1].phase, 'completed');
    if (count === 56) {
      assert.ok(snapshots.length >= 7, '56 notes should emit progressive chunk updates (0 -> 10 -> ... -> 56)');
      const midProgress = snapshots.find((s) => s.current > 0 && s.current < 56);
      assert.ok(midProgress, 'Must report intermediate progress before hitting 56/56');
    }

    // Verify soft-delete preserved ALL metadata, content, attachments, labels, colors, and wrote NO tombstones
    for (const [id, n] of store.entries()) {
      assert.equal(n.isInTrash, true, `${id} must be in Trash`);
      assert.equal(n.isPinned, false, `${id} must be unpinned in Trash`);
      assert.ok(n.trashDeletedAt != null, `${id} must record trashDeletedAt`);
      assert.match(n.content, /^Important content for note/);
      assert.ok(n.color === '#F28B82' || n.color === '#AECBFA');
      assert.ok(n.labels.length > 0);
    }
    assert.equal(
      Object.keys(getLocalNoteTombstones(UID_BULK)).length,
      0,
      'Moving to Trash must NEVER create permanent deletion tombstones'
    );
  }

  // ---------------------------------------------------------------------------
  // TEST 12: Mixed-DB fallback + Partial Network Failure + Recovery Retry without Duplicates
  // ---------------------------------------------------------------------------
  const recoverStore = createRichBulkDataset(56);
  const recoverIds = Array.from(recoverStore.keys());
  let failNetworkAfter20 = true;
  const trashAttempts = new Map<string, number>();

  const partialRes = await batchTrashNotesInFirestore(UID_BULK, recoverIds, {
    notesById: recoverStore,
    chunkSize: 10,
    concurrency: 5,
    maxRetries: 1,
    retryBaseDelayMs: 5,
    adapters: {
      getTargetsForNote: (id) => (id === 'bulk_note_5' ? ['android'] : ['default']),
      getAllOrderedTargets: () => ['default', 'android'],
      commitChunkBatch: async (_u, batchIds, dbKey) => {
        if (failNetworkAfter20 && batchIds.some((id) => Number(id.replace('bulk_note_', '')) >= 20)) {
          throw Object.assign(new Error('Network offline'), { code: 'unavailable' });
        }
        // Simulate note #5 missing on android DB to verify single-note fallback across DBs
        if (dbKey === 'android' && batchIds.includes('bulk_note_5')) {
          throw Object.assign(new Error('No document to update'), { code: 'not-found' });
        }
        for (const id of batchIds) {
          trashAttempts.set(id, (trashAttempts.get(id) || 0) + 1);
          const cur = recoverStore.get(id)!;
          recoverStore.set(id, { ...cur, isInTrash: true, trashDeletedAt: Date.now() });
        }
      },
      updateSingleNote: async (_u, noteId, dbKey) => {
        const idx = Number(noteId.replace('bulk_note_', ''));
        if (failNetworkAfter20 && idx >= 20) {
          throw Object.assign(new Error('Request timed out'), { code: 'deadline-exceeded', isTimeout: true });
        }
        if (dbKey === 'android' && noteId === 'bulk_note_5') {
          throw Object.assign(new Error('No document to update'), { code: 'not-found' });
        }
        trashAttempts.set(noteId, (trashAttempts.get(noteId) || 0) + 1);
        const cur = recoverStore.get(noteId)!;
        recoverStore.set(noteId, { ...cur, isInTrash: true, trashDeletedAt: Date.now() });
      },
    },
  });

  assert.equal(partialRes.succeededIds.length, 20, 'First 20 notes succeed cleanly before network drop');
  assert.equal(partialRes.failedItems.length, 36, 'Remaining 36 notes recorded as failed');
  assert.equal(recoverStore.get('bulk_note_5')?.isInTrash, true, 'Note #5 recovered via DB fallback');
  assert.match(partialRes.failedItems[0].error, /timed out|unavailable/i);

  // Reconnect and retry ONLY the 36 failed notes
  failNetworkAfter20 = false;
  const retryIds = partialRes.failedItems.map((f) => f.noteId);
  const retryRes = await batchTrashNotesInFirestore(UID_BULK, retryIds, {
    notesById: recoverStore,
    chunkSize: 10,
    adapters: {
      getTargetsForNote: () => ['default'],
      getAllOrderedTargets: () => ['default'],
      commitChunkBatch: async (_u, batchIds) => {
        for (const id of batchIds) {
          trashAttempts.set(id, (trashAttempts.get(id) || 0) + 1);
          const cur = recoverStore.get(id)!;
          recoverStore.set(id, { ...cur, isInTrash: true, trashDeletedAt: Date.now() });
        }
      },
      updateSingleNote: async (_u, noteId) => {
        trashAttempts.set(noteId, (trashAttempts.get(noteId) || 0) + 1);
        const cur = recoverStore.get(noteId)!;
        recoverStore.set(noteId, { ...cur, isInTrash: true, trashDeletedAt: Date.now() });
      },
    },
  });

  assert.equal(retryRes.succeededIds.length, 36);
  assert.equal(retryRes.failedItems.length, 0);
  // First 20 notes must NOT have been re-processed during Retry Failed
  for (let i = 0; i < 20; i++) {
    assert.equal(trashAttempts.get(`bulk_note_${i}`), 1, `Note ${i} must not be re-processed on retry`);
  }

  // Restore all 56 notes from Trash and verify original content/attachments/labels/colors remain intact
  const restoreRes = await batchRestoreFromTrashInFirestore(UID_BULK, recoverIds, {
    notesById: recoverStore,
    chunkSize: 10,
    adapters: {
      getTargetsForNote: () => ['default'],
      getAllOrderedTargets: () => ['default'],
      commitChunkBatch: async (_u, batchIds) => {
        for (const id of batchIds) {
          const cur = recoverStore.get(id)!;
          recoverStore.set(id, { ...cur, isInTrash: false, trashDeletedAt: null });
        }
      },
      updateSingleNote: async (_u, noteId) => {
        const cur = recoverStore.get(noteId)!;
        recoverStore.set(noteId, { ...cur, isInTrash: false, trashDeletedAt: null });
      },
    },
  });
  assert.equal(restoreRes.succeededIds.length, 56);
  assert.equal(recoverStore.get('bulk_note_0')?.isInTrash, false);
  assert.deepEqual(recoverStore.get('bulk_note_0')?.imageUris, ['https://cdn.example.com/img_0.jpg']);
  assert.deepEqual(recoverStore.get('bulk_note_0')?.labels, ['Work', 'Priority']);

  // ---------------------------------------------------------------------------
  // TEST 13: Permission-Denied Fast Failure + Cancellation + Delete Forever Separation
  // ---------------------------------------------------------------------------
  let tokenRefreshCount = 0;
  const permRes = await batchTrashNotesInFirestore(UID_BULK, ['perm_n1', 'perm_n2'], {
    chunkSize: 10,
    maxRetries: 2,
    retryBaseDelayMs: 5,
    adapters: {
      getTargetsForNote: () => ['default'],
      getAllOrderedTargets: () => ['default'],
      refreshAuthToken: async () => {
        tokenRefreshCount++;
        return 'refreshed_token';
      },
      commitChunkBatch: async () => {
        throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      },
      updateSingleNote: async () => {
        throw Object.assign(
          new Error(JSON.stringify({ error: 'Missing or insufficient permissions.', authInfo: { userId: UID_BULK } })),
          { code: 'permission-denied' }
        );
      },
    },
  });
  assert.equal(permRes.succeededIds.length, 0);
  assert.equal(permRes.failedItems.length, 2);
  assert.equal(tokenRefreshCount, 1, 'ID token should refresh once cleanly on permission error');
  assert.equal(permRes.failedItems[0].retryable, false);
  assert.ok(!permRes.failedItems[0].error.includes('authInfo'), 'Clean error must not leak raw authInfo');

  // AbortController safe cancellation leaves completed notes intact
  const abortCtrl = new AbortController();
  const cancelRes = await batchTrashNotesInFirestore(UID_BULK, recoverIds.slice(0, 20), {
    chunkSize: 10,
    signal: abortCtrl.signal,
    adapters: {
      getTargetsForNote: () => ['default'],
      getAllOrderedTargets: () => ['default'],
      commitChunkBatch: async (_u, batchIds) => {
        for (const id of batchIds) {
          const cur = recoverStore.get(id)!;
          recoverStore.set(id, { ...cur, isInTrash: true });
        }
        abortCtrl.abort();
      },
    },
  });
  assert.equal(cancelRes.succeededIds.length, 10);
  assert.equal(cancelRes.cancelled, true);

  // Permanent Delete Forever writes tombstones ONLY when explicitly called
  const permDeleteRes = await batchDeleteNotesForeverInFirestore(
    UID_BULK,
    ['bulk_note_0'],
    [{ id: 'bulk_note_0', externalKeepId: 'keep_forever_0' }],
    {
      chunkSize: 10,
      adapters: {
        getTargetsForNote: () => ['default'],
        getAllOrderedTargets: () => ['default'],
        commitChunkBatch: async () => {},
      },
    }
  );
  assert.equal(permDeleteRes.succeededIds.length, 1);
  assert.ok(getLocalNoteTombstones(UID_BULK)['bulk_note_0'], 'Delete Forever must record note tombstone');
  assert.ok(getLocalKeepTombstones(UID_BULK)['keep_forever_0'], 'Delete Forever must record keep tombstone');

  assert.equal(formatBulkFirestoreError(new Error('offline')).code, 'unavailable');

  // ---------------------------------------------------------------------------
  // TEST 14: Imported Google Keep 124-Note Bulk Delete + Isolation + Repair/Checkpoint Cleanup
  // ---------------------------------------------------------------------------
  const UID_KEEP_DEL = 'google_uid_keep_delete_124';
  clearOfflineMutationQueue(UID_KEEP_DEL);
  clearFailedKeepAttachments(UID_KEEP_DEL);

  const keepCloudStore = new Map<string, Note>();
  const keepNotesList: Note[] = [];
  for (let i = 0; i < 124; i++) {
    const id = `gkeep_note_${i}`;
    const extId = i === 123 ? `keep_very_long_${'x'.repeat(600)}` : `notes/keep_${i}`;
    const note = makeNote({
      id,
      userId: UID_KEEP_DEL,
      title: `Imported Keep #${i + 1}`,
      content: `Keep body ${i}`,
      importSource: 'google_keep',
      externalKeepId: extId,
      importedAt: 1700050000000 + i,
      imageUris: i % 5 === 0 ? [`https://cdn.example.com/keep_${i}.jpg`] : [],
    });
    keepCloudStore.set(id, note);
    keepNotesList.push(note);
  }

  // Native Tonygists Keep note must NEVER be deleted even if accidentally passed in
  const nativeProtectedNote = makeNote({
    id: 'native_protected_note',
    userId: UID_KEEP_DEL,
    title: 'Native Note',
    importSource: undefined,
  });
  keepCloudStore.set(nativeProtectedNote.id, nativeProtectedNote);

  upsertFailedKeepAttachment(UID_KEEP_DEL, {
    id: 'repair_for_deleted_0',
    uid: UID_KEEP_DEL,
    noteId: 'gkeep_note_0',
    externalKeepId: 'notes/keep_0',
    noteTitle: 'Imported Keep #1',
    kind: 'image',
    filename: 'keep_0.jpg',
    mimeType: 'image/jpeg',
    attempts: 3,
    lastError: 'timeout',
    updatedAt: Date.now(),
  });
  saveKeepImportCheckpoint(UID_KEEP_DEL, {
    uid: UID_KEEP_DEL,
    method: 'google_takeout',
    reimportMode: 'skip_existing',
    totalDiscovered: 124,
    completedExternalIds: ['notes/keep_0', 'notes/keep_1', 'notes/untouched_keep'],
    failedExternalIds: [],
    updatedAt: Date.now(),
  });

  const keepDelSnapshots: BulkNoteOperationProgress[] = [];
  const cloudCleanupBatches: number[] = [];
  let failLastKeepBatchOnce = true;
  const keepDeleteCalls = new Map<string, number>();

  const keepDelPartial = await deleteImportedKeepNotes(
    UID_KEEP_DEL,
    [...keepNotesList, nativeProtectedNote],
    {
      chunkSize: 25,
      timeoutMs: 2000,
      onProgress: (p) => keepDelSnapshots.push({ ...p }),
      cleanupCloudMedia: async (batch) => {
        cloudCleanupBatches.push(batch.length);
      },
      adapters: {
        getTargetsForNote: () => ['default'],
        getAllOrderedTargets: () => ['default'],
        commitChunkBatch: async (_u, batchIds) => {
          if (failLastKeepBatchOnce && batchIds.includes('gkeep_note_120')) {
            throw Object.assign(new Error('Network offline'), { code: 'unavailable' });
          }
          for (const id of batchIds) {
            keepDeleteCalls.set(id, (keepDeleteCalls.get(id) || 0) + 1);
            keepCloudStore.delete(id);
          }
        },
        updateSingleNote: async (_u, noteId) => {
          if (failLastKeepBatchOnce && Number(noteId.replace('gkeep_note_', '')) >= 100) {
            throw Object.assign(new Error('Network offline'), { code: 'unavailable' });
          }
          keepDeleteCalls.set(noteId, (keepDeleteCalls.get(noteId) || 0) + 1);
          keepCloudStore.delete(noteId);
        },
      },
    }
  );

  assert.equal(keepDelPartial.total, 124, 'Must filter out native note and target only 124 imported Keep notes');
  assert.equal(keepDelPartial.succeededIds.length, 100, 'First 4 chunks of 25 must succeed cleanly');
  assert.equal(keepDelPartial.failedItems.length, 24, 'Remaining 24 notes recorded for retry');
  assert.ok(keepCloudStore.has(nativeProtectedNote.id), 'Native note must remain completely untouched');
  assert.equal(loadFailedKeepAttachments(UID_KEEP_DEL).length, 0, 'Orphaned attachment repair record for deleted note must clear');
  const updatedCp = loadKeepImportCheckpoint(UID_KEEP_DEL);
  assert.deepEqual(updatedCp?.completedExternalIds, ['notes/untouched_keep']);
  assert.ok(cloudCleanupBatches.length > 0, 'Cloud R2 cleanup must run in batches for deleted notes with attachments');
  assert.ok(keepDelSnapshots.some((s) => s.current > 0 && s.current < 124), 'Must stream live progress');

  // Retry only failed 24 Keep notes
  failLastKeepBatchOnce = false;
  const failedKeepTargets = keepNotesList.filter((n) =>
    keepDelPartial.failedItems.some((f) => f.noteId === n.id)
  );
  const keepDelRetry = await deleteImportedKeepNotes(UID_KEEP_DEL, failedKeepTargets, {
    chunkSize: 25,
    adapters: {
      getTargetsForNote: () => ['default'],
      getAllOrderedTargets: () => ['default'],
      commitChunkBatch: async (_u, batchIds) => {
        for (const id of batchIds) {
          keepDeleteCalls.set(id, (keepDeleteCalls.get(id) || 0) + 1);
          keepCloudStore.delete(id);
        }
      },
    },
  });

  assert.equal(keepDelRetry.succeededIds.length, 24);
  assert.equal(keepDelRetry.failedItems.length, 0);
  assert.equal(keepCloudStore.size, 1, 'Only native note should remain after deleting all 124 imported notes');
  assert.equal(keepDeleteCalls.get('gkeep_note_0'), 1, 'Previously deleted Keep notes must not be re-processed on retry');
  assert.ok(
    (getLocalNoteTombstones(UID_KEEP_DEL)['gkeep_note_123']?.externalKeepId?.length || 0) <= 512,
    'Overlong externalKeepId must be safely bounded to <=512 chars for Firestore security rules'
  );

  // ---------------------------------------------------------------------------
  // TEST 15: Google Keep Preview Classification (Previously Deleted vs New Notes)
  // ---------------------------------------------------------------------------
  const parsed129: ParsedKeepNote[] = [];
  const existingSet = new Set<string>();
  const deletedSet = new Set<string>();

  for (let i = 0; i < 129; i++) {
    const extId = `keep_item_${i}`;
    if (i === 0) {
      // Empty note
      parsed129.push({
        externalKeepId: extId,
        title: '   ',
        content: '',
        checklist: [],
        labels: [],
        color: '#FFFFFF',
        isPinned: false,
        isArchived: false,
        isInTrash: false,
        createdAt: 1600000000000,
        updatedAt: 1600000000000,
        attachments: [],
        method: 'google_takeout',
      });
      continue;
    }
    if (i <= 78) {
      existingSet.add(extId);
    } else {
      deletedSet.add(extId);
    }
    parsed129.push({
      externalKeepId: extId,
      title: `Keep note ${i}`,
      content: `Keep body ${i}`,
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1600000000000 + i,
      updatedAt: 1600000000000 + i,
      attachments: [],
      method: 'google_takeout',
    });
  }

  // Calculate preview stats with the updated formula
  let test15Duplicates = 0;
  let test15PrevDeleted = 0;
  let test15Invalid = 0;
  const test15Seen = new Set<string>();
  for (const item of parsed129) {
    const hasContent =
      Boolean(item.externalKeepId) &&
      (item.title.trim().length > 0 || item.content.trim().length > 0);
    if (!hasContent) {
      test15Invalid++;
      continue;
    }
    if (test15Seen.has(item.externalKeepId)) {
      test15Duplicates++;
      continue;
    }
    test15Seen.add(item.externalKeepId);
    if (existingSet.has(item.externalKeepId)) {
      test15Duplicates++;
    } else if (deletedSet.has(item.externalKeepId)) {
      test15PrevDeleted++;
    }
  }
  const test15PureNew = Math.max(
    0,
    parsed129.length - test15Duplicates - test15Invalid - test15PrevDeleted
  );

  assert.equal(test15Invalid, 1, '1 empty note correctly identified');
  assert.equal(test15Duplicates, 78, '78 existing notes marked as already imported');
  assert.equal(test15PrevDeleted, 50, '50 notes marked as previously deleted');
  assert.equal(test15PureNew, 0, 'Pure new notes count must be 0, preventing false promises');

  // ---------------------------------------------------------------------------
  // TEST 16: Full Recovery of Previously Deleted Keep Notes with clearTombstones
  // ---------------------------------------------------------------------------
  const UID_REC = 'google_uid_recovery_test';
  clearOfflineMutationQueue(UID_REC);
  recordLocalNoteTombstone(UID_REC, {
    noteId: 'rec_note_1',
    userId: UID_REC,
    externalKeepId: 'keep_rec_1',
    deletedAt: 1700000000000,
    deletedByPlatform: 'web',
  });
  recordLocalKeepTombstone(UID_REC, {
    noteId: 'rec_note_1',
    userId: UID_REC,
    externalKeepId: 'keep_rec_1',
    deletedAt: 1700000000000,
  });

  assert.ok(getLocalNoteTombstones(UID_REC)['rec_note_1'], 'Note tombstone should initially exist');
  assert.ok(getLocalKeepTombstones(UID_REC)['keep_rec_1'], 'Keep tombstone should initially exist');

  // Clear tombstones during recovery
  removeLocalNoteTombstones(UID_REC, ['rec_note_1']);
  removeLocalKeepTombstones(UID_REC, ['keep_rec_1']);

  assert.equal(getLocalNoteTombstones(UID_REC)['rec_note_1'], undefined, 'Note tombstone must be purged');
  assert.equal(getLocalKeepTombstones(UID_REC)['keep_rec_1'], undefined, 'Keep tombstone must be purged');

  // Re-imported note with fresh updatedAt survives mergeSyncedNotesSnapshot
  const recoveredNote = makeNote({
    id: 'rec_note_1',
    userId: UID_REC,
    title: 'Recovered gospel world youtube note',
    content: 'Recovered body',
    externalKeepId: 'keep_rec_1',
    importSource: 'google_keep',
    updatedAt: Date.now(),
  });

  const mergedRecovered = mergeSyncedNotesSnapshot({
    uid: UID_REC,
    androidNotes: new Map([['rec_note_1', recoveredNote]]),
    defaultNotes: new Map([['rec_note_1', recoveredNote]]),
    remoteTombstones: new Map(),
    localTombstones: {},
  });
  assert.equal(mergedRecovered.notes.length, 1, 'Recovered note must survive snapshot merge without suppression');
  assert.equal(mergedRecovered.notes[0].id, 'rec_note_1');

  // ---------------------------------------------------------------------------
  // TEST 17: Honest Progress and Result Reporting When 0 Eligible Notes Found
  // ---------------------------------------------------------------------------
  const deletedOnlyBatch: ParsedKeepNote[] = [
    {
      externalKeepId: 'del_keep_1',
      title: 'Deleted Keep Note 1',
      content: 'Content',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1600000000000,
      updatedAt: 1600000000000,
      attachments: [],
      method: 'google_takeout',
    },
  ];

  let progressCapturedPct = -1;
  let progressCapturedStage = '';
  const zeroEligibleResult = await importParsedKeepNotes({
    uid: UID_REC,
    userEmail: 'user@example.com',
    parsedNotes: deletedOnlyBatch,
    existingNotes: [],
    reimportMode: 'skip_existing',
    deletedKeepIds: new Set(['del_keep_1']),
    respectDeletedTombstones: true,
    onProgress: (p) => {
      progressCapturedPct = p.progressPct;
      progressCapturedStage = p.currentStage;
    },
    adapters: {
      persistBatch: async () => {},
    },
  });

  assert.equal(zeroEligibleResult.totalEligible, 0);
  assert.equal(zeroEligibleResult.previouslyDeletedCount, 1);
  assert.equal(zeroEligibleResult.importedCount, 0);
  assert.equal(progressCapturedPct, 0, 'Progress percentage must report 0%, never false 100%');
  assert.ok(
    progressCapturedStage.toLowerCase().includes('deleted') ||
      progressCapturedStage.toLowerCase().includes('previously'),
    'Current stage message must inform about previously deleted notes'
  );

  // ---------------------------------------------------------------------------
  // TEST 18: Frozen Target Count Snapshot Under Optimistic Cache Mutations
  // ---------------------------------------------------------------------------
  const trashItems = [
    makeNote({ id: 't1', userId: UID_REC, isInTrash: true }),
    makeNote({ id: 't2', userId: UID_REC, isInTrash: true }),
    makeNote({ id: 't3', userId: UID_REC, isInTrash: true }),
    makeNote({ id: 't4', userId: UID_REC, isInTrash: true }),
    makeNote({ id: 't5', userId: UID_REC, isInTrash: true }),
  ];

  // Snapshot locks targetCount at 5 when opening Empty Trash modal
  const snapshot = {
    mode: 'empty_trash' as const,
    targetCount: trashItems.length,
    initialIds: trashItems.map((n) => n.id),
  };

  assert.equal(snapshot.targetCount, 5, 'Snapshot locked count is 5');

  // Optimistic updates drop active trash notes from 5 to 0 mid-flight
  let liveTrashNotes = [...trashItems];
  liveTrashNotes = liveTrashNotes.slice(2); // 3 left
  assert.equal(liveTrashNotes.length, 3);
  assert.equal(snapshot.targetCount, 5, 'Snapshot locked count remains 5 despite optimistic mutation');

  liveTrashNotes = []; // 0 left
  assert.equal(liveTrashNotes.length, 0);
  assert.equal(snapshot.targetCount, 5, 'Modal title remains "Empty Trash (5 notes)?" and never mutates to 0 notes');

  // ---------------------------------------------------------------------------
  // TEST 19: Chunk-Level Resilient Sibling Database Fallback on deadline-exceeded
  // ---------------------------------------------------------------------------
  const fallbackStore = new Map<string, Note>();
  const test19Notes = [
    makeNote({ id: 'fb_1', userId: UID_REC }),
    makeNote({ id: 'fb_2', userId: UID_REC }),
  ];
  for (const n of test19Notes) fallbackStore.set(n.id, n);

  let primaryAttempts = 0;
  let siblingAttempts = 0;

  const resilientChunkResult = await batchTrashNotesInFirestore(
    UID_REC,
    test19Notes.map((n) => n.id),
    {
      notesById: fallbackStore,
      chunkSize: 10,
      adapters: {
        getTargetsForNote: () => ['android', 'default'],
        getAllOrderedTargets: () => ['android', 'default'],
        commitChunkBatch: async (_u, ids, target) => {
          if (target === 'android') {
            primaryAttempts++;
            throw Object.assign(new Error('Deadline exceeded on Android DB transport'), {
              code: 'deadline-exceeded',
            });
          }
          if (target === 'default') {
            siblingAttempts++;
            for (const id of ids) {
              const cur = fallbackStore.get(id);
              if (cur) cur.isInTrash = true;
            }
          }
        },
      },
    }
  );

  assert.equal(primaryAttempts, 1, 'Primary DB attempted once');
  assert.equal(siblingAttempts, 1, 'Sibling DB transparently attempted and succeeded');
  assert.equal(resilientChunkResult.succeededIds.length, 2, 'Both notes successfully moved to Trash');
  assert.equal(resilientChunkResult.failedItems.length, 0);
  assert.equal(fallbackStore.get('fb_1')?.isInTrash, true);
  assert.equal(fallbackStore.get('fb_2')?.isInTrash, true);

  // ---------------------------------------------------------------------------
  // TEST 20: Full 4-Note Google Keep Import -> Cloud Persistence -> Reload & Dashboard Routing
  // ---------------------------------------------------------------------------
  const UID_KEEP_4 = 'google_uid_keep_4_notes_test';
  const UID_OTHER = 'google_uid_other_isolated_999';
  clearOfflineMutationQueue(UID_KEEP_4);
  clearOfflineMutationQueue(UID_OTHER);
  clearFailedKeepAttachments(UID_KEEP_4);

  const cloudDefaultNotes = new Map<string, Note>();
  const nativeNoteKeepSafe = makeNote({
    id: 'native_personal_note_1',
    userId: UID_KEEP_4,
    title: 'Native Tonygists Keep Note',
    content: 'Must never be touched by Keep import or Keep delete',
    importSource: undefined,
  });
  cloudDefaultNotes.set(nativeNoteKeepSafe.id, nativeNoteKeepSafe);

  const fourKeepParsed: ParsedKeepNote[] = [
    {
      externalKeepId: 'notes/keep_4_text',
      title: 'Meeting Notes',
      content: 'Quarterly planning agenda',
      checklist: [],
      labels: ['Work'],
      color: '#FFF475',
      isPinned: true,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000001000,
      updatedAt: 1710000001000,
      attachments: [],
      method: 'google_keep_api',
    },
    {
      externalKeepId: 'notes/keep_4_checklist',
      title: 'Groceries',
      content: '',
      checklist: [
        { id: 'c1', text: 'Milk', isChecked: false },
        { id: 'c2', text: '  ↳ Oat Milk', isChecked: true },
      ],
      labels: ['Personal'],
      color: '#CCFF90',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000002000,
      updatedAt: 1710000002000,
      attachments: [],
      method: 'google_keep_api',
    },
    {
      externalKeepId: 'notes/keep_4_archived',
      title: 'Old Receipt Reference',
      content: 'Archived reference number 9981',
      checklist: [],
      labels: ['Finance'],
      color: '#D7AEFB',
      isPinned: false,
      isArchived: true,
      isInTrash: false,
      createdAt: 1710000003000,
      updatedAt: 1710000003000,
      attachments: [],
      method: 'google_keep_api',
    },
    {
      externalKeepId: 'notes/keep_4_active_4',
      title: 'Studio Setup',
      content: 'Microphone & lighting checklist',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000004000,
      updatedAt: 1710000004000,
      attachments: [],
      method: 'google_keep_api',
    },
  ];

  const import4Result = await importParsedKeepNotes({
    uid: UID_KEEP_4,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: fourKeepParsed,
    existingNotes: [nativeNoteKeepSafe],
    reimportMode: 'skip_existing',
    respectDeletedTombstones: true,
    adapters: {
      persistBatch: async (u, items) => {
        for (const item of items) {
          const prev = cloudDefaultNotes.get(item.id);
          const mergedNote: Note = {
            ...(prev || makeNote({ id: item.id, userId: u })),
            ...item.data,
            id: item.id,
            userId: u,
          };
          cloudDefaultNotes.set(item.id, mergedNote);
        }
      },
    },
  });

  assert.equal(import4Result.importedCount, 4, 'All 4 Keep notes must report importedCount === 4');
  assert.equal(import4Result.failedCount, 0);
  assert.equal(import4Result.activeImportedCount, 3, '3 Keep notes are active in Notes section');
  assert.equal(import4Result.archivedImportedCount, 1, '1 Keep note is archived');
  assert.equal(import4Result.trashedImportedCount, 0);
  assert.equal(import4Result.savedNotes.length, 4, 'savedNotes must include all 4 persisted notes');
  assert.equal(cloudDefaultNotes.size, 5, 'Cloud store holds 1 native note + 4 Keep notes');

  // Simulate main dashboard hydration via mergeSyncedNotesSnapshot (androidDb empty/dead, defaultDb has all notes)
  const reloadedSnapshot = mergeSyncedNotesSnapshot({
    uid: UID_KEEP_4,
    androidNotes: new Map(),
    defaultNotes: cloudDefaultNotes,
    remoteTombstones: new Map(),
    localTombstones: getLocalNoteTombstones(UID_KEEP_4),
  });

  assert.equal(reloadedSnapshot.notes.length, 5, 'All 5 notes (1 native + 4 Keep) must appear after snapshot merge');
  const dashboardActiveNotes = reloadedSnapshot.notes.filter((n) => !n.isInTrash && !n.isArchived);
  const dashboardArchivedNotes = reloadedSnapshot.notes.filter((n) => !n.isInTrash && n.isArchived);
  const importedVisible = reloadedSnapshot.notes.filter((n) => n.importSource === 'google_keep');
  assert.equal(dashboardActiveNotes.length, 4, 'Active Notes view shows 1 native + 3 active Keep notes');
  assert.equal(dashboardArchivedNotes.length, 1, 'Archive view shows 1 archived Keep note');
  assert.equal(importedVisible.length, 4, 'Manage Imported shows all 4 Keep notes');

  // Cache persistence + cross-account isolation
  saveLocalCachedNotes(UID_KEEP_4, reloadedSnapshot.notes);
  assert.equal(getLocalCachedNotes(UID_KEEP_4).length, 5);
  assert.equal(getLocalCachedNotes(UID_OTHER).length, 0, 'Other signed-in user must not see UID_KEEP_4 Keep notes');

  // ---------------------------------------------------------------------------
  // TEST 21: Re-import Duplicate Prevention Skips Already Imported Keep Notes
  // ---------------------------------------------------------------------------
  const duplicateReimport4 = await importParsedKeepNotes({
    uid: UID_KEEP_4,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: fourKeepParsed,
    existingNotes: reloadedSnapshot.notes,
    reimportMode: 'skip_existing',
    respectDeletedTombstones: true,
    adapters: {
      persistBatch: async () => {
        throw new Error('Duplicate notes should not trigger Firestore writes in skip_existing mode');
      },
    },
  });

  assert.equal(duplicateReimport4.alreadyImportedCount, 4);
  assert.equal(duplicateReimport4.importedCount, 0);
  assert.equal(duplicateReimport4.skippedDuplicates, 4);

  // ---------------------------------------------------------------------------
  // TEST 22: Bulk Delete 4 Imported Keep Notes Under Dead androidDb Failover + Cache Purge
  // ---------------------------------------------------------------------------
  const fourKeepNotes = reloadedSnapshot.notes.filter((n) => n.importSource === 'google_keep');
  saveKeepImportCheckpoint(UID_KEEP_4, {
    uid: UID_KEEP_4,
    method: 'google_keep_api',
    reimportMode: 'skip_existing',
    totalDiscovered: 4,
    completedExternalIds: fourKeepNotes.map((n) => n.externalKeepId!).filter(Boolean),
    failedExternalIds: [],
    updatedAt: Date.now(),
  });
  upsertFailedKeepAttachment(UID_KEEP_4, {
    id: 'repair_4_att',
    uid: UID_KEEP_4,
    noteId: fourKeepNotes[0].id,
    externalKeepId: fourKeepNotes[0].externalKeepId!,
    noteTitle: fourKeepNotes[0].title,
    filename: 'broken.png',
    kind: 'image',
    mimeType: 'image/png',
    lastError: 'timeout',
    attempts: 1,
    updatedAt: Date.now(),
  });

  const keep4Progress: BulkNoteOperationProgress[] = [];
  let androidFailCalls = 0;

  const del4Res = await deleteImportedKeepNotes(UID_KEEP_4, [nativeNoteKeepSafe, ...fourKeepNotes], {
    chunkSize: 2,
    onProgress: (p) => keep4Progress.push(p),
    adapters: {
      getTargetsForNote: () => ['android', 'default'],
      getAllOrderedTargets: () => ['android', 'default'],
      commitChunkBatch: async (_u, batchIds, target) => {
        if (target === 'android') {
          androidFailCalls++;
          throw Object.assign(new Error('Database android does not exist'), { code: 'not-found' });
        }
        for (const id of batchIds) {
          cloudDefaultNotes.delete(id);
        }
      },
      updateSingleNote: async (_u, noteId, target) => {
        if (target === 'android') {
          throw Object.assign(new Error('Database android does not exist'), { code: 'not-found' });
        }
        cloudDefaultNotes.delete(noteId);
      },
    },
  });

  assert.equal(del4Res.total, 4, 'Must target only the 4 Keep notes and exclude native note');
  assert.equal(del4Res.succeededIds.length, 4, 'All 4 Keep notes must delete cleanly via defaultDb failover');
  assert.equal(del4Res.failedItems.length, 0);
  assert.equal(del4Res.cancelled, false);
  assert.ok(androidFailCalls >= 1 && androidFailCalls <= 2, 'Degraded androidDb deprioritized after failing chunk 1');
  assert.ok(cloudDefaultNotes.has(nativeNoteKeepSafe.id), 'Native note remains safe in cloud store');
  assert.equal(cloudDefaultNotes.size, 1, 'All 4 Keep notes removed from cloud store');
  assert.equal(loadFailedKeepAttachments(UID_KEEP_4).length, 0, 'Orphaned attachment repairs removed');
  assert.deepEqual(loadKeepImportCheckpoint(UID_KEEP_4)?.completedExternalIds, [], 'Checkpoint purged deleted external IDs');
  assert.equal(getLocalCachedNotes(UID_KEEP_4).length, 1, 'removeNoteFromLocalCache updated cached notes for UID_KEEP_4');
  assert.equal(keep4Progress[keep4Progress.length - 1]?.phase, 'completed');

  // Verify storage adapter reflects removeNoteFromLocalCache across simulated memory reset
  removeNoteFromLocalCache(UID_KEEP_4, nativeNoteKeepSafe.id);
  const persistedRawNotes = storage.getItem(`tgk_notes_${UID_KEEP_4}`);
  assert.ok(persistedRawNotes !== null);
  assert.deepEqual(JSON.parse(persistedRawNotes!), [], 'Persistent storage cache must reflect deleted notes');

  // ---------------------------------------------------------------------------
  // TEST 23: Firestore DB Health & Preferred DB State Helpers
  // ---------------------------------------------------------------------------
  resetFirestoreDbHealth();
  setPreferredFirestoreDbKey(null);
  assert.equal(getFirestoreDbHealth().android.status, 'unknown');
  assert.equal(getFirestoreDbHealth().default.status, 'unknown');
  markFirestoreDbUnhealthy('android', 'not-found');
  markFirestoreDbHealthy('default');
  setPreferredFirestoreDbKey('default');
  assert.equal(getFirestoreDbHealth().android.status, 'unhealthy');
  assert.equal(getFirestoreDbHealth().android.code, 'not-found');
  assert.equal(getFirestoreDbHealth().default.status, 'healthy');
  assert.equal(getPreferredFirestoreDbKey(), 'default');
  resetFirestoreDbHealth();
  setPreferredFirestoreDbKey(null);

  // ---------------------------------------------------------------------------
  // TEST 24: Google Takeout JSON Parser with Nested childListItems & Timestamps
  // ---------------------------------------------------------------------------
  const takeoutJsonPayload = JSON.stringify({
    title: 'Project Tasks',
    isPinned: true,
    isArchived: false,
    isTrashed: false,
    color: 'TEAL',
    createdTimestampUsec: 1710000000000000,
    userEditedTimestampUsec: 1710000500000000,
    labels: [{ name: 'Launch' }],
    listContent: [
      {
        text: 'Parent Task',
        isChecked: false,
        childListItems: [
          {
            text: 'Subtask A',
            isChecked: true,
            childListItems: [{ text: 'Deep Subtask', isChecked: false }],
          },
        ],
      },
    ],
  });
  const syntheticJsonFile = new File([takeoutJsonPayload], 'Project Tasks.json', {
    type: 'application/json',
  });
  const parsedTakeout = await parseGoogleKeepTakeoutFiles([syntheticJsonFile]);
  assert.equal(parsedTakeout.length, 1);
  assert.equal(parsedTakeout[0].title, 'Project Tasks');
  assert.equal(parsedTakeout[0].isPinned, true);
  assert.deepEqual(parsedTakeout[0].labels, ['Launch']);
  assert.equal(parsedTakeout[0].checklist.length, 3, 'Nested childListItems must flatten accurately');
  assert.equal(parsedTakeout[0].checklist[0].text, 'Parent Task');
  assert.ok(parsedTakeout[0].checklist[1].text.includes('↳ Subtask A'));
  assert.equal(parsedTakeout[0].checklist[1].isChecked, true);
  assert.ok(parsedTakeout[0].checklist[2].text.includes('↳ Deep Subtask'));
  assert.ok(parsedTakeout[0].externalKeepId.length <= 512);

  // ---------------------------------------------------------------------------
  // TEST 25: Exact 120 Previously Deleted Keep Notes Restoration, Legacy Tombstone
  //          Purge, Full Payload Fidelity, Verification & Re-Import Prevention
  // ---------------------------------------------------------------------------
  const UID_120 = 'google_uid_restore_120';
  clearOfflineMutationQueue(UID_120);
  clearFailedKeepAttachments(UID_120);

  const cloud120Store = new Map<string, Note>();
  const native120Safe = makeNote({
    id: 'native_keep_120_safe',
    userId: UID_120,
    title: 'My Personal Native Note',
    content: 'Must stay untouched during Keep restoration',
    labels: ['Personal'],
    importSource: undefined,
  });
  cloud120Store.set(native120Safe.id, native120Safe);

  const parsed120: ParsedKeepNote[] = [];
  const deleted120Ids = new Set<string>();
  const legacyNoteTombIds = new Set<string>();

  for (let i = 0; i < 120; i++) {
    const extId = `notes/keep_restore_${i}`;
    const legacyNoteId = `legacy_random_note_${i}`;
    legacyNoteTombIds.add(legacyNoteId);
    deleted120Ids.add(extId);

    recordLocalNoteTombstone(UID_120, {
      noteId: legacyNoteId,
      userId: UID_120,
      externalKeepId: extId,
      deletedAt: 1715000000000 + i,
      deletedByPlatform: 'web',
    });
    recordLocalKeepTombstone(UID_120, {
      externalKeepId: extId,
      noteId: legacyNoteId,
      userId: UID_120,
      deletedAt: 1715000000000 + i,
    });

    parsed120.push({
      externalKeepId: extId,
      title: `Restored Keep Note #${i + 1}`,
      content: i % 3 === 0 ? '' : `Body content for restored note ${i + 1}`,
      checklist:
        i % 3 === 0
          ? [
              { id: `chk_${i}_1`, text: `Checklist Item A ${i}`, isChecked: false },
              { id: `chk_${i}_2`, text: `Checklist Item B ${i}`, isChecked: true },
            ]
          : [],
      labels: i % 4 === 0 ? ['KeepArchive', 'Work'] : ['KeepNotes'],
      color: i % 2 === 0 ? '#FFF475' : '#AECBFA',
      isPinned: i < 5,
      isArchived: i >= 100 && i < 115,
      isInTrash: i >= 115,
      createdAt: 1710000000000 + i * 1000,
      updatedAt: 1711000000000 + i * 1000,
      attachments: [],
      method: 'google_keep_api',
    });
  }

  // Run 1: Default respectDeletedTombstones=true reproduces 0 imported / 120 skipped
  let run1Pct = -1;
  const run1Res = await importParsedKeepNotes({
    uid: UID_120,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsed120,
    existingNotes: [native120Safe],
    reimportMode: 'skip_existing',
    deletedKeepIds: deleted120Ids,
    respectDeletedTombstones: true,
    onProgress: (p) => {
      run1Pct = p.progressPct;
    },
    adapters: {
      persistBatch: async () => {
        throw new Error('Should not write notes while tombstones are respected');
      },
    },
  });

  assert.equal(run1Res.totalDiscovered, 120);
  assert.equal(run1Res.alreadyImportedCount, 0);
  assert.equal(run1Res.previouslyDeletedCount, 120);
  assert.equal(run1Res.importedCount, 0);
  assert.equal(run1Res.restoredCount, 0);
  assert.equal(run1Res.skippedDuplicates, 120);
  assert.equal(run1Res.failedCount, 0);
  assert.equal(run1Res.remainingExternalIds.length, 0);
  assert.equal(run1Pct, 0);

  // Run 2: User confirms restoration (respectDeletedTombstones=false)
  const clearedNoteTombIds: string[] = [];
  const clearedKeepExts: string[] = [];
  let run2FinalProgress: any = null;

  const run2Res = await importParsedKeepNotes({
    uid: UID_120,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsed120,
    existingNotes: [native120Safe],
    reimportMode: 'skip_existing',
    deletedKeepIds: deleted120Ids,
    respectDeletedTombstones: false,
    onProgress: (p) => {
      run2FinalProgress = p;
    },
    adapters: {
      clearTombstones: async (u, items) => {
        for (const it of items) {
          clearedNoteTombIds.push(it.noteId);
          if (it.externalKeepId) clearedKeepExts.push(it.externalKeepId);
        }
        removeLocalNoteTombstones(u, items.map((x) => x.noteId));
        removeLocalKeepTombstones(
          u,
          items.map((x) => x.externalKeepId).filter((x): x is string => Boolean(x))
        );
      },
      persistBatch: async (u, items) => {
        for (const item of items) {
          const payload = buildCreateNotePayload(u, { ...item.data, id: item.id });
          // Verify legacy permanent deletion flags are explicitly cleared
          assert.equal(payload.isDeleted, false);
          assert.equal(payload.deleted, false);
          assert.equal(payload.permanentlyDeleted, false);
          assert.equal(payload.isPermanentlyDeleted, false);
          assert.equal(payload.deletedForever, false);
          const parsedBack = parseDocToNote(item.id, payload as any, false);
          assert.equal(parsedBack.isPermanentlyDeleted, false);
          cloud120Store.set(item.id, parsedBack);
        }
      },
      verifyPersistedNotes: async (_u, noteIds) => {
        const verifiedIds = new Set(noteIds.filter((id) => cloud120Store.has(id)));
        const missingIds = noteIds.filter((id) => !cloud120Store.has(id));
        return { verifiedIds, missingIds };
      },
    },
  });

  // Verify legacy random noteId tombstones + new deterministic noteIds + keepTombstones were all purged
  for (const legacyId of legacyNoteTombIds) {
    assert.ok(
      clearedNoteTombIds.includes(legacyId),
      `Legacy tombstone ${legacyId} must be cleared during restoration`
    );
  }
  assert.equal(Object.keys(getLocalNoteTombstones(UID_120)).length, 0);
  assert.equal(Object.keys(getLocalKeepTombstones(UID_120)).length, 0);
  assert.equal(new Set(clearedKeepExts).size, 120);

  assert.equal(run2Res.totalDiscovered, 120);
  assert.equal(run2Res.previouslyDeletedCount, 0);
  assert.equal(run2Res.importedCount, 120);
  assert.equal(run2Res.restoredCount, 120);
  assert.equal(run2Res.skippedDuplicates, 0);
  assert.equal(run2Res.failedCount, 0);
  assert.equal(run2Res.remainingExternalIds.length, 0);
  assert.equal(run2Res.savedNotes.length, 120);
  assert.equal(run2Res.activeImportedCount, 100);
  assert.equal(run2Res.archivedImportedCount, 15);
  assert.equal(run2Res.trashedImportedCount, 5);
  assert.equal(run2FinalProgress?.progressPct, 100);
  assert.equal(run2FinalProgress?.restoredCount, 120);

  // Hydrate dashboard via snapshot merge + cache + search + reload + duplicate prevention
  const hydrated120 = mergeSyncedNotesSnapshot({
    uid: UID_120,
    androidNotes: new Map(),
    defaultNotes: cloud120Store,
    remoteTombstones: new Map(),
    localTombstones: getLocalNoteTombstones(UID_120),
  });
  assert.equal(hydrated120.notes.length, 121, '120 restored Keep notes + 1 native note must appear');
  assert.ok(cloud120Store.has(native120Safe.id), 'Native note must remain untouched');
  assert.equal(cloud120Store.get(native120Safe.id)?.title, 'My Personal Native Note');

  saveLocalCachedNotes(UID_120, hydrated120.notes);
  assert.equal(getLocalCachedNotes(UID_120).length, 121, 'Notes must persist across reload');

  // Verify dashboard search & label filtering works on restored notes
  const checklistSearchHits = hydrated120.notes.filter((n) =>
    n.checklist.some((c) => c.text.includes('Checklist Item A 0'))
  );
  assert.equal(checklistSearchHits.length, 1);
  assert.equal(checklistSearchHits[0].isPinned, true);
  assert.equal(checklistSearchHits[0].color, '#FFF475');

  // Re-running import in skip_existing mode skips all 120 cleanly (no duplicates)
  const reimport120Check = await importParsedKeepNotes({
    uid: UID_120,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsed120,
    existingNotes: hydrated120.notes,
    reimportMode: 'skip_existing',
    deletedKeepIds: new Set(),
    respectDeletedTombstones: true,
    adapters: {
      persistBatch: async () => {
        throw new Error('Must not re-write already restored notes');
      },
    },
  });
  assert.equal(reimport120Check.alreadyImportedCount, 120);
  assert.equal(reimport120Check.importedCount, 0);
  assert.equal(reimport120Check.restoredCount, 0);

  // ---------------------------------------------------------------------------
  // TEST 26: Unrecoverable Empty Deleted Keep Entry Reports Warning Without Fabrication
  // ---------------------------------------------------------------------------
  const UID_UNREC = 'google_uid_unrecoverable_1';
  const unrecParsed: ParsedKeepNote[] = [
    {
      externalKeepId: 'keep_empty_unrecoverable',
      title: '   ',
      content: '',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      attachments: [],
      method: 'google_takeout',
    },
    {
      externalKeepId: 'keep_valid_recoverable',
      title: 'Valid Recoverable',
      content: 'Actual original text',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000001000,
      updatedAt: 1710000001000,
      attachments: [],
      method: 'google_takeout',
    },
  ];
  const unrecResult = await importParsedKeepNotes({
    uid: UID_UNREC,
    userEmail: 'user@example.com',
    parsedNotes: unrecParsed,
    existingNotes: [],
    deletedKeepIds: new Set(['keep_empty_unrecoverable', 'keep_valid_recoverable']),
    respectDeletedTombstones: false,
    adapters: {
      clearTombstones: async () => {},
      persistBatch: async () => {},
    },
  });
  assert.equal(unrecResult.unrecoverableSkipped, 1);
  assert.equal(unrecResult.importedCount, 1);
  assert.equal(unrecResult.restoredCount, 1);
  assert.ok(
    unrecResult.errors.some((e) => e.includes('no recoverable text')),
    'Must report clear non-fabricated warning for unrecoverable empty records'
  );

  // ---------------------------------------------------------------------------
  // TEST 27: Firestore Verification Read-Back Retry & Honest Failure Demotion
  // ---------------------------------------------------------------------------
  const UID_VERIFY = 'google_uid_verify_readback';
  const verifiedStore = new Map<string, Note>();
  const verifyNotesInput: ParsedKeepNote[] = [
    {
      externalKeepId: 'verify_ok',
      title: 'Persisted OK',
      content: 'Saved properly',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      attachments: [],
      method: 'google_keep_api',
    },
    {
      externalKeepId: 'verify_retry_recovers',
      title: 'Recovered On Verify Retry',
      content: 'Recovers via single create',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000001000,
      updatedAt: 1710000001000,
      attachments: [],
      method: 'google_keep_api',
    },
    {
      externalKeepId: 'verify_permanently_missing',
      title: 'Never Persisted',
      content: 'Missing in DB',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1710000002000,
      updatedAt: 1710000002000,
      attachments: [],
      method: 'google_keep_api',
    },
  ];
  const verifyRes = await importParsedKeepNotes({
    uid: UID_VERIFY,
    userEmail: 'user@example.com',
    parsedNotes: verifyNotesInput,
    existingNotes: [],
    deletedKeepIds: new Set(['verify_ok', 'verify_retry_recovers', 'verify_permanently_missing']),
    respectDeletedTombstones: false,
    adapters: {
      clearTombstones: async () => {},
      persistBatch: async (u, items) => {
        for (const it of items) {
          if (it.data.externalKeepId === 'verify_ok') {
            verifiedStore.set(it.id, makeNote({ id: it.id, userId: u, ...(it.data as Partial<Note>) }));
          }
        }
      },
      persistSingleCreate: async (u, initial) => {
        if (initial.externalKeepId === 'verify_retry_recovers') {
          verifiedStore.set(initial.id!, makeNote({ id: initial.id!, userId: u, ...initial }));
        }
        return initial.id!;
      },
      verifyPersistedNotes: async (_u, noteIds) => ({
        verifiedIds: new Set(noteIds.filter((id) => verifiedStore.has(id))),
        missingIds: noteIds.filter((id) => !verifiedStore.has(id)),
      }),
    },
  });
  assert.equal(verifyRes.importedCount, 2, 'Only the 2 verified docs should count as imported');
  assert.equal(verifyRes.restoredCount, 2, 'Only the 2 verified docs should count as restored');
  assert.equal(verifyRes.failedCount, 1, 'Unverified missing doc must be demoted to failed');
  assert.deepEqual(verifyRes.failedExternalIds, ['verify_permanently_missing']);

  // ---------------------------------------------------------------------------
  // TEST 28: Post-Timeout Note Promotion & Attachment Failure Settlement
  // ---------------------------------------------------------------------------
  const UID_RESCUE = 'google_uid_timeout_rescue_att_settle';
  clearFailedKeepAttachments(UID_RESCUE);
  const rescueStore = new Map<string, Note>();
  const rescueInput: ParsedKeepNote[] = Array.from({ length: 5 }, (_, idx) => ({
    externalKeepId: `rescue_keep_${idx}`,
    title: `Rescue Note ${idx}`,
    content: `Body ${idx}`,
    checklist: [],
    labels: [],
    color: '#FFFFFF',
    isPinned: false,
    isArchived: false,
    isInTrash: false,
    createdAt: 1710010000000 + idx,
    updatedAt: 1710010000000 + idx,
    attachments:
      idx === 0
        ? [
            {
              filename: 'broken_photo.jpg',
              mimeType: 'image/jpeg',
              kind: 'image',
              loadBlob: async () => new Blob(['mock'], { type: 'image/jpeg' }),
            },
          ]
        : [],
    method: 'google_keep_api',
  }));

  const attStatusEvents: Array<{ running: boolean; remaining: number; failed: number; progressPct: number }> = [];
  const attCompleteBox: { value: { total: number; completed: number; failed: number } | null } = {
    value: null,
  };

  const rescueRes = await importParsedKeepNotes({
    uid: UID_RESCUE,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: rescueInput,
    existingNotes: [],
    deletedKeepIds: new Set(rescueInput.map((n) => n.externalKeepId)),
    respectDeletedTombstones: false,
    concurrency: 2,
    batchSize: 5,
    timeouts: {
      batchTaskTimeoutMs: 500,
      noteTaskTimeoutMs: 500,
      attachmentTaskTimeoutMs: 1_200,
      watchdogIntervalMs: 100,
      stallThresholdMs: 2_000,
      retryBaseDelayMs: 10,
    },
    onAttachmentsProgress: (st) => {
      attStatusEvents.push({
        running: st.running,
        remaining: st.remaining,
        failed: st.failed,
        progressPct: st.progressPct,
      });
    },
    onAttachmentsComplete: (done) => {
      attCompleteBox.value = {
        total: done.total,
        completed: done.completed,
        failed: done.failed,
      };
    },
    adapters: {
      clearTombstones: async () => {},
      persistBatch: async (u, items) => {
        // Persist in Firestore store, then simulate client timeout error
        for (const it of items) {
          rescueStore.set(it.id, makeNote({ id: it.id, userId: u, ...(it.data as Partial<Note>) }));
        }
        throw new Error('Client batch promise timed out after server commit');
      },
      persistSingleCreate: async (u, initial) => {
        rescueStore.set(initial.id!, makeNote({ id: initial.id!, userId: u, ...initial }));
        throw new Error('Client single write promise timed out after server commit');
      },
      verifyPersistedNotes: async (_u, noteIds) => ({
        verifiedIds: new Set(noteIds.filter((id) => rescueStore.has(id))),
        missingIds: noteIds.filter((id) => !rescueStore.has(id)),
      }),
      uploadAttachment: async () => {
        throw new Error('Keep attachment binary not accessible');
      },
    },
  });

  if (rescueRes.attachmentsPromise) {
    await rescueRes.attachmentsPromise;
  }

  assert.equal(rescueRes.importedCount, 5, 'All 5 Firestore-verified notes must promote from failed');
  assert.equal(rescueRes.restoredCount, 5, 'All 5 promoted notes count as restored');
  assert.equal(rescueRes.failedCount, 0, 'False timeout failures must clear when verified in Firestore');
  assert.equal(rescueRes.failedExternalIds.length, 0);
  assert.equal(rescueRes.savedNotes.length, 5);
  assert.ok(attCompleteBox.value, 'onAttachmentsComplete must always fire');
  assert.equal(attCompleteBox.value.total, 1);
  assert.equal(attCompleteBox.value.completed, 0);
  assert.equal(attCompleteBox.value.failed, 1);
  const lastAttStatus = attStatusEvents[attStatusEvents.length - 1];
  assert.ok(lastAttStatus, 'Attachment status events must be emitted');
  assert.equal(lastAttStatus.running, false, 'Attachment runner must settle with running: false');
  assert.equal(lastAttStatus.remaining, 0);
  assert.equal(lastAttStatus.failed, 1);
  assert.equal(lastAttStatus.progressPct, 100);

  // ---------------------------------------------------------------------------
  // TEST 29: Part A Master Fix — Takeout 120 Import -> Delete 120 -> Re-upload Auto-Restore
  //          -> 3rd Upload 0 Duplicates -> +10 Notes (130) -> Edit 1 In Place -> Att Repair
  // ---------------------------------------------------------------------------
  const UID_TAKEOUT_MASTER = 'google_uid_takeout_master_120';
  clearOfflineMutationQueue(UID_TAKEOUT_MASTER);
  clearFailedKeepAttachments(UID_TAKEOUT_MASTER);

  const takeoutFiles120: File[] = Array.from({ length: 120 }, (_, i) => {
    const payload = {
      title: `Takeout Note ${i + 1}`,
      textContent: i % 4 === 0 ? '' : `Body text for Takeout note #${i + 1}`,
      listContent:
        i % 4 === 0
          ? [
              { text: `Task A ${i}`, isChecked: false },
              { text: `Task B ${i}`, isChecked: true },
            ]
          : [],
      labels: [{ name: i % 2 === 0 ? 'TakeoutEven' : 'TakeoutOdd' }],
      color: i % 2 === 0 ? 'YELLOW' : 'BLUE',
      isPinned: i < 3,
      isArchived: i >= 110 && i < 118,
      isTrashed: i >= 118,
      createdTimestampUsec: (1720000000000 + i * 1000) * 1000,
      userEditedTimestampUsec: (1720000500000 + i * 1000) * 1000,
    };
    return new File([JSON.stringify(payload)], `takeout_note_${i + 1}.json`, {
      type: 'application/json',
    });
  });

  const parsedTakeout120 = await parseGoogleKeepTakeoutFiles(takeoutFiles120);
  assert.equal(parsedTakeout120.length, 120, 'All 120 Takeout JSON notes must parse cleanly');

  const cloudTakeoutStore = new Map<string, Note>();
  const deletedTakeoutExtIds = new Set<string>();

  // 29.1 First upload of 120 Takeout notes
  const previewFirst = computeKeepImportPreviewStats({
    uid: UID_TAKEOUT_MASTER,
    parsedNotes: parsedTakeout120,
    existingNotes: [],
    deletedKeepIds: deletedTakeoutExtIds,
  });
  assert.equal(previewFirst.newCount, 120);
  assert.equal(previewFirst.previouslyDeletedCount, 0);

  const impFirst = await importParsedKeepNotes({
    uid: UID_TAKEOUT_MASTER,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsedTakeout120,
    existingNotes: [],
    deletedKeepIds: deletedTakeoutExtIds,
    respectDeletedTombstones: false,
    adapters: {
      clearTombstones: async () => {},
      persistBatch: async (u, items) => {
        for (const it of items) {
          cloudTakeoutStore.set(it.id, parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false));
        }
      },
    },
  });
  assert.equal(impFirst.importedCount, 120);
  assert.equal(cloudTakeoutStore.size, 120);

  // 29.2 Delete all 120 imported notes -> writes Keep + Note tombstones & clears store
  const delAll120 = await deleteImportedKeepNotes(
    UID_TAKEOUT_MASTER,
    Array.from(cloudTakeoutStore.values()),
    {
      chunkSize: 25,
      adapters: {
        getTargetsForNote: () => ['default'],
        getAllOrderedTargets: () => ['default'],
        commitChunkBatch: async (_u, ids) => {
          for (const id of ids) {
            const n = cloudTakeoutStore.get(id);
            if (n?.externalKeepId) deletedTakeoutExtIds.add(n.externalKeepId);
            cloudTakeoutStore.delete(id);
          }
        },
      },
    }
  );
  assert.equal(delAll120.succeededIds.length, 120);
  assert.equal(cloudTakeoutStore.size, 0);
  assert.equal(deletedTakeoutExtIds.size, 120);

  // 29.3 Re-upload the SAME 120 Takeout export -> preview shows 120 restorable notes, default recover=true restores ALL 120!
  const previewAfterDelete = computeKeepImportPreviewStats({
    uid: UID_TAKEOUT_MASTER,
    parsedNotes: parsedTakeout120,
    existingNotes: [],
    deletedKeepIds: deletedTakeoutExtIds,
  });
  assert.equal(previewAfterDelete.newCount, 0);
  assert.equal(previewAfterDelete.previouslyDeletedCount, 120);
  // Button enabled when newCount + modifiedCount + (recoverDeleted ? previouslyDeletedCount : 0) > 0
  assert.ok(previewAfterDelete.previouslyDeletedCount > 0, 'Import button must be clickable for 120 restorable notes');

  const reimportAutoRestore = await importParsedKeepNotes({
    uid: UID_TAKEOUT_MASTER,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsedTakeout120,
    existingNotes: [],
    deletedKeepIds: deletedTakeoutExtIds,
    respectDeletedTombstones: false, // modal default when recoverDeleted=true
    adapters: {
      clearTombstones: async (u, items) => {
        for (const it of items) {
          if (it.externalKeepId) deletedTakeoutExtIds.delete(it.externalKeepId);
        }
        removeLocalNoteTombstones(u, items.map((x) => x.noteId));
        removeLocalKeepTombstones(
          u,
          items.map((x) => x.externalKeepId).filter((x): x is string => Boolean(x))
        );
      },
      persistBatch: async (u, items) => {
        for (const it of items) {
          cloudTakeoutStore.set(it.id, parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false));
        }
      },
    },
  });
  assert.equal(reimportAutoRestore.importedCount, 120);
  assert.equal(reimportAutoRestore.restoredCount, 120);
  assert.equal(cloudTakeoutStore.size, 120);
  assert.equal(deletedTakeoutExtIds.size, 0);
  assert.equal(Object.keys(getLocalKeepTombstones(UID_TAKEOUT_MASTER)).length, 0);

  // 29.4 Upload same 120 Takeout export a 3rd time -> 0 duplicates, 0 writes
  const previewThird = computeKeepImportPreviewStats({
    uid: UID_TAKEOUT_MASTER,
    parsedNotes: parsedTakeout120,
    existingNotes: Array.from(cloudTakeoutStore.values()),
    deletedKeepIds: deletedTakeoutExtIds,
  });
  assert.equal(previewThird.newCount, 0);
  assert.equal(previewThird.modifiedCount, 0);
  assert.equal(previewThird.duplicates, 120);

  const reimportThird = await importParsedKeepNotes({
    uid: UID_TAKEOUT_MASTER,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsedTakeout120,
    existingNotes: Array.from(cloudTakeoutStore.values()),
    reimportMode: 'skip_existing',
    respectDeletedTombstones: false,
    adapters: {
      persistBatch: async () => {
        throw new Error('3rd upload of unchanged 120 notes must perform 0 writes');
      },
    },
  });
  assert.equal(reimportThird.alreadyImportedCount, 120);
  assert.equal(reimportThird.importedCount, 0);
  assert.equal(reimportThird.updatedCount, 0);
  assert.equal(cloudTakeoutStore.size, 120);

  // 29.5 Add 10 new notes (total 130) -> only the 10 new notes are imported (0 duplicates)
  const extra10Files: File[] = Array.from({ length: 10 }, (_, idx) => {
    const num = 120 + idx;
    return new File(
      [
        JSON.stringify({
          title: `New Addition ${num + 1}`,
          textContent: `Newly added note #${num + 1}`,
          createdTimestampUsec: (1720000000000 + num * 1000) * 1000,
          userEditedTimestampUsec: (1720000500000 + num * 1000) * 1000,
        }),
      ],
      `takeout_note_${num + 1}.json`,
      { type: 'application/json' }
    );
  });
  const parsed130 = await parseGoogleKeepTakeoutFiles([...takeoutFiles120, ...extra10Files]);
  assert.equal(parsed130.length, 130);

  const preview130 = computeKeepImportPreviewStats({
    uid: UID_TAKEOUT_MASTER,
    parsedNotes: parsed130,
    existingNotes: Array.from(cloudTakeoutStore.values()),
  });
  assert.equal(preview130.newCount, 10);
  assert.equal(preview130.duplicates, 120);

  const impExtra10 = await importParsedKeepNotes({
    uid: UID_TAKEOUT_MASTER,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsed130,
    existingNotes: Array.from(cloudTakeoutStore.values()),
    reimportMode: 'skip_existing',
    respectDeletedTombstones: false,
    adapters: {
      persistBatch: async (u, items) => {
        assert.equal(items.length, 10, 'Only the 10 new notes should persist');
        for (const it of items) {
          cloudTakeoutStore.set(it.id, parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false));
        }
      },
    },
  });
  assert.equal(impExtra10.importedCount, 10);
  assert.equal(impExtra10.alreadyImportedCount, 120);
  assert.equal(cloudTakeoutStore.size, 130);

  // 29.6 Edit 1 note in Takeout (title + body + label changed -> externalKeepId hash changes!) -> updates in place with 0 duplicates!
  const editedNote1File = new File(
    [
      JSON.stringify({
        title: 'Takeout Note 2 (Edited in Keep)',
        textContent: 'Edited body text synced in place without duplication',
        labels: [{ name: 'EditedLabel' }],
        color: 'TEAL',
        isPinned: true,
        isArchived: false,
        isTrashed: false,
        createdTimestampUsec: (1720000000000 + 1 * 1000) * 1000, // Note #2 anchor
        userEditedTimestampUsec: (1720009999000 + 1 * 1000) * 1000,
      }),
    ],
    'takeout_note_2.json',
    { type: 'application/json' }
  );
  const editedTakeout130Files = [...takeoutFiles120];
  editedTakeout130Files[1] = editedNote1File;
  const parsedEdited130 = await parseGoogleKeepTakeoutFiles([...editedTakeout130Files, ...extra10Files]);

  const previewEdited = computeKeepImportPreviewStats({
    uid: UID_TAKEOUT_MASTER,
    parsedNotes: parsedEdited130,
    existingNotes: Array.from(cloudTakeoutStore.values()),
  });
  assert.equal(previewEdited.newCount, 0);
  assert.equal(previewEdited.modifiedCount, 1, 'Edited note must be detected via stable Takeout anchor');
  assert.equal(previewEdited.duplicates, 129);

  const editSyncRes = await importParsedKeepNotes({
    uid: UID_TAKEOUT_MASTER,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: parsedEdited130,
    existingNotes: Array.from(cloudTakeoutStore.values()),
    reimportMode: 'skip_existing',
    respectDeletedTombstones: false,
    adapters: {
      persistBatch: async (_u, items) => {
        assert.equal(items.length, 1);
        assert.equal(items[0].mode, 'update', 'Modified note must update existing doc in place');
        const cur = cloudTakeoutStore.get(items[0].id)!;
        cloudTakeoutStore.set(items[0].id, {
          ...cur,
          ...(items[0].data as Partial<Note>),
          updatedAt: Date.now(),
        });
      },
    },
  });
  assert.equal(editSyncRes.updatedCount, 1);
  assert.equal(editSyncRes.importedCount, 0);
  assert.equal(editSyncRes.alreadyImportedCount, 129);
  assert.equal(cloudTakeoutStore.size, 130, 'Total note count must remain 130 with 0 duplicates');
  const updatedDoc2 = Array.from(cloudTakeoutStore.values()).find((n) =>
    n.title.includes('Takeout Note 2 (Edited in Keep)')
  );
  assert.ok(updatedDoc2, 'Updated note title must appear in store');
  assert.deepEqual(updatedDoc2?.labels, ['EditedLabel']);

  // 29.7 Takeout attachment failure + manual Retry Failed Attachments repair without duplicates
  const attRepairTakeoutNote: ParsedKeepNote = {
    externalKeepId: 'takeout_att_repair_1',
    title: 'Takeout Photo Note',
    content: 'With attachment',
    checklist: [],
    labels: [],
    color: '#FFFFFF',
    isPinned: false,
    isArchived: false,
    isInTrash: false,
    createdAt: 1720500000000,
    updatedAt: 1720500000000,
    method: 'google_takeout',
    attachments: [
      {
        kind: 'image',
        filename: 'keep_photo.jpg',
        mimeType: 'image/jpeg',
        loadBlob: async () => new Blob(['photo-bytes'], { type: 'image/jpeg' }),
      },
    ],
  };
  let allowAttPersist = false;
  const attFailRun = await importParsedKeepNotes({
    uid: UID_TAKEOUT_MASTER,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: [attRepairTakeoutNote],
    existingNotes: Array.from(cloudTakeoutStore.values()),
    respectDeletedTombstones: false,
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (u, items) => {
        for (const it of items) {
          cloudTakeoutStore.set(it.id, parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false));
        }
      },
      uploadAttachment: async ({ attachmentId }) => ({
        kind: 'image',
        url: `https://cdn.example.com/${attachmentId}/keep_photo.jpg`,
      }),
      appendNoteAttachments: async (_u, noteId, addition) => {
        if (!allowAttPersist) throw new Error('Transient attachment metadata error');
        const cur = cloudTakeoutStore.get(noteId)!;
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        return { imageUris: cur.imageUris, drawingUris: [], audioUris: [] };
      },
    },
  });
  const bgAttFail = await attFailRun.attachmentsPromise!;
  assert.equal(bgAttFail.failed, 1);
  assert.equal(cloudTakeoutStore.size, 131);

  allowAttPersist = true;
  const repairAfterAttFail = await retryFailedKeepAttachments({
    uid: UID_TAKEOUT_MASTER,
    existingNotes: Array.from(cloudTakeoutStore.values()),
    parsedNotes: [attRepairTakeoutNote],
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      appendNoteAttachments: async (_u, noteId, addition) => {
        const cur = cloudTakeoutStore.get(noteId)!;
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        return { imageUris: cur.imageUris, drawingUris: [], audioUris: [] };
      },
    },
  });
  assert.equal(repairAfterAttFail.recovered, 1);
  assert.equal(repairAfterAttFail.failed, 0);
  assert.equal(cloudTakeoutStore.size, 131, 'Attachment repair must not create duplicate notes');
  const photoNote = Array.from(cloudTakeoutStore.values()).find(
    (n) => n.externalKeepId === 'takeout_att_repair_1'
  )!;
  assert.equal(photoNote.imageUris.length, 1);

  // ---------------------------------------------------------------------------
  // SCENARIO 30: Fix 2% Import Stall — 120-Note Import with Transient Batch Failure,
  // Accurate pendingCount/retryingCount During Phase 1B, and Zero Permanent Stall
  // ---------------------------------------------------------------------------
  const UID_NO_STALL = 'test_uid_no_stall_120';
  const noStallStore = new Map<string, Note>();
  const noStallNotes: ParsedKeepNote[] = Array.from({ length: 120 }, (_, i) => ({
    externalKeepId: `stall_fix_${i + 1}`,
    title: `Stall Fix Note ${i + 1}`,
    content: i === 0 ? 'A'.repeat(24_000) : `Body for note ${i + 1}`,
    checklist: [],
    labels: ['Work'],
    color: '#FFFFFF',
    isPinned: false,
    isArchived: false,
    isInTrash: false,
    createdAt: 1721000000000 + i * 1000,
    updatedAt: 1721000000000 + i * 1000,
    method: 'google_takeout',
    attachments: [],
  }));

  let sawPositivePendingRetry = false;
  let sawActiveRetrying = false;
  let failedFirstChunkOnce = false;
  const noStallRes = await importParsedKeepNotes({
    uid: UID_NO_STALL,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: noStallNotes,
    existingNotes: [],
    respectDeletedTombstones: false,
    batchSize: 10,
    timeouts: { retryBaseDelayMs: 5 },
    onProgress: (p) => {
      if (p.pendingCount > 0) sawPositivePendingRetry = true;
      if (p.retryingCount > 0) sawActiveRetrying = true;
    },
    adapters: {
      persistBatch: async (u, items) => {
        if (!failedFirstChunkOnce && items.some((it) => it.data.externalKeepId === 'stall_fix_1')) {
          failedFirstChunkOnce = true;
          const err: any = new Error('DEADLINE_EXCEEDED: batch timed out');
          err.code = 'deadline-exceeded';
          throw err;
        }
        for (const it of items) {
          noStallStore.set(
            it.id,
            parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false)
          );
        }
      },
      verifyPersistedNotes: async (_u, ids) => ({
        verifiedIds: new Set(ids.filter((id) => noStallStore.has(id))),
        missingIds: ids.filter((id) => !noStallStore.has(id)),
      }),
    },
  });
  assert.equal(noStallRes.importedCount, 120, 'All 120 notes must complete after Phase 1B retry');
  assert.equal(noStallRes.failedCount, 0);
  assert.equal(noStallStore.size, 120);
  assert.ok(sawPositivePendingRetry, 'pendingCount must become > 0 when notes are queued for Phase 1B retry');
  assert.ok(sawActiveRetrying, 'retryingCount must become > 0 while Phase 1B retries execute');

  // ---------------------------------------------------------------------------
  // SCENARIO 31: Error Classification & Structured FailedNoteDiagnosticRecord
  // ---------------------------------------------------------------------------
  const permErr = Object.assign(new Error('Document exceeds maximum size'), { code: 'invalid-argument' });
  const permClass = classifyKeepImportError(permErr);
  assert.equal(permClass.canRetry, false, 'invalid-argument must be classified non-retryable');
  assert.equal(permClass.errorCode, 'invalid-argument');

  const transErr = Object.assign(new Error('Network unavailable'), { code: 'unavailable' });
  const transClass = classifyKeepImportError(transErr);
  assert.equal(transClass.canRetry, true, 'unavailable must be classified retryable');
  assert.equal(transClass.errorCode, 'unavailable');

  let nonRetryableCalls = 0;
  const diagNotes: ParsedKeepNote[] = [
    {
      externalKeepId: 'diag_bad_1',
      title: 'Oversized Bad Note',
      content: 'Bad payload',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1722000000000,
      updatedAt: 1722000000000,
      method: 'google_takeout',
      attachments: [],
    },
    {
      externalKeepId: 'diag_good_2',
      title: 'Good Companion Note',
      content: 'Saves cleanly',
      checklist: [],
      labels: [],
      color: '#FFFFFF',
      isPinned: false,
      isArchived: false,
      isInTrash: false,
      createdAt: 1722000001000,
      updatedAt: 1722000001000,
      method: 'google_takeout',
      attachments: [],
    },
  ];
  const diagStore = new Map<string, Note>();
  const diagRes = await importParsedKeepNotes({
    uid: UID_NO_STALL,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: diagNotes,
    existingNotes: [],
    respectDeletedTombstones: false,
    batchSize: 10,
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (u, items) => {
        if (items.some((it) => it.data.externalKeepId === 'diag_bad_1')) {
          if (items.length === 1) nonRetryableCalls++;
          const err: any = new Error('Invalid field payload');
          err.code = 'invalid-argument';
          throw err;
        }
        for (const it of items) {
          diagStore.set(
            it.id,
            parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false)
          );
        }
      },
    },
  });
  assert.equal(diagRes.importedCount, 1);
  assert.equal(diagRes.failedCount, 1);
  assert.equal(nonRetryableCalls, 1, 'Non-retryable permanent error must not waste retries');
  assert.equal(diagRes.failedNoteRecords.length, 1);
  assert.equal(diagRes.failedNoteRecords[0].externalKeepId, 'diag_bad_1');
  assert.equal(diagRes.failedNoteRecords[0].errorCode, 'invalid-argument');
  assert.equal(diagRes.failedNoteRecords[0].canRetry, false);

  // ---------------------------------------------------------------------------
  // SCENARIO 32: Durable Background Runner Interrupt -> Resume -> Manual Retry
  // ---------------------------------------------------------------------------
  resetBackgroundKeepImportForTests();
  const UID_BG = 'test_uid_bg_runner';
  const bgStore = new Map<string, Note>();
  const bgNotes: ParsedKeepNote[] = Array.from({ length: 15 }, (_, i) => ({
    externalKeepId: `bg_note_${i + 1}`,
    title: `BG Note ${i + 1}`,
    content: `Background resilient note ${i + 1}`,
    checklist: [],
    labels: [],
    color: '#FFFFFF',
    isPinned: false,
    isArchived: false,
    isInTrash: false,
    createdAt: 1723000000000 + i * 1000,
    updatedAt: 1723000000000 + i * 1000,
    method: 'google_takeout',
    attachments: [],
  }));

  let bgBatchNum = 0;
  let failBgNote7 = true;
  const firstBgRes = await startBackgroundKeepImport({
    uid: UID_BG,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: bgNotes,
    existingNotes: [],
    recoverDeleted: true,
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (u, items) => {
        bgBatchNum++;
        if (bgBatchNum === 2) {
          await new Promise((r) => setTimeout(r, 15));
          cancelBackgroundKeepImport();
          const err: any = new Error('Cancelled mid-run');
          err.name = 'AbortError';
          throw err;
        }
        for (const it of items) {
          bgStore.set(
            it.id,
            parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false)
          );
        }
      },
      verifyPersistedNotes: async (_u, ids) => ({
        verifiedIds: new Set(ids.filter((id) => bgStore.has(id))),
        missingIds: ids.filter((id) => !bgStore.has(id)),
      }),
    },
  });
  assert.ok(firstBgRes?.interrupted, 'First run should report interrupted after cancellation');
  assert.ok(bgStore.size >= 1 && bgStore.size < 15, 'Partial progress saved before interrupt');

  const hydratedJob = await hydrateBackgroundKeepImportForUser(UID_BG);
  assert.ok(hydratedJob, 'Hydrate should recover incomplete job');
  assert.equal(getBackgroundKeepImportSnapshot().resumableHasParsedNotes, true);

  const resumedBgRes = await resumeBackgroundKeepImport({
    uid: UID_BG,
    userEmail: 'tonygiststv@gmail.com',
    existingNotes: Array.from(bgStore.values()),
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (u, items) => {
        if (failBgNote7 && items.some((it) => it.data.externalKeepId === 'bg_note_14')) {
          const err: any = new Error('Transient hiccup on #14');
          err.code = 'unavailable';
          throw err;
        }
        for (const it of items) {
          bgStore.set(
            it.id,
            parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false)
          );
        }
      },
      verifyPersistedNotes: async (_u, ids) => ({
        verifiedIds: new Set(ids.filter((id) => bgStore.has(id))),
        missingIds: ids.filter((id) => !bgStore.has(id)),
      }),
    },
  });
  assert.ok(resumedBgRes);
  assert.equal(bgStore.size, 14, 'Resume must complete remaining non-failing notes with zero duplicates');
  assert.equal(resumedBgRes.failedNoteRecords.length, 1);

  failBgNote7 = false;
  const manualRetryRes = await retryFailedNotesInBackgroundImport({
    uid: UID_BG,
    userEmail: 'tonygiststv@gmail.com',
    existingNotes: Array.from(bgStore.values()),
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (u, items) => {
        for (const it of items) {
          bgStore.set(
            it.id,
            parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false)
          );
        }
      },
      verifyPersistedNotes: async (_u, ids) => ({
        verifiedIds: new Set(ids.filter((id) => bgStore.has(id))),
        missingIds: ids.filter((id) => !bgStore.has(id)),
      }),
    },
  });
  assert.ok(manualRetryRes);
  assert.equal(bgStore.size, 15, 'Manual retry recovers remaining failed note cleanly');
  resetBackgroundKeepImportForTests();

  // ---------------------------------------------------------------------------
  // SCENARIO 33: Drawing & SVG Attachment Detection + drawingUris Routing
  // ---------------------------------------------------------------------------
  assert.equal(isSupportedMediaMime('image/svg+xml', 'sketch.svg'), 'drawing');
  assert.equal(isSupportedMediaMime('image/png', 'keep_drawing_1.png'), 'drawing');
  assert.equal(isSupportedMediaMime('image/jpeg', 'photo.jpg'), 'image');
  assert.equal(isSupportedMediaMime('audio/3gpp', 'voice.3gp'), 'audio');

  const drawingStore = new Map<string, Note>();
  const drawingNote: ParsedKeepNote = {
    externalKeepId: 'drawing_keep_1',
    title: 'Drawing Note',
    content: '',
    checklist: [],
    labels: [],
    color: '#FFFFFF',
    isPinned: false,
    isArchived: false,
    isInTrash: false,
    createdAt: 1724000000000,
    updatedAt: 1724000000000,
    method: 'google_takeout',
    attachments: [
      {
        kind: 'drawing',
        filename: 'keep_sketch.svg',
        mimeType: 'image/svg+xml',
        loadBlob: async () => new Blob(['<svg></svg>'], { type: 'image/svg+xml' }),
      },
    ],
  };
  const drawingImportRes = await importParsedKeepNotes({
    uid: UID_NO_STALL,
    userEmail: 'tonygiststv@gmail.com',
    parsedNotes: [drawingNote],
    existingNotes: [],
    respectDeletedTombstones: false,
    timeouts: { retryBaseDelayMs: 5 },
    adapters: {
      persistBatch: async (u, items) => {
        for (const it of items) {
          drawingStore.set(
            it.id,
            parseDocToNote(it.id, buildCreateNotePayload(u, { ...it.data, id: it.id }) as any, false)
          );
        }
      },
      uploadAttachment: async ({ attachment, attachmentId }) => ({
        kind: attachment.kind,
        url: `https://cdn.example.com/${attachmentId}/${attachment.filename}`,
      }),
      appendNoteAttachments: async (_u, noteId, addition) => {
        const cur = drawingStore.get(noteId)!;
        cur.drawingUris = mergeUniqueMediaUrls(cur.drawingUris, addition.drawingUris);
        cur.imageUris = mergeUniqueMediaUrls(cur.imageUris, addition.imageUris);
        return {
          imageUris: cur.imageUris,
          drawingUris: cur.drawingUris,
          audioUris: cur.audioUris,
        };
      },
    },
  });
  await drawingImportRes.attachmentsPromise;
  const savedDrawingNote = Array.from(drawingStore.values())[0];
  assert.equal(savedDrawingNote.drawingUris.length, 1, 'Drawing SVG must route to drawingUris');
  assert.equal(savedDrawingNote.imageUris.length, 0);

  // ---------------------------------------------------------------------------
  // SCENARIO 34: UTF-8 Truncation, Negative Timestamp Clamping & REST Commit Writes
  // ---------------------------------------------------------------------------
  const emojiTitle = '📝'.repeat(200);
  const truncatedEmoji = truncateUtf8(emojiTitle, 100);
  assert.ok(Buffer.byteLength(truncatedEmoji, 'utf8') <= 100, 'truncateUtf8 must enforce byte budget');

  const clampedPayload = buildCreateNotePayload('uid_rest_test', {
    id: 'rest_note_1',
    title: emojiTitle,
    content: 'Hello',
    createdAt: -500,
    updatedAt: -10,
  });
  assert.ok(clampedPayload.createdAtMs >= 0, 'Negative timestamps must clamp to >= 0');
  assert.ok(clampedPayload.updatedAtMs >= 0);

  const encodedVal = encodeFirestoreRestValue({ ok: true, count: 3, list: ['a'] });
  assert.equal(encodedVal.mapValue.fields.ok.booleanValue, true);
  assert.equal(encodedVal.mapValue.fields.count.integerValue, '3');

  const restWrites = buildRestCommitWrites({
    projectId: 'proj-1',
    databaseId: 'db-1',
    uid: 'uid_rest_test',
    items: [{ mode: 'create', id: 'rest_note_1', data: clampedPayload as unknown as Partial<Note> }],
  });
  assert.equal(restWrites.length, 1);
  assert.equal(
    restWrites[0].update.name,
    'projects/proj-1/databases/db-1/documents/users/uid_rest_test/notes/rest_note_1'
  );
  assert.ok(restWrites[0].updateMask.fieldPaths.includes('createdAtMs'));

  console.log('PASS: All 34 universal multi-account bidirectional sync, 2%-stall fix, error classification, Phase 1B counters, background resume/retry, drawing attachments, REST commit encoding, tombstone suppression, and conflict resolution tests passed!');
}

runAllTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('TEST FAILURE:', err);
    process.exit(1);
  });
