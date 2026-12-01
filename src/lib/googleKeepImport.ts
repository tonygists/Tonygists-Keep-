import JSZip from 'jszip';
import {
  GoogleAuthProvider,
  reauthenticateWithPopup,
  signInWithPopup,
} from 'firebase/auth';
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
  createNoteInFirestore,
} from './firestoreNotes';
import { safeRandomId } from './id';
import { cacheMediaDataUrl } from './mediaCache';

export const GOOGLE_KEEP_READONLY_SCOPE = 'https://www.googleapis.com/auth/keep.readonly';
export const GOOGLE_KEEP_FULL_SCOPE = 'https://www.googleapis.com/auth/keep';
export const GOOGLE_IDENTITY_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'openid',
] as const;

export function isConsumerGmailAddress(email: string): boolean {
  const clean = email.trim().toLowerCase();
  return clean.endsWith('@gmail.com') || clean.endsWith('@googlemail.com');
}

// In-memory OAuth access token cache only (never stored in localStorage/sessionStorage)
let cachedKeepAccessToken: string | null = null;
let cachedKeepUid: string | null = null;
let cachedKeepEmail: string | null = null;
let cachedKeepHasScope = false;
let cachedKeepIsConsumerGmail = false;
let cachedKeepExpiresAt: number | null = null;

export function clearGoogleKeepAuthCache(): void {
  cachedKeepAccessToken = null;
  cachedKeepUid = null;
  cachedKeepEmail = null;
  cachedKeepHasScope = false;
  cachedKeepIsConsumerGmail = false;
  cachedKeepExpiresAt = null;
}

