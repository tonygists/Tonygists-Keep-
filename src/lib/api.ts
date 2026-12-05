import type {
  AdminAndroidAppConfig,
  AndroidAppRelease,
  AndroidDownloadAnalytics,
  AttachmentMetadata,
  CleanupAuditResult,
  EntitlementState,
  FailedNoteDiagnosticRecord,
  HomepagePromotion,
  ImportHistoryRecord,
  KeepImportJobRecord,
  KeepImportJobStatus,
  Note,
  PublicAndroidAppConfig,
  ShareInfo,
  UserPreferences,
} from '../types';
import {
  getActiveSessionToken,
  getStoredAuthSession,
  setStoredAuthSession,
} from './authSession';
import { getFirebaseIdToken } from './firebase';

const ADMIN_SESSION_STORAGE_KEY = 'tgk_admin_session_token';

type SessionRevokedHandler = (info: { uid?: string; reason?: string; code?: string }) => void;
let globalSessionRevokedHandler: SessionRevokedHandler | null = null;

export function setGlobalSessionRevokedHandler(handler: SessionRevokedHandler | null): void {
  globalSessionRevokedHandler = handler;
}

function notifyGlobalSessionRevoked(data: any): void {
  try {
    globalSessionRevokedHandler?.({
      uid: typeof data?.uid === 'string' ? data.uid : undefined,
      reason: typeof data?.error === 'string' ? data.error : typeof data?.reason === 'string' ? data.reason : 'SESSION_REVOKED',
      code: typeof data?.code === 'string' ? data.code : 'SESSION_REVOKED',
    });
  } catch {
    // Ignore callback errors
  }
}

let inFlightRefreshPromise: Promise<boolean> | null = null;

async function tryRefreshStoredSessionToken(): Promise<boolean> {
  const stored = getStoredAuthSession();
  if (!stored?.refreshToken) return false;
  if (inFlightRefreshPromise) return inFlightRefreshPromise;

  inFlightRefreshPromise = (async () => {
    try {
      const fbToken = await getFirebaseIdToken(false).catch(() => null);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (fbToken) {
        headers['Authorization'] = `Bearer ${fbToken}`;
      }
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers,
        body: JSON.stringify({ refreshToken: stored.refreshToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && data?.code === 'SESSION_REVOKED') {
        notifyGlobalSessionRevoked({ ...data, uid: stored.uid });
        return false;
      }
      if (!res.ok || !data?.sessionToken) {
        return false;
      }
      setStoredAuthSession({
        uid: stored.uid,
        sessionToken: String(data.sessionToken),
        refreshToken: String(data.refreshToken || stored.refreshToken),
        sessionId: String(data.sessionId || stored.sessionId),
        sessionVersion: Number(data.sessionVersion || stored.sessionVersion),
        revokedBeforeMs: Number(data.revokedBeforeMs || stored.revokedBeforeMs || 0),
        establishedAtMs: stored.establishedAtMs || Date.now(),
      });
      return true;
    } catch {
      return false;
    } finally {
      inFlightRefreshPromise = null;
    }
  })();

  return inFlightRefreshPromise;
}

export function getAdminSessionToken(): string {
  try {
    return (
      localStorage.getItem(ADMIN_SESSION_STORAGE_KEY) ||
      sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY) ||
      ''
    );
  } catch {
    return '';
  }
}

