import React, { useState, useMemo, useEffect, useLayoutEffect } from 'react';
import {
  ArrowLeft,
  ShieldCheck,
  FolderKanban,
  AlertTriangle,
  CheckCircle2,
  TrendingUp,
  TrendingDown,
  Download,
  Cloud,
  Clock,
  DollarSign,
  Search,
  BarChart3,
  ChevronDown,
  Scan,
  UserCheck,
  Pencil,
  Building2,
  MapPin,
  CheckCheck,
  CalendarClock,
  FileText,
  ShoppingCart,
  Plus,
  Check,
  Filter,
  Award,
  Sparkles,
  Upload,
  Calendar,
  Receipt,
  Share2,
  Layers,
  Trash2,
  FileSpreadsheet,
  Gauge,
  Sun,
  Moon,
  ArrowUpRight,
  ArrowDownRight,
  ArrowUpDown,
  Tag,
  Truck,
  X,
} from 'lucide-react';
import { ScannerKeyboardButton } from './BluetoothSoftKeyboard';
import { InventoryItem, InventorySession, ProductCostChangeRecord } from '../types/inventory';
import { Dashboard } from './Dashboard';
import { downloadCsvFile, canShareExportFiles } from '../utils/csvParser';
import {
  getBeverageLotAlertSummary,
  loadTrackedBeverageLots,
  evaluateLotFreshness,
  evaluateLotRotationStatus,
  formatReadableDate,
  exportTrackedLotsCsv,
  exportTrackedLotsPdf,
  TrackedBeverageLot,
} from '../utils/lotDecoder';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';
import { isSessionFinalized } from '../utils/storage';
import {
  DEFAULT_LOGO_URL,
  getEffectiveCompanyName,
  getEffectiveBrandPrefix,
  getCompanyAddress,
  getCounterName,
  saveCounterName,
} from '../utils/branding';
import {
  formatCategoryDisplay,
  loadManagedVendors,
  resolveVendorDisplayName,
  getCombinedItemTypes,
  saveCustomItemType,
  removeSavedItemType,
  loadSavedCustomItemTypes,
} from '../utils/categories';
import { AppTopBar } from './AppTopBar';
import {
  getMicroBizSalesSync,
  onMicroBizSalesChanged,
  queueItemsToScanToOrder,
  buildPosBarcodeMatcher,
  getSaleRecordSourceGroupKey,
  deleteSalesRecordsBySourceFile,
  clearAllSalesDataAndResetCatalog,
  getEffectiveProductCostChanges,
  onProductCostChangesUpdated,
  removeProductCostChangeRecord,
  clearProductCostChangesSync,
  saveProductsToLocalDb,
} from '../services/localProductDb';
import {
  exportTopSellingItemsPdf,
  shareTopSellingItemsPdf,
  exportDayNightSalesPdf,
  shareDayNightSalesPdf,
  exportProductCostChangesPdf,
  exportSalesByItemTypePdf,
  exportSalesByVendorPdf,
  SalesCategoryBreakdownRow,
  DayNightReportRow,
} from '../utils/salesPdfExport';
import {
  AbcFilterTier,
  computeAbcClassificationMap,
  computeAbcSummaryStats,
  getItemAbcAnalysis,
  getAbcBadgeClasses,
} from '../utils/abcClassification';
import {
  DeadStockDisposition,
  loadDeadStockFlags,
  saveDeadStockFlags,
  analyzeDeadAndSlowStock,
} from '../utils/deadStockAnalyzer';
import { DeadStockReportView } from './DeadStockReportView';
import {
  InventoryHealthDashboard,
  InventoryHealthCompactStrip,
  computeInventoryHealth,
  HealthSegmentFilter,
} from './InventoryHealthDashboard';
import {
  NO_LOCATION_SCANNED_LABEL,
  getItemCountedLocationEntries,
  formatItemCountedLocationsSummary,
  buildCountedLocationRollups,
} from '../utils/locations';
import { getSaleRecordEffectiveTimeBounds } from '../utils/dbfParser';

interface TopSellingItemRow {
  rank: number;
  sku: string;
  vendorSku?: string;
  name: string;
  category: string;
  itemType?: string;
  vendor?: string;
  unitsSold: number;
  revenue: number;
  profit: number;
  currentStock: number;
  minStock?: number;
  avgDailySales: number;
  suggestedReorderQty: number;
  lastSoldAt?: string;
  catalogItem?: InventoryItem;
}

interface ReportsScreenProps {
  session: InventorySession;
  allSessions: InventorySession[];
  companyLogo?: string | null;
  isDbSaving?: boolean;
  localDbCount?: number;
  initialTab?: ReportTab;
  initialSalesSubView?: SalesReportSubView;
  onBack: () => void;
  onSelectSession: (id: string) => void;
  onOpenCountScreen: (itemToSelect?: InventoryItem) => void;
  onEditProductModal: (item: InventoryItem) => void;
  onOpenExport: () => void;
  onOpenDbSafety: () => void;
  onUpdateSession: (updated: InventorySession) => void;
  onOpenFinalizeCounts?: () => void;
  onOpenLotTracker?: () => void;
  onOpenScanToOrder?: () => void;
  onOpenAutoReorder?: () => void;
  onOpenSalesCsvUpload?: () => void;
  onOpenInternalPoUpload?: () => void;
}

export type ReportTab =
  | 'hub'
  | 'valuation'
  | 'discrepancies'
  | 'history'
  | 'categories'
  | 'top_sellers'
  | 'beverage_lots'
  | 'dead_stock'
  | 'inventory_health'
  | 'cost_changes';
type LotReportFilterStatus =
  | 'all'
  | 'rotation_check'
  | 'action_needed'
  | 'expired'
  | 'expiring_soon'
  | 'fresh';
type TopSellerPeriod = 'all' | 'day' | 'week' | 'month' | 'year' | 'custom';
type TopSellerRankBy = 'units' | 'revenue' | 'profit';
export type SalesReportSubView =
  | 'hub'
  | 'overview'
  | 'day_night'
  | 'item_types'
  | 'vendors'
  | 'trends'
  | 'top_sellers'
  | 'transactions'
  | 'forecast';

type DayNightTierFilter = 'all' | 'day_only' | 'night_only' | 'both';
type DayNightSortBy =
  | 'total_revenue'
  | 'total_units'
  | 'day_revenue'
  | 'day_units'
  | 'night_revenue'
  | 'night_units'
  | 'total_profit';

interface SalesForecastItemRow {
  rank: number;
  sku: string;
  vendorSku?: string;
  name: string;
  category: string;
  vendor?: string;
  historicalUnits: number;
  recent14dUnits: number;
  baselineDailyVelocity: number;
  weightedDailyVelocity: number;
  trend: 'accelerating' | 'steady';
  projectedUnits: number;
  projectedRevenue: number;
  projectedProfit: number;
  currentStock: number;
  minStock: number;
  unitsPerCase: number;
  daysOfSupply: number | null;
  estimatedRunoutDate: string;
  isStockoutRisk: boolean;
  recommendedOrderQty: number;
  catalogItem?: InventoryItem;
}

const REPORTS_FILTER_STORAGE_KEY = 'scancount_reports_filter_state_v1';

interface SavedReportsFilterState {
  activeTab: ReportTab;
  varianceFilter: 'all_variances' | 'over' | 'under' | 'uncounted';
  varianceSearch: string;
}

let cachedReportsFilterState: SavedReportsFilterState | null = null;

