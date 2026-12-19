import { InventorySession, InventoryItem, FinalizeCountsMode } from '../types/inventory';
import {
  parseCsv,
  guessColumnMapping,
  buildItemsFromCsv,
  SAMPLE_DATASETS,
  isPlaceholderItemSku,
} from './csvParser';
import {
  saveProductsToLocalDb,
  getLocalProductsSync,
  saveSessionsToIndexedDb,
  normalizeSkuKey,
  freeLocalStorageSpaceForCriticalData,
} from '../services/localProductDb';
import { scheduleAutoSyncToGoogleDrive } from '../services/googleDrive';
import { getCounterName, saveCounterName } from './branding';

const SESSIONS_STORAGE_KEY = 'scancount_sessions_v1';
const ACTIVE_SESSION_ID_KEY = 'scancount_active_session_id';
const FINALIZED_SESSIONS_LEDGER_KEY = 'scancount_finalized_sessions_v1';
const DELETED_SESSIONS_TOMBSTONE_KEY = 'scancount_deleted_sessions_v1';
export const HIDDEN_ACTIVE_SESSION_BACKUP_KEY = '__scancount_hidden_active_session_backup_v1';

interface FinalizedLedgerEntry {
  postedAt: string;
  postedMode?: FinalizeCountsMode;
  updatedAt: string;
  name?: string;
}

let cachedFinalizedLedger: Record<string, FinalizedLedgerEntry> | null = null;
let cachedDeletedSessionIds: Record<string, string> | null = null;

function loadDeletedSessionTombstones(): Record<string, string> {
  if (cachedDeletedSessionIds !== null) {
    return cachedDeletedSessionIds;
  }
  if (typeof window === 'undefined') {
    cachedDeletedSessionIds = {};
    return cachedDeletedSessionIds;
  }
  try {
    const raw = localStorage.getItem(DELETED_SESSIONS_TOMBSTONE_KEY);
    if (!raw) {
      cachedDeletedSessionIds = {};
      return cachedDeletedSessionIds;
    }
    const parsed = JSON.parse(raw);
    const map: Record<string, string> =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    cachedDeletedSessionIds = map;
    return map;
  } catch {
    cachedDeletedSessionIds = {};
    return cachedDeletedSessionIds;
  }
}

function recordDeletedSessionTombstone(sessionId: string): void {
  if (!sessionId) return;
  const next = { ...loadDeletedSessionTombstones(), [sessionId]: new Date().toISOString() };
  cachedDeletedSessionIds = next;
  if (typeof window === 'undefined') return;
  const serialized = JSON.stringify(next);
  try {
    localStorage.setItem(DELETED_SESSIONS_TOMBSTONE_KEY, serialized);
  } catch {
    try {
      freeLocalStorageSpaceForCriticalData('sales');
      localStorage.setItem(DELETED_SESSIONS_TOMBSTONE_KEY, serialized);
    } catch {
      // Ignore quota errors
    }
  }
}

function isSessionDeleted(sessionId?: string | null): boolean {
  if (!sessionId) return false;
  return Boolean(loadDeletedSessionTombstones()[sessionId]);
}

function loadFinalizedSessionLedger(): Record<string, FinalizedLedgerEntry> {
  if (cachedFinalizedLedger !== null) {
    return cachedFinalizedLedger;
  }
  if (typeof window === 'undefined') {
    cachedFinalizedLedger = {};
    return cachedFinalizedLedger;
  }
  try {
    const raw = localStorage.getItem(FINALIZED_SESSIONS_LEDGER_KEY);
    if (!raw) {
      cachedFinalizedLedger = {};
      return cachedFinalizedLedger;
    }
    const parsed = JSON.parse(raw);
    const ledger: Record<string, FinalizedLedgerEntry> =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    cachedFinalizedLedger = ledger;
    return ledger;
  } catch {
    const empty: Record<string, FinalizedLedgerEntry> = {};
    cachedFinalizedLedger = empty;
    return empty;
  }
}

function persistFinalizedSessionLedger(ledger: Record<string, FinalizedLedgerEntry>): void {
  cachedFinalizedLedger = ledger;
  if (typeof window === 'undefined') return;
  const serialized = JSON.stringify(ledger);
  try {
    localStorage.setItem(FINALIZED_SESSIONS_LEDGER_KEY, serialized);
    return;
  } catch {
    // Reclaim redundant mirrors (already stored in IndexedDB) so finalized ledger NEVER fails quota
    try {
      localStorage.removeItem(HIDDEN_ACTIVE_SESSION_BACKUP_KEY);
      freeLocalStorageSpaceForCriticalData('sales');
      localStorage.setItem(FINALIZED_SESSIONS_LEDGER_KEY, serialized);
      return;
    } catch {
      try {
        freeLocalStorageSpaceForCriticalData('catalog');
        localStorage.setItem(FINALIZED_SESSIONS_LEDGER_KEY, serialized);
      } catch (err) {
        console.warn('Could not write finalized session ledger to localStorage:', err);
      }
    }
  }
}

export function recordFinalizedSessionInLedger(
  session: Partial<InventorySession> & { id: string }
): void {
  if (!session?.id) return;
  const ledger = { ...loadFinalizedSessionLedger() };
  const nowIso = new Date().toISOString();
  const prev = ledger[session.id];
  ledger[session.id] = {
    postedAt: session.postedAt || prev?.postedAt || nowIso,
    postedMode: session.postedMode || prev?.postedMode,
    updatedAt: session.updatedAt || nowIso,
    name: session.name || prev?.name,
  };
  persistFinalizedSessionLedger(ledger);
}

function removeFinalizedSessionFromLedger(sessionId: string): void {
  if (!sessionId) return;
  const ledger = loadFinalizedSessionLedger();
  if (!(sessionId in ledger)) return;
  const next = { ...ledger };
  delete next[sessionId];
  persistFinalizedSessionLedger(next);
}

function hasIntrinsicFinalizedMarkers(session?: Partial<InventorySession> | null): boolean {
  if (!session) return false;
  if (Boolean(session.isPosted) || session.status === 'completed') return true;
  if (
    Array.isArray(session.history) &&
    session.history.some((h) => h && h.actionType === 'finalize_counts')
  ) {
    return true;
  }
  return false;
}

