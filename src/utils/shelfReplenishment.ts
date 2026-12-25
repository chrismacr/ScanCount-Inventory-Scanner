import {
  InventoryItem,
  MicroBizSaleRecord,
  ShelfSalesReplenishmentSummary,
} from '../types/inventory';
import { getSaleRecordEffectiveTimeBounds } from './dbfParser';

export const SHELF_PULL_STORAGE_KEY = 'scancount_shelf_replenishment_v1';
export const SHELF_PULL_UPDATED_EVENT = 'scancount_shelf_pull_updated';
export const SHELF_SALES_SYNC_STORAGE_KEY = 'scancount_shelf_sales_sync_v1';
export const SHELF_SALES_CONFIG_UPDATED_EVENT = 'scancount_shelf_sales_config_updated';

const MAX_PROCESSED_SIGNATURES = 8000;

export interface ShelfReplenishmentItem {
  id: string;
  itemId?: string;
  sku: string;
  name: string;
  size?: string;
  category?: string;
  location?: string;
  expectedQty: number;
  floorShelfCapacity?: number;
  backroomCapacity?: number;
  pullQty: number;
  isPulled: boolean;
  updatedAt: string;
  addedFromSales?: boolean;
  lastSalesUnitsAdded?: number;
  lastSalesAddedAt?: string;
}

export type SalesPullTimeframe = 'since_last' | 'today' | 'last_2_days' | 'last_7_days';

export interface ShelfSalesSyncState {
  autoAddEnabled: boolean;
  lastRunAt: string | null;
  processedSignatures: string[];
}

export interface EvaluatedShelfSalesCandidate {
  item: InventoryItem;
  skuKey: string;
  soldUnits: number;
  effectiveUnitsToAdd: number;
  nextPullQty: number;
  availableStock: number;
  action: 'add' | 'increment' | 'reopen';
  existingEntryId?: string;
}

export interface EvaluateShelfSalesResult {
  candidates: EvaluatedShelfSalesCandidate[];
  summary: ShelfSalesReplenishmentSummary;
  processedSignaturesToMark: string[];
}

export function loadShelfPullList(): ShelfReplenishmentItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SHELF_PULL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveShelfPullList(
  items: ShelfReplenishmentItem[],
  options: { broadcast?: boolean } = {}
): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SHELF_PULL_STORAGE_KEY, JSON.stringify(items));
    if (options.broadcast) {
      window.dispatchEvent(new CustomEvent(SHELF_PULL_UPDATED_EVENT));
    }
  } catch (err) {
    console.error('Failed to save shelf replenishment list:', err);
  }
}

export function loadShelfSalesSyncState(): ShelfSalesSyncState {
  const defaultState: ShelfSalesSyncState = {
    autoAddEnabled: true,
    lastRunAt: null,
    processedSignatures: [],
  };
  if (typeof window === 'undefined') return defaultState;
  try {
    const raw = localStorage.getItem(SHELF_SALES_SYNC_STORAGE_KEY);
    if (!raw) return defaultState;
    const parsed = JSON.parse(raw);
    return {
      autoAddEnabled:
        typeof parsed?.autoAddEnabled === 'boolean' ? parsed.autoAddEnabled : true,
      lastRunAt: typeof parsed?.lastRunAt === 'string' ? parsed.lastRunAt : null,
      processedSignatures: Array.isArray(parsed?.processedSignatures)
        ? parsed.processedSignatures.filter((s: unknown): s is string => typeof s === 'string')
        : [],
    };
  } catch {
    return defaultState;
  }
}

export function saveShelfSalesSyncState(state: ShelfSalesSyncState): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmedSignatures =
      state.processedSignatures.length > MAX_PROCESSED_SIGNATURES
        ? state.processedSignatures.slice(-MAX_PROCESSED_SIGNATURES)
        : state.processedSignatures;
    localStorage.setItem(
      SHELF_SALES_SYNC_STORAGE_KEY,
      JSON.stringify({
        autoAddEnabled: state.autoAddEnabled,
        lastRunAt: state.lastRunAt,
        processedSignatures: trimmedSignatures,
      })
    );
    window.dispatchEvent(new CustomEvent(SHELF_SALES_CONFIG_UPDATED_EVENT));
  } catch (err) {
    console.warn('Failed to save shelf sales sync state:', err);
  }
}

export function getAutoAddSoldItemsToShelfEnabled(): boolean {
  return loadShelfSalesSyncState().autoAddEnabled;
}

