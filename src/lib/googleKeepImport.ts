import JSZip from 'jszip';
import { getApps, initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  getAuth,
  GoogleAuthProvider,
  initializeAuth,
  inMemoryPersistence,
  reauthenticateWithPopup,
  signOut as firebaseSignOut,
  signInWithPopup,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { ChecklistItem, Note } from '../types';
import {
  api,
  blobToBase64,
  compressImageFile,
  inferAudioMimeType,
} from './api';
import { normalizeHexColor } from './colors';
import { firebaseAuth } from './firebase';
import {
  batchDeleteNotesForeverInFirestore,
  batchUpsertNotesInFirestore,
  createNoteInFirestore,
  updateNoteInFirestore,
  type BatchUpsertNoteItem,
} from './firestoreNotes';
import { safeRandomId } from './id';
import { cacheMediaDataUrl } from './mediaCache';

export const GOOGLE_KEEP_READONLY_SCOPE = 'https://www.googleapis.com/auth/keep.readonly';
export const GOOGLE_KEEP_FULL_SCOPE = 'https://www.googleapis.com/auth/keep';
export const GOOGLE_IDENTITY_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'openid',
] as const;

export function isConsumerGmailAddress(email: string): boolean {
  const clean = email.trim().toLowerCase();
  return clean.endsWith('@gmail.com') || clean.endsWith('@googlemail.com');
}

// In-memory OAuth access token cache only (never stored in localStorage/sessionStorage/DB)
let cachedKeepAccessToken: string | null = null;
let cachedKeepUid: string | null = null;
let cachedKeepEmail: string | null = null;
let cachedKeepHasScope = false;
let cachedKeepApiVerified = false;
let cachedKeepIsConsumerGmail = false;
let cachedKeepExpiresAt: number | null = null;

function getSecondaryInMemoryAuth() {
  const appName = 'tonygists-keep-oauth-helper';
  const existing = getApps().find((a) => a.name === appName);
  const secApp = existing || initializeApp(firebaseConfig, appName);
  try {
    return initializeAuth(secApp, {
      persistence: inMemoryPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(secApp);
  }
}

export function clearGoogleKeepAuthCache(): void {
  cachedKeepAccessToken = null;
  cachedKeepUid = null;
  cachedKeepEmail = null;
  cachedKeepHasScope = false;
  cachedKeepApiVerified = false;
  cachedKeepIsConsumerGmail = false;
  cachedKeepExpiresAt = null;
}

export async function revokeAndDisconnectGoogleKeep(): Promise<void> {
  const tokenToRevoke = cachedKeepAccessToken;
  clearGoogleKeepAuthCache();

  if (tokenToRevoke) {
    try {
      await fetch(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tokenToRevoke)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }
      );
    } catch {
      // Best-effort revocation; local token is already wiped from memory
    }
  }

  try {
    const secApp = getApps().find((a) => a.name === 'tonygists-keep-oauth-helper');
    if (secApp) {
      await firebaseSignOut(getAuth(secApp)).catch(() => {});
    }
  } catch {
    // Ignore helper sign-out failure
  }
}

export function getCachedGoogleKeepAuth(uid: string): {
  accessToken: string | null;
  email: string | null;
  hasKeepScope: boolean;
  apiVerified: boolean;
  isConsumerGmail: boolean;
  isExpired: boolean;
} {
  if (!cachedKeepAccessToken || cachedKeepUid !== uid) {
    return {
      accessToken: null,
      email: null,
      hasKeepScope: false,
      apiVerified: false,
      isConsumerGmail: false,
      isExpired: false,
    };
  }
  const isExpired = Boolean(cachedKeepExpiresAt && Date.now() > cachedKeepExpiresAt - 30_000);
  return {
    accessToken: cachedKeepAccessToken,
    email: cachedKeepEmail,
    hasKeepScope: Boolean(cachedKeepHasScope),
    apiVerified: Boolean(cachedKeepApiVerified),
    isConsumerGmail: Boolean(cachedKeepIsConsumerGmail),
    isExpired,
  };
}

export interface GoogleKeepAuthResult {
  ok: boolean;
  accessToken?: string;
  authorizedEmail?: string | null;
  expectedEmail: string;
  emailMismatch?: boolean;
  differentAccountConnected?: boolean;
  hasKeepScope?: boolean;
  apiVerified?: boolean;
  apiUnavailable?: boolean;
  missingPermissions?: boolean;
  invalidScope?: boolean;
  enterpriseRestricted?: boolean;
  isConsumerGmail?: boolean;
  title?: string;
  error?: string;
  message?: string;
}

export interface AuthorizeKeepOptions {
  forceConsent?: boolean;
  requestKeepScope?: boolean;
  allowDifferentAccount?: boolean;
}

export interface ParsedKeepAttachment {
  kind: 'image' | 'audio';
  filename: string;
  mimeType: string;
  apiAttachmentName?: string;
  loadBlob: () => Promise<Blob>;
}

export interface ParsedKeepNote {
  externalKeepId: string;
  title: string;
  content: string;
  checklist: ChecklistItem[];
  labels: string[];
  color: string;
  isPinned: boolean;
  isArchived: boolean;
  isInTrash: boolean;
  createdAt: number;
  updatedAt: number;
  method: 'google_keep_api' | 'google_takeout';
  attachments: ParsedKeepAttachment[];
}

export interface KeepImportProgress {
  phase:
    | 'fetching'
    | 'parsing'
    | 'preparing'
    | 'importing_notes'
    | 'processing_attachments'
    | 'done'
    | 'interrupted';
  totalDiscovered: number;
  alreadyImportedCount: number;
  totalEligible: number;
  completedEligible: number;
  remainingEligible: number;
  /** Alias for completedEligible */
  current: number;
  /** Alias for totalEligible */
  total: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicates: number;
  intraBatchSkipped: number;
  invalidSkipped: number;
  failedCount: number;
  attachmentsTotal: number;
  attachmentsCompleted: number;
  attachmentsFailed: number;
  attachmentsRemaining: number;
  notesProgressPct: number;
  attachmentsProgressPct: number;
  progressPct: number;
  concurrency: number;
  currentStage: string;
  currentTitle: string;
}

export interface KeepImportResult {
  totalDiscovered: number;
  /** Alias for totalDiscovered */
  totalFound: number;
  alreadyImportedCount: number;
  totalEligible: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicates: number;
  intraBatchSkipped: number;
  invalidSkipped: number;
  failedCount: number;
  attachmentsTotal: number;
  attachmentsCompleted: number;
  attachmentsFailed: number;
  interrupted: boolean;
  completedExternalIds: string[];
  remainingExternalIds: string[];
  failedExternalIds: string[];
  failedAttachmentExternalIds: string[];
  discoveredLabels: string[];
  errors: string[];
  durationMs: number;
}

export interface KeepImportCheckpoint {
  uid: string;
  method: 'google_keep_api' | 'google_takeout';
  reimportMode: 'skip_existing' | 'update_imported';
  totalDiscovered: number;
  completedExternalIds: string[];
  failedExternalIds: string[];
  updatedAt: number;
}

export interface KeepImportAdapters {
  persistBatch?: (uid: string, items: BatchUpsertNoteItem[], timeoutMs: number) => Promise<void>;
  persistSingleCreate?: (
    uid: string,
    initial: Partial<Note> & { id?: string },
    timeoutMs: number
  ) => Promise<string>;
  persistSingleUpdate?: (
    uid: string,
    noteId: string,
    patch: Partial<Note>,
    timeoutMs: number
  ) => Promise<void>;
  uploadAttachment?: (params: {
    uid: string;
    noteId: string;
    displayTitle: string;
    attachment: ParsedKeepAttachment;
    signal?: AbortSignal;
    onRegisterFallback?: (primary: string, fallback: string) => void;
  }) => Promise<{ kind: 'image' | 'audio'; url: string }>;
}

async function probeGoogleKeepApiAccess(accessToken: string): Promise<{
  available: boolean;
  reason?: 'insufficient_scope' | 'api_disabled' | 'unauthorized' | 'unavailable';
  detail?: string;
}> {
  try {
    const res = await fetch('https://keep.googleapis.com/v1/notes?pageSize=1', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      return { available: true };
    }
    const errData = (await res.json().catch(() => ({}))) as any;
    const msg = String(errData?.error?.message || '').toLowerCase();
    if (res.status === 401) {
      return { available: false, reason: 'unauthorized', detail: msg };
    }
    if (
      res.status === 403 &&
      (msg.includes('insufficient') || msg.includes('scope'))
    ) {
      return { available: false, reason: 'insufficient_scope', detail: msg };
    }
    if (res.status === 403 || res.status === 400) {
      return { available: false, reason: 'api_disabled', detail: msg };
    }
    return { available: false, reason: 'unavailable', detail: msg };
  } catch {
    return { available: false, reason: 'unavailable' };
  }
}

