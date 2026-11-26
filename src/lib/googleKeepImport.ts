import JSZip from 'jszip';
import {
  api,
  blobToBase64,
  compressImageFile,
  inferAudioMimeType,
} from './api';
import { normalizeHexColor } from './colors';
import { createNoteInFirestore } from './firestoreNotes';
import { safeRandomId } from './id';
import { cacheMediaDataUrl } from './mediaCache';
import type { ChecklistItem } from '../types';

export interface ParsedKeepAttachment {
  filename: string;
  mimeType: string;
  kind: 'image' | 'audio';
  getBlob: () => Promise<Blob>;
}

export interface ParsedKeepNote {
  sourceKey: string;
  title: string;
  content: string;
  checklist: ChecklistItem[];
  color: string;
  isPinned: boolean;
  isArchived: boolean;
  isInTrash: boolean;
  labels: string[];
  createdAt: number;
  updatedAt: number;
  attachments: ParsedKeepAttachment[];
}

export interface GoogleKeepParseResult {
  notes: ParsedKeepNote[];
  labels: string[];
  summary: {
    total: number;
    active: number;
    archived: number;
    trashed: number;
    checklists: number;
    attachments: number;
  };
  skippedCount: number;
}

export interface GoogleKeepImportProgress {
  completed: number;
  total: number;
  currentTitle: string;
  phase: 'creating' | 'uploading';
}

export interface GoogleKeepImportResult {
  importedCount: number;
  attachmentsUploaded: number;
  attachmentWarnings: number;
  labelsAdded: string[];
}

interface MediaAssetSource {
  pathLower: string;
  basenameLower: string;
  stemLower: string;
  filename: string;
  mimeType?: string;
  getBlob: () => Promise<Blob>;
}

function getBasename(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || filePath;
}

function getStem(filename: string): string {
  const base = getBasename(filename);
  const idx = base.lastIndexOf('.');
  return idx > 0 ? base.slice(0, idx) : base;
}

function inferMimeFromFilename(filename: string, rawMime?: string): string {
  const cleanRaw = String(rawMime || '').split(';')[0].trim().toLowerCase();
  const lower = filename.toLowerCase();
  if (cleanRaw && cleanRaw !== 'application/octet-stream') {
    if (cleanRaw.startsWith('image/') || cleanRaw.startsWith('audio/')) {
      return cleanRaw;
    }
  }
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.heic') || lower.endsWith('.heif')) return 'image/heic';
  if (
    lower.endsWith('.mp3') ||
    lower.endsWith('.m4a') ||
    lower.endsWith('.aac') ||
    lower.endsWith('.wav') ||
    lower.endsWith('.ogg') ||
    lower.endsWith('.opus') ||
    lower.endsWith('.webm') ||
    lower.endsWith('.flac') ||
    lower.endsWith('.3gp') ||
    lower.endsWith('.amr')
  ) {
    return inferAudioMimeType(filename, cleanRaw);
  }
  return cleanRaw || 'application/octet-stream';
}

function isSupportedMediaAsset(filename: string, mimeType?: string): boolean {
  const mime = inferMimeFromFilename(filename, mimeType);
  return mime.startsWith('image/') || mime.startsWith('audio/');
}

function usecToMs(val: unknown, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  // Google Keep stores timestamps in microseconds (~1.7e15). Handle ms/sec gracefully too.
  if (num > 1e14) return Math.round(num / 1000);
  if (num > 1e11) return Math.round(num);
  return Math.round(num * 1000);
}

function findMatchingAsset(
  assets: MediaAssetSource[],
  refPath: string
): MediaAssetSource | undefined {
  const normalizedRef = decodeURIComponent(String(refPath || '').trim())
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .toLowerCase();
  if (!normalizedRef) return undefined;

  const refBase = getBasename(normalizedRef);
  const refStem = getStem(refBase);

  return (
    assets.find((a) => a.pathLower === normalizedRef || a.pathLower.endsWith(`/${normalizedRef}`)) ||
    assets.find((a) => a.basenameLower === refBase) ||
    assets.find((a) => a.stemLower === refStem)
  );
}

