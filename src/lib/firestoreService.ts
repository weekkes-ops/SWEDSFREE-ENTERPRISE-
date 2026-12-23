import { onAuthStateChanged } from 'firebase/auth';
import { auth, authFetch } from './firebase';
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
  needsAuth?: boolean;
  signedInEmail?: string | null;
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

export const FIRESTORE_QUOTA_UPGRADE_URL = '';

const PENDING_OPS_STORAGE_KEY = 'swedsfree_pending_cloud_ops';
let pendingOpsMap: Map<string, PendingCloudOp> = new Map();
const statusListeners = new Set<(status: FirestoreSyncErrorState) => void>();

interface CollectionSubscriber {
  onData: (items: any[]) => void;
  onError?: (err: Error) => void;
}
const collectionSubscribers = new Map<string, Set<CollectionSubscriber>>();
const collectionServerCache = new Map<string, any[]>();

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
          item: entry.item ? { id: entry.item.id } : undefined,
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
  needsAuth: false,
  signedInEmail: null,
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

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isSignedIn(): boolean {
  return Boolean(auth.currentUser);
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

function recordCloudSuccess() {
  if (syncStatusState.hasError || syncStatusState.isQuotaExceeded || syncStatusState.needsAuth) {
    syncStatusState = {
      hasError: false,
      isQuotaExceeded: false,
      needsAuth: false,
      signedInEmail: auth.currentUser?.email || null,
      message: '',
      pendingCount: pendingOpsMap.size,
    };
  }
  notifyStatusListeners();
}

function recordNeedsAuth() {
  syncStatusState = {
    hasError: false,
    isQuotaExceeded: false,
    needsAuth: true,
    signedInEmail: null,
    message: 'Sign in with Google to sync records with the Cloud PostgreSQL database.',
    code: 'auth/not-signed-in',
    pendingCount: pendingOpsMap.size,
  };
  notifyStatusListeners();
}

function recordCloudFailure(error: unknown, collectionName: string) {
  const rawMsg = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string })?.code;
  if (code === 'auth/not-signed-in' || rawMsg.toLowerCase().includes('unauthorized') || rawMsg.includes('must be signed in')) {
    recordNeedsAuth();
    return;
  }

  syncStatusState = {
    hasError: true,
    isQuotaExceeded: false,
    needsAuth: false,
    signedInEmail: auth.currentUser?.email || null,
    message: `Cloud save failed (${collectionName}): ${rawMsg}`,
    code,
    lastFailedCollection: collectionName,
    lastFailedAt: new Date().toLocaleTimeString(),
    pendingCount: pendingOpsMap.size,
  };
  notifyStatusListeners();
}

function sanitizePayload<T>(data: T): T {
  if (data === null || data === undefined) return data;
  if (Array.isArray(data)) {
    return data.map(sanitizePayload) as unknown as T;
  }
  if (typeof data === 'object') {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        cleaned[key] = sanitizePayload(value);
      }
    }
    return cleaned as T;
  }
  return data;
}

export const sanitizeForFirestore = sanitizePayload;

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

function notifyCollectionSubscribers(collectionName: string) {
  const subs = collectionSubscribers.get(collectionName);
  if (!subs || subs.size === 0) return;
  const cached = collectionServerCache.get(collectionName);
  if (!cached) return;
  const merged = applyPendingOpsToCollection(collectionName, cached);
  subs.forEach((sub) => {
    try {
      sub.onData(merged);
    } catch {
      // Ignore subscriber errors
    }
  });
}

function updateServerCacheItem(collectionName: string, item: { id: string }) {
  const existing = collectionServerCache.get(collectionName);
  if (!existing) return;
  const id = String(item.id);
  const idx = existing.findIndex((entry) => entry && String(entry.id) === id);
  const next = [...existing];
  if (idx >= 0) {
    next[idx] = item;
  } else {
    next.push(item);
  }
  collectionServerCache.set(collectionName, next);
}

function removeServerCacheIds(collectionName: string, ids: string[]) {
  const existing = collectionServerCache.get(collectionName);
  if (!existing) return;
  const removeSet = new Set(ids.map(String));
  collectionServerCache.set(
    collectionName,
    existing.filter((entry) => entry && !removeSet.has(String(entry.id)))
  );
}