export async function authorizeGoogleKeepForUser(
  expectedEmail: string,
  options?: AuthorizeKeepOptions
): Promise<GoogleKeepAuthResult> {
  const currentUser = firebaseAuth.currentUser;
  const cleanExpected = expectedEmail.trim().toLowerCase();
  if (!currentUser || !cleanExpected) {
    return {
      ok: false,
      expectedEmail,
      title: 'Google authorization failed',
      error: 'Please sign in to Tonygists Keep with your Google account first.',
    };
  }

  const allowDifferentAccount = Boolean(options?.allowDifferentAccount);
  const isConsumerExpected = isConsumerGmailAddress(cleanExpected);
  // Consumer @gmail.com / @googlemail.com accounts are always blocked by Google from keep.readonly
  // (Error 400: invalid_scope) unless the user explicitly connects a separate Google Workspace account.
  const requestKeepScope =
    options?.requestKeepScope !== false && (allowDifferentAccount || !isConsumerExpected);
  const forceConsent = Boolean(options?.forceConsent);

  try {
    const googleProvider = new GoogleAuthProvider();
    if (requestKeepScope) {
      googleProvider.addScope(GOOGLE_KEEP_READONLY_SCOPE);
    }
    for (const scope of GOOGLE_IDENTITY_SCOPES) {
      googleProvider.addScope(scope);
    }
    googleProvider.setCustomParameters({
      prompt: forceConsent ? 'select_account consent' : 'select_account',
      ...(allowDifferentAccount ? {} : { login_hint: expectedEmail }),
    });

    let result: any;
    if (allowDifferentAccount) {
      // Use a secondary in-memory Firebase Auth instance so connecting a separate Google Workspace
      // account NEVER overwrites the active Tonygists Keep Firebase user session.
      const secAuth = getSecondaryInMemoryAuth();
      result = await signInWithPopup(secAuth, googleProvider);
      await firebaseSignOut(secAuth).catch(() => {});
    } else {
      try {
        // reauthenticateWithPopup keeps firebaseAuth.currentUser strictly locked to the signed-in user
        result = await reauthenticateWithPopup(currentUser, googleProvider);
      } catch (reauthErr: any) {
        const code = String(reauthErr?.code || '');
        const msg = String(reauthErr?.message || '').toLowerCase();

        if (
          code === 'auth/user-mismatch' ||
          code === 'auth/popup-closed-by-user' ||
          code === 'auth/cancelled-popup-request'
        ) {
          throw reauthErr;
        }
        if (
          code === 'auth/invalid-oauth-scope' ||
          msg.includes('invalid_scope') ||
          msg.includes('400')
        ) {
          console.warn('[GoogleKeep] Scope keep.readonly rejected by Google OAuth:', reauthErr);
          return {
            ok: false,
            expectedEmail,
            invalidScope: true,
            apiUnavailable: true,
            enterpriseRestricted: true,
            title: 'Google Keep API unavailable',
            error:
              'Direct Google Keep import is currently unavailable for this Google account. You can still import all your notes using Google Takeout.',
          };
        }

        // Only use secondary auth if reauthenticate isn't applicable, never mutate primary firebaseAuth.currentUser
        const secAuth = getSecondaryInMemoryAuth();
        result = await signInWithPopup(secAuth, googleProvider);
        await firebaseSignOut(secAuth).catch(() => {});
      }
    }

    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;

    if (!accessToken) {
      return {
        ok: false,
        expectedEmail,
        title: 'Google authorization failed',
        error: "We couldn't connect to Google Keep. Please check your Google permissions and try again.",
      };
    }

    // Inspect granted scopes and email via Google's tokeninfo endpoint
    let tokenEmail = '';
    let grantedScopes: string[] = [];
    let expiresInSec = 3600;

    try {
      const tokenInfoRes = await fetch(
        `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
      );
      if (tokenInfoRes.ok) {
        const tokenInfo = (await tokenInfoRes.json()) as any;
        tokenEmail = String(tokenInfo?.email || '').trim().toLowerCase();
        expiresInSec = Number(tokenInfo?.expires_in) || 3600;
        grantedScopes = String(tokenInfo?.scope || '')
          .split(' ')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    } catch (err) {
      console.warn('[GoogleKeep] Could not query tokeninfo:', err);
    }

    let authorizedEmail = tokenEmail || (result?.user?.email || '').trim().toLowerCase();
    if (!authorizedEmail && !allowDifferentAccount) {
      authorizedEmail = (currentUser.email || '').trim().toLowerCase();
    }

    const emailDiffers = Boolean(authorizedEmail && authorizedEmail !== cleanExpected);
    if (!allowDifferentAccount && (!authorizedEmail || emailDiffers)) {
      clearGoogleKeepAuthCache();
      return {
        ok: false,
        emailMismatch: true,
        authorizedEmail: authorizedEmail || null,
        expectedEmail,
        title: 'Google Account Mismatch',
        error: `The selected Google account (${authorizedEmail || 'unknown'}) does not match your Tonygists Keep account (${expectedEmail}). Select ${expectedEmail} or enable "Import from a different Google Workspace account" to avoid accidental cross-account imports.`,
      };
    }

    const hasKeepScope = grantedScopes.some(
      (s) => s === GOOGLE_KEEP_READONLY_SCOPE || s === GOOGLE_KEEP_FULL_SCOPE
    );
    const isConsumerGmail = isConsumerGmailAddress(authorizedEmail);

    if (!hasKeepScope) {
      cachedKeepAccessToken = accessToken;
      cachedKeepUid = currentUser.uid;
      cachedKeepEmail = authorizedEmail;
      cachedKeepHasScope = false;
      cachedKeepApiVerified = false;
      cachedKeepIsConsumerGmail = isConsumerGmail;
      cachedKeepExpiresAt = Date.now() + expiresInSec * 1000;

      if (isConsumerGmail) {
        return {
          ok: true,
          accessToken,
          authorizedEmail,
          expectedEmail,
          differentAccountConnected: emailDiffers,
          hasKeepScope: false,
          apiVerified: false,
          apiUnavailable: true,
          missingPermissions: false,
          isConsumerGmail: true,
          enterpriseRestricted: true,
          title: 'Google Keep API unavailable for personal @gmail.com accounts',
          message:
            'Direct Google Keep import is currently unavailable for this Google account. You can still import all your notes using Google Takeout.',
        };
      }

      return {
        ok: true,
        accessToken,
        authorizedEmail,
        expectedEmail,
        differentAccountConnected: emailDiffers,
        hasKeepScope: false,
        apiVerified: false,
        missingPermissions: true,
        isConsumerGmail: false,
        title: 'Google Keep permission required',
        error:
          "We couldn't access your Google Keep notes because read-only Keep permission was not granted. Please reconnect and approve Google Keep access, or use Google Takeout below.",
      };
    }

    // Never falsely report Keep connected unless the Keep API endpoint also accepts the token
    const probe = await probeGoogleKeepApiAccess(accessToken);
    if (!probe.available) {
      cachedKeepAccessToken = accessToken;
      cachedKeepUid = currentUser.uid;
      cachedKeepEmail = authorizedEmail;
      cachedKeepHasScope = probe.reason !== 'insufficient_scope';
      cachedKeepApiVerified = false;
      cachedKeepIsConsumerGmail = isConsumerGmail;
      cachedKeepExpiresAt = Date.now() + expiresInSec * 1000;

      return {
        ok: true,
        accessToken,
        authorizedEmail,
        expectedEmail,
        differentAccountConnected: emailDiffers,
        hasKeepScope: probe.reason !== 'insufficient_scope',
        apiVerified: false,
        apiUnavailable: true,
        missingPermissions: probe.reason === 'insufficient_scope',
        isConsumerGmail,
        enterpriseRestricted: true,
        title: 'Google Keep API unavailable',
        error:
          'Direct Google Keep import is currently unavailable for this Google account or Workspace domain. You can still import all your notes using Google Takeout.',
      };
    }

    cachedKeepAccessToken = accessToken;
    cachedKeepUid = currentUser.uid;
    cachedKeepEmail = authorizedEmail;
    cachedKeepHasScope = true;
    cachedKeepApiVerified = true;
    cachedKeepIsConsumerGmail = isConsumerGmail;
    cachedKeepExpiresAt = Date.now() + expiresInSec * 1000;

    return {
      ok: true,
      accessToken,
      authorizedEmail,
      expectedEmail,
      differentAccountConnected: emailDiffers,
      hasKeepScope: true,
      apiVerified: true,
      missingPermissions: false,
      isConsumerGmail,
      message: `Connected to ${authorizedEmail} with verified read-only Google Keep access.`,
    };
  } catch (err: any) {
    clearGoogleKeepAuthCache();
    const code = String(err?.code || '');
    const msg = String(err?.message || '').toLowerCase();

    if (code === 'auth/user-mismatch') {
      return {
        ok: false,
        emailMismatch: true,
        expectedEmail,
        title: 'Google Account Mismatch',
        error: `The Google account you selected does not match ${expectedEmail}. Select ${expectedEmail} or enable "Import from a different Google Workspace account".`,
      };
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return {
        ok: false,
        expectedEmail,
        title: 'Google authorization cancelled',
        error: 'Google authorization was cancelled before completion. Please try again when ready.',
      };
    }
    if (code === 'auth/invalid-oauth-scope' || msg.includes('invalid_scope')) {
      return {
        ok: false,
        expectedEmail,
        invalidScope: true,
        apiUnavailable: true,
        enterpriseRestricted: true,
        title: 'Google Keep API unavailable',
        error:
          'Direct Google Keep import is currently unavailable for this Google account. You can still import all your notes using Google Takeout.',
      };
    }

    return {
      ok: false,
      expectedEmail,
      title: 'Google authorization failed',
      error: "We couldn't connect to Google Keep. Please check your Google permissions and try again.",
    };
  }
}

function flattenKeepApiListItems(
  items: any[],
  depth = 0,
  prefixId = 'item'
): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    if (!raw || typeof raw !== 'object') continue;
    const text = String(raw.text?.text ?? '').trim();
    const indent = depth > 0 ? `${'  '.repeat(depth)}↳ ` : '';
    if (text || !Array.isArray(raw.childListItems) || raw.childListItems.length === 0) {
      out.push({
        id: `${prefixId}_${depth}_${i}_${safeRandomId().slice(0, 6)}`,
        text: `${indent}${text}`,
        isChecked: Boolean(raw.checked),
      });
    }
    if (Array.isArray(raw.childListItems) && raw.childListItems.length > 0) {
      out.push(...flattenKeepApiListItems(raw.childListItems, depth + 1, `${prefixId}_${i}`));
    }
  }
  return out;
}

async function fetchWithKeepRetry(
  url: string,
  accessToken: string,
  signal?: AbortSignal,
  timeoutMs = 15_000
): Promise<Response> {
  const maxAttempts = 4;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      const abortErr: any = new Error('Import cancelled.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const attemptCtrl = new AbortController();
    const onCallerAbort = () => attemptCtrl.abort();
    if (signal) {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      attemptCtrl.abort();
    }, timeoutMs);

    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: attemptCtrl.signal,
      });

      if (res.status === 429 || (res.status >= 500 && res.status <= 504)) {
        if (attempt < maxAttempts) {
          const retryAfter = Number(res.headers.get('Retry-After'));
          const baseDelay =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 15_000)
              : Math.min(700 * Math.pow(2, attempt - 1), 6000);
          const jitter = Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, baseDelay + jitter));
          continue;
        }
      }

      return res;
    } catch (err: any) {
      if (signal?.aborted && !timedOut) {
        const abortErr: any = new Error('Import cancelled.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      lastError = timedOut ? new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`) : err;
      if (attempt < maxAttempts) {
        const delay = 600 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200);
        await new Promise((r) => setTimeout(r, delay));
      }
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  const netErr: any = new Error(
    'Unable to reach Google Keep right now due to a network interruption or timeout. Please check your connection and try again.'
  );
  netErr.isNetworkError = true;
  netErr.cause = lastError;
  throw netErr;
}

export async function fetchAllGoogleKeepApiNotes(
  accessToken: string,
  onProgress?: (count: number) => void,
  signal?: AbortSignal
): Promise<ParsedKeepNote[]> {
  const parsed: ParsedKeepNote[] = [];
  let pageToken = '';
  const seenTokens = new Set<string>();

  do {
    const url = new URL('https://keep.googleapis.com/v1/notes');
    url.searchParams.set('pageSize', '100');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetchWithKeepRetry(url.toString(), accessToken, signal);

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as any;
      const rawMsg = String(
        errData?.error?.message || `Google Keep API returned HTTP ${res.status}`
      );
      const status = res.status;

      console.warn('[GoogleKeep] API notes endpoint returned error:', {
        status,
        message: rawMsg,
      });

      if (status === 401) {
        clearGoogleKeepAuthCache();
        const err: any = new Error(
          'Google Keep access has expired or was revoked. Reconnect your Google account to continue.'
        );
        err.isExpired = true;
        err.status = 401;
        throw err;
      }

      if (status === 403) {
        const lower = rawMsg.toLowerCase();
        if (lower.includes('insufficient') || lower.includes('scope')) {
          cachedKeepHasScope = false;
          cachedKeepApiVerified = false;
          const err: any = new Error(
            'Google Keep access has been revoked or permission is missing. Reconnect your Google account to continue.'
          );
          err.isInsufficientScope = true;
          err.status = 403;
          err.title = 'Permission revoked';
          throw err;
        }
        cachedKeepApiVerified = false;
        const err: any = new Error(
          'Direct Google Keep import is currently unavailable for this Google account. You can still import all your notes using Google Takeout.'
        );
        err.apiUnavailable = true;
        err.status = 403;
        throw err;
      }

      const err: any = new Error(
        'Unable to retrieve Google Keep notes right now. You can retry or import via Google Takeout.'
      );
      err.status = status;
      throw err;
    }

    const data = (await res.json()) as {
      notes?: any[];
      nextPageToken?: string;
    };

    const rawNotes = Array.isArray(data.notes) ? data.notes : [];
    for (const raw of rawNotes) {
      const keepName = String(raw?.name || '');
      if (!keepName) continue;

      let textContent = String(raw?.body?.text?.text || '');
      const listItemsRaw = Array.isArray(raw?.body?.list?.listItems)
        ? raw.body.list.listItems
        : [];
      const checklist = flattenKeepApiListItems(listItemsRaw, 0, keepName.replace(/\W+/g, '_'));

      const labels = Array.isArray(raw?.labels)
        ? raw.labels
            .map((l: any) => String(l?.name || l || '').trim())
            .filter(Boolean)
        : [];

      // Preserve collaborators / permissions metadata cleanly if present
      if (Array.isArray(raw?.permissions) && raw.permissions.length > 0) {
        const sharedEmails = raw.permissions
          .map((p: any) => String(p?.email || p?.family?.email || '').trim())
          .filter(Boolean);
        if (sharedEmails.length > 0) {
          const footer = `[Google Keep collaborators: ${sharedEmails.join(', ')}]`;
          textContent = textContent ? `${textContent}\n\n${footer}` : footer;
        }
      }

      const createdAt = raw?.createTime ? Date.parse(raw.createTime) || Date.now() : Date.now();
      const updatedAt = raw?.updateTime ? Date.parse(raw.updateTime) || createdAt : createdAt;

      const attachments: ParsedKeepAttachment[] = [];
      const unsupportedAttachments: string[] = [];
      if (Array.isArray(raw?.attachments)) {
        for (let idx = 0; idx < raw.attachments.length; idx++) {
          const att = raw.attachments[idx];
          const attName = String(att?.name || '');
          const mimeTypes: string[] = Array.isArray(att?.mimeType)
            ? att.mimeType.map(String)
            : att?.mimeType
              ? [String(att.mimeType)]
              : [];
          const primaryMime =
            mimeTypes.find((m) => m.startsWith('image/') || m.startsWith('audio/')) ||
            mimeTypes[0] ||
            '';
          if (!attName || (!primaryMime.startsWith('image/') && !primaryMime.startsWith('audio/'))) {
            if (primaryMime) unsupportedAttachments.push(primaryMime);
            continue;
          }
          const isAudio = primaryMime.startsWith('audio/');
          const ext = primaryMime.split('/')[1]?.split(';')[0] || (isAudio ? 'mp3' : 'png');
          attachments.push({
            kind: isAudio ? 'audio' : 'image',
            filename: `keep-${idx + 1}.${ext}`,
            mimeType: primaryMime,
            apiAttachmentName: attName,
            loadBlob: async () => {
              const mediaUrl = `https://keep.googleapis.com/v1/${attName}?mimeType=${encodeURIComponent(
                primaryMime
              )}&alt=media`;
              const mediaRes = await fetchWithKeepRetry(mediaUrl, accessToken, signal);
              if (!mediaRes.ok) {
                throw new Error(`Failed to download Keep attachment (${mediaRes.status})`);
              }
              return mediaRes.blob();
            },
          });
        }
      }

      if (unsupportedAttachments.length > 0) {
        const noteFooter = `[Note conversion: unsupported Keep attachment type(s): ${unsupportedAttachments.join(', ')}]`;
        textContent = textContent ? `${textContent}\n\n${noteFooter}` : noteFooter;
      }

      parsed.push({
        externalKeepId: keepName,
        title: String(raw?.title || ''),
        content: textContent,
        checklist,
        labels,
        color: normalizeHexColor(raw?.color),
        isPinned: Boolean(raw?.pinned),
        isArchived: Boolean(raw?.archived),
        isInTrash: Boolean(raw?.trashed),
        createdAt,
        updatedAt,
        method: 'google_keep_api',
        attachments,
      });
    }

    onProgress?.(parsed.length);
    const nextToken = String(data.nextPageToken || '');
    if (nextToken && seenTokens.has(nextToken)) {
      break;
    }
    if (nextToken) seenTokens.add(nextToken);
    pageToken = nextToken;
  } while (pageToken);

  return parsed;
}

