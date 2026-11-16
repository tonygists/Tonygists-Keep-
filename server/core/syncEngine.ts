import { computeNoteContentHash, randomUuid } from './hash';
import {
  createKeepNote,
  deleteKeepNote,
  downloadKeepAttachment,
  listAllKeepNotes,
} from './keepApi';
import type {
  ConflictRecord,
  GoogleConnectionRecord,
  ImportHistoryRecord,
  ImportInspectionSummary,
  NormalizedExternalNote,
  StorageAdapter,
  StoredNoteRecord,
  SyncDirection,
  SyncLogRecord,
} from './types';

function classifyMimeKind(mimeType: string): 'image' | 'drawing' | 'audio' {
  if (mimeType.toLowerCase().startsWith('audio/')) return 'audio';
  return 'image';
}

export async function inspectExternalNotes(
  adapter: StorageAdapter,
  userId: string,
  externalNotes: NormalizedExternalNote[]
): Promise<ImportInspectionSummary> {
  const existingMappings = await adapter.listMappings(userId);
  const existingNotes = await adapter.listNotes(userId);
  const byExternal = new Map(existingMappings.map((m) => [m.externalKeepName, m]));
  const byHash = new Map(
    existingNotes.filter((n) => n.contentHash).map((n) => [n.contentHash!, n])
  );

  let textNotes = 0;
  let checklistNotes = 0;
  let attachmentsCount = 0;
  let alreadyImportedCount = 0;

  const items = externalNotes.map((ext) => {
    const isChecklist = ext.checklist.length > 0;
    if (isChecklist) checklistNotes += 1;
    else textNotes += 1;

    const attCount = ext.keepAttachments.length + ext.inlineAttachments.length;
    attachmentsCount += attCount;

    const mapping = byExternal.get(ext.externalName);
    const dupByHash = !mapping ? byHash.get(ext.contentHash) : undefined;
    const alreadyImported = Boolean(mapping || dupByHash);
    if (alreadyImported) alreadyImportedCount += 1;

    const previewText = isChecklist
      ? ext.checklist
          .slice(0, 3)
          .map((c) => `${c.isChecked ? '[x]' : '[ ]'} ${c.text}`)
          .join(' · ')
      : ext.content.slice(0, 140);

    return {
      externalName: ext.externalName,
      title: ext.title || 'Untitled note',
      isChecklist,
      previewText,
      checklistCount: ext.checklist.length,
      attachmentCount: attCount,
      alreadyImported,
      localNoteId: mapping?.localNoteId || dupByHash?.id,
      updatedAt: ext.updatedAt,
    };
  });

  return {
    totalFound: externalNotes.length,
    textNotes,
    checklistNotes,
    attachmentsCount,
    alreadyImportedCount,
    items,
  };
}

