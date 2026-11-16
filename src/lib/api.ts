import type {
  AdminAndroidAppConfig,
  AndroidAppRelease,
  AndroidDownloadAnalytics,
  AttachmentMetadata,
  CleanupAuditResult,
  ConflictRecord,
  GoogleConnectionStatus,
  ImportHistoryRecord,
  ImportInspectionSummary,
  Note,
  PublicAndroidAppConfig,
  ShareInfo,
  SyncDirection,
  SyncLogRecord,
  UserPreferences,
} from '../types';
import { getFirebaseIdToken } from './firebase';
import { cacheMediaDataUrl } from './mediaCache';

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = await getFirebaseIdToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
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

  // ---------- Cloud Attachments (R2 + D1 Metadata) ----------
  async uploadMedia(payload: {
    attachmentId?: string;
    noteId: string;
    kind: 'image' | 'drawing' | 'audio';
    filename: string;
    mimeType: string;
    base64Data: string;
    thumbnailBase64?: string;
    width?: number | null;
    height?: number | null;
    sourcePlatform?: 'web' | 'android';
  }) {
    const res = await apiFetch<{
      id: string;
      attachmentId: string;
      noteId: string;
      url: string;
      relativeUrl?: string;
      thumbnailUrl?: string;
      r2ObjectKey?: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      width?: number | null;
      height?: number | null;
      syncStatus?: string;
    }>('/api/attachments', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        sourcePlatform: payload.sourcePlatform || 'web',
      }),
    });
    const canonicalUrl = res.relativeUrl || res.url;
    await cacheMediaDataUrl(canonicalUrl, payload.base64Data, false);
    if (res.thumbnailUrl && payload.thumbnailBase64) {
      await cacheMediaDataUrl(res.thumbnailUrl, payload.thumbnailBase64, true);
    }
    return { ...res, url: canonicalUrl };
  },

  getNoteAttachments(noteId: string) {
    return apiFetch<{ attachments: AttachmentMetadata[] }>(
      `/api/notes/${encodeURIComponent(noteId)}/attachments`
    );
  },

  deleteAttachment(attachmentId: string) {
    return apiFetch<{ ok: boolean } & Partial<CleanupAuditResult>>(
      `/api/attachments/${encodeURIComponent(attachmentId)}`,
      { method: 'DELETE' }
    );
  },

  deleteMedia(url: string, noteId?: string) {
    return apiFetch<{ ok: boolean } & Partial<CleanupAuditResult>>('/api/media', {
      method: 'DELETE',
      body: JSON.stringify({ url, noteId }),
    });
  },

  // ---------- D1 Two-Way Notes Sync & Verified R2 Deletion ----------
  getCloudNotes(since = 0) {
    const qs = since > 0 ? `?since=${encodeURIComponent(String(since))}` : '';
    return apiFetch<{ notes: Note[]; serverTime: number }>(`/api/notes${qs}`);
  },

  upsertCloudNote(note: Partial<Note> & { id: string; sourcePlatform?: 'web' | 'android' }) {
    return apiFetch<{ note: Note }>(`/api/notes/${encodeURIComponent(note.id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...note,
        sourcePlatform: note.sourcePlatform || 'web',
      }),
    });
  },

  syncCloudNotes(notes: Array<Partial<Note> & { id: string }>, since = 0) {
    return apiFetch<{ notes: Note[]; serverTime: number }>('/api/notes/sync', {
      method: 'POST',
      body: JSON.stringify({ notes, since }),
    });
  },

  deleteNotePermanently(
    noteId: string,
    attachmentUrls: string[] = [],
    reason: 'note_deleted' | 'trash_expired' = 'note_deleted'
  ) {
    return apiFetch<{ ok: boolean; cleanup: CleanupAuditResult }>(
      `/api/notes/${encodeURIComponent(noteId)}`,
      {
        method: 'DELETE',
        body: JSON.stringify({ attachmentUrls, reason }),
      }
    );
  },

  emptyTrashPermanently(
    notes: Array<{ noteId: string; attachmentUrls?: string[] }>,
    reason: 'note_deleted' | 'trash_emptied' | 'trash_expired' = 'trash_emptied'
  ) {
    return apiFetch<{
      ok: boolean;
      notesDeleted: number;
      totalAttachmentsDeleted: number;
      totalFailed: number;
      results: CleanupAuditResult[];
    }>('/api/notes/empty-trash', {
      method: 'POST',
      body: JSON.stringify({ notes, reason }),
    });
  },

  processCleanupQueue() {
    return apiFetch<{
      ok: boolean;
      processed: number;
      verifiedDeleted: number;
      stillFailing: number;
    }>('/api/cleanup/process', { method: 'POST' });
  },

  getCleanupStatus() {
    return apiFetch<{ pending: any[]; audits: any[] }>('/api/cleanup/status');
  },

  // ---------- Note Sharing Links ----------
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

  // ---------- Android App Download (Public & Admin) ----------
  async getPublicAndroidApp(): Promise<{
    active: boolean;
    config: PublicAndroidAppConfig | null;
  }> {
    const res = await fetch('/api/android-app', { cache: 'no-store' });
    if (!res.ok) return { active: false, config: null };
    return res.json();
  },

  getAdminAndroidApp() {
    return apiFetch<{
      config: AdminAndroidAppConfig | null;
      releases: AndroidAppRelease[];
      analytics: AndroidDownloadAnalytics;
    }>('/api/admin/android-app', { cache: 'no-store' });
  },

  saveAdminAndroidApp(payload: Partial<AdminAndroidAppConfig>) {
    return apiFetch<{
      ok: boolean;
      config: AdminAndroidAppConfig;
      analytics: AndroidDownloadAnalytics;
    }>('/api/admin/android-app', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async uploadAdminAndroidApk(
    file: File,
    metadata: {
      appName: string;
      appVersion: string;
      versionCode: number;
      releaseDate: string;
      releaseNotes: string;
      buttonText: string;
      isActive: boolean;
    },
    onProgress: (loadedBytes: number, totalBytes: number, percent: number) => void
  ): Promise<{
    ok: boolean;
    config: AdminAndroidAppConfig;
    analytics: AndroidDownloadAnalytics;
  }> {
    const token = await getFirebaseIdToken();
    if (!token) throw new Error('Authentication required');

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/admin/android-app/upload', true);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');
      xhr.setRequestHeader('X-APK-Filename', encodeURIComponent(file.name));
      xhr.setRequestHeader('X-App-Name', encodeURIComponent(metadata.appName));
      xhr.setRequestHeader('X-App-Version', encodeURIComponent(metadata.appVersion));
      xhr.setRequestHeader('X-Version-Code', encodeURIComponent(String(metadata.versionCode)));
      xhr.setRequestHeader('X-Release-Date', encodeURIComponent(metadata.releaseDate));
      xhr.setRequestHeader('X-Release-Notes', encodeURIComponent(metadata.releaseNotes));
      xhr.setRequestHeader('X-Button-Text', encodeURIComponent(metadata.buttonText));
      xhr.setRequestHeader('X-Is-Active', encodeURIComponent(String(metadata.isActive)));

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress(
            ev.loaded,
            ev.total,
            Math.min(100, Math.round((ev.loaded / ev.total) * 100))
          );
        }
      };

      xhr.onload = () => {
        let data: any = {};
        try {
          data = JSON.parse(xhr.responseText || '{}');
        } catch {
          data = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data);
        } else {
          reject(new Error(data.error || `Upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading APK.'));
      xhr.onabort = () => reject(new Error('APK upload was cancelled.'));
      xhr.send(file);
    });
  },

  deleteAdminAndroidApp() {
    return apiFetch<{ ok: boolean }>('/api/admin/android-app', {
      method: 'DELETE',
    });
  },

  // ---------- Google Keep Integration ----------
  getKeepStatus() {
    return apiFetch<{
      connection: GoogleConnectionStatus | null;
      unresolvedConflictsCount: number;
    }>('/api/keep/status');
  },

  connectKeep(googleAccessToken: string) {
    return apiFetch<{
      connection: GoogleConnectionStatus;
      eligibility: { eligible: boolean; googleEmail: string; reason: string };
    }>('/api/keep/connect', {
      method: 'POST',
      body: JSON.stringify({ googleAccessToken }),
    });
  },

  disconnectKeep() {
    return apiFetch<{ ok: boolean }>('/api/keep/disconnect', { method: 'POST' });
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

  inspectKeepNotes(googleAccessToken: string) {
    return apiFetch<{ summary: ImportInspectionSummary }>('/api/keep/inspect', {
      method: 'POST',
      body: JSON.stringify({ googleAccessToken }),
    });
  },

  importKeepNotes(payload: { googleAccessToken: string; selectedExternalNames: string[] }) {
    return apiFetch<{
      importedNotes: Note[];
      skippedDuplicates: number;
      failures: Array<{ externalName: string; title: string; error: string }>;
    }>('/api/keep/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  syncKeepNow(payload: {
    googleAccessToken: string;
    direction: SyncDirection;
    confirmMutations: boolean;
  }) {
    return apiFetch<{
      updatedLocalNotes: Note[];
      conflictsCreated: ConflictRecord[];
      log: SyncLogRecord;
    }>('/api/keep/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  previewTakeoutBackup(filename: string, base64Data: string) {
    return apiFetch<{
      summary: ImportInspectionSummary;
      parseErrors?: Array<{ file: string; error: string }>;
    }>('/api/keep/takeout/preview', {
      method: 'POST',
      body: JSON.stringify({ filename, base64Data }),
    });
  },

  importTakeoutBackup(filename: string, base64Data: string, selectedExternalNames: string[]) {
    return apiFetch<{
      importedNotes: Note[];
      skippedDuplicates: number;
      failures?: Array<{ externalName: string; title: string; error: string }>;
    }>('/api/keep/takeout/import', {
      method: 'POST',
      body: JSON.stringify({ filename, base64Data, selectedExternalNames }),
    });
  },

  getKeepConflicts() {
    return apiFetch<{ conflicts: ConflictRecord[] }>('/api/keep/conflicts');
  },

  resolveKeepConflict(conflictId: string, choice: 'local' | 'keep' | 'both') {
    return apiFetch<{ affectedNotes: Note[] }>(
      `/api/keep/conflicts/${encodeURIComponent(conflictId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ choice }),
      }
    );
  },

  getKeepLogs() {
    return apiFetch<{ syncLogs: SyncLogRecord[]; importHistory: ImportHistoryRecord[] }>(
      '/api/keep/logs'
    );
  },
};

export async function createImageThumbnail(
  dataUrl: string,
  maxWidth = 480,
  quality = 0.78
): Promise<{ thumbnailBase64?: string; width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.onload = () => {
      const origW = img.width || 0;
      const origH = img.height || 0;
      let w = origW;
      let h = origH;
      if (w > maxWidth) {
        h = Math.round((h * maxWidth) / w);
        w = maxWidth;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w || 1;
      canvas.height = h || 1;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ width: origW, height: origH });
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const thumbnailBase64 = canvas.toDataURL('image/webp', quality);
      resolve({ thumbnailBase64, width: origW, height: origH });
    };
    img.src = dataUrl;
  });
}

export async function compressImageFile(
  file: File,
  maxWidth = 2048,
  quality = 0.9
): Promise<{
  base64: string;
  thumbnailBase64?: string;
  mimeType: string;
  width: number;
  height: number;
}> {
  const rawDataUrl = await blobToBase64(file);

  // Preserve animated GIFs and SVGs verbatim without raster flattening
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') {
    const thumbInfo = await createImageThumbnail(rawDataUrl);
    return {
      base64: rawDataUrl,
      thumbnailBase64: thumbInfo.thumbnailBase64,
      mimeType: file.type,
      width: thumbInfo.width,
      height: thumbInfo.height,
    };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => {
      resolve({
        base64: rawDataUrl,
        mimeType: file.type || 'image/jpeg',
        width: 0,
        height: 0,
      });
    };
    img.onload = async () => {
      let { width, height } = img;
      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }
      const canvas = document.createElement('canvas');
      canvas.width = width || 1;
      canvas.height = height || 1;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({
          base64: rawDataUrl,
          mimeType: file.type || 'image/jpeg',
          width,
          height,
        });
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const outMime =
        file.type === 'image/png'
          ? 'image/png'
          : file.type === 'image/webp'
            ? 'image/webp'
            : 'image/jpeg';
      const dataUrl = canvas.toDataURL(outMime, quality);
      const thumbInfo = await createImageThumbnail(dataUrl);
      resolve({
        base64: dataUrl,
        thumbnailBase64: thumbInfo.thumbnailBase64,
        mimeType: outMime,
        width,
        height,
      });
    };
    img.src = rawDataUrl;
  });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read file data'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}

export function isCloudHttpUri(uri: string): boolean {
  return (
    uri.startsWith('http://') ||
    uri.startsWith('https://') ||
    uri.startsWith('/api/media/') ||
    uri.startsWith('/api/attachments/')
  );
}

export function isLocalDeviceUri(uri: string): boolean {
  return uri.startsWith('file://') || uri.startsWith('content://');
}