function syncFinalizedLedgerFromSessions(sessions: InventorySession[]): void {
  const ledger = loadFinalizedSessionLedger();
  let changed = false;
  const next = { ...ledger };
  for (const s of sessions) {
    if (!s?.id) continue;
    if (hasIntrinsicFinalizedMarkers(s)) {
      const existing = next[s.id];
      const nextPostedAt = s.postedAt || existing?.postedAt || s.updatedAt || new Date().toISOString();
      const nextPostedMode = s.postedMode || existing?.postedMode;
      const nextUpdatedAt = s.updatedAt || existing?.updatedAt || nextPostedAt;
      if (
        !existing ||
        existing.postedAt !== nextPostedAt ||
        existing.postedMode !== nextPostedMode ||
        existing.name !== s.name
      ) {
        next[s.id] = {
          postedAt: nextPostedAt,
          postedMode: nextPostedMode,
          updatedAt: nextUpdatedAt,
          name: s.name || existing?.name,
        };
        changed = true;
      }
    }
  }
  if (changed) {
    persistFinalizedSessionLedger(next);
  }
}

interface StoredSessionPayload extends InventorySession {
  _compactItems?: boolean;
  _compactPostedItems?: boolean;
  _itemsInIdb?: boolean;
  _postedItemsInIdb?: boolean;
  _isBootPlaceholder?: boolean;
}

function hasItemCountProgress(item: InventoryItem): boolean {
  if (!item) return false;
  if (typeof item.countedQty === 'number' && item.countedQty > 0) return true;
  if (item.lastScannedAt) return true;
  if (
    item.locationCounts &&
    Object.values(item.locationCounts).some((v) => Number(v) > 0)
  ) {
    return true;
  }
  if (item.isNewItem) return true;
  return false;
}

export function isSessionFinalized(session?: Partial<InventorySession> | null): boolean {
  if (!session) return false;
  if (hasIntrinsicFinalizedMarkers(session)) return true;
  if (session.id && Boolean(loadFinalizedSessionLedger()[session.id])) {
    return true;
  }
  return false;
}

/**
 * Rehydrates a session (including compact localStorage sessions) against the product catalog,
 * and optionally recovers counted quantities from IndexedDB product records if localStorage had a stale snapshot.
 */
