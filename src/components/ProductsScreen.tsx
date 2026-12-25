import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Scan,
  Upload,
  Calculator,
  Plus,
  Search,
  CheckCircle2,
  AlertTriangle,
  ArrowUpDown,
  FileSpreadsheet,
  Cloud,
  Layers,
  ChevronDown,
  TrendingDown,
  TrendingUp,
  RotateCcw,
  MapPin,
  List,
  Hash,
  Database,
  LogIn,
  LogOut,
  RefreshCw,
  FolderKanban,
  Pencil,
  ShieldCheck,
  ArrowLeft,
  Filter,
  X,
  CalendarClock,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Tag,
} from 'lucide-react';
import { ScannerKeyboardButton } from './BluetoothSoftKeyboard';
import type { User } from 'firebase/auth';
import { InventoryItem, InventorySession, FilterStatus, SortField, SortOrder } from '../types/inventory';
import { soundFx } from '../utils/audio';
import { toTitleCase, normalizeSearchQuery, matchesSearch } from '../utils/textUtils';
import {
  getCombinedCategories,
  getCombinedVendors,
  resolveVendorDisplayName,
  matchesVendorNameOrId,
  formatCategoryDisplay,
  getCombinedItemTypes,
} from '../utils/categories';
import { getCombinedLocations } from '../utils/locations';
import { getBeverageLotAlertSummary } from '../utils/lotDecoder';
import { DEFAULT_LOGO_URL } from '../utils/branding';
import { Dashboard } from './Dashboard';
import { ProductEditor } from './ProductEditor';
import { AppTopBar } from './AppTopBar';
import { ProductSalesGraphModal } from './ProductSalesGraphModal';
import { useBackHandler } from '../utils/backNavigation';
import { getMicroBizSalesSync, onMicroBizSalesChanged } from '../services/localProductDb';
import {
  AbcFilterTier,
  AbcItemAnalysis,
  computeAbcClassificationMap,
  computeAbcSummaryStats,
  getItemAbcAnalysis,
  getAbcBadgeClasses,
  getAbcRankWeight,
} from '../utils/abcClassification';

function checkItemUnderMin(item: InventoryItem): boolean {
  const min = item.minStock ?? 0;
  if (min <= 0) return false;
  const hasBeenCounted =
    item.countedQty > 0 || (item.countedQty === 0 && Boolean(item.lastScannedAt));
  const effectiveStock = hasBeenCounted ? item.countedQty : item.expectedQty;
  return effectiveStock < min;
}

function checkItemNoLocation(item: InventoryItem): boolean {
  const hasPrimaryLoc = Boolean(item.location && item.location.trim().length > 0);
  const hasLocCounts = Boolean(
    item.locationCounts &&
      Object.keys(item.locationCounts).some((k) => k.trim().length > 0)
  );
  return !hasPrimaryLoc && !hasLocCounts;
}

interface InlineMinStockControlProps {
  item: InventoryItem;
  underMin: boolean;
  variant: 'mobile' | 'desktop';
  onCommit: (item: InventoryItem, rawValue: string) => void;
}

const InlineMinStockControl = React.memo(function InlineMinStockControl({
  item,
  underMin,
  variant,
  onCommit,
}: InlineMinStockControlProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftValue, setDraftValue] = useState('');

  const handleStartEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    soundFx.playKeyClick();
    setDraftValue(item.minStock !== undefined && item.minStock > 0 ? String(item.minStock) : '');
    setIsEditing(true);
  };

  const handleFinishEdit = () => {
    setIsEditing(false);
    onCommit(item, draftValue);
  };

  if (variant === 'mobile') {
    if (isEditing) {
      return (
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-1 bg-slate-950 border border-sky-400 rounded-xl px-2 py-1"
        >
          <span className="text-[10px] text-sky-300 font-semibold">Min:</span>
          <input
            type="number"
            min="0"
            step="1"
            autoFocus
            value={draftValue}
            onChange={(e) => setDraftValue(e.target.value)}
            onBlur={handleFinishEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleFinishEdit();
              } else if (e.key === 'Escape') {
                setIsEditing(false);
              }
            }}
            placeholder="0"
            className="w-14 px-1.5 py-0.5 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono font-bold text-white tabular-nums focus:outline-none focus:border-sky-400"
          />
        </div>
      );
    }

    return (
      <button
        type="button"
        onClick={handleStartEdit}
        className={`flex items-center gap-1.5 font-mono rounded-xl px-2.5 py-1.5 border text-xs transition-colors cursor-pointer ${
          underMin
            ? 'bg-rose-500/20 border-rose-500/40 text-rose-200 hover:bg-rose-500/30'
            : item.minStock !== undefined && item.minStock > 0
            ? 'bg-slate-950 border-sky-500/30 text-sky-300 hover:border-sky-400'
            : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
        }`}
        title="Click to set or edit Minimum Stock (Par Level)"
      >
        <span className="text-[11px] font-sans font-medium">Min:</span>
        <span className="font-bold tabular-nums">
          {item.minStock !== undefined && item.minStock > 0 ? item.minStock : 'Set'}
        </span>
        {underMin && (
          <span className="px-1.5 py-0.2 rounded bg-rose-500 text-white text-[9px] font-sans font-extrabold uppercase">
            Low
          </span>
        )}
      </button>
    );
  }

  // Desktop table cell variant
  if (isEditing) {
    return (
      <input
        type="number"
        min="0"
        step="1"
        autoFocus
        value={draftValue}
        onChange={(e) => setDraftValue(e.target.value)}
        onBlur={handleFinishEdit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleFinishEdit();
          } else if (e.key === 'Escape') {
            setIsEditing(false);
          }
        }}
        placeholder="0"
        className="w-16 px-2 py-1 bg-slate-950 border border-sky-400 rounded-lg text-xs font-mono font-bold text-center text-white tabular-nums focus:outline-none"
      />
    );
  }

  return (
    <div className="flex flex-col items-center gap-1">
      <button
        type="button"
        onClick={handleStartEdit}
        className={`px-2.5 py-1 rounded-lg border text-xs font-bold transition-colors cursor-pointer ${
          underMin
            ? 'bg-rose-500/20 border-rose-500/40 text-rose-200 hover:bg-rose-500/30'
            : item.minStock !== undefined && item.minStock > 0
            ? 'bg-slate-950 border-sky-500/30 text-sky-300 hover:border-sky-400'
            : 'bg-slate-950/60 border-slate-800 text-slate-500 hover:text-slate-300 hover:border-slate-700'
        }`}
        title="Click to set or edit Minimum Stock (Par)"
      >
        {item.minStock !== undefined && item.minStock > 0 ? item.minStock : 'Set'}
      </button>
      {underMin && (
        <span className="px-1.5 py-0.2 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[9px] font-sans font-extrabold uppercase">
          Under Min
        </span>
      )}
    </div>
  );
});

interface ModalMinStockControlProps {
  item: InventoryItem;
  onCommit?: (item: InventoryItem, rawValue: string) => void;
}

const ModalMinStockControl = React.memo(function ModalMinStockControl({
  item,
}: ModalMinStockControlProps) {
  return (
    <div className="bg-slate-950 border border-sky-500/30 rounded-xl p-3 space-y-1">
      <span className="text-[12px] font-mono uppercase text-sky-300 block">
        MIN STOCK
      </span>
      <span className="font-mono font-extrabold text-sm text-white tabular-nums block">
        {item.minStock !== undefined && item.minStock >= 0 ? item.minStock : '—'}
      </span>
    </div>
  );
});

interface ProductRowCardProps {
  item: InventoryItem;
  abcAnalysis: AbcItemAnalysis;
  onViewProduct: (item: InventoryItem) => void;
  onOpenSalesGraph: (item: InventoryItem) => void;
  onEditProduct: (item: InventoryItem) => void;
  onCommitMinStock: (item: InventoryItem, rawValue: string) => void;
}

function areProductRowCardPropsEqual(
  prev: ProductRowCardProps,
  next: ProductRowCardProps
): boolean {
  return (
    prev.item === next.item &&
    prev.abcAnalysis.abcClass === next.abcAnalysis.abcClass &&
    prev.abcAnalysis.metricSource === next.abcAnalysis.metricSource &&
    prev.abcAnalysis.metricValue === next.abcAnalysis.metricValue &&
    prev.abcAnalysis.unitsSold === next.abcAnalysis.unitsSold &&
    prev.onViewProduct === next.onViewProduct &&
    prev.onOpenSalesGraph === next.onOpenSalesGraph &&
    prev.onEditProduct === next.onEditProduct &&
    prev.onCommitMinStock === next.onCommitMinStock
  );
}