function parseKeepJsonNote(
  raw: any,
  sourceKey: string,
  assets: MediaAssetSource[]
): ParsedKeepNote | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const hasKeepShape =
    'textContent' in raw ||
    'listContent' in raw ||
    'userEditedTimestampUsec' in raw ||
    'createdTimestampUsec' in raw ||
    'isTrashed' in raw ||
    'isArchived' in raw ||
    'isPinned' in raw ||
    'attachments' in raw;

  if (!hasKeepShape) return null;

  const now = Date.now();
  const updatedAt = usecToMs(raw.userEditedTimestampUsec, now);
  const createdAt = usecToMs(raw.createdTimestampUsec, updatedAt);

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  let content = typeof raw.textContent === 'string' ? raw.textContent : '';

  if (Array.isArray(raw.annotations) && raw.annotations.length > 0) {
    const extraUrls: string[] = [];
    for (const ann of raw.annotations) {
      const url = typeof ann?.url === 'string' ? ann.url.trim() : '';
      if (url && !content.includes(url)) {
        extraUrls.push(url);
      }
    }
    if (extraUrls.length > 0) {
      content = content ? `${content}\n\n${extraUrls.join('\n')}` : extraUrls.join('\n');
    }
  }

  const checklist: ChecklistItem[] = Array.isArray(raw.listContent)
    ? raw.listContent
        .filter((item: any) => item && (typeof item.text === 'string' || typeof item.textHtml === 'string'))
        .map((item: any) => ({
          id: safeRandomId(),
          text: String(item.text || '').trim(),
          isChecked: Boolean(item.isChecked),
        }))
        .filter((item: ChecklistItem) => item.text.length > 0)
    : [];

  const labels: string[] = Array.isArray(raw.labels)
    ? Array.from(
        new Set(
          raw.labels
            .map((l: any) => (typeof l === 'string' ? l : l?.name))
            .map((s: any) => String(s || '').trim())
            .filter(Boolean)
        )
      )
    : [];

  const attachments: ParsedKeepAttachment[] = [];
  if (Array.isArray(raw.attachments)) {
    const seenAssets = new Set<string>();
    for (const att of raw.attachments) {
      if (!att || typeof att !== 'object') continue;
      const filePath = String(att.filePath || att.url || '').trim();
      if (!filePath) continue;
      const matched = findMatchingAsset(assets, filePath);
      if (!matched) continue;
      if (seenAssets.has(matched.pathLower)) continue;
      seenAssets.add(matched.pathLower);
      const mimeType = inferMimeFromFilename(matched.filename, att.mimetype || matched.mimeType);
      if (mimeType.startsWith('image/') || mimeType.startsWith('audio/')) {
        attachments.push({
          filename: matched.filename,
          mimeType,
          kind: mimeType.startsWith('audio/') ? 'audio' : 'image',
          getBlob: matched.getBlob,
        });
      }
    }
  }

  const color = normalizeHexColor(typeof raw.color === 'string' ? raw.color : 'DEFAULT');
  const isInTrash = Boolean(raw.isTrashed);
  const isArchived = !isInTrash && Boolean(raw.isArchived);
  const isPinned = !isInTrash && !isArchived && Boolean(raw.isPinned);

  if (
    !title &&
    !content.trim() &&
    checklist.length === 0 &&
    attachments.length === 0
  ) {
    return null;
  }

  return {
    sourceKey,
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
    attachments,
  };
}

