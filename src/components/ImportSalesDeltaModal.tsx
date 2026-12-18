import React, { useState, useMemo } from 'react';
import {
  X,
  TrendingUp,
  Download,
  FileDown,
  Search,
  ShoppingCart,
  CheckCircle2,
  BarChart3,
} from 'lucide-react';
import { ImportSalesComparisonSummary, InventoryItem } from '../types/inventory';
import { downloadCsvFile } from '../utils/csvParser';
import { exportImportSalesSummaryPdf } from '../utils/salesPdfExport';
import { queueItemsToScanToOrder } from '../services/localProductDb';
import { getEffectiveBrandPrefix } from '../utils/branding';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';

interface ImportSalesDeltaModalProps {
  summary: ImportSalesComparisonSummary;
  onClose: () => void;
  onOpenTopSellersReport?: () => void;
  onOpenAutoReorder?: () => void;
  onEditProductModal?: (item: InventoryItem) => void;
}

export function ImportSalesDeltaModal({
  summary,
  onClose,
  onOpenTopSellersReport,
  onOpenAutoReorder,
  onEditProductModal,
}: ImportSalesDeltaModalProps) {
  const [filterMode, setFilterMode] = useState<'sales_only' | 'all_changed'>(
    summary.skusWithSalesCount > 0 ? 'sales_only' : 'all_changed'
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [queuedSkuSet, setQueuedSkuSet] = useState<Set<string>>(new Set());
  const [queueToast, setQueueToast] = useState<string | null>(null);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summary.items.filter((row) => {
      if (filterMode === 'sales_only' && row.unitsSold <= 0) return false;
      if (q) {
        const matchSku = row.sku.toLowerCase().includes(q);
        const matchName = row.name.toLowerCase().includes(q);
        const matchCat = (row.category || '').toLowerCase().includes(q);
        const matchVendor = (row.vendor || '').toLowerCase().includes(q);
        return matchSku || matchName || matchCat || matchVendor;
      }
      return true;
    });
  }, [summary.items, filterMode, searchQuery]);

  const handleExportCsv = () => {
    soundFx.playCountConfirmed();
    const headers = [
      'Barcode / SKU',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Vendor',
      'Previous Imported Qty',
      'Received Since Last Import',
      'Available Stock (Prev + Rcvd)',
      'Current Imported Qty',
      'Units Sold',
      'Unit Price ($)',
      'Unit Cost ($)',
      'Sales Revenue ($)',
      'Gross Profit ($)',
    ];
    const rows = filteredItems.map((r) => [
      `"${r.sku.replace(/"/g, '""')}"`,
      `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
      `"${r.name.replace(/"/g, '""')}"`,
      `"${(r.category || 'Uncategorized').replace(/"/g, '""')}"`,
      `"${(r.vendor || '').replace(/"/g, '""')}"`,
      r.previousQty,
      r.receivedQty,
      r.availableQty,
      r.newQty,
      r.unitsSold,
      r.unitPrice.toFixed(2),
      r.unitCost.toFixed(2),
      r.revenue.toFixed(2),
      r.profit.toFixed(2),
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateSlug = new Date().toISOString().slice(0, 10);
    downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_Import_Sales_Delta_${dateSlug}.csv`);
  };

  const handleExportPdf = () => {
    soundFx.playCountConfirmed();
    exportImportSalesSummaryPdf({
      ...summary,
      items: filteredItems,
    });
  };

  const handleQueueSingle = (item: InventoryItem, unitsSold: number) => {
    soundFx.playCountConfirmed();
    const orderQty = Math.max(1, Math.ceil(unitsSold || item.unitsPerCase || 1));
    queueItemsToScanToOrder([{ item, orderQty }]);
    setQueuedSkuSet((prev) => new Set(prev).add(item.sku.toLowerCase()));
    setQueueToast(`Added ${orderQty} × "${toTitleCase(item.name)}" to Order Queue`);
    setTimeout(() => setQueueToast(null), 3000);
  };

  const handleQueueAllSalesItems = () => {
    const salesRows = filteredItems.filter((r) => r.unitsSold > 0);
    if (salesRows.length === 0) return;
    soundFx.playCountConfirmed();
    const entries = salesRows.map((r) => ({
      item: r.item,
      orderQty: Math.max(1, Math.ceil(r.unitsSold)),
    }));
    const res = queueItemsToScanToOrder(entries);
    const nextSet = new Set(queuedSkuSet);
    salesRows.forEach((r) => nextSet.add(r.sku.toLowerCase()));
    setQueuedSkuSet(nextSet);
    setQueueToast(
      `Queued ${res.addedCount + res.updatedCount} items (${res.totalUnitsQueued} units) to Order Queue`
    );
    setTimeout(() => setQueueToast(null), 3500);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-auto mx-auto w-full max-w-5xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] md:max-h-[90vh] overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-800 bg-slate-900/95">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
              <TrendingUp className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-white text-base sm:text-lg truncate">
                Import Sales Sync Summary
              </h3>
              <p className="text-xs text-slate-400 truncate">
                {summary.sourceLabel} · Formula: Previous Import + Received Stock − Current Import = Units Sold
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1">
          {queueToast && (
            <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-[70] w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
              <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 text-emerald-200 shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-bold flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="leading-snug">{queueToast}</span>
              </div>
            </div>
          )}

          {/* 4 KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5">
              <span className="text-[11px] font-semibold text-slate-400 block">
                SKUs Compared
              </span>
              <span className="text-xl font-bold font-mono tabular-nums text-white mt-1 block">
                {summary.totalSkusCompared}
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                {summary.skusWithSalesCount} with detected sales
              </span>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5">
              <span className="text-[11px] font-semibold text-slate-400 block">
                Units Sold Since Last Import
              </span>
              <span className="text-xl font-bold font-mono tabular-nums text-emerald-400 mt-1 block">
                {summary.totalUnitsSold}
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                Prev + Received − New
              </span>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5">
              <span className="text-[11px] font-semibold text-slate-400 block">
                Estimated Sales Revenue
              </span>
              <span className="text-xl font-bold font-mono tabular-nums text-white mt-1 block">
                ${summary.totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className="text-[11px] text-emerald-400 font-mono">
                Synced to Top Sellers
              </span>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5">
              <span className="text-[11px] font-semibold text-slate-400 block">
                Estimated Gross Profit
              </span>
              <span className="text-xl font-bold font-mono tabular-nums text-amber-400 mt-1 block">
                ${summary.totalProfit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                {summary.totalRevenue > 0
                  ? `${((summary.totalProfit / summary.totalRevenue) * 100).toFixed(1)}% Margin`
                  : '0.0% Margin'}
              </span>
            </div>
          </div>

          {/* Controls Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-950 p-3 rounded-2xl border border-slate-800">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search SKU, product name, category..."
                className="w-full pl-9 pr-3 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center bg-slate-900 p-1 rounded-xl border border-slate-800">
                <button
                  type="button"
                  onClick={() => setFilterMode('sales_only')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    filterMode === 'sales_only'
                      ? 'bg-emerald-500 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  SKUs with Sales ({summary.skusWithSalesCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('all_changed')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    filterMode === 'all_changed'
                      ? 'bg-amber-500 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  All Quantity Changes ({summary.items.length})
                </button>
              </div>

              {summary.skusWithSalesCount > 0 && (
                <button
                  type="button"
                  onClick={handleQueueAllSalesItems}
                  className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  <span>Queue Sold Items to Order</span>
                </button>
              )}
            </div>
          </div>

          {/* Table */}
          {filteredItems.length === 0 ? (
            <div className="py-12 px-4 text-center bg-slate-950/60 border border-slate-800 rounded-2xl space-y-2">
              <p className="text-sm font-bold text-white">
                {summary.totalSkusCompared === 0
                  ? 'Initial Baseline Established'
                  : 'No Stock Decreases Detected in This Import'}
              </p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {summary.totalSkusCompared === 0
                  ? 'All imported quantities have been saved as your baseline. Your next import will compare against these numbers (plus any received stock) to calculate sales automatically.'
                  : 'All matched items maintained or increased their stock quantities compared to the previous import baseline.'}
              </p>
            </div>
          ) : (
            <div className="border border-slate-800 rounded-2xl overflow-x-auto bg-slate-950">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-900/80 text-[11px] font-mono text-slate-400 uppercase">
                    <th className="py-2.5 px-3">SKU</th>
                    <th className="py-2.5 px-3">Product Name</th>
                    <th className="py-2.5 px-3 text-right">Prev Import</th>
                    <th className="py-2.5 px-3 text-right">+ Received</th>
                    <th className="py-2.5 px-3 text-right">New Import</th>
                    <th className="py-2.5 px-3 text-right">= Units Sold</th>
                    <th className="py-2.5 px-3 text-right">Revenue</th>
                    <th className="py-2.5 px-3 text-right">Reorder</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredItems.map((row) => {
                    const isQueued = queuedSkuSet.has(row.sku.toLowerCase());
                    return (
                      <tr
                        key={row.sku}
                        className="hover:bg-slate-900/70 transition-colors"
                      >
                        <td className="py-2.5 px-3 font-mono font-bold text-amber-400 whitespace-nowrap">
                          {row.sku}
                        </td>
                        <td className="py-2.5 px-3 text-white font-semibold max-w-xs truncate">
                          <div>{toTitleCase(row.name)}</div>
                          {(row.category || row.vendor) && (
                            <div className="text-[11px] font-normal text-slate-400">
                              {[row.category, row.vendor].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                          {row.previousQty}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-sky-400">
                          {row.receivedQty > 0 ? `+${row.receivedQty}` : '0'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white font-semibold">
                          {row.newQty}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold">
                          <span
                            className={
                              row.unitsSold > 0 ? 'text-emerald-400' : 'text-slate-500'
                            }
                          >
                            {row.unitsSold > 0 ? row.unitsSold : '0'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200 font-semibold">
                          ${row.revenue.toFixed(2)}
                        </td>
                        <td
                          className="py-2.5 px-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => handleQueueSingle(row.item, row.unitsSold)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
                              isQueued
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700'
                            }`}
                          >
                            <ShoppingCart className="w-3 h-3" />
                            <span>{isQueued ? 'Queued' : '+ Order'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 py-4 border-t border-slate-800 bg-slate-900/95 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={filteredItems.length === 0}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-bold border border-slate-700 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <FileDown className="w-3.5 h-3.5 text-amber-400" />
              <span>Export PDF</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredItems.length === 0}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-bold border border-slate-700 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>Export CSV</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenTopSellersReport && (
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  onClose();
                  onOpenTopSellersReport();
                }}
                className="px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>View Sales Report</span>
              </button>
            )}
            {onOpenAutoReorder && (
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  onClose();
                  onOpenAutoReorder();
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>Auto-Reorder Suggestions</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer whitespace-nowrap"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
