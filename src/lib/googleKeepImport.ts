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
import type {
  ChecklistItem,
  FailedKeepAttachmentRepairRecord,
  FailedNoteDiagnosticRecord,
  KeepAttachmentProgressItem,
  KeepImportJobRecord,
  KeepImportJobStatus,
  Note,
} from '../types';
import {
  api,
  blobToBase64,
  compressImageFile,
  inferAudioMimeType,
} from './api';
import { normalizeHexColor } from './colors';
import { firebaseAuth } from './firebase';
import {
  appendNoteAttachmentsInFirestore,
  batchDeleteNotesForeverInFirestore,
  batchUpsertNotesInFirestore,
  clearTombstonesForNotesInFirestore,
  createNoteInFirestore,
  getPreferredFirestoreDbKey,
  mergeUniqueMediaUrls,
  updateNoteInFirestore,
  verifyNotesExistInFirestore,
  type BatchUpsertNoteItem,
  type BulkNoteOperationOptions,
  type BulkNoteOperationProgress,
  type BulkNoteOperationResult,
  type NoteAttachmentAddition,
} from './firestoreNotes';
import { getLocalKeepTombstones, getLocalNoteTombstones } from './offlineSyncQueue';
import { safeRandomId } from './id';
import { cacheMediaDataUrl } from './mediaCache';
import {
  getKeepRepairPayload,
  removeKeepRepairPayload,
  saveKeepRepairPayload,
  type KeepRepairPayloadRecord,
} from './offlineAttachments';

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
  kind: 'image' | 'drawing' | 'audio';
  filename: string;
  mimeType: string;
  apiAttachmentName?: string;
  loadBlob: () => Promise<Blob>;
}

export interface ParsedKeepNote {
  externalKeepId: string;
  alternateKeepIds?: string[];
  sourceAnchorKey?: string;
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

export type KeepImportStageLabel =
  | 'Scanning eligible notes'
  | 'Processing note'
  | 'Saving note'
  | 'Retrying note'
  | 'Recovering stalled worker'
  | 'Importing attachments'
  | 'Finalizing import'
  | 'Completed'
  | 'Paused';

export interface KeepImportLogEntry {
  timestamp: number;
  level: 'info' | 'warning' | 'error' | 'success';
  stage: KeepImportStageLabel;
  message: string;
  externalKeepId?: string;
}

export interface KeepBackgroundAttachmentsStatus {
  running: boolean;
  total: number;
  completed: number;
  failed: number;
  remaining: number;
  progressPct: number;
  currentFilename: string;
  interrupted: boolean;
  items?: KeepAttachmentProgressItem[];
}

export interface KeepBackgroundAttachmentsResult {
  total: number;
  completed: number;
  failed: number;
  interrupted: boolean;
  failedAttachmentExternalIds: string[];
  errors: string[];
  items: KeepAttachmentProgressItem[];
  failedRecords: FailedKeepAttachmentRepairRecord[];
}

export interface KeepImportTimeoutConfig {
  /** Hard per-batch timeout in ms (default 18000ms) */
  batchTaskTimeoutMs?: number;
  /** Hard per-note timeout in ms (default 14000ms) */
  noteTaskTimeoutMs?: number;
  /** Hard per-attachment timeout in ms (default 65000ms) */
  attachmentTaskTimeoutMs?: number;
  /** Watchdog polling cadence in ms (default 2000ms) */
  watchdogIntervalMs?: number;
  /** Watchdog global stall threshold in ms (default 15000ms) */
  stallThresholdMs?: number;
  /** Base retry backoff delay in ms (default 350ms) */
  retryBaseDelayMs?: number;
}

export interface KeepImportProgress {
  phase:
    | 'fetching'
    | 'parsing'
    | 'preparing'
    | 'importing_notes'
    | 'retrying_notes'
    | 'processing_attachments'
    | 'done'
    | 'interrupted';
  totalDiscovered: number;
  alreadyImportedCount: number;
  previouslyDeletedCount: number;
  totalEligible: number;
  completedEligible: number;
  remainingEligible: number;
  pendingCount: number;
  retryingCount: number;
  stalledRecoveries: number;
  activeWorkers: number;
  /** Alias for completedEligible */
  current: number;
  /** Alias for totalEligible */
  total: number;
  importedCount: number;
  restoredCount: number;
  updatedCount: number;
  skippedDuplicates: number;
  intraBatchSkipped: number;
  invalidSkipped: number;
  unrecoverableSkipped: number;
  failedCount: number;
  attachmentsTotal: number;
  attachmentsCompleted: number;
  attachmentsFailed: number;
  attachmentsRemaining: number;
  attachmentsInBackground: boolean;
  notesProgressPct: number;
  attachmentsProgressPct: number;
  progressPct: number;
  concurrency: number;
  stageStatus: KeepImportStageLabel;
  currentStage: string;
  currentTitle: string;
  isOfflinePaused?: boolean;
  jobId?: string;
  failedNoteRecords?: FailedNoteDiagnosticRecord[];
  attachmentItems?: KeepAttachmentProgressItem[];
}

export interface KeepImportResult {
  jobId?: string;
  totalDiscovered: number;
  /** Alias for totalDiscovered */
  totalFound: number;
  alreadyImportedCount: number;
  previouslyDeletedCount: number;
  totalEligible: number;
  importedCount: number;
  restoredCount: number;
  updatedCount: number;
  activeImportedCount: number;
  archivedImportedCount: number;
  trashedImportedCount: number;
  savedNotes: Note[];
  skippedDuplicates: number;
  intraBatchSkipped: number;
  invalidSkipped: number;
  unrecoverableSkipped: number;
  failedCount: number;
  stalledRecoveries: number;
  attachmentsTotal: number;
  attachmentsCompleted: number;
  attachmentsFailed: number;
  attachmentsInBackground: boolean;
  interrupted: boolean;
  completedExternalIds: string[];
  remainingExternalIds: string[];
  failedExternalIds: string[];
  failedNoteRecords: FailedNoteDiagnosticRecord[];
  failedAttachmentExternalIds: string[];
  discoveredLabels: string[];
  errors: string[];
  importLogs: KeepImportLogEntry[];
  attachmentItems: KeepAttachmentProgressItem[];
  failedAttachmentRecords: FailedKeepAttachmentRepairRecord[];
  durationMs: number;
  /** Resolves when detached background attachment uploads settle */
  attachmentsPromise?: Promise<KeepBackgroundAttachmentsResult>;
}

export interface KeepRepairResult {
  total: number;
  recovered: number;
  failed: number;
  remaining: number;
  interrupted: boolean;
  items: KeepAttachmentProgressItem[];
  remainingRecords: FailedKeepAttachmentRepairRecord[];
  errors: string[];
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
  clearTombstones?: (
    uid: string,
    items: Array<{ noteId: string; externalKeepId?: string }>
  ) => Promise<void>;
  verifyPersistedNotes?: (
    uid: string,
    noteIds: string[]
  ) => Promise<{ verifiedIds: Set<string>; missingIds: string[] }>;
  appendNoteAttachments?: (
    uid: string,
    noteId: string,
    addition: NoteAttachmentAddition,
    options?: {
      ensureNoteData?: Partial<Note>;
      timeoutMs?: number;
    }
  ) => Promise<{ imageUris: string[]; drawingUris: string[]; audioUris: string[] }>;
  uploadAttachment?: (params: {
    uid: string;
    noteId: string;
    attachmentId: string;
    index: number;
    displayTitle: string;
    attachment: ParsedKeepAttachment;
    signal?: AbortSignal;
    onRegisterFallback?: (primary: string, fallback: string) => void;
    cachedPayload?: KeepRepairPayloadRecord | null;
  }) => Promise<{
    kind: 'image' | 'drawing' | 'audio';
    url: string;
    cachedPayload?: KeepRepairPayloadRecord;
  }>;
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
  if (
    cachedKeepAccessToken &&
    accessToken === cachedKeepAccessToken &&
    cachedKeepExpiresAt &&
    Date.now() > cachedKeepExpiresAt - 15_000
  ) {
    clearGoogleKeepAuthCache();
    const err: any = new Error(
      'Google Keep access token expired. Reconnect your Google account to continue.'
    );
    err.isExpired = true;
    err.status = 401;
    throw err;
  }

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
      const rawAttachmentList: any[] = [
        ...(Array.isArray(raw?.attachments) ? raw.attachments : []),
        ...(Array.isArray(raw?.drawings)
          ? raw.drawings.map((d: any) => ({ ...d, __isDrawing: true }))
          : []),
      ];

