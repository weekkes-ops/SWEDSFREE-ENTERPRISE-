import { 
  collection, 
  doc, 
  setDoc,
  updateDoc,
  deleteDoc, 
  onSnapshot, 
  writeBatch,
  getDocs,
  getDocFromServer,
  enableNetwork
} from 'firebase/firestore';
import { db, FIREBASE_API_KEY } from './firebase';
import firebaseConfig from '../../firebase-applet-config.json';
import { idbGet, idbRemove, idbSet, safeLocalStorageRemove, safeLocalStorageSet } from './localCacheDb';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export interface FirestoreSyncErrorState {
  hasError: boolean;
  isQuotaExceeded: boolean;
  message: string;
  code?: string;
  lastFailedCollection?: string;
  lastFailedAt?: string;
  pendingCount: number;
}

export interface PendingCloudOp {
  key: string; // `${collectionName}::${id}`
  op: 'save' | 'delete';
  collectionName: string;
  id: string;
  item?: any;
  updatedAt: number;
}

export const FIRESTORE_QUOTA_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;

const PENDING_OPS_STORAGE_KEY = 'swedsfree_pending_cloud_ops';
let pendingOpsMap: Map<string, PendingCloudOp> = new Map();
const statusListeners = new Set<(status: FirestoreSyncErrorState) => void>();

function loadPendingOpsFromStorage() {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(PENDING_OPS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      pendingOpsMap = new Map(parsed.map((op: PendingCloudOp) => [op.key, op]));
    }
  } catch {
    // Ignore storage read errors
  }
}

function persistPendingOpsToStorage() {
  try {
    const list = Array.from(pendingOpsMap.values());
    if (list.length === 0) {
      void idbRemove(PENDING_OPS_STORAGE_KEY);
      safeLocalStorageRemove(PENDING_OPS_STORAGE_KEY);
      return;
    }

    // Store full lossless objects in IndexedDB (no 5 MB cap)
    void idbSet(PENDING_OPS_STORAGE_KEY, list);

    // Best-effort lightweight mirror in localStorage
    if (typeof localStorage !== 'undefined') {
      const savedFull = safeLocalStorageSet(PENDING_OPS_STORAGE_KEY, JSON.stringify(list));
      if (!savedFull) {
        const compact = list.map((entry) => ({
          ...entry,
          item: entry.item ? { id: entry.item.id } : undefined
        }));
        safeLocalStorageSet(PENDING_OPS_STORAGE_KEY, JSON.stringify(compact));
      }
    }
  } catch {
    // Ignore storage write errors
  }
}

loadPendingOpsFromStorage();

let syncStatusState: FirestoreSyncErrorState = {
  hasError: false,
  isQuotaExceeded: false,
  message: '',
  pendingCount: pendingOpsMap.size,
};

function notifyStatusListeners() {
  syncStatusState = {
    ...syncStatusState,
    pendingCount: pendingOpsMap.size,
  };
  const snapshot = { ...syncStatusState };
  statusListeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch {
      // Ignore listener errors
    }
  });
}

// Hydrate full pending cloud ops from IndexedDB on startup (recovers full items even if localStorage was full)
export const pendingOpsReady: Promise<void> = (async () => {
  try {
    const idbOps = await idbGet<PendingCloudOp[]>(PENDING_OPS_STORAGE_KEY);
    if (Array.isArray(idbOps) && idbOps.length > 0) {
      let changed = false;
      idbOps.forEach((op) => {
        if (!op || !op.key) return;
        const existing = pendingOpsMap.get(op.key);
        const existingLen = existing?.item ? Object.keys(existing.item).length : 0;
        const idbLen = op.item ? Object.keys(op.item).length : 0;
        if (!existing || op.updatedAt > existing.updatedAt || idbLen > existingLen) {
          pendingOpsMap.set(op.key, op);
          changed = true;
        }
      });
      if (changed || pendingOpsMap.size > 0) {
        notifyStatusListeners();
      }
    }
  } catch {
    // Ignore IDB hydration errors
  }
})();