function loadSavedReportsFilterState(): SavedReportsFilterState {
  if (cachedReportsFilterState) return cachedReportsFilterState;
  try {
    const raw = sessionStorage.getItem(REPORTS_FILTER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedReportsFilterState>;
      cachedReportsFilterState = {
        activeTab: parsed.activeTab || 'hub',
        varianceFilter: parsed.varianceFilter || 'all_variances',
        varianceSearch: parsed.varianceSearch || '',
      };
      return cachedReportsFilterState;
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    activeTab: 'hub',
    varianceFilter: 'all_variances',
    varianceSearch: '',
  };
}

export function ReportsScreen({
  session,
  allSessions,
  companyLogo,
  isDbSaving,
  localDbCount,
  initialTab,
  initialSalesSubView,
  onBack,
  onSelectSession,
  onOpenCountScreen,
  onEditProductModal,
  onOpenExport,
  onOpenDbSafety,
  onUpdateSession,
  onOpenLotTracker,
  onOpenScanToOrder,
  onOpenAutoReorder,
}: ReportsScreenProps) {
  const initialFilterState = loadSavedReportsFilterState();
  const [activeTab, setActiveTab] = useState<ReportTab>(() => initialTab || 'hub');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const [varianceFilter, setVarianceFilter] = useState<'all_variances' | 'over' | 'under' | 'uncounted'>(
    () => initialFilterState.varianceFilter
  );
  const [varianceSearch, setVarianceSearch] = useState<string>(
    () => initialFilterState.varianceSearch
  );
  const [isVarianceSearchFocused, setIsVarianceSearchFocused] = useState<boolean>(false);
  const [isEditingCounter, setIsEditingCounter] = useState<boolean>(false);
  const [counterDraft, setCounterDraft] = useState<string>(
    () => session.counterName || getCounterName() || ''
  );

  // Sales Report state
  const [salesSubView, setSalesSubView] = useState<SalesReportSubView>(
    () => initialSalesSubView || 'hub'
  );
  useEffect(() => {
    if (initialSalesSubView) {
      setSalesSubView(initialSalesSubView);
    }
  }, [initialSalesSubView]);

  const [forecastHorizonDays, setForecastHorizonDays] = useState<7 | 14 | 30 | 90>(30);
  const [forecastRiskFilter, setForecastRiskFilter] = useState<
    'all' | 'stockout_risk' | 'accelerating'
  >('all');
  const [forecastSortBy, setForecastSortBy] = useState<
    'demand' | 'revenue' | 'runout' | 'order_qty'
  >('demand');
  const [dayNightTierFilter, setDayNightTierFilter] = useState<DayNightTierFilter>('all');
  const [dayNightSortBy, setDayNightSortBy] = useState<DayNightSortBy>('total_revenue');

  const [salesRecords, setSalesRecords] = useState(() =>
    initialTab === 'top_sellers' || initialTab === 'dead_stock' || initialTab === 'cost_changes'
      ? getMicroBizSalesSync()
      : []
  );
  const [salesLoaded, setSalesLoaded] = useState<boolean>(
    () =>
      initialTab === 'top_sellers' || initialTab === 'dead_stock' || initialTab === 'cost_changes'
  );

  useEffect(() => {
    if (salesLoaded) return;
    if (activeTab !== 'hub') {
      setSalesRecords(getMicroBizSalesSync());
      setSalesLoaded(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setSalesRecords(getMicroBizSalesSync());
      setSalesLoaded(true);
    }, 50);
    return () => window.clearTimeout(timer);
  }, [activeTab, salesLoaded]);

  const [periodBySubView, setPeriodBySubView] = useState<
    Record<SalesReportSubView, { period: TopSellerPeriod; startDate: string; endDate: string }>
  >(() => {
    const startDate = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const endDate = new Date().toISOString().slice(0, 10);
    const createDefault = () => ({
      period: 'all' as TopSellerPeriod,
      startDate,
      endDate,
    });
    return {
      hub: createDefault(),
      overview: createDefault(),
      day_night: createDefault(),
      item_types: createDefault(),
      vendors: createDefault(),
      trends: createDefault(),
      top_sellers: createDefault(),
      transactions: createDefault(),
      forecast: createDefault(),
    };
  });

  const activeSubViewPeriod = periodBySubView[salesSubView] || periodBySubView.hub;
  const topSellersPeriod = activeSubViewPeriod.period;
  const customStartDate = activeSubViewPeriod.startDate;
  const customEndDate = activeSubViewPeriod.endDate;

  const setTopSellersPeriod = (
    next: TopSellerPeriod | ((prev: TopSellerPeriod) => TopSellerPeriod)
  ) => {
    setPeriodBySubView((prevMap) => {
      const current = prevMap[salesSubView] || prevMap.hub;
      const resolvedPeriod = typeof next === 'function' ? next(current.period) : next;
      return {
        ...prevMap,
        [salesSubView]: {
          ...current,
          period: resolvedPeriod,
        },
      };
    });
  };

  const setCustomStartDate = (next: string | ((prev: string) => string)) => {
    setPeriodBySubView((prevMap) => {
      const current = prevMap[salesSubView] || prevMap.hub;
      const resolvedStart = typeof next === 'function' ? next(current.startDate) : next;
      return {
        ...prevMap,
        [salesSubView]: {
          ...current,
          startDate: resolvedStart,
        },
      };
    });
  };

  const setCustomEndDate = (next: string | ((prev: string) => string)) => {
    setPeriodBySubView((prevMap) => {
      const current = prevMap[salesSubView] || prevMap.hub;
      const resolvedEnd = typeof next === 'function' ? next(current.endDate) : next;
      return {
        ...prevMap,
        [salesSubView]: {
          ...current,
          endDate: resolvedEnd,
        },
      };
    });
  };
  const [topSellersRankBy, setTopSellersRankBy] = useState<TopSellerRankBy>('units');
  const [topSellersCategory, setTopSellersCategory] = useState<string>('ALL');
  const [topSellersVendor, setTopSellersVendor] = useState<string>('ALL');
  const [topSellersSearch, setTopSellersSearch] = useState<string>('');
  const [salesTrendMetric, setSalesTrendMetric] = useState<'revenue' | 'units'>('revenue');
  const [salesTrendGranularity, setSalesTrendGranularity] = useState<'auto' | 'month' | 'day'>(
    'auto'
  );
  const [trendsIsolatedBucket, setTrendsIsolatedBucket] = useState<{
    dateKey: string;
    startDateYmd: string;
    endDateYmd: string;
    granularity: 'month' | 'day';
    prevPeriod: TopSellerPeriod;
    prevStartDate: string;
    prevEndDate: string;
  } | null>(null);
  const [salesBreakdownBy, setSalesBreakdownBy] = useState<'category' | 'item_type' | 'vendor'>(
    'category'
  );
  const [expandedItemType, setExpandedItemType] = useState<string>('ALL');
  const [itemTypesTick, setItemTypesTick] = useState<number>(0);
  const [newCustomItemTypeInput, setNewCustomItemTypeInput] = useState<string>('');
  const [showCustomItemTypeManager, setShowCustomItemTypeManager] = useState<boolean>(false);
  const [vendorReportSelectedVendor, setVendorReportSelectedVendor] = useState<string>('ALL');
  const [vendorReportSelectedCategory, setVendorReportSelectedCategory] = useState<string>('ALL');
  const [vendorReportSearch, setVendorReportSearch] = useState<string>('');
  const [isVendorReportSearchFocused, setIsVendorReportSearchFocused] = useState<boolean>(false);
  const [vendorReportSortBy, setVendorReportSortBy] = useState<
    'revenue' | 'units' | 'profit' | 'name'
  >('revenue');
  const [expandedVendorName, setExpandedVendorName] = useState<string>('ALL');
  const [salesLogSourceFilter, setSalesLogSourceFilter] = useState<
    'all' | 'receipts' | 'internal_po' | 'deltas'
  >('all');
  const [salesLogLimit, setSalesLogLimit] = useState<number>(50);
  const [selectedSalesFileKey, setSelectedSalesFileKey] = useState<string>('ALL');
  const [confirmDeleteFileKey, setConfirmDeleteFileKey] = useState<string | null>(null);
  const [confirmClearAllSales, setConfirmClearAllSales] = useState<boolean>(false);
  const [queuedSkuSet, setQueuedSkuSet] = useState<Set<string>>(new Set());
  const [exportToastMessage, setExportToastMessage] = useState<string | null>(null);
  const [supportsNativeShare] = useState<boolean>(() => canShareExportFiles());
  const [abcFilter, setAbcFilter] = useState<AbcFilterTier>('ALL');

  // Beverage Lots & Expiration Report state
  const [trackedLots, setTrackedLots] = useState<TrackedBeverageLot[]>(() =>
    loadTrackedBeverageLots()
  );
  const [lotStatusFilter, setLotStatusFilter] = useState<LotReportFilterStatus>('all');
  const [isLotFilterDropdownOpen, setIsLotFilterDropdownOpen] = useState<boolean>(false);
  const [lotSearchQuery, setLotSearchQuery] = useState<string>('');
  const [lotExportToast, setLotExportToast] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab === 'beverage_lots') {
      setTrackedLots(loadTrackedBeverageLots());
    }
  }, [activeTab]);

  const evaluatedBeverageLots = useMemo(() => {
    if (activeTab !== 'beverage_lots') return [];
    return trackedLots
      .map((lot) => {
        const freshness = evaluateLotFreshness(lot.productionDate, lot.expirationDate);
        const rotation = evaluateLotRotationStatus(lot);
        return {
          ...lot,
          ...freshness,
          rotation,
        };
      })
      .sort((a, b) => {
        if (a.daysRemaining !== null && b.daysRemaining !== null) {
          return a.daysRemaining - b.daysRemaining;
        }
        if (a.daysRemaining !== null) return -1;
        if (b.daysRemaining !== null) return 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [activeTab, trackedLots]);

  const filteredBeverageLots = useMemo(() => {
    if (activeTab !== 'beverage_lots') return [];
    const q = lotSearchQuery.trim().toLowerCase();
    return evaluatedBeverageLots.filter((lot) => {
      if (lotStatusFilter === 'rotation_check') {
        if (lot.quantity <= 0 || !lot.rotation.isCheckNeeded) return false;
      } else if (lotStatusFilter === 'action_needed') {
        if (lot.status !== 'expired' && lot.status !== 'critical' && lot.status !== 'warning') {
          return false;
        }
      } else if (lotStatusFilter === 'expired') {
        if (lot.status !== 'expired') return false;
      } else if (lotStatusFilter === 'expiring_soon') {
        if (lot.status !== 'critical' && lot.status !== 'warning') return false;
      } else if (lotStatusFilter === 'fresh') {
        if (lot.status !== 'fresh') return false;
      }

      if (!q) return true;
      return (
        lot.productName.toLowerCase().includes(q) ||
        lot.sku.toLowerCase().includes(q) ||
        lot.lotCode.toLowerCase().includes(q) ||
        (lot.location || '').toLowerCase().includes(q) ||
        (lot.notes || '').toLowerCase().includes(q)
      );
    });
  }, [activeTab, evaluatedBeverageLots, lotStatusFilter, lotSearchQuery]);

  const beverageLotSummary = useMemo(
    () => getBeverageLotAlertSummary(trackedLots),
    [trackedLots]
  );

  useEffect(() => {
    const unsub = onMicroBizSalesChanged(() => {
      setSalesRecords(getMicroBizSalesSync());
      setSalesLoaded(true);
    });
    return () => unsub();
  }, []);

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, 0);
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [activeTab, salesSubView]);

  useEffect(() => {
    const nextState: SavedReportsFilterState = {
      activeTab: 'hub',
      varianceFilter,
      varianceSearch,
    };
    cachedReportsFilterState = nextState;
    try {
      sessionStorage.setItem(REPORTS_FILTER_STORAGE_KEY, JSON.stringify(nextState));
    } catch {
      // Ignore storage write errors
    }
  }, [varianceFilter, varianceSearch]);

  const isSearchingVariance = activeTab === 'discrepancies' && (isVarianceSearchFocused || varianceSearch.trim().length > 0);

  const effectiveCounter = session.counterName || getCounterName() || '';
  const effectiveBrandName = getEffectiveCompanyName();
  const companyAddress = getCompanyAddress();

  const handleSaveReportCounter = (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.playCountConfirmed();
    const trimmed = counterDraft.trim();
    saveCounterName(trimmed || null);
    onUpdateSession({
      ...session,
      counterName: trimmed || undefined,
      updatedAt: new Date().toISOString(),
    });
    setIsEditingCounter(false);
  };

  const isPosted = isSessionFinalized(session);
  const postingStatusLabel = isPosted ? 'Posted' : 'Not Posted';
  const reportItems = useMemo(
    () =>
      isPosted && session.postedItems && session.postedItems.length > 0
        ? session.postedItems
        : session.items,
    [isPosted, session.postedItems, session.items]
  );
  const reportSession: InventorySession = useMemo(
    () => ({
      ...session,
      items: reportItems,
    }),
    [session, reportItems]
  );

  // Pareto ABC Classification Map & Summary across reportItems (computed lazily only for tabs that use ABC)
  const needsAbcMap =
    activeTab === 'discrepancies' || activeTab === 'valuation' || activeTab === 'top_sellers';
  const abcMap = useMemo(
    () => (needsAbcMap ? computeAbcClassificationMap(reportItems, salesRecords) : new Map()),
    [needsAbcMap, reportItems, salesRecords]
  );

  const abcSummary = useMemo(
    () =>
      activeTab === 'valuation'
        ? computeAbcSummaryStats(reportItems, abcMap)
        : {
            totalMetricValue: 0,
            hasSalesData: false,
            tiers: {
              A: {
                skuCount: 0,
                skuSharePct: 0,
                metricValue: 0,
                totalMetricValue: 0,
                valueSharePct: 0,
              },
              B: {
                skuCount: 0,
                skuSharePct: 0,
                metricValue: 0,
                totalMetricValue: 0,
                valueSharePct: 0,
              },
              C: {
                skuCount: 0,
                skuSharePct: 0,
                metricValue: 0,
                totalMetricValue: 0,
                valueSharePct: 0,
              },
            },
          },
    [activeTab, reportItems, abcMap]
  );

  // Overall Audit KPIs (single-pass O(N) calculation across reportItems)
  const {
    totalItems,
    countedItems,
    uncountedItems,
    matchedItems,
    overItems,
    underItems,
    discrepancies,
    totalExpectedUnits,
    totalCountedUnits,
    totalExpectedVal,
    totalCountedVal,
    totalVarianceVal,
    percentComplete,
    uniqueCategoryCount,
  } = useMemo(() => {
    const total = reportItems.length;
    let counted = 0;
    let matched = 0;
    let over = 0;
    let under = 0;
    let expUnits = 0;
    let cntUnits = 0;
    let expVal = 0;
    let cntVal = 0;
    const categories = new Set<string>();

    for (let idx = 0; idx < total; idx++) {
      const i = reportItems[idx];
      const hasCounted = i.countedQty > 0 || (i.countedQty === 0 && Boolean(i.lastScannedAt));
      if (hasCounted) counted++;
      if ((i.countedQty > 0 || Boolean(i.lastScannedAt)) && i.countedQty === i.expectedQty) {
        matched++;
      }
      if (i.countedQty > i.expectedQty) {
        over++;
      } else if ((i.countedQty > 0 || Boolean(i.lastScannedAt)) && i.countedQty < i.expectedQty) {
        under++;
      }
      const cost = i.cost || 0;
      expUnits += i.expectedQty;
      cntUnits += i.countedQty;
      expVal += i.expectedQty * cost;
      cntVal += i.countedQty * cost;
      const cat = (i.category || 'Uncategorized').trim() || 'Uncategorized';
      categories.add(cat);
    }

    return {
      totalItems: total,
      countedItems: counted,
      uncountedItems: total - counted,
      matchedItems: matched,
      overItems: over,
      underItems: under,
      discrepancies: over + under,
      totalExpectedUnits: expUnits,
      totalCountedUnits: cntUnits,
      totalExpectedVal: expVal,
      totalCountedVal: cntVal,
      totalVarianceVal: cntVal - expVal,
      percentComplete: total > 0 ? Math.round((counted / total) * 100) : 0,
      uniqueCategoryCount: categories.size,
    };
  }, [reportItems]);

  // Filtered Discrepancy Items (computed lazily only when Discrepancy tile is open)
  const discrepancyItems = useMemo(() => {
    if (activeTab !== 'discrepancies') return [];
    const q = varianceSearch.trim().toLowerCase();
    return reportItems
      .filter((item) => {
        const hasCounted = item.countedQty > 0 || (item.countedQty === 0 && item.lastScannedAt);
        const diff = item.countedQty - item.expectedQty;

        if (varianceFilter === 'over' && diff <= 0) return false;
        if (varianceFilter === 'under' && (!hasCounted || diff >= 0)) return false;
        if (varianceFilter === 'uncounted' && hasCounted) return false;
        if (varianceFilter === 'all_variances' && diff === 0) return false;

        if (abcFilter !== 'ALL') {
          const itemAbc = getItemAbcAnalysis(item, abcMap).abcClass;
          if (itemAbc !== abcFilter) return false;
        }

        if (q) {
          const matchSku = item.sku.toLowerCase().includes(q);
          const matchVendor = item.vendorSku?.toLowerCase().includes(q);
          const matchName = item.name.toLowerCase().includes(q);
          const matchCat = item.category?.toLowerCase().includes(q);
          const matchLoc =
            (item.location && item.location.toLowerCase().includes(q)) ||
            getItemCountedLocationEntries(item).some((e) =>
              e.location.toLowerCase().includes(q)
            );
          return matchSku || matchVendor || matchName || matchCat || matchLoc;
        }
        return true;
      })
      .sort((a, b) => {
        const diffA = Math.abs(a.countedQty - a.expectedQty);
        const diffB = Math.abs(b.countedQty - b.expectedQty);
        return diffB - diffA;
      });
  }, [activeTab, reportItems, varianceFilter, varianceSearch, abcFilter, abcMap]);

  // Valuation Summary by Category (computed lazily only when Valuation tile is open)
  const categoryValuations = useMemo(() => {
    if (activeTab !== 'valuation') return [];
    const map: Record<
      string,
      {
        category: string;
        skuCount: number;
        expectedUnits: number;
        countedUnits: number;
        expectedVal: number;
        countedVal: number;
        varianceVal: number;
      }
    > = {};

    reportItems.forEach((item) => {
      const cat = (item.category || 'Uncategorized').trim() || 'Uncategorized';
      if (!map[cat]) {
        map[cat] = {
          category: cat,
          skuCount: 0,
          expectedUnits: 0,
          countedUnits: 0,
          expectedVal: 0,
          countedVal: 0,
          varianceVal: 0,
        };
      }
      const cost = item.cost || 0;
      map[cat].skuCount += 1;
      map[cat].expectedUnits += item.expectedQty;
      map[cat].countedUnits += item.countedQty;
      map[cat].expectedVal += item.expectedQty * cost;
      map[cat].countedVal += item.countedQty * cost;
      map[cat].varianceVal = map[cat].countedVal - map[cat].expectedVal;
    });

    return Object.values(map).sort((a, b) => b.countedVal - a.countedVal);
  }, [activeTab, reportItems]);

  // Export Discrepancy Report CSV
  const handleExportDiscrepanciesCsv = () => {
    soundFx.playCountConfirmed();
    const headers = [
      'Barcode / SKU',
      'ABC Class',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Counted Location(s)',
      'Expected Qty',
      'Counted Qty',
      'Unit Variance',
      'Unit Cost ($)',
      'Dollar Variance ($)',
      'Posting Status',
      'Discrepancy Note',
      'Counter Name',
    ];
    const rows: (string | number)[][] = discrepancyItems.map((item) => {
      const diff = item.countedQty - item.expectedQty;
      const cost = item.cost || 0;
      const itemAbc = getItemAbcAnalysis(item, abcMap).abcClass;
      const countedLocationsStr = formatItemCountedLocationsSummary(item);
      const discrepancyNote =
        diff !== 0
          ? isPosted
            ? `Posted Discrepancy: Stock adjusted from ${item.expectedQty} to ${item.countedQty} (${diff > 0 ? `+${diff} Over` : `${diff} Under`})`
            : `Not Posted — Discrepancy: Counted ${item.countedQty} vs Expected ${item.expectedQty} (${diff > 0 ? `+${diff} Over` : `${diff} Under`})`
          : `${postingStatusLabel} — No Discrepancy`;
      return [
        `"${item.sku.replace(/"/g, '""')}"`,
        `"Class ${itemAbc}"`,
        `"${(item.vendorSku || '').replace(/"/g, '""')}"`,
        `"${item.name.replace(/"/g, '""')}"`,
        `"${(item.category || 'Uncategorized').replace(/"/g, '""')}"`,
        `"${countedLocationsStr.replace(/"/g, '""')}"`,
        item.expectedQty,
        item.countedQty,
        diff > 0 ? `+${diff}` : diff,
        cost.toFixed(2),
        (diff * cost).toFixed(2),
        `"${postingStatusLabel}"`,
        `"${discrepancyNote.replace(/"/g, '""')}"`,
        `"${effectiveCounter.replace(/"/g, '""')}"`,
      ];
    });

    const locSummary = buildCountedLocationRollups(discrepancyItems);
    locSummary.rollups.forEach((loc) => {
      rows.push([
        `"LOCATION TOTAL: ${loc.location.replace(/"/g, '""')}"`,
        '""',
        '""',
        `"${loc.skuCount} SKUs"`,
        '""',
        `"${loc.location.replace(/"/g, '""')}"`,
        loc.expectedUnits,
        loc.countedUnits,
        loc.unitVariance > 0 ? `+${loc.unitVariance}` : loc.unitVariance,
        '""',
        loc.varianceVal.toFixed(2),
        `"${postingStatusLabel}"`,
        '"Location Total"',
        `"${effectiveCounter.replace(/"/g, '""')}"`,
      ]);
    });

    rows.push([
      '"GRAND TOTAL"',
      '""',
      '""',
      `"${locSummary.grandTotal.skuCount} SKUs"`,
      '""',
      '"All Locations Grand Total"',
      locSummary.grandTotal.expectedUnits,
      locSummary.grandTotal.countedUnits,
      locSummary.grandTotal.unitVariance > 0
        ? `+${locSummary.grandTotal.unitVariance}`
        : locSummary.grandTotal.unitVariance,
      '""',
      locSummary.grandTotal.varianceVal.toFixed(2),
      `"${postingStatusLabel}"`,
      '"Grand Total"',
      `"${effectiveCounter.replace(/"/g, '""')}"`,
    ]);

    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_Discrepancy_Report_${dateStr}.csv`);
  };

  // Export Valuation Report CSV
  const handleExportValuationCsv = () => {
    soundFx.playCountConfirmed();
    const headers = [
      'Category / Location',
      'SKUs',
      'Expected Units',
      'Counted Units',
      'Expected Value ($)',
      'Counted Value ($)',
      'Dollar Variance ($)',
      'Posting Status',
      'Counter Name',
    ];
    const rows: (string | number)[][] = categoryValuations.map((c) => [
      `"${c.category.replace(/"/g, '""')}"`,
      c.skuCount,
      c.expectedUnits,
      c.countedUnits,
      c.expectedVal.toFixed(2),
      c.countedVal.toFixed(2),
      c.varianceVal.toFixed(2),
      `"${postingStatusLabel}"`,
      `"${effectiveCounter.replace(/"/g, '""')}"`,
    ]);

    const locSummary = buildCountedLocationRollups(reportItems);
    locSummary.rollups.forEach((loc) => {
      rows.push([
        `"LOCATION TOTAL: ${loc.location.replace(/"/g, '""')}"`,
        loc.skuCount,
        loc.expectedUnits,
        loc.countedUnits,
        loc.expectedVal.toFixed(2),
        loc.countedVal.toFixed(2),
        loc.varianceVal.toFixed(2),
        `"${postingStatusLabel}"`,
        `"${effectiveCounter.replace(/"/g, '""')}"`,
      ]);
    });

    rows.push([
      '"GRAND TOTAL"',
      locSummary.grandTotal.skuCount,
      locSummary.grandTotal.expectedUnits,
      locSummary.grandTotal.countedUnits,
      locSummary.grandTotal.expectedVal.toFixed(2),
      locSummary.grandTotal.countedVal.toFixed(2),
      locSummary.grandTotal.varianceVal.toFixed(2),
      `"${postingStatusLabel}"`,
      `"${effectiveCounter.replace(/"/g, '""')}"`,
    ]);

    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_Valuation_Summary_${dateStr}.csv`);
  };

  // Export Scan History CSV
  const handleExportHistoryCsv = () => {
    soundFx.playCountConfirmed();
    const headers = [
      'Timestamp',
      'Barcode / SKU',
      'Product Name',
      'Location',
      'Action Type',
      'Previous Qty',
      'New Qty',
      'Change Delta',
      'Posting Status',
      'Counter Name',
    ];
    const rows = session.history.map((entry) => {
      const locStr =
        entry.actionType === 'finalize_counts'
          ? entry.location || 'Session Finalized'
          : (entry.location || '').trim() || NO_LOCATION_SCANNED_LABEL;
      return [
        `"${new Date(entry.timestamp).toLocaleString()}"`,
        `"${entry.sku.replace(/"/g, '""')}"`,
        `"${entry.itemName.replace(/"/g, '""')}"`,
        `"${locStr.replace(/"/g, '""')}"`,
        `"${entry.actionType}"`,
        entry.previousQty,
        entry.newQty,
        entry.qtyChanged > 0 ? `+${entry.qtyChanged}` : entry.qtyChanged,
        `"${postingStatusLabel}"`,
        `"${effectiveCounter.replace(/"/g, '""')}"`,
      ];
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_Scan_History_${dateStr}.csv`);
  };

  // Fast O(N) total units sold for the Reports Hub tile badge
  const hubTotalSoldUnits = useMemo(() => {
    if (salesRecords.length > 0) {
      let sum = 0;
      for (let i = 0; i < salesRecords.length; i++) {
        const q = salesRecords[i].qtySold;
        if (q > 0) sum += q;
      }
      return sum;
    }
    let fallbackSum = 0;
    for (let i = 0; i < session.items.length; i++) {
      const it = session.items[i];
      const tracked = it.totalUnitsSoldTracked || it.unitsSoldYtd || it.unitsSoldMtd || 0;
      if (tracked > 0) fallbackSum += tracked;
    }
    return fallbackSum;
  }, [salesRecords, session.items]);

  // Sales Report aggregation (lazy-initialized & cached per unique SKU/Name pair)
  const barcodeMatcher = useMemo(() => {
    if (activeTab !== 'top_sellers') {
      return (): { item?: InventoryItem } => ({ item: undefined });
    }
    const rawMatcher = buildPosBarcodeMatcher(session.items);
    const cache = new Map<string, { item?: InventoryItem }>();
    return (rawSku: string, rawName: string, rawVendorSku: string = ''): { item?: InventoryItem } => {
      const key = `${rawSku}\0${rawVendorSku}\0${rawName}`;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      let res = rawMatcher(rawSku, rawName);
      if (!res.item && rawVendorSku) {
        const vRes = rawMatcher(rawVendorSku, rawName);
        if (vRes.item) res = vRes;
      }
      cache.set(key, res);
      return res;
    };
  }, [activeTab, session.items]);

  // Summary of all imported sales files & sources
  const importedSalesFilesSummary = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const groups = new Map<
      string,
      {
        groupKey: string;
        fileName: string;
        sourceType: string;
        sourceBadgeLabel: string;
        rowCount: number;
        skuSet: Set<string>;
        totalUnits: number;
        totalRevenue: number;
        earliestMs: number;
        latestMs: number;
        maxPeriodSpanDays: number;
      }
    >();

    const skusInSalesRecords = new Set<string>();

    salesRecords.forEach((rec) => {
      if (rec.qtySold <= 0) return;
      const rawSku = (rec.sku || '').trim();
      const rawName = rec.itemName || (rec as any).name || '';
      const matchedItem = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
      const canonicalSku = (matchedItem ? matchedItem.sku : rawSku || rawName)
        .trim()
        .toLowerCase();
      if (canonicalSku) skusInSalesRecords.add(canonicalSku);

      const groupKey = getSaleRecordSourceGroupKey(rec);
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

      const badgeLabel =
        src === 'product_delta'
          ? 'Import Delta (Stock Diff)'
          : src === 'internal_po'
          ? `${rec.destination || 'Internal'} PO`
          : src === 'trans_dbf' || src === 'product_dbf_summary'
          ? 'MicroBiz DBF'
          : 'POS Sales CSV';

      const isAtCostTransfer =
        rec.source === 'po_hi_negative' || rec.source === 'internal_po';
      const unitCost =
        rec.unitCost !== undefined && !isNaN(rec.unitCost)
          ? rec.unitCost
          : matchedItem?.cost !== undefined
          ? matchedItem.cost
          : 0;
      const unitPrice = isAtCostTransfer
        ? unitCost
        : rec.unitPrice !== undefined && !isNaN(rec.unitPrice)
        ? rec.unitPrice
        : matchedItem?.sellingPrice !== undefined
        ? matchedItem.sellingPrice
        : 0;
      const rev = rec.qtySold * unitPrice;

      const rawTime = rec.timestamp || (rec as any).soldAt;
      const t = rawTime ? new Date(rawTime).getTime() : NaN;

      const existing = groups.get(groupKey);
      if (existing) {
        existing.rowCount += rec.aggregatedLineCount || 1;
        if (canonicalSku) existing.skuSet.add(canonicalSku);
        existing.totalUnits += rec.qtySold;
        existing.totalRevenue += rev;
        if (rec.periodSpanDays && rec.periodSpanDays > existing.maxPeriodSpanDays) {
          existing.maxPeriodSpanDays = rec.periodSpanDays;
        }
        if (!isNaN(t)) {
          if (t < existing.earliestMs) existing.earliestMs = t;
          if (t > existing.latestMs) existing.latestMs = t;
        }
      } else {
        const skuSet = new Set<string>();
        if (canonicalSku) skuSet.add(canonicalSku);
        groups.set(groupKey, {
          groupKey,
          fileName: fileLabel,
          sourceType: src,
          sourceBadgeLabel: badgeLabel,
          rowCount: rec.aggregatedLineCount || 1,
          skuSet,
          totalUnits: rec.qtySold,
          totalRevenue: rev,
          earliestMs: !isNaN(t) ? t : Infinity,
          latestMs: !isNaN(t) ? t : 0,
          maxPeriodSpanDays: rec.periodSpanDays || 0,
        });
      }
    });

    return Array.from(groups.values())
      .map((g) => ({
        groupKey: g.groupKey,
        fileName: g.fileName,
        sourceType: g.sourceType,
        sourceBadgeLabel: g.sourceBadgeLabel,
        rowCount: g.rowCount,
        uniqueSkuCount: g.skuSet.size,
        totalUnits: Number(g.totalUnits.toFixed(2)),
        totalRevenue: Number(g.totalRevenue.toFixed(2)),
        periodSpanDays: g.maxPeriodSpanDays,
        earliestDate:
          g.earliestMs < Infinity
            ? new Date(g.earliestMs).toLocaleDateString([], {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
              })
            : null,
        latestDate:
          g.latestMs > 0
            ? new Date(g.latestMs).toLocaleDateString([], {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
              })
            : null,
        sortMs: g.latestMs,
      }))
      .sort((a, b) => b.sortMs - a.sortMs || b.totalUnits - a.totalUnits);
  }, [activeTab, salesRecords, session.items, barcodeMatcher]);

  const handleDeleteImportedSalesFile = async (groupKey: string, fileName: string) => {
    soundFx.playCountConfirmed();
    if (groupKey === 'CATALOG_SUMMARY') {
      const cleanedItems = session.items.map((item) => ({
        ...item,
        unitsSoldMtd: 0,
        unitsSoldYtd: 0,
        totalUnitsSoldTracked: salesRecords.some(
          (r) => r.sku.trim().toLowerCase() === item.sku.trim().toLowerCase()
        )
          ? item.totalUnitsSoldTracked
          : 0,
      }));
      if (onUpdateSession) {
        onUpdateSession({
          ...session,
          items: cleanedItems,
          updatedAt: new Date().toISOString(),
        });
      }
      setConfirmDeleteFileKey(null);
      if (selectedSalesFileKey === groupKey) setSelectedSalesFileKey('ALL');
      setExportToastMessage(`Cleared catalog summary sales columns`);
      setTimeout(() => setExportToastMessage(null), 3500);
      return;
    }

    const res = await deleteSalesRecordsBySourceFile(session.items, groupKey);
    setSalesRecords(res.remainingRecords);
    if (onUpdateSession) {
      onUpdateSession({
        ...session,
        items: res.updatedCatalog,
        updatedAt: new Date().toISOString(),
      });
    }
    setConfirmDeleteFileKey(null);
    if (selectedSalesFileKey === groupKey) setSelectedSalesFileKey('ALL');
    setExportToastMessage(`Removed ${res.removedCount} sales records from "${fileName}"`);
    setTimeout(() => setExportToastMessage(null), 3500);
  };

  const handleClearAllSalesData = async () => {
    soundFx.playCountConfirmed();
    const updatedCatalog = await clearAllSalesDataAndResetCatalog(session.items);
    setSalesRecords([]);
    if (onUpdateSession) {
      onUpdateSession({
        ...session,
        items: updatedCatalog,
        updatedAt: new Date().toISOString(),
      });
    }
    setConfirmClearAllSales(false);
    setConfirmDeleteFileKey(null);
    setSelectedSalesFileKey('ALL');
    setExportToastMessage('Cleared all imported sales records and reset product sales counters');
    setTimeout(() => setExportToastMessage(null), 3500);
  };

  // Quick summary across all periods for the Period tabs inside Sales Report
  const periodTotalsSummary = useMemo(() => {
    if (activeTab !== 'top_sellers') {
      return {
        allUnits: hubTotalSoldUnits,
        dayUnits: 0,
        weekUnits: 0,
        monthUnits: 0,
        yearUnits: 0,
        customUnits: 0,
        spanDaysAll: 30,
        spanDaysCustom: 30,
      };
    }

    const now = new Date();
    const nowMs = now.getTime();
    const dayCutoff = nowMs - 1 * 86_400_000;
    const weekCutoff = nowMs - 7 * 86_400_000;
    const monthCutoff = nowMs - 30 * 86_400_000;
    const yearCutoff = nowMs - 365 * 86_400_000;

    const startMs = customStartDate ? new Date(`${customStartDate}T00:00:00`).getTime() : 0;
    const endMs = customEndDate ? new Date(`${customEndDate}T23:59:59.999`).getTime() : Infinity;

    let allUnits = 0;
    let dayUnits = 0;
    let weekUnits = 0;
    let monthUnits = 0;
    let yearUnits = 0;
    let customUnits = 0;
    let earliestMs = nowMs;
    let latestMs = 0;
    let maxConfiguredSpanDays = 0;
    const seenSkusInRecords = new Set<string>();

    salesRecords.forEach((rec) => {
      if (rec.qtySold <= 0) return;
      if (
        selectedSalesFileKey !== 'ALL' &&
        (selectedSalesFileKey === 'CATALOG_SUMMARY' ||
          getSaleRecordSourceGroupKey(rec) !== selectedSalesFileKey)
      ) {
        return;
      }

      if (rec.periodSpanDays && rec.periodSpanDays > maxConfiguredSpanDays) {
        maxConfiguredSpanDays = rec.periodSpanDays;
      }

      const rawSku = (rec.sku || '').trim();
      const rawName = rec.itemName || (rec as any).name || '';
      const matchedItem = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
      const canonicalKey = (matchedItem ? matchedItem.sku : rawSku || rawName)
        .trim()
        .toLowerCase();
      if (canonicalKey) seenSkusInRecords.add(canonicalKey);

      allUnits += rec.qtySold;
      const rawTime = rec.timestamp || (rec as any).soldAt;
      const bounds = getSaleRecordEffectiveTimeBounds(rawTime);
      if (!bounds.valid) return;
      const d = bounds.soldDate;
      const t = bounds.soldMs;
      const effectiveT = bounds.endOfDayMs;
      if (t < earliestMs) earliestMs = t;
      if (t > latestMs) latestMs = t;

      const isSameLocalDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();

      if (effectiveT >= dayCutoff || isSameLocalDay) dayUnits += rec.qtySold;
      if (effectiveT >= weekCutoff) weekUnits += rec.qtySold;
      if (effectiveT >= monthCutoff) monthUnits += rec.qtySold;
      if (effectiveT >= yearCutoff) yearUnits += rec.qtySold;
      if (t >= startMs && t <= endMs) customUnits += rec.qtySold;
    });

    void seenSkusInRecords;

    const rawSpanDaysAll =
      latestMs > earliestMs
        ? Math.max(1, Math.ceil((latestMs - earliestMs) / 86_400_000) + 1)
        : 30;
    const spanDaysAll = Math.max(rawSpanDaysAll, maxConfiguredSpanDays);
    const spanDaysCustom =
      !isNaN(startMs) && !isNaN(endMs) && endMs >= startMs
        ? Math.max(1, Math.ceil((endMs - startMs) / 86_400_000))
        : 30;

    return {
      allUnits,
      dayUnits,
      weekUnits,
      monthUnits,
      yearUnits,
      customUnits,
      spanDaysAll,
      spanDaysCustom,
    };
  }, [
    activeTab,
    hubTotalSoldUnits,
    salesRecords,
    session.items,
    customStartDate,
    customEndDate,
    selectedSalesFileKey,
    barcodeMatcher,
  ]);

  const effectivePeriodDays = useMemo(() => {
    switch (topSellersPeriod) {
      case 'day':
        return 1;
      case 'week':
        return 7;
      case 'month':
        return 30;
      case 'year':
        return 365;
      case 'custom':
        return periodTotalsSummary.spanDaysCustom;
      case 'all':
      default:
        return periodTotalsSummary.spanDaysAll;
    }
  }, [topSellersPeriod, periodTotalsSummary.spanDaysCustom, periodTotalsSummary.spanDaysAll]);

  const activePeriodLabel = useMemo(() => {
    switch (topSellersPeriod) {
      case 'all':
        return 'All Dates (Complete History)';
      case 'day':
        return 'Day (Last 24 Hours)';
      case 'week':
        return 'Week (Last 7 Days)';
      case 'month':
        return 'Month (Last 30 Days)';
      case 'year':
        return 'Year (Last 365 Days)';
      case 'custom':
        return `Custom Range (${customStartDate || 'Start'} to ${customEndDate || 'End'})`;
    }
  }, [topSellersPeriod, customStartDate, customEndDate]);

  // Filter raw salesRecords for the active date range and optional source file filter
  const periodSalesRecords = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const now = new Date();
    const nowMs = now.getTime();
    const startMs = customStartDate ? new Date(`${customStartDate}T00:00:00`).getTime() : 0;
    const endMs = customEndDate ? new Date(`${customEndDate}T23:59:59.999`).getTime() : Infinity;

    return salesRecords.filter((rec) => {
      if (rec.qtySold <= 0) return false;
      if (selectedSalesFileKey === 'CATALOG_SUMMARY') return false;
      if (
        selectedSalesFileKey !== 'ALL' &&
        getSaleRecordSourceGroupKey(rec) !== selectedSalesFileKey
      ) {
        return false;
      }
      if (topSellersPeriod === 'all') return true;

      const rawTime = rec.timestamp || (rec as any).soldAt;
      const bounds = getSaleRecordEffectiveTimeBounds(rawTime);
      if (!bounds.valid) return false;
      const soldDate = bounds.soldDate;
      const soldMs = bounds.soldMs;

      if (topSellersPeriod === 'custom') {
        return soldMs >= startMs && soldMs <= endMs;
      }

      const days =
        topSellersPeriod === 'day'
          ? 1
          : topSellersPeriod === 'week'
          ? 7
          : topSellersPeriod === 'month'
          ? 30
          : 365;
      const cutoffMs = nowMs - days * 86_400_000;
      const isSameLocalDay =
        topSellersPeriod === 'day' &&
        soldDate.getFullYear() === now.getFullYear() &&
        soldDate.getMonth() === now.getMonth() &&
        soldDate.getDate() === now.getDate();

      return bounds.endOfDayMs >= cutoffMs || isSameLocalDay;
    });
  }, [
    activeTab,
    salesRecords,
    topSellersPeriod,
    customStartDate,
    customEndDate,
    selectedSalesFileKey,
  ]);

  // Compute Top Selling Items rows for the selected period
  const allTopSellerRows = useMemo<TopSellingItemRow[]>(() => {
    if (activeTab !== 'top_sellers') return [];
    const days = Math.max(1, effectivePeriodDays);
      const grouped = new Map<
      string,
      {
        sku: string;
        vendorSku?: string;
        name: string;
        category: string;
        itemType: string;
        vendor: string;
        unitsSold: number;
        revenue: number;
        costTotal: number;
        lastSoldAt?: string;
        catalogItem?: InventoryItem;
      }
    >();

    periodSalesRecords.forEach((rec) => {
      const rawTime = rec.timestamp || (rec as any).soldAt;
      const rawSku = (rec.sku || '').trim();
      const rawName = rec.itemName || (rec as any).name || '';
      const matchedItem = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
      const canonicalKey = (matchedItem ? matchedItem.sku : rawSku || rawName)
        .trim()
        .toLowerCase();
      if (!canonicalKey) return;

      const isAtCostTransfer =
        rec.source === 'po_hi_negative' || rec.source === 'internal_po';
      const unitCost =
        rec.unitCost !== undefined && !isNaN(rec.unitCost)
          ? rec.unitCost
          : matchedItem?.cost !== undefined
          ? matchedItem.cost
          : 0;
      const unitPrice = isAtCostTransfer
        ? unitCost
        : rec.unitPrice !== undefined && !isNaN(rec.unitPrice)
        ? rec.unitPrice
        : matchedItem?.sellingPrice !== undefined
        ? matchedItem.sellingPrice
        : 0;

      const resolvedRowVendor =
        resolveVendorDisplayName(matchedItem?.vendor) ||
        resolveVendorDisplayName(rec.vendor) ||
        'Unassigned';
      const resolvedItemType =
        (matchedItem?.itemType || rec.itemType || 'Unassigned').trim() || 'Unassigned';

      const existing = grouped.get(canonicalKey);
      if (existing) {
        existing.unitsSold += rec.qtySold;
        existing.revenue += rec.qtySold * unitPrice;
        existing.costTotal += rec.qtySold * unitCost;
        if (existing.vendor === 'Unassigned' && resolvedRowVendor !== 'Unassigned') {
          existing.vendor = resolvedRowVendor;
        }
        if (existing.itemType === 'Unassigned' && resolvedItemType !== 'Unassigned') {
          existing.itemType = resolvedItemType;
        }
        if (!existing.lastSoldAt || (rawTime && rawTime > existing.lastSoldAt)) {
          existing.lastSoldAt = rawTime;
        }
      } else {
        grouped.set(canonicalKey, {
          sku: matchedItem?.sku || rawSku || 'UNMATCHED',
          vendorSku: matchedItem?.vendorSku || rec.vendorSku,
          name: matchedItem?.name || rawName || `Item ${rawSku}`,
          category:
            (matchedItem?.category || rec.category || 'Uncategorized').trim() ||
            'Uncategorized',
          itemType: resolvedItemType,
          vendor: resolvedRowVendor,
          unitsSold: rec.qtySold,
          revenue: rec.qtySold * unitPrice,
          costTotal: rec.qtySold * unitCost,
          lastSoldAt: rawTime,
          catalogItem: matchedItem,
        });
      }
    });

    const rows: TopSellingItemRow[] = [];
    grouped.forEach((entry) => {
      const catItem = entry.catalogItem;
      const currentStock = catItem ? catItem.expectedQty : 0;
      const minStock = catItem?.minStock;
      const avgDailySales = Number((entry.unitsSold / days).toFixed(2));
      const profit = entry.revenue - entry.costTotal;
      // Suggested reorder: 30-day target supply or minStock target minus current stock
      const target30d = Math.max(minStock || 0, Math.ceil(avgDailySales * 30));
      const rawShortfall = Math.max(0, target30d - currentStock);
      const unitsPerCase =
        catItem?.unitsPerCase && catItem.unitsPerCase > 0 ? catItem.unitsPerCase : 1;
      const suggestedReorderQty =
        rawShortfall > 0
          ? unitsPerCase > 1
            ? Math.ceil(rawShortfall / unitsPerCase) * unitsPerCase
            : rawShortfall
          : Math.max(unitsPerCase, Math.ceil(avgDailySales * 14));

      rows.push({
        rank: 0,
        sku: entry.sku,
        vendorSku: entry.vendorSku,
        name: entry.name,
        category: entry.category,
        itemType: entry.itemType,
        vendor: entry.vendor === 'Unassigned' ? undefined : entry.vendor,
        unitsSold: entry.unitsSold,
        revenue: entry.revenue,
        profit,
        currentStock,
        minStock,
        avgDailySales,
        suggestedReorderQty,
        lastSoldAt: entry.lastSoldAt,
        catalogItem: catItem,
      });
    });

    return rows;
  }, [
    activeTab,
    periodSalesRecords,
    effectivePeriodDays,
    barcodeMatcher,
    topSellersPeriod,
    selectedSalesFileKey,
    session.items,
  ]);

  const topSellersCategories = useMemo(() => {
    if (activeTab !== 'top_sellers' || salesSubView === 'hub') return [];
    const set = new Set<string>();
    allTopSellerRows.forEach((r) => {
      if (r.category) set.add(r.category);
    });
    session.items.forEach((i) => {
      if (i.category?.trim()) set.add(i.category.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [activeTab, salesSubView, allTopSellerRows, session.items]);

  const topSellersVendors = useMemo(() => {
    if (activeTab !== 'top_sellers' || salesSubView === 'hub') return [];
    const managedVendors = loadManagedVendors();
    const set = new Set<string>();
    allTopSellerRows.forEach((r) => {
      const resolved = resolveVendorDisplayName(r.vendor, managedVendors);
      if (resolved && resolved !== 'Unassigned') set.add(resolved);
    });
    session.items.forEach((i) => {
      const resolved = resolveVendorDisplayName(i.vendor, managedVendors);
      if (resolved && resolved !== 'Unassigned') set.add(resolved);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [activeTab, salesSubView, allTopSellerRows, session.items]);

  const filteredTopSellerRows = useMemo<TopSellingItemRow[]>(() => {
    if (activeTab !== 'top_sellers') return [];
    const q = topSellersSearch.trim().toLowerCase();
    const filtered = allTopSellerRows.filter((row) => {
      if (topSellersCategory !== 'ALL' && (row.category || 'Uncategorized') !== topSellersCategory) {
        return false;
      }
      if (topSellersVendor !== 'ALL' && (row.vendor || 'Unassigned') !== topSellersVendor) {
        return false;
      }
      if (abcFilter !== 'ALL') {
        const rowAbc = row.catalogItem
          ? getItemAbcAnalysis(row.catalogItem, abcMap).abcClass
          : abcMap.get(row.sku.trim().toLowerCase())?.abcClass || 'C';
        if (rowAbc !== abcFilter) return false;
      }
      if (q) {
        const matchSku = row.sku.toLowerCase().includes(q);
        const matchVendorSku = (row.vendorSku || '').toLowerCase().includes(q);
        const matchName = row.name.toLowerCase().includes(q);
        const matchCat = (row.category || '').toLowerCase().includes(q);
        const matchVen = (row.vendor || '').toLowerCase().includes(q);
        return matchSku || matchVendorSku || matchName || matchCat || matchVen;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (topSellersRankBy === 'revenue') {
        return b.revenue - a.revenue || b.unitsSold - a.unitsSold;
      }
      if (topSellersRankBy === 'profit') {
        return b.profit - a.profit || b.unitsSold - a.unitsSold;
      }
      return b.unitsSold - a.unitsSold || b.revenue - a.revenue;
    });

    return filtered.map((row, idx) => ({
      ...row,
      rank: idx + 1,
    }));
  }, [
    activeTab,
    allTopSellerRows,
    topSellersCategory,
    topSellersVendor,
    topSellersSearch,
    topSellersRankBy,
    abcFilter,
    abcMap,
  ]);

  const topSellersTotals = useMemo(() => {
    return filteredTopSellerRows.reduce(
      (acc, r) => {
        acc.units += r.unitsSold;
        acc.revenue += r.revenue;
        acc.profit += r.profit;
        return acc;
      },
      { units: 0, revenue: 0, profit: 0 }
    );
  }, [filteredTopSellerRows]);

  // Category Breakdown & Vendor Breakdown for charts and PDF export
  const categoryBreakdownRows = useMemo<SalesCategoryBreakdownRow[]>(() => {
    if (activeTab !== 'top_sellers') return [];
    const map = new Map<
      string,
      { category: string; skuCount: number; unitsSold: number; revenue: number; profit: number }
    >();
    let grandRevenue = 0;
    let grandUnits = 0;

    allTopSellerRows.forEach((row) => {
      const cat = (row.category || 'Uncategorized').trim() || 'Uncategorized';
      grandRevenue += row.revenue;
      grandUnits += row.unitsSold;
      const existing = map.get(cat);
      if (existing) {
        existing.skuCount += 1;
        existing.unitsSold += row.unitsSold;
        existing.revenue += row.revenue;
        existing.profit += row.profit;
      } else {
        map.set(cat, {
          category: cat,
          skuCount: 1,
          unitsSold: row.unitsSold,
          revenue: row.revenue,
          profit: row.profit,
        });
      }
    });

    return Array.from(map.values())
      .map((entry) => ({
        ...entry,
        sharePct:
          grandRevenue > 0
            ? (entry.revenue / grandRevenue) * 100
            : grandUnits > 0
            ? (entry.unitsSold / grandUnits) * 100
            : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold);
  }, [activeTab, allTopSellerRows]);

  const vendorBreakdownRows = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const map = new Map<
      string,
      { category: string; skuCount: number; unitsSold: number; revenue: number; profit: number }
    >();
    let grandRevenue = 0;
    let grandUnits = 0;

    allTopSellerRows.forEach((row) => {
      const ven = (row.vendor || 'Unassigned').trim() || 'Unassigned';
      grandRevenue += row.revenue;
      grandUnits += row.unitsSold;
      const existing = map.get(ven);
      if (existing) {
        existing.skuCount += 1;
        existing.unitsSold += row.unitsSold;
        existing.revenue += row.revenue;
        existing.profit += row.profit;
      } else {
        map.set(ven, {
          category: ven,
          skuCount: 1,
          unitsSold: row.unitsSold,
          revenue: row.revenue,
          profit: row.profit,
        });
      }
    });

    return Array.from(map.values())
      .map((entry) => ({
        ...entry,
        vendor: entry.category,
        marginPct: entry.revenue > 0 ? (entry.profit / entry.revenue) * 100 : 0,
        sharePct:
          grandRevenue > 0
            ? (entry.revenue / grandRevenue) * 100
            : grandUnits > 0
            ? (entry.unitsSold / grandUnits) * 100
            : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold);
  }, [activeTab, allTopSellerRows]);

  // Item Type Breakdown for Sales by Item Type report and Trends breakdown
  const itemTypeBreakdownRows = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const map = new Map<
      string,
      {
        itemType: string;
        skuCount: number;
        unitsSold: number;
        revenue: number;
        profit: number;
      }
    >();
    let grandRevenue = 0;
    let grandUnits = 0;

    allTopSellerRows.forEach((row) => {
      const itType = (row.itemType || 'Unassigned').trim() || 'Unassigned';
      grandRevenue += row.revenue;
      grandUnits += row.unitsSold;
      const existing = map.get(itType);
      if (existing) {
        existing.skuCount += 1;
        existing.unitsSold += row.unitsSold;
        existing.revenue += row.revenue;
        existing.profit += row.profit;
      } else {
        map.set(itType, {
          itemType: itType,
          skuCount: 1,
          unitsSold: row.unitsSold,
          revenue: row.revenue,
          profit: row.profit,
        });
      }
    });

    return Array.from(map.values())
      .map((entry) => ({
        ...entry,
        category: entry.itemType,
        marginPct: entry.revenue > 0 ? (entry.profit / entry.revenue) * 100 : 0,
        sharePct:
          grandRevenue > 0
            ? (entry.revenue / grandRevenue) * 100
            : grandUnits > 0
            ? (entry.unitsSold / grandUnits) * 100
            : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold);
  }, [activeTab, allTopSellerRows]);

  const combinedItemTypesInfo = useMemo(
    () => getCombinedItemTypes(session.items),
    [session.items, itemTypesTick]
  );

  const savedCustomItemTypes = useMemo(
    () => loadSavedCustomItemTypes(),
    [itemTypesTick, session.items]
  );

  useEffect(() => {
    const handleTypesUpdated = () => setItemTypesTick((t) => t + 1);
    window.addEventListener('scancount_item_types_updated', handleTypesUpdated);
    return () => window.removeEventListener('scancount_item_types_updated', handleTypesUpdated);
  }, []);

  const handleAddCustomItemTypeInReport = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = newCustomItemTypeInput.trim();
    if (!clean) return;
    soundFx.playCountConfirmed();
    saveCustomItemType(clean);
    setNewCustomItemTypeInput('');
    setItemTypesTick((t) => t + 1);
    showExportToast(`Added custom Item Type "${clean}".`);
  };

  const handleRemoveCustomItemTypeInReport = (typeName: string) => {
    const cleanLower = typeName.trim().toLowerCase();
    if (!cleanLower) return;
    soundFx.playKeyClick();
    removeSavedItemType(typeName);
    const matchingItems: InventoryItem[] = [];
    const updatedItems = session.items.map((it) => {
      if ((it.itemType || '').trim().toLowerCase() === cleanLower) {
        const cleared: InventoryItem = { ...it, itemType: undefined };
        matchingItems.push(cleared);
        return cleared;
      }
      return it;
    });
    if (matchingItems.length > 0) {
      onUpdateSession({
        ...session,
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
      void saveProductsToLocalDb(matchingItems, {
        sourceLabel: 'Sales by Item Type Report',
      });
    }
    setItemTypesTick((t) => t + 1);
    showExportToast(`Deleted Item Type "${typeName}".`);
  };

  const handleAssignItemTypeToProduct = (sku: string, nextItemType: string) => {
    const cleanSkuLower = sku.trim().toLowerCase();
    const targetItem = session.items.find(
      (it) => it.sku.trim().toLowerCase() === cleanSkuLower
    );
    if (!targetItem) return;
    soundFx.playCountConfirmed();
    const cleanType = nextItemType.trim() || undefined;
    if (cleanType) {
      saveCustomItemType(cleanType);
    }
    const updatedItem: InventoryItem = {
      ...targetItem,
      itemType: cleanType,
    };
    const updatedItems = session.items.map((it) =>
      it.id === targetItem.id ? updatedItem : it
    );
    onUpdateSession({
      ...session,
      items: updatedItems,
      updatedAt: new Date().toISOString(),
    });
    void saveProductsToLocalDb([updatedItem], {
      sourceLabel: 'Sales by Item Type Report',
    });
    setItemTypesTick((t) => t + 1);
  };

  const handleExportItemTypesCsv = () => {
    if (itemTypeBreakdownRows.length === 0) return;
    soundFx.playCountConfirmed();
    const headers = [
      'Rank',
      'Item Type',
      'SKU / Barcode',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Vendor',
      'Units Sold',
      'Revenue ($)',
      'Est. Profit ($)',
      'Margin (%)',
      'Item Type Revenue Share (%)',
      'Current Stock',
    ];
    const shareByTypeMap = new Map<string, number>();
    itemTypeBreakdownRows.forEach((r) => shareByTypeMap.set(r.itemType, r.sharePct));
    const sortedProds = [...allTopSellerRows].sort(
      (a, b) =>
        (a.itemType || 'Unassigned').localeCompare(b.itemType || 'Unassigned') ||
        b.revenue - a.revenue ||
        b.unitsSold - a.unitsSold
    );
    const rows = sortedProds.map((r, idx) => {
      const itType = (r.itemType || 'Unassigned').trim() || 'Unassigned';
      const margin = r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0;
      const typeShare = shareByTypeMap.get(itType) ?? 0;
      return [
        idx + 1,
        `"${itType.replace(/"/g, '""')}"`,
        `"${r.sku.replace(/"/g, '""')}"`,
        `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
        `"${r.name.replace(/"/g, '""')}"`,
        `"${formatCategoryDisplay(r.category).replace(/"/g, '""')}"`,
        `"${(r.vendor || '').replace(/"/g, '""')}"`,
        r.unitsSold,
        r.revenue.toFixed(2),
        r.profit.toFixed(2),
        margin.toFixed(1),
        typeShare.toFixed(1),
        r.currentStock,
      ];
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `${getEffectiveBrandPrefix()}_Sales_By_Item_Type_${dateStr}.csv`;
    downloadCsvFile(csv, filename);
    showExportToast(`Exported Sales by Item Type CSV (${filename})`);
  };

  const handleExportItemTypesPdf = () => {
    if (itemTypeBreakdownRows.length === 0) return;
    soundFx.playCountConfirmed();
    const overallMarginPct =
      topSellersTotals.revenue > 0
        ? (topSellersTotals.profit / topSellersTotals.revenue) * 100
        : 0;
    const sortedProds = [...allTopSellerRows].sort(
      (a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold
    );
    const filename = exportSalesByItemTypePdf({
      periodLabel: activePeriodLabel,
      totalItemTypesSold: itemTypeBreakdownRows.length,
      totalSkusSold: allTopSellerRows.length,
      totalUnitsSold: topSellersTotals.units,
      totalRevenue: topSellersTotals.revenue,
      totalProfit: topSellersTotals.profit,
      marginPct: overallMarginPct,
      itemTypeRows: itemTypeBreakdownRows.map((r) => ({
        itemType: r.itemType,
        skuCount: r.skuCount,
        unitsSold: r.unitsSold,
        revenue: r.revenue,
        profit: r.profit,
        marginPct: r.marginPct,
        sharePct: r.sharePct,
      })),
      productRows: sortedProds.map((r, idx) => ({
        rank: idx + 1,
        sku: r.sku,
        name: r.name,
        itemType: (r.itemType || 'Unassigned').trim() || 'Unassigned',
        category: formatCategoryDisplay(r.category),
        vendor: r.vendor || '—',
        unitsSold: r.unitsSold,
        revenue: r.revenue,
        profit: r.profit,
        marginPct: r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0,
        onHandQty: r.currentStock,
      })),
    });
    showExportToast(`Exported ${filename}`);
  };

  // Sales by Vendor Report Computed Data & Export Handlers
  const vendorReportAvailableVendors = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const managedVendors = loadManagedVendors();
    const map = new Map<string, { vendor: string; soldSkus: number; soldUnits: number }>();

    allTopSellerRows.forEach((row) => {
      const ven = (row.vendor || 'Unassigned').trim() || 'Unassigned';
      const existing = map.get(ven);
      if (existing) {
        existing.soldSkus += 1;
        existing.soldUnits += row.unitsSold;
      } else {
        map.set(ven, { vendor: ven, soldSkus: 1, soldUnits: row.unitsSold });
      }
    });

    session.items.forEach((item) => {
      const resolved = resolveVendorDisplayName(item.vendor, managedVendors);
      const ven = (resolved || 'Unassigned').trim() || 'Unassigned';
      if (!map.has(ven)) {
        map.set(ven, { vendor: ven, soldSkus: 0, soldUnits: 0 });
      }
    });

    managedVendors.forEach((mv) => {
      const clean = (mv.name || '').trim();
      if (clean && !map.has(clean)) {
        map.set(clean, { vendor: clean, soldSkus: 0, soldUnits: 0 });
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.vendor === 'Unassigned') return 1;
      if (b.vendor === 'Unassigned') return -1;
      return a.vendor.localeCompare(b.vendor);
    });
  }, [activeTab, allTopSellerRows, session.items]);

  const vendorReportAvailableCategories = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const set = new Set<string>();
    allTopSellerRows.forEach((r) => {
      const cat = (r.category || 'Uncategorized').trim() || 'Uncategorized';
      set.add(cat);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [activeTab, allTopSellerRows]);

  const vendorReportFilteredProducts = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const q = vendorReportSearch.trim().toLowerCase();

    const filtered = allTopSellerRows.filter((row) => {
      const rowVendor = (row.vendor || 'Unassigned').trim() || 'Unassigned';
      if (
        vendorReportSelectedVendor !== 'ALL' &&
        rowVendor.toLowerCase() !== vendorReportSelectedVendor.toLowerCase()
      ) {
        return false;
      }
      const rowCategory = (row.category || 'Uncategorized').trim() || 'Uncategorized';
      if (
        vendorReportSelectedCategory !== 'ALL' &&
        rowCategory.toLowerCase() !== vendorReportSelectedCategory.toLowerCase()
      ) {
        return false;
      }
      if (q) {
        const matchSku = row.sku.toLowerCase().includes(q);
        const matchVendorSku = (row.vendorSku || '').toLowerCase().includes(q);
        const matchName = row.name.toLowerCase().includes(q);
        const matchVendor = rowVendor.toLowerCase().includes(q);
        const matchCategory = rowCategory.toLowerCase().includes(q);
        const matchItemType = (row.itemType || '').toLowerCase().includes(q);
        return (
          matchSku ||
          matchVendorSku ||
          matchName ||
          matchVendor ||
          matchCategory ||
          matchItemType
        );
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (vendorReportSortBy === 'units') {
        return b.unitsSold - a.unitsSold || b.revenue - a.revenue;
      }
      if (vendorReportSortBy === 'profit') {
        return b.profit - a.profit || b.revenue - a.revenue;
      }
      if (vendorReportSortBy === 'name') {
        return a.name.localeCompare(b.name);
      }
      return b.revenue - a.revenue || b.unitsSold - a.unitsSold;
    });

    return filtered;
  }, [
    activeTab,
    allTopSellerRows,
    vendorReportSelectedVendor,
    vendorReportSelectedCategory,
    vendorReportSearch,
    vendorReportSortBy,
  ]);

  const vendorReportBreakdownRows = useMemo(() => {
    if (activeTab !== 'top_sellers') return [];
    const map = new Map<
      string,
      {
        vendor: string;
        skuCount: number;
        unitsSold: number;
        revenue: number;
        profit: number;
      }
    >();
    let grandRevenue = 0;
    let grandUnits = 0;

    vendorReportFilteredProducts.forEach((row) => {
      const ven = (row.vendor || 'Unassigned').trim() || 'Unassigned';
      grandRevenue += row.revenue;
      grandUnits += row.unitsSold;
      const existing = map.get(ven);
      if (existing) {
        existing.skuCount += 1;
        existing.unitsSold += row.unitsSold;
        existing.revenue += row.revenue;
        existing.profit += row.profit;
      } else {
        map.set(ven, {
          vendor: ven,
          skuCount: 1,
          unitsSold: row.unitsSold,
          revenue: row.revenue,
          profit: row.profit,
        });
      }
    });

    const rows = Array.from(map.values()).map((entry) => ({
      ...entry,
      marginPct: entry.revenue > 0 ? (entry.profit / entry.revenue) * 100 : 0,
      sharePct:
        grandRevenue > 0
          ? (entry.revenue / grandRevenue) * 100
          : grandUnits > 0
          ? (entry.unitsSold / grandUnits) * 100
          : 0,
    }));

    rows.sort((a, b) => {
      if (vendorReportSortBy === 'units') {
        return b.unitsSold - a.unitsSold || b.revenue - a.revenue;
      }
      if (vendorReportSortBy === 'profit') {
        return b.profit - a.profit || b.revenue - a.revenue;
      }
      if (vendorReportSortBy === 'name') {
        return a.vendor.localeCompare(b.vendor);
      }
      return b.revenue - a.revenue || b.unitsSold - a.unitsSold;
    });

    return rows;
  }, [activeTab, vendorReportFilteredProducts, vendorReportSortBy]);

  const vendorReportTotals = useMemo(() => {
    let units = 0;
    let revenue = 0;
    let profit = 0;
    vendorReportFilteredProducts.forEach((r) => {
      units += r.unitsSold;
      revenue += r.revenue;
      profit += r.profit;
    });
    return {
      vendorsCount: vendorReportBreakdownRows.length,
      skusCount: vendorReportFilteredProducts.length,
      units,
      revenue,
      profit,
      marginPct: revenue > 0 ? (profit / revenue) * 100 : 0,
    };
  }, [vendorReportFilteredProducts, vendorReportBreakdownRows]);

  const handleExportVendorSalesCsv = () => {
    if (vendorReportFilteredProducts.length === 0) return;
    soundFx.playCountConfirmed();
    const headers = [
      'Rank',
      'Vendor',
      'SKU / Barcode',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Item Type',
      'Units Sold',
      'Revenue ($)',
      'Est. Profit ($)',
      'Margin (%)',
      'Vendor Revenue Share (%)',
      'Current Stock',
    ];
    const shareByVendorMap = new Map<string, number>();
    vendorReportBreakdownRows.forEach((r) => shareByVendorMap.set(r.vendor, r.sharePct));
    const rows = vendorReportFilteredProducts.map((r, idx) => {
      const ven = (r.vendor || 'Unassigned').trim() || 'Unassigned';
      const margin = r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0;
      const vendorShare = shareByVendorMap.get(ven) ?? 0;
      return [
        idx + 1,
        `"${ven.replace(/"/g, '""')}"`,
        `"${r.sku.replace(/"/g, '""')}"`,
        `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
        `"${r.name.replace(/"/g, '""')}"`,
        `"${formatCategoryDisplay(r.category).replace(/"/g, '""')}"`,
        `"${(r.itemType || 'Unassigned').replace(/"/g, '""')}"`,
        r.unitsSold,
        r.revenue.toFixed(2),
        r.profit.toFixed(2),
        margin.toFixed(1),
        vendorShare.toFixed(1),
        r.currentStock,
      ];
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    const vendorSlug =
      vendorReportSelectedVendor === 'ALL'
        ? 'All_Vendors'
        : vendorReportSelectedVendor.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
    const filename = `${getEffectiveBrandPrefix()}_Sales_By_Vendor_${vendorSlug}_${dateStr}.csv`;
    downloadCsvFile(csv, filename);
    showExportToast(`Exported Sales by Vendor CSV (${filename})`);
  };

  const handleExportVendorSalesPdf = () => {
    if (vendorReportBreakdownRows.length === 0) return;
    soundFx.playCountConfirmed();
    const filename = exportSalesByVendorPdf({
      periodLabel: activePeriodLabel,
      vendorFilterLabel:
        vendorReportSelectedVendor === 'ALL' ? 'All Vendors' : vendorReportSelectedVendor,
      categoryFilterLabel:
        vendorReportSelectedCategory === 'ALL'
          ? 'All Categories'
          : formatCategoryDisplay(vendorReportSelectedCategory),
      totalVendorsSold: vendorReportTotals.vendorsCount,
      totalSkusSold: vendorReportTotals.skusCount,
      totalUnitsSold: vendorReportTotals.units,
      totalRevenue: vendorReportTotals.revenue,
      totalProfit: vendorReportTotals.profit,
      marginPct: vendorReportTotals.marginPct,
      vendorRows: vendorReportBreakdownRows.map((r) => ({
        vendor: r.vendor,
        skuCount: r.skuCount,
        unitsSold: r.unitsSold,
        revenue: r.revenue,
        profit: r.profit,
        marginPct: r.marginPct,
        sharePct: r.sharePct,
      })),
      productRows: vendorReportFilteredProducts.map((r, idx) => ({
        rank: idx + 1,
        sku: r.sku,
        vendorSku: r.vendorSku,
        name: r.name,
        vendor: (r.vendor || 'Unassigned').trim() || 'Unassigned',
        category: formatCategoryDisplay(r.category),
        itemType: (r.itemType || 'Unassigned').trim() || 'Unassigned',
        unitsSold: r.unitsSold,
        revenue: r.revenue,
        profit: r.profit,
        marginPct: r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0,
        onHandQty: r.currentStock,
      })),
    });
    showExportToast(`Exported ${filename}`);
  };

  const effectiveTrendGranularity = useMemo<'month' | 'day'>(() => {
    if (salesTrendGranularity === 'month' || salesTrendGranularity === 'day') {
      return salesTrendGranularity;
    }
    if (
      salesSubView === 'trends' &&
      trendsIsolatedBucket &&
      topSellersPeriod === 'custom' &&
      customStartDate === trendsIsolatedBucket.startDateYmd &&
      customEndDate === trendsIsolatedBucket.endDateYmd
    ) {
      return trendsIsolatedBucket.granularity;
    }
    if (topSellersPeriod === 'year' || effectivePeriodDays > 45) {
      return 'month';
    }
    return 'day';
  }, [
    salesTrendGranularity,
    salesSubView,
    trendsIsolatedBucket,
    topSellersPeriod,
    customStartDate,
    customEndDate,
    effectivePeriodDays,
  ]);

  // Daily or Monthly (Jan-Dec) Trend Chart buckets (lazy-computed only on Trends sub-view)
  const salesTrendBuckets = useMemo(() => {
    if (activeTab !== 'top_sellers' || salesSubView !== 'trends') return [];
    const map = new Map<
      string,
      {
        dateKey: string;
        label: string;
        startDateYmd: string;
        endDateYmd: string;
        units: number;
        revenue: number;
        profit: number;
      }
    >();
    const q = topSellersSearch.trim().toLowerCase();

    periodSalesRecords.forEach((rec) => {
      const rawSku = (rec.sku || '').trim();
      const rawName = rec.itemName || (rec as any).name || '';
      const matchedItem = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
      const cat = (matchedItem?.category || rec.category || 'Uncategorized').trim() || 'Uncategorized';
      const ven =
        resolveVendorDisplayName(matchedItem?.vendor) ||
        resolveVendorDisplayName(rec.vendor) ||
        'Unassigned';

      if (topSellersCategory !== 'ALL' && cat !== topSellersCategory) return;
      if (topSellersVendor !== 'ALL' && ven !== topSellersVendor) return;
      if (q) {
        const skuStr = (matchedItem?.sku || rawSku).toLowerCase();
        const nameStr = (matchedItem?.name || rawName).toLowerCase();
        if (
          !skuStr.includes(q) &&
          !nameStr.includes(q) &&
          !cat.toLowerCase().includes(q) &&
          !ven.toLowerCase().includes(q)
        ) {
          return;
        }
      }

      const rawTime = rec.timestamp || (rec as any).soldAt;
      const bounds = getSaleRecordEffectiveTimeBounds(rawTime);
      if (!bounds.valid) return;
      const d = bounds.soldDate;
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');

      const isMonthly = effectiveTrendGranularity === 'month';
      const dateKey = isMonthly ? `${yyyy}-${mm}` : `${yyyy}-${mm}-${dd}`;
      const label = isMonthly
        ? d.toLocaleDateString([], { month: 'short', year: '2-digit' })
        : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      const lastDayOfMonth = new Date(yyyy, d.getMonth() + 1, 0).getDate();
      const startDateYmd = isMonthly ? `${yyyy}-${mm}-01` : `${yyyy}-${mm}-${dd}`;
      const endDateYmd = isMonthly
        ? `${yyyy}-${mm}-${String(lastDayOfMonth).padStart(2, '0')}`
        : `${yyyy}-${mm}-${dd}`;

      const isAtCostTransfer =
        rec.source === 'po_hi_negative' || rec.source === 'internal_po';
      const unitCost =
        rec.unitCost !== undefined && !isNaN(rec.unitCost)
          ? rec.unitCost
          : matchedItem?.cost || 0;
      const unitPrice = isAtCostTransfer
        ? unitCost
        : rec.unitPrice !== undefined && !isNaN(rec.unitPrice)
        ? rec.unitPrice
        : matchedItem?.sellingPrice || 0;
      const rev = rec.qtySold * unitPrice;
      const prof = isAtCostTransfer ? 0 : rev - rec.qtySold * unitCost;

      const existing = map.get(dateKey);
      if (existing) {
        existing.units += rec.qtySold;
        existing.revenue += rev;
        existing.profit += prof;
      } else {
        map.set(dateKey, {
          dateKey,
          label,
          startDateYmd,
          endDateYmd,
          units: rec.qtySold,
          revenue: rev,
          profit: prof,
        });
      }
    });

    const sorted = Array.from(map.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    return effectiveTrendGranularity === 'month' ? sorted.slice(-12) : sorted.slice(-24);
  }, [
    activeTab,
    salesSubView,
    periodSalesRecords,
    barcodeMatcher,
    topSellersCategory,
    topSellersVendor,
    topSellersSearch,
    effectiveTrendGranularity,
  ]);

  // Filtered Sales & Stock-Drop Transaction Log (lazy-computed only on Transactions sub-view)
  const filteredSalesLogRows = useMemo(() => {
    if (activeTab !== 'top_sellers' || salesSubView !== 'transactions') return [];
    const q = topSellersSearch.trim().toLowerCase();
    return periodSalesRecords
      .filter((rec) => {
        if (
          salesLogSourceFilter === 'receipts' &&
          (rec.source === 'product_delta' || rec.source === 'internal_po')
        ) {
          return false;
        }
        if (salesLogSourceFilter === 'internal_po' && rec.source !== 'internal_po') {
          return false;
        }
        if (salesLogSourceFilter === 'deltas' && rec.source !== 'product_delta') {
          return false;
        }

        const rawSku = (rec.sku || '').trim();
        const rawName = rec.itemName || (rec as any).name || '';
        const matchedItem = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
        const cat =
          (matchedItem?.category || rec.category || 'Uncategorized').trim() || 'Uncategorized';
        const ven =
          resolveVendorDisplayName(matchedItem?.vendor) ||
          resolveVendorDisplayName(rec.vendor) ||
          'Unassigned';

        if (topSellersCategory !== 'ALL' && cat !== topSellersCategory) return false;
        if (topSellersVendor !== 'ALL' && ven !== topSellersVendor) return false;

        if (q) {
          const skuStr = (matchedItem?.sku || rawSku).toLowerCase();
          const nameStr = (matchedItem?.name || rawName).toLowerCase();
          const destStr = (rec.destination || '').toLowerCase();
          const poStr = (rec.poNumber || rec.invoiceNumber || '').toLowerCase();
          const fileStr = (rec.sourceFileName || '').toLowerCase();
          return (
            skuStr.includes(q) ||
            nameStr.includes(q) ||
            cat.toLowerCase().includes(q) ||
            ven.toLowerCase().includes(q) ||
            destStr.includes(q) ||
            poStr.includes(q) ||
            fileStr.includes(q)
          );
        }
        return true;
      })
      .map((rec) => {
        const rawSku = (rec.sku || '').trim();
        const rawName = rec.itemName || (rec as any).name || '';
        const matchedItem = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
        const isAtCostTransfer =
          rec.source === 'po_hi_negative' || rec.source === 'internal_po';
        const unitCost =
          rec.unitCost !== undefined && !isNaN(rec.unitCost)
            ? rec.unitCost
            : matchedItem?.cost || 0;
        const unitPrice = isAtCostTransfer
          ? unitCost
          : rec.unitPrice !== undefined && !isNaN(rec.unitPrice)
          ? rec.unitPrice
          : matchedItem?.sellingPrice || 0;
        const revenue = rec.qtySold * unitPrice;
        const profit = isAtCostTransfer ? 0 : revenue - rec.qtySold * unitCost;
        return {
          id: rec.id,
          timestamp: rec.timestamp || (rec as any).soldAt,
          sku: matchedItem?.sku || rawSku || 'UNMATCHED',
          name: matchedItem?.name || rawName || `Item ${rawSku}`,
          category:
            (matchedItem?.category || rec.category || 'Uncategorized').trim() || 'Uncategorized',
          vendor:
            resolveVendorDisplayName(matchedItem?.vendor) ||
            resolveVendorDisplayName(rec.vendor) ||
            '',
          qtySold: rec.qtySold,
          unitPrice,
          revenue,
          profit,
          source: rec.source,
          sourceFileName: rec.sourceFileName,
          destination: rec.destination,
          poNumber: rec.poNumber || rec.invoiceNumber,
          catalogItem: matchedItem,
        };
      })
      .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
  }, [
    activeTab,
    salesSubView,
    periodSalesRecords,
    salesLogSourceFilter,
    barcodeMatcher,
    topSellersCategory,
    topSellersVendor,
    topSellersSearch,
  ]);

  const showExportToast = (msg: string) => {
    setExportToastMessage(msg);
    window.setTimeout(() => {
      setExportToastMessage((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const handleExportTopSellersCsv = () => {
    soundFx.playCountConfirmed();
    const headers = [
      'Rank',
      'ABC Class',
      'Timeframe',
      'Ranked By',
      'SKU / Barcode',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Vendor',
      'Units Sold',
      'Avg Daily Velocity',
      'Revenue ($)',
      'Estimated Profit ($)',
      'Current Stock',
      'Min Stock',
      'Suggested Reorder Qty',
      'Last Sold Timestamp',
    ];
    const rows = filteredTopSellerRows.map((r) => {
      const rowAbc = r.catalogItem
        ? getItemAbcAnalysis(r.catalogItem, abcMap).abcClass
        : abcMap.get(r.sku.trim().toLowerCase())?.abcClass || 'C';
      return [
        r.rank,
        `"Class ${rowAbc}"`,
        `"${activePeriodLabel}"`,
        `"${topSellersRankBy.toUpperCase()}"`,
        `"${r.sku.replace(/"/g, '""')}"`,
        `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
        `"${r.name.replace(/"/g, '""')}"`,
        `"${(r.category || 'Uncategorized').replace(/"/g, '""')}"`,
        `"${(r.vendor || '').replace(/"/g, '""')}"`,
        r.unitsSold,
        r.avgDailySales.toFixed(2),
        r.revenue.toFixed(2),
        r.profit.toFixed(2),
        r.currentStock,
        r.minStock !== undefined ? r.minStock : '',
        r.suggestedReorderQty,
        `"${r.lastSoldAt ? new Date(r.lastSoldAt).toLocaleString() : ''}"`,
      ];
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `${getEffectiveBrandPrefix()}_Sales_Report_${topSellersPeriod.toUpperCase()}_${dateStr}.csv`;
    downloadCsvFile(csv, filename);
    showExportToast(`Exported Sales Report CSV (${filename})`);
  };

  const buildPdfExportParams = () => {
    const overallMarginPct =
      topSellersTotals.revenue > 0
        ? (topSellersTotals.profit / topSellersTotals.revenue) * 100
        : 0;
    return {
      periodLabel: activePeriodLabel,
      rankByLabel:
        topSellersRankBy === 'units'
          ? 'Units Sold'
          : topSellersRankBy === 'revenue'
          ? 'Revenue ($)'
          : 'Estimated Profit ($)',
      categoryFilter: topSellersCategory,
      vendorFilter: topSellersVendor,
      totalSkusSold: filteredTopSellerRows.length,
      totalUnitsSold: topSellersTotals.units,
      totalRevenue: topSellersTotals.revenue,
      totalProfit: topSellersTotals.profit,
      marginPct: overallMarginPct,
      categoryBreakdown: categoryBreakdownRows,
      rows: filteredTopSellerRows.map((r) => ({
        rank: r.rank,
        sku: r.sku,
        name: r.name,
        category: r.category || 'Uncategorized',
        vendor: r.vendor || '—',
        unitsSold: r.unitsSold,
        revenue: r.revenue,
        profit: r.profit,
        marginPct: r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0,
        velocityPerDay: r.avgDailySales,
        onHandQty: r.currentStock,
        abcClass: r.catalogItem
          ? getItemAbcAnalysis(r.catalogItem, abcMap).abcClass
          : abcMap.get(r.sku.trim().toLowerCase())?.abcClass || 'C',
      })),
    };
  };

  const handleExportTopSellersPdf = () => {
    soundFx.playCountConfirmed();
    const filename = exportTopSellingItemsPdf(buildPdfExportParams());
    showExportToast(`Downloaded Sales Report PDF (${filename})`);
  };

  const handleShareTopSellersPdf = async () => {
    soundFx.playCountConfirmed();
    await shareTopSellingItemsPdf(buildPdfExportParams());
  };

  const buildOrderItemFromTopSellerRow = (row: TopSellingItemRow): InventoryItem => {
    if (row.catalogItem) return row.catalogItem;
    return {
      id: `item_top_${row.sku}`,
      sku: row.sku,
      vendorSku: row.vendorSku,
      name: row.name,
      category: row.category || 'General',
      vendor: row.vendor,
      expectedQty: row.currentStock,
      countedQty: 0,
      unit: 'ea',
      isNewItem: false,
    };
  };

  const handleQueueTopSellerRow = (row: TopSellingItemRow) => {
    soundFx.playCountConfirmed();
    queueItemsToScanToOrder([
      {
        item: buildOrderItemFromTopSellerRow(row),
        orderQty: Math.max(1, row.suggestedReorderQty),
      },
    ]);
    setQueuedSkuSet((prev) => {
      const next = new Set(prev);
      next.add(row.sku);
      return next;
    });
  };

  const handleQueueTop10ForReorder = () => {
    const topRows = filteredTopSellerRows.slice(0, 10);
    if (topRows.length === 0) return;
    soundFx.playCountConfirmed();
    queueItemsToScanToOrder(
      topRows.map((row) => ({
        item: buildOrderItemFromTopSellerRow(row),
        orderQty: Math.max(1, row.suggestedReorderQty),
      }))
    );
    setQueuedSkuSet((prev) => {
      const next = new Set(prev);
      topRows.forEach((r) => next.add(r.sku));
      return next;
    });
  };

  // ==========================================================================
  // SALES FORECASTING ENGINE (7d / 14d / 30d / 90d Horizons — lazy on forecast sub-view)
  // ==========================================================================
  const allForecastRows = useMemo<SalesForecastItemRow[]>(() => {
    if (activeTab !== 'top_sellers' || salesSubView !== 'forecast') return [];
    const nowMs = Date.now();
    const cutoff14d = nowMs - 14 * 86_400_000;
    const recent14dMap = new Map<string, number>();

    salesRecords.forEach((rec) => {
      if (rec.qtySold <= 0) return;
      const bounds = getSaleRecordEffectiveTimeBounds(rec.timestamp);
      if (!bounds.valid || bounds.endOfDayMs < cutoff14d) return;
      const rawSku = (rec.sku || '').trim();
      const rawName = rec.itemName || (rec as any).name || '';
      const matched = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
      const key = (matched?.sku || rawSku).trim().toLowerCase();
      if (!key) return;
      recent14dMap.set(key, (recent14dMap.get(key) || 0) + rec.qtySold);
    });

    const periodDays = Math.max(1, effectivePeriodDays);
    const rows: SalesForecastItemRow[] = allTopSellerRows.map((topRow, idx) => {
      const skuKey = topRow.sku.trim().toLowerCase();
      const recent14dUnits = recent14dMap.get(skuKey) || 0;
      const baselineDailyVelocity = topRow.unitsSold / periodDays;
      const recent14dVelocity = recent14dUnits / 14;

      const weightedDailyVelocity =
        periodDays > 14 && recent14dUnits > 0
          ? recent14dVelocity * 0.6 + baselineDailyVelocity * 0.4
          : baselineDailyVelocity;

      const trend: 'accelerating' | 'steady' =
        recent14dUnits >= 2 && recent14dVelocity > baselineDailyVelocity * 1.15
          ? 'accelerating'
          : 'steady';

      const projectedUnits = Math.max(
        1,
        Math.ceil(weightedDailyVelocity * forecastHorizonDays)
      );

      const catItem = topRow.catalogItem;
      const avgHistoricalPrice =
        topRow.unitsSold > 0 ? topRow.revenue / topRow.unitsSold : 0;
      const unitPrice =
        catItem?.sellingPrice !== undefined && catItem.sellingPrice > 0
          ? catItem.sellingPrice
          : avgHistoricalPrice;
      const unitCost = catItem?.cost || 0;

      const projectedRevenue = projectedUnits * unitPrice;
      const projectedProfit =
        unitPrice > 0
          ? projectedUnits * Math.max(0, unitPrice - unitCost)
          : topRow.unitsSold > 0
          ? (topRow.profit / topRow.unitsSold) * projectedUnits
          : 0;

      const currentStock = Math.max(0, topRow.currentStock);
      const minStock = Math.max(0, topRow.minStock ?? catItem?.minStock ?? 0);
      const unitsPerCase = Math.max(1, Math.round(catItem?.unitsPerCase || 1));

      const daysOfSupply =
        weightedDailyVelocity > 0
          ? Math.max(0, Math.round((currentStock / weightedDailyVelocity) * 10) / 10)
          : null;

      let estimatedRunoutDate = '—';
      if (currentStock <= 0) {
        estimatedRunoutDate = 'Out of Stock Now';
      } else if (daysOfSupply !== null) {
        const runoutTs = nowMs + daysOfSupply * 86_400_000;
        estimatedRunoutDate = new Date(runoutTs).toLocaleDateString([], {
          month: 'short',
          day: 'numeric',
          year: daysOfSupply > 180 ? 'numeric' : undefined,
        });
      }

      const isStockoutRisk =
        weightedDailyVelocity > 0 &&
        (currentStock <= 0 ||
          (daysOfSupply !== null && daysOfSupply <= forecastHorizonDays));

      const rawNeeded = Math.max(0, projectedUnits + minStock - currentStock);
      const recommendedOrderQty =
        rawNeeded > 0
          ? unitsPerCase > 1
            ? Math.ceil(rawNeeded / unitsPerCase) * unitsPerCase
            : rawNeeded
          : 0;

      return {
        rank: idx + 1,
        sku: topRow.sku,
        vendorSku: topRow.vendorSku,
        name: topRow.name,
        category: topRow.category || 'Uncategorized',
        vendor: topRow.vendor,
        historicalUnits: topRow.unitsSold,
        recent14dUnits,
        baselineDailyVelocity,
        weightedDailyVelocity,
        trend,
        projectedUnits,
        projectedRevenue,
        projectedProfit,
        currentStock,
        minStock,
        unitsPerCase,
        daysOfSupply,
        estimatedRunoutDate,
        isStockoutRisk,
        recommendedOrderQty,
        catalogItem: catItem,
      };
    });

    return rows;
  }, [
    activeTab,
    salesSubView,
    allTopSellerRows,
    salesRecords,
    effectivePeriodDays,
    forecastHorizonDays,
    barcodeMatcher,
  ]);

  const filteredForecastRows = useMemo<SalesForecastItemRow[]>(() => {
    if (activeTab !== 'top_sellers' || salesSubView !== 'forecast') return [];
    const q = topSellersSearch.trim().toLowerCase();
    const list = allForecastRows.filter((row) => {
      if (topSellersCategory !== 'ALL' && row.category !== topSellersCategory) return false;
      if (topSellersVendor !== 'ALL' && (row.vendor || 'Unassigned') !== topSellersVendor) {
        return false;
      }
      if (abcFilter !== 'ALL') {
        const rowAbc = row.catalogItem
          ? getItemAbcAnalysis(row.catalogItem, abcMap).abcClass
          : abcMap.get(row.sku.trim().toLowerCase())?.abcClass || 'C';
        if (rowAbc !== abcFilter) return false;
      }
      if (forecastRiskFilter === 'stockout_risk' && !row.isStockoutRisk) return false;
      if (forecastRiskFilter === 'accelerating' && row.trend !== 'accelerating') return false;
      if (q) {
        return (
          row.sku.toLowerCase().includes(q) ||
          (row.vendorSku || '').toLowerCase().includes(q) ||
          row.name.toLowerCase().includes(q) ||
          row.category.toLowerCase().includes(q) ||
          (row.vendor || '').toLowerCase().includes(q)
        );
      }
      return true;
    });

    list.sort((a, b) => {
      if (forecastSortBy === 'revenue') {
        return b.projectedRevenue - a.projectedRevenue || b.projectedUnits - a.projectedUnits;
      }
      if (forecastSortBy === 'runout') {
        const aDays = a.currentStock <= 0 ? -1 : a.daysOfSupply ?? 999999;
        const bDays = b.currentStock <= 0 ? -1 : b.daysOfSupply ?? 999999;
        return aDays - bDays || b.projectedUnits - a.projectedUnits;
      }
      if (forecastSortBy === 'order_qty') {
        return (
          b.recommendedOrderQty - a.recommendedOrderQty ||
          b.projectedUnits - a.projectedUnits
        );
      }
      return b.projectedUnits - a.projectedUnits || b.projectedRevenue - a.projectedRevenue;
    });

    return list.map((r, i) => ({ ...r, rank: i + 1 }));
  }, [
    activeTab,
    salesSubView,
    allForecastRows,
    topSellersCategory,
    topSellersVendor,
    abcFilter,
    abcMap,
    forecastRiskFilter,
    forecastSortBy,
    topSellersSearch,
  ]);

  const forecastSummary = useMemo(() => {
    if (activeTab !== 'top_sellers' || salesSubView !== 'forecast') {
      return {
        totalProjectedUnits: 0,
        totalProjectedRevenue: 0,
        totalProjectedProfit: 0,
        stockoutRiskCount: 0,
        acceleratingCount: 0,
        totalRecommendedOrderUnits: 0,
        recommendedOrderSkuCount: 0,
        categoryRows: [],
      };
    }

    let totalProjectedUnits = 0;
    let totalProjectedRevenue = 0;
    let totalProjectedProfit = 0;
    let stockoutRiskCount = 0;
    let acceleratingCount = 0;
    let totalRecommendedOrderUnits = 0;
    let recommendedOrderSkuCount = 0;

    const categoryMap = new Map<
      string,
      { category: string; skuCount: number; projectedUnits: number; projectedRevenue: number }
    >();

    filteredForecastRows.forEach((r) => {
      totalProjectedUnits += r.projectedUnits;
      totalProjectedRevenue += r.projectedRevenue;
      totalProjectedProfit += r.projectedProfit;
      if (r.isStockoutRisk) stockoutRiskCount += 1;
      if (r.trend === 'accelerating') acceleratingCount += 1;
      if (r.recommendedOrderQty > 0) {
        totalRecommendedOrderUnits += r.recommendedOrderQty;
        recommendedOrderSkuCount += 1;
      }

      const cat = r.category || 'Uncategorized';
      const existing = categoryMap.get(cat);
      if (existing) {
        existing.skuCount += 1;
        existing.projectedUnits += r.projectedUnits;
        existing.projectedRevenue += r.projectedRevenue;
      } else {
        categoryMap.set(cat, {
          category: cat,
          skuCount: 1,
          projectedUnits: r.projectedUnits,
          projectedRevenue: r.projectedRevenue,
        });
      }
    });

    const categoryRows = Array.from(categoryMap.values())
      .map((c) => ({
        ...c,
        sharePct:
          totalProjectedRevenue > 0
            ? (c.projectedRevenue / totalProjectedRevenue) * 100
            : totalProjectedUnits > 0
            ? (c.projectedUnits / totalProjectedUnits) * 100
            : 0,
      }))
      .sort((a, b) => b.projectedRevenue - a.projectedRevenue || b.projectedUnits - a.projectedUnits);

    return {
      totalProjectedUnits,
      totalProjectedRevenue,
      totalProjectedProfit,
      stockoutRiskCount,
      acceleratingCount,
      totalRecommendedOrderUnits,
      recommendedOrderSkuCount,
      categoryRows,
    };
  }, [activeTab, salesSubView, filteredForecastRows]);

  const handleQueueForecastRow = (row: SalesForecastItemRow) => {
    const orderQty = Math.max(1, row.recommendedOrderQty || row.projectedUnits);
    const targetItem: InventoryItem = row.catalogItem || {
      id: `item_fc_${row.sku}`,
      sku: row.sku,
      vendorSku: row.vendorSku,
      name: row.name,
      category: row.category,
      vendor: row.vendor,
      expectedQty: row.currentStock,
      countedQty: 0,
      unitsPerCase: row.unitsPerCase,
    };
    soundFx.playCountConfirmed();
    queueItemsToScanToOrder([{ item: targetItem, orderQty }]);
    setQueuedSkuSet((prev) => {
      const next = new Set(prev);
      next.add(row.sku);
      return next;
    });
  };

  const handleQueueAllForecastShortages = () => {
    const candidates = filteredForecastRows.filter((r) => r.recommendedOrderQty > 0);
    if (candidates.length === 0) return;
    soundFx.playCountConfirmed();
    queueItemsToScanToOrder(
      candidates.map((row) => ({
        item:
          row.catalogItem ||
          ({
            id: `item_fc_${row.sku}`,
            sku: row.sku,
            vendorSku: row.vendorSku,
            name: row.name,
            category: row.category,
            vendor: row.vendor,
            expectedQty: row.currentStock,
            countedQty: 0,
            unitsPerCase: row.unitsPerCase,
          } as InventoryItem),
        orderQty: row.recommendedOrderQty,
      }))
    );
    setQueuedSkuSet((prev) => {
      const next = new Set(prev);
      candidates.forEach((r) => next.add(r.sku));
      return next;
    });
    showExportToast(
      `Queued ${candidates.length} forecasted shortage SKUs (${forecastSummary.totalRecommendedOrderUnits.toLocaleString()} units) to Order List.`
    );
  };

  const handleExportForecastCsv = () => {
    if (filteredForecastRows.length === 0) return;
    soundFx.playCountConfirmed();
    const headers = [
      'Rank',
      'SKU',
      'Vendor SKU',
      'Product Name',
      'ABC Class',
      'Category',
      'Vendor',
      'Forecast Horizon (Days)',
      'Historical Units Sold',
      'Recent 14d Units Sold',
      'Weighted Daily Velocity',
      'Demand Trend',
      `Projected Units (${forecastHorizonDays}d)`,
      `Projected Revenue (${forecastHorizonDays}d)`,
      `Projected Profit (${forecastHorizonDays}d)`,
      'Current Stock',
      'Min Stock',
      'Days of Supply Left',
      'Estimated Runout Date',
      'Stockout Risk',
      'Recommended Order Qty',
      'Units Per Case',
    ];
    const rows = filteredForecastRows.map((r) => {
      const rowAbc = r.catalogItem
        ? getItemAbcAnalysis(r.catalogItem, abcMap).abcClass
        : abcMap.get(r.sku.trim().toLowerCase())?.abcClass || 'C';
      return [
        r.rank,
        `"${r.sku.replace(/"/g, '""')}"`,
        `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
        `"${r.name.replace(/"/g, '""')}"`,
        `"Class ${rowAbc}"`,
        `"${r.category.replace(/"/g, '""')}"`,
        `"${(r.vendor || '').replace(/"/g, '""')}"`,
        forecastHorizonDays,
        r.historicalUnits,
        r.recent14dUnits,
        r.weightedDailyVelocity.toFixed(2),
        `"${r.trend === 'accelerating' ? 'Accelerating' : 'Steady'}"`,
        r.projectedUnits,
        r.projectedRevenue.toFixed(2),
        r.projectedProfit.toFixed(2),
        r.currentStock,
        r.minStock,
        r.daysOfSupply !== null ? r.daysOfSupply.toFixed(1) : '',
        `"${r.estimatedRunoutDate}"`,
        r.isStockoutRisk ? 'YES' : 'NO',
        r.recommendedOrderQty,
        r.unitsPerCase,
      ];
    });
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadCsvFile(
      csv,
      `${getEffectiveBrandPrefix()}_Sales_Forecast_${forecastHorizonDays}d_${dateStr}.csv`
    );
    showExportToast(`Exported ${forecastHorizonDays}-Day Sales Forecast CSV.`);
  };

  // Day vs. Night Sales Report calculation (CUST_NUM = 6 is Day, Blank / 7 is Night)
  const dayNightAnalysis = useMemo(() => {
    const emptySummary = {
      dayUnits: 0,
      dayRevenue: 0,
      dayProfit: 0,
      dayMarginPct: 0,
      daySharePct: 0,
      daySkuCount: 0,
      nightUnits: 0,
      nightRevenue: 0,
      nightProfit: 0,
      nightMarginPct: 0,
      nightSharePct: 0,
      nightSkuCount: 0,
      totalUnits: 0,
      totalRevenue: 0,
      totalProfit: 0,
      totalMarginPct: 0,
      totalSkuCount: 0,
    };

    if (
      activeTab !== 'hub' &&
      !(activeTab === 'top_sellers' && (salesSubView === 'hub' || salesSubView === 'day_night'))
    ) {
      return { rows: [] as (DayNightReportRow & { catalogItem?: InventoryItem })[], summary: emptySummary };
    }

    const managedVendors = loadManagedVendors();
    const map = new Map<
      string,
      {
        sku: string;
        vendorSku?: string;
        name: string;
        category: string;
        vendor: string;
        catalogItem?: InventoryItem;
        dayPrice?: number;
        nightPrice?: number;
        dayUnits: number;
        dayRevenue: number;
        dayCost: number;
        nightUnits: number;
        nightRevenue: number;
        nightCost: number;
      }
    >();

    const classifyRecordTier = (
      rec: (typeof periodSalesRecords)[number],
      matchedItem?: InventoryItem,
      unitPrice?: number
    ): 'day' | 'night' => {
      if (rec.priceTier === 'day') return 'day';
      if (rec.priceTier === 'night') return 'night';
      if (rec.customerNumber !== undefined && rec.customerNumber !== null) {
        const normCust = String(rec.customerNumber)
          .trim()
          .replace(/\.0+$/, '')
          .replace(/^0+(?=\d)/, '');
        if (normCust === '6') return 'day';
        return 'night';
      }
      if (
        matchedItem?.dayPrice !== undefined &&
        matchedItem.dayPrice > 0 &&
        unitPrice !== undefined &&
        unitPrice > 0
      ) {
        if (matchedItem.sellingPrice !== undefined && matchedItem.sellingPrice > 0) {
          if (
            Math.abs(unitPrice - matchedItem.dayPrice) <
            Math.abs(unitPrice - matchedItem.sellingPrice)
          ) {
            return 'day';
          }
        } else if (Math.abs(unitPrice - matchedItem.dayPrice) < 0.01) {
          return 'day';
        }
      }
      return 'night';
    };

    periodSalesRecords.forEach((rec) => {
      if (!rec || rec.qtySold <= 0) return;
      const rawSku = (rec.sku || '').trim();
      const rawName = rec.itemName || (rec as any).name || '';
      const matchedItem = barcodeMatcher(rawSku, rawName, (rec.vendorSku || '').trim()).item;
      const effectiveSku = matchedItem?.sku || rawSku || `ITEM_${rawName.slice(0, 16)}`;
      const key = effectiveSku.trim().toLowerCase();
      if (!key) return;

      const cat =
        (matchedItem?.category || rec.category || 'Uncategorized').trim() || 'Uncategorized';
      const ven =
        resolveVendorDisplayName(matchedItem?.vendor, managedVendors) ||
        resolveVendorDisplayName(rec.vendor, managedVendors) ||
        'Unassigned';

      const isAtCostTransfer =
        rec.source === 'po_hi_negative' || rec.source === 'internal_po';
      const tier = classifyRecordTier(rec, matchedItem, rec.unitPrice);
      const fallbackPrice =
        tier === 'day'
          ? matchedItem?.dayPrice ?? matchedItem?.sellingPrice ?? 0
          : matchedItem?.sellingPrice ?? matchedItem?.dayPrice ?? 0;
      const unitCost =
        rec.unitCost !== undefined && !isNaN(rec.unitCost) && rec.unitCost > 0
          ? rec.unitCost
          : matchedItem?.cost || 0;
      const unitPrice = isAtCostTransfer
        ? unitCost
        : rec.unitPrice !== undefined && !isNaN(rec.unitPrice) && rec.unitPrice > 0
        ? rec.unitPrice
        : fallbackPrice;

      const rev = isAtCostTransfer
        ? Number((rec.qtySold * unitCost).toFixed(2))
        : rec.totalRevenue !== undefined && !isNaN(rec.totalRevenue) && rec.totalRevenue > 0
        ? rec.totalRevenue
        : rec.qtySold * unitPrice;
      const costTotal = isAtCostTransfer ? rev : rec.qtySold * unitCost;

      const existing = map.get(key);
      if (existing) {
        if (tier === 'day') {
          existing.dayUnits += rec.qtySold;
          existing.dayRevenue += rev;
          existing.dayCost += costTotal;
          if (!isAtCostTransfer && !existing.dayPrice && unitPrice > 0) {
            existing.dayPrice = unitPrice;
          }
        } else {
          existing.nightUnits += rec.qtySold;
          existing.nightRevenue += rev;
          existing.nightCost += costTotal;
          if (!isAtCostTransfer && !existing.nightPrice && unitPrice > 0) {
            existing.nightPrice = unitPrice;
          }
        }
      } else {
        map.set(key, {
          sku: effectiveSku,
          vendorSku: matchedItem?.vendorSku || rec.vendorSku,
          name: matchedItem?.name || rawName || `Item ${effectiveSku}`,
          category: cat,
          vendor: ven,
          catalogItem: matchedItem,
          dayPrice:
            matchedItem?.dayPrice ??
            (!isAtCostTransfer && tier === 'day' && unitPrice > 0 ? unitPrice : undefined),
          nightPrice:
            matchedItem?.sellingPrice ??
            (!isAtCostTransfer && tier === 'night' && unitPrice > 0 ? unitPrice : undefined),
          dayUnits: tier === 'day' ? rec.qtySold : 0,
          dayRevenue: tier === 'day' ? rev : 0,
          dayCost: tier === 'day' ? costTotal : 0,
          nightUnits: tier === 'night' ? rec.qtySold : 0,
          nightRevenue: tier === 'night' ? rev : 0,
          nightCost: tier === 'night' ? costTotal : 0,
        });
      }
    });

    const q = topSellersSearch.trim().toLowerCase();
    const filteredList: (DayNightReportRow & { catalogItem?: InventoryItem })[] = [];

    let sumDayUnits = 0;
    let sumDayRev = 0;
    let sumDayProfit = 0;
    let sumDaySkus = 0;

    let sumNightUnits = 0;
    let sumNightRev = 0;
    let sumNightProfit = 0;
    let sumNightSkus = 0;

    map.forEach((entry) => {
      if (topSellersCategory !== 'ALL' && entry.category !== topSellersCategory) return;
      if (topSellersVendor !== 'ALL' && entry.vendor !== topSellersVendor) return;
      if (abcFilter !== 'ALL') {
        const rowAbc = entry.catalogItem
          ? getItemAbcAnalysis(entry.catalogItem, abcMap).abcClass
          : abcMap.get(entry.sku.trim().toLowerCase())?.abcClass || 'C';
        if (rowAbc !== abcFilter) return;
      }
      if (q) {
        const catDisplay = formatCategoryDisplay(entry.category).toLowerCase();
        const matchesSearch =
          entry.sku.toLowerCase().includes(q) ||
          (entry.vendorSku || '').toLowerCase().includes(q) ||
          entry.name.toLowerCase().includes(q) ||
          entry.category.toLowerCase().includes(q) ||
          catDisplay.includes(q) ||
          entry.vendor.toLowerCase().includes(q);
        if (!matchesSearch) return;
      }

      if (dayNightTierFilter === 'day_only' && entry.dayUnits <= 0) return;
      if (dayNightTierFilter === 'night_only' && entry.nightUnits <= 0) return;
      if (dayNightTierFilter === 'both' && (entry.dayUnits <= 0 || entry.nightUnits <= 0)) return;

      const dayProfit = entry.dayRevenue - entry.dayCost;
      const nightProfit = entry.nightRevenue - entry.nightCost;
      const totalUnits = entry.dayUnits + entry.nightUnits;
      const totalRevenue = entry.dayRevenue + entry.nightRevenue;
      const totalProfit = dayProfit + nightProfit;

      const daySharePct =
        totalRevenue > 0
          ? (entry.dayRevenue / totalRevenue) * 100
          : totalUnits > 0
          ? (entry.dayUnits / totalUnits) * 100
          : 0;
      const nightSharePct =
        totalRevenue > 0
          ? (entry.nightRevenue / totalRevenue) * 100
          : totalUnits > 0
          ? (entry.nightUnits / totalUnits) * 100
          : 0;

      sumDayUnits += entry.dayUnits;
      sumDayRev += entry.dayRevenue;
      sumDayProfit += dayProfit;
      if (entry.dayUnits > 0) sumDaySkus += 1;

      sumNightUnits += entry.nightUnits;
      sumNightRev += entry.nightRevenue;
      sumNightProfit += nightProfit;
      if (entry.nightUnits > 0) sumNightSkus += 1;

      filteredList.push({
        rank: 0,
        sku: entry.sku,
        vendorSku: entry.vendorSku,
        name: entry.name,
        category: entry.category,
        vendor: entry.vendor === 'Unassigned' ? '' : entry.vendor,
        catalogItem: entry.catalogItem,
        dayPrice: entry.dayPrice,
        nightPrice: entry.nightPrice,
        dayUnits: entry.dayUnits,
        dayRevenue: entry.dayRevenue,
        dayProfit,
        nightUnits: entry.nightUnits,
        nightRevenue: entry.nightRevenue,
        nightProfit,
        totalUnits,
        totalRevenue,
        totalProfit,
        daySharePct,
        nightSharePct,
      });
    });

    filteredList.sort((a, b) => {
      switch (dayNightSortBy) {
        case 'total_units':
          return b.totalUnits - a.totalUnits || b.totalRevenue - a.totalRevenue;
        case 'day_revenue':
          return b.dayRevenue - a.dayRevenue || b.dayUnits - a.dayUnits;
        case 'day_units':
          return b.dayUnits - a.dayUnits || b.dayRevenue - a.dayRevenue;
        case 'night_revenue':
          return b.nightRevenue - a.nightRevenue || b.nightUnits - a.nightUnits;
        case 'night_units':
          return b.nightUnits - a.nightUnits || b.nightRevenue - a.nightRevenue;
        case 'total_profit':
          return b.totalProfit - a.totalProfit || b.totalRevenue - a.totalRevenue;
        case 'total_revenue':
        default:
          return b.totalRevenue - a.totalRevenue || b.totalUnits - a.totalUnits;
      }
    });

    const ranked = filteredList.map((r, idx) => ({ ...r, rank: idx + 1 }));
    const grandUnits = sumDayUnits + sumNightUnits;
    const grandRev = sumDayRev + sumNightRev;
    const grandProfit = sumDayProfit + sumNightProfit;

    return {
      rows: ranked,
      summary: {
        dayUnits: sumDayUnits,
        dayRevenue: sumDayRev,
        dayProfit: sumDayProfit,
        dayMarginPct: sumDayRev > 0 ? (sumDayProfit / sumDayRev) * 100 : 0,
        daySharePct:
          grandRev > 0
            ? (sumDayRev / grandRev) * 100
            : grandUnits > 0
            ? (sumDayUnits / grandUnits) * 100
            : 0,
        daySkuCount: sumDaySkus,
        nightUnits: sumNightUnits,
        nightRevenue: sumNightRev,
        nightProfit: sumNightProfit,
        nightMarginPct: sumNightRev > 0 ? (sumNightProfit / sumNightRev) * 100 : 0,
        nightSharePct:
          grandRev > 0
            ? (sumNightRev / grandRev) * 100
            : grandUnits > 0
            ? (sumNightUnits / grandUnits) * 100
            : 0,
        nightSkuCount: sumNightSkus,
        totalUnits: grandUnits,
        totalRevenue: grandRev,
        totalProfit: grandProfit,
        totalMarginPct: grandRev > 0 ? (grandProfit / grandRev) * 100 : 0,
        totalSkuCount: ranked.length,
      },
    };
  }, [
    activeTab,
    salesSubView,
    periodSalesRecords,
    barcodeMatcher,
    topSellersCategory,
    topSellersVendor,
    abcFilter,
    abcMap,
    topSellersSearch,
    dayNightTierFilter,
    dayNightSortBy,
  ]);

  const handleExportDayNightCsv = () => {
    if (dayNightAnalysis.rows.length === 0) return;
    soundFx.playCountConfirmed();
    const headers = [
      'Rank',
      'SKU / Barcode',
      'Vendor SKU',
      'Product Name',
      'Category',
      'Vendor',
      'Day Unit Price ($)',
      'Night Unit Price ($)',
      'Day Units Sold',
      'Day Revenue ($)',
      'Day Profit ($)',
      'Night Units Sold',
      'Night Revenue ($)',
      'Night Profit ($)',
      'Total Units Sold',
      'Total Revenue ($)',
      'Total Profit ($)',
      'Day Revenue Share (%)',
      'Night Revenue Share (%)',
    ];
    const rows = dayNightAnalysis.rows.map((r) => [
      r.rank,
      `"${r.sku.replace(/"/g, '""')}"`,
      `"${(r.vendorSku || '').replace(/"/g, '""')}"`,
      `"${r.name.replace(/"/g, '""')}"`,
      `"${formatCategoryDisplay(r.category).replace(/"/g, '""')}"`,
      `"${(r.vendor || '').replace(/"/g, '""')}"`,
      r.dayPrice !== undefined ? r.dayPrice.toFixed(2) : '',
      r.nightPrice !== undefined ? r.nightPrice.toFixed(2) : '',
      r.dayUnits,
      r.dayRevenue.toFixed(2),
      r.dayProfit.toFixed(2),
      r.nightUnits,
      r.nightRevenue.toFixed(2),
      r.nightProfit.toFixed(2),
      r.totalUnits,
      r.totalRevenue.toFixed(2),
      r.totalProfit.toFixed(2),
      r.daySharePct.toFixed(1),
      r.nightSharePct.toFixed(1),
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadCsvFile(csv, `${getEffectiveBrandPrefix()}_Day_Night_Sales_${dateStr}.csv`);
    showExportToast('Exported Day & Night Sales CSV.');
  };

  const buildDayNightPdfPayload = () => {
    const tierFilterLabels: Record<DayNightTierFilter, string> = {
      all: 'All Day & Night Sales',
      day_only: 'Day Sales Only (CUST_NUM = 6)',
      night_only: 'Night Sales Only (CUST_NUM Blank / 7)',
      both: 'Items Sold in Both Day & Night',
    };
    const sortByLabels: Record<DayNightSortBy, string> = {
      total_revenue: 'Total Revenue',
      total_units: 'Total Units',
      day_revenue: 'Day Revenue',
      day_units: 'Day Units',
      night_revenue: 'Night Revenue',
      night_units: 'Night Units',
      total_profit: 'Total Profit',
    };
    return {
      periodLabel: activePeriodLabel,
      categoryFilter:
        topSellersCategory === 'ALL' ? 'ALL' : formatCategoryDisplay(topSellersCategory),
      vendorFilter: topSellersVendor,
      tierFilterLabel: tierFilterLabels[dayNightTierFilter],
      sortByLabel: sortByLabels[dayNightSortBy],
      dayUnits: dayNightAnalysis.summary.dayUnits,
      dayRevenue: dayNightAnalysis.summary.dayRevenue,
      dayProfit: dayNightAnalysis.summary.dayProfit,
      dayMarginPct: dayNightAnalysis.summary.dayMarginPct,
      daySharePct: dayNightAnalysis.summary.daySharePct,
      nightUnits: dayNightAnalysis.summary.nightUnits,
      nightRevenue: dayNightAnalysis.summary.nightRevenue,
      nightProfit: dayNightAnalysis.summary.nightProfit,
      nightMarginPct: dayNightAnalysis.summary.nightMarginPct,
      nightSharePct: dayNightAnalysis.summary.nightSharePct,
      totalUnits: dayNightAnalysis.summary.totalUnits,
      totalRevenue: dayNightAnalysis.summary.totalRevenue,
      totalProfit: dayNightAnalysis.summary.totalProfit,
      rows: dayNightAnalysis.rows.map((r) => ({
        ...r,
        category: formatCategoryDisplay(r.category),
      })),
    };
  };

  const handleExportDayNightPdf = () => {
    if (dayNightAnalysis.rows.length === 0) return;
    soundFx.playCountConfirmed();
    const filename = exportDayNightSalesPdf(buildDayNightPdfPayload());
    showExportToast(`Exported ${filename}`);
  };

  const handleShareDayNightPdf = async () => {
    if (dayNightAnalysis.rows.length === 0) return;
    soundFx.playKeyClick();
    await shareDayNightSalesPdf(buildDayNightPdfPayload());
  };

  const salesSubViewTitleMap: Record<SalesReportSubView, string> = {
    hub: 'Sales Report',
    overview: 'Overview & Imports',
    day_night: 'Day & Night Sales',
    item_types: 'Sales by Item Type',
    vendors: 'Sales by Vendor',
    trends: 'Trends & Breakdown',
    top_sellers: 'Top Selling Items',
    transactions: 'Transaction Log',
    forecast: 'Sales Forecasting',
  };

  const [deadStockFlags, setDeadStockFlags] = useState<Record<string, DeadStockDisposition>>(
    () => (initialTab === 'dead_stock' ? loadDeadStockFlags() : {})
  );

  useEffect(() => {
    if (activeTab === 'dead_stock') {
      setDeadStockFlags(loadDeadStockFlags());
    }
  }, [activeTab]);

  const handleUpdateDeadStockFlag = (
    sku: string,
    nextDisposition: DeadStockDisposition
  ) => {
    const key = sku.trim().toLowerCase();
    setDeadStockFlags((prev) => {
      const next = { ...prev };
      if (nextDisposition === 'none') {
        delete next[key];
      } else {
        next[key] = nextDisposition;
      }
      saveDeadStockFlags(next);
      return next;
    });
  };

  const deadStockSummaryCount = useMemo<number | null>(() => {
    if (activeTab !== 'dead_stock') return null;
    const rows = analyzeDeadAndSlowStock(
      reportSession.items,
      salesRecords,
      30,
      deadStockFlags
    );
    return rows.filter((r) => r.isLowStock).length;
  }, [activeTab, reportSession.items, salesRecords, deadStockFlags]);

  const [healthInitialSegment, setHealthInitialSegment] =
    useState<HealthSegmentFilter>('all');

  const inventoryHealthSummary = useMemo(
    () => computeInventoryHealth(reportSession.items, salesRecords, 30),
    [reportSession.items, salesRecords]
  );

  // Cost Changes Report State & Computation
  const [costChangeTick, setCostChangeTick] = useState<number>(0);
  const [costChangeDirectionFilter, setCostChangeDirectionFilter] = useState<'all' | 'up' | 'down'>(
    'all'
  );
  const [costChangeCategoryFilter, setCostChangeCategoryFilter] = useState<string>('ALL');
  const [costChangeVendorFilter, setCostChangeVendorFilter] = useState<string>('ALL');
  const [costChangeSortBy, setCostChangeSortBy] = useState<
    'recent' | 'biggest_increase' | 'biggest_decrease' | 'pct_change' | 'name'
  >('recent');
  const [costChangeSearch, setCostChangeSearch] = useState<string>('');
  const [isCostChangeSearchFocused, setIsCostChangeSearchFocused] = useState<boolean>(false);
  const [confirmClearCostChanges, setConfirmClearCostChanges] = useState<boolean>(false);

  useEffect(() => {
    const unsub = onProductCostChangesUpdated(() => {
      setCostChangeTick((t) => t + 1);
    });
    const handleCatalogPrices = () => setCostChangeTick((t) => t + 1);
    window.addEventListener('scancount_catalog_prices_updated', handleCatalogPrices);
    return () => {
      unsub();
      window.removeEventListener('scancount_catalog_prices_updated', handleCatalogPrices);
    };
  }, []);

  const allCostChanges = useMemo(
    () => getEffectiveProductCostChanges(reportSession.items, salesRecords),
    [reportSession.items, salesRecords, costChangeTick]
  );

  const catalogItemBySkuMap = useMemo(() => {
    const map = new Map<string, InventoryItem>();
    for (const item of reportSession.items) {
      if (item.sku) {
        map.set(item.sku.trim().toLowerCase(), item);
      }
    }
    return map;
  }, [reportSession.items]);

  const costChangesSummary = useMemo(() => {
    let upCount = 0;
    let downCount = 0;
    let totalUpDiff = 0;
    let totalDownDiff = 0;
    let netOnHandImpact = 0;

    for (const rec of allCostChanges) {
      const catItem = catalogItemBySkuMap.get((rec.sku || '').trim().toLowerCase());
      const onHand = catItem
        ? catItem.countedQty > 0
          ? catItem.countedQty
          : Math.max(0, catItem.expectedQty)
        : 0;
      netOnHandImpact += rec.costDiff * onHand;

      if (rec.direction === 'up') {
        upCount++;
        totalUpDiff += rec.costDiff;
      } else {
        downCount++;
        totalDownDiff += Math.abs(rec.costDiff);
      }
    }

    return {
      totalCount: allCostChanges.length,
      upCount,
      downCount,
      avgUpDiff: upCount > 0 ? totalUpDiff / upCount : 0,
      avgDownDiff: downCount > 0 ? totalDownDiff / downCount : 0,
      netOnHandImpact,
    };
  }, [allCostChanges, catalogItemBySkuMap]);

  const costChangeCategories = useMemo(() => {
    const set = new Set<string>();
    for (const rec of allCostChanges) {
      const cat = formatCategoryDisplay(rec.category) || 'Uncategorized';
      set.add(cat);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allCostChanges]);

  const costChangeVendors = useMemo(() => {
    const managed = loadManagedVendors();
    const set = new Set<string>();
    for (const rec of allCostChanges) {
      const ven =
        (rec.vendor ? resolveVendorDisplayName(rec.vendor, managed) || rec.vendor : '') ||
        'Unassigned Vendor';
      set.add(ven);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allCostChanges]);

  const filteredCostChanges = useMemo(() => {
    const managed = loadManagedVendors();
    const q = costChangeSearch.trim().toLowerCase();

    const filtered = allCostChanges.filter((rec) => {
      if (costChangeDirectionFilter !== 'all' && rec.direction !== costChangeDirectionFilter) {
        return false;
      }
      if (costChangeCategoryFilter !== 'ALL') {
        const cat = formatCategoryDisplay(rec.category) || 'Uncategorized';
        if (cat !== costChangeCategoryFilter) return false;
      }
      if (costChangeVendorFilter !== 'ALL') {
        const ven =
          (rec.vendor ? resolveVendorDisplayName(rec.vendor, managed) || rec.vendor : '') ||
          'Unassigned Vendor';
        if (ven !== costChangeVendorFilter) return false;
      }
      if (q) {
        const matchSku = (rec.sku || '').toLowerCase().includes(q);
        const matchVendorSku = (rec.vendorSku || '').toLowerCase().includes(q);
        const matchName = (rec.productName || '').toLowerCase().includes(q);
        const matchVendor = (rec.vendor || '').toLowerCase().includes(q);
        const matchCategory = (rec.category || '').toLowerCase().includes(q);
        const matchSource = (rec.source || '').toLowerCase().includes(q);
        if (
          !matchSku &&
          !matchVendorSku &&
          !matchName &&
          !matchVendor &&
          !matchCategory &&
          !matchSource
        ) {
          return false;
        }
      }
      return true;
    });

    return filtered.sort((a, b) => {
      if (costChangeSortBy === 'biggest_increase') {
        return b.costDiff - a.costDiff;
      }
      if (costChangeSortBy === 'biggest_decrease') {
        return a.costDiff - b.costDiff;
      }
      if (costChangeSortBy === 'pct_change') {
        return Math.abs(b.pctChange) - Math.abs(a.pctChange);
      }
      if (costChangeSortBy === 'name') {
        return (a.productName || '').localeCompare(b.productName || '');
      }
      const timeCmp = (b.changedAt || '').localeCompare(a.changedAt || '');
      if (timeCmp !== 0) return timeCmp;
      return Math.abs(b.costDiff) - Math.abs(a.costDiff);
    });
  }, [
    allCostChanges,
    costChangeDirectionFilter,
    costChangeCategoryFilter,
    costChangeVendorFilter,
    costChangeSortBy,
    costChangeSearch,
  ]);

  const handleExportCostChangesCsv = () => {
    soundFx.playKeyClick();
    const headers = [
      'SKU',
      'Vendor SKU',
      'Product Name',
      'Size',
      'Category',
      'Vendor',
      'Previous Cost',
      'New Cost',
      'Cost Change ($)',
      'Cost Change (%)',
      'Direction',
      'Day Price',
      'Night Price',
      'Source',
      'Date Changed',
    ];
    const escapeCell = (val: string | number | undefined) => {
      const str = val === undefined || val === null ? '' : String(val);
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };
    const rows = filteredCostChanges.map((rec) =>
      [
        rec.sku,
        rec.vendorSku || '',
        toTitleCase(rec.productName || ''),
        rec.size || '',
        formatCategoryDisplay(rec.category) || '',
        rec.vendor || '',
        rec.previousCost.toFixed(2),
        rec.newCost.toFixed(2),
        (rec.costDiff > 0 ? '+' : '') + rec.costDiff.toFixed(2),
        (rec.pctChange > 0 ? '+' : '') + rec.pctChange.toFixed(2) + '%',
        rec.direction === 'up' ? 'UP' : 'DOWN',
        rec.dayPrice && rec.dayPrice > 0 ? rec.dayPrice.toFixed(2) : '',
        rec.sellingPrice && rec.sellingPrice > 0 ? rec.sellingPrice.toFixed(2) : '',
        rec.source || '',
        rec.changedAt ? new Date(rec.changedAt).toLocaleString() : '',
      ]
        .map(escapeCell)
        .join(',')
    );
    const csvContent = [headers.join(','), ...rows].join('\n');
    const dateSlug = new Date().toISOString().slice(0, 10);
    downloadCsvFile(csvContent, `${getEffectiveBrandPrefix()}_Cost_Changes_${dateSlug}.csv`);
  };

  const handleExportCostChangesPdf = () => {
    soundFx.playKeyClick();
    const filterLabel =
      costChangeDirectionFilter === 'up'
        ? 'Cost Increased (Up ▲)'
        : costChangeDirectionFilter === 'down'
        ? 'Cost Decreased (Down ▼)'
        : 'All Cost Changes';
    exportProductCostChangesPdf({
      filterLabel,
      totalChangedCount: filteredCostChanges.length,
      upCount: filteredCostChanges.filter((r) => r.direction === 'up').length,
      downCount: filteredCostChanges.filter((r) => r.direction === 'down').length,
      rows: filteredCostChanges,
    });
  };

  const reportTitleMap: Record<ReportTab, string> = {
    hub: 'Reports',
    valuation: 'Inventory Valuation',
    discrepancies: 'Discrepancy & Variance',
    history: 'Scan History',
    categories: 'Category & Location Totals',
    top_sellers: salesSubViewTitleMap[salesSubView],
    beverage_lots: 'Beverage Lots & Expiration',
    dead_stock: 'Dead & Slow-Moving Stock',
    inventory_health: 'Inventory Health',
    cost_changes: 'Product Cost Changes',
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Standardized Top Bar */}
      <AppTopBar
        title={reportTitleMap[activeTab]}
        companyLogo={companyLogo}
        onBack={() => {
          soundFx.playKeyClick();
          if (activeTab === 'top_sellers' && salesSubView !== 'hub') {
            setSalesSubView('hub');
          } else if (activeTab !== 'hub') {
            setActiveTab('hub');
          } else {
            onBack();
          }
        }}
      />

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 pt-3.5 sm:pt-6 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-8 space-y-5 sm:space-y-6 overflow-x-clip">
        {activeTab === 'hub' && (
          <>
            {/* Reports Hub: 2-Column Square Button Grid matching Main Screen */}
            <div className="w-full flex flex-col items-center pt-1">
              <div className="grid grid-cols-2 gap-3.5 sm:gap-4 w-full max-w-[360px] sm:max-w-[400px]">
                {/* 1. Sales Report */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setSalesSubView('hub');
                    setActiveTab('top_sellers');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <TrendingUp className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Sales Report</span>
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    {periodTotalsSummary.allUnits.toLocaleString()} Sold
                  </span>
                </button>

                {/* 2. Inventory Valuation */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setActiveTab('valuation');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <DollarSign className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Inventory Valuation</span>
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    $
                    {totalCountedVal >= 100_000
                      ? `${(totalCountedVal / 1000).toFixed(1)}k`
                      : totalCountedVal.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                  </span>
                </button>

                {/* 3. Discrepancy & Variance */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setActiveTab('discrepancies');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <AlertTriangle className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Discrepancy &amp; Variance</span>
                  {discrepancies > 0 && (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      {discrepancies} {discrepancies === 1 ? 'Var' : 'Vars'}
                    </span>
                  )}
                </button>

                {/* 4. Scan History */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setActiveTab('history');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <Clock className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Scan History</span>
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    {session.history.length} {session.history.length === 1 ? 'Scan' : 'Scans'}
                  </span>
                </button>

                {/* 5. Category & Location Totals */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setActiveTab('categories');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <FolderKanban className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Category &amp; Location Totals</span>
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    {uniqueCategoryCount} {uniqueCategoryCount === 1 ? 'Cat' : 'Cats'}
                  </span>
                </button>

                {/* 6. Beverage Lots & Expiration */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setActiveTab('beverage_lots');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <CalendarClock className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Beverage Lots &amp; Expiration</span>
                  {beverageLotSummary.actionNeededCount > 0 ? (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      {beverageLotSummary.actionNeededCount}{' '}
                      {beverageLotSummary.actionNeededCount === 1 ? 'Alert' : 'Alerts'}
                    </span>
                  ) : (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      {beverageLotSummary.totalLots}{' '}
                      {beverageLotSummary.totalLots === 1 ? 'Lot' : 'Lots'}
                    </span>
                  )}
                </button>

                {/* 7. Dead & Slow-Moving Stock */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setActiveTab('dead_stock');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <TrendingDown className="w-7 h-7 sm:w-8 sm:h-8 text-amber-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Dead &amp; Slow Stock</span>
                  {deadStockSummaryCount === null ? (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      30d+ Audit
                    </span>
                  ) : deadStockSummaryCount > 0 ? (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      {deadStockSummaryCount} {deadStockSummaryCount === 1 ? 'SKU' : 'SKUs'}
                    </span>
                  ) : (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      0 SKUs
                    </span>
                  )}
                </button>

                {/* 8. Inventory Health */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setHealthInitialSegment('all');
                    setActiveTab('inventory_health');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <Gauge className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Inventory Health</span>
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    Score {inventoryHealthSummary.healthScore}/100
                  </span>
                </button>

                {/* 9. Product Cost Changes */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setActiveTab('cost_changes');
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <ArrowUpDown className="w-7 h-7 sm:w-8 sm:h-8 text-amber-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Cost Changes</span>
                  {costChangesSummary.totalCount > 0 ? (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      {costChangesSummary.upCount}▲ {costChangesSummary.downCount}▼
                    </span>
                  ) : (
                    <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                      Up / Down
                    </span>
                  )}
                </button>

                {/* 10. Export Reports */}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onOpenExport();
                  }}
                  className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                >
                  <Cloud className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                  <span>Export Reports</span>
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    CSV · PDF
                  </span>
                </button>
              </div>
            </div>
          </>
        )}

        {activeTab === 'inventory_health' && (
          <InventoryHealthDashboard
            key={healthInitialSegment}
            items={reportSession.items}
            salesRecords={salesRecords}
            initialSegment={healthInitialSegment}
            onOpenCountScreen={onOpenCountScreen}
            onEditProductModal={onEditProductModal}
            onOpenScanToOrder={onOpenScanToOrder}
          />
        )}

        {activeTab === 'dead_stock' && (
          <DeadStockReportView
            items={reportSession.items}
            salesRecords={salesRecords}
            deadStockFlags={deadStockFlags}
            onUpdateDeadStockFlag={handleUpdateDeadStockFlag}
            onEditProductModal={onEditProductModal}
          />
        )}

        {/* Report Tab Content */}
        {activeTab === 'categories' && (
          <Dashboard
            session={reportSession}
            onOpenCountScreen={onOpenCountScreen}
            onEditProduct={(item) => onEditProductModal(item)}
            onUpdateSession={onUpdateSession}
          />
        )}

        {activeTab === 'discrepancies' && (
          <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
            <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                    <span>Discrepancy &amp; Variance Report</span>
                  </h3>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-extrabold uppercase border ${
                      isPosted
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    }`}
                  >
                    {postingStatusLabel}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  {isPosted
                    ? 'Finalized discrepancies noted when this count was posted into stock quantities'
                    : 'Items where physical counted quantity differs from expected book quantity (Not Posted)'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportDiscrepanciesCsv}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Export Variance CSV</span>
                </button>
              </div>
            </div>

            <div className="sticky top-0 z-20 p-4 border-b border-slate-800 bg-slate-950/95 backdrop-blur-md flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shadow-md">
                <div className="flex items-center gap-1.5 flex-1 max-w-md">
                  <div className="relative flex-1">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="text"
                      value={varianceSearch}
                      onFocus={() => {
                        setIsVarianceSearchFocused(true);
                      }}
                      onBlur={() => {
                        setTimeout(() => setIsVarianceSearchFocused(false), 150);
                      }}
                      onChange={(e) => {
                        setVarianceSearch(e.target.value);
                        if (window.scrollY > 0) {
                          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
                        }
                      }}
                      placeholder="Search variances by SKU, Name, Category, Location..."
                      className="w-full pl-10 pr-14 py-2 bg-slate-900 border border-slate-700/80 rounded-xl text-base sm:text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    {varianceSearch && (
                      <button
                        type="button"
                        onClick={() => setVarianceSearch('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <ScannerKeyboardButton
                    label="Search Inventory Variances"
                    placeholder="Search variances by SKU, Name, Category, Location..."
                    value={varianceSearch}
                    onChange={setVarianceSearch}
                  />
                </div>

              <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                <div className="relative flex items-center flex-1 sm:flex-initial">
                  <select
                    value={varianceFilter}
                    onChange={(e) => {
                      soundFx.playKeyClick();
                      setVarianceFilter(
                        e.target.value as 'all_variances' | 'over' | 'under' | 'uncounted'
                      );
                    }}
                    aria-label="Filter by Variance Type"
                    className="w-full sm:w-auto appearance-none pl-3 pr-8 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer bg-slate-900 text-white border border-slate-700/80 focus:outline-none focus:border-amber-400"
                  >
                    <option value="all_variances" className="bg-slate-900 text-white">
                      All Variances ({discrepancies})
                    </option>
                    <option value="over" className="bg-slate-900 text-white">
                      Over (+{overItems})
                    </option>
                    <option value="under" className="bg-slate-900 text-white">
                      Under (-{underItems})
                    </option>
                    <option value="uncounted" className="bg-slate-900 text-white">
                      Uncounted ({uncountedItems})
                    </option>
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" />
                </div>

                <div className="relative flex items-center shrink-0">
                  <select
                    value={abcFilter}
                    onChange={(e) => {
                      soundFx.playKeyClick();
                      setAbcFilter(e.target.value as AbcFilterTier);
                    }}
                    aria-label="Filter by ABC Classification Tier"
                    className={`appearance-none pl-3 pr-7 py-1.5 rounded-xl text-xs font-mono font-bold whitespace-nowrap transition-colors cursor-pointer border focus:outline-none ${
                      abcFilter !== 'ALL'
                        ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                        : 'bg-slate-900 text-slate-300 hover:text-white border-slate-700/80'
                    }`}
                  >
                    <option value="ALL" className="bg-slate-900 text-white">
                      All ABC Tiers
                    </option>
                    <option value="A" className="bg-slate-900 text-white">
                      Class A (Top 80%)
                    </option>
                    <option value="B" className="bg-slate-900 text-white">
                      Class B (15%)
                    </option>
                    <option value="C" className="bg-slate-900 text-white">
                      Class C (5%)
                    </option>
                  </select>
                  <ChevronDown
                    className={`w-3.5 h-3.5 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 ${
                      abcFilter !== 'ALL' ? 'text-slate-950' : 'text-slate-400'
                    }`}
                  />
                </div>
              </div>
            </div>

            {discrepancyItems.length === 0 ? (
              <div className="py-14 px-4 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
                <p className="text-sm font-bold text-white">No Matching Discrepancies</p>
                <p className="text-xs text-slate-400 max-w-sm mx-auto">
                  All items match their expected quantities for the selected filter.
                </p>
              </div>
            ) : (
              <div>
                {/* Counted Totals by Location & Grand Total Summary Strip */}
                {(() => {
                  const locSummary = buildCountedLocationRollups(discrepancyItems);
                  return (
                    <div className="px-4 sm:px-5 py-3 bg-slate-950/60 border-b border-slate-800 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                        <span className="text-slate-400 uppercase font-bold flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>Counted Totals by Location &amp; Grand Total</span>
                        </span>
                        <span className="text-amber-400 font-extrabold">
                          Grand Total: {locSummary.grandTotal.countedUnits.toLocaleString()} counted /{' '}
                          {locSummary.grandTotal.expectedUnits.toLocaleString()} expected
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {locSummary.rollups.map((loc) => (
                          <span
                            key={loc.location}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono text-slate-300"
                          >
                            <span>{loc.location}:</span>
                            <strong className="text-emerald-400">
                              {loc.countedUnits.toLocaleString()}
                            </strong>
                            <span className="text-[10px] text-slate-500">
                              ({loc.skuCount} {loc.skuCount === 1 ? 'SKU' : 'SKUs'})
                            </span>
                          </span>
                        ))}
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-xs font-mono font-extrabold text-amber-300">
                          <span>Grand Total:</span>
                          <strong className="text-white">
                            {locSummary.grandTotal.countedUnits.toLocaleString()}
                          </strong>
                        </span>
                      </div>
                    </div>
                  );
                })()}

                <div className="divide-y divide-slate-800/80">
                  {discrepancyItems.map((item) => {
                    const diff = item.countedQty - item.expectedQty;
                    const valDiff = diff * (item.cost || 0);
                    const itemAbc = getItemAbcAnalysis(item, abcMap).abcClass;
                    const locEntries = getItemCountedLocationEntries(item);
                    return (
                      <div
                        key={item.id}
                        onClick={() => onEditProductModal(item)}
                        className="p-3.5 sm:p-4 hover:bg-slate-800/40 transition-colors cursor-pointer space-y-2.5 min-w-0 w-full"
                      >
                        {/* Top Row: SKU & Class Badge on left, Recount button on right */}
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                            <span className="font-mono text-xs font-bold text-amber-400 break-all">
                              {item.sku}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold border shrink-0 ${getAbcBadgeClasses(
                                itemAbc
                              )}`}
                            >
                              Class {itemAbc}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase shrink-0 ${
                                isPosted
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                              }`}
                            >
                              {postingStatusLabel}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenCountScreen(item);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Scan className="w-3 h-3" />
                            <span>Recount</span>
                          </button>
                        </div>

                        {/* Product Name & Category / Locations (each location on its own line + Grand Total) */}
                        <div className="space-y-1.5 min-w-0">
                          <div className="text-sm font-bold text-white leading-snug break-words">
                            {toTitleCase(item.name)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {item.category || 'Uncategorized'}
                          </div>
                          <div className="flex flex-col items-start gap-1">
                            {locEntries.map((entry) => (
                              <div
                                key={entry.location}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-emerald-300 font-mono text-[10px]"
                              >
                                <MapPin className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                                <span>{entry.location}:</span>
                                <strong className="text-white">{entry.qty}</strong>
                              </div>
                            ))}
                            <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[10px] font-bold">
                              <span>Grand Total:</span>
                              <strong className="text-white">{item.countedQty}</strong>
                            </div>
                          </div>
                        </div>

                        {/* 4-Column Variance Metrics Strip (No horizontal scroll) */}
                        <div className="grid grid-cols-4 gap-1.5 sm:gap-2 pt-1">
                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Expected
                            </span>
                            <span className="font-mono text-xs sm:text-sm font-bold text-slate-200 tabular-nums">
                              {item.expectedQty}
                            </span>
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Counted
                            </span>
                            <span className="font-mono text-xs sm:text-sm font-bold text-white tabular-nums">
                              {item.countedQty}
                            </span>
                          </div>

                          <div
                            className={`rounded-xl px-2.5 py-1.5 border min-w-0 ${
                              diff > 0
                                ? 'bg-blue-500/10 border-blue-500/30'
                                : diff < 0
                                ? 'bg-rose-500/10 border-rose-500/30'
                                : 'bg-slate-950/90 border-slate-800'
                            }`}
                          >
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Variance
                            </span>
                            <span
                              className={`font-mono text-xs sm:text-sm font-extrabold tabular-nums ${
                                diff > 0
                                  ? 'text-blue-400'
                                  : diff < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-400'
                              }`}
                            >
                              {diff > 0 ? `+${diff}` : diff}
                            </span>
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Value Diff
                            </span>
                            <span
                              className={`font-mono text-xs sm:text-sm font-bold tabular-nums block truncate ${
                                valDiff > 0
                                  ? 'text-blue-400'
                                  : valDiff < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-500'
                              }`}
                            >
                              {valDiff >= 0 ? '+' : '-'}${Math.abs(valDiff).toFixed(2)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Grand Total Footer Summary (No horizontal scroll) */}
                {(() => {
                  const totExp = discrepancyItems.reduce((s, i) => s + i.expectedQty, 0);
                  const totCnt = discrepancyItems.reduce((s, i) => s + i.countedQty, 0);
                  const totDiff = totCnt - totExp;
                  const totValDiff = discrepancyItems.reduce(
                    (s, i) => s + (i.countedQty - i.expectedQty) * (i.cost || 0),
                    0
                  );
                  return (
                    <div className="bg-slate-950 border-t-2 border-slate-800 p-3.5 sm:p-4 space-y-2">
                      <div className="text-xs font-mono font-extrabold text-amber-400 uppercase">
                        Grand Total ({discrepancyItems.length}{' '}
                        {discrepancyItems.length === 1 ? 'Item' : 'Items'})
                      </div>
                      <div className="grid grid-cols-4 gap-1.5 sm:gap-2 font-mono">
                        <div className="bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                          <span className="block text-[10px] uppercase text-slate-400 truncate">
                            Expected
                          </span>
                          <span className="text-xs sm:text-sm font-extrabold text-slate-200 tabular-nums">
                            {totExp.toLocaleString()}
                          </span>
                        </div>
                        <div className="bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                          <span className="block text-[10px] uppercase text-slate-400 truncate">
                            Counted
                          </span>
                          <span className="text-xs sm:text-sm font-extrabold text-amber-400 tabular-nums">
                            {totCnt.toLocaleString()}
                          </span>
                        </div>
                        <div className="bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                          <span className="block text-[10px] uppercase text-slate-400 truncate">
                            Variance
                          </span>
                          <span
                            className={`text-xs sm:text-sm font-extrabold tabular-nums ${
                              totDiff > 0
                                ? 'text-blue-400'
                                : totDiff < 0
                                ? 'text-rose-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {totDiff > 0 ? `+${totDiff.toLocaleString()}` : totDiff.toLocaleString()}
                          </span>
                        </div>
                        <div className="bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                          <span className="block text-[10px] uppercase text-slate-400 truncate">
                            Value Diff
                          </span>
                          <span
                            className={`text-xs sm:text-sm font-extrabold tabular-nums block truncate ${
                              totValDiff > 0
                                ? 'text-blue-400'
                                : totValDiff < 0
                                ? 'text-rose-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {totValDiff >= 0 ? '+' : '-'}${Math.abs(totValDiff).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        )}

        {activeTab === 'valuation' && (
          <div className="space-y-4">
            {/* Top Valuation Summary & ABC Pareto Card */}
            <div className="bg-slate-900 border border-slate-700 rounded-3xl overflow-hidden shadow-xl">
              <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Valuation &amp; Cost Summary by Category</span>
                  </h3>
                  <p className="text-xs text-slate-300 mt-0.5">
                    Financial book value vs physical counted stock valuation across departments
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleExportValuationCsv}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer self-start sm:self-auto shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Export Valuation CSV</span>
                </button>
              </div>

              {/* ABC Pareto Inventory Analysis Breakdown inside Valuation */}
              <div className="p-4 sm:p-5 bg-slate-950/40 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <h4 className="text-xs font-mono uppercase tracking-wider font-extrabold text-amber-400">
                      ABC Pareto Inventory Classification (80% A / 15% B / 5% C)
                    </h4>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      Ranked by{' '}
                      {abcSummary.hasSalesData
                        ? 'Sales Revenue with On-Hand Inventory Value fallback'
                        : 'On-Hand Inventory Value'}
                    </p>
                  </div>
                  <span className="text-xs font-mono font-bold text-slate-200 tabular-nums">
                    Total Tracked Value: $
                    {abcSummary.totalMetricValue.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        tier: 'A' as const,
                        title: 'Class A · Top 80% Value',
                        subtitle: 'High-priority revenue & value drivers',
                        border: 'border-emerald-500/35 bg-emerald-500/[0.06]',
                        text: 'text-emerald-400',
                      },
                      {
                        tier: 'B' as const,
                        title: 'Class B · Middle 15% Value',
                        subtitle: 'Steady mid-tier performers (80%–95%)',
                        border: 'border-amber-500/35 bg-amber-500/[0.06]',
                        text: 'text-amber-400',
                      },
                      {
                        tier: 'C' as const,
                        title: 'Class C · Bottom 5% Value',
                        subtitle: 'Low-velocity / long-tail stock (95%–100%)',
                        border: 'border-slate-700 bg-slate-900/90',
                        text: 'text-slate-300',
                      },
                    ]
                  ).map((card) => {
                    const stats = abcSummary.tiers[card.tier];
                    const tierMetricVal = stats?.metricValue ?? stats?.totalMetricValue ?? 0;
                    const tierSkuCount = stats?.skuCount ?? 0;
                    const tierSkuShare = stats?.skuSharePct ?? 0;
                    const tierValShare = stats?.valueSharePct ?? 0;
                    return (
                      <div
                        key={`val-abc-${card.tier}`}
                        className={`rounded-2xl border p-3.5 space-y-1.5 ${card.border}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-xs font-extrabold ${card.text}`}>
                            {card.title}
                          </span>
                          <span className="text-xs font-mono font-bold text-white tabular-nums">
                            {tierSkuCount} SKUs ({tierSkuShare.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="text-base font-mono font-black text-white tabular-nums">
                          $
                          {tierMetricVal.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}{' '}
                          <span className="text-xs font-normal text-slate-300">
                            ({tierValShare.toFixed(1)}% of value)
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300">{card.subtitle}</p>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Category Valuation Cards Grid (Zero Horizontal Scroll) */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {categoryValuations.map((cat) => {
                const unitDiff = cat.countedUnits - cat.expectedUnits;
                return (
                  <div
                    key={cat.category}
                    className="bg-slate-900 border border-slate-700 rounded-2xl p-4 shadow-lg flex flex-col justify-between gap-3 min-w-0"
                  >
                    {/* Card Header: Category Name + SKU Count Badge */}
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
                      <div className="flex items-center gap-2 min-w-0">
                        <FolderKanban className="w-4 h-4 text-sky-300 shrink-0" />
                        <h4 className="text-sm sm:text-base font-extrabold text-white truncate">
                          {cat.category}
                        </h4>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[11px] font-extrabold shrink-0 tabular-nums">
                        {cat.skuCount} {cat.skuCount === 1 ? 'SKU' : 'SKUs'}
                      </span>
                    </div>

                    {/* Compact 2-Column Metric Grid */}
                    <div className="grid grid-cols-2 gap-2">
                      {/* Row 1 Left: Expected Units */}
                      <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                          Expected Units
                        </span>
                        <span className="text-sm sm:text-base font-mono font-bold text-slate-200 tabular-nums block truncate mt-0.5">
                          {cat.expectedUnits.toLocaleString()}
                        </span>
                      </div>

                      {/* Row 1 Right: Counted Units */}
                      <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                          Counted Units
                        </span>
                        <span className="text-sm sm:text-base font-mono font-extrabold text-white tabular-nums block truncate mt-0.5">
                          {cat.countedUnits.toLocaleString()}
                        </span>
                      </div>

                      {/* Row 2 Left: Expected Value */}
                      <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                          Expected Value
                        </span>
                        <span className="text-sm sm:text-base font-mono font-bold text-slate-200 tabular-nums block truncate mt-0.5">
                          $
                          {cat.expectedVal.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>

                      {/* Row 2 Right: Counted Value */}
                      <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-300 block truncate">
                          Counted Value
                        </span>
                        <span className="text-sm sm:text-base font-mono font-extrabold text-emerald-400 tabular-nums block truncate mt-0.5">
                          $
                          {cat.countedVal.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>

                      {/* Row 3 Left: Unit Variance */}
                      <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                          Unit Variance
                        </span>
                        <span
                          className={`text-sm sm:text-base font-mono font-bold tabular-nums block truncate mt-0.5 ${
                            unitDiff > 0
                              ? 'text-blue-400'
                              : unitDiff < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {unitDiff > 0 ? `+${unitDiff.toLocaleString()}` : unitDiff.toLocaleString()}
                        </span>
                      </div>

                      {/* Row 3 Right: Dollar Variance */}
                      <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                          Dollar Variance
                        </span>
                        <span
                          className={`text-sm sm:text-base font-mono font-extrabold tabular-nums block truncate mt-0.5 ${
                            cat.varianceVal > 0
                              ? 'text-blue-400'
                              : cat.varianceVal < 0
                              ? 'text-rose-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {cat.varianceVal >= 0 ? '+' : '-'}$
                          {Math.abs(cat.varianceVal).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'history' && (
          <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
            <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-400" />
                  <span>Scan History &amp; Activity Log</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Chronological audit log of barcode scans and manual count adjustments in this session
                </p>
              </div>

              {session.history.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportHistoryCsv}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer self-start sm:self-auto"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Export Scan Log CSV</span>
                </button>
              )}
            </div>

            {session.history.length === 0 ? (
              <div className="py-14 px-4 text-center space-y-2">
                <Clock className="w-10 h-10 text-slate-600 mx-auto" />
                <p className="text-sm font-bold text-white">No Scan Activity Yet</p>
                <p className="text-xs text-slate-400 max-w-sm mx-auto">
                  As you scan barcodes or update product quantities, every timestamped event will appear here.
                </p>
              </div>
            ) : (
              <div>
                {(() => {
                  const countedOnly = reportItems.filter(
                    (i) => i.countedQty > 0 || Boolean(i.lastScannedAt)
                  );
                  const locSummary = buildCountedLocationRollups(countedOnly);
                  if (locSummary.rollups.length === 0) return null;
                  return (
                    <div className="px-4 sm:px-5 py-3 bg-slate-950/60 border-b border-slate-800 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                        <span className="text-slate-400 uppercase font-bold flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>Counted Totals by Location &amp; Grand Total</span>
                        </span>
                        <span className="text-amber-400 font-extrabold">
                          Grand Total: {locSummary.grandTotal.countedUnits.toLocaleString()} units
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {locSummary.rollups.map((loc) => (
                          <span
                            key={loc.location}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono text-slate-300"
                          >
                            <span>{loc.location}:</span>
                            <strong className="text-emerald-400">
                              {loc.countedUnits.toLocaleString()}
                            </strong>
                          </span>
                        ))}
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-xs font-mono font-extrabold text-amber-300">
                          <span>Grand Total:</span>
                          <strong className="text-white">
                            {locSummary.grandTotal.countedUnits.toLocaleString()}
                          </strong>
                        </span>
                      </div>
                    </div>
                  );
                })()}

                <div className="divide-y divide-slate-800/80">
                  {session.history.map((entry) => {
                    const displayLoc =
                      entry.actionType === 'finalize_counts'
                        ? entry.location || 'Session Finalized'
                        : (entry.location || '').trim() || NO_LOCATION_SCANNED_LABEL;
                    return (
                      <div
                        key={entry.id}
                        className="p-3.5 sm:p-4 hover:bg-slate-800/40 transition-colors space-y-2.5 min-w-0 w-full"
                      >
                        {/* Top Row: SKU on left, Timestamp on right */}
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <span className="font-mono text-xs font-bold text-amber-400 break-all">
                            {entry.sku}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400 shrink-0">
                            {new Date(entry.timestamp).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </span>
                        </div>

                        {/* Product Name & Location */}
                        <div className="space-y-1 min-w-0">
                          <div className="text-sm font-bold text-white leading-snug break-words">
                            {toTitleCase(entry.itemName)}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 font-mono text-[11px] text-amber-300">
                              <MapPin className="w-3 h-3 text-amber-400 shrink-0" />
                              <span className="break-words">{displayLoc}</span>
                            </span>
                          </div>
                        </div>

                        {/* 3-Column Quantity Metrics Strip (No horizontal scroll) */}
                        <div className="grid grid-cols-3 gap-1.5 sm:gap-2 pt-1">
                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Previous Qty
                            </span>
                            <span className="font-mono text-xs sm:text-sm font-bold text-slate-300 tabular-nums">
                              {entry.previousQty}
                            </span>
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              New Qty
                            </span>
                            <span className="font-mono text-xs sm:text-sm font-bold text-white tabular-nums">
                              {entry.newQty}
                            </span>
                          </div>

                          <div
                            className={`rounded-xl px-2.5 py-1.5 border min-w-0 ${
                              entry.qtyChanged > 0
                                ? 'bg-emerald-500/10 border-emerald-500/30'
                                : entry.qtyChanged < 0
                                ? 'bg-rose-500/10 border-rose-500/30'
                                : 'bg-slate-950/90 border-slate-800'
                            }`}
                          >
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Delta
                            </span>
                            <span
                              className={`font-mono text-xs sm:text-sm font-extrabold tabular-nums ${
                                entry.qtyChanged > 0
                                  ? 'text-emerald-400'
                                  : entry.qtyChanged < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-400'
                              }`}
                            >
                              {entry.qtyChanged > 0 ? `+${entry.qtyChanged}` : entry.qtyChanged}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'top_sellers' && (
          <div className="space-y-4">
            {/* Export Confirmation Toast Banner */}
            {exportToastMessage && (
              <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center justify-between gap-3 shadow-lg">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{exportToastMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setExportToastMessage(null)}
                  className="text-[11px] font-mono text-emerald-200 hover:text-white cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* ============================================================== */}
            {/* SALES REPORT HUB (2x2 Square Button Grid)                      */}
            {/* ============================================================== */}
            {salesSubView === 'hub' && (
              <div className="space-y-5">
                {/* Compact Period & Summary Banner */}
                <div className="bg-slate-900 border border-slate-700 rounded-2xl p-4 space-y-3 shadow-lg">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                        <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>Sales Report</span>
                      </h3>
                      <p className="text-xs text-slate-300 mt-0.5">
                        Period: <strong className="text-emerald-300 font-mono">{activePeriodLabel}</strong>
                      </p>
                    </div>
                    {(selectedSalesFileKey !== 'ALL' ||
                      topSellersCategory !== 'ALL' ||
                      topSellersVendor !== 'ALL' ||
                      abcFilter !== 'ALL' ||
                      topSellersSearch) && (
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setSelectedSalesFileKey('ALL');
                          setTopSellersCategory('ALL');
                          setTopSellersVendor('ALL');
                          setAbcFilter('ALL');
                          setTopSellersSearch('');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-xs font-bold cursor-pointer transition-colors"
                      >
                        Reset Active Filters
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-slate-300 block truncate">
                        SKUs Sold
                      </span>
                      <span className="text-sm sm:text-base font-mono font-extrabold text-white tabular-nums block truncate mt-0.5">
                        {filteredTopSellerRows.length.toLocaleString()}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-emerald-500/30 rounded-xl px-3 py-2 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-emerald-300 block truncate">
                        Units Sold
                      </span>
                      <span className="text-sm sm:text-base font-mono font-extrabold text-emerald-400 tabular-nums block truncate mt-0.5">
                        {topSellersTotals.units.toLocaleString()}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-amber-500/30 rounded-xl px-3 py-2 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-amber-300 block truncate">
                        Revenue
                      </span>
                      <span className="text-sm sm:text-base font-mono font-extrabold text-amber-400 tabular-nums block truncate mt-0.5">
                        ${topSellersTotals.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-sky-500/30 rounded-xl px-3 py-2 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-sky-300 block truncate">
                        Est. Profit
                      </span>
                      <span className="text-sm sm:text-base font-mono font-extrabold text-sky-400 tabular-nums block truncate mt-0.5">
                        ${topSellersTotals.profit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 2-Column Square Button Grid for the 5 Sales Report Screens */}
                <div className="w-full flex flex-col items-center pt-1">
                  <div className="grid grid-cols-2 gap-3.5 sm:gap-4 w-full max-w-[360px] sm:max-w-[400px]">
                    {/* 1. Overview & Imports */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('overview');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <FileSpreadsheet className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                      <span>Overview &amp; Imports</span>
                      <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                        {importedSalesFilesSummary.length} {importedSalesFilesSummary.length === 1 ? 'File' : 'Files'}
                      </span>
                    </button>

                    {/* 2. Day & Night Sales */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('day_night');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-amber-300/50 hover:border-amber-300 shadow-[inset_0_1px_0_0_rgba(253,230,138,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <div className="flex items-center justify-center gap-1.5 group-hover:scale-110 transition-transform">
                        <Sun className="w-6 h-6 sm:w-7 sm:h-7 text-amber-400 stroke-[2.25] shrink-0" />
                        <Moon className="w-6 h-6 sm:w-7 sm:h-7 text-sky-400 stroke-[2.25] shrink-0" />
                      </div>
                      <span>Day &amp; Night Sales</span>
                      <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                        {dayNightAnalysis.summary.dayUnits.toLocaleString()}D ·{' '}
                        {dayNightAnalysis.summary.nightUnits.toLocaleString()}N
                      </span>
                    </button>

                    {/* 2.5 Sales by Item Type */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('item_types');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-cyan-300/50 hover:border-cyan-300 shadow-[inset_0_1px_0_0_rgba(165,243,252,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <Tag className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                      <span>Sales by Item Type</span>
                      <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                        {itemTypeBreakdownRows.length}{' '}
                        {itemTypeBreakdownRows.length === 1 ? 'Type' : 'Types'}
                      </span>
                    </button>

                    {/* 2.6 Sales by Vendor */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('vendors');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-emerald-300/50 hover:border-emerald-300 shadow-[inset_0_1px_0_0_rgba(110,231,183,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <Truck className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                      <span>Sales by Vendor</span>
                      <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                        {vendorBreakdownRows.length}{' '}
                        {vendorBreakdownRows.length === 1 ? 'Vendor' : 'Vendors'}
                      </span>
                    </button>

                    {/* 3. Trends & Breakdown */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('trends');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <BarChart3 className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                      <span>Trends &amp; Breakdown</span>
                      <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                        {categoryBreakdownRows.length} {categoryBreakdownRows.length === 1 ? 'Cat' : 'Cats'}
                      </span>
                    </button>

                    {/* 3. Top Selling Items */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('top_sellers');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <Award className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                      <span>Top Selling Items</span>
                      <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                        {filteredTopSellerRows.length} SKUs
                      </span>
                    </button>

                    {/* 4. Transaction Log */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('transactions');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <Receipt className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                      <span>Transaction Log</span>
                      <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                        {periodSalesRecords.length} Logs
                      </span>
                    </button>

                    {/* 5. Sales Forecasting */}
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('forecast');
                      }}
                      className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
                    >
                      <TrendingUp className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                      <span>Sales Forecasting</span>
                      {forecastSummary.stockoutRiskCount > 0 ? (
                        <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                          {forecastSummary.stockoutRiskCount} Risk
                        </span>
                      ) : (
                        <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                          {forecastHorizonDays}d Proj
                        </span>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN: SALES BY ITEM TYPE REPORT (WITH CUSTOM ITEM TYPES)     */}
            {/* ============================================================== */}
            {salesSubView === 'item_types' && (
              <div className="space-y-4">
                {/* Header, Custom Item Types Manager & Export Card */}
                <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 pb-3.5 border-b border-slate-800">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Tag className="w-5 h-5 text-cyan-400 shrink-0" />
                        <h3 className="text-base sm:text-lg font-extrabold text-white">
                          Sales by Item Type
                        </h3>
                        <span className="text-xs font-mono text-cyan-300 px-2 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30">
                          {itemTypeBreakdownRows.length} Item{' '}
                          {itemTypeBreakdownRows.length === 1 ? 'Type' : 'Types'} Sold
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1">
                        Analyze units sold, revenue, gross profit, and margin broken down by product Item Type. Tap any Item Type row to drill down into the products sold or assign custom Item Types.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setShowCustomItemTypeManager((prev) => !prev);
                        }}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all cursor-pointer ${
                          showCustomItemTypeManager
                            ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                            : 'bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border-cyan-500/40'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5 shrink-0" />
                        <span>Manage Custom Item Types</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExportItemTypesPdf}
                        disabled={itemTypeBreakdownRows.length === 0}
                        className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 text-xs font-black flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span>Export PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExportItemTypesCsv}
                        disabled={itemTypeBreakdownRows.length === 0}
                        className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                        <span>Export CSV</span>
                      </button>
                    </div>
                  </div>

                  {/* Custom Item Types Manager Drawer */}
                  {showCustomItemTypeManager && (
                    <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-950 border border-cyan-500/40 space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div>
                          <h4 className="text-xs sm:text-sm font-extrabold text-cyan-300 flex items-center gap-1.5">
                            <Tag className="w-4 h-4 text-cyan-400 shrink-0" />
                            <span>Custom Item Types Manager</span>
                          </h4>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            Create custom item types (e.g. Craft Beer, Bourbon, Seltzer, Cigars) to categorize products and group your Sales by Item Type report.
                          </p>
                        </div>
                      </div>

                      <form
                        onSubmit={handleAddCustomItemTypeInReport}
                        className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                      >
                        <input
                          type="text"
                          value={newCustomItemTypeInput}
                          onChange={(e) => setNewCustomItemTypeInput(e.target.value)}
                          placeholder="Enter new custom Item Type (e.g. Craft Beer, Tequila, Mixers)..."
                          className="flex-1 px-3.5 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                        />
                        <button
                          type="submit"
                          disabled={!newCustomItemTypeInput.trim()}
                          className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                          <span>Add Custom Item Type</span>
                        </button>
                      </form>

                      <div className="space-y-1.5">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block">
                          Available Item Types ({combinedItemTypesInfo.all.length})
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {combinedItemTypesInfo.all.map((t) => {
                            const isCustom = savedCustomItemTypes.some(
                              (c) => c.toLowerCase() === t.toLowerCase()
                            );
                            return (
                              <span
                                key={`mgr-item-type-${t}`}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-semibold border ${
                                  isCustom
                                    ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                                    : 'bg-slate-900 border-slate-800 text-slate-300'
                                }`}
                              >
                                <Tag className="w-3 h-3 text-cyan-400 shrink-0" />
                                <span>{t}</span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveCustomItemTypeInReport(t)}
                                  className="ml-0.5 text-slate-400 hover:text-rose-400 cursor-pointer"
                                  title={`Delete Item Type "${t}"`}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Timeframe / Date Range Selector */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                      {(
                        [
                          { id: 'all', label: 'All Dates', units: periodTotalsSummary.allUnits },
                          { id: 'day', label: 'Day (24h)', units: periodTotalsSummary.dayUnits },
                          { id: 'week', label: 'Week (7d)', units: periodTotalsSummary.weekUnits },
                          { id: 'month', label: 'Month (30d)', units: periodTotalsSummary.monthUnits },
                          { id: 'year', label: 'Year (365d)', units: periodTotalsSummary.yearUnits },
                          { id: 'custom', label: 'Custom Range', units: periodTotalsSummary.customUnits },
                        ] as const
                      ).map((tab) => {
                        const isActive = topSellersPeriod === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setTopSellersPeriod(tab.id);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                              isActive
                                ? 'bg-cyan-500/15 border-cyan-400/60 text-white shadow-sm'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-extrabold truncate">{tab.label}</span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 tabular-nums ${
                                isActive
                                  ? 'bg-cyan-500 text-slate-950'
                                  : 'bg-slate-900 text-slate-300'
                              }`}
                            >
                              {tab.units.toLocaleString()} u
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {topSellersPeriod === 'custom' && (
                      <div className="p-3 rounded-2xl bg-slate-950 border border-slate-800 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <Calendar className="w-4 h-4 text-cyan-400 shrink-0" />
                          <span className="text-xs font-bold text-slate-300">Start Date:</span>
                          <input
                            type="date"
                            value={customStartDate}
                            onChange={(e) => setCustomStartDate(e.target.value)}
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-cyan-400"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-300">End Date:</span>
                          <input
                            type="date"
                            value={customEndDate}
                            onChange={(e) => setCustomEndDate(e.target.value)}
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-cyan-400"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* KPI Summary Cards */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <div className="bg-slate-950 border border-cyan-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-cyan-300 block">
                        Item Types Sold
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-white tabular-nums block mt-0.5">
                        {itemTypeBreakdownRows.length}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {allTopSellerRows.length} SKUs sold
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-emerald-300 block">
                        Total Units Sold
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-emerald-400 tabular-nums block mt-0.5">
                        {topSellersTotals.units.toLocaleString()}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {activePeriodLabel}
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-amber-300 block">
                        Total Revenue
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-amber-300 tabular-nums block mt-0.5">
                        $
                        {topSellersTotals.revenue.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        Across all Item Types
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-sky-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-sky-300 block">
                        Est. Gross Profit
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-sky-400 tabular-nums block mt-0.5">
                        $
                        {topSellersTotals.profit.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        Margin:{' '}
                        {topSellersTotals.revenue > 0
                          ? ((topSellersTotals.profit / topSellersTotals.revenue) * 100).toFixed(1)
                          : '0.0'}
                        %
                      </span>
                    </div>
                  </div>
                </div>

                {/* Ranked Sales by Item Type Breakdown Cards */}
                <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <h4 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                        <Tag className="w-4 h-4 text-cyan-400" />
                        <span>Sales Breakdown by Item Type ({itemTypeBreakdownRows.length})</span>
                      </h4>
                      <p className="text-[11px] text-slate-300">
                        Tap any Item Type row below to expand the products sold and view or update their Item Type
                      </p>
                    </div>
                  </div>

                  {itemTypeBreakdownRows.length === 0 ? (
                    <div className="p-8 rounded-2xl bg-slate-950/70 border border-slate-800 text-center space-y-2">
                      <Tag className="w-8 h-8 text-slate-600 mx-auto" />
                      <p className="text-sm font-bold text-slate-200">
                        No Sales Recorded in Selected Timeframe
                      </p>
                      <p className="text-xs text-slate-400 max-w-md mx-auto">
                        Sync POS sales or switch the timeframe above to view sales grouped by Item Type.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {itemTypeBreakdownRows.map((typeRow) => {
                        const isExpanded = expandedItemType === typeRow.itemType;
                        const typeSoldItems = isExpanded
                          ? allTopSellerRows
                              .filter(
                                (r) =>
                                  ((r.itemType || 'Unassigned').trim() || 'Unassigned') ===
                                  typeRow.itemType
                              )
                              .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold)
                          : [];

                        return (
                          <div
                            key={typeRow.itemType}
                            className={`w-full rounded-2xl border transition-all overflow-hidden ${
                              isExpanded
                                ? 'bg-cyan-500/10 border-cyan-400/60'
                                : 'bg-slate-950 border-slate-800/80 hover:border-slate-700'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                setExpandedItemType(isExpanded ? 'ALL' : typeRow.itemType);
                              }}
                              className="w-full p-3.5 text-left cursor-pointer space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs flex-wrap">
                                <div className="flex items-center gap-2 min-w-0">
                                  <ChevronDown
                                    className={`w-4 h-4 shrink-0 transition-transform ${
                                      isExpanded ? 'rotate-180 text-cyan-400' : 'text-slate-400'
                                    }`}
                                  />
                                  <Tag className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                                  <span className="font-extrabold text-sm text-white break-words [overflow-wrap:anywhere]">
                                    {typeRow.itemType}
                                  </span>
                                  <span className="text-[11px] font-mono text-slate-300 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 shrink-0">
                                    {typeRow.skuCount} SKU{typeRow.skuCount === 1 ? '' : 's'}
                                  </span>
                                </div>
                                <div className="flex items-center gap-3 font-mono text-xs shrink-0 ml-auto flex-wrap">
                                  <span className="text-emerald-400 font-bold">
                                    {typeRow.unitsSold.toLocaleString()} units
                                  </span>
                                  <span className="text-amber-300 font-extrabold">
                                    $
                                    {typeRow.revenue.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}
                                  </span>
                                  <span className="text-sky-300 font-semibold hidden sm:inline">
                                    Profit: $
                                    {typeRow.profit.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}{' '}
                                    ({typeRow.marginPct.toFixed(1)}%)
                                  </span>
                                  <span className="text-[11px] text-cyan-300 font-bold w-12 text-right">
                                    {typeRow.sharePct.toFixed(1)}%
                                  </span>
                                </div>
                              </div>

                              <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
                                <div
                                  style={{
                                    width: `${Math.max(3, Math.min(100, typeRow.sharePct))}%`,
                                  }}
                                  className="h-full rounded-full bg-cyan-400"
                                />
                              </div>
                            </button>

                            {isExpanded && typeSoldItems.length > 0 && (
                              <div className="border-t border-slate-800/90 bg-slate-950/90 p-3 space-y-2.5">
                                <div className="flex items-center justify-between text-[11px] font-mono text-slate-300 px-1 flex-wrap gap-2">
                                  <span className="font-bold text-cyan-300">
                                    Products Sold in {typeRow.itemType} ({typeSoldItems.length})
                                  </span>
                                  <span>Use the dropdown on any product to change its Item Type</span>
                                </div>
                                <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden">
                                  {typeSoldItems.map((prod, idx) => (
                                    <div
                                      key={`${prod.sku}-${idx}`}
                                      className="p-2.5 sm:p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                                    >
                                      <div className="min-w-0 flex-1 space-y-1">
                                        <div className="flex items-center gap-2 flex-wrap">
                                          <span className="font-mono text-[11px] font-bold text-slate-400 shrink-0">
                                            #{idx + 1}
                                          </span>
                                          <span className="font-bold text-white break-words [overflow-wrap:anywhere]">
                                            {toTitleCase(prod.name)}
                                          </span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-300 pl-5">
                                          <span className="text-amber-400 font-semibold">
                                            SKU: {prod.sku}
                                          </span>
                                          {prod.category && (
                                            <span className="text-slate-300">
                                              &bull; {formatCategoryDisplay(prod.category)}
                                            </span>
                                          )}
                                          {prod.vendor && (
                                            <span className="text-sky-300">
                                              &bull; {prod.vendor}
                                            </span>
                                          )}
                                          <span className="text-slate-400">
                                            &bull; Stock: {prod.currentStock}
                                          </span>
                                        </div>
                                      </div>

                                      <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs shrink-0 pl-5 sm:pl-0">
                                        {prod.catalogItem && (
                                          <select
                                            value={prod.catalogItem.itemType || ''}
                                            onChange={(e) =>
                                              handleAssignItemTypeToProduct(
                                                prod.sku,
                                                e.target.value
                                              )
                                            }
                                            onClick={(e) => e.stopPropagation()}
                                            className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-[11px] font-sans font-semibold text-cyan-300 focus:outline-none focus:border-cyan-400 cursor-pointer"
                                            title="Assign or change Item Type for this product"
                                          >
                                            <option value="">Unassigned</option>
                                            {combinedItemTypesInfo.all.map((t) => (
                                              <option
                                                key={`inline-assign-${prod.sku}-${t}`}
                                                value={t}
                                              >
                                                {t}
                                              </option>
                                            ))}
                                          </select>
                                        )}
                                        <span className="text-emerald-400 font-extrabold tabular-nums">
                                          {prod.unitsSold.toLocaleString()} u
                                        </span>
                                        <span className="text-amber-300 font-extrabold tabular-nums">
                                          $
                                          {prod.revenue.toLocaleString(undefined, {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })}
                                        </span>
                                        <span
                                          className={`text-[11px] font-bold tabular-nums ${
                                            prod.profit >= 0 ? 'text-sky-300' : 'text-rose-400'
                                          }`}
                                        >
                                          Profit: $
                                          {prod.profit.toLocaleString(undefined, {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN: SALES BY VENDOR REPORT (WITH VENDOR & DATE FILTERS)    */}
            {/* ============================================================== */}
            {salesSubView === 'vendors' && (
              <div className="space-y-4">
                {/* Header, Date Range, Vendor Filter & KPI Summary Card */}
                <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 pb-3.5 border-b border-slate-800">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Truck className="w-5 h-5 text-emerald-400 shrink-0" />
                        <h3 className="text-base sm:text-lg font-extrabold text-white">
                          Sales by Vendor
                        </h3>
                        <span className="text-xs font-mono text-emerald-300 px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30">
                          {vendorReportTotals.vendorsCount}{' '}
                          {vendorReportTotals.vendorsCount === 1 ? 'Vendor' : 'Vendors'} ·{' '}
                          {vendorReportTotals.skusCount}{' '}
                          {vendorReportTotals.skusCount === 1 ? 'SKU' : 'SKUs'}
                        </span>
                        {vendorReportSelectedVendor !== 'ALL' && (
                          <span className="text-xs font-mono text-amber-300 px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30">
                            Vendor: {vendorReportSelectedVendor}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-300 mt-1">
                        Filter sales performance by vendor, date range, and category. Tap any vendor below to expand its product sales breakdown.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleExportVendorSalesPdf}
                        disabled={vendorReportBreakdownRows.length === 0}
                        className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 text-xs font-black flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span>Export PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExportVendorSalesCsv}
                        disabled={vendorReportFilteredProducts.length === 0}
                        className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                        <span>Export CSV</span>
                      </button>
                    </div>
                  </div>

                  {/* Timeframe / Date Range Selector */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Date Range Filter ({activePeriodLabel})</span>
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                      {(
                        [
                          { id: 'all', label: 'All Dates', units: periodTotalsSummary.allUnits },
                          { id: 'day', label: 'Day (24h)', units: periodTotalsSummary.dayUnits },
                          { id: 'week', label: 'Week (7d)', units: periodTotalsSummary.weekUnits },
                          { id: 'month', label: 'Month (30d)', units: periodTotalsSummary.monthUnits },
                          { id: 'year', label: 'Year (365d)', units: periodTotalsSummary.yearUnits },
                          { id: 'custom', label: 'Custom Range', units: periodTotalsSummary.customUnits },
                        ] as const
                      ).map((tab) => {
                        const isActive = topSellersPeriod === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setTopSellersPeriod(tab.id);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                              isActive
                                ? 'bg-emerald-500/15 border-emerald-400/60 text-white shadow-sm'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-extrabold truncate">{tab.label}</span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 tabular-nums ${
                                isActive
                                  ? 'bg-emerald-500 text-slate-950'
                                  : 'bg-slate-900 text-slate-300'
                              }`}
                            >
                              {tab.units.toLocaleString()} u
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {topSellersPeriod === 'custom' && (
                      <div className="p-3 rounded-2xl bg-slate-950 border border-slate-800 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <Calendar className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span className="text-xs font-bold text-slate-300">Start Date:</span>
                          <input
                            type="date"
                            value={customStartDate}
                            onChange={(e) => setCustomStartDate(e.target.value)}
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-300">End Date:</span>
                          <input
                            type="date"
                            value={customEndDate}
                            onChange={(e) => setCustomEndDate(e.target.value)}
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Vendor Filter, Category Filter, Sort By & Search Controls */}
                  <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {/* Vendor Dropdown */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-mono uppercase tracking-wider text-emerald-300 flex items-center gap-1">
                          <Truck className="w-3 h-3 text-emerald-400" />
                          <span>Filter by Vendor</span>
                        </label>
                        <select
                          value={vendorReportSelectedVendor}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            const val = e.target.value;
                            setVendorReportSelectedVendor(val);
                            if (val !== 'ALL') {
                              setExpandedVendorName(val);
                            }
                          }}
                          className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-bold text-white focus:outline-none focus:border-emerald-400 cursor-pointer"
                        >
                          <option value="ALL">
                            All Vendors ({vendorBreakdownRows.length} with sales)
                          </option>
                          {vendorReportAvailableVendors.map((v) => (
                            <option key={`ven-opt-${v.vendor}`} value={v.vendor}>
                              {v.vendor} ({v.soldSkus} SKUs · {v.soldUnits.toLocaleString()} u)
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Category Dropdown */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-mono uppercase tracking-wider text-slate-300 flex items-center gap-1">
                          <Filter className="w-3 h-3 text-sky-400" />
                          <span>Filter by Category</span>
                        </label>
                        <select
                          value={vendorReportSelectedCategory}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            setVendorReportSelectedCategory(e.target.value);
                          }}
                          className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-bold text-white focus:outline-none focus:border-sky-400 cursor-pointer"
                        >
                          <option value="ALL">
                            All Categories ({vendorReportAvailableCategories.length})
                          </option>
                          {vendorReportAvailableCategories.map((cat) => (
                            <option key={`ven-cat-${cat}`} value={cat}>
                              {formatCategoryDisplay(cat)}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Sort / Rank By */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-mono uppercase tracking-wider text-slate-300 flex items-center gap-1">
                          <ArrowUpDown className="w-3 h-3 text-amber-400" />
                          <span>Sort Vendors &amp; Products By</span>
                        </label>
                        <select
                          value={vendorReportSortBy}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            setVendorReportSortBy(
                              e.target.value as 'revenue' | 'units' | 'profit' | 'name'
                            );
                          }}
                          className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                        >
                          <option value="revenue">Highest Revenue ($)</option>
                          <option value="units">Most Units Sold</option>
                          <option value="profit">Highest Est. Profit ($)</option>
                          <option value="name">Alphabetical (A–Z)</option>
                        </select>
                      </div>

                      {/* Search Box */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-mono uppercase tracking-wider text-slate-300 flex items-center gap-1">
                          <Search className="w-3 h-3 text-cyan-400" />
                          <span>Search Vendor / Product / SKU</span>
                        </label>
                        <div className="relative flex items-center">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                          <input
                            type="text"
                            value={vendorReportSearch}
                            onFocus={() => setIsVendorReportSearchFocused(true)}
                            onBlur={() => setIsVendorReportSearchFocused(false)}
                            onChange={(e) => setVendorReportSearch(e.target.value)}
                            placeholder="Search vendor, product, SKU..."
                            className="w-full pl-8 pr-16 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                          />
                          <div className="absolute right-1.5 flex items-center gap-1">
                            {vendorReportSearch && (
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  setVendorReportSearch('');
                                }}
                                className="p-1 text-slate-400 hover:text-white cursor-pointer"
                                title="Clear search"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {isVendorReportSearchFocused && (
                              <ScannerKeyboardButton className="px-1.5 py-0.5 text-[10px]" />
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Quick Vendor Filter Chips */}
                    {vendorBreakdownRows.length > 0 && (
                      <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setVendorReportSelectedVendor('ALL');
                            }}
                            className={`px-2.5 py-1 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                              vendorReportSelectedVendor === 'ALL'
                                ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-black'
                                : 'bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700'
                            }`}
                          >
                            All Vendors ({vendorBreakdownRows.length})
                          </button>
                          {vendorBreakdownRows.slice(0, 8).map((vRow) => {
                            const isSelected =
                              vendorReportSelectedVendor.toLowerCase() ===
                              vRow.vendor.toLowerCase();
                            return (
                              <button
                                key={`quick-ven-chip-${vRow.vendor}`}
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  if (isSelected) {
                                    setVendorReportSelectedVendor('ALL');
                                  } else {
                                    setVendorReportSelectedVendor(vRow.vendor);
                                    setExpandedVendorName(vRow.vendor);
                                  }
                                }}
                                className={`px-2.5 py-1 rounded-xl text-xs font-bold border transition-all cursor-pointer flex items-center gap-1.5 ${
                                  isSelected
                                    ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-black'
                                    : 'bg-slate-900 text-slate-300 border-slate-800 hover:border-emerald-500/40'
                                }`}
                              >
                                <span className="truncate max-w-[160px]">{vRow.vendor}</span>
                                <span
                                  className={`text-[10px] font-mono px-1.5 py-0.2 rounded ${
                                    isSelected
                                      ? 'bg-slate-950/20 text-slate-950 font-black'
                                      : 'bg-slate-950 text-emerald-400'
                                  }`}
                                >
                                  {vRow.unitsSold.toLocaleString()} u
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        {(vendorReportSelectedVendor !== 'ALL' ||
                          vendorReportSelectedCategory !== 'ALL' ||
                          vendorReportSearch.trim() !== '' ||
                          topSellersPeriod !== 'all') && (
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setVendorReportSelectedVendor('ALL');
                              setVendorReportSelectedCategory('ALL');
                              setVendorReportSearch('');
                              setTopSellersPeriod('all');
                            }}
                            className="px-2.5 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5 text-rose-400" />
                            <span>Reset Filters</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* KPI Summary Cards */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-emerald-300 block">
                        {vendorReportSelectedVendor === 'ALL' ? 'Vendors Sold' : 'Selected Vendor'}
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-white tabular-nums block mt-0.5 truncate">
                        {vendorReportSelectedVendor === 'ALL'
                          ? vendorReportTotals.vendorsCount
                          : vendorReportSelectedVendor}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {vendorReportTotals.skusCount} SKUs sold
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-emerald-300 block">
                        Total Units Sold
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-emerald-400 tabular-nums block mt-0.5">
                        {vendorReportTotals.units.toLocaleString()}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {activePeriodLabel}
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-amber-300 block">
                        Total Revenue
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-amber-300 tabular-nums block mt-0.5">
                        $
                        {vendorReportTotals.revenue.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {vendorReportSelectedVendor === 'ALL'
                          ? 'Across filtered vendors'
                          : vendorReportSelectedVendor}
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-sky-500/30 rounded-2xl p-3">
                      <span className="text-[10px] font-mono uppercase text-sky-300 block">
                        Est. Gross Profit
                      </span>
                      <span className="text-lg sm:text-xl font-mono font-black text-sky-400 tabular-nums block mt-0.5">
                        $
                        {vendorReportTotals.profit.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        Margin: {vendorReportTotals.marginPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                </div>

                {/* Ranked Sales Breakdown by Vendor Cards */}
                <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <h4 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                        <Truck className="w-4 h-4 text-emerald-400" />
                        <span>
                          Sales Breakdown by Vendor ({vendorReportBreakdownRows.length})
                        </span>
                      </h4>
                      <p className="text-[11px] text-slate-300">
                        Tap any vendor row below to expand the products sold for that vendor in the selected date range
                      </p>
                    </div>
                  </div>

                  {vendorReportBreakdownRows.length === 0 ? (
                    <div className="p-8 rounded-2xl bg-slate-950/70 border border-slate-800 text-center space-y-2">
                      <Truck className="w-8 h-8 text-slate-600 mx-auto" />
                      <p className="text-sm font-bold text-slate-200">
                        No Vendor Sales Match Your Filters
                      </p>
                      <p className="text-xs text-slate-400 max-w-md mx-auto">
                        Try selecting a different vendor, clearing your search filter, or expanding the date range above.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {vendorReportBreakdownRows.map((venRow) => {
                        const isSingleVendorFiltered =
                          vendorReportSelectedVendor !== 'ALL' &&
                          vendorReportSelectedVendor.toLowerCase() ===
                            venRow.vendor.toLowerCase();
                        const isExpanded =
                          isSingleVendorFiltered || expandedVendorName === venRow.vendor;
                        const vendorSoldItems = isExpanded
                          ? vendorReportFilteredProducts.filter(
                              (r) =>
                                ((r.vendor || 'Unassigned').trim() || 'Unassigned') ===
                                venRow.vendor
                            )
                          : [];

                        return (
                          <div
                            key={venRow.vendor}
                            className={`w-full rounded-2xl border transition-all overflow-hidden ${
                              isExpanded
                                ? 'bg-emerald-500/10 border-emerald-400/60'
                                : 'bg-slate-950 border-slate-800/80 hover:border-slate-700'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                setExpandedVendorName(isExpanded ? 'ALL' : venRow.vendor);
                              }}
                              className="w-full p-3.5 text-left cursor-pointer space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs flex-wrap">
                                <div className="flex items-center gap-2 min-w-0">
                                  <ChevronDown
                                    className={`w-4 h-4 shrink-0 transition-transform ${
                                      isExpanded
                                        ? 'rotate-180 text-emerald-400'
                                        : 'text-slate-400'
                                    }`}
                                  />
                                  <Truck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                  <span className="font-extrabold text-sm text-white break-words [overflow-wrap:anywhere]">
                                    {venRow.vendor}
                                  </span>
                                  <span className="text-[11px] font-mono text-slate-300 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 shrink-0">
                                    {venRow.skuCount} SKU{venRow.skuCount === 1 ? '' : 's'}
                                  </span>
                                </div>
                                <div className="flex items-center gap-3 font-mono text-xs shrink-0 ml-auto flex-wrap">
                                  <span className="text-emerald-400 font-bold">
                                    {venRow.unitsSold.toLocaleString()} units
                                  </span>
                                  <span className="text-amber-300 font-extrabold">
                                    $
                                    {venRow.revenue.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}
                                  </span>
                                  <span className="text-sky-300 font-semibold hidden sm:inline">
                                    Profit: $
                                    {venRow.profit.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}{' '}
                                    ({venRow.marginPct.toFixed(1)}%)
                                  </span>
                                  <span className="text-[11px] text-emerald-300 font-bold w-12 text-right">
                                    {venRow.sharePct.toFixed(1)}%
                                  </span>
                                </div>
                              </div>

                              <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
                                <div
                                  style={{
                                    width: `${Math.max(3, Math.min(100, venRow.sharePct))}%`,
                                  }}
                                  className="h-full rounded-full bg-emerald-400"
                                />
                              </div>
                            </button>

                            {isExpanded && vendorSoldItems.length > 0 && (
                              <div className="border-t border-slate-800/90 bg-slate-950/90 p-3 space-y-2.5">
                                <div className="flex items-center justify-between text-[11px] font-mono text-slate-300 px-1 flex-wrap gap-2">
                                  <span className="font-bold text-emerald-300">
                                    Products Sold for {venRow.vendor} ({vendorSoldItems.length})
                                  </span>
                                  {vendorReportSelectedVendor === 'ALL' ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        soundFx.playKeyClick();
                                        setVendorReportSelectedVendor(venRow.vendor);
                                      }}
                                      className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-sans font-bold text-[11px] cursor-pointer"
                                    >
                                      Filter Report to {venRow.vendor} Only
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        soundFx.playKeyClick();
                                        setVendorReportSelectedVendor('ALL');
                                      }}
                                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-sans font-bold text-[11px] cursor-pointer"
                                    >
                                      Show All Vendors
                                    </button>
                                  )}
                                </div>

                                <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden">
                                  {vendorSoldItems.map((prod, idx) => (
                                    <div
                                      key={`${prod.sku}-${idx}`}
                                      className="p-2.5 sm:p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                                    >
                                      <div className="min-w-0 flex-1 space-y-1">
                                        <div className="flex items-center gap-2 flex-wrap">
                                          <span className="font-mono text-[11px] font-bold text-slate-400 shrink-0">
                                            #{idx + 1}
                                          </span>
                                          <span className="font-bold text-white break-words [overflow-wrap:anywhere]">
                                            {toTitleCase(prod.name)}
                                          </span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-300 pl-5">
                                          <span className="text-amber-400 font-semibold">
                                            SKU: {prod.sku}
                                          </span>
                                          {prod.vendorSku && (
                                            <span className="text-slate-300">
                                              &bull; V-SKU: {prod.vendorSku}
                                            </span>
                                          )}
                                          {prod.category && (
                                            <span className="text-slate-300">
                                              &bull; {formatCategoryDisplay(prod.category)}
                                            </span>
                                          )}
                                          {prod.itemType && (
                                            <span className="text-cyan-300">
                                              &bull; {prod.itemType}
                                            </span>
                                          )}
                                          <span className="text-slate-400">
                                            &bull; Stock: {prod.currentStock}
                                          </span>
                                        </div>
                                      </div>

                                      <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs shrink-0 pl-5 sm:pl-0">
                                        <span className="text-emerald-400 font-extrabold tabular-nums">
                                          {prod.unitsSold.toLocaleString()} u
                                        </span>
                                        <span className="text-amber-300 font-extrabold tabular-nums">
                                          $
                                          {prod.revenue.toLocaleString(undefined, {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })}
                                        </span>
                                        <span
                                          className={`text-[11px] font-bold tabular-nums ${
                                            prod.profit >= 0 ? 'text-sky-300' : 'text-rose-400'
                                          }`}
                                        >
                                          Profit: $
                                          {prod.profit.toLocaleString(undefined, {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          })}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN: DAY & NIGHT SALES REPORT                               */}
            {/* ============================================================== */}
            {salesSubView === 'day_night' && (
              <div className="space-y-4">
                {/* Header & Export Card */}
                <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 pb-3.5 border-b border-slate-800">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="flex items-center gap-1">
                          <Sun className="w-4 h-4 text-amber-400 shrink-0" />
                          <Moon className="w-4 h-4 text-sky-400 shrink-0" />
                        </div>
                        <h3 className="text-base sm:text-lg font-extrabold text-white">
                          Day &amp; Night Sales Report
                        </h3>
                        <span className="text-xs font-mono text-slate-400">
                          &bull; Day (CUST_NUM = 6) vs. Night (Blank / 7)
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1">
                        Compare store-wide and SKU-level units sold, revenue, profit, and margin across MicroBiz Day pricing and Night pricing tiers.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleExportDayNightPdf}
                        disabled={dayNightAnalysis.rows.length === 0}
                        className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 text-xs font-black flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span>Export PDF</span>
                      </button>
                      {supportsNativeShare && (
                        <button
                          type="button"
                          onClick={() => void handleShareDayNightPdf()}
                          disabled={dayNightAnalysis.rows.length === 0}
                          className="px-3.5 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-40 text-sky-300 border border-sky-500/40 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Share PDF</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleExportDayNightCsv}
                        disabled={dayNightAnalysis.rows.length === 0}
                        className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                        <span>Export CSV</span>
                      </button>
                    </div>
                  </div>

                  {/* Timeframe / Date Range Selector */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                      {(
                        [
                          { id: 'all', label: 'All Dates', units: periodTotalsSummary.allUnits },
                          { id: 'day', label: 'Day (24h)', units: periodTotalsSummary.dayUnits },
                          { id: 'week', label: 'Week (7d)', units: periodTotalsSummary.weekUnits },
                          { id: 'month', label: 'Month (30d)', units: periodTotalsSummary.monthUnits },
                          { id: 'year', label: 'Year (365d)', units: periodTotalsSummary.yearUnits },
                          { id: 'custom', label: 'Custom Range', units: periodTotalsSummary.customUnits },
                        ] as const
                      ).map((tab) => {
                        const isActive = topSellersPeriod === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setTopSellersPeriod(tab.id);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                              isActive
                                ? 'bg-amber-500/15 border-amber-400/60 text-white shadow-sm'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-extrabold truncate">{tab.label}</span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 tabular-nums ${
                                isActive
                                  ? 'bg-amber-500 text-slate-950'
                                  : 'bg-slate-900 text-slate-300'
                              }`}
                            >
                              {tab.units.toLocaleString()} u
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {topSellersPeriod === 'custom' && (
                      <div className="p-3 rounded-2xl bg-slate-950 border border-slate-800 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <Calendar className="w-4 h-4 text-amber-400 shrink-0" />
                          <span className="text-xs font-bold text-slate-300">Start Date:</span>
                          <input
                            type="date"
                            value={customStartDate}
                            onChange={(e) => setCustomStartDate(e.target.value)}
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-300">End Date:</span>
                          <input
                            type="date"
                            value={customEndDate}
                            onChange={(e) => setCustomEndDate(e.target.value)}
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Day vs. Night Executive KPI Comparison Cards */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {/* Day Sales Card */}
                    <div className="p-4 rounded-2xl bg-slate-950 border border-amber-500/35 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Sun className="w-4 h-4 text-amber-400 shrink-0" />
                          <span className="text-xs font-extrabold uppercase tracking-wider text-amber-300">
                            Day Sales (CUST_NUM = 6)
                          </span>
                        </div>
                        <span className="font-mono text-xs font-extrabold text-amber-300 tabular-nums">
                          {dayNightAnalysis.summary.daySharePct.toFixed(1)}% of Rev
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xl sm:text-2xl font-mono font-black text-white tabular-nums">
                          $
                          {dayNightAnalysis.summary.dayRevenue.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                        <span className="font-mono text-xs font-bold text-amber-300 tabular-nums">
                          {dayNightAnalysis.summary.dayUnits.toLocaleString()} units
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono text-slate-300 pt-1 border-t border-slate-800/80">
                        <span>
                          Profit:{' '}
                          <strong className="text-emerald-400">
                            $
                            {dayNightAnalysis.summary.dayProfit.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </strong>
                        </span>
                        <span aria-hidden="true">&bull;</span>
                        <span>Margin: {dayNightAnalysis.summary.dayMarginPct.toFixed(1)}%</span>
                        <span aria-hidden="true">&bull;</span>
                        <span>{dayNightAnalysis.summary.daySkuCount} SKUs</span>
                      </div>
                    </div>

                    {/* Night Sales Card */}
                    <div className="p-4 rounded-2xl bg-slate-950 border border-sky-500/35 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Moon className="w-4 h-4 text-sky-400 shrink-0" />
                          <span className="text-xs font-extrabold uppercase tracking-wider text-sky-300">
                            Night Sales (Blank / 7)
                          </span>
                        </div>
                        <span className="font-mono text-xs font-extrabold text-sky-300 tabular-nums">
                          {dayNightAnalysis.summary.nightSharePct.toFixed(1)}% of Rev
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xl sm:text-2xl font-mono font-black text-white tabular-nums">
                          $
                          {dayNightAnalysis.summary.nightRevenue.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                        <span className="font-mono text-xs font-bold text-sky-300 tabular-nums">
                          {dayNightAnalysis.summary.nightUnits.toLocaleString()} units
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono text-slate-300 pt-1 border-t border-slate-800/80">
                        <span>
                          Profit:{' '}
                          <strong className="text-emerald-400">
                            $
                            {dayNightAnalysis.summary.nightProfit.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </strong>
                        </span>
                        <span aria-hidden="true">&bull;</span>
                        <span>Margin: {dayNightAnalysis.summary.nightMarginPct.toFixed(1)}%</span>
                        <span aria-hidden="true">&bull;</span>
                        <span>{dayNightAnalysis.summary.nightSkuCount} SKUs</span>
                      </div>
                    </div>

                    {/* Combined Total & Proportional Split Card */}
                    <div className="p-4 rounded-2xl bg-slate-950 border border-emerald-500/35 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-300">
                          Combined Total Sales
                        </span>
                        <span className="font-mono text-xs font-bold text-slate-300 tabular-nums">
                          {dayNightAnalysis.summary.totalSkuCount} SKUs
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xl sm:text-2xl font-mono font-black text-emerald-400 tabular-nums">
                          $
                          {dayNightAnalysis.summary.totalRevenue.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                        <span className="font-mono text-xs font-bold text-white tabular-nums">
                          {dayNightAnalysis.summary.totalUnits.toLocaleString()} units
                        </span>
                      </div>
                      <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
                        <div className="h-2.5 w-full rounded-full bg-slate-900 overflow-hidden flex border border-slate-800">
                          <div
                            className="h-full bg-amber-400 transition-all"
                            style={{ width: `${dayNightAnalysis.summary.daySharePct}%` }}
                            title={`Day Revenue Share: ${dayNightAnalysis.summary.daySharePct.toFixed(1)}%`}
                          />
                          <div
                            className="h-full bg-sky-400 transition-all"
                            style={{ width: `${dayNightAnalysis.summary.nightSharePct}%` }}
                            title={`Night Revenue Share: ${dayNightAnalysis.summary.nightSharePct.toFixed(1)}%`}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono text-slate-300">
                          <span className="text-amber-300">
                            Day: {dayNightAnalysis.summary.daySharePct.toFixed(1)}%
                          </span>
                          <span>
                            Profit: $
                            {dayNightAnalysis.summary.totalProfit.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </span>
                          <span className="text-sky-300">
                            Night: {dayNightAnalysis.summary.nightSharePct.toFixed(1)}%
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Filters & Product-Level Comparison Table */}
                <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
                  <div className="p-4 border-b border-slate-800 bg-slate-950/70 space-y-3">
                    {/* Row 1: Tier Filter Tabs & Sort Selector */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { id: 'all', label: 'All Sales' },
                            { id: 'day_only', label: 'Day Sales' },
                            { id: 'night_only', label: 'Night Sales' },
                            { id: 'both', label: 'Sold in Both' },
                          ] as const
                        ).map((tab) => {
                          const isActive = dayNightTierFilter === tab.id;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                setDayNightTierFilter(tab.id);
                              }}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer border whitespace-nowrap ${
                                isActive
                                  ? 'bg-amber-500 text-slate-950 border-amber-400 font-extrabold'
                                  : 'bg-slate-900 text-slate-300 hover:text-white border-slate-800'
                              }`}
                            >
                              {tab.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono text-slate-400 whitespace-nowrap">
                          Sort By:
                        </span>
                        <select
                          value={dayNightSortBy}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            setDayNightSortBy(e.target.value as DayNightSortBy);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                        >
                          <option value="total_revenue">Total Revenue (High → Low)</option>
                          <option value="total_units">Total Units (High → Low)</option>
                          <option value="day_revenue">Day Revenue (High → Low)</option>
                          <option value="day_units">Day Units (High → Low)</option>
                          <option value="night_revenue">Night Revenue (High → Low)</option>
                          <option value="night_units">Night Units (High → Low)</option>
                          <option value="total_profit">Gross Profit (High → Low)</option>
                        </select>
                      </div>
                    </div>

                    {/* Row 2: Search, Category Filter, and Vendor Filter */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={topSellersSearch}
                          onChange={(e) => setTopSellersSearch(e.target.value)}
                          placeholder="Search SKU, product, category, vendor..."
                          className="w-full pl-9 pr-8 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                        />
                        {topSellersSearch && (
                          <button
                            type="button"
                            onClick={() => setTopSellersSearch('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-amber-400 hover:text-amber-300 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>

                      <select
                        value={topSellersCategory}
                        onChange={(e) => {
                          soundFx.playKeyClick();
                          setTopSellersCategory(e.target.value);
                        }}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        <option value="ALL">All Categories</option>
                        {topSellersCategories.map((cat) => (
                          <option key={cat} value={cat}>
                            {formatCategoryDisplay(cat)}
                          </option>
                        ))}
                      </select>

                      <select
                        value={topSellersVendor}
                        onChange={(e) => {
                          soundFx.playKeyClick();
                          setTopSellersVendor(e.target.value);
                        }}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        <option value="ALL">All Vendors</option>
                        {topSellersVendors.map((ven) => (
                          <option key={ven} value={ven}>
                            {ven}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {dayNightAnalysis.rows.length === 0 ? (
                    <div className="py-14 px-4 text-center space-y-2">
                      <div className="flex items-center justify-center gap-2 text-slate-500">
                        <Sun className="w-8 h-8 text-amber-400/60" />
                        <Moon className="w-8 h-8 text-sky-400/60" />
                      </div>
                      <p className="text-sm font-bold text-white">
                        No Day or Night Sales Found for Filter
                      </p>
                      <p className="text-xs text-slate-400 max-w-md mx-auto">
                        Sync your MicroBiz INVOICE.DBF file in Database Files &amp; Tools or adjust the date range, category, or vendor filters above.
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* Desktop Table View */}
                      <div className="hidden lg:block overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-950/90 border-b border-slate-800 text-[11px] font-mono uppercase text-slate-400">
                              <th className="py-3 px-3.5">#</th>
                              <th className="py-3 px-3.5">Product &amp; SKU</th>
                              <th className="py-3 px-3.5">Category &middot; Vendor</th>
                              <th className="py-3 px-3.5 text-right text-amber-300">Day Qty</th>
                              <th className="py-3 px-3.5 text-right text-amber-300">Day Revenue</th>
                              <th className="py-3 px-3.5 text-right text-sky-300">Night Qty</th>
                              <th className="py-3 px-3.5 text-right text-sky-300">Night Revenue</th>
                              <th className="py-3 px-3.5 text-right text-white">Total Qty</th>
                              <th className="py-3 px-3.5 text-right text-emerald-300">Total Revenue</th>
                              <th className="py-3 px-3.5 text-right">Day / Night Split</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70 text-xs">
                            {dayNightAnalysis.rows.map((row) => (
                              <tr
                                key={row.sku}
                                className="hover:bg-slate-800/40 transition-colors"
                              >
                                <td className="py-3 px-3.5 font-mono text-slate-400 tabular-nums">
                                  {row.rank}
                                </td>
                                <td className="py-3 px-3.5 min-w-[200px]">
                                  <div className="font-bold text-white">
                                    {toTitleCase(row.name)}
                                  </div>
                                  <div className="font-mono text-[11px] text-amber-400">
                                    SKU: {row.sku}
                                  </div>
                                </td>
                                <td className="py-3 px-3.5 text-slate-300">
                                  <div>{formatCategoryDisplay(row.category)}</div>
                                  {row.vendor && (
                                    <div className="text-[11px] font-mono text-emerald-300">
                                      {row.vendor}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-3.5 text-right font-mono font-bold text-amber-300 tabular-nums">
                                  {row.dayUnits.toLocaleString()}
                                </td>
                                <td className="py-3 px-3.5 text-right font-mono font-bold text-amber-300 tabular-nums">
                                  ${row.dayRevenue.toFixed(2)}
                                  {row.dayPrice !== undefined && row.dayPrice > 0 && (
                                    <div className="text-[10px] text-slate-400 font-normal">
                                      @${row.dayPrice.toFixed(2)}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-3.5 text-right font-mono font-bold text-sky-300 tabular-nums">
                                  {row.nightUnits.toLocaleString()}
                                </td>
                                <td className="py-3 px-3.5 text-right font-mono font-bold text-sky-300 tabular-nums">
                                  ${row.nightRevenue.toFixed(2)}
                                  {row.nightPrice !== undefined && row.nightPrice > 0 && (
                                    <div className="text-[10px] text-slate-400 font-normal">
                                      @${row.nightPrice.toFixed(2)}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-3.5 text-right font-mono font-extrabold text-white tabular-nums">
                                  {row.totalUnits.toLocaleString()}
                                </td>
                                <td className="py-3 px-3.5 text-right font-mono font-extrabold text-emerald-400 tabular-nums">
                                  ${row.totalRevenue.toFixed(2)}
                                  <div className="text-[10px] text-slate-400 font-normal">
                                    Profit: ${row.totalProfit.toFixed(2)}
                                  </div>
                                </td>
                                <td className="py-3 px-3.5 text-right min-w-[130px]">
                                  <div className="space-y-1">
                                    <div className="h-2 w-full rounded-full bg-slate-950 overflow-hidden flex border border-slate-800">
                                      <div
                                        className="h-full bg-amber-400"
                                        style={{ width: `${row.daySharePct}%` }}
                                      />
                                      <div
                                        className="h-full bg-sky-400"
                                        style={{ width: `${row.nightSharePct}%` }}
                                      />
                                    </div>
                                    <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
                                      <span className="text-amber-300">
                                        {row.daySharePct.toFixed(0)}% D
                                      </span>
                                      <span className="text-sky-300">
                                        {row.nightSharePct.toFixed(0)}% N
                                      </span>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile Multiline Cards View */}
                      <div className="lg:hidden divide-y divide-slate-800/80">
                        {dayNightAnalysis.rows.map((row) => (
                          <div
                            key={row.sku}
                            className="p-3.5 sm:p-4 space-y-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-mono text-xs font-bold text-slate-400">
                                    #{row.rank}
                                  </span>
                                  <span className="font-bold text-sm text-white break-words">
                                    {toTitleCase(row.name)}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-400 mt-0.5">
                                  <span className="text-amber-300 font-semibold">
                                    SKU: {row.sku}
                                  </span>
                                  <span>&bull; {formatCategoryDisplay(row.category)}</span>
                                  {row.vendor && (
                                    <span className="text-emerald-300">&bull; {row.vendor}</span>
                                  )}
                                </div>
                              </div>
                              <div className="text-right shrink-0 font-mono">
                                <div className="text-sm font-black text-emerald-400 tabular-nums">
                                  ${row.totalRevenue.toFixed(2)}
                                </div>
                                <div className="text-[11px] text-slate-300 tabular-nums">
                                  {row.totalUnits.toLocaleString()} total u
                                </div>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <div className="p-2.5 rounded-xl bg-slate-950 border border-amber-500/30 space-y-0.5">
                                <div className="flex items-center justify-between text-[10px] font-mono text-amber-300">
                                  <span className="flex items-center gap-1 font-bold uppercase">
                                    <Sun className="w-3 h-3" /> Day Sales
                                  </span>
                                  <span className="tabular-nums">{row.daySharePct.toFixed(0)}%</span>
                                </div>
                                <div className="flex items-baseline justify-between font-mono">
                                  <span className="text-xs font-extrabold text-white tabular-nums">
                                    ${row.dayRevenue.toFixed(2)}
                                  </span>
                                  <span className="text-[11px] font-bold text-amber-300 tabular-nums">
                                    {row.dayUnits.toLocaleString()} u
                                  </span>
                                </div>
                              </div>

                              <div className="p-2.5 rounded-xl bg-slate-950 border border-sky-500/30 space-y-0.5">
                                <div className="flex items-center justify-between text-[10px] font-mono text-sky-300">
                                  <span className="flex items-center gap-1 font-bold uppercase">
                                    <Moon className="w-3 h-3" /> Night Sales
                                  </span>
                                  <span className="tabular-nums">
                                    {row.nightSharePct.toFixed(0)}%
                                  </span>
                                </div>
                                <div className="flex items-baseline justify-between font-mono">
                                  <span className="text-xs font-extrabold text-white tabular-nums">
                                    ${row.nightRevenue.toFixed(2)}
                                  </span>
                                  <span className="text-[11px] font-bold text-sky-300 tabular-nums">
                                    {row.nightUnits.toLocaleString()} u
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN 1: OVERVIEW & IMPORTS (Zero Horizontal Scrolling)       */}
            {/* ============================================================== */}
            {salesSubView === 'overview' && (
              <div className="space-y-4">
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl space-y-4">
                  <div className="flex flex-col gap-3.5 pb-3.5 border-b border-slate-800">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
                          <TrendingUp className="w-5 h-5 text-emerald-400" />
                          <span>Sales Overview &amp; Import Batches</span>
                        </h3>
                        <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[11px] font-mono font-bold">
                          Imported Quantity Sales Sync
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1">
                        Review sales calculated from imported quantity comparisons (Prev Import + Received &minus; New Qty), choose your active reporting timeframe, and export PDF or CSV sales summaries.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full">
                      <button
                        type="button"
                        onClick={handleExportTopSellersPdf}
                        disabled={filteredTopSellerRows.length === 0}
                        className="w-full h-full min-h-[42px] px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 text-center transition-all cursor-pointer shadow-sm"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span>Export PDF Report</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExportTopSellersCsv}
                        disabled={filteredTopSellerRows.length === 0}
                        className="w-full h-full min-h-[42px] px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 hover:text-white text-xs font-bold border border-slate-700 flex items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                        <span>Export CSV</span>
                      </button>
                    </div>
                  </div>

                  {/* Date Range Selector */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                      {(
                        [
                          { id: 'all', label: 'All Dates', units: periodTotalsSummary.allUnits },
                          { id: 'day', label: 'Day (24h)', units: periodTotalsSummary.dayUnits },
                          { id: 'week', label: 'Week (7d)', units: periodTotalsSummary.weekUnits },
                          { id: 'month', label: 'Month (30d)', units: periodTotalsSummary.monthUnits },
                          { id: 'year', label: 'Year (365d)', units: periodTotalsSummary.yearUnits },
                          { id: 'custom', label: 'Custom Range', units: periodTotalsSummary.customUnits },
                        ] as const
                      ).map((tab) => {
                        const isActive = topSellersPeriod === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setTopSellersPeriod(tab.id);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                              isActive
                                ? 'bg-emerald-500/15 border-emerald-400/60 text-white shadow-sm'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-extrabold truncate">{tab.label}</span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 ${
                                isActive
                                  ? 'bg-emerald-500 text-slate-950'
                                  : 'bg-slate-900 text-slate-300'
                              }`}
                            >
                              {tab.units.toLocaleString()} u
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {topSellersPeriod === 'custom' && (
                      <div className="p-3 rounded-2xl bg-slate-950 border border-emerald-500/30 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                          <Calendar className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span>Custom Date Range:</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-mono text-slate-400">From</label>
                          <input
                            type="date"
                            value={customStartDate}
                            onChange={(e) => setCustomStartDate(e.target.value)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-mono text-slate-400">To</label>
                          <input
                            type="date"
                            value={customEndDate}
                            onChange={(e) => setCustomEndDate(e.target.value)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                        <span className="text-[11px] font-mono text-slate-400">
                          ({effectivePeriodDays} day window &bull; {periodTotalsSummary.customUnits.toLocaleString()} units sold)
                        </span>
                      </div>
                    )}
                  </div>

                  {/* 4 Executive KPI Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                    <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-slate-400 block truncate">
                        SKUs Sold ({topSellersPeriod.toUpperCase()})
                      </span>
                      <span className="text-lg font-mono font-black text-white tabular-nums mt-0.5 block truncate">
                        {filteredTopSellerRows.length.toLocaleString()} SKUs
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 block truncate">
                        {categoryBreakdownRows.length} Categor{categoryBreakdownRows.length === 1 ? 'y' : 'ies'}
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-emerald-500/30 rounded-xl p-3 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-emerald-300 block truncate">
                        Total Units Sold
                      </span>
                      <span className="text-lg font-mono font-black text-emerald-400 tabular-nums mt-0.5 block truncate">
                        {topSellersTotals.units.toLocaleString()} units
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 block truncate">
                        {(topSellersTotals.units / Math.max(1, effectivePeriodDays)).toFixed(1)} units / day avg
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-amber-500/30 rounded-xl p-3 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-amber-300 block truncate">
                        Total Sales Revenue
                      </span>
                      <span className="text-lg font-mono font-black text-amber-400 tabular-nums mt-0.5 block truncate">
                        ${topSellersTotals.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 block truncate">
                        ${(topSellersTotals.revenue / Math.max(1, effectivePeriodDays)).toFixed(2)} / day avg
                      </span>
                    </div>
                    <div className="bg-slate-950 border border-sky-500/30 rounded-xl p-3 min-w-0">
                      <span className="text-[10px] font-mono uppercase text-sky-300 block truncate">
                        Est. Gross Profit &amp; Margin
                      </span>
                      <span className="text-lg font-mono font-black text-sky-400 tabular-nums mt-0.5 block truncate">
                        ${topSellersTotals.profit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                      <span className="text-[10px] font-mono text-sky-300/80 block truncate">
                        {topSellersTotals.revenue > 0
                          ? `${((topSellersTotals.profit / topSellersTotals.revenue) * 100).toFixed(1)}% Gross Margin`
                          : '0.0% Gross Margin'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Imported Sales Files & Data Sources (Zero-Horizontal-Scroll Cards) */}
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                        <h4 className="text-sm font-extrabold text-white">
                          Imported Sales Files &amp; Data Sources ({importedSalesFilesSummary.length})
                        </h4>
                        {selectedSalesFileKey !== 'ALL' && (
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setSelectedSalesFileKey('ALL');
                            }}
                            className="px-2.5 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-bold cursor-pointer hover:bg-amber-500/30"
                          >
                            Showing 1 File &bull; Click to Show All Files
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-300 mt-0.5">
                        Verify uploaded sales files or catalog stock-drop comparisons, filter by a single file, or delete an incorrect file.
                      </p>
                    </div>

                    {importedSalesFilesSummary.length > 0 && (
                      <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                        {confirmClearAllSales ? (
                          <div className="flex flex-wrap items-center gap-1.5 bg-rose-500/15 border border-rose-500/40 px-2.5 py-1.5 rounded-xl">
                            <span className="text-[11px] font-bold text-rose-200">
                              Clear ALL sales history?
                            </span>
                            <button
                              type="button"
                              onClick={handleClearAllSalesData}
                              className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 text-[11px] font-black cursor-pointer"
                            >
                              Yes, Clear All
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmClearAllSales(false)}
                              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-bold cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setConfirmClearAllSales(true);
                            }}
                            className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Clear All Sales</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {importedSalesFilesSummary.length === 0 ? (
                    <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800/80 text-center space-y-1">
                      <p className="text-xs font-bold text-slate-300">
                        No Imported Quantity Sales Comparisons Yet
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Sales are calculated automatically when you import updated product quantities in <strong className="text-amber-400">Products</strong> or <strong className="text-sky-400">Settings &rarr; Database &amp; File Tools</strong>.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {importedSalesFilesSummary.map((fileItem) => {
                        const isFiltered = selectedSalesFileKey === fileItem.groupKey;
                        const isConfirmingDelete = confirmDeleteFileKey === fileItem.groupKey;
                        const dateRangeText =
                          fileItem.earliestDate && fileItem.latestDate
                            ? fileItem.earliestDate === fileItem.latestDate
                              ? fileItem.periodSpanDays && fileItem.periodSpanDays > 1
                                ? `${fileItem.earliestDate} (${fileItem.periodSpanDays}d Summary)`
                                : fileItem.earliestDate
                              : `${fileItem.earliestDate} → ${fileItem.latestDate}`
                            : 'Catalog Totals';

                        return (
                          <div
                            key={fileItem.groupKey}
                            className={`rounded-2xl border p-3.5 sm:p-4 space-y-3 transition-colors ${
                              isFiltered
                                ? 'bg-emerald-500/10 border-emerald-400/60'
                                : 'bg-slate-950/60 border-slate-700/80'
                            }`}
                          >
                            {/* File Card Header */}
                            <div className="flex items-start justify-between gap-2.5 flex-wrap">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-mono font-extrabold text-sm text-white break-words [overflow-wrap:anywhere]">
                                    {fileItem.fileName}
                                  </span>
                                  {isFiltered && (
                                    <span className="text-[10px] px-2 py-0.5 rounded-md bg-emerald-500 text-slate-950 font-black uppercase">
                                      Active Filter
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-300">
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                                      fileItem.sourceType === 'product_delta'
                                        ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                                        : fileItem.sourceType === 'internal_po'
                                        ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                        : fileItem.sourceType === 'catalog_summary'
                                        ? 'bg-purple-500/15 text-purple-300 border border-purple-500/30'
                                        : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                    }`}
                                  >
                                    {fileItem.sourceBadgeLabel}
                                  </span>
                                  <span>&bull;</span>
                                  <span>{dateRangeText}</span>
                                </div>
                              </div>
                            </div>

                            {/* 2-Column / 3-Column Metric Grid (No Horizontal Scroll) */}
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                              <div className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                                <span className="text-[10px] font-mono uppercase text-slate-300 block truncate">
                                  Rows / SKUs
                                </span>
                                <span className="text-xs sm:text-sm font-mono font-bold text-white tabular-nums block truncate mt-0.5">
                                  {fileItem.rowCount.toLocaleString()} rows ({fileItem.uniqueSkuCount} SKUs)
                                </span>
                              </div>
                              <div className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                                <span className="text-[10px] font-mono uppercase text-emerald-300 block truncate">
                                  Units Sold
                                </span>
                                <span className="text-xs sm:text-sm font-mono font-black text-emerald-400 tabular-nums block truncate mt-0.5">
                                  {fileItem.totalUnits.toLocaleString()} units
                                </span>
                              </div>
                              <div className="col-span-2 sm:col-span-1 bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                                <span className="text-[10px] font-mono uppercase text-amber-300 block truncate">
                                  Revenue
                                </span>
                                <span className="text-xs sm:text-sm font-mono font-bold text-amber-300 tabular-nums block truncate mt-0.5">
                                  ${fileItem.totalRevenue.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </span>
                              </div>
                            </div>

                            {/* File Card Actions */}
                            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  setSelectedSalesFileKey((prev) =>
                                    prev === fileItem.groupKey ? 'ALL' : fileItem.groupKey
                                  );
                                }}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
                                  isFiltered
                                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                                    : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
                                }`}
                              >
                                {isFiltered ? 'Showing Only This File' : 'Filter Report'}
                              </button>

                              {isConfirmingDelete ? (
                                <div className="inline-flex items-center gap-1.5 bg-rose-500/15 border border-rose-500/40 px-2.5 py-1 rounded-xl">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleDeleteImportedSalesFile(
                                        fileItem.groupKey,
                                        fileItem.fileName
                                      )
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 text-xs font-black cursor-pointer"
                                  >
                                    Confirm Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteFileKey(null)}
                                    className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    setConfirmDeleteFileKey(fileItem.groupKey);
                                  }}
                                  className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                                  title={`Delete sales records imported from ${fileItem.fileName}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Delete File</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN 2: TRENDS & BREAKDOWN (Zero Horizontal Scrolling)       */}
            {/* ============================================================== */}
            {salesSubView === 'trends' && (
              <div className="space-y-4">
                {/* Compact Period Selector Card */}
                <div className="bg-slate-900 border border-slate-700 rounded-2xl p-3.5 sm:p-4 space-y-3 shadow-lg">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-white">
                      Active Timeframe: <span className="text-emerald-300 font-mono">{activePeriodLabel}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSalesSubView('top_sellers');
                      }}
                      className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black cursor-pointer transition-colors"
                    >
                      View Top Selling Items ({filteredTopSellerRows.length})
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                    {(
                      [
                        { id: 'all', label: 'All Dates', units: periodTotalsSummary.allUnits },
                        { id: 'day', label: 'Day (24h)', units: periodTotalsSummary.dayUnits },
                        { id: 'week', label: 'Week (7d)', units: periodTotalsSummary.weekUnits },
                        { id: 'month', label: 'Month (30d)', units: periodTotalsSummary.monthUnits },
                        { id: 'year', label: 'Year (365d)', units: periodTotalsSummary.yearUnits },
                        { id: 'custom', label: 'Custom Range', units: periodTotalsSummary.customUnits },
                      ] as const
                    ).map((tab) => {
                      const isActive = topSellersPeriod === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setTopSellersPeriod(tab.id);
                          }}
                          className={`p-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                            isActive
                              ? 'bg-emerald-500/15 border-emerald-400/60 text-white shadow-sm'
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                          }`}
                        >
                          <span className="text-xs font-extrabold truncate">{tab.label}</span>
                          <span
                            className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 ${
                              isActive
                                ? 'bg-emerald-500 text-slate-950'
                                : 'bg-slate-900 text-slate-300'
                            }`}
                          >
                            {tab.units.toLocaleString()} u
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {topSellersPeriod === 'custom' && (
                    <div className="p-3 rounded-2xl bg-slate-950 border border-emerald-500/30 flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                        <Calendar className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>Custom Date Range:</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="text-[11px] font-mono text-slate-400">From</label>
                        <input
                          type="date"
                          value={customStartDate}
                          onChange={(e) => setCustomStartDate(e.target.value)}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="text-[11px] font-mono text-slate-400">To</label>
                        <input
                          type="date"
                          value={customEndDate}
                          onChange={(e) => setCustomEndDate(e.target.value)}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                        />
                      </div>
                      <span className="text-[11px] font-mono text-slate-400">
                        ({effectivePeriodDays} day window &bull; {periodTotalsSummary.customUnits.toLocaleString()} units sold)
                      </span>
                    </div>
                  )}
                </div>

                {/* Daily / Monthly Sales Trend Chart (Zero Horizontal Scroll) */}
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl flex flex-col justify-between space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <h4 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                        <BarChart3 className="w-4 h-4 text-emerald-400" />
                        <span>
                          {effectiveTrendGranularity === 'month'
                            ? 'Monthly Sales Breakdown (Jan–Dec)'
                            : 'Sales Trend by Date'}
                        </span>
                      </h4>
                      <p className="text-[11px] text-slate-300">
                        {effectiveTrendGranularity === 'month'
                          ? `Month-by-month sales across ${activePeriodLabel}`
                          : `Daily sales activity across ${activePeriodLabel}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setSalesTrendGranularity('month');
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                            effectiveTrendGranularity === 'month'
                              ? 'bg-sky-500 text-slate-950'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          By Month
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setSalesTrendGranularity('day');
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                            effectiveTrendGranularity === 'day'
                              ? 'bg-sky-500 text-slate-950'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          By Day
                        </button>
                      </div>

                      <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
                        <button
                          type="button"
                          onClick={() => setSalesTrendMetric('revenue')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                            salesTrendMetric === 'revenue'
                              ? 'bg-amber-500 text-slate-950'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Revenue ($)
                        </button>
                        <button
                          type="button"
                          onClick={() => setSalesTrendMetric('units')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                            salesTrendMetric === 'units'
                              ? 'bg-emerald-500 text-slate-950'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Units Sold
                        </button>
                      </div>
                    </div>
                  </div>

                  {salesTrendBuckets.length === 0 ? (
                    <div className="py-10 text-center bg-slate-950/60 border border-slate-800/80 rounded-2xl">
                      <p className="text-xs font-bold text-slate-300">
                        Catalog Cumulative Totals Active
                      </p>
                      <p className="text-[11px] text-slate-400 mt-1 max-w-xs mx-auto">
                        Upload a POS Sales CSV with dates to view day-by-day or monthly bar chart trends.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="h-48 bg-slate-950 border border-slate-800/80 rounded-2xl p-3 flex items-end gap-1 sm:gap-1.5 overflow-hidden">
                        {(() => {
                          const visibleBuckets = salesTrendBuckets.slice(-12);
                          const maxVal = Math.max(
                            1,
                            ...visibleBuckets.map((b) =>
                              salesTrendMetric === 'revenue' ? b.revenue : b.units
                            )
                          );
                          return visibleBuckets.map((bucket) => {
                            const val =
                              salesTrendMetric === 'revenue' ? bucket.revenue : bucket.units;
                            const heightPct = Math.max(8, Math.round((val / maxVal) * 100));
                            const isBucketSelected =
                              topSellersPeriod === 'custom' &&
                              customStartDate === bucket.startDateYmd &&
                              customEndDate === bucket.endDateYmd;

                            return (
                              <div
                                key={bucket.dateKey}
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  if (isBucketSelected) {
                                    const restorePeriod =
                                      trendsIsolatedBucket &&
                                      trendsIsolatedBucket.prevPeriod !== 'custom'
                                        ? trendsIsolatedBucket.prevPeriod
                                        : 'all';
                                    if (trendsIsolatedBucket) {
                                      setCustomStartDate(trendsIsolatedBucket.prevStartDate);
                                      setCustomEndDate(trendsIsolatedBucket.prevEndDate);
                                    }
                                    setTopSellersPeriod(restorePeriod);
                                    setTrendsIsolatedBucket(null);
                                  } else {
                                    setTrendsIsolatedBucket({
                                      dateKey: bucket.dateKey,
                                      startDateYmd: bucket.startDateYmd,
                                      endDateYmd: bucket.endDateYmd,
                                      granularity: effectiveTrendGranularity,
                                      prevPeriod:
                                        topSellersPeriod === 'custom'
                                          ? trendsIsolatedBucket?.prevPeriod || 'all'
                                          : topSellersPeriod,
                                      prevStartDate: customStartDate,
                                      prevEndDate: customEndDate,
                                    });
                                    setCustomStartDate(bucket.startDateYmd);
                                    setCustomEndDate(bucket.endDateYmd);
                                    setTopSellersPeriod('custom');
                                  }
                                }}
                                title={
                                  isBucketSelected
                                    ? `${bucket.label}: ${bucket.units.toLocaleString()} units • $${bucket.revenue.toFixed(2)} revenue (Tap again to deselect ${bucket.label})`
                                    : `${bucket.label}: ${bucket.units.toLocaleString()} units • $${bucket.revenue.toFixed(2)} revenue (Tap to filter to ${bucket.label})`
                                }
                                className="flex-1 min-w-0 h-full flex flex-col justify-end items-center gap-1 group cursor-pointer"
                              >
                                <span className="text-[9px] font-mono text-slate-300 group-hover:text-white truncate max-w-full">
                                  {salesTrendMetric === 'revenue'
                                    ? `$${Math.round(bucket.revenue).toLocaleString()}`
                                    : bucket.units.toLocaleString()}
                                </span>
                                <div className="w-full flex-1 flex items-end">
                                  <div
                                    style={{ height: `${heightPct}%` }}
                                    className={`w-full rounded-t-lg transition-all ${
                                      isBucketSelected
                                        ? salesTrendMetric === 'revenue'
                                          ? 'bg-amber-400 ring-2 ring-amber-300/80'
                                          : 'bg-emerald-400 ring-2 ring-emerald-300/80'
                                        : salesTrendMetric === 'revenue'
                                        ? 'bg-amber-500/80 group-hover:bg-amber-400'
                                        : 'bg-emerald-500/80 group-hover:bg-emerald-400'
                                    }`}
                                  />
                                </div>
                                <span
                                  className={`text-[9px] font-mono truncate max-w-full ${
                                    isBucketSelected
                                      ? 'text-amber-300 font-extrabold'
                                      : 'text-slate-300'
                                  }`}
                                >
                                  {bucket.label}
                                </span>
                              </div>
                            );
                          });
                        })()}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-300 px-1">
                        <span>
                          Showing {Math.min(12, salesTrendBuckets.length)} active{' '}
                          {effectiveTrendGranularity === 'month'
                            ? `month${salesTrendBuckets.length === 1 ? '' : 's'}`
                            : `sales date${salesTrendBuckets.length === 1 ? '' : 's'}`}
                        </span>
                        <span>
                          {salesTrendBuckets.length === 1 &&
                          topSellersPeriod === 'custom' &&
                          customStartDate === salesTrendBuckets[0].startDateYmd &&
                          customEndDate === salesTrendBuckets[0].endDateYmd
                            ? `Tap the bar again to deselect that ${
                                effectiveTrendGranularity === 'month' ? 'month' : 'date'
                              }`
                            : `Tap any bar to isolate that ${
                                effectiveTrendGranularity === 'month' ? 'month' : 'date'
                              } (tap again to deselect)`}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Category & Vendor Breakdown Card */}
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl flex flex-col justify-between space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <h4 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                        <Layers className="w-4 h-4 text-amber-400" />
                        <span>
                          {salesBreakdownBy === 'category'
                            ? 'Category Breakdown'
                            : 'Vendor Breakdown'}
                        </span>
                      </h4>
                      <p className="text-[11px] text-slate-300">
                        Tap a {salesBreakdownBy} row to expand the list of items sold
                      </p>
                    </div>
                    <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setSalesBreakdownBy('category');
                          setTopSellersVendor('ALL');
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                          salesBreakdownBy === 'category'
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        By Category ({categoryBreakdownRows.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setSalesBreakdownBy('vendor');
                          setTopSellersCategory('ALL');
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                          salesBreakdownBy === 'vendor'
                            ? 'bg-sky-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        By Vendor ({vendorBreakdownRows.length})
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {(salesBreakdownBy === 'category'
                      ? categoryBreakdownRows
                      : vendorBreakdownRows
                    ).map((item) => {
                      const isSelected =
                        salesBreakdownBy === 'category'
                          ? topSellersCategory === item.category
                          : topSellersVendor === item.category;
                      const groupSoldItems = isSelected
                        ? allTopSellerRows
                            .filter((r) =>
                              salesBreakdownBy === 'category'
                                ? ((r.category || 'Uncategorized').trim() || 'Uncategorized') ===
                                  item.category
                                : ((r.vendor || 'Unassigned').trim() || 'Unassigned') ===
                                  item.category
                            )
                            .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold)
                        : [];

                      return (
                        <div
                          key={item.category}
                          className={`w-full rounded-2xl border transition-all overflow-hidden ${
                            isSelected
                              ? 'bg-amber-500/10 border-amber-400/60'
                              : 'bg-slate-950 border-slate-800/80 hover:border-slate-700'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              if (salesBreakdownBy === 'category') {
                                setTopSellersCategory(isSelected ? 'ALL' : item.category);
                              } else {
                                setTopSellersVendor(isSelected ? 'ALL' : item.category);
                              }
                            }}
                            className="w-full p-3 text-left cursor-pointer space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs flex-wrap">
                              <div className="flex items-center gap-2 min-w-0">
                                <ChevronDown
                                  className={`w-4 h-4 shrink-0 transition-transform ${
                                    isSelected
                                      ? 'rotate-180 text-amber-400'
                                      : 'text-slate-400'
                                  }`}
                                />
                                <span className="font-bold text-white break-words [overflow-wrap:anywhere]">
                                  {item.category}
                                </span>
                                <span className="text-[10px] font-mono text-slate-300 shrink-0">
                                  {item.skuCount} SKU{item.skuCount === 1 ? '' : 's'}
                                </span>
                              </div>
                              <div className="flex items-center gap-2.5 font-mono text-xs shrink-0 ml-auto">
                                <span className="text-emerald-400 font-bold">
                                  {item.unitsSold.toLocaleString()} u
                                </span>
                                <span className="text-amber-300 font-bold">
                                  ${item.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </span>
                                <span className="text-[10px] text-slate-300 w-11 text-right">
                                  {item.sharePct.toFixed(1)}%
                                </span>
                              </div>
                            </div>
                            <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
                              <div
                                style={{ width: `${Math.max(3, Math.min(100, item.sharePct))}%` }}
                                className={`h-full rounded-full ${
                                  salesBreakdownBy === 'category' ? 'bg-amber-400' : 'bg-sky-400'
                                }`}
                              />
                            </div>
                          </button>

                          {isSelected && groupSoldItems.length > 0 && (
                            <div className="border-t border-slate-800/90 bg-slate-950/90 p-3 space-y-2">
                              <div className="flex items-center justify-between text-[11px] font-mono text-slate-300 px-1">
                                <span className="font-bold text-amber-300">
                                  Items Sold in {item.category} ({groupSoldItems.length})
                                </span>
                                <span>Ranked by Revenue</span>
                              </div>
                              <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden">
                                {groupSoldItems.map((prod, idx) => (
                                  <div
                                    key={`${prod.sku}-${idx}`}
                                    className="p-2.5 sm:p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                      <div className="flex items-center gap-2">
                                        <span className="font-mono text-[11px] font-bold text-slate-400 shrink-0">
                                          #{idx + 1}
                                        </span>
                                        <span className="font-bold text-white break-words [overflow-wrap:anywhere]">
                                          {toTitleCase(prod.name)}
                                        </span>
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-300 pl-5">
                                        <span className="text-amber-400 font-semibold">
                                          SKU: {prod.sku}
                                        </span>
                                        {salesBreakdownBy === 'category' && prod.vendor && (
                                          <span className="text-sky-300">
                                            &bull; {prod.vendor}
                                          </span>
                                        )}
                                        {salesBreakdownBy === 'vendor' && prod.category && (
                                          <span className="text-slate-300">
                                            &bull; {prod.category}
                                          </span>
                                        )}
                                        <span className="text-slate-400">
                                          &bull; Stock: {prod.currentStock}
                                        </span>
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-3 font-mono text-xs shrink-0 pl-5 sm:pl-0">
                                      <span className="text-emerald-400 font-extrabold tabular-nums">
                                        {prod.unitsSold.toLocaleString()} u
                                      </span>
                                      <span className="text-amber-300 font-extrabold tabular-nums">
                                        ${prod.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                      </span>
                                      <span
                                        className={`text-[11px] font-bold tabular-nums ${
                                          prod.profit >= 0 ? 'text-sky-300' : 'text-rose-400'
                                        }`}
                                      >
                                        Profit: {prod.profit >= 0 ? '' : '-'}$
                                        {Math.abs(prod.profit).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                      </span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN 3: TOP SELLING ITEMS (Zero Horizontal Scrolling Cards)  */}
            {/* ============================================================== */}
            {salesSubView === 'top_sellers' && (
              <div className="space-y-4">
                {/* Filter & Controls Card */}
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2">
                      <Award className="w-4 h-4 text-amber-400 shrink-0" />
                      <h4 className="text-sm sm:text-base font-extrabold text-white">
                        Top Selling Items ({filteredTopSellerRows.length})
                      </h4>
                      <span className="text-[11px] font-mono text-slate-300">
                        &bull; {activePeriodLabel}
                      </span>
                    </div>

                    {/* Rank By Toggle (Units Sold / Revenue / Profit) */}
                    <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 p-1 rounded-xl shrink-0">
                      <span className="text-[10px] font-mono uppercase text-slate-400 px-2 font-bold">
                        Rank:
                      </span>
                      {(
                        [
                          { id: 'units', label: 'Units' },
                          { id: 'revenue', label: 'Revenue' },
                          { id: 'profit', label: 'Profit' },
                        ] as const
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setTopSellersRankBy(mode.id);
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                            topSellersRankBy === mode.id
                              ? 'bg-amber-500 text-slate-950'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Timeframe / Date Range Selector */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                      {(
                        [
                          { id: 'all', label: 'All Dates', units: periodTotalsSummary.allUnits },
                          { id: 'day', label: 'Day (24h)', units: periodTotalsSummary.dayUnits },
                          { id: 'week', label: 'Week (7d)', units: periodTotalsSummary.weekUnits },
                          { id: 'month', label: 'Month (30d)', units: periodTotalsSummary.monthUnits },
                          { id: 'year', label: 'Year (365d)', units: periodTotalsSummary.yearUnits },
                          { id: 'custom', label: 'Custom Range', units: periodTotalsSummary.customUnits },
                        ] as const
                      ).map((tab) => {
                        const isActive = topSellersPeriod === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setTopSellersPeriod(tab.id);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                              isActive
                                ? 'bg-emerald-500/15 border-emerald-400/60 text-white shadow-sm'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-extrabold truncate">{tab.label}</span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 tabular-nums ${
                                isActive
                                  ? 'bg-emerald-500 text-slate-950'
                                  : 'bg-slate-900 text-slate-300'
                              }`}
                            >
                              {tab.units.toLocaleString()} u
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {topSellersPeriod === 'custom' && (
                      <div className="p-3 rounded-2xl bg-slate-950 border border-emerald-500/30 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                          <Calendar className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span>Custom Date Range:</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-mono text-slate-400">From</label>
                          <input
                            type="date"
                            value={customStartDate}
                            onChange={(e) => setCustomStartDate(e.target.value)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-mono text-slate-400">To</label>
                          <input
                            type="date"
                            value={customEndDate}
                            onChange={(e) => setCustomEndDate(e.target.value)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                        <span className="text-[11px] font-mono text-slate-400">
                          ({effectivePeriodDays} day window &bull; {periodTotalsSummary.customUnits.toLocaleString()} units sold)
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Search + Category, Vendor & ABC Filters */}
                  <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={topSellersSearch}
                        onChange={(e) => setTopSellersSearch(e.target.value)}
                        placeholder="Search SKU, Vendor SKU, Product Name, Category, Vendor..."
                        className="w-full pl-9 pr-14 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-400 focus:outline-none focus:border-amber-400"
                      />
                      {topSellersSearch && (
                        <button
                          type="button"
                          onClick={() => setTopSellersSearch('')}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-amber-400 hover:text-amber-300 cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5">
                        <Filter className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="text-[11px] text-slate-300 font-semibold">Category:</span>
                        <select
                          value={topSellersCategory}
                          onChange={(e) => setTopSellersCategory(e.target.value)}
                          className="bg-transparent text-xs font-bold text-white focus:outline-none cursor-pointer"
                        >
                          <option value="ALL" className="bg-slate-900 text-white">
                            All Categories
                          </option>
                          {topSellersCategories.map((cat) => (
                            <option key={cat} value={cat} className="bg-slate-900 text-white">
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5">
                        <Filter className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        <span className="text-[11px] text-slate-300 font-semibold">Vendor:</span>
                        <select
                          value={topSellersVendor}
                          onChange={(e) => setTopSellersVendor(e.target.value)}
                          className="bg-transparent text-xs font-bold text-white focus:outline-none cursor-pointer"
                        >
                          <option value="ALL" className="bg-slate-900 text-white">
                            All Vendors
                          </option>
                          {topSellersVendors.map((ven) => (
                            <option key={ven} value={ven} className="bg-slate-900 text-white">
                              {ven}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="relative flex items-center">
                        <select
                          value={abcFilter}
                          onChange={(e) => {
                            soundFx.playKeyClick();
                            setAbcFilter(e.target.value as AbcFilterTier);
                          }}
                          aria-label="Filter Sales Report by ABC Tier"
                          className={`appearance-none pl-3 pr-8 py-1.5 rounded-xl text-xs font-mono font-bold border transition-all cursor-pointer focus:outline-none ${
                            abcFilter !== 'ALL'
                              ? abcFilter === 'A'
                                ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                                : abcFilter === 'B'
                                ? 'bg-amber-500 text-slate-950 border-amber-400'
                                : 'bg-slate-200 text-slate-950 border-slate-300'
                              : 'bg-slate-950 hover:bg-slate-800 text-slate-200 border-slate-800'
                          }`}
                        >
                          <option value="ALL" className="bg-slate-900 text-white">
                            All ABC Tiers
                          </option>
                          <option value="A" className="bg-slate-900 text-white">
                            Class A · 80% ({abcSummary.tiers.A.skuCount})
                          </option>
                          <option value="B" className="bg-slate-900 text-white">
                            Class B · 15% ({abcSummary.tiers.B.skuCount})
                          </option>
                          <option value="C" className="bg-slate-900 text-white">
                            Class C · 5% ({abcSummary.tiers.C.skuCount})
                          </option>
                        </select>
                        <ChevronDown
                          className={`w-3.5 h-3.5 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 ${
                            abcFilter !== 'ALL' ? 'text-slate-950' : 'text-slate-400'
                          }`}
                        />
                      </div>

                      {(topSellersCategory !== 'ALL' ||
                        topSellersVendor !== 'ALL' ||
                        abcFilter !== 'ALL' ||
                        topSellersSearch) && (
                        <button
                          type="button"
                          onClick={() => {
                            setTopSellersCategory('ALL');
                            setTopSellersVendor('ALL');
                            setAbcFilter('ALL');
                            setTopSellersSearch('');
                          }}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-amber-300 cursor-pointer"
                        >
                          Reset Filters
                        </button>
                      )}

                      {queuedSkuSet.size > 0 && onOpenScanToOrder && (
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            onOpenScanToOrder();
                          }}
                          className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <ShoppingCart className="w-3.5 h-3.5" />
                          <span>Open Order Queue ({queuedSkuSet.size})</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Ranked Item Cards (No Horizontal Scrolling) */}
                {filteredTopSellerRows.length === 0 ? (
                  <div className="bg-slate-900 border border-slate-700 rounded-3xl py-14 px-4 text-center space-y-3 shadow-xl">
                    <TrendingUp className="w-10 h-10 text-slate-500 mx-auto" />
                    <p className="text-sm font-bold text-white">
                      No Sales Recorded for {activePeriodLabel}
                    </p>
                    <p className="text-xs text-slate-300 max-w-md mx-auto leading-relaxed">
                      Import updated product quantities to calculate sales deltas or switch the timeframe filter to <strong className="text-emerald-300">All Dates</strong>.
                    </p>
                    <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                      {topSellersPeriod !== 'all' && periodTotalsSummary.allUnits > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setTopSellersPeriod('all');
                          }}
                          className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black inline-flex items-center gap-2 transition-all cursor-pointer"
                        >
                          <Calendar className="w-4 h-4" />
                          <span>Show All Dates ({periodTotalsSummary.allUnits.toLocaleString()} Units)</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredTopSellerRows.map((row) => {
                      const isQueued = queuedSkuSet.has(row.sku);
                      const isUnderMin =
                        row.minStock !== undefined &&
                        row.minStock > 0 &&
                        row.currentStock < row.minStock;
                      const rowAbc = row.catalogItem
                        ? getItemAbcAnalysis(row.catalogItem, abcMap).abcClass
                        : abcMap.get(row.sku.trim().toLowerCase())?.abcClass || 'C';

                      return (
                        <div
                          key={`${row.sku}-${row.rank}`}
                          className="bg-slate-900 border border-slate-700 rounded-2xl p-3.5 sm:p-4 shadow-md space-y-3"
                        >
                          {/* Top Item Info & Reorder Button */}
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-start gap-2">
                                <span
                                  className={`inline-flex items-center justify-center px-2 py-0.5 rounded-lg font-mono font-black text-xs shrink-0 mt-0.5 ${
                                    row.rank === 1
                                      ? 'bg-amber-500 text-slate-950'
                                      : row.rank === 2
                                      ? 'bg-slate-300 text-slate-950'
                                      : row.rank === 3
                                      ? 'bg-amber-700 text-white'
                                      : 'bg-slate-800 text-slate-200 border border-slate-700'
                                  }`}
                                >
                                  #{row.rank}
                                </span>
                                <h5 className="text-sm sm:text-base font-extrabold text-white leading-snug break-words [overflow-wrap:anywhere]">
                                  {toTitleCase(row.name)}
                                </h5>
                              </div>

                              {/* SKU, ABC Class, Category & Vendor */}
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono">
                                <span className="text-amber-400 font-bold">
                                  SKU: {row.sku}
                                </span>
                                {row.vendorSku && (
                                  <span className="text-slate-300">
                                    V-SKU: {row.vendorSku}
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold border ${getAbcBadgeClasses(
                                    rowAbc
                                  )}`}
                                >
                                  Class {rowAbc}
                                </span>
                                <span className="text-slate-300 font-sans font-semibold">
                                  {row.category || 'Uncategorized'}
                                </span>
                                {row.vendor && (
                                  <span className="text-amber-300/90">
                                    &bull; {row.vendor}
                                  </span>
                                )}
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleQueueTopSellerRow(row);
                              }}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 shrink-0 transition-all cursor-pointer ${
                                isQueued
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                  : 'bg-amber-500 hover:bg-amber-400 text-slate-950 font-black shadow-sm'
                              }`}
                              title={`Queue ${row.suggestedReorderQty} units for reorder`}
                            >
                              {isQueued ? (
                                <>
                                  <Check className="w-3.5 h-3.5 shrink-0" />
                                  <span>Queued ({row.suggestedReorderQty})</span>
                                </>
                              ) : (
                                <>
                                  <Plus className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
                                  <span>+ Order ({row.suggestedReorderQty})</span>
                                </>
                              )}
                            </button>
                          </div>

                          {/* 2-Column Metric Grid (Zero Horizontal Scroll) */}
                          <div className="grid grid-cols-2 gap-2">
                            {/* Box 1: Units Sold & Velocity */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-300 block truncate">
                                Units Sold &amp; Velocity
                              </span>
                              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                                <span className="text-sm sm:text-base font-mono font-black text-emerald-400 tabular-nums truncate">
                                  {row.unitsSold.toLocaleString()} u
                                </span>
                                <span className="text-[11px] font-mono text-slate-300 tabular-nums shrink-0">
                                  {row.avgDailySales.toFixed(2)}/d
                                </span>
                              </div>
                            </div>

                            {/* Box 2: Sales Revenue */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-amber-300 block truncate">
                                Sales Revenue
                              </span>
                              <span className="text-sm sm:text-base font-mono font-extrabold text-amber-300 tabular-nums block truncate mt-0.5">
                                ${row.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            </div>

                            {/* Box 3: Est. Profit */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-sky-300 block truncate">
                                Est. Profit
                              </span>
                              <span
                                className={`text-sm sm:text-base font-mono font-extrabold tabular-nums block truncate mt-0.5 ${
                                  row.profit >= 0 ? 'text-sky-400' : 'text-rose-400'
                                }`}
                              >
                                {row.profit >= 0 ? '' : '-'}$
                                {Math.abs(row.profit).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            </div>

                            {/* Box 4: In Stock & Min Par */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                                In Stock
                              </span>
                              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                                <span
                                  className={`text-sm sm:text-base font-mono font-extrabold tabular-nums truncate ${
                                    isUnderMin ? 'text-rose-400' : 'text-white'
                                  }`}
                                >
                                  {row.currentStock}
                                  {row.minStock !== undefined && row.minStock > 0
                                    ? ` (Min: ${row.minStock})`
                                    : ''}
                                </span>
                                {row.lastSoldAt && (
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                    {new Date(row.lastSoldAt).toLocaleDateString([], {
                                      month: 'short',
                                      day: 'numeric',
                                    })}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN 4: TRANSACTION LOG (Zero Horizontal Scrolling Cards)    */}
            {/* ============================================================== */}
            {salesSubView === 'transactions' && (
              <div className="space-y-4">
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                        <Receipt className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>Imported Quantity Sales Log ({filteredSalesLogRows.length})</span>
                      </h4>
                      <p className="text-[11px] text-slate-300 mt-0.5">
                        Chronological log of sales calculated from imported quantity comparisons (Prev Import + Received &minus; New Qty)
                      </p>
                    </div>
                  </div>

                  {/* Timeframe / Date Range Selector */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                      {(
                        [
                          { id: 'all', label: 'All Dates', units: periodTotalsSummary.allUnits },
                          { id: 'day', label: 'Day (24h)', units: periodTotalsSummary.dayUnits },
                          { id: 'week', label: 'Week (7d)', units: periodTotalsSummary.weekUnits },
                          { id: 'month', label: 'Month (30d)', units: periodTotalsSummary.monthUnits },
                          { id: 'year', label: 'Year (365d)', units: periodTotalsSummary.yearUnits },
                          { id: 'custom', label: 'Custom Range', units: periodTotalsSummary.customUnits },
                        ] as const
                      ).map((tab) => {
                        const isActive = topSellersPeriod === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setTopSellersPeriod(tab.id);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                              isActive
                                ? 'bg-emerald-500/15 border-emerald-400/60 text-white shadow-sm'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-extrabold truncate">{tab.label}</span>
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 tabular-nums ${
                                isActive
                                  ? 'bg-emerald-500 text-slate-950'
                                  : 'bg-slate-900 text-slate-300'
                              }`}
                            >
                              {tab.units.toLocaleString()} u
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {topSellersPeriod === 'custom' && (
                      <div className="p-3 rounded-2xl bg-slate-950 border border-emerald-500/30 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                          <Calendar className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span>Custom Date Range:</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-mono text-slate-400">From</label>
                          <input
                            type="date"
                            value={customStartDate}
                            onChange={(e) => setCustomStartDate(e.target.value)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-mono text-slate-400">To</label>
                          <input
                            type="date"
                            value={customEndDate}
                            onChange={(e) => setCustomEndDate(e.target.value)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-400"
                          />
                        </div>
                        <span className="text-[11px] font-mono text-slate-400">
                          ({effectivePeriodDays} day window &bull; {periodTotalsSummary.customUnits.toLocaleString()} units sold)
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Transaction Search Bar */}
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={topSellersSearch}
                      onChange={(e) => setTopSellersSearch(e.target.value)}
                      placeholder="Search transactions by SKU, Product Name, Category, or File Name..."
                      className="w-full pl-9 pr-14 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-400 focus:outline-none focus:border-amber-400"
                    />
                    {topSellersSearch && (
                      <button
                        type="button"
                        onClick={() => setTopSellersSearch('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-amber-400 hover:text-amber-300 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {filteredSalesLogRows.length === 0 ? (
                  <div className="bg-slate-900 border border-slate-700 rounded-3xl py-12 px-4 text-center text-xs text-slate-300 shadow-xl space-y-2">
                    <p className="font-bold text-white">No Imported Quantity Sales Logged Yet</p>
                    <p className="text-slate-400 max-w-md mx-auto">
                      Import updated product quantities to automatically calculate and log stock-drop sales comparisons.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredSalesLogRows.slice(0, salesLogLimit).map((log) => (
                      <div
                        key={log.id}
                        className="bg-slate-900 border border-slate-700 rounded-2xl p-3.5 sm:p-4 shadow-md space-y-3"
                      >
                        {/* Top Header: Product Name, SKU, Date & Source */}
                        <div className="space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <h5 className="text-sm sm:text-base font-extrabold text-white leading-snug break-words [overflow-wrap:anywhere] flex-1">
                              {toTitleCase(log.name)}
                            </h5>
                            <span className="text-xs font-mono text-slate-300 shrink-0">
                              {log.timestamp
                                ? new Date(log.timestamp).toLocaleDateString([], {
                                    year: 'numeric',
                                    month: 'short',
                                    day: 'numeric',
                                  })
                                : '—'}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-amber-400">SKU: {log.sku}</span>
                              <span className="text-slate-300 font-sans font-semibold">
                                &bull; {log.category}
                              </span>
                            </div>

                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                                log.source === 'product_delta'
                                  ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                                  : log.source === 'internal_po'
                                  ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                  : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              }`}
                            >
                              {log.source === 'product_delta'
                                ? 'Import Delta'
                                : log.source === 'internal_po'
                                ? `${log.destination || 'Internal'} PO${log.poNumber ? ` #${log.poNumber}` : ''}`
                                : 'POS Sales CSV'}
                            </span>
                          </div>

                          {log.sourceFileName && (
                            <div className="text-[11px] font-mono text-slate-300 break-all">
                              File: {log.sourceFileName}
                            </div>
                          )}
                        </div>

                        {/* 2-Column Metric Grid (Zero Horizontal Scroll) */}
                        <div className="grid grid-cols-2 gap-2">
                          <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                            <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-300 block truncate">
                              Qty Sold
                            </span>
                            <span className="text-sm sm:text-base font-mono font-black text-emerald-400 tabular-nums block truncate mt-0.5">
                              {log.qtySold.toLocaleString()} units
                            </span>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                              Unit Price
                            </span>
                            <span className="text-sm sm:text-base font-mono font-bold text-slate-200 tabular-nums block truncate mt-0.5">
                              ${log.unitPrice.toFixed(2)}
                            </span>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                            <span className="text-[10px] font-mono uppercase tracking-wider text-amber-300 block truncate">
                              Revenue
                            </span>
                            <span className="text-sm sm:text-base font-mono font-extrabold text-amber-300 tabular-nums block truncate mt-0.5">
                              ${log.revenue.toFixed(2)}
                            </span>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                            <span className="text-[10px] font-mono uppercase tracking-wider text-sky-300 block truncate">
                              Est. Profit
                            </span>
                            <span className="text-sm sm:text-base font-mono font-extrabold text-sky-400 tabular-nums block truncate mt-0.5">
                              ${log.profit.toFixed(2)}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}

                    {filteredSalesLogRows.length > salesLogLimit && (
                      <div className="p-3 text-center">
                        <button
                          type="button"
                          onClick={() => setSalesLogLimit((prev) => prev + 100)}
                          className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-amber-300 cursor-pointer"
                        >
                          Show More Transactions ({filteredSalesLogRows.length - salesLogLimit} remaining)
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ============================================================== */}
            {/* SCREEN 5: SALES FORECASTING (7d / 14d / 30d / 90d Horizons)    */}
            {/* ============================================================== */}
            {salesSubView === 'forecast' && (
              <div className="space-y-4">
                {/* Forecast Controls & Executive KPIs Card */}
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3.5 border-b border-slate-800">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
                          <TrendingUp className="w-5 h-5 text-emerald-400 shrink-0" />
                          <span>Sales &amp; Demand Forecasting ({forecastHorizonDays}-Day Horizon)</span>
                        </h3>
                        <span className="px-2.5 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[11px] font-mono font-bold">
                          Weighted Velocity Model
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1">
                        Projects unit demand, revenue, estimated profit, and stockout dates over the next {forecastHorizonDays} days using recent and historical sales velocity.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {forecastSummary.recommendedOrderSkuCount > 0 && (
                        <button
                          type="button"
                          onClick={handleQueueAllForecastShortages}
                          className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-sm"
                        >
                          <ShoppingCart className="w-3.5 h-3.5 shrink-0 stroke-[2.25]" />
                          <span>
                            Queue {forecastSummary.recommendedOrderSkuCount} Shortage SKU
                            {forecastSummary.recommendedOrderSkuCount === 1 ? '' : 's'} (
                            {forecastSummary.totalRecommendedOrderUnits.toLocaleString()} u)
                          </span>
                        </button>
                      )}
                      {onOpenAutoReorder && (
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            onOpenAutoReorder();
                          }}
                          className="px-3.5 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-400/40 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                          <span>Auto-Reorder Analyzer</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleExportForecastCsv}
                        disabled={filteredForecastRows.length === 0}
                        className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span>Export Forecast CSV</span>
                      </button>
                    </div>
                  </div>

                  {/* Selectable Forecast Horizon Buttons (7d / 14d / 30d / 90d) */}
                  <div className="space-y-2">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-slate-300 font-bold block">
                      Select Forecast Projection Horizon
                    </span>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(
                        [
                          { days: 7 as const, label: '7-Day Forecast', sub: '1 Week' },
                          { days: 14 as const, label: '14-Day Forecast', sub: '2 Weeks' },
                          { days: 30 as const, label: '30-Day Forecast', sub: '1 Month' },
                          { days: 90 as const, label: '90-Day Forecast', sub: '1 Quarter' },
                        ]
                      ).map((h) => {
                        const isActive = forecastHorizonDays === h.days;
                        return (
                          <button
                            key={h.days}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setForecastHorizonDays(h.days);
                            }}
                            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
                              isActive
                                ? 'bg-emerald-500/15 border-emerald-400/70 text-white shadow-sm'
                                : 'bg-slate-950 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs sm:text-sm font-extrabold truncate">
                              {h.label}
                            </span>
                            <span
                              className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded shrink-0 ${
                                isActive
                                  ? 'bg-emerald-500 text-slate-950'
                                  : 'bg-slate-900 text-slate-300'
                              }`}
                            >
                              {h.sub}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 4 Forecast Executive KPI Cards */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                    <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-3.5 min-w-0">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300 block truncate">
                        Projected Units ({forecastHorizonDays}d)
                      </span>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="text-lg sm:text-2xl font-black font-mono text-emerald-400 tabular-nums truncate">
                          {forecastSummary.totalProjectedUnits.toLocaleString()}
                        </span>
                        <span className="text-xs text-slate-300 shrink-0">units</span>
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono block mt-0.5 truncate">
                        Across {filteredForecastRows.length} active SKUs
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-3.5 min-w-0">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300 block truncate">
                        Projected Revenue ({forecastHorizonDays}d)
                      </span>
                      <div className="mt-1">
                        <span className="text-lg sm:text-2xl font-black font-mono text-amber-400 tabular-nums block truncate">
                          $
                          {forecastSummary.totalProjectedRevenue.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono block mt-0.5 truncate">
                        ~${(forecastSummary.totalProjectedRevenue / forecastHorizonDays).toFixed(2)} / day avg
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-sky-500/30 rounded-2xl p-3.5 min-w-0">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-sky-300 block truncate">
                        Projected Est. Profit
                      </span>
                      <div className="mt-1">
                        <span className="text-lg sm:text-2xl font-black font-mono text-sky-400 tabular-nums block truncate">
                          $
                          {forecastSummary.totalProjectedProfit.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono block mt-0.5 truncate">
                        {forecastSummary.acceleratingCount} accelerating SKU
                        {forecastSummary.acceleratingCount === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div className="bg-slate-950 border border-rose-500/30 rounded-2xl p-3.5 min-w-0">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-rose-300 block truncate">
                        Stockout Risk (&le;{forecastHorizonDays}d)
                      </span>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="text-lg sm:text-2xl font-black font-mono text-rose-400 tabular-nums truncate">
                          {forecastSummary.stockoutRiskCount}
                        </span>
                        <span className="text-xs text-rose-200/90 shrink-0">SKUs</span>
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono block mt-0.5 truncate">
                        Need {forecastSummary.totalRecommendedOrderUnits.toLocaleString()} restock units
                      </span>
                    </div>
                  </div>
                </div>

                {/* Category Projected Demand & Revenue Breakdown */}
                {forecastSummary.categoryRows.length > 0 && (
                  <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h4 className="text-xs font-mono uppercase tracking-wider text-sky-300 font-extrabold flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        <span>{forecastHorizonDays}-Day Category Demand &amp; Revenue Forecast</span>
                      </h4>
                      <span className="text-[11px] font-mono text-slate-300">
                        {forecastSummary.categoryRows.length} Categories
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {forecastSummary.categoryRows.slice(0, 8).map((cat) => (
                        <div
                          key={cat.category}
                          className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-white truncate">{cat.category}</span>
                            <span className="font-mono font-bold text-emerald-400 shrink-0">
                              {cat.projectedUnits.toLocaleString()} u &bull; $
                              {cat.projectedRevenue.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-900 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-400"
                              style={{
                                width: `${Math.min(100, Math.max(4, cat.sharePct))}%`,
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Forecast Filters & Sort Bar */}
                <div className="bg-slate-900 border border-slate-700 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3.5">
                  <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={topSellersSearch}
                        onChange={(e) => setTopSellersSearch(e.target.value)}
                        placeholder="Search forecast by SKU, Product Name, Category, or Vendor..."
                        className="w-full pl-9 pr-14 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-400 focus:outline-none focus:border-amber-400"
                      />
                      {topSellersSearch && (
                        <button
                          type="button"
                          onClick={() => setTopSellersSearch('')}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-amber-400 hover:text-amber-300 cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {/* Risk Filter */}
                      <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
                        {(
                          [
                            { id: 'all', label: 'All Forecasted' },
                            {
                              id: 'stockout_risk',
                              label: `Stockout Risk (${forecastSummary.stockoutRiskCount})`,
                            },
                            {
                              id: 'accelerating',
                              label: `Accelerating (${forecastSummary.acceleratingCount})`,
                            },
                          ] as const
                        ).map((rf) => (
                          <button
                            key={rf.id}
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              setForecastRiskFilter(rf.id);
                            }}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                              forecastRiskFilter === rf.id
                                ? 'bg-emerald-500 text-slate-950'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {rf.label}
                          </button>
                        ))}
                      </div>

                      {/* Sort By */}
                      <select
                        value={forecastSortBy}
                        onChange={(e) =>
                          setForecastSortBy(
                            e.target.value as 'demand' | 'revenue' | 'runout' | 'order_qty'
                          )
                        }
                        aria-label="Sort Forecast Items"
                        className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-bold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        <option value="demand">Sort: Projected Units</option>
                        <option value="revenue">Sort: Projected Revenue</option>
                        <option value="runout">Sort: Earliest Runout Date</option>
                        <option value="order_qty">Sort: Recommended Order Qty</option>
                      </select>

                      {/* Category Filter */}
                      <select
                        value={topSellersCategory}
                        onChange={(e) => setTopSellersCategory(e.target.value)}
                        className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer max-w-[160px] truncate"
                      >
                        <option value="ALL">All Categories</option>
                        {topSellersCategories.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Vertical Zero-Horizontal-Scroll Product Forecast Cards */}
                {filteredForecastRows.length === 0 ? (
                  <div className="bg-slate-900 border border-slate-700 rounded-3xl py-14 px-4 text-center space-y-3 shadow-xl">
                    <TrendingUp className="w-10 h-10 text-slate-400 mx-auto" />
                    <p className="text-sm font-bold text-white">No Matching Forecast Items</p>
                    <p className="text-xs text-slate-300 max-w-md mx-auto">
                      Import updated product quantities to calculate stock-drop sales and generate item demand forecasts.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredForecastRows.map((row) => {
                      const isQueued = queuedSkuSet.has(row.sku);
                      const rowAbc = row.catalogItem
                        ? getItemAbcAnalysis(row.catalogItem, abcMap).abcClass
                        : abcMap.get(row.sku.trim().toLowerCase())?.abcClass || 'C';
                      const orderQtyToQueue = Math.max(
                        1,
                        row.recommendedOrderQty || row.projectedUnits
                      );

                      return (
                        <div
                          key={row.sku}
                          className="bg-slate-900 border border-slate-700 rounded-2xl p-3.5 sm:p-4 shadow-md space-y-3"
                        >
                          {/* Top Row: Rank, Product Name, SKU/Badges & + Order Button */}
                          <div className="flex items-start justify-between gap-2.5">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`inline-flex items-center justify-center min-w-[1.5rem] h-6 px-1.5 rounded-lg font-mono text-xs font-black shrink-0 ${
                                    row.rank === 1
                                      ? 'bg-amber-500 text-slate-950'
                                      : row.rank === 2
                                      ? 'bg-slate-300 text-slate-950'
                                      : row.rank === 3
                                      ? 'bg-amber-700 text-white'
                                      : 'bg-slate-950 text-slate-300 border border-slate-800'
                                  }`}
                                >
                                  #{row.rank}
                                </span>
                                <h4 className="text-sm sm:text-base font-extrabold text-white leading-snug break-words [overflow-wrap:anywhere]">
                                  {toTitleCase(row.name)}
                                </h4>
                              </div>

                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono">
                                <span className="text-amber-400 font-bold">SKU: {row.sku}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold border ${getAbcBadgeClasses(
                                    rowAbc
                                  )}`}
                                >
                                  Class {rowAbc}
                                </span>
                                {row.trend === 'accelerating' && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-mono font-extrabold">
                                    Accelerating
                                  </span>
                                )}
                                <span className="text-slate-300 font-sans font-semibold">
                                  {row.category}
                                </span>
                                {row.vendor && (
                                  <span className="text-sky-300">&bull; {row.vendor}</span>
                                )}
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleQueueForecastRow(row);
                              }}
                              className={`px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 shrink-0 transition-all cursor-pointer ${
                                isQueued
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                  : row.isStockoutRisk
                                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black shadow-sm'
                                  : 'bg-sky-500 hover:bg-sky-400 text-slate-950 font-black shadow-sm'
                              }`}
                              title={`Queue ${orderQtyToQueue} units for reorder`}
                            >
                              {isQueued ? (
                                <>
                                  <Check className="w-3.5 h-3.5 shrink-0" />
                                  <span>Queued ({orderQtyToQueue})</span>
                                </>
                              ) : (
                                <>
                                  <Plus className="w-3.5 h-3.5 shrink-0 stroke-[2.5]" />
                                  <span>+ Order ({orderQtyToQueue})</span>
                                </>
                              )}
                            </button>
                          </div>

                          {/* 2x2 Metric Grid (Zero Horizontal Scroll) */}
                          <div className="grid grid-cols-2 gap-2">
                            {/* Box 1: Projected Demand & Daily Velocity */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-300 block truncate">
                                Projected ({forecastHorizonDays}d)
                              </span>
                              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                                <span className="text-sm sm:text-base font-mono font-black text-emerald-400 tabular-nums truncate">
                                  {row.projectedUnits.toLocaleString()} u
                                </span>
                                <span className="text-[11px] font-mono text-slate-300 tabular-nums shrink-0">
                                  {row.weightedDailyVelocity.toFixed(2)}/d
                                </span>
                              </div>
                            </div>

                            {/* Box 2: Projected Revenue & Profit */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-amber-300 block truncate">
                                Proj. Rev &amp; Profit
                              </span>
                              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                                <span className="text-sm sm:text-base font-mono font-extrabold text-amber-300 tabular-nums truncate">
                                  $
                                  {row.projectedRevenue.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </span>
                                <span className="text-[11px] font-mono text-sky-300 tabular-nums shrink-0">
                                  +${row.projectedProfit.toFixed(0)}
                                </span>
                              </div>
                            </div>

                            {/* Box 3: On-Hand Stock & Runout Date */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-300 block truncate">
                                Stock &amp; Runout Date
                              </span>
                              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                                <span
                                  className={`text-sm font-mono font-extrabold tabular-nums truncate ${
                                    row.isStockoutRisk ? 'text-rose-400' : 'text-white'
                                  }`}
                                >
                                  {row.currentStock} in stock
                                </span>
                                <span
                                  className={`text-[10px] font-mono font-bold shrink-0 ${
                                    row.currentStock <= 0
                                      ? 'text-rose-400'
                                      : row.isStockoutRisk
                                      ? 'text-amber-300'
                                      : 'text-emerald-300'
                                  }`}
                                >
                                  {row.currentStock <= 0
                                    ? 'Out Now'
                                    : row.daysOfSupply !== null
                                    ? `${row.estimatedRunoutDate} (${row.daysOfSupply}d)`
                                    : 'Sufficient'}
                                </span>
                              </div>
                            </div>

                            {/* Box 4: Suggested Order Qty */}
                            <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
                              <span className="text-[10px] font-mono uppercase tracking-wider text-sky-300 block truncate">
                                Suggested Order
                              </span>
                              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                                <span
                                  className={`text-sm sm:text-base font-mono font-extrabold tabular-nums truncate ${
                                    row.recommendedOrderQty > 0
                                      ? 'text-sky-300'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  {row.recommendedOrderQty > 0
                                    ? `${row.recommendedOrderQty} u`
                                    : 'Covered'}
                                </span>
                                {row.unitsPerCase > 1 && row.recommendedOrderQty > 0 && (
                                  <span className="text-[10px] font-mono text-slate-300 shrink-0">
                                    {Math.ceil(row.recommendedOrderQty / row.unitsPerCase)} cs (
                                    {row.unitsPerCase}/cs)
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'beverage_lots' && (
          <div className="space-y-4">
            {/* Summary KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
                  Tracked Lots
                </span>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-black font-mono text-white tabular-nums">
                    {beverageLotSummary.totalLots}
                  </span>
                  <span className="text-xs text-slate-400">Active batches</span>
                </div>
              </div>

              <div className="bg-slate-900 border border-rose-500/30 rounded-2xl p-3.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-rose-300 block">
                  Expired Lots
                </span>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-black font-mono text-rose-400 tabular-nums">
                    {beverageLotSummary.expiredCount}
                  </span>
                  <span className="text-xs text-rose-300/80">Pull from shelf</span>
                </div>
              </div>

              <div className="bg-slate-900 border border-amber-500/30 rounded-2xl p-3.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300 block">
                  Rotate Soon (&le;30d)
                </span>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-black font-mono text-amber-400 tabular-nums">
                    {beverageLotSummary.criticalCount + beverageLotSummary.warningCount}
                  </span>
                  <span className="text-xs text-amber-300/80">FEFO priority</span>
                </div>
              </div>

              <div className="bg-slate-900 border border-emerald-500/30 rounded-2xl p-3.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300 block">
                  Fresh Lots (&gt;30d)
                </span>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-black font-mono text-emerald-400 tabular-nums">
                    {beverageLotSummary.freshCount}
                  </span>
                  <span className="text-xs text-emerald-300/80">Good rotation</span>
                </div>
              </div>
            </div>

            {/* Tracked Items Report Card */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
              <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <CalendarClock className="w-4 h-4 text-amber-400 shrink-0" />
                    <h3 className="text-base font-extrabold text-white">
                      Beverage Lots &amp; Expiration ({filteredBeverageLots.length})
                    </h3>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Sorted in FEFO (First Expired, First Out) order across all tracked beverage batches
                  </p>
                </div>

                {/* Export Buttons */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={filteredBeverageLots.length === 0}
                    onClick={() => {
                      soundFx.playCountConfirmed();
                      exportTrackedLotsCsv(filteredBeverageLots);
                      setLotExportToast('Exported Beverage Lots CSV');
                      setTimeout(() => setLotExportToast(null), 3000);
                    }}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 border border-slate-700 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 text-amber-400" />
                    <span>Export CSV</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredBeverageLots.length === 0}
                    onClick={() => {
                      soundFx.playCountConfirmed();
                      exportTrackedLotsPdf(filteredBeverageLots, effectiveBrandName);
                      setLotExportToast('Exported Beverage Lots PDF');
                      setTimeout(() => setLotExportToast(null), 3000);
                    }}
                    className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 cursor-pointer transition-colors shadow-lg shadow-amber-500/20"
                  >
                    <FileText className="w-3.5 h-3.5 stroke-[2.5]" />
                    <span>Export PDF</span>
                  </button>
                </div>
              </div>

              {lotExportToast && (
                <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
                  <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 text-emerald-200 shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-bold flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="leading-snug">{lotExportToast}</span>
                  </div>
                </div>
              )}

              {/* Search & Status Filter Dropdown */}
              <div className="p-4 border-b border-slate-800/80 bg-slate-950/40 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                {(() => {
                  const lotFilterOptions = [
                    { id: 'all' as const, label: 'All Lots', count: evaluatedBeverageLots.length },
                    {
                      id: 'rotation_check' as const,
                      label: 'Check Rotation',
                      count: beverageLotSummary.rotationCheckCount,
                      highlight: beverageLotSummary.rotationCheckCount > 0,
                    },
                    {
                      id: 'action_needed' as const,
                      label: 'Action Needed',
                      count: beverageLotSummary.actionNeededCount,
                    },
                    {
                      id: 'expired' as const,
                      label: 'Expired',
                      count: beverageLotSummary.expiredCount,
                    },
                    {
                      id: 'expiring_soon' as const,
                      label: 'Rotate ≤30d',
                      count:
                        beverageLotSummary.criticalCount + beverageLotSummary.warningCount,
                    },
                    {
                      id: 'fresh' as const,
                      label: 'Fresh',
                      count: beverageLotSummary.freshCount,
                    },
                  ];
                  const activeOption =
                    lotFilterOptions.find((opt) => opt.id === lotStatusFilter) ||
                    lotFilterOptions[0];

                  return (
                    <div className="relative self-start">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setIsLotFilterDropdownOpen((prev) => !prev);
                        }}
                        className={`min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer flex items-center gap-2 ${
                          lotStatusFilter !== 'all'
                            ? 'bg-amber-500/15 border-amber-400 text-amber-300 font-extrabold'
                            : 'bg-slate-950 text-slate-200 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <Filter className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span>
                          Filter: {activeOption.label} ({activeOption.count})
                        </span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                            isLotFilterDropdownOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {isLotFilterDropdownOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-30"
                            onClick={() => setIsLotFilterDropdownOpen(false)}
                          />
                          <div className="absolute left-0 mt-1.5 w-64 rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl shadow-black/80 py-1.5 z-40 divide-y divide-slate-800/60">
                            {lotFilterOptions.map((opt) => {
                              const isSelected = lotStatusFilter === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => {
                                    soundFx.playKeyClick();
                                    setLotStatusFilter(opt.id);
                                    setIsLotFilterDropdownOpen(false);
                                  }}
                                  className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'bg-amber-500/15 text-amber-300 font-black'
                                      : 'text-slate-200 hover:bg-slate-800 font-bold'
                                  }`}
                                >
                                  <span className="truncate">{opt.label}</span>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span
                                      className={`px-2 py-0.5 rounded-md font-mono text-[11px] ${
                                        isSelected
                                          ? 'bg-amber-500 text-slate-950 font-black'
                                          : opt.highlight
                                          ? 'bg-sky-500/20 text-sky-300 border border-sky-400/40 font-extrabold'
                                          : 'bg-slate-800 text-slate-300 font-bold'
                                      }`}
                                    >
                                      {opt.count}
                                    </span>
                                    {isSelected && (
                                      <Check className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                    )}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={lotSearchQuery}
                    onChange={(e) => setLotSearchQuery(e.target.value)}
                    placeholder="Filter product, SKU, lot, location..."
                    className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              {/* Tracked Items Table / List */}
              {filteredBeverageLots.length === 0 ? (
                <div className="py-14 px-4 text-center space-y-2">
                  <CalendarClock className="w-9 h-9 text-slate-600 mx-auto" />
                  <p className="text-sm font-bold text-slate-300">
                    {evaluatedBeverageLots.length === 0
                      ? 'No Tracked Beverage Lots Yet'
                      : 'No Tracked Lots Match Filter'}
                  </p>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    {evaluatedBeverageLots.length === 0
                      ? 'Use the Lot Tracker button on the main screen to decode and log beverage lot codes and expiration dates.'
                      : 'Try clearing the search query or switching the status filter above.'}
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80">
                  {filteredBeverageLots.map((lot) => {
                    const badgeClass =
                      lot.status === 'expired'
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                        : lot.status === 'critical' || lot.status === 'warning'
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                        : lot.status === 'fresh'
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-slate-800 text-slate-300 border-slate-700';

                    const statusLabel =
                      lot.status === 'expired'
                        ? 'EXPIRED'
                        : lot.status === 'critical'
                        ? 'CRITICAL ≤7D'
                        : lot.status === 'warning'
                        ? 'ROTATE ≤30D'
                        : lot.status === 'fresh'
                        ? 'FRESH'
                        : 'LOT RECORD';

                    return (
                      <div
                        key={lot.id}
                        className="p-3.5 sm:p-4 hover:bg-slate-800/40 transition-colors space-y-2.5 min-w-0 w-full"
                      >
                        {/* Top Row: SKU on left, Status Badges on right */}
                        <div className="flex items-center justify-between gap-2 min-w-0 flex-wrap">
                          <span className="font-mono text-xs font-bold text-amber-400 break-all">
                            SKU: {lot.sku}
                          </span>
                          <div className="flex items-center gap-1.5 flex-wrap ml-auto">
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-mono font-extrabold uppercase border shrink-0 ${badgeClass}`}
                            >
                              {statusLabel}
                            </span>
                            {lot.quantity > 0 && lot.rotation.isCheckNeeded && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-mono font-extrabold uppercase bg-sky-500/20 text-sky-300 border border-sky-400/50 shrink-0">
                                CHECK ROTATION
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Product Name, Location & Notes */}
                        <div className="space-y-1 min-w-0">
                          <div className="text-sm font-bold text-white leading-snug break-words">
                            {toTitleCase(lot.productName)}
                          </div>
                          {(lot.location || lot.notes) && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                              {lot.location && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-300">
                                  <MapPin className="w-3 h-3 text-amber-400 shrink-0" />
                                  <span className="break-words">{lot.location}</span>
                                </span>
                              )}
                              {lot.notes && (
                                <span className="text-[11px] text-slate-400 break-words">
                                  Note: {lot.notes}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* 4-Box Lot Details Grid (No horizontal scroll) */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2 pt-1">
                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Lot Code
                            </span>
                            <span className="font-mono text-xs font-bold text-amber-300 block truncate">
                              {lot.lotCode}
                            </span>
                            <span className="block text-[10px] text-slate-400 truncate">
                              {lot.formatLabel}
                              {lot.plantOrLineInfo ? ` • ${lot.plantOrLineInfo}` : ''}
                            </span>
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Packaged Date
                            </span>
                            <span className="text-xs font-semibold text-slate-200 block truncate">
                              {formatReadableDate(lot.productionDate)}
                            </span>
                            {lot.ageDays !== null && (
                              <span className="block text-[10px] font-mono text-slate-400 truncate">
                                Age: {lot.ageDays}d
                              </span>
                            )}
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Best-By / Exp
                            </span>
                            <span
                              className={`text-xs font-extrabold block truncate ${
                                lot.status === 'expired'
                                  ? 'text-rose-300'
                                  : lot.status === 'critical' || lot.status === 'warning'
                                  ? 'text-amber-300'
                                  : 'text-emerald-300'
                              }`}
                            >
                              {lot.expirationDate
                                ? formatReadableDate(lot.expirationDate)
                                : 'No Expiration'}
                            </span>
                            {lot.daysRemaining !== null && (
                              <span className="block text-[10px] font-mono text-slate-300 truncate">
                                {lot.daysRemaining < 0
                                  ? `${Math.abs(lot.daysRemaining)}d past best-by`
                                  : lot.daysRemaining === 0
                                  ? 'Expires today'
                                  : `${lot.daysRemaining}d remaining`}
                              </span>
                            )}
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-2.5 py-1.5 min-w-0">
                            <span className="block text-[10px] font-mono uppercase text-slate-400 truncate">
                              Quantity
                            </span>
                            <span className="font-mono text-xs sm:text-sm font-black text-white tabular-nums block truncate">
                              {lot.quantity}{' '}
                              <span className="text-slate-400 font-normal text-xs">
                                {lot.unitLabel}
                              </span>
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'cost_changes' && (
          <div className="space-y-4 sm:space-y-5">
            {/* Summary KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {/* Total Changed */}
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 sm:p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                    Products Changed
                  </span>
                  <ArrowUpDown className="w-4 h-4 text-sky-400 shrink-0" />
                </div>
                <div className="mt-1.5 font-mono text-2xl sm:text-3xl font-black text-white tabular-nums">
                  {costChangesSummary.totalCount.toLocaleString()}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Tracked across DBF syncs &amp; edits
                </p>
              </div>

              {/* Cost Increased (Up) */}
              <div className="bg-slate-900/90 border border-rose-500/30 rounded-2xl p-3.5 sm:p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-rose-300">
                    Cost Up (▲)
                  </span>
                  <ArrowUpRight className="w-4 h-4 text-rose-400 shrink-0" />
                </div>
                <div className="mt-1.5 font-mono text-2xl sm:text-3xl font-black text-rose-400 tabular-nums">
                  {costChangesSummary.upCount.toLocaleString()}
                </div>
                <p className="mt-1 text-[11px] text-slate-400 font-mono">
                  Avg +${costChangesSummary.avgUpDiff.toFixed(2)} / unit
                </p>
              </div>

              {/* Cost Decreased (Down) */}
              <div className="bg-slate-900/90 border border-emerald-500/30 rounded-2xl p-3.5 sm:p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-emerald-300">
                    Cost Down (▼)
                  </span>
                  <ArrowDownRight className="w-4 h-4 text-emerald-400 shrink-0" />
                </div>
                <div className="mt-1.5 font-mono text-2xl sm:text-3xl font-black text-emerald-400 tabular-nums">
                  {costChangesSummary.downCount.toLocaleString()}
                </div>
                <p className="mt-1 text-[11px] text-slate-400 font-mono">
                  Avg -${costChangesSummary.avgDownDiff.toFixed(2)} / unit
                </p>
              </div>

              {/* Net Stock Valuation Impact */}
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 sm:p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                    Stock Cost Impact
                  </span>
                  <DollarSign className="w-4 h-4 text-amber-400 shrink-0" />
                </div>
                <div
                  className={`mt-1.5 font-mono text-xl sm:text-2xl font-black tabular-nums ${
                    costChangesSummary.netOnHandImpact > 0
                      ? 'text-rose-300'
                      : costChangesSummary.netOnHandImpact < 0
                      ? 'text-emerald-300'
                      : 'text-slate-200'
                  }`}
                >
                  {costChangesSummary.netOnHandImpact > 0 ? '+' : ''}
                  ${costChangesSummary.netOnHandImpact.toFixed(2)}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Net change across on-hand units
                </p>
              </div>
            </div>

            {/* Filter & Action Toolbar */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 sm:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                {/* Direction Filter Tabs */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setCostChangeDirectionFilter('all');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer border ${
                      costChangeDirectionFilter === 'all'
                        ? 'bg-sky-500 text-slate-950 border-sky-400 shadow-sm'
                        : 'bg-slate-950 text-slate-300 border-slate-800 hover:bg-slate-800'
                    }`}
                  >
                    All ({costChangesSummary.totalCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setCostChangeDirectionFilter('up');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer border inline-flex items-center gap-1 ${
                      costChangeDirectionFilter === 'up'
                        ? 'bg-rose-500 text-white border-rose-400 shadow-sm'
                        : 'bg-slate-950 text-rose-300 border-rose-500/30 hover:bg-rose-500/15'
                    }`}
                  >
                    <span>Cost Up ▲ ({costChangesSummary.upCount})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setCostChangeDirectionFilter('down');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer border inline-flex items-center gap-1 ${
                      costChangeDirectionFilter === 'down'
                        ? 'bg-emerald-500 text-slate-950 border-emerald-400 shadow-sm'
                        : 'bg-slate-950 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/15'
                    }`}
                  >
                    <span>Cost Down ▼ ({costChangesSummary.downCount})</span>
                  </button>
                </div>

                {/* Export & Clear Buttons */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={filteredCostChanges.length === 0}
                    onClick={handleExportCostChangesCsv}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-40 text-sky-300 border border-sky-500/30 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>CSV</span>
                  </button>
                  <button
                    type="button"
                    disabled={filteredCostChanges.length === 0}
                    onClick={handleExportCostChangesPdf}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-40 text-amber-300 border border-amber-500/30 text-xs font-bold transition-colors cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>PDF</span>
                  </button>
                  {allCostChanges.length > 0 && (
                    <>
                      {confirmClearCostChanges ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              soundFx.playKeyClick();
                              clearProductCostChangesSync();
                              setConfirmClearCostChanges(false);
                              setCostChangeTick((t) => t + 1);
                            }}
                            className="px-2.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold cursor-pointer"
                          >
                            Confirm Clear
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmClearCostChanges(false)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setConfirmClearCostChanges(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-950 hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 border border-slate-800 text-xs font-bold transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Clear List</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Search + Category / Vendor / Sort Dropdowns */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div className="relative sm:col-span-2 lg:col-span-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={costChangeSearch}
                    onFocus={() => setIsCostChangeSearchFocused(true)}
                    onBlur={() => setIsCostChangeSearchFocused(false)}
                    onChange={(e) => setCostChangeSearch(e.target.value)}
                    placeholder="Search product, SKU, vendor..."
                    className="w-full pl-9 pr-20 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-sky-500"
                  />
                  <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    {costChangeSearch && (
                      <button
                        type="button"
                        onClick={() => setCostChangeSearch('')}
                        className="p-1 text-slate-400 hover:text-white cursor-pointer"
                        title="Clear search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <ScannerKeyboardButton
                      label="Search Cost Changes"
                      placeholder="Search product, SKU, vendor..."
                      value={costChangeSearch}
                      onChange={setCostChangeSearch}
                      compact
                    />
                  </div>
                </div>

                {/* Category Filter */}
                <select
                  value={costChangeCategoryFilter}
                  onChange={(e) => setCostChangeCategoryFilter(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-sky-500"
                >
                  <option value="ALL">All Categories ({costChangeCategories.length})</option>
                  {costChangeCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>

                {/* Vendor Filter */}
                <select
                  value={costChangeVendorFilter}
                  onChange={(e) => setCostChangeVendorFilter(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-sky-500"
                >
                  <option value="ALL">All Vendors ({costChangeVendors.length})</option>
                  {costChangeVendors.map((ven) => (
                    <option key={ven} value={ven}>
                      {ven}
                    </option>
                  ))}
                </select>

                {/* Sort Order */}
                <select
                  value={costChangeSortBy}
                  onChange={(e) =>
                    setCostChangeSortBy(
                      e.target.value as
                        | 'recent'
                        | 'biggest_increase'
                        | 'biggest_decrease'
                        | 'pct_change'
                        | 'name'
                    )
                  }
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 font-semibold focus:outline-none focus:border-sky-500"
                >
                  <option value="recent">Sort: Most Recent</option>
                  <option value="biggest_increase">Sort: Largest $ Increase (▲)</option>
                  <option value="biggest_decrease">Sort: Largest $ Decrease (▼)</option>
                  <option value="pct_change">Sort: Largest % Change</option>
                  <option value="name">Sort: Product Name (A–Z)</option>
                </select>
              </div>
            </div>

            {/* Product Cost Changes List */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                  Products with Cost Changes ({filteredCostChanges.length.toLocaleString()})
                </div>
                <span className="text-[11px] font-mono text-slate-400">
                  Tap Edit to adjust Day / Night prices
                </span>
              </div>

              {filteredCostChanges.length === 0 ? (
                <div className="p-8 sm:p-10 text-center space-y-2.5">
                  <ArrowUpDown className="w-9 h-9 text-slate-600 mx-auto" />
                  <p className="text-sm font-bold text-slate-300">
                    {allCostChanges.length === 0
                      ? 'No Product Cost Changes Detected Yet'
                      : 'No Products Match Current Filter'}
                  </p>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    {allCostChanges.length === 0
                      ? 'Whenever a product cost changes during a MicroBiz DBF sync (PRODUCT.DBF, INVOICE.DBF, PO_HI.DBF), spreadsheet upload, or manual product edit, it will automatically appear here with Up ▲ or Down ▼ indicators.'
                      : 'Try switching the direction filter to All or clearing the search query above.'}
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80">
                  {filteredCostChanges.map((rec) => {
                    const isUp = rec.direction === 'up';
                    const sign = rec.costDiff > 0 ? '+' : '';
                    const catalogItem = catalogItemBySkuMap.get(
                      (rec.sku || '').trim().toLowerCase()
                    );
                    const formattedDate = rec.changedAt
                      ? new Date(rec.changedAt).toLocaleDateString([], {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })
                      : '';
                    const nightMarginPct =
                      rec.sellingPrice && rec.sellingPrice > 0
                        ? (((rec.sellingPrice - rec.newCost) / rec.sellingPrice) * 100).toFixed(1)
                        : null;

                    return (
                      <div
                        key={rec.id}
                        className="p-3.5 sm:p-4 hover:bg-slate-800/40 transition-colors space-y-2.5"
                      >
                        {/* Top Row: SKU + Source on left, UP/DOWN Badge + Edit/Dismiss on right */}
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-xs font-bold text-amber-400">
                              SKU: {rec.sku}
                            </span>
                            {rec.vendorSku && (
                              <span className="font-mono text-[11px] text-slate-400">
                                • V-SKU: {rec.vendorSku}
                              </span>
                            )}
                            {rec.source && (
                              <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 font-mono text-[10px] text-slate-300">
                                {rec.source}
                              </span>
                            )}
                            {formattedDate && (
                              <span className="text-[11px] font-mono text-slate-400">
                                {formattedDate}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 ml-auto">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-mono font-extrabold uppercase border ${
                                isUp
                                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                                  : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              }`}
                            >
                              {isUp ? (
                                <ArrowUpRight className="w-3.5 h-3.5 stroke-[2.5]" />
                              ) : (
                                <ArrowDownRight className="w-3.5 h-3.5 stroke-[2.5]" />
                              )}
                              <span>
                                {isUp ? 'UP ▲' : 'DOWN ▼'} {sign}${rec.costDiff.toFixed(2)} ({sign}
                                {rec.pctChange.toFixed(1)}%)
                              </span>
                            </span>

                            {catalogItem && (
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  onEditProductModal(catalogItem);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 text-sky-300 border border-sky-500/30 text-[11px] font-bold cursor-pointer"
                                title="Edit product cost and selling prices"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                removeProductCostChangeRecord(rec.id);
                                setCostChangeTick((t) => t + 1);
                              }}
                              className="p-1 rounded-lg text-slate-500 hover:text-rose-300 hover:bg-slate-800 transition-colors cursor-pointer"
                              title="Dismiss from cost change list"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Product Name & Vendor / Category metadata */}
                        <div className="flex items-baseline justify-between gap-2 flex-wrap">
                          <div className="text-sm font-bold text-white leading-snug">
                            {toTitleCase(rec.productName)}
                            {rec.size ? (
                              <span className="ml-1.5 text-xs font-mono text-slate-400">
                                ({rec.size})
                              </span>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-400">
                            {rec.vendor && <span>Vendor: {rec.vendor}</span>}
                            {rec.category && (
                              <span>• {formatCategoryDisplay(rec.category)}</span>
                            )}
                          </div>
                        </div>

                        {/* 4-Box Cost Comparison Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5">
                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-3 py-2">
                            <span className="block text-[10px] font-mono uppercase text-slate-400">
                              Previous Cost
                            </span>
                            <span className="font-mono text-sm font-bold text-slate-300 tabular-nums">
                              ${rec.previousCost.toFixed(2)}
                            </span>
                          </div>

                          <div
                            className={`bg-slate-950/90 border rounded-xl px-3 py-2 ${
                              isUp ? 'border-rose-500/30' : 'border-emerald-500/30'
                            }`}
                          >
                            <span className="block text-[10px] font-mono uppercase text-slate-400">
                              New Cost
                            </span>
                            <span
                              className={`font-mono text-sm font-black tabular-nums ${
                                isUp ? 'text-rose-300' : 'text-emerald-300'
                              }`}
                            >
                              ${rec.newCost.toFixed(2)}
                            </span>
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-3 py-2">
                            <span className="block text-[10px] font-mono uppercase text-slate-400">
                              Direction &amp; Delta
                            </span>
                            <span
                              className={`font-mono text-xs sm:text-sm font-extrabold tabular-nums ${
                                isUp ? 'text-rose-400' : 'text-emerald-400'
                              }`}
                            >
                              {isUp ? '▲' : '▼'} {sign}${rec.costDiff.toFixed(2)} ({sign}
                              {rec.pctChange.toFixed(1)}%)
                            </span>
                          </div>

                          <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-3 py-2">
                            <span className="block text-[10px] font-mono uppercase text-slate-400">
                              Day / Night Price
                            </span>
                            <span className="font-mono text-xs font-bold text-sky-300 tabular-nums block truncate">
                              {rec.dayPrice && rec.dayPrice > 0
                                ? `$${rec.dayPrice.toFixed(2)}`
                                : '—'}{' '}
                              /{' '}
                              {rec.sellingPrice && rec.sellingPrice > 0
                                ? `$${rec.sellingPrice.toFixed(2)}`
                                : '—'}
                              {nightMarginPct !== null ? (
                                <span className="text-[10px] text-slate-400 ml-1">
                                  ({nightMarginPct}% mgn)
                                </span>
                              ) : null}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
