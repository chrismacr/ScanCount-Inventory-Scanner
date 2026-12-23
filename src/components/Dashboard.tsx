import React, { useState, useMemo, useEffect } from 'react';
import {
  FolderKanban,
  CheckCircle2,
  AlertTriangle,
  Package,
  Layers,
  MapPin,
  Scan,
  DollarSign,
  ArrowRight,
  Filter,
  Search,
  ChevronDown,
  ChevronUp,
  Download,
  List,
  Calculator,
  ArrowUpDown,
  Plus,
  TrendingUp,
  TrendingDown,
  Pencil,
} from 'lucide-react';
import { InventorySession, InventoryItem } from '../types/inventory';
import { toTitleCase, normalizeSearchQuery, matchesSearch } from '../utils/textUtils';
import { downloadCsvFile } from '../utils/csvParser';
import { soundFx } from '../utils/audio';
import {
  NO_LOCATION_SCANNED_LABEL,
  getStoredActiveScanLocation,
  getItemCountedLocationEntries,
  buildCountedLocationRollups,
} from '../utils/locations';

const DASHBOARD_FILTER_STORAGE_KEY = 'scancount_dashboard_filter_state_v1';

interface SavedDashboardFilterState {
  groupBy: 'category' | 'location';
  searchQuery: string;
  statusFilter: 'all' | 'discrepancy' | 'matched' | 'uncounted';
  sortBy: 'name' | 'expected' | 'counted' | 'variance' | 'skus';
  expandedCategories: string[];
  displayLayout: 'cards' | 'table';
}

let cachedDashboardFilterState: SavedDashboardFilterState | null = null;

function loadSavedDashboardFilterState(): SavedDashboardFilterState {
  if (cachedDashboardFilterState) return cachedDashboardFilterState;
  try {
    const raw = sessionStorage.getItem(DASHBOARD_FILTER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedDashboardFilterState>;
      cachedDashboardFilterState = {
        groupBy: parsed.groupBy || 'category',
        searchQuery: parsed.searchQuery || '',
        statusFilter: parsed.statusFilter || 'all',
        sortBy: parsed.sortBy || 'expected',
        expandedCategories: Array.isArray(parsed.expandedCategories) ? parsed.expandedCategories : [],
        displayLayout: parsed.displayLayout || 'cards',
      };
      return cachedDashboardFilterState;
    }
  } catch {
    // Ignore storage read errors
  }
  return {
    groupBy: 'category',
    searchQuery: '',
    statusFilter: 'all',
    sortBy: 'expected',
    expandedCategories: [],
    displayLayout: 'cards',
  };
}

interface DashboardProps {
  session: InventorySession;
  onOpenCountScreen: (itemToSelect?: InventoryItem) => void;
  onEditProduct?: (item: InventoryItem) => void;
  onSelectCategoryFilter?: (categoryName: string) => void;
  onBackToCatalog?: () => void;
  onUpdateSession?: (updated: InventorySession) => void;
}

interface GroupSummary {
  name: string;
  skuCount: number;
  expectedUnits: number;
  countedUnits: number;
  varianceUnits: number;
  expectedVal: number;
  countedVal: number;
  varianceVal: number;
  matchedCount: number;
  overCount: number;
  underCount: number;
  uncountedCount: number;
  percentCounted: number;
  accuracyRate: number;
  items: InventoryItem[];
}