export function setAdminSessionToken(token: string | null) {
  try {
    if (token) {
      localStorage.setItem(ADMIN_SESSION_STORAGE_KEY, token);
      sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
      sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

async function parseApiFetchResponse(res: Response) {
  const contentType = res.headers.get('content-type') || '';
  const rawText = await res.text().catch(() => '');
  const looksLikeHtml =
    contentType.includes('text/html') ||
    rawText.trim().toLowerCase().startsWith('<!doctype') ||
    rawText.trim().startsWith('<');

  let data: any = {};
  if (rawText && !looksLikeHtml) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  return { contentType, rawText, looksLikeHtml, data };
}

async function apiFetch<T>(path: string, options: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  const execute = async (forceRefresh: boolean) => {
    const token = await getFirebaseIdToken(forceRefresh);
    const keepSession = getActiveSessionToken();
    const adminSession = getAdminSessionToken();
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string>),
    };
    if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    if (keepSession && !headers['X-Keep-Session']) {
      headers['X-Keep-Session'] = keepSession;
    }
    if (adminSession) {
      headers['X-Admin-Session'] = adminSession;
    }

    const controller = new AbortController();
    const callerSignal = options.signal;
    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const timerId = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await fetch(path, {
        ...options,
        headers,
        signal: controller.signal,
      });
    } catch (err: any) {
      if (err?.name === 'AbortError' && !callerSignal?.aborted) {
        const timeoutErr: any = new Error('Request timed out. Please check your connection and try again.');
        timeoutErr.status = 408;
        throw timeoutErr;
      }
      throw err;
    } finally {
      window.clearTimeout(timerId);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    }
  };

  let res = await execute(false);
  let parsed = await parseApiFetchResponse(res);

  if (res.status === 401) {
    if (parsed.data?.code === 'SESSION_REVOKED') {
      notifyGlobalSessionRevoked(parsed.data);
    } else {
      await tryRefreshStoredSessionToken();
      const refreshedToken = await getFirebaseIdToken(true);
      if (refreshedToken || getActiveSessionToken()) {
        res = await execute(true);
        parsed = await parseApiFetchResponse(res);
        if (res.status === 401 && parsed.data?.code === 'SESSION_REVOKED') {
          notifyGlobalSessionRevoked(parsed.data);
        }
      }
    }
  }

  const { rawText, looksLikeHtml, data } = parsed;

  if (!res.ok || looksLikeHtml) {
    const fallbackText = looksLikeHtml
      ? `API endpoint unavailable (${path} returned HTML instead of JSON)`
      : rawText
        ? rawText.slice(0, 200)
        : res.status === 413
          ? 'File payload is too large for upload'
          : `Request failed (${res.status})`;
    const retryHeader = res.headers.get('retry-after');
    const parsedRetry =
      typeof data.retryAfterSec === 'number'
        ? data.retryAfterSec
        : retryHeader && /^\d+$/.test(retryHeader.trim())
          ? Number(retryHeader.trim())
          : undefined;
    const err: any = new Error(data.error || fallbackText);
    err.status = looksLikeHtml ? 502 : res.status;
    err.code = data.code;
    err.retryAfterSec = parsedRetry;
    err.quotaExhausted = Boolean(data.quotaExhausted);
    err.provider = data.provider;
    err.data = data;
    throw err;
  }
  return data as T;
}

function mapServerApkToAdmin(release: any): {
  config: AdminAndroidAppConfig | null;
  analytics: AndroidDownloadAnalytics;
  releases: AndroidAppRelease[];
} {
  if (!release) {
    return {
      config: null,
      analytics: {
        totalDownloads: 0,
        downloadsToday: 0,
        downloadsThisWeek: 0,
        downloadsThisMonth: 0,
        activeVersion: null,
        fileSizeBytes: 0,
        lastUploadAt: null,
        statusLabel: 'Not configured',
      },
      releases: [],
    };
  }

  const downloadSource: 'url' | 'apk' = release.sourceType === 'upload' ? 'apk' : 'url';
  const config: AdminAndroidAppConfig = {
    appName: release.appName || 'Tonygists Keep',
    appVersion: release.version || '1.0.0',
    versionCode: Number(release.versionCode) || 1,
    fileSizeBytes: Number(release.fileSize) || 0,
    releaseDate: release.releaseDate || '',
    releaseNotes: release.releaseNotes || '',
    downloadSource,
    downloadUrl: release.downloadUrl || '',
    apkFilename: release.filename || '',
    hasUploadedApk: Boolean(release.hasUploadedFile),
    buttonText: release.buttonText || 'Download Tonygists Keep for Android',
    isActive: Boolean(release.isActive),
    uploadedAt: release.updatedAt || null,
    updatedAt: release.updatedAt || Date.now(),
  };

  const analytics: AndroidDownloadAnalytics = {
    totalDownloads: Number(release.downloadsCount) || 0,
    downloadsToday: Number(release.downloadsToday) || 0,
    downloadsThisWeek: Number(release.downloadsWeek) || 0,
    downloadsThisMonth: Number(release.downloadsMonth) || 0,
    activeVersion: release.isActive ? release.version || null : null,
    fileSizeBytes: Number(release.fileSize) || 0,
    lastUploadAt: release.updatedAt || null,
    statusLabel: release.isActive ? 'Active on Homepage' : 'Hidden / Inactive',
  };

  const releases: AndroidAppRelease[] = [
    {
      id: 'latest',
      appVersion: config.appVersion,
      versionCode: config.versionCode,
      fileSizeBytes: config.fileSizeBytes,
      downloadSource,
      apkFilename: config.apkFilename,
      downloadUrl: config.downloadUrl,
      releaseNotes: config.releaseNotes,
      isActive: config.isActive,
      createdAt: config.updatedAt,
    },
  ];

  return { config, analytics, releases };
}

