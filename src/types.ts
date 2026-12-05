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

export type AttachmentSyncStatus = 'uploading' | 'synced' | 'pending' | 'failed';

export interface AttachmentMetadata {
  id: string;
  userId: string;
  noteId: string;
  kind: 'image' | 'drawing' | 'audio';
  originalFilename: string;
  r2ObjectKey: string;
  mimeType: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  syncStatus: AttachmentSyncStatus;
  sourcePlatform: 'android' | 'web';
  isInTrash: boolean;
  url: string;
  publicUrl?: string;
  fallbackUrl?: string;
  relativeUrl?: string;
  thumbnailUrl: string;
  createdAt: number;
  updatedAt: number;
}

export interface PendingUploadRecord {
  id: string;
  noteId: string;
  kind: 'image' | 'drawing' | 'audio';
  filename: string;
  mimeType: string;
  base64Data: string;
  thumbnailBase64?: string;
  width?: number | null;
  height?: number | null;
  status: 'pending' | 'uploading' | 'failed';
  progressPercent?: number;
  error?: string;
  createdAt: number;
}

export interface CleanupAuditResult {
  auditId: string;
  noteId: string;
  expectedCount: number;
  deletedCount: number;
  failedCount: number;
  verifiedClean: boolean;
  failures: Array<{ r2ObjectKey: string; error: string }>;
}

export type SyncStatusState = 'synced' | 'saving' | 'offline' | 'error';

export interface NoteTombstone {
  noteId: string;
  userId: string;
  deletedAt: number;
  deletedByPlatform: 'android' | 'web';
  externalKeepId?: string;
  noteUpdatedAt?: number;
}