export function setAutoAddSoldItemsToShelfEnabled(enabled: boolean): void {
  const current = loadShelfSalesSyncState();
  saveShelfSalesSyncState({
    ...current,
    autoAddEnabled: enabled,
  });
}

/**
 * Only itemized POS sales (MicroBiz DBF syncs and POS CSV sales uploads) qualify.
 * Excludes stock-drop import deltas, internal transfer POs, negative PO history,
 * and multi-day undated summary uploads.
 */
export function isQualifyingPosSaleForShelf(rec: MicroBizSaleRecord): boolean {
  if (!rec || !(rec.qtySold > 0)) return false;
  if (
    rec.source !== 'trans_dbf' &&
    rec.source !== 'invoice_dbf' &&
    rec.source !== 'sales_csv'
  ) {
    return false;
  }
  if (rec.periodSpanDays !== undefined && rec.periodSpanDays > 1) {
    return false;
  }
  return true;
}

function formatLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftLocalDate(daysOffset: number): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + daysOffset);
  return d;
}

function buildFallbackCatalogResolver(
  catalog: InventoryItem[]
): (rec: MicroBizSaleRecord) => InventoryItem | undefined {
  const bySku = new Map<string, InventoryItem>();
  const byZeroTrimmed = new Map<string, InventoryItem>();

  const register = (code: string | undefined, item: InventoryItem) => {
    const clean = (code || '').trim().toLowerCase();
    if (!clean) return;
    if (!bySku.has(clean)) bySku.set(clean, item);
    const trimmed = clean.replace(/^0+/, '');
    if (trimmed && !byZeroTrimmed.has(trimmed)) {
      byZeroTrimmed.set(trimmed, item);
    }
  };

  for (const item of catalog) {
    register(item.sku, item);
    register(item.vendorSku, item);
    register(item.caseBarcode, item);
    if (item.alternateBarcodes) {
      for (const alt of item.alternateBarcodes) {
        register(alt, item);
      }
    }
  }

  return (rec: MicroBizSaleRecord) => {
    const candidates = [rec.sku, rec.vendorSku];
    for (const raw of candidates) {
      const clean = (raw || '').trim().toLowerCase();
      if (!clean) continue;
      const exact = bySku.get(clean);
      if (exact) return exact;
      const trimmed = clean.replace(/^0+/, '');
      if (trimmed) {
        const fuzzy = byZeroTrimmed.get(trimmed);
        if (fuzzy) return fuzzy;
      }
    }
    return undefined;
  };
}

export function createEmptyShelfSalesSummary(): ShelfSalesReplenishmentSummary {
  return {
    addedSkus: 0,
    updatedSkus: 0,
    reopenedSkus: 0,
    totalSkusAffected: 0,
    totalUnitsAdded: 0,
    processedSaleCount: 0,
    skippedOutOfStock: 0,
    skippedUnmatched: 0,
    skippedAlreadyProcessed: 0,
    skippedOutsideWindow: 0,
  };
}

/**
 * Evaluates which POS sales records should be added/incremented on the Shelf Replenishment
 * pull list without mutating storage. Used both for live UI previews and before committing.
 */
