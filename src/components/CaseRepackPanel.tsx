import React, { useState, useMemo, useEffect } from 'react';
import {
  Package,
  Layers,
  Scan,
  Search,
  Plus,
  Minus,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  DollarSign,
  CalendarClock,
  Sparkles,
  History,
  X,
  Link2,
} from 'lucide-react';
import { useBluetoothKeyboard } from './BluetoothSoftKeyboard';
import { InventoryItem } from '../types/inventory';
import {
  SourceCaseCanCount,
  TargetPackCanCount,
  CaseRepackHistoryRecord,
  inferSourceCaseCanCount,
  inferTargetPackCanCount,
  calculateCaseRepackPreview,
  getActiveLotsForCatalogItem,
  executeCaseToPackRepack,
  loadCaseRepackHistory,
  undoCaseRepackRecord,
} from '../utils/caseRepack';
import {
  SHELF_LIFE_PRESETS,
  ShelfLifePresetId,
  decodeBeverageLotCode,
  loadTrackedBeverageLots,
} from '../utils/lotDecoder';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';

interface CaseRepackPanelProps {
  items: InventoryItem[];
  onCommitCatalogUpdates: (
    updatedItems: InventoryItem[],
    summaryMessage: string
  ) => void;
}

export function CaseRepackPanel({
  items,
  onCommitCatalogUpdates,
}: CaseRepackPanelProps) {
  const { closeKeyboard } = useBluetoothKeyboard();
  const [subTab, setSubTab] = useState<'repack' | 'history'>('repack');

  // Source Case & Target Pack selection
  const [sourceSearch, setSourceSearch] = useState<string>('');
  const [targetSearch, setTargetSearch] = useState<string>('');
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');

  // Pack Configuration
  const [cansPerSourceCase, setCansPerSourceCase] = useState<SourceCaseCanCount>(24);
  const [cansPerTargetPack, setCansPerTargetPack] = useState<TargetPackCanCount>(8);
  const [casesToBreak, setCasesToBreak] = useState<number>(1);
  const [sourceCaseCostInput, setSourceCaseCostInput] = useState<string>('');

  // Quick-Create Target Pack SKU Inline State
  const [isCreatingTargetSku, setIsCreatingTargetSku] = useState<boolean>(false);
  const [newTargetSkuCode, setNewTargetSkuCode] = useState<string>('');
  const [newTargetName, setNewTargetName] = useState<string>('');
  const [newTargetSellingPrice, setNewTargetSellingPrice] = useState<string>('');

  // Lot Carry-Over State
  const [lotRefreshTick, setLotRefreshTick] = useState<number>(0);
  const [selectedSourceLotId, setSelectedSourceLotId] = useState<string>('NONE');
  const [customLotInput, setCustomLotInput] = useState<string>('');
  const [customLotPresetId, setCustomLotPresetId] =
    useState<ShelfLifePresetId>('craft_beer_180');

  // Repack History State
  const [historyRecords, setHistoryRecords] = useState<CaseRepackHistoryRecord[]>(() =>
    loadCaseRepackHistory()
  );

  // Saved / Previously Linked Case -> Pack Pairs for 1-Tap Selection
  const linkedCaseItems = useMemo(() => {
    return items.filter(
      (i) =>
        Boolean(i.repackTargetSku) ||
        Boolean(i.repackTarget6PkSku) ||
        Boolean(i.repackTarget8PkSku)
    );
  }, [items]);

  const selectedSourceItem = useMemo(
    () => items.find((i) => i.id === selectedSourceId) || null,
    [items, selectedSourceId]
  );

  const selectedTargetItem = useMemo(
    () => items.find((i) => i.id === selectedTargetId) || null,
    [items, selectedTargetId]
  );

  // Auto-select linked target SKU and infer 24pk/30pk/36pk when source item or pack size changes
  const handleSelectSourceItem = (item: InventoryItem, preferredPack?: TargetPackCanCount) => {
    soundFx.playScanSuccess();
    setSelectedSourceId(item.id);
    setSourceSearch('');
    closeKeyboard();

    const inferredSourceCans = inferSourceCaseCanCount(item);
    setCansPerSourceCase(inferredSourceCans);
    setSourceCaseCostInput(
      item.cost !== undefined && item.cost > 0 ? item.cost.toFixed(2) : ''
    );

    const activePack: TargetPackCanCount =
      preferredPack ||
      (inferredSourceCans === 30 && !item.repackTarget8PkSku ? 6 : cansPerTargetPack);
    if (activePack !== cansPerTargetPack) {
      setCansPerTargetPack(activePack);
    }

    const desiredTargetSku =
      activePack === 6
        ? item.repackTarget6PkSku || item.repackTargetSku
        : item.repackTarget8PkSku || item.repackTargetSku;

    if (desiredTargetSku) {
      const matchedTarget = items.find(
        (t) => t.sku.trim().toLowerCase() === desiredTargetSku.trim().toLowerCase()
      );
      if (matchedTarget) {
        setSelectedTargetId(matchedTarget.id);
        setIsCreatingTargetSku(false);
        return;
      }
    }

    // Also check if any item in the catalog references this item as `repackSourceSku` with matching pack size
    const reverseLinked = items.find(
      (t) =>
        t.repackSourceSku &&
        t.repackSourceSku.trim().toLowerCase() === item.sku.trim().toLowerCase() &&
        (t.cansPerTargetPack === activePack || inferTargetPackCanCount(t) === activePack)
    );
    if (reverseLinked) {
      setSelectedTargetId(reverseLinked.id);
      setIsCreatingTargetSku(false);
    }
  };

  // Switch between 6-Pack and 8-Pack mode and auto-switch linked target SKU if one exists
  const handleChangeTargetPackSize = (nextPackSize: TargetPackCanCount) => {
    soundFx.playKeyClick();
    setCansPerTargetPack(nextPackSize);

    if (selectedSourceItem) {
      const linkedSkuForSize =
        nextPackSize === 6
          ? selectedSourceItem.repackTarget6PkSku
          : selectedSourceItem.repackTarget8PkSku;

      if (linkedSkuForSize) {
        const match = items.find(
          (t) => t.sku.trim().toLowerCase() === linkedSkuForSize.trim().toLowerCase()
        );
        if (match) {
          setSelectedTargetId(match.id);
          setIsCreatingTargetSku(false);
          return;
        }
      }

      const reverseMatch = items.find(
        (t) =>
          t.repackSourceSku &&
          t.repackSourceSku.trim().toLowerCase() ===
            selectedSourceItem.sku.trim().toLowerCase() &&
          t.cansPerTargetPack === nextPackSize
      );
      if (reverseMatch) {
        setSelectedTargetId(reverseMatch.id);
        setIsCreatingTargetSku(false);
      }
    }

    if (isCreatingTargetSku && selectedSourceItem) {
      const baseName = selectedSourceItem.name
        .replace(/\b(24|30|36)\s*(pk|pack|ct|can|cans|case)\b/gi, '')
        .trim();
      setNewTargetName(`${baseName || selectedSourceItem.name} ${nextPackSize}pk Cans`);
      setNewTargetSkuCode(`${selectedSourceItem.sku}-${nextPackSize}PK`);
    }
  };

  // Active lots for selected source case SKU
  const sourceActiveLots = useMemo(() => {
    void lotRefreshTick;
    return getActiveLotsForCatalogItem(selectedSourceItem, loadTrackedBeverageLots());
  }, [selectedSourceItem, lotRefreshTick]);

  // Auto-select oldest active lot (FEFO) when source case changes
  useEffect(() => {
    if (sourceActiveLots.length > 0) {
      setSelectedSourceLotId(sourceActiveLots[0].id);
    } else {
      setSelectedSourceLotId('NONE');
    }
  }, [selectedSourceId, sourceActiveLots.length]);

  // Live decoded preview when typing a custom lot code
  const decodedCustomLot = useMemo(() => {
    const clean = customLotInput.trim();
    if (!clean) return null;
    return decodeBeverageLotCode(clean, customLotPresetId);
  }, [customLotInput, customLotPresetId]);

  // Search suggestions for Source Case SKU
  const sourceSuggestions = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    if (!q) return [];
    return items
      .filter((item) => {
        if (item.id === selectedTargetId) return false;
        return (
          item.sku.toLowerCase().includes(q) ||
          item.name.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
          (item.caseBarcode && item.caseBarcode.toLowerCase().includes(q))
        );
      })
      .slice(0, 6);
  }, [sourceSearch, items, selectedTargetId]);

  // Search suggestions for Target 6-Pack / 8-Pack SKU
  const targetSuggestions = useMemo(() => {
    const q = targetSearch.trim().toLowerCase();
    if (!q) return [];
    return items
      .filter((item) => {
        if (item.id === selectedSourceId) return false;
        return (
          item.sku.toLowerCase().includes(q) ||
          item.name.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q))
        );
      })
      .slice(0, 6);
  }, [targetSearch, items, selectedSourceId]);

  // Live conversion preview math
  const parsedSourceCost = useMemo(() => {
    const num = parseFloat(sourceCaseCostInput);
    if (Number.isFinite(num) && num >= 0) return num;
    return selectedSourceItem?.cost || 0;
  }, [sourceCaseCostInput, selectedSourceItem]);

  const existingLooseBuffer = useMemo(() => {
    if (!selectedTargetItem) return 0;
    return Math.max(0, Math.round(selectedTargetItem.looseCansBuffer || 0));
  }, [selectedTargetItem]);

  const repackPreview = useMemo(() => {
    return calculateCaseRepackPreview({
      casesToBreak,
      cansPerSourceCase,
      cansPerTargetPack,
      existingLooseCansBuffer: existingLooseBuffer,
      sourceCaseCost: parsedSourceCost,
    });
  }, [
    casesToBreak,
    cansPerSourceCase,
    cansPerTargetPack,
    existingLooseBuffer,
    parsedSourceCost,
  ]);

  const handleStartQuickCreateTarget = () => {
    soundFx.playKeyClick();
    setIsCreatingTargetSku(true);
    const baseName = selectedSourceItem
      ? selectedSourceItem.name
          .replace(/\b(24|30|36)\s*(pk|pack|ct|can|cans|case)\b/gi, '')
          .trim()
      : 'Beer';
    setNewTargetName(`${baseName} ${cansPerTargetPack}pk Cans`);
    setNewTargetSkuCode(
      selectedSourceItem
        ? `${selectedSourceItem.sku}-${cansPerTargetPack}PK`
        : `BEER-${cansPerTargetPack}PK-${Date.now().toString().slice(-4)}`
    );
    setNewTargetSellingPrice('');
  };

  const handleConfirmRepack = () => {
    if (!selectedSourceItem) return;

    let targetItemToUse = selectedTargetItem;

    if (isCreatingTargetSku) {
      const cleanSku = newTargetSkuCode.trim();
      const cleanName = newTargetName.trim();
      if (!cleanSku || !cleanName) return;

      const existingMatch = items.find(
        (i) => i.sku.trim().toLowerCase() === cleanSku.toLowerCase()
      );
      if (existingMatch) {
        targetItemToUse = existingMatch;
      } else {
        const parsedRetail = parseFloat(newTargetSellingPrice);
        targetItemToUse = {
          id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          sku: cleanSku,
          name: cleanName,
          size: `${cansPerTargetPack}pk Cans`,
          category: selectedSourceItem.category || 'Beer',
          vendor: selectedSourceItem.vendor,
          location: selectedSourceItem.location,
          expectedQty: 0,
          countedQty: 0,
          cost:
            repackPreview.calculatedPackCost > 0
              ? repackPreview.calculatedPackCost
              : undefined,
          sellingPrice:
            Number.isFinite(parsedRetail) && parsedRetail > 0 ? parsedRetail : undefined,
          repackSourceSku: selectedSourceItem.sku,
          cansPerSourceUnit: cansPerSourceCase,
          cansPerTargetPack,
          looseCansBuffer: 0,
          isNewItem: true,
        };
      }
    }

    if (!targetItemToUse) return;

    soundFx.playCountConfirmed();

    const { updatedCatalogItems, updatedTargetItem, repackRecord } =
      executeCaseToPackRepack({
        catalogItems: items,
        sourceItem: selectedSourceItem,
        targetItem: targetItemToUse,
        casesToBreak,
        cansPerSourceCase,
        cansPerTargetPack,
        overrideSourceCaseCost: parsedSourceCost,
        selectedSourceLotId:
          selectedSourceLotId !== 'NONE' ? selectedSourceLotId : undefined,
        customLotCodeInput:
          selectedSourceLotId === 'NONE' && customLotInput.trim()
            ? customLotInput.trim()
            : undefined,
        customLotPresetId,
      });

    setSelectedTargetId(updatedTargetItem.id);
    setIsCreatingTargetSku(false);
    setCustomLotInput('');
    setCasesToBreak(1);
    setLotRefreshTick((t) => t + 1);
    setHistoryRecords(loadCaseRepackHistory());

    const bufferNote =
      repackRecord.nextLooseCansBuffer > 0
        ? ` (+${repackRecord.nextLooseCansBuffer} loose cans buffered toward next ${cansPerTargetPack}-pack)`
        : repackRecord.previousLooseCansBuffer > 0
        ? ` (used ${repackRecord.previousLooseCansBuffer} buffered cans)`
        : '';

    const costNote =
      repackRecord.calculatedPackCost > 0
        ? ` • ${cansPerTargetPack}-Pack Cost: $${repackRecord.calculatedPackCost.toFixed(2)}`
        : '';

    const lotNote = repackRecord.lotCodeCarriedOver
      ? ` • Lot ${repackRecord.lotCodeCarriedOver} carried over`
      : '';

    onCommitCatalogUpdates(
      updatedCatalogItems,
      `Broke ${repackRecord.casesBroken}× ${cansPerSourceCase}pk case of "${toTitleCase(
        selectedSourceItem.name
      )}" → Added +${repackRecord.packsCreated} × ${cansPerTargetPack}-Packs${bufferNote}${costNote}${lotNote}`
    );
  };

  const handleUndoRepack = (recordId: string) => {
    soundFx.playKeyClick();
    const { updatedCatalogItems, undoneRecord } = undoCaseRepackRecord(recordId, items);
    if (!undoneRecord) return;

    setHistoryRecords(loadCaseRepackHistory());
    setLotRefreshTick((t) => t + 1);
    onCommitCatalogUpdates(
      updatedCatalogItems,
      `Undid repack: Restored +${undoneRecord.casesBroken} case(s) to "${toTitleCase(
        undoneRecord.sourceName
      )}" and removed ${undoneRecord.packsCreated} × ${undoneRecord.cansPerTargetPack}-Packs from "${toTitleCase(
        undoneRecord.targetName
      )}".`
    );
  };

  return (
    <div className="space-y-5">
      {/* Top Mode Switcher: Break Case vs Repack History */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 border border-slate-800 p-3 rounded-2xl">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-extrabold text-white">
              Break Beer Cases into 6-Packs or 8-Packs
            </h2>
            <p className="text-xs text-slate-300">
              Convert 24pk, 30pk &amp; 36pk can cases into 6-pack or 8-pack SKUs with automatic cost division &amp; lot carry-over.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              setSubTab('repack');
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer flex items-center gap-1.5 ${
              subTab === 'repack'
                ? 'bg-amber-400 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Break Case</span>
          </button>
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              setHistoryRecords(loadCaseRepackHistory());
              setSubTab('history');
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer flex items-center gap-1.5 ${
              subTab === 'history'
                ? 'bg-amber-400 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>History ({historyRecords.filter((r) => !r.undoneAt).length})</span>
          </button>
        </div>
      </div>

      {subTab === 'history' ? (
        <section className="p-4 sm:p-5 rounded-3xl bg-slate-900 border border-slate-800 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
              <History className="w-4 h-4 text-amber-400" />
              <span>Recent Case-to-Pack Conversions</span>
            </h3>
            <span className="text-xs text-slate-400 font-mono">
              {historyRecords.length} total record{historyRecords.length === 1 ? '' : 's'}
            </span>
          </div>

          {historyRecords.length === 0 ? (
            <div className="p-8 text-center rounded-2xl bg-slate-950/60 border border-slate-800/80 text-slate-400 text-xs">
              No case conversions recorded yet. Break a 24-pack or 36-pack case into 6-packs or 8-packs to track it here.
            </div>
          ) : (
            <div className="space-y-2.5">
              {historyRecords.map((rec) => {
                const isUndone = Boolean(rec.undoneAt);
                return (
                  <div
                    key={rec.id}
                    className={`p-3.5 rounded-2xl border transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      isUndone
                        ? 'bg-slate-950/40 border-slate-800/60 opacity-60'
                        : 'bg-slate-950 border-slate-800'
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[11px] font-extrabold">
                          -{rec.casesBroken} × {rec.cansPerSourceCase}pk Case
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[11px] font-extrabold">
                          +{rec.packsCreated} × {rec.cansPerTargetPack || 8}-Packs
                        </span>
                        {rec.nextLooseCansBuffer > 0 && (
                          <span className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] font-bold">
                            +{rec.nextLooseCansBuffer} loose cans buffered
                          </span>
                        )}
                        {rec.lotCodeCarriedOver && (
                          <span className="px-2 py-0.5 rounded-md bg-purple-500/15 border border-purple-500/30 text-purple-300 font-mono text-[10px] font-bold">
                            Lot: {rec.lotCodeCarriedOver}
                          </span>
                        )}
                        {isUndone && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[10px] font-bold">
                            Undone
                          </span>
                        )}
                      </div>

                      <div className="text-xs font-bold text-white truncate">
                        {toTitleCase(rec.sourceName)}{' '}
                        <span className="text-slate-400 font-mono font-normal">
                          ({rec.sourceSku})
                        </span>{' '}
                        <span className="text-amber-400">→</span>{' '}
                        {toTitleCase(rec.targetName)}{' '}
                        <span className="text-slate-400 font-mono font-normal">
                          ({rec.targetSku})
                        </span>
                      </div>

                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
                        <span>{new Date(rec.timestamp).toLocaleString()}</span>
                        {rec.calculatedPackCost > 0 && (
                          <span className="text-emerald-300">
                            {rec.cansPerTargetPack || 8}-Pack Cost: $
                            {rec.calculatedPackCost.toFixed(2)} (from $
                            {rec.sourceCaseCost.toFixed(2)} case)
                          </span>
                        )}
                      </div>
                    </div>

                    {!isUndone && (
                      <button
                        type="button"
                        onClick={() => handleUndoRepack(rec.id)}
                        className="shrink-0 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-rose-500/20 border border-slate-700 hover:border-rose-500/40 text-slate-200 hover:text-rose-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors self-start sm:self-center"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Undo</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <div className="space-y-5">
          {/* Quick-Select Previously Linked Case Pairs */}
          {linkedCaseItems.length > 0 && (
            <section className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5" />
                  Saved Beer Case Pairs (1-Tap Select)
                </span>
                <span className="text-[11px] text-slate-400">
                  {linkedCaseItems.length} linked case{linkedCaseItems.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {linkedCaseItems.map((cItem) => {
                  const isActive = cItem.id === selectedSourceId;
                  const cans = inferSourceCaseCanCount(cItem);
                  return (
                    <button
                      key={cItem.id}
                      type="button"
                      onClick={() => handleSelectSourceItem(cItem)}
                      className={`px-3 py-1.5 rounded-xl border text-left transition-all cursor-pointer flex items-center gap-2 ${
                        isActive
                          ? 'bg-amber-500/20 border-amber-400 text-white'
                          : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-200'
                      }`}
                    >
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono text-[10px] font-extrabold">
                        {cans}pk
                      </span>
                      <span className="text-xs font-bold truncate max-w-[180px]">
                        {toTitleCase(cItem.name)}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        ({cItem.expectedQty} cs)
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* STEP 1 & STEP 2 GRID: Source Case SKU + Target 6-Pack/8-Pack SKU */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* STEP 1: Source 24pk / 30pk / 36pk Case SKU */}
            <section className="p-4 rounded-3xl bg-slate-900 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wider text-sky-300">
                  1. Source Beer Case (24pk, 30pk or 36pk)
                </span>
                {selectedSourceItem && (
                  <button
                    type="button"
                    onClick={() => setSelectedSourceId('')}
                    className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                  >
                    Change
                  </button>
                )}
              </div>

              <div className="relative">
                <Scan className="w-4 h-4 text-sky-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={sourceSearch}
                  onChange={(e) => setSourceSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && sourceSuggestions.length > 0) {
                      e.preventDefault();
                      handleSelectSourceItem(sourceSuggestions[0]);
                    }
                  }}
                  placeholder="Scan or search 24pk / 30pk / 36pk beer case SKU..."
                  className="w-full pl-10 pr-8 py-2.5 rounded-2xl bg-slate-950 border border-slate-700 focus:border-sky-400 focus:outline-none text-xs sm:text-sm text-white placeholder:text-slate-400"
                />
                {sourceSearch && (
                  <button
                    type="button"
                    onClick={() => setSourceSearch('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {sourceSuggestions.length > 0 && (
                <div className="rounded-2xl bg-slate-950 border border-slate-700 divide-y divide-slate-800 max-h-48 overflow-y-auto shadow-xl">
                  {sourceSuggestions.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectSourceItem(item)}
                      className="w-full px-3 py-2 text-left hover:bg-slate-800/90 flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">
                          {toTitleCase(item.name)}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 flex items-center gap-2">
                          <span className="text-sky-300">{item.sku}</span>
                          {item.size && <span>• {item.size}</span>}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-[11px] font-mono text-white font-bold block">
                          Stock: {item.expectedQty}
                        </span>
                        {item.cost !== undefined && item.cost > 0 && (
                          <span className="text-[10px] font-mono text-emerald-300">
                            ${item.cost.toFixed(2)}
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {selectedSourceItem ? (
                <div className="p-3.5 rounded-2xl bg-slate-950 border border-sky-500/40 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white truncate">
                        {toTitleCase(selectedSourceItem.name)}
                      </div>
                      <div className="text-xs font-mono text-sky-300 flex flex-wrap items-center gap-2 mt-0.5">
                        <span>SKU: {selectedSourceItem.sku}</span>
                        {selectedSourceItem.size && (
                          <span className="text-slate-300">• {selectedSourceItem.size}</span>
                        )}
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-200 font-mono text-xs font-extrabold shrink-0">
                      On-Hand: {selectedSourceItem.expectedQty} cs
                    </span>
                  </div>

                  {/* Case Size Toggle: 24-Pack vs 30-Pack vs 36-Pack */}
                  <div className="pt-1 border-t border-slate-800/80 space-y-1.5">
                    <span className="text-[11px] font-bold text-slate-300 block">
                      Cans in Source Case:
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setCansPerSourceCase(24);
                        }}
                        className={`px-2 py-1.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                          cansPerSourceCase === 24
                            ? 'bg-sky-400 text-slate-950 border-sky-300'
                            : 'bg-slate-900 text-slate-300 border-slate-700 hover:text-white'
                        }`}
                      >
                        24-Pack (24)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setCansPerSourceCase(30);
                          handleChangeTargetPackSize(6);
                        }}
                        className={`px-2 py-1.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                          cansPerSourceCase === 30
                            ? 'bg-sky-400 text-slate-950 border-sky-300'
                            : 'bg-slate-900 text-slate-300 border-slate-700 hover:text-white'
                        }`}
                      >
                        30-Pack (30)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setCansPerSourceCase(36);
                        }}
                        className={`px-2 py-1.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                          cansPerSourceCase === 36
                            ? 'bg-sky-400 text-slate-950 border-sky-300'
                            : 'bg-slate-900 text-slate-300 border-slate-700 hover:text-white'
                        }`}
                      >
                        36-Pack (36)
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-2xl bg-slate-950/60 border border-slate-800/80 text-xs text-slate-400 text-center">
                  Scan or search the 24-pack, 30-pack, or 36-pack beer case you are breaking.
                </div>
              )}
            </section>

            {/* STEP 2: Target Pack Type (6-Pack or 8-Pack) & Target SKU */}
            <section className="p-4 rounded-3xl bg-slate-900 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-amber-300">
                  2. Target Pack Size &amp; SKU
                </span>
              </div>

              {/* Target Pack Size Selector: Make 6-Packs vs Make 8-Packs */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleChangeTargetPackSize(6)}
                  className={`py-2 px-3 rounded-2xl border font-extrabold text-xs sm:text-sm flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer ${
                    cansPerTargetPack === 6
                      ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-md'
                      : 'bg-slate-950 text-slate-200 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <span>Make 6-Packs (6 Cans)</span>
                  <span
                    className={`text-[10px] font-mono ${
                      cansPerTargetPack === 6 ? 'text-slate-900 font-bold' : 'text-slate-400'
                    }`}
                  >
                    {cansPerSourceCase === 24
                      ? '4 × 6pks per 24pk'
                      : cansPerSourceCase === 30
                      ? '5 × 6pks per 30pk'
                      : '6 × 6pks per 36pk'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleChangeTargetPackSize(8)}
                  className={`py-2 px-3 rounded-2xl border font-extrabold text-xs sm:text-sm flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer ${
                    cansPerTargetPack === 8
                      ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-md'
                      : 'bg-slate-950 text-slate-200 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <span>Make 8-Packs (8 Cans)</span>
                  <span
                    className={`text-[10px] font-mono ${
                      cansPerTargetPack === 8 ? 'text-slate-900 font-bold' : 'text-slate-400'
                    }`}
                  >
                    {cansPerSourceCase === 24
                      ? '3 × 8pks per 24pk'
                      : cansPerSourceCase === 30
                      ? '3 × 8pks + 6 cans'
                      : '4.5 × 8pks (9 per 2 cases)'}
                  </span>
                </button>
              </div>

              {isCreatingTargetSku ? (
                <div className="p-3.5 rounded-2xl bg-slate-950 border border-amber-500/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-amber-300">
                      Quick-Create New {cansPerTargetPack}-Pack SKU
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsCreatingTargetSku(false)}
                      className="text-xs text-slate-400 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 mb-1">
                        {cansPerTargetPack}-Pack Barcode / SKU *
                      </label>
                      <input
                        type="text"
                        value={newTargetSkuCode}
                        onChange={(e) => setNewTargetSkuCode(e.target.value)}
                        placeholder={`e.g. ${selectedSourceItem?.sku || '12345'}-${cansPerTargetPack}PK`}
                        className="w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 mb-1">
                        Retail Selling Price (Optional)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={newTargetSellingPrice}
                        onChange={(e) => setNewTargetSellingPrice(e.target.value)}
                        placeholder="0.00"
                        className="w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-amber-400"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-400 mb-1">
                      {cansPerTargetPack}-Pack Product Name *
                    </label>
                    <input
                      type="text"
                      value={newTargetName}
                      onChange={(e) => setNewTargetName(e.target.value)}
                      placeholder={`Product Name (${cansPerTargetPack}pk Cans)`}
                      className="w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="w-4 h-4 text-amber-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={targetSearch}
                      onChange={(e) => setTargetSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && targetSuggestions.length > 0) {
                          e.preventDefault();
                          soundFx.playScanSuccess();
                          setSelectedTargetId(targetSuggestions[0].id);
                          setCansPerTargetPack(inferTargetPackCanCount(targetSuggestions[0]));
                          setTargetSearch('');
                        }
                      }}
                      placeholder={`Scan or search target ${cansPerTargetPack}-pack SKU...`}
                      className="w-full pl-10 pr-8 py-2.5 rounded-2xl bg-slate-950 border border-slate-700 focus:border-amber-400 focus:outline-none text-xs sm:text-sm text-white placeholder:text-slate-400"
                    />
                    {targetSearch && (
                      <button
                        type="button"
                        onClick={() => setTargetSearch('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {targetSuggestions.length > 0 && (
                    <div className="rounded-2xl bg-slate-950 border border-slate-700 divide-y divide-slate-800 max-h-48 overflow-y-auto shadow-xl">
                      {targetSuggestions.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            soundFx.playScanSuccess();
                            setSelectedTargetId(item.id);
                            setTargetSearch('');
                            closeKeyboard();
                          }}
                          className="w-full px-3 py-2 text-left hover:bg-slate-800/90 flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-white truncate">
                              {toTitleCase(item.name)}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 flex items-center gap-2">
                              <span className="text-amber-300">{item.sku}</span>
                              {item.size && <span>• {item.size}</span>}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-[11px] font-mono text-white font-bold block">
                              Stock: {item.expectedQty}
                            </span>
                            {item.cost !== undefined && item.cost > 0 && (
                              <span className="text-[10px] font-mono text-emerald-300">
                                Cost: ${item.cost.toFixed(2)}
                              </span>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedTargetItem ? (
                    <div className="p-3.5 rounded-2xl bg-slate-950 border border-amber-500/40 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-extrabold text-white truncate">
                            {toTitleCase(selectedTargetItem.name)}
                          </div>
                          <div className="text-xs font-mono text-amber-300 flex flex-wrap items-center gap-2 mt-0.5">
                            <span>SKU: {selectedTargetItem.sku}</span>
                            {selectedTargetItem.size && (
                              <span className="text-slate-300">
                                • {selectedTargetItem.size}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="px-2.5 py-1 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 font-mono text-xs font-extrabold shrink-0">
                          On-Hand: {selectedTargetItem.expectedQty} pks
                        </span>
                      </div>

                      {existingLooseBuffer > 0 && (
                        <div className="px-2.5 py-1.5 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-200 text-[11px] font-bold flex items-center justify-between">
                          <span>Buffered Loose Cans on this SKU:</span>
                          <span className="font-mono font-extrabold">
                            {existingLooseBuffer} loose cans ready
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="p-3.5 rounded-2xl bg-slate-950/60 border border-slate-800/80 text-xs text-slate-400 text-center">
                      Scan or search above to select the existing {cansPerTargetPack}-pack SKU.
                    </div>
                  )}
                </>
              )}
            </section>
          </div>

          {/* STEP 3: Quantity to Break, Cost Auto-Calculation & Lot Carry-Over */}
          <section className="p-4 sm:p-5 rounded-3xl bg-slate-900 border border-slate-800 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Cases to Break Stepper */}
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-white">
                    3. Cases to Break
                  </span>
                  <span className="text-[11px] font-mono text-sky-300">
                    {cansPerSourceCase} cans/case
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setCasesToBreak((prev) => Math.max(1, prev - 1));
                    }}
                    className="w-10 h-10 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-white cursor-pointer"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={casesToBreak}
                    onChange={(e) =>
                      setCasesToBreak(Math.max(1, parseInt(e.target.value, 10) || 1))
                    }
                    className="flex-1 h-10 rounded-xl bg-slate-900 border border-slate-700 text-center font-mono text-base font-extrabold text-white focus:outline-none focus:border-amber-400"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setCasesToBreak((prev) => prev + 1);
                    }}
                    className="w-10 h-10 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-white cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {[1, 2, 3].map((presetQty) => (
                    <button
                      key={presetQty}
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setCasesToBreak(presetQty);
                      }}
                      className={`py-1 rounded-lg text-[11px] font-mono font-bold border cursor-pointer ${
                        casesToBreak === presetQty
                          ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {presetQty} {presetQty === 1 ? 'Case' : 'Cases'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Source Case Cost & Auto-Calculated Pack Cost */}
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-white flex items-center gap-1">
                    <DollarSign className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Case Cost → {cansPerTargetPack}-Pack Cost</span>
                  </span>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-400 mb-1">
                    Source {cansPerSourceCase}pk Case Cost ($)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={sourceCaseCostInput}
                    onChange={(e) => setSourceCaseCostInput(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono font-bold text-white focus:outline-none focus:border-emerald-400"
                  />
                </div>

                <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between">
                  <div>
                    <span className="text-[10px] font-bold text-emerald-300 block">
                      Auto {cansPerTargetPack}-Pack Unit Cost
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      ${parsedSourceCost.toFixed(2)} ÷ {cansPerSourceCase} ×{' '}
                      {cansPerTargetPack}
                    </span>
                  </div>
                  <span className="text-base font-mono font-extrabold text-emerald-300">
                    ${repackPreview.calculatedPackCost.toFixed(2)}
                  </span>
                </div>
              </div>

              {/* Beverage Lot Code Carry-Over */}
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-white flex items-center gap-1.5">
                    <CalendarClock className="w-3.5 h-3.5 text-purple-400" />
                    <span>Carry Over Beer Lot Code</span>
                  </span>
                </div>

                {sourceActiveLots.length > 0 && (
                  <div>
                    <label className="block text-[10px] font-bold text-slate-400 mb-1">
                      Tracked Lots on Source Case (FEFO)
                    </label>
                    <select
                      value={selectedSourceLotId}
                      onChange={(e) => setSelectedSourceLotId(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white font-mono focus:outline-none focus:border-purple-400"
                    >
                      {sourceActiveLots.map((lot) => (
                        <option key={lot.id} value={lot.id}>
                          Lot {lot.lotCode} ({lot.quantity} {lot.unitLabel})
                          {lot.expirationDate ? ` • Exp ${lot.expirationDate}` : ''}
                        </option>
                      ))}
                      <option value="NONE">Enter new lot code manually / None</option>
                    </select>
                  </div>
                )}

                {selectedSourceLotId === 'NONE' && (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={customLotInput}
                      onChange={(e) => setCustomLotInput(e.target.value.toUpperCase())}
                      placeholder="Optional lot code (e.g. A27, 25114, C155)..."
                      className="w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-purple-400"
                    />
                    {decodedCustomLot && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-purple-500/15 border border-purple-500/30 text-[10px] font-mono text-purple-200 flex items-center justify-between">
                        <span>{decodedCustomLot.formatLabel}</span>
                        <span>
                          {decodedCustomLot.expirationDate
                            ? `Exp: ${decodedCustomLot.expirationDate}`
                            : decodedCustomLot.productionDate
                            ? `Pkg: ${decodedCustomLot.productionDate}`
                            : 'Custom Lot'}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Live Conversion Math Summary Banner */}
            <div className="p-4 rounded-2xl bg-slate-950 border border-amber-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Conversion Summary</span>
                </div>
                <div className="text-sm sm:text-base font-extrabold text-white flex flex-wrap items-center gap-2">
                  <span className="text-rose-300 font-mono">
                    -{repackPreview.casesToBreak} × {cansPerSourceCase}pk Case (
                    {repackPreview.newCansFromCases} cans)
                  </span>
                  {repackPreview.previousLooseCansBuffer > 0 && (
                    <span className="text-sky-300 font-mono text-xs">
                      + {repackPreview.previousLooseCansBuffer} buffered cans
                    </span>
                  )}
                  <ArrowRight className="w-4 h-4 text-amber-400" />
                  <span className="text-emerald-300 font-mono">
                    +{repackPreview.packsCreated} × {cansPerTargetPack}-Packs
                  </span>
                  {repackPreview.nextLooseCansBuffer > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-xs">
                      +{repackPreview.nextLooseCansBuffer} loose cans saved in buffer
                    </span>
                  )}
                </div>
                {cansPerSourceCase === 36 && cansPerTargetPack === 8 && (
                  <p className="text-[11px] text-slate-300">
                    {repackPreview.nextLooseCansBuffer > 0
                      ? `1 × 36pk case yields 4 × 8-packs (32 cans) + ${repackPreview.nextLooseCansBuffer} loose cans saved toward the next 36pk break (2 × 36pk cases = 9 × 8-packs).`
                      : 'Even multiple of 8 cans — 0 loose cans remaining!'}
                  </p>
                )}
              </div>

              <button
                type="button"
                disabled={
                  !selectedSourceItem ||
                  (!selectedTargetItem &&
                    (!isCreatingTargetSku ||
                      !newTargetSkuCode.trim() ||
                      !newTargetName.trim()))
                }
                onClick={handleConfirmRepack}
                className="px-5 py-3 rounded-2xl bg-amber-400 hover:bg-amber-300 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition-all shrink-0 shadow-lg"
              >
                <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                <span>
                  Break {repackPreview.casesToBreak}{' '}
                  {repackPreview.casesToBreak === 1 ? 'Case' : 'Cases'} → +
                  {repackPreview.packsCreated} × {cansPerTargetPack}-Packs
                </span>
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
