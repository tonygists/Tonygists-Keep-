import { computeNoteContentHash } from './hash';
import type {
  ChecklistItemRecord,
  EligibilityResult,
  KeepAttachmentMeta,
  NormalizedExternalNote,
  StoredNoteRecord,
} from './types';

const KEEP_API_BASE = 'https://keep.googleapis.com/v1';

export interface RawKeepListItem {
  text?: { text?: string };
  checked?: boolean;
  childListItems?: RawKeepListItem[];
}

export interface RawKeepNote {
  name: string;
  createTime?: string;
  updateTime?: string;
  trashTime?: string;
  trashed?: boolean;
  title?: string;
  body?: {
    text?: { text?: string };
    list?: { listItems?: RawKeepListItem[] };
  };
  attachments?: Array<{
    name?: string;
    mimeType?: string[];
  }>;
  permissions?: Array<{
    name?: string;
    email?: string;
    role?: string;
  }>;
}

function parseIsoMs(iso?: string, fallback = Date.now()): number {
  if (!iso) return fallback;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : fallback;
}

function flattenListItems(
  items: RawKeepListItem[] | undefined,
  noteKey: string,
  prefix = ''
): ChecklistItemRecord[] {
  if (!Array.isArray(items)) return [];
  const result: ChecklistItemRecord[] = [];
  items.forEach((item, idx) => {
    const labelPrefix = prefix ? '  • ' : '';
    const text = `${labelPrefix}${String(item?.text?.text || '')}`;
    result.push({
      id: `${noteKey}_li_${prefix}${idx}`,
      text,
      isChecked: Boolean(item?.checked),
    });
    if (Array.isArray(item?.childListItems) && item.childListItems.length > 0) {
      result.push(...flattenListItems(item.childListItems, noteKey, `${prefix}${idx}_`));
    }
  });
  return result;
}

export async function normalizeKeepApiNote(raw: RawKeepNote): Promise<NormalizedExternalNote> {
  const safeKey = String(raw.name || crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '_');
  const title = String(raw.title || '');
  const content = String(raw.body?.text?.text || '');
  const checklist = flattenListItems(raw.body?.list?.listItems, safeKey);
  const createdAt = parseIsoMs(raw.createTime, Date.now());
  const updatedAt = parseIsoMs(raw.updateTime || raw.trashTime, createdAt);
  const isInTrash = Boolean(raw.trashed);

  const keepAttachments: KeepAttachmentMeta[] = Array.isArray(raw.attachments)
    ? raw.attachments
        .filter((a) => Boolean(a?.name))
        .map((a) => ({
          name: String(a.name),
          mimeTypes: Array.isArray(a.mimeType) ? a.mimeType.map(String) : [],
        }))
    : [];

  const contentHash = await computeNoteContentHash({
    title,
    content,
    checklist,
    color: '#FFFFFF',
    isPinned: false,
    isArchived: false,
    isInTrash,
    labels: [],
  });

  return {
    externalName: String(raw.name),
    sourceType: 'keep_api',
    title,
    content,
    checklist,
    color: '#FFFFFF',
    isPinned: false,
    isArchived: false,
    isInTrash,
    labels: [],
    createdAt,
    updatedAt,
    keepAttachments,
    inlineAttachments: [],
    contentHash,
  };
}

