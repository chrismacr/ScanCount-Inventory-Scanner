import {
  InventoryItem,
  InventorySession,
  MicroBizSaleRecord,
  MicroBizSaleSource,
  MicroBizSalesSyncResult,
  ReceivingInvoice,
  ImportSalesDeltaItem,
  ImportSalesComparisonSummary,
  InternalTransferPO,
  InternalTransferLineItem,
  ProductCostChangeRecord,
  ShelfSalesReplenishmentSummary,
} from '../types/inventory';
import { applySalesToTrackedLotsFefo } from '../utils/lotDecoder';
import {
  loadManagedVendors,
  resolveVendorDisplayName,
  valuesMatchVendorId,
} from '../utils/categories';
import { getSaleRecordEffectiveTimeBounds } from '../utils/dbfParser';
import { enqueueSoldItemsToShelfReplenishment } from '../utils/shelfReplenishment';
import { getCombinedLocations, loadLocations, saveLocations } from '../utils/locations';
import {
  LOCATIONS_UPDATED_EVENT,
  RestoreProductLocationsResult,
  applyProductLocationsRestore,
  exportProductLocationsBackupJson,
  mergeLocationRecords,
  parseProductLocationsBackupJson,
} from '../utils/locationsBackup';
import {
  barcodesMatchWithCheckDigit,
  findItemByBarcodeWithCheckDigit,
} from '../utils/barcodeMatch';

const LOCAL_CATALOG_STORAGE_KEY = 'scancount_local_product_catalog_v1';
const MICROBIZ_SALES_STORAGE_KEY = 'scancount_microbiz_sales_v1';
const RECEIVING_INVOICES_STORAGE_KEY = 'scancount_receiving_invoices_v1';
const INTERNAL_TRANSFER_POS_STORAGE_KEY = 'scancount_internal_transfer_pos_v1';
const COST_CHANGE_LOG_STORAGE_KEY = 'scancount_cost_change_log_v1';
const COST_CHANGE_CLEARED_AT_STORAGE_KEY = 'scancount_cost_change_cleared_at_v1';
const IDB_NAME = 'scancount_offline_db';
const IDB_VERSION = 3;
const STORE_PRODUCTS = 'products';
const STORE_SALES = 'sales_records';
const STORE_SESSIONS = 'inventory_sessions';


export interface LocalDbRecord extends InventoryItem {
  skuKey: string;
  updatedAt: string;
}

/**
 * Normalizes a SKU/Barcode into a canonical lowercase key for deduplicated storage.
 */
export function normalizeSkuKey(sku: string, fallbackId?: string): string {
  const clean = (sku || '').trim().toLowerCase();
  if (clean) return clean;
  return (fallbackId || `item_${Date.now()}`).trim().toLowerCase();
}

let cachedIdbInstance: IDBDatabase | null = null;
let cachedIdbOpenPromise: Promise<IDBDatabase | null> | null = null;

function resetIndexedDbConnection(): void {
  if (cachedIdbInstance) {
    try {
      cachedIdbInstance.close();
    } catch {
      // Ignore close errors
    }
    cachedIdbInstance = null;
  }
  cachedIdbOpenPromise = null;
}

/**
 * Frees space in localStorage when a critical write (like finalized count sessions)
 * hits QuotaExceededError, by removing redundant mirrors that are already authoritatively
 * persisted in IndexedDB.
 */
export function freeLocalStorageSpaceForCriticalData(level: 'sales' | 'catalog'): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (level === 'sales') {
      if (localStorage.getItem(MICROBIZ_SALES_STORAGE_KEY) !== null) {
        localStorage.removeItem(MICROBIZ_SALES_STORAGE_KEY);
        return true;
      }
      return false;
    }
    if (level === 'catalog' && 'indexedDB' in window) {
      if (localStorage.getItem(LOCAL_CATALOG_STORAGE_KEY) !== null) {
        localStorage.removeItem(LOCAL_CATALOG_STORAGE_KEY);
        return true;
      }
    }
  } catch {
    // Ignore storage removal errors
  }
  return false;
}

/**
 * Opens and caches a single IndexedDB connection for offline product, sales, and session storage.
 * Handles onversionchange, onclose, onblocked, and timeouts so write queues can never deadlock.
 */
function openIndexedDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }

  if (cachedIdbInstance) {
    return Promise.resolve(cachedIdbInstance);
  }

  if (cachedIdbOpenPromise) {
    return cachedIdbOpenPromise;
  }

  cachedIdbOpenPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      if (!db) {
        cachedIdbOpenPromise = null;
      }
      resolve(db);
    };

    const timeoutId = window.setTimeout(() => {
      console.warn('IndexedDB open timed out; falling back to localStorage mirror.');
      finish(null);
    }, 6000);

    try {
      const request = window.indexedDB.open(IDB_NAME, IDB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_PRODUCTS)) {
          const store = db.createObjectStore(STORE_PRODUCTS, { keyPath: 'skuKey' });
          store.createIndex('sku', 'sku', { unique: false });
          store.createIndex('vendorSku', 'vendorSku', { unique: false });
          store.createIndex('category', 'category', { unique: false });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SALES)) {
          const salesStore = db.createObjectStore(STORE_SALES, { keyPath: 'id' });
          salesStore.createIndex('sku', 'sku', { unique: false });
          salesStore.createIndex('timestamp', 'timestamp', { unique: false });
          salesStore.createIndex('sourceFileName', 'sourceFileName', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
          const sessionStore = db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
          sessionStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };

      request.onblocked = () => {
        console.warn('IndexedDB open blocked by another connection/tab.');
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close error
          }
          if (cachedIdbInstance === db) {
            cachedIdbInstance = null;
            cachedIdbOpenPromise = null;
          }
        };
        db.onclose = () => {
          if (cachedIdbInstance === db) {
            cachedIdbInstance = null;
            cachedIdbOpenPromise = null;
          }
        };
        cachedIdbInstance = db;
        finish(db);
      };

      request.onerror = () => {
        console.warn('IndexedDB unavailable, falling back to localStorage mirror:', request.error);
        finish(null);
      };
    } catch (err) {
      console.warn('Error opening IndexedDB:', err);
      finish(null);
    }
  });

  return cachedIdbOpenPromise;
}

/**
 * Returns true if a SKU contains "item-" (case-insensitive placeholder SKU).
 */
export function isItemPrefixSku(sku?: string | null): boolean {
  if (!sku) return false;
  return /item-/i.test(sku.trim());
}

let cachedLocalCatalog: InventoryItem[] | null = null;
let cachedCatalogIndexByKey: Map<string, number> | null = null;
let localCatalogWriteTimer: ReturnType<typeof setTimeout> | null = null;

function rebuildCatalogIndexMap(items: InventoryItem[]): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    map.set(normalizeSkuKey(item.sku, item.id), i);
  }
  cachedCatalogIndexByKey = map;
  return map;
}

function flushLocalCatalogToStorage(items: InventoryItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_CATALOG_STORAGE_KEY, JSON.stringify(items));
  } catch (err) {
    console.warn('Failed to write local product catalog to localStorage (quota or privacy mode):', err);
  }
}

if (typeof window !== 'undefined') {
  const flushCatalogOnExit = () => {
    if (localCatalogWriteTimer !== null) {
      clearTimeout(localCatalogWriteTimer);
      localCatalogWriteTimer = null;
      if (cachedLocalCatalog) {
        flushLocalCatalogToStorage(cachedLocalCatalog);
      }
    }
  };
  window.addEventListener('pagehide', flushCatalogOnExit);
  window.addEventListener('beforeunload', flushCatalogOnExit);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushCatalogOnExit();
    }
  });
}

/**
 * Synchronously reads the local product catalog mirror from memory cache or localStorage,
 * automatically stripping out any placeholder SKUs containing "item-".
 */
export function getLocalProductsSync(): InventoryItem[] {
  if (cachedLocalCatalog !== null) {
    return cachedLocalCatalog;
  }
  try {
    const raw = localStorage.getItem(LOCAL_CATALOG_STORAGE_KEY);
    if (!raw) {
      cachedLocalCatalog = [];
      cachedCatalogIndexByKey = new Map();
      return cachedLocalCatalog;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedLocalCatalog = [];
      cachedCatalogIndexByKey = new Map();
      return cachedLocalCatalog;
    }
    const filtered = parsed.filter((item: InventoryItem) => !isItemPrefixSku(item?.sku));
    cachedLocalCatalog = filtered;
    rebuildCatalogIndexMap(filtered);
    if (filtered.length !== parsed.length) {
      flushLocalCatalogToStorage(filtered);
    }
    return filtered;
  } catch (err) {
    console.warn('Failed to read local product catalog from localStorage:', err);
    return [];
  }
}

/**
 * Updates the in-memory local product catalog immediately and persists to localStorage without blocking input.
 */
export function setLocalProductsSync(
  items: InventoryItem[],
  immediate = false,
  alreadyClean = false
): void {
  const cleanItems = alreadyClean ? items : items.filter((item) => !isItemPrefixSku(item?.sku));
  cachedLocalCatalog = cleanItems;
  if (!alreadyClean) {
    cachedCatalogIndexByKey = null;
  }
  if (localCatalogWriteTimer !== null) {
    clearTimeout(localCatalogWriteTimer);
    localCatalogWriteTimer = null;
  }
  if (immediate || typeof window === 'undefined') {
    flushLocalCatalogToStorage(cleanItems);
  } else {
    localCatalogWriteTimer = setTimeout(() => {
      localCatalogWriteTimer = null;
      flushLocalCatalogToStorage(cleanItems);
    }, 800);
  }
}

/**
 * Returns the number of unique products stored in the local offline database.
 */
export function getLocalCatalogCount(): number {
  return getLocalProductsSync().length;
}

/**
 * Reads all products from IndexedDB (with automatic fallback to the localStorage mirror),
 * automatically purging any records whose SKU contains "item-".
 */
export async function loadLocalProductsFromDb(): Promise<InventoryItem[]> {
  await flushPendingIndexedDbProductWrites();
  const db = await openIndexedDb();
  if (!db) {
    return getLocalProductsSync();
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_PRODUCTS, 'readonly');
      const store = tx.objectStore(STORE_PRODUCTS);
      const req = store.getAll();

      req.onsuccess = () => {
        const records = (req.result || []) as LocalDbRecord[];
        if (records.length > 0) {
          const invalidKeys: string[] = [];
          const validItems: InventoryItem[] = [];
          for (const rec of records) {
            const { skuKey, updatedAt: _u, ...rest } = rec;
            if (isItemPrefixSku(rest.sku) || isItemPrefixSku(skuKey)) {
              invalidKeys.push(skuKey);
            } else {
              validItems.push(rest);
            }
          }
          if (invalidKeys.length > 0) {
            try {
              const delTx = db.transaction(STORE_PRODUCTS, 'readwrite');
              const delStore = delTx.objectStore(STORE_PRODUCTS);
              invalidKeys.forEach((k) => delStore.delete(k));
            } catch {
              // Ignore cleanup tx error
            }
          }
          setLocalProductsSync(validItems);
          resolve(validItems);
        } else {
          const fallback = getLocalProductsSync();
          resolve(fallback);
        }
      };

      req.onerror = () => {
        resolve(getLocalProductsSync());
      };
    } catch {
      resolve(getLocalProductsSync());
    }
  });
}

let productsIdbWriteQueue: Promise<void> = Promise.resolve();

/**
 * Waits for all queued IndexedDB product catalog writes to finish committing.
 */
export function flushPendingIndexedDbProductWrites(): Promise<void> {
  return productsIdbWriteQueue.catch(() => {});
}

function enqueueProductsIdbPut(records: LocalDbRecord[]): Promise<void> {
  if (records.length === 0) return Promise.resolve();
  const writeOp = productsIdbWriteQueue
    .catch(() => {})
    .then(async () => {
      const runTx = async (allowRetry: boolean): Promise<void> => {
        const db = await openIndexedDb();
        if (!db) return;
        let shouldRetry = false;
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            if (timeoutId !== null) window.clearTimeout(timeoutId);
            resolve();
          };
          const timeoutId =
            typeof window !== 'undefined'
              ? window.setTimeout(() => {
                  console.warn('IndexedDB products write timed out.');
                  done();
                }, 15000)
              : null;
          try {
            const tx = db.transaction(STORE_PRODUCTS, 'readwrite');
            const store = tx.objectStore(STORE_PRODUCTS);
            for (const record of records) {
              store.put(record);
            }
            tx.oncomplete = () => done();
            tx.onerror = () => {
              console.warn('IndexedDB products write error:', tx.error);
              done();
            };
            tx.onabort = () => {
              console.warn('IndexedDB products write aborted:', tx.error);
              done();
            };
          } catch (err: any) {
            if (allowRetry && err?.name === 'InvalidStateError') {
              resetIndexedDbConnection();
              shouldRetry = true;
            } else {
              console.warn('IndexedDB products transaction failed:', err);
            }
            done();
          }
        });
        if (shouldRetry) {
          await runTx(false);
        }
      };
      await runTx(true);
    });
  productsIdbWriteQueue = writeOp;
  return writeOp;
}

/**
 * Saves or merges an array of products into the Local Offline Product Database (both IndexedDB & localStorage).
 */
