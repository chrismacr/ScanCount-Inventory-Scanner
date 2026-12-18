import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  BarChart3,
  TrendingUp,
  DollarSign,
  Package,
  Calendar,
  Upload,
  ShoppingCart,
  CheckCircle2,
  Pencil,
} from 'lucide-react';
import { InventoryItem, MicroBizSaleRecord } from '../types/inventory';
import {
  getMicroBizSalesSync,
  onMicroBizSalesChanged,
  buildPosBarcodeMatcher,
  queueItemsToScanToOrder,
} from '../services/localProductDb';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';
import { getSaleRecordEffectiveTimeBounds } from '../utils/dbfParser';

export type SalesGraphTimeframe = 'day' | 'week' | 'month' | 'year';
export type SalesGraphMetric = 'units' | 'revenue' | 'profit';

interface ProductSalesGraphModalProps {
  item: InventoryItem;
  onClose: () => void;
  onOpenSalesCsvUpload?: () => void;
  onEditProduct?: (item: InventoryItem) => void;
}

interface TimeBucket {
  key: string;
  label: string;
  shortLabel: string;
  fullRangeLabel: string;
  startMs: number;
  endMs: number;
  units: number;
  revenue: number;
  profit: number;
  txCount: number;
}

function getStartOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function getStartOfLocalWeek(date: Date): Date {
  const d = getStartOfLocalDay(date);
  const day = d.getDay(); // 0 = Sun
  d.setDate(d.getDate() - day);
  return d;
}