const MobileProductCard = React.memo(function MobileProductCard({
  item,
  abcAnalysis,
  onViewProduct,
  onOpenSalesGraph,
  onCommitMinStock,
}: ProductRowCardProps) {
  const underMin = checkItemUnderMin(item);
  return (
    <div
      onClick={() => {
        soundFx.playKeyClick();
        onViewProduct(item);
      }}
      className={`bg-slate-900 hover:bg-slate-800/90 active:bg-slate-800 border rounded-2xl p-4 shadow-md transition-all cursor-pointer space-y-3 overflow-hidden w-full max-w-full ${
        underMin
          ? 'border-rose-500/50 hover:border-rose-400'
          : 'border-slate-700/80 hover:border-amber-500/40'
      }`}
    >
      {/* Product Info Header */}
      <div className="min-w-0 w-full space-y-1.5 text-left">
        {/* Top row: Product Name (left-justified) & Product Class (right-justified) */}
        <div className="flex items-start justify-between gap-2">
          <div
            className="text-sm font-bold text-white leading-snug text-left line-clamp-2 break-words [overflow-wrap:anywhere] min-w-0 flex-1"
            title={item.name}
          >
            {toTitleCase(item.name)}
          </div>
          <div className="flex items-center justify-end gap-1.5 shrink-0 ml-auto">
            {item.isNewItem && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold bg-purple-500/20 text-purple-300 border border-purple-500/40 shrink-0"
                title="Flagged as New / Unplanned Item"
              >
                New
              </span>
            )}
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold border shrink-0 ${getAbcBadgeClasses(
                abcAnalysis.abcClass
              )}`}
              title={`ABC Pareto Class ${abcAnalysis.abcClass} (${
                abcAnalysis.metricSource === 'sales_revenue'
                  ? `Sales Rev: $${abcAnalysis.metricValue.toFixed(2)}`
                  : `On-Hand Val: $${abcAnalysis.metricValue.toFixed(2)}`
              })`}
            >
              Class {abcAnalysis.abcClass}
            </span>
          </div>
        </div>

        <div className="space-y-1.5 pb-2 border-b border-slate-800/80">
          {/* Barcode (left-justified) */}
          <div className="flex items-center justify-start gap-2">
            <span className="font-mono text-xs truncate flex items-center gap-1.5 text-left">
              <span>
                <span className="text-slate-400 font-semibold">SKU: </span>
                <span className="font-bold text-amber-400">{item.sku}</span>
              </span>
              {item.alternateBarcodes && item.alternateBarcodes.length > 0 && (
                <span
                  className="text-[11px] font-bold text-amber-300 shrink-0"
                  title={`Alternate Barcodes: ${item.alternateBarcodes.join(', ')}`}
                >
                  +{item.alternateBarcodes.length} alt
                </span>
              )}
            </span>
          </div>

          {/* Below barcode: Vendor SKU left-justified */}
          <div className="flex items-center justify-start text-left">
            <span className="font-mono text-[11px] text-left truncate">
              <span className="text-slate-400 font-semibold">Vendor SKU: </span>
              <span className="text-slate-200 font-semibold">{item.vendorSku || '—'}</span>
            </span>
          </div>
        </div>

        {(item.size || item.vendor || item.category || item.itemType || item.location) && (
          <div className="space-y-1 text-left">
            {(item.size || item.vendor || item.category || item.itemType) && (
              <div className="flex items-center justify-start gap-2 text-[11px] text-slate-400 flex-wrap text-left">
                {item.size && (
                  <span className="font-mono text-sky-300 font-semibold">Size: {item.size}</span>
                )}
                {item.size && (item.vendor || item.category || item.itemType) && (
                  <span className="text-slate-600">·</span>
                )}
                {item.vendor && (
                  <span className="text-amber-300/90 font-medium">
                    {resolveVendorDisplayName(item.vendor) || item.vendor}
                  </span>
                )}
                {item.vendor && (item.category || item.itemType) && (
                  <span className="text-slate-600">·</span>
                )}
                {item.category && (
                  <span className="inline-flex items-center gap-1">
                    <Layers className="w-3 h-3 text-amber-400/80 shrink-0" />
                    <span>{formatCategoryDisplay(item.category)}</span>
                  </span>
                )}
                {item.category && item.itemType && <span className="text-slate-600">·</span>}
                {item.itemType && (
                  <span className="inline-flex items-center gap-1 text-cyan-300 font-semibold">
                    <Tag className="w-3 h-3 text-cyan-400 shrink-0" />
                    <span>{item.itemType}</span>
                  </span>
                )}
              </div>
            )}
            {item.location && (
              <div className="flex items-center justify-start text-[11px] text-slate-300 text-left">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
                  <span>{item.location}</span>
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Card Middle Row: Book Qty */}
      <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-800/80 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            className={`flex items-center gap-2 font-mono rounded-xl px-3 py-1.5 border ${
              underMin ? 'bg-rose-500/15 border-rose-500/40' : 'bg-slate-950 border-slate-800'
            }`}
          >
            <span className="text-[11px] text-slate-400 font-sans font-medium">Book Qty:</span>
            <span
              className={`text-xs font-bold tabular-nums ${
                underMin ? 'text-rose-300' : 'text-white'
              }`}
            >
              {item.expectedQty} {item.unit || 'ea'}
            </span>
          </div>
        </div>
      </div>

      {/* Card Bottom Row: Sold Field on Bottom-Left & Day Price above Night Price on Right */}
      <div className="flex items-end justify-between gap-2">
        <div className="flex items-center justify-start gap-1.5 text-[11px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3 py-1.5 min-w-0 text-left self-end">
          <span className="inline-flex items-center gap-1.5 font-bold min-w-0 truncate">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">
              Sold:{' '}
              {Math.max(
                item.totalUnitsSoldTracked ?? item.lastImportSalesDelta?.unitsSold ?? 0,
                abcAnalysis.unitsSold ?? 0
              )}
            </span>
          </span>
        </div>

        {/* Day Price right above Night Price, right-justified */}
        <div className="flex flex-col items-end gap-1.5 ml-auto shrink-0">
          <div className="flex items-center justify-end gap-1.5 font-mono bg-slate-950 border border-amber-500/30 rounded-xl px-2.5 py-1.5 shrink-0">
            <span className="text-[11px] text-amber-300/90 font-sans font-medium">Day Price:</span>
            <span className="text-xs font-bold text-amber-300 tabular-nums">
              {item.dayPrice !== undefined ? `$${item.dayPrice.toFixed(2)}` : '—'}
            </span>
          </div>
          <div className="flex items-center justify-end gap-1.5 font-mono bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 shrink-0">
            <span className="text-[11px] text-slate-400 font-sans font-medium">Night Price:</span>
            <span className="text-xs font-bold text-emerald-400 tabular-nums">
              {item.sellingPrice !== undefined ? `$${item.sellingPrice.toFixed(2)}` : '—'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}, areProductRowCardPropsEqual);

const DesktopProductRow = React.memo(function DesktopProductRow({
  item,
  abcAnalysis,
  onViewProduct,
  onOpenSalesGraph,
  onEditProduct,
  onCommitMinStock,
}: ProductRowCardProps) {
  const underMin = checkItemUnderMin(item);
  return (
    <tr
      onClick={() => {
        soundFx.playKeyClick();
        onViewProduct(item);
      }}
      title={`Click to view product details for "${item.name}" (${item.sku})`}
      className={`cursor-pointer transition-colors group ${
        underMin ? 'bg-rose-500/[0.06] hover:bg-rose-500/[0.12]' : 'hover:bg-slate-800/60'
      }`}
    >
      <td className="py-3.5 px-4 font-mono">
        <div className="flex flex-col items-start gap-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold border ${getAbcBadgeClasses(
                abcAnalysis.abcClass
              )}`}
              title={`ABC Pareto Class ${abcAnalysis.abcClass} (${
                abcAnalysis.metricSource === 'sales_revenue'
                  ? `Sales Rev: $${abcAnalysis.metricValue.toFixed(2)}`
                  : `On-Hand Val: $${abcAnalysis.metricValue.toFixed(2)}`
              })`}
            >
              Class {abcAnalysis.abcClass}
            </span>
            {item.isNewItem && (
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold bg-purple-500/20 text-purple-300 border border-purple-500/40"
                title="Flagged as New / Unplanned Item"
              >
                New
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span>
              <span className="text-slate-400 font-semibold">SKU: </span>
              <span className="font-bold text-amber-400 group-hover:underline">{item.sku}</span>
            </span>
            {item.alternateBarcodes && item.alternateBarcodes.length > 0 && (
              <span
                className="text-[10px] font-bold text-amber-300"
                title={`Alternate Barcodes: ${item.alternateBarcodes.join(', ')}`}
              >
                +{item.alternateBarcodes.length} alt
              </span>
            )}
          </div>
        </div>
      </td>

      <td className="py-3.5 px-4 font-mono text-right">
        <div className="flex flex-col items-end gap-0.5">
          <span className="text-[11px]">
            <span className="text-slate-400 font-semibold">Vendor SKU: </span>
            <span className="text-slate-200 font-semibold">{item.vendorSku || '—'}</span>
          </span>
          {item.vendor && (
            <span className="text-amber-300/90 font-sans text-xs font-semibold">
              {resolveVendorDisplayName(item.vendor) || item.vendor}
            </span>
          )}
        </div>
      </td>

      <td className="py-3.5 px-4 text-slate-100 font-medium max-w-xs" title={item.name}>
        <div className="line-clamp-2 break-words [overflow-wrap:anywhere] whitespace-normal">
          {toTitleCase(item.name)}
        </div>
        {item.size && (
          <div className="text-[11px] font-mono text-sky-300 font-semibold mt-0.5">
            Size: {item.size}
          </div>
        )}
      </td>

      <td className="py-3.5 px-4 text-slate-400 text-left">
        <div className="flex flex-col items-start gap-1 text-[11px] text-left">
          {item.category && (
            <span className="inline-flex items-center gap-1 text-slate-400">
              <Layers className="w-3 h-3 text-amber-400/80 shrink-0" />
              <span>{formatCategoryDisplay(item.category)}</span>
            </span>
          )}
          {item.itemType && (
            <span className="inline-flex items-center gap-1 text-cyan-300 font-semibold">
              <Tag className="w-3 h-3 text-cyan-400 shrink-0" />
              <span>{item.itemType}</span>
            </span>
          )}
          {item.location && (
            <span className="inline-flex items-center gap-1 text-slate-300">
              <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
              <span>{item.location}</span>
            </span>
          )}
        </div>
      </td>

      <td className="py-3.5 px-4 text-center font-mono text-white font-bold tabular-nums">
        <div className={underMin ? 'text-rose-300' : 'text-white'}>{item.expectedQty}</div>
        {item.unitsPerCase !== undefined && item.unitsPerCase > 0 && (
          <div className="text-[10px] font-normal text-amber-300/90 mt-0.5">
            {item.unitsPerCase}/case
          </div>
        )}
        {(Boolean(item.totalUnitsSoldTracked && item.totalUnitsSoldTracked > 0) ||
          Boolean(abcAnalysis.unitsSold && abcAnalysis.unitsSold > 0) ||
          Boolean(item.avgDailySales && item.avgDailySales > 0)) && (
          <div className="text-[10px] font-bold text-emerald-400 mt-0.5">
            Sold:{' '}
            {Math.max(
              item.totalUnitsSoldTracked ?? item.lastImportSalesDelta?.unitsSold ?? 0,
              abcAnalysis.unitsSold ?? 0
            )}
          </div>
        )}
      </td>

      <td
        className="py-3.5 px-4 text-center font-mono tabular-nums"
        onClick={(e) => e.stopPropagation()}
      >
        <InlineMinStockControl
          item={item}
          underMin={underMin}
          variant="desktop"
          onCommit={onCommitMinStock}
        />
      </td>

      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
        <div className="flex flex-col items-end gap-0.5">
          <div className="text-xs">
            <span className="text-[10px] text-amber-300/80 font-sans mr-1">Day:</span>
            <span className="font-bold text-amber-300">
              {item.dayPrice !== undefined ? `$${item.dayPrice.toFixed(2)}` : '—'}
            </span>
          </div>
          <div className="text-xs">
            <span className="text-[10px] text-slate-400 font-sans mr-1">Night:</span>
            <span className="font-bold text-emerald-400">
              {item.sellingPrice !== undefined ? `$${item.sellingPrice.toFixed(2)}` : '—'}
            </span>
          </div>
        </div>
      </td>

      <td className="py-3.5 px-4 text-right">
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              soundFx.playKeyClick();
              onOpenSalesGraph(item);
            }}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-95 text-emerald-300 border border-emerald-500/30 flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm text-xs font-bold whitespace-nowrap shrink-0"
            title="View Product Sales Graph"
            aria-label="Sales Graph"
          >
            <BarChart3 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Sales Graph</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              soundFx.playKeyClick();
              onEditProduct(item);
            }}
            className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 active:scale-95 text-amber-300 border border-amber-500/30 flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm text-xs font-bold whitespace-nowrap shrink-0"
            title="Edit Product Details"
            aria-label="Edit Product"
          >
            <Pencil className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Edit</span>
          </button>
        </div>
      </td>
    </tr>
  );
}, areProductRowCardPropsEqual);

