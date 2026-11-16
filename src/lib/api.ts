import type {
  ConflictRecord,
  EligibilityResult,
  GoogleConnectionStatus,
  ImportHistoryRecord,
  ImportInspectionSummary,
  Note,
  ShareInfo,
  SyncDirection,
  SyncLogRecord,
  UserPreferences,
} from '../types';
import { getFirebaseIdToken } from './firebase';
import { getInMemoryKeepToken } from './keepAuth';

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = await getFirebaseIdToken();
  const keepToken = getInMemoryKeepToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (keepToken && !headers['x-google-keep-token']) {
    headers['x-google-keep-token'] = keepToken;
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data as T;
}

export const api = {
  getPreferences() {
    return apiFetch<{ preferences: UserPreferences; storageBytes: number }>('/api/preferences');
  },

  updatePreferences(
    patch: Partial<
      Pick<
        UserPreferences,
        'theme' | 'defaultView' | 'notificationsEnabled' | 'trashRetentionPeriod' | 'customLabels'
      >
    >
  ) {
    return apiFetch<{ preferences: UserPreferences }>('/api/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  uploadMedia(payload: {
    noteId: string;
    kind: 'image' | 'drawing' | 'audio';
    filename: string;
    mimeType: string;
    base64Data: string;
  }) {
    return apiFetch<{
      id: string;
      url: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
    }>('/api/media', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteMedia(url: string) {
    return apiFetch<{ ok: boolean }>('/api/media', {
      method: 'DELETE',
      body: JSON.stringify({ url }),
    });
  },

  getMyShares() {
    return apiFetch<{ shares: ShareInfo[] }>('/api/shared/by-owner');
  },

  shareNote(payload: {
    noteId: string;
    accessMode: 'restricted' | 'link_readonly' | 'link_edit';
    allowedEmails: string[];
    noteSnapshot: Note;
  }) {
    return apiFetch<{ shareInfo: ShareInfo }>('/api/shared', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  revokeShare(noteId: string) {
    return apiFetch<{ ok: boolean }>(`/api/shared/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    });
  },

  getSharedNote(token: string) {
    return apiFetch<{
      note: Note;
      canEdit: boolean;
      accessMode: string;
      ownerName: string;
    }>(`/api/shared/${encodeURIComponent(token)}`);
  },

  updateSharedNote(token: string, payload: any) {
    return apiFetch<{ note: Note }>(`/api/shared/${encodeURIComponent(token)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  translateNote(payload: {
    title: string;
    content: string;
    checklistItems: string[];
    targetLanguage: string;
  }) {
    return apiFetch<{ title: string; content: string; checklistItems: string[] }>(
      '/api/translate',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  // ==========================================
  // GOOGLE KEEP CONNECTION, IMPORT, SYNC & TAKEOUT
  // ==========================================
  getKeepStatus() {
    return apiFetch<{
      connection: GoogleConnectionStatus | null;
      unresolvedConflictsCount: number;
      mappedNotesCount: number;
    }>('/api/keep/status');
  },

  connectKeep(googleAccessToken: string) {
    return apiFetch<{
      connection: GoogleConnectionStatus;
      eligibility: EligibilityResult;
    }>('/api/keep/connect', {
      method: 'POST',
      headers: { 'x-google-keep-token': googleAccessToken },
      body: JSON.stringify({ googleAccessToken }),
    });
  },

  disconnectKeep() {
    return apiFetch<{ ok: boolean }>('/api/keep/disconnect', {
      method: 'POST',
    });
  },

  updateKeepSettings(patch: {
    autoSyncEnabled?: boolean;
    syncFrequencyMinutes?: number;
    syncDirection?: SyncDirection;
  }) {
    return apiFetch<{ connection: GoogleConnectionStatus }>('/api/keep/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  inspectKeepNotes(googleAccessToken?: string) {
    return apiFetch<{ summary: ImportInspectionSummary }>('/api/keep/inspect', {
      method: 'POST',
      headers: googleAccessToken ? { 'x-google-keep-token': googleAccessToken } : undefined,
      body: JSON.stringify({ googleAccessToken }),
    });
  },

  importKeepNotes(payload: {
    googleAccessToken?: string;
    selectedExternalNames?: string[];
  }) {
    return apiFetch<{
      importedNotes: Note[];
      skippedDuplicates: number;
      failures: Array<{ externalName: string; title: string; error: string }>;
      history: ImportHistoryRecord;
    }>('/api/keep/import', {
      method: 'POST',
      headers: payload.googleAccessToken
        ? { 'x-google-keep-token': payload.googleAccessToken }
        : undefined,
      body: JSON.stringify(payload),
    });
  },

  syncKeepNow(payload: {
    googleAccessToken?: string;
    direction?: SyncDirection;
    confirmMutations?: boolean;
  }) {
    return apiFetch<{
      log: SyncLogRecord;
      updatedLocalNotes: Note[];
      conflictsCreated: ConflictRecord[];
      connection: GoogleConnectionStatus | null;
    }>('/api/keep/sync', {
      method: 'POST',
      headers: payload.googleAccessToken
        ? { 'x-google-keep-token': payload.googleAccessToken }
        : undefined,
      body: JSON.stringify(payload),
    });
  },

  queueLocalSyncChange(note: Note, operation: 'upsert' | 'delete' | 'replace' = 'upsert') {
    return apiFetch<{ ok: boolean; pendingChangesCount: number }>('/api/keep/queue-local-change', {
      method: 'POST',
      body: JSON.stringify({ note, operation }),
    });
  },

  getKeepLogs() {
    return apiFetch<{
      syncLogs: SyncLogRecord[];
      importHistory: ImportHistoryRecord[];
    }>('/api/keep/logs');
  },

  getKeepConflicts() {
    return apiFetch<{ conflicts: ConflictRecord[] }>('/api/keep/conflicts');
  },

  resolveKeepConflict(conflictId: string, choice: 'local' | 'keep' | 'both') {
    return apiFetch<{ conflict: ConflictRecord; affectedNotes: Note[] }>(
      `/api/keep/conflicts/${encodeURIComponent(conflictId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ choice }),
      }
    );
  },

  previewTakeoutBackup(filename: string, base64Data: string) {
    return apiFetch<{
      summary: ImportInspectionSummary;
      parseErrors: Array<{ file: string; error: string }>;
    }>('/api/takeout/preview', {
      method: 'POST',
      body: JSON.stringify({ filename, base64Data }),
    });
  },

  importTakeoutBackup(
    filename: string,
    base64Data: string,
    selectedExternalNames?: string[]
  ) {
    return apiFetch<{
      importedNotes: Note[];
      skippedDuplicates: number;
      failures: Array<{ externalName: string; title: string; error: string }>;
      history: ImportHistoryRecord;
      parseErrors: Array<{ file: string; error: string }>;
    }>('/api/takeout/import', {
      method: 'POST',
      body: JSON.stringify({ filename, base64Data, selectedExternalNames }),
    });
  },
};

export async function compressImageFile(
  file: File,
  maxWidth = 1600,
  quality = 0.84
): Promise<{ base64: string; mimeType: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const dataUrl = canvas.toDataURL(outMime, quality);
        resolve({ base64: dataUrl, mimeType: outMime, width, height });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read audio/file blob'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}

export function isCloudHttpUri(uri: string): boolean {
  return uri.startsWith('http://') || uri.startsWith('https://') || uri.startsWith('/api/media/');
}

export function isLocalDeviceUri(uri: string): boolean {
  return uri.startsWith('file://') || uri.startsWith('content://');
}