export function getCachedGoogleKeepAuth(uid: string): {
  accessToken: string | null;
  email: string | null;
  hasKeepScope: boolean;
  isConsumerGmail: boolean;
  isExpired: boolean;
} {
  if (!cachedKeepAccessToken || cachedKeepUid !== uid) {
    return {
      accessToken: null,
      email: null,
      hasKeepScope: false,
      isConsumerGmail: false,
      isExpired: false,
    };
  }
  const isExpired = Boolean(cachedKeepExpiresAt && Date.now() > cachedKeepExpiresAt - 30_000);
  return {
    accessToken: cachedKeepAccessToken,
    email: cachedKeepEmail,
    hasKeepScope: Boolean(cachedKeepHasScope),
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
  hasKeepScope?: boolean;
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
  phase: 'fetching' | 'parsing' | 'importing' | 'done';
  current: number;
  total: number;
  importedCount: number;
  skippedDuplicates: number;
  failedCount: number;
  currentTitle: string;
}

export interface KeepImportResult {
  totalFound: number;
  importedCount: number;
  skippedDuplicates: number;
  failedCount: number;
  discoveredLabels: string[];
  errors: string[];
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
      title: 'Unable to connect to Google Keep',
      error: 'Please sign in to TonyGists Keep with your Google account first.',
    };
  }

  const isConsumerExpected = isConsumerGmailAddress(cleanExpected);
  const requestKeepScope = options?.requestKeepScope !== false && !isConsumerExpected;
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
      login_hint: expectedEmail,
    });

    // Use popup authentication to request Google Keep access & verify account identity
    let result: any;
    try {
      result = await reauthenticateWithPopup(currentUser, googleProvider);
    } catch (reauthErr: any) {
      const code = String(reauthErr?.code || '');
      const msg = String(reauthErr?.message || '').toLowerCase();

      if (code === 'auth/user-mismatch') {
        throw reauthErr;
      }
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        throw reauthErr;
      }
      if (code === 'auth/invalid-oauth-scope' || msg.includes('invalid_scope') || msg.includes('400')) {
        console.warn('[GoogleKeep] Scope keep.readonly rejected by Google OAuth:', reauthErr);
        return {
          ok: false,
          expectedEmail,
          invalidScope: true,
          enterpriseRestricted: true,
          title: 'Google Keep Scope Restricted by Google',
          error:
            'Google OAuth has restricted direct Keep API access for consumer @gmail.com accounts. Google Keep REST API is restricted by Google to Workspace Enterprise domains. Please use the Google Takeout export option below to import your notes with full fidelity.',
        };
      }

      // Fallback to signInWithPopup if reauthenticate is not applicable
      try {
        result = await signInWithPopup(firebaseAuth, googleProvider);
      } catch (signInErr: any) {
        const signCode = String(signInErr?.code || '');
        const signMsg = String(signInErr?.message || '').toLowerCase();
        if (signCode === 'auth/invalid-oauth-scope' || signMsg.includes('invalid_scope') || signMsg.includes('400')) {
          console.warn('[GoogleKeep] Scope keep.readonly rejected during signInWithPopup:', signInErr);
          return {
            ok: false,
            expectedEmail,
            invalidScope: true,
            enterpriseRestricted: true,
            title: 'Google Keep Scope Restricted by Google',
            error:
              'Google OAuth has restricted direct Keep API access for consumer @gmail.com accounts. Google Keep REST API is restricted by Google to Workspace Enterprise domains. Please use the Google Takeout export option below to import your notes with full fidelity.',
          };
        }
        throw signInErr;
      }
    }

    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;

    if (!accessToken) {
      return {
        ok: false,
        expectedEmail,
        title: 'Unable to connect to Google Keep',
        error: 'Google authorization completed, but no access token was returned. Please try connecting again.',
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
    if (!authorizedEmail) {
      authorizedEmail = (currentUser.email || '').trim().toLowerCase();
    }

    if (!authorizedEmail || authorizedEmail !== cleanExpected) {
      clearGoogleKeepAuthCache();
      return {
        ok: false,
        emailMismatch: true,
        authorizedEmail: authorizedEmail || null,
        expectedEmail,
        title: 'Google Account Mismatch',
        error: `The connected Google account (${authorizedEmail || 'unknown'}) does not match your signed-in TonyGists Keep account (${expectedEmail}). Please connect using ${expectedEmail}.`,
      };
    }

    const hasKeepScope = grantedScopes.some(
      (s) => s === GOOGLE_KEEP_READONLY_SCOPE || s === GOOGLE_KEEP_FULL_SCOPE
    );

    const isConsumerGmail = isConsumerGmailAddress(authorizedEmail);

    cachedKeepAccessToken = accessToken;
    cachedKeepUid = currentUser.uid;
    cachedKeepEmail = authorizedEmail;
    cachedKeepHasScope = hasKeepScope;
    cachedKeepIsConsumerGmail = isConsumerGmail;
    cachedKeepExpiresAt = Date.now() + expiresInSec * 1000;

    console.info('[GoogleKeep] Account authorization status:', {
      email: authorizedEmail,
      hasKeepScope,
      isConsumerGmail,
      scopeCount: grantedScopes.length,
      expiresInSec,
    });

    if (!hasKeepScope) {
      if (isConsumerGmail) {
        return {
          ok: true,
          accessToken,
          authorizedEmail,
          expectedEmail,
          hasKeepScope: false,
          missingPermissions: false,
          isConsumerGmail: true,
          enterpriseRestricted: true,
          title: 'Google Account Verified — Use Google Takeout',
          message: `${authorizedEmail} is verified! Google restricts direct Keep REST API access to Google Workspace Enterprise accounts, so personal @gmail.com accounts import via Google Takeout (.zip / .json).`,
        };
      }
      return {
        ok: true,
        accessToken,
        authorizedEmail,
        expectedEmail,
        hasKeepScope: false,
        missingPermissions: true,
        isConsumerGmail: false,
        title: 'Google Keep permission is missing',
        error:
          'Your Google account is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep to authorize note access.',
      };
    }

    return {
      ok: true,
      accessToken,
      authorizedEmail,
      expectedEmail,
      hasKeepScope: true,
      missingPermissions: false,
      isConsumerGmail,
      message: `Connected to ${authorizedEmail} with Google Keep permissions authorized.`,
    };
  } catch (err: any) {
    clearGoogleKeepAuthCache();
    const code = String(err?.code || '');
    const msg = String(err?.message || '');

    if (code === 'auth/user-mismatch') {
      return {
        ok: false,
        emailMismatch: true,
        expectedEmail,
        title: 'Google Account Mismatch',
        error: `The Google account you selected does not match your signed-in TonyGists Keep account (${expectedEmail}). Please select ${expectedEmail} to connect.`,
      };
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return {
        ok: false,
        expectedEmail,
        title: 'Unable to connect to Google Keep',
        error: "Google authorization was cancelled before completion. Please try connecting again when you're ready.",
      };
    }
    if (code === 'auth/invalid-oauth-scope' || msg.toLowerCase().includes('invalid_scope')) {
      return {
        ok: false,
        expectedEmail,
        invalidScope: true,
        enterpriseRestricted: true,
        title: 'Google Keep Scope Restricted by Google',
        error:
          'Google OAuth does not permit direct Keep API access for this account type. Google Keep REST API is restricted to Google Workspace Enterprise domains. Please use the Google Takeout export option below to import your notes with full fidelity.',
      };
    }

    return {
      ok: false,
      expectedEmail,
      title: 'Unable to connect to Google Keep',
      error: "We couldn't complete Google Keep authorization. Please try again or check your Google account connection.",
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

export async function fetchAllGoogleKeepApiNotes(
  accessToken: string,
  onProgress?: (count: number) => void
): Promise<ParsedKeepNote[]> {
  const parsed: ParsedKeepNote[] = [];
  let pageToken = '';

  do {
    const url = new URL('https://keep.googleapis.com/v1/notes');
    url.searchParams.set('pageSize', '100');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    } catch (netErr: any) {
      const err: any = new Error(
        'Network error connecting to Google Keep API. Please verify your connection.'
      );
      err.isNetworkError = true;
      throw err;
    }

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
          'Google Keep authorization has expired. Please reconnect Google Keep.'
        );
        err.isExpired = true;
        err.status = 401;
        throw err;
      }

      if (
        status === 403 &&
        (rawMsg.toLowerCase().includes('insufficient') ||
          rawMsg.toLowerCase().includes('scope') ||
          rawMsg.toLowerCase().includes('permission'))
      ) {
        cachedKeepHasScope = false;
        const err: any = new Error(
          'Your Google account is connected, but it has not granted the permissions needed to import your notes. Please reconnect Google Keep to authorize note access.'
        );
        err.isInsufficientScope = true;
        err.status = 403;
        err.title = 'Google Keep permission required';
        throw err;
      }

      const err: any = new Error(rawMsg);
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

      const textContent = String(raw?.body?.text?.text || '');
      const listItemsRaw = Array.isArray(raw?.body?.list?.listItems)
        ? raw.body.list.listItems
        : [];
      const checklist = flattenKeepApiListItems(listItemsRaw, 0, keepName.replace(/\W+/g, '_'));

      const labels = Array.isArray(raw?.labels)
        ? raw.labels
            .map((l: any) => String(l?.name || l || '').trim())
            .filter(Boolean)
        : [];

      const createdAt = raw?.createTime ? Date.parse(raw.createTime) || Date.now() : Date.now();
      const updatedAt = raw?.updateTime ? Date.parse(raw.updateTime) || createdAt : createdAt;

      const attachments: ParsedKeepAttachment[] = [];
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
              const mediaRes = await fetch(mediaUrl, {
                headers: { Authorization: `Bearer ${accessToken}` },
              });
              if (!mediaRes.ok) {
                throw new Error(`Failed to download Keep attachment (${mediaRes.status})`);
              }
              return mediaRes.blob();
            },
          });
        }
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
    pageToken = data.nextPageToken || '';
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
  // Takeout uses microseconds (1e15+); convert to milliseconds
  return num > 1e14 ? Math.round(num / 1000) : num > 1e11 ? Math.round(num) : Math.round(num * 1000);
}