export async function saveProductsToLocalDb(
  rawNewItems: InventoryItem[],
  options?: { sourceLabel?: string; immediateMirror?: boolean }
): Promise<{ success: boolean; savedCount: number; totalCatalogCount: number }> {
  const newItems = Array.isArray(rawNewItems)
    ? rawNewItems.filter((item) => !isItemPrefixSku(item?.sku))
    : [];
  if (newItems.length === 0) {
    const current = getLocalProductsSync();
    return { success: true, savedCount: 0, totalCatalogCount: current.length };
  }

  const nowIso = new Date().toISOString();
  const existingItems =
    cachedLocalCatalog !== null && cachedLocalCatalog.length > 0
      ? cachedLocalCatalog
      : await loadLocalProductsFromDb();
  const detectedCostChanges: Array<{
    item: InventoryItem;
    previousCost: number;
    newCost: number;
    source: string;
    changedAt: string;
  }> = [];

  // Fast O(1) incremental path when updating a small batch (e.g., 1 counted item on the Count screen)
  if (newItems.length <= 25 && existingItems.length > 0) {
    const indexMap =
      cachedCatalogIndexByKey && cachedCatalogIndexByKey.size === existingItems.length
        ? cachedCatalogIndexByKey
        : rebuildCatalogIndexMap(existingItems);

    let nextCatalog: InventoryItem[] | null = null;
    const changedRecords: Array<{ key: string; item: InventoryItem }> = [];

    for (const item of newItems) {
      const key = normalizeSkuKey(item.sku, item.id);
      const existingIdx = indexMap.get(key);
      const prev = existingIdx !== undefined ? existingItems[existingIdx] : undefined;

      const mergedAltBarcodes =
        item.alternateBarcodes !== undefined
          ? Array.from(
              new Set(
                item.alternateBarcodes
                  .map((b) => (b || '').trim())
                  .filter(
                    (b) =>
                      b.length > 0 &&
                      b.toLowerCase() !== (item.sku || prev?.sku || '').trim().toLowerCase()
                  )
              )
            )
          : prev?.alternateBarcodes;
      const isCountCleared =
        typeof item.countedQty === 'number' &&
        item.countedQty === 0 &&
        item.lastScannedAt === undefined &&
        item.locationCounts === undefined;
      const mergedLocationCounts = isCountCleared
        ? undefined
        : item.locationCounts !== undefined
        ? item.locationCounts
        : prev?.locationCounts;

      const nextCost = typeof item.cost === 'number' && !isNaN(item.cost) ? item.cost : prev?.cost;
      const prevCostValid = Boolean(
        prev && typeof prev.cost === 'number' && !isNaN(prev.cost) && prev.cost > 0
      );
      const nextCostValid = Boolean(typeof nextCost === 'number' && !isNaN(nextCost) && nextCost > 0);
      const didCostChange = Boolean(
        prevCostValid &&
          nextCostValid &&
          Math.round(nextCost! * 100) !== Math.round(prev!.cost! * 100)
      );
      const resolvedPreviousCost = didCostChange
        ? prev!.cost
        : item.previousCost !== undefined
        ? item.previousCost
        : prev?.previousCost;
      const resolvedCostChangedAt = didCostChange
        ? item.costChangedAt || nowIso
        : item.costChangedAt || prev?.costChangedAt;
      const resolvedCostChangeSource = didCostChange
        ? item.costChangeSource || options?.sourceLabel || 'Manual Edit'
        : item.costChangeSource || prev?.costChangeSource;

      const merged: InventoryItem = {
        ...(prev || {}),
        ...item,
        id: item.id || prev?.id || `item_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        sku: (item.sku || prev?.sku || 'UNKNOWN').trim(),
        caseBarcode:
          item.caseBarcode !== undefined
            ? item.caseBarcode.trim() || undefined
            : prev?.caseBarcode,
        alternateBarcodes:
          mergedAltBarcodes && mergedAltBarcodes.length > 0 ? mergedAltBarcodes : undefined,
        vendor: item.vendor !== undefined ? item.vendor : prev?.vendor,
        vendorSku: item.vendorSku !== undefined ? item.vendorSku : prev?.vendorSku,
        name: (item.name || prev?.name || 'Unnamed Product').trim(),
        size: item.size !== undefined ? item.size : prev?.size,
        category: item.category !== undefined ? item.category : prev?.category,
        itemType:
          'itemType' in item
            ? item.itemType && item.itemType.trim()
              ? item.itemType.trim()
              : undefined
            : prev?.itemType,
        location: item.location !== undefined ? item.location : prev?.location,
        locationCounts: mergedLocationCounts,
        expectedQty:
          typeof item.expectedQty === 'number' && !isNaN(item.expectedQty)
            ? item.expectedQty
            : prev?.expectedQty ?? 0,
        countedQty:
          typeof item.countedQty === 'number' && !isNaN(item.countedQty)
            ? item.countedQty
            : prev?.countedQty ?? 0,
        cost: nextCost,
        previousCost: resolvedPreviousCost,
        costChangedAt: resolvedCostChangedAt,
        costChangeSource: resolvedCostChangeSource,
        dayPrice:
          typeof item.dayPrice === 'number' && !isNaN(item.dayPrice)
            ? item.dayPrice
            : prev?.dayPrice,
        sellingPrice:
          typeof item.sellingPrice === 'number' && !isNaN(item.sellingPrice)
            ? item.sellingPrice
            : prev?.sellingPrice,
        unit: item.unit !== undefined ? item.unit : prev?.unit,
        unitsPerCase:
          typeof item.unitsPerCase === 'number' && !isNaN(item.unitsPerCase)
            ? item.unitsPerCase
            : prev?.unitsPerCase,
        minStock:
          'minStock' in item
            ? typeof item.minStock === 'number' && !isNaN(item.minStock) && item.minStock > 0
              ? item.minStock
              : undefined
            : prev?.minStock,
        notes: item.notes !== undefined ? item.notes : prev?.notes,
        lastScannedAt: isCountCleared ? undefined : item.lastScannedAt || prev?.lastScannedAt,
        isNewItem: item.isNewItem !== undefined ? item.isNewItem : prev?.isNewItem,
        unitsSoldMtd: item.unitsSoldMtd !== undefined ? item.unitsSoldMtd : prev?.unitsSoldMtd,
        unitsSoldYtd: item.unitsSoldYtd !== undefined ? item.unitsSoldYtd : prev?.unitsSoldYtd,
        totalUnitsSoldTracked:
          item.totalUnitsSoldTracked !== undefined
            ? item.totalUnitsSoldTracked
            : prev?.totalUnitsSoldTracked,
        lastSoldAt: item.lastSoldAt || prev?.lastSoldAt,
        avgDailySales:
          item.avgDailySales !== undefined ? item.avgDailySales : prev?.avgDailySales,
        onOrderQty: item.onOrderQty !== undefined ? item.onOrderQty : prev?.onOrderQty,
        lastImportedQty:
          item.lastImportedQty !== undefined ? item.lastImportedQty : prev?.lastImportedQty,
        lastImportedAt: item.lastImportedAt || prev?.lastImportedAt,
        receivedSinceLastImport:
          item.receivedSinceLastImport !== undefined
            ? item.receivedSinceLastImport
            : prev?.receivedSinceLastImport,
        lastImportSalesDelta:
          item.lastImportSalesDelta !== undefined
            ? item.lastImportSalesDelta
            : prev?.lastImportSalesDelta,
      };

      if (didCostChange && prev?.cost && nextCost) {
        detectedCostChanges.push({
          item: merged,
          previousCost: prev.cost,
          newCost: nextCost,
          source: resolvedCostChangeSource || 'Manual Edit',
          changedAt: resolvedCostChangedAt || nowIso,
        });
      }

      const hasChanged =
        !prev ||
        prev.countedQty !== merged.countedQty ||
        prev.expectedQty !== merged.expectedQty ||
        prev.lastScannedAt !== merged.lastScannedAt ||
        prev.location !== merged.location ||
        prev.name !== merged.name ||
        prev.category !== merged.category ||
        prev.itemType !== merged.itemType ||
        prev.dayPrice !== merged.dayPrice ||
        prev.sellingPrice !== merged.sellingPrice ||
        prev.cost !== merged.cost ||
        prev.previousCost !== merged.previousCost ||
        prev.costChangedAt !== merged.costChangedAt ||
        prev.costChangeSource !== merged.costChangeSource ||
        prev.minStock !== merged.minStock ||
        prev.vendor !== merged.vendor ||
        prev.vendorSku !== merged.vendorSku ||
        prev.size !== merged.size ||
        prev.unitsPerCase !== merged.unitsPerCase ||
        prev.caseBarcode !== merged.caseBarcode ||
        prev.notes !== merged.notes ||
        prev.floorShelfCapacity !== merged.floorShelfCapacity ||
        prev.backroomCapacity !== merged.backroomCapacity ||
        prev.repackSourceSku !== merged.repackSourceSku ||
        prev.repackTargetSku !== merged.repackTargetSku ||
        prev.repackTarget6PkSku !== merged.repackTarget6PkSku ||
        prev.repackTarget8PkSku !== merged.repackTarget8PkSku ||
        prev.looseCansBuffer !== merged.looseCansBuffer ||
        JSON.stringify(prev.locationCounts) !== JSON.stringify(merged.locationCounts) ||
        JSON.stringify(prev.alternateBarcodes) !== JSON.stringify(merged.alternateBarcodes);

      if (hasChanged) {
        if (!nextCatalog) {
          nextCatalog = existingItems.slice();
        }
        if (existingIdx !== undefined) {
          nextCatalog[existingIdx] = merged;
        } else {
          indexMap.set(key, nextCatalog.length);
          nextCatalog.push(merged);
        }
        changedRecords.push({ key, item: merged });
      }
    }

    if (detectedCostChanges.length > 0) {
      recordProductCostChangeBatch(detectedCostChanges);
    }

    const finalCatalog = nextCatalog || existingItems;
    if (nextCatalog) {
      setLocalProductsSync(finalCatalog, Boolean(options?.immediateMirror), true);
    }

    if (changedRecords.length > 0) {
      const recordsToPut: LocalDbRecord[] = changedRecords.map(({ key, item: mergedItem }) => ({
        ...mergedItem,
        skuKey: key,
        updatedAt: nowIso,
      }));
      await enqueueProductsIdbPut(recordsToPut);
    }

    return {
      success: true,
      savedCount: newItems.length,
      totalCatalogCount: finalCatalog.length,
    };
  }

  const catalogMap = new Map<string, InventoryItem>();

  for (const item of existingItems) {
    if (isItemPrefixSku(item.sku)) continue;
    const key = normalizeSkuKey(item.sku, item.id);
    catalogMap.set(key, item);
  }

  const changedKeys = new Set<string>();

  for (const item of newItems) {
    const key = normalizeSkuKey(item.sku, item.id);
    const prev = catalogMap.get(key);
    const mergedAltBarcodes =
      item.alternateBarcodes !== undefined
        ? Array.from(
            new Set(
              item.alternateBarcodes
                .map((b) => (b || '').trim())
                .filter(
                  (b) =>
                    b.length > 0 &&
                    b.toLowerCase() !== (item.sku || prev?.sku || '').trim().toLowerCase()
                )
            )
          )
        : prev?.alternateBarcodes;
    const isCountCleared =
      typeof item.countedQty === 'number' &&
      item.countedQty === 0 &&
      item.lastScannedAt === undefined &&
      item.locationCounts === undefined;
    const mergedLocationCounts = isCountCleared
      ? undefined
      : item.locationCounts !== undefined
      ? item.locationCounts
      : prev?.locationCounts;

    const merged: InventoryItem = {
      ...(prev || {}),
      ...item,
      id: item.id || prev?.id || `item_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sku: (item.sku || prev?.sku || 'UNKNOWN').trim(),
      caseBarcode:
        item.caseBarcode !== undefined
          ? item.caseBarcode.trim() || undefined
          : prev?.caseBarcode,
      alternateBarcodes:
        mergedAltBarcodes && mergedAltBarcodes.length > 0 ? mergedAltBarcodes : undefined,
      vendor: item.vendor !== undefined ? item.vendor : prev?.vendor,
      vendorSku: item.vendorSku !== undefined ? item.vendorSku : prev?.vendorSku,
      name: (item.name || prev?.name || 'Unnamed Product').trim(),
      size: item.size !== undefined ? item.size : prev?.size,
      category: item.category !== undefined ? item.category : prev?.category,
      itemType:
        'itemType' in item
          ? item.itemType && item.itemType.trim()
            ? item.itemType.trim()
            : undefined
          : prev?.itemType,
      location: item.location !== undefined ? item.location : prev?.location,
      locationCounts: mergedLocationCounts,
      expectedQty:
        typeof item.expectedQty === 'number' && !isNaN(item.expectedQty)
          ? item.expectedQty
          : prev?.expectedQty ?? 0,
      countedQty:
        typeof item.countedQty === 'number' && !isNaN(item.countedQty)
          ? item.countedQty
          : prev?.countedQty ?? 0,
      cost: typeof item.cost === 'number' && !isNaN(item.cost) ? item.cost : prev?.cost,
      previousCost:
        prev &&
        typeof prev.cost === 'number' &&
        !isNaN(prev.cost) &&
        prev.cost > 0 &&
        typeof item.cost === 'number' &&
        !isNaN(item.cost) &&
        item.cost > 0 &&
        Math.round(item.cost * 100) !== Math.round(prev.cost * 100)
          ? prev.cost
          : item.previousCost !== undefined
          ? item.previousCost
          : prev?.previousCost,
      costChangedAt:
        prev &&
        typeof prev.cost === 'number' &&
        !isNaN(prev.cost) &&
        prev.cost > 0 &&
        typeof item.cost === 'number' &&
        !isNaN(item.cost) &&
        item.cost > 0 &&
        Math.round(item.cost * 100) !== Math.round(prev.cost * 100)
          ? item.costChangedAt || nowIso
          : item.costChangedAt || prev?.costChangedAt,
      costChangeSource:
        prev &&
        typeof prev.cost === 'number' &&
        !isNaN(prev.cost) &&
        prev.cost > 0 &&
        typeof item.cost === 'number' &&
        !isNaN(item.cost) &&
        item.cost > 0 &&
        Math.round(item.cost * 100) !== Math.round(prev.cost * 100)
          ? item.costChangeSource || options?.sourceLabel || 'Catalog Sync'
          : item.costChangeSource || prev?.costChangeSource,
      dayPrice:
        typeof item.dayPrice === 'number' && !isNaN(item.dayPrice)
          ? item.dayPrice
          : prev?.dayPrice,
      sellingPrice:
        typeof item.sellingPrice === 'number' && !isNaN(item.sellingPrice)
          ? item.sellingPrice
          : prev?.sellingPrice,
      unit: item.unit !== undefined ? item.unit : prev?.unit,
      unitsPerCase:
        typeof item.unitsPerCase === 'number' && !isNaN(item.unitsPerCase)
          ? item.unitsPerCase
          : prev?.unitsPerCase,
      minStock:
        'minStock' in item
          ? typeof item.minStock === 'number' && !isNaN(item.minStock) && item.minStock > 0
            ? item.minStock
            : undefined
          : prev?.minStock,
      notes: item.notes !== undefined ? item.notes : prev?.notes,
      lastScannedAt: isCountCleared ? undefined : item.lastScannedAt || prev?.lastScannedAt,
      isNewItem: item.isNewItem !== undefined ? item.isNewItem : prev?.isNewItem,
      unitsSoldMtd: item.unitsSoldMtd !== undefined ? item.unitsSoldMtd : prev?.unitsSoldMtd,
      unitsSoldYtd: item.unitsSoldYtd !== undefined ? item.unitsSoldYtd : prev?.unitsSoldYtd,
      totalUnitsSoldTracked:
        item.totalUnitsSoldTracked !== undefined
          ? item.totalUnitsSoldTracked
          : prev?.totalUnitsSoldTracked,
      lastSoldAt: item.lastSoldAt || prev?.lastSoldAt,
      avgDailySales:
        item.avgDailySales !== undefined ? item.avgDailySales : prev?.avgDailySales,
      onOrderQty: item.onOrderQty !== undefined ? item.onOrderQty : prev?.onOrderQty,
      lastImportedQty:
        item.lastImportedQty !== undefined ? item.lastImportedQty : prev?.lastImportedQty,
      lastImportedAt: item.lastImportedAt || prev?.lastImportedAt,
      receivedSinceLastImport:
        item.receivedSinceLastImport !== undefined
          ? item.receivedSinceLastImport
          : prev?.receivedSinceLastImport,
      lastImportSalesDelta:
        item.lastImportSalesDelta !== undefined
          ? item.lastImportSalesDelta
          : prev?.lastImportSalesDelta,
    };

    if (
      prev &&
      typeof prev.cost === 'number' &&
      !isNaN(prev.cost) &&
      prev.cost > 0 &&
      typeof merged.cost === 'number' &&
      !isNaN(merged.cost) &&
      merged.cost > 0 &&
      Math.round(merged.cost * 100) !== Math.round(prev.cost * 100)
    ) {
      detectedCostChanges.push({
        item: merged,
        previousCost: prev.cost,
        newCost: merged.cost,
        source: merged.costChangeSource || options?.sourceLabel || 'Catalog Sync',
        changedAt: merged.costChangedAt || nowIso,
      });
    }

    const hasChanged =
      !prev ||
      prev.countedQty !== merged.countedQty ||
      prev.expectedQty !== merged.expectedQty ||
      prev.lastScannedAt !== merged.lastScannedAt ||
      prev.location !== merged.location ||
      prev.name !== merged.name ||
      prev.category !== merged.category ||
      prev.itemType !== merged.itemType ||
      prev.dayPrice !== merged.dayPrice ||
      prev.sellingPrice !== merged.sellingPrice ||
      prev.cost !== merged.cost ||
      prev.previousCost !== merged.previousCost ||
      prev.costChangedAt !== merged.costChangedAt ||
      prev.costChangeSource !== merged.costChangeSource ||
      prev.minStock !== merged.minStock ||
      prev.vendor !== merged.vendor ||
      prev.vendorSku !== merged.vendorSku ||
      prev.size !== merged.size ||
      prev.unitsPerCase !== merged.unitsPerCase ||
      prev.caseBarcode !== merged.caseBarcode ||
      prev.notes !== merged.notes ||
      prev.floorShelfCapacity !== merged.floorShelfCapacity ||
      prev.backroomCapacity !== merged.backroomCapacity ||
      prev.repackSourceSku !== merged.repackSourceSku ||
      prev.repackTargetSku !== merged.repackTargetSku ||
      prev.repackTarget6PkSku !== merged.repackTarget6PkSku ||
      prev.repackTarget8PkSku !== merged.repackTarget8PkSku ||
      prev.looseCansBuffer !== merged.looseCansBuffer ||
      JSON.stringify(prev.locationCounts) !== JSON.stringify(merged.locationCounts) ||
      JSON.stringify(prev.alternateBarcodes) !== JSON.stringify(merged.alternateBarcodes);

    if (hasChanged) {
      changedKeys.add(key);
    }
    catalogMap.set(key, merged);
  }

  if (detectedCostChanges.length > 0) {
    recordProductCostChangeBatch(detectedCostChanges);
  }

  const allItems = Array.from(catalogMap.values());
  setLocalProductsSync(allItems, Boolean(options?.immediateMirror));

  if (changedKeys.size > 0) {
    const recordsToPut: LocalDbRecord[] = [];
    for (const key of changedKeys) {
      const mergedItem = catalogMap.get(key);
      if (!mergedItem) continue;
      recordsToPut.push({
        ...mergedItem,
        skuKey: key,
        updatedAt: nowIso,
      });
    }
    await enqueueProductsIdbPut(recordsToPut);
  }

  return {
    success: true,
    savedCount: newItems.length,
    totalCatalogCount: allItems.length,
  };
}

let sessionsIdbWriteQueue: Promise<void> = Promise.resolve();

/**
 * Waits for all queued IndexedDB session writes to finish committing.
 */
export function flushPendingIndexedDbSessionWrites(): Promise<void> {
  return sessionsIdbWriteQueue.catch(() => {});
}

/**
 * Persists all inventory sessions and the active session ID directly to IndexedDB
 * so session counts and scan history are never lost due to localStorage 5MB quota limits.
 * Writes are strictly serialized so an older in-flight snapshot can never overwrite a newer finalized count.
 */
export function saveSessionsToIndexedDb(
  sessions: InventorySession[],
  activeSessionId?: string
): Promise<void> {
  const snapshot = sessions.map((session) => {
    const clean = { ...(session as any) };
    delete clean._compactItems;
    delete clean._compactPostedItems;
    delete clean._itemsInIdb;
    delete clean._postedItemsInIdb;
    return clean as InventorySession;
  });

  const writeOp = sessionsIdbWriteQueue
    .catch(() => {})
    .then(async () => {
      const runTx = async (allowRetry: boolean): Promise<void> => {
        const db = await openIndexedDb();
        if (!db || !db.objectStoreNames.contains(STORE_SESSIONS)) return;

        let shouldRetry = false;
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            if (timeoutId !== null) window.clearTimeout(timeoutId);
            resolve();
          };
          const timeoutId =
            typeof window !== 'undefined'
              ? window.setTimeout(() => {
                  console.warn('IndexedDB sessions write timed out.');
                  done();
                }, 15000)
              : null;
          try {
            const tx = db.transaction(STORE_SESSIONS, 'readwrite');
            const store = tx.objectStore(STORE_SESSIONS);
            const validIds = new Set<string>();

            snapshot.forEach((session, orderIndex) => {
              if (!session || !session.id) return;
              validIds.add(session.id);
              store.put({
                ...session,
                _orderIndex: orderIndex,
                _activeSessionId: activeSessionId || '',
              });
            });

            const keysReq = store.getAllKeys();
            keysReq.onsuccess = () => {
              const existingKeys = (keysReq.result || []) as string[];
              for (const k of existingKeys) {
                if (typeof k === 'string' && !validIds.has(k)) {
                  store.delete(k);
                }
              }
            };

            tx.oncomplete = () => done();
            tx.onerror = () => {
              console.warn('IndexedDB sessions write error:', tx.error);
              done();
            };
            tx.onabort = () => {
              console.warn('IndexedDB sessions write aborted:', tx.error);
              done();
            };
          } catch (err: any) {
            if (allowRetry && err?.name === 'InvalidStateError') {
              resetIndexedDbConnection();
              shouldRetry = true;
            } else {
              console.warn('IndexedDB sessions transaction failed:', err);
            }
            done();
          }
        });

        if (shouldRetry) {
          await runTx(false);
        }
      };

      await runTx(true);
    });

  sessionsIdbWriteQueue = writeOp;
  return writeOp;
}

/**
 * Loads all inventory sessions stored in IndexedDB.
 */
export async function loadSessionsFromIndexedDb(): Promise<{
  sessions: InventorySession[];
  activeSessionId: string;
}> {
  await flushPendingIndexedDbSessionWrites();
  const db = await openIndexedDb();
  if (!db || !db.objectStoreNames.contains(STORE_SESSIONS)) {
    return { sessions: [], activeSessionId: '' };
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_SESSIONS, 'readonly');
      const store = tx.objectStore(STORE_SESSIONS);
      const req = store.getAll();

      req.onsuccess = () => {
        const rawRecords = (req.result || []) as Array<
          InventorySession & { _orderIndex?: number; _activeSessionId?: string }
        >;
        if (rawRecords.length === 0) {
          resolve({ sessions: [], activeSessionId: '' });
          return;
        }

        rawRecords.sort((a, b) => {
          const idxA = typeof a._orderIndex === 'number' ? a._orderIndex : 9999;
          const idxB = typeof b._orderIndex === 'number' ? b._orderIndex : 9999;
          if (idxA !== idxB) return idxA - idxB;
          return (b.updatedAt || '').localeCompare(a.updatedAt || '');
        });

        let detectedActiveId = '';
        const cleaned: InventorySession[] = rawRecords
          .filter((rec) => rec && typeof rec.id === 'string' && Array.isArray(rec.items))
          .map((rec) => {
            if (!detectedActiveId && rec._activeSessionId) {
              detectedActiveId = rec._activeSessionId;
            }
            const { _orderIndex, _activeSessionId, ...sessionOnly } = rec;
            void _orderIndex;
            void _activeSessionId;
            return sessionOnly;
          });

        resolve({ sessions: cleaned, activeSessionId: detectedActiveId });
      };

      req.onerror = () => resolve({ sessions: [], activeSessionId: '' });
    } catch {
      resolve({ sessions: [], activeSessionId: '' });
    }
  });
}

/**
 * Deletes products by SKU from the Local Offline Product Database (both IndexedDB & localStorage).
 */
export async function deleteProductsFromLocalDb(
  skus: string[]
): Promise<{ success: boolean; deletedCount: number; totalCatalogCount: number }> {
  if (!Array.isArray(skus) || skus.length === 0) {
    const current = getLocalProductsSync();
    return { success: true, deletedCount: 0, totalCatalogCount: current.length };
  }

  const keysToDelete = new Set(skus.map((s) => normalizeSkuKey(s)));
  const existing = await loadLocalProductsFromDb();
  const remaining = existing.filter((item) => !keysToDelete.has(normalizeSkuKey(item.sku, item.id)));

  setLocalProductsSync(remaining);

  const db = await openIndexedDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_PRODUCTS, 'readwrite');
        const store = tx.objectStore(STORE_PRODUCTS);
        keysToDelete.forEach((key) => {
          store.delete(key);
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  return {
    success: true,
    deletedCount: existing.length - remaining.length,
    totalCatalogCount: remaining.length,
  };
}

/**
 * Explicitly clears all products from the Local Offline Product Database (both IndexedDB & localStorage).
 * Only invoked when the user confirms a "Delete All Items" action.
 */
export async function clearAllProductsFromLocalDb(): Promise<{
  success: boolean;
  deletedCount: number;
  totalCatalogCount: number;
}> {
  const existing = await loadLocalProductsFromDb();
  const previousCount = existing.length;

  setLocalProductsSync([]);

  const db = await openIndexedDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_PRODUCTS, 'readwrite');
        const store = tx.objectStore(STORE_PRODUCTS);
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  return {
    success: true,
    deletedCount: previousCount,
    totalCatalogCount: 0,
  };
}

/**
 * Returns true if the scanned barcode matches the item's outer Case Barcode
 * (exact, leading-zero normalized, or GS1 Mod-10 check-digit equivalent).
 */
export function isCaseBarcodeMatch(
  code: string,
  item?: { caseBarcode?: string } | null
): boolean {
  if (!item?.caseBarcode) return false;
  return barcodesMatchWithCheckDigit(code, item.caseBarcode);
}

/**
 * Looks up a product in the Local Offline Product Database by Barcode, SKU,
 * Case Barcode, Alternate Barcodes, or Vendor SKU (exact first, then Mod-10 check-digit match).
 */
export function lookupLocalProductByBarcode(code: string): InventoryItem | undefined {
  const clean = (code || '').trim();
  if (!clean) return undefined;
  const catalog = getLocalProductsSync();
  return findItemByBarcodeWithCheckDigit(catalog, clean);
}

/**
 * Requests and verifies persistent storage from the browser.
 * Ensures the operating system and browser never evict or clear the database when installing or updating the app.
 */
export async function ensurePersistentStorage(): Promise<{
  persisted: boolean;
  quota?: number;
  usage?: number;
}> {
  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      let isPersisted = false;
      if (navigator.storage.persisted) {
        isPersisted = await navigator.storage.persisted();
      }
      if (!isPersisted && navigator.storage.persist) {
        isPersisted = await navigator.storage.persist();
      }
      let estimate: StorageEstimate | undefined;
      if (navigator.storage.estimate) {
        estimate = await navigator.storage.estimate();
      }
      return {
        persisted: isPersisted,
        quota: estimate?.quota,
        usage: estimate?.usage,
      };
    } catch (err) {
      console.warn('Storage persistence check error:', err);
    }
  }
  return { persisted: false };
}

/**
 * Exports the entire local offline database and session data as a downloadable JSON backup.
 */
export async function exportFullDatabaseBackup(): Promise<string> {
  const products = await loadLocalProductsFromDb();
  let sessions: InventorySession[] = [];
  try {
    const idbData = await loadSessionsFromIndexedDb();
    if (idbData.sessions.length > 0) {
      sessions = idbData.sessions;
    }
  } catch {
    // Fall back to localStorage below
  }
  if (sessions.length === 0) {
    const sessionsRaw = localStorage.getItem('scancount_sessions_v1');
    sessions = sessionsRaw ? JSON.parse(sessionsRaw) : [];
  }
  const companyName = localStorage.getItem('scancount_company_name_v1') || null;
  const companyLogo = localStorage.getItem('scancount_company_logo_v1') || null;
  const salesRecords = getMicroBizSalesSync();
  const savedLocations = getCombinedLocations(products);

  const backupData = {
    version: '1.1',
    exportedAt: new Date().toISOString(),
    appName: companyName || 'ScanCount',
    companyName,
    companyLogo,
    totalProducts: products.length,
    totalSessions: sessions.length,
    totalSalesRecords: salesRecords.length,
    totalLocations: savedLocations.length,
    products,
    sessions,
    salesRecords,
    savedLocations,
  };

  return JSON.stringify(backupData, null, 2);
}

/**
 * Exports a lightweight, dedicated Product Locations backup JSON containing all
 * saved Locations (hierarchy, scannable barcodes, Sales Floor flags) and all
 * per-SKU product location assignments.
 */
export async function exportProductLocationsBackup(
  overrideItems?: InventoryItem[]
): Promise<string> {
  const dbProducts = await loadLocalProductsFromDb();
  const sourceItems =
    overrideItems && overrideItems.length > 0
      ? (() => {
          // Merge overrideItems over dbProducts so unsaved session edits are always captured
          const bySku = new Map<string, InventoryItem>();
          for (const p of dbProducts) {
            bySku.set(normalizeSkuKey(p.sku, p.id), p);
          }
          for (const p of overrideItems) {
            bySku.set(normalizeSkuKey(p.sku, p.id), p);
          }
          return Array.from(bySku.values());
        })()
      : dbProducts;

  return exportProductLocationsBackupJson(sourceItems);
}

/**
 * Restores or merges a Product Locations backup JSON (or extracts locations from a
 * full database backup JSON) onto both the local offline database and saved sessions,
 * without overwriting product prices, costs, or stock quantities.
 */
export async function restoreProductLocationsBackup(
  jsonString: string,
  mode: 'merge' | 'replace' = 'merge',
  fallbackItems?: InventoryItem[]
): Promise<RestoreProductLocationsResult> {
  const parsed = parseProductLocationsBackupJson(jsonString);
  const existingCatalog = await loadLocalProductsFromDb();
  const baseItems =
    fallbackItems && fallbackItems.length > 0
      ? (() => {
          const bySku = new Map<string, InventoryItem>();
          for (const p of existingCatalog) {
            bySku.set(normalizeSkuKey(p.sku, p.id), p);
          }
          for (const p of fallbackItems) {
            const key = normalizeSkuKey(p.sku, p.id);
            if (!bySku.has(key)) {
              bySku.set(key, p);
            }
          }
          return Array.from(bySku.values());
        })()
      : existingCatalog;
  const result = applyProductLocationsRestore(baseItems, parsed, mode);

  if (result.updatedItems.length > 0) {
    // Persist updated product locations into IndexedDB + localStorage mirror
    setLocalProductsSync(result.updatedItems, true);
    const db = await openIndexedDb();
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_PRODUCTS, 'readwrite');
          const store = tx.objectStore(STORE_PRODUCTS);
          const nowIso = new Date().toISOString();
          for (const item of result.updatedItems) {
            const key = normalizeSkuKey(item.sku, item.id);
            store.put({ ...item, skuKey: key, updatedAt: nowIso });
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }
  }

  // Also propagate restored locations into stored sessions so active views stay in sync
  try {
    const idbData = await loadSessionsFromIndexedDb();
    let sessions = idbData.sessions;
    if (sessions.length === 0) {
      const raw = localStorage.getItem('scancount_sessions_v1');
      sessions = raw ? JSON.parse(raw) : [];
    }
    if (Array.isArray(sessions) && sessions.length > 0) {
      const updatedBySku = new Map<string, InventoryItem>();
      for (const item of result.updatedItems) {
        updatedBySku.set(normalizeSkuKey(item.sku, item.id), item);
      }
      const nextSessions = sessions.map((s) => {
        if (!Array.isArray(s.items) || s.items.length === 0) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            const updated = updatedBySku.get(normalizeSkuKey(it.sku, it.id));
            if (!updated) return it;
            return {
              ...it,
              location: updated.location,
              locationCounts: updated.locationCounts,
              floorShelfCapacity: updated.floorShelfCapacity,
              backroomCapacity: updated.backroomCapacity,
            };
          }),
        };
      });
      await saveSessionsToIndexedDb(
        nextSessions,
        idbData.activeSessionId || nextSessions[0]?.id || ''
      );
      try {
        localStorage.setItem('scancount_sessions_v1', JSON.stringify(nextSessions));
      } catch {
        // IndexedDB holds the authoritative updated sessions
      }
    }
  } catch (err) {
    console.warn('Failed to propagate restored locations to stored sessions:', err);
  }

  return result;
}