export function getFirestoreSyncStatus(): FirestoreSyncErrorState {
  return { ...syncStatusState, pendingCount: pendingOpsMap.size };
}

export function subscribeToFirestoreStatus(
  listener: (status: FirestoreSyncErrorState) => void
): () => void {
  statusListeners.add(listener);
  listener(getFirestoreSyncStatus());
  return () => {
    statusListeners.delete(listener);
  };
}

const WRITE_TIMEOUT_MS = 6000;

function withWriteTimeout<T>(promise: Promise<T>, label: string, ms: number = WRITE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err: any = new Error(`CLOUD_WRITE_TIMEOUT: ${label} did not confirm within ${Math.round(ms / 1000)}s`);
      err.code = 'cloud-write-timeout';
      reject(err);
    }, ms);

    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isQuotaError(error: unknown): boolean {
  const code = (error as any)?.code ? String((error as any).code).toLowerCase() : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('quota limit exceeded')
  );
}

function isWriteTimeoutError(error: unknown): boolean {
  const code = (error as any)?.code ? String((error as any).code).toLowerCase() : '';
  const msg = error instanceof Error ? error.message : String(error);
  return code === 'cloud-write-timeout' || msg.includes('CLOUD_WRITE_TIMEOUT');
}

function isOversizedDocError(error: unknown, payload?: unknown): boolean {
  const code = (error as any)?.code ? String((error as any).code).toLowerCase() : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (
    code.includes('invalid-argument') ||
    msg.includes('longer than 1048') ||
    msg.includes('exceeds the maximum allowed size') ||
    msg.includes('property') && msg.includes('is longer than')
  ) {
    return true;
  }
  if (payload !== undefined) {
    try {
      if (JSON.stringify(payload).length > 980_000) return true;
    } catch {}
  }
  return false;
}

function queuePendingOp(op: 'save' | 'delete', collectionName: string, id: string, item?: any) {
  const key = `${collectionName}::${id}`;
  pendingOpsMap.set(key, {
    key,
    op,
    collectionName,
    id: String(id),
    item,
    updatedAt: Date.now(),
  });
  persistPendingOpsToStorage();
}

function clearPendingOp(collectionName: string, id: string) {
  const key = `${collectionName}::${id}`;
  if (pendingOpsMap.has(key)) {
    pendingOpsMap.delete(key);
    persistPendingOpsToStorage();
  }
}

function clearPendingOpsForCollection(collectionName: string) {
  let removed = false;
  pendingOpsMap.forEach((op, key) => {
    if (op.collectionName === collectionName) {
      pendingOpsMap.delete(key);
      removed = true;
    }
  });
  if (removed) {
    persistPendingOpsToStorage();
    notifyStatusListeners();
  }
}

function recordFirestoreSuccess() {
  if (syncStatusState.hasError || syncStatusState.isQuotaExceeded) {
    syncStatusState = {
      hasError: false,
      isQuotaExceeded: false,
      message: '',
      pendingCount: pendingOpsMap.size,
    };
  }
  notifyStatusListeners();
}

function recordFirestoreFailure(error: unknown, collectionName: string) {
  const quota = isQuotaError(error);
  const timedOut = isWriteTimeoutError(error);
  const oversized = isOversizedDocError(error);
  const rawMsg = error instanceof Error ? error.message : String(error);
  const code = (error as any)?.code ? String((error as any).code) : undefined;
  const friendlyMsg = oversized
    ? `A file in ${collectionName} exceeds Firestore's 1 MB document limit. It is saved safely on this computer (IndexedDB), while smaller records continue syncing.`
    : quota
      ? 'Firestore daily write quota exceeded. Changes are saved safely on this computer and queued until the daily quota resets (midnight Pacific Time) or the database plan is upgraded.'
      : timedOut
        ? 'Cloud Firestore write did not complete in time (the free-tier daily write quota is likely still exceeded or the connection stalled). Your changes are saved safely on this computer and queued for upload.'
        : `Cloud save failed (${collectionName}): ${rawMsg}`;

  syncStatusState = {
    hasError: true,
    isQuotaExceeded: !oversized && (quota || timedOut),
    message: friendlyMsg,
    code,
    lastFailedCollection: collectionName,
    lastFailedAt: new Date().toLocaleTimeString(),
    pendingCount: pendingOpsMap.size,
  };
  notifyStatusListeners();
}