export function rehydrateSessionWithCatalog(
  session: StoredSessionPayload,
  catalogItems: InventoryItem[],
  recoverDbCounts = false
): { session: InventorySession; changed: boolean } {
  const finalized = isSessionFinalized(session);
  const ledgerEntry = session.id ? loadFinalizedSessionLedger()[session.id] : undefined;
  const preserveItemsInIdbFlag = Boolean(session._itemsInIdb);
  const preservePostedInIdbFlag = Boolean(session._postedItemsInIdb);
  const sessionItems = Array.isArray(session.items)
    ? session.items.filter((it) => it && !isPlaceholderItemSku(it.sku))
    : [];
  let rawPostedItems = Array.isArray(session.postedItems)
    ? session.postedItems.filter((it) => it && !isPlaceholderItemSku(it.sku))
    : undefined;

  // If finalized via ledger recovery and postedItems wasn't persisted before close,
  // preserve any counted items from sessionItems into postedItems before zeroing active items.
  if (
    finalized &&
    !preservePostedInIdbFlag &&
    (!rawPostedItems || rawPostedItems.length === 0) &&
    sessionItems.some((it) => hasItemCountProgress(it))
  ) {
    rawPostedItems = sessionItems.map((it) => ({ ...it }));
  }

  if (catalogItems.length === 0) {
    const { _compactItems, _compactPostedItems, ...clean } = session;
    const finalItems = finalized
      ? sessionItems.map((it) =>
          it.countedQty > 0 || it.lastScannedAt || it.locationCounts
            ? { ...it, countedQty: 0, locationCounts: undefined, lastScannedAt: undefined }
            : it
        )
      : sessionItems;
    return {
      session: {
        ...clean,
        ...(finalized
          ? {
              isPosted: true,
              status: 'completed' as const,
              postedAt: clean.postedAt || ledgerEntry?.postedAt,
              postedMode: clean.postedMode || ledgerEntry?.postedMode,
            }
          : {}),
        items: finalItems,
        ...(rawPostedItems ? { postedItems: rawPostedItems } : {}),
        ...(preserveItemsInIdbFlag ? { _itemsInIdb: true } : {}),
        ...(preservePostedInIdbFlag ? { _postedItemsInIdb: true } : {}),
      } as InventorySession,
      changed:
        Boolean(_compactItems) ||
        Boolean(_compactPostedItems) ||
        finalized !== Boolean(session.isPosted) ||
        sessionItems.length !== (session.items?.length || 0),
    };
  }

  const isCompact = Boolean(session._compactItems) || sessionItems.length < catalogItems.length;
  const sessionBySkuKey = new Map<string, InventoryItem>();
  for (const sItem of sessionItems) {
    const key = normalizeSkuKey(sItem.sku, sItem.id);
    sessionBySkuKey.set(key, sItem);
  }

  const usedKeys = new Set<string>();
  let changed = Boolean(session._compactItems) || Boolean(session._compactPostedItems);
  if (finalized && (!session.isPosted || session.status !== 'completed')) {
    changed = true;
  }

  const mergedItems: InventoryItem[] = catalogItems.map((catItem) => {
    const key = normalizeSkuKey(catItem.sku, catItem.id);
    const existing = sessionBySkuKey.get(key);
    if (existing) {
      usedKeys.add(key);
      // Merge catalog metadata with session item so slim localStorage deltas retain full product fields
      const hydratedExisting: InventoryItem = {
        ...catItem,
        ...existing,
        id: existing.id || catItem.id,
        sku: existing.sku || catItem.sku,
        name: existing.name || catItem.name,
      };
      // If recoverDbCounts is enabled and the session is still active (not posted/finalized),
      // recover countedQty / locationCounts / lastScannedAt from IndexedDB if the session item had 0
      // or an older timestamp (which happens if localStorage failed with QuotaExceededError previously).
      const shouldRecoverFromCatalogDb =
        recoverDbCounts &&
        !finalized &&
        ((hydratedExisting.countedQty === 0 && !hydratedExisting.lastScannedAt && catItem.countedQty > 0) ||
          (catItem.countedQty > 0 &&
            catItem.lastScannedAt &&
            (!hydratedExisting.lastScannedAt || catItem.lastScannedAt > hydratedExisting.lastScannedAt)));

      if (shouldRecoverFromCatalogDb) {
        changed = true;
        return {
          ...hydratedExisting,
          expectedQty: catItem.expectedQty,
          countedQty: catItem.countedQty,
          location: catItem.location || hydratedExisting.location,
          locationCounts: catItem.locationCounts || hydratedExisting.locationCounts,
          lastScannedAt: catItem.lastScannedAt || hydratedExisting.lastScannedAt,
        };
      }

      if (
        finalized &&
        (hydratedExisting.countedQty > 0 ||
          hydratedExisting.lastScannedAt ||
          hydratedExisting.locationCounts)
      ) {
        changed = true;
        return {
          ...hydratedExisting,
          countedQty: 0,
          locationCounts: undefined,
          lastScannedAt: undefined,
        };
      }

      return hydratedExisting;
    }

    // Item was not in sessionItems (e.g. session was stored in compact mode with only counted items)
    changed = true;
    if (recoverDbCounts && !finalized && hasItemCountProgress(catItem)) {
      return { ...catItem };
    }
    return {
      ...catItem,
      countedQty: 0,
      locationCounts: undefined,
      lastScannedAt: undefined,
    };
  });

  // Preserve any custom/newly scanned items in the session that aren't in catalogItems yet
  for (const sItem of sessionItems) {
    const key = normalizeSkuKey(sItem.sku, sItem.id);
    if (!usedKeys.has(key)) {
      mergedItems.push(
        finalized
          ? {
              ...sItem,
              countedQty: 0,
              locationCounts: undefined,
              lastScannedAt: undefined,
            }
          : sItem
      );
    }
  }

  if (isCompact && mergedItems.length !== sessionItems.length) {
    changed = true;
  }

  // Rehydrate compact postedItems for finalized sessions against catalogItems
  // (Skip fabricating all-zero postedItems if localStorage deferred them to IndexedDB via _postedItemsInIdb)
  let mergedPostedItems = rawPostedItems;
  if (
    finalized &&
    !preservePostedInIdbFlag &&
    rawPostedItems &&
    rawPostedItems.length > 0 &&
    (Boolean(session._compactPostedItems) || rawPostedItems.length < catalogItems.length)
  ) {
    const postedBySkuKey = new Map<string, InventoryItem>();
    for (const pItem of rawPostedItems) {
      const key = normalizeSkuKey(pItem.sku, pItem.id);
      postedBySkuKey.set(key, pItem);
    }
    const usedPostedKeys = new Set<string>();
    const expandedPosted: InventoryItem[] = catalogItems.map((catItem) => {
      const key = normalizeSkuKey(catItem.sku, catItem.id);
      const existingPosted = postedBySkuKey.get(key);
      if (existingPosted) {
        usedPostedKeys.add(key);
        return {
          ...catItem,
          ...existingPosted,
          id: existingPosted.id || catItem.id,
          sku: existingPosted.sku || catItem.sku,
          name: existingPosted.name || catItem.name,
        };
      }
      return {
        ...catItem,
        countedQty: 0,
        locationCounts: undefined,
        lastScannedAt: undefined,
      };
    });
    for (const pItem of rawPostedItems) {
      const key = normalizeSkuKey(pItem.sku, pItem.id);
      if (!usedPostedKeys.has(key)) {
        expandedPosted.push(pItem);
      }
    }
    if (expandedPosted.length !== rawPostedItems.length) {
      changed = true;
    }
    mergedPostedItems = expandedPosted;
  }

  const {
    _compactItems,
    _compactPostedItems,
    _itemsInIdb,
    _postedItemsInIdb,
    ...cleanSession
  } = session;
  void _compactItems;
  void _compactPostedItems;
  void _itemsInIdb;
  void _postedItemsInIdb;

  const resultSession: StoredSessionPayload = {
    ...cleanSession,
    ...(finalized
      ? {
          isPosted: true,
          status: 'completed' as const,
          postedAt: cleanSession.postedAt || ledgerEntry?.postedAt,
          postedMode: cleanSession.postedMode || ledgerEntry?.postedMode,
        }
      : {}),
    items: mergedItems,
    ...(mergedPostedItems && mergedPostedItems.length > 0 ? { postedItems: mergedPostedItems } : {}),
    ...(preserveItemsInIdbFlag && sessionItems.length === 0 ? { _itemsInIdb: true } : {}),
    ...(preservePostedInIdbFlag && (!mergedPostedItems || mergedPostedItems.length === 0)
      ? { _postedItemsInIdb: true }
      : {}),
  };

  return {
    session: resultSession,
    changed,
  };
}

/**
 * Strips catalog-redundant fields from an item when compacting for localStorage,
 * cutting per-item footprint by ~85% while retaining all count/variance/location data.
 * Newly created/uncatalogued items keep their full fields so nothing is lost.
 */
function toSlimLocalStorageItem(item: InventoryItem): InventoryItem {
  if (item.isNewItem) {
    return item;
  }
  const slim: Partial<InventoryItem> = {
    id: item.id,
    sku: item.sku,
    name: '',
    expectedQty: item.expectedQty,
    countedQty: item.countedQty,
  };
  if (item.location) slim.location = item.location;
  if (item.locationCounts && Object.keys(item.locationCounts).length > 0) {
    slim.locationCounts = item.locationCounts;
  }
  if (item.lastScannedAt) slim.lastScannedAt = item.lastScannedAt;
  return slim as InventoryItem;
}

