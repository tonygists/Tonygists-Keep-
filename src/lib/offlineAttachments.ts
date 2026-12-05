import type { PendingUploadRecord } from '../types';

const DB_NAME = 'tonygists_keep_pending_uploads_v1';
const DB_VERSION = 2;
const STORE_NAME = 'pending_uploads';
const KEEP_REPAIR_STORE = 'keep_repair_payloads';

export interface KeepRepairPayloadRecord {
  id: string;
  uid: string;
  noteId: string;
  kind: 'image' | 'drawing' | 'audio';
  filename: string;
  mimeType: string;
  base64Data: string;
  thumbnailBase64?: string;
  width?: number | null;
  height?: number | null;
  createdAt: number;
}

function openPendingDb(): Promise<IDBDatabase> {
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
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('by_note', 'noteId', { unique: false });
      }
      if (!db.objectStoreNames.contains(KEEP_REPAIR_STORE)) {
        const repairStore = db.createObjectStore(KEEP_REPAIR_STORE, { keyPath: 'id' });
        repairStore.createIndex('by_uid', 'uid', { unique: false });
      }
    };
    req.onsuccess = () => done(() => resolve(req.result));
    req.onerror = () =>
      done(() => reject(req.error || new Error('Failed to open pending uploads IndexedDB')));
    req.onblocked = () =>
      done(() => reject(new Error('IndexedDB open blocked by another tab')));
  });
}

export async function saveKeepRepairPayload(record: KeepRepairPayloadRecord): Promise<void> {
  try {
    const db = await openPendingDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KEEP_REPAIR_STORE, 'readwrite');
      tx.objectStore(KEEP_REPAIR_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal in private browsing or Node test env
  }
}

export async function getKeepRepairPayload(id: string): Promise<KeepRepairPayloadRecord | null> {
  try {
    const db = await openPendingDb();
    const record = await new Promise<KeepRepairPayloadRecord | null>((resolve, reject) => {
      const tx = db.transaction(KEEP_REPAIR_STORE, 'readonly');
      const req = tx.objectStore(KEEP_REPAIR_STORE).get(id);
      req.onsuccess = () => resolve((req.result as KeepRepairPayloadRecord) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function removeKeepRepairPayload(id: string): Promise<void> {
  try {
    const db = await openPendingDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KEEP_REPAIR_STORE, 'readwrite');
      tx.objectStore(KEEP_REPAIR_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore
  }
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