export interface KeepTombstone {
  externalKeepId: string;
  noteId: string;
  userId: string;
  deletedAt: number;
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
  isStarred?: boolean;
  isArchived: boolean;
  isInTrash: boolean;
  trashDeletedAt: number | null; // epoch ms (converted from Firestore Timestamp)
  deletedAt?: number | null;
  isPermanentlyDeleted?: boolean;
  syncVersion?: number;
  labels: string[];
  checklist: ChecklistItem[];
  imageUris: string[];
  drawingUris: string[];
  audioUris: string[];
  reminderTime: number | null; // epoch ms
  createdAt: number;
  updatedAt: number;
  sourcePlatform?: 'android' | 'web';
  importSource?: 'google_keep';
  externalKeepId?: string;
  importedAt?: number;
  lastSyncedAt?: number;
  importedFromEmail?: string;
  importedMethod?: 'google_keep_api' | 'google_takeout';
  hasPendingWrites?: boolean;
  isDraft?: boolean;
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

export interface SubscriptionDetails {
  status: string;
  planCode: string;
  subscriptionCode: string;
  amountKobo: number;
  currency: string;
  startDate: number | null;
  expirationDate: number | null;
  nextBillingDate: number | null;
  paymentReference: string;
}

export interface EntitlementState {
  tier: 'admin' | 'premium' | 'free';
  hasPremiumAccess: boolean;
  isAdmin?: boolean;
  isAdminEmail?: boolean;
  isAdminPinSession?: boolean;
  label: string;
  currentPeriodEndMs: number | null;
  subscription?: SubscriptionDetails | null;
  monthlyPriceNgn?: number;
  currency?: string;
  paystackPublicKey?: string;
  paystackConfigured?: boolean;
  r2Configured?: boolean;
  r2PublicUrl?: string;
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'error';

export interface PublicAndroidAppConfig {
  appName: string;
  appVersion: string;
  versionCode: number;
  fileSizeBytes: number;
  releaseDate: string;
  releaseNotes: string;
  downloadSource: 'url' | 'apk';
  downloadEndpoint: string;
  buttonText: string;
  updatedAt: number;
}

export interface AdminAndroidAppConfig {
  appName: string;
  appVersion: string;
  versionCode: number;
  fileSizeBytes: number;
  releaseDate: string;
  releaseNotes: string;
  downloadSource: 'url' | 'apk';
  downloadUrl: string;
  apkFilename: string;
  hasUploadedApk: boolean;
  buttonText: string;
  isActive: boolean;
  uploadedAt: number | null;
  updatedAt: number;
}

export interface AndroidAppRelease {
  id: string;
  appVersion: string;
  versionCode: number;
  fileSizeBytes: number;
  downloadSource: 'url' | 'apk';
  apkFilename: string;
  downloadUrl: string;
  releaseNotes: string;
  isActive: boolean;
  createdAt: number;
}

export interface AndroidDownloadAnalytics {
  totalDownloads: number;
  downloadsToday: number;
  downloadsThisWeek: number;
  downloadsThisMonth: number;
  activeVersion: string | null;
  fileSizeBytes: number;
  lastUploadAt: number | null;
  statusLabel: string;
}

export type SyncDirection = 'both' | 'keep_to_app' | 'app_to_keep';

export interface GoogleConnectionStatus {
  connected: boolean;
  googleEmail?: string;
  eligibilityStatus: 'eligible' | 'ineligible' | 'ineligible_personal' | 'unknown';
  eligibilityReason?: string;
  autoSyncEnabled: boolean;
  syncFrequencyMinutes: number;
  syncDirection: SyncDirection;
  pendingChangesCount: number;
  lastSyncAt?: number | null;
  lastSyncedAt?: number | null;
  lastError?: string | null;
}

export interface ImportInspectionItem {
  externalName: string;
  title: string;
  previewText: string;
  isChecklist: boolean;
  checklistCount: number;
  attachmentCount: number;
  alreadyImported: boolean;
}

export interface ImportInspectionSummary {
  totalFound: number;
  textNotes: number;
  checklistNotes: number;
  attachmentsCount: number;
  alreadyImportedCount: number;
  items: ImportInspectionItem[];
}

export interface ConflictRecord {
  id: string;
  title: string;
  externalKeepName: string;
  status: 'unresolved' | 'resolved';
  resolutionNote?: string;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  localSnapshot: { title?: string; content?: string; checklist?: ChecklistItem[] };
  remoteSnapshot: { title?: string; content?: string; checklist?: ChecklistItem[] };
}

export interface SyncLogRecord {
  id: string;
  action: string;
  direction: string;
  status: 'success' | 'partial' | 'failed';
  notesProcessed: number;
  notesImported: number;
  notesPushed: number;
  conflictsDetected: number;
  details?: { error?: string };
  startedAt: number;
}

export type KeepAttachmentStatus =
  | 'pending'
  | 'uploading'
  | 'retrying'
  | 'uploaded'
  | 'failed';

export interface KeepAttachmentProgressItem {
  id: string;
  noteId: string;
  externalKeepId: string;
  noteTitle: string;
  filename: string;
  kind: 'image' | 'drawing' | 'audio';
  mimeType: string;
  status: KeepAttachmentStatus;
  attempts: number;
  maxAttempts: number;
  uploadedUrl?: string;
  error?: string;
  updatedAt: number;
}

export interface FailedKeepAttachmentRepairRecord {
  id: string;
  uid: string;
  noteId: string;
  externalKeepId: string;
  noteTitle: string;
  filename: string;
  kind: 'image' | 'drawing' | 'audio';
  mimeType: string;
  apiAttachmentName?: string;
  uploadedUrl?: string;
  hasCachedPayload?: boolean;
  attempts: number;
  lastError: string;
  updatedAt: number;
}

export interface FailedNoteDiagnosticRecord {
  id: string;
  jobId: string;
  noteId: string;
  externalKeepId: string;
  noteTitle: string;
  reason: string;
  errorCode: string;
  errorResponse: string;
  attemptCount: number;
  canRetry: boolean;
  resolved?: boolean;
  lastAttemptedAt: number;
  accountEmail?: string;
  uid?: string;
}

export type KeepImportJobStatus =
  | 'running'
  | 'paused_offline'
  | 'interrupted'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface KeepImportJobRecord {
  id: string;
  userId: string;
  source: string;
  method: 'google_keep_api' | 'google_takeout';
  accountEmail: string;
  filename: string;
  reimportMode: 'skip_existing' | 'update_imported';
  status: KeepImportJobStatus;
  totalDiscovered: number;
  totalEligible: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  attachmentsTotal: number;
  attachmentsCompleted: number;
  attachmentsFailed: number;
  processedKeepIds: string[];
  failedRecords: FailedNoteDiagnosticRecord[];
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ImportHistoryRecord {
  id: string;
  source: string;
  method: 'google_keep_api' | 'google_takeout';
  accountEmail: string;
  filename: string;
  reimportMode: 'skip_existing' | 'update_imported';
  totalFound: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicates: number;
  failedCount: number;
  attachmentsTotal?: number;
  attachmentsCompleted?: number;
  attachmentsFailed?: number;
  status: 'completed' | 'interrupted' | 'partial' | 'failed';
  createdAt: number;
}

export interface HomepagePromotion {
  id: string;
  title: string;
  description: string;
  buttonText: string;
  downloadUrl: string;
  bannerImageUrl: string;
  badgeText: string;
  isActive: boolean;
  clicksCount: number;
  updatedBy?: string;
  updatedAt: number;
}

