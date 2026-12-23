import React, { useState, useMemo } from 'react';
import {
  Gauge,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  CheckCircle2,
  Search,
  ShoppingCart,
  Download,
  Pencil,
  Scan,
  ArrowRight,
  Package,
  DollarSign,
  Clock,
} from 'lucide-react';
import { InventoryItem, MicroBizSaleRecord } from '../types/inventory';
import {
  buildPosBarcodeMatcher,
  queueItemsToScanToOrder,
} from '../services/localProductDb';
import { downloadCsvFile } from '../utils/csvParser';
import { getEffectiveBrandPrefix } from '../utils/branding';
import { soundFx } from '../utils/audio';
import { loadManagedVendors, resolveVendorDisplayName } from '../utils/categories';
import { getSaleRecordEffectiveTimeBounds } from '../utils/dbfParser';
import { ScannerKeyboardButton } from './BluetoothSoftKeyboard';
import { normalizeSearchQuery, matchesSearch } from '../utils/textUtils';

export type HealthSegmentFilter =
  | 'all'
  | 'fast_moving'
  | 'slow_moving'
  | 'out_of_stock'
  | 'steady';

export interface InventoryHealthItemRow {
  item: InventoryItem;
  sku: string;
  vendorSku?: string;
  name: string;
  category: string;
  vendor: string;
  location?: string;
  currentStock: number;
  minStock: number;
  unitCost: number;
  sellingPrice: number;
  tiedUpCost: number;
  unitsSoldInWindow: number;
  revenueInWindow: number;
  dailyVelocity: number;
  daysOfSupply: number | null;
  daysSinceLastSale: number | null;
  segment: 'fast_moving' | 'slow_moving' | 'out_of_stock' | 'steady';
  isHighDemandStockout: boolean;
  isFastLowStockRisk: boolean;
  recommendedOrderQty: number;
}

export interface InventoryHealthSummary {
  totalSkus: number;
  fastMovingCount: number;
  slowMovingCount: number;
  outOfStockCount: number;
  steadyCount: number;
  fastMovingPct: number;
  slowMovingPct: number;
  outOfStockPct: number;
  steadyPct: number;
  healthScore: number;
  healthLabel: 'Optimal' | 'Good' | 'Needs Attention' | 'Critical';
  fastUnitsSold: number;
  fastRevenue: number;
  fastLowStockRiskCount: number;
  slowTiedUpCost: number;
  slowIdleUnits: number;
  highDemandStockoutCount: number;
  totalTiedUpCost: number;
  rows: InventoryHealthItemRow[];
}

