/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { doc, setDoc, deleteDoc, onSnapshot, collection, Unsubscribe, terminate } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, ensureFirebaseAuth, ACTIVE_FIRESTORE_DATABASE_ID } from './firebaseClient';
import { safeStorage } from './safeStorage';

export type SyncStatus = 'connected' | 'syncing' | 'offline' | 'error' | 'quota_exceeded';

export interface SyncState {
  status: SyncStatus;
  lastSyncTime: string | null;
  deviceId: string;
  cafeId: string;
  databaseId: string;
  isOnline: boolean;
  syncedKeysCount: number;
  cloudKeysCount: number;
  pendingDirtyCount: number;
  lastError: string | null;
  quotaExceeded: boolean;
}

const DEVICE_ID_KEY = 'cafe_device_id';
const DEFAULT_CAFE_ID = 'main_cafe_eldeeb';
const DELETED_RECORDS_KEY = 'cafe_deleted_records';
const DIRTY_PREFIX = '__dirty_';
const META_UPDATED_PREFIX = '__meta_updated_';
const QUOTA_PAUSE_UNTIL_KEY = '__firebase_quota_pause_until';
const QUOTA_PAUSE_DAY_KEY = '__firebase_quota_pause_pt_day';
const MAX_TOMBSTONES = 1000;
const TOMBSTONE_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days
const PUSH_DEBOUNCE_MS = 800;
const WRITE_TIMEOUT_MS = 8000;

// Keep individual Firestore documents small and diff per-chunk so single invoice edits only update ~140KB instead of 850KB+
const CHUNK_THRESHOLD_JSON_BYTES = 180 * 1024;
const CHUNK_TARGET_JSON_BYTES = 140 * 1024;
const MAX_SINGLE_ITEM_INLINE_IMAGE_LEN = 350 * 1024;

export const ALL_SYNC_KEYS: string[] = [
  'cafe_deleted_records',
  'cafe_categories', 'cafe_products', 'cafe_customers', 'cafe_suppliers',
  'cafe_supplier_purchases', 'cafe_supplier_payments',
  'cafe_invoices', 'cafe_invoice_items', 'cafe_open_invoices_vault', 'cafe_open_invoice_items_vault',
  'cafe_expenses', 'cafe_inventory_transactions',
  'cafe_credit_payments', 'cafe_cash_drawers', 'cafe_daily_closes', 'cafe_settings',
  'cafe_backup_logs', 'cafe_communication_logs', 'cafe_audit_logs', 'cafe_item_modifications',
  'cafe_returns_list', 'cafe_credit_adjustments', 'cafe_cash_history', 'cafe_wallet_transactions',
  'cafe_customer_notes', 'cafe_customer_visits', 'cafe_credit_transactions_system',
  'cafe_tables_system', 'cafe_employees', 'cafe_employee_transactions', 'cafe_ps_devices',
  'cafe_ps_sessions', 'cafe_daily_raw_materials', 'cafe_raw_materials', 'cafe_raw_materials_seeded',
  'cafe_raw_materials_deleted', 'cafe_inventory_batches', 'cafe_inventory_batch_logs', 'cafe_batch_consumptions',
  'cafe_auth_users', 'cafe_auth_audit_logs', 'cafe_partners', 'cafe_partner_drawings',
  'cafe_update_logs', 'cafe_shifts', 'cafe_shift_handovers', 'cafe_safe_transactions',
  'cafe_daily_shortages'
];

// Heavy log/audit keys are deferred from automatic background push on every sale to conserve Firestore daily write units
const DEFERRED_LOG_KEYS = new Set<string>([
  'cafe_audit_logs',
  'cafe_update_logs',
  'cafe_backup_logs',
  'cafe_communication_logs',
  'cafe_auth_audit_logs',
  'cafe_inventory_batch_logs',
  'cafe_batch_consumptions'
]);

const MERGEABLE_ARRAY_KEYS = new Set<string>([
  'cafe_categories', 'cafe_products', 'cafe_customers', 'cafe_suppliers',
  'cafe_supplier_purchases', 'cafe_supplier_payments',
  'cafe_invoices', 'cafe_invoice_items', 'cafe_open_invoices_vault', 'cafe_open_invoice_items_vault',
  'cafe_expenses', 'cafe_inventory_transactions',
  'cafe_credit_payments', 'cafe_cash_drawers', 'cafe_daily_closes',
  'cafe_credit_adjustments', 'cafe_cash_history', 'cafe_wallet_transactions',
  'cafe_customer_notes', 'cafe_customer_visits', 'cafe_credit_transactions_system',
  'cafe_tables_system', 'cafe_employees', 'cafe_employee_transactions', 'cafe_ps_devices',
  'cafe_ps_sessions', 'cafe_daily_raw_materials', 'cafe_raw_materials',
  'cafe_inventory_batches', 'cafe_inventory_batch_logs', 'cafe_batch_consumptions',
  'cafe_auth_users', 'cafe_partners', 'cafe_partner_drawings',
  'cafe_shifts', 'cafe_shift_handovers', 'cafe_returns_list', 'cafe_safe_transactions',
  'cafe_daily_shortages'
]);

function getDeviceId(): string {
  let devId = safeStorage.getItem(DEVICE_ID_KEY);
  if (!devId) {
    devId = 'dev_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36);
    safeStorage.setItem(DEVICE_ID_KEY, devId);
  }
  return devId;
}

function measureJsonBytes(val: any): number {
  try {
    return new Blob([JSON.stringify(val ?? null)]).size;
  } catch {
    try {
      return JSON.stringify(val ?? null).length * 2;
    } catch {
      return 0;
    }
  }
}

function isQuotaError(error: any): boolean {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error?.message || error || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('quota limit exceeded')
  );
}

function getPtDateString(date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function getNextPtMidnightMs(): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).formatToParts(new Date());
    const get = (t: string) => parseInt(parts.find(p => p.type === t)?.value || '0', 10);
    const h = get('hour') % 24;
    const m = get('minute');
    const s = get('second');
    const elapsedSecToday = h * 3600 + m * 60 + s;
    const remainingSec = Math.max(10 * 60, (24 * 3600 - elapsedSecToday) + 5 * 60);
    return Date.now() + remainingSec * 1000;
  } catch {
    return Date.now() + 12 * 60 * 60 * 1000;
  }
}

function fastContentHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${str.length}_${(h >>> 0).toString(36)}`;
}

function parseTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number' && !isNaN(val)) return val;
  if (typeof val === 'string') {
    const num = Number(val);
    if (!isNaN(num) && num > 1000000000000) return num;
    const parsed = Date.parse(val);
    return isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

function getItemTimestamp(item: any): number {
  if (!item || typeof item !== 'object') return 0;
  return Math.max(
    parseTimestampMs(item.updated_at),
    parseTimestampMs(item.closed_at),
    parseTimestampMs(item.ended_at),
    parseTimestampMs(item.created_at),
    parseTimestampMs(item.invoice_date),
    parseTimestampMs(item.opened_at),
    parseTimestampMs(item.timestamp),
    parseTimestampMs(item.date)
  );
}

function canonicalNormalize(val: any): any {
  if (val === undefined || val === null) return undefined;
  if (Array.isArray(val)) {
    return val.map(item => {
      const n = canonicalNormalize(item);
      return n === undefined ? null : n;
    });
  }
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const k of Object.keys(val).sort()) {
      const n = canonicalNormalize(val[k]);
      if (n !== undefined) {
        out[k] = n;
      }
    }
    return out;
  }
  return val;
}

function canonicalStringify(val: any): string {
  try {
    return JSON.stringify(canonicalNormalize(val)) ?? 'null';
  } catch {
    return String(val);
  }
}

function loadDeletedRecordsMap(): Record<string, number> {
  try {
    const raw = safeStorage.getItem(DELETED_RECORDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {}
  return {};
}

function pruneDeletedRecordsMap(map: Record<string, number>): Record<string, number> {
  const cutoff = Date.now() - TOMBSTONE_TTL_MS;
  const entries = Object.entries(map).filter(([, ts]) => typeof ts === 'number' && ts >= cutoff);
  if (entries.length > MAX_TOMBSTONES) {
    entries.sort((a, b) => b[1] - a[1]);
    entries.length = MAX_TOMBSTONES;
  }
  const result: Record<string, number> = {};
  for (const [k, v] of entries) {
    result[k] = v;
  }
  return result;
}

function sanitizeArrayForFirestore(key: string, arr: any[]): any[] {
  return arr.map((item) => {
    if (!item || typeof item !== 'object') return item;
    let copy = item;
    if (key === 'cafe_invoices') {
      if (copy.receiptImageUrl !== undefined && copy.receipt_image_url && copy.receiptImageUrl === copy.receipt_image_url) {
        copy = { ...copy };
        delete copy.receiptImageUrl;
      }
      if (typeof copy.receipt_image_url === 'string' && copy.receipt_image_url.length > MAX_SINGLE_ITEM_INLINE_IMAGE_LEN) {
        copy = copy === item ? { ...copy } : copy;
        copy.receipt_image_url = '';
      }
      if (typeof copy.receiptImageUrl === 'string' && copy.receiptImageUrl.length > MAX_SINGLE_ITEM_INLINE_IMAGE_LEN) {
        copy = copy === item ? { ...copy } : copy;
        delete copy.receiptImageUrl;
      }
    } else if (key === 'cafe_products') {
      if (typeof copy.image === 'string' && copy.image.startsWith('data:image/') && copy.image.length > MAX_SINGLE_ITEM_INLINE_IMAGE_LEN) {
        copy = { ...copy, image: '☕' };
      }
    }
    return copy;
  });
}

function splitArrayIntoChunks(items: any[]): any[][] {
  const chunks: any[][] = [];
  let currentChunk: any[] = [];
  let currentBytes = 2; // []

  for (const item of items) {
    const itemBytes = measureJsonBytes(item) + 1;
    if (currentChunk.length > 0 && currentBytes + itemBytes > CHUNK_TARGET_JSON_BYTES) {
      chunks.push(currentChunk);
      currentChunk = [item];
      currentBytes = 2 + itemBytes;
    } else {
      currentChunk.push(item);
      currentBytes += itemBytes;
    }
  }
  if (currentChunk.length > 0 || chunks.length === 0) {
    chunks.push(currentChunk);
  }
  return chunks;
}

class FirebaseSyncService {
  private deviceId: string = getDeviceId();
  private cafeId: string = DEFAULT_CAFE_ID;
  private status: SyncStatus = 'offline';
  private lastSyncTime: string | null = null;
  private lastError: string | null = null;
  private quotaPausedUntil: number = 0;
  private retryDelayMs: number = 60000;
  private nextRetryAt: number = 0;
  private listeners: ((state: SyncState) => void)[] = [];
  private unsubscribeSnapshot: Unsubscribe | null = null;
  private isProcessingRemoteChange: boolean = false;
  private isTerminated: boolean = false;
  private hasReceivedInitialSnapshot: boolean = false;
  private cloudTimestamps: Map<string, number> = new Map();
  private cloudChunkCounts: Map<string, number> = new Map();
  private cloudJsonSnapshots: Map<string, string> = new Map();
  private cloudChunkJsonSnapshots: Map<string, string> = new Map();
  private cloudChunkHashes: Map<string, string> = new Map();
  private activePushes: Map<string, Promise<void>> = new Map();
  private debounceTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private pendingPromises: Map<string, { promise: Promise<void>; resolvers: Array<() => void> }> = new Map();

  constructor() {
    this.init();
  }

  private init() {
    if (typeof window === 'undefined') return;

    try {
      const savedPause = parseInt(safeStorage.getItem(QUOTA_PAUSE_UNTIL_KEY) || '0', 10);
      const savedPtDay = safeStorage.getItem(QUOTA_PAUSE_DAY_KEY) || '';
      const currentPtDay = getPtDateString();
      if (savedPause > Date.now() || (savedPtDay && savedPtDay === currentPtDay)) {
        const nextReset = Math.max(savedPause, getNextPtMidnightMs());
        this.quotaPausedUntil = nextReset;
        safeStorage.setItem(QUOTA_PAUSE_UNTIL_KEY, String(nextReset));
        safeStorage.setItem(QUOTA_PAUSE_DAY_KEY, currentPtDay);
        this.lastError = 'تم استهلاك حد الكتابة اليومي المجاني في Firestore (يُعاد تفعيله تلقائياً بعد منتصف ليل بتوقيت الخادم)';
      } else if (savedPtDay && savedPtDay !== currentPtDay) {
        safeStorage.removeItem(QUOTA_PAUSE_UNTIL_KEY);
        safeStorage.removeItem(QUOTA_PAUSE_DAY_KEY);
      }
    } catch {}

    this.updateCafeIdFromSettings();

    console.log('[FIREBASE DIAGNOSTICS] Firebase projectId:', (db.app.options as any).projectId);
    console.log('[FIREBASE DIAGNOSTICS] Firestore databaseId:', ACTIVE_FIRESTORE_DATABASE_ID);
    console.log('[FIREBASE DIAGNOSTICS] Actual cafeId:', this.cafeId);
    console.log(`[FIREBASE DIAGNOSTICS] Firestore Collection Path: cafes/${this.cafeId}/sync_store`);

    this.status = !navigator.onLine ? 'offline' : (this.isQuotaPaused() ? 'quota_exceeded' : 'connected');
    window.addEventListener('online', () => this.handleOnline());
    window.addEventListener('offline', () => this.handleOffline());
    window.addEventListener('focus', () => this.handleForeground());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.handleForeground();
      } else if (document.visibilityState === 'hidden' && !this.isQuotaPaused() && !this.isTerminated) {
        this.flushPendingPushes().catch(() => {});
      }
    });
    window.addEventListener('pagehide', () => {
      if (!this.isQuotaPaused() && !this.isTerminated) this.flushPendingPushes().catch(() => {});
    });
    window.addEventListener('beforeunload', () => {
      if (!this.isQuotaPaused() && !this.isTerminated) this.flushPendingPushes().catch(() => {});
    });

    if (!this.isQuotaPaused()) {
      this.startListening();
    }

    // Gentle retry timer (60s check, respects quota pause, termination & exponential backoff)
    setInterval(() => {
      const now = Date.now();
      if (
        typeof navigator !== 'undefined' &&
        navigator.onLine &&
        !this.isQuotaPaused() &&
        !this.isTerminated &&
        now >= this.nextRetryAt &&
        this.hasPendingDirtyKeys() &&
        this.activePushes.size === 0 &&
        this.debounceTimers.size === 0
      ) {
        this.syncAllLocalToCloud().catch(() => {});
      }
    }, 60000);
  }

  private isQuotaPaused(): boolean {
    if (this.quotaPausedUntil > Date.now()) {
      return true;
    }
    if (this.quotaPausedUntil > 0 && this.quotaPausedUntil <= Date.now()) {
      this.quotaPausedUntil = 0;
      safeStorage.removeItem(QUOTA_PAUSE_UNTIL_KEY);
      safeStorage.removeItem(QUOTA_PAUSE_DAY_KEY);
    }
    return false;
  }

  private tripQuotaCircuitBreaker(message?: string) {
    if (this.isTerminated) return;
    this.isTerminated = true;
    this.quotaPausedUntil = getNextPtMidnightMs();
    safeStorage.setItem(QUOTA_PAUSE_UNTIL_KEY, String(this.quotaPausedUntil));
    safeStorage.setItem(QUOTA_PAUSE_DAY_KEY, getPtDateString());
    this.status = 'quota_exceeded';
    this.lastError = message || 'تم بلوغ الحد اليومي لعمليات الكتابة المجانية في Firestore. يتم الحفظ محلياً بأمان وسيُعاد التفعيل تلقائياً عند تجديد الحصة.';

    for (const [k, timer] of this.debounceTimers.entries()) {
      clearTimeout(timer);
      this.debounceTimers.delete(k);
      this.resolvePending(k);
    }
    if (this.unsubscribeSnapshot) {
      try { this.unsubscribeSnapshot(); } catch {}
      this.unsubscribeSnapshot = null;
    }
    terminate(db).catch(() => {});
    this.notifyState();
  }

  private async writeWithQuotaGuard<T>(writePromise: Promise<T>, label: string): Promise<T> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        writePromise,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new Error(`FIRESTORE_WRITE_STALLED:${label}`));
          }, WRITE_TIMEOUT_MS);
        })
      ]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  private handleForeground() {
    if (navigator.onLine) {
      if (this.isQuotaPaused() || this.isTerminated) {
        this.status = 'quota_exceeded';
        this.notifyState();
        return;
      }
      this.status = 'connected';
      if (!this.unsubscribeSnapshot) {
        this.startListening();
      }
      if (this.hasPendingDirtyKeys() && Date.now() >= this.nextRetryAt) {
        this.syncAllLocalToCloud().catch(() => {});
      }
      this.notifyState();
    }
  }

  public updateCafeIdFromSettings() {
    this.cafeId = DEFAULT_CAFE_ID;
  }

  private handleOnline() {
    if (this.isQuotaPaused() || this.isTerminated) {
      this.status = 'quota_exceeded';
      this.notifyState();
      return;
    }
    this.status = 'connected';
    this.notifyState();
    if (!this.unsubscribeSnapshot) {
      this.startListening();
    }
    this.syncAllLocalToCloud().catch(() => {});
  }

  private handleOffline() {
    this.status = 'offline';
    this.notifyState();
    if (this.unsubscribeSnapshot) {
      this.unsubscribeSnapshot();
      this.unsubscribeSnapshot = null;
    }
  }

  public subscribe(callback: (state: SyncState) => void): () => void {
    this.listeners.push(callback);
    callback(this.getState());
    return () => {
      this.listeners = this.listeners.filter(l => l !== callback);
    };
  }

  private getPendingDirtyCount(): number {
    let count = 0;
    for (const key of ALL_SYNC_KEYS) {
      if (safeStorage.getItem(`${DIRTY_PREFIX}${key}`)) {
        count++;
      }
    }
    return count;
  }

  public hasPendingDirtyKeys(): boolean {
    return this.getPendingDirtyCount() > 0 || this.debounceTimers.size > 0;
  }

  public getState(): SyncState {
    const quotaExceeded = this.isQuotaPaused();
    return {
      status: quotaExceeded ? 'quota_exceeded' : this.status,
      lastSyncTime: this.lastSyncTime,
      deviceId: this.deviceId,
      cafeId: this.cafeId,
      databaseId: ACTIVE_FIRESTORE_DATABASE_ID,
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      syncedKeysCount: ALL_SYNC_KEYS.length,
      cloudKeysCount: this.cloudTimestamps.size,
      pendingDirtyCount: this.getPendingDirtyCount(),
      lastError: this.lastError,
      quotaExceeded
    };
  }

  private notifyState() {
    const state = this.getState();
    this.listeners.forEach(cb => cb(state));
  }

  /**
   * Mark restored/imported keys as dirty and updated so they push cleanly to Firestore
   */
  public markKeysDirtyForUpload(keys: string[], timestamp = Date.now()): void {
    for (const key of keys) {
      if (!key) continue;
      if (safeStorage.getItem(key) !== null) {
        safeStorage.setItem(`${META_UPDATED_PREFIX}${key}`, String(timestamp));
        safeStorage.setItem(`${DIRTY_PREFIX}${key}`, String(timestamp));
      }
    }
    this.notifyState();
  }

  /**
   * Record deleted ID(s) in tombstone store so remote snapshots never resurrect deleted records
   */
  public recordDeletion(collectionKey: string, id: string): void {
    if (!collectionKey || !id) return;
    this.recordDeletions(collectionKey, [id]);
  }

  public recordDeletions(collectionKey: string, ids: string[]): void {
    if (!collectionKey || !ids || ids.length === 0) return;
    const now = Date.now();
    const map = loadDeletedRecordsMap();
    for (const id of ids) {
      if (id) {
        map[`${collectionKey}::${id}`] = now;
      }
    }
    const pruned = pruneDeletedRecordsMap(map);
    safeStorage.setItem(DELETED_RECORDS_KEY, JSON.stringify(pruned));
    this.pushKeyToCloud(DELETED_RECORDS_KEY, pruned).catch(() => {});
  }

  /**
   * Merge two ID-based arrays without wiping out newly added local or remote items
   */
  private mergeCollectionArrays(
    key: string,
    localArr: any[],
    remoteArr: any[],
    deletedMap: Record<string, number>,
    localUpdatedAt: number,
    remoteUpdatedAt: number,
    localIsDirty: boolean
  ): { merged: any[]; changedLocal: boolean; needsPushBack: boolean } {
    const byId = new Map<string, { item: any; ts: number; source: 'local' | 'remote' }>();
    const unkeyedLocal: any[] = [];
    const unkeyedRemote: any[] = [];

    for (const item of localArr) {
      if (!item || typeof item !== 'object' || !item.id) {
        if (item !== undefined && item !== null) unkeyedLocal.push(item);
        continue;
      }
      const id = String(item.id);
      const itemTs = getItemTimestamp(item);
      const delTs = deletedMap[`${key}::${id}`] || 0;
      if (delTs > 0 && delTs >= itemTs) {
        continue;
      }
      const existing = byId.get(id);
      if (!existing || itemTs >= existing.ts) {
        byId.set(id, { item, ts: itemTs, source: 'local' });
      }
    }

    for (const item of remoteArr) {
      if (!item || typeof item !== 'object' || !item.id) {
        if (item !== undefined && item !== null) unkeyedRemote.push(item);
        continue;
      }
      const id = String(item.id);
      const itemTs = getItemTimestamp(item);
      const delTs = deletedMap[`${key}::${id}`] || 0;
      if (delTs > 0 && delTs >= itemTs) {
        byId.delete(id);
        continue;
      }

      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, { item, ts: itemTs, source: 'remote' });
      } else {
        if (itemTs > existing.ts) {
          byId.set(id, { item, ts: itemTs, source: 'remote' });
        } else if (itemTs === existing.ts) {
          if (!localIsDirty && remoteUpdatedAt >= localUpdatedAt) {
            byId.set(id, { item, ts: itemTs, source: 'remote' });
          }
        }
      }
    }

    let merged: any[];
    if (byId.size > 0 || (unkeyedLocal.length === 0 && unkeyedRemote.length === 0)) {
      merged = Array.from(byId.values()).map(v => v.item);
      if (unkeyedLocal.length > 0 || unkeyedRemote.length > 0) {
        merged = [...merged, ...(remoteUpdatedAt >= localUpdatedAt && !localIsDirty ? unkeyedRemote : unkeyedLocal)];
      }
    } else {
      merged = remoteUpdatedAt >= localUpdatedAt && !localIsDirty ? remoteArr : localArr;
    }

    const remoteIds = new Set<string>();
    const remoteById = new Map<string, any>();
    for (const r of remoteArr) {
      if (r && typeof r === 'object' && r.id) {
        const id = String(r.id);
        remoteIds.add(id);
        remoteById.set(id, r);
      }
    }

    const changedLocal = canonicalStringify(merged) !== canonicalStringify(localArr);

    let needsPushBack = false;
    if (localIsDirty) {
      needsPushBack = canonicalStringify(merged) !== canonicalStringify(remoteArr);
    } else {
      for (const item of merged) {
        if (!item || typeof item !== 'object' || !item.id) continue;
        const id = String(item.id);
        if (!remoteIds.has(id)) {
          needsPushBack = true;
          break;
        }
        const rem = remoteById.get(id);
        if (getItemTimestamp(item) > getItemTimestamp(rem)) {
          needsPushBack = true;
          break;
        }
      }
    }

    return { merged, changedLocal, needsPushBack };
  }

  private resolveSnapshotDocData(
    key: string,
    allDocsById: Map<string, any>
  ): { ready: boolean; data: any; updatedAt: number; deviceId?: string } {
    const manifest = allDocsById.get(key);
    if (!manifest) {
      return { ready: false, data: undefined, updatedAt: 0 };
    }

    if (manifest.chunked === true && typeof manifest.chunkCount === 'number' && manifest.chunkCount > 0) {
      const assembled: any[] = [];
      const expectedHashes: string[] | null = Array.isArray(manifest.chunkHashes) ? manifest.chunkHashes : null;
      for (let i = 0; i < manifest.chunkCount; i++) {
        const chunkId = `${key}__chunk_${i}`;
        const chunkDoc = allDocsById.get(chunkId);
        if (!chunkDoc || !Array.isArray(chunkDoc.data)) {
          return { ready: false, data: undefined, updatedAt: manifest.updatedAt || 0 };
        }
        if (expectedHashes) {
          if (chunkDoc.chunkHash !== expectedHashes[i]) {
            return { ready: false, data: undefined, updatedAt: manifest.updatedAt || 0 };
          }
        } else if (manifest.batchId && chunkDoc.batchId !== manifest.batchId) {
          return { ready: false, data: undefined, updatedAt: manifest.updatedAt || 0 };
        }
        try {
          const chunkJson = JSON.stringify(chunkDoc.data);
          this.cloudChunkJsonSnapshots.set(chunkId, chunkJson);
          this.cloudChunkHashes.set(chunkId, chunkDoc.chunkHash || fastContentHash(chunkJson));
        } catch {}
        assembled.push(...chunkDoc.data);
      }
      this.cloudChunkCounts.set(key, manifest.chunkCount);
      return {
        ready: true,
        data: assembled,
        updatedAt: manifest.updatedAt || 0,
        deviceId: manifest.deviceId
      };
    }

    this.cloudChunkCounts.set(key, 0);
    return {
      ready: true,
      data: manifest.data,
      updatedAt: manifest.updatedAt || 0,
      deviceId: manifest.deviceId
    };
  }

  /**
   * Listen to real-time changes from Firestore for this cafe
   */
  public startListening() {
    if (this.isQuotaPaused() || this.isTerminated) {
      this.status = 'quota_exceeded';
      this.notifyState();
      return;
    }

    if (this.unsubscribeSnapshot) {
      return; // Listener is already active; avoid recreating target IDs
    }

    ensureFirebaseAuth().catch(() => {});

    this.updateCafeIdFromSettings();
    const storePath = `cafes/${this.cafeId}/sync_store`;
    const projectId = (db.app.options as any)?.projectId || 'cafe-eldeeb-pos';

    console.log('CASHIER LISTENER', projectId, ACTIVE_FIRESTORE_DATABASE_ID, this.cafeId, storePath);
    const storeRef = collection(db, 'cafes', this.cafeId, 'sync_store');

    this.unsubscribeSnapshot = onSnapshot(
      storeRef,
      (snapshot) => {
        this.status = this.isQuotaPaused() ? 'quota_exceeded' : 'syncing';
        this.notifyState();

        let updatedAny = false;
        const updatedKeys: string[] = [];

        const allDocsById = new Map<string, any>();
        snapshot.docs.forEach(d => {
          allDocsById.set(d.id, d.data());
        });

        // Track every key currently stored in Firestore
        allDocsById.forEach((docData, docId) => {
          if (docData && docData.key && !docId.includes('__chunk_')) {
            this.cloudTimestamps.set(docData.key, docData.updatedAt || 0);
          }
        });

        const changes = snapshot.docChanges().filter(c => c.type !== 'removed');
        const changedKeys = new Set<string>();
        changes.forEach(change => {
          const d = change.doc.data();
          if (d?.key && !change.doc.id.includes('__chunk_')) {
            changedKeys.add(d.key);
          } else if (d?.parentKey) {
            changedKeys.add(d.parentKey);
          }
        });

        // 1. Process tombstones FIRST
        if (changedKeys.has(DELETED_RECORDS_KEY)) {
          const resolvedDel = this.resolveSnapshotDocData(DELETED_RECORDS_KEY, allDocsById);
          if (resolvedDel.ready) {
            const remoteDel = resolvedDel.data;
            const remoteDelUpdatedAt = resolvedDel.updatedAt;
            this.cloudTimestamps.set(DELETED_RECORDS_KEY, remoteDelUpdatedAt);
            try {
              this.cloudJsonSnapshots.set(DELETED_RECORDS_KEY, JSON.stringify(remoteDel));
            } catch {}

            if (remoteDel && typeof remoteDel === 'object' && !Array.isArray(remoteDel)) {
              const localDel = loadDeletedRecordsMap();
              const mergedDel: Record<string, number> = { ...localDel };
              let localNeedsUpdate = false;
              let remoteNeedsUpdate = false;

              for (const [k, ts] of Object.entries(remoteDel)) {
                const numTs = typeof ts === 'number' ? ts : 0;
                if (!mergedDel[k] || numTs > mergedDel[k]) {
                  mergedDel[k] = numTs;
                  localNeedsUpdate = true;
                }
              }
              for (const [k, ts] of Object.entries(localDel)) {
                const remTs = typeof (remoteDel as any)[k] === 'number' ? (remoteDel as any)[k] : 0;
                if (ts > remTs) {
                  remoteNeedsUpdate = true;
                }
              }

              const prunedDel = pruneDeletedRecordsMap(mergedDel);
              if (localNeedsUpdate) {
                safeStorage.setItem(DELETED_RECORDS_KEY, JSON.stringify(prunedDel));
                safeStorage.setItem(`${META_UPDATED_PREFIX}${DELETED_RECORDS_KEY}`, String(Math.max(
                  parseInt(safeStorage.getItem(`${META_UPDATED_PREFIX}${DELETED_RECORDS_KEY}`) || '0', 10),
                  remoteDelUpdatedAt
                )));
              }
              const localDelIsDirty = Boolean(safeStorage.getItem(`${DIRTY_PREFIX}${DELETED_RECORDS_KEY}`));
              if (remoteNeedsUpdate && localDelIsDirty && navigator.onLine && !this.isQuotaPaused() && !this.isTerminated) {
                this.pushKeyToCloud(DELETED_RECORDS_KEY, prunedDel).catch(() => {});
              }
            }
          }
        }

        const currentDeletedMap = loadDeletedRecordsMap();

        // 2. Process all other collection/document changes
        changedKeys.forEach((key) => {
          if (key === DELETED_RECORDS_KEY) return;

          const resolved = this.resolveSnapshotDocData(key, allDocsById);
          if (!resolved.ready) {
            return;
          }

          const remoteData = resolved.data;
          const remoteUpdatedAt = resolved.updatedAt;
          this.cloudTimestamps.set(key, remoteUpdatedAt);
          try {
            this.cloudJsonSnapshots.set(key, JSON.stringify(remoteData));
          } catch {}

          const localMetaKey = `${META_UPDATED_PREFIX}${key}`;
          const localUpdatedAt = parseInt(safeStorage.getItem(localMetaKey) || '0', 10);
          const localIsDirty = Boolean(safeStorage.getItem(`${DIRTY_PREFIX}${key}`));
          const localVal = safeStorage.getItem(key);

          // Ignore our own echoed writes when local state is clean and up to date
          if (resolved.deviceId === this.deviceId && !localIsDirty && remoteUpdatedAt >= localUpdatedAt) {
            safeStorage.setItem(localMetaKey, String(remoteUpdatedAt));
            return;
          }

          if (MERGEABLE_ARRAY_KEYS.has(key) && Array.isArray(remoteData)) {
            let localArr: any[] = [];
            let hasValidLocalArr = false;
            if (localVal) {
              try {
                const parsed = JSON.parse(localVal);
                if (Array.isArray(parsed)) {
                  localArr = parsed;
                  hasValidLocalArr = true;
                }
              } catch {}
            }

            if (!hasValidLocalArr) {
              const filteredRemote = remoteData.filter(item => {
                if (!item || typeof item !== 'object' || !item.id) return true;
                const delTs = currentDeletedMap[`${key}::${item.id}`] || 0;
                return !(delTs > 0 && delTs >= getItemTimestamp(item));
              });
              this.isProcessingRemoteChange = true;
              try {
                safeStorage.setItem(key, JSON.stringify(filteredRemote));
                safeStorage.setItem(localMetaKey, String(remoteUpdatedAt));
                updatedAny = true;
                updatedKeys.push(key);
              } finally {
                this.isProcessingRemoteChange = false;
              }
              return;
            }

            const { merged, changedLocal, needsPushBack } = this.mergeCollectionArrays(
              key,
              localArr,
              remoteData,
              currentDeletedMap,
              localUpdatedAt,
              remoteUpdatedAt,
              localIsDirty
            );

            if (changedLocal) {
              this.isProcessingRemoteChange = true;
              try {
                safeStorage.setItem(key, JSON.stringify(merged));
                const nextTs = Math.max(localUpdatedAt, remoteUpdatedAt);
                safeStorage.setItem(localMetaKey, String(nextTs));
                updatedAny = true;
                updatedKeys.push(key);
              } catch (err) {
                console.error(`Error applying merged remote sync for key ${key}:`, err);
              } finally {
                this.isProcessingRemoteChange = false;
              }
            } else if (!localIsDirty && remoteUpdatedAt > localUpdatedAt) {
              safeStorage.setItem(localMetaKey, String(remoteUpdatedAt));
            }

            if (localIsDirty && navigator.onLine && !this.isQuotaPaused() && !this.isTerminated) {
              this.pushKeyToCloud(key, merged).catch(() => {});
            } else if (localIsDirty && !needsPushBack && !changedLocal) {
              safeStorage.removeItem(`${DIRTY_PREFIX}${key}`);
            }
            return;
          }

          // Non-array or object keys
          const shouldAcceptRemote =
            !localIsDirty && (
              remoteUpdatedAt > localUpdatedAt ||
              localUpdatedAt === 0 ||
              !localVal ||
              (remoteUpdatedAt === localUpdatedAt && remoteData !== null && remoteData !== undefined)
            );

          if (shouldAcceptRemote) {
            this.isProcessingRemoteChange = true;
            try {
              if (key === 'cafe_settings') {
                const existingLocalStr = safeStorage.getItem('cafe_settings');
                let existingLocal: any = null;
                try { existingLocal = existingLocalStr ? JSON.parse(existingLocalStr) : null; } catch {}

                const isLocallyComplete = Boolean(
                  (existingLocal && (existingLocal.is_setup_completed === true || (existingLocal.cafe_name && existingLocal.cafe_name.trim().length > 0))) ||
                  safeStorage.getItem('cafe_setup_completed') === 'true'
                );

                const isRemoteComplete = Boolean(
                  remoteData &&
                  (remoteData.is_setup_completed === true || (remoteData.cafe_name && remoteData.cafe_name.trim().length > 0))
                );

                if (isLocallyComplete) {
                  safeStorage.setItem('cafe_setup_completed', 'true');
                  if (!isRemoteComplete && !this.isQuotaPaused()) {
                    const repairedLocal = {
                      ...(existingLocal || {}),
                      is_setup_completed: true
                    };
                    safeStorage.setItem('cafe_settings', JSON.stringify(repairedLocal));
                    safeStorage.setItem(localMetaKey, String(Date.now()));
                    this.pushKeyToCloud('cafe_settings', repairedLocal).catch(() => {});
                    return;
                  }
                } else if (isRemoteComplete) {
                  safeStorage.setItem('cafe_setup_completed', 'true');
                }
              }

              if (remoteData === null || remoteData === undefined) {
                safeStorage.removeItem(key);
              } else {
                safeStorage.setItem(key, JSON.stringify(remoteData));
              }
              safeStorage.setItem(localMetaKey, String(remoteUpdatedAt));
              updatedAny = true;
              updatedKeys.push(key);
            } catch (err) {
              console.error(`Error applying remote sync for key ${key}:`, err);
            } finally {
              this.isProcessingRemoteChange = false;
            }
          } else if (localIsDirty && localVal && !this.isQuotaPaused() && !this.isTerminated) {
            try {
              const parsed = JSON.parse(localVal);
              this.pushKeyToCloud(key, parsed).catch(() => {});
            } catch {}
          }
        });

        this.hasReceivedInitialSnapshot = true;

        this.lastSyncTime = new Date().toLocaleTimeString('ar-EG', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        });
        this.status = this.isQuotaPaused() ? 'quota_exceeded' : (navigator.onLine ? 'connected' : 'offline');
        this.notifyState();

        if (updatedAny && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('cafe_db_synced_remote', { detail: { updatedKeys } }));
          window.dispatchEvent(new CustomEvent('open_invoices_updated'));
          window.dispatchEvent(new CustomEvent('storage'));
        }
      },
      (error: any) => {
        if (isQuotaError(error)) {
          this.tripQuotaCircuitBreaker();
          return;
        }
        if (String(error?.message || '').includes('Target ID already exists')) {
          console.warn('[Firestore Sync] Duplicate listener target detected, keeping local state.');
          this.unsubscribeSnapshot = null;
          this.status = navigator.onLine ? 'connected' : 'offline';
          this.notifyState();
          return;
        }
        const isNetworkErr = error?.code === 'unavailable' || error?.message?.includes('offline') || error?.message?.includes('network-request-failed');
        if (isNetworkErr) {
          console.warn('[Firestore Sync] Network unavailable or offline, maintaining offline sync state.');
          this.status = 'offline';
        } else {
          console.error('Firestore sync error:', error);
          handleFirestoreError(error, OperationType.LIST, `cafes/${this.cafeId}/sync_store`);
          this.lastError = error?.message || String(error);
          this.status = 'error';
        }
        this.notifyState();
      }
    );
  }

  /**
   * Queue a debounced/coalesced push for a key.
   * Skips redundant writes if the data matches the last known cloud snapshot, and skips deferred logs during routine sales.
   */
  public pushKeyToCloud(key: string, data: any): Promise<void> {
    if (this.isProcessingRemoteChange) {
      return Promise.resolve();
    }

    // Fast equality check against what is already in Firestore to prevent unnecessary write units
    try {
      const sanitized = Array.isArray(data) ? sanitizeArrayForFirestore(key, data) : data;
      const serialized = JSON.stringify(sanitized);
      const knownCloud = this.cloudJsonSnapshots.get(key);
      if (knownCloud && knownCloud === serialized) {
        safeStorage.removeItem(`${DIRTY_PREFIX}${key}`);
        return Promise.resolve();
      }
    } catch {}

    const now = Date.now();
    safeStorage.setItem(`${META_UPDATED_PREFIX}${key}`, String(now));
    safeStorage.setItem(`${DIRTY_PREFIX}${key}`, String(now));
    this.notifyState();

    // If quota is exhausted or SDK terminated, keep dirty flag locally and do NOT schedule Firestore writes
    if (this.isQuotaPaused() || this.isTerminated) {
      this.status = 'quota_exceeded';
      this.notifyState();
      return Promise.resolve();
    }

    // Do not immediately fire Firestore writes for bulky low-priority log tables on every POS sale
    if (DEFERRED_LOG_KEYS.has(key)) {
      return Promise.resolve();
    }

    const existingTimer = this.debounceTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    let pendingEntry = this.pendingPromises.get(key);
    if (!pendingEntry) {
      const resolvers: Array<() => void> = [];
      const promise = new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      pendingEntry = { promise, resolvers };
      this.pendingPromises.set(key, pendingEntry);
    }

    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      this.executePushFromStorage(key);
    }, PUSH_DEBOUNCE_MS);

    this.debounceTimers.set(key, timer);
    return pendingEntry.promise;
  }

  /**
   * Immediately execute all pending debounced writes without waiting for the debounce window
   */
  public async flushPendingPushes(): Promise<void> {
    if (this.isQuotaPaused() || this.isTerminated) return;
    const keysToFlush = Array.from(this.debounceTimers.keys());
    const promises: Promise<void>[] = [];

    for (const key of keysToFlush) {
      const timer = this.debounceTimers.get(key);
      if (timer) {
        clearTimeout(timer);
        this.debounceTimers.delete(key);
      }
      const pending = this.pendingPromises.get(key);
      if (pending) {
        promises.push(pending.promise);
      }
      this.executePushFromStorage(key);
    }

    for (const p of this.activePushes.values()) {
      promises.push(p);
    }

    if (promises.length > 0) {
      await Promise.allSettled(promises);
    }
  }

  private resolvePending(key: string) {
    const pendingEntry = this.pendingPromises.get(key);
    if (pendingEntry) {
      this.pendingPromises.delete(key);
      pendingEntry.resolvers.forEach(r => r());
    }
  }

  private async executePushFromStorage(key: string): Promise<void> {
    if (this.isQuotaPaused() || this.isTerminated) {
      this.status = 'quota_exceeded';
      this.notifyState();
      this.resolvePending(key);
      return;
    }

    const cafeId = DEFAULT_CAFE_ID;
    this.cafeId = cafeId;
    const docPath = `cafes/${cafeId}/sync_store/${key}`;

    const existingPush = this.activePushes.get(key);
    if (existingPush) {
      try {
        await existingPush;
      } catch {}
    }

    let pushResolver: () => void = () => {};
    const pushPromise = new Promise<void>((resolve) => {
      pushResolver = resolve;
    });
    this.activePushes.set(key, pushPromise);

    try {
      ensureFirebaseAuth().catch(() => {});

      if (!navigator.onLine) {
        this.status = 'offline';
        this.notifyState();
        this.resolvePending(key);
        return;
      }

      const dirtyStampAtStart = safeStorage.getItem(`${DIRTY_PREFIX}${key}`) || String(Date.now());
      const rawStored = safeStorage.getItem(key);
      let latestData: any = null;
      if (rawStored !== null) {
        try {
          latestData = JSON.parse(rawStored);
        } catch {
          latestData = rawStored;
        }
      }

      let sanitizedData: any = null;
      if (latestData !== undefined && latestData !== null) {
        try {
          sanitizedData = JSON.parse(JSON.stringify(latestData));
        } catch {
          sanitizedData = latestData;
        }
      }

      if (Array.isArray(sanitizedData)) {
        sanitizedData = sanitizeArrayForFirestore(key, sanitizedData);
      }

      // Skip write if sanitized content matches what Firestore already holds
      let serializedPayload = '';
      try {
        serializedPayload = JSON.stringify(sanitizedData);
        if (this.cloudJsonSnapshots.get(key) === serializedPayload) {
          safeStorage.removeItem(`${DIRTY_PREFIX}${key}`);
          this.resolvePending(key);
          return;
        }
      } catch {}

      this.status = 'syncing';
      this.notifyState();

      const writeTimestamp = Math.max(
        parseInt(safeStorage.getItem(`${META_UPDATED_PREFIX}${key}`) || '0', 10),
        Date.now()
      );
      safeStorage.setItem(`${META_UPDATED_PREFIX}${key}`, String(writeTimestamp));

      const payloadSizeBytes = measureJsonBytes(sanitizedData);
      const docRef = doc(db, 'cafes', cafeId, 'sync_store', key);

      if (Array.isArray(sanitizedData) && payloadSizeBytes > CHUNK_THRESHOLD_JSON_BYTES) {
        const chunks = splitArrayIntoChunks(sanitizedData);
        const batchId = `${writeTimestamp}_${Math.random().toString(36).substring(2, 7)}`;
        const chunkHashes: string[] = [];
        const chunkWrites: Promise<void>[] = [];
        const pendingChunkMeta: Array<{ chunkId: string; chunkJson: string; chunkHash: string }> = [];

        chunks.forEach((chunkArr, idx) => {
          const chunkId = `${key}__chunk_${idx}`;
          const chunkJson = JSON.stringify(chunkArr);
          const chunkHash = fastContentHash(chunkJson);
          chunkHashes.push(chunkHash);

          const unchangedOnCloud =
            this.cloudChunkJsonSnapshots.get(chunkId) === chunkJson &&
            this.cloudChunkHashes.get(chunkId) === chunkHash;

          if (!unchangedOnCloud) {
            pendingChunkMeta.push({ chunkId, chunkJson, chunkHash });
            const chunkRef = doc(db, 'cafes', cafeId, 'sync_store', chunkId);
            chunkWrites.push(
              setDoc(chunkRef, {
                parentKey: key,
                chunkIndex: idx,
                chunkCount: chunks.length,
                chunkHash,
                batchId,
                data: chunkArr,
                updatedAt: writeTimestamp,
                deviceId: this.deviceId,
                cafeId
              })
            );
          }
        });

        if (chunkWrites.length > 0) {
          await this.writeWithQuotaGuard(Promise.all(chunkWrites), `${key}__chunks`);
          for (const m of pendingChunkMeta) {
            this.cloudChunkJsonSnapshots.set(m.chunkId, m.chunkJson);
            this.cloudChunkHashes.set(m.chunkId, m.chunkHash);
          }
        }

        await this.writeWithQuotaGuard(
          setDoc(docRef, {
            key,
            chunked: true,
            chunkCount: chunks.length,
            chunkHashes,
            batchId,
            itemCount: sanitizedData.length,
            data: null,
            updatedAt: writeTimestamp,
            deviceId: this.deviceId,
            cafeId
          }),
          `${key}__manifest`
        );

        const prevChunkCount = this.cloudChunkCounts.get(key) || 0;
        if (prevChunkCount > chunks.length) {
          for (let i = chunks.length; i < prevChunkCount; i++) {
            const oldChunkId = `${key}__chunk_${i}`;
            this.cloudChunkJsonSnapshots.delete(oldChunkId);
            this.cloudChunkHashes.delete(oldChunkId);
            deleteDoc(doc(db, 'cafes', cafeId, 'sync_store', oldChunkId)).catch(() => {});
          }
        }
        this.cloudChunkCounts.set(key, chunks.length);
      } else {
        await this.writeWithQuotaGuard(
          setDoc(docRef, {
            key,
            chunked: false,
            data: sanitizedData,
            updatedAt: writeTimestamp,
            deviceId: this.deviceId,
            cafeId
          }),
          key
        );

        const prevChunkCount = this.cloudChunkCounts.get(key) || 0;
        if (prevChunkCount > 0) {
          for (let i = 0; i < prevChunkCount; i++) {
            deleteDoc(doc(db, 'cafes', cafeId, 'sync_store', `${key}__chunk_${i}`)).catch(() => {});
          }
          this.cloudChunkCounts.set(key, 0);
        }
      }

      // Mark cloud timestamp and cache hash ONLY AFTER setDoc succeeds
      this.cloudTimestamps.set(key, writeTimestamp);
      if (serializedPayload) {
        this.cloudJsonSnapshots.set(key, serializedPayload);
      }
      this.lastError = null;
      this.retryDelayMs = 60000;
      this.nextRetryAt = 0;

      const currentDirtyStamp = safeStorage.getItem(`${DIRTY_PREFIX}${key}`);
      if (!currentDirtyStamp || currentDirtyStamp === dirtyStampAtStart) {
        safeStorage.removeItem(`${DIRTY_PREFIX}${key}`);
      } else if (!this.debounceTimers.has(key) && !this.isQuotaPaused()) {
        const followUpTimer = setTimeout(() => {
          this.debounceTimers.delete(key);
          this.executePushFromStorage(key);
        }, PUSH_DEBOUNCE_MS);
        this.debounceTimers.set(key, followUpTimer);
      }

      this.lastSyncTime = new Date().toLocaleTimeString('ar-EG', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
      this.status = navigator.onLine ? 'connected' : 'offline';
      this.resolvePending(key);
    } catch (error: any) {
      if (isQuotaError(error) || String(error?.message || '').startsWith('FIRESTORE_WRITE_STALLED:')) {
        this.tripQuotaCircuitBreaker();
        this.resolvePending(key);
        return;
      }
      console.error(`=== PUSH WRITE FAILED [${key}] ===`, docPath, error?.code, error?.message);
      handleFirestoreError(error, OperationType.WRITE, docPath);
      this.lastError = `${key}: ${error?.message || error?.code || 'Sync write failed'}`;
      this.status = 'error';
      this.nextRetryAt = Date.now() + this.retryDelayMs;
      this.retryDelayMs = Math.min(this.retryDelayMs * 2, 10 * 60 * 1000);
      this.resolvePending(key);
    } finally {
      this.activePushes.delete(key);
      pushResolver();
      this.notifyState();
    }
  }

  /**
   * Push local keys that are dirty (failed/offline), strictly newer than cloud data, OR missing from cloud
   */
  public async syncAllLocalToCloud(options?: { includeLogs?: boolean; pushMissing?: boolean }): Promise<void> {
    if (!navigator.onLine || this.isQuotaPaused() || this.isTerminated) return;

    await this.flushPendingPushes();
    if (this.isQuotaPaused() || this.isTerminated) return;

    this.status = 'syncing';
    this.notifyState();

    this.updateCafeIdFromSettings();

    try {
      for (const key of ALL_SYNC_KEYS) {
        if (this.isQuotaPaused() || this.isTerminated) break;
        if (!options?.includeLogs && DEFERRED_LOG_KEYS.has(key)) continue;

        const val = safeStorage.getItem(key);
        const isDirty = Boolean(safeStorage.getItem(`${DIRTY_PREFIX}${key}`));
        const localUpdatedAt = parseInt(safeStorage.getItem(`${META_UPDATED_PREFIX}${key}`) || '0', 10);
        const remoteUpdatedAt = this.cloudTimestamps.get(key) || 0;
        const missingInCloud = Boolean(options?.pushMissing) && this.hasReceivedInitialSnapshot && !this.cloudTimestamps.has(key) && val !== '[]' && val !== '{}';

        if (val !== null && (isDirty || (localUpdatedAt > 0 && localUpdatedAt > remoteUpdatedAt) || missingInCloud)) {
          await this.executePushFromStorage(key);
        }
      }
      if (!this.isQuotaPaused()) {
        this.lastSyncTime = new Date().toLocaleTimeString('ar-EG', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        });
        this.status = this.lastError ? 'error' : (navigator.onLine ? 'connected' : 'offline');
      }
    } catch (e: any) {
      if (isQuotaError(e)) {
        this.tripQuotaCircuitBreaker();
        return;
      }
      console.error('Error syncing local keys to cloud:', e);
      this.lastError = e?.message || String(e);
      this.status = 'error';
    } finally {
      this.notifyState();
    }
  }

  /**
   * Manual full sync: resets quota cooldown if user retries manually and pushes core changed keys
   */
  public async forcePushAllKeys(): Promise<number> {
    this.quotaPausedUntil = 0;
    safeStorage.removeItem(QUOTA_PAUSE_UNTIL_KEY);
    safeStorage.removeItem(QUOTA_PAUSE_DAY_KEY);
    if (this.isTerminated) {
      if (typeof window !== 'undefined') {
        window.location.reload();
      }
      return 0;
    }
    this.retryDelayMs = 60000;
    this.nextRetryAt = 0;
    this.lastError = null;

    await this.flushPendingPushes();
    this.status = 'syncing';
    this.notifyState();

    let pushedCount = 0;
    const now = Date.now();
    for (const key of ALL_SYNC_KEYS) {
      if (this.isQuotaPaused()) break;
      if (DEFERRED_LOG_KEYS.has(key)) continue;

      const val = safeStorage.getItem(key);
      if (val !== null && val !== '[]' && val !== '{}') {
        try {
          safeStorage.setItem(`${META_UPDATED_PREFIX}${key}`, String(now));
          safeStorage.setItem(`${DIRTY_PREFIX}${key}`, String(now));
          await this.executePushFromStorage(key);
          if (!this.isQuotaPaused() && !this.lastError) {
            pushedCount++;
          }
        } catch (e) {
          console.error(`Failed force push for key ${key}:`, e);
        }
      }
    }
    this.status = this.isQuotaPaused()
      ? 'quota_exceeded'
      : (this.lastError ? 'error' : (navigator.onLine ? 'connected' : 'offline'));
    this.notifyState();
    return pushedCount;
  }

  /**
   * Restart Firestore listener explicitly
   */
  public restartFirestoreListener(): void {
    if (this.isTerminated || this.isQuotaPaused()) return;
    if (!this.unsubscribeSnapshot) {
      this.startListening();
    }
  }
}

export const firebaseSyncService = new FirebaseSyncService();
