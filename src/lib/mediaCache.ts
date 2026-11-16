const DB_NAME = 'tonygists_keep_media_v1';
const STORE_NAME = 'media_blobs';

function normalizeMediaCacheKey(uri: string): string {
  const match = uri.match(/(\/api\/media\/[^#]+)/);
  if (match) return match[1];
  return uri;
}

export function resolveWebMediaUrl(uri: string): string {
  if (!uri) return '';
  // Rewrite cross-origin /api/media/* URLs (e.g. from another preview domain) to current origin
  const match = uri.match(/^https?:\/\/[^/]+(\/api\/media\/.+)$/);
  if (match) return match[1];
  return uri;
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

export async function cacheMediaBlob(uri: string, blob: Blob): Promise<void> {
  try {
    const db = await openMediaDb();
    const key = normalizeMediaCacheKey(uri);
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

export async function cacheMediaDataUrl(uri: string, dataUrl: string): Promise<void> {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    await cacheMediaBlob(uri, blob);
  } catch {
    // Ignore
  }
}

export async function getCachedMediaObjectUrl(uri: string): Promise<string | null> {
  try {
    const db = await openMediaDb();
    const key = normalizeMediaCacheKey(uri);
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