const PRODUCTS_FILTER_STORAGE_KEY = 'scancount_products_filter_state_v1';

export type ProductsPageSize = 25 | 50 | 100 | 'ALL';

interface SavedProductsFilterState {
  filter: FilterStatus;
  selectedCategory: string;
  selectedItemType?: string;
  selectedVendor: string;
  selectedLocation: string;
  viewMode: 'dashboard' | 'table' | 'editor';
  searchQuery: string;
  showFilterMenu: boolean;
  sortField: SortField;
  sortOrder: SortOrder;
  pageSize: ProductsPageSize;
}

let cachedProductsFilterState: SavedProductsFilterState | null = null;

function loadSavedProductsFilterState(): SavedProductsFilterState {
  if (cachedProductsFilterState) return cachedProductsFilterState;
  try {
    const raw = sessionStorage.getItem(PRODUCTS_FILTER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedProductsFilterState>;
      const validPageSize: ProductsPageSize =
        parsed.pageSize === 25 ||
        parsed.pageSize === 50 ||
        parsed.pageSize === 100 ||
        parsed.pageSize === 'ALL'
          ? parsed.pageSize
          : 25;
      cachedProductsFilterState = {
        filter: parsed.filter || 'all',
        selectedCategory: parsed.selectedCategory || 'ALL',
        selectedItemType: parsed.selectedItemType || 'ALL',
        selectedVendor: parsed.selectedVendor || 'ALL',
        selectedLocation: parsed.selectedLocation || 'ALL',
        viewMode: parsed.viewMode || 'table',
        searchQuery: parsed.searchQuery || '',
        showFilterMenu: Boolean(parsed.showFilterMenu),
        sortField: parsed.sortField || 'name',
        sortOrder: parsed.sortOrder || 'asc',
        pageSize: validPageSize,
      };
      return cachedProductsFilterState;
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    filter: 'all',
    selectedCategory: 'ALL',
    selectedItemType: 'ALL',
    selectedVendor: 'ALL',
    selectedLocation: 'ALL',
    viewMode: 'table',
    searchQuery: '',
    showFilterMenu: false,
    sortField: 'name',
    sortOrder: 'asc',
    pageSize: 25,
  };
}

export function applyCategoryFilterToProductsScreen(category: string): void {
  const current = loadSavedProductsFilterState();
  const next: SavedProductsFilterState = {
    ...current,
    filter: 'all',
    selectedCategory: category,
    selectedItemType: 'ALL',
    selectedVendor: 'ALL',
    selectedLocation: 'ALL',
    viewMode: 'table',
    searchQuery: '',
    showFilterMenu: true,
  };
  cachedProductsFilterState = next;
  try {
    sessionStorage.setItem(PRODUCTS_FILTER_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage write errors
  }
}

export function applyItemTypeFilterToProductsScreen(itemType: string): void {
  const current = loadSavedProductsFilterState();
  const next: SavedProductsFilterState = {
    ...current,
    filter: 'all',
    selectedCategory: 'ALL',
    selectedItemType: itemType,
    selectedVendor: 'ALL',
    selectedLocation: 'ALL',
    viewMode: 'table',
    searchQuery: '',
    showFilterMenu: true,
  };
  cachedProductsFilterState = next;
  try {
    sessionStorage.setItem(PRODUCTS_FILTER_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage write errors
  }
}

interface ProductsScreenProps {
  session: InventorySession;
  allSessions: InventorySession[];
  companyLogo?: string | null;
  currentUser?: User | null;
  isDbSaving?: boolean;
  localDbCount?: number;
  onBack: () => void;
  onSignInGoogle?: () => void;
  onSignOutGoogle?: () => void;
  onSyncFromDb?: () => void;
  onOpenDbSafety?: () => void;
  onSelectSession: (id: string) => void;
  onOpenCountScreen: (itemToSelect?: InventoryItem) => void;
  onOpenImport: () => void;
  onOpenQuantityUpload: () => void;
  onOpenSalesCsvUpload?: () => void;
  onOpenExport: () => void;
  onOpenAddProduct: () => void;
  onEditProductModal: (item: InventoryItem) => void;
  onSaveEditedProduct: (updatedProduct: InventoryItem, previousSku?: string) => void;
  onBulkSaveProducts: (updatedProducts: InventoryItem[], deletedSkus?: string[]) => void;
  onDeleteProducts: (productIds: string[], skus: string[]) => void;
  onOpenApkModal?: () => void;
  onOpenLotTracker?: () => void;
  onUpdateSession: (updated: InventorySession) => void;
  onCreateNewSession: (name: string) => void;
}

export function ProductsScreen({
  session,
  companyLogo,
  currentUser,
  isDbSaving,
  localDbCount,
  onBack,
  onSignInGoogle,
  onSignOutGoogle,
  onSyncFromDb,
  onOpenDbSafety,
  onOpenCountScreen,
  onOpenImport,
  onOpenQuantityUpload,
  onOpenSalesCsvUpload,
  onOpenExport,
  onOpenAddProduct,
  onOpenLotTracker,
  onEditProductModal,
  onSaveEditedProduct,
  onBulkSaveProducts,
  onDeleteProducts,
  onUpdateSession,
}: ProductsScreenProps) {
  const initialFilterState = loadSavedProductsFilterState();
  const [filter, setFilter] = useState<FilterStatus>(() => initialFilterState.filter);
  const [selectedCategory, setSelectedCategory] = useState<string>(
    () => initialFilterState.selectedCategory
  );
  const [selectedItemType, setSelectedItemType] = useState<string>(
    () => initialFilterState.selectedItemType || 'ALL'
  );
  const [selectedVendor, setSelectedVendor] = useState<string>(
    () => initialFilterState.selectedVendor
  );
  const [selectedLocation, setSelectedLocation] = useState<string>(
    () => initialFilterState.selectedLocation
  );
  const [viewMode, setViewMode] = useState<'dashboard' | 'table' | 'editor'>(
    () => initialFilterState.viewMode
  );
  const [editorTargetProduct] = useState<InventoryItem | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>(() => initialFilterState.searchQuery);
  const [showFilterMenu, setShowFilterMenu] = useState<boolean>(
    () => initialFilterState.showFilterMenu
  );
  const [sortField, setSortField] = useState<SortField>(() => initialFilterState.sortField);
  const [sortOrder, setSortOrder] = useState<SortOrder>(() => initialFilterState.sortOrder);
  const [pageSize, setPageSize] = useState<ProductsPageSize>(() => initialFilterState.pageSize);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [viewingProduct, setViewingProduct] = useState<InventoryItem | null>(null);
  const [graphProduct, setGraphProduct] = useState<InventoryItem | null>(null);
  useBackHandler(Boolean(viewingProduct), () => setViewingProduct(null));
  useBackHandler(Boolean(graphProduct), () => setGraphProduct(null));
  const [abcFilter, setAbcFilter] = useState<AbcFilterTier>('ALL');
  const [salesRecords, setSalesRecords] = useState(() => getMicroBizSalesSync());

  useEffect(() => {
    return onMicroBizSalesChanged(() => {
      setSalesRecords(getMicroBizSalesSync());
    });
  }, []);

  useEffect(() => {
    if (!viewingProduct && !graphProduct) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [viewingProduct, graphProduct]);

  const abcMap = useMemo(
    () => computeAbcClassificationMap(session.items, salesRecords),
    [session.items, salesRecords]
  );

  const abcSummary = useMemo(
    () => computeAbcSummaryStats(session.items, abcMap),
    [session.items, abcMap]
  );

  const isItemUnderMin = checkItemUnderMin;

  const commitInlineMinStock = useCallback(
    (item: InventoryItem, rawValue: string) => {
      const trimmed = rawValue.trim();
      const parsed = trimmed !== '' ? parseInt(trimmed, 10) : NaN;
      const nextMinStock = !isNaN(parsed) && parsed > 0 ? parsed : undefined;
      if (nextMinStock === item.minStock) return;
      soundFx.playCountConfirmed();
      const updated: InventoryItem = {
        ...item,
        minStock: nextMinStock,
      };
      onSaveEditedProduct(updated);
      setViewingProduct((prev) => (prev && prev.id === item.id ? updated : prev));
    },
    [onSaveEditedProduct]
  );

  useEffect(() => {
    const nextState: SavedProductsFilterState = {
      filter,
      selectedCategory,
      selectedItemType,
      selectedVendor,
      selectedLocation,
      viewMode,
      searchQuery,
      showFilterMenu,
      sortField,
      sortOrder,
      pageSize,
    };
    cachedProductsFilterState = nextState;
    try {
      sessionStorage.setItem(PRODUCTS_FILTER_STORAGE_KEY, JSON.stringify(nextState));
    } catch {
      // Ignore storage write errors
    }
  }, [
    filter,
    selectedCategory,
    selectedItemType,
    selectedVendor,
    selectedLocation,
    viewMode,
    searchQuery,
    showFilterMenu,
    sortField,
    sortOrder,
    pageSize,
  ]);

  // Reset to page 1 when filters, search, sort, or page size change
  useEffect(() => {
    setCurrentPage(1);
  }, [
    searchQuery,
    selectedCategory,
    selectedItemType,
    selectedVendor,
    selectedLocation,
    abcFilter,
    filter,
    sortField,
    sortOrder,
    pageSize,
  ]);

  const { catalogCategories } = useMemo(
    () => getCombinedCategories(session.items),
    [session.items]
  );

  const categoryCountsMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of session.items) {
      const key = (item.category || 'Uncategorized').trim().toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [session.items]);

  const { all: catalogAndStandardItemTypes } = useMemo(
    () => getCombinedItemTypes(session.items),
    [session.items]
  );

  const { itemTypeCountsMap, noItemTypeCount } = useMemo(() => {
    const counts = new Map<string, number>();
    let unassigned = 0;
    for (const item of session.items) {
      const raw = (item.itemType || '').trim();
      if (!raw) {
        unassigned += 1;
        continue;
      }
      const key = raw.toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return { itemTypeCountsMap: counts, noItemTypeCount: unassigned };
  }, [session.items]);

  const catalogVendors = useMemo(
    () => getCombinedVendors(session.items),
    [session.items]
  );

  const { vendorCountsMap, noVendorCount } = useMemo(() => {
    const counts = new Map<string, number>();
    let unassigned = 0;
    for (const item of session.items) {
      const raw = (item.vendor || '').trim();
      if (!raw) {
        unassigned += 1;
        continue;
      }
      const resolved = (resolveVendorDisplayName(raw) || raw).trim().toLowerCase();
      counts.set(resolved, (counts.get(resolved) || 0) + 1);
    }
    return { vendorCountsMap: counts, noVendorCount: unassigned };
  }, [session.items]);

  const allLocations = useMemo(
    () => getCombinedLocations(session.items),
    [session.items]
  );

  const locationCountsMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const loc of allLocations) {
      const locKey = loc.name.trim().toLowerCase();
      const locPrefix = `${locKey} › `;
      let count = 0;
      for (const item of session.items) {
        const itemLoc = (item.location || '').trim().toLowerCase();
        const isPrimaryMatch = itemLoc === locKey || itemLoc.startsWith(locPrefix);
        const hasCountInLoc =
          item.locationCounts &&
          Object.entries(item.locationCounts).some(([k, v]) => {
            const kLower = k.trim().toLowerCase();
            return (kLower === locKey || kLower.startsWith(locPrefix)) && Number(v) > 0;
          });
        if (isPrimaryMatch || hasCountInLoc) {
          count += 1;
        }
      }
      counts.set(locKey, count);
    }
    return counts;
  }, [allLocations, session.items]);

  const lotSummary = useMemo(() => getBeverageLotAlertSummary(), [session.items]);


  // Reset count for single item
  const handleResetCount = (item: InventoryItem, e: React.MouseEvent) => {
    e.stopPropagation();
    soundFx.playKeyClick();
    const updatedItem: InventoryItem = {
      ...item,
      countedQty: 0,
      lastScannedAt: undefined,
    };
    const updatedItems = session.items.map((i) => (i.id === item.id ? updatedItem : i));
    onUpdateSession({
      ...session,
      items: updatedItems,
      history: [
        {
          id: `hist_${Date.now()}`,
          timestamp: new Date().toISOString(),
          itemId: item.id,
          sku: item.sku,
          itemName: item.name,
          qtyChanged: -item.countedQty,
          previousQty: item.countedQty,
          newQty: 0,
          actionType: 'reset',
        },
        ...session.history,
      ],
      updatedAt: new Date().toISOString(),
    });
  };

  // KPIs
  const totalItems = session.items.length;
  const totalExpectedUnits = useMemo(
    () => session.items.reduce((acc, it) => acc + it.expectedQty, 0),
    [session.items]
  );
  const underMinCount = useMemo(
    () => session.items.filter((it) => checkItemUnderMin(it)).length,
    [session.items]
  );
  const noLocationCount = useMemo(
    () => session.items.filter((it) => checkItemNoLocation(it)).length,
    [session.items]
  );
  const newItemsCount = useMemo(
    () => session.items.filter((it) => Boolean(it.isNewItem)).length,
    [session.items]
  );

  // Filtering
  const filteredItems = useMemo(() => {
    const q = normalizeSearchQuery(searchQuery);
    const selectedCatLower = selectedCategory.toLowerCase();
    const selectedLocLower = selectedLocation.trim().toLowerCase();
    return session.items.filter((item) => {
      if (q) {
        const matchSku = matchesSearch(item.sku, q);
        const matchCase = matchesSearch(item.caseBarcode, q);
        const matchAlt = item.alternateBarcodes?.some((b) => matchesSearch(b, q));
        const matchVendor = matchesSearch(item.vendor, q);
        const matchVendorSku = matchesSearch(item.vendorSku, q);
        const matchName = matchesSearch(item.name, q);
        const matchSize = matchesSearch(item.size, q);
        const matchLoc = matchesSearch(item.location, q);
        const matchCat = matchesSearch(item.category, q);
        const matchItemType = matchesSearch(item.itemType, q);
        if (
          !matchSku &&
          !matchCase &&
          !matchAlt &&
          !matchVendor &&
          !matchVendorSku &&
          !matchName &&
          !matchSize &&
          !matchLoc &&
          !matchCat &&
          !matchItemType
        ) {
          return false;
        }
      }

      if (selectedCategory !== 'ALL') {
        const itemCat = (item.category || 'Uncategorized').trim().toLowerCase();
        if (itemCat !== selectedCatLower) return false;
      }

      if (selectedItemType === 'UNASSIGNED') {
        if (item.itemType && item.itemType.trim().length > 0) return false;
      } else if (selectedItemType !== 'ALL') {
        const itemTypeLower = (item.itemType || '').trim().toLowerCase();
        if (itemTypeLower !== selectedItemType.trim().toLowerCase()) return false;
      }

      if (selectedVendor === 'NO_VENDOR') {
        if (item.vendor && item.vendor.trim().length > 0) return false;
      } else if (selectedVendor !== 'ALL') {
        if (!matchesVendorNameOrId(item.vendor, selectedVendor)) return false;
      }

      if (selectedLocation === 'NO_LOCATION') {
        if (!checkItemNoLocation(item)) return false;
      } else if (selectedLocation !== 'ALL') {
        const itemLoc = (item.location || '').trim().toLowerCase();
        const locPrefix = `${selectedLocLower} › `;
        const isPrimaryMatch = itemLoc === selectedLocLower || itemLoc.startsWith(locPrefix);
        const hasCountInLoc =
          item.locationCounts &&
          Object.entries(item.locationCounts).some(([k, v]) => {
            const kLower = k.trim().toLowerCase();
            return (kLower === selectedLocLower || kLower.startsWith(locPrefix)) && Number(v) > 0;
          });
        if (!isPrimaryMatch && !hasCountInLoc) return false;
      }

      if (abcFilter !== 'ALL') {
        const itemAbc = getItemAbcAnalysis(item, abcMap).abcClass;
        if (itemAbc !== abcFilter) return false;
      }

      const hasBeenCounted = item.countedQty > 0 || (item.countedQty === 0 && item.lastScannedAt);
      if (filter === 'counted') return hasBeenCounted;
      if (filter === 'uncounted') return !hasBeenCounted;
      if (filter === 'discrepancy') return item.countedQty !== item.expectedQty;
      if (filter === 'over') return item.countedQty > item.expectedQty;
      if (filter === 'under') return item.countedQty < item.expectedQty;
      if (filter === 'under_min') return checkItemUnderMin(item);
      if (filter === 'no_location') return checkItemNoLocation(item);
      if (filter === 'new_items') return !!item.isNewItem;

      return true;
    });
  }, [
    session.items,
    searchQuery,
    selectedCategory,
    selectedItemType,
    selectedVendor,
    selectedLocation,
    abcFilter,
    abcMap,
    filter,
  ]);

  // Sorting
  const sortedItems = useMemo(() => {
    return [...filteredItems].sort((a, b) => {
      let comparison = 0;
      if (sortField === 'sku') {
        comparison = a.sku.localeCompare(b.sku);
      } else if (sortField === 'vendor') {
        comparison = (a.vendor || '').localeCompare(b.vendor || '');
      } else if (sortField === 'vendorSku') {
        comparison = (a.vendorSku || '').localeCompare(b.vendorSku || '');
      } else if (sortField === 'name') {
        comparison = a.name.localeCompare(b.name);
      } else if (sortField === 'abcClass') {
        const analysisA = getItemAbcAnalysis(a, abcMap);
        const analysisB = getItemAbcAnalysis(b, abcMap);
        const rankDiff = getAbcRankWeight(analysisA.abcClass) - getAbcRankWeight(analysisB.abcClass);
        comparison = rankDiff !== 0 ? rankDiff : analysisB.metricValue - analysisA.metricValue;
      } else if (sortField === 'expected') {
        comparison = a.expectedQty - b.expectedQty;
      } else if (sortField === 'minStock') {
        comparison = (a.minStock ?? -1) - (b.minStock ?? -1);
      } else if (sortField === 'sellingPrice') {
        comparison = (a.sellingPrice ?? -1) - (b.sellingPrice ?? -1);
      } else if (sortField === 'counted') {
        comparison = a.countedQty - b.countedQty;
      } else if (sortField === 'variance') {
        const varA = a.countedQty - a.expectedQty;
        const varB = b.countedQty - b.expectedQty;
        comparison = varA - varB;
      } else if (sortField === 'location') {
        comparison = (a.location || '').localeCompare(b.location || '');
      } else if (sortField === 'lastScanned') {
        const timeA = a.lastScannedAt ? new Date(a.lastScannedAt).getTime() : 0;
        const timeB = b.lastScannedAt ? new Date(b.lastScannedAt).getTime() : 0;
        comparison = timeA - timeB;
      }

      return sortOrder === 'asc' ? comparison : -comparison;
    });
  }, [filteredItems, sortField, sortOrder, abcMap]);

  const totalPages = useMemo(() => {
    if (pageSize === 'ALL') return 1;
    return Math.max(1, Math.ceil(sortedItems.length / pageSize));
  }, [sortedItems.length, pageSize]);

  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const pageStartIndex = pageSize === 'ALL' ? 0 : (safeCurrentPage - 1) * pageSize;
  const pageEndIndex =
    pageSize === 'ALL'
      ? sortedItems.length
      : Math.min(sortedItems.length, pageStartIndex + pageSize);

  const paginatedItems = useMemo(() => {
    if (pageSize === 'ALL') return sortedItems;
    return sortedItems.slice(pageStartIndex, pageEndIndex);
  }, [sortedItems, pageSize, pageStartIndex, pageEndIndex]);

  const visiblePageNumbers = useMemo(() => {
    if (totalPages <= 5) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages: number[] = [];
    const start = Math.max(1, Math.min(safeCurrentPage - 2, totalPages - 4));
    const end = Math.min(totalPages, start + 4);
    for (let p = start; p <= end; p++) {
      pages.push(p);
    }
    return pages;
  }, [totalPages, safeCurrentPage]);

  const handlePageChange = (nextPage: number) => {
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    if (clamped === safeCurrentPage) return;
    soundFx.playKeyClick();
    setCurrentPage(clamped);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder(
        field === 'name' ||
          field === 'sku' ||
          field === 'vendorSku' ||
          field === 'location' ||
          field === 'abcClass'
          ? 'asc'
          : 'desc'
      );
    }
  };

  const handleSortFieldChange = (field: SortField) => {
    soundFx.playKeyClick();
    setSortField(field);
    if (
      field === 'name' ||
      field === 'sku' ||
      field === 'vendorSku' ||
      field === 'location' ||
      field === 'abcClass'
    ) {
      setSortOrder('asc');
    } else {
      setSortOrder('desc');
    }
  };

  const toggleSortOrder = () => {
    soundFx.playKeyClick();
    setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <AppTopBar
        title="Products"
        companyLogo={companyLogo}
        onBack={viewingProduct ? () => setViewingProduct(null) : onBack}
      />

      {/* Search, Filter & Add Card (scrolls naturally out of view) */}
      <div className="bg-slate-950 shadow-md">
        {viewMode !== 'editor' && (
          <div className="bg-slate-950 pt-2 pb-2.5 px-3.5 sm:px-6 border-b border-slate-800/80">
            <div className="max-w-7xl mx-auto space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs text-slate-400 font-mono whitespace-nowrap text-left">
                  {sortedItems.length === totalItems
                    ? `${totalItems} items`
                    : `${sortedItems.length} of ${totalItems} items`}
                </span>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={onOpenAddProduct}
                    className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs border border-amber-300/40 shadow-sm flex items-center gap-1 transition-all cursor-pointer shrink-0"
                    title="Add a new product directly from the app"
                  >
                    <Plus className="w-3.5 h-3.5 text-slate-950 shrink-0 stroke-[2.5]" />
                    <span>Add Product</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full">
                <div className="flex items-center gap-1.5 flex-1">
                  <div className="relative flex-1">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search Barcode, SKU, Vendor SKU, Name..."
                      className="w-full pl-10 pr-14 py-2 bg-slate-900 border border-slate-700/80 rounded-xl text-base sm:text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck="false"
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
                    label="Search Product Catalog"
                    placeholder="Search Barcode, SKU, Vendor SKU, Name..."
                    value={searchQuery}
                    onChange={setSearchQuery}
                  />
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {/* Visible Sort Control */}
                  <div className="flex items-center bg-slate-900 border border-slate-700/80 rounded-xl p-0.5 focus-within:border-amber-400 shadow-sm flex-1 sm:flex-initial">
                    <div className="relative flex items-center flex-1 sm:flex-initial">
                      <ArrowUpDown className="w-3.5 h-3.5 text-amber-400 pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <select
                        value={sortField}
                        onChange={(e) => handleSortFieldChange(e.target.value as SortField)}
                        className="w-full sm:w-auto appearance-none pl-7 pr-7 py-1.5 bg-transparent text-xs font-bold text-slate-200 focus:outline-none cursor-pointer"
                        title="Sort products by"
                        aria-label="Sort products by"
                      >
                        <option value="name" className="bg-slate-900 text-slate-200">Description</option>
                        <option value="abcClass" className="bg-slate-900 text-slate-200">ABC Class (A → C)</option>
                        <option value="sku" className="bg-slate-900 text-slate-200">SKU / Barcode</option>
                        <option value="expected" className="bg-slate-900 text-slate-200">Book Qty</option>
                        <option value="minStock" className="bg-slate-900 text-slate-200">Min Stock (Par)</option>
                        <option value="location" className="bg-slate-900 text-slate-200">Location</option>
                      </select>
                      <ChevronDown className="w-3 h-3 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                    </div>

                    <button
                      type="button"
                      onClick={toggleSortOrder}
                      className="px-2 py-1.5 rounded-lg hover:bg-slate-800 text-amber-400 hover:text-amber-300 text-xs font-mono font-bold flex items-center gap-0.5 transition-colors cursor-pointer shrink-0"
                      title={sortOrder === 'asc' ? 'Ascending (Click for Descending)' : 'Descending (Click for Ascending)'}
                      aria-label="Toggle sort direction"
                    >
                      <span>{sortOrder === 'asc' ? 'ASC ↑' : 'DESC ↓'}</span>
                    </button>
                  </div>

                  {/* Filter Button */}
                  {(() => {
                    const isNoLocActive =
                      selectedLocation === 'NO_LOCATION' || filter === 'no_location';
                    const activeFilterCount =
                      (selectedCategory !== 'ALL' ? 1 : 0) +
                      (selectedItemType !== 'ALL' ? 1 : 0) +
                      (selectedVendor !== 'ALL' ? 1 : 0) +
                      (selectedLocation !== 'ALL' || filter === 'no_location' ? 1 : 0) +
                      (abcFilter !== 'ALL' ? 1 : 0) +
                      (filter === 'under_min' ? 1 : 0) +
                      (filter === 'new_items' ? 1 : 0);
                    void isNoLocActive;
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setShowFilterMenu((prev) => !prev);
                        }}
                        className={`px-3 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all cursor-pointer shrink-0 ${
                          showFilterMenu || activeFilterCount > 0
                            ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm shadow-amber-500/20'
                            : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700/80'
                        }`}
                        title="Filter products by category, item type, vendor, location, stock alert, or ABC tier"
                      >
                        <Filter className="w-3.5 h-3.5 shrink-0" />
                        <span>Filter</span>
                        {activeFilterCount > 0 && (
                          <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-slate-950/20 text-[10px] font-mono font-extrabold">
                            {activeFilterCount}
                          </span>
                        )}
                      </button>
                    );
                  })()}
                </div>
              </div>

              {showFilterMenu && (
                <div className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800 flex flex-col gap-3 shadow-lg">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                        Category:
                      </span>
                      <div className="relative min-w-[180px]">
                        <Layers className="w-3.5 h-3.5 text-amber-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                        <select
                          value={selectedCategory}
                          onChange={(e) => setSelectedCategory(e.target.value)}
                          className="w-full appearance-none pl-8 pr-8 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
                          title="Filter products by category"
                        >
                          <option value="ALL">All Categories ({totalItems})</option>
                          {catalogCategories.map((cat) => {
                            const count = categoryCountsMap.get(cat.toLowerCase()) || 0;
                            const friendly = formatCategoryDisplay(cat);
                            const label =
                              friendly.toLowerCase() !== cat.toLowerCase()
                                ? `${friendly} (${cat}) (${count})`
                                : `${cat} (${count})`;
                            return (
                              <option key={`main-cat-${cat}`} value={cat}>
                                {label}
                              </option>
                            );
                          })}
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>

                    {/* Item Type Filter Dropdown */}
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                        Item Type:
                      </span>
                      <div className="relative min-w-[185px]">
                        <Tag className="w-3.5 h-3.5 text-cyan-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                        <select
                          value={selectedItemType}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            setSelectedItemType(e.target.value);
                          }}
                          className="w-full appearance-none pl-8 pr-8 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-cyan-400 cursor-pointer"
                          title="Filter products by item type"
                        >
                          <option value="ALL">All Item Types ({totalItems})</option>
                          {noItemTypeCount > 0 && (
                            <option value="UNASSIGNED">
                              No Item Type ({noItemTypeCount})
                            </option>
                          )}
                          {catalogAndStandardItemTypes.map((typeName) => {
                            const count =
                              itemTypeCountsMap.get(typeName.trim().toLowerCase()) || 0;
                            return (
                              <option key={`filter-item-type-${typeName}`} value={typeName}>
                                {typeName} ({count})
                              </option>
                            );
                          })}
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>

                    {/* Vendor Filter Dropdown */}
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                        Vendor:
                      </span>
                      <div className="relative min-w-[185px]">
                        <Tag className="w-3.5 h-3.5 text-emerald-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                        <select
                          value={selectedVendor}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            setSelectedVendor(e.target.value);
                          }}
                          className="w-full appearance-none pl-8 pr-8 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
                          title="Filter products by vendor"
                        >
                          <option value="ALL">All Vendors ({totalItems})</option>
                          {noVendorCount > 0 && (
                            <option value="NO_VENDOR">
                              No Vendor Assigned ({noVendorCount})
                            </option>
                          )}
                          {catalogVendors.map((vendor) => {
                            const count =
                              vendorCountsMap.get(vendor.trim().toLowerCase()) || 0;
                            return (
                              <option key={`filter-vendor-${vendor}`} value={vendor}>
                                {vendor} ({count})
                              </option>
                            );
                          })}
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>

                    {/* Location Filter Dropdown (with No Location Assigned option) */}
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                        Location:
                      </span>
                      <div className="relative min-w-[195px]">
                        <MapPin className="w-3.5 h-3.5 text-sky-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                        <select
                          value={
                            filter === 'no_location' ? 'NO_LOCATION' : selectedLocation
                          }
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            const val = e.target.value;
                            setSelectedLocation(val);
                            if (filter === 'no_location' && val !== 'NO_LOCATION') {
                              setFilter('all');
                            }
                          }}
                          className="w-full appearance-none pl-8 pr-8 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
                          title="Filter products by location or unassigned location"
                        >
                          <option value="ALL">All Locations ({totalItems})</option>
                          <option value="NO_LOCATION">
                            No Location Assigned ({noLocationCount})
                          </option>
                          {allLocations.map((loc) => {
                            const count =
                              locationCountsMap.get(loc.name.trim().toLowerCase()) || 0;
                            return (
                              <option key={`filter-loc-${loc.id}`} value={loc.name}>
                                {loc.name} ({count})
                              </option>
                            );
                          })}
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>

                    {/* Pareto ABC Inventory Classification Dropdown Filter */}
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                        ABC Tier:
                      </span>
                      <div className="relative min-w-[205px]">
                        <select
                          value={abcFilter}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            setAbcFilter(e.target.value as 'ALL' | 'A' | 'B' | 'C');
                          }}
                          className="w-full appearance-none pl-3 pr-8 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
                          title="Filter products by ABC Inventory Classification tier"
                        >
                          <option value="ALL">All ABC Tiers ({totalItems})</option>
                          <option value="A">
                            Class A · Top 80% ({abcSummary.tiers.A.skuCount})
                          </option>
                          <option value="B">
                            Class B · Next 15% ({abcSummary.tiers.B.skuCount})
                          </option>
                          <option value="C">
                            Class C · Bottom 5% ({abcSummary.tiers.C.skuCount})
                          </option>
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>

                    {/* Under Min Stock & No Location Assigned Filter Buttons */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setFilter((prev) => (prev === 'under_min' ? 'all' : 'under_min'));
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all cursor-pointer shrink-0 ${
                          filter === 'under_min'
                            ? 'bg-rose-500 text-white border-rose-400 shadow-sm shadow-rose-500/20'
                            : underMinCount > 0
                            ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border-rose-500/35'
                            : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border-slate-800'
                        }`}
                        title="Filter products that are below their Minimum Stock (Par) level"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Under Min</span>
                        <span
                          className={`px-1.5 py-0.2 rounded-md text-[10px] font-mono font-extrabold tabular-nums ${
                            filter === 'under_min'
                              ? 'bg-slate-950/30 text-white'
                              : underMinCount > 0
                              ? 'bg-rose-500/25 text-rose-200'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {underMinCount}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          const isCurrentlyNoLoc =
                            selectedLocation === 'NO_LOCATION' || filter === 'no_location';
                          if (isCurrentlyNoLoc) {
                            setSelectedLocation('ALL');
                            if (filter === 'no_location') setFilter('all');
                          } else {
                            setSelectedLocation('NO_LOCATION');
                          }
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all cursor-pointer shrink-0 ${
                          selectedLocation === 'NO_LOCATION' || filter === 'no_location'
                            ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm shadow-amber-500/20'
                            : noLocationCount > 0
                            ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border-amber-500/35'
                            : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border-slate-800'
                        }`}
                        title="Filter products that have no location assigned"
                      >
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span>No Location Assigned</span>
                        <span
                          className={`px-1.5 py-0.2 rounded-md text-[10px] font-mono font-extrabold tabular-nums ${
                            selectedLocation === 'NO_LOCATION' || filter === 'no_location'
                              ? 'bg-slate-950/25 text-slate-950'
                              : noLocationCount > 0
                              ? 'bg-amber-500/25 text-amber-200'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {noLocationCount}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setFilter((prev) => (prev === 'new_items' ? 'all' : 'new_items'));
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all cursor-pointer shrink-0 ${
                          filter === 'new_items'
                            ? 'bg-purple-500 text-white border-purple-400 shadow-sm shadow-purple-500/20'
                            : newItemsCount > 0
                            ? 'bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 border-purple-500/35'
                            : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border-slate-800'
                        }`}
                        title="Filter products flagged as New / Unplanned Items"
                      >
                        <Plus className="w-3.5 h-3.5 shrink-0" />
                        <span>New / Unplanned</span>
                        <span
                          className={`px-1.5 py-0.2 rounded-md text-[10px] font-mono font-extrabold tabular-nums ${
                            filter === 'new_items'
                              ? 'bg-slate-950/30 text-white'
                              : newItemsCount > 0
                              ? 'bg-purple-500/25 text-purple-200'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {newItemsCount}
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 self-end ml-auto shrink-0">
                    {(selectedCategory !== 'ALL' ||
                      selectedItemType !== 'ALL' ||
                      selectedVendor !== 'ALL' ||
                      selectedLocation !== 'ALL' ||
                      abcFilter !== 'ALL' ||
                      filter !== 'all' ||
                      searchQuery) && (
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setSelectedCategory('ALL');
                          setSelectedItemType('ALL');
                          setSelectedVendor('ALL');
                          setSelectedLocation('ALL');
                          setAbcFilter('ALL');
                          setFilter('all');
                          setSearchQuery('');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-400 text-xs font-semibold border border-slate-800 transition-colors cursor-pointer"
                      >
                        Reset Filters
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowFilterMenu(false)}
                      className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-800 transition-colors cursor-pointer"
                      title="Close filters"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 pt-3 sm:pt-4 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-8 space-y-3 sm:space-y-4">
        {viewMode === 'editor' ? (
          <ProductEditor
            session={session}
            initialSelectedProduct={editorTargetProduct}
            onSaveProduct={onSaveEditedProduct}
            onBulkSaveProducts={onBulkSaveProducts}
            onDeleteProducts={onDeleteProducts}
            onOpenCountScreen={onOpenCountScreen}
            onEditProductModal={onEditProductModal}
            onBackToCatalog={() => setViewMode('table')}
          />
        ) : (
          <>

            {/* Items Section */}
            {sortedItems.length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
                <div className="text-center py-12 px-4 space-y-3">
                  <FileSpreadsheet className="w-12 h-12 text-slate-600 mx-auto" />
                  <h4 className="text-base font-bold text-white">No Items Found</h4>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto">
                    {totalItems === 0
                      ? 'No items in this session yet. Import a list from an .XLS or CSV file or add a product to get started.'
                      : 'No items match your active search and filter conditions.'}
                  </p>
                  {totalItems === 0 && (
                    <div className="flex flex-wrap items-center justify-center gap-2.5 mt-2">
                      <button
                        type="button"
                        onClick={onOpenAddProduct}
                        className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer shadow-md shadow-amber-500/20 flex items-center gap-1.5"
                      >
                        <Plus className="w-4 h-4 stroke-[2.5]" />
                        <span>Add Product Manually</span>
                      </button>
                      <button
                        type="button"
                        onClick={onOpenImport}
                        className="px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer border border-slate-700"
                      >
                        Import .XLS / CSV Catalog
                      </button>
                      {onSyncFromDb && (
                        <button
                          type="button"
                          onClick={onSyncFromDb}
                          className="px-5 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 font-bold text-xs cursor-pointer border border-emerald-500/30 flex items-center gap-1.5"
                        >
                          <Database className="w-4 h-4 text-emerald-400" />
                          <span>Load from Local Offline DB ({localDbCount ?? 0})</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                {/* Mobile Distinct Bordered Cards */}
                <div className="md:hidden space-y-3">
                  {paginatedItems.map((item) => (
                    <MobileProductCard
                      key={`mobile-item-${item.id}`}
                      item={item}
                      abcAnalysis={getItemAbcAnalysis(item, abcMap)}
                      onViewProduct={setViewingProduct}
                      onOpenSalesGraph={setGraphProduct}
                      onEditProduct={onEditProductModal}
                      onCommitMinStock={commitInlineMinStock}
                    />
                  ))}
                </div>

                {/* Desktop Table Container */}
                <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400 font-mono text-[11px] select-none">
                          <th
                            className="py-3 px-4 cursor-pointer hover:text-white"
                            onClick={() => toggleSort('sku')}
                          >
                            <div className="flex items-center gap-1.5">
                              <span>Barcode / SKU</span>
                              <ArrowUpDown className="w-3 h-3" />
                            </div>
                          </th>
                          <th
                            className="py-3 px-4 text-right cursor-pointer hover:text-white"
                            onClick={() => toggleSort('vendorSku')}
                          >
                            <div className="flex items-center justify-end gap-1.5">
                              <span>Vendor SKU</span>
                              <ArrowUpDown className="w-3 h-3" />
                            </div>
                          </th>
                          <th
                            className="py-3 px-4 cursor-pointer hover:text-white"
                            onClick={() => toggleSort('name')}
                          >
                            <div className="flex items-center gap-1.5">
                              <span>Product Description</span>
                              <ArrowUpDown className="w-3 h-3" />
                            </div>
                          </th>
                          <th
                            className="py-3 px-4 cursor-pointer hover:text-white"
                            onClick={() => toggleSort('location')}
                          >
                            <div className="flex items-center gap-1.5">
                              <span>Location / Category</span>
                              <ArrowUpDown className="w-3 h-3" />
                            </div>
                          </th>
                          <th
                            className="py-3 px-4 text-center cursor-pointer hover:text-white"
                            onClick={() => toggleSort('expected')}
                          >
                            <div className="flex items-center justify-center gap-1.5">
                              <span>Book Qty</span>
                              <ArrowUpDown className="w-3 h-3" />
                            </div>
                          </th>
                          <th
                            className="py-3 px-4 text-center cursor-pointer hover:text-white"
                            onClick={() => toggleSort('minStock')}
                          >
                            <div className="flex items-center justify-center gap-1.5">
                              <span>Min Stock</span>
                              <ArrowUpDown className="w-3 h-3" />
                            </div>
                          </th>
                          <th
                            className="py-3 px-4 text-right cursor-pointer hover:text-white"
                            onClick={() => toggleSort('sellingPrice')}
                          >
                            <div className="flex items-center justify-end gap-1.5">
                              <span>Day / Night Price</span>
                              <ArrowUpDown className="w-3 h-3" />
                            </div>
                          </th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {paginatedItems.map((item) => (
                          <DesktopProductRow
                            key={item.id}
                            item={item}
                            abcAnalysis={getItemAbcAnalysis(item, abcMap)}
                            onViewProduct={setViewingProduct}
                            onOpenSalesGraph={setGraphProduct}
                            onEditProduct={onEditProductModal}
                            onCommitMinStock={commitInlineMinStock}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Bottom Pagination & Per-Page Bar */}
                <div className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 shadow-lg flex flex-col gap-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    {/* Items Per Page Small Dropdown (25, 50, 100, All) */}
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor="products-page-size-select"
                        className="text-xs font-mono font-bold text-slate-400 whitespace-nowrap"
                      >
                        Items per page:
                      </label>
                      <div className="relative">
                        <select
                          id="products-page-size-select"
                          value={String(pageSize)}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            const val = e.target.value;
                            setPageSize(val === 'ALL' ? 'ALL' : (Number(val) as ProductsPageSize));
                          }}
                          className="appearance-none pl-3 pr-7 py-1.5 bg-slate-950 border border-slate-800 hover:border-slate-700 focus:border-amber-400 rounded-xl text-xs font-mono font-extrabold text-amber-400 focus:outline-none cursor-pointer"
                        >
                          <option value="25" className="bg-slate-900 text-slate-200">
                            25
                          </option>
                          <option value="50" className="bg-slate-900 text-slate-200">
                            50
                          </option>
                          <option value="100" className="bg-slate-900 text-slate-200">
                            100
                          </option>
                          <option value="ALL" className="bg-slate-900 text-slate-200">
                            All
                          </option>
                        </select>
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                      </div>
                    </div>

                    {/* Showing X–Y of Z & Total Book Qty */}
                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 text-xs font-mono text-slate-400">
                      <span>
                        Showing{' '}
                        <strong className="text-white tabular-nums">
                          {sortedItems.length === 0 ? 0 : pageStartIndex + 1}–{pageEndIndex}
                        </strong>{' '}
                        of <strong className="text-white tabular-nums">{sortedItems.length}</strong>
                        {sortedItems.length !== totalItems ? ` (${totalItems} total)` : ''} items
                      </span>
                      <span className="text-slate-600 hidden sm:inline">·</span>
                      <span className="font-bold text-white tabular-nums">
                        Total Book Qty: {totalExpectedUnits}
                      </span>
                    </div>
                  </div>

                  {/* Page Navigation Controls */}
                  {pageSize !== 'ALL' && totalPages > 1 && (
                    <div className="flex items-center justify-between gap-1.5 pt-2.5 border-t border-slate-800/80 flex-nowrap w-full">
                      <button
                        type="button"
                        disabled={safeCurrentPage <= 1}
                        onClick={() => handlePageChange(safeCurrentPage - 1)}
                        aria-label="Previous page"
                        title="Previous page"
                        className="w-9 h-9 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none border border-slate-800 text-slate-200 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>

                      <div className="flex items-center justify-center gap-1 flex-nowrap min-w-0 overflow-x-auto">
                        {visiblePageNumbers[0] > 1 && (
                          <>
                            <button
                              type="button"
                              onClick={() => handlePageChange(1)}
                              className="min-w-[32px] sm:min-w-[36px] h-9 px-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs font-mono font-bold text-slate-300 shrink-0 cursor-pointer"
                            >
                              1
                            </button>
                            {visiblePageNumbers[0] > 2 && (
                              <span className="px-0.5 text-xs font-mono text-slate-500 shrink-0">
                                …
                              </span>
                            )}
                          </>
                        )}

                        {visiblePageNumbers.map((pageNum) => (
                          <button
                            key={pageNum}
                            type="button"
                            onClick={() => handlePageChange(pageNum)}
                            className={`min-w-[32px] sm:min-w-[36px] h-9 px-2 rounded-xl text-xs font-mono font-extrabold shrink-0 transition-colors cursor-pointer ${
                              pageNum === safeCurrentPage
                                ? 'bg-amber-500 text-slate-950 shadow-sm'
                                : 'bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300'
                            }`}
                          >
                            {pageNum}
                          </button>
                        ))}

                        {visiblePageNumbers[visiblePageNumbers.length - 1] < totalPages && (
                          <>
                            {visiblePageNumbers[visiblePageNumbers.length - 1] < totalPages - 1 && (
                              <span className="px-0.5 text-xs font-mono text-slate-500 shrink-0">
                                …
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handlePageChange(totalPages)}
                              className="min-w-[32px] sm:min-w-[36px] h-9 px-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs font-mono font-bold text-slate-300 shrink-0 cursor-pointer"
                            >
                              {totalPages}
                            </button>
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={safeCurrentPage >= totalPages}
                        onClick={() => handlePageChange(safeCurrentPage + 1)}
                        aria-label="Next page"
                        title="Next page"
                        className="w-9 h-9 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none border border-slate-800 text-slate-200 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </main>

      {/* Product Information Card Modal (opens when clicking an item row/card) */}
      {viewingProduct && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto overscroll-contain flex p-3 sm:p-4"
          onClick={() => setViewingProduct(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="my-auto mx-auto w-full max-w-lg max-h-[calc(100dvh-1.5rem)] overflow-y-auto overscroll-contain bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-2xl space-y-4"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div className="min-w-0 flex-1">
                <span className="text-[12px] font-mono uppercase tracking-wider text-amber-400 font-bold block">
                  Product Information
                </span>
                <h3 className="text-[16px] font-extrabold text-white mt-0.5 leading-snug break-words [overflow-wrap:anywhere]">
                  {toTitleCase(viewingProduct.name)}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setViewingProduct(null);
                }}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                title="Close product information"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Details Grid */}
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="col-span-2 bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <span className="text-[12px] font-mono uppercase text-slate-400 shrink-0">
                    Primary Barcode / SKU:
                  </span>
                  <span className="font-mono font-bold text-[15px] text-amber-400 break-all">
                    {viewingProduct.sku}
                  </span>
                </div>
                {viewingProduct.caseBarcode && (
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-[12px] font-mono uppercase text-slate-400 shrink-0">
                      Case Barcode:
                    </span>
                    <span className="font-mono font-bold text-[14px] text-sky-300 break-all">
                      {viewingProduct.caseBarcode}
                    </span>
                    {viewingProduct.unitsPerCase && viewingProduct.unitsPerCase > 0 && (
                      <span className="text-[11px] font-mono text-sky-400/90">
                        (+{viewingProduct.unitsPerCase} units/case)
                      </span>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-start">
                  {(() => {
                    const modalAbc = getItemAbcAnalysis(viewingProduct, abcMap);
                    return (
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-extrabold border ${getAbcBadgeClasses(
                          modalAbc.abcClass
                        )}`}
                      >
                        Class {modalAbc.abcClass} ·{' '}
                        {modalAbc.abcClass === 'A'
                          ? 'Top 80% Value'
                          : modalAbc.abcClass === 'B'
                          ? 'Middle 15% Value'
                          : 'Bottom 5% Value'}
                      </span>
                    );
                  })()}
                </div>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[12px] font-mono uppercase text-slate-400 block">
                  Book Quantity
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-extrabold text-sm text-white tabular-nums">
                    {viewingProduct.expectedQty} {viewingProduct.unit || 'ea'}
                  </span>
                  {isItemUnderMin(viewingProduct) && (
                    <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 font-mono text-[10px] font-bold">
                      Under Min
                    </span>
                  )}
                </div>
              </div>

              <ModalMinStockControl
                item={viewingProduct}
                onCommit={commitInlineMinStock}
              />

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[12px] font-mono uppercase text-slate-400 block">
                  Items per Case
                </span>
                <span className="font-mono font-bold text-sm text-amber-300 tabular-nums block">
                  {viewingProduct.unitsPerCase !== undefined && viewingProduct.unitsPerCase > 0
                    ? `${viewingProduct.unitsPerCase} ${viewingProduct.unit || 'ea'} / case`
                    : '—'}
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Size
                </span>
                <span className="font-mono font-bold text-slate-200 block break-words">
                  {viewingProduct.size || '—'}
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Category
                </span>
                <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">
                    {formatCategoryDisplay(viewingProduct.category)}
                  </span>
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Item Type
                </span>
                <span className="font-semibold text-cyan-300 flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span className="truncate">
                    {viewingProduct.itemType || '—'}
                  </span>
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Location
                </span>
                <span className="font-semibold text-slate-200 block">
                  {viewingProduct.location || '—'}
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Vendor
                </span>
                <span className="font-semibold text-amber-300/90 block">
                  {(viewingProduct.vendor &&
                    (resolveVendorDisplayName(viewingProduct.vendor) ||
                      viewingProduct.vendor)) ||
                    '—'}
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Vendor SKU
                </span>
                <span className="font-mono font-semibold text-slate-200 block break-all">
                  {viewingProduct.vendorSku || '—'}
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Unit Cost
                </span>
                <span className="font-mono font-bold text-slate-200 tabular-nums block">
                  {viewingProduct.cost !== undefined ? `$${viewingProduct.cost.toFixed(2)}` : '—'}
                </span>
              </div>

              <div className="bg-slate-950 border border-amber-500/30 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-amber-300 block">
                  Day Price
                </span>
                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                  <span className="font-mono font-bold text-amber-300 tabular-nums">
                    {viewingProduct.dayPrice !== undefined
                      ? `$${viewingProduct.dayPrice.toFixed(2)}`
                      : '—'}
                  </span>
                  {viewingProduct.dayPrice !== undefined &&
                    viewingProduct.dayPrice > 0 &&
                    viewingProduct.cost !== undefined &&
                    viewingProduct.cost >= 0 && (() => {
                      const dayMargin =
                        ((viewingProduct.dayPrice - viewingProduct.cost) /
                          viewingProduct.dayPrice) *
                        100;
                      const marginColor =
                        dayMargin < 0
                          ? 'text-rose-400'
                          : dayMargin < 15
                          ? 'text-amber-300/90'
                          : 'text-emerald-400/90';
                      return (
                        <span
                          className={`font-mono text-[11px] font-bold tabular-nums ${marginColor}`}
                          title="Gross Margin %"
                        >
                          {dayMargin.toFixed(1)}%
                        </span>
                      );
                    })()}
                </div>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Night Price
                </span>
                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                  <span className="font-mono font-bold text-emerald-400 tabular-nums">
                    {viewingProduct.sellingPrice !== undefined
                      ? `$${viewingProduct.sellingPrice.toFixed(2)}`
                      : '—'}
                  </span>
                  {viewingProduct.sellingPrice !== undefined &&
                    viewingProduct.sellingPrice > 0 &&
                    viewingProduct.cost !== undefined &&
                    viewingProduct.cost >= 0 && (() => {
                      const nightMargin =
                        ((viewingProduct.sellingPrice - viewingProduct.cost) /
                          viewingProduct.sellingPrice) *
                        100;
                      const marginColor =
                        nightMargin < 0
                          ? 'text-rose-400'
                          : nightMargin < 15
                          ? 'text-amber-300/90'
                          : 'text-emerald-400/90';
                      return (
                        <span
                          className={`font-mono text-[11px] font-bold tabular-nums ${marginColor}`}
                          title="Gross Margin %"
                        >
                          {nightMargin.toFixed(1)}%
                        </span>
                      );
                    })()}
                </div>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Total Book Value
                </span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums block">
                  {viewingProduct.cost !== undefined
                    ? `$${(viewingProduct.expectedQty * viewingProduct.cost).toFixed(2)}`
                    : '—'}
                </span>
              </div>

              <div className="bg-slate-950 border border-emerald-500/30 rounded-xl p-3 space-y-1">
                <span className="text-[10px] font-mono uppercase text-emerald-300 block">
                  Tracked Sales &amp; Velocity
                </span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums block">
                  {Math.max(
                    viewingProduct.totalUnitsSoldTracked ?? 0,
                    abcMap.get(viewingProduct.id)?.unitsSold ?? 0
                  )}{' '}
                  sold
                  {viewingProduct.avgDailySales !== undefined && viewingProduct.avgDailySales > 0
                    ? ` · ${viewingProduct.avgDailySales.toFixed(2)}/day`
                    : ''}
                </span>
                {viewingProduct.lastImportSalesDelta?.unitsSold !== undefined &&
                  viewingProduct.lastImportSalesDelta.unitsSold > 0 && (
                    <span className="text-[10px] font-mono text-amber-300 block">
                      Last import delta: +{viewingProduct.lastImportSalesDelta.unitsSold} sold
                    </span>
                  )}
              </div>
            </div>

            {viewingProduct.alternateBarcodes && viewingProduct.alternateBarcodes.length > 0 && (
              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1.5 text-xs">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Alternate Barcodes ({viewingProduct.alternateBarcodes.length})
                </span>
                <div className="flex flex-wrap gap-1.5 font-mono text-amber-300">
                  {viewingProduct.alternateBarcodes.map((alt) => (
                    <span
                      key={alt}
                      className="px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-800"
                    >
                      {alt}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {viewingProduct.notes && (
              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1 text-xs">
                <span className="text-[10px] font-mono uppercase text-slate-400 block">
                  Notes
                </span>
                <p className="text-slate-300 whitespace-pre-wrap leading-relaxed">
                  {viewingProduct.notes}
                </p>
              </div>
            )}

            {/* Modal Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  const target = viewingProduct;
                  setViewingProduct(null);
                  soundFx.playKeyClick();
                  setGraphProduct(target);
                }}
                className="px-4 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-95 text-emerald-300 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap shrink-0"
              >
                <BarChart3 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Sales Graph</span>
              </button>

              <div className="flex items-stretch gap-2 ml-auto">
                <button
                  type="button"
                  onClick={() => {
                    const target = viewingProduct;
                    setViewingProduct(null);
                    soundFx.playKeyClick();
                    onEditProductModal(target);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 whitespace-nowrap self-stretch transition-all cursor-pointer shadow-md shadow-amber-500/20"
                >
                  <Pencil className="w-3.5 h-3.5 shrink-0" />
                  <span>Edit Product</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Product Sales Graph Modal */}
      {graphProduct && (
        <ProductSalesGraphModal
          item={graphProduct}
          onClose={() => setGraphProduct(null)}
          onOpenSalesCsvUpload={onOpenSalesCsvUpload}
          onEditProduct={(prod) => onEditProductModal(prod)}
        />
      )}
    </div>
  );
}