function buildCompactSessionsForLocalStorage(
  sessions: InventorySession[]
): StoredSessionPayload[] {
  return sessions.map((session) => {
    const finalized = isSessionFinalized(session);
    const allItems = Array.isArray(session.items) ? session.items : [];
    const allPosted = Array.isArray(session.postedItems) ? session.postedItems : undefined;
    const shouldCompactItems = finalized || allItems.length > 150;
    const shouldCompactPosted = Boolean(allPosted && allPosted.length > 150);

    if (!shouldCompactItems && !shouldCompactPosted) {
      return session;
    }

    // Finalized sessions have all active counts cleared to 0 — no need to store items in localStorage
    const progressItems = finalized
      ? []
      : shouldCompactItems
      ? allItems.filter((item) => hasItemCountProgress(item)).map(toSlimLocalStorageItem)
      : allItems;

    const compactPostedItems =
      shouldCompactPosted && allPosted
        ? allPosted
            .filter((item) => {
              if (session.postedMode === 'all_zero') {
                return (
                  (Number(item.countedQty) || 0) > 0 ||
                  item.countedQty !== item.expectedQty ||
                  Boolean(item.locationCounts && Object.keys(item.locationCounts).length > 0) ||
                  Boolean(item.isNewItem)
                );
              }
              return hasItemCountProgress(item) || item.countedQty !== item.expectedQty;
            })
            .map(toSlimLocalStorageItem)
        : allPosted;

    return {
      ...session,
      items: progressItems,
      ...(compactPostedItems ? { postedItems: compactPostedItems } : {}),
      ...(shouldCompactItems ? { _compactItems: true } : {}),
      ...(shouldCompactPosted ? { _compactPostedItems: true } : {}),
    };
  });
}

/**
 * Formats the current date and time as the default name for a new inventory count.
 */
export function formatDefaultCountName(date: Date = new Date()): string {
  return date.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Creates a default starter session if no sessions exist yet.
 */
export function createInitialSession(): InventorySession {
  const parsed = parseCsv(SAMPLE_DATASETS.retail.csv);
  const mapping = guessColumnMapping(parsed.headers);
  const items = buildItemsFromCsv(parsed, mapping);

  if (items[0]) {
    items[0].countedQty = 24;
    items[0].lastScannedAt = new Date(Date.now() - 1000 * 60 * 15).toISOString();
  }
  if (items[1]) {
    items[1].countedQty = 20;
    items[1].lastScannedAt = new Date(Date.now() - 1000 * 60 * 10).toISOString();
  }
  if (items[2]) {
    items[2].countedQty = 9;
    items[2].lastScannedAt = new Date(Date.now() - 1000 * 60 * 5).toISOString();
  }

  return {
    id: 'session_demo_store_1',
    name: formatDefaultCountName(),
    counterName: getCounterName() || undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'active',
    notes: 'Sample retail cycle count with clothing, footwear, and accessories.',
    items,
    history: [],
  };
}

let cachedSessions: InventorySession[] | null = null;
let sessionsWriteTimer: ReturnType<typeof setTimeout> | null = null;
let hasReconciledWithIndexedDb = false;
let hasExplicitSessionMutation = false;

/**
 * Clears in-memory session & finalized ledger caches so a backup restore reloads cleanly.
 */
export function resetSessionsCacheForReload(): void {
  if (sessionsWriteTimer !== null) {
    clearTimeout(sessionsWriteTimer);
    sessionsWriteTimer = null;
  }
  cachedSessions = null;
  cachedFinalizedLedger = null;
  cachedDeletedSessionIds = null;
  hasReconciledWithIndexedDb = false;
  hasExplicitSessionMutation = false;
}

export const CATALOG_WORKSPACE_SESSION_ID = 'session_catalog_ workspace';

/**
 * Returns an in-memory-only catalog workspace session (never persisted as an active count)
 * so Products, Receive Stock, Replenishment, Locations, and Reports work with 0 active counts.
 */
export function createCatalogWorkspaceSession(
  catalogItems: InventoryItem[]
): InventorySession {
  const cleanItems: InventoryItem[] = (Array.isArray(catalogItems) ? catalogItems : []).map(
    (item) =>
      item && (item.countedQty > 0 || item.lastScannedAt || item.locationCounts)
        ? {
            ...item,
            countedQty: 0,
            locationCounts: undefined,
            lastScannedAt: undefined,
          }
        : item
  );
  return {
    id: CATALOG_WORKSPACE_SESSION_ID,
    name: 'Catalog Workspace',
    counterName: getCounterName() || undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'active',
    items: cleanItems,
    history: [],
  };
}

/**
 * Returns true if the session is an empty synthetic boot placeholder or virtual catalog workspace
 * that must never be persisted as a real count or shown under Resume Count.
 */
export function isEmptyBootPlaceholderSession(
  session?: (Partial<InventorySession> & { _isBootPlaceholder?: boolean }) | null
): boolean {
  if (!session || !session.id) return false;
  if (session.id === CATALOG_WORKSPACE_SESSION_ID) return true;
  if (isSessionFinalized(session as InventorySession)) return false;

  const items = Array.isArray(session.items) ? session.items : [];
  const history = Array.isArray(session.history) ? session.history : [];
  const hasProgress =
    items.some((it) => hasItemCountProgress(it)) ||
    history.some((h) => h && h.actionType !== 'finalize_counts' && h.actionType !== 'reset');

  if (hasProgress) return false;
  if (session._isBootPlaceholder) return true;

  return (
    session.id.startsWith('session_existing_') ||
    session.id.startsWith('session_main_')
  );
}

function flushSessionsToStorage(
  sessions: InventorySession[],
  options?: { skipIndexedDb?: boolean }
) {
  const persistableSessions = sessions.filter((s) => !isEmptyBootPlaceholderSession(s));
  const rawActiveId =
    typeof window !== 'undefined' ? localStorage.getItem(ACTIVE_SESSION_ID_KEY) || '' : '';
  const activeId = persistableSessions.some((s) => s.id === rawActiveId) ? rawActiveId : '';

  // 0. Always record any finalized sessions in the tiny dedicated ledger FIRST
  syncFinalizedLedgerFromSessions(persistableSessions);

  // 1. Always persist full sessions to IndexedDB (no 5MB limit),
  //    UNLESS explicitly skipped (e.g. during initial boot before IndexedDB has been read).
  if (!options?.skipIndexedDb) {
    saveSessionsToIndexedDb(persistableSessions, activeId).catch((err) => {
      console.warn('Error saving sessions to IndexedDB:', err);
    });
  }

  if (typeof window === 'undefined') return;

  // 2. Persist to localStorage using 3-tier quota-proof compaction + mirror reclamation
  //    so finalized status (isPosted: true, status: 'completed') is NEVER lost to QuotaExceededError.
  const totalItemEntries = persistableSessions.reduce(
    (sum, s) =>
      sum +
      (Array.isArray(s.items) ? s.items.length : 0) +
      (Array.isArray(s.postedItems) ? s.postedItems.length : 0),
    0
  );

  const writeCompactFallback = () => {
    // Tier 1: Slim item deltas (85% smaller per item)
    try {
      const compact = buildCompactSessionsForLocalStorage(persistableSessions);
      localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(compact));
      return true;
    } catch {
      // Tier 2: Drop hidden backup and defer finalized postedItems to IndexedDB while preserving active deltas & all finalized flags
      try {
        localStorage.removeItem(HIDDEN_ACTIVE_SESSION_BACKUP_KEY);
        const tier2: StoredSessionPayload[] = buildCompactSessionsForLocalStorage(
          persistableSessions
        ).map((s) => {
          const finalized = isSessionFinalized(s);
          return {
            ...s,
            ...(finalized
              ? {
                  items: [],
                  postedItems: undefined,
                  _compactItems: true,
                  _postedItemsInIdb: true,
                }
              : {}),
            history: Array.isArray(s.history) ? s.history.slice(0, 50) : [],
          };
        });
        localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(tier2));
        return true;
      } catch {
        // Tier 3: Ultra-tiny metadata-only ledger (< 500 bytes/session) — reclaim redundant mirrors if needed
        const tier3: StoredSessionPayload[] = persistableSessions.map((s) => {
          const finalized = isSessionFinalized(s);
          return {
            id: s.id,
            name: s.name,
            counterName: s.counterName,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
            status: finalized ? 'completed' : s.status,
            isPosted: finalized ? true : s.isPosted,
            postedAt: s.postedAt,
            postedMode: s.postedMode,
            notes: s.notes,
            items: [],
            history: Array.isArray(s.history) ? s.history.slice(0, 15) : [],
            _compactItems: true,
            _itemsInIdb: true,
            ...(finalized ? { _postedItemsInIdb: true } : {}),
          };
        });
        const tier3Json = JSON.stringify(tier3);
        try {
          localStorage.setItem(SESSIONS_STORAGE_KEY, tier3Json);
          return true;
        } catch {
          try {
            // Reclaim redundant sales mirror (full sales live in IndexedDB)
            freeLocalStorageSpaceForCriticalData('sales');
            localStorage.setItem(SESSIONS_STORAGE_KEY, tier3Json);
            return true;
          } catch {
            try {
              // Last resort: reclaim redundant catalog mirror (full catalog lives in IndexedDB)
              freeLocalStorageSpaceForCriticalData('catalog');
              localStorage.setItem(SESSIONS_STORAGE_KEY, tier3Json);
              return true;
            } catch (err3) {
              console.error('Error saving compact sessions to localStorage:', err3);
              return false;
            }
          }
        }
      }
    }
  };

  if (totalItemEntries > 300) {
    writeCompactFallback();
    return;
  }

  try {
    localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(persistableSessions));
  } catch {
    writeCompactFallback();
  }
}