function parseKeepHtmlNote(
  htmlText: string,
  sourceKey: string,
  assets: MediaAssetSource[]
): ParsedKeepNote | null {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  const noteRoot = doc.querySelector('.note');
  if (!noteRoot) return null;

  const title = (noteRoot.querySelector('.title')?.textContent || '').trim();

  const contentEl = noteRoot.querySelector('.content');
  let content = '';
  const checklist: ChecklistItem[] = [];

  if (contentEl) {
    const listItems = contentEl.querySelectorAll('li.listitem');
    if (listItems.length > 0) {
      listItems.forEach((li) => {
        const text = (li.querySelector('.text')?.textContent || li.textContent || '').trim();
        if (text) {
          checklist.push({
            id: safeRandomId(),
            text,
            isChecked: li.classList.contains('checked'),
          });
        }
      });
    } else {
      const clone = contentEl.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
      content = (clone.textContent || '').trim();
    }
  }

  const labels: string[] = [];
  noteRoot.querySelectorAll('.labels .label, .chips .label').forEach((el) => {
    const name = (el.textContent || '').trim();
    if (name && !labels.includes(name)) labels.push(name);
  });

  const attachments: ParsedKeepAttachment[] = [];
  const seenAssets = new Set<string>();
  noteRoot.querySelectorAll('img[src], audio[src], source[src], a[href]').forEach((el) => {
    const ref = el.getAttribute('src') || el.getAttribute('href') || '';
    if (!ref || /^https?:/i.test(ref) || ref.startsWith('data:')) return;
    const matched = findMatchingAsset(assets, ref);
    if (!matched || seenAssets.has(matched.pathLower)) return;
    const mimeType = inferMimeFromFilename(matched.filename, matched.mimeType);
    if (mimeType.startsWith('image/') || mimeType.startsWith('audio/')) {
      seenAssets.add(matched.pathLower);
      attachments.push({
        filename: matched.filename,
        mimeType,
        kind: mimeType.startsWith('audio/') ? 'audio' : 'image',
        getBlob: matched.getBlob,
      });
    }
  });

  const classAttr = (noteRoot.getAttribute('class') || '').toUpperCase();
  const isInTrash = noteRoot.classList.contains('trashed');
  const isArchived = !isInTrash && noteRoot.classList.contains('archived');
  const isPinned = !isInTrash && !isArchived && noteRoot.classList.contains('pinned');

  let color = '#FFFFFF';
  for (const token of classAttr.split(/\s+/)) {
    const mapped = normalizeHexColor(token);
    if (mapped !== '#FFFFFF') {
      color = mapped;
      break;
    }
  }

  const headingText = (noteRoot.querySelector('.heading')?.textContent || '').trim();
  const parsedTime = headingText ? Date.parse(headingText) : NaN;
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.now();

  if (!title && !content && checklist.length === 0 && attachments.length === 0) {
    return null;
  }

  return {
    sourceKey,
    title,
    content,
    checklist,
    color,
    isPinned,
    isArchived,
    isInTrash,
    labels,
    createdAt: timestamp,
    updatedAt: timestamp,
    attachments,
  };
}