/**
 * Restores or safely merges products and sessions from a backup JSON file.
 */
export async function restoreFullDatabaseBackup(
  jsonString: string,
  mode: 'merge' | 'replace' = 'merge'
): Promise<{ success: boolean; restoredProducts: number; message: string }> {
  try {
    const data = JSON.parse(jsonString);
    if (!data || !Array.isArray(data.products)) {
      throw new Error('Invalid backup format: missing products array.');
    }

    if (typeof data.companyName === 'string' && data.companyName.trim().length > 0) {
      localStorage.setItem('scancount_company_name_v1', data.companyName.trim());
    }
    if (typeof data.companyLogo === 'string' && data.companyLogo.trim().length > 0) {
      localStorage.setItem('scancount_company_logo_v1', data.companyLogo);
    }

    const backupProducts: InventoryItem[] = (data.products as InventoryItem[]).filter(
      (item) => item && !isItemPrefixSku(item.sku)
    );

    if (mode === 'replace') {
      // Clear and replace
      setLocalProductsSync(backupProducts, true);
      const db = await openIndexedDb();
      if (db) {
        await new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(STORE_PRODUCTS, 'readwrite');
            const store = tx.objectStore(STORE_PRODUCTS);
            store.clear();
            const nowIso = new Date().toISOString();
            for (const item of backupProducts) {
              const key = normalizeSkuKey(item.sku, item.id);
              store.put({ ...item, skuKey: key, updatedAt: nowIso });
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          } catch {
            resolve();
          }
        });
      }
      if (Array.isArray(data.sessions) && data.sessions.length > 0) {
        const cleanedSessions: InventorySession[] = data.sessions.map((s: any) => ({
          ...s,
          items: Array.isArray(s.items)
            ? s.items.filter((it: any) => it && !isItemPrefixSku(it.sku))
            : [],
          postedItems: Array.isArray(s.postedItems)
            ? s.postedItems.filter((it: any) => it && !isItemPrefixSku(it.sku))
            : s.postedItems,
        }));
        try {
          localStorage.removeItem('scancount_finalized_sessions_v1');
          localStorage.removeItem('scancount_deleted_sessions_v1');
          localStorage.removeItem('__scancount_hidden_active_session_backup_v1');
        } catch {
          // Ignore storage cleanup errors
        }
        await saveSessionsToIndexedDb(cleanedSessions, cleanedSessions[0]?.id || '');
        try {
          localStorage.setItem('scancount_sessions_v1', JSON.stringify(cleanedSessions));
        } catch {
          // If restored sessions exceed localStorage quota, store a lightweight ledger so IDB remains authoritative
          try {
            freeLocalStorageSpaceForCriticalData('sales');
            const lightweight = cleanedSessions.map((s) => ({
              id: s.id,
              name: s.name,
              counterName: s.counterName,
              createdAt: s.createdAt,
              updatedAt: s.updatedAt,
              status: s.isPosted || s.status === 'completed' ? 'completed' : s.status,
              isPosted: Boolean(s.isPosted || s.status === 'completed'),
              postedAt: s.postedAt,
              postedMode: s.postedMode,
              notes: s.notes,
              items: [],
              history: Array.isArray(s.history) ? s.history.slice(0, 15) : [],
              _compactItems: true,
              _itemsInIdb: true,
              ...(s.isPosted || s.status === 'completed' ? { _postedItemsInIdb: true } : {}),
            }));
            localStorage.setItem('scancount_sessions_v1', JSON.stringify(lightweight));
          } catch {
            // IndexedDB already holds the full restored sessions
          }
        }
      }
      if (Array.isArray(data.salesRecords)) {
        await setMicroBizSalesSync(data.salesRecords);
        idbSalesHydrationPromise = Promise.resolve(cachedMicroBizSales || []);
      }
      const incomingLocationsRaw = Array.isArray(data.savedLocations)
        ? data.savedLocations
        : Array.isArray(data.locations)
        ? data.locations
        : null;
      if (incomingLocationsRaw) {
        saveLocations(mergeLocationRecords([], incomingLocationsRaw));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(LOCATIONS_UPDATED_EVENT));
        }
      }
      return {
        success: true,
        restoredProducts: backupProducts.length,
        message: `Successfully restored ${backupProducts.length} products${
          incomingLocationsRaw ? ` and ${incomingLocationsRaw.length} locations` : ''
        } from backup file.`,
      };
    } else {
      // Safe merge (preserves existing items and only adds/updates from backup)
      const res = await saveProductsToLocalDb(backupProducts);
      if (Array.isArray(data.salesRecords) && data.salesRecords.length > 0) {
        await saveMicroBizSalesRecords(data.salesRecords, 'backup.json', {
          skipShelfReplenishment: true,
        });
      }
      const incomingLocationsRaw = Array.isArray(data.savedLocations)
        ? data.savedLocations
        : Array.isArray(data.locations)
        ? data.locations
        : null;
      if (incomingLocationsRaw && incomingLocationsRaw.length > 0) {
        saveLocations(mergeLocationRecords(loadLocations(), incomingLocationsRaw));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(LOCATIONS_UPDATED_EVENT));
        }
      }
      return {
        success: true,
        restoredProducts: res.savedCount,
        message: `Safely merged ${backupProducts.length} backup products${
          incomingLocationsRaw && incomingLocationsRaw.length > 0
            ? ` and ${incomingLocationsRaw.length} locations`
            : ''
        } into existing database (total: ${res.totalCatalogCount}).`,
      };
    }

  } catch (err: any) {
    console.error('Failed to restore backup:', err);
    throw new Error(`Failed to restore backup: ${err.message || 'Corrupt JSON'}`);
  }
}

/**
 * Initializes the Local Offline Product Database on app launch.
 * Zero-Overwrite Guarantee: If existing database products exist, they are preserved 100% intact.
 * Demo or seed items are NEVER silently injected into an existing database.
 */
export async function initLocalProductDb(seedItems: InventoryItem[] = []): Promise<InventoryItem[]> {
  // Ensure browser persistent storage is requested so database is never evicted
  ensurePersistentStorage().catch(() => {});

  const existing = await loadLocalProductsFromDb();
  if (existing.length > 0) {
    // Existing database already present! Preserve it completely.
    return existing;
  }

  // If completely empty and user provided non-demo seed items, store them
  if (seedItems.length > 0) {
    const nonDemoItems = seedItems.filter(
      (i) => !i.id.includes('item_sample') && !i.id.includes('demo')
    );
    if (nonDemoItems.length > 0) {
      await saveProductsToLocalDb(nonDemoItems);
      return getLocalProductsSync();
    }
  }

  return existing;
}

export interface PosStockSyncOptions {
  quantitiesOnly?: boolean;
  skipUnmatched?: boolean;
  /** When true (no active count in progress), clears any stale leftover countedQty/lastScannedAt from catalog DB */
  clearStaleCounts?: boolean;
}

/**
 * One-way non-destructive POS stock sync from MicroBiz for Windows (PRODUCT.DBF or CSV).
 * Updates expectedQty (live POS stock level) and, unless quantitiesOnly is true, product catalog metadata
 * while strictly preserving any in-progress physical countedQty, locationCounts, and lastScannedAt.
 */
export async function syncPosStockToLocalDb(
  posItems: InventoryItem[],
  sourceFileName: string = 'PRODUCT.DBF',
  options?: PosStockSyncOptions
): Promise<{
  updatedCount: number;
  addedCount: number;
  totalCatalogCount: number;
  mergedItems: InventoryItem[];
  salesDeltaEventsCount: number;
  salesDeltaUnitsCount: number;
}> {
  const existingItems = await loadLocalProductsFromDb();
  if (!Array.isArray(posItems) || posItems.length === 0) {
    return {
      updatedCount: 0,
      addedCount: 0,
      totalCatalogCount: existingItems.length,
      mergedItems: existingItems,
      salesDeltaEventsCount: 0,
      salesDeltaUnitsCount: 0,
    };
  }

  const quantitiesOnly = options?.quantitiesOnly ?? false;
  const clearStaleCounts = options?.clearStaleCounts ?? false;
  const skipUnmatched =
    existingItems.length === 0
      ? false
      : options?.skipUnmatched !== undefined
      ? options.skipUnmatched
      : quantitiesOnly;

  const normalizeDescKey = (str?: string) =>
    (str || '')
      .toLowerCase()
      .replace(/['".,/#!$%^&*;:{}=\-_`~()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const catalogByKey = new Map<string, InventoryItem>();
  const zeroTrimLookup = new Map<string, string>();
  const vendorSkuLookup = new Map<string, string[]>();
  const altBarcodeLookup = new Map<string, string[]>();
  const nameLookup = new Map<string, string[]>();

  const pushKey = (map: Map<string, string[]>, k: string, catalogKey: string) => {
    if (!k) return;
    const arr = map.get(k);
    if (arr) {
      if (!arr.includes(catalogKey)) arr.push(catalogKey);
    } else {
      map.set(k, [catalogKey]);
    }
  };

  for (const item of existingItems) {
    const key = normalizeSkuKey(item.sku, item.id);
    catalogByKey.set(key, item);
    const zTrim = key.replace(/^0+/, '');
    if (zTrim && !zeroTrimLookup.has(zTrim)) zeroTrimLookup.set(zTrim, key);
    if (item.vendorSku) {
      const vClean = item.vendorSku.trim().toLowerCase();
      pushKey(vendorSkuLookup, vClean, key);
      const vZero = vClean.replace(/^0+/, '');
      if (vZero) pushKey(vendorSkuLookup, vZero, key);
    }
    const alts = [
      ...(item.caseBarcode ? [item.caseBarcode] : []),
      ...(item.alternateBarcodes || []),
    ];
    for (const alt of alts) {
      const cleanAlt = (alt || '').trim().toLowerCase();
      if (cleanAlt) {
        pushKey(altBarcodeLookup, cleanAlt, key);
        const altZ = cleanAlt.replace(/^0+/, '');
        if (altZ) pushKey(altBarcodeLookup, altZ, key);
      }
    }
    const normName = normalizeDescKey(item.name);
    if (normName) {
      pushKey(nameLookup, normName, key);
    }
  }

  let updatedCount = 0;
  let addedCount = 0;
  const itemsToPersist: InventoryItem[] = [];
  void sourceFileName;

  // Two-pass matching so fallback matches (Vendor SKU / Name) never overwrite or steal a catalog item matched by Primary SKU
  const claimedCatalogKeys = new Set<string>();
  const matchedKeyByPosIdx = new Map<number, string>();

  const pickUnclaimedKey = (keys?: string[]): string | undefined => {
    if (!keys) return undefined;
    return keys.find((k) => !claimedCatalogKeys.has(k) && catalogByKey.has(k));
  };

  const yieldToMain = (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

  // Pass 1: Primary SKU matches
  let sliceStart = performance.now();
  for (let idx = 0; idx < posItems.length; idx++) {
    if (idx > 0 && idx % 800 === 0 && performance.now() - sliceStart > 10) {
      await yieldToMain();
      sliceStart = performance.now();
    }
    const posItem = posItems[idx];
    const rawKey = normalizeSkuKey(posItem.sku, posItem.id);
    const zKey = rawKey.replace(/^0+/, '');
    const primaryKey =
      (catalogByKey.has(rawKey) && !claimedCatalogKeys.has(rawKey) ? rawKey : undefined) ||
      (zKey && zeroTrimLookup.get(zKey) && !claimedCatalogKeys.has(zeroTrimLookup.get(zKey)!)
        ? zeroTrimLookup.get(zKey)
        : undefined);
    if (primaryKey) {
      matchedKeyByPosIdx.set(idx, primaryKey);
      claimedCatalogKeys.add(primaryKey);
    }
  }

  // Pass 2: Fallback matches (Alternate Barcodes, Vendor SKU, Description) on unclaimed catalog items
  for (let idx = 0; idx < posItems.length; idx++) {
    if (idx > 0 && idx % 800 === 0 && performance.now() - sliceStart > 10) {
      await yieldToMain();
      sliceStart = performance.now();
    }
    if (matchedKeyByPosIdx.has(idx)) continue;
    const posItem = posItems[idx];
    const rawKey = normalizeSkuKey(posItem.sku, posItem.id);
    const zKey = rawKey.replace(/^0+/, '');
    const vKey = (posItem.vendorSku || '').trim().toLowerCase();
    const posNormName = normalizeDescKey(posItem.name);

    let fallbackKey =
      pickUnclaimedKey(altBarcodeLookup.get(rawKey)) ||
      (zKey ? pickUnclaimedKey(altBarcodeLookup.get(zKey)) : undefined);

    if (!fallbackKey && posItem.alternateBarcodes) {
      for (const a of posItem.alternateBarcodes) {
        const c = a.trim().toLowerCase();
        const cz = c.replace(/^0+/, '');
        fallbackKey =
          (catalogByKey.has(c) && !claimedCatalogKeys.has(c) ? c : undefined) ||
          pickUnclaimedKey(altBarcodeLookup.get(c)) ||
          (cz && zeroTrimLookup.get(cz) && !claimedCatalogKeys.has(zeroTrimLookup.get(cz)!)
            ? zeroTrimLookup.get(cz)
            : undefined);
        if (fallbackKey) break;
      }
    }

    if (!fallbackKey && vKey) {
      fallbackKey = pickUnclaimedKey(vendorSkuLookup.get(vKey));
    }

    if (!fallbackKey && rawKey) {
      fallbackKey = pickUnclaimedKey(vendorSkuLookup.get(rawKey));
    }

    if (!fallbackKey && posNormName) {
      fallbackKey = pickUnclaimedKey(nameLookup.get(posNormName));
    }

    if (fallbackKey) {
      matchedKeyByPosIdx.set(idx, fallbackKey);
      claimedCatalogKeys.add(fallbackKey);
    }
  }

  for (let idx = 0; idx < posItems.length; idx++) {
    if (idx > 0 && idx % 800 === 0 && performance.now() - sliceStart > 10) {
      await yieldToMain();
      sliceStart = performance.now();
    }
    const posItem = posItems[idx];
    const rawKey = normalizeSkuKey(posItem.sku, posItem.id);
    const matchedCatalogKey = matchedKeyByPosIdx.get(idx);

    if (matchedCatalogKey && catalogByKey.has(matchedCatalogKey)) {
      const existing = catalogByKey.get(matchedCatalogKey)!;
      const mergedAlt = quantitiesOnly
        ? existing.alternateBarcodes
        : Array.from(
            new Set([
              ...(existing.alternateBarcodes || []),
              ...(posItem.alternateBarcodes || []),
            ])
          ).filter(
            (b) => b.trim().length > 0 && b.trim().toLowerCase() !== existing.sku.trim().toLowerCase()
          );

      const nextExpectedQty =
        typeof posItem.expectedQty === 'number' && !isNaN(posItem.expectedQty)
          ? posItem.expectedQty
          : existing.expectedQty;

      const resolvedName = quantitiesOnly
        ? existing.name
        : posItem.name && !posItem.name.startsWith('Item ')
        ? posItem.name
        : existing.name;
      const resolvedCategory = quantitiesOnly
        ? existing.category
        : posItem.category || existing.category;
      const resolvedVendor = quantitiesOnly
        ? existing.vendor
        : posItem.vendor || existing.vendor;
      const resolvedVendorSku = quantitiesOnly
        ? existing.vendorSku
        : posItem.vendorSku || existing.vendorSku;
      const resolvedCost =
        posItem.cost !== undefined && !isNaN(posItem.cost) && posItem.cost > 0
          ? posItem.cost
          : existing.cost;
      const resolvedDayPrice =
        posItem.dayPrice !== undefined && !isNaN(posItem.dayPrice) && posItem.dayPrice > 0
          ? posItem.dayPrice
          : existing.dayPrice;
      const resolvedPrice =
        posItem.sellingPrice !== undefined && !isNaN(posItem.sellingPrice) && posItem.sellingPrice > 0
          ? posItem.sellingPrice
          : existing.sellingPrice;

      // PRODUCT.DBF syncs product quantities & updates cost, dayPrice, and sellingPrice (night price) whenever changed
      const resolvedCountedQty = clearStaleCounts ? 0 : existing.countedQty;
      const resolvedLocationCounts = clearStaleCounts ? undefined : existing.locationCounts;
      const resolvedLastScannedAt = clearStaleCounts ? undefined : existing.lastScannedAt;
      const staleCountCleared =
        clearStaleCounts &&
        (existing.countedQty > 0 || Boolean(existing.lastScannedAt) || Boolean(existing.locationCounts));

      const merged: InventoryItem = quantitiesOnly
        ? {
            ...existing,
            expectedQty: nextExpectedQty,
            cost: resolvedCost,
            dayPrice: resolvedDayPrice,
            sellingPrice: resolvedPrice,
            countedQty: resolvedCountedQty,
            locationCounts: resolvedLocationCounts,
            lastScannedAt: resolvedLastScannedAt,
          }
        : {
            ...existing,
            expectedQty: nextExpectedQty,
            // Preserve physical count quantities during active counts; clear stale ghosts when no count is active
            countedQty: resolvedCountedQty,
            locationCounts: resolvedLocationCounts,
            lastScannedAt: resolvedLastScannedAt,
            name: resolvedName,
            size: posItem.size || existing.size,
            category: resolvedCategory,
            vendor: resolvedVendor,
            vendorSku: resolvedVendorSku,
            location: posItem.location || existing.location,
            cost: resolvedCost,
            dayPrice: resolvedDayPrice,
            sellingPrice: resolvedPrice,
            caseBarcode: posItem.caseBarcode || existing.caseBarcode,
            alternateBarcodes: mergedAlt && mergedAlt.length > 0 ? mergedAlt : undefined,
            onOrderQty:
              posItem.onOrderQty !== undefined ? posItem.onOrderQty : existing.onOrderQty,
            minStock:
              posItem.minStock !== undefined ? posItem.minStock : existing.minStock,
            floorShelfCapacity:
              posItem.floorShelfCapacity !== undefined
                ? posItem.floorShelfCapacity
                : existing.floorShelfCapacity,
            backroomCapacity:
              posItem.backroomCapacity !== undefined
                ? posItem.backroomCapacity
                : existing.backroomCapacity,
          };

      const itemChanged =
        staleCountCleared ||
        (quantitiesOnly
          ? existing.expectedQty !== merged.expectedQty ||
            existing.cost !== merged.cost ||
            existing.dayPrice !== merged.dayPrice ||
            existing.sellingPrice !== merged.sellingPrice
          : existing.expectedQty !== merged.expectedQty ||
            existing.name !== merged.name ||
            existing.category !== merged.category ||
            existing.vendor !== merged.vendor ||
            existing.vendorSku !== merged.vendorSku ||
            existing.cost !== merged.cost ||
            existing.dayPrice !== merged.dayPrice ||
            existing.sellingPrice !== merged.sellingPrice ||
            existing.onOrderQty !== merged.onOrderQty ||
            existing.minStock !== merged.minStock ||
            (existing.alternateBarcodes?.length || 0) !== (merged.alternateBarcodes?.length || 0));

      catalogByKey.set(matchedCatalogKey, merged);
      if (itemChanged) {
        itemsToPersist.push(merged);
      }
      updatedCount++;
    } else if (!skipUnmatched) {
      const newItem: InventoryItem = {
        ...posItem,
        countedQty: 0,
      };
      catalogByKey.set(rawKey, newItem);
      itemsToPersist.push(newItem);
      addedCount++;
    }
  }

  if (itemsToPersist.length > 0) {
    await saveProductsToLocalDb(itemsToPersist, { sourceLabel: 'PRODUCT.DBF' });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('scancount_catalog_prices_updated'));
    }
  }

  const finalCatalog = getLocalProductsSync();
  return {
    updatedCount,
    addedCount,
    totalCatalogCount: finalCatalog.length,
    mergedItems: finalCatalog,
    salesDeltaEventsCount: 0,
    salesDeltaUnitsCount: 0,
  };
}

// ============================================================================
// MICROBIZ WINDOWS SALES LEDGER, VELOCITY & AUTO-REORDER SUGGESTIONS
// ============================================================================

const salesListeners = new Set<(sales: MicroBizSaleRecord[]) => void>();

function notifySalesListeners(sales: MicroBizSaleRecord[]) {
  salesListeners.forEach((cb) => {
    try {
      cb(sales);
    } catch (e) {
      console.error('Error in MicroBiz sales listener:', e);
    }
  });
}

export function onMicroBizSalesChanged(
  callback: (sales: MicroBizSaleRecord[]) => void
): () => void {
  salesListeners.add(callback);
  callback(getMicroBizSalesSync());
  return () => {
    salesListeners.delete(callback);
  };
}

let cachedMicroBizSales: MicroBizSaleRecord[] | null = null;
let idbSalesHydrationPromise: Promise<MicroBizSaleRecord[]> | null = null;
let salesIdbWriteQueue: Promise<void> = Promise.resolve();
let salesLocalStorageFlushTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Fast descending comparator for MicroBizSaleRecord timestamps without allocating `new Date()` objects on every comparison.
 */
function compareSaleRecordsDesc(a: MicroBizSaleRecord, b: MicroBizSaleRecord): number {
  const ta = a.timestamp || '';
  const tb = b.timestamp || '';
  if (ta === tb) return 0;
  // Standard ISO-8601 strings ("YYYY-MM-DDTHH:mm:ss...") sort lexicographically in exact chronological order
  if (ta.length >= 19 && tb.length >= 19 && ta.charCodeAt(4) === 45 && tb.charCodeAt(4) === 45) {
    return tb > ta ? 1 : -1;
  }
  return (Date.parse(tb) || 0) - (Date.parse(ta) || 0);
}

function isLegacyRowIndexInvoiceSig(signature: string): boolean {
  return /^row_\d+\|/i.test(signature || '');
}

function extractInvoiceContentKeyFromSignature(signature: string): string | null {
  if (!signature) return null;
  const firstPipe = signature.indexOf('|');
  if (firstPipe < 0) return null;
  const rest = signature.slice(firstPipe + 1).replace(/\|#\d+$/, '');
  return rest ? rest.toLowerCase() : null;
}

function isLegacyRowIndexPoHiSig(signature: string): boolean {
  return /^po_hi_neg(?:_cost)?\|.+\|\d+$/i.test(signature || '');
}

function extractPoHiCoreFromSignature(signature: string): string | null {
  const m = (signature || '').match(/^po_hi_neg(?:_cost)?\|(.+)\|(?:occ_\d+|\d+)$/i);
  return m ? `po_hi_neg_cost|${m[1].toLowerCase()}` : null;
}

function extractSaleBatchBucket(id?: string): number {
  const m = (id || '').match(/^(?:mbsale|pohisale)_(\d+)_/);
  if (!m) return 0;
  const ms = Number(m[1]);
  return Number.isFinite(ms) ? Math.floor(ms / 60000) : 0;
}

/**
 * Deduplicates sales records by exact signature AND removes historical tail-shift duplicate copies
 * that were previously re-imported across separate sync batches when DBF row indices shifted.
 */
function deduplicateSalesRecords(records: MicroBizSaleRecord[]): {
  cleaned: MicroBizSaleRecord[];
  removedCount: number;
} {
  const sorted = [...records].sort(compareSaleRecordsDesc);
  const seenExactSig = new Set<string>();
  const afterExact: MicroBizSaleRecord[] = [];

  for (const rec of sorted) {
    if (!rec) continue;
    const sig = rec.signature || rec.id;
    if (seenExactSig.has(sig)) continue;
    seenExactSig.add(sig);
    afterExact.push(rec);
  }

  // Group legacy shifting-row-index records by content key to purge cross-batch duplicates
  const invoiceGroupBatches = new Map<string, { hasModern: boolean; latestLegacyBatch: number }>();
  const poHiGroupBatches = new Map<string, { hasModern: boolean; latestLegacyBatch: number }>();

  for (const rec of afterExact) {
    if (
      rec.source === 'invoice_dbf' ||
      rec.source === 'trans_dbf' ||
      rec.source === 'sales_csv'
    ) {
      const contentKey = extractInvoiceContentKeyFromSignature(rec.signature);
      if (contentKey) {
        const gKey = `${rec.source}|${contentKey}`;
        const entry = invoiceGroupBatches.get(gKey) || {
          hasModern: false,
          latestLegacyBatch: -1,
        };
        if (isLegacyRowIndexInvoiceSig(rec.signature)) {
          const b = extractSaleBatchBucket(rec.id);
          if (b > entry.latestLegacyBatch) entry.latestLegacyBatch = b;
        } else {
          entry.hasModern = true;
        }
        invoiceGroupBatches.set(gKey, entry);
      }
    } else if (rec.source === 'po_hi_negative') {
      const core = extractPoHiCoreFromSignature(rec.signature);
      if (core) {
        const entry = poHiGroupBatches.get(core) || {
          hasModern: false,
          latestLegacyBatch: -1,
        };
        if (isLegacyRowIndexPoHiSig(rec.signature)) {
          const b = extractSaleBatchBucket(rec.id);
          if (b > entry.latestLegacyBatch) entry.latestLegacyBatch = b;
        } else {
          entry.hasModern = true;
        }
        poHiGroupBatches.set(core, entry);
      }
    }
  }

  const cleaned: MicroBizSaleRecord[] = [];
  for (const rec of afterExact) {
    if (
      (rec.source === 'invoice_dbf' ||
        rec.source === 'trans_dbf' ||
        rec.source === 'sales_csv') &&
      isLegacyRowIndexInvoiceSig(rec.signature)
    ) {
      const contentKey = extractInvoiceContentKeyFromSignature(rec.signature);
      if (contentKey) {
        const entry = invoiceGroupBatches.get(`${rec.source}|${contentKey}`);
        if (entry) {
          // Drop legacy shifting-row copy if a modern signature already exists OR if it came from an older sync batch
          if (entry.hasModern) continue;
          const b = extractSaleBatchBucket(rec.id);
          if (entry.latestLegacyBatch > 0 && b < entry.latestLegacyBatch) continue;
        }
      }
    } else if (rec.source === 'po_hi_negative' && isLegacyRowIndexPoHiSig(rec.signature)) {
      const core = extractPoHiCoreFromSignature(rec.signature);
      if (core) {
        const entry = poHiGroupBatches.get(core);
        if (entry) {
          if (entry.hasModern) continue;
          const b = extractSaleBatchBucket(rec.id);
          if (entry.latestLegacyBatch > 0 && b < entry.latestLegacyBatch) continue;
        }
      }
    }
    cleaned.push(rec);
  }

  return {
    cleaned,
    removedCount: records.length - cleaned.length,
  };
}

function persistSalesRecordsToIndexedDb(
  records: MicroBizSaleRecord[],
  incrementalRecordsOnly?: MicroBizSaleRecord[]
): Promise<void> {
  const snapshot = records;
  const incSnapshot = incrementalRecordsOnly;
  salesIdbWriteQueue = salesIdbWriteQueue
    .catch(() => {})
    .then(async () => {
      const db = await openIndexedDb();
      if (!db || !db.objectStoreNames.contains(STORE_SALES)) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_SALES, 'readwrite');
          const store = tx.objectStore(STORE_SALES);
          if (incSnapshot && incSnapshot.length > 0 && snapshot.length < 60000) {
            for (const rec of incSnapshot) {
              store.put(rec);
            }
          } else {
            store.clear();
            for (const rec of snapshot) {
              store.put(rec);
            }
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    });
  return salesIdbWriteQueue;
}

export async function flushPendingSalesIndexedDbWrites(): Promise<void> {
  try {
    await salesIdbWriteQueue;
  } catch {
    // Ignore
  }
}

function normalizeSaleRecordForStorage(rec: MicroBizSaleRecord): MicroBizSaleRecord {
  if (rec.source === 'po_hi_negative') {
    const unitCost =
      rec.unitCost !== undefined && !isNaN(rec.unitCost)
        ? rec.unitCost
        : rec.unitPrice !== undefined && !isNaN(rec.unitPrice)
        ? rec.unitPrice
        : 0;
    const unitPrice = unitCost;
    const totalRevenue = Number((rec.qtySold * unitPrice).toFixed(2));
    if (
      rec.unitPrice === unitPrice &&
      rec.unitCost === unitCost &&
      rec.totalRevenue === totalRevenue &&
      rec.grossProfit === 0
    ) {
      return rec;
    }
    return {
      ...rec,
      unitCost,
      unitPrice,
      totalRevenue,
      grossProfit: 0,
    };
  }
  return rec;
}

function sanitizeStoredSalesList(records: MicroBizSaleRecord[]): MicroBizSaleRecord[] {
  const normalized = records
    .filter((rec) => rec && rec.source !== 'product_delta')
    .map(normalizeSaleRecordForStorage);
  return deduplicateSalesRecords(normalized).cleaned;
}

function readSalesFromLocalStorageFallback(): MicroBizSaleRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(MICROBIZ_SALES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sanitizeStoredSalesList(parsed) : [];
  } catch {
    return [];
  }
}

/**
 * Ensures the full IndexedDB sales ledger (up to 25,000 records) is loaded into memory
 * before any sync or deduplication runs, preventing truncated localStorage mirrors from
 * causing thousands of previously synced sales to be re-imported.
 */
export function ensureMicroBizSalesHydrated(): Promise<MicroBizSaleRecord[]> {
  if (typeof window === 'undefined') return Promise.resolve([]);
  if (idbSalesHydrationPromise) return idbSalesHydrationPromise;

  idbSalesHydrationPromise = (async () => {
    const localFallback =
      cachedMicroBizSales !== null ? cachedMicroBizSales : readSalesFromLocalStorageFallback();
    const db = await openIndexedDb();
    if (!db || !db.objectStoreNames.contains(STORE_SALES)) {
      cachedMicroBizSales = localFallback;
      return cachedMicroBizSales;
    }

    const rawIdbRecords = await new Promise<MicroBizSaleRecord[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_SALES, 'readonly');
        const store = tx.objectStore(STORE_SALES);
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result || []) as MicroBizSaleRecord[]);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });

    const normalizedIdb = rawIdbRecords
      .filter((rec) => rec && rec.source !== 'product_delta')
      .map(normalizeSaleRecordForStorage);
    const idbDedup = deduplicateSalesRecords(normalizedIdb);

    const currentInMemory = cachedMicroBizSales !== null ? cachedMicroBizSales : localFallback;
    if (idbDedup.cleaned.length > 0) {
      const mergedDedup = deduplicateSalesRecords([...currentInMemory, ...idbDedup.cleaned]);
      const finalRecords = mergedDedup.cleaned.slice(0, 60000);
      cachedMicroBizSales = finalRecords;
      notifySalesListeners(finalRecords);
      // Rewrite IndexedDB if historical duplicates were purged or in-memory had newer records
      if (idbDedup.removedCount > 0 || finalRecords.length !== idbDedup.cleaned.length) {
        void persistSalesRecordsToIndexedDb(finalRecords);
        scheduleSalesLocalStorageMirror(finalRecords);
      }
      return finalRecords;
    }

    cachedMicroBizSales = currentInMemory;
    if (currentInMemory.length > 0) {
      void persistSalesRecordsToIndexedDb(currentInMemory);
    }
    return currentInMemory;
  })();

  return idbSalesHydrationPromise;
}

