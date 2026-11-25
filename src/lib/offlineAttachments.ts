import type { PendingUploadRecord } from '../types';

const DB_NAME = 'tonygists_keep_pending_uploads_v1';
const STORE_NAME = 'pending_uploads';

function openPendingDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('by_note', 'noteId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open pending uploads IndexedDB'));
  });
}

export async function enqueuePendingUpload(record: PendingUploadRecord): Promise<void> {
  try {
    const db = await openPendingDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal in private browsing
  }
}

export async function updatePendingUploadStatus(
  id: string,
  status: PendingUploadRecord['status'],
  error?: string
): Promise<void> {
  try {
    const db = await openPendingDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as PendingUploadRecord | undefined;
        if (existing) {
          store.put({
            ...existing,
            status,
            error: error || undefined,
          });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore
  }
}

export async function removePendingUpload(id: string): Promise<void> {
  try {
    const db = await openPendingDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore
  }
}

export async function getPendingUploadsForNote(noteId: string): Promise<PendingUploadRecord[]> {
  try {
    const db = await openPendingDb();
    const list = await new Promise<PendingUploadRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const idx = tx.objectStore(STORE_NAME).index('by_note');
      const req = idx.getAll(noteId);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return list;
  } catch {
    return [];
  }
}

export async function getAllPendingUploads(): Promise<PendingUploadRecord[]> {
  try {
    const db = await openPendingDb();
    const list = await new Promise<PendingUploadRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return list;
  } catch {
    return [];
  }
}

export const activeAttachmentUploads = new Set<string>();

export function tryAcquireUploadLock(id: string): boolean {
  if (activeAttachmentUploads.has(id)) return false;
  activeAttachmentUploads.add(id);
  return true;
}

export function releaseUploadLock(id: string): void {
  activeAttachmentUploads.delete(id);
}