export async function parseGoogleKeepFiles(files: File[]): Promise<GoogleKeepParseResult> {
  const jsonEntries: Array<{ key: string; stemKey: string; readText: () => Promise<string> }> = [];
  const htmlEntries: Array<{ key: string; stemKey: string; readText: () => Promise<string> }> = [];
  const assets: MediaAssetSource[] = [];

  for (const file of files) {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.zip')) {
      const zip = await JSZip.loadAsync(file);
      zip.forEach((relativePath, entry) => {
        if (entry.dir) return;
        const normPath = relativePath.replace(/\\/g, '/');
        const base = getBasename(normPath);
        if (!base || base.startsWith('.')) return;
        const lowerPath = normPath.toLowerCase();
        const stemKey = `${normPath.slice(0, Math.max(0, normPath.lastIndexOf('/')))}/${getStem(base)}`.toLowerCase();

        if (lowerPath.endsWith('.json')) {
          // Skip Takeout archive_browser / Labels metadata files
          if (base.toLowerCase() === 'labels.txt') return;
          jsonEntries.push({
            key: normPath,
            stemKey,
            readText: () => entry.async('string'),
          });
        } else if (lowerPath.endsWith('.html') || lowerPath.endsWith('.htm')) {
          if (base.toLowerCase() === 'index.html') return;
          htmlEntries.push({
            key: normPath,
            stemKey,
            readText: () => entry.async('string'),
          });
        } else if (isSupportedMediaAsset(base)) {
          assets.push({
            pathLower: lowerPath,
            basenameLower: base.toLowerCase(),
            stemLower: getStem(base).toLowerCase(),
            filename: base,
            getBlob: () => entry.async('blob'),
          });
        }
      });
    } else {
      const relPath = (file as any).webkitRelativePath || file.name;
      const normPath = String(relPath).replace(/\\/g, '/');
      const base = getBasename(normPath);
      const stemKey = getStem(base).toLowerCase();
      if (lowerName.endsWith('.json')) {
        jsonEntries.push({
          key: normPath,
          stemKey,
          readText: () => file.text(),
        });
      } else if (lowerName.endsWith('.html') || lowerName.endsWith('.htm')) {
        if (base.toLowerCase() !== 'index.html') {
          htmlEntries.push({
            key: normPath,
            stemKey,
            readText: () => file.text(),
          });
        }
      } else if (isSupportedMediaAsset(base, file.type)) {
        assets.push({
          pathLower: normPath.toLowerCase(),
          basenameLower: base.toLowerCase(),
          stemLower: getStem(base).toLowerCase(),
          filename: base,
          mimeType: file.type || undefined,
          getBlob: async () => file,
        });
      }
    }
  }

  const parsedNotes: ParsedKeepNote[] = [];
  const parsedStems = new Set<string>();
  let skippedCount = 0;

  for (const entry of jsonEntries) {
    try {
      const text = await entry.readText();
      const json = JSON.parse(text);
      const parsed = parseKeepJsonNote(json, entry.key, assets);
      if (parsed) {
        parsedNotes.push(parsed);
        parsedStems.add(entry.stemKey);
        parsedStems.add(getStem(entry.key).toLowerCase());
      } else {
        skippedCount++;
      }
    } catch {
      skippedCount++;
    }
  }

  // Fallback to HTML notes only when no matching JSON existed for that note
  for (const entry of htmlEntries) {
    const baseStem = getStem(entry.key).toLowerCase();
    if (parsedStems.has(entry.stemKey) || parsedStems.has(baseStem)) {
      continue;
    }
    try {
      const htmlText = await entry.readText();
      const parsed = parseKeepHtmlNote(htmlText, entry.key, assets);
      if (parsed) {
        parsedNotes.push(parsed);
      } else {
        skippedCount++;
      }
    } catch {
      skippedCount++;
    }
  }

  // Keep newest/pinned ordering intuitive
  parsedNotes.sort((a, b) => b.updatedAt - a.updatedAt);

  const labelSet = new Set<string>();
  let active = 0;
  let archived = 0;
  let trashed = 0;
  let checklists = 0;
  let attachments = 0;

  for (const n of parsedNotes) {
    n.labels.forEach((l) => labelSet.add(l));
    if (n.isInTrash) trashed++;
    else if (n.isArchived) archived++;
    else active++;
    if (n.checklist.length > 0) checklists++;
    attachments += n.attachments.length;
  }

  return {
    notes: parsedNotes,
    labels: Array.from(labelSet),
    summary: {
      total: parsedNotes.length,
      active,
      archived,
      trashed,
      checklists,
      attachments,
    },
    skippedCount,
  };
}