async function parseErrorResponse(res: Response, fallback: string): Promise<string> {
  if (res.status === 404) {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this URL';
    return `Cloud database backend not found on ${host} (HTTP 404). Static hosts like Vercel do not run server.ts or connect to Cloud SQL—open or publish the app from AI Studio for live PostgreSQL sync. Your changes are saved safely on this computer.`;
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return `Cloud database server is temporarily unavailable or restarting (HTTP ${res.status}). Your records remain safely loaded from local storage—please retry in a moment.`;
  }
  try {
    const body = await res.json();
    if (body && typeof body.error === 'string' && body.error.trim()) {
      return body.error;
    }
  } catch {
    // Ignore non-JSON body
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function refreshCollectionFromServer(collectionName: string): Promise<void> {
  if (!isSignedIn() || isBrowserOffline()) return;
  const subs = collectionSubscribers.get(collectionName);
  if (!subs || subs.size === 0) return;

  try {
    const res = await authFetch(`/api/collections/${encodeURIComponent(collectionName)}`);
    if (!res.ok) {
      if (res.status === 401) {
        recordNeedsAuth();
        return;
      }
      const msg = await parseErrorResponse(res, `Failed to load ${collectionName}`);
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        recordCloudFailure(new Error(msg), collectionName);
        return;
      }
      const err = new Error(msg);
      subs.forEach((sub) => sub.onError?.(err));
      return;
    }
    const data = await res.json();
    const items = Array.isArray(data?.items) ? data.items : [];
    collectionServerCache.set(collectionName, items);
    const merged = applyPendingOpsToCollection(collectionName, items);
    subs.forEach((sub) => sub.onData(merged));
    if (syncStatusState.hasError && !syncStatusState.isQuotaExceeded) {
      recordCloudSuccess();
    }
  } catch (err: any) {
    const code = err?.code;
    if (code === 'auth/not-signed-in') {
      recordNeedsAuth();
      return;
    }
    recordCloudFailure(err, collectionName);
    subs.forEach((sub) => sub.onError?.(err instanceof Error ? err : new Error(String(err))));
  }
}

let inFlightRefreshAll: Promise<void> | null = null;

export async function refreshAllActiveCollections(): Promise<void> {
  if (inFlightRefreshAll) return inFlightRefreshAll;
  const names = Array.from(collectionSubscribers.keys());
  if (names.length === 0) return;

  inFlightRefreshAll = (async () => {
    const BATCH_SIZE = 3;
    for (let i = 0; i < names.length; i += BATCH_SIZE) {
      const batch = names.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((name) => refreshCollectionFromServer(name)));
    }
  })().finally(() => {
    inFlightRefreshAll = null;
  });

  return inFlightRefreshAll;
}

let lastFocusRefreshAt = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    if (!isSignedIn() || isBrowserOffline()) return;
    const now = Date.now();
    if (now - lastFocusRefreshAt < 10_000) return;
    lastFocusRefreshAt = now;
    void refreshAllActiveCollections();
  });

  // Track Google Auth state and auto-sync PostgreSQL when user signs in
  onAuthStateChanged(auth, async (user) => {
    if (user) {
      syncStatusState = {
        ...syncStatusState,
        needsAuth: false,
        signedInEmail: user.email || null,
        hasError: false,
        message: '',
        pendingCount: pendingOpsMap.size,
      };
      notifyStatusListeners();

      if (!isBrowserOffline()) {
        try {
          await authFetch('/api/auth/me');
        } catch {
          // Will surface on collection requests if needed
        }
        if (pendingOpsMap.size > 0) {
          await flushPendingCloudOps();
        }
        await refreshAllActiveCollections();
      }
    } else {
      recordNeedsAuth();
    }
  });
}

export function isFirestoreAvailable(): boolean {
  return typeof fetch === 'function';
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const errMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: null,
      providerInfo: [],
    },
    operationType,
    path,
  };
  console.error('Database API Error:', JSON.stringify(errInfo));
  return errInfo;
}