async function computeFingerprintId(payload: string): Promise<string> {
  try {
    const encoded = new TextEncoder().encode(payload);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `takeout:${hex.slice(0, 32)}`;
  } catch {
    let hash = 2166136261;
    for (let i = 0; i < payload.length; i++) {
      hash ^= payload.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `takeout:${(hash >>> 0).toString(16)}`;
  }
}

function isSupportedMediaMime(mime: string, filename: string): 'image' | 'audio' | null {
  const m = mime.toLowerCase();
  const f = filename.toLowerCase();
  if (
    m.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(f)
  ) {
    return 'image';
  }
  if (
    m.startsWith('audio/') ||
    /\.(mp3|m4a|wav|ogg|opus|aac|flac|webm|3gp|amr)$/i.test(f)
  ) {
    return 'audio';
  }
  return null;
}

function inferMimeFromFilename(filename: string, rawMime?: string): string {
  const clean = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (clean && clean !== 'application/octet-stream') return clean;
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return inferAudioMimeType(filename, rawMime);
}

function parseTakeoutTimestamp(usec: unknown, fallback: number): number {
  const num = Number(usec);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return num > 1e14 ? Math.round(num / 1000) : num > 1e11 ? Math.round(num) : Math.round(num * 1000);
}

function extractPlainTextFromSafeHtml(html: string): string {
  if (!html || typeof DOMParser === 'undefined') return '';
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    // Convert block breaks cleanly
    doc.querySelectorAll('br').forEach((el) => el.replaceWith('\n'));
    doc.querySelectorAll('p, div, li').forEach((el) => {
      if (el.lastChild && el.lastChild.nodeType === 3) {
        el.append('\n');
      }
    });
    return (doc.body?.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return '';
  }
}

function looksLikeGoogleKeepTakeoutJson(obj: any): boolean {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return (
    'textContent' in obj ||
    'textContentHtml' in obj ||
    'listContent' in obj ||
    'isPinned' in obj ||
    'isArchived' in obj ||
    'isTrashed' in obj ||
    'userEditedTimestampUsec' in obj ||
    'createdTimestampUsec' in obj
  );
}

const DANGEROUS_EXTENSIONS = new Set([
  'exe', 'bat', 'cmd', 'sh', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'mjs', 'cjs',
  'msi', 'dll', 'scr', 'pif', 'com', 'php', 'py', 'rb', 'pl', 'jar', 'apk',
]);

function isSafeArchiveEntryPath(rawPath: string): { safe: boolean; normalized: string } {
  if (!rawPath || rawPath.includes('\0') || rawPath.length > 512) {
    return { safe: false, normalized: '' };
  }
  const normalized = rawPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    return { safe: false, normalized: '' };
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      return { safe: false, normalized: '' };
    }
  }
  const baseName = segments[segments.length - 1] || '';
  if (!baseName) return { safe: false, normalized: '' };
  const ext = baseName.includes('.') ? baseName.split('.').pop()!.toLowerCase() : '';
  if (DANGEROUS_EXTENSIONS.has(ext)) {
    return { safe: false, normalized: '' };
  }
  return { safe: true, normalized };
}