export function evaluateSoldItemsForShelf(
  sales: MicroBizSaleRecord[],
  catalog: InventoryItem[],
  options: {
    mode: 'auto' | 'manual';
    timeframe?: SalesPullTimeframe;
    includeAlreadyProcessed?: boolean;
    currentShelfList?: ShelfReplenishmentItem[];
    resolveCatalogItem?: (rec: MicroBizSaleRecord) => InventoryItem | undefined;
  }
): EvaluateShelfSalesResult {
  const summary = createEmptyShelfSalesSummary();
  if (!sales || sales.length === 0 || !catalog || catalog.length === 0) {
    return { candidates: [], summary, processedSignaturesToMark: [] };
  }

  const syncState = loadShelfSalesSyncState();
  const processedSet = new Set(syncState.processedSignatures);
  const currentList = options.currentShelfList ?? loadShelfPullList();
  const resolveItem = options.resolveCatalogItem ?? buildFallbackCatalogResolver(catalog);

  const todayYmd = formatLocalYmd(shiftLocalDate(0));
  const yesterdayYmd = formatLocalYmd(shiftLocalDate(-1));
  const sevenDaysAgoYmd = formatLocalYmd(shiftLocalDate(-6));
  const lastRunMs = syncState.lastRunAt ? new Date(syncState.lastRunAt).getTime() : NaN;
  const effectiveTimeframe: SalesPullTimeframe =
    options.mode === 'auto' ? 'last_2_days' : options.timeframe || 'since_last';

  const includeAlreadyProcessed =
    options.mode === 'manual' && Boolean(options.includeAlreadyProcessed);

  const aggregatedBySku = new Map<string, { item: InventoryItem; qtySold: number }>();
  const processedSignaturesToMark: string[] = [];

  for (const rec of sales) {
    if (!isQualifyingPosSaleForShelf(rec)) continue;

    const bounds = getSaleRecordEffectiveTimeBounds(rec.timestamp);
    if (!bounds.valid || !bounds.localYmd) {
      summary.skippedOutsideWindow += 1;
      continue;
    }

    let inWindow = false;
    if (effectiveTimeframe === 'today') {
      inWindow = bounds.localYmd >= todayYmd;
    } else if (effectiveTimeframe === 'last_2_days') {
      inWindow = bounds.localYmd >= yesterdayYmd;
    } else if (effectiveTimeframe === 'last_7_days') {
      inWindow = bounds.localYmd >= sevenDaysAgoYmd;
    } else {
      // 'since_last': include anything from yesterday onward, or since lastRunAt (capped at 7 days)
      if (!Number.isNaN(lastRunMs)) {
        inWindow =
          bounds.localYmd >= sevenDaysAgoYmd &&
          (bounds.endOfDayMs >= lastRunMs || bounds.localYmd >= yesterdayYmd);
      } else {
        inWindow = bounds.localYmd >= yesterdayYmd;
      }
    }

    if (!inWindow) {
      summary.skippedOutsideWindow += 1;
      continue;
    }

    const sig = rec.signature || rec.id;
    if (!includeAlreadyProcessed && sig && processedSet.has(sig)) {
      summary.skippedAlreadyProcessed += 1;
      continue;
    }

    const matchedItem = resolveItem(rec);
    if (!matchedItem) {
      summary.skippedUnmatched += 1;
      continue;
    }

    summary.processedSaleCount += 1;
    if (sig && !processedSet.has(sig)) {
      processedSignaturesToMark.push(sig);
    }

    const skuKey = matchedItem.sku.trim().toLowerCase();
    const existingAgg = aggregatedBySku.get(skuKey);
    if (existingAgg) {
      existingAgg.qtySold = Number((existingAgg.qtySold + rec.qtySold).toFixed(4));
    } else {
      aggregatedBySku.set(skuKey, {
        item: matchedItem,
        qtySold: rec.qtySold,
      });
    }
  }

  const shelfBySku = new Map<string, ShelfReplenishmentItem>();
  for (const entry of currentList) {
    shelfBySku.set(entry.sku.trim().toLowerCase(), entry);
  }

  const candidates: EvaluatedShelfSalesCandidate[] = [];

  aggregatedBySku.forEach(({ item, qtySold }, skuKey) => {
    const rawStock = Number(item.expectedQty || 0);
    if (!(rawStock > 0)) {
      summary.skippedOutOfStock += 1;
      return;
    }

    const availableStock = Math.max(1, Math.floor(rawStock));
    const soldUnits = Math.max(1, Math.round(qtySold));
    const existing = shelfBySku.get(skuKey);

    if (existing && !existing.isPulled) {
      const cappedNext = Math.min(availableStock, existing.pullQty + soldUnits);
      const nextPullQty = Math.max(existing.pullQty, cappedNext);
      const effectiveUnitsToAdd = Math.max(0, nextPullQty - existing.pullQty);
      if (effectiveUnitsToAdd <= 0) {
        // Already queued up to full available stock
        return;
      }
      candidates.push({
        item,
        skuKey,
        soldUnits,
        effectiveUnitsToAdd,
        nextPullQty,
        availableStock,
        action: 'increment',
        existingEntryId: existing.id,
      });
      summary.updatedSkus += 1;
      summary.totalUnitsAdded += effectiveUnitsToAdd;
    } else if (existing && existing.isPulled) {
      const nextPullQty = Math.min(availableStock, soldUnits);
      candidates.push({
        item,
        skuKey,
        soldUnits,
        effectiveUnitsToAdd: nextPullQty,
        nextPullQty,
        availableStock,
        action: 'reopen',
        existingEntryId: existing.id,
      });
      summary.reopenedSkus += 1;
      summary.totalUnitsAdded += nextPullQty;
    } else {
      const nextPullQty = Math.min(availableStock, soldUnits);
      candidates.push({
        item,
        skuKey,
        soldUnits,
        effectiveUnitsToAdd: nextPullQty,
        nextPullQty,
        availableStock,
        action: 'add',
      });
      summary.addedSkus += 1;
      summary.totalUnitsAdded += nextPullQty;
    }
  });

  summary.totalSkusAffected =
    summary.addedSkus + summary.updatedSkus + summary.reopenedSkus;

  // Sort highest pull units first for predictable ordering
  candidates.sort((a, b) => b.effectiveUnitsToAdd - a.effectiveUnitsToAdd);

  return {
    candidates,
    summary,
    processedSignaturesToMark,
  };
}