      for (let idx = 0; idx < rawAttachmentList.length; idx++) {
        const att = rawAttachmentList[idx];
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
        const isDrawing =
          !isAudio &&
          (Boolean(att?.__isDrawing) ||
            String(att?.role || '').toUpperCase() === 'DRAWING' ||
            primaryMime === 'image/svg+xml' ||
            /\b(draw|drawing|sketch|handwriting)\b/i.test(attName));
        const kind: ParsedKeepAttachment['kind'] = isAudio
          ? 'audio'
          : isDrawing
            ? 'drawing'
            : 'image';
        const rawExt = primaryMime.split('/')[1]?.split(';')[0] || (isAudio ? 'mp3' : 'png');
        const ext = rawExt === 'svg+xml' ? 'svg' : rawExt;
        attachments.push({
          kind,
          filename: isDrawing ? `keep-drawing-${idx + 1}.${ext}` : `keep-${idx + 1}.${ext}`,
          mimeType: primaryMime,
          apiAttachmentName: attName,
          loadBlob: async () => {
            if (
              cachedKeepExpiresAt &&
              Date.now() > cachedKeepExpiresAt - 10_000 &&
              accessToken === cachedKeepAccessToken
            ) {
              const expErr: any = new Error(
                'Google Keep OAuth token expired during attachment download. Reconnect your Google account to retry.'
              );
              expErr.isExpired = true;
              expErr.status = 401;
              throw expErr;
            }
            const mediaUrl = `https://keep.googleapis.com/v1/${attName}?mimeType=${encodeURIComponent(
              primaryMime
            )}&alt=media`;
            const mediaRes = await fetchWithKeepRetry(mediaUrl, accessToken, signal);
            if (mediaRes.status === 401) {
              const authErr: any = new Error(
                'Google Keep access expired while downloading attachment (HTTP 401).'
              );
              authErr.isExpired = true;
              authErr.status = 401;
              throw authErr;
            }
            if (!mediaRes.ok) {
              const dlErr: any = new Error(`Failed to download Keep attachment (${mediaRes.status})`);
              dlErr.status = mediaRes.status;
              throw dlErr;
            }
            return mediaRes.blob();
          },
        });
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

export function isSupportedMediaMime(
  mime: string,
  filename: string
): 'image' | 'drawing' | 'audio' | null {
  const m = mime.toLowerCase();
  const f = filename.toLowerCase();
  if (
    m === 'image/svg+xml' ||
    f.endsWith('.svg') ||
    (m.startsWith('image/') && /(^|[^a-z])(draw|drawing|sketch|handwriting)([^a-z]|$)/i.test(f))
  ) {
    return 'drawing';
  }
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
  if (lower.endsWith('.svg')) return 'image/svg+xml';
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
  doc
    .querySelectorAll(
      '.note .attachments img, .note .attachments audio, .note .attachments a, .note .attachments object'
    )
    .forEach((el) => {
      const ref =
        el.getAttribute('src') ||
        el.getAttribute('href') ||
        el.getAttribute('data') ||
        '';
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
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'heif', 'svg',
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

    const flattenTakeoutList = (entries: any[], depth = 0): ChecklistItem[] => {
      const items: ChecklistItem[] = [];
      for (let idx = 0; idx < entries.length; idx++) {
        const entry = entries[idx];
        if (!entry || typeof entry !== 'object') continue;
        const text = String(entry?.text ?? '').trim();
        const prefix = depth > 0 ? `${'  '.repeat(depth)}↳ ` : '';
        if (text || !Array.isArray(entry?.childListItems) || entry.childListItems.length === 0) {
          items.push({
            id: `keep_ci_${depth}_${idx}_${safeRandomId().slice(0, 6)}`,
            text: `${prefix}${text}`,
            isChecked: Boolean(entry?.isChecked),
          });
        }
        if (Array.isArray(entry?.childListItems) && entry.childListItems.length > 0) {
          items.push(...flattenTakeoutList(entry.childListItems, depth + 1));
        }
      }
      return items;
    };

    const rawList = Array.isArray(raw.listContent) ? raw.listContent : [];
    const checklist: ChecklistItem[] = flattenTakeoutList(rawList);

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
    const alternateKeepIds: string[] = [];
    let sourceAnchorKey: string | undefined;
    if (raw.createdTimestampUsec && Number(raw.createdTimestampUsec) > 0) {
      sourceAnchorKey = `takeout_ts:${String(raw.createdTimestampUsec)}`;
      alternateKeepIds.push(sourceAnchorKey);
    } else if (createdAt > 0) {
      sourceAnchorKey = `takeout_ms:${String(createdAt)}`;
      alternateKeepIds.push(sourceAnchorKey);
    }
    if (item.stemKey) {
      alternateKeepIds.push(`takeout_stem:${item.stemKey.slice(0, 180)}`);
    }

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
      alternateKeepIds,
      sourceAnchorKey,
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
    const alternateKeepIds: string[] = [];
    let sourceAnchorKey: string | undefined;
    if (extracted.createdAt > 0) {
      sourceAnchorKey = `takeout_ms:${String(extracted.createdAt)}`;
      alternateKeepIds.push(sourceAnchorKey);
    }
    if (htmlItem.stemKey) {
      alternateKeepIds.push(`takeout_stem:${htmlItem.stemKey.slice(0, 180)}`);
    }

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
      alternateKeepIds,
      sourceAnchorKey,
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
const KEEP_FAILED_ATTACHMENTS_PREFIX = 'tgk_keep_failed_att_';

export interface KeepRepairStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

let customKeepRepairStorage: KeepRepairStorageAdapter | null = null;

export function setKeepRepairStorageAdapter(adapter: KeepRepairStorageAdapter | null): void {
  customKeepRepairStorage = adapter;
}

function getKeepRepairStorage(): KeepRepairStorageAdapter | null {
  if (customKeepRepairStorage) return customKeepRepairStorage;
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

export function loadFailedKeepAttachments(uid: string): FailedKeepAttachmentRepairRecord[] {
  const storage = getKeepRepairStorage();
  if (!uid || !storage) return [];
  try {
    const raw = storage.getItem(`${KEEP_FAILED_ATTACHMENTS_PREFIX}${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is FailedKeepAttachmentRepairRecord =>
        Boolean(item && typeof item === 'object' && item.id && item.uid === uid && item.noteId)
    );
  } catch {
    return [];
  }
}

export function saveFailedKeepAttachments(
  uid: string,
  records: FailedKeepAttachmentRepairRecord[]
): void {
  const storage = getKeepRepairStorage();
  if (!uid || !storage) return;
  try {
    const key = `${KEEP_FAILED_ATTACHMENTS_PREFIX}${uid}`;
    if (!records || records.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(records));
    }
  } catch {
    // Non-blocking
  }
}

export function upsertFailedKeepAttachment(
  uid: string,
  record: FailedKeepAttachmentRepairRecord
): FailedKeepAttachmentRepairRecord[] {
  const existing = loadFailedKeepAttachments(uid);
  const idx = existing.findIndex((r) => r.id === record.id);
  const next =
    idx >= 0
      ? existing.map((r, i) => (i === idx ? record : r))
      : [...existing, record];
  saveFailedKeepAttachments(uid, next);
  return next;
}

export function removeFailedKeepAttachment(
  uid: string,
  attachmentId: string
): FailedKeepAttachmentRepairRecord[] {
  const existing = loadFailedKeepAttachments(uid);
  const next = existing.filter((r) => r.id !== attachmentId);
  if (next.length !== existing.length) {
    saveFailedKeepAttachments(uid, next);
  }
  return next;
}

export function clearFailedKeepAttachments(uid: string): void {
  saveFailedKeepAttachments(uid, []);
}

export function loadKeepImportCheckpoint(uid: string): KeepImportCheckpoint | null {
  const storage = getKeepRepairStorage();
  if (!uid || !storage) return null;
  try {
    const raw = storage.getItem(`${KEEP_CHECKPOINT_PREFIX}${uid}`);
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
  const storage = getKeepRepairStorage();
  if (!uid || !storage) return;
  try {
    const key = `${KEEP_CHECKPOINT_PREFIX}${uid}`;
    if (!checkpoint) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(checkpoint));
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

export async function computeDeterministicKeepAttachmentId(
  uid: string,
  noteId: string,
  kind: 'image' | 'drawing' | 'audio',
  filename: string,
  index: number
): Promise<string> {
  const input = `gkeep_att:${uid}:${noteId}:${kind}:${String(filename || '').trim().toLowerCase()}:${index}`;
  try {
    const encoded = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `gkeep_att_${hex.slice(0, 32)}`;
  } catch {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `gkeep_att_${(hash >>> 0).toString(16)}_${index}`;
  }
}

export function formatKeepAttachmentErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown attachment error');
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      const baseErr = String(parsed?.error || '').trim();
      const op = parsed?.operationType ? ` (${parsed.operationType}` : '';
      const path = parsed?.path ? `${op ? ' on ' : ' ('}${parsed.path})` : op ? ')' : '';
      if (/missing or insufficient permissions|permission-denied/i.test(baseErr)) {
        return `Cloud permission denied while saving attachment${op}${path}. Click "Retry Failed Attachments" after refreshing your sign-in session.`;
      }
      if (baseErr) {
        return `${baseErr}${op}${path}`;
      }
    } catch {
      // Fall through to plain-text formatting
    }
  }
  if (/missing or insufficient permissions|permission-denied/i.test(trimmed)) {
    return 'Cloud permission denied while saving attachment. Click "Retry Failed Attachments" to retry cleanly.';
  }
  if (/timeout|timed out|deadline-exceeded/i.test(trimmed)) {
    return 'Attachment upload or cloud save timed out. Click "Retry Failed Attachments" to resume.';
  }
  if (/network|failed to fetch|offline/i.test(trimmed)) {
    return 'Network interruption while saving attachment. Check your connection and retry.';
  }
  return trimmed.length > 180 ? `${trimmed.slice(0, 177)}...` : trimmed;
}

function isPermissionOrAuthError(err: any): boolean {
  const code = String(err?.code || '');
  const status = Number(err?.status || 0);
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    status === 401 ||
    status === 403 ||
    msg.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('unauthenticated')
  );
}

export function classifyKeepImportError(err: unknown): {
  errorCode: string;
  reason: string;
  errorResponse: string;
  canRetry: boolean;
} {
  const anyErr = err as any;
  const rawMessage =
    err instanceof Error ? err.message : String(err || 'Unknown import error');
  const rawResponse = rawMessage.slice(0, 600);
  const code = String(anyErr?.code || '').trim().toLowerCase();
  const status = Number(anyErr?.status || 0);
  const lower = rawMessage.toLowerCase();

  if (code === 'permission-denied' || status === 403 || /permission-denied|missing or insufficient permissions/i.test(lower)) {
    return {
      errorCode: 'permission-denied',
      reason: 'Permission denied while saving this note. Re-sign in or check account ownership, then retry.',
      errorResponse: rawResponse,
      canRetry: false,
    };
  }
  if (code === 'unauthenticated' || status === 401 || /unauthenticated|token expired/i.test(lower)) {
    return {
      errorCode: 'unauthenticated',
      reason: 'Authentication expired during import. Refresh your Google session and retry.',
      errorResponse: rawResponse,
      canRetry: true,
    };
  }
  if (code === 'invalid-argument' || status === 400 || status === 413 || status === 422 || /invalid|malformed|exceeds maximum|too large/i.test(lower)) {
    return {
      errorCode: 'invalid-argument',
      reason: 'Note contains invalid or oversized fields rejected by the database.',
      errorResponse: rawResponse,
      canRetry: false,
    };
  }
  if (code === 'not-found' || status === 404) {
    return {
      errorCode: 'not-found',
      reason: 'Target document or database endpoint was not found.',
      errorResponse: rawResponse,
      canRetry: false,
    };
  }
  if (anyErr?.isTimeout || code === 'deadline-exceeded' || /timeout|timed out|deadline-exceeded/i.test(lower)) {
    return {
      errorCode: 'deadline-exceeded',
      reason: 'Database write timed out due to slow network.',
      errorResponse: rawResponse,
      canRetry: true,
    };
  }
  if (code === 'resource-exhausted' || status === 429 || /quota|rate limit|resource-exhausted/i.test(lower)) {
    return {
      errorCode: 'resource-exhausted',
      reason: 'Temporary database rate limit reached. Ready to retry cleanly.',
      errorResponse: rawResponse,
      canRetry: true,
    };
  }
  if (code === 'unavailable' || anyErr?.isNetworkError || (status >= 500 && status <= 599) || /network|offline|unavailable|failed to fetch|connection/i.test(lower)) {
    return {
      errorCode: 'unavailable',
      reason: 'Network or Firestore transport was temporarily unavailable.',
      errorResponse: rawResponse,
      canRetry: true,
    };
  }
  if (/verification failed/i.test(lower)) {
    return {
      errorCode: 'verification-failed',
      reason: 'Note write could not be verified on read-back.',
      errorResponse: rawResponse,
      canRetry: true,
    };
  }
  return {
    errorCode: code || 'unknown-error',
    reason: formatKeepAttachmentErrorMessage(rawMessage),
    errorResponse: rawResponse,
    canRetry: true,
  };
}

export async function waitUntilOnlineAbortable(
  signal?: AbortSignal,
  onOfflineChange?: (offline: boolean) => void
): Promise<void> {
  if (signal?.aborted) {
    const abortErr: any = new Error('Operation cancelled.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    return;
  }
  onOfflineChange?.(true);
  try {
    await new Promise<void>((resolve, reject) => {
      let pollId: ReturnType<typeof setInterval> | undefined;
      const cleanup = () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', onOnline);
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        if (pollId !== undefined) clearInterval(pollId);
      };
      const onOnline = () => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        const abortErr: any = new Error('Operation cancelled.');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };
      if (typeof window !== 'undefined') {
        window.addEventListener('online', onOnline);
      }
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pollId = setInterval(() => {
        if (signal?.aborted) {
          onAbort();
        } else if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          onOnline();
        }
      }, 1_000);
    });
  } finally {
    onOfflineChange?.(false);
  }
}

async function withPromiseTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  // Prevent UnhandledPromiseRejection if signal is already aborted or timeout fires before work rejects
  work.catch(() => {});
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

interface SelfRecoveringQueueOptions<T> {
  items: T[];
  concurrency: number;
  taskTimeoutMs: number;
  watchdogIntervalMs: number;
  stallThresholdMs: number;
  signal?: AbortSignal;
  getLabel?: (item: T) => string;
  runTask: (item: T, workerSignal: AbortSignal) => Promise<void>;
  onTaskStalled?: (item: T, reason: string, isTimeout: boolean) => void;
  onActiveWorkersChange?: (activeCount: number) => void;
  onWatchdogRecovery?: (recoveredCount: number, reason: string) => void;
}

/**
 * Self-recovering concurrent worker queue with hard per-task deadlines and an active watchdog.
 * Guarantees forward progress even if an inner Promise hangs, stalls, or crashes silently:
 * hung worker slots are force-released, reported to onTaskStalled, and immediately replaced.
 */
async function runSelfRecoveringQueue<T>(opts: SelfRecoveringQueueOptions<T>): Promise<void> {
  const {
    items,
    concurrency,
    taskTimeoutMs,
    watchdogIntervalMs,
    stallThresholdMs,
    signal,
    getLabel,
    runTask,
    onTaskStalled,
    onActiveWorkersChange,
    onWatchdogRecovery,
  } = opts;

  if (items.length === 0 || signal?.aborted) return;

  const workerLimit = Math.max(1, Math.min(8, concurrency, items.length));
  const pending = [...items];

  interface ActiveSlot {
    id: number;
    item: T;
    startedAt: number;
    deadlineAt: number;
    controller: AbortController;
    settled: boolean;
  }

  const activeSlots = new Map<number, ActiveSlot>();
  let nextSlotId = 1;
  let lastProgressAt = Date.now();
  let finished = false;
  let watchdogTimer: ReturnType<typeof setInterval> | undefined;
  let abortListener: (() => void) | undefined;

  await new Promise<void>((resolve) => {
    const cleanupAndResolve = () => {
      if (finished) return;
      finished = true;
      if (watchdogTimer !== undefined) clearInterval(watchdogTimer);
      if (signal && abortListener) signal.removeEventListener('abort', abortListener);
      onActiveWorkersChange?.(0);
      resolve();
    };

    const forceReleaseSlot = (slot: ActiveSlot, reason: string, triggerRecoveryHook: boolean) => {
      if (slot.settled) return;
      slot.settled = true;
      activeSlots.delete(slot.id);
      try {
        slot.controller.abort();
      } catch {
        // Ignore abort errors
      }
      lastProgressAt = Date.now();
      onActiveWorkersChange?.(activeSlots.size);
      if (triggerRecoveryHook) {
        onTaskStalled?.(slot.item, reason, true);
      }
    };

    const launchWorker = (item: T) => {
      if (finished || signal?.aborted) return;
      const slotId = nextSlotId++;
      const now = Date.now();
      const slotController = new AbortController();
      const slot: ActiveSlot = {
        id: slotId,
        item,
        startedAt: now,
        deadlineAt: now + Math.max(200, taskTimeoutMs),
        controller: slotController,
        settled: false,
      };
      activeSlots.set(slotId, slot);
      onActiveWorkersChange?.(activeSlots.size);

      // Run task raced cleanly against hard slot timeout & abort signal
      Promise.race([
        Promise.resolve().then(() => runTask(item, slotController.signal)),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => {
            const err: any = new Error(
              `${getLabel ? getLabel(item) : 'Task'} exceeded ${Math.round(taskTimeoutMs / 1000)}s hard timeout`
            );
            err.isTimeout = true;
            reject(err);
          }, Math.max(200, taskTimeoutMs));
          slotController.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
        }),
      ])
        .then(() => {
          if (slot.settled) return;
          slot.settled = true;
          activeSlots.delete(slotId);
          lastProgressAt = Date.now();
          onActiveWorkersChange?.(activeSlots.size);
          pump();
        })
        .catch((err) => {
          if (slot.settled) return;
          slot.settled = true;
          activeSlots.delete(slotId);
          lastProgressAt = Date.now();
          onActiveWorkersChange?.(activeSlots.size);
          if (!signal?.aborted) {
            const timedOut = Boolean(err?.isTimeout || err?.code === 'deadline-exceeded' || /timed out|timeout/i.test(String(err?.message || '')));
            onTaskStalled?.(
              item,
              err?.message || 'Worker task failed unexpectedly',
              timedOut
            );
          }
          pump();
        });
    };

    const pump = () => {
      if (finished) return;
      if (signal?.aborted) {
        for (const slot of Array.from(activeSlots.values())) {
          forceReleaseSlot(slot, 'Cancelled by user', false);
        }
        cleanupAndResolve();
        return;
      }

      while (activeSlots.size < workerLimit && pending.length > 0) {
        const nextItem = pending.shift();
        if (nextItem !== undefined) {
          launchWorker(nextItem);
        }
      }

      if (pending.length === 0 && activeSlots.size === 0) {
        cleanupAndResolve();
      }
    };

    watchdogTimer = setInterval(() => {
      if (finished) return;
      if (signal?.aborted) {
        pump();
        return;
      }

      const now = Date.now();
      let recoveredInSweep = 0;
      let sweepReason = '';

      // 1. Evict any worker slot whose hard deadline elapsed without settling
      for (const slot of Array.from(activeSlots.values())) {
        if (!slot.settled && now >= slot.deadlineAt + 150) {
          sweepReason = `Worker timed out on ${getLabel ? getLabel(slot.item) : 'task'}`;
          forceReleaseSlot(slot, sweepReason, true);
          recoveredInSweep++;
        }
      }

      // 2. Global stall detector: if workers have been completely idle without progress for >= stallThresholdMs,
      // forcibly recover the oldest active worker so the queue resumes immediately.
      if (
        recoveredInSweep === 0 &&
        activeSlots.size > 0 &&
        now - lastProgressAt >= Math.max(500, stallThresholdMs)
      ) {
        const oldest = Array.from(activeSlots.values()).sort(
          (a, b) => a.startedAt - b.startedAt
        )[0];
        if (oldest && !oldest.settled) {
          sweepReason = `Stalled import watchdog recovered ${getLabel ? getLabel(oldest.item) : 'task'} after ${Math.round((now - oldest.startedAt) / 1000)}s`;
          forceReleaseSlot(oldest, sweepReason, true);
          recoveredInSweep++;
        }
      }

      if (recoveredInSweep > 0) {
        onWatchdogRecovery?.(recoveredInSweep, sweepReason);
        pump();
      } else if (pending.length === 0 && activeSlots.size === 0) {
        cleanupAndResolve();
      }
    }, Math.max(150, watchdogIntervalMs));

    if (signal) {
      abortListener = () => {
        pump();
      };
      signal.addEventListener('abort', abortListener, { once: true });
    }

    pump();
  });
}

async function defaultUploadKeepAttachment(params: {
  uid: string;
  noteId: string;
  attachmentId: string;
  index: number;
  displayTitle: string;
  attachment: ParsedKeepAttachment;
  signal?: AbortSignal;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  cachedPayload?: KeepRepairPayloadRecord | null;
}): Promise<{
  kind: 'image' | 'drawing' | 'audio';
  url: string;
  cachedPayload?: KeepRepairPayloadRecord;
}> {
  const {
    uid,
    noteId,
    attachmentId,
    attachment,
    signal,
    onRegisterFallback,
    cachedPayload: preloadedPayload,
  } = params;

  const uploadPreparedPayload = async (
    payloadRecord: KeepRepairPayloadRecord
  ): Promise<{
    kind: 'image' | 'drawing' | 'audio';
    url: string;
    cachedPayload?: KeepRepairPayloadRecord;
  }> => {
    // Save prepared payload in IndexedDB transiently so manual repair works even after modal/page reload
    await saveKeepRepairPayload(payloadRecord).catch(() => {});

    const res = await withPromiseTimeout(
      api.uploadMedia({
        attachmentId,
        noteId,
        kind: payloadRecord.kind,
        filename: payloadRecord.filename,
        mimeType: payloadRecord.mimeType,
        base64Data: payloadRecord.base64Data,
        thumbnailBase64: payloadRecord.thumbnailBase64 || undefined,
        width: payloadRecord.width ?? undefined,
        height: payloadRecord.height ?? undefined,
        sourcePlatform: 'web',
      }),
      25_000,
      `Uploading "${payloadRecord.filename}"`,
      signal
    );

    if (res.url && res.fallbackUrl && res.url !== res.fallbackUrl) {
      onRegisterFallback?.(res.url, res.fallbackUrl);
    }
    if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
      onRegisterFallback?.(res.publicUrl, res.fallbackUrl);
    }
    await cacheMediaDataUrl(res.url, payloadRecord.base64Data).catch(() => {});
    if (payloadRecord.thumbnailBase64) {
      await cacheMediaDataUrl(res.url, payloadRecord.thumbnailBase64, true).catch(() => {});
    }
    return {
      kind: payloadRecord.kind,
      url: res.url,
      cachedPayload: payloadRecord,
    };
  };

  if (preloadedPayload?.base64Data) {
    return uploadPreparedPayload(preloadedPayload);
  }

  const storedPayload = await getKeepRepairPayload(attachmentId).catch(() => null);
  if (storedPayload?.base64Data) {
    return uploadPreparedPayload(storedPayload);
  }

  const rawBlob = await withPromiseTimeout(
    attachment.loadBlob(),
    15_000,
    `Loading "${attachment.filename}"`,
    signal
  );
  if (!rawBlob || rawBlob.size === 0) {
    throw new Error(`Attachment "${attachment.filename}" is empty.`);
  }

  if (attachment.kind === 'image' || attachment.kind === 'drawing') {
    const resolvedMime =
      attachment.mimeType ||
      rawBlob.type ||
      (attachment.kind === 'drawing' ? 'image/png' : 'image/jpeg');
    let compressed: {
      base64: string;
      thumbnailBase64: string;
      mimeType: string;
      width: number;
      height: number;
    };
    if (resolvedMime === 'image/svg+xml' || attachment.filename.toLowerCase().endsWith('.svg')) {
      const svgBase64 = await withPromiseTimeout(
        blobToBase64(rawBlob),
        12_000,
        `Encoding "${attachment.filename}"`,
        signal
      );
      compressed = {
        base64: svgBase64,
        thumbnailBase64: svgBase64,
        mimeType: 'image/svg+xml',
        width: 0,
        height: 0,
      };
    } else {
      const file = new File([rawBlob], attachment.filename, {
        type: resolvedMime,
      });
      compressed = await withPromiseTimeout(
        compressImageFile(file),
        14_000,
        `Compressing "${attachment.filename}"`,
        signal
      );
    }
    const payloadRecord: KeepRepairPayloadRecord = {
      id: attachmentId,
      uid,
      noteId,
      kind: attachment.kind,
      filename: attachment.filename,
      mimeType: compressed.mimeType,
      base64Data: compressed.base64,
      thumbnailBase64: compressed.thumbnailBase64 || undefined,
      width: compressed.width,
      height: compressed.height,
      createdAt: Date.now(),
    };
    return uploadPreparedPayload(payloadRecord);
  }

  if (rawBlob.size > 20 * 1024 * 1024) {
    throw new Error(`Audio "${attachment.filename}" exceeds the 20 MB limit.`);
  }
  const base64Data = await withPromiseTimeout(
    blobToBase64(rawBlob),
    12_000,
    `Encoding "${attachment.filename}"`,
    signal
  );
  const mimeType = inferAudioMimeType(
    attachment.filename,
    attachment.mimeType || rawBlob.type
  );
  const payloadRecord: KeepRepairPayloadRecord = {
    id: attachmentId,
    uid,
    noteId,
    kind: 'audio',
    filename: attachment.filename,
    mimeType,
    base64Data,
    createdAt: Date.now(),
  };
  return uploadPreparedPayload(payloadRecord);
}

export function isKeepNotePreviouslyDeleted(
  item: ParsedKeepNote,
  deletedKeepIds?: Set<string>
): boolean {
  if (!deletedKeepIds || deletedKeepIds.size === 0 || !item) return false;
  if (item.externalKeepId && deletedKeepIds.has(item.externalKeepId)) return true;
  if (item.sourceAnchorKey && deletedKeepIds.has(item.sourceAnchorKey)) return true;
  if (Array.isArray(item.alternateKeepIds)) {
    for (const alt of item.alternateKeepIds) {
      if (alt && deletedKeepIds.has(alt)) return true;
    }
  }
  return false;
}

export function hasParsedKeepNoteChanged(item: ParsedKeepNote, existing: Note): boolean {
  if ((item.title || '').trim() !== (existing.title || '').trim()) return true;
  if ((item.content || '').trim() !== (existing.content || '').trim()) return true;
  if (normalizeHexColor(item.color) !== normalizeHexColor(existing.color)) return true;
  const itemTrashed = Boolean(item.isInTrash);
  const existingTrashed = Boolean(existing.isInTrash);
  if (itemTrashed !== existingTrashed) return true;
  if (!itemTrashed) {
    if (Boolean(item.isPinned) !== Boolean(existing.isPinned)) return true;
    if (Boolean(item.isArchived) !== Boolean(existing.isArchived)) return true;
  }

  const normLabels = (arr?: string[]) =>
    Array.from(new Set((arr || []).map((l) => String(l).trim()).filter(Boolean))).sort();
  const aLabels = normLabels(item.labels);
  const bLabels = normLabels(existing.labels);
  if (aLabels.length !== bLabels.length || aLabels.some((l, i) => l !== bLabels[i])) {
    return true;
  }

  const aChk = item.checklist || [];
  const bChk = existing.checklist || [];
  if (
    aChk.length !== bChk.length ||
    aChk.some(
      (c, i) =>
        c.text.trim() !== (bChk[i]?.text || '').trim() ||
        Boolean(c.isChecked) !== Boolean(bChk[i]?.isChecked)
    )
  ) {
    return true;
  }

  const existingMediaCount =
    (existing.imageUris?.length || 0) +
    (existing.drawingUris?.length || 0) +
    (existing.audioUris?.length || 0);
  if (item.attachments.length > existingMediaCount) {
    return true;
  }

  return false;
}

export function buildExistingKeepNoteLookup(
  uid: string,
  existingNotes: Note[],
  parsedNotes: ParsedKeepNote[] = []
) {
  const byExternalId = new Map<string, Note>();
  const byNoteId = new Map<string, Note>();
  const byCreatedAt = new Map<number, Note[]>();
  const parsedCreatedAtCounts = new Map<number, number>();

  for (const item of parsedNotes) {
    if (item && typeof item.createdAt === 'number' && item.createdAt > 0) {
      parsedCreatedAtCounts.set(
        item.createdAt,
        (parsedCreatedAtCounts.get(item.createdAt) || 0) + 1
      );
    }
  }

  for (const note of existingNotes) {
    if (note.userId !== uid) continue;
    byNoteId.set(note.id, note);
    if (note.importSource === 'google_keep' || note.importedMethod === 'google_takeout') {
      if (note.externalKeepId) {
        byExternalId.set(note.externalKeepId, note);
      }
      if (typeof note.createdAt === 'number' && note.createdAt > 0) {
        const list = byCreatedAt.get(note.createdAt) || [];
        list.push(note);
        byCreatedAt.set(note.createdAt, list);
      }
    }
  }

  const findMatch = (item: ParsedKeepNote): Note | null => {
    if (item.externalKeepId) {
      const exact = byExternalId.get(item.externalKeepId);
      if (exact) return exact;
    }
    if (item.sourceAnchorKey) {
      const byAnchor = byExternalId.get(item.sourceAnchorKey);
      if (byAnchor) return byAnchor;
    }
    if (Array.isArray(item.alternateKeepIds)) {
      for (const alt of item.alternateKeepIds) {
        const altMatch = byExternalId.get(alt);
        if (altMatch) return altMatch;
      }
    }
    if (
      typeof item.createdAt === 'number' &&
      item.createdAt > 0 &&
      parsedCreatedAtCounts.get(item.createdAt) === 1
    ) {
      const bucket = byCreatedAt.get(item.createdAt);
      if (bucket && bucket.length === 1) {
        return bucket[0];
      }
    }
    return null;
  };

  return { byExternalId, byNoteId, findMatch };
}

export interface KeepImportPreviewStats {
  total: number;
  newCount: number;
  modifiedCount: number;
  previouslyDeletedCount: number;
  duplicates: number;
  invalidOrEmpty: number;
  checklists: number;
  attachments: number;
}

export function computeKeepImportPreviewStats(options: {
  uid: string;
  parsedNotes: ParsedKeepNote[];
  existingNotes: Note[];
  deletedKeepIds?: Set<string>;
}): KeepImportPreviewStats {
  const { uid, parsedNotes, existingNotes, deletedKeepIds } = options;
  const lookup = buildExistingKeepNoteLookup(uid, existingNotes, parsedNotes);
  let newCount = 0;
  let modifiedCount = 0;
  let previouslyDeletedCount = 0;
  let duplicates = 0;
  let invalidOrEmpty = 0;
  let checklists = 0;
  let attachments = 0;
  const seenExtIds = new Set<string>();
  const seenNoteIds = new Set<string>();

  for (const item of parsedNotes) {
    const hasContent =
      Boolean(item?.externalKeepId) &&
      (item.title.trim().length > 0 ||
        item.content.trim().length > 0 ||
        item.checklist.length > 0 ||
        item.attachments.length > 0);
    if (!hasContent) {
      invalidOrEmpty++;
      continue;
    }
    if (seenExtIds.has(item.externalKeepId)) {
      duplicates++;
      continue;
    }
    seenExtIds.add(item.externalKeepId);

    const existingMatch = lookup.findMatch(item);
    if (existingMatch) {
      if (seenNoteIds.has(existingMatch.id)) {
        duplicates++;
        continue;
      }
      seenNoteIds.add(existingMatch.id);
      if (hasParsedKeepNoteChanged(item, existingMatch)) {
        modifiedCount++;
      } else {
        duplicates++;
      }
    } else if (isKeepNotePreviouslyDeleted(item, deletedKeepIds)) {
      previouslyDeletedCount++;
    } else {
      newCount++;
    }

    if (item.checklist.length > 0) checklists++;
    attachments += item.attachments.length;
  }

  return {
    total: parsedNotes.length,
    newCount,
    modifiedCount,
    previouslyDeletedCount,
    duplicates,
    invalidOrEmpty,
    checklists,
    attachments,
  };
}

export async function importParsedKeepNotes(options: {
  uid: string;
  userEmail: string;
  parsedNotes: ParsedKeepNote[];
  existingNotes: Note[];
  reimportMode?: 'skip_existing' | 'update_imported';
  deletedKeepIds?: Set<string>;
  respectDeletedTombstones?: boolean;
  onlyExternalIds?: Set<string>;
  skipCompletedExternalIds?: Set<string>;
  jobId?: string;
  concurrency?: number;
  batchSize?: number;
  attachmentConcurrency?: number;
  timeouts?: KeepImportTimeoutConfig;
  signal?: AbortSignal;
  attachmentSignal?: AbortSignal;
  onProgress?: (progress: KeepImportProgress) => void;
  onOfflineStateChange?: (offline: boolean) => void;
  onCheckpoint?: (info: {
    completedExternalIds: string[];
    failedExternalIds: string[];
    failedNoteRecords: FailedNoteDiagnosticRecord[];
    importedCount: number;
    updatedCount: number;
    skippedDuplicates: number;
    failedCount: number;
    attachmentsTotal: number;
    attachmentsCompleted: number;
    attachmentsFailed: number;
  }) => void;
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
  onAttachmentsProgress?: (status: KeepBackgroundAttachmentsStatus) => void;
  onAttachmentsComplete?: (result: KeepBackgroundAttachmentsResult) => void;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  adapters?: KeepImportAdapters;
}): Promise<KeepImportResult> {
  const {
    uid,
    userEmail,
    parsedNotes,
    existingNotes,
    reimportMode = 'skip_existing',
    deletedKeepIds,
    respectDeletedTombstones = true,
    onlyExternalIds,
    skipCompletedExternalIds,
    jobId: rawJobId,
    concurrency = 2,
    batchSize = 10,
    attachmentConcurrency = 3,
    timeouts,
    signal,
    attachmentSignal,
    onProgress,
    onOfflineStateChange,
    onCheckpoint,
    onNotesPhaseComplete,
    onAttachmentsProgress,
    onAttachmentsComplete,
    onRegisterFallback,
    adapters,
  } = options;

  const jobId = rawJobId || `job_${safeRandomId()}`;
  const startedAt = Date.now();
  const workerConcurrency = Math.max(1, Math.min(8, Math.round(concurrency)));
  const chunkBatchSize = Math.max(1, Math.min(15, Math.round(batchSize)));
  const mediaConcurrency = Math.max(1, Math.min(6, Math.round(attachmentConcurrency)));

  const batchTaskTimeoutMs = timeouts?.batchTaskTimeoutMs ?? 36_000;
  const noteTaskTimeoutMs = timeouts?.noteTaskTimeoutMs ?? 24_000;
  const innerBatchTimeoutMs =
    batchTaskTimeoutMs >= 24_000 ? Math.floor(batchTaskTimeoutMs * 0.72) : batchTaskTimeoutMs;
  const innerNoteTimeoutMs =
    noteTaskTimeoutMs >= 16_000 ? Math.floor(noteTaskTimeoutMs * 0.72) : noteTaskTimeoutMs;
  const attachmentTaskTimeoutMs = timeouts?.attachmentTaskTimeoutMs ?? 90_000;
  const watchdogIntervalMs = timeouts?.watchdogIntervalMs ?? 2_000;
  const stallThresholdMs = timeouts?.stallThresholdMs ?? 32_000;
  const retryBaseDelayMs = timeouts?.retryBaseDelayMs ?? 350;

  const persistBatch = adapters?.persistBatch || batchUpsertNotesInFirestore;
  const persistSingleCreate =
    adapters?.persistSingleCreate ||
    (adapters?.persistBatch
      ? async (
          targetUid: string,
          initial: Partial<Note> & { id?: string },
          timeoutMs: number
        ) => {
          const targetId = initial.id || `note_${safeRandomId()}`;
          await adapters.persistBatch!(
            targetUid,
            [{ mode: 'create', id: targetId, data: initial }],
            timeoutMs
          );
          return targetId;
        }
      : createNoteInFirestore);
  const persistSingleUpdate =
    adapters?.persistSingleUpdate ||
    (adapters?.persistBatch
      ? async (
          targetUid: string,
          noteId: string,
          patch: Partial<Note>,
          timeoutMs: number
        ) => {
          await adapters.persistBatch!(
            targetUid,
            [{ mode: 'update', id: noteId, data: patch }],
            timeoutMs
          );
        }
      : updateNoteInFirestore);
  const clearTombstonesFn = adapters?.clearTombstones || clearTombstonesForNotesInFirestore;
  const verifyPersistedNotesFn =
    adapters?.verifyPersistedNotes ??
    (!adapters?.persistBatch ? verifyNotesExistInFirestore : undefined);
  const appendNoteAttachmentsFn =
    adapters?.appendNoteAttachments ||
    (async (
      targetUid: string,
      noteId: string,
      addition: NoteAttachmentAddition,
      opts?: { ensureNoteData?: Partial<Note>; timeoutMs?: number }
    ) => {
      if (adapters?.persistSingleUpdate) {
        const existing = existingImportedByNoteId.get(noteId);
        const mergedImages = mergeUniqueMediaUrls(existing?.imageUris, addition.imageUris, 50);
        const mergedDrawings = mergeUniqueMediaUrls(existing?.drawingUris, addition.drawingUris, 50);
        const mergedAudios = mergeUniqueMediaUrls(existing?.audioUris, addition.audioUris, 50);
        const patch: Partial<Note> = {
          lastSyncedAt: Date.now(),
        };
        if (addition.imageUris?.length) patch.imageUris = mergedImages;
        if (addition.drawingUris?.length) patch.drawingUris = mergedDrawings;
        if (addition.audioUris?.length) patch.audioUris = mergedAudios;
        await persistSingleUpdate(targetUid, noteId, patch, opts?.timeoutMs ?? noteTaskTimeoutMs);
        if (existing) {
          existing.imageUris = mergedImages;
          existing.drawingUris = mergedDrawings;
          existing.audioUris = mergedAudios;
        }
        return {
          imageUris: mergedImages,
          drawingUris: mergedDrawings,
          audioUris: mergedAudios,
        };
      }
      return appendNoteAttachmentsInFirestore(targetUid, noteId, addition, opts);
    });
  const uploadAttachmentFn = adapters?.uploadAttachment || defaultUploadKeepAttachment;

  // Preload ONLY imported Google Keep notes belonging to uid (manual user notes are never touched)
  const existingLookup = buildExistingKeepNoteLookup(uid, existingNotes, parsedNotes);
  const existingImportedByExternalId = existingLookup.byExternalId;
  const existingImportedByNoteId = existingLookup.byNoteId;

  interface EligibleEntry {
    item: ParsedKeepNote;
    existingMatch: Note | null;
    targetNoteId: string;
    displayTitle: string;
    willQueueAttachments: boolean;
    wasPreviouslyDeleted: boolean;
  }

  const importLogs: KeepImportLogEntry[] = [];
  const pushLog = (
    level: KeepImportLogEntry['level'],
    stage: KeepImportStageLabel,
    message: string,
    externalKeepId?: string
  ) => {
    if (importLogs.length >= 300) {
      importLogs.shift();
    }
    importLogs.push({
      timestamp: Date.now(),
      level,
      stage,
      message,
      externalKeepId,
    });
  };

  pushLog(
    'info',
    'Scanning eligible notes',
    `Inspecting ${parsedNotes.length} discovered Keep entries.`
  );

  // Step 1: Pre-classify every discovered note upfront for mathematically accurate counters
  const totalDiscovered = parsedNotes.length;
  const seenInBatch = new Set<string>();
  const seenMatchedNoteIds = new Set<string>();
  const eligibleEntries: EligibleEntry[] = [];
  const savedNotes: Note[] = [];
  const errors: string[] = [];
  const noteErrorByExtId = new Map<string, string>();
  let alreadyImportedCount = 0;
  let previouslyDeletedCount = 0;
  let intraBatchSkipped = 0;
  let invalidSkipped = 0;
  let unrecoverableSkipped = 0;
  let plannedAttachmentsTotal = 0;

  for (let i = 0; i < totalDiscovered; i++) {
    const item = parsedNotes[i];
    if (!item || !item.externalKeepId) {
      invalidSkipped++;
      pushLog('warning', 'Scanning eligible notes', `Skipped entry #${i + 1} (missing identifier).`);
      continue;
    }

    const hasContent =
      item.title.trim().length > 0 ||
      item.content.trim().length > 0 ||
      item.checklist.length > 0 ||
      item.attachments.length > 0;
    const existingMatch = existingLookup.findMatch(item);
    const isPreviouslyDeleted = !existingMatch && isKeepNotePreviouslyDeleted(item, deletedKeepIds);

    if (!hasContent) {
      invalidSkipped++;
      if (isPreviouslyDeleted && !respectDeletedTombstones) {
        unrecoverableSkipped++;
        const warnMsg = `Skipped "${item.externalKeepId}" — this previously deleted record has no recoverable text, checklist, or attachments in the Google Keep source.`;
        errors.push(warnMsg);
        pushLog('warning', 'Scanning eligible notes', warnMsg, item.externalKeepId);
      } else {
        pushLog(
          'info',
          'Scanning eligible notes',
          `Skipped empty Keep note (${item.externalKeepId}).`,
          item.externalKeepId
        );
      }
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

    if (existingMatch) {
      if (seenMatchedNoteIds.has(existingMatch.id)) {
        intraBatchSkipped++;
        continue;
      }
      seenMatchedNoteIds.add(existingMatch.id);
      const isModified = hasParsedKeepNoteChanged(item, existingMatch);
      if (reimportMode === 'skip_existing' && !isModified) {
        alreadyImportedCount++;
        continue;
      }
    } else if (isPreviouslyDeleted && respectDeletedTombstones) {
      previouslyDeletedCount++;
      pushLog(
        'info',
        'Scanning eligible notes',
        `Skipped previously deleted Keep note (${item.externalKeepId}) to respect user deletion tombstone.`,
        item.externalKeepId
      );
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

    const willQueueAttachments = item.attachments.length > 0;

    eligibleEntries.push({
      item,
      existingMatch,
      targetNoteId,
      displayTitle,
      willQueueAttachments,
      wasPreviouslyDeleted: isPreviouslyDeleted,
    });
    if (willQueueAttachments) {
      plannedAttachmentsTotal += item.attachments.length;
    }
  }

  const totalEligible = eligibleEntries.length;
  const skippedDuplicates = alreadyImportedCount + intraBatchSkipped + previouslyDeletedCount;

  let importedCount = 0;
  let restoredCount = 0;
  let updatedCount = 0;
  let failedCount = 0;
  let stalledRecoveries = 0;
  let activeWorkersCount = 0;
  let attachmentsTotal = plannedAttachmentsTotal;
  let attachmentsCompleted = 0;
  let attachmentsFailed = 0;

  const settledExternalIds = new Set<string>();
  const completedExternalIds = new Set<string>(
    skipCompletedExternalIds ? Array.from(skipCompletedExternalIds) : []
  );
  const failedExternalIdsSet = new Set<string>();
  const discoveredLabelsSet = new Set<string>();
  const methodForCheckpoint: 'google_keep_api' | 'google_takeout' =
    parsedNotes[0]?.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout';

  interface AttachmentTask {
    attachmentId: string;
    index: number;
    noteId: string;
    externalKeepId: string;
    displayTitle: string;
    ensureNoteData: Partial<Note>;
    attachment: ParsedKeepAttachment;
  }

  const attachmentTasks: AttachmentTask[] = [];
  const attachmentItemMap = new Map<string, KeepAttachmentProgressItem>();
  const getAttachmentItemsSnapshot = (): KeepAttachmentProgressItem[] =>
    Array.from(attachmentItemMap.values());

  const retryQueue: EligibleEntry[] = [];
  const retryEnqueuedIds = new Set<string>();
  const pendingRetryIds = new Set<string>();
  const activeRetryingIds = new Set<string>();
  const attemptCountByExtId = new Map<string, number>();
  const failedNoteRecordsMap = new Map<string, FailedNoteDiagnosticRecord>();
  let isOfflinePaused = false;
  let lastEmitAt = 0;

  const enqueueRetry = (entry: EligibleEntry) => {
    const extId = entry.item.externalKeepId;
    if (
      settledExternalIds.has(extId) ||
      retryEnqueuedIds.has(extId)
    ) {
      return;
    }
    retryEnqueuedIds.add(extId);
    pendingRetryIds.add(extId);
    retryQueue.push(entry);
  };

  const emitProgress = (
    phase: KeepImportProgress['phase'],
    stageStatus: KeepImportStageLabel,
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
        ? previouslyDeletedCount > 0
          ? 0
          : 100
        : phase === 'done'
          ? 100
          : Math.min(99, Math.round((completedEligible / totalEligible) * 100));

    const attachmentsHandled = Math.min(
      attachmentsTotal,
      attachmentsCompleted + attachmentsFailed
    );
    const attachmentsRemaining = Math.max(0, attachmentsTotal - attachmentsHandled);
    const attachmentsProgressPct =
      attachmentsTotal === 0
        ? 100
        : attachmentsHandled >= attachmentsTotal
          ? 100
          : Math.min(99, Math.round((attachmentsHandled / attachmentsTotal) * 100));

    // Main import bar reaches 100% as soon as all eligible notes settle; attachments run asynchronously in background
    const progressPct =
      totalEligible === 0 && previouslyDeletedCount > 0
        ? 0
        : phase === 'done'
          ? 100
          : totalEligible === 0
            ? phase === 'interrupted'
              ? 0
              : 100
            : Math.min(99, Math.round((completedEligible / totalEligible) * 100));

    const pendingCount =
      phase === 'done' || phase === 'interrupted' ? 0 : pendingRetryIds.size;
    const retryingCount =
      phase === 'retrying_notes' ? activeRetryingIds.size : 0;

    onProgress({
      phase,
      totalDiscovered,
      alreadyImportedCount,
      previouslyDeletedCount,
      totalEligible,
      completedEligible,
      remainingEligible,
      pendingCount,
      retryingCount,
      stalledRecoveries,
      activeWorkers: activeWorkersCount,
      current: completedEligible,
      total: totalEligible,
      importedCount,
      restoredCount,
      updatedCount,
      skippedDuplicates,
      intraBatchSkipped,
      invalidSkipped,
      unrecoverableSkipped,
      failedCount,
      attachmentsTotal,
      attachmentsCompleted,
      attachmentsFailed,
      attachmentsRemaining,
      attachmentsInBackground: attachmentTasks.length > 0 && phase === 'done',
      notesProgressPct,
      attachmentsProgressPct,
      progressPct,
      concurrency: workerConcurrency,
      stageStatus,
      currentStage,
      currentTitle,
      isOfflinePaused,
      jobId,
      failedNoteRecords: Array.from(failedNoteRecordsMap.values()),
      attachmentItems: getAttachmentItemsSnapshot(),
    });
  };

  emitProgress(
    'preparing',
    'Scanning eligible notes',
    totalEligible > 0
      ? `Queued ${totalEligible} note${totalEligible === 1 ? '' : 's'} across ${Math.min(workerConcurrency, Math.max(1, totalEligible))} workers`
      : previouslyDeletedCount > 0
        ? `${previouslyDeletedCount} previously deleted note${previouslyDeletedCount === 1 ? '' : 's'} skipped (enable recovery to import)`
        : 'All notes already in workspace',
    totalEligible > 0 ? `${totalEligible} notes queued` : '0 remaining',
    true
  );

  const recordNoteSuccess = async (entry: EligibleEntry, now: number) => {
    const extId = entry.item.externalKeepId;
    if (settledExternalIds.has(extId)) return;
    settledExternalIds.add(extId);
    retryEnqueuedIds.delete(extId);

    const { item, existingMatch, targetNoteId, displayTitle, willQueueAttachments } = entry;
    for (const lbl of item.labels) {
      discoveredLabelsSet.add(lbl);
    }
    completedExternalIds.add(extId);

    const existingImageUris = existingMatch ? [...existingMatch.imageUris] : [];
    const existingAudioUris = existingMatch ? [...existingMatch.audioUris] : [];
    const safeCreatedAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && item.createdAt > 0
        ? item.createdAt
        : now;
    const baseUpdatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) && item.updatedAt > 0
        ? item.updatedAt
        : safeCreatedAt;
    const effectiveUpdatedAt = !respectDeletedTombstones
      ? Math.max(now, baseUpdatedAt)
      : baseUpdatedAt;
    const isInTrash = Boolean(item.isInTrash);
    const isArchived = isInTrash ? false : Boolean(item.isArchived);
    const isPinned = isInTrash ? false : Boolean(item.isPinned);

    const noteSnapshot: Note = {
      id: targetNoteId,
      userId: uid,
      title: item.title,
      content: item.content,
      color: item.color,
      isPinned,
      isArchived,
      isInTrash,
      trashDeletedAt: isInTrash ? now : null,
      labels: item.labels,
      checklist: item.checklist,
      imageUris: existingImageUris,
      drawingUris: existingMatch ? [...existingMatch.drawingUris] : [],
      audioUris: existingAudioUris,
      reminderTime: existingMatch?.reminderTime ?? null,
      createdAt: existingMatch?.createdAt ?? safeCreatedAt,
      updatedAt: effectiveUpdatedAt,
      importSource: 'google_keep',
      externalKeepId: String(extId).slice(0, 512),
      importedAt: existingMatch?.importedAt ?? now,
      lastSyncedAt: now,
      importedFromEmail: userEmail,
      importedMethod: item.method,
    };

    savedNotes.push(noteSnapshot);
    existingImportedByExternalId.set(extId, noteSnapshot);
    existingImportedByNoteId.set(targetNoteId, noteSnapshot);

    if (existingMatch) {
      updatedCount++;
    } else {
      importedCount++;
      if (entry.wasPreviouslyDeleted) {
        restoredCount++;
      }
    }

    // Queue attachments separately so they NEVER block note completion
    if (willQueueAttachments && item.attachments.length > 0) {
      for (let idx = 0; idx < item.attachments.length; idx++) {
        const att = item.attachments[idx];
        const attachmentId = await computeDeterministicKeepAttachmentId(
          uid,
          targetNoteId,
          att.kind,
          att.filename,
          idx
        );
        attachmentTasks.push({
          attachmentId,
          index: idx,
          noteId: targetNoteId,
          externalKeepId: extId,
          displayTitle,
          ensureNoteData: noteSnapshot,
          attachment: att,
        });
        attachmentItemMap.set(attachmentId, {
          id: attachmentId,
          noteId: targetNoteId,
          externalKeepId: extId,
          noteTitle: displayTitle,
          filename: att.filename,
          kind: att.kind,
          mimeType: att.mimeType,
          status: 'pending',
          attempts: 0,
          maxAttempts: 3,
          updatedAt: Date.now(),
        });
      }
    }
  };

  const recordNoteFailure = (entry: EligibleEntry, errOrReason: unknown) => {
    const extId = entry.item.externalKeepId;
    if (settledExternalIds.has(extId)) return;
    settledExternalIds.add(extId);
    pendingRetryIds.delete(extId);
    activeRetryingIds.delete(extId);
    failedCount++;
    failedExternalIdsSet.add(extId);
    if (entry.willQueueAttachments) {
      attachmentsTotal = Math.max(0, attachmentsTotal - entry.item.attachments.length);
    }
    const classified = classifyKeepImportError(errOrReason);
    const attemptCount = Math.max(1, attemptCountByExtId.get(extId) || 1);
    const diagRecord: FailedNoteDiagnosticRecord = {
      id: `${jobId}:${extId}`,
      jobId,
      noteId: entry.targetNoteId,
      externalKeepId: extId,
      noteTitle: entry.displayTitle,
      reason: classified.reason,
      errorCode: classified.errorCode,
      errorResponse: classified.errorResponse,
      attemptCount,
      canRetry: classified.canRetry,
      resolved: false,
      lastAttemptedAt: Date.now(),
      accountEmail: userEmail,
      uid,
    };
    failedNoteRecordsMap.set(extId, diagRecord);
    const msg = `"${entry.displayTitle}": ${classified.reason}`;
    noteErrorByExtId.set(extId, msg);
    errors.push(msg);
    pushLog('error', 'Retrying note', `${msg} [${classified.errorCode}]`, extId);
  };

  const promoteRescuedEntry = async (entry: EligibleEntry, now: number) => {
    const extId = entry.item.externalKeepId;
    const wasFailed = failedExternalIdsSet.has(extId);
    if (wasFailed) {
      failedExternalIdsSet.delete(extId);
      failedNoteRecordsMap.delete(extId);
      failedCount = Math.max(0, failedCount - 1);
      if (entry.willQueueAttachments) {
        attachmentsTotal += entry.item.attachments.length;
      }
      const prevErrMsg = noteErrorByExtId.get(extId);
      if (prevErrMsg) {
        noteErrorByExtId.delete(extId);
        const errIdx = errors.indexOf(prevErrMsg);
        if (errIdx >= 0) errors.splice(errIdx, 1);
      }
    }
    if (settledExternalIds.has(extId) && wasFailed) {
      settledExternalIds.delete(extId);
    }
    if (!settledExternalIds.has(extId)) {
      await recordNoteSuccess(entry, now);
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
          externalKeepId: item.externalKeepId,
          lastSyncedAt: now,
          importedFromEmail: userEmail,
          importedMethod: item.method,
        },
      };
    }

    const effectiveUpdatedAt = !respectDeletedTombstones
      ? Math.max(now, item.updatedAt)
      : item.updatedAt;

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
        updatedAt: effectiveUpdatedAt,
        importSource: 'google_keep',
        externalKeepId: item.externalKeepId,
        importedAt: now,
        lastSyncedAt: now,
        importedFromEmail: userEmail,
        importedMethod: item.method,
      },
    };
  };

  const persistCheckpointNow = () => {
    saveKeepImportCheckpoint(uid, {
      uid,
      method: methodForCheckpoint,
      reimportMode,
      totalDiscovered,
      completedExternalIds: Array.from(completedExternalIds),
      failedExternalIds: Array.from(failedExternalIdsSet),
      updatedAt: Date.now(),
    });
    onCheckpoint?.({
      completedExternalIds: Array.from(completedExternalIds),
      failedExternalIds: Array.from(failedExternalIdsSet),
      failedNoteRecords: Array.from(failedNoteRecordsMap.values()),
      importedCount,
      updatedCount,
      skippedDuplicates,
      failedCount,
      attachmentsTotal,
      attachmentsCompleted,
      attachmentsFailed,
    });
  };

  // If recovering previously deleted notes, clear ALL matching tombstones (including legacy IDs & alternate anchors) first so they are never suppressed
  if (!respectDeletedTombstones && eligibleEntries.length > 0) {
    const localKeepTombs = getLocalKeepTombstones(uid);
    const localNoteTombs = getLocalNoteTombstones(uid);
    const toClearMap = new Map<string, { noteId: string; externalKeepId?: string }>();
    const recoveryExtSet = new Set<string>();

    for (const e of eligibleEntries) {
      const extIdsForEntry = [
        e.item.externalKeepId,
        ...(e.item.sourceAnchorKey ? [e.item.sourceAnchorKey] : []),
        ...(e.item.alternateKeepIds || []),
      ].filter(Boolean);

      for (const extId of extIdsForEntry) {
        recoveryExtSet.add(extId);
        toClearMap.set(`${e.targetNoteId}::${extId}`, {
          noteId: e.targetNoteId,
          externalKeepId: extId,
        });
        const kTomb = localKeepTombs[extId];
        if (kTomb?.noteId) {
          toClearMap.set(`${kTomb.noteId}::${extId}`, {
            noteId: kTomb.noteId,
            externalKeepId: extId,
          });
        }
      }
    }
    for (const [nId, tomb] of Object.entries(localNoteTombs)) {
      if (tomb?.externalKeepId && recoveryExtSet.has(tomb.externalKeepId)) {
        toClearMap.set(`${nId}::${tomb.externalKeepId}`, {
          noteId: nId,
          externalKeepId: tomb.externalKeepId,
        });
      }
    }
    await clearTombstonesFn(uid, Array.from(toClearMap.values())).catch(() => {});
  }

  // Phase 1: Self-recovering byte-budgeted concurrent batch queue
  if (eligibleEntries.length > 0 && !signal?.aborted) {
    const MAX_CHUNK_BYTES = 450_000;
    const estimateEntryBytes = (entry: EligibleEntry): number => {
      const len =
        (entry.item.title?.length || 0) +
        (entry.item.content?.length || 0) +
        JSON.stringify(entry.item.checklist || []).length +
        JSON.stringify(entry.item.labels || []).length +
        512;
      return Math.ceil(len * 1.5);
    };

    const batchChunks: EligibleEntry[][] = [];
    let currentChunk: EligibleEntry[] = [];
    let currentChunkBytes = 0;
    for (const entry of eligibleEntries) {
      const est = estimateEntryBytes(entry);
      if (
        currentChunk.length > 0 &&
        (currentChunk.length >= chunkBatchSize || currentChunkBytes + est > MAX_CHUNK_BYTES)
      ) {
        batchChunks.push(currentChunk);
        currentChunk = [];
        currentChunkBytes = 0;
      }
      currentChunk.push(entry);
      currentChunkBytes += est;
    }
    if (currentChunk.length > 0) {
      batchChunks.push(currentChunk);
    }

    emitProgress(
      'importing_notes',
      'Saving note',
      `Saving notes concurrently (${workerConcurrency} workers)...`,
      eligibleEntries[0]?.displayTitle || 'Saving notes...',
      true
    );

    const handleOfflineTransition = (offline: boolean) => {
      isOfflinePaused = offline;
      onOfflineStateChange?.(offline);
      if (offline) {
        emitProgress(
          'importing_notes',
          'Paused',
          'Waiting for internet connection to resume import...',
          'Network offline — import paused safely',
          true
        );
      } else {
        emitProgress(
          'importing_notes',
          'Saving note',
          'Internet restored — resuming Google Keep import...',
          'Resuming queue...',
          true
        );
      }
    };

    await runSelfRecoveringQueue<EligibleEntry[]>({
      items: batchChunks,
      concurrency: workerConcurrency,
      taskTimeoutMs: batchTaskTimeoutMs,
      watchdogIntervalMs,
      stallThresholdMs,
      signal,
      getLabel: (chunk) => chunk[0]?.displayTitle || `${chunk.length} notes`,
      onActiveWorkersChange: (count) => {
        activeWorkersCount = count;
      },
      runTask: async (chunk, workerSignal) => {
        if (signal?.aborted || workerSignal.aborted) return;
        await waitUntilOnlineAbortable(workerSignal, handleOfflineTransition);
        if (signal?.aborted || workerSignal.aborted) return;

        for (const e of chunk) {
          attemptCountByExtId.set(
            e.item.externalKeepId,
            (attemptCountByExtId.get(e.item.externalKeepId) || 0) + 1
          );
        }

        const now = Date.now();
        const batchPayload = chunk.map((e) => toBatchItem(e, now));
        const chunkLastTitle = chunk[chunk.length - 1]?.displayTitle || 'Notes batch';

        emitProgress(
          'importing_notes',
          'Processing note',
          `Processing notes (${workerConcurrency} workers)...`,
          chunk[0]?.displayTitle || chunkLastTitle
        );

        await withPromiseTimeout(
          persistBatch(uid, batchPayload, innerBatchTimeoutMs),
          batchTaskTimeoutMs,
          `Saving batch (${chunk.length} notes)`,
          workerSignal
        );

        if (signal?.aborted || workerSignal.aborted) return;

        for (const entry of chunk) {
          await recordNoteSuccess(entry, now);
        }
        persistCheckpointNow();

        emitProgress(
          'importing_notes',
          'Saving note',
          `Saving notes concurrently (${Math.max(1, activeWorkersCount)} active workers)...`,
          chunkLastTitle
        );
      },
      onTaskStalled: (chunk, reason, isTimeout) => {
        if (signal?.aborted) return;
        for (const entry of chunk) {
          enqueueRetry(entry);
        }
        if (isTimeout) {
          stalledRecoveries++;
          emitProgress(
            'importing_notes',
            'Recovering stalled worker',
            'Recovering stalled worker and deferring slow notes...',
            reason,
            true
          );
        }
        pushLog(
          'warning',
          'Recovering stalled worker',
          `Re-queued ${chunk.length} note${chunk.length === 1 ? '' : 's'} for isolated retry (${reason}).`
        );
      },
      onWatchdogRecovery: (_recoveredCount, reason) => {
        emitProgress(
          'importing_notes',
          'Recovering stalled worker',
          'Recovering stalled worker and resuming queue...',
          reason,
          true
        );
      },
    });
  }

  // Phase 1B: Isolated non-blocking Retry Queue (processes problematic/slow notes 1-by-1 with exponential backoff)
  if (retryQueue.length > 0 && !signal?.aborted) {
    const itemsToRetry = retryQueue.splice(0, retryQueue.length);
    const maxRetryAttempts = 3;
    pushLog(
      'info',
      'Retrying note',
      `Retrying ${itemsToRetry.length} deferred note${itemsToRetry.length === 1 ? '' : 's'} individually.`
    );

    emitProgress(
      'retrying_notes',
      'Retrying note',
      `Retrying ${itemsToRetry.length} deferred note${itemsToRetry.length === 1 ? '' : 's'}...`,
      itemsToRetry[0]?.displayTitle || 'Retrying note...',
      true
    );

    const handleRetryOfflineTransition = (offline: boolean) => {
      isOfflinePaused = offline;
      onOfflineStateChange?.(offline);
      if (offline) {
        emitProgress(
          'retrying_notes',
          'Paused',
          'Waiting for internet connection before retrying remaining notes...',
          'Network offline — retry queue paused safely',
          true
        );
      }
    };

    await runSelfRecoveringQueue<EligibleEntry>({
      items: itemsToRetry,
      concurrency: workerConcurrency,
      taskTimeoutMs: noteTaskTimeoutMs * maxRetryAttempts + retryBaseDelayMs * 8,
      watchdogIntervalMs,
      stallThresholdMs,
      signal,
      getLabel: (entry) => entry.displayTitle,
      onActiveWorkersChange: (count) => {
        activeWorkersCount = count;
      },
      runTask: async (entry, workerSignal) => {
        const extId = entry.item.externalKeepId;
        pendingRetryIds.delete(extId);
        activeRetryingIds.add(extId);
        let lastErr: any = null;
        let refreshedFirebaseToken = false;

        try {
          for (let attempt = 1; attempt <= maxRetryAttempts; attempt++) {
            if (signal?.aborted || workerSignal.aborted) return;
            await waitUntilOnlineAbortable(workerSignal, handleRetryOfflineTransition);
            if (signal?.aborted || workerSignal.aborted) return;

            attemptCountByExtId.set(
              extId,
              (attemptCountByExtId.get(extId) || 0) + 1
            );
            const entryNow = Date.now();
            const singleItem = toBatchItem(entry, entryNow);

            emitProgress(
              'retrying_notes',
              'Retrying note',
              `Retrying note (attempt ${attempt}/${maxRetryAttempts})...`,
              entry.displayTitle,
              attempt === 1
            );

            try {
              await withPromiseTimeout<unknown>(
                singleItem.mode === 'create'
                  ? persistSingleCreate(
                      uid,
                      { ...singleItem.data, id: singleItem.id },
                      innerNoteTimeoutMs
                    )
                  : persistSingleUpdate(uid, singleItem.id, singleItem.data, innerNoteTimeoutMs),
                noteTaskTimeoutMs,
                `Saving "${entry.displayTitle}"`,
                workerSignal
              );

              if (signal?.aborted || workerSignal.aborted) return;
              activeRetryingIds.delete(extId);
              await recordNoteSuccess(entry, entryNow);
              persistCheckpointNow();
              emitProgress(
                'retrying_notes',
                'Saving note',
                `Saved retried note`,
                entry.displayTitle
              );
              return;
            } catch (err: any) {
              if (signal?.aborted || workerSignal.aborted || isAbortLikeError(err)) return;
              lastErr = err;
              if (isPermissionOrAuthError(err) && !refreshedFirebaseToken) {
                refreshedFirebaseToken = true;
                await firebaseAuth?.currentUser?.getIdToken(true).catch(() => {});
                continue;
              }
              const classified = classifyKeepImportError(err);
              if (!classified.canRetry) {
                break;
              }
              if (attempt < maxRetryAttempts) {
                const jitter = Math.floor(Math.random() * 180);
                const delay = Math.min(6_000, retryBaseDelayMs * Math.pow(2, attempt - 1)) + jitter;
                await new Promise((r) => setTimeout(r, delay));
              }
            }
          }

          activeRetryingIds.delete(extId);
          recordNoteFailure(entry, lastErr || new Error('Failed to save note after retry'));
          persistCheckpointNow();
          emitProgress(
            'retrying_notes',
            'Retrying note',
            `Retrying remaining deferred notes...`,
            entry.displayTitle
          );
        } finally {
          activeRetryingIds.delete(extId);
        }
      },
      onTaskStalled: (entry, reason, isTimeout) => {
        const extId = entry.item.externalKeepId;
        pendingRetryIds.delete(extId);
        activeRetryingIds.delete(extId);
        if (signal?.aborted) return;
        if (isTimeout) stalledRecoveries++;
        recordNoteFailure(entry, new Error(reason));
        persistCheckpointNow();
      },
      onWatchdogRecovery: (_recoveredCount, reason) => {
        emitProgress(
          'retrying_notes',
          'Recovering stalled worker',
          'Recovering stalled retry worker...',
          reason,
          true
        );
      },
    });
  }

  // Reconcile any leftover un-settled items if aborted cleanly
  const interrupted = Boolean(signal?.aborted);

  // Verify ALL eligible documents against Firestore so timed-out client writes that actually committed are promoted cleanly
  if (!interrupted && eligibleEntries.length > 0 && verifyPersistedNotesFn) {
    emitProgress(
      'importing_notes',
      'Finalizing import',
      `Verifying ${eligibleEntries.length} notes in Firestore...`,
      '',
      true
    );
    try {
      const allEligibleIds = eligibleEntries.map((e) => e.targetNoteId);
      let verification = await verifyPersistedNotesFn(uid, allEligibleIds);

      // Promote any note already confirmed in Firestore even if an earlier worker timed out
      if (verification.verifiedIds.size > 0) {
        const rescueNow = Date.now();
        for (const entry of eligibleEntries) {
          if (
            verification.verifiedIds.has(entry.targetNoteId) &&
            (failedExternalIdsSet.has(entry.item.externalKeepId) ||
              !savedNotes.some((sn) => sn.id === entry.targetNoteId))
          ) {
            await promoteRescuedEntry(entry, rescueNow);
          }
        }
      }

      if (verification.missingIds.length > 0) {
        const entryByTargetId = new Map(eligibleEntries.map((e) => [e.targetNoteId, e]));
        const missingEntries = verification.missingIds
          .map((id) => entryByTargetId.get(id))
          .filter((e): e is EligibleEntry => Boolean(e));

        pushLog(
          'warning',
          'Finalizing import',
          `${missingEntries.length} note${missingEntries.length === 1 ? '' : 's'} not confirmed on read-back; retrying batch write...`
        );

        for (let offset = 0; offset < missingEntries.length; offset += chunkBatchSize) {
          const retrySlice = missingEntries.slice(offset, offset + chunkBatchSize);
          const retryNow = Date.now();
          const batchPayload = retrySlice.map((entry) => toBatchItem(entry, retryNow));
          let sliceTargetsToSingleRetry: EligibleEntry[] = [];
          try {
            await withPromiseTimeout(
              persistBatch(uid, batchPayload, innerBatchTimeoutMs),
              batchTaskTimeoutMs,
              `Verification batch retry (${retrySlice.length} notes)`
            );
            const sliceCheck = await verifyPersistedNotesFn(
              uid,
              retrySlice.map((e) => e.targetNoteId)
            );
            const stillMissing = new Set(sliceCheck.missingIds);
            sliceTargetsToSingleRetry = retrySlice.filter((e) => stillMissing.has(e.targetNoteId));
          } catch {
            sliceTargetsToSingleRetry = retrySlice;
          }
          for (const entry of sliceTargetsToSingleRetry) {
            const singleItem = toBatchItem(entry, Date.now());
            try {
              if (singleItem.mode === 'create') {
                await persistSingleCreate(
                  uid,
                  { ...singleItem.data, id: singleItem.id },
                  innerNoteTimeoutMs
                );
              } else {
                await persistSingleUpdate(uid, singleItem.id, singleItem.data, innerNoteTimeoutMs);
              }
            } catch {
              // Re-verification below reconciles final truth
            }
          }
        }
        verification = await verifyPersistedNotesFn(uid, verification.missingIds);

        // Promote notes recovered by verification retry
        if (verification.verifiedIds.size > 0) {
          const postRetryNow = Date.now();
          for (const entry of missingEntries) {
            if (verification.verifiedIds.has(entry.targetNoteId)) {
              await promoteRescuedEntry(entry, postRetryNow);
            }
          }
        }
      }

      if (verification.missingIds.length > 0) {
        const missingSet = new Set(verification.missingIds);
        const entryByTargetId = new Map(eligibleEntries.map((e) => [e.targetNoteId, e]));
        for (let idx = savedNotes.length - 1; idx >= 0; idx--) {
          const sn = savedNotes[idx];
          if (!missingSet.has(sn.id)) continue;
          savedNotes.splice(idx, 1);
          const entry = entryByTargetId.get(sn.id);
          const extId = entry?.item.externalKeepId || sn.externalKeepId || sn.id;
          completedExternalIds.delete(extId);
          existingImportedByExternalId.delete(extId);
          existingImportedByNoteId.delete(sn.id);
          if (entry?.existingMatch) {
            updatedCount = Math.max(0, updatedCount - 1);
          } else {
            importedCount = Math.max(0, importedCount - 1);
            if (entry?.wasPreviouslyDeleted) {
              restoredCount = Math.max(0, restoredCount - 1);
            }
          }
          if (!failedExternalIdsSet.has(extId)) {
            failedCount++;
            failedExternalIdsSet.add(extId);
            const reason = `Firestore verification failed for users/${uid}/notes/${sn.id}`;
            const diagRecord: FailedNoteDiagnosticRecord = {
              id: `${jobId}:${extId}`,
              jobId,
              noteId: sn.id,
              externalKeepId: extId,
              noteTitle: entry?.displayTitle || sn.title || sn.id,
              reason: 'Note write could not be verified on read-back.',
              errorCode: 'verification-failed',
              errorResponse: reason,
              attemptCount: Math.max(1, attemptCountByExtId.get(extId) || 1),
              canRetry: true,
              resolved: false,
              lastAttemptedAt: Date.now(),
              accountEmail: userEmail,
              uid,
            };
            failedNoteRecordsMap.set(extId, diagRecord);
            const msg = `"${entry?.displayTitle || sn.title || sn.id}": ${reason}`;
            noteErrorByExtId.set(extId, msg);
            errors.push(msg);
            pushLog('error', 'Finalizing import', reason, extId);
          }
        }
        // Drop queued attachment tasks targeting unverified notes
        for (let aIdx = attachmentTasks.length - 1; aIdx >= 0; aIdx--) {
          const task = attachmentTasks[aIdx];
          if (missingSet.has(task.noteId)) {
            attachmentItemMap.delete(task.attachmentId);
            attachmentTasks.splice(aIdx, 1);
            attachmentsTotal = Math.max(0, attachmentsTotal - 1);
          }
        }
      }
    } catch (verifyErr: any) {
      pushLog(
        'warning',
        'Finalizing import',
        `Post-write verification skipped (${verifyErr?.message || 'network unavailable'}).`
      );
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
    persistCheckpointNow();
  }

  emitProgress(
    interrupted ? 'interrupted' : 'done',
    interrupted
      ? 'Paused'
      : totalEligible === 0 && previouslyDeletedCount > 0
        ? 'Completed'
        : attachmentTasks.length > 0
          ? 'Finalizing import'
          : 'Completed',
    interrupted
      ? 'Import paused safely. Your imported notes have been saved.'
      : totalEligible === 0 && previouslyDeletedCount > 0
        ? `All ${previouslyDeletedCount} notes from this export were previously deleted from your account. Use recovery mode to restore them.`
        : attachmentTasks.length > 0
          ? 'Notes imported! Processing attachments in background...'
          : totalEligible === 0
            ? 'All notes from this export are already in Tonygists Keep.'
            : restoredCount > 0 && restoredCount === importedCount
              ? `Restored ${restoredCount} Google Keep notes!`
              : 'Google Keep Import Completed!',
    '',
    true
  );

  if (!interrupted) {
    pushLog(
      'success',
      'Completed',
      `Main notes queue finished: ${importedCount} imported${restoredCount > 0 ? ` (${restoredCount} restored)` : ''}, ${updatedCount} updated, ${skippedDuplicates} skipped, ${failedCount} failed, 0 remaining.`
    );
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
  } else {
    pushLog(
      'warning',
      'Paused',
      `Import paused with ${remainingExternalIds.length} remaining eligible notes saved in checkpoint.`
    );
  }

  // Phase 2: Detached Background Attachment Runner (NEVER blocks 100% notes completion!)
  let attachmentsPromise: Promise<KeepBackgroundAttachmentsResult> | undefined;
  const hasBackgroundAttachments = !interrupted && attachmentTasks.length > 0;
  const failedAttachmentRecords: FailedKeepAttachmentRepairRecord[] = [];

  if (hasBackgroundAttachments) {
    attachmentsTotal = attachmentTasks.length;
    const mediaSignal = attachmentSignal;
    const failedAttachmentExternalIdsSet = new Set<string>();
    const attachmentErrors: string[] = [];
    const notePatchChain = new Map<string, Promise<void>>();

    const updateAttachmentItem = (
      attachmentId: string,
      patch: Partial<KeepAttachmentProgressItem>
    ) => {
      const existing = attachmentItemMap.get(attachmentId);
      if (!existing) return;
      attachmentItemMap.set(attachmentId, {
        ...existing,
        ...patch,
        updatedAt: Date.now(),
      });
    };

    const emitBgAttachmentStatus = (running: boolean, currentFilename: string) => {
      const handled = Math.min(attachmentsTotal, attachmentsCompleted + attachmentsFailed);
      const remaining = Math.max(0, attachmentsTotal - handled);
      const effectiveRunning = Boolean(running && remaining > 0);
      const pct =
        attachmentsTotal === 0
          ? 100
          : !effectiveRunning && remaining === 0
            ? 100
            : Math.round((handled / attachmentsTotal) * 100);
      onAttachmentsProgress?.({
        running: effectiveRunning,
        total: attachmentsTotal,
        completed: attachmentsCompleted,
        failed: attachmentsFailed,
        remaining,
        progressPct: pct,
        currentFilename: effectiveRunning ? currentFilename : '',
        interrupted: Boolean(mediaSignal?.aborted),
        items: getAttachmentItemsSnapshot(),
      });
    };

    const enqueueNoteMediaPatch = (
      noteId: string,
      kind: 'image' | 'drawing' | 'audio',
      url: string,
      ensureNoteData: Partial<Note>
    ) => {
      const prev = notePatchChain.get(noteId) || Promise.resolve();
      const next = prev.then(async () => {
        const addition: NoteAttachmentAddition =
          kind === 'drawing'
            ? { drawingUris: [url] }
            : kind === 'audio'
              ? { audioUris: [url] }
              : { imageUris: [url] };
        const merged = await appendNoteAttachmentsFn(uid, noteId, addition, {
          ensureNoteData,
          timeoutMs: noteTaskTimeoutMs,
        });
        const cachedNote = existingImportedByNoteId.get(noteId);
        if (cachedNote) {
          cachedNote.imageUris = merged.imageUris;
          cachedNote.drawingUris = merged.drawingUris;
          cachedNote.audioUris = merged.audioUris;
        }
      });
      notePatchChain.set(noteId, next.catch(() => {}));
      return next;
    };

    emitBgAttachmentStatus(true, attachmentTasks[0]?.attachment.filename || 'Uploading attachments...');

    attachmentsPromise = (async (): Promise<KeepBackgroundAttachmentsResult> => {
      const maxAttAttempts = 3;
      const existingRepairMap = new Map(
        loadFailedKeepAttachments(uid).map((rec) => [rec.id, rec])
      );

      try {
        await runSelfRecoveringQueue<AttachmentTask>({
        items: attachmentTasks,
        concurrency: mediaConcurrency,
        taskTimeoutMs: attachmentTaskTimeoutMs,
        watchdogIntervalMs,
        stallThresholdMs: Math.max(stallThresholdMs, attachmentTaskTimeoutMs + 2_000),
        signal: mediaSignal,
        getLabel: (task) => task.attachment.filename,
        runTask: async (task, workerSignal) => {
          if (mediaSignal?.aborted || workerSignal.aborted) return;

          const existingRepair = existingRepairMap.get(task.attachmentId);
          let uploadedUrl: string | undefined = existingRepair?.uploadedUrl;
          let cachedPayload: KeepRepairPayloadRecord | null = null;
          let lastAttemptErr: unknown = null;

          for (let attempt = 1; attempt <= maxAttAttempts; attempt++) {
            if (mediaSignal?.aborted || workerSignal.aborted) return;

            updateAttachmentItem(task.attachmentId, {
              status: attempt === 1 ? 'uploading' : 'retrying',
              attempts: attempt,
              uploadedUrl,
              error: undefined,
            });
            emitBgAttachmentStatus(true, task.attachment.filename);

            try {
              if (!uploadedUrl) {
                const up = await uploadAttachmentFn({
                  uid,
                  noteId: task.noteId,
                  attachmentId: task.attachmentId,
                  index: task.index,
                  displayTitle: task.displayTitle,
                  attachment: task.attachment,
                  signal: workerSignal,
                  onRegisterFallback,
                  cachedPayload,
                });
                uploadedUrl = up.url;
                if (up.cachedPayload) {
                  cachedPayload = up.cachedPayload;
                }
                updateAttachmentItem(task.attachmentId, { uploadedUrl });
              }

              await enqueueNoteMediaPatch(
                task.noteId,
                task.attachment.kind,
                uploadedUrl,
                task.ensureNoteData
              );

              // Fully attached and persisted
              updateAttachmentItem(task.attachmentId, {
                status: 'uploaded',
                attempts: attempt,
                uploadedUrl,
                error: undefined,
              });
              removeFailedKeepAttachment(uid, task.attachmentId);
              await removeKeepRepairPayload(task.attachmentId).catch(() => {});
              attachmentsCompleted++;
              pushLog(
                'success',
                'Importing attachments',
                `Attached "${task.attachment.filename}" to "${task.displayTitle}".`,
                task.externalKeepId
              );
              emitBgAttachmentStatus(true, task.attachment.filename);
              return;
            } catch (err: any) {
              if (mediaSignal?.aborted || workerSignal.aborted || isAbortLikeError(err)) {
                throw err;
              }
              lastAttemptErr = err;
              if (isPermissionOrAuthError(err)) {
                await firebaseAuth?.currentUser?.getIdToken(true).catch(() => {});
              }
              if (attempt < maxAttAttempts) {
                const jitter = Math.floor(Math.random() * 120);
                const delay = Math.min(3_500, retryBaseDelayMs * Math.pow(2, attempt - 1)) + jitter;
                await new Promise((r) => setTimeout(r, delay));
              }
            }
          }

          // Exhausted all 3 automatic attempts — persist repair record & cached payload
          if (cachedPayload && !uploadedUrl) {
            await saveKeepRepairPayload(cachedPayload).catch(() => {});
          }
          const formattedErr = formatKeepAttachmentErrorMessage(lastAttemptErr);
          const wrappedErr: any = new Error(formattedErr);
          wrappedErr.uploadedUrl = uploadedUrl;
          wrappedErr.attempts = maxAttAttempts;
          wrappedErr.hasCachedPayload = Boolean(cachedPayload);
          throw wrappedErr;
        },
        onTaskStalled: (task, reason) => {
          if (mediaSignal?.aborted) return;
          const cleanReason = formatKeepAttachmentErrorMessage(reason);
          const itemSnapshot = attachmentItemMap.get(task.attachmentId);
          const attempts = Math.max(1, itemSnapshot?.attempts || maxAttAttempts);
          const uploadedUrl = itemSnapshot?.uploadedUrl;

          attachmentsFailed++;
          failedAttachmentExternalIdsSet.add(task.externalKeepId);
          updateAttachmentItem(task.attachmentId, {
            status: 'failed',
            attempts,
            error: cleanReason,
          });

          const repairRecord: FailedKeepAttachmentRepairRecord = {
            id: task.attachmentId,
            uid,
            noteId: task.noteId,
            externalKeepId: task.externalKeepId,
            noteTitle: task.displayTitle,
            filename: task.attachment.filename,
            kind: task.attachment.kind,
            mimeType: task.attachment.mimeType,
            apiAttachmentName: task.attachment.apiAttachmentName,
            uploadedUrl,
            hasCachedPayload: Boolean(uploadedUrl || itemSnapshot),
            attempts,
            lastError: cleanReason,
            updatedAt: Date.now(),
          };
          failedAttachmentRecords.push(repairRecord);
          upsertFailedKeepAttachment(uid, repairRecord);

          const fullMsg = `Attachment "${task.attachment.filename}" on "${task.displayTitle}": ${cleanReason}`;
          attachmentErrors.push(fullMsg);
          pushLog('error', 'Importing attachments', fullMsg, task.externalKeepId);
          emitBgAttachmentStatus(true, task.attachment.filename);
        },
        });
      } catch (attQueueErr: any) {
        const errMsg = formatKeepAttachmentErrorMessage(attQueueErr);
        attachmentErrors.push(errMsg);
        pushLog('error', 'Importing attachments', errMsg);
      } finally {
        await Promise.allSettled(Array.from(notePatchChain.values()));
      }

      const finalItems = getAttachmentItemsSnapshot();
      const bgResult: KeepBackgroundAttachmentsResult = {
        total: attachmentsTotal,
        completed: attachmentsCompleted,
        failed: attachmentsFailed,
        interrupted: Boolean(mediaSignal?.aborted),
        failedAttachmentExternalIds: Array.from(failedAttachmentExternalIdsSet),
        errors: attachmentErrors,
        items: finalItems,
        failedRecords: failedAttachmentRecords,
      };
      emitBgAttachmentStatus(false, '');
      onAttachmentsComplete?.(bgResult);
      return bgResult;
    })();
  }

  const activeImportedCount = savedNotes.filter((n) => !n.isArchived && !n.isInTrash).length;
  const archivedImportedCount = savedNotes.filter((n) => n.isArchived && !n.isInTrash).length;
  const trashedImportedCount = savedNotes.filter((n) => n.isInTrash).length;

  console.info('[GoogleKeepImport] Summary:', {
    uid,
    dbKey: getPreferredFirestoreDbKey(),
    collectionPath: `users/${uid}/notes`,
    totalDiscovered,
    totalEligible,
    importedCount,
    updatedCount,
    activeImportedCount,
    archivedImportedCount,
    trashedImportedCount,
    skippedDuplicates,
    failedCount,
    interrupted,
  });

  return {
    jobId,
    totalDiscovered,
    totalFound: totalDiscovered,
    alreadyImportedCount,
    previouslyDeletedCount,
    totalEligible,
    importedCount,
    restoredCount,
    updatedCount,
    activeImportedCount,
    archivedImportedCount,
    trashedImportedCount,
    savedNotes,
    skippedDuplicates,
    intraBatchSkipped,
    invalidSkipped,
    unrecoverableSkipped,
    failedCount,
    stalledRecoveries,
    attachmentsTotal,
    attachmentsCompleted,
    attachmentsFailed,
    attachmentsInBackground: hasBackgroundAttachments,
    interrupted,
    completedExternalIds: Array.from(completedExternalIds),
    remainingExternalIds,
    failedExternalIds: Array.from(failedExternalIdsSet),
    failedNoteRecords: Array.from(failedNoteRecordsMap.values()),
    failedAttachmentExternalIds: [],
    discoveredLabels: Array.from(discoveredLabelsSet),
    errors,
    importLogs,
    attachmentItems: getAttachmentItemsSnapshot(),
    failedAttachmentRecords,
    durationMs: Date.now() - startedAt,
    attachmentsPromise,
  };
}

/**
 * One-click manual repair utility: retries ONLY failed Keep attachments on existing notes
 * without creating duplicate notes or duplicate media files.
 */
export async function retryFailedKeepAttachments(options: {
  uid: string;
  existingNotes: Note[];
  parsedNotes?: ParsedKeepNote[] | null;
  onlyIds?: Set<string>;
  concurrency?: number;
  timeouts?: KeepImportTimeoutConfig;
  signal?: AbortSignal;
  onProgress?: (status: KeepBackgroundAttachmentsStatus) => void;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  adapters?: KeepImportAdapters;
}): Promise<KeepRepairResult> {
  const {
    uid,
    existingNotes,
    parsedNotes,
    onlyIds,
    concurrency = 3,
    timeouts,
    signal,
    onProgress,
    onRegisterFallback,
    adapters,
  } = options;

  const allFailed = loadFailedKeepAttachments(uid);
  const targets = onlyIds ? allFailed.filter((r) => onlyIds.has(r.id)) : allFailed;

  if (targets.length === 0) {
    return {
      total: 0,
      recovered: 0,
      failed: 0,
      remaining: 0,
      interrupted: false,
      items: [],
      remainingRecords: allFailed,
      errors: [],
    };
  }

  const noteTaskTimeoutMs = timeouts?.noteTaskTimeoutMs ?? 8_500;
  const attachmentTaskTimeoutMs = timeouts?.attachmentTaskTimeoutMs ?? 65_000;
  const watchdogIntervalMs = timeouts?.watchdogIntervalMs ?? 2_000;
  const stallThresholdMs = timeouts?.stallThresholdMs ?? 15_000;
  const retryBaseDelayMs = timeouts?.retryBaseDelayMs ?? 350;

  const existingById = new Map<string, Note>();
  for (const n of existingNotes) {
    if (n.userId === uid) existingById.set(n.id, n);
  }
  const parsedByExtId = new Map<string, ParsedKeepNote>();
  if (parsedNotes) {
    for (const p of parsedNotes) parsedByExtId.set(p.externalKeepId, p);
  }

  const persistSingleUpdate = adapters?.persistSingleUpdate || updateNoteInFirestore;
  const appendNoteAttachmentsFn =
    adapters?.appendNoteAttachments ||
    (async (
      targetUid: string,
      noteId: string,
      addition: NoteAttachmentAddition,
      opts?: { ensureNoteData?: Partial<Note>; timeoutMs?: number }
    ) => {
      if (adapters?.persistSingleUpdate) {
        const existing = existingById.get(noteId);
        const mergedImages = mergeUniqueMediaUrls(existing?.imageUris, addition.imageUris, 50);
        const mergedDrawings = mergeUniqueMediaUrls(existing?.drawingUris, addition.drawingUris, 50);
        const mergedAudios = mergeUniqueMediaUrls(existing?.audioUris, addition.audioUris, 50);
        const patch: Partial<Note> = { lastSyncedAt: Date.now() };
        if (addition.imageUris?.length) patch.imageUris = mergedImages;
        if (addition.drawingUris?.length) patch.drawingUris = mergedDrawings;
        if (addition.audioUris?.length) patch.audioUris = mergedAudios;
        await persistSingleUpdate(targetUid, noteId, patch, opts?.timeoutMs ?? noteTaskTimeoutMs);
        if (existing) {
          existing.imageUris = mergedImages;
          existing.drawingUris = mergedDrawings;
          existing.audioUris = mergedAudios;
        }
        return {
          imageUris: mergedImages,
          drawingUris: mergedDrawings,
          audioUris: mergedAudios,
        };
      }
      return appendNoteAttachmentsInFirestore(targetUid, noteId, addition, opts);
    });
  const uploadAttachmentFn = adapters?.uploadAttachment || defaultUploadKeepAttachment;

  const itemMap = new Map<string, KeepAttachmentProgressItem>();
  for (const rec of targets) {
    itemMap.set(rec.id, {
      id: rec.id,
      noteId: rec.noteId,
      externalKeepId: rec.externalKeepId,
      noteTitle: rec.noteTitle,
      filename: rec.filename,
      kind: rec.kind,
      mimeType: rec.mimeType,
      status: 'pending',
      attempts: rec.attempts || 0,
      maxAttempts: 3,
      uploadedUrl: rec.uploadedUrl,
      updatedAt: Date.now(),
    });
  }

  let recovered = 0;
  let failed = 0;
  const errors: string[] = [];
  const notePatchChain = new Map<string, Promise<void>>();

  const updateItem = (id: string, patch: Partial<KeepAttachmentProgressItem>) => {
    const prev = itemMap.get(id);
    if (!prev) return;
    itemMap.set(id, { ...prev, ...patch, updatedAt: Date.now() });
  };

  const emitStatus = (running: boolean, currentFilename: string) => {
    const total = targets.length;
    const handled = Math.min(total, recovered + failed);
    const remaining = Math.max(0, total - handled);
    onProgress?.({
      running,
      total,
      completed: recovered,
      failed,
      remaining,
      progressPct: total === 0 ? 100 : Math.round((handled / total) * 100),
      currentFilename,
      interrupted: Boolean(signal?.aborted),
      items: Array.from(itemMap.values()),
    });
  };

  const enqueueNoteMediaPatch = (
    noteId: string,
    kind: 'image' | 'drawing' | 'audio',
    url: string,
    ensureNoteData?: Partial<Note>
  ) => {
    const prev = notePatchChain.get(noteId) || Promise.resolve();
    const next = prev.then(async () => {
      const addition: NoteAttachmentAddition =
        kind === 'drawing'
          ? { drawingUris: [url] }
          : kind === 'audio'
            ? { audioUris: [url] }
            : { imageUris: [url] };
      const merged = await appendNoteAttachmentsFn(uid, noteId, addition, {
        ensureNoteData,
        timeoutMs: noteTaskTimeoutMs,
      });
      const cached = existingById.get(noteId);
      if (cached) {
        cached.imageUris = merged.imageUris;
        cached.drawingUris = merged.drawingUris;
        cached.audioUris = merged.audioUris;
      }
    });
    notePatchChain.set(noteId, next.catch(() => {}));
    return next;
  };

  emitStatus(true, targets[0]?.filename || 'Retrying failed attachments...');

  const maxAttAttempts = 3;
  await runSelfRecoveringQueue<FailedKeepAttachmentRepairRecord>({
    items: targets,
    concurrency: Math.max(1, Math.min(4, concurrency)),
    taskTimeoutMs: attachmentTaskTimeoutMs,
    watchdogIntervalMs,
    stallThresholdMs: Math.max(stallThresholdMs, attachmentTaskTimeoutMs + 2_000),
    signal,
    getLabel: (rec) => rec.filename,
    runTask: async (rec, workerSignal) => {
      if (signal?.aborted || workerSignal.aborted) return;

      const existingNote = existingById.get(rec.noteId);
      const parsedMatch = parsedByExtId.get(rec.externalKeepId);
      const matchingAttIndex = parsedMatch
        ? parsedMatch.attachments.findIndex(
            (a) => a.filename === rec.filename && a.kind === rec.kind
          )
        : -1;
      const matchingParsedAtt =
        parsedMatch && matchingAttIndex >= 0
          ? parsedMatch.attachments[matchingAttIndex]
          : undefined;

      const ensureNoteData: Partial<Note> | undefined =
        existingNote ||
        (parsedMatch
          ? {
              id: rec.noteId,
              userId: uid,
              title: parsedMatch.title,
              content: parsedMatch.content,
              color: parsedMatch.color,
              isPinned: parsedMatch.isInTrash ? false : parsedMatch.isPinned,
              isArchived: parsedMatch.isInTrash ? false : parsedMatch.isArchived,
              isInTrash: parsedMatch.isInTrash,
              labels: parsedMatch.labels,
              checklist: parsedMatch.checklist,
              imageUris: [],
              drawingUris: [],
              audioUris: [],
              createdAt: parsedMatch.createdAt,
              updatedAt: parsedMatch.updatedAt,
              importSource: 'google_keep',
              externalKeepId: parsedMatch.externalKeepId,
              importedMethod: parsedMatch.method,
            }
          : undefined);

      let uploadedUrl = rec.uploadedUrl;
      let lastErr: unknown = null;

      for (let attempt = 1; attempt <= maxAttAttempts; attempt++) {
        if (signal?.aborted || workerSignal.aborted) return;
        updateItem(rec.id, {
          status: attempt === 1 ? 'uploading' : 'retrying',
          attempts: attempt,
          uploadedUrl,
          error: undefined,
        });
        emitStatus(true, rec.filename);

        try {
          if (!uploadedUrl) {
            const cachedPayload = await getKeepRepairPayload(rec.id).catch(() => null);
            if (!cachedPayload && !matchingParsedAtt) {
              throw new Error(
                `Cached file data for "${rec.filename}" is no longer available. Re-select your Takeout export or reconnect Google Keep to retry.`
              );
            }
            const parsedAtt: ParsedKeepAttachment = matchingParsedAtt || {
              kind: rec.kind,
              filename: rec.filename,
              mimeType: rec.mimeType,
              apiAttachmentName: rec.apiAttachmentName,
              loadBlob: async () => {
                throw new Error('Cached payload missing');
              },
            };
            const up = await uploadAttachmentFn({
              uid,
              noteId: rec.noteId,
              attachmentId: rec.id,
              index: matchingAttIndex >= 0 ? matchingAttIndex : 0,
              displayTitle: rec.noteTitle,
              attachment: parsedAtt,
              signal: workerSignal,
              onRegisterFallback,
              cachedPayload,
            });
            uploadedUrl = up.url;
            updateItem(rec.id, { uploadedUrl });
          }

          await enqueueNoteMediaPatch(rec.noteId, rec.kind, uploadedUrl, ensureNoteData);

          updateItem(rec.id, {
            status: 'uploaded',
            attempts: attempt,
            uploadedUrl,
            error: undefined,
          });
          removeFailedKeepAttachment(uid, rec.id);
          await removeKeepRepairPayload(rec.id).catch(() => {});
          recovered++;
          emitStatus(true, rec.filename);
          return;
        } catch (err: any) {
          if (signal?.aborted || workerSignal.aborted || isAbortLikeError(err)) {
            throw err;
          }
          lastErr = err;
          if (isPermissionOrAuthError(err)) {
            await firebaseAuth?.currentUser?.getIdToken(true).catch(() => {});
          }
          if (attempt < maxAttAttempts) {
            const jitter = Math.floor(Math.random() * 120);
            const delay = Math.min(3_500, retryBaseDelayMs * Math.pow(2, attempt - 1)) + jitter;
            await new Promise((r) => setTimeout(r, delay));
          }
        }
      }

      throw new Error(formatKeepAttachmentErrorMessage(lastErr));
    },
    onTaskStalled: (rec, reason) => {
      if (signal?.aborted) return;
      const cleanReason = formatKeepAttachmentErrorMessage(reason);
      const snapshot = itemMap.get(rec.id);
      const uploadedUrl = snapshot?.uploadedUrl ?? rec.uploadedUrl;
      failed++;
      updateItem(rec.id, {
        status: 'failed',
        attempts: snapshot?.attempts || maxAttAttempts,
        uploadedUrl,
        error: cleanReason,
      });
      upsertFailedKeepAttachment(uid, {
        ...rec,
        uploadedUrl,
        attempts: (rec.attempts || 0) + maxAttAttempts,
        lastError: cleanReason,
        updatedAt: Date.now(),
      });
      errors.push(`Attachment "${rec.filename}" on "${rec.noteTitle}": ${cleanReason}`);
      emitStatus(true, rec.filename);
    },
  });

  await Promise.allSettled(Array.from(notePatchChain.values()));
  emitStatus(false, '');

  const remainingRecords = loadFailedKeepAttachments(uid);
  return {
    total: targets.length,
    recovered,
    failed,
    remaining: remainingRecords.length,
    interrupted: Boolean(signal?.aborted),
    items: Array.from(itemMap.values()),
    remainingRecords,
    errors,
  };
}

export interface DeleteImportedKeepNotesOptions {
  onProgress?: (progress: BulkNoteOperationProgress) => void;
  signal?: AbortSignal;
  chunkSize?: number;
  timeoutMs?: number;
  adapters?: BulkNoteOperationOptions['adapters'];
  cleanupCloudMedia?: (
    notes: Array<{ noteId: string; attachmentUrls?: string[] }>
  ) => Promise<void>;
}

/**
 * Deletes imported Google Keep notes ONLY from Tonygists Keep (never from Google Keep).
 * Processes Firestore batch deletions + tombstones with chunking, timeouts, and progress updates,
 * then cleans up orphaned repair records, checkpoints, and R2 media asynchronously in batches.
 */
export async function deleteImportedKeepNotes(
  uid: string,
  notesToDelete: Note[],
  options?: DeleteImportedKeepNotesOptions
): Promise<BulkNoteOperationResult> {
  const verifiedImported = notesToDelete.filter(
    (n) => n.userId === uid && n.importSource === 'google_keep'
  );
  if (verifiedImported.length === 0) {
    return {
      total: 0,
      succeededIds: [],
      failedItems: [],
      cancelled: false,
      elapsedMs: 0,
    };
  }

  console.info('[GoogleKeepDelete] Starting deletion:', {
    uid,
    requestedCount: notesToDelete.length,
    eligibleImportedCount: verifiedImported.length,
    dbKey: getPreferredFirestoreDbKey(),
    collectionPath: `users/${uid}/notes`,
  });

  const notesById = new Map<string, Note>();
  const notesMeta: Array<{ id: string; externalKeepId?: string }> = [];
  const ids: string[] = [];

  for (const n of verifiedImported) {
    if (!notesById.has(n.id)) {
      notesById.set(n.id, n);
      ids.push(n.id);
      notesMeta.push({
        id: n.id,
        externalKeepId: n.externalKeepId,
      });
    }
  }

  const result = await batchDeleteNotesForeverInFirestore(uid, ids, notesMeta, {
    notesById,
    chunkSize: options?.chunkSize ?? 25,
    concurrency: 5,
    timeoutMs: options?.timeoutMs ?? 8_000,
    signal: options?.signal,
    onProgress: options?.onProgress,
    adapters: options?.adapters,
  });

  console.info('[GoogleKeepDelete] Completed:', {
    uid,
    dbKey: getPreferredFirestoreDbKey(),
    total: result.total,
    succeeded: result.succeededIds.length,
    failed: result.failedItems.length,
    cancelled: result.cancelled,
    errorCodes: Array.from(new Set(result.failedItems.map((f) => f.code).filter(Boolean))),
  });

  if (result.succeededIds.length > 0) {
    const succeededSet = new Set(result.succeededIds);

    // Clean up failed attachment repair records and local payloads for deleted notes
    const existingRepairs = loadFailedKeepAttachments(uid);
    const repairsToDelete = existingRepairs.filter((r) => succeededSet.has(r.noteId));
    for (const rec of repairsToDelete) {
      removeFailedKeepAttachment(uid, rec.id);
      removeKeepRepairPayload(rec.id).catch(() => {});
    }

    // Prune deleted externalKeepIds from any saved import checkpoint
    const checkpoint = loadKeepImportCheckpoint(uid);
    if (checkpoint && checkpoint.completedExternalIds.length > 0) {
      const deletedExtSet = new Set<string>();
      for (const id of result.succeededIds) {
        const ext = notesById.get(id)?.externalKeepId;
        if (ext) deletedExtSet.add(ext);
      }
      if (deletedExtSet.size > 0) {
        const filteredCompleted = checkpoint.completedExternalIds.filter(
          (ext) => !deletedExtSet.has(ext)
        );
        if (filteredCompleted.length !== checkpoint.completedExternalIds.length) {
          saveKeepImportCheckpoint(uid, {
            ...checkpoint,
            completedExternalIds: filteredCompleted,
            updatedAt: Date.now(),
          });
        }
      }
    }

    // Clean up R2/cloud attachments ONLY for notes that actually finished deleting in Firestore
    const cloudPayloads = result.succeededIds
      .map((id) => notesById.get(id))
      .filter((n): n is Note => Boolean(n))
      .map((n) => ({
        noteId: n.id,
        attachmentUrls: [...n.imageUris, ...n.drawingUris, ...n.audioUris],
      }))
      .filter((item) => item.attachmentUrls.length > 0);

    if (cloudPayloads.length > 0) {
      const runCleanup = async () => {
        const CLOUD_BATCH = 40;
        for (let i = 0; i < cloudPayloads.length; i += CLOUD_BATCH) {
          const slice = cloudPayloads.slice(i, i + CLOUD_BATCH);
          if (options?.cleanupCloudMedia) {
            await options.cleanupCloudMedia(slice).catch(() => {});
          } else {
            await api.emptyTrashInCloud(slice, 'trash_emptied').catch(() => {});
          }
        }
      };

      // Do not allow slow cloud storage R2 cleanup to stall UI completion indefinitely
      await Promise.race([
        runCleanup(),
        new Promise<void>((resolve) => setTimeout(resolve, 3_500)),
      ]);
    }
  }

  return result;
}

// ==========================================
// DURABLE INDEXEDDB JOB STORE & BACKGROUND RUNNER
// ==========================================

const KEEP_JOBS_DB_NAME = 'tgk_keep_jobs_db';
const KEEP_JOBS_DB_VERSION = 1;
const KEEP_JOBS_STORE = 'jobs';
const KEEP_PARSED_NOTES_STORE = 'parsed_notes';

interface SerializedKeepAttachment {
  kind: 'image' | 'drawing' | 'audio';
  filename: string;
  mimeType: string;
  apiAttachmentName?: string;
  dataUrl?: string;
}

interface SerializedParsedKeepNote extends Omit<ParsedKeepNote, 'attachments'> {
  attachments: SerializedKeepAttachment[];
}

interface StoredParsedNoteRecord {
  key: string;
  jobId: string;
  note: SerializedParsedKeepNote;
}

const inMemoryJobsMap = new Map<string, KeepImportJobRecord>();
const inMemoryParsedNotesMap = new Map<string, ParsedKeepNote[]>();

function openKeepJobsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('IndexedDB open timed out'));
    }, 3_000);
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const req = indexedDB.open(KEEP_JOBS_DB_NAME, KEEP_JOBS_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KEEP_JOBS_STORE)) {
        const jobStore = db.createObjectStore(KEEP_JOBS_STORE, { keyPath: 'id' });
        jobStore.createIndex('by_uid', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(KEEP_PARSED_NOTES_STORE)) {
        const notesStore = db.createObjectStore(KEEP_PARSED_NOTES_STORE, { keyPath: 'key' });
        notesStore.createIndex('by_job', 'jobId', { unique: false });
      }
    };
    req.onsuccess = () => done(() => resolve(req.result));
    req.onerror = () => done(() => reject(req.error || new Error('Failed to open Keep jobs DB')));
    req.onblocked = () => done(() => reject(new Error('Keep jobs IndexedDB blocked')));
  });
}