export function getMicroBizSalesSync(): MicroBizSaleRecord[] {
  if (typeof window === 'undefined') return [];
  void ensureMicroBizSalesHydrated();
  if (cachedMicroBizSales !== null) {
    return cachedMicroBizSales;
  }
  cachedMicroBizSales = readSalesFromLocalStorageFallback();
  return cachedMicroBizSales;
}

function scheduleSalesLocalStorageMirror(trimmed: MicroBizSaleRecord[]): void {
  if (typeof window === 'undefined') return;
  if (salesLocalStorageFlushTimer) {
    clearTimeout(salesLocalStorageFlushTimer);
  }
  salesLocalStorageFlushTimer = setTimeout(() => {
    salesLocalStorageFlushTimer = null;
    try {
      // Keep a compact 400-record quick-boot mirror in localStorage while IndexedDB holds all 60,000 records.
      // Keeping this small prevents localStorage QuotaExceededError for POs, settings, and active counts.
      const localMirror = trimmed.slice(0, 400);
      localStorage.setItem(MICROBIZ_SALES_STORAGE_KEY, JSON.stringify(localMirror));
    } catch {
      try {
        const smallerMirror = trimmed.slice(0, 150);
        localStorage.setItem(MICROBIZ_SALES_STORAGE_KEY, JSON.stringify(smallerMirror));
      } catch {
        // IndexedDB holds the full dataset when localStorage quota is full
      }
    }
  }, 450);
}

function setMicroBizSalesSync(
  records: MicroBizSaleRecord[],
  incrementalAdded?: MicroBizSaleRecord[]
): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const sanitized = sanitizeStoredSalesList(records);
  // Keep up to 60,000 most recent records in memory and IndexedDB so 30+ days of high-volume store sales are preserved
  const sorted = [...sanitized].sort(compareSaleRecordsDesc);
  const trimmed = sorted.slice(0, 60000);
  cachedMicroBizSales = trimmed;
  const writePromise = persistSalesRecordsToIndexedDb(trimmed, incrementalAdded);
  scheduleSalesLocalStorageMirror(trimmed);
  notifySalesListeners(trimmed);
  return writePromise;
}

export function clearMicroBizSalesRecords(): void {
  idbSalesHydrationPromise = Promise.resolve([]);
  void setMicroBizSalesSync([]);
}

export function getSaleRecordSourceGroupKey(rec: MicroBizSaleRecord): string {
  const src = rec.source || 'sales_csv';
  const fileLabel = (
    rec.sourceFileName ||
    (rec.poNumber ? `PO #${rec.poNumber}` : '') ||
    rec.invoiceNumber ||
    (src === 'product_delta'
      ? 'Catalog / Quantity Import Delta'
      : src === 'internal_po'
      ? 'Internal Transfer PO'
      : 'POS Sales Upload')
  ).trim();
  return `${src}::${fileLabel}`;
}

export async function deleteSalesRecordsBySourceFile(
  catalog: InventoryItem[],
  groupKey: string
): Promise<{
  updatedCatalog: InventoryItem[];
  removedCount: number;
  remainingRecords: MicroBizSaleRecord[];
}> {
  const existing = await ensureMicroBizSalesHydrated();
  const remaining = existing.filter((rec) => getSaleRecordSourceGroupKey(rec) !== groupKey);
  const removedCount = existing.length - remaining.length;
  await setMicroBizSalesSync(remaining);

  const metricsMap = computeProductSalesMetricsMap(catalog, remaining, 30);
  const updatedCatalog = catalog.map((item) => {
    const key = normalizeSkuKey(item.sku, item.id);
    const m = metricsMap.get(key);
    return {
      ...item,
      totalUnitsSoldTracked: m ? m.unitsSoldAllTime : 0,
      avgDailySales: m ? m.avgDailyVelocity : 0,
      lastSoldAt: m?.lastSoldAt,
    };
  });

  if (updatedCatalog.length > 0) {
    await saveProductsToLocalDb(updatedCatalog);
  }

  return {
    updatedCatalog,
    removedCount,
    remainingRecords: remaining,
  };
}

export async function clearAllSalesDataAndResetCatalog(
  catalog: InventoryItem[]
): Promise<InventoryItem[]> {
  clearMicroBizSalesRecords();
  const updatedCatalog = catalog.map((item) => ({
    ...item,
    totalUnitsSoldTracked: 0,
    unitsSoldMtd: 0,
    unitsSoldYtd: 0,
    avgDailySales: 0,
    lastSoldAt: undefined,
    lastImportSalesDelta: undefined,
  }));

  if (updatedCatalog.length > 0) {
    await saveProductsToLocalDb(updatedCatalog);
  }

  return updatedCatalog;
}

export function clearSalesHistoryForSku(sku: string): void {
  const cleanKey = normalizeSkuKey(sku);
  const cleanZero = cleanKey.replace(/^0+/, '');
  const existing = getMicroBizSalesSync();
  const remaining = existing.filter((rec) => {
    const rKey = normalizeSkuKey(rec.sku);
    const rZero = rKey.replace(/^0+/, '');
    if (rKey === cleanKey) return false;
    if (cleanZero && rZero === cleanZero) return false;
    return true;
  });
  setMicroBizSalesSync(remaining);
}

export type PosBarcodeMatchType =
  | 'exact'
  | 'exact_sku'
  | 'leading_zero'
  | 'stripped_check_digit'
  | 'description'
  | 'product_name'
  | 'unmatched';

export interface PosBarcodeMatchResult {
  item?: InventoryItem;
  matchType: PosBarcodeMatchType;
  matchedCatalogBarcode?: string;
}

/**
 * Cleans a raw barcode/SKU string from a POS CSV (removes quotes, spaces, and Excel .0 suffix).
 */
export function cleanPosSkuString(raw: string): string {
  let str = String(raw ?? '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (/^\d+\.0+$/.test(str)) {
    str = str.replace(/\.0+$/, '');
  }
  return str;
}

/**
 * Builds a high-speed lookup matcher for a catalog of items that resolves:
 * 1. Exact matches (SKU, Alternate Barcodes, Vendor SKU)
 * 2. Missing leading zeros (e.g. POS '12345678905' -> Catalog '012345678905')
 * 3. Stripped last check digit + missing leading zeros (e.g. POS '1234567890' or '01234567890' -> Catalog '012345678905')
 * 4. Normalized product description fallback
 */
export function buildPosBarcodeMatcher(
  catalog: InventoryItem[]
): (rawPosSku: string, rawDescription?: string) => PosBarcodeMatchResult {
  const normalizeDesc = (str: string) =>
    (str || '')
      .toLowerCase()
      .replace(/['".,/#!$%^&*;:{}=\-_`~()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const exactMap = new Map<string, { item: InventoryItem; barcode: string }>();
  const noZeroMap = new Map<string, { item: InventoryItem; barcode: string }>();
  const noCheckMap = new Map<string, { item: InventoryItem; barcode: string }>();
  const nameMap = new Map<string, InventoryItem>();

  const indexBarcode = (rawCode: string | undefined, item: InventoryItem) => {
    const cleaned = cleanPosSkuString(rawCode || '');
    if (!cleaned) return;
    const lower = cleaned.toLowerCase();
    if (!exactMap.has(lower)) {
      exactMap.set(lower, { item, barcode: cleaned });
    }

    const noZero = lower.replace(/^0+/, '');
    if (noZero && !noZeroMap.has(noZero)) {
      noZeroMap.set(noZero, { item, barcode: cleaned });
    }

    // Index with the last character (UPC/EAN check digit) stripped ONLY for pure numeric barcodes >= 11 digits
    // so 6-10 char sequential SKUs or Vendor SKUs (e.g. 100241 and 100242) never collide on 10024
    if (/^\d{11,}$/.test(lower)) {
      const strippedLast = lower.slice(0, -1);
      if (strippedLast && !noCheckMap.has(strippedLast)) {
        noCheckMap.set(strippedLast, { item, barcode: cleaned });
      }
      const strippedLastNoZero = strippedLast.replace(/^0+/, '');
      if (strippedLastNoZero && strippedLastNoZero.length >= 10 && !noCheckMap.has(strippedLastNoZero)) {
        noCheckMap.set(strippedLastNoZero, { item, barcode: cleaned });
      }
    }
  };

  // Pass 1: Index all primary SKUs first so secondary codes on one item never shadow a primary SKU on another item
  for (const item of catalog) {
    indexBarcode(item.sku, item);
    const normName = normalizeDesc(item.name);
    if (normName && !nameMap.has(normName)) {
      nameMap.set(normName, item);
    }
  }

  // Pass 2: Index case barcodes, alternate barcodes, and vendor SKUs
  for (const item of catalog) {
    indexBarcode(item.caseBarcode, item);
    if (item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        indexBarcode(alt, item);
      }
    }
    indexBarcode(item.vendorSku, item);
  }

  return (rawPosSku: string, rawDescription?: string): PosBarcodeMatchResult => {
    const cleaned = cleanPosSkuString(rawPosSku);
    const lower = cleaned.toLowerCase();
    const noZero = lower.replace(/^0+/, '');

    if (lower) {
      // 1. Exact Match
      const exactHit = exactMap.get(lower);
      if (exactHit) {
        return {
          item: exactHit.item,
          matchType: 'exact',
          matchedCatalogBarcode: exactHit.barcode,
        };
      }

      // 2. Leading-Zero Normalized Match
      if (noZero) {
        const noZeroHit = noZeroMap.get(noZero);
        if (noZeroHit) {
          return {
            item: noZeroHit.item,
            matchType: 'leading_zero',
            matchedCatalogBarcode: noZeroHit.barcode,
          };
        }
      }

      // 3. Stripped Last Check-Digit Match (ONLY for 10+ digit numeric UPC/EAN codes)
      if (/^\d{10,}$/.test(lower)) {
        const checkHit = noCheckMap.get(lower) || (noZero ? noCheckMap.get(noZero) : undefined);
        if (checkHit) {
          return {
            item: checkHit.item,
            matchType: 'stripped_check_digit',
            matchedCatalogBarcode: checkHit.barcode,
          };
        }
      }

      // Also handle reverse case if catalog item was stored without check digit and CSV has 11+ digit numeric barcode with check digit
      if (/^\d{11,}$/.test(lower)) {
        const incomingStripped = lower.slice(0, -1);
        const incomingStrippedNoZero = incomingStripped.replace(/^0+/, '');
        const revHit =
          exactMap.get(incomingStripped) ||
          (incomingStrippedNoZero ? noZeroMap.get(incomingStrippedNoZero) : undefined);
        if (revHit) {
          return {
            item: revHit.item,
            matchType: 'stripped_check_digit',
            matchedCatalogBarcode: revHit.barcode,
          };
        }
      }
    }

    // 4. Fallback to Normalized Description Match when SKU is missing or didn't match
    if (rawDescription) {
      const normDesc = normalizeDesc(rawDescription);
      if (normDesc) {
        const nameHit = nameMap.get(normDesc);
        if (nameHit) {
          return {
            item: nameHit,
            matchType: 'description',
            matchedCatalogBarcode: nameHit.sku,
          };
        }
      }
    }

    return { matchType: 'unmatched' };
  };
}

/**
 * Computes a live preview of import-to-import sales comparison (`Prev + Received - New = Sold`)
 * without mutating storage, for display inside ImportModal and QuantityUploadModal.
 */
export function previewImportSalesComparison(
  existingCatalog: InventoryItem[],
  incomingRows: Array<{
    sku: string;
    vendorSku?: string;
    name?: string;
    alternateBarcodes?: string[];
    incomingQty: number;
    cost?: number;
    sellingPrice?: number;
  }>
): {
  matchedCount: number;
  skusWithSalesCount: number;
  totalUnitsSold: number;
  totalRevenue: number;
  totalProfit: number;
  topMovers: Array<{
    sku: string;
    name: string;
    previousQty: number;
    receivedQty: number;
    newQty: number;
    unitsSold: number;
    revenue: number;
  }>;
} {
  if (!existingCatalog.length || !incomingRows.length) {
    return {
      matchedCount: 0,
      skusWithSalesCount: 0,
      totalUnitsSold: 0,
      totalRevenue: 0,
      totalProfit: 0,
      topMovers: [],
    };
  }

  const matcher = buildPosBarcodeMatcher(existingCatalog);

  const seenItemIds = new Set<string>();
  let matchedCount = 0;
  let skusWithSalesCount = 0;
  let totalUnitsSold = 0;
  let totalRevenue = 0;
  let totalProfit = 0;
  const movers: Array<{
    sku: string;
    name: string;
    previousQty: number;
    receivedQty: number;
    newQty: number;
    unitsSold: number;
    revenue: number;
  }> = [];

  for (const row of incomingRows) {
    let existing = matcher(row.sku, row.name).item;
    if (!existing && row.vendorSku) {
      existing = matcher(row.vendorSku, row.name).item;
    }
    if (!existing && row.alternateBarcodes) {
      for (const alt of row.alternateBarcodes) {
        const hit = matcher(alt).item;
        if (hit) {
          existing = hit;
          break;
        }
      }
    }

    if (!existing || seenItemIds.has(existing.id)) continue;
    seenItemIds.add(existing.id);
    matchedCount++;

    const receivedQty = Math.max(0, existing.receivedSinceLastImport || 0);
    const previousQty =
      existing.lastImportedQty !== undefined
        ? existing.lastImportedQty
        : Math.max(0, existing.expectedQty - receivedQty);
    const availableQty = previousQty + receivedQty;
    const incomingQty = Math.max(0, Number(row.incomingQty) || 0);
    const unitsSold = Math.max(0, Number((availableQty - incomingQty).toFixed(2)));

    if (unitsSold > 0) {
      skusWithSalesCount++;
      totalUnitsSold += unitsSold;
      const unitCost = row.cost !== undefined ? row.cost : existing.cost || 0;
      const unitPrice =
        row.sellingPrice !== undefined && row.sellingPrice > 0
          ? row.sellingPrice
          : existing.sellingPrice !== undefined && existing.sellingPrice > 0
          ? existing.sellingPrice
          : unitCost > 0
          ? Number((unitCost * 1.5).toFixed(2))
          : 0;
      const rev = Number((unitsSold * unitPrice).toFixed(2));
      const prof = Number((rev - unitsSold * unitCost).toFixed(2));
      totalRevenue += rev;
      totalProfit += prof;

      movers.push({
        sku: existing.sku,
        name: existing.name,
        previousQty,
        receivedQty,
        newQty: incomingQty,
        unitsSold,
        revenue: rev,
      });
    }
  }

  movers.sort((a, b) => b.unitsSold - a.unitsSold || b.revenue - a.revenue);

  return {
    matchedCount,
    skusWithSalesCount,
    totalUnitsSold: Number(totalUnitsSold.toFixed(2)),
    totalRevenue: Number(totalRevenue.toFixed(2)),
    totalProfit: Number(totalProfit.toFixed(2)),
    topMovers: movers.slice(0, 6),
  };
}

/**
 * Compares previous imported counts (plus received stock since last import) against newly imported quantities,
 * persists resulting sale records to the sales ledger, and returns updated items with new baseline quantities
 * (`lastImportedQty = newQty`, `receivedSinceLastImport = 0`) and a full `ImportSalesComparisonSummary`.
 */
export function syncSalesFromImportedCounts(
  existingCatalog: InventoryItem[],
  finalMergedItems: InventoryItem[],
  sourceOptions?:
    | string
    | {
        sourceLabel?: string;
        mode?: 'full_catalog' | 'quantity_upload';
        targetField?: 'expected' | 'counted';
      }
): {
  updatedItems: InventoryItem[];
  summary: ImportSalesComparisonSummary;
} {
  const nowIso = new Date().toISOString();
  const sourceLabel =
    typeof sourceOptions === 'string'
      ? sourceOptions
      : sourceOptions?.sourceLabel || 'Catalog Import';
  const targetField =
    typeof sourceOptions === 'object' && sourceOptions?.targetField
      ? sourceOptions.targetField
      : 'expected';

  const byId = new Map<string, InventoryItem>();
  for (const item of existingCatalog) {
    byId.set(item.id, item);
  }
  const matcher = buildPosBarcodeMatcher(existingCatalog);

  let totalSkusCompared = 0;

  const updatedItems: InventoryItem[] = finalMergedItems.map((item) => {
    let prev = byId.get(item.id) || matcher(item.sku, item.name).item;
    if (!prev && item.vendorSku) {
      prev = matcher(item.vendorSku, item.name).item;
    }
    if (!prev && item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        const hit = matcher(alt).item;
        if (hit) {
          prev = hit;
          break;
        }
      }
    }

    const incomingQty = Math.max(
      0,
      Number(targetField === 'counted' ? item.countedQty : item.expectedQty) || 0
    );

    if (prev) {
      totalSkusCompared++;
    }

    // PRODUCT.DBF and quantity uploads only update quantities (sales come from INVOICE.DBF & PO_HI.DBF)
    return {
      ...item,
      lastImportedQty: incomingQty,
      lastImportedAt: nowIso,
      receivedSinceLastImport: 0,
    };
  });

  // Recompute daily velocity on updatedItems from actual sales records (INVOICE.DBF & PO_HI.DBF)
  const allSales = getMicroBizSalesSync();
  const metricsMap = computeProductSalesMetricsMap(updatedItems, allSales, 30);
  const enrichedItems = updatedItems.map((it) => {
    const key = normalizeSkuKey(it.sku, it.id);
    const m = metricsMap.get(key);
    if (m && m.unitsSoldAllTime > 0) {
      return {
        ...it,
        totalUnitsSoldTracked: m.unitsSoldAllTime,
        avgDailySales: m.avgDailyVelocity,
        lastSoldAt: m.lastSoldAt || it.lastSoldAt,
      };
    }
    return it;
  });

  return {
    updatedItems: enrichedItems,
    summary: {
      id: `impsync_${Date.now()}`,
      syncedAt: nowIso,
      sourceLabel,
      totalSkusCompared,
      comparedSkuCount: totalSkusCompared,
      skusWithSalesCount: 0,
      totalUnitsSold: 0,
      totalRevenue: 0,
      totalProfit: 0,
      items: [],
    } as ImportSalesComparisonSummary,
  };
}

