export type NoteType = 'text' | 'list' | 'image' | 'drawing' | 'audio';

export type NavSection =
  | 'notes'
  | 'reminders'
  | 'archive'
  | 'trash'
  | 'label';

export type SearchTypeFilter =
  | 'all'
  | 'text'
  | 'image'
  | 'audio'
  | 'list'
  | 'reminders'
  | 'archived';

export interface ChecklistItem {
  id: string;
  text: string;
  isChecked: boolean;
}

export interface ShareInfo {
  noteId: string;
  shareToken: string;
  accessMode: 'restricted' | 'link_readonly' | 'link_edit';
  allowedEmails: string[];
  isRevoked: boolean;
  updatedAt: number;
}

/**
 * Mirrors com.example.model.Note in the Tonygists Keep Android application.
 */
export interface Note {
  id: string;
  userId: string;
  title: string;
  content: string;
  color: string; // Hex color e.g. "#FFFFFF", "#F28B82"
  isPinned: boolean;
  isArchived: boolean;
  isInTrash: boolean;
  trashDeletedAt: number | null; // epoch ms (converted from Firestore Timestamp)
  labels: string[];
  checklist: ChecklistItem[];
  imageUris: string[];
  drawingUris: string[];
  audioUris: string[];
  reminderTime: number | null; // epoch ms
  createdAt: number;
  updatedAt: number;
  hasPendingWrites?: boolean;
}

export interface UserPreferences {
  uid: string;
  email: string;
  name: string;
  avatarUrl: string;
  theme: 'light' | 'dark' | 'system';
  defaultView: 'grid' | 'list';
  notificationsEnabled: boolean;
  trashRetentionPeriod: string;
  customLabels: string[];
  updatedAt: number;
}

export interface EntitlementState {
  tier: 'admin' | 'premium' | 'free';
  hasPremiumAccess: boolean;
  label: string;
  currentPeriodEndMs: number | null;
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'error';

export type EligibilityStatus =
  | 'disconnected'
  | 'eligible'
  | 'ineligible_personal'
  | 'scope_denied'
  | 'api_disabled'
  | 'unauthorized';

export type SyncDirection = 'both' | 'keep_to_app' | 'app_to_keep';

export interface GoogleConnectionStatus {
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

export interface EligibilityResult {
  eligible: boolean;
  status: EligibilityStatus;
  reason: string;
  googleEmail: string;
  accountDomain: string;
  scopes: string[];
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

export interface ConflictRecord {
  id: string;
  userId: string;
  localNoteId: string;
  externalKeepName: string;
  title: string;
  localSnapshot: Note;
  remoteSnapshot: {
    externalName: string;
    title: string;
    content: string;
    checklist: ChecklistItem[];
    isInTrash: boolean;
    updatedAt: number;
  };
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  status: 'unresolved' | 'resolved_local' | 'resolved_keep' | 'resolved_both';
  resolutionNote: string;
  resolvedAt: number | null;
  createdAt: number;
}