function looksLikeGoogleKeepTakeoutJson(obj: any): boolean {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return (
    'textContent' in obj ||
    'listContent' in obj ||
    'isPinned' in obj ||
    'isArchived' in obj ||
    'isTrashed' in obj ||
    'userEditedTimestampUsec' in obj ||
    'createdTimestampUsec' in obj
  );
}

function findZipAttachmentEntry(
  zipEntries: Map<string, JSZip.JSZipObject>,
  jsonPath: string,
  filePath: string
): JSZip.JSZipObject | null {
  const cleanFilePath = filePath.replace(/^\/+/, '');
  const jsonDir = jsonPath.includes('/')
    ? jsonPath.slice(0, jsonPath.lastIndexOf('/') + 1)
    : '';
  const baseName = cleanFilePath.split('/').pop() || cleanFilePath;
  const stem = baseName.replace(/\.[^.]+$/, '');

  const candidates = [
    `${jsonDir}${cleanFilePath}`,
    cleanFilePath,
    `Takeout/Keep/${cleanFilePath}`,
    `Keep/${cleanFilePath}`,
    `${jsonDir}${baseName}`,
  ];
  for (const cand of candidates) {
    const exact = zipEntries.get(cand.toLowerCase());
    if (exact) return exact;
  }

  // Fallback: match by basename or stem (Takeout sometimes rewrites .jpeg -> .jpg in JSON)
  for (const [key, entry] of zipEntries.entries()) {
    const entryBase = key.split('/').pop() || '';
    if (entryBase === baseName.toLowerCase()) return entry;
    if (stem && entryBase.startsWith(`${stem.toLowerCase()}.`)) return entry;
  }
  return null;
}