function dataUrlToBlobSync(dataUrl: string, fallbackMime = 'application/octet-stream'): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return new Blob([], { type: fallbackMime });
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /data:([^;]+)/i.exec(header);
  const mime = mimeMatch?.[1] || fallbackMime;
  if (/;base64/i.test(header)) {
    const bin = atob(body);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }
  return new Blob([decodeURIComponent(body)], { type: mime });
}

async function serializeParsedKeepNotes(
  notes: ParsedKeepNote[]
): Promise<SerializedParsedKeepNote[]> {
  const out: SerializedParsedKeepNote[] = [];
  for (const n of notes) {
    const attachments: SerializedKeepAttachment[] = [];
    for (const att of n.attachments) {
      let dataUrl: string | undefined;
      if (!att.apiAttachmentName) {
        try {
          const blob = await withPromiseTimeout(
            att.loadBlob(),
            6_000,
            `Preparing "${att.filename}"`
          );
          if (blob && blob.size > 0 && blob.size <= 12 * 1024 * 1024) {
            dataUrl = await blobToBase64(blob, 6_000);
          }
        } catch {
          // Non-fatal: continue persisting note metadata cleanly
        }
      }
      attachments.push({
        kind: att.kind,
        filename: att.filename,
        mimeType: att.mimeType,
        apiAttachmentName: att.apiAttachmentName,
        dataUrl,
      });
    }
    out.push({
      externalKeepId: n.externalKeepId,
      alternateKeepIds: n.alternateKeepIds,
      sourceAnchorKey: n.sourceAnchorKey,
      title: n.title,
      content: n.content,
      checklist: n.checklist,
      labels: n.labels,
      color: n.color,
      isPinned: n.isPinned,
      isArchived: n.isArchived,
      isInTrash: n.isInTrash,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      method: n.method,
      attachments,
    });
  }
  return out;
}