/**
 * Merges qualifying sold items (with available stock > 0) into the Shelf Replenishment
 * Backroom Pull List, persists processed sale signatures to prevent duplicates, and
 * broadcasts `scancount_shelf_pull_updated` so open views update immediately.
 */
export function enqueueSoldItemsToShelfReplenishment(
  sales: MicroBizSaleRecord[],
  catalog: InventoryItem[],
  options: {
    mode: 'auto' | 'manual';
    timeframe?: SalesPullTimeframe;
    includeAlreadyProcessed?: boolean;
    resolveCatalogItem?: (rec: MicroBizSaleRecord) => InventoryItem | undefined;
  }
): ShelfSalesReplenishmentSummary {
  if (typeof window === 'undefined') {
    return createEmptyShelfSalesSummary();
  }

  const syncState = loadShelfSalesSyncState();
  if (options.mode === 'auto' && !syncState.autoAddEnabled) {
    return createEmptyShelfSalesSummary();
  }

  const currentList = loadShelfPullList();
  const evaluation = evaluateSoldItemsForShelf(sales, catalog, {
    ...options,
    currentShelfList: currentList,
  });

  const now = new Date().toISOString();

  if (evaluation.candidates.length > 0) {
    const candidateBySku = new Map<string, EvaluatedShelfSalesCandidate>();
    for (const c of evaluation.candidates) {
      candidateBySku.set(c.skuKey, c);
    }

    const updatedTopEntries: ShelfReplenishmentItem[] = [];
    const remainingEntries: ShelfReplenishmentItem[] = [];

    for (const existing of currentList) {
      const key = existing.sku.trim().toLowerCase();
      const cand = candidateBySku.get(key);
      if (cand) {
        updatedTopEntries.push({
          ...existing,
          itemId: cand.item.id,
          name: cand.item.name,
          size: cand.item.size,
          category: cand.item.category,
          location: cand.item.location || existing.location,
          expectedQty: cand.item.expectedQty,
          floorShelfCapacity: cand.item.floorShelfCapacity,
          backroomCapacity: cand.item.backroomCapacity,
          pullQty: cand.nextPullQty,
          isPulled: false,
          updatedAt: now,
          addedFromSales: true,
          lastSalesUnitsAdded: cand.effectiveUnitsToAdd,
          lastSalesAddedAt: now,
        });
        candidateBySku.delete(key);
      } else {
        remainingEntries.push(existing);
      }
    }

    const newlyCreatedEntries: ShelfReplenishmentItem[] = [];
    candidateBySku.forEach((cand) => {
      newlyCreatedEntries.push({
        id: `pull_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        itemId: cand.item.id,
        sku: cand.item.sku,
        name: cand.item.name,
        size: cand.item.size,
        category: cand.item.category,
        location: cand.item.location,
        expectedQty: cand.item.expectedQty,
        floorShelfCapacity: cand.item.floorShelfCapacity,
        backroomCapacity: cand.item.backroomCapacity,
        pullQty: cand.nextPullQty,
        isPulled: false,
        updatedAt: now,
        addedFromSales: true,
        lastSalesUnitsAdded: cand.effectiveUnitsToAdd,
        lastSalesAddedAt: now,
      });
    });

    const nextList = [...newlyCreatedEntries, ...updatedTopEntries, ...remainingEntries];
    saveShelfPullList(nextList, { broadcast: true });
  }

  if (
    evaluation.processedSignaturesToMark.length > 0 ||
    options.mode === 'manual'
  ) {
    const mergedSigs = Array.from(
      new Set([...syncState.processedSignatures, ...evaluation.processedSignaturesToMark])
    );
    saveShelfSalesSyncState({
      autoAddEnabled: syncState.autoAddEnabled,
      lastRunAt: now,
      processedSignatures: mergedSigs,
    });
  }

  return evaluation.summary;
}