export async function importExternalNotes(
  adapter: StorageAdapter,
  userId: string,
  externalNotes: NormalizedExternalNote[],
  options: {
    source: 'google_keep_api' | 'google_takeout';
    filename?: string;
    accessToken?: string;
    selectedExternalNames?: string[];
  }
): Promise<{
  importedNotes: StoredNoteRecord[];
  skippedDuplicates: number;
  failures: Array<{ externalName: string; title: string; error: string }>;
  history: ImportHistoryRecord;
}> {
  const existingMappings = await adapter.listMappings(userId);
  const existingNotes = await adapter.listNotes(userId);
  const mappingByExt = new Map(existingMappings.map((m) => [m.externalKeepName, m]));
  const noteByHash = new Map(
    existingNotes.filter((n) => n.contentHash).map((n) => [n.contentHash!, n])
  );

  const selectedSet =
    Array.isArray(options.selectedExternalNames) && options.selectedExternalNames.length > 0
      ? new Set(options.selectedExternalNames)
      : null;

  const candidates = selectedSet
    ? externalNotes.filter((n) => selectedSet.has(n.externalName))
    : externalNotes;

  const importedNotes: StoredNoteRecord[] = [];
  const failures: Array<{ externalName: string; title: string; error: string }> = [];
  let skippedDuplicates = 0;

  for (const ext of candidates) {
    try {
      const existingMapping = mappingByExt.get(ext.externalName);
      const duplicateByHash = !existingMapping ? noteByHash.get(ext.contentHash) : undefined;

      if (existingMapping || duplicateByHash) {
        skippedDuplicates += 1;
        continue;
      }

      const localNoteId = randomUuid();
      const imageUris: string[] = [];
      const drawingUris: string[] = [];
      const audioUris: string[] = [];

      // Download remote Google Keep attachments if API source
      if (ext.keepAttachments.length > 0 && options.accessToken) {
        for (let idx = 0; idx < ext.keepAttachments.length; idx++) {
          const att = ext.keepAttachments[idx];
          const preferredMime = att.mimeTypes[0] || 'image/jpeg';
          try {
            const downloaded = await downloadKeepAttachment(
              options.accessToken,
              att.name,
              preferredMime
            );
            const kind = classifyMimeKind(downloaded.mimeType);
            const extSuffix = downloaded.mimeType.split('/')[1] || 'bin';
            const saved = await adapter.saveMedia({
              userId,
              noteId: localNoteId,
              kind,
              filename: `keep_${idx + 1}.${extSuffix}`,
              mimeType: downloaded.mimeType,
              data: downloaded.data,
            });
            if (kind === 'audio') audioUris.push(saved.url);
            else imageUris.push(saved.url);
          } catch (attErr: any) {
            failures.push({
              externalName: ext.externalName,
              title: ext.title || 'Untitled',
              error: `Attachment skipped (${att.name}): ${attErr?.message || 'Download error'}`,
            });
          }
        }
      }

      // Save inline Takeout attachments
      for (const att of ext.inlineAttachments) {
        try {
          const saved = await adapter.saveMedia({
            userId,
            noteId: localNoteId,
            kind: att.kind,
            filename: att.filename,
            mimeType: att.mimeType,
            data: att.data,
          });
          if (att.kind === 'audio') audioUris.push(saved.url);
          else if (att.kind === 'drawing') drawingUris.push(saved.url);
          else imageUris.push(saved.url);
        } catch (attErr: any) {
          failures.push({
            externalName: ext.externalName,
            title: ext.title || 'Untitled',
            error: `Takeout attachment skipped (${att.filename}): ${attErr?.message || 'Save error'}`,
          });
        }
      }

      const contentHash = await computeNoteContentHash({
        title: ext.title,
        content: ext.content,
        checklist: ext.checklist,
        color: ext.color,
        isPinned: ext.isPinned,
        isArchived: ext.isArchived,
        isInTrash: ext.isInTrash,
        labels: ext.labels,
      });

      const localNote: StoredNoteRecord = {
        id: localNoteId,
        userId,
        title: ext.title,
        content: ext.content,
        color: ext.color,
        isPinned: ext.isPinned,
        isArchived: ext.isArchived,
        isInTrash: ext.isInTrash,
        trashDeletedAt: ext.isInTrash ? ext.updatedAt : null,
        labels: ext.labels,
        checklist: ext.checklist,
        imageUris,
        drawingUris,
        audioUris,
        reminderTime: null,
        contentHash,
        source: options.source === 'google_keep_api' ? 'google_keep' : 'takeout',
        createdAt: ext.createdAt,
        updatedAt: ext.updatedAt,
      };

      await adapter.upsertNote(localNote);
      await adapter.upsertMapping({
        id: randomUuid(),
        userId,
        localNoteId,
        externalKeepName: ext.externalName,
        sourceType: ext.sourceType,
        lastLocalHash: contentHash,
        lastRemoteHash: ext.contentHash,
        lastLocalUpdatedAt: localNote.updatedAt,
        lastRemoteUpdatedAt: ext.updatedAt,
        lastSyncedAt: Date.now(),
        syncState: 'synced',
      });

      noteByHash.set(contentHash, localNote);
      importedNotes.push(localNote);
    } catch (err: any) {
      failures.push({
        externalName: ext.externalName,
        title: ext.title || 'Untitled note',
        error: err?.message || 'Import error',
      });
    }
  }

  const now = Date.now();
  const history: ImportHistoryRecord = {
    id: randomUuid(),
    userId,
    source: options.source,
    filename: options.filename || (options.source === 'google_keep_api' ? 'Google Keep API' : 'Takeout Backup'),
    totalFound: candidates.length,
    importedCount: importedNotes.length,
    skippedDuplicates,
    failedCount: failures.length,
    failures,
    createdAt: now,
  };
  await adapter.addImportHistory(history);

  await adapter.addSyncLog({
    id: randomUuid(),
    userId,
    direction: 'keep_to_app',
    action: options.source === 'google_keep_api' ? 'keep_import' : 'takeout_import',
    status: failures.length === 0 ? 'success' : importedNotes.length > 0 ? 'partial' : 'error',
    notesProcessed: candidates.length,
    notesImported: importedNotes.length,
    notesPushed: 0,
    conflictsDetected: 0,
    failuresCount: failures.length,
    details: { skippedDuplicates, failures: failures.slice(0, 10) },
    startedAt: now,
    finishedAt: Date.now(),
  });

  return {
    importedNotes,
    skippedDuplicates,
    failures,
    history,
  };
}