export function applyPendingOpsToCollection<T extends { id: string }>(
  collectionName: string,
  serverItems: T[]
): T[] {
  const itemsById = new Map<string, T>();
  (serverItems || []).forEach((item) => {
    if (item && item.id) {
      itemsById.set(String(item.id), item);
    }
  });

  pendingOpsMap.forEach((op) => {
    if (op.collectionName !== collectionName) return;
    if (op.op === 'delete') {
      itemsById.delete(op.id);
    } else if (op.op === 'save' && op.item && Object.keys(op.item).length > 1) {
      itemsById.set(op.id, op.item as T);
    }
  });

  return Array.from(itemsById.values());
}

export function isFirestoreAvailable(): boolean {
  try {
    return Boolean(db && typeof (db as any).app === 'object');
  } catch {
    return false;
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  let localUser: { id?: string; email?: string } | null = null;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('swedsfree_current_user') : null;
    if (raw) localUser = JSON.parse(raw);
  } catch {}

  const errMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: localUser?.id || null,
      email: localUser?.email || null,
      emailVerified: null,
      isAnonymous: null,
      tenantId: null,
      providerInfo: []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  if (errMessage.toLowerCase().includes('missing or insufficient permissions')) {
    throw new Error(JSON.stringify(errInfo));
  }
  return errInfo;
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function checkFirestoreRestReachable(): Promise<boolean> {
  if (typeof fetch !== 'function' || !firebaseConfig.projectId || !FIREBASE_API_KEY) {
    return false;
  }
  const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseConfig.projectId)}/databases/${encodeURIComponent(dbId)}/documents/test/connection?key=${encodeURIComponent(FIREBASE_API_KEY)}`;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
    const res = await fetch(url, { method: 'GET', signal: controller?.signal });
    if (timer) clearTimeout(timer);
    // 200 (found), 404 (not found), or 403 (rules) all prove the project, DB ID, API key, and network are reachable
    return res.status === 200 || res.status === 404 || res.status === 403;
  } catch {
    return false;
  }
}

let connectionCheckPromise: Promise<boolean> | null = null;

export async function testConnection(): Promise<boolean> {
  if (!isFirestoreAvailable() || isBrowserOffline()) {
    return false;
  }
  if (connectionCheckPromise) {
    return connectionCheckPromise;
  }

  connectionCheckPromise = (async () => {
    const retryDelays = [1500, 3000];
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
        return true;
      } catch (error) {
        lastError = error;
        const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
        const isTransientOffline =
          msg.includes('the client is offline') ||
          msg.includes('unavailable') ||
          msg.includes('could not reach cloud firestore');

        if (isQuotaError(error)) {
          recordFirestoreFailure(error, 'test/connection');
          return false;
        }

        if (isTransientOffline && !isBrowserOffline() && attempt < retryDelays.length) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
          continue;
        }
        break;
      }
    }

    const finalMsg = (lastError instanceof Error ? lastError.message : String(lastError || '')).toLowerCase();
    if (
      (finalMsg.includes('the client is offline') ||
        finalMsg.includes('could not reach cloud firestore') ||
        finalMsg.includes('unavailable')) &&
      !isBrowserOffline()
    ) {
      const restOk = await checkFirestoreRestReachable();
      if (restOk) {
        try {
          await enableNetwork(db);
        } catch {
          // Ignore
        }
        return true;
      }
      console.error('Please check your Firebase configuration (the client is offline).');
    }

    return false;
  })().finally(() => {
    connectionCheckPromise = null;
  });

  return connectionCheckPromise;
}

if (typeof window !== 'undefined') {
  testConnection();
}

// Helper to remove undefined fields which Firestore rejects
export function sanitizeForFirestore<T>(data: T): T {
  if (data === null || data === undefined) return data;
  if (Array.isArray(data)) {
    return data.map(sanitizeForFirestore) as unknown as T;
  }
  if (typeof data === 'object') {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        cleaned[key] = sanitizeForFirestore(value);
      }
    }
    return cleaned as T;
  }
  return data;
}

// Subscribe to a real-time Firestore collection (waits for IndexedDB outbox hydration first)
export function subscribeToCollection<T extends { id: string }>(
  collectionName: string,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!isFirestoreAvailable()) {
    console.warn(`Firestore service not available for collection: ${collectionName}. Running in local storage mode.`);
    return () => {};
  }

  let cancelled = false;
  let unsubscribeSnapshot: (() => void) | null = null;

  pendingOpsReady
    .catch(() => {})
    .then(() => {
      if (cancelled) return;
      try {
        const colRef = collection(db, collectionName);
        unsubscribeSnapshot = onSnapshot(
          colRef,
          (snapshot) => {
            if (cancelled) return;
            const items: T[] = [];
            snapshot.forEach((docSnap) => {
              items.push({ id: docSnap.id, ...docSnap.data() } as T);
            });
            if (!snapshot.metadata.fromCache && syncStatusState.hasError && !syncStatusState.isQuotaExceeded) {
              recordFirestoreSuccess();
            }
            const merged = applyPendingOpsToCollection<T>(collectionName, items);
            onData(merged);
          },
          (err) => {
            if (isQuotaError(err)) {
              recordFirestoreFailure(err, collectionName);
            }
            try {
              handleFirestoreError(err, OperationType.GET, collectionName);
            } catch (wrappedErr: any) {
              if (onError) onError(wrappedErr);
              return;
            }
            if (onError) onError(err);
          }
        );
      } catch (err: any) {
        handleFirestoreError(err, OperationType.GET, collectionName);
        if (onError) onError(err);
      }
    });

  return () => {
    cancelled = true;
    if (unsubscribeSnapshot) {
      unsubscribeSnapshot();
      unsubscribeSnapshot = null;
    }
  };
}

// Save or update a single document permanently
export async function saveDocument<T extends { id: string }>(
  collectionName: string,
  item: T
): Promise<boolean> {
  const docId = String(item.id);
  const cleanData = sanitizeForFirestore(item);

  // Optimistically queue in IndexedDB immediately so reload/close never loses data
  queuePendingOp('save', collectionName, docId, cleanData);
  notifyStatusListeners();

  if (!isFirestoreAvailable() || isBrowserOffline()) {
    return false;
  }

  if (isOversizedDocError(null, cleanData)) {
    // Keep saved locally in IndexedDB, remove from cloud retry outbox so it doesn't jam smaller records
    clearPendingOp(collectionName, docId);
    recordFirestoreFailure(new Error('Document exceeds Firestore 1 MB limit (kept locally in IndexedDB).'), collectionName);
    return false;
  }

  try {
    const docRef = doc(db, collectionName, docId);
    await withWriteTimeout(setDoc(docRef, cleanData, { merge: true }), `${collectionName}/${docId}`);
    clearPendingOp(collectionName, docId);
    recordFirestoreSuccess();
    return true;
  } catch (err) {
    if (isOversizedDocError(err, cleanData)) {
      clearPendingOp(collectionName, docId);
    } else {
      queuePendingOp('save', collectionName, docId, cleanData);
    }
    recordFirestoreFailure(err, collectionName);
    if (!isWriteTimeoutError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `${collectionName}/${docId}`);
    }
    return false;
  }
}

// Partially update a document to save Firestore Enterprise write units (avoids re-writing large photos)
export async function patchDocument<T extends { id: string }>(
  collectionName: string,
  id: string,
  partialFields: Partial<T>,
  fullFallbackItem: T
): Promise<boolean> {
  const docId = String(id);
  const cleanFull = sanitizeForFirestore(fullFallbackItem);
  const cleanPartial = sanitizeForFirestore(partialFields as Record<string, any>);

  queuePendingOp('save', collectionName, docId, cleanFull);
  notifyStatusListeners();

  if (!isFirestoreAvailable() || isBrowserOffline()) {
    return false;
  }

  try {
    const docRef = doc(db, collectionName, docId);
    await withWriteTimeout(updateDoc(docRef, cleanPartial), `${collectionName}/${docId}`);
    clearPendingOp(collectionName, docId);
    recordFirestoreSuccess();
    return true;
  } catch (err) {
    const code = (err as any)?.code ? String((err as any).code).toLowerCase() : '';
    if (code.includes('not-found')) {
      return saveDocument(collectionName, fullFallbackItem);
    }
    if (isOversizedDocError(err, cleanPartial)) {
      clearPendingOp(collectionName, docId);
    } else {
      queuePendingOp('save', collectionName, docId, cleanFull);
    }
    recordFirestoreFailure(err, collectionName);
    if (!isWriteTimeoutError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${collectionName}/${docId}`);
    }
    return false;
  }
}