export interface PosSalesCsvRowInput {
  rowIndex: number;
  rawDate: string;
  rawSku: string;
  qtySold: number;
  description: string;
  unitPrice?: number;
  unitCost?: number;
  poNumber?: string;
  destination?: string;
  periodSpanDays?: number;
  manualMatchedItem?: InventoryItem;
  linkRawSkuAsAltBarcode?: boolean;
}

export interface PosSalesCsvCommitResult {
  updatedCatalog: InventoryItem[];
  addedSalesCount: number;
  duplicateSalesCount: number;
  rawInputRowsCount?: number;
  compactedDailySkuCount?: number;
  totalUnitsAdded: number;
  totalRevenueAdded: number;
  totalProfitAdded: number;
  matchedCatalogRows: number;
  fuzzyMatchedRows: number;
  unmatchedRows: number;
  deductedFromBookQty: boolean;
  totalUnitsDeducted: number;
  shelfReplenishment?: ShelfSalesReplenishmentSummary;
}

/**
 * Formats a Date object or raw POS sale date string into strict `YYYY-MM-DD` local calendar format.
 */
export function formatDateToYyyyMmDd(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatPosSaleDateYyyyMmDd(rawDate?: string): string {
  const now = new Date();
  const clean = String(rawDate ?? '').trim();
  if (!clean) return formatDateToYyyyMmDd(now);

  // Strict YYYY-MM-DD or YYYY/MM/DD (with optional time suffix)
  const isoMatch = clean.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\b|T|\s)/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = String(parseInt(isoMatch[2], 10)).padStart(2, '0');
    const day = String(parseInt(isoMatch[3], 10)).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  // Excel serial date (e.g. 45961)
  if (/^\d{5}(\.\d+)?$/.test(clean)) {
    const serial = parseFloat(clean);
    if (serial > 25569 && serial < 70000) {
      const utcMs = Math.round((serial - 25569) * 86400 * 1000);
      const d = new Date(utcMs);
      if (!isNaN(d.getTime())) {
        const y = d.getUTCFullYear();
        const m = String(d.getUTCMonth() + 1).padStart(2, '0');
        const day = String(d.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      }
    }
  }

  // MM/DD/YY or MM-DD-YYYY
  const usMatch = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s+(.*))?$/);
  if (usMatch) {
    const month = parseInt(usMatch[1], 10);
    const day = parseInt(usMatch[2], 10);
    let year = parseInt(usMatch[3], 10);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const parsed = new Date(clean);
  if (!isNaN(parsed.getTime())) {
    return formatDateToYyyyMmDd(parsed);
  }

  return formatDateToYyyyMmDd(now);
}

/**
 * Parses a POS sale date string (e.g. '2026-10-31', '10/31/2026', '10/31/26 14:22', or Excel serial number)
 * into an ISO timestamp. Explicitly parses YYYY-MM-DD in local time to prevent UTC timezone day shifting.
 * If the date is today's calendar date (or blank), returns current ISO time so it appears immediately
 * inside the 24-hour 'Day' view.
 */
export function parsePosSaleTimestamp(rawDate: string): string {
  const now = new Date();
  const clean = String(rawDate ?? '').trim();
  if (!clean) return now.toISOString();

  let parsed: Date | null = null;

  // 1. Check YYYY-MM-DD or YYYY/MM/DD first (parse in local time at 12:00:00 so UTC offset never shifts the day)
  const ymdMatch = clean.match(
    /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (ymdMatch) {
    const year = parseInt(ymdMatch[1], 10);
    const month = parseInt(ymdMatch[2], 10) - 1;
    const day = parseInt(ymdMatch[3], 10);
    const hours = ymdMatch[4] !== undefined ? parseInt(ymdMatch[4], 10) : 12;
    const mins = ymdMatch[5] !== undefined ? parseInt(ymdMatch[5], 10) : 0;
    const secs = ymdMatch[6] !== undefined ? parseInt(ymdMatch[6], 10) : 0;
    parsed = new Date(year, month, day, hours, mins, secs);
  }

  // 2. Excel serial date (e.g. 45961)
  if ((!parsed || isNaN(parsed.getTime())) && /^\d{5}(\.\d+)?$/.test(clean)) {
    const serial = parseFloat(clean);
    if (serial > 25569 && serial < 70000) {
      const utcMs = Math.round((serial - 25569) * 86400 * 1000);
      const d = new Date(utcMs);
      if (!isNaN(d.getTime())) {
        parsed = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0, 0);
      }
    }
  }

  // 3. MM/DD/YY or MM-DD-YYYY
  if (!parsed || isNaN(parsed.getTime())) {
    const m = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s+(.*))?$/);
    if (m) {
      const month = parseInt(m[1], 10) - 1;
      const day = parseInt(m[2], 10);
      let year = parseInt(m[3], 10);
      if (year < 100) year += year >= 70 ? 1900 : 2000;
      parsed = new Date(year, month, day, 12, 0, 0);
    }
  }

  // 4. Fallback native Date parse
  if (!parsed || isNaN(parsed.getTime())) {
    const fallback = new Date(clean);
    if (!isNaN(fallback.getTime())) {
      parsed = fallback;
    }
  }

  if (!parsed || isNaN(parsed.getTime())) {
    return now.toISOString();
  }

  const isTodayLocal =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();

  if (isTodayLocal || parsed.getTime() > now.getTime()) {
    return now.toISOString();
  }

  return parsed.toISOString();
}

/**
 * Commits parsed POS Sales CSV rows (Date, SKU, Quantity, Description, Price, Cost)
 * using smart check-digit and leading-zero barcode matching.
 */
export async function commitPosSalesCsvUpload(
  existingCatalog: InventoryItem[],
  rows: PosSalesCsvRowInput[],
  options: {
    fileName: string;
    deductFromBookQty: boolean;
    source?: MicroBizSaleSource;
    defaultDestination?: string;
    defaultPoNumber?: string;
    periodSpanDays?: number;
  }
): Promise<PosSalesCsvCommitResult> {
  const matcher = buildPosBarcodeMatcher(existingCatalog);
  const existingSales = await ensureMicroBizSalesHydrated();
  const signatureSet = new Set(existingSales.map((r) => r.signature));

  const newlyAddedSales: MicroBizSaleRecord[] = [];
  const qtyToDeductByItemId = new Map<string, number>();
  const altBarcodesToAddByItemId = new Map<string, Set<string>>();

  let addedSalesCount = 0;
  let duplicateSalesCount = 0;
  let totalUnitsAdded = 0;
  let totalRevenueAdded = 0;
  let totalProfitAdded = 0;
  let matchedCatalogRows = 0;
  let fuzzyMatchedRows = 0;
  let unmatchedRows = 0;

  const saleSource: MicroBizSaleSource = options.source || 'sales_csv';

  // Step 1: Resolve catalog matches and aggregate same-day + same-SKU rows within this upload
  interface DailySkuBucket {
    firstRowIndex: number;
    formattedYmd: string;
    saleIso: string;
    canonicalSku: string;
    canonicalName: string;
    matchedItem?: InventoryItem;
    qtySold: number;
    totalRevenue: number;
    totalCost: number;
    effectivePoNumber?: string;
    effectiveDestination?: string;
    periodSpanDays?: number;
    lineCount: number;
  }

  const dailyBuckets = new Map<string, DailySkuBucket>();
  let validRawRowCount = 0;

  for (const row of rows) {
    if (!row || row.qtySold <= 0) continue;
    validRawRowCount++;

    const match = row.manualMatchedItem
      ? { item: row.manualMatchedItem, matchType: 'exact_sku' as const }
      : matcher(row.rawSku, row.description);
    const matchedItem = match.item;

    if (matchedItem) {
      matchedCatalogRows++;
      if (match.matchType === 'leading_zero' || match.matchType === 'stripped_check_digit') {
        fuzzyMatchedRows++;
      }
      if (row.linkRawSkuAsAltBarcode && row.rawSku.trim()) {
        const cleanRaw = cleanPosSkuString(row.rawSku);
        if (
          cleanRaw &&
          cleanRaw.toLowerCase() !== matchedItem.sku.trim().toLowerCase()
        ) {
          const existingSet = altBarcodesToAddByItemId.get(matchedItem.id) || new Set<string>();
          existingSet.add(cleanRaw);
          altBarcodesToAddByItemId.set(matchedItem.id, existingSet);
        }
      }
    } else {
      unmatchedRows++;
    }

    const canonicalSku = matchedItem
      ? matchedItem.sku
      : cleanPosSkuString(row.rawSku) || `UNMATCHED-${row.rowIndex}`;
    const canonicalName = matchedItem
      ? matchedItem.name
      : row.description.trim() || `Item ${canonicalSku}`;
    const unitCost =
      row.unitCost !== undefined && !isNaN(row.unitCost) && row.unitCost >= 0
        ? row.unitCost
        : matchedItem?.cost || 0;
    const unitPrice =
      row.unitPrice !== undefined && !isNaN(row.unitPrice) && row.unitPrice >= 0
        ? row.unitPrice
        : saleSource === 'internal_po'
        ? unitCost > 0
          ? unitCost
          : matchedItem?.sellingPrice || 0
        : matchedItem?.sellingPrice !== undefined
        ? matchedItem.sellingPrice
        : unitCost > 0
        ? Number((unitCost * 1.5).toFixed(2))
        : 0;

    const lineRevenue = Number((row.qtySold * unitPrice).toFixed(2));
    const lineCost = Number((row.qtySold * unitCost).toFixed(2));
    const formattedYmd = formatPosSaleDateYyyyMmDd(row.rawDate);
    const saleIso = parsePosSaleTimestamp(formattedYmd);
    const effectivePoNumber = (row.poNumber || options.defaultPoNumber || '').trim() || undefined;
    const effectiveDestination =
      (row.destination || options.defaultDestination || '').trim() || undefined;
    const effectiveSpanDays = row.periodSpanDays || options.periodSpanDays;

    const bucketKey = [
      formattedYmd,
      canonicalSku.toLowerCase(),
      (effectiveDestination || '').toLowerCase(),
      (effectivePoNumber || '').toLowerCase(),
      effectiveSpanDays || 1,
    ].join('|');

    const existingBucket = dailyBuckets.get(bucketKey);
    if (existingBucket) {
      existingBucket.qtySold = Number((existingBucket.qtySold + row.qtySold).toFixed(4));
      existingBucket.totalRevenue = Number((existingBucket.totalRevenue + lineRevenue).toFixed(2));
      existingBucket.totalCost = Number((existingBucket.totalCost + lineCost).toFixed(2));
      existingBucket.lineCount += 1;
    } else {
      dailyBuckets.set(bucketKey, {
        firstRowIndex: row.rowIndex,
        formattedYmd,
        saleIso,
        canonicalSku,
        canonicalName,
        matchedItem,
        qtySold: row.qtySold,
        totalRevenue: lineRevenue,
        totalCost: lineCost,
        effectivePoNumber,
        effectiveDestination,
        periodSpanDays: effectiveSpanDays,
        lineCount: 1,
      });
    }
  }

  // Step 2: Convert daily SKU buckets into MicroBizSaleRecords with deterministic signatures
  dailyBuckets.forEach((bucket) => {
    const weightedUnitPrice =
      bucket.qtySold > 0
        ? Number((bucket.totalRevenue / bucket.qtySold).toFixed(2))
        : 0;
    const weightedUnitCost =
      bucket.qtySold > 0
        ? Number((bucket.totalCost / bucket.qtySold).toFixed(2))
        : 0;
    const revenue = Number(bucket.totalRevenue.toFixed(2));
    const profit = Number((revenue - bucket.totalCost).toFixed(2));

    const signature = [
      saleSource === 'internal_po' ? 'internal_po_sale' : 'pos_sales_csv_daily',
      (bucket.effectivePoNumber || options.fileName).trim().toLowerCase(),
      bucket.effectiveDestination ? bucket.effectiveDestination.toLowerCase() : '',
      bucket.formattedYmd,
      bucket.canonicalSku.toLowerCase(),
      bucket.qtySold,
      revenue.toFixed(2),
    ].join('|');

    if (signatureSet.has(signature)) {
      duplicateSalesCount++;
      return;
    }
    signatureSet.add(signature);

    newlyAddedSales.push({
      id: `${saleSource === 'internal_po' ? 'posale' : 'csvsale'}_${Date.now()}_${bucket.firstRowIndex}_${Math.random().toString(36).slice(2, 6)}`,
      signature,
      invoiceNumber:
        bucket.effectivePoNumber ||
        (saleSource === 'internal_po' ? 'INTERNAL-PO' : 'POS-CSV'),
      poNumber: bucket.effectivePoNumber,
      destination: bucket.effectiveDestination,
      timestamp: bucket.saleIso,
      sku: bucket.canonicalSku,
      vendorSku: bucket.matchedItem?.vendorSku,
      vendor: bucket.matchedItem?.vendor,
      itemName: bucket.canonicalName,
      category: bucket.matchedItem?.category || 'Uncategorized',
      qtySold: Number(bucket.qtySold.toFixed(2)),
      unitPrice: weightedUnitPrice,
      unitCost: weightedUnitCost,
      totalRevenue: revenue,
      grossProfit: profit,
      source: saleSource,
      sourceFileName: options.fileName,
      periodSpanDays: bucket.periodSpanDays,
      aggregatedLineCount: bucket.lineCount,
    });

    addedSalesCount++;
    totalUnitsAdded += bucket.qtySold;
    totalRevenueAdded += revenue;
    totalProfitAdded += profit;

    if (bucket.matchedItem && options.deductFromBookQty) {
      qtyToDeductByItemId.set(
        bucket.matchedItem.id,
        (qtyToDeductByItemId.get(bucket.matchedItem.id) || 0) + bucket.qtySold
      );
    }
  });

  const combinedSales = [...newlyAddedSales, ...existingSales].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );

  if (newlyAddedSales.length > 0) {
    await setMicroBizSalesSync(combinedSales);
    applySalesToTrackedLotsFefo(
      newlyAddedSales.map((r) => ({
        sku: r.sku,
        unitsSold: r.qtySold,
        soldAt: r.timestamp,
      })),
      existingCatalog
    );
  }

  // Enrich catalog items with updated sales velocity, optional Book Qty deduction, and linked barcodes
  const metricsMap = computeProductSalesMetricsMap(existingCatalog, combinedSales, 30);
  let totalUnitsDeducted = 0;

  const updatedCatalog = existingCatalog.map((item) => {
    const key = normalizeSkuKey(item.sku, item.id);
    const m = metricsMap.get(key);
    const deductQty = options.deductFromBookQty ? qtyToDeductByItemId.get(item.id) || 0 : 0;
    const newAltSet = altBarcodesToAddByItemId.get(item.id);

    let nextExpectedQty = item.expectedQty;
    let nextLastImportedQty = item.lastImportedQty;
    if (deductQty > 0) {
      const actualDeducted = Math.min(item.expectedQty, deductQty);
      totalUnitsDeducted += actualDeducted;
      nextExpectedQty = Math.max(0, Number((item.expectedQty - deductQty).toFixed(2)));
      if (nextLastImportedQty !== undefined) {
        nextLastImportedQty = Math.max(0, Number((nextLastImportedQty - deductQty).toFixed(2)));
      } else {
        nextLastImportedQty = nextExpectedQty;
      }
    }

    const nextAltBarcodes = newAltSet
      ? Array.from(new Set([...(item.alternateBarcodes || []), ...Array.from(newAltSet)]))
      : item.alternateBarcodes;

    if ((m && m.unitsSoldAllTime > 0) || deductQty > 0 || newAltSet) {
      return {
        ...item,
        alternateBarcodes: nextAltBarcodes,
        expectedQty: nextExpectedQty,
        lastImportedQty: nextLastImportedQty,
        totalUnitsSoldTracked: m ? m.unitsSoldAllTime : item.totalUnitsSoldTracked,
        avgDailySales: m ? m.avgDailyVelocity : item.avgDailySales,
        lastSoldAt: (m && m.lastSoldAt) || item.lastSoldAt,
      };
    }
    return item;
  });

  if (newlyAddedSales.length > 0 || altBarcodesToAddByItemId.size > 0) {
    await saveProductsToLocalDb(updatedCatalog);
  }

  let shelfReplenishment: ShelfSalesReplenishmentSummary | undefined;
  if (saleSource === 'sales_csv' && newlyAddedSales.length > 0) {
    const postMatcher = buildPosBarcodeMatcher(updatedCatalog);
    shelfReplenishment = enqueueSoldItemsToShelfReplenishment(
      newlyAddedSales,
      updatedCatalog,
      {
        mode: 'auto',
        resolveCatalogItem: (rec) =>
          postMatcher(rec.sku, rec.itemName).item ||
          (rec.vendorSku ? postMatcher(rec.vendorSku, rec.itemName).item : undefined),
      }
    );
  }

  return {
    updatedCatalog,
    addedSalesCount,
    duplicateSalesCount,
    rawInputRowsCount: validRawRowCount,
    compactedDailySkuCount: dailyBuckets.size,
    totalUnitsAdded: Number(totalUnitsAdded.toFixed(2)),
    totalRevenueAdded: Number(totalRevenueAdded.toFixed(2)),
    totalProfitAdded: Number(totalProfitAdded.toFixed(2)),
    matchedCatalogRows,
    fuzzyMatchedRows,
    unmatchedRows,
    deductedFromBookQty: options.deductFromBookQty,
    totalUnitsDeducted: Number(totalUnitsDeducted.toFixed(2)),
    shelfReplenishment,
  };
}