export async function runTwoWaySync(
  adapter: StorageAdapter,
  userId: string,
  options: {
    accessToken?: string;
    direction?: SyncDirection;
    allowKeepMutations?: boolean;
  }
): Promise<{
  log: SyncLogRecord;
  updatedLocalNotes: StoredNoteRecord[];
  conflictsCreated: ConflictRecord[];
  connection: GoogleConnectionRecord | null;
}> {
  const startedAt = Date.now();
  const conn = await adapter.getConnection(userId);
  const direction: SyncDirection = options.direction || conn?.syncDirection || 'both';
  const updatedLocalNotes: StoredNoteRecord[] = [];
  const conflictsCreated: ConflictRecord[] = [];
  const failures: Array<{ noteId: string; error: string }> = [];

  let notesProcessed = 0;
  let notesImported = 0;
  let notesPushed = 0;

  if (!options.accessToken) {
    const log: SyncLogRecord = {
      id: randomUuid(),
      userId,
      direction,
      action: 'manual_sync',
      status: 'error',
      notesProcessed: 0,
      notesImported: 0,
      notesPushed: 0,
      conflictsDetected: 0,
      failuresCount: 1,
      details: { error: 'Google Keep session expired or not connected. Connect Google Keep first.' },
      startedAt,
      finishedAt: Date.now(),
    };
    await adapter.addSyncLog(log);
    return { log, updatedLocalNotes, conflictsCreated, connection: conn };
  }

  // Direction A: Google Keep -> Tonygists Keep
  if (direction === 'both' || direction === 'keep_to_app') {
    try {
      const remoteNotes = await listAllKeepNotes(options.accessToken);
      notesProcessed += remoteNotes.length;

      const localNotes = await adapter.listNotes(userId);
      const localById = new Map(localNotes.map((n) => [n.id, n]));
      const mappings = await adapter.listMappings(userId);
      const mapByExternal = new Map(mappings.map((m) => [m.externalKeepName, m]));

      for (const remote of remoteNotes) {
        const mapping = mapByExternal.get(remote.externalName);
        if (!mapping) {
          // Brand new Keep note -> import cleanly
          const res = await importExternalNotes(adapter, userId, [remote], {
            source: 'google_keep_api',
            accessToken: options.accessToken,
          });
          if (res.importedNotes.length > 0) {
            notesImported += res.importedNotes.length;
            updatedLocalNotes.push(...res.importedNotes);
          }
          continue;
        }

        const localNote = localById.get(mapping.localNoteId);
        if (!localNote) {
          // Mapping points to removed local note; recreate unless remote is trashed
          if (!remote.isInTrash) {
            const recreated: StoredNoteRecord = {
              id: mapping.localNoteId,
              userId,
              title: remote.title,
              content: remote.content,
              color: remote.color,
              isPinned: remote.isPinned,
              isArchived: remote.isArchived,
              isInTrash: remote.isInTrash,
              trashDeletedAt: null,
              labels: remote.labels,
              checklist: remote.checklist,
              imageUris: [],
              drawingUris: [],
              audioUris: [],
              reminderTime: null,
              contentHash: remote.contentHash,
              source: 'google_keep',
              createdAt: remote.createdAt,
              updatedAt: remote.updatedAt,
            };
            await adapter.upsertNote(recreated);
            await adapter.upsertMapping({
              ...mapping,
              lastLocalHash: remote.contentHash,
              lastRemoteHash: remote.contentHash,
              lastLocalUpdatedAt: recreated.updatedAt,
              lastRemoteUpdatedAt: remote.updatedAt,
              lastSyncedAt: Date.now(),
              syncState: 'synced',
            });
            notesImported += 1;
            updatedLocalNotes.push(recreated);
          }
          continue;
        }

        const currentLocalHash =
          localNote.contentHash || (await computeNoteContentHash(localNote));
        const remoteChanged = remote.contentHash !== mapping.lastRemoteHash;
        const localChanged = currentLocalHash !== mapping.lastLocalHash;

        if (!remoteChanged) {
          continue; // Keep side unchanged
        }

        if (!localChanged) {
          // Safe fast-forward Keep -> Tonygists Keep (no loop because local hash matches remote hash)
          const merged: StoredNoteRecord = {
            ...localNote,
            title: remote.title,
            content: remote.content,
            checklist: remote.checklist,
            isInTrash: remote.isInTrash,
            trashDeletedAt: remote.isInTrash ? remote.updatedAt : null,
            contentHash: remote.contentHash,
            updatedAt: Math.max(remote.updatedAt, Date.now()),
          };
          await adapter.upsertNote(merged);
          await adapter.upsertMapping({
            ...mapping,
            lastLocalHash: remote.contentHash,
            lastRemoteHash: remote.contentHash,
            lastLocalUpdatedAt: merged.updatedAt,
            lastRemoteUpdatedAt: remote.updatedAt,
            lastSyncedAt: Date.now(),
            syncState: 'synced',
          });
          notesImported += 1;
          updatedLocalNotes.push(merged);
        } else if (currentLocalHash !== remote.contentHash) {
          // Both sides changed independently -> Conflict Record (never overwrite!)
          const conflict: ConflictRecord = {
            id: randomUuid(),
            userId,
            localNoteId: localNote.id,
            externalKeepName: remote.externalName,
            title: remote.title || localNote.title || 'Untitled note',
            localSnapshot: localNote,
            remoteSnapshot: remote,
            localUpdatedAt: localNote.updatedAt,
            remoteUpdatedAt: remote.updatedAt,
            status: 'unresolved',
            resolutionNote: '',
            resolvedAt: null,
            createdAt: Date.now(),
          };
          await adapter.addConflict(conflict);
          await adapter.upsertMapping({
            ...mapping,
            syncState: 'conflict',
          });
          conflictsCreated.push(conflict);
        }
      }
    } catch (err: any) {
      failures.push({ noteId: 'keep_to_app', error: err?.message || 'Keep fetch error' });
    }
  }

  // Direction B: Tonygists Keep -> Google Keep (where supported by official Google Keep API v1)
  if (direction === 'both' || direction === 'app_to_keep') {
    if (options.allowKeepMutations) {
      const now = Date.now();
      const pending = await adapter.listPendingQueue(userId, now);
      const localNotes = await adapter.listNotes(userId);
      const localById = new Map(localNotes.map((n) => [n.id, n]));
      const mappings = await adapter.listMappings(userId);
      const mapByLocal = new Map(mappings.map((m) => [m.localNoteId, m]));

      // Also detect unmapped local notes created inside the app if queue was missed
      for (const localNote of localNotes) {
        if (localNote.isInTrash) continue;
        if (!mapByLocal.has(localNote.id) && !pending.some((q) => q.localNoteId === localNote.id)) {
          pending.push({
            id: randomUuid(),
            userId,
            localNoteId: localNote.id,
            externalKeepName: '',
            direction: 'app_to_keep',
            operation: 'upsert',
            payloadJson: JSON.stringify({ title: localNote.title }),
            attempts: 0,
            maxAttempts: 5,
            nextRetryAt: 0,
            status: 'pending',
            lastError: '',
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      for (const item of pending) {
        notesProcessed += 1;
        const localNote = localById.get(item.localNoteId);
        const mapping = mapByLocal.get(item.localNoteId);

        try {
          if (item.operation === 'delete' || localNote?.isInTrash) {
            if (mapping && mapping.sourceType === 'keep_api') {
              await deleteKeepNote(options.accessToken, mapping.externalKeepName);
              notesPushed += 1;
              await adapter.upsertMapping({
                ...mapping,
                lastSyncedAt: Date.now(),
                syncState: 'deleted_remote',
              });
            }
            await adapter.updateQueueItem({
              ...item,
              status: 'completed',
              updatedAt: Date.now(),
            });
            continue;
          }

          if (!localNote) {
            await adapter.updateQueueItem({ ...item, status: 'completed', updatedAt: Date.now() });
            continue;
          }

          const currentHash =
            localNote.contentHash || (await computeNoteContentHash(localNote));

          if (!mapping) {
            // New note created in Tonygists Keep -> create in Google Keep via POST /v1/notes
            const createdKeep = await createKeepNote(options.accessToken, localNote);
            await adapter.upsertMapping({
              id: randomUuid(),
              userId,
              localNoteId: localNote.id,
              externalKeepName: createdKeep.externalName,
              sourceType: 'keep_api',
              lastLocalHash: currentHash,
              lastRemoteHash: createdKeep.contentHash,
              lastLocalUpdatedAt: localNote.updatedAt,
              lastRemoteUpdatedAt: createdKeep.updatedAt,
              lastSyncedAt: Date.now(),
              syncState: 'synced',
            });
            notesPushed += 1;
            await adapter.updateQueueItem({
              ...item,
              externalKeepName: createdKeep.externalName,
              status: 'completed',
              updatedAt: Date.now(),
            });
          } else if (currentHash !== mapping.lastLocalHash) {
            // Official Google Keep API v1 does not expose notes.patch; handle via replace ONLY if explicitly queued as replace
            if (item.operation === 'replace' && mapping.sourceType === 'keep_api') {
              await deleteKeepNote(options.accessToken, mapping.externalKeepName);
              const recreatedKeep = await createKeepNote(options.accessToken, localNote);
              await adapter.upsertMapping({
                ...mapping,
                externalKeepName: recreatedKeep.externalName,
                lastLocalHash: currentHash,
                lastRemoteHash: recreatedKeep.contentHash,
                lastLocalUpdatedAt: localNote.updatedAt,
                lastRemoteUpdatedAt: recreatedKeep.updatedAt,
                lastSyncedAt: Date.now(),
                syncState: 'synced',
              });
              notesPushed += 1;
              await adapter.updateQueueItem({
                ...item,
                externalKeepName: recreatedKeep.externalName,
                status: 'completed',
                updatedAt: Date.now(),
              });
            } else {
              await adapter.updateQueueItem({
                ...item,
                status: 'failed',
                lastError:
                  'Google Keep API v1 only supports creating and deleting notes (no PATCH update endpoint). Use Replace in Conflict/Sync view if you want to recreate remotely.',
                updatedAt: Date.now(),
              });
            }
          } else {
            await adapter.updateQueueItem({ ...item, status: 'completed', updatedAt: Date.now() });
          }
        } catch (err: any) {
          const attempts = item.attempts + 1;
          const backoffMs = Math.min(60 * 60 * 1000, Math.pow(2, attempts) * 30_000);
          const msg = err?.message || 'Push sync failed';
          failures.push({ noteId: item.localNoteId, error: msg });
          await adapter.updateQueueItem({
            ...item,
            attempts,
            nextRetryAt: Date.now() + backoffMs,
            status: attempts >= item.maxAttempts ? 'failed' : 'pending',
            lastError: msg,
            updatedAt: Date.now(),
          });
        }
      }
    }
  }

  const finishedAt = Date.now();
  const pendingCount = await adapter.countPendingQueue(userId);
  if (conn) {
    conn.lastSyncAt = finishedAt;
    conn.pendingChangesCount = pendingCount;
    conn.lastError = failures[0]?.error || '';
    conn.updatedAt = finishedAt;
    await adapter.saveConnection(conn);
  }

  const log: SyncLogRecord = {
    id: randomUuid(),
    userId,
    direction,
    action: 'two_way_sync',
    status: failures.length === 0 ? 'success' : notesImported + notesPushed > 0 ? 'partial' : 'error',
    notesProcessed,
    notesImported,
    notesPushed,
    conflictsDetected: conflictsCreated.length,
    failuresCount: failures.length,
    details: { failures: failures.slice(0, 10) },
    startedAt,
    finishedAt,
  };
  await adapter.addSyncLog(log);

  return {
    log,
    updatedLocalNotes,
    conflictsCreated,
    connection: conn,
  };
}

export async function resolveSyncConflict(
  adapter: StorageAdapter,
  userId: string,
  conflictId: string,
  choice: 'local' | 'keep' | 'both'
): Promise<{
  conflict: ConflictRecord;
  affectedNotes: StoredNoteRecord[];
}> {
  const conflict = await adapter.getConflict(userId, conflictId);
  if (!conflict) {
    throw new Error('Conflict record not found');
  }

  const now = Date.now();
  const affectedNotes: StoredNoteRecord[] = [];
  const mapping = await adapter.getMappingByLocal(userId, conflict.localNoteId);

  if (choice === 'local') {
    const localNote = conflict.localSnapshot;
    const hash = await computeNoteContentHash(localNote);
    await adapter.upsertNote({ ...localNote, contentHash: hash, updatedAt: now });
    affectedNotes.push({ ...localNote, contentHash: hash, updatedAt: now });
    if (mapping) {
      await adapter.upsertMapping({
        ...mapping,
        lastLocalHash: hash,
        lastRemoteHash: conflict.remoteSnapshot.contentHash,
        lastSyncedAt: now,
        syncState: 'synced',
      });
    }
    conflict.status = 'resolved_local';
    conflict.resolutionNote = 'Kept Tonygists Keep version';
  } else if (choice === 'keep') {
    const remote = conflict.remoteSnapshot;
    const updated: StoredNoteRecord = {
      ...conflict.localSnapshot,
      title: remote.title,
      content: remote.content,
      checklist: remote.checklist,
      isInTrash: remote.isInTrash,
      trashDeletedAt: remote.isInTrash ? now : null,
      contentHash: remote.contentHash,
      updatedAt: now,
    };
    await adapter.upsertNote(updated);
    affectedNotes.push(updated);
    if (mapping) {
      await adapter.upsertMapping({
        ...mapping,
        lastLocalHash: remote.contentHash,
        lastRemoteHash: remote.contentHash,
        lastLocalUpdatedAt: now,
        lastRemoteUpdatedAt: remote.updatedAt,
        lastSyncedAt: now,
        syncState: 'synced',
      });
    }
    conflict.status = 'resolved_keep';
    conflict.resolutionNote = 'Applied Google Keep version';
  } else {
    // Keep both copies: preserve local note and save Google Keep version as a separate note
    const remote = conflict.remoteSnapshot;
    const copyId = randomUuid();
    const copyNote: StoredNoteRecord = {
      ...conflict.localSnapshot,
      id: copyId,
      title: remote.title ? `${remote.title} (Google Keep Copy)` : 'Google Keep Copy',
      content: remote.content,
      checklist: remote.checklist,
      isInTrash: remote.isInTrash,
      trashDeletedAt: remote.isInTrash ? now : null,
      contentHash: remote.contentHash,
      source: 'google_keep',
      createdAt: remote.createdAt,
      updatedAt: now,
    };
    await adapter.upsertNote(copyNote);
    affectedNotes.push(conflict.localSnapshot, copyNote);
    if (mapping) {
      await adapter.upsertMapping({
        ...mapping,
        lastRemoteHash: remote.contentHash,
        lastSyncedAt: now,
        syncState: 'synced',
      });
    }
    conflict.status = 'resolved_both';
    conflict.resolutionNote = 'Preserved both Tonygists Keep and Google Keep versions as separate notes';
  }

  conflict.resolvedAt = now;
  await adapter.updateConflict(conflict);

  await adapter.addSyncLog({
    id: randomUuid(),
    userId,
    direction: 'conflict_resolution',
    action: conflict.status,
    status: 'success',
    notesProcessed: 1,
    notesImported: choice === 'keep' || choice === 'both' ? 1 : 0,
    notesPushed: 0,
    conflictsDetected: 0,
    failuresCount: 0,
    details: { conflictId, noteId: conflict.localNoteId, resolution: conflict.resolutionNote },
    startedAt: now,
    finishedAt: Date.now(),
  });

  return { conflict, affectedNotes };
}