function findZipAttachmentEntry(
  zipEntries: Map<string, JSZip.JSZipObject>,
  noteFilePath: string,
  filePath: string
): JSZip.JSZipObject | null {
  const pathCheck = isSafeArchiveEntryPath(filePath.replace(/^\/+/, ''));
  if (!pathCheck.safe) return null;
  const cleanFilePath = pathCheck.normalized;
  const noteDir = noteFilePath.includes('/')
    ? noteFilePath.slice(0, noteFilePath.lastIndexOf('/') + 1)
    : '';
  const baseName = cleanFilePath.split('/').pop() || cleanFilePath;
  const stem = baseName.replace(/\.[^.]+$/, '');

  const candidates = [
    `${noteDir}${cleanFilePath}`,
    cleanFilePath,
    `Takeout/Keep/${cleanFilePath}`,
    `Keep/${cleanFilePath}`,
    `${noteDir}${baseName}`,
  ];
  for (const cand of candidates) {
    const exact = zipEntries.get(cand.toLowerCase());
    if (exact) return exact;
  }

  for (const [key, entry] of zipEntries.entries()) {
    const entryBase = key.split('/').pop() || '';
    if (entryBase === baseName.toLowerCase()) return entry;
    if (stem && entryBase.startsWith(`${stem.toLowerCase()}.`)) return entry;
  }
  return null;
}

function parseGoogleKeepTakeoutHtml(
  htmlString: string
): {
  title: string;
  content: string;
  checklist: ChecklistItem[];
  labels: string[];
  color: string;
  isPinned: boolean;
  isArchived: boolean;
  isInTrash: boolean;
  createdAt: number;
  attachmentPaths: string[];
} | null {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(htmlString, 'text/html');
  const noteRoot = doc.querySelector('.note');
  if (!noteRoot) return null;

  const classTokens = Array.from(noteRoot.classList).map((c) => c.toUpperCase());
  const isPinned = noteRoot.classList.contains('pinned');
  const isArchived = noteRoot.classList.contains('archived');
  const isInTrash = noteRoot.classList.contains('trashed');
  let detectedColor = '#FFFFFF';
  for (const token of classTokens) {
    const mapped = normalizeHexColor(token);
    if (mapped !== '#FFFFFF' || token === 'DEFAULT' || token === 'WHITE') {
      detectedColor = mapped;
      if (mapped !== '#FFFFFF') break;
    }
  }

  const title = (doc.querySelector('.note .title')?.textContent || '').trim();
  const headingRaw = (doc.querySelector('.note .heading')?.textContent || '').trim();
  const parsedHeading = headingRaw ? Date.parse(headingRaw) : NaN;
  const createdAt = Number.isFinite(parsedHeading) ? parsedHeading : Date.now();

  const checklist: ChecklistItem[] = [];
  const listNodes = doc.querySelectorAll('.note ul.list li.listitem');
  listNodes.forEach((li, idx) => {
    const isChecked =
      li.classList.contains('checked') ||
      (li.querySelector('.bullet')?.textContent || '').includes('☑');
    const textEl = li.querySelector('.text');
    const text = (textEl ? textEl.textContent : li.textContent || '')
      .replace(/^[☐☑]\s*/, '')
      .trim();
    if (text) {
      checklist.push({
        id: `keep_html_ci_${idx}_${safeRandomId().slice(0, 6)}`,
        text,
        isChecked,
      });
    }
  });

  const contentEl = doc.querySelector('.note .content');
  let content = '';
  if (contentEl && checklist.length === 0) {
    contentEl.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    content = (contentEl.textContent || '').trim();
  }

  const labels: string[] = [];
  doc.querySelectorAll('.note .labels .label').forEach((lbl) => {
    const name = (lbl.textContent || '').trim();
    if (name && !labels.includes(name)) labels.push(name);
  });

  const attachmentPaths: string[] = [];
  doc.querySelectorAll('.note .attachments img, .note .attachments audio, .note .attachments a').forEach((el) => {
    const ref = el.getAttribute('src') || el.getAttribute('href') || '';
    if (ref && !ref.startsWith('http://') && !ref.startsWith('https://') && !ref.startsWith('data:')) {
      attachmentPaths.push(ref);
    }
  });

  return {
    title,
    content,
    checklist,
    labels,
    color: detectedColor,
    isPinned,
    isArchived,
    isInTrash,
    createdAt,
    attachmentPaths,
  };
}