export function getInternalTransferPosSync(): InternalTransferPO[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(INTERNAL_TRANSFER_POS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveInternalTransferPosSync(pos: InternalTransferPO[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(INTERNAL_TRANSFER_POS_STORAGE_KEY, JSON.stringify(pos));
    window.dispatchEvent(new CustomEvent('scancount_internal_pos_changed'));
  } catch (err) {
    console.warn('Failed to save internal transfer POs:', err);
  }
}

export function deleteInternalTransferPoSync(poId: string): InternalTransferPO[] {
  const existing = getInternalTransferPosSync();
  const next = existing.filter((p) => p.id !== poId);
  saveInternalTransferPosSync(next);
  return next;
}

export function onInternalTransferPosChanged(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback();
  window.addEventListener('scancount_internal_pos_changed', handler);
  return () => window.removeEventListener('scancount_internal_pos_changed', handler);
}

/**
 * Commits a Restaurant or Bar Purchase Order directly as Sales (`source: 'internal_po'`),
 * deducts quantities from store book inventory, updates sales & reorder velocity,
 * and records the Purchase Order in the Restaurant & Bar PO history ledger.
 */
export async function commitInternalTransferPo(
  existingCatalog: InventoryItem[],
  params: {
    poNumber: string;
    destination: string;
    dateYmd: string;
    fileName?: string;
    notes?: string;
    deductFromBookQty: boolean;
    rows: PosSalesCsvRowInput[];
  }
): Promise<{
  commitResult: PosSalesCsvCommitResult;
  savedPo: InternalTransferPO;
}> {
  const cleanPoNum = params.poNumber.trim() || `PO-${params.dateYmd.replace(/-/g, '')}`;
  const cleanDest = params.destination.trim() || 'Restaurant';

  const commitResult = await commitPosSalesCsvUpload(existingCatalog, params.rows, {
    fileName: params.fileName || `${cleanDest}_${cleanPoNum}.pdf`,
    deductFromBookQty: params.deductFromBookQty,
    source: 'internal_po',
    defaultDestination: cleanDest,
    defaultPoNumber: cleanPoNum,
  });

  const matcher = buildPosBarcodeMatcher(commitResult.updatedCatalog);
  const poItems: InternalTransferLineItem[] = [];

  for (const row of params.rows) {
    if (!row || row.qtySold <= 0) continue;
    const matched = row.manualMatchedItem
      ? commitResult.updatedCatalog.find((i) => i.id === row.manualMatchedItem?.id) ||
        row.manualMatchedItem
      : matcher(row.rawSku, row.description).item;

    const unitCost =
      row.unitCost !== undefined && !isNaN(row.unitCost)
        ? row.unitCost
        : matched?.cost || 0;
    const unitPrice =
      row.unitPrice !== undefined && !isNaN(row.unitPrice)
        ? row.unitPrice
        : unitCost > 0
        ? unitCost
        : matched?.sellingPrice || 0;
    const totalAmount = Number((row.qtySold * unitPrice).toFixed(2));

    poItems.push({
      id: `poline_${Date.now()}_${row.rowIndex}`,
      rawCode: row.rawSku,
      rawDescription: row.description,
      matchedItemId: matched?.id,
      sku: matched?.sku || cleanPosSkuString(row.rawSku) || `ITEM-${row.rowIndex}`,
      vendorSku: matched?.vendorSku,
      name: matched?.name || row.description || `Item ${row.rowIndex}`,
      size: matched?.size,
      category: matched?.category || 'Uncategorized',
      vendor: matched?.vendor,
      qtySold: row.qtySold,
      unitPrice,
      unitCost,
      totalAmount,
      newStock: matched?.expectedQty,
    });
  }

  const totalUnits = Number(
    poItems.reduce((s, i) => s + i.qtySold, 0).toFixed(2)
  );
  const totalAmount = Number(
    poItems.reduce((s, i) => s + i.totalAmount, 0).toFixed(2)
  );

  const savedPo: InternalTransferPO = {
    id: `intpo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    poNumber: cleanPoNum,
    destination: cleanDest,
    date: formatPosSaleDateYyyyMmDd(params.dateYmd),
    createdAt: new Date().toISOString(),
    fileName: params.fileName,
    notes: params.notes,
    deductedFromStock: params.deductFromBookQty,
    totalSkus: poItems.length,
    totalUnits,
    totalAmount,
    items: poItems,
  };

  const existingPos = getInternalTransferPosSync();
  saveInternalTransferPosSync([savedPo, ...existingPos]);

  return { commitResult, savedPo };
}

/**
 * Deduplicates and saves imported or delta-detected MicroBiz sale records,
 * and updates product sales velocity fields (`totalUnitsSoldTracked`, `lastSoldAt`, `avgDailySales`) in the local catalog.
 */
export async function saveMicroBizSalesRecords(
  incoming: MicroBizSaleRecord[],
  fileName: string = 'TRANS.DBF',
  options?: { skipShelfReplenishment?: boolean }
): Promise<MicroBizSalesSyncResult> {
  const yieldToMain = (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

  // Always wait for the full IndexedDB sales ledger (up to 25,000 rows) before deduplicating,
  // so we never compare against a truncated 3,500-row localStorage mirror on app boot.
  const hydratedExisting = await ensureMicroBizSalesHydrated();
  const existing = [...hydratedExisting];
  const signatureSet = new Set(existing.map((r) => r.signature));

  // Build migration buckets for existing records saved with legacy shifting row indices
  // (`row_1234|...` for INVOICE/TRANS.DBF and `po_hi_neg*|...|1234` for PO_HI.DBF)
  // so they seamlessly match and upgrade in-place instead of re-importing as "new" sales.
  const legacyInvoiceBuckets = new Map<string, number[]>();
  const legacyPoHiBuckets = new Map<string, number[]>();
  for (let idx = 0; idx < existing.length; idx++) {
    const rec = existing[idx];
    if (!rec?.signature) continue;
    if (
      (rec.source === 'invoice_dbf' ||
        rec.source === 'trans_dbf' ||
        rec.source === 'sales_csv') &&
      isLegacyRowIndexInvoiceSig(rec.signature)
    ) {
      const contentKey = extractInvoiceContentKeyFromSignature(rec.signature);
      if (contentKey) {
        const list = legacyInvoiceBuckets.get(contentKey);
        if (list) list.push(idx);
        else legacyInvoiceBuckets.set(contentKey, [idx]);
      }
    } else if (rec.source === 'po_hi_negative' && isLegacyRowIndexPoHiSig(rec.signature)) {
      const core = extractPoHiCoreFromSignature(rec.signature);
      if (core) {
        const list = legacyPoHiBuckets.get(core);
        if (list) list.push(idx);
        else legacyPoHiBuckets.set(core, [idx]);
      }
    }
  }

  let existingUpgraded = false;
  let addedCount = 0;
  let duplicateCount = 0;
  let totalUnitsAdded = 0;
  let totalRevenueAdded = 0;
  const newlyAdded: MicroBizSaleRecord[] = [];

  // Track latest chronological Cost, Day Price (CUST_NUM = 6), and Night Price (CUST_NUM = blank or 7) discovered in incoming DBF records
  interface DiscoveredPriceEntry {
    value: number;
    timestamp: string;
  }
  const discoveredCosts = new Map<string, DiscoveredPriceEntry>();
  const discoveredDayPrices = new Map<string, DiscoveredPriceEntry>();
  const discoveredNightPrices = new Map<string, DiscoveredPriceEntry>();

  const setLatestDiscovered = (
    map: Map<string, DiscoveredPriceEntry>,
    key: string,
    value: number,
    timestamp: string
  ) => {
    if (!key || !(value > 0)) return;
    const prev = map.get(key);
    if (!prev || !prev.timestamp || timestamp >= prev.timestamp) {
      map.set(key, { value, timestamp });
    }
  };

  const managedVendors = loadManagedVendors();
  let sliceStart = performance.now();

  for (let i = 0; i < incoming.length; i++) {
    if (i > 0 && i % 800 === 0 && performance.now() - sliceStart > 10) {
      await yieldToMain();
      sliceStart = performance.now();
    }
    const rawRecord = incoming[i];
    if (!rawRecord || rawRecord.qtySold <= 0 || rawRecord.source === 'product_delta') continue;
    const resolvedVen = rawRecord.vendor
      ? resolveVendorDisplayName(rawRecord.vendor, managedVendors) || rawRecord.vendor
      : undefined;
    const record: MicroBizSaleRecord = normalizeSaleRecordForStorage(
      resolvedVen !== rawRecord.vendor ? { ...rawRecord, vendor: resolvedVen } : rawRecord
    );

    if (record.sku) {
      const skuKey = normalizeSkuKey(record.sku);
      const zeroKey = skuKey.replace(/^0+/, '');
      const recTs = record.timestamp || '';

      if (record.unitCost !== undefined && !isNaN(record.unitCost) && record.unitCost > 0) {
        setLatestDiscovered(discoveredCosts, skuKey, record.unitCost, recTs);
        if (zeroKey) setLatestDiscovered(discoveredCosts, zeroKey, record.unitCost, recTs);
      }

      if (
        record.unitPrice > 0 &&
        record.source !== 'po_hi_negative' &&
        record.source !== 'internal_po'
      ) {
        if (record.priceTier === 'day') {
          setLatestDiscovered(discoveredDayPrices, skuKey, record.unitPrice, recTs);
          if (zeroKey) setLatestDiscovered(discoveredDayPrices, zeroKey, record.unitPrice, recTs);
        } else if (record.priceTier === 'night') {
          setLatestDiscovered(discoveredNightPrices, skuKey, record.unitPrice, recTs);
          if (zeroKey) setLatestDiscovered(discoveredNightPrices, zeroKey, record.unitPrice, recTs);
        }
      }
    }

    const legacyPoHiSig =
      record.source === 'po_hi_negative'
        ? record.signature.replace(/^po_hi_neg_cost\|/, 'po_hi_neg|')
        : null;
    if (signatureSet.has(record.signature) || (legacyPoHiSig && signatureSet.has(legacyPoHiSig))) {
      duplicateCount++;
      continue;
    }

    // Seamless migration: match incoming record against any legacy shifting-row-index record
    // already stored in IndexedDB and upgrade its signature in-place instead of double-counting.
    if (
      record.source === 'invoice_dbf' ||
      record.source === 'trans_dbf' ||
      record.source === 'sales_csv'
    ) {
      const contentKey = extractInvoiceContentKeyFromSignature(record.signature);
      const bucket = contentKey ? legacyInvoiceBuckets.get(contentKey) : undefined;
      if (bucket && bucket.length > 0) {
        const existingIdx = bucket.pop()!;
        existing[existingIdx] = {
          ...existing[existingIdx],
          signature: record.signature,
          invoiceNumber: existing[existingIdx].invoiceNumber || record.invoiceNumber,
        };
        existingUpgraded = true;
        signatureSet.add(record.signature);
        duplicateCount++;
        continue;
      }
    } else if (record.source === 'po_hi_negative') {
      const core = extractPoHiCoreFromSignature(record.signature);
      const bucket = core ? legacyPoHiBuckets.get(core) : undefined;
      if (bucket && bucket.length > 0) {
        const existingIdx = bucket.pop()!;
        existing[existingIdx] = {
          ...existing[existingIdx],
          signature: record.signature,
        };
        existingUpgraded = true;
        signatureSet.add(record.signature);
        if (legacyPoHiSig) signatureSet.add(legacyPoHiSig);
        duplicateCount++;
        continue;
      }
    }

    signatureSet.add(record.signature);
    if (legacyPoHiSig) signatureSet.add(legacyPoHiSig);
    newlyAdded.push(record);
    addedCount++;
    totalUnitsAdded += record.qtySold;
    totalRevenueAdded += record.totalRevenue;
  }

  const inMemoryCatalog = getLocalProductsSync();

  // Compute date range covered by incoming parsed records for transparent sync status
  let dateRangeStart: string | undefined;
  let dateRangeEnd: string | undefined;
  for (let i = 0; i < incoming.length; i++) {
    const rec = incoming[i];
    if (!rec?.timestamp) continue;
    const bounds = getSaleRecordEffectiveTimeBounds(rec.timestamp);
    if (!bounds.valid || !bounds.localYmd) continue;
    if (!dateRangeStart || bounds.localYmd < dateRangeStart) dateRangeStart = bounds.localYmd;
    if (!dateRangeEnd || bounds.localYmd > dateRangeEnd) dateRangeEnd = bounds.localYmd;
  }

  await yieldToMain();
  const combined =
    newlyAdded.length > 0
      ? [...newlyAdded, ...existing].sort(compareSaleRecordsDesc)
      : existing;

  if (newlyAdded.length > 0 || existingUpgraded) {
    // Full rewrite when existing legacy signatures were upgraded; incremental put otherwise
    await setMicroBizSalesSync(combined, existingUpgraded ? undefined : newlyAdded);
    await yieldToMain();
  }

  // Update product sales summary fields and Cost, Day Price, and Night Price in the local catalog
  const catalog = inMemoryCatalog.length > 0 ? inMemoryCatalog : await loadLocalProductsFromDb();
  if (catalog.length > 0) {
    const metricsMap = computeProductSalesMetricsMap(catalog, combined, 30);
    await yieldToMain();
    const updatedProducts: InventoryItem[] = [];
    let catalogPricesChanged = false;

    for (let i = 0; i < catalog.length; i++) {
      const item = catalog[i];
      const key = normalizeSkuKey(item.sku, item.id);
      const zKey = key.replace(/^0+/, '');
      const m = metricsMap.get(key);
      const foundCost =
        (discoveredCosts.get(key) ?? (zKey ? discoveredCosts.get(zKey) : undefined))?.value;
      const foundDayPrice =
        (discoveredDayPrices.get(key) ?? (zKey ? discoveredDayPrices.get(zKey) : undefined))?.value;
      const foundNightPrice =
        (discoveredNightPrices.get(key) ?? (zKey ? discoveredNightPrices.get(zKey) : undefined))?.value;

      const nextCost =
        foundCost !== undefined && foundCost > 0 ? foundCost : item.cost;
      const nextDayPrice =
        foundDayPrice !== undefined && foundDayPrice > 0 ? foundDayPrice : item.dayPrice;
      const nextSellingPrice =
        foundNightPrice !== undefined && foundNightPrice > 0 ? foundNightPrice : item.sellingPrice;

      const priceChanged =
        nextCost !== item.cost ||
        nextDayPrice !== item.dayPrice ||
        nextSellingPrice !== item.sellingPrice;
      if (priceChanged) {
        catalogPricesChanged = true;
      }

      const resolvedItemVendor = item.vendor
        ? resolveVendorDisplayName(item.vendor, managedVendors) || item.vendor
        : m?.vendor
        ? resolveVendorDisplayName(m.vendor, managedVendors) || m.vendor
        : item.vendor;
      const vendorChanged = resolvedItemVendor !== item.vendor;

      const nextTotalUnitsSold =
        m && m.unitsSoldAllTime > 0 ? m.unitsSoldAllTime : item.totalUnitsSoldTracked;
      const nextLastSoldAt = (m && m.lastSoldAt) || item.lastSoldAt;
      const nextAvgDailySales =
        m && m.unitsSoldAllTime > 0 ? m.avgDailyVelocity : item.avgDailySales;

      const metricsChanged =
        nextTotalUnitsSold !== item.totalUnitsSoldTracked ||
        nextLastSoldAt !== item.lastSoldAt ||
        nextAvgDailySales !== item.avgDailySales;

      if (metricsChanged || priceChanged || vendorChanged) {
        if (vendorChanged) {
          catalogPricesChanged = true;
        }
        updatedProducts.push({
          ...item,
          vendor: resolvedItemVendor,
          cost: nextCost,
          dayPrice: nextDayPrice,
          sellingPrice: nextSellingPrice,
          totalUnitsSoldTracked: nextTotalUnitsSold,
          lastSoldAt: nextLastSoldAt,
          avgDailySales: nextAvgDailySales,
        });
      }
    }
    if (updatedProducts.length > 0) {
      await saveProductsToLocalDb(updatedProducts, { sourceLabel: fileName || 'Sales DBF Sync' });
      if (catalogPricesChanged && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('scancount_catalog_prices_updated'));
      }
    }
  }

  let shelfReplenishment: ShelfSalesReplenishmentSummary | undefined;
  if (!options?.skipShelfReplenishment && newlyAdded.length > 0) {
    const postCatalog = getLocalProductsSync().length > 0 ? getLocalProductsSync() : catalog;
    if (postCatalog.length > 0) {
      const postMatcher = buildPosBarcodeMatcher(postCatalog);
      shelfReplenishment = enqueueSoldItemsToShelfReplenishment(
        newlyAdded,
        postCatalog,
        {
          mode: 'auto',
          resolveCatalogItem: (rec) =>
            postMatcher(rec.sku, rec.itemName).item ||
            (rec.vendorSku ? postMatcher(rec.vendorSku, rec.itemName).item : undefined),
        }
      );
    }
  }

  return {
    addedCount,
    duplicateCount,
    totalSalesCount: combined.length,
    totalUnitsAdded: Number(totalUnitsAdded.toFixed(2)),
    totalRevenueAdded: Number(totalRevenueAdded.toFixed(2)),
    fileName,
    syncedAt: new Date().toISOString(),
    parsedRowCount: incoming.length,
    dateRangeStart,
    dateRangeEnd,
    shelfReplenishment,
  };
}

export interface ProductSalesMetric {
  sku: string;
  itemName: string;
  vendor?: string;
  vendorSku?: string;
  category?: string;
  onHandQty: number;
  unitCost?: number;
  sellingPrice?: number;
  unitsSoldWindow: number;
  unitsSoldAllTime: number;
  revenueWindow: number;
  profitWindow: number;
  transactionCountWindow: number;
  avgDailyVelocity: number; // units per day
  daysOfSupply: number | null; // null if velocity is 0
  lastSoldAt?: string;
  suggestedReorderQty: number;
}

/**
 * Computes per-SKU sales velocity, revenue, profit, and days-of-supply across the catalog and sales ledger.
 */
export function computeProductSalesMetricsMap(
  catalogItems: InventoryItem[],
  salesRecords: MicroBizSaleRecord[] = getMicroBizSalesSync(),
  windowDays: number = 30,
  targetDaysOfSupply: number = 7
): Map<string, ProductSalesMetric> {
  const result = new Map<string, ProductSalesMetric>();
  const nowMs = Date.now();
  const cutoffMs = windowDays > 0 ? nowMs - windowDays * 86400000 : 0;

  const managedVendors = loadManagedVendors();
  const zeroTrimToKey = new Map<string, string>();
  const rawMatcher = buildPosBarcodeMatcher(catalogItems);
  const matcherCache = new Map<string, InventoryItem | undefined>();
  const matchSaleItem = (
    rawSku: string,
    rawVendorSku?: string,
    rawName?: string
  ): InventoryItem | undefined => {
    const cacheKey = `${rawSku}\0${rawVendorSku || ''}\0${rawName || ''}`;
    if (matcherCache.has(cacheKey)) return matcherCache.get(cacheKey);
    let matched = rawMatcher(rawSku, rawName).item;
    if (!matched && rawVendorSku) {
      matched = rawMatcher(rawVendorSku, rawName).item;
    }
    matcherCache.set(cacheKey, matched);
    return matched;
  };

  for (const item of catalogItems) {
    const key = normalizeSkuKey(item.sku, item.id);
    const z = key.replace(/^0+/, '');
    if (z) zeroTrimToKey.set(z, key);

    result.set(key, {
      sku: item.sku,
      itemName: item.name,
      vendor: item.vendor ? resolveVendorDisplayName(item.vendor, managedVendors) || item.vendor : undefined,
      vendorSku: item.vendorSku,
      category: item.category,
      onHandQty: item.expectedQty,
      unitCost: item.cost,
      sellingPrice: item.sellingPrice,
      unitsSoldWindow: 0,
      unitsSoldAllTime: 0,
      revenueWindow: 0,
      profitWindow: 0,
      transactionCountWindow: 0,
      avgDailyVelocity: 0,
      daysOfSupply: null,
      lastSoldAt: item.lastSoldAt,
      suggestedReorderQty: 0,
    });
  }

  // Track earliest sale timestamp and explicit periodSpanDays per SKU to compute accurate daily velocity
  const earliestSaleMsMap = new Map<string, number>();
  const allTimeEarliestSaleMsMap = new Map<string, number>();
  const maxPeriodSpanDaysMap = new Map<string, number>();

  for (const sale of salesRecords) {
    if (!sale || sale.qtySold <= 0 || sale.source === 'product_delta') continue;
    const rawKey = normalizeSkuKey(sale.sku);
    const zKey = rawKey.replace(/^0+/, '');
    const matchedCatalogItem = matchSaleItem(
      sale.sku || '',
      sale.vendorSku,
      sale.itemName || (sale as { name?: string }).name
    );
    const matchedKey = matchedCatalogItem
      ? normalizeSkuKey(matchedCatalogItem.sku, matchedCatalogItem.id)
      : (result.has(rawKey) ? rawKey : undefined) ||
        (zKey ? zeroTrimToKey.get(zKey) : undefined) ||
        rawKey;

    const resolvedSaleVendor = sale.vendor
      ? resolveVendorDisplayName(sale.vendor, managedVendors) || sale.vendor
      : undefined;

    let entry = result.get(matchedKey);
    if (!entry) {
      entry = {
        sku: sale.sku,
        itemName: sale.itemName,
        vendor: resolvedSaleVendor,
        vendorSku: sale.vendorSku,
        category: sale.category,
        onHandQty: sale.newOnHand ?? 0,
        unitCost: sale.unitCost,
        sellingPrice: sale.unitPrice,
        unitsSoldWindow: 0,
        unitsSoldAllTime: 0,
        revenueWindow: 0,
        profitWindow: 0,
        transactionCountWindow: 0,
        avgDailyVelocity: 0,
        daysOfSupply: null,
        lastSoldAt: sale.timestamp,
        suggestedReorderQty: 0,
      };
      result.set(matchedKey, entry);
    } else if (!entry.vendor && resolvedSaleVendor) {
      entry.vendor = resolvedSaleVendor;
    }

    const saleBounds = getSaleRecordEffectiveTimeBounds(sale.timestamp);
    const saleMs = saleBounds.valid
      ? saleBounds.soldMs
      : new Date(sale.timestamp).getTime() || nowMs;
    const effectiveWindowMs = saleBounds.valid ? saleBounds.endOfDayMs : saleMs;

    entry.unitsSoldAllTime = Number((entry.unitsSoldAllTime + sale.qtySold).toFixed(2));
    const prevLastSoldBounds = entry.lastSoldAt
      ? getSaleRecordEffectiveTimeBounds(entry.lastSoldAt)
      : null;
    const prevLastSoldMs =
      prevLastSoldBounds && prevLastSoldBounds.valid
        ? prevLastSoldBounds.soldMs
        : entry.lastSoldAt
        ? new Date(entry.lastSoldAt).getTime()
        : 0;
    if (!entry.lastSoldAt || saleMs > prevLastSoldMs) {
      entry.lastSoldAt = sale.timestamp;
    }

    const prevAllTimeEarliest = allTimeEarliestSaleMsMap.get(matchedKey);
    if (!prevAllTimeEarliest || saleMs < prevAllTimeEarliest) {
      allTimeEarliestSaleMsMap.set(matchedKey, saleMs);
    }

    if (sale.periodSpanDays && sale.periodSpanDays > 1) {
      const prevSpan = maxPeriodSpanDaysMap.get(matchedKey) || 0;
      if (sale.periodSpanDays > prevSpan) {
        maxPeriodSpanDaysMap.set(matchedKey, sale.periodSpanDays);
      }
    }

    if (
      windowDays <= 0 ||
      effectiveWindowMs >= cutoffMs ||
      (sale.periodSpanDays && sale.periodSpanDays >= windowDays)
    ) {
      const isAtCostTransfer =
        sale.source === 'po_hi_negative' || sale.source === 'internal_po';
      const resolvedCost = sale.unitCost ?? entry.unitCost ?? 0;
      const lineRevenue = isAtCostTransfer
        ? Number((sale.qtySold * resolvedCost).toFixed(2))
        : sale.totalRevenue;
      const profit = isAtCostTransfer
        ? 0
        : sale.grossProfit !== undefined
        ? sale.grossProfit
        : entry.unitCost !== undefined
        ? lineRevenue - entry.unitCost * sale.qtySold
        : 0;
      entry.unitsSoldWindow = Number((entry.unitsSoldWindow + sale.qtySold).toFixed(2));
      entry.revenueWindow = Number((entry.revenueWindow + lineRevenue).toFixed(2));
      entry.profitWindow = Number((entry.profitWindow + profit).toFixed(2));
      entry.transactionCountWindow += 1;

      const prevEarliest = earliestSaleMsMap.get(matchedKey);
      if (!prevEarliest || saleMs < prevEarliest) {
        earliestSaleMsMap.set(matchedKey, saleMs);
      }
    }
  }

  const capacityByKey = new Map<
    string,
    { totalCapacity: number; minStock: number; unitsPerCase: number }
  >();
  for (const item of catalogItems) {
    const key = normalizeSkuKey(item.sku, item.id);
    const totalCapacity =
      Math.max(0, item.floorShelfCapacity || 0) + Math.max(0, item.backroomCapacity || 0);
    const minStock = Math.max(0, item.minStock || 0);
    const unitsPerCase =
      item.unitsPerCase && item.unitsPerCase > 1 ? Math.round(item.unitsPerCase) : 1;
    if (totalCapacity > 0 || minStock > 0 || unitsPerCase > 1) {
      capacityByKey.set(key, { totalCapacity, minStock, unitsPerCase });
    }
  }

  // Finalize daily velocity, days of supply, and suggested reorder qty
  result.forEach((metric, key) => {
    const capInfo = capacityByKey.get(key);
    const totalCapacity = capInfo ? capInfo.totalCapacity : 0;
    const minStock = capInfo ? capInfo.minStock : 0;
    const unitsPerCase = capInfo ? capInfo.unitsPerCase : 1;
    const configuredSpanDays = maxPeriodSpanDaysMap.get(key) || 0;

    if (metric.unitsSoldWindow > 0 || metric.unitsSoldAllTime > 0) {
      const useWindow = metric.unitsSoldWindow > 0;
      const unitsForVelocity = useWindow ? metric.unitsSoldWindow : metric.unitsSoldAllTime;
      const earliestMs = useWindow
        ? earliestSaleMsMap.get(key)
        : allTimeEarliestSaleMsMap.get(key);

      const rawObservedDays = earliestMs
        ? Math.max(3, Math.ceil((nowMs - earliestMs) / 86400000) + 1)
        : Math.max(7, windowDays || 30);

      // Respect configuredSpanDays (e.g. 365 days for an undated 1-Year Summary upload)
      const observedSpanDays = Math.max(
        configuredSpanDays,
        useWindow && configuredSpanDays === 0
          ? Math.min(windowDays || 30, rawObservedDays)
          : Math.max(30, rawObservedDays)
      );

      const velocity = Number((unitsForVelocity / Math.max(1, observedSpanDays)).toFixed(2));
      metric.avgDailyVelocity = Math.max(0.05, velocity);
      metric.daysOfSupply =
        metric.avgDailyVelocity > 0
          ? Math.max(0, Math.round(metric.onHandQty / metric.avgDailyVelocity))
          : null;

      const velocityTarget = Math.ceil(metric.avgDailyVelocity * targetDaysOfSupply);
      const targetStock =
        totalCapacity > 0 ? Math.max(velocityTarget, totalCapacity) : velocityTarget;
      const deficit = targetStock - metric.onHandQty;
      if (deficit > 0) {
        const rawOrder = Math.max(unitsPerCase, Math.ceil(deficit));
        metric.suggestedReorderQty =
          unitsPerCase > 1
            ? Math.max(unitsPerCase, Math.ceil(rawOrder / unitsPerCase) * unitsPerCase)
            : rawOrder;
      } else {
        metric.suggestedReorderQty = 0;
      }
    } else if (totalCapacity > 0 && metric.onHandQty < (minStock > 0 ? minStock : totalCapacity)) {
      const deficit = totalCapacity - metric.onHandQty;
      if (deficit > 0) {
        const rawOrder = Math.max(unitsPerCase, Math.ceil(deficit));
        metric.suggestedReorderQty =
          unitsPerCase > 1
            ? Math.max(unitsPerCase, Math.ceil(rawOrder / unitsPerCase) * unitsPerCase)
            : rawOrder;
      } else {
        metric.suggestedReorderQty = 0;
      }
    }
  });

  return result;
}

export type AutoReorderUrgency =
  | 'critical'
  | 'below_min_stock'
  | 'velocity_deficit'
  | 'count_shortage';

export interface AutoReorderSuggestion {
  item: InventoryItem;
  sku: string;
  name: string;
  vendor: string;
  vendorSku?: string;
  category: string;
  location?: string;
  expectedQty: number;
  minStock: number;
  isBelowMinStock: boolean;
  countedQty: number;
  hasPhysicalCount: boolean;
  effectiveStock: number;
  expectedShortage: number;
  unitsSoldWindow: number;
  revenueWindow: number;
  profitWindow: number;
  avgDailyVelocity: number;
  daysOfSupply: number | null;
  velocityTargetStock: number;
  combinedTargetStock: number;
  rawDeficit: number;
  onOrderQty: number;
  openPoNumbers: string[];
  netDeficit: number;
  suggestedReorderQty: number;
  unitsPerCase: number;
  unitCost: number;
  extendedCost: number;
  urgency: AutoReorderUrgency;
  reasonSummary: string;
  lastSoldAt?: string;
}

export interface AutoReorderOptions {
  windowDays?: number;
  targetDaysOfSupply?: number;
  safetyStockDays?: number;
  includeCountShortages?: boolean;
  roundToCasePack?: boolean;
  subtractOnOrder?: boolean;
}

export interface MicroBizPoSyncSummary {
  addedPoCount: number;
  updatedPoCount: number;
  totalOpenPosSynced: number;
  totalOpenLines: number;
  totalOpenUnits: number;
  allInvoices: ReceivingInvoice[];
}

let cachedReceivingInvoices: ReceivingInvoice[] | null = null;

function isAutoSyncedPoSource(source?: string): boolean {
  return source === 'po_hi_dbf' || source === 'microbiz_po_dbf' || source === 'dropbox_po';
}

function pruneReceivingInvoicesForStorage(
  invoices: ReceivingInvoice[],
  maxSyncedPoCount: number
): ReceivingInvoice[] {
  const protectedInvoices: ReceivingInvoice[] = [];
  const autoSyncedInvoices: ReceivingInvoice[] = [];

  for (const inv of invoices) {
    if (!inv) continue;
    const hasStaffScans =
      inv.status === 'completed' ||
      (Array.isArray(inv.items) && inv.items.some((line) => (line.receivedQty || 0) > 0));
    if (!isAutoSyncedPoSource(inv.source) || hasStaffScans) {
      protectedInvoices.push(inv);
    } else {
      autoSyncedInvoices.push(inv);
    }
  }

  // Sort auto-synced historical POs newest-first so we always retain the most recent vendor invoices
  autoSyncedInvoices.sort((a, b) => {
    const da = a.date || a.createdAt || '';
    const db = b.date || b.createdAt || '';
    return db.localeCompare(da);
  });

  return [...protectedInvoices, ...autoSyncedInvoices.slice(0, maxSyncedPoCount)];
}

export function getReceivingInvoicesSync(): ReceivingInvoice[] {
  if (typeof window === 'undefined') return [];
  if (cachedReceivingInvoices !== null) return cachedReceivingInvoices;
  try {
    const raw = localStorage.getItem(RECEIVING_INVOICES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [];
    cachedReceivingInvoices = list;
    return list;
  } catch {
    return [];
  }
}

export function notifyReceivingInvoicesChanged(nextCached?: ReceivingInvoice[] | null): void {
  if (nextCached !== undefined) {
    cachedReceivingInvoices = nextCached;
  } else {
    // External writer (e.g. ReceiveStockScreen) updated localStorage directly; invalidate in-memory cache
    cachedReceivingInvoices = null;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('scancount_receiving_invoices_changed'));
  }
}

/**
 * Upserts open MicroBiz Purchase Orders into the persistent Receive Stock queue (`scancount_receiving_invoices_v1`),
 * deduplicating by `invoiceNumber` while preserving any in-progress `receivedQty` already scanned by staff.
 */
export function upsertReceivingInvoicesFromMicroBizPo(
  incomingInvoices: ReceivingInvoice[]
): MicroBizPoSyncSummary {
  const existing = getReceivingInvoicesSync();
  const nextList = [...existing];

  let addedPoCount = 0;
  let updatedPoCount = 0;
  let totalOpenLines = 0;
  let totalOpenUnits = 0;

  // Build O(1) index of existing pending invoices by invoiceNumber
  const pendingIdxByNum = new Map<string, number>();
  for (let i = 0; i < nextList.length; i++) {
    const inv = nextList[i];
    if (inv && inv.status === 'pending' && inv.invoiceNumber) {
      pendingIdxByNum.set(inv.invoiceNumber.trim().toLowerCase(), i);
    }
  }

  for (const incoming of incomingInvoices) {
    if (!incoming || incoming.items.length === 0) continue;
    totalOpenLines += incoming.items.length;
    totalOpenUnits += incoming.items.reduce((s, i) => s + i.expectedInvoiceQty, 0);

    const numKey = incoming.invoiceNumber.trim().toLowerCase();
    const existingIdx = pendingIdxByNum.get(numKey);

    if (existingIdx !== undefined && existingIdx >= 0) {
      const prev = nextList[existingIdx];
      // Preserve any receivedQty already scanned on matching SKUs
      const prevReceivedBySku = new Map<string, number>();
      for (const line of prev.items) {
        prevReceivedBySku.set(line.sku.trim().toLowerCase(), line.receivedQty || 0);
      }

      const mergedItems = incoming.items.map((line) => {
        const prevRcv = prevReceivedBySku.get(line.sku.trim().toLowerCase()) || 0;
        return {
          ...line,
          receivedQty: prevRcv > 0 ? prevRcv : line.receivedQty,
        };
      });

      nextList[existingIdx] = {
        ...prev,
        vendorName: incoming.vendorName || prev.vendorName,
        date: incoming.date || prev.date,
        source: incoming.source || prev.source || 'microbiz_po_dbf',
        notes: incoming.notes || prev.notes,
        items: mergedItems,
      };
      updatedPoCount++;
    } else {
      nextList.push(incoming);
      pendingIdxByNum.set(numKey, nextList.length - 1);
      addedPoCount++;
    }
  }

  // Also update catalog item cost if any synced PO / PO_HI.DBF invoice lines contain a newer unit cost
  const poDiscoveredCosts = new Map<string, { cost: number; date: string }>();
  for (const inv of incomingInvoices) {
    if (!inv || !Array.isArray(inv.items)) continue;
    const invDate = inv.date || '';
    for (const line of inv.items) {
      if (!line || line.cost === undefined || isNaN(line.cost) || line.cost <= 0) continue;
      for (const rawCode of [line.sku, line.vendorSku]) {
        const cleanKey = (rawCode || '').trim().toLowerCase();
        if (!cleanKey) continue;
        const zKey = cleanKey.replace(/^0+/, '');
        const prev = poDiscoveredCosts.get(cleanKey);
        if (!prev || !prev.date || invDate >= prev.date) {
          poDiscoveredCosts.set(cleanKey, { cost: line.cost, date: invDate });
        }
        if (zKey) {
          const prevZ = poDiscoveredCosts.get(zKey);
          if (!prevZ || !prevZ.date || invDate >= prevZ.date) {
            poDiscoveredCosts.set(zKey, { cost: line.cost, date: invDate });
          }
        }
      }
    }
  }

  if (poDiscoveredCosts.size > 0) {
    const catalog = getLocalProductsSync();
    const costUpdatedItems: InventoryItem[] = [];
    for (const item of catalog) {
      const k = normalizeSkuKey(item.sku, item.id);
      const zk = k.replace(/^0+/, '');
      const vk = (item.vendorSku || '').trim().toLowerCase();
      const found =
        poDiscoveredCosts.get(k) ||
        (zk ? poDiscoveredCosts.get(zk) : undefined) ||
        (vk ? poDiscoveredCosts.get(vk) : undefined);
      if (found && found.cost > 0 && found.cost !== item.cost) {
        costUpdatedItems.push({
          ...item,
          cost: found.cost,
        });
      }
    }
    if (costUpdatedItems.length > 0) {
      saveProductsToLocalDb(costUpdatedItems, { sourceLabel: 'PO_HI.DBF' })
        .then(() => {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('scancount_catalog_prices_updated'));
          }
        })
        .catch(() => {});
    }
  }

  // Keep storage compact so syncing 45,000 rows of PO_HI.DBF never overflows browser localStorage quota
  const compactedList = pruneReceivingInvoicesForStorage(nextList, 120);
  cachedReceivingInvoices = compactedList;

  if (typeof window !== 'undefined' && (addedPoCount > 0 || updatedPoCount > 0)) {
    const capsToTry = [120, 60, 25, 10];
    let savedToStorage = false;
    for (const cap of capsToTry) {
      const candidate =
        cap === 120 ? compactedList : pruneReceivingInvoicesForStorage(nextList, cap);
      try {
        localStorage.setItem(RECEIVING_INVOICES_STORAGE_KEY, JSON.stringify(candidate));
        cachedReceivingInvoices = candidate;
        savedToStorage = true;
        break;
      } catch {
        // Quota exceeded at this cap; retry with fewer historical auto-synced POs
      }
    }
    if (!savedToStorage) {
      try {
        // Last resort: free up oversized localStorage sales mirror (IndexedDB holds full 60,000 sales) and retry
        localStorage.removeItem(MICROBIZ_SALES_STORAGE_KEY);
        const minimal = pruneReceivingInvoicesForStorage(nextList, 25);
        localStorage.setItem(RECEIVING_INVOICES_STORAGE_KEY, JSON.stringify(minimal));
        cachedReceivingInvoices = minimal;
      } catch {
        // Keep compactedList in memory for this session without failing the sync
      }
    }
    notifyReceivingInvoicesChanged(cachedReceivingInvoices);
  }

  return {
    addedPoCount,
    updatedPoCount,
    totalOpenPosSynced: addedPoCount + updatedPoCount,
    totalOpenLines,
    totalOpenUnits,
    allInvoices: cachedReceivingInvoices,
  };
}

/**
 * Computes incoming On-Order quantities per normalized SKU across all pending POs/Invoices in Receive Stock
 * and falls back to `item.onOrderQty` from `PRODUCT.DBF` when no open PO line covers that SKU.
 */
export function getOpenPoSummaryBySkuMap(
  catalogItems: InventoryItem[] = []
): Map<string, { onOrderQty: number; openPoNumbers: string[] }> {
  const map = new Map<string, { onOrderQty: number; openPoNumbers: string[] }>();
  const zeroTrimToKey = new Map<string, string>();
  const altToKey = new Map<string, string>();

  for (const item of catalogItems) {
    const key = normalizeSkuKey(item.sku, item.id);
    const z = key.replace(/^0+/, '');
    if (z) zeroTrimToKey.set(z, key);
    if (item.vendorSku) {
      altToKey.set(item.vendorSku.trim().toLowerCase(), key);
    }
    if (item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        const ak = (alt || '').trim().toLowerCase();
        if (ak) altToKey.set(ak, key);
      }
    }
  }

  const pendingInvoices = getReceivingInvoicesSync().filter(
    (inv) => inv.status === 'pending' && !inv.isAdHoc
  );

  for (const inv of pendingInvoices) {
    for (const line of inv.items) {
      const remainingQty = Math.max(0, (line.expectedInvoiceQty || 0) - (line.receivedQty || 0));
      if (remainingQty <= 0) continue;

      const rawKey = normalizeSkuKey(line.sku);
      const zKey = rawKey.replace(/^0+/, '');
      const vKey = (line.vendorSku || '').trim().toLowerCase();
      const canonicalKey =
        (zeroTrimToKey.get(zKey) || altToKey.get(rawKey) || (vKey ? altToKey.get(vKey) : undefined)) ||
        rawKey;

      const existing = map.get(canonicalKey) || { onOrderQty: 0, openPoNumbers: [] };
      existing.onOrderQty += remainingQty;
      if (inv.invoiceNumber && !existing.openPoNumbers.includes(inv.invoiceNumber)) {
        existing.openPoNumbers.push(inv.invoiceNumber);
      }
      map.set(canonicalKey, existing);
    }
  }

  // Fallback to PRODUCT.DBF `item.onOrderQty` if no open PO in Receive Stock covers that SKU
  for (const item of catalogItems) {
    if ((item.onOrderQty || 0) > 0) {
      const key = normalizeSkuKey(item.sku, item.id);
      if (!map.has(key)) {
        map.set(key, {
          onOrderQty: Math.round(item.onOrderQty || 0),
          openPoNumbers: ['PRODUCT.DBF ON_ORDER'],
        });
      }
    }
  }

  return map;
}

/**
 * Analyzes the difference between expected/counted inventory levels, Minimum Stock thresholds,
 * incoming On-Order POs, and recent MicroBiz sales trends to calculate recommended restock quantities.
 */
export function computeAutoReorderSuggestions(
  catalogItems: InventoryItem[],
  salesRecords: MicroBizSaleRecord[] = getMicroBizSalesSync(),
  options: AutoReorderOptions = {}
): AutoReorderSuggestion[] {
  const windowDays = options.windowDays ?? 30;
  const targetDaysOfSupply = Math.max(1, options.targetDaysOfSupply ?? 7);
  const safetyStockDays = Math.max(0, options.safetyStockDays ?? 3);
  const includeCountShortages = options.includeCountShortages ?? true;
  const roundToCasePack = options.roundToCasePack ?? true;
  const subtractOnOrder = options.subtractOnOrder ?? true;
  const totalCoverageDays = targetDaysOfSupply + safetyStockDays;

  const metricsMap = computeProductSalesMetricsMap(
    catalogItems,
    salesRecords,
    windowDays,
    totalCoverageDays
  );

  const openPoMap = getOpenPoSummaryBySkuMap(catalogItems);
  const suggestions: AutoReorderSuggestion[] = [];

  for (const item of catalogItems) {
    const key = normalizeSkuKey(item.sku, item.id);
    const m = metricsMap.get(key);
    const openPoEntry = openPoMap.get(key);
    const onOrderQty = openPoEntry ? openPoEntry.onOrderQty : 0;
    const openPoNumbers = openPoEntry ? openPoEntry.openPoNumbers : [];

    const hasPhysicalCount =
      item.countedQty > 0 || (item.countedQty === 0 && Boolean(item.lastScannedAt));
    const effectiveStock = hasPhysicalCount ? item.countedQty : item.expectedQty;
    const expectedShortage = hasPhysicalCount
      ? Math.max(0, item.expectedQty - item.countedQty)
      : 0;

    const minStock =
      item.minStock !== undefined && !isNaN(item.minStock) && item.minStock > 0
        ? Math.round(item.minStock)
        : 0;
    const isBelowMinStock = minStock > 0 && effectiveStock < minStock;

    const unitsSoldWindow = m ? m.unitsSoldWindow : 0;
    const revenueWindow = m ? m.revenueWindow : 0;
    const profitWindow = m ? m.profitWindow : 0;
    const avgDailyVelocity = m ? m.avgDailyVelocity : 0;
    const daysOfSupply =
      avgDailyVelocity > 0
        ? Math.max(0, Math.round(effectiveStock / avgDailyVelocity))
        : null;

    const velocityTargetStock =
      avgDailyVelocity > 0 ? Math.ceil(avgDailyVelocity * totalCoverageDays) : 0;

    const floorCap =
      item.floorShelfCapacity !== undefined &&
      !isNaN(item.floorShelfCapacity) &&
      item.floorShelfCapacity > 0
        ? Math.round(item.floorShelfCapacity)
        : 0;
    const backroomCap =
      item.backroomCapacity !== undefined &&
      !isNaN(item.backroomCapacity) &&
      item.backroomCapacity > 0
        ? Math.round(item.backroomCapacity)
        : 0;
    const totalCapacity = floorCap + backroomCap;

    // Combined target considers Minimum Stock floor, total capacity (Floor + Backroom), sales velocity coverage target, and expected par stock
    const baseParTarget =
      velocityTargetStock > 0
        ? Math.max(velocityTargetStock, item.expectedQty, totalCapacity)
        : includeCountShortages
        ? Math.max(item.expectedQty, totalCapacity)
        : totalCapacity;

    const combinedTargetStock = Math.max(minStock, totalCapacity, baseParTarget);

    // Minimum Stock / Capacity deficit: if below minStock (or below capacity when capacity is set), restore up to target capacity
    const minStockDeficit = isBelowMinStock
      ? Math.max(minStock, totalCapacity) - effectiveStock
      : totalCapacity > 0 && effectiveStock < totalCapacity && minStock === 0
      ? totalCapacity - effectiveStock
      : 0;

    // Raw deficit combines minStock/capacity deficit, velocity target minus effective stock, OR velocity target + expected shortage
    const velocityGap = Math.max(0, velocityTargetStock - effectiveStock);
    const shortagePlusVelocity =
      velocityTargetStock > 0
        ? Math.max(velocityGap, expectedShortage + Math.max(0, velocityTargetStock - item.expectedQty))
        : includeCountShortages
        ? expectedShortage
        : 0;

    const rawDeficit = Math.max(
      0,
      minStockDeficit,
      combinedTargetStock - effectiveStock,
      shortagePlusVelocity
    );

    if (rawDeficit <= 0) {
      continue;
    }

    const netDeficit = Math.max(0, rawDeficit - onOrderQty);
    const effectiveDeficit = subtractOnOrder ? netDeficit : rawDeficit;

    if (effectiveDeficit <= 0) {
      continue;
    }

    const unitsPerCase =
      item.unitsPerCase && item.unitsPerCase > 1 ? Math.round(item.unitsPerCase) : 1;
    const minOrderQty = unitsPerCase > 1 ? unitsPerCase : 1;
    const baseDeficitQty = Math.max(minOrderQty, Math.ceil(effectiveDeficit));
    const suggestedReorderQty =
      roundToCasePack && unitsPerCase > 1
        ? Math.max(unitsPerCase, Math.ceil(baseDeficitQty / unitsPerCase) * unitsPerCase)
        : baseDeficitQty;

    const unitCost = item.cost !== undefined && item.cost > 0 ? item.cost : 0;
    const extendedCost = Number((suggestedReorderQty * unitCost).toFixed(2));

    let urgency: AutoReorderUrgency = 'velocity_deficit';
    if (
      effectiveStock <= 0 ||
      (daysOfSupply !== null && daysOfSupply <= Math.max(3, safetyStockDays))
    ) {
      urgency = 'critical';
    } else if (isBelowMinStock) {
      urgency = 'below_min_stock';
    } else if (velocityTargetStock <= 0 && expectedShortage > 0) {
      urgency = 'count_shortage';
    }

    const reasons: string[] = [];
    if (isBelowMinStock) {
      reasons.push(
        `Below Min Stock (${effectiveStock} on hand vs Min ${minStock})`
      );
    }
    if (avgDailyVelocity > 0) {
      reasons.push(
        `${avgDailyVelocity.toFixed(2)}/day velocity (${daysOfSupply ?? 0}d supply left vs ${totalCoverageDays}d target)`
      );
    }
    if (expectedShortage > 0) {
      reasons.push(`-${expectedShortage} count shortage (${item.countedQty} counted vs ${item.expectedQty} expected)`);
    }
    if (onOrderQty > 0) {
      reasons.push(
        `+${onOrderQty} On-Order (${openPoNumbers.join(', ')})`
      );
    }

    const resolvedSugVendor =
      resolveVendorDisplayName(item.vendor) ||
      resolveVendorDisplayName(m?.vendor) ||
      'Unassigned Vendor';

    suggestions.push({
      item,
      sku: item.sku,
      name: item.name,
      vendor: resolvedSugVendor,
      vendorSku: item.vendorSku,
      category: (item.category || '').trim() || 'Uncategorized',
      location: item.location,
      expectedQty: item.expectedQty,
      minStock,
      isBelowMinStock,
      countedQty: item.countedQty,
      hasPhysicalCount,
      effectiveStock,
      expectedShortage,
      unitsSoldWindow,
      revenueWindow,
      profitWindow,
      avgDailyVelocity,
      daysOfSupply,
      velocityTargetStock,
      combinedTargetStock,
      rawDeficit,
      onOrderQty,
      openPoNumbers,
      netDeficit,
      suggestedReorderQty,
      unitsPerCase,
      unitCost,
      extendedCost,
      urgency,
      reasonSummary: reasons.join(' · ') || 'Below target stock level',
      lastSoldAt: m?.lastSoldAt || item.lastSoldAt,
    });
  }

  const urgencyRank: Record<AutoReorderUrgency, number> = {
    critical: 0,
    below_min_stock: 1,
    velocity_deficit: 2,
    count_shortage: 3,
  };

  return suggestions.sort((a, b) => {
    const rankDiff = urgencyRank[a.urgency] - urgencyRank[b.urgency];
    if (rankDiff !== 0) return rankDiff;
    if (b.avgDailyVelocity !== a.avgDailyVelocity) {
      return b.avgDailyVelocity - a.avgDailyVelocity;
    }
    return b.suggestedReorderQty - a.suggestedReorderQty;
  });
}

const ORDER_SCAN_STORAGE_KEY = 'scancount_products_to_order_v1';

export interface QueuedOrderBatchResult {
  addedCount: number;
  updatedCount: number;
  totalUnitsQueued: number;
  totalQueueLength: number;
}

/**
 * Sends one or more suggested reorder items directly into the persistent Scan to Order queue (`scancount_products_to_order_v1`).
 */
export function queueItemsToScanToOrder(
  entries: Array<{ item: InventoryItem; orderQty: number }>
): QueuedOrderBatchResult {
  if (typeof window === 'undefined') {
    return { addedCount: 0, updatedCount: 0, totalUnitsQueued: 0, totalQueueLength: 0 };
  }

  let existingList: Array<{
    id: string;
    itemId?: string;
    sku: string;
    vendor: string;
    vendorSku?: string;
    name: string;
    size?: string;
    category?: string;
    location?: string;
    expectedQty: number;
    orderQty: number;
    cost?: number;
    unitsPerCase?: number;
    updatedAt: string;
  }> = [];

  try {
    const raw = localStorage.getItem(ORDER_SCAN_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        existingList = parsed;
      }
    }
  } catch {
    existingList = [];
  }

  let addedCount = 0;
  let updatedCount = 0;
  let totalUnitsQueued = 0;
  const now = new Date().toISOString();

  for (const { item, orderQty } of entries) {
    const pack = item.unitsPerCase && item.unitsPerCase > 1 ? Math.round(item.unitsPerCase) : 1;
    const rawQty = Math.max(pack, Math.round(orderQty));
    const qty = pack > 1 ? Math.max(pack, Math.ceil(rawQty / pack) * pack) : rawQty;
    totalUnitsQueued += qty;
    const skuKey = item.sku.trim().toLowerCase();

    const idx = existingList.findIndex(
      (o) =>
        (o.itemId && o.itemId === item.id) ||
        o.sku.trim().toLowerCase() === skuKey
    );

    if (idx >= 0) {
      const prev = existingList[idx];
      existingList[idx] = {
        ...prev,
        name: item.name,
        size: item.size,
        category: item.category,
        location: item.location,
        vendor:
          resolveVendorDisplayName(prev.vendor) ||
          resolveVendorDisplayName(item.vendor) ||
          'Unassigned Vendor',
        vendorSku: item.vendorSku || prev.vendorSku,
        expectedQty: item.expectedQty,
        orderQty: qty,
        cost: prev.cost !== undefined ? prev.cost : item.cost,
        unitsPerCase: item.unitsPerCase || prev.unitsPerCase,
        updatedAt: now,
      };
      updatedCount++;
    } else {
      existingList.unshift({
        id: `order_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        itemId: item.id,
        sku: item.sku,
        vendor: resolveVendorDisplayName(item.vendor) || 'Unassigned Vendor',
        vendorSku: item.vendorSku,
        name: item.name,
        size: item.size,
        category: item.category,
        location: item.location,
        expectedQty: item.expectedQty,
        orderQty: qty,
        cost: item.cost,
        unitsPerCase: item.unitsPerCase,
        updatedAt: now,
      });
      addedCount++;
    }
  }

  try {
    localStorage.setItem(ORDER_SCAN_STORAGE_KEY, JSON.stringify(existingList));
    window.dispatchEvent(new CustomEvent('scancount_order_queue_updated'));
  } catch (err) {
    console.warn('Failed to persist Scan to Order queue:', err);
  }

  return {
    addedCount,
    updatedCount,
    totalUnitsQueued,
    totalQueueLength: existingList.length,
  };
}