// Ensure any pending session writes are flushed immediately when the app is backgrounded, closed, or updated
if (typeof window !== 'undefined') {
  const flushOnLifecycleExit = () => {
    if (sessionsWriteTimer !== null) {
      clearTimeout(sessionsWriteTimer);
      sessionsWriteTimer = null;
    }
    if (cachedSessions && cachedSessions.length > 0) {
      // Never overwrite IndexedDB on exit if we haven't even read IndexedDB yet and no user edit occurred
      flushSessionsToStorage(cachedSessions, {
        skipIndexedDb: !hasReconciledWithIndexedDb && !hasExplicitSessionMutation,
      });
    }
  };

  window.addEventListener('pagehide', flushOnLifecycleExit);
  window.addEventListener('beforeunload', flushOnLifecycleExit);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushOnLifecycleExit();
    }
  });
}

export function loadAllSessions(): InventorySession[] {
  if (cachedSessions !== null) {
    return cachedSessions;
  }
  try {
    const existingCatalog = getLocalProductsSync();
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (raw === null) {
      // Check hidden active session backup first to prevent data loss
      try {
        const hiddenBackupRaw = localStorage.getItem(HIDDEN_ACTIVE_SESSION_BACKUP_KEY);
        if (hiddenBackupRaw) {
          const parsedBackup = JSON.parse(hiddenBackupRaw);
          const restoredSession: InventorySession | null =
            parsedBackup && parsedBackup.session && Array.isArray(parsedBackup.session.items)
              ? parsedBackup.session
              : parsedBackup && Array.isArray(parsedBackup.items)
              ? parsedBackup
              : null;
          if (
            restoredSession &&
            restoredSession.items.length > 0 &&
            !isSessionFinalized(restoredSession) &&
            !isSessionDeleted(restoredSession.id) &&
            !isEmptyBootPlaceholderSession(restoredSession) &&
            restoredSession.items.some((it) => hasItemCountProgress(it))
          ) {
            const rehydrated = rehydrateSessionWithCatalog(
              restoredSession,
              existingCatalog,
              true
            ).session;
            // Do NOT overwrite IndexedDB on boot before reconcileSessionsWithIndexedDb runs
            cachedSessions = [rehydrated];
            setActiveSessionId(rehydrated.id);
            return [rehydrated];
          }
        }
      } catch {
        // Ignore malformed backup and fall through
      }

      // Never fabricate a synthetic active count on boot when no persisted counts exist;
      // getActiveSession() supplies the in-memory catalog workspace instead.
      cachedSessions = [];
      return [];
    }

    const sessions = JSON.parse(raw) as StoredSessionPayload[];
    if (!Array.isArray(sessions)) {
      cachedSessions = [];
      return cachedSessions;
    }
    const cleanedSessions = sessions
      .filter((session) => session && session.id && !isSessionDeleted(session.id))
      .map((session) => {
        const origItems = Array.isArray(session.items) ? session.items : [];
        const filteredItems = origItems.filter((item) => item && !isPlaceholderItemSku(item.sku));
        const origPosted = Array.isArray(session.postedItems) ? session.postedItems : undefined;
        const filteredPosted = origPosted
          ? origPosted.filter((item) => item && !isPlaceholderItemSku(item.sku))
          : undefined;

        const baseSession: StoredSessionPayload = {
          ...session,
          items: filteredItems,
          ...(filteredPosted ? { postedItems: filteredPosted } : {}),
        };

        const rehydrated = rehydrateSessionWithCatalog(
          baseSession,
          existingCatalog,
          true
        );
        return rehydrated.session;
      })
      .filter((session) => !isEmptyBootPlaceholderSession(session));
    // CRITICAL: Never write back to IndexedDB during synchronous boot loadAllSessions()!
    // Writing here would race ahead of loadSessionsFromIndexedDb() and overwrite newer/finalized
    // IndexedDB sessions with a stale localStorage copy. Reconciled persistence happens in
    // reconcileSessionsWithIndexedDb().
    cachedSessions = cleanedSessions;
    return cleanedSessions;
  } catch (e) {
    console.error('Error loading inventory sessions from localStorage:', e);
    return [];
  }
}