export async function parseGoogleKeepTakeoutFiles(
  files: File[]
): Promise<ParsedKeepNote[]> {
  if (!files || files.length === 0) {
    throw new Error('Please choose a Google Takeout .zip archive, .json, or .html Keep files.');
  }

  const MAX_SINGLE_FILE_BYTES = 500 * 1024 * 1024;
  const MAX_ZIP_ENTRIES = 25_000;
  const MAX_TOTAL_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;

  const allowedLooseExts = new Set([
    'zip', 'json', 'html', 'htm',
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'heif',
    'mp3', 'm4a', 'wav', 'ogg', 'opus', 'aac', 'flac', 'webm', '3gp', 'amr',
  ]);

  for (const file of files) {
    if (file.size > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`File "${file.name}" exceeds the 500 MB upload limit.`);
    }
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!allowedLooseExts.has(ext)) {
      throw new Error(
        `Unsupported file "${file.name}". Please upload a Google Takeout .zip archive or Google Keep .json / .html files.`
      );
    }
  }

  const parsed: ParsedKeepNote[] = [];
  const rawJsonItems: Array<{
    jsonPath: string;
    stemKey: string;
    data: any;
    resolveAttachmentBlob?: (filePath: string) => Promise<Blob | null>;
  }> = [];
  const rawHtmlItems: Array<{
    htmlPath: string;
    stemKey: string;
    html: string;
    resolveAttachmentBlob?: (filePath: string) => Promise<Blob | null>;
  }> = [];

  const looseFilesByName = new Map<string, File>();
  for (const file of files) {
    looseFilesByName.set(file.name.toLowerCase(), file);
  }

  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      let zip: JSZip;
      try {
        zip = await JSZip.loadAsync(file);
      } catch {
        throw new Error(`"${file.name}" is not a valid ZIP archive.`);
      }

      const entryMap = new Map<string, JSZip.JSZipObject>();
      const jsonEntries: Array<{ path: string; entry: JSZip.JSZipObject }> = [];
      const htmlEntries: Array<{ path: string; entry: JSZip.JSZipObject }> = [];
      let entryCount = 0;
      let cumulativeUncompressed = 0;

      zip.forEach((relPath, entry) => {
        if (entry.dir) return;
        entryCount++;
        if (entryCount > MAX_ZIP_ENTRIES) return;
        if (relPath.startsWith('__MACOSX/') || relPath.includes('/__MACOSX/')) return;

        const check = isSafeArchiveEntryPath(relPath);
        if (!check.safe) {
          throw new Error(
            `Security check rejected unsafe archive entry path "${relPath}".`
          );
        }

        const uncompressed = Number((entry as any)?._data?.uncompressedSize || 0);
        if (Number.isFinite(uncompressed) && uncompressed > 0) {
          cumulativeUncompressed += uncompressed;
        }

        const normLower = check.normalized.toLowerCase();
        entryMap.set(normLower, entry);
        if (normLower.endsWith('.json')) {
          jsonEntries.push({ path: check.normalized, entry });
        } else if (normLower.endsWith('.html') || normLower.endsWith('.htm')) {
          htmlEntries.push({ path: check.normalized, entry });
        }
      });

      if (entryCount > MAX_ZIP_ENTRIES) {
        throw new Error('This ZIP archive contains too many files to process safely.');
      }
      if (cumulativeUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('Archive extracted size exceeds the 500 MB safety limit.');
      }

      for (const { path, entry } of jsonEntries) {
        try {
          const text = await entry.async('string');
          const data = JSON.parse(text);
          if (looksLikeGoogleKeepTakeoutJson(data)) {
            const stemKey = path.replace(/\.json$/i, '').toLowerCase();
            rawJsonItems.push({
              jsonPath: path,
              stemKey,
              data,
              resolveAttachmentBlob: async (attPath: string) => {
                const matched = findZipAttachmentEntry(entryMap, path, attPath);
                if (!matched) return null;
                return matched.async('blob');
              },
            });
          }
        } catch {
          // Ignore non-note JSON files (e.g. Labels.json / archive_browser)
        }
      }

      for (const { path, entry } of htmlEntries) {
        try {
          const stemKey = path.replace(/\.(html|htm)$/i, '').toLowerCase();
          if (stemKey.endsWith('/index') || stemKey === 'index') continue;
          const html = await entry.async('string');
          rawHtmlItems.push({
            htmlPath: path,
            stemKey,
            html,
            resolveAttachmentBlob: async (attPath: string) => {
              const matched = findZipAttachmentEntry(entryMap, path, attPath);
              if (!matched) return null;
              return matched.async('blob');
            },
          });
        } catch {
          // Ignore unreadable HTML
        }
      }
    } else if (lower.endsWith('.json')) {
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const list = Array.isArray(data) ? data : [data];
        const stemKey = file.name.replace(/\.json$/i, '').toLowerCase();
        for (const item of list) {
          if (looksLikeGoogleKeepTakeoutJson(item)) {
            rawJsonItems.push({
              jsonPath: file.name,
              stemKey,
              data: item,
              resolveAttachmentBlob: async (attPath: string) => {
                const check = isSafeArchiveEntryPath(attPath.replace(/^\/+/, ''));
                if (!check.safe) return null;
                const base = check.normalized.split('/').pop()?.toLowerCase() || '';
                return (
                  looseFilesByName.get(check.normalized.toLowerCase()) ||
                  looseFilesByName.get(base) ||
                  null
                );
              },
            });
          }
        }
      } catch {
        // Ignore unreadable JSON file
      }
    } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
      try {
        const html = await file.text();
        const stemKey = file.name.replace(/\.(html|htm)$/i, '').toLowerCase();
        rawHtmlItems.push({
          htmlPath: file.name,
          stemKey,
          html,
          resolveAttachmentBlob: async (attPath: string) => {
            const check = isSafeArchiveEntryPath(attPath.replace(/^\/+/, ''));
            if (!check.safe) return null;
            const base = check.normalized.split('/').pop()?.toLowerCase() || '';
            return (
              looseFilesByName.get(check.normalized.toLowerCase()) ||
              looseFilesByName.get(base) ||
              null
            );
          },
        });
      } catch {
        // Ignore unreadable HTML file
      }
    }
  }

  const parsedJsonStems = new Set<string>();

  for (const item of rawJsonItems) {
    parsedJsonStems.add(item.stemKey);
    const raw = item.data;
    const title = String(raw.title || '');
    let content = String(raw.textContent || '');
    if (!content && typeof raw.textContentHtml === 'string' && raw.textContentHtml.trim()) {
      content = extractPlainTextFromSafeHtml(raw.textContentHtml);
    }

    const rawList = Array.isArray(raw.listContent) ? raw.listContent : [];
    const checklist: ChecklistItem[] = rawList.map((entry: any, idx: number) => ({
      id: `keep_ci_${idx}_${safeRandomId().slice(0, 6)}`,
      text: String(entry?.text || ''),
      isChecked: Boolean(entry?.isChecked),
    }));

    if (Array.isArray(raw.annotations) && raw.annotations.length > 0) {
      const extraUrls: string[] = [];
      for (const ann of raw.annotations) {
        const u = String(ann?.url || '').trim();
        if (u && (u.startsWith('https://') || u.startsWith('http://')) && !content.includes(u)) {
          extraUrls.push(u);
        }
      }
      if (extraUrls.length > 0) {
        content = content ? `${content}\n\n${extraUrls.join('\n')}` : extraUrls.join('\n');
      }
    }

    if (Array.isArray(raw.sharees) && raw.sharees.length > 0) {
      const shareEmails = raw.sharees
        .map((s: any) => String(s?.email || '').trim())
        .filter(Boolean);
      if (shareEmails.length > 0) {
        const shareNote = `[Google Keep collaborators: ${shareEmails.join(', ')}]`;
        content = content ? `${content}\n\n${shareNote}` : shareNote;
      }
    }

    const labels: string[] = Array.isArray(raw.labels)
      ? raw.labels
          .map((l: any) => String(l?.name || l || '').trim())
          .filter(Boolean)
      : [];

    const now = Date.now();
    const createdAt = parseTakeoutTimestamp(raw.createdTimestampUsec, now);
    const updatedAt = parseTakeoutTimestamp(raw.userEditedTimestampUsec, createdAt);

    const fingerprintInput = JSON.stringify({
      title,
      content,
      checklist: checklist.map((c) => ({ t: c.text, c: c.isChecked })),
      labels,
      createdTimestampUsec: raw.createdTimestampUsec || createdAt,
    });
    const externalKeepId = await computeFingerprintId(fingerprintInput);

    const attachments: ParsedKeepAttachment[] = [];
    if (Array.isArray(raw.attachments) && item.resolveAttachmentBlob) {
      const resolver = item.resolveAttachmentBlob;
      for (const att of raw.attachments) {
        const filePath = String(att?.filePath || '');
        if (!filePath) continue;
        const mimeType = inferMimeFromFilename(filePath, att?.mimetype);
        const kind = isSupportedMediaMime(mimeType, filePath);
        if (!kind) continue;
        const filename = filePath.split('/').pop() || `attachment-${attachments.length + 1}`;
        attachments.push({
          kind,
          filename,
          mimeType,
          loadBlob: async () => {
            const blob = await resolver(filePath);
            if (!blob) {
              throw new Error(`Attachment "${filename}" was not found in the Takeout export.`);
            }
            return blob;
          },
        });
      }
    }

    parsed.push({
      externalKeepId,
      title,
      content,
      checklist,
      labels,
      color: normalizeHexColor(raw.color),
      isPinned: Boolean(raw.isPinned),
      isArchived: Boolean(raw.isArchived),
      isInTrash: Boolean(raw.isTrashed),
      createdAt,
      updatedAt,
      method: 'google_takeout',
      attachments,
    });
  }

  // Fallback: parse Keep HTML notes that do NOT have a paired JSON file
  for (const htmlItem of rawHtmlItems) {
    if (parsedJsonStems.has(htmlItem.stemKey)) continue;
    const extracted = parseGoogleKeepTakeoutHtml(htmlItem.html);
    if (!extracted) continue;

    const fingerprintInput = JSON.stringify({
      title: extracted.title,
      content: extracted.content,
      checklist: extracted.checklist.map((c) => ({ t: c.text, c: c.isChecked })),
      labels: extracted.labels,
      createdAt: extracted.createdAt,
    });
    const externalKeepId = await computeFingerprintId(fingerprintInput);

    const attachments: ParsedKeepAttachment[] = [];
    if (htmlItem.resolveAttachmentBlob) {
      const resolver = htmlItem.resolveAttachmentBlob;
      for (const attPath of extracted.attachmentPaths) {
        const mimeType = inferMimeFromFilename(attPath);
        const kind = isSupportedMediaMime(mimeType, attPath);
        if (!kind) continue;
        const filename = attPath.split('/').pop() || `attachment-${attachments.length + 1}`;
        attachments.push({
          kind,
          filename,
          mimeType,
          loadBlob: async () => {
            const blob = await resolver(attPath);
            if (!blob) {
              throw new Error(`Attachment "${filename}" was not found in the Takeout export.`);
            }
            return blob;
          },
        });
      }
    }

    parsed.push({
      externalKeepId,
      title: extracted.title,
      content: extracted.content,
      checklist: extracted.checklist,
      labels: extracted.labels,
      color: extracted.color,
      isPinned: extracted.isPinned,
      isArchived: extracted.isArchived,
      isInTrash: extracted.isInTrash,
      createdAt: extracted.createdAt,
      updatedAt: extracted.createdAt,
      method: 'google_takeout',
      attachments,
    });
  }

  return parsed;
}