/**
 * Updates stored MicroBiz sales records, receiving invoices, and Scan to Order queue entries
 * whenever a vendor is added, renamed, assigned an ID, or removed in Settings.
 */
export function syncVendorChangesAcrossSalesAndPos(params: {
  oldName?: string;
  newName?: string; // undefined when removing a vendor
  vendorId?: string;
}): void {
  if (typeof window === 'undefined') return;
  const oldLower = (params.oldName || '').trim().toLowerCase();
  const cleanId = (params.vendorId || '').trim();
  const nextVendor = params.newName?.trim();

  const matchesTarget = (raw?: string): boolean => {
    const c = (raw || '').trim();
    if (!c) return false;
    if (oldLower && c.toLowerCase() === oldLower) return true;
    if (cleanId && valuesMatchVendorId(c, cleanId)) return true;
    return false;
  };

  // 1. Update stored MicroBizSaleRecord entries
  const sales = getMicroBizSalesSync();
  let salesChanged = false;
  const updatedSales = sales.map((rec) => {
    if (matchesTarget(rec.vendor)) {
      salesChanged = true;
      return { ...rec, vendor: nextVendor || undefined };
    }
    return rec;
  });
  if (salesChanged) {
    setMicroBizSalesSync(updatedSales);
    window.dispatchEvent(new CustomEvent('scancount_microbiz_sales_changed'));
  }

  // 2. Update stored ReceivingInvoice entries
  const invoices = getReceivingInvoicesSync();
  let invoicesChanged = false;
  const updatedInvoices = invoices.map((inv) => {
    let invModified = false;
    let nextVendorName = inv.vendorName;
    if (matchesTarget(inv.vendorName)) {
      nextVendorName = nextVendor || 'Unassigned Vendor';
      invModified = true;
    }
    const nextItems = (inv.items || []).map((line) => {
      if (matchesTarget(line.vendor)) {
        invModified = true;
        return { ...line, vendor: nextVendor || undefined };
      }
      return line;
    });
    if (invModified) {
      invoicesChanged = true;
      return { ...inv, vendorName: nextVendorName, items: nextItems };
    }
    return inv;
  });
  if (invoicesChanged) {
    cachedReceivingInvoices = updatedInvoices;
    try {
      localStorage.setItem(RECEIVING_INVOICES_STORAGE_KEY, JSON.stringify(updatedInvoices));
    } catch {
      try {
        const compacted = pruneReceivingInvoicesForStorage(updatedInvoices, 60);
        localStorage.setItem(RECEIVING_INVOICES_STORAGE_KEY, JSON.stringify(compacted));
        cachedReceivingInvoices = compacted;
      } catch {
        // Keep updatedInvoices in memory if localStorage quota is tight
      }
    }
    notifyReceivingInvoicesChanged(cachedReceivingInvoices);
  }

  // 3. Update Scan to Order queue entries
  try {
    const rawOrder = localStorage.getItem(ORDER_SCAN_STORAGE_KEY);
    if (rawOrder) {
      const parsedOrder = JSON.parse(rawOrder);
      if (Array.isArray(parsedOrder)) {
        let orderChanged = false;
        const nextOrder = parsedOrder.map((entry) => {
          if (entry && matchesTarget(entry.vendor)) {
            orderChanged = true;
            return { ...entry, vendor: nextVendor || 'Unassigned Vendor' };
          }
          return entry;
        });
        if (orderChanged) {
          localStorage.setItem(ORDER_SCAN_STORAGE_KEY, JSON.stringify(nextOrder));
          window.dispatchEvent(new CustomEvent('scancount_order_queue_updated'));
        }
      }
    }
  } catch {
    // Ignore errors
  }
}

