import type {
  AdminAndroidAppConfig,
  AndroidAppRelease,
  AndroidDownloadAnalytics,
  Note,
  PublicAndroidAppConfig,
  ShareInfo,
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

  async uploadMedia(payload: {
    noteId: string;
    kind: 'image' | 'drawing' | 'audio';
    filename: string;
    mimeType: string;
    base64Data: string;
  }) {
    const res = await apiFetch<{
      id: string;
      url: string;
      relativeUrl?: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
    }>('/api/media', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const canonicalUrl = res.relativeUrl || res.url;
    await cacheMediaDataUrl(canonicalUrl, payload.base64Data);
    return { ...res, url: canonicalUrl };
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
          onProgress(ev.loaded, ev.total, Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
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
};

export async function compressImageFile(
  file: File,
  maxWidth = 1600,
  quality = 0.85
): Promise<{ base64: string; mimeType: string; width: number; height: number }> {
  const rawDataUrl = await blobToBase64(file);

  // Preserve animated GIFs and SVGs verbatim without raster flattening
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') {
    return {
      base64: rawDataUrl,
      mimeType: file.type,
      width: 0,
      height: 0,
    };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => {
      // Fallback to raw data URL if browser doesn't decode via Image() (e.g. uncommon formats)
      resolve({
        base64: rawDataUrl,
        mimeType: file.type || 'image/jpeg',
        width: 0,
        height: 0,
      });
    };
    img.onload = () => {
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
      resolve({ base64: dataUrl, mimeType: outMime, width, height });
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
  return uri.startsWith('http://') || uri.startsWith('https://') || uri.startsWith('/api/media/');
}

export function isLocalDeviceUri(uri: string): boolean {
  return uri.startsWith('file://') || uri.startsWith('content://');
}