export function computeInventoryHealth(
  catalogItems: InventoryItem[],
  salesRecords: MicroBizSaleRecord[],
  lookbackDays: number = 30
): InventoryHealthSummary {
  const nowMs = Date.now();
  const cutoffMs = nowMs - lookbackDays * 86_400_000;
  const managedVendors = loadManagedVendors();
  const rawMatcher = buildPosBarcodeMatcher(catalogItems);
  const matcherCache = new Map<string, InventoryItem | undefined>();

  const matchCached = (
    rawSku: string,
    rawVendorSku: string,
    rawName: string
  ): InventoryItem | undefined => {
    const cacheKey = `${rawSku}\0${rawVendorSku}\0${rawName}`;
    if (matcherCache.has(cacheKey)) return matcherCache.get(cacheKey);
    let matched = rawMatcher(rawSku, rawName).item;
    if (!matched && rawVendorSku) {
      matched = rawMatcher(rawVendorSku, rawName).item;
    }
    matcherCache.set(cacheKey, matched);
    return matched;
  };

  const unitsBySku = new Map<string, number>();
  const revenueBySku = new Map<string, number>();
  const latestSaleMsBySku = new Map<string, number>();

  for (const rec of salesRecords) {
    const qty = Number(rec.qtySold || 0);
    if (qty <= 0) continue;
    const rawSku = (rec.sku || '').trim();
    const rawVendorSku = (rec.vendorSku || '').trim();
    const rawName = rec.itemName || '';
    const matched = matchCached(rawSku, rawVendorSku, rawName);
    const key = (matched ? matched.sku : rawSku).trim().toLowerCase();
    if (!key) continue;

    const bounds = getSaleRecordEffectiveTimeBounds(rec.timestamp);
    if (bounds.valid) {
      const saleMs = bounds.soldMs;
      const prevLatest = latestSaleMsBySku.get(key);
      if (prevLatest === undefined || saleMs > prevLatest) {
        latestSaleMsBySku.set(key, saleMs);
      }
      if (bounds.endOfDayMs >= cutoffMs) {
        unitsBySku.set(key, (unitsBySku.get(key) || 0) + qty);
        const unitPrice = Number(rec.unitPrice || matched?.sellingPrice || 0);
        const lineTotal =
          rec.totalRevenue !== undefined && Number(rec.totalRevenue) > 0
            ? Number(rec.totalRevenue)
            : qty * unitPrice;
        revenueBySku.set(key, (revenueBySku.get(key) || 0) + lineTotal);
      }
    }
  }

  // First pass: collect velocity distribution across active items
  const preliminaryVelocities: number[] = [];
  for (const item of catalogItems) {
    const key = (item.sku || '').trim().toLowerCase();
    if (!key) continue;
    let windowUnits = unitsBySku.get(key) || 0;
    if (windowUnits === 0 && lookbackDays <= 30 && (item.unitsSoldMtd || 0) > 0) {
      windowUnits = item.unitsSoldMtd || 0;
    }
    if (windowUnits > 0) {
      preliminaryVelocities.push(windowUnits / Math.max(1, lookbackDays));
    }
  }

  preliminaryVelocities.sort((a, b) => b - a);
  // Fast-moving threshold: top 30% of selling items or >= 0.25 units/day (7.5 units/30d), minimum 3 units in window
  const top30Idx = Math.max(0, Math.floor(preliminaryVelocities.length * 0.3) - 1);
  const dynamicFastVelocityCutoff =
    preliminaryVelocities.length >= 4
      ? Math.max(0.1, preliminaryVelocities[top30Idx])
      : 0.15;

  const rows: InventoryHealthItemRow[] = [];
  let fastMovingCount = 0;
  let slowMovingCount = 0;
  let outOfStockCount = 0;
  let steadyCount = 0;

  let fastUnitsSold = 0;
  let fastRevenue = 0;
  let fastLowStockRiskCount = 0;
  let slowTiedUpCost = 0;
  let slowIdleUnits = 0;
  let highDemandStockoutCount = 0;
  let totalTiedUpCost = 0;

  for (const item of catalogItems) {
    const key = (item.sku || '').trim().toLowerCase();
    if (!key) continue;

    const hasBeenCounted = item.countedQty > 0 || Boolean(item.lastScannedAt);
    const currentStock = hasBeenCounted
      ? Math.max(0, item.countedQty)
      : Math.max(0, item.expectedQty || 0);
    const minStock = Math.max(0, item.minStock || 0);
    const unitCost = Math.max(0, item.cost || 0);
    const sellingPrice = Math.max(0, item.sellingPrice || 0);
    const tiedUpCost = currentStock * unitCost;
    totalTiedUpCost += tiedUpCost;

    let unitsSoldInWindow = unitsBySku.get(key) || 0;
    let revenueInWindow = revenueBySku.get(key) || 0;
    if (unitsSoldInWindow === 0 && lookbackDays <= 30 && (item.unitsSoldMtd || 0) > 0) {
      unitsSoldInWindow = item.unitsSoldMtd || 0;
      revenueInWindow = unitsSoldInWindow * sellingPrice;
    }

    const dailyVelocity = unitsSoldInWindow / Math.max(1, lookbackDays);
    const daysOfSupply =
      dailyVelocity > 0 ? Math.round(currentStock / dailyVelocity) : null;

    const itemLastSoldBounds = item.lastSoldAt
      ? getSaleRecordEffectiveTimeBounds(item.lastSoldAt)
      : null;
    const itemLastSoldMs =
      itemLastSoldBounds && itemLastSoldBounds.valid ? itemLastSoldBounds.soldMs : NaN;
    const mapLastSoldMs = latestSaleMsBySku.get(key);
    const effectiveLastSaleMs =
      !Number.isNaN(itemLastSoldMs) &&
      (mapLastSoldMs === undefined || itemLastSoldMs > mapLastSoldMs)
        ? itemLastSoldMs
        : mapLastSoldMs ?? null;

    const daysSinceLastSale =
      effectiveLastSaleMs !== null
        ? Math.max(0, Math.floor((nowMs - effectiveLastSaleMs) / 86_400_000))
        : null;

    const isFastVelocity =
      unitsSoldInWindow >= 3 && dailyVelocity >= dynamicFastVelocityCutoff;

    let segment: 'fast_moving' | 'slow_moving' | 'out_of_stock' | 'steady';
    let isHighDemandStockout = false;
    let isFastLowStockRisk = false;

    if (currentStock <= 0) {
      segment = 'out_of_stock';
      outOfStockCount++;
      if (unitsSoldInWindow > 0 || (item.unitsSoldYtd || 0) > 0 || effectiveLastSaleMs !== null) {
        isHighDemandStockout = true;
        highDemandStockoutCount++;
      }
    } else if (isFastVelocity) {
      segment = 'fast_moving';
      fastMovingCount++;
      fastUnitsSold += unitsSoldInWindow;
      fastRevenue += revenueInWindow;
      if (
        (minStock > 0 && currentStock <= minStock) ||
        (daysOfSupply !== null && daysOfSupply <= 10)
      ) {
        isFastLowStockRisk = true;
        fastLowStockRiskCount++;
      }
    } else if (
      unitsSoldInWindow === 0 &&
      (daysSinceLastSale === null || daysSinceLastSale >= lookbackDays)
    ) {
      segment = 'slow_moving';
      slowMovingCount++;
      slowTiedUpCost += tiedUpCost;
      slowIdleUnits += currentStock;
    } else {
      segment = 'steady';
      steadyCount++;
    }

    const targetDaysCover = 21;
    const rawTargetQty = Math.max(
      minStock > 0 ? minStock * 2 : 6,
      Math.ceil(dailyVelocity * targetDaysCover)
    );
    const recommendedOrderQty = Math.max(1, rawTargetQty - currentStock);

    rows.push({
      item,
      sku: item.sku,
      vendorSku: item.vendorSku,
      name: item.name,
      category: (item.category || 'Uncategorized').trim() || 'Uncategorized',
      vendor: resolveVendorDisplayName(item.vendor, managedVendors) || 'Unassigned',
      location: item.location,
      currentStock,
      minStock,
      unitCost,
      sellingPrice,
      tiedUpCost,
      unitsSoldInWindow,
      revenueInWindow,
      dailyVelocity,
      daysOfSupply,
      daysSinceLastSale,
      segment,
      isHighDemandStockout,
      isFastLowStockRisk,
      recommendedOrderQty,
    });
  }

  const totalSkus = rows.length;
  const fastMovingPct = totalSkus > 0 ? Math.round((fastMovingCount / totalSkus) * 100) : 0;
  const slowMovingPct = totalSkus > 0 ? Math.round((slowMovingCount / totalSkus) * 100) : 0;
  const outOfStockPct = totalSkus > 0 ? Math.round((outOfStockCount / totalSkus) * 100) : 0;
  const steadyPct =
    totalSkus > 0
      ? Math.max(0, 100 - fastMovingPct - slowMovingPct - outOfStockPct)
      : 0;

  // Objective Inventory Health Score (0 - 100):
  // Penalizes out-of-stock rate (especially high-demand stockouts) and slow-moving excess, rewards active fast + steady availability
  const availabilityRatio = totalSkus > 0 ? (totalSkus - outOfStockCount) / totalSkus : 1;
  const activeTurnoverRatio =
    totalSkus > 0 ? (fastMovingCount + steadyCount) / Math.max(1, totalSkus - outOfStockCount) : 0.75;
  const stockoutPenalty =
    totalSkus > 0 ? Math.min(35, Math.round((outOfStockCount / totalSkus) * 60)) : 0;
  const slowPenalty =
    totalSkus > 0 ? Math.min(30, Math.round((slowMovingCount / totalSkus) * 35)) : 0;

  const rawScore = Math.round(
    availabilityRatio * 65 + activeTurnoverRatio * 35 - stockoutPenalty * 0.35 - slowPenalty * 0.35
  );
  const healthScore = totalSkus === 0 ? 100 : Math.max(12, Math.min(100, rawScore));

  const healthLabel: InventoryHealthSummary['healthLabel'] =
    healthScore >= 82
      ? 'Optimal'
      : healthScore >= 65
      ? 'Good'
      : healthScore >= 45
      ? 'Needs Attention'
      : 'Critical';

  return {
    totalSkus,
    fastMovingCount,
    slowMovingCount,
    outOfStockCount,
    steadyCount,
    fastMovingPct,
    slowMovingPct,
    outOfStockPct,
    steadyPct,
    healthScore,
    healthLabel,
    fastUnitsSold,
    fastRevenue,
    fastLowStockRiskCount,
    slowTiedUpCost,
    slowIdleUnits,
    highDemandStockoutCount,
    totalTiedUpCost,
    rows,
  };
}