// ============================================================================
// PRODUCT COST CHANGE TRACKING & HISTORICAL COST DIFFERENCE LOG
// ============================================================================

let cachedCostChangeLog: ProductCostChangeRecord[] | null = null;
const costChangeListeners = new Set<() => void>();

function notifyCostChangeListeners(): void {
  costChangeListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // Ignore listener errors
    }
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('scancount_cost_changes_updated'));
  }
}

export function onProductCostChangesUpdated(listener: () => void): () => void {
  costChangeListeners.add(listener);
  return () => {
    costChangeListeners.delete(listener);
  };
}

export function getProductCostChangesSync(): ProductCostChangeRecord[] {
  if (cachedCostChangeLog !== null) {
    return cachedCostChangeLog;
  }
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(COST_CHANGE_LOG_STORAGE_KEY);
    if (!raw) {
      cachedCostChangeLog = [];
      return [];
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cachedCostChangeLog = parsed;
      return parsed;
    }
  } catch {
    // Ignore storage read errors
  }
  cachedCostChangeLog = [];
  return [];
}

function saveProductCostChangesSync(records: ProductCostChangeRecord[]): void {
  const capped = records.slice(0, 2000);
  cachedCostChangeLog = capped;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(COST_CHANGE_LOG_STORAGE_KEY, JSON.stringify(capped));
    } catch {
      // Ignore storage quota errors
    }
  }
  notifyCostChangeListeners();
}

export function recordProductCostChangeBatch(
  changes: Array<{
    item: InventoryItem;
    previousCost: number;
    newCost: number;
    source: string;
    changedAt?: string;
  }>
): void {
  if (!Array.isArray(changes) || changes.length === 0) return;

  const existing = getProductCostChangesSync();
  const bySkuKey = new Map<string, ProductCostChangeRecord>();
  for (const rec of existing) {
    const k = normalizeSkuKey(rec.sku, rec.itemId);
    if (!bySkuKey.has(k)) {
      bySkuKey.set(k, rec);
    }
  }

  let modified = false;
  const nowIso = new Date().toISOString();

  for (const entry of changes) {
    const prevCost = Number(entry.previousCost);
    const nextCost = Number(entry.newCost);
    if (
      !isFinite(prevCost) ||
      !isFinite(nextCost) ||
      prevCost <= 0 ||
      nextCost <= 0 ||
      Math.round(prevCost * 100) === Math.round(nextCost * 100)
    ) {
      continue;
    }

    const diff = Number((nextCost - prevCost).toFixed(4));
    const pct = prevCost > 0 ? Number((((nextCost - prevCost) / prevCost) * 100).toFixed(2)) : 0;
    const direction: 'up' | 'down' = nextCost > prevCost ? 'up' : 'down';
    const key = normalizeSkuKey(entry.item.sku, entry.item.id);
    const changedAt = entry.changedAt || nowIso;

    const record: ProductCostChangeRecord = {
      id: `cost_chg_${key}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      itemId: entry.item.id,
      sku: entry.item.sku,
      vendorSku: entry.item.vendorSku,
      productName: entry.item.name,
      size: entry.item.size,
      category: entry.item.category,
      vendor: entry.item.vendor,
      previousCost: Number(prevCost.toFixed(2)),
      newCost: Number(nextCost.toFixed(2)),
      costDiff: Number(diff.toFixed(2)),
      pctChange: pct,
      direction,
      dayPrice: entry.item.dayPrice,
      sellingPrice: entry.item.sellingPrice,
      source: entry.source || 'Catalog Sync',
      changedAt,
    };

    bySkuKey.set(key, record);
    modified = true;
  }

  if (modified) {
    const nextList = Array.from(bySkuKey.values()).sort((a, b) =>
      (b.changedAt || '').localeCompare(a.changedAt || '')
    );
    saveProductCostChangesSync(nextList);
  }
}

export function removeProductCostChangeRecord(id: string): void {
  const existing = getProductCostChangesSync();
  const target = existing.find((r) => r.id === id);
  const filtered = existing.filter((r) => r.id !== id);
  saveProductCostChangesSync(filtered);

  // Also clear previousCost on matching catalog item if present
  if (target) {
    const catalog = getLocalProductsSync();
    const targetKey = normalizeSkuKey(target.sku, target.itemId);
    const matched = catalog.find((i) => normalizeSkuKey(i.sku, i.id) === targetKey);
    if (matched && matched.previousCost !== undefined) {
      saveProductsToLocalDb([
        {
          ...matched,
          previousCost: undefined,
          costChangedAt: undefined,
          costChangeSource: undefined,
        },
      ]).catch(() => {});
    }
  }
}

export function clearProductCostChangesSync(): void {
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(COST_CHANGE_CLEARED_AT_STORAGE_KEY, new Date().toISOString());
    } catch {
      // Ignore errors
    }
  }
  saveProductCostChangesSync([]);

  // Clear previousCost flags on in-memory catalog items so cleared items don't immediately re-synthesize
  const catalog = getLocalProductsSync();
  const itemsWithPrevCost = catalog
    .filter((i) => i.previousCost !== undefined)
    .map((i) => ({
      ...i,
      previousCost: undefined,
      costChangedAt: undefined,
      costChangeSource: undefined,
    }));
  if (itemsWithPrevCost.length > 0) {
    saveProductsToLocalDb(itemsWithPrevCost).catch(() => {});
  }
}

/**
 * Returns the consolidated list of product cost changes, combining:
 * 1. Explicit cost change records logged during PRODUCT.DBF, INVOICE.DBF, PO_HI.DBF, CSV, or manual updates
 * 2. Catalog items carrying `previousCost !== cost`
 * 3. Historical cost transitions detected across synced sales records (`INVOICE.DBF`, `TRANS.DBF`, `PO_HI.DBF`)
 *    and receiving invoices (`PO_HI.DBF` / `POITEM.DBF`) compared against the product's current cost.
 */
export function getEffectiveProductCostChanges(
  catalogItems: InventoryItem[],
  salesRecords: MicroBizSaleRecord[] = getMicroBizSalesSync(),
  receivingInvoices: ReceivingInvoice[] = getReceivingInvoicesSync()
): ProductCostChangeRecord[] {
  const clearedAtIso =
    typeof window !== 'undefined'
      ? localStorage.getItem(COST_CHANGE_CLEARED_AT_STORAGE_KEY) || ''
      : '';

  const bySkuKey = new Map<string, ProductCostChangeRecord>();
  const catalogByKey = new Map<string, InventoryItem>();
  const zeroKeyToCatalogKey = new Map<string, string>();
  const vendorSkuToCatalogKey = new Map<string, string>();

  for (const item of catalogItems) {
    if (!item || isItemPrefixSku(item.sku)) continue;
    const k = normalizeSkuKey(item.sku, item.id);
    catalogByKey.set(k, item);
    const zk = k.replace(/^0+/, '');
    if (zk) zeroKeyToCatalogKey.set(zk, k);
    if (item.vendorSku) {
      const vk = item.vendorSku.trim().toLowerCase();
      if (vk) vendorSkuToCatalogKey.set(vk, k);
    }
  }

  // 1. Load explicit logged cost changes, refreshing item metadata & current prices from catalog
  const explicitLog = getProductCostChangesSync();
  for (const rec of explicitLog) {
    const rawKey = normalizeSkuKey(rec.sku, rec.itemId);
    const zKey = rawKey.replace(/^0+/, '');
    const catKey = catalogByKey.has(rawKey)
      ? rawKey
      : (zKey && zeroKeyToCatalogKey.get(zKey)) || rawKey;
    const catItem = catalogByKey.get(catKey);
    const currentCost =
      catItem && typeof catItem.cost === 'number' && catItem.cost > 0
        ? catItem.cost
        : rec.newCost;
    const prevCost = rec.previousCost;

    if (
      prevCost > 0 &&
      currentCost > 0 &&
      Math.round(prevCost * 100) !== Math.round(currentCost * 100)
    ) {
      const diff = Number((currentCost - prevCost).toFixed(2));
      const pct = Number((((currentCost - prevCost) / prevCost) * 100).toFixed(2));
      bySkuKey.set(catKey, {
        ...rec,
        itemId: catItem?.id || rec.itemId,
        sku: catItem?.sku || rec.sku,
        vendorSku: catItem?.vendorSku || rec.vendorSku,
        productName: catItem?.name || rec.productName,
        size: catItem?.size || rec.size,
        category: catItem?.category || rec.category,
        vendor: catItem?.vendor || rec.vendor,
        newCost: Number(currentCost.toFixed(2)),
        costDiff: diff,
        pctChange: pct,
        direction: currentCost > prevCost ? 'up' : 'down',
        dayPrice: catItem?.dayPrice ?? rec.dayPrice,
        sellingPrice: catItem?.sellingPrice ?? rec.sellingPrice,
      });
    }
  }

  // 2. Include any catalog items that have `previousCost` set directly on InventoryItem
  for (const [catKey, item] of catalogByKey.entries()) {
    if (bySkuKey.has(catKey)) continue;
    if (
      typeof item.previousCost === 'number' &&
      !isNaN(item.previousCost) &&
      item.previousCost > 0 &&
      typeof item.cost === 'number' &&
      !isNaN(item.cost) &&
      item.cost > 0 &&
      Math.round(item.previousCost * 100) !== Math.round(item.cost * 100)
    ) {
      const prevCost = Number(item.previousCost.toFixed(2));
      const nextCost = Number(item.cost.toFixed(2));
      const diff = Number((nextCost - prevCost).toFixed(2));
      const pct = Number((((nextCost - prevCost) / prevCost) * 100).toFixed(2));
      bySkuKey.set(catKey, {
        id: `item_cost_chg_${catKey}`,
        itemId: item.id,
        sku: item.sku,
        vendorSku: item.vendorSku,
        productName: item.name,
        size: item.size,
        category: item.category,
        vendor: item.vendor,
        previousCost: prevCost,
        newCost: nextCost,
        costDiff: diff,
        pctChange: pct,
        direction: nextCost > prevCost ? 'up' : 'down',
        dayPrice: item.dayPrice,
        sellingPrice: item.sellingPrice,
        source: item.costChangeSource || 'DBF Sync',
        changedAt: item.costChangedAt || item.lastImportedAt || new Date().toISOString(),
      });
    }
  }

  // 3. Backfill historical cost changes from synced DBF sales records & PO_HI/PO receiving invoices
  // so products whose costs changed in earlier DBF syncs are immediately visible
  const historicalObsByCatKey = new Map<
    string,
    Array<{ cost: number; timestamp: string; source: string }>
  >();

  const pushObservation = (rawCode: string | undefined, cost: number, timestamp: string, source: string) => {
    if (!rawCode || !isFinite(cost) || cost <= 0) return;
    const clean = rawCode.trim().toLowerCase();
    if (!clean) return;
    const z = clean.replace(/^0+/, '');
    const catKey =
      (catalogByKey.has(clean) ? clean : undefined) ||
      (z ? zeroKeyToCatalogKey.get(z) : undefined) ||
      vendorSkuToCatalogKey.get(clean);
    if (!catKey || bySkuKey.has(catKey)) return;
    let list = historicalObsByCatKey.get(catKey);
    if (!list) {
      list = [];
      historicalObsByCatKey.set(catKey, list);
    }
    list.push({ cost: Number(cost.toFixed(2)), timestamp: timestamp || '', source });
  };

  for (const sale of salesRecords) {
    if (!sale || typeof sale.unitCost !== 'number' || sale.unitCost <= 0) continue;
    const srcLabel =
      sale.sourceFileName ||
      (sale.source === 'po_hi_negative'
        ? 'PO_HI.DBF'
        : sale.source === 'invoice_dbf'
        ? 'INVOICE.DBF'
        : sale.source === 'trans_dbf'
        ? 'TRANS.DBF'
        : 'POS Sales Sync');
    pushObservation(sale.sku, sale.unitCost, sale.timestamp, srcLabel);
  }

  for (const inv of receivingInvoices) {
    if (!inv || !Array.isArray(inv.items)) continue;
    const invTs = inv.completedAt || inv.date || inv.createdAt || '';
    const srcLabel =
      inv.source === 'po_hi_dbf'
        ? 'PO_HI.DBF'
        : inv.source === 'microbiz_po_dbf'
        ? 'POITEM.DBF'
        : `PO #${inv.invoiceNumber || ''}`.trim();
    for (const line of inv.items) {
      if (!line || typeof line.cost !== 'number' || line.cost <= 0) continue;
      pushObservation(line.sku || line.vendorSku, line.cost, invTs, srcLabel);
    }
  }

  for (const [catKey, obsList] of historicalObsByCatKey.entries()) {
    if (bySkuKey.has(catKey) || obsList.length === 0) continue;
    const item = catalogByKey.get(catKey);
    if (!item) continue;

    // Sort observations chronologically ascending
    obsList.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    const currentCost =
      typeof item.cost === 'number' && !isNaN(item.cost) && item.cost > 0
        ? Number(item.cost.toFixed(2))
        : obsList[obsList.length - 1].cost;
    const latestObs = obsList[obsList.length - 1];

    // Walk backward from newest observation to find the most recent prior distinct cost
    let priorDistinct: { cost: number; timestamp: string; source: string } | null = null;
    for (let i = obsList.length - 1; i >= 0; i--) {
      if (Math.round(obsList[i].cost * 100) !== Math.round(currentCost * 100)) {
        priorDistinct = obsList[i];
        break;
      }
    }

    if (!priorDistinct) continue;

    const changedAt = latestObs.timestamp || item.lastImportedAt || '';
    if (clearedAtIso && changedAt && changedAt <= clearedAtIso) {
      continue;
    }

    const prevCost = priorDistinct.cost;
    const diff = Number((currentCost - prevCost).toFixed(2));
    const pct = Number((((currentCost - prevCost) / prevCost) * 100).toFixed(2));

    bySkuKey.set(catKey, {
      id: `hist_cost_chg_${catKey}`,
      itemId: item.id,
      sku: item.sku,
      vendorSku: item.vendorSku,
      productName: item.name,
      size: item.size,
      category: item.category,
      vendor: item.vendor,
      previousCost: prevCost,
      newCost: currentCost,
      costDiff: diff,
      pctChange: pct,
      direction: currentCost > prevCost ? 'up' : 'down',
      dayPrice: item.dayPrice,
      sellingPrice: item.sellingPrice,
      source: latestObs.source || priorDistinct.source || 'DBF Sync',
      changedAt: changedAt || new Date().toISOString(),
    });
  }

  return Array.from(bySkuKey.values()).sort((a, b) => {
    const timeCmp = (b.changedAt || '').localeCompare(a.changedAt || '');
    if (timeCmp !== 0) return timeCmp;
    return Math.abs(b.costDiff) - Math.abs(a.costDiff);
  });
}





