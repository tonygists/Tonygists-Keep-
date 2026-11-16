export type EligibilityStatus =
  | 'disconnected'
  | 'eligible'
  | 'ineligible_personal'
  | 'scope_denied'
  | 'api_disabled'
  | 'unauthorized';

export type SyncDirection = 'both' | 'keep_to_app' | 'app_to_keep';

export interface ChecklistItemRecord {
  id: string;
  text: string;
  isChecked: boolean;
}

export interface StoredNoteRecord {
  id: string;
  userId: string;
  title: string;
  content: string;
  color: string;
  isPinned: boolean;
  isArchived: boolean;
  isInTrash: boolean;
  trashDeletedAt: number | null;
  labels: string[];
  checklist: ChecklistItemRecord[];
  imageUris: string[];
  drawingUris: string[];
  audioUris: string[];
  reminderTime: number | null;
  contentHash?: string;
  source?: 'app' | 'google_keep' | 'takeout';
  createdAt: number;
  updatedAt: number;
}

export interface KeepAttachmentMeta {
  name: string;
  mimeTypes: string[];
}

export interface NormalizedExternalNote {
  externalName: string; // e.g. "notes/123abc" or "takeout:..."
  sourceType: 'keep_api' | 'takeout';
  title: string;
  content: string;
  checklist: ChecklistItemRecord[];
  color: string;
  isPinned: boolean;
  isArchived: boolean;
  isInTrash: boolean;
  labels: string[];
  createdAt: number;
  updatedAt: number;
  keepAttachments: KeepAttachmentMeta[];
  inlineAttachments: Array<{
    filename: string;
    mimeType: string;
    kind: 'image' | 'drawing' | 'audio';
    data: Uint8Array;
  }>;
  contentHash: string;
}

export interface EligibilityResult {
  eligible: boolean;
  status: EligibilityStatus;
  reason: string;
  googleEmail: string;
  accountDomain: string;
  scopes: string[];
}

export interface GoogleConnectionRecord {
  id: string;
  userId: string;
  googleEmail: string;
  accountDomain: string;
  eligibilityStatus: EligibilityStatus;
  eligibilityReason: string;
  scopes: string[];
  autoSyncEnabled: boolean;
  syncFrequencyMinutes: number;
  syncDirection: SyncDirection;
  lastSyncAt: number | null;
  lastError: string;
  pendingChangesCount: number;
  connectedAt: number;
  updatedAt: number;
}

export interface KeepMappingRecord {
  id: string;
  userId: string;
  localNoteId: string;
  externalKeepName: string;
  sourceType: 'keep_api' | 'takeout';
  lastLocalHash: string;
  lastRemoteHash: string;
  lastLocalUpdatedAt: number;
  lastRemoteUpdatedAt: number;
  lastSyncedAt: number;
  syncState: string;
}

export interface SyncQueueRecord {
  id: string;
  userId: string;
  localNoteId: string;
  externalKeepName: string;
  direction: SyncDirection;
  operation: 'upsert' | 'delete' | 'replace';
  payloadJson: string;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: number;
  status: 'pending' | 'processing' | 'failed' | 'completed';
  lastError: string;
  createdAt: number;
  updatedAt: number;
}

export interface SyncLogRecord {
  id: string;
  userId: string;
  direction: string;
  action: string;
  status: 'success' | 'partial' | 'error';
  notesProcessed: number;
  notesImported: number;
  notesPushed: number;
  conflictsDetected: number;
  failuresCount: number;
  details: Record<string, any>;
  startedAt: number;
  finishedAt: number;
}

export interface ConflictRecord {
  id: string;
  userId: string;
  localNoteId: string;
  externalKeepName: string;
  title: string;
  localSnapshot: StoredNoteRecord;
  remoteSnapshot: NormalizedExternalNote;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  status: 'unresolved' | 'resolved_local' | 'resolved_keep' | 'resolved_both';
  resolutionNote: string;
  resolvedAt: number | null;
  createdAt: number;
}

export interface ImportHistoryRecord {
  id: string;
  userId: string;
  source: 'google_keep_api' | 'google_takeout';
  filename: string;
  totalFound: number;
  importedCount: number;
  skippedDuplicates: number;
  failedCount: number;
  failures: Array<{ externalName: string; title: string; error: string }>;
  createdAt: number;
}

export interface InspectionPreviewItem {
  externalName: string;
  title: string;
  isChecklist: boolean;
  previewText: string;
  checklistCount: number;
  attachmentCount: number;
  alreadyImported: boolean;
  localNoteId?: string;
  updatedAt: number;
}

export interface ImportInspectionSummary {
  totalFound: number;
  textNotes: number;
  checklistNotes: number;
  attachmentsCount: number;
  alreadyImportedCount: number;
  items: InspectionPreviewItem[];
}

export interface MediaSaveInput {
  userId: string;
  noteId: string;
  kind: 'image' | 'drawing' | 'audio';
  filename: string;
  mimeType: string;
  data: Uint8Array;
}

export interface StorageAdapter {
  upsertUser(identity: {
    uid: string;
    email: string;
    name: string;
    avatarUrl: string;
    authProvider?: string;
  }): Promise<void>;

  getConnection(userId: string): Promise<GoogleConnectionRecord | null>;
  saveConnection(conn: GoogleConnectionRecord): Promise<void>;
  deleteConnection(userId: string): Promise<void>;

  listNotes(userId: string): Promise<StoredNoteRecord[]>;
  getNote(userId: string, noteId: string): Promise<StoredNoteRecord | null>;
  upsertNote(note: StoredNoteRecord): Promise<void>;
  deleteNote(userId: string, noteId: string): Promise<void>;

  listMappings(userId: string): Promise<KeepMappingRecord[]>;
  getMappingByExternal(userId: string, externalKeepName: string): Promise<KeepMappingRecord | null>;
  getMappingByLocal(userId: string, localNoteId: string): Promise<KeepMappingRecord | null>;
  upsertMapping(mapping: KeepMappingRecord): Promise<void>;

  enqueueSync(item: SyncQueueRecord): Promise<void>;
  listPendingQueue(userId: string, now?: number): Promise<SyncQueueRecord[]>;
  listAllPendingUsers(): Promise<string[]>;
  updateQueueItem(item: SyncQueueRecord): Promise<void>;
  countPendingQueue(userId: string): Promise<number>;

  addSyncLog(log: SyncLogRecord): Promise<void>;
  listSyncLogs(userId: string, limit?: number): Promise<SyncLogRecord[]>;

  addConflict(conflict: ConflictRecord): Promise<void>;
  listConflicts(userId: string, includeResolved?: boolean): Promise<ConflictRecord[]>;
  getConflict(userId: string, conflictId: string): Promise<ConflictRecord | null>;
  updateConflict(conflict: ConflictRecord): Promise<void>;

  addImportHistory(record: ImportHistoryRecord): Promise<void>;
  listImportHistory(userId: string, limit?: number): Promise<ImportHistoryRecord[]>;

  saveMedia(input: MediaSaveInput): Promise<{ id: string; url: string; sizeBytes: number }>;
}