interface SemiCircularGaugeProps {
  percentage: number;
  accentColor: string;
  trackColor?: string;
  size?: number;
  centerPrimaryText: string;
  centerSecondaryText: string;
}

function SemiCircularGauge({
  percentage,
  accentColor,
  trackColor = '#1e293b',
  size = 168,
  centerPrimaryText,
  centerSecondaryText,
}: SemiCircularGaugeProps) {
  const clamped = Math.max(0, Math.min(100, percentage));
  const strokeWidth = 13;
  const radius = (size - strokeWidth * 2) / 2;
  const centerX = size / 2;
  const centerY = size / 2 + 8;
  const circumference = Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);

  // Needle angle: -90deg (left, 0%) to +90deg (right, 100%)
  const angleDeg = -90 + (clamped / 100) * 180;
  const angleRad = ((angleDeg - 90) * Math.PI) / 180;
  const needleLength = radius - 14;
  const needleTipX = centerX + needleLength * Math.cos(angleRad);
  const needleTipY = centerY + needleLength * Math.sin(angleRad);

  return (
    <div className="relative flex flex-col items-center justify-center select-none">
      <svg
        width={size}
        height={Math.round(size * 0.62)}
        viewBox={`0 0 ${size} ${Math.round(size * 0.64)}`}
        className="overflow-visible"
        aria-hidden="true"
      >
        {/* Background semi-circle track */}
        <path
          d={`M ${centerX - radius} ${centerY} A ${radius} ${radius} 0 0 1 ${centerX + radius} ${centerY}`}
          fill="none"
          stroke={trackColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
        />

        {/* Tick marks at 0%, 25%, 50%, 75%, 100% */}
        {[0, 0.25, 0.5, 0.75, 1].map((step) => {
          const tickAngle = Math.PI * (1 - step);
          const innerR = radius + strokeWidth / 2 + 3;
          const outerR = radius + strokeWidth / 2 + 7;
          const x1 = centerX + innerR * Math.cos(tickAngle);
          const y1 = centerY - innerR * Math.sin(tickAngle);
          const x2 = centerX + outerR * Math.cos(tickAngle);
          const y2 = centerY - outerR * Math.sin(tickAngle);
          return (
            <line
              key={step}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke="#475569"
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          );
        })}

        {/* Active value arc */}
        <path
          d={`M ${centerX - radius} ${centerY} A ${radius} ${radius} 0 0 1 ${centerX + radius} ${centerY}`}
          fill="none"
          stroke={accentColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{
            transition: 'stroke-dashoffset 300ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        />

        {/* Gauge needle */}
        <line
          x1={centerX}
          y1={centerY}
          x2={needleTipX}
          y2={needleTipY}
          stroke={accentColor}
          strokeWidth={2.5}
          strokeLinecap="round"
        />
        <circle cx={centerX} cy={centerY} r={4.5} fill={accentColor} />
        <circle cx={centerX} cy={centerY} r={2} fill="#0f172a" />
      </svg>

      <div className="mt-1 text-center">
        <div className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-white leading-none">
          {centerPrimaryText}
        </div>
        <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-1">
          {centerSecondaryText}
        </div>
      </div>
    </div>
  );
}

interface InventoryHealthCompactStripProps {
  summary: InventoryHealthSummary;
  onOpenFullDashboard: (initialSegment?: HealthSegmentFilter) => void;
}

export function InventoryHealthCompactStrip({
  summary,
  onOpenFullDashboard,
}: InventoryHealthCompactStripProps) {
  const scoreColor =
    summary.healthScore >= 82
      ? 'text-emerald-400'
      : summary.healthScore >= 65
      ? 'text-sky-400'
      : summary.healthScore >= 45
      ? 'text-amber-400'
      : 'text-rose-400';

  return (
    <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-800">
        <div className="flex items-center gap-2.5">
          <Gauge className="w-5 h-5 text-emerald-400 shrink-0" />
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-sm sm:text-base font-extrabold text-white tracking-tight">
                Inventory Health Gauges
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                Score:{' '}
                <strong className={scoreColor}>{summary.healthScore}/100</strong> ·{' '}
                {summary.healthLabel}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Live 30-day velocity, stagnant capital, and stockout distribution across{' '}
              <span className="font-mono tabular-nums text-slate-200 font-semibold">
                {summary.totalSkus}
              </span>{' '}
              catalog SKUs. Tap any gauge to inspect items.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            soundFx.playKeyClick();
            onOpenFullDashboard('all');
          }}
          className="px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-sky-300 flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0 whitespace-nowrap"
        >
          <span>Open Health Dashboard</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 3 Visual Gauges Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        {/* 1. Fast-Moving Gauge */}
        <button
          type="button"
          onClick={() => {
            soundFx.playKeyClick();
            onOpenFullDashboard('fast_moving');
          }}
          className="group bg-slate-950/90 hover:bg-slate-950 border border-slate-800 hover:border-emerald-500/50 rounded-xl p-3.5 flex flex-col items-center text-center transition-colors cursor-pointer"
        >
          <div className="w-full flex items-center justify-between text-xs font-bold text-emerald-400 mb-1">
            <span className="flex items-center gap-1.5">
              <TrendingUp className="w-3.5 h-3.5 shrink-0" />
              <span>Fast-Moving</span>
            </span>
            <span className="font-mono tabular-nums text-slate-400 group-hover:text-emerald-300">
              {summary.fastMovingCount} SKUs
            </span>
          </div>
          <SemiCircularGauge
            percentage={summary.fastMovingPct}
            accentColor="#10b981"
            size={146}
            centerPrimaryText={`${summary.fastMovingPct}%`}
            centerSecondaryText={`${summary.fastUnitsSold.toLocaleString()} units sold (30d)`}
          />
          <div className="w-full mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
            <span>Rev: ${summary.fastRevenue.toFixed(0)}</span>
            <span
              className={
                summary.fastLowStockRiskCount > 0 ? 'text-amber-400 font-bold' : 'text-slate-400'
              }
            >
              {summary.fastLowStockRiskCount} low-stock risk
            </span>
          </div>
        </button>

        {/* 2. Slow-Moving Gauge */}
        <button
          type="button"
          onClick={() => {
            soundFx.playKeyClick();
            onOpenFullDashboard('slow_moving');
          }}
          className="group bg-slate-950/90 hover:bg-slate-950 border border-slate-800 hover:border-amber-500/50 rounded-xl p-3.5 flex flex-col items-center text-center transition-colors cursor-pointer"
        >
          <div className="w-full flex items-center justify-between text-xs font-bold text-amber-400 mb-1">
            <span className="flex items-center gap-1.5">
              <TrendingDown className="w-3.5 h-3.5 shrink-0" />
              <span>Slow-Moving</span>
            </span>
            <span className="font-mono tabular-nums text-slate-400 group-hover:text-amber-300">
              {summary.slowMovingCount} SKUs
            </span>
          </div>
          <SemiCircularGauge
            percentage={summary.slowMovingPct}
            accentColor="#f59e0b"
            size={146}
            centerPrimaryText={`${summary.slowMovingPct}%`}
            centerSecondaryText={`${summary.slowIdleUnits.toLocaleString()} idle units`}
          />
          <div className="w-full mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
            <span>Tied Cost: ${summary.slowTiedUpCost.toFixed(0)}</span>
            <span>0 sales in 30d</span>
          </div>
        </button>

        {/* 3. Out-of-Stock Gauge */}
        <button
          type="button"
          onClick={() => {
            soundFx.playKeyClick();
            onOpenFullDashboard('out_of_stock');
          }}
          className="group bg-slate-950/90 hover:bg-slate-950 border border-slate-800 hover:border-rose-500/50 rounded-xl p-3.5 flex flex-col items-center text-center transition-colors cursor-pointer"
        >
          <div className="w-full flex items-center justify-between text-xs font-bold text-rose-400 mb-1">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Out-of-Stock</span>
            </span>
            <span className="font-mono tabular-nums text-slate-400 group-hover:text-rose-300">
              {summary.outOfStockCount} SKUs
            </span>
          </div>
          <SemiCircularGauge
            percentage={summary.outOfStockPct}
            accentColor="#f43f5e"
            size={146}
            centerPrimaryText={`${summary.outOfStockPct}%`}
            centerSecondaryText={`${summary.outOfStockCount} zero-stock SKUs`}
          />
          <div className="w-full mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
            <span
              className={
                summary.highDemandStockoutCount > 0 ? 'text-rose-400 font-bold' : 'text-slate-400'
              }
            >
              {summary.highDemandStockoutCount} active-demand OOS
            </span>
            <span>0 on-hand</span>
          </div>
        </button>
      </div>
    </section>
  );
}