export async function testConnection(): Promise<boolean> {
  if (isBrowserOffline() || typeof fetch !== 'function') {
    return false;
  }
  try {
    const res = await fetch('/api/health', { method: 'GET' });
    if (!res.ok) {
      const msg = await parseErrorResponse(res, 'Database health check failed');
      recordCloudFailure(new Error(msg), 'health');
      return false;
    }
    if (!isSignedIn()) {
      recordNeedsAuth();
      return false;
    }
    const meRes = await authFetch('/api/auth/me');
    if (meRes.ok) {
      recordCloudSuccess();
      return true;
    }
    if (meRes.status === 401) {
      recordNeedsAuth();
      return false;
    }
    const msg = await parseErrorResponse(meRes, 'Database health check failed');
    recordCloudFailure(new Error(msg), 'auth/me');
    return false;
  } catch (err) {
    recordCloudFailure(err, 'health');
    return false;
  }
}

export function subscribeToCollection<T extends { id: string }>(
  collectionName: string,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void
): () => void {
  const entry: CollectionSubscriber = { onData, onError };
  let subs = collectionSubscribers.get(collectionName);
  if (!subs) {
    subs = new Set();
    collectionSubscribers.set(collectionName, subs);
  }
  subs.add(entry);

  let cancelled = false;
  pendingOpsReady
    .catch(() => {})
    .then(async () => {
      if (cancelled) return;
      await auth.authStateReady();
      if (cancelled) return;
      if (!isSignedIn()) {
        recordNeedsAuth();
        return;
      }
      await refreshCollectionFromServer(collectionName);
    });

  return () => {
    cancelled = true;
    const current = collectionSubscribers.get(collectionName);
    if (current) {
      current.delete(entry);
      if (current.size === 0) {
        collectionSubscribers.delete(collectionName);
      }
    }
  };
}

export async function saveDocument<T extends { id: string }>(
  collectionName: string,
  item: T
): Promise<boolean> {
  const docId = String(item.id);
  const cleanData = sanitizePayload({ ...item, id: docId });

  queuePendingOp('save', collectionName, docId, cleanData);
  updateServerCacheItem(collectionName, cleanData);
  notifyCollectionSubscribers(collectionName);
  notifyStatusListeners();

  if (isBrowserOffline()) {
    return false;
  }
  if (!isSignedIn()) {
    recordNeedsAuth();
    return false;
  }

  try {
    const res = await authFetch(
      `/api/collections/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ item: cleanData }),
      }
    );
    if (!res.ok) {
      const msg = await parseErrorResponse(res, `Save failed for ${collectionName}/${docId}`);
      const err = new Error(msg);
      if (res.status === 401) {
        recordNeedsAuth();
      } else {
        recordCloudFailure(err, collectionName);
      }
      return false;
    }
    clearPendingOp(collectionName, docId);
    recordCloudSuccess();
    return true;
  } catch (err) {
    queuePendingOp('save', collectionName, docId, cleanData);
    recordCloudFailure(err, collectionName);
    return false;
  }
}

export async function patchDocument<T extends { id: string }>(
  collectionName: string,
  id: string,
  partialFields: Partial<T>,
  fullFallbackItem: T
): Promise<boolean> {
  const docId = String(id);
  const cleanFull = sanitizePayload({ ...fullFallbackItem, id: docId });
  const cleanPartial = sanitizePayload(partialFields as Record<string, any>);

  queuePendingOp('save', collectionName, docId, cleanFull);
  updateServerCacheItem(collectionName, cleanFull);
  notifyCollectionSubscribers(collectionName);
  notifyStatusListeners();

  if (isBrowserOffline()) {
    return false;
  }
  if (!isSignedIn()) {
    recordNeedsAuth();
    return false;
  }

  try {
    const res = await authFetch(
      `/api/collections/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ partial: cleanPartial, fallback: cleanFull }),
      }
    );
    if (!res.ok) {
      const msg = await parseErrorResponse(res, `Update failed for ${collectionName}/${docId}`);
      const err = new Error(msg);
      if (res.status === 401) {
        recordNeedsAuth();
      } else {
        recordCloudFailure(err, collectionName);
      }
      return false;
    }
    clearPendingOp(collectionName, docId);
    recordCloudSuccess();
    return true;
  } catch (err) {
    queuePendingOp('save', collectionName, docId, cleanFull);
    recordCloudFailure(err, collectionName);
    return false;
  }
}