export function saveAllSessions(
  sessions: InventorySession[],
  immediate = false,
  options?: { skipIndexedDb?: boolean }
) {
  cachedSessions = sessions;
  if (!options?.skipIndexedDb) {
    hasExplicitSessionMutation = true;
  }
  if (sessionsWriteTimer !== null) {
    clearTimeout(sessionsWriteTimer);
    sessionsWriteTimer = null;
  }
  if (immediate || typeof window === 'undefined') {
    flushSessionsToStorage(sessions, options);
  } else {
    sessionsWriteTimer = setTimeout(() => {
      sessionsWriteTimer = null;
      if (cachedSessions) {
        flushSessionsToStorage(cachedSessions, options);
      }
    }, 500);
  }
}

/**
 * Reconciles in-memory / localStorage sessions with IndexedDB sessions and IndexedDB product records
 * on app startup. Automatically recovers any counted quantities that were saved to IndexedDB.
 */
export function reconcileSessionsWithIndexedDb(
  idbSessions: InventorySession[],
  idbActiveSessionId: string,
  dbItems: InventoryItem[]
): {
  sessions: InventorySession[];
  activeSession: InventorySession;
  recoveredCountedSkus: number;
} {
  hasReconciledWithIndexedDb = true;
  const localSessions = loadAllSessions();
  const countProgressItems = (s: InventorySession) => {
    if (isSessionFinalized(s) && Array.isArray(s.postedItems) && s.postedItems.length > 0) {
      return s.postedItems.filter((it) => hasItemCountProgress(it)).length;
    }
    return (Array.isArray(s.items) ? s.items : []).filter((it) => hasItemCountProgress(it)).length;
  };
  const countPostedSnapshotItems = (s: InventorySession) => {
    if (!Array.isArray(s.postedItems) || s.postedItems.length === 0) return 0;
    return s.postedItems.filter((it) => hasItemCountProgress(it)).length;
  };

  // Merge localSessions and idbSessions by ID, preserving finalized state and picking the version with more progress or newer timestamp
  const sessionMap = new Map<string, InventorySession>();
  const orderedIds: string[] = [];

  const registerSession = (candidate: InventorySession) => {
    if (!candidate || !candidate.id) return;
    if (isSessionDeleted(candidate.id)) return;
    const candidatePayload = candidate as StoredSessionPayload;
    // Never keep empty auto-generated boot placeholder sessions or the virtual catalog workspace
    if (isEmptyBootPlaceholderSession(candidatePayload)) {
      return;
    }

    const existing = sessionMap.get(candidate.id);
    if (!existing) {
      orderedIds.push(candidate.id);
      sessionMap.set(candidate.id, candidate);
      return;
    }

    const existingPayload = existing as StoredSessionPayload;
    const existingFinalized = isSessionFinalized(existing);
    const candidateFinalized = isSessionFinalized(candidate);

    // If one version is finalized (posted) and the other is an older unfinalized snapshot, always keep the finalized state
    // while preserving the fuller postedItems/items snapshot if the finalized copy was stored as a lightweight localStorage ledger.
    if (candidateFinalized && !existingFinalized) {
      const candidateHasPosted =
        Array.isArray(candidate.postedItems) && candidate.postedItems.length > 0;
      const mergedFinalized: InventorySession = {
        ...candidate,
        status: 'completed',
        isPosted: true,
        postedItems: candidateHasPosted
          ? candidate.postedItems
          : existing.items.length > 0
          ? existing.items
          : candidate.postedItems,
      };
      delete (mergedFinalized as StoredSessionPayload)._itemsInIdb;
      delete (mergedFinalized as StoredSessionPayload)._postedItemsInIdb;
      sessionMap.set(candidate.id, mergedFinalized);
      return;
    }
    if (existingFinalized && !candidateFinalized) {
      const existingHasPosted =
        Array.isArray(existing.postedItems) && existing.postedItems.length > 0;
      if (!existingHasPosted && candidate.items.some((it) => hasItemCountProgress(it))) {
        const mergedFinalized: InventorySession = {
          ...existing,
          status: 'completed',
          isPosted: true,
          postedItems: candidate.items,
        };
        delete (mergedFinalized as StoredSessionPayload)._postedItemsInIdb;
        sessionMap.set(candidate.id, mergedFinalized);
      }
      return;
    }

    // If both are finalized, prefer the one with a newer postedAt, or if equal, the fuller postedItems snapshot (e.g. IndexedDB over compact localStorage)
    if (existingFinalized && candidateFinalized) {
      const existingPostedCounted = countPostedSnapshotItems(existing);
      const candidatePostedCounted = countPostedSnapshotItems(candidate);
      const existingPostedLen = Array.isArray(existing.postedItems) ? existing.postedItems.length : 0;
      const candidatePostedLen = Array.isArray(candidate.postedItems) ? candidate.postedItems.length : 0;
      const existingPostedTs = existing.postedAt || '';
      const candidatePostedTs = candidate.postedAt || '';
      const candidateDeferredPosted = Boolean(candidatePayload._postedItemsInIdb);
      const existingDeferredPosted = Boolean(existingPayload._postedItemsInIdb);

      if (candidateDeferredPosted && !existingDeferredPosted) {
        return;
      }
      if (existingDeferredPosted && !candidateDeferredPosted) {
        sessionMap.set(candidate.id, candidate);
        return;
      }
      if (
        candidatePostedTs > existingPostedTs ||
        (candidatePostedTs === existingPostedTs &&
          (candidatePostedCounted > existingPostedCounted ||
            (candidatePostedCounted === existingPostedCounted &&
              candidatePostedLen > existingPostedLen)))
      ) {
        sessionMap.set(candidate.id, candidate);
      }
      return;
    }

    // Both are active (unfinalized): never let an empty localStorage Tier-3 shell override IndexedDB
    if (candidatePayload._itemsInIdb && !existingPayload._itemsInIdb) {
      return;
    }
    if (existingPayload._itemsInIdb && !candidatePayload._itemsInIdb) {
      sessionMap.set(candidate.id, candidate);
      return;
    }

    const existingCounted = countProgressItems(existing);
    const candidateCounted = countProgressItems(candidate);
    const existingHistory = Array.isArray(existing.history) ? existing.history.length : 0;
    const candidateHistory = Array.isArray(candidate.history) ? candidate.history.length : 0;

    if (
      candidateCounted > existingCounted ||
      (candidateCounted === existingCounted && candidateHistory > existingHistory) ||
      (candidateCounted === existingCounted &&
        candidateHistory === existingHistory &&
        (candidate.updatedAt || '') > (existing.updatedAt || ''))
    ) {
      sessionMap.set(candidate.id, candidate);
    }
  };

  idbSessions.forEach(registerSession);
  localSessions.forEach(registerSession);

  let mergedSessions = orderedIds
    .map((id) => sessionMap.get(id)!)
    .filter(Boolean);

  if (mergedSessions.length === 0) {
    // No real counts exist (active or finalized): clean storage of any stale empty boot
    // placeholders and return an in-memory catalog workspace so 0 active counts are shown.
    setActiveSessionId('');
    saveAllSessions([], true);
    return {
      sessions: [],
      activeSession: createCatalogWorkspaceSession(dbItems),
      recoveredCountedSkus: 0,
    };
  }

  const storedActiveId = getActiveSessionId();
  const preferredActiveId =
    (storedActiveId && mergedSessions.some((s) => s.id === storedActiveId) ? storedActiveId : '') ||
    (idbActiveSessionId && mergedSessions.some((s) => s.id === idbActiveSessionId)
      ? idbActiveSessionId
      : '') ||
    mergedSessions[0].id;
  const activeIdx = Math.max(
    0,
    mergedSessions.findIndex((s) => s.id === preferredActiveId)
  );

  let recoveredCountedSkus = 0;

  // Rehydrate all sessions against dbItems, and for the active unfinalized session recover any counted quantities from dbItems
  mergedSessions = mergedSessions.map((sess, idx) => {
    const isTargetActive = idx === activeIdx;
    const finalized = isSessionFinalized(sess);
    const beforeCounted = countProgressItems(sess);
    const cleanForRehydrate: StoredSessionPayload = { ...(sess as StoredSessionPayload) };
    delete cleanForRehydrate._itemsInIdb;
    delete cleanForRehydrate._postedItemsInIdb;
    delete cleanForRehydrate._isBootPlaceholder;

    const rehydrated = rehydrateSessionWithCatalog(
      cleanForRehydrate,
      dbItems,
      isTargetActive && !finalized
    ).session;
    const afterCounted = countProgressItems(rehydrated);
    if (isTargetActive && !finalized && afterCounted > beforeCounted) {
      recoveredCountedSkus = afterCounted - beforeCounted;
    }
    return rehydrated;
  });

  syncFinalizedLedgerFromSessions(mergedSessions);
  const finalActive = mergedSessions[activeIdx] || mergedSessions[0];
  setActiveSessionId(finalActive.id);
  saveAllSessions(mergedSessions, true);

  return {
    sessions: mergedSessions,
    activeSession: finalActive,
    recoveredCountedSkus,
  };
}

