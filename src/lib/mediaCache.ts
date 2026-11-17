const DB_NAME = 'tonygists_keep_media_v1';
const STORE_NAME = 'media_blobs';

export function extractAttachmentIdFromUri(uri: string): string | null {
  if (!uri) return null;
  const apiMatch = uri.match(/\/api\/(?:attachments|media)\/([^/?#]+)/);
  if (apiMatch) return decodeURIComponent(apiMatch[1]);
  const r2Match = uri.match(/\/attachments\/[^/]+\/[^/]+\/([0-9a-fA-F-]{8,})/);
  if (r2Match) return r2Match[1];
  return null;
}

export function normalizeMediaCacheKey(uri: string, thumb = false): string {
  const attMatch = uri.match(/(\/api\/attachments\/[^?#]+)/);
  if (attMatch) {
    return thumb || uri.includes('thumb=1') ? `${attMatch[1]}?thumb=1` : attMatch[1];
  }
  const match = uri.match(/(\/api\/media\/[^#?]+)/);
  if (match) return match[1];
  return thumb ? `${uri}#thumb=1` : uri;
}

export function resolveWebMediaUrl(uri: string, opts?: { thumb?: boolean }): string {
  if (!uri) return '';
  let resolved = uri;
  // Rewrite cross-origin /api/media/* or /api/attachments/* URLs (e.g. from another preview domain) to current origin
  const match = uri.match(/^https?:\/\/[^/]+(\/api\/(?:media|attachments)\/.+)$/);
  if (match) {
    resolved = match[1];
  }

  if (opts?.thumb && resolved.includes('/api/attachments/') && !resolved.includes('thumb=1')) {
    resolved += resolved.includes('?') ? '&thumb=1' : '?thumb=1';
  }
  return resolved;
}

function openMediaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function cacheMediaBlob(uri: string, blob: Blob, thumb = false): Promise<void> {
  try {
    const db = await openMediaDb();
    const key = normalizeMediaCacheKey(uri, thumb);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({
        key,
        blob,
        mimeType: blob.type,
        cachedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal if IndexedDB quota or private mode blocks caching
  }
}

export async function cacheMediaDataUrl(
  uri: string,
  dataUrl: string,
  thumb = false
): Promise<void> {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    await cacheMediaBlob(uri, blob, thumb);
  } catch {
    // Ignore
  }
}

export async function getCachedMediaObjectUrl(
  uri: string,
  thumb = false
): Promise<string | null> {
  try {
    const db = await openMediaDb();
    const key = normalizeMediaCacheKey(uri, thumb);
    const record = await new Promise<any>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (record?.blob instanceof Blob) {
      return URL.createObjectURL(record.blob);
    }
    return null;
  } catch {
    return null;
  }
}