export async function deleteDocument(
  collectionName: string,
  id: string
): Promise<boolean> {
  const docId = String(id);

  queuePendingOp('delete', collectionName, docId);
  removeServerCacheIds(collectionName, [docId]);
  notifyCollectionSubscribers(collectionName);
  notifyStatusListeners();

  if (isBrowserOffline()) {
    return false;
  }
  if (!isSignedIn()) {
    recordNeedsAuth();
    return false;
  }

  try {
    const res = await authFetch(
      `/api/collections/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`,
      {
        method: 'DELETE',
      }
    );
    if (!res.ok) {
      const msg = await parseErrorResponse(res, `Delete failed for ${collectionName}/${docId}`);
      const err = new Error(msg);
      if (res.status === 401) {
        recordNeedsAuth();
      } else {
        recordCloudFailure(err, collectionName);
      }
      return false;
    }
    clearPendingOp(collectionName, docId);
    recordCloudSuccess();
    return true;
  } catch (err) {
    queuePendingOp('delete', collectionName, docId);
    recordCloudFailure(err, collectionName);
    return false;
  }
}

export async function flushPendingCloudOps(): Promise<{
  flushed: number;
  failed: number;
  quotaExceeded: boolean;
  lastError?: string;
}> {
  await pendingOpsReady;
  const ops = Array.from(pendingOpsMap.values()).sort((a, b) => a.updatedAt - b.updatedAt);
  if (ops.length === 0) {
    if (isSignedIn()) {
      recordCloudSuccess();
    } else {
      recordNeedsAuth();
    }
    return { flushed: 0, failed: 0, quotaExceeded: false };
  }

  if (isBrowserOffline()) {
    return { flushed: 0, failed: ops.length, quotaExceeded: false, lastError: 'Device is offline.' };
  }
  if (!isSignedIn()) {
    recordNeedsAuth();
    return {
      flushed: 0,
      failed: ops.length,
      quotaExceeded: false,
      lastError: 'Sign in with Google to upload pending changes to PostgreSQL.',
    };
  }

  let flushed = 0;
  for (const op of ops) {
    try {
      if (op.op === 'delete') {
        const res = await authFetch(
          `/api/collections/${encodeURIComponent(op.collectionName)}/${encodeURIComponent(op.id)}`,
          { method: 'DELETE' }
        );
        if (!res.ok) {
          throw new Error(await parseErrorResponse(res, `Delete failed for ${op.collectionName}/${op.id}`));
        }
      } else if (op.item) {
        const clean = sanitizePayload({ ...op.item, id: op.id });
        const res = await authFetch(
          `/api/collections/${encodeURIComponent(op.collectionName)}/${encodeURIComponent(op.id)}`,
          {
            method: 'PUT',
            body: JSON.stringify({ item: clean }),
          }
        );
        if (!res.ok) {
          throw new Error(await parseErrorResponse(res, `Save failed for ${op.collectionName}/${op.id}`));
        }
      }
      clearPendingOp(op.collectionName, op.id);
      flushed++;
    } catch (err) {
      recordCloudFailure(err, op.collectionName);
      return {
        flushed,
        failed: pendingOpsMap.size,
        quotaExceeded: false,
        lastError: err instanceof Error ? err.message : String(err),
      };
    }
  }

  recordCloudSuccess();
  return { flushed, failed: 0, quotaExceeded: false };
}