interface InventoryHealthDashboardProps {
  items: InventoryItem[];
  salesRecords: MicroBizSaleRecord[];
  initialSegment?: HealthSegmentFilter;
  onOpenCountScreen: (item?: InventoryItem) => void;
  onEditProductModal: (item: InventoryItem) => void;
  onOpenScanToOrder?: () => void;
}

export function InventoryHealthDashboard({
  items,
  salesRecords,
  initialSegment = 'all',
  onOpenCountScreen,
  onEditProductModal,
  onOpenScanToOrder,
}: InventoryHealthDashboardProps) {
  const [lookbackDays, setLookbackDays] = useState<14 | 30 | 60 | 90>(30);
  const [segmentFilter, setSegmentFilter] = useState<HealthSegmentFilter>(initialSegment);
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const healthSummary = useMemo(
    () => computeInventoryHealth(items, salesRecords, lookbackDays),
    [items, salesRecords, lookbackDays]
  );

  const availableCategories = useMemo(() => {
    const set = new Set<string>();
    healthSummary.rows.forEach((r) => {
      if (r.category) set.add(r.category);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [healthSummary.rows]);

  const filteredRows = useMemo(() => {
    const q = normalizeSearchQuery(searchQuery);
    const list = healthSummary.rows.filter((row) => {
      if (segmentFilter !== 'all' && row.segment !== segmentFilter) return false;
      if (categoryFilter !== 'ALL' && row.category !== categoryFilter) return false;
      if (q) {
        const matchSku = matchesSearch(row.sku, q);
        const matchVSku = matchesSearch(row.vendorSku, q);
        const matchName = matchesSearch(row.name, q);
        const matchCat = matchesSearch(row.category, q);
        const matchVen = matchesSearch(row.vendor, q);
        const matchLoc = matchesSearch(row.location, q);
        return matchSku || matchVSku || matchName || matchCat || matchVen || matchLoc;
      }
      return true;
    });

    list.sort((a, b) => {
      if (segmentFilter === 'fast_moving') {
        if (b.unitsSoldInWindow !== a.unitsSoldInWindow) {
          return b.unitsSoldInWindow - a.unitsSoldInWindow;
        }
        return b.revenueInWindow - a.revenueInWindow;
      }
      if (segmentFilter === 'slow_moving') {
        if (b.tiedUpCost !== a.tiedUpCost) return b.tiedUpCost - a.tiedUpCost;
        return b.currentStock - a.currentStock;
      }
      if (segmentFilter === 'out_of_stock') {
        if (a.isHighDemandStockout !== b.isHighDemandStockout) {
          return a.isHighDemandStockout ? -1 : 1;
        }
        return b.unitsSoldInWindow - a.unitsSoldInWindow;
      }
      // Default sort: high-demand OOS first, then fast-moving by units sold, then slow-moving by tied cost
      const rankSeg = (s: InventoryHealthItemRow) => {
        if (s.segment === 'out_of_stock' && s.isHighDemandStockout) return 0;
        if (s.segment === 'fast_moving') return 1;
        if (s.segment === 'out_of_stock') return 2;
        if (s.segment === 'slow_moving') return 3;
        return 4;
      };
      const diff = rankSeg(a) - rankSeg(b);
      if (diff !== 0) return diff;
      if (b.unitsSoldInWindow !== a.unitsSoldInWindow) {
        return b.unitsSoldInWindow - a.unitsSoldInWindow;
      }
      return b.tiedUpCost - a.tiedUpCost;
    });

    return list;
  }, [healthSummary.rows, segmentFilter, categoryFilter, searchQuery]);

  const handleQueueItemsToOrder = (targetRows: InventoryHealthItemRow[], label: string) => {
    soundFx.playKeyClick();
    if (targetRows.length === 0) {
      showToast(`No ${label} items to queue.`);
      return;
    }
    const payload = targetRows.map((r) => ({
      item: r.item,
      orderQty: r.recommendedOrderQty,
    }));
    const result = queueItemsToScanToOrder(payload);
    soundFx.playCountConfirmed();
    showToast(
      `Queued ${targetRows.length} ${label} SKU${targetRows.length === 1 ? '' : 's'} (${result.addedCount} added, ${result.updatedCount} updated) to Scan-to-Order.`
    );
  };

  const handleExportCsv = () => {
    soundFx.playKeyClick();
    const headers = [
      'SKU / Barcode',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Vendor',
      'Location',
      'Health Classification',
      'On-Hand Stock',
      'Min Stock',
      `Units Sold (${lookbackDays}d)`,
      'Daily Velocity (Units/Day)',
      'Days of Supply',
      'Unit Cost ($)',
      'Tied-Up Cost ($)',
      `Revenue (${lookbackDays}d $)`,
      'Recommended Order Qty',
    ];

    const segmentText = (seg: InventoryHealthItemRow['segment']) => {
      if (seg === 'fast_moving') return 'FAST-MOVING';
      if (seg === 'slow_moving') return 'SLOW-MOVING';
      if (seg === 'out_of_stock') return 'OUT-OF-STOCK';
      return 'STEADY / HEALTHY';
    };

    const csvRows = filteredRows.map((r) => [
      `"${r.sku.replace(/"/g, '""')}"`,
      `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
      `"${r.name.replace(/"/g, '""')}"`,
      `"${r.category.replace(/"/g, '""')}"`,
      `"${r.vendor.replace(/"/g, '""')}"`,
      `"${(r.location || '').replace(/"/g, '""')}"`,
      `"${segmentText(r.segment)}"`,
      r.currentStock,
      r.minStock,
      r.unitsSoldInWindow,
      r.dailyVelocity.toFixed(2),
      r.daysOfSupply !== null ? r.daysOfSupply : '—',
      r.unitCost.toFixed(2),
      r.tiedUpCost.toFixed(2),
      r.revenueInWindow.toFixed(2),
      r.recommendedOrderQty,
    ]);

    const csvContent = [headers.join(','), ...csvRows.map((row) => row.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `${getEffectiveBrandPrefix()}_Inventory_Health_${lookbackDays}d_${dateStr}.csv`;
    downloadCsvFile(csvContent, filename);
    showToast(`Exported ${filteredRows.length} SKUs to ${filename}`);
  };

  const urgentReorderCandidates = useMemo(
    () =>
      healthSummary.rows.filter(
        (r) =>
          (r.segment === 'out_of_stock' && r.isHighDemandStockout) ||
          (r.segment === 'fast_moving' && r.isFastLowStockRisk)
      ),
    [healthSummary.rows]
  );

  return (
    <div className="space-y-5">
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-extrabold text-xs shadow-xl flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Top Header & Lookback Window Controls */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3.5 border-b border-slate-800">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <Gauge className="w-5 h-5 text-emerald-400 shrink-0" />
              <h2 className="text-base sm:text-lg font-extrabold text-white tracking-tight">
                Inventory Health &amp; Velocity Gauges
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {healthSummary.totalSkus} Catalog SKUs · ${healthSummary.totalTiedUpCost.toLocaleString(undefined, { maximumFractionDigits: 0 })} Total Stock Cost
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Click any visual gauge below to isolate Fast-Moving, Slow-Moving, or Out-of-Stock products and trigger replenishment actions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Lookback Window Dropdown */}
            <select
              value={lookbackDays}
              onChange={(e) => {
                soundFx.playKeyClick();
                setLookbackDays(Number(e.target.value) as 14 | 30 | 60 | 90);
              }}
              aria-label="Select lookback window"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono font-bold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
            >
              {([14, 30, 60, 90] as const).map((days) => (
                <option key={days} value={days}>
                  {days}d Window
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-sky-400" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {/* 4 Visual Gauges Row: Overall Score + Fast-Moving + Slow-Moving + Out-of-Stock */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {/* 1. Overall Health Index Gauge */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              setSegmentFilter('all');
            }}
            className={`rounded-xl p-4 border text-left flex flex-col justify-between transition-colors cursor-pointer ${
              segmentFilter === 'all'
                ? 'bg-slate-950 border-sky-400'
                : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
            }`}
          >
            <div className="flex items-center justify-between gap-2 w-full mb-1">
              <span className="text-xs font-extrabold text-sky-400 flex items-center gap-1.5">
                <Gauge className="w-4 h-4 shrink-0" />
                <span>Overall Health Score</span>
              </span>
              <span className="text-[11px] font-mono tabular-nums text-slate-400">
                {healthSummary.healthLabel}
              </span>
            </div>

            <div className="my-1 flex justify-center">
              <SemiCircularGauge
                percentage={healthSummary.healthScore}
                accentColor={
                  healthSummary.healthScore >= 82
                    ? '#10b981'
                    : healthSummary.healthScore >= 65
                    ? '#38bdf8'
                    : healthSummary.healthScore >= 45
                    ? '#f59e0b'
                    : '#f43f5e'
                }
                size={156}
                centerPrimaryText={`${healthSummary.healthScore}/100`}
                centerSecondaryText={`${healthSummary.totalSkus - healthSummary.outOfStockCount} in-stock SKUs`}
              />
            </div>

            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
              <span>Steady: {healthSummary.steadyCount} SKUs</span>
              <span>
                In-Stock:{' '}
                {healthSummary.totalSkus > 0
                  ? Math.round(
                      ((healthSummary.totalSkus - healthSummary.outOfStockCount) /
                        healthSummary.totalSkus) *
                        100
                    )
                  : 100}
                %
              </span>
            </div>
          </button>

          {/* 2. Fast-Moving Gauge */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              setSegmentFilter(segmentFilter === 'fast_moving' ? 'all' : 'fast_moving');
            }}
            className={`rounded-xl p-4 border text-left flex flex-col justify-between transition-colors cursor-pointer ${
              segmentFilter === 'fast_moving'
                ? 'bg-slate-950 border-emerald-400'
                : 'bg-slate-950/70 border-slate-800 hover:border-emerald-500/40'
            }`}
          >
            <div className="flex items-center justify-between gap-2 w-full mb-1">
              <span className="text-xs font-extrabold text-emerald-400 flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 shrink-0" />
                <span>Fast-Moving Items</span>
              </span>
              <span className="text-[11px] font-mono tabular-nums text-emerald-300 font-bold">
                {healthSummary.fastMovingCount} SKUs
              </span>
            </div>

            <div className="my-1 flex justify-center">
              <SemiCircularGauge
                percentage={healthSummary.fastMovingPct}
                accentColor="#10b981"
                size={156}
                centerPrimaryText={`${healthSummary.fastMovingPct}%`}
                centerSecondaryText={`${healthSummary.fastUnitsSold.toLocaleString()} units (${lookbackDays}d)`}
              />
            </div>

            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
              <span>Rev: ${healthSummary.fastRevenue.toFixed(0)}</span>
              <span
                className={
                  healthSummary.fastLowStockRiskCount > 0
                    ? 'text-amber-400 font-bold'
                    : 'text-slate-400'
                }
              >
                {healthSummary.fastLowStockRiskCount} low-stock risk
              </span>
            </div>
          </button>

          {/* 3. Slow-Moving Gauge */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              setSegmentFilter(segmentFilter === 'slow_moving' ? 'all' : 'slow_moving');
            }}
            className={`rounded-xl p-4 border text-left flex flex-col justify-between transition-colors cursor-pointer ${
              segmentFilter === 'slow_moving'
                ? 'bg-slate-950 border-amber-400'
                : 'bg-slate-950/70 border-slate-800 hover:border-amber-500/40'
            }`}
          >
            <div className="flex items-center justify-between gap-2 w-full mb-1">
              <span className="text-xs font-extrabold text-amber-400 flex items-center gap-1.5">
                <TrendingDown className="w-4 h-4 shrink-0" />
                <span>Slow-Moving Items</span>
              </span>
              <span className="text-[11px] font-mono tabular-nums text-amber-300 font-bold">
                {healthSummary.slowMovingCount} SKUs
              </span>
            </div>

            <div className="my-1 flex justify-center">
              <SemiCircularGauge
                percentage={healthSummary.slowMovingPct}
                accentColor="#f59e0b"
                size={156}
                centerPrimaryText={`${healthSummary.slowMovingPct}%`}
                centerSecondaryText={`${healthSummary.slowIdleUnits.toLocaleString()} idle units`}
              />
            </div>

            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
              <span className="text-amber-300 font-bold">
                Cost: ${healthSummary.slowTiedUpCost.toFixed(0)}
              </span>
              <span>0 sold in {lookbackDays}d</span>
            </div>
          </button>

          {/* 4. Out-of-Stock Gauge */}
          <button
            type="button"
            onClick={() => {
              soundFx.playKeyClick();
              setSegmentFilter(segmentFilter === 'out_of_stock' ? 'all' : 'out_of_stock');
            }}
            className={`rounded-xl p-4 border text-left flex flex-col justify-between transition-colors cursor-pointer ${
              segmentFilter === 'out_of_stock'
                ? 'bg-slate-950 border-rose-400'
                : 'bg-slate-950/70 border-slate-800 hover:border-rose-500/40'
            }`}
          >
            <div className="flex items-center justify-between gap-2 w-full mb-1">
              <span className="text-xs font-extrabold text-rose-400 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Out-of-Stock Items</span>
              </span>
              <span className="text-[11px] font-mono tabular-nums text-rose-300 font-bold">
                {healthSummary.outOfStockCount} SKUs
              </span>
            </div>

            <div className="my-1 flex justify-center">
              <SemiCircularGauge
                percentage={healthSummary.outOfStockPct}
                accentColor="#f43f5e"
                size={156}
                centerPrimaryText={`${healthSummary.outOfStockPct}%`}
                centerSecondaryText={`${healthSummary.outOfStockCount} zero-stock SKUs`}
              />
            </div>

            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
              <span
                className={
                  healthSummary.highDemandStockoutCount > 0
                    ? 'text-rose-400 font-bold'
                    : 'text-slate-400'
                }
              >
                {healthSummary.highDemandStockoutCount} active-demand OOS
              </span>
              <span>0 on-hand</span>
            </div>
          </button>
        </div>

        {/* Stacked Catalog Health Distribution Bar */}
        <div className="space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-300">Catalog Health Distribution</span>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
              <span className="text-emerald-400">
                Fast-Moving: {healthSummary.fastMovingCount} ({healthSummary.fastMovingPct}%)
              </span>
              <span>·</span>
              <span className="text-sky-400">
                Steady: {healthSummary.steadyCount} ({healthSummary.steadyPct}%)
              </span>
              <span>·</span>
              <span className="text-amber-400">
                Slow-Moving: {healthSummary.slowMovingCount} ({healthSummary.slowMovingPct}%)
              </span>
              <span>·</span>
              <span className="text-rose-400">
                Out-of-Stock: {healthSummary.outOfStockCount} ({healthSummary.outOfStockPct}%)
              </span>
            </div>
          </div>

          <div className="h-3 w-full rounded-full bg-slate-950 border border-slate-800 overflow-hidden flex">
            {healthSummary.fastMovingPct > 0 && (
              <div
                style={{ width: `${healthSummary.fastMovingPct}%` }}
                className="bg-emerald-500 h-full"
                title={`Fast-Moving: ${healthSummary.fastMovingPct}%`}
              />
            )}
            {healthSummary.steadyPct > 0 && (
              <div
                style={{ width: `${healthSummary.steadyPct}%` }}
                className="bg-sky-500 h-full"
                title={`Steady: ${healthSummary.steadyPct}%`}
              />
            )}
            {healthSummary.slowMovingPct > 0 && (
              <div
                style={{ width: `${healthSummary.slowMovingPct}%` }}
                className="bg-amber-500 h-full"
                title={`Slow-Moving: ${healthSummary.slowMovingPct}%`}
              />
            )}
            {healthSummary.outOfStockPct > 0 && (
              <div
                style={{ width: `${healthSummary.outOfStockPct}%` }}
                className="bg-rose-500 h-full"
                title={`Out-of-Stock: ${healthSummary.outOfStockPct}%`}
              />
            )}
          </div>
        </div>

        {/* Quick Replenishment Action Bar when stockouts or fast low-stock risks exist */}
        {urgentReorderCandidates.length > 0 && (
          <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-300">
              <strong className="text-white font-mono tabular-nums">
                {urgentReorderCandidates.length} Priority Replenishment SKU
                {urgentReorderCandidates.length === 1 ? '' : 's'}
              </strong>{' '}
              detected ({healthSummary.highDemandStockoutCount} active-demand Out-of-Stock ·{' '}
              {healthSummary.fastLowStockRiskCount} Fast-Moving near stockout).
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  handleQueueItemsToOrder(urgentReorderCandidates, 'priority replenishment')
                }
                className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>Queue {urgentReorderCandidates.length} to Order List</span>
              </button>
              {onOpenScanToOrder && (
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onOpenScanToOrder();
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-sky-300 cursor-pointer whitespace-nowrap"
                >
                  Open Scan-to-Order
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Filter Bar + Search + Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Segment Filter Dropdown */}
            <select
              value={segmentFilter}
              onChange={(e) => {
                soundFx.playKeyClick();
                setSegmentFilter(e.target.value as HealthSegmentFilter);
              }}
              aria-label="Filter by health segment"
              className="flex-1 sm:flex-none px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-bold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
            >
              <option value="all">All ({healthSummary.totalSkus})</option>
              <option value="fast_moving">
                Fast-Moving ({healthSummary.fastMovingCount})
              </option>
              <option value="slow_moving">
                Slow-Moving ({healthSummary.slowMovingCount})
              </option>
              <option value="out_of_stock">
                Out-of-Stock ({healthSummary.outOfStockCount})
              </option>
              <option value="steady">
                Steady ({healthSummary.steadyCount})
              </option>
            </select>

            {/* Category Filter Dropdown */}
            <select
              value={categoryFilter}
              onChange={(e) => {
                soundFx.playKeyClick();
                setCategoryFilter(e.target.value);
              }}
              aria-label="Filter by category"
              className="flex-1 sm:flex-none px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-bold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
            >
              <option value="ALL">All Categories ({availableCategories.length})</option>
              {availableCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          {/* Search Input with Bluetooth Scanner Keyboard Button */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search SKU, Barcode, Product Name, Category, Vendor..."
                className="w-full pl-10 pr-14 py-2 bg-slate-950 border border-slate-700/80 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
            <ScannerKeyboardButton
              label="Search Inventory Health"
              placeholder="Search SKU, Barcode, Product Name, Category, Vendor..."
              value={searchQuery}
              onChange={setSearchQuery}
            />
          </div>
        </div>

        {/* Item List / High-Density Data Table */}
        {filteredRows.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <Package className="w-8 h-8 text-slate-500 mx-auto" />
            <p className="text-sm font-bold text-slate-300">
              No items match the selected Inventory Health filter.
            </p>
            <p className="text-xs text-slate-500">
              Try switching the gauge filter above or clearing your search query.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 max-h-[640px] overflow-y-auto">
            {filteredRows.map((row) => {
              const statusLabel =
                row.segment === 'fast_moving'
                  ? row.isFastLowStockRisk
                    ? 'Fast-Moving · Low Stock Risk'
                    : 'Fast-Moving'
                  : row.segment === 'slow_moving'
                  ? 'Slow-Moving · Stagnant'
                  : row.segment === 'out_of_stock'
                  ? row.isHighDemandStockout
                    ? 'Out-of-Stock · Active Demand'
                    : 'Out-of-Stock'
                  : 'Steady Turnover';

              const statusColorClass =
                row.segment === 'fast_moving'
                  ? 'text-emerald-400'
                  : row.segment === 'slow_moving'
                  ? 'text-amber-400'
                  : row.segment === 'out_of_stock'
                  ? 'text-rose-400'
                  : 'text-sky-400';

              return (
                <div
                  key={row.item.id}
                  className="p-3.5 sm:px-5 hover:bg-slate-800/40 transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-white truncate">
                        {row.name}
                      </span>
                      <span className={`text-xs font-bold ${statusColorClass}`}>
                        {statusLabel}
                      </span>
                    </div>

                    {/* Unboxed clean metadata with typographic separators */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                      <span className="text-slate-300">SKU: {row.sku}</span>
                      {row.vendorSku && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>V-SKU: {row.vendorSku}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-sans">{row.category}</span>
                      {row.vendor !== 'Unassigned' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-sans">{row.vendor}</span>
                        </>
                      )}
                      {row.location && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-sans text-amber-300/90">{row.location}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Right Numeric Metrics + Actions */}
                  <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-4 shrink-0">
                    <div className="grid grid-cols-3 gap-4 text-right font-mono tabular-nums">
                      <div>
                        <span className="text-[10px] text-slate-400 block">On-Hand</span>
                        <span
                          className={`text-sm font-extrabold ${
                            row.currentStock <= 0
                              ? 'text-rose-400'
                              : row.isFastLowStockRisk
                              ? 'text-amber-400'
                              : 'text-white'
                          }`}
                        >
                          {row.currentStock}
                        </span>
                        {row.minStock > 0 && (
                          <span className="text-[10px] text-slate-500 block">
                            Min {row.minStock}
                          </span>
                        )}
                      </div>

                      <div>
                        <span className="text-[10px] text-slate-400 block">
                          Sold ({lookbackDays}d)
                        </span>
                        <span
                          className={`text-sm font-extrabold ${
                            row.unitsSoldInWindow > 0 ? 'text-emerald-400' : 'text-slate-400'
                          }`}
                        >
                          {row.unitsSoldInWindow}
                        </span>
                        <span className="text-[10px] text-slate-500 block">
                          {row.dailyVelocity > 0
                            ? `${row.dailyVelocity.toFixed(1)}/day`
                            : '0/day'}
                        </span>
                      </div>

                      <div>
                        <span className="text-[10px] text-slate-400 block">
                          {row.segment === 'slow_moving' ? 'Tied Cost' : 'Supply / Rev'}
                        </span>
                        <span className="text-sm font-extrabold text-slate-200">
                          {row.segment === 'slow_moving'
                            ? `$${row.tiedUpCost.toFixed(0)}`
                            : row.daysOfSupply !== null
                            ? `${row.daysOfSupply}d`
                            : `$${row.tiedUpCost.toFixed(0)}`}
                        </span>
                        <span className="text-[10px] text-slate-500 block">
                          {row.revenueInWindow > 0
                            ? `Rev $${row.revenueInWindow.toFixed(0)}`
                            : `Cost $${row.unitCost.toFixed(2)}`}
                        </span>
                      </div>
                    </div>

                    {/* Row Actions */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      {(row.segment === 'out_of_stock' || row.isFastLowStockRisk) && (
                        <button
                          type="button"
                          onClick={() => handleQueueItemsToOrder([row], row.sku)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-mono font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          title={`Queue ${row.recommendedOrderQty} units to Scan-to-Order`}
                        >
                          <ShoppingCart className="w-3.5 h-3.5" />
                          <span>+{row.recommendedOrderQty}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          onOpenCountScreen(row.item);
                        }}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                        title="Recount item in Count Screen"
                      >
                        <Scan className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          onEditProductModal(row.item);
                        }}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                        title="Edit product details"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