export function getActiveSessionId(): string {
  return localStorage.getItem(ACTIVE_SESSION_ID_KEY) || '';
}

export function setActiveSessionId(id: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ACTIVE_SESSION_ID_KEY, id);
  } catch {
    try {
      freeLocalStorageSpaceForCriticalData('sales');
      localStorage.setItem(ACTIVE_SESSION_ID_KEY, id);
    } catch {
      // Ignore quota error
    }
  }
}

export function getActiveSession(): InventorySession {
  const sessions = loadAllSessions();
  const activeId = getActiveSessionId();
  const found = sessions.find((s) => s.id === activeId);
  if (found) return found;
  if (sessions.length > 0) return sessions[0];

  // If no count sessions exist yet, return an in-memory catalog workspace holder
  return createCatalogWorkspaceSession(getLocalProductsSync());
}

export interface UpdateSessionOptions {
  skipCatalogDbSave?: boolean;
  changedItems?: InventoryItem[];
  fastCountUpdate?: boolean;
}

export function updateSession(
  updated: InventorySession,
  options?: UpdateSessionOptions
): InventorySession {
  const sessions = [...loadAllSessions()];
  const index = sessions.findIndex((s) => s.id === updated.id);
  const existingSession = index >= 0 ? sessions[index] : undefined;
  const now = new Date().toISOString();
  const rawCleanedItems = options?.fastCountUpdate
    ? updated.items
    : Array.isArray(updated.items)
    ? updated.items.filter((item) => item && !isPlaceholderItemSku(item.sku))
    : [];
  const rawCleanedPosted = options?.fastCountUpdate
    ? updated.postedItems
    : Array.isArray(updated.postedItems)
    ? updated.postedItems.filter((item) => item && !isPlaceholderItemSku(item.sku))
    : updated.postedItems;

  // Enforce strict immutability: once a session is finalized/posted, it can NEVER revert to active
  // or accumulate stray countedQty values on its live items array.
  const wasAlreadyFinalized = isSessionFinalized(existingSession);
  const ledgerEntry = updated.id ? loadFinalizedSessionLedger()[updated.id] : undefined;
  const shouldRemainFinalized = wasAlreadyFinalized || isSessionFinalized(updated);

  const cleanedItems = shouldRemainFinalized
    ? rawCleanedItems.map((item) =>
        item && (item.countedQty > 0 || item.lastScannedAt || item.locationCounts)
          ? {
              ...item,
              countedQty: 0,
              locationCounts: undefined,
              lastScannedAt: undefined,
            }
          : item
      )
    : rawCleanedItems;

  const cleanedPosted =
    shouldRemainFinalized
      ? Array.isArray(rawCleanedPosted) && rawCleanedPosted.length > 0
        ? rawCleanedPosted
        : existingSession?.postedItems
      : rawCleanedPosted;

  const sessionWithTime: InventorySession = {
    ...updated,
    ...(shouldRemainFinalized
      ? {
          status: 'completed' as const,
          isPosted: true,
          postedAt: updated.postedAt || existingSession?.postedAt || ledgerEntry?.postedAt || now,
          postedMode: updated.postedMode || existingSession?.postedMode || ledgerEntry?.postedMode,
        }
      : {}),
    items: cleanedItems,
    ...(cleanedPosted ? { postedItems: cleanedPosted } : {}),
    updatedAt: now,
  };

  if (shouldRemainFinalized) {
    recordFinalizedSessionInLedger(sessionWithTime);
  }

  // Finalized sessions ALWAYS flush immediately (never debounced) so status is persisted right away
  const immediateSave = shouldRemainFinalized || !options?.fastCountUpdate;

  if (index >= 0) {
    sessions[index] = sessionWithTime;
    saveAllSessions(sessions, immediateSave);
  } else if (!isEmptyBootPlaceholderSession(updated)) {
    sessions.unshift(sessionWithTime);
    saveAllSessions(sessions, immediateSave);
  }

  if (!options?.skipCatalogDbSave) {
    const itemsToPersist =
      options?.changedItems && options.changedItems.length > 0
        ? shouldRemainFinalized
          ? options.changedItems.map((item) => ({
              ...item,
              countedQty: 0,
              locationCounts: undefined,
              lastScannedAt: undefined,
            }))
          : options.changedItems
        : cleanedItems;
    if (itemsToPersist.length > 0) {
      saveProductsToLocalDb(itemsToPersist)
        .then(() => {
          scheduleAutoSyncToGoogleDrive();
        })
        .catch(() => {});
    } else {
      scheduleAutoSyncToGoogleDrive();
    }
  } else {
    scheduleAutoSyncToGoogleDrive();
  }

  return sessionWithTime;
}