export async function saveBatchDocuments<T extends { id: string }>(
  collectionName: string,
  items: T[]
): Promise<boolean> {
  if (!items || items.length === 0) return true;
  const sanitized = items.map((item) => sanitizePayload({ ...item, id: String(item.id) }));
  sanitized.forEach((item) => {
    queuePendingOp('save', collectionName, String(item.id), item);
    updateServerCacheItem(collectionName, item);
  });
  notifyCollectionSubscribers(collectionName);
  notifyStatusListeners();

  if (isBrowserOffline()) {
    return false;
  }
  if (!isSignedIn()) {
    recordNeedsAuth();
    return false;
  }

  const CHUNK_SIZE = 100;
  for (let i = 0; i < sanitized.length; i += CHUNK_SIZE) {
    const chunk = sanitized.slice(i, i + CHUNK_SIZE);
    try {
      const res = await authFetch(`/api/collections/${encodeURIComponent(collectionName)}`, {
        method: 'PUT',
        body: JSON.stringify({ items: chunk }),
      });
      if (!res.ok) {
        const msg = await parseErrorResponse(res, `Batch save failed for ${collectionName}`);
        const err = new Error(msg);
        if (res.status === 401) {
          recordNeedsAuth();
        } else {
          recordCloudFailure(err, collectionName);
        }
        return false;
      }
      chunk.forEach((item) => clearPendingOp(collectionName, String(item.id)));
    } catch (err) {
      recordCloudFailure(err, collectionName);
      return false;
    }
  }

  recordCloudSuccess();
  return true;
}

export async function deleteBatchDocuments(
  collectionName: string,
  ids: string[]
): Promise<boolean> {
  if (!ids || ids.length === 0) return true;
  const stringIds = ids.map(String);
  stringIds.forEach((id) => queuePendingOp('delete', collectionName, id));
  removeServerCacheIds(collectionName, stringIds);
  notifyCollectionSubscribers(collectionName);
  notifyStatusListeners();

  if (isBrowserOffline()) {
    return false;
  }
  if (!isSignedIn()) {
    recordNeedsAuth();
    return false;
  }

  try {
    const res = await authFetch(
      `/api/collections/${encodeURIComponent(collectionName)}/batch-delete`,
      {
        method: 'POST',
        body: JSON.stringify({ ids: stringIds }),
      }
    );
    if (!res.ok) {
      const msg = await parseErrorResponse(res, `Batch delete failed for ${collectionName}`);
      const err = new Error(msg);
      if (res.status === 401) {
        recordNeedsAuth();
      } else {
        recordCloudFailure(err, collectionName);
      }
      return false;
    }
    stringIds.forEach((id) => clearPendingOp(collectionName, id));
    recordCloudSuccess();
    return true;
  } catch (err) {
    recordCloudFailure(err, collectionName);
    return false;
  }
}

export async function clearEntireCollection(collectionName: string): Promise<void> {
  await pendingOpsReady;
  clearPendingOpsForCollection(collectionName);
  collectionServerCache.set(collectionName, []);
  notifyCollectionSubscribers(collectionName);

  if (isBrowserOffline()) return;
  if (!isSignedIn()) {
    recordNeedsAuth();
    return;
  }

  try {
    const res = await authFetch(`/api/collections/${encodeURIComponent(collectionName)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const msg = await parseErrorResponse(res, `Clear failed for ${collectionName}`);
      recordCloudFailure(new Error(msg), collectionName);
      return;
    }
    recordCloudSuccess();
  } catch (err) {
    recordCloudFailure(err, collectionName);
  }
}

export async function fetchCollectionFromFirestore<T extends { id: string }>(
  collectionName: string
): Promise<T[]> {
  if (isBrowserOffline()) {
    throw new Error('Device is offline.');
  }
  if (!isSignedIn()) {
    recordNeedsAuth();
    const err = new Error('Sign in with Google to restore records from PostgreSQL.');
    (err as Error & { code?: string }).code = 'auth/not-signed-in';
    throw err;
  }

  const res = await authFetch(`/api/collections/${encodeURIComponent(collectionName)}`);
  if (!res.ok) {
    if (res.status === 401) {
      recordNeedsAuth();
      throw new Error('Session expired. Please sign in with Google again.');
    }
    const msg = await parseErrorResponse(res, `Failed to load ${collectionName}`);
    recordCloudFailure(new Error(msg), collectionName);
    throw new Error(msg);
  }
  const data = await res.json();
  const items = Array.isArray(data?.items) ? (data.items as T[]) : [];
  collectionServerCache.set(collectionName, items);
  return applyPendingOpsToCollection<T>(collectionName, items);
}