const KEEP_CHECKPOINT_PREFIX = 'tgk_keep_ckpt_';

export function loadKeepImportCheckpoint(uid: string): KeepImportCheckpoint | null {
  if (!uid || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${KEEP_CHECKPOINT_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.uid !== uid || !Array.isArray(parsed.completedExternalIds)) {
      return null;
    }
    return parsed as KeepImportCheckpoint;
  } catch {
    return null;
  }
}

export function saveKeepImportCheckpoint(
  uid: string,
  checkpoint: KeepImportCheckpoint | null
): void {
  if (!uid || typeof localStorage === 'undefined') return;
  try {
    const key = `${KEEP_CHECKPOINT_PREFIX}${uid}`;
    if (!checkpoint) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(checkpoint));
    }
  } catch {
    // Non-blocking
  }
}

async function computeStableKeepNoteDocId(uid: string, externalKeepId: string): Promise<string> {
  const input = `gkeep:${uid}:${externalKeepId}`;
  try {
    const encoded = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `gkeep_${hex.slice(0, 32)}`;
  } catch {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `gkeep_${(hash >>> 0).toString(16)}_${externalKeepId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20)}`;
  }
}

async function withPromiseTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    const err: any = new Error('Operation cancelled.');
    err.name = 'AbortError';
    throw err;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        if (timeoutMs > 0) {
          timer = setTimeout(() => {
            const err: any = new Error(`${label} timed out`);
            err.isTimeout = true;
            reject(err);
          }, timeoutMs);
        }
        if (signal) {
          onAbort = () => {
            const err: any = new Error('Operation cancelled.');
            err.name = 'AbortError';
            reject(err);
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function isAbortLikeError(err: any): boolean {
  return err?.name === 'AbortError' || /cancelled|aborted/i.test(String(err?.message || ''));
}

async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 300;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      const err: any = new Error('Operation cancelled.');
      err.name = 'AbortError';
      throw err;
    }
    try {
      return await fn();
    } catch (err: any) {
      if (isAbortLikeError(err)) throw err;
      lastError = err;
      const code = String(err?.code || '');
      const status = Number(err?.status || 0);
      if (
        code === 'permission-denied' ||
        code === 'unauthenticated' ||
        status === 401 ||
        status === 403
      ) {
        throw err;
      }
      if (attempt < maxAttempts) {
        const jitter = Math.floor(Math.random() * 120);
        const delay = Math.min(4000, baseDelayMs * Math.pow(2, attempt - 1)) + jitter;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastError;
}

async function runConcurrentPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;

  const workers = Array.from({ length: limit }, async () => {
    while (true) {
      if (signal?.aborted) break;
      const nextIdx = cursor++;
      if (nextIdx >= items.length) break;
      await worker(items[nextIdx], nextIdx);
    }
  });

  await Promise.all(workers);
}

async function defaultUploadKeepAttachment(params: {
  uid: string;
  noteId: string;
  displayTitle: string;
  attachment: ParsedKeepAttachment;
  signal?: AbortSignal;
  onRegisterFallback?: (primary: string, fallback: string) => void;
}): Promise<{ kind: 'image' | 'audio'; url: string }> {
  const { noteId, attachment, signal, onRegisterFallback } = params;
  const rawBlob = await withPromiseTimeout(
    attachment.loadBlob(),
    25_000,
    `Loading "${attachment.filename}"`,
    signal
  );
  if (!rawBlob || rawBlob.size === 0) {
    throw new Error(`Attachment "${attachment.filename}" is empty.`);
  }

  if (attachment.kind === 'image') {
    const file = new File([rawBlob], attachment.filename, {
      type: attachment.mimeType || rawBlob.type || 'image/jpeg',
    });
    const compressed = await withPromiseTimeout(
      compressImageFile(file),
      20_000,
      `Compressing "${attachment.filename}"`,
      signal
    );
    const attachmentId = safeRandomId();
    const res = await withPromiseTimeout(
      api.uploadMedia({
        attachmentId,
        noteId,
        kind: 'image',
        filename: attachment.filename,
        mimeType: compressed.mimeType,
        base64Data: compressed.base64,
        thumbnailBase64: compressed.thumbnailBase64 || undefined,
        width: compressed.width,
        height: compressed.height,
        sourcePlatform: 'web',
      }),
      35_000,
      `Uploading "${attachment.filename}"`,
      signal
    );
    if (res.url && res.fallbackUrl && res.url !== res.fallbackUrl) {
      onRegisterFallback?.(res.url, res.fallbackUrl);
    }
    if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
      onRegisterFallback?.(res.publicUrl, res.fallbackUrl);
    }
    await cacheMediaDataUrl(res.url, compressed.base64).catch(() => {});
    if (compressed.thumbnailBase64) {
      await cacheMediaDataUrl(res.url, compressed.thumbnailBase64, true).catch(() => {});
    }
    return { kind: 'image', url: res.url };
  }

  if (rawBlob.size > 20 * 1024 * 1024) {
    throw new Error(`Audio "${attachment.filename}" exceeds the 20 MB limit.`);
  }
  const base64Data = await withPromiseTimeout(
    blobToBase64(rawBlob),
    15_000,
    `Encoding "${attachment.filename}"`,
    signal
  );
  const attachmentId = safeRandomId();
  const mimeType = inferAudioMimeType(
    attachment.filename,
    attachment.mimeType || rawBlob.type
  );
  const res = await withPromiseTimeout(
    api.uploadMedia({
      attachmentId,
      noteId,
      kind: 'audio',
      filename: attachment.filename,
      mimeType,
      base64Data,
      sourcePlatform: 'web',
    }),
    35_000,
    `Uploading "${attachment.filename}"`,
    signal
  );
  if (res.url && res.fallbackUrl && res.url !== res.fallbackUrl) {
    onRegisterFallback?.(res.url, res.fallbackUrl);
  }
  await cacheMediaDataUrl(res.url, base64Data).catch(() => {});
  return { kind: 'audio', url: res.url };
}

