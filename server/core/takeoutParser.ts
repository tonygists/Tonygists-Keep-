import JSZip from 'jszip';
import { computeNoteContentHash, mapKeepColorToHex, sha256Hex } from './hash';
import type { ChecklistItemRecord, NormalizedExternalNote } from './types';

interface RawTakeoutNote {
  color?: string;
  isTrashed?: boolean;
  isPinned?: boolean;
  isArchived?: boolean;
  textContent?: string;
  listContent?: Array<{
    text?: string;
    isChecked?: boolean;
  }>;
  title?: string;
  userEditedTimestampUsec?: number;
  createdTimestampUsec?: number;
  labels?: Array<{ name?: string }>;
  attachments?: Array<{
    filePath?: string;
    mimetype?: string;
  }>;
}

function usecToMs(usec?: number, fallback = Date.now()): number {
  if (typeof usec === 'number' && Number.isFinite(usec) && usec > 0) {
    return Math.round(usec / 1000);
  }
  return fallback;
}

function classifyAttachmentKind(mimeType: string, filename: string): 'image' | 'drawing' | 'audio' {
  const lowerMime = mimeType.toLowerCase();
  const lowerFile = filename.toLowerCase();
  if (lowerMime.startsWith('audio/') || /\.(3gp|m4a|mp3|wav|ogg|aac|webm)$/i.test(lowerFile)) {
    return 'audio';
  }
  return 'image';
}

function inferMimeFromFilename(filename: string, provided?: string): string {
  if (provided && provided !== 'application/octet-stream') return provided;
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.3gp')) return 'audio/3gpp';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  return 'image/jpeg';
}

export async function parseTakeoutJsonNote(
  raw: RawTakeoutNote,
  sourcePath: string,
  resolveAttachment?: (relPath: string) => Promise<Uint8Array | null>
): Promise<NormalizedExternalNote> {
  const title = String(raw.title || '');
  const content = String(raw.textContent || '');
  const checklist: ChecklistItemRecord[] = Array.isArray(raw.listContent)
    ? raw.listContent.map((item, idx) => ({
        id: `takeout_ci_${idx}_${Math.random().toString(36).slice(2, 7)}`,
        text: String(item?.text || ''),
        isChecked: Boolean(item?.isChecked),
      }))
    : [];

  const color = mapKeepColorToHex(raw.color);
  const isPinned = Boolean(raw.isPinned);
  const isArchived = Boolean(raw.isArchived);
  const isInTrash = Boolean(raw.isTrashed);
  const labels = Array.isArray(raw.labels)
    ? raw.labels.map((l) => String(l?.name || '').trim()).filter(Boolean)
    : [];

  const createdAt = usecToMs(raw.createdTimestampUsec, usecToMs(raw.userEditedTimestampUsec, Date.now()));
  const updatedAt = usecToMs(raw.userEditedTimestampUsec, createdAt);

  const inlineAttachments: NormalizedExternalNote['inlineAttachments'] = [];
  if (Array.isArray(raw.attachments) && resolveAttachment) {
    const baseDir = sourcePath.includes('/')
      ? sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1)
      : '';
    for (const att of raw.attachments) {
      const rel = String(att?.filePath || '').trim();
      if (!rel) continue;
      const candidatePath = baseDir ? `${baseDir}${rel}` : rel;
      const bytes = (await resolveAttachment(candidatePath)) || (await resolveAttachment(rel));
      if (bytes && bytes.byteLength > 0) {
        const mimeType = inferMimeFromFilename(rel, att?.mimetype);
        inlineAttachments.push({
          filename: rel.split('/').pop() || 'attachment',
          mimeType,
          kind: classifyAttachmentKind(mimeType, rel),
          data: bytes,
        });
      }
    }
  }

  const contentHash = await computeNoteContentHash({
    title,
    content,
    checklist,
    color,
    isPinned,
    isArchived,
    isInTrash,
    labels,
  });

  // Deterministic external ID combining created timestamp + normalized source key / hash
  const stableSeed = `${createdAt}:${title}:${sourcePath.split('/').pop() || contentHash}`;
  const externalHash = await sha256Hex(stableSeed);

  return {
    externalName: `takeout:${externalHash.slice(0, 32)}`,
    sourceType: 'takeout',
    title,
    content,
    checklist,
    color,
    isPinned,
    isArchived,
    isInTrash,
    labels,
    createdAt,
    updatedAt,
    keepAttachments: [],
    inlineAttachments,
    contentHash,
  };
}

export async function parseTakeoutArchiveBuffer(
  filename: string,
  bytes: Uint8Array
): Promise<{
  notes: NormalizedExternalNote[];
  parseErrors: Array<{ file: string; error: string }>;
}> {
  const notes: NormalizedExternalNote[] = [];
  const parseErrors: Array<{ file: string; error: string }> = [];

  if (filename.toLowerCase().endsWith('.json')) {
    try {
      const text = new TextDecoder().decode(bytes);
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (let i = 0; i < list.length; i++) {
        notes.push(await parseTakeoutJsonNote(list[i], `${filename}#${i}`));
      }
    } catch (err: any) {
      parseErrors.push({ file: filename, error: err?.message || 'Invalid JSON format' });
    }
    return { notes, parseErrors };
  }

  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.keys(zip.files).filter((name) => {
    const file = zip.files[name];
    return !file.dir && name.toLowerCase().endsWith('.json') && !name.includes('__MACOSX');
  });

  const fileLookup = new Map<string, JSZip.JSZipObject>();
  for (const name of Object.keys(zip.files)) {
    if (!zip.files[name].dir) {
      fileLookup.set(name, zip.files[name]);
      const base = name.split('/').pop();
      if (base && !fileLookup.has(base)) {
        fileLookup.set(base, zip.files[name]);
      }
    }
  }

  const resolveAttachment = async (relPath: string): Promise<Uint8Array | null> => {
    const obj = fileLookup.get(relPath) || fileLookup.get(relPath.split('/').pop() || '');
    if (!obj) return null;
    return obj.async('uint8array');
  };

  for (const jsonPath of entries) {
    // Skip non-Keep metadata JSON files inside full Takeout archives
    if (jsonPath.toLowerCase().endsWith('archive_browser.html') || jsonPath.toLowerCase().includes('labels.txt')) {
      continue;
    }
    try {
      const text = await zip.files[jsonPath].async('string');
      const raw = JSON.parse(text) as RawTakeoutNote;
      const looksLikeKeepNote =
        typeof raw === 'object' &&
        raw !== null &&
        ('textContent' in raw ||
          'listContent' in raw ||
          'title' in raw ||
          'userEditedTimestampUsec' in raw ||
          'createdTimestampUsec' in raw);
      if (!looksLikeKeepNote) continue;
      notes.push(await parseTakeoutJsonNote(raw, jsonPath, resolveAttachment));
    } catch (err: any) {
      parseErrors.push({ file: jsonPath, error: err?.message || 'Failed to parse JSON note' });
    }
  }

  return { notes, parseErrors };
}