// Delete a single document permanently
export async function deleteDocument(
  collectionName: string,
  id: string
): Promise<boolean> {
  const docId = String(id);

  queuePendingOp('delete', collectionName, docId);
  notifyStatusListeners();

  if (!isFirestoreAvailable() || isBrowserOffline()) {
    return false;
  }

  try {
    const docRef = doc(db, collectionName, docId);
    await withWriteTimeout(deleteDoc(docRef), `delete ${collectionName}/${docId}`);
    clearPendingOp(collectionName, docId);
    recordFirestoreSuccess();
    return true;
  } catch (err) {
    queuePendingOp('delete', collectionName, docId);
    recordFirestoreFailure(err, collectionName);
    if (!isWriteTimeoutError(err)) {
      handleFirestoreError(err, OperationType.DELETE, `${collectionName}/${docId}`);
    }
    return false;
  }
}

// Retry uploading all queued pending cloud saves and deletes
export async function flushPendingCloudOps(): Promise<{
  flushed: number;
  failed: number;
  quotaExceeded: boolean;
  lastError?: string;
}> {
  await pendingOpsReady;
  const ops = Array.from(pendingOpsMap.values()).sort((a, b) => a.updatedAt - b.updatedAt);
  if (ops.length === 0) {
    recordFirestoreSuccess();
    return { flushed: 0, failed: 0, quotaExceeded: false };
  }

  if (!isFirestoreAvailable() || isBrowserOffline()) {
    return { flushed: 0, failed: ops.length, quotaExceeded: false, lastError: 'Offline or Firestore unavailable.' };
  }

  let flushed = 0;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    try {
      if (op.op === 'delete') {
        await withWriteTimeout(deleteDoc(doc(db, op.collectionName, op.id)), `delete ${op.collectionName}/${op.id}`);
      } else if (op.item) {
        const clean = sanitizeForFirestore(op.item);
        if (isOversizedDocError(null, clean)) {
          clearPendingOp(op.collectionName, op.id);
          continue;
        }
        await withWriteTimeout(
          setDoc(doc(db, op.collectionName, op.id), clean, { merge: true }),
          `${op.collectionName}/${op.id}`
        );
      }
      clearPendingOp(op.collectionName, op.id);
      flushed++;
    } catch (err) {
      if (isOversizedDocError(err, op.item)) {
        clearPendingOp(op.collectionName, op.id);
        continue;
      }
      const quota = isQuotaError(err) || isWriteTimeoutError(err);
      recordFirestoreFailure(err, op.collectionName);
      return {
        flushed,
        failed: pendingOpsMap.size,
        quotaExceeded: quota,
        lastError: err instanceof Error ? err.message : String(err),
      };
    }
  }

  recordFirestoreSuccess();
  return { flushed, failed: 0, quotaExceeded: false };
}

