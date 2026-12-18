import { InventoryItem } from '../types/inventory';
import {
  TrackedBeverageLot,
  ShelfLifePresetId,
  loadTrackedBeverageLots,
  saveTrackedBeverageLots,
  decodeBeverageLotCode,
} from './lotDecoder';

export type SourceCaseCanCount = 24 | 30 | 36;
export type TargetPackCanCount = 6 | 8;

export interface CaseRepackPreview {
  casesToBreak: number;
  cansPerSourceCase: SourceCaseCanCount;
  cansPerTargetPack: TargetPackCanCount;
  newCansFromCases: number;
  previousLooseCansBuffer: number;
  totalCansAvailable: number;
  packsCreated: number;
  nextLooseCansBuffer: number;
  sourceCaseCost: number;
  calculatedPackCost: number;
  costPerCan: number;
}

export interface CaseRepackHistoryRecord {
  id: string;
  timestamp: string;
  sourceItemId: string;
  sourceSku: string;
  sourceName: string;
  targetItemId: string;
  targetSku: string;
  targetName: string;
  cansPerSourceCase: SourceCaseCanCount;
  cansPerTargetPack: TargetPackCanCount;
  casesBroken: number;
  packsCreated: number;
  previousLooseCansBuffer: number;
  nextLooseCansBuffer: number;
  sourceCaseCost: number;
  calculatedPackCost: number;
  previousTargetCost?: number;
  lotCodeCarriedOver?: string;
  sourceLotIdDeducted?: string;
  sourceLotQtyDeducted?: number;
  targetLotIdCreatedOrUpdated?: string;
  targetLotWasCreatedNew?: boolean;
  undoneAt?: string;
}

const REPACK_HISTORY_STORAGE_KEY = 'scancount_case_repack_history_v1';

export function loadCaseRepackHistory(): CaseRepackHistoryRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REPACK_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCaseRepackHistory(records: CaseRepackHistoryRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(REPACK_HISTORY_STORAGE_KEY, JSON.stringify(records));
  } catch (err) {
    console.error('Failed to save case repack history:', err);
  }
}

/**
 * Infers whether a product is a 24-pack, 30-pack, or 36-pack case from its saved repack setting,
 * unitsPerCase, size, or product name.
 */
export function inferSourceCaseCanCount(item?: InventoryItem | null): SourceCaseCanCount {
  if (!item) return 24;
  if (item.cansPerSourceUnit === 36) return 36;
  if (item.cansPerSourceUnit === 30) return 30;
  if (item.cansPerSourceUnit === 24) return 24;
  if (item.unitsPerCase === 36) return 36;
  if (item.unitsPerCase === 30) return 30;
  if (item.unitsPerCase === 24) return 24;

  const combined = `${item.name || ''} ${item.size || ''}`.toLowerCase();
  if (/\b36\s*(pk|pack|ct|can|cans|c)\b/.test(combined) || combined.includes('36pk')) {
    return 36;
  }
  if (/\b30\s*(pk|pack|ct|can|cans|c)\b/.test(combined) || combined.includes('30pk')) {
    return 30;
  }
  return 24;
}

/**
 * Infers whether a target pack SKU is a 6-pack or 8-pack from its saved setting, size, or name.
 */
export function inferTargetPackCanCount(item?: InventoryItem | null): TargetPackCanCount {
  if (!item) return 8;
  if (item.cansPerTargetPack === 6) return 6;
  if (item.cansPerTargetPack === 8) return 8;

  const combined = `${item.name || ''} ${item.size || ''}`.toLowerCase();
  if (/\b6\s*(pk|pack|ct|can|cans)\b/.test(combined) || combined.includes('6pk')) {
    return 6;
  }
  if (/\b8\s*(pk|pack|ct|can|cans)\b/.test(combined) || combined.includes('8pk')) {
    return 8;
  }
  return 8;
}

/**
 * Calculates the exact conversion math for breaking N cases (24pk, 30pk, or 36pk) into 6-packs or 8-packs,
 * including buffered loose cans and proportional pack cost.
 */