export async function importParsedKeepNotes(opts: {
  uid: string;
  notes: ParsedKeepNote[];
  existingLabels: string[];
  includeArchived: boolean;
  includeTrashed: boolean;
  onProgress?: (progress: GoogleKeepImportProgress) => void;
  onUpdateLabels?: (nextLabels: string[]) => Promise<void>;
  onRegisterFallback?: (primaryUrl: string, fallbackUrl: string) => void;
}): Promise<GoogleKeepImportResult> {
  const {
    uid,
    notes,
    existingLabels,
    includeArchived,
    includeTrashed,
    onProgress,
    onUpdateLabels,
    onRegisterFallback,
  } = opts;

  const targetNotes = notes.filter((n) => {
    if (n.isInTrash && !includeTrashed) return false;
    if (n.isArchived && !includeArchived) return false;
    return true;
  });

  const existingLabelSet = new Set(existingLabels);
  const labelsToAdd = new Set<string>();
  for (const n of targetNotes) {
    for (const l of n.labels) {
      if (!existingLabelSet.has(l)) {
        labelsToAdd.add(l);
      }
    }
  }

  if (labelsToAdd.size > 0 && onUpdateLabels) {
    const mergedLabels = Array.from(new Set([...existingLabels, ...labelsToAdd]));
    await onUpdateLabels(mergedLabels).catch(() => {});
  }

  let importedCount = 0;
  let attachmentsUploaded = 0;
  let attachmentWarnings = 0;

  for (let i = 0; i < targetNotes.length; i++) {
    const item = targetNotes[i];
    const noteId = safeRandomId();
    const displayTitle = item.title || item.content.slice(0, 32) || 'Imported note';

    const imageUris: string[] = [];
    const audioUris: string[] = [];

    if (item.attachments.length > 0) {
      onProgress?.({
        completed: i,
        total: targetNotes.length,
        currentTitle: displayTitle,
        phase: 'uploading',
      });

      for (const att of item.attachments) {
        try {
          const blob = await att.getBlob();
          if (!blob || blob.size === 0 || blob.size > 20 * 1024 * 1024) {
            attachmentWarnings++;
            continue;
          }

          let base64Data = '';
          let thumbnailBase64: string | undefined;
          let mimeType = att.mimeType;
          let width: number | null = null;
          let height: number | null = null;

          if (att.kind === 'image') {
            try {
              const fileObj = new File([blob], att.filename, { type: att.mimeType });
              const compressed = await compressImageFile(fileObj);
              base64Data = compressed.base64;
              thumbnailBase64 = compressed.thumbnailBase64;
              mimeType = compressed.mimeType;
              width = compressed.width;
              height = compressed.height;
            } catch {
              base64Data = await blobToBase64(blob);
            }
          } else {
            base64Data = await blobToBase64(blob);
          }

          const res = await api.uploadMedia({
            attachmentId: safeRandomId(),
            noteId,
            kind: att.kind,
            filename: att.filename,
            mimeType,
            base64Data,
            thumbnailBase64,
            width,
            height,
            sourcePlatform: 'web',
          });

          if (res.url && res.fallbackUrl && res.url !== res.fallbackUrl) {
            onRegisterFallback?.(res.url, res.fallbackUrl);
          }
          if (res.publicUrl && res.fallbackUrl && res.publicUrl !== res.fallbackUrl) {
            onRegisterFallback?.(res.publicUrl, res.fallbackUrl);
          }
          await cacheMediaDataUrl(res.url, base64Data);
          if (thumbnailBase64) {
            await cacheMediaDataUrl(res.url, thumbnailBase64, true);
          }

          if (att.kind === 'audio') {
            audioUris.push(res.url);
          } else {
            imageUris.push(res.url);
          }
          attachmentsUploaded++;
        } catch {
          attachmentWarnings++;
        }
      }
    }

    onProgress?.({
      completed: i,
      total: targetNotes.length,
      currentTitle: displayTitle,
      phase: 'creating',
    });

    await createNoteInFirestore(uid, {
      id: noteId,
      title: item.title,
      content: item.content,
      color: item.color,
      isPinned: item.isPinned,
      isArchived: item.isArchived,
      isInTrash: item.isInTrash,
      trashDeletedAt: item.isInTrash ? item.updatedAt : null,
      labels: item.labels,
      checklist: item.checklist,
      imageUris,
      drawingUris: [],
      audioUris,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    });

    importedCount++;
    onProgress?.({
      completed: i + 1,
      total: targetNotes.length,
      currentTitle: displayTitle,
      phase: 'creating',
    });
  }

  return {
    importedCount,
    attachmentsUploaded,
    attachmentWarnings,
    labelsAdded: Array.from(labelsToAdd),
  };
}