// Seed or batch save multiple items to Firestore permanently (chunked to stay within batch limits)
export async function saveBatchDocuments<T extends { id: string }>(
  collectionName: string,
  items: T[]
): Promise<boolean> {
  if (!items || items.length === 0) return true;
  items.forEach((item) => queuePendingOp('save', collectionName, String(item.id), sanitizeForFirestore(item)));
  notifyStatusListeners();

  if (!isFirestoreAvailable() || isBrowserOffline()) {
    return false;
  }

  const CHUNK_SIZE = 100;
  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE);
    try {
      const batch = writeBatch(db);
      chunk.forEach((item) => {
        const docRef = doc(db, collectionName, String(item.id));
        const cleanData = sanitizeForFirestore(item);
        batch.set(docRef, cleanData, { merge: true });
      });
      await withWriteTimeout(batch.commit(), `batch ${collectionName}`, 10000);
      chunk.forEach((item) => clearPendingOp(collectionName, String(item.id)));
    } catch (err) {
      if (isQuotaError(err) || isWriteTimeoutError(err)) {
        recordFirestoreFailure(err, collectionName);
        if (!isWriteTimeoutError(err)) {
          handleFirestoreError(err, OperationType.WRITE, collectionName);
        }
        return false;
      }
      // Fallback to sequential save for oversized batch payloads only
      for (const item of chunk) {
        const ok = await saveDocument(collectionName, item);
        if (!ok && syncStatusState.isQuotaExceeded) {
          return false;
        }
      }
    }
  }

  recordFirestoreSuccess();
  return true;
}

