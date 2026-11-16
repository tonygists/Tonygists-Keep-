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

export interface EntitlementState {
  tier: 'admin' | 'premium' | 'free';
  hasPremiumAccess: boolean;
  label: string;
  currentPeriodEndMs: number | null;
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
