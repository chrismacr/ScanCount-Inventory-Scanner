import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Receipt,
  Upload,
  Sparkles,
  Download,
  Trash2,
  Search,
  ShoppingCart,
  TrendingUp,
  BarChart3,
  SlidersHorizontal,
  Building2,
  Plus,
  Minus,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  PackagePlus,
} from 'lucide-react';
import { InventoryItem, InventorySession, MicroBizSaleRecord } from '../types/inventory';
import {
  getMicroBizSalesSync,
  onMicroBizSalesChanged,
  clearMicroBizSalesRecords,
  computeProductSalesMetricsMap,
  computeAutoReorderSuggestions,
  queueItemsToScanToOrder,
  AutoReorderUrgency,
} from '../services/localProductDb';
import {
  syncMicroBizSalesFromLocalBuffer,
  getMicroBizPosSyncConfig,
  syncMicroBizInvoiceDbfFromSharedLink,
  syncMicroBizPoHiFromSharedLink,
  syncMicroBizPoHiFromLocalBuffer,
} from '../services/googleDrive';
import {
  createSampleMicroBizTransDbfBuffer,
  readFileAsTailTrimmedDbfBuffer,
  getSaleRecordEffectiveTimeBounds,
} from '../utils/dbfParser';
import { downloadCsvFile } from '../utils/csvParser';
import { getEffectiveBrandPrefix, getEffectiveCompanyName } from '../utils/branding';
import { soundFx } from '../utils/audio';
import { toTitleCase, normalizeSearchQuery, matchesSearch } from '../utils/textUtils';
import { resolveVendorDisplayName } from '../utils/categories';
import { AppTopBar } from './AppTopBar';
import {
  AbcFilterTier,
  computeAbcClassificationMap,
  getItemAbcAnalysis,
  getAbcBadgeClasses,
  getAbcRankWeight,
} from '../utils/abcClassification';

export type SalesAndReorderMode = 'reorder' | 'sales';

interface SalesAndReorderPanelProps {
  items: InventoryItem[];
  mode: SalesAndReorderMode;
  onModeChange?: (mode: SalesAndReorderMode) => void;
  onEditProductModal?: (item: InventoryItem) => void;
  onOpenScanToOrder?: () => void;
  onOpenSalesForecast?: () => void;
  showModeSwitcher?: boolean;
}