function deserializeParsedKeepNotes(
  uid: string,
  items: SerializedParsedKeepNote[]
): ParsedKeepNote[] {
  return items.map((s) => ({
    ...s,
    attachments: (s.attachments || []).map((att) => ({
      kind: att.kind,
      filename: att.filename,
      mimeType: att.mimeType,
      apiAttachmentName: att.apiAttachmentName,
      loadBlob: async () => {
        if (att.dataUrl) {
          return dataUrlToBlobSync(att.dataUrl, att.mimeType);
        }
        if (att.apiAttachmentName) {
          const cached = getCachedGoogleKeepAuth(uid);
          if (!cached.accessToken || cached.isExpired) {
            const err: any = new Error(
              'Google Keep access token expired. Reconnect your Google account to download this attachment.'
            );
            err.isExpired = true;
            err.status = 401;
            throw err;
          }
          const mediaUrl = `https://keep.googleapis.com/v1/${att.apiAttachmentName}?mimeType=${encodeURIComponent(
            att.mimeType
          )}&alt=media`;
          const mediaRes = await fetchWithKeepRetry(mediaUrl, cached.accessToken);
          if (!mediaRes.ok) {
            const dlErr: any = new Error(`Failed to download Keep attachment (${mediaRes.status})`);
            dlErr.status = mediaRes.status;
            throw dlErr;
          }
          return mediaRes.blob();
        }
        throw new Error(`Attachment "${att.filename}" is unavailable after reload.`);
      },
    })),
  }));
}