export async function probeKeepEligibility(
  accessToken: string,
  fallbackEmail = ''
): Promise<EligibilityResult> {
  if (!accessToken) {
    return {
      eligible: false,
      status: 'unauthorized',
      reason: 'No Google access token was provided.',
      googleEmail: fallbackEmail,
      accountDomain: '',
      scopes: [],
    };
  }

  let googleEmail = fallbackEmail;
  let scopes: string[] = [];

  try {
    const tokenInfoRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
    );
    if (tokenInfoRes.ok) {
      const info = (await tokenInfoRes.json()) as any;
      if (info.email) googleEmail = String(info.email);
      if (info.scope) scopes = String(info.scope).split(/\s+/).filter(Boolean);
    }
  } catch {
    // Non-fatal; continue with Keep API probe
  }

  if (!googleEmail) {
    try {
      const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (userInfoRes.ok) {
        const ui = (await userInfoRes.json()) as any;
        if (ui.email) googleEmail = String(ui.email);
      }
    } catch {
      // Ignore
    }
  }

  const accountDomain = googleEmail.includes('@') ? googleEmail.split('@')[1].toLowerCase() : '';
  const hasKeepScope =
    scopes.length === 0 ||
    scopes.some(
      (s) =>
        s === 'https://www.googleapis.com/auth/keep' ||
        s === 'https://www.googleapis.com/auth/keep.readonly'
    );

  if (scopes.length > 0 && !hasKeepScope) {
    const isConsumer = accountDomain === 'gmail.com' || accountDomain === 'googlemail.com';
    return {
      eligible: false,
      status: isConsumer ? 'ineligible_personal' : 'scope_denied',
      reason: isConsumer
        ? `Personal Google account (${googleEmail}) cannot grant official Google Keep API scopes. Google restricts keep.googleapis.com to Google Workspace Enterprise accounts. Use Google Takeout backup import below.`
        : 'Google Keep permission was not granted during authorization.',
      googleEmail,
      accountDomain,
      scopes,
    };
  }

  const probeRes = await fetch(`${KEEP_API_BASE}/notes?pageSize=1`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (probeRes.ok) {
    return {
      eligible: true,
      status: 'eligible',
      reason: 'Google Workspace Keep API v1 verified and active.',
      googleEmail,
      accountDomain,
      scopes,
    };
  }

  const errBody = await probeRes.json().catch(() => ({} as any));
  const errMessage = String(errBody?.error?.message || `HTTP ${probeRes.status}`);
  const errStatus = String(errBody?.error?.status || '');
  const isConsumer = accountDomain === 'gmail.com' || accountDomain === 'googlemail.com';

  if (probeRes.status === 401) {
    return {
      eligible: false,
      status: 'unauthorized',
      reason: `Google authorization expired or invalid (${errMessage}). Please reconnect.`,
      googleEmail,
      accountDomain,
      scopes,
    };
  }

  if (isConsumer || probeRes.status === 403) {
    const disabledHint =
      errMessage.toLowerCase().includes('has not been used') ||
      errMessage.toLowerCase().includes('disabled');
    return {
      eligible: false,
      status: isConsumer
        ? 'ineligible_personal'
        : disabledHint
          ? 'api_disabled'
          : 'scope_denied',
      reason: isConsumer
        ? `Personal account (${googleEmail || '@gmail.com'}) is not eligible for the enterprise Google Keep API (${errStatus || probeRes.status}). Use Google Takeout backup import below to migrate all notes.`
        : `Google Keep API rejected access (${errStatus || probeRes.status}): ${errMessage}`,
      googleEmail,
      accountDomain,
      scopes,
    };
  }

  return {
    eligible: false,
    status: 'api_disabled',
    reason: `Google Keep API returned error (${probeRes.status}): ${errMessage}`,
    googleEmail,
    accountDomain,
    scopes,
  };
}

export async function listAllKeepNotes(
  accessToken: string,
  filter?: string
): Promise<NormalizedExternalNote[]> {
  const results: NormalizedExternalNote[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 50; page++) {
    const url = new URL(`${KEEP_API_BASE}/notes`);
    url.searchParams.set('pageSize', '100');
    if (filter) url.searchParams.set('filter', filter);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({} as any));
      const msg = errBody?.error?.message || `Google Keep API error (${res.status})`;
      const err: any = new Error(msg);
      err.status = res.status;
      throw err;
    }

    const data = (await res.json()) as {
      notes?: RawKeepNote[];
      nextPageToken?: string;
    };

    const notes = Array.isArray(data.notes) ? data.notes : [];
    for (const raw of notes) {
      results.push(await normalizeKeepApiNote(raw));
    }

    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }

  return results;
}

export async function downloadKeepAttachment(
  accessToken: string,
  attachmentName: string,
  preferredMime = 'image/jpeg'
): Promise<{ data: Uint8Array; mimeType: string }> {
  const url = `${KEEP_API_BASE}/${attachmentName.replace(/^\/+/, '')}?alt=media`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: preferredMime,
    },
  });
  if (!res.ok) {
    throw new Error(`Attachment download failed (${res.status}) for ${attachmentName}`);
  }
  const ab = await res.arrayBuffer();
  const contentType = res.headers.get('content-type') || preferredMime || 'application/octet-stream';
  return {
    data: new Uint8Array(ab),
    mimeType: contentType.split(';')[0].trim(),
  };
}

export async function createKeepNote(
  accessToken: string,
  note: Pick<StoredNoteRecord, 'title' | 'content' | 'checklist'>
): Promise<NormalizedExternalNote> {
  const hasChecklist = note.checklist && note.checklist.length > 0;
  const body = hasChecklist
    ? {
        list: {
          listItems: note.checklist.slice(0, 500).map((item) => ({
            text: { text: String(item.text || '').slice(0, 1000) },
            checked: Boolean(item.isChecked),
          })),
        },
      }
    : {
        text: {
          text: String(note.content || '').slice(0, 20000),
        },
      };

  const res = await fetch(`${KEEP_API_BASE}/notes`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: String(note.title || '').slice(0, 1000),
      body,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({} as any));
    throw new Error(errBody?.error?.message || `Failed to create note in Google Keep (${res.status})`);
  }

  const created = (await res.json()) as RawKeepNote;
  return normalizeKeepApiNote(created);
}

export async function deleteKeepNote(accessToken: string, noteName: string): Promise<void> {
  const cleanName = noteName.replace(/^\/+/, '');
  const res = await fetch(`${KEEP_API_BASE}/${cleanName}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok && res.status !== 404) {
    const errBody = await res.json().catch(() => ({} as any));
    throw new Error(errBody?.error?.message || `Failed to delete note in Google Keep (${res.status})`);
  }
}
