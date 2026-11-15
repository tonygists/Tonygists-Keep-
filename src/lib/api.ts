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