async function saveKeepJobToIdb(job: KeepImportJobRecord): Promise<void> {
  inMemoryJobsMap.set(job.id, job);
  try {
    const db = await openKeepJobsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KEEP_JOBS_STORE, 'readwrite');
      tx.objectStore(KEEP_JOBS_STORE).put(job);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal in private mode or Node test env
  }
}

async function saveKeepParsedNotesToIdb(
  jobId: string,
  notes: ParsedKeepNote[]
): Promise<void> {
  inMemoryParsedNotesMap.set(jobId, notes);
  try {
    const serialized = await serializeParsedKeepNotes(notes);
    const db = await openKeepJobsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KEEP_PARSED_NOTES_STORE, 'readwrite');
      const store = tx.objectStore(KEEP_PARSED_NOTES_STORE);
      for (const s of serialized) {
        const rec: StoredParsedNoteRecord = {
          key: `${jobId}::${s.externalKeepId}`,
          jobId,
          note: s,
        };
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal in private mode or Node test env
  }
}

async function loadKeepJobParsedNotesFromIdb(
  uid: string,
  jobId: string
): Promise<ParsedKeepNote[] | null> {
  const mem = inMemoryParsedNotesMap.get(jobId);
  if (mem && mem.length > 0) return mem;
  try {
    const db = await openKeepJobsDb();
    const records = await new Promise<StoredParsedNoteRecord[]>((resolve, reject) => {
      const tx = db.transaction(KEEP_PARSED_NOTES_STORE, 'readonly');
      const idx = tx.objectStore(KEEP_PARSED_NOTES_STORE).index('by_job');
      const req = idx.getAll(jobId);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (records.length === 0) return null;
    const restored = deserializeParsedKeepNotes(
      uid,
      records.map((r) => r.note)
    );
    inMemoryParsedNotesMap.set(jobId, restored);
    return restored;
  } catch {
    return null;
  }
}

async function deleteKeepJobDataFromIdb(jobId: string): Promise<void> {
  inMemoryJobsMap.delete(jobId);
  inMemoryParsedNotesMap.delete(jobId);
  try {
    const db = await openKeepJobsDb();
    const keysToDelete = await new Promise<string[]>((resolve) => {
      const tx = db.transaction(KEEP_PARSED_NOTES_STORE, 'readonly');
      const idx = tx.objectStore(KEEP_PARSED_NOTES_STORE).index('by_job');
      const req = idx.getAllKeys(jobId);
      req.onsuccess = () =>
        resolve(Array.isArray(req.result) ? req.result.map(String) : []);
      req.onerror = () => resolve([]);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([KEEP_JOBS_STORE, KEEP_PARSED_NOTES_STORE], 'readwrite');
      tx.objectStore(KEEP_JOBS_STORE).delete(jobId);
      const notesStore = tx.objectStore(KEEP_PARSED_NOTES_STORE);
      for (const k of keysToDelete) {
        notesStore.delete(k);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal
  }
}

async function loadLatestKeepJobFromIdb(uid: string): Promise<KeepImportJobRecord | null> {
  const memCandidates = Array.from(inMemoryJobsMap.values())
    .filter((j) => j.userId === uid)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  try {
    const db = await openKeepJobsDb();
    const list = await new Promise<KeepImportJobRecord[]>((resolve, reject) => {
      const tx = db.transaction(KEEP_JOBS_STORE, 'readonly');
      const idx = tx.objectStore(KEEP_JOBS_STORE).index('by_uid');
      const req = idx.getAll(uid);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const combined = [...list, ...memCandidates].sort((a, b) => b.updatedAt - a.updatedAt);
    return combined[0] || null;
  } catch {
    return memCandidates[0] || null;
  }
}

export interface BackgroundKeepImportState {
  jobId: string | null;
  uid: string | null;
  status: 'idle' | KeepImportJobStatus;
  running: boolean;
  method: 'google_keep_api' | 'google_takeout';
  accountEmail: string;
  filename: string;
  reimportMode: 'skip_existing' | 'update_imported';
  recoverDeleted: boolean;
  isOnline: boolean;
  progress: KeepImportProgress | null;
  result: KeepImportResult | null;
  backgroundAttachmentStatus: KeepBackgroundAttachmentsStatus | null;
  attachmentItems: KeepAttachmentProgressItem[];
  failedNoteRecords: FailedNoteDiagnosticRecord[];
  error: string | null;
  resumableJob: KeepImportJobRecord | null;
  resumableHasParsedNotes: boolean;
  sessionBaseline: KeepImportPreviewStats | null;
  lastSavedNotesSeq: number;
  lastSavedNotes: Note[];
  lastDiscoveredLabels: string[];
  historySeq: number;
}

const INITIAL_BG_STATE: BackgroundKeepImportState = {
  jobId: null,
  uid: null,
  status: 'idle',
  running: false,
  method: 'google_takeout',
  accountEmail: '',
  filename: '',
  reimportMode: 'skip_existing',
  recoverDeleted: true,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  progress: null,
  result: null,
  backgroundAttachmentStatus: null,
  attachmentItems: [],
  failedNoteRecords: [],
  error: null,
  resumableJob: null,
  resumableHasParsedNotes: false,
  sessionBaseline: null,
  lastSavedNotesSeq: 0,
  lastSavedNotes: [],
  lastDiscoveredLabels: [],
  historySeq: 0,
};

let bgState: BackgroundKeepImportState = { ...INITIAL_BG_STATE };
const bgListeners = new Set<(state: BackgroundKeepImportState) => void>();
let activeRunAbortController: AbortController | null = null;
let activeAttachmentAbortController: AbortController | null = null;
let bgSavedSeqCounter = 0;
let bgHistorySeqCounter = 0;

function emitBgState(patch: Partial<BackgroundKeepImportState>): void {
  bgState = {
    ...bgState,
    ...patch,
  };
  for (const listener of bgListeners) {
    try {
      listener(bgState);
    } catch {
      // Listener errors never crash runner
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    emitBgState({ isOnline: true });
  });
  window.addEventListener('offline', () => {
    emitBgState({ isOnline: false });
  });
}

export function subscribeBackgroundKeepImport(
  listener: (state: BackgroundKeepImportState) => void
): () => void {
  bgListeners.add(listener);
  return () => {
    bgListeners.delete(listener);
  };
}

export function getBackgroundKeepImportSnapshot(): BackgroundKeepImportState {
  return bgState;
}

export function resetBackgroundKeepImportForTests(): void {
  activeRunAbortController?.abort();
  activeAttachmentAbortController?.abort();
  activeRunAbortController = null;
  activeAttachmentAbortController = null;
  inMemoryJobsMap.clear();
  inMemoryParsedNotesMap.clear();
  bgState = { ...INITIAL_BG_STATE };
}

export async function hydrateBackgroundKeepImportForUser(
  uid: string
): Promise<KeepImportJobRecord | null> {
  if (!uid) return null;
  // Never overwrite an active live runner belonging to this user
  if (bgState.running && bgState.uid === uid) {
    return bgState.resumableJob;
  }

  let remoteJob: KeepImportJobRecord | null = null;
  try {
    const res = await api.getActiveKeepImportJob();
    remoteJob = res?.activeJob || null;
  } catch {
    // Non-blocking (e.g. offline or unauthenticated in unit test)
  }

  const localJob = await loadLatestKeepJobFromIdb(uid);
  const chosen =
    remoteJob && localJob
      ? remoteJob.updatedAt >= localJob.updatedAt
        ? remoteJob
        : localJob
      : remoteJob || localJob;

  if (!chosen || chosen.userId !== uid) {
    return null;
  }

  const hasRemaining = chosen.processedKeepIds.length < chosen.totalEligible;
  const hasFailedNotes = chosen.failedCount > 0 || (chosen.failedRecords?.length || 0) > 0;
  const isActionableIncomplete =
    chosen.status === 'running' ||
    chosen.status === 'paused_offline' ||
    chosen.status === 'interrupted' ||
    chosen.status === 'partial' ||
    chosen.status === 'failed' ||
    hasRemaining ||
    hasFailedNotes;

  if (!isActionableIncomplete || chosen.status === 'cancelled') {
    return null;
  }

  const normalizedJob: KeepImportJobRecord =
    chosen.status === 'running'
      ? { ...chosen, status: 'interrupted', updatedAt: Date.now() }
      : chosen;

  const storedNotes = await loadKeepJobParsedNotesFromIdb(uid, normalizedJob.id);
  const hasParsedNotes = Boolean(storedNotes && storedNotes.length > 0);

  if (normalizedJob.status === 'interrupted' && chosen.status === 'running') {
    await saveKeepJobToIdb(normalizedJob);
    api
      .updateKeepImportJob(normalizedJob.id, { status: 'interrupted' })
      .catch(() => {});
  }

  emitBgState({
    uid,
    jobId: normalizedJob.id,
    status: normalizedJob.status,
    running: false,
    method: normalizedJob.method,
    accountEmail: normalizedJob.accountEmail,
    filename: normalizedJob.filename,
    reimportMode: normalizedJob.reimportMode,
    failedNoteRecords: normalizedJob.failedRecords || [],
    resumableJob: normalizedJob,
    resumableHasParsedNotes: hasParsedNotes,
  });

  return normalizedJob;
}

export interface StartBackgroundKeepImportParams {
  uid: string;
  userEmail: string;
  accountEmail?: string;
  filename?: string;
  parsedNotes: ParsedKeepNote[];
  existingNotes: Note[];
  existingLabels?: string[];
  deletedKeepIds?: Set<string>;
  reimportMode?: 'skip_existing' | 'update_imported';
  recoverDeleted?: boolean;
  onlyExternalIds?: Set<string>;
  skipCompletedExternalIds?: Set<string>;
  jobIdOverride?: string;
  sessionBaseline?: KeepImportPreviewStats | null;
  onAddLabels?: (labels: string[]) => Promise<void>;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  onShowToast?: (msg: string) => void;
  adapters?: KeepImportAdapters;
  timeouts?: KeepImportTimeoutConfig;
}

export async function startBackgroundKeepImport(
  params: StartBackgroundKeepImportParams
): Promise<KeepImportResult | null> {
  const {
    uid,
    userEmail,
    accountEmail = userEmail,
    filename,
    parsedNotes,
    existingNotes,
    existingLabels = [],
    deletedKeepIds,
    reimportMode = 'skip_existing',
    recoverDeleted = true,
    onlyExternalIds,
    skipCompletedExternalIds,
    jobIdOverride,
    sessionBaseline = null,
    onAddLabels,
    onRegisterFallback,
    onShowToast,
    adapters,
    timeouts,
  } = params;

  if (!uid || !parsedNotes || parsedNotes.length === 0) return null;
  if (bgState.running && bgState.uid === uid) {
    return null;
  }

  const jobId = jobIdOverride || `job_${safeRandomId()}`;
  const method: 'google_keep_api' | 'google_takeout' =
    parsedNotes[0]?.method === 'google_keep_api' ? 'google_keep_api' : 'google_takeout';
  const resolvedFilename =
    filename ||
    (method === 'google_keep_api' ? `Keep API (${accountEmail})` : 'Takeout archive');

  const controller = new AbortController();
  const attController = new AbortController();
  activeRunAbortController = controller;
  activeAttachmentAbortController = attController;

  const initialCompleted = skipCompletedExternalIds
    ? Array.from(skipCompletedExternalIds)
    : [];

  const initialJobRecord: KeepImportJobRecord = {
    id: jobId,
    userId: uid,
    source: method === 'google_keep_api' ? 'Google Keep API' : 'Google Takeout',
    method,
    accountEmail,
    filename: resolvedFilename,
    reimportMode,
    status: 'running',
    totalDiscovered: parsedNotes.length,
    totalEligible: parsedNotes.length,
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    attachmentsTotal: 0,
    attachmentsCompleted: 0,
    attachmentsFailed: 0,
    processedKeepIds: initialCompleted,
    failedRecords: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  emitBgState({
    jobId,
    uid,
    status: 'running',
    running: true,
    method,
    accountEmail,
    filename: resolvedFilename,
    reimportMode,
    recoverDeleted,
    error: null,
    result: onlyExternalIds ? bgState.result : null,
    backgroundAttachmentStatus: null,
    attachmentItems: [],
    failedNoteRecords: [],
    sessionBaseline: sessionBaseline || bgState.sessionBaseline,
    progress: {
      phase: 'preparing',
      totalDiscovered: parsedNotes.length,
      alreadyImportedCount: 0,
      previouslyDeletedCount: 0,
      totalEligible: parsedNotes.length,
      completedEligible: 0,
      remainingEligible: parsedNotes.length,
      pendingCount: 0,
      retryingCount: 0,
      stalledRecoveries: 0,
      activeWorkers: 0,
      current: 0,
      total: parsedNotes.length,
      importedCount: 0,
      restoredCount: 0,
      updatedCount: 0,
      skippedDuplicates: 0,
      intraBatchSkipped: 0,
      invalidSkipped: 0,
      unrecoverableSkipped: 0,
      failedCount: 0,
      attachmentsTotal: 0,
      attachmentsCompleted: 0,
      attachmentsFailed: 0,
      attachmentsRemaining: 0,
      attachmentsInBackground: false,
      notesProgressPct: 0,
      attachmentsProgressPct: 0,
      progressPct: 0,
      concurrency: 2,
      stageStatus: 'Scanning eligible notes',
      currentStage: 'Scanning eligible notes...',
      currentTitle: 'Preparing batch import queue...',
      jobId,
      failedNoteRecords: [],
    },
  });

  // Persist job metadata and parsed notes to IndexedDB & SQLite before starting workers
  await saveKeepJobToIdb(initialJobRecord);
  await saveKeepParsedNotesToIdb(jobId, parsedNotes);
  api.createOrUpdateKeepImportJob(initialJobRecord).catch(() => {});

  let lastServerPatchAt = 0;
  let lastHistoryRecordId: string | null = null;
  const settledBgAttBox: { current: KeepBackgroundAttachmentsResult | null } = { current: null };

  const syncServerJobCheckpoint = (
    patch: Partial<KeepImportJobRecord>,
    force = false
  ) => {
    const now = Date.now();
    if (!force && now - lastServerPatchAt < 500) return;
    lastServerPatchAt = now;
    const mergedJob: KeepImportJobRecord = {
      ...(bgState.resumableJob && bgState.resumableJob.id === jobId
        ? bgState.resumableJob
        : initialJobRecord),
      ...patch,
      updatedAt: now,
    };
    saveKeepJobToIdb(mergedJob).catch(() => {});
    emitBgState({ resumableJob: mergedJob });
    api.updateKeepImportJob(jobId, patch).catch(() => {});
  };

  try {
    const result = await importParsedKeepNotes({
      uid,
      userEmail: accountEmail,
      parsedNotes,
      existingNotes,
      reimportMode,
      deletedKeepIds,
      respectDeletedTombstones: !recoverDeleted,
      onlyExternalIds,
      skipCompletedExternalIds,
      jobId,
      concurrency: 2,
      batchSize: 10,
      attachmentConcurrency: 3,
      timeouts,
      signal: controller.signal,
      attachmentSignal: attController.signal,
      onProgress: (p) => {
        emitBgState({
          progress: p,
          status: p.isOfflinePaused ? 'paused_offline' : 'running',
          failedNoteRecords: p.failedNoteRecords || bgState.failedNoteRecords,
          ...(p.attachmentItems && p.attachmentItems.length > 0
            ? { attachmentItems: p.attachmentItems }
            : {}),
        });
      },
      onOfflineStateChange: (offline) => {
        syncServerJobCheckpoint(
          { status: offline ? 'paused_offline' : 'running' },
          true
        );
        emitBgState({
          isOnline: !offline,
          status: offline ? 'paused_offline' : 'running',
        });
      },
      onCheckpoint: (ckpt) => {
        syncServerJobCheckpoint({
          totalEligible: bgState.progress?.totalEligible || initialJobRecord.totalEligible,
          importedCount: ckpt.importedCount,
          updatedCount: ckpt.updatedCount,
          skippedCount: ckpt.skippedDuplicates,
          failedCount: ckpt.failedCount,
          attachmentsTotal: ckpt.attachmentsTotal,
          attachmentsCompleted: ckpt.attachmentsCompleted,
          attachmentsFailed: ckpt.attachmentsFailed,
          processedKeepIds: ckpt.completedExternalIds,
          failedRecords: ckpt.failedNoteRecords,
        });
      },
      onAttachmentsProgress: (attStatus) => {
        emitBgState({
          backgroundAttachmentStatus: attStatus,
          ...(attStatus.items && attStatus.items.length > 0
            ? { attachmentItems: attStatus.items }
            : {}),
        });
      },
      onAttachmentsComplete: (bgResult) => {
        settledBgAttBox.current = bgResult;
        const prevRes = bgState.result;
        const mergedResult = prevRes
          ? {
              ...prevRes,
              attachmentsCompleted: bgResult.completed,
              attachmentsFailed: bgResult.failed,
              attachmentsInBackground: false,
              failedAttachmentExternalIds: bgResult.failedAttachmentExternalIds,
              attachmentItems: bgResult.items,
              failedAttachmentRecords: bgResult.failedRecords,
              errors:
                bgResult.errors.length > 0
                  ? [...prevRes.errors, ...bgResult.errors]
                  : prevRes.errors,
            }
          : prevRes;

        const attStatusFinal: KeepBackgroundAttachmentsStatus = {
          running: false,
          total: bgResult.total,
          completed: bgResult.completed,
          failed: bgResult.failed,
          remaining: 0,
          progressPct:
            bgResult.total === 0
              ? 100
              : Math.round((bgResult.completed / bgResult.total) * 100),
          currentFilename: '',
          interrupted: bgResult.interrupted,
          items: bgResult.items,
        };

        const postAttStatus: KeepImportJobStatus =
          bgResult.interrupted || bgResult.failed > 0 || (prevRes?.failedCount || 0) > 0
            ? 'partial'
            : 'completed';

        syncServerJobCheckpoint(
          {
            attachmentsTotal: bgResult.total,
            attachmentsCompleted: bgResult.completed,
            attachmentsFailed: bgResult.failed,
            status: postAttStatus,
          },
          true
        );

        emitBgState({
          backgroundAttachmentStatus: attStatusFinal,
          ...(bgResult.items && bgResult.items.length > 0
            ? { attachmentItems: bgResult.items }
            : {}),
          ...(mergedResult ? { result: mergedResult } : {}),
        });

        if (lastHistoryRecordId) {
          const finalHistStatus: 'completed' | 'interrupted' | 'partial' | 'failed' =
            bgResult.interrupted || bgResult.failed > 0 ? 'partial' : 'completed';
          api
            .updateKeepImportHistory(lastHistoryRecordId, {
              attachmentsTotal: bgResult.total,
              attachmentsCompleted: bgResult.completed,
              attachmentsFailed: bgResult.failed,
              status: finalHistStatus,
            })
            .then(() => {
              emitBgState({ historySeq: ++bgHistorySeqCounter });
            })
            .catch(() => {});
        }

        if (bgResult.interrupted) {
          onShowToast?.('Attachment uploads were paused.');
        } else if (bgResult.failed > 0) {
          onShowToast?.(
            `Attachments finished with ${bgResult.failed} error${bgResult.failed === 1 ? '' : 's'} (${bgResult.completed}/${bgResult.total} uploaded). Use "Retry Failed Attachments" to repair.`
          );
        } else if (bgResult.total > 0) {
          onShowToast?.(
            `All Google Keep attachments completed (${bgResult.completed}/${bgResult.total}).`
          );
        }
      },
      onRegisterFallback,
      adapters,
    });

    const missingLabels = result.discoveredLabels.filter(
      (l: string) => !existingLabels.includes(l)
    );
    if (missingLabels.length > 0 && onAddLabels) {
      await onAddLabels(missingLabels).catch(() => {});
    }

    const settledBgAttResult = settledBgAttBox.current;
    const finalResultSnapshot: KeepImportResult = settledBgAttResult
      ? {
          ...result,
          attachmentsCompleted: settledBgAttResult.completed,
          attachmentsFailed: settledBgAttResult.failed,
          attachmentsInBackground: false,
          failedAttachmentExternalIds: settledBgAttResult.failedAttachmentExternalIds,
          attachmentItems: settledBgAttResult.items,
          failedAttachmentRecords: settledBgAttResult.failedRecords,
          errors:
            settledBgAttResult.errors.length > 0
              ? [...result.errors, ...settledBgAttResult.errors]
              : result.errors,
        }
      : result;

    const finalJobStatus: KeepImportJobStatus = finalResultSnapshot.interrupted
      ? 'interrupted'
      : finalResultSnapshot.failedCount > 0 &&
          finalResultSnapshot.importedCount + finalResultSnapshot.updatedCount === 0
        ? 'failed'
        : finalResultSnapshot.failedCount > 0 || finalResultSnapshot.attachmentsFailed > 0
          ? 'partial'
          : 'completed';

    syncServerJobCheckpoint(
      {
        status: finalJobStatus,
        totalDiscovered: finalResultSnapshot.totalDiscovered,
        totalEligible: finalResultSnapshot.totalEligible,
        importedCount: finalResultSnapshot.importedCount,
        updatedCount: finalResultSnapshot.updatedCount,
        skippedCount:
          finalResultSnapshot.skippedDuplicates + finalResultSnapshot.invalidSkipped,
        failedCount: finalResultSnapshot.failedCount,
        attachmentsTotal: finalResultSnapshot.attachmentsTotal,
        attachmentsCompleted:
          settledBgAttResult?.completed ?? finalResultSnapshot.attachmentsCompleted,
        attachmentsFailed:
          settledBgAttResult?.failed ?? finalResultSnapshot.attachmentsFailed,
        processedKeepIds: finalResultSnapshot.completedExternalIds,
        failedRecords: finalResultSnapshot.failedNoteRecords,
      },
      true
    );

    if (finalResultSnapshot.failedNoteRecords.length > 0) {
      api
        .saveKeepImportDiagnostics({
          jobId,
          records: finalResultSnapshot.failedNoteRecords,
        })
        .catch(() => {});
    }

    if (
      finalJobStatus === 'completed' &&
      finalResultSnapshot.remainingExternalIds.length === 0 &&
      finalResultSnapshot.failedCount === 0
    ) {
      deleteKeepJobDataFromIdb(jobId).catch(() => {});
    }

    const histStatus: 'completed' | 'interrupted' | 'partial' | 'failed' =
      finalResultSnapshot.interrupted
        ? 'interrupted'
        : finalResultSnapshot.failedCount > 0 &&
            finalResultSnapshot.importedCount + finalResultSnapshot.updatedCount === 0
          ? 'failed'
          : finalResultSnapshot.failedCount > 0 || finalResultSnapshot.attachmentsFailed > 0
            ? 'partial'
            : 'completed';

    try {
      const histRes = await api.recordKeepImportHistory({
        source: method === 'google_keep_api' ? 'Google Keep API' : 'Google Takeout',
        method,
        accountEmail,
        filename: resolvedFilename,
        reimportMode,
        totalFound: finalResultSnapshot.totalDiscovered,
        importedCount: finalResultSnapshot.importedCount,
        updatedCount: finalResultSnapshot.updatedCount,
        skippedDuplicates:
          finalResultSnapshot.skippedDuplicates + finalResultSnapshot.invalidSkipped,
        failedCount: finalResultSnapshot.failedCount,
        attachmentsTotal: finalResultSnapshot.attachmentsTotal,
        attachmentsCompleted:
          settledBgAttResult?.completed ?? finalResultSnapshot.attachmentsCompleted,
        attachmentsFailed:
          settledBgAttResult?.failed ?? finalResultSnapshot.attachmentsFailed,
        status: histStatus,
      });
      if (histRes?.record?.id) {
        lastHistoryRecordId = histRes.record.id;
      }
    } catch {
      // Non-blocking
    }

    emitBgState({
      running: false,
      status: finalJobStatus,
      result: finalResultSnapshot,
      failedNoteRecords: finalResultSnapshot.failedNoteRecords,
      ...(finalResultSnapshot.attachmentItems.length > 0
        ? { attachmentItems: finalResultSnapshot.attachmentItems }
        : {}),
      resumableJob:
        finalJobStatus === 'completed' &&
        finalResultSnapshot.remainingExternalIds.length === 0 &&
        finalResultSnapshot.failedCount === 0
          ? null
          : bgState.resumableJob,
      lastSavedNotesSeq:
        finalResultSnapshot.savedNotes.length > 0
          ? ++bgSavedSeqCounter
          : bgState.lastSavedNotesSeq,
      lastSavedNotes: finalResultSnapshot.savedNotes,
      lastDiscoveredLabels: finalResultSnapshot.discoveredLabels,
      historySeq: ++bgHistorySeqCounter,
    });

    if (finalResultSnapshot.interrupted) {
      onShowToast?.('Import paused safely. Your imported notes have been saved.');
    } else if (finalResultSnapshot.attachmentsInBackground && finalResultSnapshot.attachmentsTotal > 0) {
      onShowToast?.(
        `Notes import completed (100%)! Uploading ${finalResultSnapshot.attachmentsTotal} attachment${finalResultSnapshot.attachmentsTotal === 1 ? '' : 's'}...`
      );
    } else if (finalResultSnapshot.restoredCount > 0 && finalResultSnapshot.restoredCount === finalResultSnapshot.importedCount) {
      onShowToast?.(
        `Restored ${finalResultSnapshot.restoredCount} previously deleted Google Keep ${
          finalResultSnapshot.restoredCount === 1 ? 'note' : 'notes'
        }!`
      );
    } else if (finalResultSnapshot.importedCount > 0 || finalResultSnapshot.updatedCount > 0) {
      onShowToast?.(
        `Imported ${finalResultSnapshot.importedCount} new${
          finalResultSnapshot.updatedCount > 0 ? ` and updated ${finalResultSnapshot.updatedCount}` : ''
        }${finalResultSnapshot.restoredCount > 0 ? ` (${finalResultSnapshot.restoredCount} restored)` : ''} Google Keep notes!`
      );
    } else if ((finalResultSnapshot.previouslyDeletedCount ?? 0) > 0 && finalResultSnapshot.importedCount === 0) {
      onShowToast?.(
        `Skipped ${finalResultSnapshot.previouslyDeletedCount} permanently deleted note${
          finalResultSnapshot.previouslyDeletedCount === 1 ? '' : 's'
        } still present in your Google Keep source.`
      );
    } else if (finalResultSnapshot.skippedDuplicates + finalResultSnapshot.invalidSkipped > 0 && finalResultSnapshot.failedCount === 0) {
      onShowToast?.('All notes from this export are already in Tonygists Keep.');
    }

    return finalResultSnapshot;
  } catch (err: any) {
    const msg = err?.message || 'Import failed unexpectedly.';
    syncServerJobCheckpoint(
      {
        status: 'failed',
        lastError: msg,
      },
      true
    );
    emitBgState({
      running: false,
      status: 'failed',
      error: msg,
    });
    onShowToast?.(msg);
    return null;
  } finally {
    if (activeRunAbortController === controller) {
      activeRunAbortController = null;
    }
    if (activeAttachmentAbortController === attController) {
      activeAttachmentAbortController = null;
    }
  }
}

export async function resumeBackgroundKeepImport(params: {
  uid: string;
  userEmail: string;
  existingNotes: Note[];
  existingLabels?: string[];
  deletedKeepIds?: Set<string>;
  parsedNotesOverride?: ParsedKeepNote[] | null;
  jobOverride?: KeepImportJobRecord | null;
  onAddLabels?: (labels: string[]) => Promise<void>;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  onShowToast?: (msg: string) => void;
  adapters?: KeepImportAdapters;
  timeouts?: KeepImportTimeoutConfig;
}): Promise<KeepImportResult | null> {
  const targetJob = params.jobOverride || bgState.resumableJob;
  const targetJobId = targetJob?.id || bgState.jobId;
  let parsed = params.parsedNotesOverride || null;
  if ((!parsed || parsed.length === 0) && targetJobId) {
    parsed = await loadKeepJobParsedNotesFromIdb(params.uid, targetJobId);
  }
  if (!parsed || parsed.length === 0) {
    return null;
  }
  const skipIds = new Set<string>(targetJob?.processedKeepIds || []);
  return startBackgroundKeepImport({
    uid: params.uid,
    userEmail: params.userEmail,
    accountEmail: targetJob?.accountEmail || params.userEmail,
    filename: targetJob?.filename,
    parsedNotes: parsed,
    existingNotes: params.existingNotes,
    existingLabels: params.existingLabels,
    deletedKeepIds: params.deletedKeepIds,
    reimportMode: targetJob?.reimportMode || bgState.reimportMode,
    recoverDeleted: bgState.recoverDeleted,
    skipCompletedExternalIds: skipIds.size > 0 ? skipIds : undefined,
    jobIdOverride: targetJobId || undefined,
    onAddLabels: params.onAddLabels,
    onRegisterFallback: params.onRegisterFallback,
    onShowToast: params.onShowToast,
    adapters: params.adapters,
    timeouts: params.timeouts,
  });
}

export async function retryFailedNotesInBackgroundImport(params: {
  uid: string;
  userEmail: string;
  existingNotes: Note[];
  existingLabels?: string[];
  deletedKeepIds?: Set<string>;
  onlyExternalIds?: Set<string>;
  parsedNotesOverride?: ParsedKeepNote[] | null;
  recoverDeletedOverride?: boolean;
  onAddLabels?: (labels: string[]) => Promise<void>;
  onRegisterFallback?: (primary: string, fallback: string) => void;
  onShowToast?: (msg: string) => void;
  adapters?: KeepImportAdapters;
  timeouts?: KeepImportTimeoutConfig;
}): Promise<KeepImportResult | null> {
  const targetJob = bgState.resumableJob;
  const targetJobId = targetJob?.id || bgState.jobId;
  let parsed = params.parsedNotesOverride || null;
  if ((!parsed || parsed.length === 0) && targetJobId) {
    parsed = await loadKeepJobParsedNotesFromIdb(params.uid, targetJobId);
  }
  if (!parsed || parsed.length === 0) return null;

  const targetIds =
    params.onlyExternalIds ||
    new Set(
      (bgState.failedNoteRecords.length > 0
        ? bgState.failedNoteRecords
        : targetJob?.failedRecords || []
      )
        .filter((r) => r.canRetry || !params.onlyExternalIds)
        .map((r) => r.externalKeepId)
    );
  if (targetIds.size === 0) return null;

  const res = await startBackgroundKeepImport({
    uid: params.uid,
    userEmail: params.userEmail,
    accountEmail: targetJob?.accountEmail || bgState.accountEmail || params.userEmail,
    filename: targetJob?.filename || bgState.filename,
    parsedNotes: parsed,
    existingNotes: params.existingNotes,
    existingLabels: params.existingLabels,
    deletedKeepIds: params.deletedKeepIds,
    reimportMode: 'update_imported',
    recoverDeleted: params.recoverDeletedOverride ?? bgState.recoverDeleted,
    onlyExternalIds: targetIds,
    jobIdOverride: targetJobId || undefined,
    onAddLabels: params.onAddLabels,
    onRegisterFallback: params.onRegisterFallback,
    onShowToast: params.onShowToast,
    adapters: params.adapters,
    timeouts: params.timeouts,
  });

  if (res && targetJobId) {
    const resolvedIds = new Set(res.completedExternalIds);
    const updatedDiags = bgState.failedNoteRecords.map((r) =>
      resolvedIds.has(r.externalKeepId) ? { ...r, resolved: true } : r
    );
    const stillFailing = updatedDiags.filter((r) => !r.resolved);
    if (updatedDiags.length > 0) {
      api
        .saveKeepImportDiagnostics({
          jobId: targetJobId,
          records: updatedDiags,
          resolvedKeepIds: Array.from(resolvedIds),
        })
        .catch(() => {});
    }
    emitBgState({ failedNoteRecords: stillFailing });
  }

  return res;
}

export function cancelBackgroundKeepImport(): void {
  activeRunAbortController?.abort();
}

export function cancelBackgroundKeepAttachments(): void {
  activeAttachmentAbortController?.abort();
}

export async function dismissBackgroundKeepImportJob(
  uid: string,
  jobId?: string
): Promise<void> {
  const targetId = jobId || bgState.resumableJob?.id || bgState.jobId;
  saveKeepImportCheckpoint(uid, null);
  if (targetId) {
    await deleteKeepJobDataFromIdb(targetId);
    api.updateKeepImportJob(targetId, { status: 'cancelled' }).catch(() => {});
  }
  emitBgState({
    resumableJob: null,
    resumableHasParsedNotes: false,
    ...(bgState.jobId === targetId
      ? {
          status: 'idle',
          result: null,
          progress: null,
          failedNoteRecords: [],
          error: null,
        }
      : {}),
  });
}