export async function importParsedKeepNotes(options: {
  uid: string;
  userEmail: string;
  parsedNotes: ParsedKeepNote[];
  existingNotes: Note[];
  reimportMode?: 'skip_existing' | 'update_imported';
  onlyExternalIds?: Set<string>;
  skipCompletedExternalIds?: Set<string>;
  concurrency?: number;
  batchSize?: number;
  attachmentConcurrency?: number;
  signal?: AbortSignal;
  attachmentSignal?: AbortSignal;
  onProgress?: (progress: KeepImportProgress) => void;
  onNotesPhaseComplete?: (info: {
    totalDiscovered: number;
    alreadyImportedCount: number;
    totalEligible: number;
    importedCount: number;
    updatedCount: number;
    skippedDuplicates: number;
    failedCount: number;
    attachmentsTotal: number;
  }) => void;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  adapters?: KeepImportAdapters;
}): Promise<KeepImportResult> {
  const {
    uid,
    userEmail,
    parsedNotes,
    existingNotes,
    reimportMode = 'skip_existing',
    onlyExternalIds,
    skipCompletedExternalIds,
    concurrency = 5,
    batchSize = 10,
    attachmentConcurrency = 3,
    signal,
    attachmentSignal,
    onProgress,
    onNotesPhaseComplete,
    onRegisterFallback,
    adapters,
  } = options;

  const startedAt = Date.now();
  const workerConcurrency = Math.max(1, Math.min(10, Math.round(concurrency)));
  const chunkBatchSize = Math.max(1, Math.min(50, Math.round(batchSize)));
  const mediaConcurrency = Math.max(1, Math.min(6, Math.round(attachmentConcurrency)));

  const persistBatch = adapters?.persistBatch || batchUpsertNotesInFirestore;
  const persistSingleCreate = adapters?.persistSingleCreate || createNoteInFirestore;
  const persistSingleUpdate = adapters?.persistSingleUpdate || updateNoteInFirestore;
  const uploadAttachmentFn = adapters?.uploadAttachment || defaultUploadKeepAttachment;

  // Preload ONLY imported Google Keep notes belonging to uid (manual user notes are never touched)
  const existingImportedByExternalId = new Map<string, Note>();
  for (const note of existingNotes) {
    if (
      note.userId === uid &&
      note.importSource === 'google_keep' &&
      note.externalKeepId
    ) {
      existingImportedByExternalId.set(note.externalKeepId, note);
    }
  }

  // Step 1: Pre-classify every discovered note upfront for mathematically accurate progress
  interface EligibleEntry {
    item: ParsedKeepNote;
    existingMatch: Note | null;
    targetNoteId: string;
    displayTitle: string;
  }

  const totalDiscovered = parsedNotes.length;
  const seenInBatch = new Set<string>();
  const eligibleEntries: EligibleEntry[] = [];
  let alreadyImportedCount = 0;
  let intraBatchSkipped = 0;
  let invalidSkipped = 0;
  let plannedAttachmentsTotal = 0;

  for (let i = 0; i < totalDiscovered; i++) {
    const item = parsedNotes[i];
    if (!item || !item.externalKeepId) {
      invalidSkipped++;
      continue;
    }

    const hasContent =
      item.title.trim().length > 0 ||
      item.content.trim().length > 0 ||
      item.checklist.length > 0 ||
      item.attachments.length > 0;
    if (!hasContent) {
      invalidSkipped++;
      continue;
    }

    if (onlyExternalIds && !onlyExternalIds.has(item.externalKeepId)) {
      continue;
    }

    if (seenInBatch.has(item.externalKeepId)) {
      intraBatchSkipped++;
      continue;
    }
    seenInBatch.add(item.externalKeepId);

    if (skipCompletedExternalIds?.has(item.externalKeepId)) {
      alreadyImportedCount++;
      continue;
    }

    const existingMatch = existingImportedByExternalId.get(item.externalKeepId) || null;
    if (existingMatch && reimportMode === 'skip_existing') {
      alreadyImportedCount++;
      continue;
    }

    const displayTitle =
      item.title.trim() ||
      item.content.trim().split('\n')[0]?.slice(0, 48) ||
      (item.checklist[0]?.text || '').slice(0, 48) ||
      `Google Keep note ${i + 1}`;

    const targetNoteId = existingMatch
      ? existingMatch.id
      : await computeStableKeepNoteDocId(uid, item.externalKeepId);

    eligibleEntries.push({
      item,
      existingMatch,
      targetNoteId,
      displayTitle,
    });
    plannedAttachmentsTotal += item.attachments.length;
  }

  const totalEligible = eligibleEntries.length;
  const skippedDuplicates = alreadyImportedCount + intraBatchSkipped;

  let importedCount = 0;
  let updatedCount = 0;
  let failedCount = 0;
  let attachmentsTotal = plannedAttachmentsTotal;
  let attachmentsCompleted = 0;
  let attachmentsFailed = 0;

  const completedExternalIds = new Set<string>(
    skipCompletedExternalIds ? Array.from(skipCompletedExternalIds) : []
  );
  const failedExternalIdsSet = new Set<string>();
  const failedAttachmentExternalIdsSet = new Set<string>();
  const discoveredLabelsSet = new Set<string>();
  const errors: string[] = [];
  const methodForCheckpoint: 'google_keep_api' | 'google_takeout' =
    parsedNotes[0]?.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout';

  interface AttachmentTask {
    noteId: string;
    externalKeepId: string;
    displayTitle: string;
    attachment: ParsedKeepAttachment;
    existingImageUris: string[];
    existingAudioUris: string[];
  }

  const attachmentTasks: AttachmentTask[] = [];
  let lastEmitAt = 0;

  const emitProgress = (
    phase: KeepImportProgress['phase'],
    currentStage: string,
    currentTitle: string,
    force = false
  ) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmitAt < 85) return;
    lastEmitAt = now;

    const completedEligible = Math.min(totalEligible, importedCount + updatedCount + failedCount);
    const remainingEligible = Math.max(0, totalEligible - completedEligible);
    const notesProgressPct =
      totalEligible === 0
        ? 100
        : phase === 'importing_notes' || phase === 'preparing'
          ? Math.min(99, Math.round((completedEligible / totalEligible) * 100))
          : 100;

    const attachmentsHandled = Math.min(
      attachmentsTotal,
      attachmentsCompleted + attachmentsFailed
    );
    const attachmentsRemaining = Math.max(0, attachmentsTotal - attachmentsHandled);
    const attachmentsProgressPct =
      attachmentsTotal === 0
        ? 100
        : phase === 'done'
          ? 100
          : Math.min(99, Math.round((attachmentsHandled / attachmentsTotal) * 100));

    const totalWorkUnits = totalEligible + attachmentsTotal;
    const completedWorkUnits = completedEligible + attachmentsHandled;
    let progressPct = 0;
    if (phase === 'done') {
      progressPct = 100;
    } else if (totalWorkUnits === 0) {
      progressPct = phase === 'interrupted' ? 0 : 100;
    } else {
      progressPct = Math.min(99, Math.round((completedWorkUnits / totalWorkUnits) * 100));
    }

    onProgress({
      phase,
      totalDiscovered,
      alreadyImportedCount,
      totalEligible,
      completedEligible,
      remainingEligible,
      current: completedEligible,
      total: totalEligible,
      importedCount,
      updatedCount,
      skippedDuplicates,
      intraBatchSkipped,
      invalidSkipped,
      failedCount,
      attachmentsTotal,
      attachmentsCompleted,
      attachmentsFailed,
      attachmentsRemaining,
      notesProgressPct,
      attachmentsProgressPct,
      progressPct,
      concurrency: workerConcurrency,
      currentStage,
      currentTitle,
    });
  };

  emitProgress(
    'preparing',
    'Preparing concurrent import...',
    totalEligible > 0 ? `${totalEligible} notes queued` : 'Checking notes...',
    true
  );

  // Build batch chunks so Phase 1 commits notes rapidly via Firestore WriteBatch workers
  const batchChunks: EligibleEntry[][] = [];
  for (let i = 0; i < eligibleEntries.length; i += chunkBatchSize) {
    batchChunks.push(eligibleEntries.slice(i, i + chunkBatchSize));
  }

  const recordNoteSuccess = (entry: EligibleEntry, now: number) => {
    const { item, existingMatch, targetNoteId, displayTitle } = entry;
    for (const lbl of item.labels) {
      discoveredLabelsSet.add(lbl);
    }
    completedExternalIds.add(item.externalKeepId);

    const existingImageUris = existingMatch ? [...existingMatch.imageUris] : [];
    const existingAudioUris = existingMatch ? [...existingMatch.audioUris] : [];

    existingImportedByExternalId.set(item.externalKeepId, {
      id: targetNoteId,
      userId: uid,
      title: item.title,
      content: item.content,
      color: item.color,
      isPinned: item.isInTrash ? false : item.isPinned,
      isArchived: item.isInTrash ? false : item.isArchived,
      isInTrash: item.isInTrash,
      trashDeletedAt: item.isInTrash ? now : null,
      labels: item.labels,
      checklist: item.checklist,
      imageUris: existingImageUris,
      drawingUris: existingMatch ? [...existingMatch.drawingUris] : [],
      audioUris: existingAudioUris,
      reminderTime: existingMatch?.reminderTime ?? null,
      createdAt: existingMatch?.createdAt ?? item.createdAt,
      updatedAt: item.updatedAt,
      importSource: 'google_keep',
      externalKeepId: item.externalKeepId,
      importedAt: existingMatch?.importedAt ?? now,
      lastSyncedAt: now,
      importedFromEmail: userEmail,
      importedMethod: item.method,
    });

    if (existingMatch) {
      updatedCount++;
    } else {
      importedCount++;
    }

    // Enqueue Priority 3 & 4 attachments separately so they NEVER block saving note text
    if (!existingMatch && item.attachments.length > 0) {
      for (const att of item.attachments) {
        attachmentTasks.push({
          noteId: targetNoteId,
          externalKeepId: item.externalKeepId,
          displayTitle,
          attachment: att,
          existingImageUris,
          existingAudioUris,
        });
      }
    } else if (existingMatch && item.attachments.length > 0) {
      // Updating existing imported note without re-uploading attachments unless missing
      attachmentsTotal = Math.max(0, attachmentsTotal - item.attachments.length);
    }
  };

  const toBatchItem = (entry: EligibleEntry, now: number): BatchUpsertNoteItem => {
    const { item, existingMatch, targetNoteId } = entry;
    if (existingMatch) {
      return {
        id: targetNoteId,
        mode: 'update',
        data: {
          title: item.title,
          content: item.content,
          color: item.color,
          isPinned: item.isInTrash ? false : item.isPinned,
          isArchived: item.isInTrash ? false : item.isArchived,
          isInTrash: item.isInTrash,
          labels: item.labels,
          checklist: item.checklist,
          lastSyncedAt: now,
          importedFromEmail: userEmail,
          importedMethod: item.method,
        },
      };
    }

    return {
      id: targetNoteId,
      mode: 'create',
      data: {
        title: item.title,
        content: item.content,
        color: item.color,
        isPinned: item.isInTrash ? false : item.isPinned,
        isArchived: item.isInTrash ? false : item.isArchived,
        isInTrash: item.isInTrash,
        labels: item.labels,
        checklist: item.checklist,
        imageUris: [],
        drawingUris: [],
        audioUris: [],
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        importSource: 'google_keep',
        externalKeepId: item.externalKeepId,
        importedAt: now,
        lastSyncedAt: now,
        importedFromEmail: userEmail,
        importedMethod: item.method,
      },
    };
  };

  // Phase 1: Parallel Firestore batch note workers (saves Priority 1 & 2 content immediately)
  if (batchChunks.length > 0) {
    emitProgress(
      'importing_notes',
      `Saving notes concurrently (${workerConcurrency} workers)...`,
      eligibleEntries[0]?.displayTitle || 'Importing notes...',
      true
    );

    await runConcurrentPool(
      batchChunks,
      workerConcurrency,
      async (chunk) => {
        if (signal?.aborted) return;
        const now = Date.now();
        const batchPayload = chunk.map((e) => toBatchItem(e, now));
        const chunkLastTitle = chunk[chunk.length - 1]?.displayTitle || 'Notes batch';

        try {
          await retryWithBackoff(
            () => persistBatch(uid, batchPayload, 15_000),
            { maxAttempts: 2, baseDelayMs: 300, signal }
          );
          for (const entry of chunk) {
            recordNoteSuccess(entry, now);
          }
          emitProgress(
            'importing_notes',
            `Saving notes concurrently (${workerConcurrency} workers)...`,
            chunkLastTitle
          );
        } catch (batchErr: any) {
          if (signal?.aborted || isAbortLikeError(batchErr)) return;

          // Isolate failure: fall back to concurrent single-note writes for this small chunk
          await runConcurrentPool(
            chunk,
            workerConcurrency,
            async (entry) => {
              if (signal?.aborted) return;
              const entryNow = Date.now();
              const singleItem = toBatchItem(entry, entryNow);
              try {
                await retryWithBackoff(
                  async () => {
                    if (singleItem.mode === 'create') {
                      await persistSingleCreate(
                        uid,
                        { ...singleItem.data, id: singleItem.id },
                        10_000
                      );
                    } else {
                      await persistSingleUpdate(uid, singleItem.id, singleItem.data, 10_000);
                    }
                  },
                  { maxAttempts: 2, baseDelayMs: 250, signal }
                );
                recordNoteSuccess(entry, entryNow);
              } catch (singleErr: any) {
                if (signal?.aborted || isAbortLikeError(singleErr)) return;
                failedCount++;
                failedExternalIdsSet.add(entry.item.externalKeepId);
                attachmentsTotal = Math.max(
                  0,
                  attachmentsTotal - entry.item.attachments.length
                );
                errors.push(
                  `"${entry.displayTitle}": ${singleErr?.message || 'Failed to save note'}`
                );
              }
              emitProgress(
                'importing_notes',
                `Saving notes concurrently (${workerConcurrency} workers)...`,
                entry.displayTitle
              );
            },
            signal
          );
        }

        // Persist lightweight checkpoint so interrupted runs resume accurately
        saveKeepImportCheckpoint(uid, {
          uid,
          method: methodForCheckpoint,
          reimportMode,
          totalDiscovered,
          completedExternalIds: Array.from(completedExternalIds),
          failedExternalIds: Array.from(failedExternalIdsSet),
          updatedAt: Date.now(),
        });

        // Yield cleanly to keep mobile UI/Cancel button responsive
        await new Promise((r) => setTimeout(r, 0));
      },
      signal
    );
  }

  let interrupted = Boolean(signal?.aborted);
  const completedCountAfterPhase1 = importedCount + updatedCount + failedCount;
  if (completedCountAfterPhase1 < totalEligible && signal?.aborted) {
    interrupted = true;
  }

  if (!interrupted) {
    onNotesPhaseComplete?.({
      totalDiscovered,
      alreadyImportedCount,
      totalEligible,
      importedCount,
      updatedCount,
      skippedDuplicates,
      failedCount,
      attachmentsTotal,
    });
  }

  // Phase 2: Separate non-blocking background attachment worker queue (Priority 3 & 4)
  if (!interrupted && attachmentTasks.length > 0) {
    attachmentsTotal = attachmentTasks.length;
    emitProgress(
      'processing_attachments',
      `Processing ${attachmentTasks.length} attachments in background...`,
      attachmentTasks[0]?.attachment.filename || 'Uploading attachment...',
      true
    );

    const mediaSignal = attachmentSignal || signal;
    const uploadedByNoteId = new Map<
      string,
      { imageUris: string[]; audioUris: string[] }
    >();

    // Track per-note updates sequentially per noteId so imageUris arrays don't race
    const notePatchChain = new Map<string, Promise<void>>();
    const enqueueNoteMediaPatch = (noteId: string, kind: 'image' | 'audio', url: string) => {
      const prev = notePatchChain.get(noteId) || Promise.resolve();
      const next = prev.then(async () => {
        let state = uploadedByNoteId.get(noteId);
        if (!state) {
          state = { imageUris: [], audioUris: [] };
          uploadedByNoteId.set(noteId, state);
        }
        const targetArr = kind === 'image' ? state.imageUris : state.audioUris;
        if (!targetArr.includes(url)) targetArr.push(url);
        const patch: Partial<Note> =
          kind === 'image'
            ? { imageUris: [...state.imageUris], lastSyncedAt: Date.now() }
            : { audioUris: [...state.audioUris], lastSyncedAt: Date.now() };
        await retryWithBackoff(
          () => persistSingleUpdate(uid, noteId, patch, 12_000),
          { maxAttempts: 2, baseDelayMs: 300, signal: mediaSignal }
        );
      });
      notePatchChain.set(
        noteId,
        next.catch(() => {})
      );
      return next;
    };

    await runConcurrentPool(
      attachmentTasks,
      mediaConcurrency,
      async (task) => {
        if (mediaSignal?.aborted) return;
        try {
          const uploaded = await retryWithBackoff(
            () =>
              uploadAttachmentFn({
                uid,
                noteId: task.noteId,
                displayTitle: task.displayTitle,
                attachment: task.attachment,
                signal: mediaSignal,
                onRegisterFallback,
              }),
            { maxAttempts: 2, baseDelayMs: 400, signal: mediaSignal }
          );
          await enqueueNoteMediaPatch(task.noteId, uploaded.kind, uploaded.url);
          attachmentsCompleted++;
        } catch (attErr: any) {
          if (mediaSignal?.aborted && isAbortLikeError(attErr)) return;
          attachmentsFailed++;
          failedAttachmentExternalIdsSet.add(task.externalKeepId);
          errors.push(
            `Attachment "${task.attachment.filename}" on "${task.displayTitle}": ${
              attErr?.message || 'upload failed'
            }`
          );
        }

        emitProgress(
          'processing_attachments',
          `Processing attachments (${attachmentsCompleted + attachmentsFailed}/${attachmentsTotal})...`,
          task.attachment.filename
        );
      },
      mediaSignal
    );

    await Promise.allSettled(Array.from(notePatchChain.values()));
    if (mediaSignal?.aborted) {
      interrupted = true;
    }
  }

  const remainingExternalIds = eligibleEntries
    .filter(
      (e) =>
        !completedExternalIds.has(e.item.externalKeepId) &&
        !failedExternalIdsSet.has(e.item.externalKeepId)
    )
    .map((e) => e.item.externalKeepId);

  if (!interrupted && remainingExternalIds.length === 0) {
    saveKeepImportCheckpoint(uid, null);
  } else {
    saveKeepImportCheckpoint(uid, {
      uid,
      method: methodForCheckpoint,
      reimportMode,
      totalDiscovered,
      completedExternalIds: Array.from(completedExternalIds),
      failedExternalIds: Array.from(failedExternalIdsSet),
      updatedAt: Date.now(),
    });
  }

  emitProgress(
    interrupted ? 'interrupted' : 'done',
    interrupted
      ? 'Import paused safely. Your imported notes have been saved.'
      : 'Google Keep Import Completed!',
    '',
    true
  );

  return {
    totalDiscovered,
    totalFound: totalDiscovered,
    alreadyImportedCount,
    totalEligible,
    importedCount,
    updatedCount,
    skippedDuplicates,
    intraBatchSkipped,
    invalidSkipped,
    failedCount,
    attachmentsTotal,
    attachmentsCompleted,
    attachmentsFailed,
    interrupted,
    completedExternalIds: Array.from(completedExternalIds),
    remainingExternalIds,
    failedExternalIds: Array.from(failedExternalIdsSet),
    failedAttachmentExternalIds: Array.from(failedAttachmentExternalIdsSet),
    discoveredLabels: Array.from(discoveredLabelsSet),
    errors,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * Deletes imported Google Keep notes ONLY from Tonygists Keep (never from Google Keep).
 */
export async function deleteImportedKeepNotes(
  uid: string,
  notesToDelete: Note[]
): Promise<number> {
  const verifiedImported = notesToDelete.filter(
    (n) => n.userId === uid && n.importSource === 'google_keep'
  );
  if (verifiedImported.length === 0) return 0;

  for (const n of verifiedImported) {
    const mediaUrls = [...n.imageUris, ...n.drawingUris, ...n.audioUris];
    if (mediaUrls.length > 0) {
      await api.deleteNoteFromCloud(n.id, mediaUrls, 'note_deleted').catch(() => {});
    }
  }

  const ids = verifiedImported.map((n) => n.id);
  const chunkSize = 200;
  for (let i = 0; i < ids.length; i += chunkSize) {
    await batchDeleteNotesForeverInFirestore(uid, ids.slice(i, i + chunkSize));
  }

  return ids.length;
}