export function Dashboard({
  session,
  onOpenCountScreen,
  onEditProduct,
  onSelectCategoryFilter,
  onBackToCatalog,
  onUpdateSession,
}: DashboardProps) {
  const initialFilterState = loadSavedDashboardFilterState();
  const [groupBy, setGroupBy] = useState<'category' | 'location'>(() => initialFilterState.groupBy);
  const [searchQuery, setSearchQuery] = useState<string>(() => initialFilterState.searchQuery);
  const [isSearchFocused, setIsSearchFocused] = useState<boolean>(false);
  const isSearchingGroup = isSearchFocused || searchQuery.trim().length > 0;
  const [statusFilter, setStatusFilter] = useState<'all' | 'discrepancy' | 'matched' | 'uncounted'>(
    () => initialFilterState.statusFilter
  );
  const [sortBy, setSortBy] = useState<'name' | 'expected' | 'counted' | 'variance' | 'skus'>(
    () => initialFilterState.sortBy
  );
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    () => new Set(initialFilterState.expandedCategories)
  );
  const [displayLayout, setDisplayLayout] = useState<'cards' | 'table'>(
    () => initialFilterState.displayLayout
  );

  useEffect(() => {
    const nextState: SavedDashboardFilterState = {
      groupBy,
      searchQuery,
      statusFilter,
      sortBy,
      expandedCategories: Array.from(expandedCategories),
      displayLayout,
    };
    cachedDashboardFilterState = nextState;
    try {
      sessionStorage.setItem(DASHBOARD_FILTER_STORAGE_KEY, JSON.stringify(nextState));
    } catch {
      // Ignore storage write errors
    }
  }, [groupBy, searchQuery, statusFilter, sortBy, expandedCategories, displayLayout]);

  // Overall session metrics
  const totalItems = session.items.length;
  const totalExpectedUnits = session.items.reduce((sum, i) => sum + i.expectedQty, 0);
  const totalCountedUnits = session.items.reduce((sum, i) => sum + i.countedQty, 0);
  const netUnitVariance = totalCountedUnits - totalExpectedUnits;
  const overallPercent = totalExpectedUnits > 0 ? Math.min(100, Math.round((totalCountedUnits / totalExpectedUnits) * 100)) : 0;

  // Aggregate by Category or Location (supports multi-location scanned counts via item.locationCounts)
  const groupedData: GroupSummary[] = useMemo(() => {
    const groups: { [key: string]: GroupSummary } = {};

    const ensureGroup = (key: string): GroupSummary => {
      if (!groups[key]) {
        groups[key] = {
          name: key,
          skuCount: 0,
          expectedUnits: 0,
          countedUnits: 0,
          varianceUnits: 0,
          expectedVal: 0,
          countedVal: 0,
          varianceVal: 0,
          matchedCount: 0,
          overCount: 0,
          underCount: 0,
          uncountedCount: 0,
          percentCounted: 0,
          accuracyRate: 0,
          items: [],
        };
      }
      return groups[key];
    };

    session.items.forEach((item) => {
      const cost = item.cost || 0;
      const diff = item.countedQty - item.expectedQty;
      const hasCounted = item.countedQty > 0 || (item.countedQty === 0 && item.lastScannedAt);

      if (groupBy === 'location') {
        const locEntries = getItemCountedLocationEntries(item);
        const primaryLocLower = (item.location || '').trim().toLowerCase();
        const matchingIdx = primaryLocLower
          ? locEntries.findIndex((e) => e.location.trim().toLowerCase() === primaryLocLower)
          : -1;
        const expectedTargetIdx = matchingIdx >= 0 ? matchingIdx : 0;

        locEntries.forEach((entry, idx) => {
          const key = entry.location.trim() || NO_LOCATION_SCANNED_LABEL;
          const g = ensureGroup(key);
          g.skuCount += 1;
          const locExpected = idx === expectedTargetIdx ? item.expectedQty : 0;
          g.expectedUnits += locExpected;
          g.countedUnits += entry.qty;
          g.items.push(item);

          g.expectedVal += locExpected * cost;
          g.countedVal += entry.qty * cost;

          const locDiff = entry.qty - locExpected;
          if (!hasCounted) {
            g.uncountedCount += 1;
          } else if (locDiff === 0) {
            g.matchedCount += 1;
          } else if (locDiff > 0) {
            g.overCount += 1;
          } else {
            g.underCount += 1;
          }
        });
        return;
      }

      const rawKey = item.category;
      const key = (rawKey || '').trim() || 'Uncategorized';
      const g = ensureGroup(key);

      g.skuCount += 1;
      g.expectedUnits += item.expectedQty;
      g.countedUnits += item.countedQty;
      g.items.push(item);

      g.expectedVal += item.expectedQty * cost;
      g.countedVal += item.countedQty * cost;

      if (!hasCounted) {
        g.uncountedCount += 1;
      } else if (diff === 0) {
        g.matchedCount += 1;
      } else if (diff > 0) {
        g.overCount += 1;
      } else {
        g.underCount += 1;
      }
    });

    return Object.values(groups).map((g) => {
      g.varianceUnits = g.countedUnits - g.expectedUnits;
      g.varianceVal = g.countedVal - g.expectedVal;
      g.percentCounted = g.expectedUnits > 0
        ? Math.round((g.countedUnits / g.expectedUnits) * 100)
        : (g.countedUnits > 0 ? 100 : 0);
      g.accuracyRate = g.skuCount > 0
        ? Math.round((g.matchedCount / g.skuCount) * 100)
        : 0;
      return g;
    });
  }, [session.items, groupBy]);

  // Filtered and Sorted Groups
  const processedGroups = useMemo(() => {
    let result = groupedData;

    // Filter by search query
    const q = normalizeSearchQuery(searchQuery);
    if (q) {
      result = result.filter((g) => matchesSearch(g.name, q));
    }

    // Filter by discrepancy status
    if (statusFilter === 'discrepancy') {
      result = result.filter((g) => g.varianceUnits !== 0 || g.overCount > 0 || g.underCount > 0);
    } else if (statusFilter === 'matched') {
      result = result.filter((g) => g.varianceUnits === 0 && g.countedUnits > 0);
    } else if (statusFilter === 'uncounted') {
      result = result.filter((g) => g.countedUnits === 0);
    }

    // Sorting
    return [...result].sort((a, b) => {
      if (sortBy === 'name') {
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'expected') {
        return b.expectedUnits - a.expectedUnits;
      }
      if (sortBy === 'counted') {
        return b.countedUnits - a.countedUnits;
      }
      if (sortBy === 'variance') {
        return Math.abs(b.varianceUnits) - Math.abs(a.varianceUnits);
      }
      if (sortBy === 'skus') {
        return b.skuCount - a.skuCount;
      }
      return 0;
    });
  }, [groupedData, searchQuery, statusFilter, sortBy]);

  // Quick category expand toggle
  const toggleExpand = (catName: string) => {
    soundFx.playKeyClick();
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(catName)) {
        next.delete(catName);
      } else {
        next.add(catName);
      }
      return next;
    });
  };

  const expandAll = () => {
    soundFx.playKeyClick();
    setExpandedCategories(new Set(processedGroups.map((g) => g.name)));
  };

  const collapseAll = () => {
    soundFx.playKeyClick();
    setExpandedCategories(new Set());
  };

  // Quick inline +1 for an item
  const handleAddOneItem = (item: InventoryItem, e: React.MouseEvent) => {
    e.stopPropagation();
    soundFx.playScanSuccess();
    const activeLoc = getStoredActiveScanLocation().trim();
    const scannedLocKey = activeLoc || NO_LOCATION_SCANNED_LABEL;
    const updatedItems = session.items.map((i) => {
      if (i.id === item.id) {
        const currentMap = { ...(i.locationCounts || {}) };
        currentMap[scannedLocKey] = Math.max(0, (currentMap[scannedLocKey] || 0) + 1);
        return {
          ...i,
          countedQty: i.countedQty + 1,
          location: activeLoc || i.location,
          locationCounts: currentMap,
          lastScannedAt: new Date().toISOString(),
        };
      }
      return i;
    });
    if (onUpdateSession) {
      onUpdateSession({
        ...session,
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
    }
  };

  const locationRollupSummary = useMemo(
    () => buildCountedLocationRollups(session.items),
    [session.items]
  );

  // Export category/location summary as CSV
  const handleExportCategorySummary = (format: 'csv' | 'xls') => {
    soundFx.playCountConfirmed();
    const headers = [
      groupBy === 'category' ? 'Category' : 'Location / Bin',
      'SKU Count',
      'Expected Units',
      'Counted Units',
      'Unit Variance',
      'Completion %',
      'Accuracy %',
      'Expected Value ($)',
      'Counted Value ($)',
      'Valuation Variance ($)',
    ];

    const rows = processedGroups.map((g) => [
      `"${g.name.replace(/"/g, '""')}"`,
      g.skuCount,
      g.expectedUnits,
      g.countedUnits,
      g.varianceUnits > 0 ? `+${g.varianceUnits}` : g.varianceUnits,
      `${g.percentCounted}%`,
      `${g.accuracyRate}%`,
      g.expectedVal.toFixed(2),
      g.countedVal.toFixed(2),
      g.varianceVal.toFixed(2),
    ]);

    const grandSku = processedGroups.reduce((s, g) => s + g.skuCount, 0);
    const grandExp = processedGroups.reduce((s, g) => s + g.expectedUnits, 0);
    const grandCnt = processedGroups.reduce((s, g) => s + g.countedUnits, 0);
    const grandVar = grandCnt - grandExp;
    const grandPct = grandExp > 0 ? Math.round((grandCnt / grandExp) * 100) : grandCnt > 0 ? 100 : 0;
    const grandExpVal = processedGroups.reduce((s, g) => s + g.expectedVal, 0);
    const grandCntVal = processedGroups.reduce((s, g) => s + g.countedVal, 0);
    const grandVarVal = grandCntVal - grandExpVal;

    rows.push([
      '"GRAND TOTAL"',
      grandSku,
      grandExp,
      grandCnt,
      grandVar > 0 ? `+${grandVar}` : grandVar,
      `${grandPct}%`,
      '""',
      grandExpVal.toFixed(2),
      grandCntVal.toFixed(2),
      grandVarVal.toFixed(2),
    ]);

    const csvString = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const filename = `ScanCount_${groupBy === 'category' ? 'Category' : 'Location'}_Totals_${new Date().toISOString().slice(0, 10)}`;

    if (format === 'xls') {
      downloadCsvFile(csvString, `${filename}.csv`);
    } else {
      downloadCsvFile(csvString, `${filename}.csv`);
    }
  };

  const matchedCategoriesCount = groupedData.filter((g) => g.varianceUnits === 0 && g.countedUnits > 0).length;
  const discrepantCategoriesCount = groupedData.filter((g) => g.varianceUnits !== 0).length;

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Top Banner & Context */}
      <div className={`${isSearchingGroup ? 'hidden md:flex' : 'flex'} bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-5 shadow-xl flex-col md:flex-row md:items-center justify-between gap-4`}>
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
            <FolderKanban className="w-6 h-6 stroke-[2]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight">
                {groupBy === 'category' ? 'Category Totals & Expected' : 'Location & Bin Totals'}
              </h2>
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-400/10 text-amber-400 border border-amber-400/20">
                {groupedData.length} {groupBy === 'category' ? 'Categories' : 'Locations'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Summary of counted units vs expected book stock broken down by product department
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          {onBackToCatalog && (
            <button
              type="button"
              onClick={onBackToCatalog}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-semibold border border-slate-700/60 flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <List className="w-3.5 h-3.5 text-slate-400" />
              <span>Catalog Table</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleExportCategorySummary('csv')}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-semibold border border-slate-700/60 flex items-center gap-1.5 transition-colors cursor-pointer"
            title="Download category summary spreadsheet"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>Export Totals</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenCountScreen()}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow-md shadow-amber-500/20 transition-all cursor-pointer"
          >
            <Scan className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>Start Counting</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className={`${isSearchingGroup ? 'hidden md:grid' : 'grid'} grid-cols-2 md:grid-cols-4 gap-3 sm:gap-3.5`}>
        {/* Card 1: Total Categories */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between shadow-md min-w-0 overflow-hidden">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">
              {groupBy === 'category' ? 'Total Categories' : 'Total Locations'}
            </span>
            <Layers className="w-4 h-4 text-amber-400 shrink-0 ml-1" />
          </div>
          <div className="my-2 min-w-0">
            <span className="text-xl sm:text-2xl font-extrabold font-mono text-white block truncate">
              {groupedData.length}
            </span>
            <span className="text-xs text-slate-400 block mt-0.5 truncate">
              Covering {totalItems} catalog SKUs
            </span>
          </div>
          <span className="text-[11px] text-slate-500 font-medium">
            Active audit catalog
          </span>
        </div>

        {/* Card 2: Total Units (Counted / Expected) */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between shadow-md min-w-0 overflow-hidden">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">
              Total Units
            </span>
            <Package className="w-4 h-4 text-amber-400 shrink-0 ml-1" />
          </div>
          <div className="my-2 min-w-0">
            <div className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-lg sm:text-xl font-bold font-mono text-white truncate">
                {totalCountedUnits.toLocaleString()}
              </span>
              <span className="text-xs font-mono text-slate-400 truncate">
                / {totalExpectedUnits.toLocaleString()}
              </span>
            </div>
            <div className="w-full bg-slate-950 h-1.5 rounded-full mt-2 overflow-hidden border border-slate-800">
              <div
                className="bg-amber-400 h-full rounded-full transition-all duration-300"
                style={{ width: `${overallPercent}%` }}
              />
            </div>
          </div>
          <span className="text-[11px] text-amber-400 font-semibold font-mono">
            {overallPercent}% Total Counted
          </span>
        </div>

        {/* Card 3: Net Unit Variance */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between shadow-md min-w-0 overflow-hidden">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">
              Net Unit Variance
            </span>
            {netUnitVariance >= 0 ? (
              <TrendingUp className="w-4 h-4 text-blue-400 shrink-0 ml-1" />
            ) : (
              <TrendingDown className="w-4 h-4 text-rose-400 shrink-0 ml-1" />
            )}
          </div>
          <div className="my-2 min-w-0">
            <span
              className={`text-lg sm:text-xl font-bold font-mono truncate block ${
                netUnitVariance === 0
                  ? 'text-emerald-400'
                  : netUnitVariance > 0
                  ? 'text-blue-400'
                  : 'text-rose-400'
              }`}
            >
              {netUnitVariance > 0 ? `+${netUnitVariance.toLocaleString()}` : netUnitVariance.toLocaleString()}
            </span>
            <span className="text-xs text-slate-400 block mt-0.5 truncate">
              Physical minus book count
            </span>
          </div>
          <span className="text-[11px] text-slate-400 truncate block">
            {discrepantCategoriesCount === 0
              ? 'All categories balanced'
              : `${discrepantCategoriesCount} categories with variance`}
          </span>
        </div>

        {/* Card 4: Category Accuracy */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between shadow-md min-w-0 overflow-hidden">
          <div className="flex items-center justify-between text-slate-400">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">
              Reconciled Categories
            </span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 ml-1" />
          </div>
          <div className="my-2 min-w-0">
            <span className="text-lg sm:text-xl font-bold font-mono text-emerald-400 truncate block">
              {matchedCategoriesCount} / {groupedData.length}
            </span>
            <span className="text-xs text-slate-400 block mt-0.5 truncate">
              {groupedData.length > 0
                ? `${Math.round((matchedCategoriesCount / groupedData.length) * 100)}% categories balanced`
                : 'No categories'}
            </span>
          </div>
          <span className="text-[11px] text-slate-400 truncate block">
            {discrepantCategoriesCount > 0 ? `${discrepantCategoriesCount} require review` : 'Zero discrepancies'}
          </span>
        </div>
      </div>

      {/* Category Controls Bar: Grouping, Search, Filters, Sorting */}
      <div className="sticky top-0 z-20 bg-slate-900/95 backdrop-blur-md border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-md">
        {/* Left: Group By toggle & Search */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 max-w-xl">
          {/* Group By Selector */}
          <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800 shrink-0">
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setGroupBy('category');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                groupBy === 'category'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              By Category
            </button>
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setGroupBy('location');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                groupBy === 'location'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              By Location / Bin
            </button>
          </div>

          {/* Search Bar */}
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => {
                setIsSearchFocused(true);
                window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
              }}
              onBlur={() => {
                setTimeout(() => setIsSearchFocused(false), 150);
              }}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (window.scrollY > 0) {
                  window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
                }
              }}
              placeholder={`Search ${groupBy === 'category' ? 'categories' : 'locations'}...`}
              className="w-full pl-8 pr-12 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-base sm:text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Right: Status Filters, Sorting, Expand & Layout Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Status Chips */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                statusFilter === 'all'
                  ? 'bg-amber-500 text-slate-950 font-bold'
                  : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              All ({groupedData.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('discrepancy')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                statusFilter === 'discrepancy'
                  ? 'bg-amber-500 text-slate-950 font-bold'
                  : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              Variances ({discrepantCategoriesCount})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('matched')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                statusFilter === 'matched'
                  ? 'bg-amber-500 text-slate-950 font-bold'
                  : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              Matched ({matchedCategoriesCount})
            </button>
          </div>

          <div className="h-4 w-px bg-slate-800 hidden sm:block" />

          {/* Sort Selector */}
          <div className="flex items-center gap-1.5">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-slate-300 font-medium focus:outline-none focus:border-amber-400 cursor-pointer"
            >
              <option value="expected">Highest Expected</option>
              <option value="counted">Highest Counted</option>
              <option value="variance">Largest Variance</option>
              <option value="name">Name (A-Z)</option>
              <option value="skus">Most SKUs</option>
            </select>
          </div>

          {/* Layout Toggle: Cards vs Table */}
          <div className="flex items-center bg-slate-950 p-0.5 rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => setDisplayLayout('cards')}
              className={`px-2 py-1 rounded text-xs font-semibold cursor-pointer ${
                displayLayout === 'cards' ? 'bg-slate-800 text-amber-400' : 'text-slate-400 hover:text-white'
              }`}
              title="Cards View"
            >
              Cards
            </button>
            <button
              type="button"
              onClick={() => setDisplayLayout('table')}
              className={`px-2 py-1 rounded text-xs font-semibold cursor-pointer ${
                displayLayout === 'table' ? 'bg-slate-800 text-amber-400' : 'text-slate-400 hover:text-white'
              }`}
              title="Table View"
            >
              Table
            </button>
          </div>

          {/* Expand / Collapse All (Cards view only) */}
          {displayLayout === 'cards' && (
            <div className="flex items-center gap-1 text-[11px]">
              <button
                type="button"
                onClick={expandAll}
                className="px-2 py-1 text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                Expand All
              </button>
              <span className="text-slate-600">&bull;</span>
              <button
                type="button"
                onClick={collapseAll}
                className="px-2 py-1 text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                Collapse All
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Counted Totals by Location & Grand Total Summary Card */}
      {locationRollupSummary.rollups.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
                Counted Totals by Location &amp; Grand Total
              </span>
            </div>
            <span className="text-xs font-mono font-extrabold text-amber-400">
              Grand Total: {locationRollupSummary.grandTotal.countedUnits.toLocaleString()} counted /{' '}
              {locationRollupSummary.grandTotal.expectedUnits.toLocaleString()} expected units
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {locationRollupSummary.rollups.map((loc) => (
              <div
                key={loc.location}
                className="px-2.5 py-1 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono flex items-center gap-1.5"
              >
                <span className="text-slate-300 font-semibold">{loc.location}:</span>
                <strong className="text-emerald-400">
                  {loc.countedUnits.toLocaleString()}
                </strong>
                <span className="text-[10px] text-slate-500">
                  ({loc.skuCount} {loc.skuCount === 1 ? 'SKU' : 'SKUs'})
                </span>
              </div>
            ))}
            <div className="px-3 py-1 rounded-xl bg-amber-500/15 border border-amber-500/40 text-xs font-mono font-extrabold text-amber-300 flex items-center gap-1.5">
              <span>Grand Total:</span>
              <strong className="text-white">
                {locationRollupSummary.grandTotal.countedUnits.toLocaleString()}
              </strong>
            </div>
          </div>
        </div>
      )}

      {/* Main Content: Categories Breakdown */}
      {processedGroups.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center space-y-3">
          <FolderKanban className="w-12 h-12 text-slate-600 mx-auto" />
          <h3 className="text-base font-bold text-white">No Matching Categories Found</h3>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            {groupedData.length === 0
              ? 'No items or categories in the current session. Import a catalog spreadsheet to populate category totals.'
              : 'No categories match your active search and filter criteria.'}
          </p>
        </div>
      ) : displayLayout === 'table' ? (
        /* Table Layout View */
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400 font-mono text-[11px] select-none">
                  <th className="py-3 px-4 font-bold">
                    {groupBy === 'category' ? 'Category' : 'Location'}
                  </th>
                  <th className="py-3 px-4 text-center">SKUs</th>
                  <th className="py-3 px-4 text-center font-bold">Counted Qty</th>
                  <th className="py-3 px-4 text-center">Expected Qty</th>
                  <th className="py-3 px-4 text-center font-bold">Unit Variance</th>
                  <th className="py-3 px-4 text-center">Progress</th>
                  <th className="py-3 px-4 text-right">Counted Value</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {processedGroups.map((g) => {
                  const variance = g.varianceUnits;
                  const isBalanced = variance === 0 && (g.countedUnits > 0 || g.items.some((i) => i.lastScannedAt));

                  return (
                    <tr
                      key={g.name}
                      className="hover:bg-slate-800/50 transition-colors group"
                    >
                      {/* Category / Location Name */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-white text-sm">
                            {g.name.toLowerCase() === NO_LOCATION_SCANNED_LABEL
                              ? NO_LOCATION_SCANNED_LABEL
                              : toTitleCase(g.name)}
                          </span>
                        </div>
                      </td>

                      {/* SKU Count */}
                      <td className="py-3.5 px-4 text-center font-mono text-slate-400">
                        {g.skuCount}
                      </td>

                      {/* Counted Qty */}
                      <td className="py-3.5 px-4 text-center font-mono">
                        <span className="font-extrabold text-base text-amber-400">
                          {g.countedUnits.toLocaleString()}
                        </span>
                      </td>

                      {/* Expected Qty */}
                      <td className="py-3.5 px-4 text-center font-mono text-slate-300">
                        {g.expectedUnits.toLocaleString()}
                      </td>

                      {/* Variance */}
                      <td className="py-3.5 px-4 text-center font-mono">
                        {isBalanced ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 font-bold text-[11px] border border-emerald-500/30">
                            <CheckCircle2 className="w-3 h-3" />
                            Matched (0)
                          </span>
                        ) : variance > 0 ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-500/15 text-blue-400 font-bold text-[11px] border border-blue-500/30">
                            +{variance.toLocaleString()} Over
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-400 font-bold text-[11px] border border-rose-500/30">
                            {variance.toLocaleString()} Under
                          </span>
                        )}
                      </td>

                      {/* Progress Bar */}
                      <td className="py-3.5 px-4 min-w-[120px]">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 bg-slate-950 h-2 rounded-full overflow-hidden border border-slate-800">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${
                                isBalanced
                                  ? 'bg-emerald-400'
                                  : variance > 0
                                  ? 'bg-blue-400'
                                  : 'bg-amber-400'
                              }`}
                              style={{ width: `${Math.min(100, g.percentCounted)}%` }}
                            />
                          </div>
                          <span className="text-[11px] font-mono font-semibold text-slate-300 w-9 text-right">
                            {g.percentCounted}%
                          </span>
                        </div>
                      </td>

                      {/* Counted Value */}
                      <td className="py-3.5 px-4 text-right font-mono text-slate-300">
                        ${g.countedVal.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {onSelectCategoryFilter && (
                            <button
                              type="button"
                              onClick={() => onSelectCategoryFilter(g.name)}
                              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                              title="Filter main items table by this category"
                            >
                              <List className="w-3 h-3 text-amber-400" />
                              <span>View SKUs</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenCountScreen(g.items[0])}
                            className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                            title="Start counting items in this category"
                          >
                            <Scan className="w-3 h-3" />
                            <span>Count</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-950 border-t-2 border-slate-800 font-mono text-xs font-extrabold">
                {(() => {
                  const grandSku = processedGroups.reduce((s, g) => s + g.skuCount, 0);
                  const grandCnt = processedGroups.reduce((s, g) => s + g.countedUnits, 0);
                  const grandExp = processedGroups.reduce((s, g) => s + g.expectedUnits, 0);
                  const grandVar = grandCnt - grandExp;
                  const grandPct =
                    grandExp > 0
                      ? Math.round((grandCnt / grandExp) * 100)
                      : grandCnt > 0
                      ? 100
                      : 0;
                  const grandCntVal = processedGroups.reduce((s, g) => s + g.countedVal, 0);
                  return (
                    <tr>
                      <td className="py-3.5 px-4 text-amber-400 uppercase">Grand Total</td>
                      <td className="py-3.5 px-4 text-center text-slate-200">{grandSku}</td>
                      <td className="py-3.5 px-4 text-center text-base text-amber-400">
                        {grandCnt.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-4 text-center text-slate-200">
                        {grandExp.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <span
                          className={
                            grandVar === 0
                              ? 'text-emerald-400'
                              : grandVar > 0
                              ? 'text-blue-400'
                              : 'text-rose-400'
                          }
                        >
                          {grandVar > 0 ? `+${grandVar.toLocaleString()}` : grandVar.toLocaleString()}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-center text-slate-300">{grandPct}%</td>
                      <td className="py-3.5 px-4 text-right text-emerald-400">
                        ${grandCntVal.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                      </td>
                      <td className="py-3.5 px-4"></td>
                    </tr>
                  );
                })()}
              </tfoot>
            </table>
          </div>
        </div>
      ) : (
        /* Cards Layout View (Default, Rich & Actionable) */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {processedGroups.map((g) => {
            const isExpanded = expandedCategories.has(g.name);
            const variance = g.varianceUnits;
            const isBalanced = variance === 0 && (g.countedUnits > 0 || g.items.some((i) => i.lastScannedAt));

            return (
              <div
                key={g.name}
                className="bg-slate-900 border border-slate-800 hover:border-slate-700/80 rounded-2xl sm:rounded-3xl p-4 sm:p-5 shadow-lg transition-all flex flex-col justify-between space-y-4"
              >
                {/* Card Top: Title & Badges */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700/60 font-mono">
                        {g.skuCount} {g.skuCount === 1 ? 'Product SKU' : 'Product SKUs'}
                      </span>

                      {/* Variance Status Badge */}
                      {isBalanced ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 font-bold text-[11px] border border-emerald-500/30">
                          <CheckCircle2 className="w-3 h-3" />
                          Matched
                        </span>
                      ) : variance > 0 ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-500/15 text-blue-400 font-bold text-[11px] border border-blue-500/30">
                          +{variance.toLocaleString()} Over
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-400 font-bold text-[11px] border border-rose-500/30">
                          {variance.toLocaleString()} Under
                        </span>
                      )}
                    </div>

                    <h3 className="text-base sm:text-lg font-bold text-white tracking-tight truncate">
                      {g.name.toLowerCase() === NO_LOCATION_SCANNED_LABEL
                        ? NO_LOCATION_SCANNED_LABEL
                        : toTitleCase(g.name)}
                    </h3>
                  </div>

                  {/* Quick Action: Filter Catalog or Count */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onSelectCategoryFilter && (
                      <button
                        type="button"
                        onClick={() => onSelectCategoryFilter(g.name)}
                        className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer"
                        title="Filter main items table by this category"
                      >
                        <List className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenCountScreen(g.items[0])}
                      className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1 transition-all cursor-pointer shadow-sm"
                      title="Start counting items in this category"
                    >
                      <Scan className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>Count</span>
                    </button>
                  </div>
                </div>

                {/* Primary Metric Grid: Counted vs Expected */}
                <div className="grid grid-cols-3 gap-2 p-3 bg-slate-950/80 rounded-2xl border border-slate-800/80 text-center">
                  {/* Counted Quantity */}
                  <div className="p-1">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                      Counted
                    </span>
                    <span className="text-lg sm:text-xl font-extrabold font-mono text-amber-400 block mt-0.5">
                      {g.countedUnits.toLocaleString()}
                    </span>
                  </div>

                  {/* Expected Quantity */}
                  <div className="p-1 border-x border-slate-800/80">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                      Expected
                    </span>
                    <span className="text-lg sm:text-xl font-bold font-mono text-slate-200 block mt-0.5">
                      {g.expectedUnits.toLocaleString()}
                    </span>
                  </div>

                  {/* Net Variance Units */}
                  <div className="p-1">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                      Variance
                    </span>
                    <span
                      className={`text-lg sm:text-xl font-bold font-mono block mt-0.5 ${
                        isBalanced
                          ? 'text-emerald-400'
                          : variance > 0
                          ? 'text-blue-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {variance > 0 ? `+${variance.toLocaleString()}` : variance.toLocaleString()}
                    </span>
                  </div>
                </div>

                {/* Progress Bar & Valuation Details */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="text-slate-400">
                      Progress: <strong className="text-white">{g.percentCounted}%</strong> ({g.countedUnits}/{g.expectedUnits})
                    </span>
                    <span className="text-slate-400">
                      Valuation: <strong className="text-slate-200">${g.countedVal.toFixed(0)}</strong>
                      {g.varianceVal !== 0 && (
                        <span className={g.varianceVal > 0 ? 'text-blue-400 ml-1' : 'text-rose-400 ml-1'}>
                          ({g.varianceVal > 0 ? '+' : ''}${g.varianceVal.toFixed(0)})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="w-full bg-slate-950 h-2 rounded-full overflow-hidden border border-slate-800">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        isBalanced
                          ? 'bg-emerald-400'
                          : variance > 0
                          ? 'bg-blue-400'
                          : 'bg-amber-400'
                      }`}
                      style={{ width: `${Math.min(100, g.percentCounted)}%` }}
                    />
                  </div>
                </div>

                {/* Expand / Collapse Individual Items in this Category */}
                <div className="pt-2 border-t border-slate-800/80">
                  <button
                    type="button"
                    onClick={() => toggleExpand(g.name)}
                    className="w-full flex items-center justify-between text-xs text-slate-400 hover:text-white py-1 transition-colors cursor-pointer"
                  >
                    <span className="font-semibold flex items-center gap-1.5">
                      <span>{isExpanded ? 'Hide' : 'Show'} {g.items.length} Products</span>
                      <span className="text-slate-600">&bull;</span>
                      <span className="text-[11px] text-slate-500 font-mono">
                        {g.matchedCount} matched, {g.overCount + g.underCount} discrepancies
                      </span>
                    </span>
                    {isExpanded ? (
                      <ChevronUp className="w-4 h-4 text-amber-400" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    )}
                  </button>

                  {/* Expanded Item List Table */}
                  {isExpanded && (
                    <div className="mt-3 bg-slate-950 rounded-xl border border-slate-800 overflow-hidden divide-y divide-slate-800/70">
                      {g.items.map((item) => {
                        const itemVariance = item.countedQty - item.expectedQty;
                        const hasCounted = item.countedQty > 0 || (item.countedQty === 0 && item.lastScannedAt);

                        return (
                          <div
                            key={item.id}
                            className="p-2.5 flex items-center justify-between gap-3 text-xs hover:bg-slate-900/60 transition-colors"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono font-bold text-amber-400 text-[11px]">
                                  {item.sku}
                                </span>
                              </div>
                              <p className="font-medium text-slate-200 truncate" title={item.name}>
                                {toTitleCase(item.name)}
                              </p>
                              <div className="flex flex-col items-start gap-1 pt-0.5">
                                {getItemCountedLocationEntries(item).map((entry) => (
                                  <div
                                    key={entry.location}
                                    className="text-[10px] font-mono text-emerald-300 bg-slate-900 px-2 py-0.5 rounded border border-slate-800"
                                  >
                                    {entry.location}: <strong className="text-white">{entry.qty}</strong>
                                  </div>
                                ))}
                                <div className="text-[10px] font-mono font-bold text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/30">
                                  Grand Total: <strong>{item.countedQty}</strong>
                                </div>
                              </div>
                            </div>

                            {/* Counted vs Expected numbers */}
                            <div className="flex items-center gap-3 shrink-0">
                              <div className="text-right font-mono">
                                <div className="text-white font-bold">
                                  {item.countedQty}{' '}
                                  <span className="text-slate-500 font-normal">/ {item.expectedQty}</span>
                                </div>
                                <span
                                  className={`text-[10px] font-semibold ${
                                    !hasCounted
                                      ? 'text-slate-500'
                                      : itemVariance === 0
                                      ? 'text-emerald-400'
                                      : itemVariance > 0
                                      ? 'text-blue-400'
                                      : 'text-rose-400'
                                  }`}
                                >
                                  {!hasCounted
                                    ? 'Uncounted'
                                    : itemVariance === 0
                                    ? 'Matched'
                                    : itemVariance > 0
                                    ? `+${itemVariance} Over`
                                    : `${itemVariance} Under`}
                                </span>
                              </div>

                              {/* Quick +1 Button */}
                              <button
                                type="button"
                                onClick={(e) => handleAddOneItem(item, e)}
                                className="px-2 py-1 rounded bg-slate-800 hover:bg-amber-500 hover:text-slate-950 text-slate-300 font-mono font-bold text-xs transition-colors cursor-pointer"
                                title="Add 1 to count"
                              >
                                +1
                              </button>

                              {/* Edit Product Button */}
                              {onEditProduct && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onEditProduct(item);
                                  }}
                                  className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-amber-400 transition-colors cursor-pointer"
                                  title="Edit Product Details"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {/* Open keypad count */}
                              <button
                                type="button"
                                onClick={() => onOpenCountScreen(item)}
                                className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-amber-400 transition-colors cursor-pointer"
                                title="Open keypad for this item"
                              >
                                <Calculator className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