export function createNewSession(
  name: string,
  sourceCatalogItems?: InventoryItem[],
  counterName?: string
): InventorySession {
  const baseCatalog =
    sourceCatalogItems && sourceCatalogItems.length > 0
      ? sourceCatalogItems
      : getLocalProductsSync();

  const freshItems: InventoryItem[] = baseCatalog.map((item) => ({
    ...item,
    countedQty: 0,
    locationCounts: undefined,
    lastScannedAt: undefined,
  }));

  const resolvedCounter =
    counterName !== undefined ? counterName.trim() : getCounterName() || '';
  if (counterName !== undefined) {
    saveCounterName(resolvedCounter || null);
  }

  const newSession: InventorySession = {
    id: `session_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
    name: name.trim() || formatDefaultCountName(),
    counterName: resolvedCounter || undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'active',
    isPosted: false,
    items: freshItems,
    history: [],
  };

  const sessions = [...loadAllSessions()];
  sessions.unshift(newSession);
  setActiveSessionId(newSession.id);
  saveAllSessions(sessions, true);
  if (freshItems.length > 0) {
    saveProductsToLocalDb(freshItems)
      .then(() => {
        scheduleAutoSyncToGoogleDrive();
      })
      .catch(() => {});
  } else {
    scheduleAutoSyncToGoogleDrive();
  }
  return newSession;
}

export function deleteSession(id: string): InventorySession[] {
  recordDeletedSessionTombstone(id);
  removeFinalizedSessionFromLedger(id);
  const sessions = loadAllSessions().filter((s) => s.id !== id);
  if (sessions.length > 0) {
    const currentActive = getActiveSessionId();
    if (currentActive === id || !sessions.some((s) => s.id === currentActive)) {
      setActiveSessionId(sessions[0].id);
    }
  } else {
    setActiveSessionId('');
  }
  saveAllSessions(sessions, true);
  scheduleAutoSyncToGoogleDrive();
  return sessions;
}

/**
 * Returns true if the given session represents an active inventory count in progress.
 * Auto-generated boot placeholder sessions (`session_existing_*`, `session_main_*`)
 * are only considered in progress once at least one item has count progress or scan history exists,
 * whereas explicitly started count sessions (`createNewSession`) are in progress until finalized/posted or deleted.
 */
export function isCountSessionInProgress(session?: InventorySession | null): boolean {
  if (!session) return false;
  if (isSessionFinalized(session)) return false;

  const hasProgress =
    (Array.isArray(session.items) && session.items.some((item) => hasItemCountProgress(item))) ||
    (Array.isArray(session.history) &&
      session.history.some((h) => h && h.actionType !== 'finalize_counts' && h.actionType !== 'reset'));

  if (session.id === 'session_catalog_ workspace') {
    return hasProgress;
  }

  const isBootPlaceholder =
    session.id.startsWith('session_existing_') ||
    session.id.startsWith('session_main_') ||
    session.id.startsWith('session_demo_');

  if (isBootPlaceholder) {
    return hasProgress;
  }

  return true;
}

/**
 * Returns true if there is currently any inventory count in progress.
 */
export function hasCountInProgress(sessionsList?: InventorySession[]): boolean {
  const list = sessionsList ?? loadAllSessions();
  return Array.isArray(list) && list.some((s) => isCountSessionInProgress(s));
}