export function SalesAndReorderPanel({
  items,
  mode,
  onModeChange,
  onEditProductModal,
  onOpenScanToOrder,
  onOpenSalesForecast,
  showModeSwitcher = true,
}: SalesAndReorderPanelProps) {
  const [salesRecords, setSalesRecords] = useState<MicroBizSaleRecord[]>(() =>
    getMicroBizSalesSync()
  );
  const [salesWindowDays, setSalesWindowDays] = useState<number>(30);
  const [salesSourceFilter, setSalesSourceFilter] = useState<
    'all' | 'invoice_dbf' | 'po_hi_negative' | 'receipts' | 'deltas'
  >('all');
  const [priceTierFilter, setPriceTierFilter] = useState<'all' | 'day' | 'night'>('all');
  const [salesSearch, setSalesSearch] = useState<string>('');
  const [invoiceGdriveUrl, setInvoiceGdriveUrl] = useState<string>(
    () => getMicroBizPosSyncConfig().invoiceDbfSharedUrl || ''
  );
  const [poHiGdriveUrl, setPoHiGdriveUrl] = useState<string>(
    () => getMicroBizPosSyncConfig().poHiDbfSharedUrl || ''
  );
  const [isSyncingInvoiceUrl, setIsSyncingInvoiceUrl] = useState<boolean>(false);
  const [isSyncingPoHiUrl, setIsSyncingPoHiUrl] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<{
    message: string;
    type: 'success' | 'info' | 'error';
    showOrderLink?: boolean;
  } | null>(null);
  const salesFileInputRef = useRef<HTMLInputElement | null>(null);
  const poHiFileInputRef = useRef<HTMLInputElement | null>(null);

  // Dashboard Chart Controls
  const [dailyChartMetric, setDailyChartMetric] = useState<'revenue' | 'units'>('revenue');
  const [breakdownDimension, setBreakdownDimension] = useState<'category' | 'vendor'>('category');
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [topSellerSort, setTopSellerSort] = useState<'units' | 'revenue' | 'velocity' | 'supply'>(
    'units'
  );

  // Auto-Reorder Interactive Parameters
  const [targetDaysOfSupply, setTargetDaysOfSupply] = useState<number>(7);
  const [safetyStockDays, setSafetyStockDays] = useState<number>(3);
  const [includeCountShortages, setIncludeCountShortages] = useState<boolean>(true);
  const [subtractOnOrder, setSubtractOnOrder] = useState<boolean>(true);
  const [roundToCasePack, setRoundToCasePack] = useState<boolean>(true);
  const [urgencyFilter, setUrgencyFilter] = useState<'all' | AutoReorderUrgency>('all');
  const [abcFilter, setAbcFilter] = useState<AbcFilterTier>('ALL');
  const [prioritizeClassA, setPrioritizeClassA] = useState<boolean>(true);
  const [vendorFilter, setVendorFilter] = useState<string>('ALL');
  const [reorderSearch, setReorderSearch] = useState<string>('');
  const [groupByVendor, setGroupByVendor] = useState<boolean>(true);
  const [poVersionTick, setPoVersionTick] = useState<number>(0);

  const abcMap = useMemo(
    () => computeAbcClassificationMap(items, salesRecords),
    [items, salesRecords]
  );

  // Per-item quantity overrides and selection set for Auto-Reorder
  const [customOrderQtys, setCustomOrderQtys] = useState<Record<string, number>>({});
  const [selectedSkus, setSelectedSkus] = useState<Set<string>>(new Set());
  const hasInitializedSelectionRef = useRef<boolean>(false);

  useEffect(() => {
    setSalesRecords(getMicroBizSalesSync());
    const unsubSales = onMicroBizSalesChanged(() => {
      setSalesRecords(getMicroBizSalesSync());
    });
    const handlePoChanged = () => setPoVersionTick((t) => t + 1);
    window.addEventListener('scancount_receiving_invoices_changed', handlePoChanged);
    return () => {
      unsubSales();
      window.removeEventListener('scancount_receiving_invoices_changed', handlePoChanged);
    };
  }, []);

  // Filtered sales records for active time window, source, and Day/Night price tier
  const filteredSalesRecords = useMemo(() => {
    const now = Date.now();
    const cutoff = salesWindowDays > 0 ? now - salesWindowDays * 24 * 60 * 60 * 1000 : 0;
    const q = normalizeSearchQuery(mode === 'sales' ? salesSearch : reorderSearch);

    return salesRecords.filter((rec) => {
      if (salesSourceFilter === 'invoice_dbf' && rec.source !== 'invoice_dbf') return false;
      if (salesSourceFilter === 'po_hi_negative' && rec.source !== 'po_hi_negative') return false;
      if (salesSourceFilter === 'receipts' && rec.source === 'product_delta') return false;
      if (salesSourceFilter === 'deltas' && rec.source !== 'product_delta') return false;
      if (mode === 'sales' && priceTierFilter !== 'all') {
        if (rec.priceTier !== priceTierFilter) return false;
      }
      if (cutoff > 0) {
        const bounds = getSaleRecordEffectiveTimeBounds(rec.timestamp);
        if (bounds.valid && bounds.endOfDayMs < cutoff) return false;
      }
      if (mode === 'sales' && q) {
        const itemName = rec.itemName || (rec as any).name || '';
        const matchSku = matchesSearch(rec.sku, q);
        const matchName = matchesSearch(itemName, q);
        const resolvedRecVendor = resolveVendorDisplayName(rec.vendor) || rec.vendor || '';
        const matchVendor = matchesSearch(resolvedRecVendor, q);
        const matchCat = matchesSearch(rec.category, q);
        const matchInv = matchesSearch(rec.invoiceNumber, q);
        return matchSku || matchName || matchVendor || matchCat || matchInv;
      }
      return true;
    });
  }, [
    salesRecords,
    salesWindowDays,
    salesSourceFilter,
    priceTierFilter,
    salesSearch,
    reorderSearch,
    mode,
  ]);

  // Compute Auto-Reorder Suggestions from expected/counted stock + sales velocity + open POs
  const allReorderSuggestions = useMemo(
    () =>
      computeAutoReorderSuggestions(items, filteredSalesRecords, {
        windowDays: salesWindowDays > 0 ? salesWindowDays : 30,
        targetDaysOfSupply,
        safetyStockDays,
        includeCountShortages,
        subtractOnOrder,
        roundToCasePack,
      }),
    [
      items,
      filteredSalesRecords,
      salesWindowDays,
      targetDaysOfSupply,
      safetyStockDays,
      includeCountShortages,
      subtractOnOrder,
      roundToCasePack,
      poVersionTick,
    ]
  );

  // Auto-select all reorder candidates on first load or when suggestions populate
  useEffect(() => {
    if (!hasInitializedSelectionRef.current && allReorderSuggestions.length > 0) {
      hasInitializedSelectionRef.current = true;
      setSelectedSkus(new Set(allReorderSuggestions.map((s) => s.sku)));
    }
  }, [allReorderSuggestions]);

  const getEffectiveOrderQty = (
    sku: string,
    suggested: number,
    unitsPerCase?: number
  ): number => {
    const minQty = unitsPerCase && unitsPerCase > 1 ? Math.round(unitsPerCase) : 1;
    if (customOrderQtys[sku] !== undefined) {
      return Math.max(minQty, customOrderQtys[sku]);
    }
    return Math.max(minQty, suggested);
  };

  // Vendor list for reorder filter dropdown
  const availableReorderVendors = useMemo(() => {
    const map = new Map<string, { count: number; cost: number }>();
    for (const s of allReorderSuggestions) {
      const qty = getEffectiveOrderQty(s.sku, s.suggestedReorderQty, s.unitsPerCase);
      const lineCost = qty * s.unitCost;
      const prev = map.get(s.vendor) || { count: 0, cost: 0 };
      map.set(s.vendor, { count: prev.count + 1, cost: prev.cost + lineCost });
    }
    return Array.from(map.entries())
      .map(([vendor, data]) => ({ vendor, ...data }))
      .sort((a, b) => a.vendor.localeCompare(b.vendor));
  }, [allReorderSuggestions, customOrderQtys]);

  // Filtered reorder suggestions (with Class A prioritization when enabled)
  const filteredReorderSuggestions = useMemo(() => {
    const q = normalizeSearchQuery(reorderSearch);
    const list = allReorderSuggestions.filter((s) => {
      if (urgencyFilter !== 'all' && s.urgency !== urgencyFilter) return false;
      if (vendorFilter !== 'ALL' && s.vendor !== vendorFilter) return false;
      if (abcFilter !== 'ALL') {
        const itemAbc = getItemAbcAnalysis(s.item, abcMap).abcClass;
        if (itemAbc !== abcFilter) return false;
      }
      if (q) {
        const matchSku = matchesSearch(s.sku, q);
        const matchVSku = matchesSearch(s.vendorSku, q);
        const matchName = matchesSearch(s.name, q);
        const matchVendor = matchesSearch(s.vendor, q);
        const matchCat = matchesSearch(s.category, q);
        return matchSku || matchVSku || matchName || matchVendor || matchCat;
      }
      return true;
    });

    if (prioritizeClassA) {
      return [...list].sort((a, b) => {
        const abcA = getItemAbcAnalysis(a.item, abcMap).abcClass;
        const abcB = getItemAbcAnalysis(b.item, abcMap).abcClass;
        const weightDiff = getAbcRankWeight(abcA) - getAbcRankWeight(abcB);
        if (weightDiff !== 0) return weightDiff;
        return b.suggestedReorderQty * b.unitCost - a.suggestedReorderQty * a.unitCost;
      });
    }
    return list;
  }, [
    allReorderSuggestions,
    urgencyFilter,
    vendorFilter,
    abcFilter,
    reorderSearch,
    prioritizeClassA,
    abcMap,
  ]);

  // Vendor-grouped reorder suggestions
  const vendorGroupedSuggestions = useMemo(() => {
    const groups = new Map<
      string,
      {
        vendor: string;
        items: typeof filteredReorderSuggestions;
        totalUnits: number;
        totalCost: number;
      }
    >();

    for (const s of filteredReorderSuggestions) {
      const qty = getEffectiveOrderQty(s.sku, s.suggestedReorderQty, s.unitsPerCase);
      const lineCost = qty * s.unitCost;
      const existing = groups.get(s.vendor);
      if (existing) {
        existing.items.push(s);
        existing.totalUnits += qty;
        existing.totalCost += lineCost;
      } else {
        groups.set(s.vendor, {
          vendor: s.vendor,
          items: [s],
          totalUnits: qty,
          totalCost: lineCost,
        });
      }
    }

    return Array.from(groups.values()).sort((a, b) => {
      if (a.vendor === 'Unassigned Vendor') return 1;
      if (b.vendor === 'Unassigned Vendor') return -1;
      return a.vendor.localeCompare(b.vendor);
    });
  }, [filteredReorderSuggestions, customOrderQtys]);

  // Reorder Summary KPIs
  const reorderKpis = useMemo(() => {
    let totalUnits = 0;
    let totalCost = 0;
    let criticalCount = 0;
    let shortageCount = 0;
    let selectedCount = 0;
    let selectedUnits = 0;
    let selectedCost = 0;
    const vendorSet = new Set<string>();

    for (const s of filteredReorderSuggestions) {
      const qty = getEffectiveOrderQty(s.sku, s.suggestedReorderQty, s.unitsPerCase);
      const cost = qty * s.unitCost;
      totalUnits += qty;
      totalCost += cost;
      vendorSet.add(s.vendor);
      if (s.urgency === 'critical') criticalCount++;
      if (s.expectedShortage > 0) shortageCount++;

      if (selectedSkus.has(s.sku)) {
        selectedCount++;
        selectedUnits += qty;
        selectedCost += cost;
      }
    }

    return {
      totalCandidates: filteredReorderSuggestions.length,
      totalUnits,
      totalCost,
      criticalCount,
      shortageCount,
      vendorCount: vendorSet.size,
      selectedCount,
      selectedUnits,
      selectedCost,
    };
  }, [filteredReorderSuggestions, customOrderQtys, selectedSkus]);

  // Sales Metrics Map for Dashboard
  const salesMetricsBySku = useMemo(
    () =>
      computeProductSalesMetricsMap(
        items,
        filteredSalesRecords,
        salesWindowDays > 0 ? salesWindowDays : 30,
        targetDaysOfSupply + safetyStockDays
      ),
    [items, filteredSalesRecords, salesWindowDays, targetDaysOfSupply, safetyStockDays]
  );

  // Top-selling products table
  const topSellingProducts = useMemo(() => {
    const q = normalizeSearchQuery(salesSearch);
    const list = items
      .map((item) => {
        const m = salesMetricsBySku.get(item.sku.trim().toLowerCase());
        const unitsSold = m ? m.unitsSoldWindow : 0;
        const revenue = m ? m.revenueWindow : 0;
        const profit = m ? m.profitWindow : 0;
        const velocity = m ? m.avgDailyVelocity : 0;
        const daysOfSupply = m ? m.daysOfSupply : null;
        const suggestedReorderQty = m ? m.suggestedReorderQty : 0;
        const lastSoldAt = m?.lastSoldAt || item.lastSoldAt;
        return {
          item,
          unitsSold,
          revenue,
          profit,
          velocity,
          daysOfSupply,
          suggestedReorderQty,
          lastSoldAt,
        };
      })
      .filter((row) => {
        if (
          row.unitsSold <= 0 &&
          (row.item.unitsSoldMtd || 0) <= 0 &&
          (row.item.unitsSoldYtd || 0) <= 0
        ) {
          return false;
        }
        if (q) {
          const s = matchesSearch(row.item.sku, q);
          const n = matchesSearch(row.item.name, q);
          const resolvedVen =
            resolveVendorDisplayName(row.item.vendor) || row.item.vendor || '';
          const v = matchesSearch(resolvedVen, q);
          const c = matchesSearch(row.item.category, q);
          return s || n || v || c;
        }
        return true;
      });

    return list.sort((a, b) => {
      if (topSellerSort === 'revenue') return b.revenue - a.revenue || b.unitsSold - a.unitsSold;
      if (topSellerSort === 'velocity') return b.velocity - a.velocity || b.unitsSold - a.unitsSold;
      if (topSellerSort === 'supply') {
        const dA = a.daysOfSupply ?? 99999;
        const dB = b.daysOfSupply ?? 99999;
        return dA - dB || b.velocity - a.velocity;
      }
      return b.unitsSold - a.unitsSold || b.revenue - a.revenue;
    });
  }, [items, salesMetricsBySku, salesSearch, topSellerSort]);

  // Sales Overview KPIs
  const salesOverviewKpis = useMemo(() => {
    let totalUnits = 0;
    let totalRevenue = 0;
    let totalProfit = 0;
    const skuSet = new Set<string>();

    for (const rec of filteredSalesRecords) {
      const isAtCostTransfer =
        rec.source === 'po_hi_negative' || rec.source === 'internal_po';
      const unitCost = rec.unitCost ?? rec.unitPrice ?? 0;
      const lineRevenue = isAtCostTransfer
        ? Number((rec.qtySold * unitCost).toFixed(2))
        : rec.totalRevenue || 0;
      totalUnits += rec.qtySold;
      totalRevenue += lineRevenue;
      if (!isAtCostTransfer) {
        if (rec.grossProfit !== undefined) {
          totalProfit += rec.grossProfit;
        } else if (rec.unitCost !== undefined && rec.unitPrice !== undefined) {
          totalProfit += (rec.unitPrice - rec.unitCost) * rec.qtySold;
        }
      }
      skuSet.add(rec.sku.trim().toLowerCase());
    }

    let dayUnits = 0;
    let dayRevenue = 0;
    let dayLines = 0;
    let nightUnits = 0;
    let nightRevenue = 0;
    let nightLines = 0;
    let poHiNegUnits = 0;
    let poHiNegRevenue = 0;
    let poHiNegLines = 0;

    for (const rec of filteredSalesRecords) {
      if (rec.source === 'po_hi_negative') {
        const unitCost = rec.unitCost ?? rec.unitPrice ?? 0;
        poHiNegUnits += rec.qtySold;
        poHiNegRevenue += Number((rec.qtySold * unitCost).toFixed(2));
        poHiNegLines += 1;
      } else if (rec.priceTier === 'day') {
        dayUnits += rec.qtySold;
        dayRevenue += rec.totalRevenue || 0;
        dayLines += 1;
      } else if (rec.priceTier === 'night') {
        nightUnits += rec.qtySold;
        nightRevenue += rec.totalRevenue || 0;
        nightLines += 1;
      }
    }

    const marginPct = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;
    return {
      totalTransactions: filteredSalesRecords.length,
      totalUnits,
      totalRevenue,
      totalProfit,
      marginPct,
      activeSkus: skuSet.size,
      dayUnits,
      dayRevenue,
      dayLines,
      nightUnits,
      nightRevenue,
      nightLines,
      poHiNegUnits,
      poHiNegRevenue,
      poHiNegLines,
    };
  }, [filteredSalesRecords]);

  // Daily Revenue & Units Trend Data for Visual Chart
  const dailyTrendSeries = useMemo(() => {
    const numBuckets =
      salesWindowDays === 1
        ? 7
        : salesWindowDays === 7
        ? 7
        : salesWindowDays === 14
        ? 14
        : salesWindowDays === 30
        ? 14
        : 14;

    const buckets = new Map<
      string,
      {
        dateKey: string;
        label: string;
        shortLabel: string;
        revenue: number;
        units: number;
        txCount: number;
      }
    >();

    const now = new Date();
    for (let i = numBuckets - 1; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const dateKey = `${yyyy}-${mm}-${dd}`;
      const label = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      const shortLabel = d.toLocaleDateString([], { month: 'numeric', day: 'numeric' });
      buckets.set(dateKey, {
        dateKey,
        label,
        shortLabel,
        revenue: 0,
        units: 0,
        txCount: 0,
      });
    }

    for (const rec of filteredSalesRecords) {
      const bounds = getSaleRecordEffectiveTimeBounds(rec.timestamp);
      if (!bounds.valid) continue;
      const d = bounds.soldDate;
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const dateKey = `${yyyy}-${mm}-${dd}`;
      const bucket = buckets.get(dateKey);
      if (bucket) {
        bucket.revenue = Number((bucket.revenue + (rec.totalRevenue || 0)).toFixed(2));
        bucket.units = Number((bucket.units + rec.qtySold).toFixed(2));
        bucket.txCount += 1;
      }
    }

    const list = Array.from(buckets.values());
    const maxRevenue = Math.max(1, ...list.map((b) => b.revenue));
    const maxUnits = Math.max(1, ...list.map((b) => b.units));
    const avgRevenue =
      list.length > 0 ? list.reduce((acc, b) => acc + b.revenue, 0) / list.length : 0;
    const avgUnits =
      list.length > 0 ? list.reduce((acc, b) => acc + b.units, 0) / list.length : 0;
    const peakBucket = [...list].sort((a, b) =>
      dailyChartMetric === 'revenue' ? b.revenue - a.revenue : b.units - a.units
    )[0];

    return {
      list,
      maxRevenue,
      maxUnits,
      avgRevenue,
      avgUnits,
      peakBucket,
    };
  }, [filteredSalesRecords, salesWindowDays, dailyChartMetric]);

  // Category & Vendor Sales Breakdown for Visual Chart
  const dimensionBreakdown = useMemo(() => {
    const map = new Map<
      string,
      { name: string; revenue: number; units: number; profit: number; skuCount: number }
    >();

    for (const row of topSellingProducts) {
      const keyName =
        breakdownDimension === 'category'
          ? (row.item.category || '').trim() || 'Uncategorized'
          : resolveVendorDisplayName(row.item.vendor) || 'Unassigned Vendor';
      const existing = map.get(keyName) || {
        name: keyName,
        revenue: 0,
        units: 0,
        profit: 0,
        skuCount: 0,
      };
      existing.revenue += row.revenue;
      existing.units += row.unitsSold;
      existing.profit += row.profit;
      existing.skuCount += 1;
      map.set(keyName, existing);
    }

    const sorted = Array.from(map.values()).sort(
      (a, b) => b.revenue - a.revenue || b.units - a.units
    );
    const totalRev = Math.max(
      1,
      sorted.reduce((acc, item) => acc + item.revenue, 0)
    );
    const maxRev = Math.max(1, ...(sorted.map((s) => s.revenue) || [1]));

    return sorted.slice(0, 7).map((entry) => ({
      ...entry,
      sharePct: (entry.revenue / totalRev) * 100,
      barWidthPct: Math.max(4, (entry.revenue / maxRev) * 100),
    }));
  }, [topSellingProducts, breakdownDimension]);

  // Handlers
  const handleImportSalesFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buffer = await readFileAsTailTrimmedDbfBuffer(file, 45000);
      const res = await syncMicroBizSalesFromLocalBuffer(buffer, file.name);
      soundFx.playCountConfirmed();
      setSalesRecords(getMicroBizSalesSync());
      const rangeSuffix =
        res.dateRangeStart && res.dateRangeEnd
          ? ` · Dates ${res.dateRangeStart} → ${res.dateRangeEnd}`
          : '';
      const shelfSuffix =
        res.shelfReplenishment && res.shelfReplenishment.totalSkusAffected > 0
          ? ` · Added ${res.shelfReplenishment.totalSkusAffected} SKU${res.shelfReplenishment.totalSkusAffected === 1 ? '' : 's'} (+${res.shelfReplenishment.totalUnitsAdded} u) to Shelf Replenishment`
          : '';
      setStatusBanner({
        message: `Synced ${res.addedCount} new sales (${res.totalUnitsAdded} units · $${res.totalRevenueAdded.toFixed(2)}${rangeSuffix} · ${res.totalSalesCount.toLocaleString()} stored) from ${file.name}${shelfSuffix}.`,
        type: 'success',
      });
    } catch (err) {
      soundFx.playError();
      setStatusBanner({
        message: err instanceof Error ? err.message : 'Failed to parse MicroBiz sales file.',
        type: 'error',
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleLoadSampleTransDbf = async () => {
    try {
      const buffer = createSampleMicroBizTransDbfBuffer(items);
      const res = await syncMicroBizSalesFromLocalBuffer(buffer, 'SAMPLE_INVOICE.DBF');
      soundFx.playCountConfirmed();
      setSalesRecords(getMicroBizSalesSync());
      setStatusBanner({
        message: `Loaded sample MicroBiz INVOICE.DBF (${res.addedCount} new sales rows · ${res.totalUnitsAdded} units · $${res.totalRevenueAdded.toFixed(2)} with Day CUST_NUM=6 & Night pricing).`,
        type: 'success',
      });
    } catch (err) {
      soundFx.playError();
      setStatusBanner({
        message: err instanceof Error ? err.message : 'Could not generate sample INVOICE.DBF.',
        type: 'error',
      });
    }
  };

  const handleSyncInvoiceDbfGdrive = async () => {
    const clean = invoiceGdriveUrl.trim();
    if (!clean) {
      setStatusBanner({
        message: 'Paste a Google Drive Shared Link for INVOICE.DBF first.',
        type: 'error',
      });
      return;
    }
    setIsSyncingInvoiceUrl(true);
    try {
      const res = await syncMicroBizInvoiceDbfFromSharedLink(clean, { force: true });
      soundFx.playCountConfirmed();
      setSalesRecords(getMicroBizSalesSync());
      const rangeSuffix =
        res.result?.dateRangeStart && res.result?.dateRangeEnd
          ? ` · Dates ${res.result.dateRangeStart} → ${res.result.dateRangeEnd}`
          : '';
      const storedSuffix = res.result?.totalSalesCount
        ? ` · ${res.result.totalSalesCount.toLocaleString()} stored`
        : '';
      const shelfSuffix =
        res.result?.shelfReplenishment && res.result.shelfReplenishment.totalSkusAffected > 0
          ? ` · Added ${res.result.shelfReplenishment.totalSkusAffected} SKU${res.result.shelfReplenishment.totalSkusAffected === 1 ? '' : 's'} (+${res.result.shelfReplenishment.totalUnitsAdded} u) to Shelf Replenishment`
          : '';
      setStatusBanner({
        message: `Synced ${res.fileName}: ${res.result?.addedCount ?? 0} new sales (${res.result?.totalUnitsAdded ?? 0} units · $${(res.result?.totalRevenueAdded ?? 0).toFixed(2)}${rangeSuffix}${storedSuffix}${shelfSuffix}).`,
        type: 'success',
      });
    } catch (err) {
      soundFx.playError();
      setStatusBanner({
        message: err instanceof Error ? err.message : 'Failed to sync INVOICE.DBF from Google Drive.',
        type: 'error',
      });
    } finally {
      setIsSyncingInvoiceUrl(false);
    }
  };

  const handleSyncPoHiDbfGdrive = async () => {
    const clean = poHiGdriveUrl.trim();
    if (!clean) {
      setStatusBanner({
        message: 'Paste a Google Drive Shared Link for PO_HI.DBF first.',
        type: 'error',
      });
      return;
    }
    setIsSyncingPoHiUrl(true);
    try {
      const res = await syncMicroBizPoHiFromSharedLink(clean, { force: true });
      soundFx.playCountConfirmed();
      setSalesRecords(getMicroBizSalesSync());
      setStatusBanner({
        message: `Synced ${res.fileName}: ${res.poSummary?.totalOpenPosSynced ?? 0} vendor invoices + ${res.negativeSalesRowsFound ?? 0} negative-qty sales (${res.negativeSalesAdded ?? 0} new).`,
        type: 'success',
      });
    } catch (err) {
      soundFx.playError();
      setStatusBanner({
        message: err instanceof Error ? err.message : 'Failed to sync PO_HI.DBF from Google Drive.',
        type: 'error',
      });
    } finally {
      setIsSyncingPoHiUrl(false);
    }
  };

  const handleImportPoHiFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsSyncingPoHiUrl(true);
    try {
      const buffer = await readFileAsTailTrimmedDbfBuffer(file, 45000);
      const res = await syncMicroBizPoHiFromLocalBuffer(buffer, file.name);
      soundFx.playCountConfirmed();
      setSalesRecords(getMicroBizSalesSync());
      setStatusBanner({
        message: `Synced ${file.name}: ${res.poSummary.totalOpenPosSynced} vendor invoices + ${res.negativeSalesRowsFound} negative-qty sales (${res.negativeSalesAdded} new).`,
        type: 'success',
      });
    } catch (err) {
      soundFx.playError();
      setStatusBanner({
        message: err instanceof Error ? err.message : 'Failed to parse PO_HI.DBF file.',
        type: 'error',
      });
    } finally {
      setIsSyncingPoHiUrl(false);
      e.target.value = '';
    }
  };

  const handleExportSalesCsv = () => {
    soundFx.playCountConfirmed();
    const headers = [
      'Timestamp',
      'Source',
      'Invoice #',
      'SKU / Barcode',
      'Product Name',
      'Category',
      'Vendor',
      'Qty Sold',
      'Unit Price ($)',
      'Unit Cost ($)',
      'Total Revenue ($)',
      'Clerk / Register',
      'Source File',
    ];
    const rows = filteredSalesRecords.map((rec) => {
      const itemName = rec.itemName || (rec as any).name || '';
      return [
        `"${new Date(rec.timestamp).toLocaleString()}"`,
        `"${rec.source}"`,
        `"${(rec.invoiceNumber || '').replace(/"/g, '""')}"`,
        `"${rec.sku.replace(/"/g, '""')}"`,
        `"${itemName.replace(/"/g, '""')}"`,
        `"${(rec.category || '').replace(/"/g, '""')}"`,
        `"${(rec.vendor || '').replace(/"/g, '""')}"`,
        rec.qtySold,
        (rec.unitPrice || 0).toFixed(2),
        (rec.unitCost || 0).toFixed(2),
        (rec.totalRevenue || 0).toFixed(2),
        `"${(rec.clerk || '').replace(/"/g, '""')}"`,
        `"${(rec.sourceFileName || '').replace(/"/g, '""')}"`,
      ];
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_MicroBiz_Sales_Report_${dateStr}.csv`);
  };

  const handleAdjustOrderQty = (
    sku: string,
    suggested: number,
    delta: number,
    unitsPerCase?: number
  ) => {
    soundFx.playKeyClick();
    const minQty = unitsPerCase && unitsPerCase > 1 ? Math.round(unitsPerCase) : 1;
    setCustomOrderQtys((prev) => {
      const current = prev[sku] !== undefined ? prev[sku] : suggested;
      const next = Math.max(minQty, current + delta);
      return { ...prev, [sku]: next };
    });
    setSelectedSkus((prev) => {
      if (prev.has(sku)) return prev;
      const next = new Set(prev);
      next.add(sku);
      return next;
    });
  };

  const handleToggleSelectSku = (sku: string) => {
    soundFx.playKeyClick();
    setSelectedSkus((prev) => {
      const next = new Set(prev);
      if (next.has(sku)) {
        next.delete(sku);
      } else {
        next.add(sku);
      }
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    soundFx.playKeyClick();
    const allFilteredSelected =
      filteredReorderSuggestions.length > 0 &&
      filteredReorderSuggestions.every((s) => selectedSkus.has(s.sku));

    setSelectedSkus((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredReorderSuggestions.forEach((s) => next.delete(s.sku));
      } else {
        filteredReorderSuggestions.forEach((s) => next.add(s.sku));
      }
      return next;
    });
  };

  const handleSendToScanToOrder = (targetSuggestions?: typeof filteredReorderSuggestions) => {
    const sourceList =
      targetSuggestions ||
      filteredReorderSuggestions.filter((s) => selectedSkus.has(s.sku));

    const effectiveList =
      sourceList.length > 0 ? sourceList : filteredReorderSuggestions;

    if (effectiveList.length === 0) return;

    const payload = effectiveList.map((s) => ({
      item: s.item,
      orderQty: getEffectiveOrderQty(s.sku, s.suggestedReorderQty, s.unitsPerCase),
    }));

    const result = queueItemsToScanToOrder(payload);
    soundFx.playCountConfirmed();
    setStatusBanner({
      message: `Sent ${effectiveList.length} SKU${effectiveList.length === 1 ? '' : 's'} (${result.totalUnitsQueued} total units) to Scan to Order queue.`,
      type: 'success',
      showOrderLink: Boolean(onOpenScanToOrder),
    });
  };

  const handleExportReorderPoCsv = (targetVendor?: string) => {
    const candidates = targetVendor
      ? filteredReorderSuggestions.filter((s) => s.vendor === targetVendor)
      : filteredReorderSuggestions.some((s) => selectedSkus.has(s.sku))
      ? filteredReorderSuggestions.filter((s) => selectedSkus.has(s.sku))
      : filteredReorderSuggestions;

    if (candidates.length === 0) return;
    soundFx.playCountConfirmed();

    const sorted = [...candidates].sort((a, b) => {
      const vCmp = a.vendor.localeCompare(b.vendor);
      if (vCmp !== 0) return vCmp;
      return a.name.localeCompare(b.name);
    });

    const headers = [
      'Vendor',
      'ABC Class',
      'SKU / UPC',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Location',
      'Expected On-Hand',
      'Counted Qty',
      'Effective Stock',
      'Min Stock (Par)',
      'On-Order PO Qty',
      'Open PO #',
      'Count Shortage',
      'Units Sold (Window)',
      'Daily Velocity',
      'Days Supply Left',
      'Target + Safety Days',
      'Order Qty',
      'Units Per Case',
      'Unit Cost ($)',
      'Extended PO Cost ($)',
      'Restock Urgency',
      'Analysis Summary',
    ];

    const rows = sorted.map((s) => {
      const orderQty = getEffectiveOrderQty(s.sku, s.suggestedReorderQty, s.unitsPerCase);
      const extCost = orderQty * s.unitCost;
      const itemAbc = getItemAbcAnalysis(s.item, abcMap).abcClass;
      return [
        `"${s.vendor.replace(/"/g, '""')}"`,
        `"Class ${itemAbc}"`,
        `"${s.sku.replace(/"/g, '""')}"`,
        `"${(s.vendorSku || '').replace(/"/g, '""')}"`,
        `"${s.name.replace(/"/g, '""')}"`,
        `"${s.category.replace(/"/g, '""')}"`,
        `"${(s.location || '').replace(/"/g, '""')}"`,
        s.expectedQty,
        s.hasPhysicalCount ? s.countedQty : '',
        s.effectiveStock,
        s.minStock > 0 ? s.minStock : '',
        s.onOrderQty || 0,
        `"${(s.openPoNumbers || []).join(', ').replace(/"/g, '""')}"`,
        s.expectedShortage,
        s.unitsSoldWindow,
        s.avgDailyVelocity.toFixed(2),
        s.daysOfSupply !== null ? s.daysOfSupply : '',
        targetDaysOfSupply + safetyStockDays,
        orderQty,
        s.unitsPerCase,
        s.unitCost.toFixed(2),
        extCost.toFixed(2),
        `"${s.urgency}"`,
        `"${s.reasonSummary.replace(/"/g, '""')}"`,
      ];
    });

    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    const vendorSlug = targetVendor
      ? `_${targetVendor.replace(/[^a-zA-Z0-9]+/g, '_')}`
      : '_Vendor_Grouped';
    downloadCsvFile(
      csv,
      `${getEffectiveBrandPrefix()}_Auto_Reorder_PO${vendorSlug}_${dateStr}.csv`
    );

    setStatusBanner({
      message: targetVendor
        ? `Exported Purchase Order CSV for ${targetVendor} (${sorted.length} SKUs).`
        : `Exported Vendor-Grouped Purchase Order CSV (${sorted.length} SKUs).`,
      type: 'success',
    });
  };

  const activeDayDetail = useMemo(() => {
    if (!selectedDayKey) return dailyTrendSeries.peakBucket || null;
    return (
      dailyTrendSeries.list.find((d) => d.dateKey === selectedDayKey) ||
      dailyTrendSeries.peakBucket ||
      null
    );
  }, [selectedDayKey, dailyTrendSeries]);

  return (
    <div className="space-y-5">
      {/* Hidden file inputs for INVOICE.DBF / TRANS.DBF / CSV and PO_HI.DBF */}
      <input
        ref={salesFileInputRef}
        type="file"
        accept=".dbf,.DBF,.csv,.CSV"
        onChange={handleImportSalesFile}
        className="hidden"
      />
      <input
        ref={poHiFileInputRef}
        type="file"
        accept=".dbf,.DBF,.csv,.CSV"
        onChange={handleImportPoHiFile}
        className="hidden"
      />

      {/* Mode Switcher Bar + Primary Sync Actions */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            {showModeSwitcher && onModeChange && (
              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 self-start">
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onModeChange('reorder');
                  }}
                  className={`px-3.5 py-2 rounded-lg text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    mode === 'reorder'
                      ? 'bg-sky-400 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <ShoppingCart className="w-3.5 h-3.5 stroke-[2.25]" />
                  <span>Auto-Reorder Suggestions</span>
                  <span
                    className={`font-mono tabular-nums text-[11px] ${
                      mode === 'reorder' ? 'text-slate-950' : 'text-sky-400'
                    }`}
                  >
                    ({allReorderSuggestions.length})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onModeChange('sales');
                  }}
                  className={`px-3.5 py-2 rounded-lg text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    mode === 'sales'
                      ? 'bg-emerald-400 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5 stroke-[2.25]" />
                  <span>Sales Dashboard</span>
                  <span
                    className={`font-mono tabular-nums text-[11px] ${
                      mode === 'sales' ? 'text-slate-950' : 'text-emerald-400'
                    }`}
                  >
                    ({salesOverviewKpis.totalTransactions})
                  </span>
                </button>
              </div>
            )}

            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-white tracking-tight">
                {mode === 'reorder'
                  ? 'Auto-Reorder Suggestions & Restock Analyzer'
                  : 'MicroBiz Windows Sales & Velocity Dashboard'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {mode === 'reorder'
                  ? 'Combines MicroBiz daily sales velocity, target days of supply, and physical count shortages to recommend restock quantities'
                  : 'Analyzes synced TRANS.DBF / CSV sales receipts and PRODUCT.DBF stock-drop deltas with daily revenue and category trends'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {mode === 'sales' && filteredSalesRecords.length > 0 && (
              <button
                type="button"
                onClick={handleExportSalesCsv}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                <span>Export Sales CSV</span>
              </button>
            )}
          </div>
        </div>

        {statusBanner && (
          <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
            <div
              className={`px-4 py-3.5 rounded-2xl border shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-bold flex flex-wrap items-center justify-between gap-2.5 ${
                statusBanner.type === 'error'
                  ? 'bg-slate-900/95 border-rose-500/50 text-rose-200'
                  : statusBanner.type === 'info'
                  ? 'bg-slate-900/95 border-sky-500/50 text-sky-200'
                  : 'bg-slate-900/95 border-emerald-500/50 text-emerald-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                {statusBanner.type === 'error' ? (
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                <span className="leading-snug">{statusBanner.message}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {statusBanner.showOrderLink && onOpenScanToOrder && (
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      onOpenScanToOrder();
                    }}
                    className="px-3 py-1 rounded-lg bg-sky-400 hover:bg-sky-300 text-slate-950 font-extrabold text-[11px] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    <span>Open Scan to Order</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setStatusBanner(null)}
                  className="text-slate-400 hover:text-white text-[11px] font-bold cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* =================================================================== */}
      {/* VIEW 1: AUTO-REORDER SUGGESTIONS                                    */}
      {/* =================================================================== */}
      {mode === 'reorder' && (
        <div className="space-y-5">
          {/* Interactive Sliders & Reorder Formula Controls */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-sky-400 shrink-0" />
                <h3 className="text-sm font-extrabold text-white">
                  Replenishment Parameters &amp; Coverage Sliders
                </h3>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                <span>Total Coverage Target: {targetDaysOfSupply + safetyStockDays} Days</span>
                <span aria-hidden="true">&middot;</span>
                <span>Lookback: {salesWindowDays > 0 ? `${salesWindowDays}d` : 'All Time'}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Slider 1: Target Days of Supply */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <label
                    htmlFor="target-days-slider"
                    className="font-bold text-slate-200"
                  >
                    Target Days of Supply
                  </label>
                  <span className="font-mono tabular-nums font-extrabold text-sky-400">
                    {targetDaysOfSupply} Days
                  </span>
                </div>
                <input
                  id="target-days-slider"
                  type="range"
                  min={3}
                  max={60}
                  step={1}
                  value={targetDaysOfSupply}
                  onChange={(e) => setTargetDaysOfSupply(Number(e.target.value))}
                  className="w-full accent-sky-400 cursor-pointer"
                />
                <div className="flex items-center justify-between gap-1.5 pt-0.5">
                  <span className="text-[11px] text-slate-400">
                    Base restock cycle coverage
                  </span>
                  <div className="flex items-center gap-1">
                    {[7, 14, 21, 30, 45].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setTargetDaysOfSupply(d);
                        }}
                        className={`px-2 py-0.5 rounded text-[11px] font-mono tabular-nums font-bold cursor-pointer transition-colors ${
                          targetDaysOfSupply === d
                            ? 'bg-sky-400 text-slate-950'
                            : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                        }`}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Slider 2: Safety Stock Buffer Days */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <label
                    htmlFor="safety-days-slider"
                    className="font-bold text-slate-200"
                  >
                    Safety Stock Buffer
                  </label>
                  <span className="font-mono tabular-nums font-extrabold text-amber-400">
                    +{safetyStockDays} Days
                  </span>
                </div>
                <input
                  id="safety-days-slider"
                  type="range"
                  min={0}
                  max={21}
                  step={1}
                  value={safetyStockDays}
                  onChange={(e) => setSafetyStockDays(Number(e.target.value))}
                  className="w-full accent-amber-400 cursor-pointer"
                />
                <div className="flex items-center justify-between gap-1.5 pt-0.5">
                  <span className="text-[11px] text-slate-400">
                    Lead-time &amp; demand spike protection
                  </span>
                  <div className="flex items-center gap-1">
                    {[0, 3, 5, 7, 14].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setSafetyStockDays(d);
                        }}
                        className={`px-2 py-0.5 rounded text-[11px] font-mono tabular-nums font-bold cursor-pointer transition-colors ${
                          safetyStockDays === d
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                        }`}
                      >
                        +{d}d
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Secondary Toggles: Velocity Window, Count Shortages, Case Rounding */}
            <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="reorder-sales-window-select"
                  className="text-xs font-semibold text-slate-400"
                >
                  Sales Window:
                </label>
                <select
                  id="reorder-sales-window-select"
                  value={salesWindowDays}
                  onChange={(e) => setSalesWindowDays(Number(e.target.value))}
                  aria-label="Sales lookback window"
                  className="px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <option value={7}>Last 7 Days (7d)</option>
                  <option value={14}>Last 14 Days (14d)</option>
                  <option value={30}>Last 30 Days (30d)</option>
                  <option value={90}>Last 90 Days (90d)</option>
                  <option value={0}>All Time</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-xs text-slate-200 font-semibold cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeCountShortages}
                    onChange={(e) => setIncludeCountShortages(e.target.checked)}
                    className="w-4 h-4 rounded accent-sky-400 cursor-pointer"
                  />
                  <span>Include Count vs. Expected Shortages</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-200 font-semibold cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={subtractOnOrder}
                    onChange={(e) => setSubtractOnOrder(e.target.checked)}
                    className="w-4 h-4 rounded accent-sky-400 cursor-pointer"
                  />
                  <span>Subtract Incoming On-Order POs</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-200 font-semibold cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={roundToCasePack}
                    onChange={(e) => setRoundToCasePack(e.target.checked)}
                    className="w-4 h-4 rounded accent-sky-400 cursor-pointer"
                  />
                  <span>Round to Vendor Case Packs</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-emerald-300 font-bold cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={prioritizeClassA}
                    onChange={(e) => setPrioritizeClassA(e.target.checked)}
                    className="w-4 h-4 rounded accent-emerald-400 cursor-pointer"
                  />
                  <span>Prioritize Class A Items (Top 80% Value)</span>
                </label>
              </div>
            </div>
          </div>

          {/* 4 Auto-Reorder KPI Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Restock Candidates
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-white">
                  {reorderKpis.totalCandidates}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-400"> SKUs</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-mono tabular-nums text-slate-400">
                <span className="text-rose-400 font-bold">
                  {reorderKpis.criticalCount} Critical
                </span>
                <span aria-hidden="true">&middot;</span>
                <span>{reorderKpis.shortageCount} Count Shortages</span>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Recommended Restock Units
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-sky-400">
                  {reorderKpis.totalUnits.toLocaleString()}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-400"> units</span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                For {targetDaysOfSupply + safetyStockDays}d target supply + shortages
              </span>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Est. Purchase Order Cost
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-emerald-400">
                  $
                  {reorderKpis.totalCost.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                Across {reorderKpis.vendorCount} Vendor{reorderKpis.vendorCount === 1 ? '' : 's'}
              </span>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Selected for Order Queue
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-amber-400">
                  {reorderKpis.selectedCount}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {' '}
                  SKUs ({reorderKpis.selectedUnits} units)
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-300">
                Selected Est: $
                {reorderKpis.selectedCost.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
            </div>
          </div>

          {/* Workflow Actions & Filter Bar */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            {/* Primary Action Buttons (Uniform Size Grid) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <button
                type="button"
                disabled={filteredReorderSuggestions.length === 0}
                onClick={() => handleSendToScanToOrder()}
                className="h-[42px] w-full px-3.5 rounded-xl bg-sky-400 hover:bg-sky-300 disabled:opacity-40 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <ShoppingCart className="w-4 h-4 stroke-[2.25] shrink-0" />
                <span className="truncate">
                  Send{' '}
                  {reorderKpis.selectedCount > 0
                    ? `${reorderKpis.selectedCount} Selected`
                    : 'All'}{' '}
                  to Scan to Order
                </span>
              </button>

              <button
                type="button"
                disabled={filteredReorderSuggestions.length === 0}
                onClick={() => handleExportReorderPoCsv()}
                className="h-[42px] w-full px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Download className="w-4 h-4 stroke-[2.25] shrink-0" />
                <span className="truncate">Export PO CSV (By Vendor)</span>
              </button>

              {onOpenScanToOrder && (
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onOpenScanToOrder();
                  }}
                  className="h-[42px] w-full px-3.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <PackagePlus className="w-4 h-4 text-sky-400 shrink-0" />
                  <span className="truncate">Open Scan to Order Queue</span>
                </button>
              )}

              {onOpenSalesForecast && (
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onOpenSalesForecast();
                  }}
                  className="h-[42px] w-full px-3.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-400/50 font-extrabold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <TrendingUp className="w-4 h-4 text-sky-300 shrink-0" />
                  <span className="truncate">Sales Forecasting (7d–90d)</span>
                </button>
              )}

              {Object.keys(customOrderQtys).length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setCustomOrderQtys({});
                  }}
                  className="h-[42px] w-full px-3.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800 font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Reset Custom Qtys</span>
                </button>
              )}
            </div>

            {/* Filter Controls Row (Dropdown Lists — Exact Same Size as Buttons Above) */}
            <div className="pt-3 border-t border-slate-800 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {/* Urgency / Reorder Trigger Filter Dropdown */}
                <select
                  value={urgencyFilter}
                  onChange={(e) =>
                    setUrgencyFilter(e.target.value as 'all' | AutoReorderUrgency)
                  }
                  aria-label="Filter reorder suggestions by urgency or trigger"
                  className="h-[42px] w-full px-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <option value="all">Filter: All Candidates</option>
                  <option value="critical">Filter: Critical Stockout</option>
                  <option value="below_min_stock">Filter: Below Min Stock</option>
                  <option value="velocity_deficit">Filter: Velocity Deficit</option>
                  <option value="count_shortage">Filter: Count Shortage</option>
                </select>

                {/* Vendor Filter Dropdown */}
                <select
                  value={vendorFilter}
                  onChange={(e) => setVendorFilter(e.target.value)}
                  aria-label="Filter reorder suggestions by vendor"
                  className="h-[42px] w-full px-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <option value="ALL">
                    All Vendors ({availableReorderVendors.length})
                  </option>
                  {availableReorderVendors.map((v) => (
                    <option key={v.vendor} value={v.vendor}>
                      {v.vendor} ({v.count} SKUs · ${v.cost.toFixed(0)})
                    </option>
                  ))}
                </select>

                {/* ABC Tier Filter Dropdown */}
                <select
                  value={abcFilter}
                  onChange={(e) => setAbcFilter(e.target.value as AbcFilterTier)}
                  aria-label="Filter reorder suggestions by ABC classification"
                  className="h-[42px] w-full px-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <option value="ALL">All ABC Classes</option>
                  <option value="A">Class A (Top 80% Value)</option>
                  <option value="B">Class B (Next 15% Value)</option>
                  <option value="C">Class C (Bottom 5% Value)</option>
                </select>

                {/* View Grouping Dropdown */}
                <select
                  value={groupByVendor ? 'vendor' : 'flat'}
                  onChange={(e) => setGroupByVendor(e.target.value === 'vendor')}
                  aria-label="View grouping mode"
                  className="h-[42px] w-full px-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <option value="vendor">View: Grouped by Vendor</option>
                  <option value="flat">View: Priority Flat List</option>
                </select>
              </div>

              <div className="relative w-full">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={reorderSearch}
                  onChange={(e) => setReorderSearch(e.target.value)}
                  placeholder="Search SKU, product, vendor, category..."
                  className="h-[42px] w-full pl-10 pr-3.5 rounded-xl bg-slate-950 border border-slate-800 focus:border-sky-400 focus:outline-none text-xs text-white placeholder-slate-500"
                />
              </div>
            </div>
          </div>

          {/* Empty State vs Reorder Suggestions List */}
          {filteredReorderSuggestions.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl py-12 px-4 text-center space-y-3">
              <ShoppingCart className="w-10 h-10 text-slate-600 mx-auto" />
              <div className="space-y-1 max-w-md mx-auto">
                <p className="text-sm font-bold text-white">
                  {salesRecords.length === 0
                    ? 'No MicroBiz Sales Data or Count Shortages Found Yet'
                    : 'No Products Match Current Reorder Filters'}
                </p>
                <p className="text-xs text-slate-400">
                  {salesRecords.length === 0
                    ? 'Load sample MicroBiz TRANS.DBF sales data or import your store sales file to calculate velocity-driven restock recommendations.'
                    : 'Try increasing the Target Days of Supply slider or clearing the active search and vendor filters.'}
                </p>
              </div>
              {salesRecords.length === 0 && (
                <button
                  type="button"
                  onClick={handleLoadSampleTransDbf}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Load Sample MicroBiz TRANS.DBF</span>
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Select All Header Bar */}
              <div className="flex items-center justify-between px-2 text-xs text-slate-400">
                <label className="flex items-center gap-2 font-semibold text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={
                      filteredReorderSuggestions.length > 0 &&
                      filteredReorderSuggestions.every((s) => selectedSkus.has(s.sku))
                    }
                    onChange={handleSelectAllFiltered}
                    className="w-4 h-4 rounded accent-sky-400 cursor-pointer"
                  />
                  <span>
                    Select All Visible ({filteredReorderSuggestions.length} SKUs)
                  </span>
                </label>
                <span className="font-mono tabular-nums">
                  Showing {filteredReorderSuggestions.length} of {allReorderSuggestions.length} candidates
                </span>
              </div>

              {(groupByVendor
                ? vendorGroupedSuggestions
                : [
                    {
                      vendor: 'All Restock Candidates (Priority Order)',
                      items: filteredReorderSuggestions,
                      totalUnits: reorderKpis.totalUnits,
                      totalCost: reorderKpis.totalCost,
                    },
                  ]
              ).map((group) => (
                <div
                  key={group.vendor}
                  className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden"
                >
                  {/* Vendor Group Header */}
                  <div className="p-4 border-b border-slate-800 bg-slate-950/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Building2 className="w-4 h-4 text-sky-400 shrink-0" />
                      <div>
                        <h4 className="text-sm font-extrabold text-white">
                          {group.vendor}
                        </h4>
                        <div className="flex items-center gap-2 text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                          <span>{group.items.length} SKUs</span>
                          <span aria-hidden="true">&middot;</span>
                          <span className="text-sky-400 font-bold">
                            {group.totalUnits} Units
                          </span>
                          <span aria-hidden="true">&middot;</span>
                          <span className="text-emerald-400 font-bold">
                            ${group.totalCost.toFixed(2)} Est. PO
                          </span>
                        </div>
                      </div>
                    </div>

                    {groupByVendor && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSendToScanToOrder(group.items)}
                          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          <ShoppingCart className="w-3.5 h-3.5" />
                          <span>Queue Vendor ({group.items.length})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportReorderPoCsv(group.vendor)}
                          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Vendor PO CSV</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Product List (No Horizontal Scrolling) */}
                  <div className="divide-y divide-slate-800/80 w-full overflow-hidden">
                    {group.items.map((s) => {
                      const orderQty = getEffectiveOrderQty(
                        s.sku,
                        s.suggestedReorderQty,
                        s.unitsPerCase
                      );
                      const isCustom = customOrderQtys[s.sku] !== undefined;
                      const extCost = orderQty * s.unitCost;
                      const isSelected = selectedSkus.has(s.sku);
                      const stepSize =
                        roundToCasePack && s.unitsPerCase > 1 ? s.unitsPerCase : 1;
                      const minOrderQty = s.unitsPerCase > 1 ? s.unitsPerCase : 1;
                      const itemAbc = getItemAbcAnalysis(s.item, abcMap).abcClass;

                      return (
                        <div
                          key={s.item.id}
                          className={`p-3.5 sm:p-4 space-y-2.5 transition-colors w-full overflow-hidden ${
                            isSelected
                              ? 'bg-sky-500/[0.04] hover:bg-slate-800/50'
                              : 'hover:bg-slate-800/30'
                          }`}
                        >
                          {/* Top Row: Checkbox + SKU + Badges (Left) & Est. Cost (Right) */}
                          <div className="flex items-start justify-between gap-2 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleSelectSku(s.sku)}
                                aria-label={`Select ${s.name}`}
                                className="w-4 h-4 rounded accent-sky-400 cursor-pointer shrink-0"
                              />
                              <span className="font-mono tabular-nums text-xs font-bold text-amber-400 truncate">
                                {s.sku}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold border shrink-0 ${getAbcBadgeClasses(
                                  itemAbc
                                )}`}
                                title={`ABC Pareto Class ${itemAbc}`}
                              >
                                Class {itemAbc}
                              </span>
                              <span
                                className={`text-[11px] font-semibold ${
                                  s.urgency === 'critical'
                                    ? 'text-rose-400'
                                    : s.urgency === 'below_min_stock'
                                    ? 'text-amber-400'
                                    : s.urgency === 'count_shortage'
                                    ? 'text-amber-300'
                                    : 'text-sky-300'
                                }`}
                              >
                                {s.urgency === 'critical'
                                  ? 'Critical Stockout'
                                  : s.urgency === 'below_min_stock'
                                  ? 'Below Min Stock'
                                  : s.urgency === 'count_shortage'
                                  ? 'Count Shortage'
                                  : 'Velocity Restock'}
                              </span>
                            </div>

                            <div className="text-right font-mono tabular-nums shrink-0">
                              <div className="text-xs font-bold text-emerald-400">
                                ${extCost.toFixed(2)}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                @${s.unitCost.toFixed(2)}/ea
                              </div>
                            </div>
                          </div>

                          {/* Product Name & Sub-Metadata */}
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-white leading-snug break-words [overflow-wrap:anywhere]">
                              {toTitleCase(s.name)}
                            </div>
                            <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                              <span>{s.category}</span>
                              {s.location && (
                                <>
                                  <span aria-hidden="true">&middot;</span>
                                  <span>{s.location}</span>
                                </>
                              )}
                              {s.unitsPerCase > 1 && (
                                <>
                                  <span aria-hidden="true">&middot;</span>
                                  <span className="font-mono tabular-nums text-slate-300">
                                    {s.unitsPerCase}/case
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          {/* Compact 3-Column Metrics Strip (Fits 100% Width Without Scrolling) */}
                          <div className="grid grid-cols-3 gap-1.5 sm:gap-2.5 font-mono tabular-nums text-[11px]">
                            {/* Stock Position */}
                            <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-2.5 py-1.5 min-w-0">
                              <span className="text-[10px] uppercase text-slate-400 block truncate">
                                Stock
                              </span>
                              <div className="font-bold text-white truncate">
                                {s.effectiveStock} on hand
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                Exp: {s.expectedQty}
                                {s.minStock > 0 ? ` · Min: ${s.minStock}` : ''}
                              </div>
                              {s.onOrderQty > 0 && (
                                <div className="text-[10px] text-sky-400 font-bold truncate">
                                  +{s.onOrderQty} On-Order
                                </div>
                              )}
                              {s.expectedShortage > 0 && (
                                <div className="text-[10px] text-rose-400 font-bold truncate">
                                  -{s.expectedShortage} short
                                </div>
                              )}
                            </div>

                            {/* Velocity & Supply */}
                            <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-2.5 py-1.5 min-w-0">
                              <span className="text-[10px] uppercase text-slate-400 block truncate">
                                Velocity
                              </span>
                              {s.avgDailyVelocity > 0 ? (
                                <>
                                  <div className="font-bold text-emerald-400 truncate">
                                    {s.avgDailyVelocity.toFixed(2)}/day
                                  </div>
                                  <div className="text-[10px] text-slate-400 truncate">
                                    {s.unitsSoldWindow} sold &middot;{' '}
                                    <span
                                      className={
                                        (s.daysOfSupply ?? 99) <= 5
                                          ? 'text-rose-400 font-bold'
                                          : (s.daysOfSupply ?? 99) <= 14
                                          ? 'text-amber-300 font-semibold'
                                          : 'text-slate-300'
                                      }
                                    >
                                      {s.daysOfSupply ?? 0}d
                                    </span>
                                  </div>
                                </>
                              ) : (
                                <div className="text-slate-500 text-[10px] truncate">
                                  No recent sales
                                </div>
                              )}
                            </div>

                            {/* Target Stock */}
                            <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-2.5 py-1.5 min-w-0">
                              <span className="text-[10px] uppercase text-slate-400 block truncate">
                                Target
                              </span>
                              <div className="font-bold text-slate-200 truncate">
                                {s.combinedTargetStock} units
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                Deficit: -{s.rawDeficit}
                                {subtractOnOrder && s.onOrderQty > 0
                                  ? ` (Net: -${s.netDeficit})`
                                  : ''}
                              </div>
                            </div>
                          </div>

                          {/* Bottom Row: Order Qty Stepper (Left) & Queue Button (Right) */}
                          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-800/60">
                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                              <span className="text-[11px] font-bold text-slate-300">
                                Order Qty:
                              </span>
                              <div className="inline-flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-xl p-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAdjustOrderQty(
                                      s.sku,
                                      s.suggestedReorderQty,
                                      -stepSize,
                                      s.unitsPerCase
                                    )
                                  }
                                  aria-label="Decrease order quantity"
                                  className="w-7 h-7 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 flex items-center justify-center cursor-pointer transition-colors"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <input
                                  type="number"
                                  min={minOrderQty}
                                  value={orderQty}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10);
                                    if (!Number.isNaN(val) && val >= 1) {
                                      setCustomOrderQtys((prev) => ({
                                        ...prev,
                                        [s.sku]: Math.max(minOrderQty, val),
                                      }));
                                    }
                                  }}
                                  aria-label={`Order quantity for ${s.name}`}
                                  className="w-14 text-center font-mono tabular-nums font-extrabold text-sky-400 bg-transparent focus:outline-none text-xs"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAdjustOrderQty(
                                      s.sku,
                                      s.suggestedReorderQty,
                                      stepSize,
                                      s.unitsPerCase
                                    )
                                  }
                                  aria-label="Increase order quantity"
                                  className="w-7 h-7 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 flex items-center justify-center cursor-pointer transition-colors"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              {isCustom && (
                                <span className="text-[10px] font-mono tabular-nums text-amber-400">
                                  Suggested: {s.suggestedReorderQty}
                                </span>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => handleSendToScanToOrder([s])}
                              className="px-3 py-1.5 min-h-[34px] rounded-xl bg-slate-800 hover:bg-sky-400 hover:text-slate-950 text-sky-300 font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
                            >
                              <ShoppingCart className="w-3.5 h-3.5" />
                              <span>Queue</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* VIEW 2: MICROBIZ SALES DASHBOARD                                    */}
      {/* =================================================================== */}
      {mode === 'sales' && (
        <div className="space-y-5">
          {/* Google Drive Sync Bar for INVOICE.DBF (CUST_NUM Day/Night Prices) & PO_HI.DBF (Vendor Invoices + Negative-Qty Sales) */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-mono font-extrabold uppercase tracking-wider text-amber-400">
                  MicroBiz Google Drive Sync &bull; INVOICE.DBF (Day / Night Prices) &amp; PO_HI.DBF (Vendor Invoices &amp; Neg-Qty Sales)
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  `INVOICE.DBF` maps `CUST_NUM = 6` to <strong className="text-amber-300">Day Price</strong> and blank / `7` to <strong className="text-emerald-300">Night Price</strong>. `PO_HI.DBF` treats negative-quantity rows as sales and positive rows as vendor invoices.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => salesFileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload INVOICE.DBF</span>
                </button>
                <button
                  type="button"
                  onClick={() => poHiFileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload PO_HI.DBF</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {/* INVOICE.DBF Google Drive Link */}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={invoiceGdriveUrl}
                  onChange={(e) => setInvoiceGdriveUrl(e.target.value)}
                  placeholder="Google Drive link for INVOICE.DBF (CUST_NUM 6=Day, Blank/7=Night)..."
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-400 focus:outline-none text-xs font-mono text-white placeholder-slate-500"
                />
                <button
                  type="button"
                  onClick={handleSyncInvoiceDbfGdrive}
                  disabled={isSyncingInvoiceUrl}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-extrabold text-xs whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {isSyncingInvoiceUrl ? 'Syncing...' : 'Sync INVOICE.DBF'}
                </button>
              </div>

              {/* PO_HI.DBF Google Drive Link */}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={poHiGdriveUrl}
                  onChange={(e) => setPoHiGdriveUrl(e.target.value)}
                  placeholder="Google Drive link for PO_HI.DBF (Vendor Invoices + Neg-Qty Sales)..."
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 focus:border-emerald-400 focus:outline-none text-xs font-mono text-white placeholder-slate-500"
                />
                <button
                  type="button"
                  onClick={handleSyncPoHiDbfGdrive}
                  disabled={isSyncingPoHiUrl}
                  className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-extrabold text-xs whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {isSyncingPoHiUrl ? 'Syncing...' : 'Sync PO_HI.DBF'}
                </button>
              </div>
            </div>
          </div>

          {/* Filters Bar: Window Days, Source Filter, Price Tier Filter, Search */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800">
                {(
                  [
                    { days: 1, label: '24h' },
                    { days: 7, label: '7 Days' },
                    { days: 14, label: '14 Days' },
                    { days: 30, label: '30 Days' },
                    { days: 90, label: '90 Days' },
                    { days: 0, label: 'All Time' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.days}
                    type="button"
                    onClick={() => setSalesWindowDays(opt.days)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      salesWindowDays === opt.days
                        ? 'bg-emerald-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800">
                {(
                  [
                    { id: 'all', label: 'All Sources' },
                    { id: 'invoice_dbf', label: 'INVOICE.DBF' },
                    { id: 'po_hi_negative', label: 'PO_HI (-Qty)' },
                    { id: 'receipts', label: 'All Receipts' },
                    { id: 'deltas', label: 'Stock Deltas' },
                  ] as const
                ).map((src) => (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => setSalesSourceFilter(src.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      salesSourceFilter === src.id
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {src.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800">
                {(
                  [
                    { id: 'all', label: 'Day + Night' },
                    { id: 'day', label: 'Day Price (CUST 6)' },
                    { id: 'night', label: 'Night Price (Blank/7)' },
                  ] as const
                ).map((tier) => (
                  <button
                    key={tier.id}
                    type="button"
                    onClick={() => setPriceTierFilter(tier.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      priceTierFilter === tier.id
                        ? 'bg-sky-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tier.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={salesSearch}
                onChange={(e) => setSalesSearch(e.target.value)}
                placeholder="Filter by SKU, product, vendor, invoice..."
                className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 focus:border-emerald-400 focus:outline-none text-xs text-white placeholder-slate-500"
              />
            </div>
          </div>

          {/* Day Price vs Night Price & PO_HI Negative-Qty Breakdown Strip */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="bg-slate-900 border border-amber-500/30 rounded-2xl p-4 flex items-center justify-between">
              <div>
                <span className="text-[11px] font-mono uppercase tracking-wider text-amber-300 font-bold block">
                  Day Price Sales (CUST_NUM = 6)
                </span>
                <div className="text-xl font-bold font-mono tabular-nums text-amber-300 mt-1">
                  ${salesOverviewKpis.dayRevenue.toFixed(2)}
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {salesOverviewKpis.dayUnits} units &middot; {salesOverviewKpis.dayLines} invoice lines
                </span>
              </div>
              <div className="text-right font-mono tabular-nums">
                <span className="text-sm font-extrabold text-amber-300">
                  {salesOverviewKpis.totalRevenue > 0
                    ? `${((salesOverviewKpis.dayRevenue / salesOverviewKpis.totalRevenue) * 100).toFixed(0)}%`
                    : '0%'}
                </span>
                <span className="text-[10px] text-slate-400 block">of revenue</span>
              </div>
            </div>

            <div className="bg-slate-900 border border-emerald-500/30 rounded-2xl p-4 flex items-center justify-between">
              <div>
                <span className="text-[11px] font-mono uppercase tracking-wider text-emerald-300 font-bold block">
                  Night Price Sales (Blank / CUST_NUM = 7)
                </span>
                <div className="text-xl font-bold font-mono tabular-nums text-emerald-400 mt-1">
                  ${salesOverviewKpis.nightRevenue.toFixed(2)}
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {salesOverviewKpis.nightUnits} units &middot; {salesOverviewKpis.nightLines} invoice lines
                </span>
              </div>
              <div className="text-right font-mono tabular-nums">
                <span className="text-sm font-extrabold text-emerald-400">
                  {salesOverviewKpis.totalRevenue > 0
                    ? `${((salesOverviewKpis.nightRevenue / salesOverviewKpis.totalRevenue) * 100).toFixed(0)}%`
                    : '0%'}
                </span>
                <span className="text-[10px] text-slate-400 block">of revenue</span>
              </div>
            </div>

            <div className="bg-slate-900 border border-sky-500/30 rounded-2xl p-4 flex items-center justify-between">
              <div>
                <span className="text-[11px] font-mono uppercase tracking-wider text-sky-300 font-bold block">
                  PO_HI.DBF Negative-Qty Sales
                </span>
                <div className="text-xl font-bold font-mono tabular-nums text-sky-300 mt-1">
                  {salesOverviewKpis.poHiNegUnits} units
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  ${salesOverviewKpis.poHiNegRevenue.toFixed(2)} value &middot; {salesOverviewKpis.poHiNegLines} lines
                </span>
              </div>
              <div className="text-right font-mono tabular-nums">
                <span className="text-sm font-extrabold text-sky-300">
                  {salesOverviewKpis.totalUnits > 0
                    ? `${((salesOverviewKpis.poHiNegUnits / salesOverviewKpis.totalUnits) * 100).toFixed(0)}%`
                    : '0%'}
                </span>
                <span className="text-[10px] text-slate-400 block">of units</span>
              </div>
            </div>
          </div>

          {/* 4 Sales KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Total Sales Revenue
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-emerald-400">
                  $
                  {salesOverviewKpis.totalRevenue.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {salesOverviewKpis.totalTransactions} Synced Line Items
              </span>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Total Units Sold
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-white">
                  {salesOverviewKpis.totalUnits.toLocaleString()}
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums text-amber-400">
                Avg{' '}
                {(
                  salesOverviewKpis.totalUnits /
                  Math.max(1, salesWindowDays > 0 ? salesWindowDays : 30)
                ).toFixed(1)}{' '}
                units / day
              </span>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Est. Gross Profit
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-cyan-300">
                  $
                  {salesOverviewKpis.totalProfit.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                Gross Margin: {salesOverviewKpis.marginPct.toFixed(1)}%
              </span>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-400">
                Active Selling SKUs
              </span>
              <div className="my-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-white">
                  {salesOverviewKpis.activeSkus}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {' '}
                  / {items.length} SKUs
                </span>
              </div>
              {onModeChange ? (
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onModeChange('reorder');
                  }}
                  className="text-xs font-mono tabular-nums font-bold text-sky-400 hover:underline text-left flex items-center gap-1 cursor-pointer"
                >
                  <span>{allReorderSuggestions.length} Need Restock</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              ) : (
                <span className="text-xs font-mono tabular-nums text-sky-400">
                  {allReorderSuggestions.length} Need Restock
                </span>
              )}
            </div>
          </div>

          {/* Visual Trend Charts Grid (2 Columns on Desktop) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
            {/* Chart 1: Daily Revenue & Unit Sales Trend */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col justify-between space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Daily Sales &amp; Velocity Trend</span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Last {dailyTrendSeries.list.length} days performance &middot; Click any bar to inspect
                  </p>
                </div>

                <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 self-start">
                  <button
                    type="button"
                    onClick={() => setDailyChartMetric('revenue')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      dailyChartMetric === 'revenue'
                        ? 'bg-emerald-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Revenue ($)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDailyChartMetric('units')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      dailyChartMetric === 'units'
                        ? 'bg-sky-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Units Sold
                  </button>
                </div>
              </div>

              {/* Interactive Bar Chart */}
              <div className="pt-2">
                <div className="h-44 flex items-end gap-1.5 sm:gap-2 px-1 border-b border-slate-800 pb-2">
                  {dailyTrendSeries.list.map((bucket) => {
                    const val =
                      dailyChartMetric === 'revenue' ? bucket.revenue : bucket.units;
                    const maxVal =
                      dailyChartMetric === 'revenue'
                        ? dailyTrendSeries.maxRevenue
                        : dailyTrendSeries.maxUnits;
                    const heightPct = val > 0 ? Math.max(8, Math.round((val / maxVal) * 100)) : 2;
                    const isSelected = activeDayDetail?.dateKey === bucket.dateKey;

                    return (
                      <button
                        key={bucket.dateKey}
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setSelectedDayKey((prev) =>
                            prev === bucket.dateKey ? null : bucket.dateKey
                          );
                        }}
                        title={`${bucket.label}: $${bucket.revenue.toFixed(2)} (${bucket.units} units)`}
                        className="flex-1 h-full flex flex-col justify-end items-center group cursor-pointer focus:outline-none"
                      >
                        <div
                          className={`w-full rounded-t-md transition-all ${
                            val === 0
                              ? 'bg-slate-800/60'
                              : isSelected
                              ? dailyChartMetric === 'revenue'
                                ? 'bg-emerald-400'
                                : 'bg-sky-400'
                              : dailyChartMetric === 'revenue'
                              ? 'bg-emerald-500/60 group-hover:bg-emerald-400'
                              : 'bg-sky-500/60 group-hover:bg-sky-400'
                          }`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between pt-1.5 text-[10px] font-mono tabular-nums text-slate-400">
                  <span>{dailyTrendSeries.list[0]?.label}</span>
                  <span>
                    Daily Avg:{' '}
                    {dailyChartMetric === 'revenue'
                      ? `$${dailyTrendSeries.avgRevenue.toFixed(2)}`
                      : `${dailyTrendSeries.avgUnits.toFixed(1)} units`}
                  </span>
                  <span>
                    {dailyTrendSeries.list[dailyTrendSeries.list.length - 1]?.label}
                  </span>
                </div>
              </div>

              {/* Selected Day Summary Footer */}
              {activeDayDetail && (
                <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
                  <span className="text-slate-300 font-bold">
                    {activeDayDetail.label}
                  </span>
                  <div className="flex items-center gap-2 text-slate-300">
                    <span className="text-emerald-400 font-bold">
                      ${activeDayDetail.revenue.toFixed(2)}
                    </span>
                    <span aria-hidden="true">&middot;</span>
                    <span className="text-sky-400 font-bold">
                      {activeDayDetail.units} units
                    </span>
                    <span aria-hidden="true">&middot;</span>
                    <span className="text-slate-400">
                      {activeDayDetail.txCount} lines
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Chart 2: Category & Vendor Sales Breakdown */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col justify-between space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-sky-400 shrink-0" />
                    <span>
                      Sales by {breakdownDimension === 'category' ? 'Category' : 'Vendor'}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Proportional revenue share and unit volume breakdown
                  </p>
                </div>

                <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 self-start">
                  <button
                    type="button"
                    onClick={() => setBreakdownDimension('category')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      breakdownDimension === 'category'
                        ? 'bg-sky-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    By Category
                  </button>
                  <button
                    type="button"
                    onClick={() => setBreakdownDimension('vendor')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      breakdownDimension === 'vendor'
                        ? 'bg-sky-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    By Vendor
                  </button>
                </div>
              </div>

              {dimensionBreakdown.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  Load or import MicroBiz sales data to view{' '}
                  {breakdownDimension === 'category' ? 'category' : 'vendor'} distribution.
                </div>
              ) : (
                <div className="space-y-3 my-auto">
                  {dimensionBreakdown.map((item) => (
                    <div key={item.name} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-white truncate max-w-[180px] sm:max-w-[240px]">
                          {item.name}
                        </span>
                        <div className="flex items-center gap-2 font-mono tabular-nums text-slate-300">
                          <span className="text-emerald-400 font-bold">
                            ${item.revenue.toFixed(2)}
                          </span>
                          <span aria-hidden="true">&middot;</span>
                          <span>{item.units}u</span>
                          <span aria-hidden="true">&middot;</span>
                          <span className="text-slate-400">
                            {item.sharePct.toFixed(0)}%
                          </span>
                        </div>
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-950 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-sky-400 transition-all"
                          style={{ width: `${item.barWidthPct}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-xs font-mono tabular-nums text-slate-400">
                <span>
                  Top {dimensionBreakdown.length}{' '}
                  {breakdownDimension === 'category' ? 'Categories' : 'Vendors'}
                </span>
                <span>Ranked by Revenue ($)</span>
              </div>
            </div>
          </div>

          {/* Top-Selling Products & Velocity Table */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h4 className="text-sm sm:text-base font-extrabold text-white">
                  Top-Selling Products &amp; Reorder Velocity
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Per-SKU units sold, daily velocity, days of supply remaining, and restock recommendations
                </p>
              </div>

              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 self-start">
                {(
                  [
                    { id: 'units', label: 'Units' },
                    { id: 'revenue', label: 'Revenue' },
                    { id: 'velocity', label: 'Velocity' },
                    { id: 'supply', label: 'Low Supply' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setTopSellerSort(s.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      topSellerSort === s.id
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {topSellingProducts.length === 0 ? (
              <div className="py-12 px-4 text-center space-y-3">
                <Receipt className="w-10 h-10 text-slate-600 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-bold text-white">
                    No MicroBiz Sales Recorded Yet
                  </p>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Go to <strong className="text-emerald-400">Settings &rarr; Database &amp; File Tools</strong> to sync MicroBiz Windows{' '}
                    <span className="font-mono text-slate-300">TRANS.DBF</span>,{' '}
                    <span className="font-mono text-slate-300">PRODUCT.DBF</span>, or{' '}
                    <span className="font-mono text-slate-300">PO.DBF</span> files.
                  </p>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-mono uppercase text-slate-400 bg-slate-950/50">
                      <th className="py-3 px-4">SKU</th>
                      <th className="py-3 px-4">Product Name</th>
                      <th className="py-3 px-4">Vendor</th>
                      <th className="py-3 px-4 text-right">On-Hand</th>
                      <th className="py-3 px-4 text-right">Units Sold</th>
                      <th className="py-3 px-4 text-right">Velocity / Day</th>
                      <th className="py-3 px-4 text-right">Days Supply</th>
                      <th className="py-3 px-4 text-right">Revenue</th>
                      <th className="py-3 px-4 text-right">Restock Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {topSellingProducts.slice(0, 60).map((row) => (
                      <tr
                        key={row.item.id}
                        className="hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3 px-4 font-mono tabular-nums font-bold text-amber-400 whitespace-nowrap">
                          {row.item.sku}
                        </td>
                        <td className="py-3 px-4 font-semibold text-white">
                          {toTitleCase(row.item.name)}
                        </td>
                        <td className="py-3 px-4 text-slate-400">
                          {resolveVendorDisplayName(row.item.vendor) || 'Unassigned'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                          {row.item.expectedQty}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-emerald-400">
                          {row.unitsSold}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                          {row.velocity.toFixed(2)}/d
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {row.daysOfSupply !== null ? (
                            <span
                              className={
                                row.daysOfSupply <= 7
                                  ? 'text-rose-400 font-bold'
                                  : row.daysOfSupply <= 14
                                  ? 'text-amber-300 font-semibold'
                                  : 'text-slate-300'
                              }
                            >
                              {row.daysOfSupply.toFixed(0)}d
                            </span>
                          ) : (
                            <span className="text-slate-500">&mdash;</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-white">
                          ${row.revenue.toFixed(2)}
                        </td>
                        <td
                          className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {row.suggestedReorderQty > 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                const res = queueItemsToScanToOrder([
                                  {
                                    item: row.item,
                                    orderQty: row.suggestedReorderQty,
                                  },
                                ]);
                                soundFx.playCountConfirmed();
                                setStatusBanner({
                                  message: `Queued +${res.totalUnitsQueued} units of "${row.item.name}" to Scan to Order.`,
                                  type: 'success',
                                  showOrderLink: Boolean(onOpenScanToOrder),
                                });
                              }}
                              className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-400 hover:text-slate-950 border border-sky-500/30 text-sky-300 font-bold cursor-pointer transition-colors"
                            >
                              Queue +{row.suggestedReorderQty}
                            </button>
                          ) : (
                            <span className="text-slate-500">Stock OK</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Recent Sales & Stock-Drop Ledger */}
          {filteredSalesRecords.length > 0 && (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="p-4 sm:p-5 border-b border-slate-800">
                <h4 className="text-sm sm:text-base font-extrabold text-white">
                  Recent MicroBiz Sales &amp; Stock-Drop Ledger ({filteredSalesRecords.length})
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Chronological log of synced MicroBiz invoice lines and PRODUCT.DBF on-hand stock decreases
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] font-mono uppercase text-slate-400 bg-slate-950/50">
                      <th className="py-3 px-4">Date / Time</th>
                      <th className="py-3 px-4">Source / Invoice</th>
                      <th className="py-3 px-4">SKU</th>
                      <th className="py-3 px-4">Product Name</th>
                      <th className="py-3 px-4 text-right">Qty Sold</th>
                      <th className="py-3 px-4 text-right">Unit Price</th>
                      <th className="py-3 px-4 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-xs">
                    {filteredSalesRecords.slice(0, 100).map((rec) => {
                      const prodName = rec.itemName || (rec as any).name || '';
                      return (
                        <tr
                          key={rec.id}
                          className="hover:bg-slate-800/40 transition-colors"
                        >
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                            {new Date(rec.timestamp).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                          </td>
                          <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                            {rec.source === 'product_delta' ? (
                              <span className="text-amber-300 font-bold">
                                Stock Delta
                              </span>
                            ) : rec.source === 'po_hi_negative' ? (
                              <span className="text-sky-300 font-bold">
                                PO_HI (-Qty){rec.invoiceNumber ? ` #${rec.invoiceNumber}` : ''}
                              </span>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className="text-emerald-300 font-bold">
                                  {rec.invoiceNumber
                                    ? `INV #${rec.invoiceNumber}`
                                    : rec.source === 'invoice_dbf'
                                    ? 'INVOICE.DBF'
                                    : 'TRANS.DBF'}
                                </span>
                                {rec.priceTier === 'day' && (
                                  <span className="text-[10px] font-mono text-amber-300">
                                    &middot; Day (CUST 6)
                                  </span>
                                )}
                                {rec.priceTier === 'night' && (
                                  <span className="text-[10px] font-mono text-emerald-400">
                                    &middot; Night
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums font-bold text-amber-400 whitespace-nowrap">
                            {rec.sku}
                          </td>
                          <td className="py-2.5 px-4 font-semibold text-white">
                            {toTitleCase(prodName)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-white">
                            -{rec.qtySold}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                            {rec.unitPrice !== undefined
                              ? `$${rec.unitPrice.toFixed(2)}`
                              : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-emerald-400">
                            {rec.totalRevenue !== undefined
                              ? `$${rec.totalRevenue.toFixed(2)}`
                              : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface SalesAndReorderScreenProps {
  session: InventorySession;
  companyLogo?: string | null;
  companyName?: string | null;
  initialMode?: SalesAndReorderMode;
  onBack: () => void;
  onEditProductModal: (item: InventoryItem) => void;
  onOpenScanToOrder: () => void;
  onOpenSalesForecast?: () => void;
}

export function SalesAndReorderScreen({
  session,
  companyLogo,
  companyName,
  initialMode = 'reorder',
  onBack,
  onEditProductModal,
  onOpenScanToOrder,
  onOpenSalesForecast,
}: SalesAndReorderScreenProps) {
  const [mode, setMode] = useState<SalesAndReorderMode>(initialMode);
  const effectiveBrandName = getEffectiveCompanyName(companyName);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <AppTopBar
        title={
          mode === 'reorder'
            ? `${effectiveBrandName} — Auto-Reorder`
            : `${effectiveBrandName} — Sales Dashboard`
        }
        companyLogo={companyLogo}
        onBack={() => {
          soundFx.playKeyClick();
          onBack();
        }}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 pt-4 sm:pt-6 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-8">
        <SalesAndReorderPanel
          items={session.items}
          mode={mode}
          onModeChange={setMode}
          onEditProductModal={onEditProductModal}
          onOpenScanToOrder={onOpenScanToOrder}
          onOpenSalesForecast={onOpenSalesForecast}
          showModeSwitcher={true}
        />
      </main>
    </div>
  );
}
