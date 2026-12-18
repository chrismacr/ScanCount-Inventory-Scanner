import React, { useState, useMemo } from 'react';
import {
  TrendingDown,
  Search,
  Download,
  FileText,
  Pencil,
  Tag,
  Ban,
  CheckCircle2,
  MapPin,
  Package,
  DollarSign,
  AlertTriangle,
} from 'lucide-react';
import { InventoryItem, MicroBizSaleRecord } from '../types/inventory';
import {
  DeadStockDisposition,
  DeadStockFilterMode,
  DeadStockItemRow,
  analyzeDeadAndSlowStock,
  exportDeadStockCsv,
  exportDeadStockPdf,
} from '../utils/deadStockAnalyzer';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';

interface DeadStockReportViewProps {
  items: InventoryItem[];
  salesRecords: MicroBizSaleRecord[];
  deadStockFlags: Record<string, DeadStockDisposition>;
  onUpdateDeadStockFlag: (sku: string, nextDisposition: DeadStockDisposition) => void;
  onEditProductModal: (item: InventoryItem) => void;
}

export function DeadStockReportView({
  items,
  salesRecords,
  deadStockFlags,
  onUpdateDeadStockFlag,
  onEditProductModal,
}: DeadStockReportViewProps) {
  const [lookbackDays, setLookbackDays] = useState<30 | 60 | 90>(30);
  const [stockFilter, setStockFilter] = useState<DeadStockFilterMode>('low_stock');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [vendorFilter, setVendorFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  // Compute all inactive items for the active lookback window (30 / 60 / 90 days)
  const allInactiveRows = useMemo<DeadStockItemRow[]>(
    () => analyzeDeadAndSlowStock(items, salesRecords, lookbackDays, deadStockFlags),
    [items, salesRecords, lookbackDays, deadStockFlags]
  );

  // Counts per stock filter mode for quick tab badges
  const modeCounts = useMemo(() => {
    let lowStock = 0;
    let allStocked = 0;
    let belowMin = 0;
    let flaggedOnly = 0;

    for (const r of allInactiveRows) {
      if (r.isLowStock) lowStock++;
      if (r.currentStock > 0) allStocked++;
      if (r.isBelowMinStock) belowMin++;
      if (r.disposition !== 'none') flaggedOnly++;
    }

    return { lowStock, allStocked, belowMin, flaggedOnly };
  }, [allInactiveRows]);

  // Distinct categories and vendors from inactive rows
  const availableCategories = useMemo(() => {
    const set = new Set<string>();
    allInactiveRows.forEach((r) => {
      if (r.category) set.add(r.category);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allInactiveRows]);

  const availableVendors = useMemo(() => {
    const set = new Set<string>();
    allInactiveRows.forEach((r) => {
      if (r.vendor) set.add(r.vendor);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allInactiveRows]);

  // Filtered rows according to Stock Level Filter, Category, Vendor, and Search
  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allInactiveRows.filter((row) => {
      if (stockFilter === 'low_stock' && !row.isLowStock) return false;
      if (stockFilter === 'all_stocked' && row.currentStock <= 0) return false;
      if (stockFilter === 'below_min' && !row.isBelowMinStock) return false;
      if (stockFilter === 'flagged_only' && row.disposition === 'none') return false;

      if (categoryFilter !== 'ALL' && row.category !== categoryFilter) return false;
      if (vendorFilter !== 'ALL' && row.vendor !== vendorFilter) return false;

      if (q) {
        const matchSku = row.sku.toLowerCase().includes(q);
        const matchVSku = (row.vendorSku || '').toLowerCase().includes(q);
        const matchName = row.name.toLowerCase().includes(q);
        const matchCat = row.category.toLowerCase().includes(q);
        const matchVen = row.vendor.toLowerCase().includes(q);
        const matchLoc = (row.location || '').toLowerCase().includes(q);
        return matchSku || matchVSku || matchName || matchCat || matchVen || matchLoc;
      }

      return true;
    });
  }, [allInactiveRows, stockFilter, categoryFilter, vendorFilter, searchQuery]);

  // Summary metrics for the currently displayed rows
  const summaryStats = useMemo(() => {
    let totalUnits = 0;
    let totalCost = 0;
    let totalRetail = 0;
    let clearanceCount = 0;
    let discontinueCount = 0;
    let flaggedCost = 0;

    for (const r of filteredRows) {
      totalUnits += r.currentStock;
      totalCost += r.tiedUpCost;
      totalRetail += r.tiedUpRetail;
      if (r.disposition === 'clearance') {
        clearanceCount++;
        flaggedCost += r.tiedUpCost;
      } else if (r.disposition === 'discontinue') {
        discontinueCount++;
        flaggedCost += r.tiedUpCost;
      }
    }

    return {
      skuCount: filteredRows.length,
      totalUnits,
      totalCost,
      totalRetail,
      clearanceCount,
      discontinueCount,
      flaggedTotal: clearanceCount + discontinueCount,
      flaggedCost,
    };
  }, [filteredRows]);

  const filterModeLabel =
    stockFilter === 'low_stock'
      ? 'Low Stock (<= Min or 1-3 Units)'
      : stockFilter === 'all_stocked'
      ? 'All Stocked (>= 1 Unit)'
      : stockFilter === 'below_min'
      ? 'Below Min Stock Only'
      : 'Flagged Items Only';

  const handleExportCsv = () => {
    if (filteredRows.length === 0) return;
    soundFx.playCountConfirmed();
    const filename = exportDeadStockCsv(filteredRows, lookbackDays, filterModeLabel);
    showToast(`Exported Dead & Slow-Moving Stock CSV (${filename})`);
  };

  const handleExportPdf = () => {
    if (filteredRows.length === 0) return;
    soundFx.playCountConfirmed();
    const filename = exportDeadStockPdf(filteredRows, lookbackDays, filterModeLabel);
    showToast(`Generated Dead & Slow-Moving Stock PDF (${filename})`);
  };

  return (
    <div className="space-y-5">
      {toastMessage && (
        <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
          <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 text-emerald-200 shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-bold flex items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="leading-snug">{toastMessage}</span>
          </div>
        </div>
      )}

      {/* 4-Card Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Dead / Slow SKUs
          </span>
          <div className="my-2 flex items-center gap-2">
            <TrendingDown className="w-5 h-5 text-amber-400 shrink-0" />
            <span className="text-2xl font-bold font-mono text-white tabular-nums">
              {summaryStats.skuCount.toLocaleString()}
            </span>
          </div>
          <span className="text-[11px] text-slate-400 font-mono">
            0 sales &amp; 0 replenishment in {lookbackDays}d
          </span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Idle Units on Hand
          </span>
          <div className="my-2 flex items-center gap-2">
            <Package className="w-5 h-5 text-sky-400 shrink-0" />
            <span className="text-2xl font-bold font-mono text-white tabular-nums">
              {summaryStats.totalUnits.toLocaleString()}
            </span>
          </div>
          <span className="text-[11px] text-sky-400 font-mono">
            {modeCounts.belowMin} at/below Min Stock
          </span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Tied-Up Cost Value
          </span>
          <div className="my-2 flex items-center gap-1.5">
            <DollarSign className="w-5 h-5 text-emerald-400 shrink-0" />
            <span className="text-2xl font-bold font-mono text-white tabular-nums">
              ${summaryStats.totalCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <span className="text-[11px] text-slate-400 font-mono">
            Retail Value: ${summaryStats.totalRetail.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Flagged for Action
          </span>
          <div className="my-2 flex items-center gap-2">
            <Tag className="w-5 h-5 text-rose-400 shrink-0" />
            <span className="text-2xl font-bold font-mono text-white tabular-nums">
              {summaryStats.flaggedTotal}
            </span>
          </div>
          <span className="text-[11px] text-slate-400 font-mono">
            {summaryStats.clearanceCount} Clearance · {summaryStats.discontinueCount} Discontinue
          </span>
        </div>
      </div>

      {/* Main Report Container */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
        {/* Header & Export Toolbar */}
        <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-white flex items-center gap-2">
              <TrendingDown className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Dead &amp; Slow-Moving Stock Analysis</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Low-stock items with zero sales and zero replenishment activity in the last {lookbackDays} days
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Inactivity Window Selector */}
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800">
              {([30, 60, 90] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setLookbackDays(days);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold font-mono cursor-pointer transition-colors whitespace-nowrap ${
                    lookbackDays === days
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {days}d Inactive
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredRows.length === 0}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>Export CSV</span>
            </button>

            <button
              type="button"
              onClick={handleExportPdf}
              disabled={filteredRows.length === 0}
              className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-40 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export PDF</span>
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="p-4 border-b border-slate-800 bg-slate-950/60 space-y-3">
          {/* Segmented Stock Mode Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setStockFilter('low_stock');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors whitespace-nowrap ${
                stockFilter === 'low_stock'
                  ? 'bg-sky-400 text-slate-950'
                  : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              Low Stock (≤ Min or 1–3 Units) ({modeCounts.lowStock})
            </button>

            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setStockFilter('all_stocked');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors whitespace-nowrap ${
                stockFilter === 'all_stocked'
                  ? 'bg-sky-400 text-slate-950'
                  : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              All Stocked Dead Items ({modeCounts.allStocked})
            </button>

            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setStockFilter('below_min');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors whitespace-nowrap ${
                stockFilter === 'below_min'
                  ? 'bg-sky-400 text-slate-950'
                  : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              Strictly ≤ Min Stock ({modeCounts.belowMin})
            </button>

            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setStockFilter('flagged_only');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors whitespace-nowrap ${
                stockFilter === 'flagged_only'
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-slate-900 border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              Flagged Only ({modeCounts.flaggedOnly})
            </button>
          </div>

          {/* Search, Category & Vendor Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search SKU, product name, location..."
                className="w-full pl-8 pr-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-sky-400"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter dead stock by category"
              className="px-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
            >
              <option value="ALL">All Categories ({availableCategories.length})</option>
              {availableCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              value={vendorFilter}
              onChange={(e) => setVendorFilter(e.target.value)}
              aria-label="Filter dead stock by vendor"
              className="px-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
            >
              <option value="ALL">All Vendors ({availableVendors.length})</option>
              {availableVendors.map((ven) => (
                <option key={ven} value={ven}>
                  {ven}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Table Content */}
        {filteredRows.length === 0 ? (
          <div className="py-14 px-4 text-center space-y-2">
            <TrendingDown className="w-9 h-9 text-slate-600 mx-auto" />
            <p className="text-sm font-bold text-slate-300">
              No Dead or Slow-Moving Items Match Current Filter
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Switch to &ldquo;All Stocked Dead Items&rdquo; or clear your search/category filters to view additional stagnant inventory.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-mono uppercase text-slate-400 bg-slate-950/60">
                  <th className="py-3 px-4">Product / SKU</th>
                  <th className="py-3 px-4">Category &amp; Vendor</th>
                  <th className="py-3 px-4 text-right">On-Hand</th>
                  <th className="py-3 px-4 text-right">Min Stock</th>
                  <th className="py-3 px-4 text-right">Unit Cost</th>
                  <th className="py-3 px-4 text-right">Tied-Up Cost</th>
                  <th className="py-3 px-4">Last Activity</th>
                  <th className="py-3 px-4 text-right">Actions &amp; Disposition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-xs">
                {filteredRows.map((row) => {
                  const isClearance = row.disposition === 'clearance';
                  const isDiscontinue = row.disposition === 'discontinue';

                  return (
                    <tr
                      key={row.item.id || row.sku}
                      className={`transition-colors ${
                        isDiscontinue
                          ? 'bg-rose-500/5 hover:bg-rose-500/10'
                          : isClearance
                          ? 'bg-amber-500/5 hover:bg-amber-500/10'
                          : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="font-extrabold text-white">
                          {toTitleCase(row.name)}
                        </div>
                        <div className="text-[11px] font-mono text-sky-400 flex items-center gap-2 flex-wrap">
                          <span>SKU: {row.sku}</span>
                          {row.vendorSku && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-400">V-SKU: {row.vendorSku}</span>
                            </>
                          )}
                          {row.location && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-cyan-300">
                                <MapPin className="w-3 h-3 shrink-0" />
                                {row.location}
                              </span>
                            </>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-200">{row.category}</div>
                        <div className="text-[11px] text-slate-400">{row.vendor}</div>
                      </td>

                      <td className="py-3 px-4 text-right font-mono font-black tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.isBelowMinStock
                              ? 'text-amber-300'
                              : 'text-white'
                          }
                        >
                          {row.currentStock}
                        </span>
                      </td>

                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-300">
                        {row.minStock > 0 ? (
                          <span className="inline-flex items-center gap-1 justify-end">
                            {row.isBelowMinStock && (
                              <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                            )}
                            <span>{row.minStock}</span>
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-300">
                        ${row.unitCost.toFixed(2)}
                      </td>

                      <td className="py-3 px-4 text-right font-mono font-bold tabular-nums whitespace-nowrap text-emerald-300">
                        ${row.tiedUpCost.toFixed(2)}
                      </td>

                      <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px]">
                        {row.lastActivityAt ? (
                          <div>
                            <div className="text-slate-200">
                              {new Date(row.lastActivityAt).toLocaleDateString()}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {row.daysSinceLastActivity !== null
                                ? `${row.daysSinceLastActivity}d ago`
                                : `>${lookbackDays}d ago`}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">
                            No activity in {lookbackDays}d+
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              onUpdateDeadStockFlag(
                                row.sku,
                                isClearance ? 'none' : 'clearance'
                              );
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
                              isClearance
                                ? 'bg-amber-400 text-slate-950 font-extrabold'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                            }`}
                            title="Flag item for Clearance pricing"
                          >
                            <Tag className="w-3 h-3 shrink-0" />
                            <span>Clearance</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              onUpdateDeadStockFlag(
                                row.sku,
                                isDiscontinue ? 'none' : 'discontinue'
                              );
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
                              isDiscontinue
                                ? 'bg-rose-500 text-white font-extrabold'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                            }`}
                            title="Flag item to Discontinue (stop reordering)"
                          >
                            <Ban className="w-3 h-3 shrink-0" />
                            <span>Discontinue</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              onEditProductModal(row.item);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                            title="Edit Min Stock or Product Details"
                          >
                            <Pencil className="w-3 h-3 shrink-0" />
                            <span>Edit</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