// Batch delete multiple documents from Firestore permanently
export async function deleteBatchDocuments(
  collectionName: string,
  ids: string[]
): Promise<boolean> {
  if (!ids || ids.length === 0) return true;
  ids.forEach((id) => queuePendingOp('delete', collectionName, String(id)));
  notifyStatusListeners();

  if (!isFirestoreAvailable() || isBrowserOffline()) {
    return false;
  }

  const CHUNK_SIZE = 100;
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    try {
      const batch = writeBatch(db);
      chunk.forEach((id) => {
        const docRef = doc(db, collectionName, String(id));
        batch.delete(docRef);
      });
      await withWriteTimeout(batch.commit(), `batch delete ${collectionName}`, 10000);
      chunk.forEach((id) => clearPendingOp(collectionName, String(id)));
    } catch (err) {
      if (isQuotaError(err) || isWriteTimeoutError(err)) {
        recordFirestoreFailure(err, collectionName);
        if (!isWriteTimeoutError(err)) {
          handleFirestoreError(err, OperationType.DELETE, collectionName);
        }
        return false;
      }
      for (const id of chunk) {
        await deleteDocument(collectionName, id);
      }
    }
  }

  recordFirestoreSuccess();
  return true;
}

// Clear all documents from a collection directly in Firestore and purge pending local ops
export async function clearEntireCollection(collectionName: string): Promise<void> {
  await pendingOpsReady;
  clearPendingOpsForCollection(collectionName);
  if (!isFirestoreAvailable()) return;
  try {
    const colRef = collection(db, collectionName);
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) {
      recordFirestoreSuccess();
      return;
    }
    const ids: string[] = [];
    snapshot.forEach((docSnap) => {
      ids.push(docSnap.id);
    });
    await deleteBatchDocuments(collectionName, ids);
  } catch (err) {
    recordFirestoreFailure(err, collectionName);
    handleFirestoreError(err, OperationType.DELETE, collectionName);
  }
}

// Fetch all documents from a Firestore collection directly from server
export async function fetchCollectionFromFirestore<T extends { id: string }>(
  collectionName: string
): Promise<T[]> {
  if (!isFirestoreAvailable()) return [];
  try {
    const colRef = collection(db, collectionName);
    const snapshot = await getDocs(colRef);
    const items: T[] = [];
    snapshot.forEach((docSnap) => {
      items.push({ id: docSnap.id, ...docSnap.data() } as T);
    });
    return applyPendingOpsToCollection<T>(collectionName, items);
  } catch (err) {
    if (isQuotaError(err)) {
      recordFirestoreFailure(err, collectionName);
    }
    handleFirestoreError(err, OperationType.LIST, collectionName);
    return [];
  }
}