export function ProductSalesGraphModal({
  item,
  onClose,
  onOpenSalesCsvUpload,
  onEditProduct,
}: ProductSalesGraphModalProps) {
  const [timeframe, setTimeframe] = useState<SalesGraphTimeframe>('day');
  const [metric, setMetric] = useState<SalesGraphMetric>('units');
  const [selectedBucketIdx, setSelectedBucketIdx] = useState<number | null>(null);
  const [salesVersion, setSalesVersion] = useState<number>(0);
  const [queuedFeedback, setQueuedFeedback] = useState<boolean>(false);

  useEffect(() => {
    return onMicroBizSalesChanged(() => {
      setSalesVersion((v) => v + 1);
    });
  }, []);

  // Reset selected bucket when timeframe changes
  useEffect(() => {
    setSelectedBucketIdx(null);
  }, [timeframe, item.id]);

  // Match all sales records for this item (including POS check-digit & leading-zero matches)
  const itemSalesRecords = useMemo(() => {
    void salesVersion;
    const allSales = getMicroBizSalesSync();
    const matcher = buildPosBarcodeMatcher([item]);
    const matched: Array<MicroBizSaleRecord & { parsedMs: number }> = [];

    for (const rec of allSales) {
      if (!rec || rec.qtySold <= 0) continue;
      const recName = rec.itemName || (rec as { name?: string }).name;
      const m = matcher(rec.sku, recName);
      const vm = !m.item && rec.vendorSku ? matcher(rec.vendorSku, recName) : undefined;
      const isDirectSku =
        (rec.sku || '').trim().toLowerCase() === item.sku.trim().toLowerCase() ||
        Boolean(
          item.vendorSku &&
            (rec.vendorSku || '').trim().toLowerCase() === item.vendorSku.trim().toLowerCase()
        );

      if (m.item?.id === item.id || vm?.item?.id === item.id || isDirectSku) {
        const tsRaw = rec.timestamp || (rec as { soldAt?: string }).soldAt || '';
        const bounds = getSaleRecordEffectiveTimeBounds(tsRaw);
        const ms = bounds.valid ? bounds.soldMs : new Date(tsRaw).getTime();
        if (!Number.isNaN(ms)) {
          matched.push({ ...rec, parsedMs: ms });
        }
      }
    }

    return matched.sort((a, b) => b.parsedMs - a.parsedMs);
  }, [item, salesVersion]);

  // Build continuous time-series buckets for Day (30d), Week (12w), Month (12m), Year (5y)
  const buckets = useMemo<TimeBucket[]>(() => {
    const now = new Date();
    const result: TimeBucket[] = [];

    if (timeframe === 'day') {
      const todayStart = getStartOfLocalDay(now);
      for (let i = 29; i >= 0; i--) {
        const start = new Date(todayStart);
        start.setDate(start.getDate() - i);
        const end = new Date(start);
        end.setDate(end.getDate() + 1);

        const shortLabel = start.toLocaleDateString([], { month: 'numeric', day: 'numeric' });
        const fullRangeLabel = start.toLocaleDateString([], {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        });

        result.push({
          key: `day-${start.getTime()}`,
          label: shortLabel,
          shortLabel,
          fullRangeLabel,
          startMs: start.getTime(),
          endMs: end.getTime(),
          units: 0,
          revenue: 0,
          profit: 0,
          txCount: 0,
        });
      }
    } else if (timeframe === 'week') {
      const currentWeekStart = getStartOfLocalWeek(now);
      for (let i = 11; i >= 0; i--) {
        const start = new Date(currentWeekStart);
        start.setDate(start.getDate() - i * 7);
        const end = new Date(start);
        end.setDate(end.getDate() + 7);
        const endDisplay = new Date(end.getTime() - 1);

        const shortLabel = start.toLocaleDateString([], { month: 'short', day: 'numeric' });
        const fullRangeLabel = `${start.toLocaleDateString([], {
          month: 'short',
          day: 'numeric',
        })} – ${endDisplay.toLocaleDateString([], {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })}`;

        result.push({
          key: `week-${start.getTime()}`,
          label: shortLabel,
          shortLabel,
          fullRangeLabel,
          startMs: start.getTime(),
          endMs: end.getTime(),
          units: 0,
          revenue: 0,
          profit: 0,
          txCount: 0,
        });
      }
    } else if (timeframe === 'month') {
      for (let i = 11; i >= 0; i--) {
        const start = new Date(now.getFullYear(), now.getMonth() - i, 1, 0, 0, 0, 0);
        const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 1, 0, 0, 0, 0);

        const shortLabel = start.toLocaleDateString([], { month: 'short' });
        const fullRangeLabel = start.toLocaleDateString([], {
          month: 'long',
          year: 'numeric',
        });

        result.push({
          key: `month-${start.getTime()}`,
          label: shortLabel,
          shortLabel,
          fullRangeLabel,
          startMs: start.getTime(),
          endMs: end.getTime(),
          units: 0,
          revenue: 0,
          profit: 0,
          txCount: 0,
        });
      }
    } else {
      // Yearly (last 5 years)
      for (let i = 4; i >= 0; i--) {
        const yr = now.getFullYear() - i;
        const start = new Date(yr, 0, 1, 0, 0, 0, 0);
        const end = new Date(yr + 1, 0, 1, 0, 0, 0, 0);

        result.push({
          key: `year-${yr}`,
          label: String(yr),
          shortLabel: String(yr),
          fullRangeLabel: `Calendar Year ${yr}`,
          startMs: start.getTime(),
          endMs: end.getTime(),
          units: 0,
          revenue: 0,
          profit: 0,
          txCount: 0,
        });
      }
    }

    const fallbackPrice = item.sellingPrice ?? 0;
    const fallbackCost = item.cost ?? 0;

    for (const rec of itemSalesRecords) {
      const ms = rec.parsedMs;
      for (const b of result) {
        if (ms >= b.startMs && ms < b.endMs) {
          const u = Number(rec.qtySold) || 0;
          const unitPrice = rec.unitPrice !== undefined ? rec.unitPrice : fallbackPrice;
          const unitCost = rec.unitCost !== undefined ? rec.unitCost : fallbackCost;
          const rev =
            rec.totalRevenue !== undefined
              ? rec.totalRevenue
              : Number((u * unitPrice).toFixed(2));
          const prof = Number((rev - u * unitCost).toFixed(2));

          b.units += u;
          b.revenue = Number((b.revenue + rev).toFixed(2));
          b.profit = Number((b.profit + prof).toFixed(2));
          b.txCount += 1;
          break;
        }
      }
    }

    return result;
  }, [timeframe, itemSalesRecords, item.sellingPrice, item.cost]);

  const getMetricValue = (b: TimeBucket): number => {
    if (metric === 'units') return b.units;
    if (metric === 'revenue') return b.revenue;
    return b.profit;
  };

  const formatMetricValue = (val: number): string => {
    if (metric === 'units') return `${val.toLocaleString()} u`;
    return `$${val.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const summaryStats = useMemo(() => {
    let totalUnits = 0;
    let totalRevenue = 0;
    let totalProfit = 0;
    let peakValue = 0;
    let peakBucketLabel = '—';
    let activeBuckets = 0;

    for (const b of buckets) {
      totalUnits += b.units;
      totalRevenue += b.revenue;
      totalProfit += b.profit;
      const val =
        metric === 'units' ? b.units : metric === 'revenue' ? b.revenue : b.profit;
      if (val > 0) activeBuckets += 1;
      if (val > peakValue) {
        peakValue = val;
        peakBucketLabel = b.fullRangeLabel;
      }
    }

    const avgPerBucket =
      buckets.length > 0
        ? (metric === 'units'
            ? totalUnits
            : metric === 'revenue'
            ? totalRevenue
            : totalProfit) / buckets.length
        : 0;

    return {
      totalUnits,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalProfit: Number(totalProfit.toFixed(2)),
      peakValue,
      peakBucketLabel,
      activeBuckets,
      avgPerBucket,
    };
  }, [buckets, metric]);

  const maxChartVal = useMemo(() => {
    let max = 0;
    for (const b of buckets) {
      const v = Math.max(0, getMetricValue(b));
      if (v > max) max = v;
    }
    return max > 0 ? max : 1;
  }, [buckets, metric]);

  const activeBucket =
    selectedBucketIdx !== null && buckets[selectedBucketIdx]
      ? buckets[selectedBucketIdx]
      : buckets[buckets.length - 1] || null;

  const handleQueueForReorder = () => {
    soundFx.playCountConfirmed();
    const pack = item.unitsPerCase && item.unitsPerCase > 1 ? Math.round(item.unitsPerCase) : 1;
    const baseSuggested = Math.max(
      pack,
      item.minStock || 0,
      Math.ceil((item.avgDailySales || 1) * 7)
    );
    const suggestedQty =
      pack > 1 ? Math.max(pack, Math.ceil(baseSuggested / pack) * pack) : baseSuggested;
    queueItemsToScanToOrder([
      {
        item,
        orderQty: suggestedQty,
      },
    ]);
    setQueuedFeedback(true);
    window.setTimeout(() => setQueuedFeedback(false), 2500);
  };

  const timeframeTitle =
    timeframe === 'day'
      ? 'Last 30 Days (Daily)'
      : timeframe === 'week'
      ? 'Last 12 Weeks (Weekly)'
      : timeframe === 'month'
      ? 'Last 12 Months (Monthly)'
      : 'Last 5 Years (Yearly)';

  const metricBarColor =
    metric === 'units'
      ? 'bg-emerald-500 hover:bg-emerald-400'
      : metric === 'revenue'
      ? 'bg-sky-500 hover:bg-sky-400'
      : 'bg-amber-500 hover:bg-amber-400';

  const metricSelectedBarColor =
    metric === 'units'
      ? 'bg-emerald-300 ring-2 ring-emerald-400/60'
      : metric === 'revenue'
      ? 'bg-sky-300 ring-2 ring-sky-400/60'
      : 'bg-amber-300 ring-2 ring-amber-400/60';

  const metricAccentText =
    metric === 'units'
      ? 'text-emerald-400'
      : metric === 'revenue'
      ? 'text-sky-400'
      : 'text-amber-400';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-auto mx-auto w-full max-w-3xl max-h-[calc(100dvh-1.5rem)] overflow-y-auto bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-2xl space-y-5"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 text-xs font-mono text-emerald-400 font-bold">
              <BarChart3 className="w-4 h-4 shrink-0" />
              <span>Product Sales Graph &amp; Velocity</span>
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-white leading-snug break-words">
              {toTitleCase(item.name)}
            </h3>
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-400">
              <span>
                SKU: <strong className="text-amber-400">{item.sku}</strong>
              </span>
              {item.vendorSku && (
                <>
                  <span>·</span>
                  <span>
                    Vendor SKU: <strong className="text-slate-200">{item.vendorSku}</strong>
                  </span>
                </>
              )}
              {item.category && (
                <>
                  <span>·</span>
                  <span className="text-slate-300">{item.category}</span>
                </>
              )}
              <span>·</span>
              <span>
                Book Qty:{' '}
                <strong className="text-white tabular-nums">
                  {item.expectedQty} {item.unit || 'ea'}
                </strong>
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              onClose();
            }}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer shrink-0"
            aria-label="Close sales graph"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls Bar: Timeframe Tabs + Metric Toggle */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Timeframe Selector */}
          <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-xl overflow-x-auto">
            {(
              [
                { id: 'day', label: 'Daily' },
                { id: 'week', label: 'Weekly' },
                { id: 'month', label: 'Monthly' },
                { id: 'year', label: 'Yearly' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setTimeframe(tab.id);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  timeframe === tab.id
                    ? 'bg-emerald-500 text-slate-950 shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Metric Selector */}
          <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-xl overflow-x-auto">
            {(
              [
                { id: 'units', label: 'Units Sold' },
                { id: 'revenue', label: 'Revenue ($)' },
                { id: 'profit', label: 'Profit ($)' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setMetric(m.id);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  metric === m.id
                    ? m.id === 'units'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : m.id === 'revenue'
                      ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                      : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'text-slate-400 hover:text-white border border-transparent'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Period Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[11px] text-slate-400 block">Period Units Sold</span>
            <span className="font-mono font-extrabold text-base text-emerald-400 tabular-nums mt-0.5 block">
              {summaryStats.totalUnits.toLocaleString()} {item.unit || 'ea'}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[11px] text-slate-400 block">Period Revenue</span>
            <span className="font-mono font-extrabold text-base text-sky-400 tabular-nums mt-0.5 block">
              $
              {summaryStats.totalRevenue.toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[11px] text-slate-400 block">Estimated Profit</span>
            <span className="font-mono font-extrabold text-base text-amber-400 tabular-nums mt-0.5 block">
              $
              {summaryStats.totalProfit.toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[11px] text-slate-400 block">Daily Velocity</span>
            <span className="font-mono font-extrabold text-base text-white tabular-nums mt-0.5 block">
              {(item.avgDailySales ?? Number((summaryStats.totalUnits / 30).toFixed(2))).toFixed(2)}{' '}
              / day
            </span>
          </div>
        </div>

        {/* Interactive Bar Chart Canvas */}
        <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2 text-xs text-slate-300 font-semibold">
              <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>{timeframeTitle}</span>
              <span className="text-slate-600">·</span>
              <span className={`font-mono font-bold ${metricAccentText}`}>
                Peak: {formatMetricValue(summaryStats.peakValue)}
              </span>
            </div>

            {activeBucket && (
              <div className="text-xs font-mono text-slate-300 tabular-nums">
                <span className="text-slate-400">{activeBucket.fullRangeLabel}: </span>
                <strong className="text-white">{activeBucket.units} sold</strong>
                <span className="text-slate-500"> · </span>
                <span className="text-sky-300">${activeBucket.revenue.toFixed(2)} rev</span>
                <span className="text-slate-500"> · </span>
                <span className="text-amber-300">${activeBucket.profit.toFixed(2)} profit</span>
              </div>
            )}
          </div>

          {itemSalesRecords.length === 0 &&
          !(item.totalUnitsSoldTracked && item.totalUnitsSoldTracked > 0) ? (
            <div className="py-10 text-center space-y-3">
              <BarChart3 className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-slate-300">
                  No sales history recorded for this item yet
                </p>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  Import updated inventory quantities to automatically track daily, weekly,
                  monthly, and yearly sales trends for this SKU.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2 pt-2">
              {/* Bar Graph Area */}
              <div className="h-48 sm:h-56 flex items-end gap-1 sm:gap-1.5 pt-6 pb-1 px-1 border-b border-slate-800 relative">
                {buckets.map((b, idx) => {
                  const val = Math.max(0, getMetricValue(b));
                  const heightPct =
                    val > 0 ? Math.max(6, Math.round((val / maxChartVal) * 100)) : 2;
                  const isSelected =
                    selectedBucketIdx === idx ||
                    (selectedBucketIdx === null && idx === buckets.length - 1);

                  return (
                    <button
                      key={b.key}
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSelectedBucketIdx(idx);
                      }}
                      onMouseEnter={() => setSelectedBucketIdx(idx)}
                      title={`${b.fullRangeLabel}: ${b.units} sold · $${b.revenue.toFixed(
                        2
                      )} revenue · $${b.profit.toFixed(2)} profit`}
                      className="flex-1 h-full flex flex-col justify-end items-center group cursor-pointer focus:outline-none"
                    >
                      {/* Value label above bar when non-zero and selected or few bars */}
                      <span
                        className={`text-[9px] font-mono tabular-nums mb-1 transition-opacity whitespace-nowrap ${
                          val > 0 && (isSelected || buckets.length <= 12)
                            ? 'opacity-100 text-slate-200 font-bold'
                            : 'opacity-0 group-hover:opacity-100 text-slate-400'
                        }`}
                      >
                        {val > 0
                          ? metric === 'units'
                            ? val
                            : `$${Math.round(val)}`
                          : ''}
                      </span>

                      <div
                        style={{ height: `${heightPct}%` }}
                        className={`w-full max-w-[36px] rounded-t-md transition-all ${
                          val === 0
                            ? 'bg-slate-800/70 group-hover:bg-slate-700'
                            : isSelected
                            ? metricSelectedBarColor
                            : metricBarColor
                        }`}
                      />
                    </button>
                  );
                })}
              </div>

              {/* X-Axis Labels */}
              <div className="flex items-center justify-between gap-1 px-1 text-[10px] font-mono text-slate-400 tabular-nums">
                {buckets.map((b, idx) => {
                  const showLabel =
                    buckets.length <= 12 ||
                    idx === 0 ||
                    idx === buckets.length - 1 ||
                    idx % 5 === 0;
                  return (
                    <div key={b.key} className="flex-1 text-center truncate">
                      {showLabel ? b.shortLabel : ''}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Recent Item Sales Records */}
        {itemSalesRecords.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
              <span>Recent Recorded Sales ({itemSalesRecords.length} events)</span>
              <span>All-Time Tracked: {item.totalUnitsSoldTracked ?? summaryStats.totalUnits} u</span>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl divide-y divide-slate-800/80 max-h-40 overflow-y-auto text-xs font-mono">
              {itemSalesRecords.slice(0, 10).map((rec) => {
                const uPrice = rec.unitPrice ?? item.sellingPrice ?? 0;
                const rev =
                  rec.totalRevenue !== undefined
                    ? rec.totalRevenue
                    : Number((rec.qtySold * uPrice).toFixed(2));
                return (
                  <div
                    key={rec.id}
                    className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 text-slate-300">
                      <span className="text-slate-400 tabular-nums">
                        {new Date(rec.parsedMs).toLocaleDateString([], {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className="text-[11px] text-slate-400">
                        {rec.sourceFileName || 'Import Quantity Sync'}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 tabular-nums">
                      <span className="font-bold text-emerald-400">+{rec.qtySold} sold</span>
                      <span className="text-sky-300">${rev.toFixed(2)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Modal Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleQueueForReorder}
              className="px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-bold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {queuedFeedback ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Added to Order Queue</span>
                </>
              ) : (
                <>
                  <ShoppingCart className="w-3.5 h-3.5 text-amber-400" />
                  <span>Queue for Reorder</span>
                </>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {onEditProduct && (
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  onClose();
                  onEditProduct(item);
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Pencil className="w-3.5 h-3.5 text-amber-400" />
                <span>Edit Product</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onClose();
              }}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