export function calculateCaseRepackPreview(params: {
  casesToBreak: number;
  cansPerSourceCase: SourceCaseCanCount;
  cansPerTargetPack: TargetPackCanCount;
  existingLooseCansBuffer?: number;
  sourceCaseCost?: number;
}): CaseRepackPreview {
  const safeCases = Math.max(1, Math.round(params.casesToBreak || 1));
  const cansPerSource: SourceCaseCanCount =
    params.cansPerSourceCase === 36
      ? 36
      : params.cansPerSourceCase === 30
      ? 30
      : 24;
  const cansPerTarget = params.cansPerTargetPack === 6 ? 6 : 8;
  const prevBuffer = Math.max(0, Math.round(params.existingLooseCansBuffer || 0));

  const newCansFromCases = safeCases * cansPerSource;
  const totalCansAvailable = newCansFromCases + prevBuffer;
  const packsCreated = Math.floor(totalCansAvailable / cansPerTarget);
  const nextLooseCansBuffer = totalCansAvailable % cansPerTarget;

  const sourceCaseCost = Math.max(0, Number(params.sourceCaseCost || 0));
  const costPerCan = sourceCaseCost > 0 ? sourceCaseCost / cansPerSource : 0;
  const calculatedPackCost =
    sourceCaseCost > 0
      ? Number(((sourceCaseCost / cansPerSource) * cansPerTarget).toFixed(2))
      : 0;

  return {
    casesToBreak: safeCases,
    cansPerSourceCase: cansPerSource,
    cansPerTargetPack: cansPerTarget,
    newCansFromCases,
    previousLooseCansBuffer: prevBuffer,
    totalCansAvailable,
    packsCreated,
    nextLooseCansBuffer,
    sourceCaseCost,
    calculatedPackCost,
    costPerCan,
  };
}

/**
 * Finds active tracked beverage lots for a given catalog item sorted in FEFO order.
 */
export function getActiveLotsForCatalogItem(
  item: InventoryItem | null | undefined,
  allLots?: TrackedBeverageLot[]
): TrackedBeverageLot[] {
  if (!item) return [];
  const lots = allLots || loadTrackedBeverageLots();
  const skuLower = item.sku.trim().toLowerCase();
  const skuNoZero = skuLower.replace(/^0+/, '');

  return lots
    .filter((lot) => {
      if (lot.quantity <= 0) return false;
      if (lot.itemId && lot.itemId === item.id) return true;
      const lSku = lot.sku.trim().toLowerCase();
      if (lSku === skuLower) return true;
      if (skuNoZero.length >= 4 && lSku.replace(/^0+/, '') === skuNoZero) return true;
      return false;
    })
    .sort((a, b) => {
      if (a.expirationDate && b.expirationDate) {
        const cmp = a.expirationDate.localeCompare(b.expirationDate);
        if (cmp !== 0) return cmp;
      } else if (a.expirationDate && !b.expirationDate) {
        return -1;
      } else if (!a.expirationDate && b.expirationDate) {
        return 1;
      }
      return (a.createdAt || '').localeCompare(b.createdAt || '');
    });
}

/**
 * Executes a case-to-pack (6-pack or 8-pack) conversion:
 * 1. Decrements source case SKU expectedQty & countedQty by `casesToBreak`.
 * 2. Increments target pack SKU expectedQty & countedQty by `packsCreated`.
 * 3. Updates target pack SKU unit cost to proportional pack cost (when source case has a cost > 0).
 * 4. Saves linked SKU references and `looseCansBuffer` on the target pack item.
 * 5. Carries over the selected or newly entered beverage lot code to the target pack SKU.
 * 6. Records a `CaseRepackHistoryRecord` for audit & 1-tap Undo.
 */