export async function parseGoogleKeepTakeoutFiles(
  files: File[]
): Promise<ParsedKeepNote[]> {
  const parsed: ParsedKeepNote[] = [];
  const rawJsonItems: Array<{
    jsonPath: string;
    data: any;
    resolveAttachmentBlob?: (filePath: string) => Promise<Blob | null>;
  }> = [];

  const looseFilesByName = new Map<string, File>();
  for (const file of files) {
    looseFilesByName.set(file.name.toLowerCase(), file);
  }

  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      const zip = await JSZip.loadAsync(file);
      const entryMap = new Map<string, JSZip.JSZipObject>();
      zip.forEach((relPath, entry) => {
        if (!entry.dir) {
          entryMap.set(relPath.toLowerCase(), entry);
        }
      });

      const jsonEntries: Array<{ path: string; entry: JSZip.JSZipObject }> = [];
      zip.forEach((relPath, entry) => {
        if (!entry.dir && relPath.toLowerCase().endsWith('.json')) {
          jsonEntries.push({ path: relPath, entry });
        }
      });

      for (const { path, entry } of jsonEntries) {
        try {
          const text = await entry.async('string');
          const data = JSON.parse(text);
          if (looksLikeGoogleKeepTakeoutJson(data)) {
            rawJsonItems.push({
              jsonPath: path,
              data,
              resolveAttachmentBlob: async (attPath: string) => {
                const matched = findZipAttachmentEntry(entryMap, path, attPath);
                if (!matched) return null;
                return matched.async('blob');
              },
            });
          }
        } catch {
          // Ignore malformed/non-note JSON files inside Takeout zip
        }
      }
    } else if (lower.endsWith('.json')) {
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const list = Array.isArray(data) ? data : [data];
        for (const item of list) {
          if (looksLikeGoogleKeepTakeoutJson(item)) {
            rawJsonItems.push({
              jsonPath: file.name,
              data: item,
              resolveAttachmentBlob: async (attPath: string) => {
                const base = attPath.split('/').pop()?.toLowerCase() || '';
                return (
                  looseFilesByName.get(attPath.toLowerCase()) ||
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
    }
  }

  for (const item of rawJsonItems) {
    const raw = item.data;
    const title = String(raw.title || '');
    let content = String(raw.textContent || '');

    const rawList = Array.isArray(raw.listContent) ? raw.listContent : [];
    const checklist: ChecklistItem[] = rawList.map((entry: any, idx: number) => ({
      id: `keep_ci_${idx}_${safeRandomId().slice(0, 6)}`,
      text: String(entry?.text || ''),
      isChecked: Boolean(entry?.isChecked),
    }));

    // Append web link annotations cleanly if not already in text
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

  return parsed;
}

export async function importParsedKeepNotes(options: {
  uid: string;
  userEmail: string;
  parsedNotes: ParsedKeepNote[];
  existingNotes: Note[];
  onProgress?: (progress: KeepImportProgress) => void;
  onRegisterFallback?: (primary: string, fallback: string) => void;
}): Promise<KeepImportResult> {
  const {
    uid,
    userEmail,
    parsedNotes,
    existingNotes,
    onProgress,
    onRegisterFallback,
  } = options;

  const existingExternalIds = new Set<string>();
  for (const note of existingNotes) {
    if (note.userId === uid && note.importSource === 'google_keep' && note.externalKeepId) {
      existingExternalIds.add(note.externalKeepId);
    }
  }

  const seenInBatch = new Set<string>();
  let importedCount = 0;
  let skippedDuplicates = 0;
  let failedCount = 0;
  const discoveredLabelsSet = new Set<string>();
  const errors: string[] = [];
  const total = parsedNotes.length;

  for (let i = 0; i < total; i++) {
    const item = parsedNotes[i];
    const displayTitle =
      item.title.trim() ||
      item.content.trim().split('\n')[0]?.slice(0, 48) ||
      (item.checklist[0]?.text || '').slice(0, 48) ||
      `Google Keep note ${i + 1}`;

    onProgress?.({
      phase: 'importing',
      current: i + 1,
      total,
      importedCount,
      skippedDuplicates,
      failedCount,
      currentTitle: displayTitle,
    });

    if (
      existingExternalIds.has(item.externalKeepId) ||
      seenInBatch.has(item.externalKeepId)
    ) {
      skippedDuplicates++;
      continue;
    }
    seenInBatch.add(item.externalKeepId);

    try {
      const noteId = safeRandomId();
      const imageUris: string[] = [];
      const audioUris: string[] = [];

      for (const att of item.attachments) {
        try {
          const rawBlob = await att.loadBlob();
          if (!rawBlob || rawBlob.size === 0) continue;

          if (att.kind === 'image') {
            const file = new File([rawBlob], att.filename, {
              type: att.mimeType || rawBlob.type || 'image/jpeg',
            });
            const compressed = await compressImageFile(file);
            const attachmentId = safeRandomId();
            const res = await api.uploadMedia({
              attachmentId,
              noteId,
              kind: 'image',
              filename: att.filename,
              mimeType: compressed.mimeType,
              base64Data: compressed.base64,
              thumbnailBase64: compressed.thumbnailBase64 || undefined,
              width: compressed.width,
              height: compressed.height,
              sourcePlatform: 'web',
            });
            if (res.url && res.fallbackUrl && res.url !== res.fallbackUrl) {
              onRegisterFallback?.(res.url, res.fallbackUrl);
            }
            if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
              onRegisterFallback?.(res.publicUrl, res.fallbackUrl);
            }
            await cacheMediaDataUrl(res.url, compressed.base64);
            if (compressed.thumbnailBase64) {
              await cacheMediaDataUrl(res.url, compressed.thumbnailBase64, true);
            }
            imageUris.push(res.url);
          } else {
            if (rawBlob.size > 20 * 1024 * 1024) continue;
            const base64Data = await blobToBase64(rawBlob);
            const attachmentId = safeRandomId();
            const mimeType = inferAudioMimeType(att.filename, att.mimeType || rawBlob.type);
            const res = await api.uploadMedia({
              attachmentId,
              noteId,
              kind: 'audio',
              filename: att.filename,
              mimeType,
              base64Data,
              sourcePlatform: 'web',
            });
            if (res.url && res.fallbackUrl && res.url !== res.fallbackUrl) {
              onRegisterFallback?.(res.url, res.fallbackUrl);
            }
            await cacheMediaDataUrl(res.url, base64Data);
            audioUris.push(res.url);
          }
        } catch (attErr: any) {
          errors.push(`Attachment "${att.filename}" on "${displayTitle}": ${attErr?.message || 'upload skipped'}`);
        }
      }

      for (const lbl of item.labels) {
        discoveredLabelsSet.add(lbl);
      }

      await createNoteInFirestore(uid, {
        id: noteId,
        title: item.title,
        content: item.content,
        color: item.color,
        isPinned: item.isInTrash ? false : item.isPinned,
        isArchived: item.isInTrash ? false : item.isArchived,
        isInTrash: item.isInTrash,
        labels: item.labels,
        checklist: item.checklist,
        imageUris,
        drawingUris: [],
        audioUris,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        importSource: 'google_keep',
        externalKeepId: item.externalKeepId,
        importedAt: Date.now(),
        importedFromEmail: userEmail,
        importedMethod: item.method,
      });

      existingExternalIds.add(item.externalKeepId);
      importedCount++;
    } catch (err: any) {
      failedCount++;
      errors.push(`"${displayTitle}": ${err?.message || 'Failed to save note'}`);
    }
  }

  onProgress?.({
    phase: 'done',
    current: total,
    total,
    importedCount,
    skippedDuplicates,
    failedCount,
    currentTitle: '',
  });

  return {
    totalFound: total,
    importedCount,
    skippedDuplicates,
    failedCount,
    discoveredLabels: Array.from(discoveredLabelsSet),
    errors,
  };
}

/**
 * Deletes imported Google Keep notes ONLY from TonyGists Keep (never from Google Keep).
 */
export async function deleteImportedKeepNotes(
  uid: string,
  notesToDelete: Note[]
): Promise<number> {
  const verifiedImported = notesToDelete.filter(
    (n) => n.userId === uid && n.importSource === 'google_keep'
  );
  if (verifiedImported.length === 0) return 0;

  // Clean up cloud media for deleted imported notes (best-effort)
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