export const api = {
  establishSession(
    mode: 'login' | 'resume',
    existingSessionToken?: string | null,
    deviceLabel?: string
  ) {
    return apiFetch<{
      ok: boolean;
      sessionToken: string;
      refreshToken: string;
      sessionId: string;
      sessionVersion: number;
      revokedBeforeMs: number;
      expiresInSec: number;
    }>('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({
        mode,
        existingSessionToken: existingSessionToken || undefined,
        deviceLabel:
          deviceLabel ||
          (typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 120) : 'web'),
      }),
    });
  },

  async refreshAuthSession(refreshToken: string) {
    const fbToken = await getFirebaseIdToken(false).catch(() => null);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (fbToken) headers['Authorization'] = `Bearer ${fbToken}`;
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers,
      body: JSON.stringify({ refreshToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && data?.code === 'SESSION_REVOKED') {
        notifyGlobalSessionRevoked(data);
      }
      const err: any = new Error(data?.error || `Session refresh failed (${res.status})`);
      err.status = res.status;
      err.code = data?.code;
      err.data = data;
      throw err;
    }
    return data as {
      ok: boolean;
      sessionToken: string;
      refreshToken: string;
      sessionId: string;
      sessionVersion: number;
      revokedBeforeMs: number;
      expiresInSec: number;
    };
  },

  getSessionStatus() {
    return apiFetch<{
      ok: boolean;
      uid: string;
      sessionId: string;
      sessionVersion: number;
      revokedBeforeMs: number;
    }>('/api/auth/session-status', { cache: 'no-store' }, 8_000);
  },

  async logoutAllSessions(opts?: {
    sessionToken?: string | null;
    firebaseToken?: string | null;
    reason?: string;
  }): Promise<{
    ok: boolean;
    revoked: boolean;
    uid?: string;
    sessionVersion?: number;
    revokedAtMs?: number;
    revokedCount?: number;
  } | null> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5_000);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const fbToken =
        opts?.firebaseToken !== undefined
          ? opts.firebaseToken
          : await getFirebaseIdToken(false).catch(() => null);
      const keepSession =
        opts?.sessionToken !== undefined ? opts.sessionToken : getActiveSessionToken();
      if (fbToken) headers['Authorization'] = `Bearer ${fbToken}`;
      if (keepSession) headers['X-Keep-Session'] = keepSession;
      const res = await fetch('/api/auth/logout-all', {
        method: 'POST',
        headers,
        body: JSON.stringify({ reason: opts?.reason || 'user_signout' }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return await res.json().catch(() => null);
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  },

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

  getKeepImportHistory() {
    return apiFetch<{ history: ImportHistoryRecord[] }>('/api/import/keep/history', {
      cache: 'no-store',
    });
  },

  recordKeepImportHistory(payload: {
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
  }) {
    return apiFetch<{ record: ImportHistoryRecord }>('/api/import/keep/history', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateKeepImportHistory(
    id: string,
    patch: {
      failedCount?: number;
      attachmentsTotal?: number;
      attachmentsCompleted?: number;
      attachmentsFailed?: number;
      status?: 'completed' | 'interrupted' | 'partial' | 'failed';
    }
  ) {
    return apiFetch<{ record: ImportHistoryRecord }>(
      `/api/import/keep/history/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
  },

  createOrUpdateKeepImportJob(payload: Partial<KeepImportJobRecord> & { id: string }) {
    return apiFetch<{ job: KeepImportJobRecord }>('/api/keep-import/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getActiveKeepImportJob() {
    return apiFetch<{ activeJob: KeepImportJobRecord | null; jobs: KeepImportJobRecord[] }>(
      '/api/keep-import/jobs/active',
      { cache: 'no-store' }
    );
  },

  updateKeepImportJob(
    jobId: string,
    patch: {
      status?: KeepImportJobStatus;
      totalEligible?: number;
      importedCount?: number;
      updatedCount?: number;
      skippedCount?: number;
      failedCount?: number;
      attachmentsTotal?: number;
      attachmentsCompleted?: number;
      attachmentsFailed?: number;
      processedKeepIds?: string[];
      failedRecords?: FailedNoteDiagnosticRecord[];
      lastError?: string;
    }
  ) {
    return apiFetch<{ job: KeepImportJobRecord }>(
      `/api/keep-import/jobs/${encodeURIComponent(jobId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
  },

  saveKeepImportDiagnostics(payload: {
    jobId: string;
    records?: FailedNoteDiagnosticRecord[];
    resolvedKeepIds?: string[];
  }) {
    return apiFetch<{ ok: boolean; count: number; resolvedCount: number }>(
      '/api/keep-import/diagnostics',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  getKeepImportDiagnostics(jobId?: string) {
    const query = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
    return apiFetch<{ diagnostics: FailedNoteDiagnosticRecord[] }>(
      `/api/keep-import/diagnostics${query}`,
      { cache: 'no-store' }
    );
  },

  getAdminKeepDiagnostics() {
    return apiFetch<{
      diagnostics: FailedNoteDiagnosticRecord[];
      jobs: KeepImportJobRecord[];
    }>('/api/admin/keep-diagnostics', { cache: 'no-store' });
  },

  async uploadMedia(
    payload: {
      attachmentId?: string;
      noteId: string;
      kind: 'image' | 'drawing' | 'audio';
      filename: string;
      mimeType: string;
      base64Data: string;
      thumbnailBase64?: string;
      width?: number | null;
      height?: number | null;
      sourcePlatform?: 'android' | 'web';
    },
    onProgress?: (percent: number) => void
  ): Promise<{
    id: string;
    attachmentId?: string;
    url: string;
    publicUrl?: string;
    fallbackUrl?: string;
    relativeUrl?: string;
    thumbnailUrl?: string;
    r2ObjectKey?: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
  }> {
    type UploadResult = {
      id: string;
      attachmentId?: string;
      url: string;
      publicUrl?: string;
      fallbackUrl?: string;
      relativeUrl?: string;
      thumbnailUrl?: string;
      r2ObjectKey?: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
    };

    const isTransientUploadErr = (err: any) => {
      const s = Number(err?.status || 0);
      return (
        s === 408 ||
        s === 502 ||
        s === 503 ||
        s === 504 ||
        (!s && /network|timeout|failed to fetch/i.test(String(err?.message || '')))
      );
    };

    const sendXhr = async (forceRefresh: boolean): Promise<UploadResult> => {
      const token = await getFirebaseIdToken(forceRefresh);
      const keepSession = getActiveSessionToken();
      const adminSession = getAdminSessionToken();
      return new Promise<UploadResult>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/attachments', true);
        xhr.timeout = 60_000;
        xhr.setRequestHeader('Content-Type', 'application/json');
        if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        if (keepSession) xhr.setRequestHeader('X-Keep-Session', keepSession);
        if (adminSession) xhr.setRequestHeader('X-Admin-Session', adminSession);

        xhr.upload.onprogress = (ev) => {
          if (onProgress && ev.lengthComputable && ev.total > 0) {
            onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
          }
        };
        xhr.onload = () => {
          const rawText = xhr.responseText || '';
          const contentType = xhr.getResponseHeader('content-type') || '';
          const looksLikeHtml =
            contentType.includes('text/html') ||
            rawText.trim().toLowerCase().startsWith('<!doctype') ||
            rawText.trim().startsWith('<');
          let data: any = {};
          if (rawText && !looksLikeHtml) {
            try {
              data = JSON.parse(rawText);
            } catch {
              data = {};
            }
          }
          if (xhr.status >= 200 && xhr.status < 300 && !looksLikeHtml) {
            onProgress?.(100);
            resolve(data);
          } else {
            const err: any = new Error(
              looksLikeHtml
                ? 'API endpoint unavailable (/api/attachments returned HTML instead of JSON)'
                : data.error ||
                    (xhr.status === 413
                      ? 'File payload is too large for upload'
                      : `Upload failed (${xhr.status})`)
            );
            err.status = looksLikeHtml ? 502 : xhr.status;
            err.code = data.code;
            err.data = data;
            reject(err);
          }
        };
        xhr.ontimeout = () => {
          const err: any = new Error('Upload timed out. Please try again.');
          err.status = 408;
          reject(err);
        };
        xhr.onerror = () => {
          const err: any = new Error('Network error during attachment upload');
          err.status = 0;
          reject(err);
        };
        xhr.send(JSON.stringify(payload));
      });
    };

    const runOnce = async (): Promise<UploadResult> => {
      if (!onProgress) {
        return apiFetch<UploadResult>(
          '/api/attachments',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
          60_000
        );
      }
      try {
        return await sendXhr(false);
      } catch (err: any) {
        if (err?.status === 401) {
          if (err?.code === 'SESSION_REVOKED') {
            notifyGlobalSessionRevoked(err?.data);
            throw err;
          }
          await tryRefreshStoredSessionToken();
          const refreshed = await getFirebaseIdToken(true);
          if (refreshed || getActiveSessionToken()) {
            return await sendXhr(true);
          }
        }
        throw err;
      }
    };

    try {
      return await runOnce();
    } catch (err: any) {
      if (isTransientUploadErr(err) && (typeof navigator === 'undefined' || navigator.onLine)) {
        await new Promise((r) => setTimeout(r, 600));
        return await runOnce();
      }
      throw err;
    }
  },

  deleteMedia(url: string, noteId?: string) {
    return apiFetch<{ ok: boolean; deletedCount?: number; failedCount?: number }>('/api/media', {
      method: 'DELETE',
      body: JSON.stringify({ url, noteId }),
    });
  },

  getNoteAttachments(noteId: string) {
    return apiFetch<{ attachments: AttachmentMetadata[] }>(
      `/api/notes/${encodeURIComponent(noteId)}/attachments`
    );
  },

  deleteNoteFromCloud(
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

  emptyTrashInCloud(
    notes: Array<{ noteId: string; attachmentUrls?: string[] }>,
    reason: 'trash_emptied' | 'trash_expired' = 'trash_emptied'
  ) {
    return apiFetch<{
      ok: boolean;
      notesDeleted: number;
      totalAttachmentsDeleted: number;
      totalFailed: number;
    }>('/api/notes/empty-trash', {
      method: 'POST',
      body: JSON.stringify({ notes, reason }),
    });
  },

  // ==========================================
  // BILLING, PAYSTACK SUBSCRIPTIONS & ADMIN PIN
  // ==========================================
  getBillingStatus() {
    return apiFetch<EntitlementState>('/api/billing/status', { cache: 'no-store' });
  },

  initializeBillingCheckout(callbackOrigin?: string) {
    return apiFetch<{
      ok: boolean;
      authorizationUrl: string;
      accessCode: string;
      reference: string;
      planCode: string;
      amountNgn: number;
      currency: string;
    }>('/api/billing/initialize', {
      method: 'POST',
      body: JSON.stringify({ callbackOrigin: callbackOrigin || window.location.origin }),
    });
  },

  verifyBillingPayment(reference: string) {
    return apiFetch<{
      ok: boolean;
      verified: boolean;
      message: string;
      access: EntitlementState;
    }>('/api/billing/verify', {
      method: 'POST',
      body: JSON.stringify({ reference }),
    });
  },

  cancelBillingSubscription() {
    return apiFetch<{
      ok: boolean;
      cancelled: boolean;
      message: string;
      access: EntitlementState;
    }>('/api/billing/cancel', {
      method: 'POST',
    });
  },

  restoreBillingPurchase() {
    return apiFetch<{
      restored: boolean;
      message: string;
      access: EntitlementState;
    }>('/api/billing/restore', {
      method: 'POST',
    });
  },

  async verifyAdminPin(pin: string) {
    const res = await apiFetch<{
      ok: boolean;
      adminSessionToken: string;
      expiresAt: number;
      access: EntitlementState;
    }>('/api/admin/pin/verify', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
    if (res.ok && res.adminSessionToken) {
      setAdminSessionToken(res.adminSessionToken);
    }
    return res;
  },

  async lockAdminPin() {
    try {
      return await apiFetch<{ ok: boolean; access: EntitlementState }>('/api/admin/pin/logout', {
        method: 'POST',
      });
    } finally {
      setAdminSessionToken(null);
    }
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

  // ==========================================
  // ANDROID APP DOWNLOAD & ADMIN MANAGEMENT
  // ==========================================
  async getPublicApk() {
    const res = await fetch('/api/public/apk', { cache: 'no-store' });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return { release: null, active: false };
    }
    return res.json() as Promise<{
      release: {
        appName: string;
        version: string;
        versionCode: number;
        fileSize: number;
        releaseDate: string;
        releaseNotes: string;
        sourceType: 'url' | 'upload';
        downloadUrl: string;
        buttonText: string;
        isActive: boolean;
        filename: string;
      } | null;
      active: boolean;
    }>;
  },

  async getPublicAndroidApp(): Promise<{
    active: boolean;
    config: PublicAndroidAppConfig | null;
  }> {
    const res = await this.getPublicApk();
    const rel = res.release;
    if (!rel || !rel.isActive) {
      return { active: false, config: null };
    }
    return {
      active: true,
      config: {
        appName: rel.appName || 'Tonygists Keep',
        appVersion: rel.version || '1.0.0',
        versionCode: Number(rel.versionCode) || 1,
        fileSizeBytes: Number(rel.fileSize) || 0,
        releaseDate: rel.releaseDate || '',
        releaseNotes: rel.releaseNotes || '',
        downloadSource: rel.sourceType === 'upload' ? 'apk' : 'url',
        downloadEndpoint:
          rel.sourceType === 'url' && rel.downloadUrl ? rel.downloadUrl : '/api/download/apk',
        buttonText: rel.buttonText || 'Download Tonygists Keep for Android',
        updatedAt: Date.now(),
      },
    };
  },

  getAdminApk() {
    return apiFetch<{
      release: {
        appName: string;
        version: string;
        versionCode: number;
        fileSize: number;
        releaseDate: string;
        releaseNotes: string;
        sourceType: 'url' | 'upload';
        downloadUrl: string;
        buttonText: string;
        isActive: boolean;
        filename: string;
        hasUploadedFile?: boolean;
        downloadsCount: number;
        downloadsToday: number;
        downloadsWeek: number;
        downloadsMonth: number;
        updatedAt: number;
      } | null;
    }>('/api/admin/apk', { cache: 'no-store' });
  },

  async getAdminAndroidApp() {
    const res = await this.getAdminApk();
    return mapServerApkToAdmin(res.release);
  },

  saveAdminApk(payload: {
    appName: string;
    version: string;
    versionCode: number;
    releaseDate: string;
    releaseNotes: string;
    sourceType: 'url' | 'upload';
    downloadUrl: string;
    buttonText: string;
    isActive: boolean;
    filename?: string;
    fileSize?: number;
  }) {
    return apiFetch<{ ok: boolean; releaseId: string; release: any }>('/api/admin/apk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async saveAdminAndroidApp(payload: {
    appName: string;
    appVersion: string;
    versionCode: number;
    fileSizeBytes: number;
    releaseDate: string;
    releaseNotes: string;
    downloadSource: 'url' | 'apk';
    downloadUrl: string;
    buttonText: string;
    isActive: boolean;
  }) {
    const res = await this.saveAdminApk({
      appName: payload.appName,
      version: payload.appVersion,
      versionCode: payload.versionCode,
      releaseDate: payload.releaseDate,
      releaseNotes: payload.releaseNotes,
      sourceType: payload.downloadSource === 'apk' ? 'upload' : 'url',
      downloadUrl: payload.downloadUrl,
      buttonText: payload.buttonText,
      isActive: payload.isActive,
      fileSize: payload.fileSizeBytes,
    });
    return mapServerApkToAdmin(res.release);
  },

  async uploadAdminApk(
    file: File,
    metadata: {
      appName: string;
      version: string;
      versionCode: number;
      releaseDate: string;
      releaseNotes: string;
      buttonText: string;
      isActive: boolean;
    },
    onProgress?: (loaded: number, total: number, percent: number) => void
  ) {
    const token = await getFirebaseIdToken();
    if (!token) throw new Error('Authentication required. Please sign in again.');

    return new Promise<{ ok: boolean; releaseId: string; release: any }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/admin/apk/upload', true);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      const keepSession = getActiveSessionToken();
      if (keepSession) xhr.setRequestHeader('X-Keep-Session', keepSession);
      const adminSession = getAdminSessionToken();
      if (adminSession) xhr.setRequestHeader('X-Admin-Session', adminSession);
      xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');
      xhr.setRequestHeader('X-APK-Filename', encodeURIComponent(file.name));
      xhr.setRequestHeader('X-App-Name', encodeURIComponent(metadata.appName));
      xhr.setRequestHeader('X-App-Version', encodeURIComponent(metadata.version));
      xhr.setRequestHeader('X-Version-Code', encodeURIComponent(String(metadata.versionCode)));
      xhr.setRequestHeader('X-Release-Date', encodeURIComponent(metadata.releaseDate));
      xhr.setRequestHeader('X-Release-Notes', encodeURIComponent(metadata.releaseNotes));
      xhr.setRequestHeader('X-Button-Text', encodeURIComponent(metadata.buttonText));
      xhr.setRequestHeader('X-Is-Active', metadata.isActive ? 'true' : 'false');

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) {
          onProgress(ev.loaded, ev.total, Math.round((ev.loaded / ev.total) * 100));
        }
      };

      xhr.onload = () => {
        try {
          const json = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(json);
          } else {
            reject(new Error(json.error || `Upload failed (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading APK'));
      xhr.send(file);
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
    onProgress?: (loaded: number, total: number, percent: number) => void
  ) {
    const res = await this.uploadAdminApk(
      file,
      {
        appName: metadata.appName,
        version: metadata.appVersion,
        versionCode: metadata.versionCode,
        releaseDate: metadata.releaseDate,
        releaseNotes: metadata.releaseNotes,
        buttonText: metadata.buttonText,
        isActive: metadata.isActive,
      },
      onProgress
    );
    const mapped = mapServerApkToAdmin(res.release);
    if (!mapped.config) {
      throw new Error('APK upload completed without configuration metadata');
    }
    return {
      config: mapped.config,
      analytics: mapped.analytics,
    };
  },

  deleteAdminAndroidApp() {
    return apiFetch<{ ok: boolean }>('/api/admin/apk', {
      method: 'DELETE',
    });
  },

  // ==========================================
  // HOMEPAGE PROMOTIONS / ANNOUNCEMENT SYSTEM
  // ==========================================
  async getPublicPromotion() {
    const res = await fetch('/api/public/promotion', { cache: 'no-store' });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return { promotion: null, active: false };
    }
    return res.json() as Promise<{
      promotion: HomepagePromotion | null;
      active: boolean;
      config?: HomepagePromotion | null;
    }>;
  },

  getAdminPromotion() {
    return apiFetch<{
      promotion: HomepagePromotion;
    }>('/api/admin/promotion', { cache: 'no-store' });
  },

  saveAdminPromotion(payload: {
    title: string;
    description: string;
    buttonText: string;
    downloadUrl: string;
    bannerImageUrl?: string;
    badgeText?: string;
    isActive: boolean;
  }) {
    return apiFetch<{ ok: boolean; promotion: HomepagePromotion }>('/api/admin/promotion', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async uploadPromotionImage(file: File) {
    const base64Data = await readFileAsDataUrl(file);
    return apiFetch<{ ok: boolean; imageUrl: string }>('/api/admin/promotion/upload', {
      method: 'POST',
      body: JSON.stringify({
        base64Data,
        filename: file.name,
        mimeType: file.type || 'image/png',
      }),
    });
  },
};

function encodeCanvasImage(
  canvas: HTMLCanvasElement,
  preferredMime: string,
  quality: number
): { dataUrl: string; mimeType: string } {
  const tryWebp = canvas.toDataURL('image/webp', quality);
  if (preferredMime !== 'image/jpeg' && tryWebp.startsWith('data:image/webp')) {
    return { dataUrl: tryWebp, mimeType: 'image/webp' };
  }
  const jpeg = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl: jpeg, mimeType: 'image/jpeg' };
}

export async function createImageThumbnail(
  dataUrl: string,
  maxWidth = 480,
  quality = 0.78
): Promise<{ thumbnailBase64: string; width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => {
      resolve({ thumbnailBase64: dataUrl, width: 0, height: 0 });
    };
    img.onload = () => {
      const origW = img.naturalWidth || img.width || 0;
      const origH = img.naturalHeight || img.height || 0;
      if (!origW || !origH) {
        resolve({ thumbnailBase64: dataUrl, width: 0, height: 0 });
        return;
      }

      let thumbW = origW;
      let thumbH = origH;
      if (thumbW > maxWidth) {
        thumbH = Math.max(1, Math.round((thumbH * maxWidth) / thumbW));
        thumbW = maxWidth;
      }

      const canvas = document.createElement('canvas');
      canvas.width = thumbW;
      canvas.height = thumbH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ thumbnailBase64: dataUrl, width: origW, height: origH });
        return;
      }
      ctx.drawImage(img, 0, 0, thumbW, thumbH);
      const encoded = encodeCanvasImage(canvas, 'image/webp', quality);
      resolve({
        thumbnailBase64: encoded.dataUrl,
        width: origW,
        height: origH,
      });
    };
    img.src = dataUrl;
  });
}

function readFileAsDataUrl(file: File, timeoutMs = 12_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const reader = new FileReader();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        reader.abort();
      } catch {
        // Ignore abort failure
      }
      reject(new Error('Reading image file timed out'));
    }, timeoutMs);

    reader.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Failed to read image file'));
    };
    reader.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(String(reader.result));
    };
    reader.readAsDataURL(file);
  });
}

export async function compressImageFile(
  file: File,
  maxWidth = 1600,
  quality = 0.84
): Promise<{
  base64: string;
  thumbnailBase64: string;
  mimeType: string;
  width: number;
  height: number;
}> {
  if (file.size > 20 * 1024 * 1024) {
    throw new Error(`${file.name || 'Image'} exceeds the 20 MB upload limit.`);
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const rawMime = file.type || 'image/jpeg';

  // Preserve SVG or GIF directly if small enough
  if (rawMime === 'image/svg+xml' || rawMime === 'image/gif') {
    const thumb = await createImageThumbnail(rawDataUrl);
    return {
      base64: rawDataUrl,
      thumbnailBase64: thumb.thumbnailBase64,
      mimeType: rawMime,
      width: thumb.width,
      height: thumb.height,
    };
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const img = new Image();

    const finishWithFallbackOrError = (reason: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (rawDataUrl.startsWith('data:')) {
        resolve({
          base64: rawDataUrl,
          thumbnailBase64: rawDataUrl,
          mimeType: rawMime,
          width: 0,
          height: 0,
        });
      } else {
        reject(new Error(reason));
      }
    };

    const timer = setTimeout(() => {
      finishWithFallbackOrError('Image decode timed out');
    }, 12_000);

    img.onerror = () => {
      finishWithFallbackOrError('Unsupported or unreadable image format');
    };
    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;
      if (width > maxWidth) {
        height = Math.max(1, Math.round((height * maxWidth) / width));
        width = maxWidth;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({
          base64: rawDataUrl,
          thumbnailBase64: rawDataUrl,
          mimeType: rawMime,
          width,
          height,
        });
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);
      // Use WebP (with JPEG fallback) instead of lossless PNG so high-DPI screenshots stay compact
      const preferred = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
      let encoded = encodeCanvasImage(canvas, preferred, quality);
      if (encoded.dataUrl.length > 5_000_000) {
        encoded = encodeCanvasImage(canvas, preferred, 0.7);
      }

      // Generate compact 480px thumbnail
      let thumbW = width;
      let thumbH = height;
      if (thumbW > 480) {
        thumbH = Math.max(1, Math.round((thumbH * 480) / thumbW));
        thumbW = 480;
      }
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = thumbW;
      thumbCanvas.height = thumbH;
      const thumbCtx = thumbCanvas.getContext('2d');
      let thumbnailBase64 = encoded.dataUrl;
      if (thumbCtx) {
        thumbCtx.drawImage(canvas, 0, 0, thumbW, thumbH);
        thumbnailBase64 = encodeCanvasImage(thumbCanvas, 'image/webp', 0.76).dataUrl;
      }

      resolve({
        base64: encoded.dataUrl,
        thumbnailBase64,
        mimeType: encoded.mimeType,
        width,
        height,
      });
    };
    img.src = rawDataUrl;
  });
}

export function blobToBase64(blob: Blob, timeoutMs = 12_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const reader = new FileReader();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        reader.abort();
      } catch {
        // Ignore
      }
      reject(new Error('Reading audio/file blob timed out'));
    }, timeoutMs);

    reader.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Failed to read audio/file blob'));
    };
    reader.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(String(reader.result));
    };
    reader.readAsDataURL(blob);
  });
}

export function inferAudioMimeType(filename: string, rawMime?: string): string {
  const cleanRaw = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (cleanRaw && cleanRaw !== 'application/octet-stream' && cleanRaw.startsWith('audio/')) {
    return cleanRaw;
  }
  const lowerName = String(filename || '').toLowerCase();
  if (lowerName.endsWith('.mp3')) return 'audio/mpeg';
  if (lowerName.endsWith('.m4a') || lowerName.endsWith('.mp4')) return 'audio/mp4';
  if (lowerName.endsWith('.aac')) return 'audio/aac';
  if (lowerName.endsWith('.wav')) return 'audio/wav';
  if (lowerName.endsWith('.ogg') || lowerName.endsWith('.oga')) return 'audio/ogg';
  if (lowerName.endsWith('.opus')) return 'audio/opus';
  if (lowerName.endsWith('.webm')) return 'audio/webm';
  if (lowerName.endsWith('.flac')) return 'audio/flac';
  if (lowerName.endsWith('.3gp')) return 'audio/3gpp';
  if (lowerName.endsWith('.amr')) return 'audio/amr';
  return cleanRaw && cleanRaw !== 'application/octet-stream' ? cleanRaw : 'audio/mpeg';
}

export function isCloudHttpUri(uri: string): boolean {
  return (
    uri.startsWith('http://') ||
    uri.startsWith('https://') ||
    uri.startsWith('/api/media/') ||
    uri.startsWith('/api/attachments/') ||
    uri.startsWith('/api/r2') ||
    uri.startsWith('data:')
  );
}

export function isLocalDeviceUri(uri: string): boolean {
  return uri.startsWith('file://') || uri.startsWith('content://');
}