export function executeCaseToPackRepack(params: {
  catalogItems: InventoryItem[];
  sourceItem: InventoryItem;
  targetItem: InventoryItem;
  casesToBreak: number;
  cansPerSourceCase: SourceCaseCanCount;
  cansPerTargetPack: TargetPackCanCount;
  overrideSourceCaseCost?: number;
  selectedSourceLotId?: string;
  customLotCodeInput?: string;
  customLotPresetId?: ShelfLifePresetId;
}): {
  updatedCatalogItems: InventoryItem[];
  updatedSourceItem: InventoryItem;
  updatedTargetItem: InventoryItem;
  repackRecord: CaseRepackHistoryRecord;
} {
  const nowIso = new Date().toISOString();
  const existingBuffer = Math.max(0, Math.round(params.targetItem.looseCansBuffer || 0));
  const effectiveSourceCost =
    params.overrideSourceCaseCost !== undefined
      ? params.overrideSourceCaseCost
      : params.sourceItem.cost || 0;

  const preview = calculateCaseRepackPreview({
    casesToBreak: params.casesToBreak,
    cansPerSourceCase: params.cansPerSourceCase,
    cansPerTargetPack: params.cansPerTargetPack,
    existingLooseCansBuffer: existingBuffer,
    sourceCaseCost: effectiveSourceCost,
  });

  // Update Source Case Item
  const updatedSourceItem: InventoryItem = {
    ...params.sourceItem,
    expectedQty: Math.max(0, (params.sourceItem.expectedQty || 0) - preview.casesToBreak),
    countedQty:
      params.sourceItem.countedQty > 0
        ? Math.max(0, params.sourceItem.countedQty - preview.casesToBreak)
        : params.sourceItem.countedQty,
    cost: effectiveSourceCost > 0 ? effectiveSourceCost : params.sourceItem.cost,
    cansPerSourceUnit: preview.cansPerSourceCase,
    repackTargetSku: params.targetItem.sku,
    ...(preview.cansPerTargetPack === 6
      ? { repackTarget6PkSku: params.targetItem.sku }
      : { repackTarget8PkSku: params.targetItem.sku }),
  };

  // Update Target Pack (6-Pack or 8-Pack) Item
  const updatedTargetItem: InventoryItem = {
    ...params.targetItem,
    expectedQty: Math.max(0, (params.targetItem.expectedQty || 0) + preview.packsCreated),
    countedQty:
      params.targetItem.countedQty > 0 || Boolean(params.targetItem.lastScannedAt)
        ? Math.max(0, (params.targetItem.countedQty || 0) + preview.packsCreated)
        : params.targetItem.countedQty,
    cost:
      preview.calculatedPackCost > 0
        ? preview.calculatedPackCost
        : params.targetItem.cost,
    repackSourceSku: params.sourceItem.sku,
    cansPerSourceUnit: preview.cansPerSourceCase,
    cansPerTargetPack: preview.cansPerTargetPack,
    looseCansBuffer: preview.nextLooseCansBuffer,
  };

  // Lot Code Carry-Over
  let lotCodeCarriedOver: string | undefined;
  let sourceLotIdDeducted: string | undefined;
  let sourceLotQtyDeducted: number | undefined;
  let targetLotIdCreatedOrUpdated: string | undefined;
  let targetLotWasCreatedNew = false;

  const allLots = loadTrackedBeverageLots();
  const workingLots = allLots.map((l) => ({ ...l }));

  if (params.selectedSourceLotId && params.selectedSourceLotId !== 'NONE') {
    const sourceLotIdx = workingLots.findIndex((l) => l.id === params.selectedSourceLotId);
    if (sourceLotIdx >= 0) {
      const srcLot = workingLots[sourceLotIdx];
      lotCodeCarriedOver = srcLot.lotCode;
      sourceLotIdDeducted = srcLot.id;
      const deductAmt = Math.min(srcLot.quantity, preview.casesToBreak);
      sourceLotQtyDeducted = deductAmt;

      workingLots[sourceLotIdx] = {
        ...srcLot,
        quantity: Math.max(0, srcLot.quantity - deductAmt),
        updatedAt: nowIso,
      };

      // Find or create matching lot on the target 6-pack / 8-pack SKU
      const existingTargetLotIdx = workingLots.findIndex(
        (l) =>
          (l.itemId === updatedTargetItem.id ||
            l.sku.trim().toLowerCase() === updatedTargetItem.sku.trim().toLowerCase()) &&
          l.lotCode.trim().toUpperCase() === srcLot.lotCode.trim().toUpperCase()
      );

      if (existingTargetLotIdx >= 0) {
        const existingTargetLot = workingLots[existingTargetLotIdx];
        targetLotIdCreatedOrUpdated = existingTargetLot.id;
        targetLotWasCreatedNew = false;
        workingLots[existingTargetLotIdx] = {
          ...existingTargetLot,
          quantity: existingTargetLot.quantity + preview.packsCreated,
          initialQuantity:
            (existingTargetLot.initialQuantity ?? existingTargetLot.quantity) +
            preview.packsCreated,
          updatedAt: nowIso,
        };
      } else {
        const newTargetLotId = `lot_repack_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        targetLotIdCreatedOrUpdated = newTargetLotId;
        targetLotWasCreatedNew = true;
        const newLot: TrackedBeverageLot = {
          id: newTargetLotId,
          itemId: updatedTargetItem.id,
          sku: updatedTargetItem.sku,
          productName: updatedTargetItem.name,
          category: updatedTargetItem.category,
          location: updatedTargetItem.location,
          lotCode: srcLot.lotCode,
          formatLabel: srcLot.formatLabel,
          productionDate: srcLot.productionDate,
          expirationDate: srcLot.expirationDate,
          shelfLifePresetId: srcLot.shelfLifePresetId,
          shelfLifeDays: srcLot.shelfLifeDays,
          quantity: preview.packsCreated,
          initialQuantity: preview.packsCreated,
          soldQuantity: 0,
          unitLabel: 'units',
          plantOrLineInfo: srcLot.plantOrLineInfo,
          notes: `Repacked from ${preview.casesToBreak}× ${preview.cansPerSourceCase}pk case (${updatedSourceItem.sku})`,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        workingLots.unshift(newLot);
      }

      saveTrackedBeverageLots(workingLots);
    }
  } else if (params.customLotCodeInput && params.customLotCodeInput.trim()) {
    const rawLot = params.customLotCodeInput.trim().toUpperCase();
    const presetId: ShelfLifePresetId = params.customLotPresetId || 'craft_beer_180';
    const presetDays =
      presetId === 'ipa_90'
        ? 90
        : presetId === 'lager_seltzer_270'
        ? 270
        : presetId === 'rtd_soda_365'
        ? 365
        : presetId === 'already_expiry'
        ? 0
        : presetId === 'spirits_wine_none'
        ? null
        : 180;

    const decoded = decodeBeverageLotCode(rawLot, presetId);
    lotCodeCarriedOver = decoded.normalizedLot || rawLot;

    const existingTargetLotIdx = workingLots.findIndex(
      (l) =>
        (l.itemId === updatedTargetItem.id ||
          l.sku.trim().toLowerCase() === updatedTargetItem.sku.trim().toLowerCase()) &&
        l.lotCode.trim().toUpperCase() === lotCodeCarriedOver!.toUpperCase()
    );

    if (existingTargetLotIdx >= 0) {
      const existingTargetLot = workingLots[existingTargetLotIdx];
      targetLotIdCreatedOrUpdated = existingTargetLot.id;
      targetLotWasCreatedNew = false;
      workingLots[existingTargetLotIdx] = {
        ...existingTargetLot,
        quantity: existingTargetLot.quantity + preview.packsCreated,
        initialQuantity:
          (existingTargetLot.initialQuantity ?? existingTargetLot.quantity) +
          preview.packsCreated,
        updatedAt: nowIso,
      };
    } else {
      const newTargetLotId = `lot_repack_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      targetLotIdCreatedOrUpdated = newTargetLotId;
      targetLotWasCreatedNew = true;
      const newLot: TrackedBeverageLot = {
        id: newTargetLotId,
        itemId: updatedTargetItem.id,
        sku: updatedTargetItem.sku,
        productName: updatedTargetItem.name,
        category: updatedTargetItem.category,
        location: updatedTargetItem.location,
        lotCode: lotCodeCarriedOver,
        formatLabel: decoded.formatLabel,
        productionDate: decoded.productionDate,
        expirationDate: decoded.expirationDate,
        shelfLifePresetId: presetId,
        shelfLifeDays: presetDays,
        quantity: preview.packsCreated,
        initialQuantity: preview.packsCreated,
        soldQuantity: 0,
        unitLabel: 'units',
        plantOrLineInfo: decoded.plantOrLineInfo,
        notes: `Repacked from ${preview.casesToBreak}× ${preview.cansPerSourceCase}pk case (${updatedSourceItem.sku})`,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      workingLots.unshift(newLot);
    }

    saveTrackedBeverageLots(workingLots);
  }

  // Build updated catalog array (if targetItem was newly created on the spot, append it)
  let foundTarget = false;
  const updatedCatalogItems = params.catalogItems.map((item) => {
    if (item.id === updatedSourceItem.id || item.sku === updatedSourceItem.sku) {
      return updatedSourceItem;
    }
    if (item.id === updatedTargetItem.id || item.sku === updatedTargetItem.sku) {
      foundTarget = true;
      return updatedTargetItem;
    }
    return item;
  });
  if (!foundTarget) {
    updatedCatalogItems.unshift(updatedTargetItem);
  }

  const repackRecord: CaseRepackHistoryRecord = {
    id: `repack_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowIso,
    sourceItemId: updatedSourceItem.id,
    sourceSku: updatedSourceItem.sku,
    sourceName: updatedSourceItem.name,
    targetItemId: updatedTargetItem.id,
    targetSku: updatedTargetItem.sku,
    targetName: updatedTargetItem.name,
    cansPerSourceCase: preview.cansPerSourceCase,
    cansPerTargetPack: preview.cansPerTargetPack,
    casesBroken: preview.casesToBreak,
    packsCreated: preview.packsCreated,
    previousLooseCansBuffer: preview.previousLooseCansBuffer,
    nextLooseCansBuffer: preview.nextLooseCansBuffer,
    sourceCaseCost: preview.sourceCaseCost,
    calculatedPackCost: preview.calculatedPackCost,
    previousTargetCost: params.targetItem.cost,
    lotCodeCarriedOver,
    sourceLotIdDeducted,
    sourceLotQtyDeducted,
    targetLotIdCreatedOrUpdated,
    targetLotWasCreatedNew,
  };

  const existingHistory = loadCaseRepackHistory();
  saveCaseRepackHistory([repackRecord, ...existingHistory].slice(0, 200));

  return {
    updatedCatalogItems,
    updatedSourceItem,
    updatedTargetItem,
    repackRecord,
  };
}

/**
 * Reverses a previously recorded case-to-pack conversion (1-tap Undo).
 */
export function undoCaseRepackRecord(
  recordId: string,
  catalogItems: InventoryItem[]
): {
  updatedCatalogItems: InventoryItem[];
  undoneRecord: CaseRepackHistoryRecord | null;
} {
  const history = loadCaseRepackHistory();
  const idx = history.findIndex((r) => r.id === recordId && !r.undoneAt);
  if (idx < 0) {
    return { updatedCatalogItems: catalogItems, undoneRecord: null };
  }

  const record = history[idx];
  const nowIso = new Date().toISOString();

  const updatedCatalogItems = catalogItems.map((item) => {
    const isSource =
      item.id === record.sourceItemId ||
      item.sku.trim().toLowerCase() === record.sourceSku.trim().toLowerCase();
    if (isSource) {
      return {
        ...item,
        expectedQty: (item.expectedQty || 0) + record.casesBroken,
        countedQty:
          item.countedQty > 0 ? item.countedQty + record.casesBroken : item.countedQty,
      };
    }

    const isTarget =
      item.id === record.targetItemId ||
      item.sku.trim().toLowerCase() === record.targetSku.trim().toLowerCase();
    if (isTarget) {
      return {
        ...item,
        expectedQty: Math.max(0, (item.expectedQty || 0) - record.packsCreated),
        countedQty:
          item.countedQty > 0
            ? Math.max(0, item.countedQty - record.packsCreated)
            : item.countedQty,
        looseCansBuffer: record.previousLooseCansBuffer,
        cost:
          record.previousTargetCost !== undefined ? record.previousTargetCost : item.cost,
      };
    }

    return item;
  });

  // Roll back beverage lot changes if applicable
  if (record.sourceLotIdDeducted || record.targetLotIdCreatedOrUpdated) {
    const lots = loadTrackedBeverageLots();
    let nextLots = lots.map((lot) => {
      if (record.sourceLotIdDeducted && lot.id === record.sourceLotIdDeducted) {
        return {
          ...lot,
          quantity: lot.quantity + (record.sourceLotQtyDeducted || 0),
          updatedAt: nowIso,
        };
      }
      if (
        record.targetLotIdCreatedOrUpdated &&
        lot.id === record.targetLotIdCreatedOrUpdated &&
        !record.targetLotWasCreatedNew
      ) {
        return {
          ...lot,
          quantity: Math.max(0, lot.quantity - record.packsCreated),
          updatedAt: nowIso,
        };
      }
      return lot;
    });

    if (record.targetLotIdCreatedOrUpdated && record.targetLotWasCreatedNew) {
      nextLots = nextLots.filter((l) => l.id !== record.targetLotIdCreatedOrUpdated);
    }
    saveTrackedBeverageLots(nextLots);
  }

  const undoneRecord: CaseRepackHistoryRecord = {
    ...record,
    undoneAt: nowIso,
  };
  const nextHistory = [...history];
  nextHistory[idx] = undoneRecord;
  saveCaseRepackHistory(nextHistory);

  return {
    updatedCatalogItems,
    undoneRecord,
  };
}
