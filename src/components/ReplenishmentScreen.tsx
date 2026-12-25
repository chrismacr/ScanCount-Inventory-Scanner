import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  PackagePlus,
  ShoppingCart,
  Scan,
  Search,
  Plus,
  Minus,
  Trash2,
  CheckCircle2,
  Circle,
  FileDown,
  FileSpreadsheet,
  Building2,
  MapPin,
  AlertCircle,
  ArrowRight,
  RotateCcw,
  Layers,
  Package,
  Sparkles,
  TrendingUp,
  Check,
  Pencil,
  X,
  List,
  ChevronDown,
  RefreshCw,
} from 'lucide-react';
import { ScannerKeyboardButton, useBluetoothKeyboard } from './BluetoothSoftKeyboard';
import { jsPDF } from 'jspdf';
import { InventoryItem, InventorySession, MicroBizSaleRecord } from '../types/inventory';
import { AppTopBar } from './AppTopBar';
import { NumberPad, CountEntryMode } from './NumberPad';
import { SalesAndReorderPanel } from './SalesAndReorderPanel';
import { CaseRepackPanel } from './CaseRepackPanel';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { soundFx } from '../utils/audio';
import { toTitleCase, normalizeSearchQuery, matchesSearch } from '../utils/textUtils';
import { findItemByBarcodeWithCheckDigit } from '../utils/barcodeMatch';
import {
  getEffectiveCompanyName,
  getCompanyAddress,
  getCounterName,
} from '../utils/branding';
import { resolveVendorDisplayName } from '../utils/categories';
import {
  getMicroBizSalesSync,
  ensureMicroBizSalesHydrated,
  onMicroBizSalesChanged,
  computeProductSalesMetricsMap,
  normalizeSkuKey,
  buildPosBarcodeMatcher,
} from '../services/localProductDb';
import {
  computeAbcClassificationMap,
  getItemAbcAnalysis,
  getAbcBadgeClasses,
  getAbcRankWeight,
} from '../utils/abcClassification';
import { isSalesFloorLocation } from '../utils/locations';
import {
  ShelfReplenishmentItem,
  SalesPullTimeframe,
  SHELF_SALES_CONFIG_UPDATED_EVENT,
  loadShelfPullList,
  saveShelfPullList,
  loadShelfSalesSyncState,
  setAutoAddSoldItemsToShelfEnabled,
  evaluateSoldItemsForShelf,
  enqueueSoldItemsToShelfReplenishment,
} from '../utils/shelfReplenishment';

export type { ShelfReplenishmentItem };

export interface OrderScanItem {
  id: string;
  itemId?: string;
  sku: string;
  vendor: string;
  vendorSku?: string;
  name: string;
  size?: string;
  category?: string;
  location?: string;
  expectedQty: number;
  orderQty: number;
  cost?: number;
  unitsPerCase?: number;
  updatedAt: string;
}

const ORDER_SCAN_STORAGE_KEY = 'scancount_products_to_order_v1';

function loadOrderScanList(): OrderScanItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(ORDER_SCAN_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOrderScanList(items: OrderScanItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ORDER_SCAN_STORAGE_KEY, JSON.stringify(items));
  } catch (err) {
    console.error('Failed to save order scan list:', err);
  }
}

interface ReplenishmentScreenProps {
  session: InventorySession;
  companyLogo?: string | null;
  companyName?: string | null;
  initialView?: ReplenishmentSubView;
  onBack: () => void;
  onOpenAddProduct?: (initialBarcode?: string) => void;
  onEditProductModal?: (item: InventoryItem) => void;
  onOpenAutoReorder?: () => void;
  onOpenInternalPoUpload?: () => void;
  onOpenSalesForecast?: () => void;
  onBulkSaveProducts?: (updatedProducts: InventoryItem[]) => void;
}

/**
 * Rounds an order quantity up to the nearest full case multiple when `unitsPerCase > 1`.
 */
export function roundUpToCaseQty(qty: number, unitsPerCase?: number): number {
  if (qty <= 0) return 0;
  const pack = unitsPerCase && unitsPerCase > 1 ? Math.round(unitsPerCase) : 1;
  if (pack <= 1) return Math.max(1, Math.round(qty));
  return Math.max(pack, Math.ceil(qty / pack) * pack);
}

/**
 * Formats an order quantity as `2 cs (24)` when `unitsPerCase > 1`, or `24` for single items.
 */
export function formatOrderCaseQty(orderQty: number, unitsPerCase?: number): string {
  const pack = unitsPerCase && unitsPerCase > 1 ? Math.round(unitsPerCase) : 1;
  if (pack > 1 && orderQty > 0) {
    const cases = Math.ceil(orderQty / pack);
    return `${cases} cs (${orderQty})`;
  }
  return String(orderQty);
}

export type ReplenishmentSubView = 'hub' | 'shelf' | 'order' | 'reorder' | 'repack';

export function ReplenishmentScreen({
  session,
  companyLogo,
  companyName,
  initialView = 'hub',
  onBack,
  onOpenAddProduct,
  onEditProductModal,
  onOpenInternalPoUpload,
  onOpenSalesForecast,
  onBulkSaveProducts,
}: ReplenishmentScreenProps) {
  const { closeKeyboard } = useBluetoothKeyboard();
  const [activeView, setActiveView] = useState<ReplenishmentSubView>(initialView);

  useEffect(() => {
    setActiveView(initialView);
  }, [initialView]);

  const skipNextShelfSaveRef = useRef<boolean>(false);

  // Persistent lists
  const [shelfItems, setShelfItems] = useState<ShelfReplenishmentItem[]>(() =>
    loadShelfPullList()
  );
  const [orderItems, setOrderItems] = useState<OrderScanItem[]>(() =>
    loadOrderScanList()
  );
  const [autoAddSoldToShelf, setAutoAddSoldToShelf] = useState<boolean>(
    () => loadShelfSalesSyncState().autoAddEnabled
  );
  const [lastSalesPullAt, setLastSalesPullAt] = useState<string | null>(
    () => loadShelfSalesSyncState().lastRunAt
  );
  const [showSalesPullPanel, setShowSalesPullPanel] = useState<boolean>(false);
  const [salesPullTimeframe, setSalesPullTimeframe] =
    useState<SalesPullTimeframe>('since_last');
  const [includeAlreadySyncedSales, setIncludeAlreadySyncedSales] = useState<boolean>(false);

  useEffect(() => {
    const syncOrderQueue = () => {
      setOrderItems(loadOrderScanList());
    };
    const syncShelfQueue = () => {
      skipNextShelfSaveRef.current = true;
      setShelfItems(loadShelfPullList());
    };
    const syncSalesConfig = () => {
      const cfg = loadShelfSalesSyncState();
      setAutoAddSoldToShelf(cfg.autoAddEnabled);
      setLastSalesPullAt(cfg.lastRunAt);
    };
    window.addEventListener('scancount_order_queue_updated', syncOrderQueue);
    window.addEventListener('scancount_shelf_pull_updated', syncShelfQueue);
    window.addEventListener(SHELF_SALES_CONFIG_UPDATED_EVENT, syncSalesConfig);
    return () => {
      window.removeEventListener('scancount_order_queue_updated', syncOrderQueue);
      window.removeEventListener('scancount_shelf_pull_updated', syncShelfQueue);
      window.removeEventListener(SHELF_SALES_CONFIG_UPDATED_EVENT, syncSalesConfig);
    };
  }, []);

  // Shared scanner / search states
  const [scanInput, setScanInput] = useState<string>('');
  const [unknownBarcode, setUnknownBarcode] = useState<string | null>(null);
  const [quickCustomName, setQuickCustomName] = useState<string>('');
  const [quickCustomVendor, setQuickCustomVendor] = useState<string>('');
  const [banner, setBanner] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(
    null
  );

  // Shelf Replenishment specific states
  const [stagedShelfItem, setStagedShelfItem] = useState<{
    existingId?: string;
    itemId?: string;
    sku: string;
    name: string;
    size?: string;
    category?: string;
    location?: string;
    expectedQty: number;
    floorShelfCapacity?: number;
    backroomCapacity?: number;
    pullQty: number;
  } | null>(null);
  const [shelfSubMode, setShelfSubMode] = useState<'pull_list' | 'scanner'>('pull_list');
  const [selectedShelfProduct, setSelectedShelfProduct] = useState<InventoryItem | null>(
    () => session.items[0] || null
  );
  const [shelfConfirmHighlight, setShelfConfirmHighlight] = useState<{
    type: 'saved' | 'scanned';
    qty?: number;
    id: number;
  } | null>(null);
  const [shelfFilter, setShelfFilter] = useState<'all' | 'to_pull' | 'pulled'>('all');
  const [confirmClearShelf, setConfirmClearShelf] = useState<boolean>(false);

  // Scan Products to Order specific states
  const [activeOrderItemId, setActiveOrderItemId] = useState<string | null>(null);
  const [orderSubMode, setOrderSubMode] = useState<'scanner' | 'po_list'>('po_list');
  const [selectedOrderProduct, setSelectedOrderProduct] = useState<InventoryItem | null>(
    () => session.items[0] || null
  );
  const [orderConfirmHighlight, setOrderConfirmHighlight] = useState<{
    type: 'saved' | 'scanned';
    qty?: number;
    id: number;
  } | null>(null);
  const [selectedVendorFilter, setSelectedVendorFilter] = useState<string>('ALL');
  const [confirmClearOrder, setConfirmClearOrder] = useState<boolean>(false);
  const [targetSupplyDays, setTargetSupplyDays] = useState<7 | 14 | 30>(7);
  const [salesRecords, setSalesRecords] = useState<MicroBizSaleRecord[]>(() =>
    getMicroBizSalesSync()
  );

  const triggerShelfHighlight = (type: 'saved' | 'scanned', qty?: number) => {
    const highlightId = Date.now();
    setShelfConfirmHighlight({ type, qty, id: highlightId });
    setTimeout(() => {
      setShelfConfirmHighlight((prev) => (prev?.id === highlightId ? null : prev));
    }, 1500);
  };

  const triggerOrderHighlight = (type: 'saved' | 'scanned', qty?: number) => {
    const highlightId = Date.now();
    setOrderConfirmHighlight({ type, qty, id: highlightId });
    setTimeout(() => {
      setOrderConfirmHighlight((prev) => (prev?.id === highlightId ? null : prev));
    }, 1500);
  };

  // Sync selectedShelfProduct and selectedOrderProduct when session catalog updates
  useEffect(() => {
    if (selectedShelfProduct) {
      const refreshedShelf = session.items.find(
        (i) =>
          i.id === selectedShelfProduct.id ||
          i.sku.trim().toLowerCase() === selectedShelfProduct.sku.trim().toLowerCase()
      );
      if (refreshedShelf) {
        setSelectedShelfProduct(refreshedShelf);
      }
    } else if (session.items.length > 0) {
      setSelectedShelfProduct(session.items[0]);
    }

    if (selectedOrderProduct) {
      const refreshed = session.items.find(
        (i) =>
          i.id === selectedOrderProduct.id ||
          i.sku.trim().toLowerCase() === selectedOrderProduct.sku.trim().toLowerCase()
      );
      if (refreshed) {
        setSelectedOrderProduct(refreshed);
        return;
      }
    }
    if (!selectedOrderProduct && session.items.length > 0) {
      setSelectedOrderProduct(session.items[0]);
    }
  }, [session.items]);

  useEffect(() => {
    setSalesRecords(getMicroBizSalesSync());
    let active = true;
    void ensureMicroBizSalesHydrated().then((hydrated) => {
      if (active) setSalesRecords(hydrated);
    });
    const unsub = onMicroBizSalesChanged(() => {
      setSalesRecords(getMicroBizSalesSync());
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const posBarcodeMatcher = useMemo(
    () => buildPosBarcodeMatcher(session.items),
    [session.items]
  );

  const salesPullPreview = useMemo(() => {
    if (activeView !== 'shelf' && activeView !== 'hub') {
      return null;
    }
    return evaluateSoldItemsForShelf(salesRecords, session.items, {
      mode: 'manual',
      timeframe: salesPullTimeframe,
      includeAlreadyProcessed: includeAlreadySyncedSales,
      currentShelfList: shelfItems,
      resolveCatalogItem: (rec) =>
        posBarcodeMatcher(rec.sku, rec.itemName).item ||
        (rec.vendorSku ? posBarcodeMatcher(rec.vendorSku, rec.itemName).item : undefined),
    });
  }, [
    activeView,
    salesRecords,
    session.items,
    salesPullTimeframe,
    includeAlreadySyncedSales,
    shelfItems,
    posBarcodeMatcher,
    lastSalesPullAt,
  ]);

  const pendingRecentSalesCount = useMemo(() => {
    if (activeView !== 'shelf' && activeView !== 'hub') return 0;
    return evaluateSoldItemsForShelf(salesRecords, session.items, {
      mode: 'manual',
      timeframe: 'since_last',
      includeAlreadyProcessed: false,
      currentShelfList: shelfItems,
      resolveCatalogItem: (rec) =>
        posBarcodeMatcher(rec.sku, rec.itemName).item ||
        (rec.vendorSku ? posBarcodeMatcher(rec.vendorSku, rec.itemName).item : undefined),
    }).summary.totalSkusAffected;
  }, [activeView, salesRecords, session.items, shelfItems, posBarcodeMatcher, lastSalesPullAt]);

  const handleToggleAutoAddSoldToShelf = () => {
    const next = !autoAddSoldToShelf;
    soundFx.playKeyClick();
    setAutoAddSoldToShelf(next);
    setAutoAddSoldItemsToShelfEnabled(next);
    showFeedback(
      next
        ? 'Auto-Add ON: Newly synced POS & CSV sales with stock on hand will be added to Shelf Replenishment.'
        : 'Auto-Add OFF: Use "Pull Sold Items" whenever you want to add sold items manually.',
      'info'
    );
  };

  const handlePullSoldItemsToShelf = () => {
    const res = enqueueSoldItemsToShelfReplenishment(salesRecords, session.items, {
      mode: 'manual',
      timeframe: salesPullTimeframe,
      includeAlreadyProcessed: includeAlreadySyncedSales,
      resolveCatalogItem: (rec) =>
        posBarcodeMatcher(rec.sku, rec.itemName).item ||
        (rec.vendorSku ? posBarcodeMatcher(rec.vendorSku, rec.itemName).item : undefined),
    });

    if (res.totalSkusAffected > 0) {
      soundFx.playCountConfirmed();
      const skippedNote =
        res.skippedOutOfStock > 0
          ? ` (${res.skippedOutOfStock} out-of-stock skipped)`
          : '';
      showFeedback(
        `Added ${res.totalUnitsAdded} sold unit${res.totalUnitsAdded === 1 ? '' : 's'} across ${res.totalSkusAffected} SKU${res.totalSkusAffected === 1 ? '' : 's'} to Shelf Replenishment${skippedNote}.`,
        'success'
      );
      setShowSalesPullPanel(false);
    } else {
      soundFx.playKeyClick();
      if (res.skippedOutOfStock > 0) {
        showFeedback(
          `No items added — ${res.skippedOutOfStock} sold SKU${res.skippedOutOfStock === 1 ? '' : 's'} currently have 0 stock on hand.`,
          'info'
        );
      } else if (res.skippedAlreadyProcessed > 0) {
        showFeedback(
          'All POS sales in this timeframe were already added. Enable "Include already-synced sales" to pull them again.',
          'info'
        );
      } else {
        showFeedback(
          'No qualifying POS or CSV sales found for the selected timeframe.',
          'info'
        );
      }
    }
  };

  const salesMetricsBySku = useMemo(
    () =>
      computeProductSalesMetricsMap(
        session.items,
        salesRecords,
        30,
        targetSupplyDays
      ),
    [session.items, salesRecords, targetSupplyDays]
  );

  const abcMap = useMemo(
    () => computeAbcClassificationMap(session.items, salesRecords),
    [session.items, salesRecords]
  );

  const autoReorderCandidates = useMemo(() => {
    return session.items
      .map((item) => {
        const m = salesMetricsBySku.get(normalizeSkuKey(item.sku));
        const abcClass = getItemAbcAnalysis(item, abcMap).abcClass;
        const rawSuggested = m ? m.suggestedReorderQty : 0;
        const suggestedQty = roundUpToCaseQty(rawSuggested, item.unitsPerCase);
        return {
          item,
          abcClass,
          metrics: m,
          suggestedQty,
        };
      })
      .filter((entry) => entry.suggestedQty > 0)
      .sort((a, b) => {
        const weightDiff = getAbcRankWeight(a.abcClass) - getAbcRankWeight(b.abcClass);
        if (weightDiff !== 0) return weightDiff;
        return b.suggestedQty - a.suggestedQty;
      });
  }, [session.items, salesMetricsBySku, abcMap]);

  const handleApplyAutoReorderSuggestions = () => {
    if (autoReorderCandidates.length === 0) return;
    soundFx.playCountConfirmed();
    const now = new Date().toISOString();

    setOrderItems((prev) => {
      const bySku = new Map<string, OrderScanItem>();
      prev.forEach((existing) => {
        bySku.set(normalizeSkuKey(existing.sku), existing);
      });

      for (const candidate of autoReorderCandidates) {
        const { item, suggestedQty } = candidate;
        const roundedSuggested = roundUpToCaseQty(suggestedQty, item.unitsPerCase);
        const key = normalizeSkuKey(item.sku);
        const existing = bySku.get(key);
        if (existing) {
          const nextQty = roundUpToCaseQty(
            Math.max(existing.orderQty, roundedSuggested),
            item.unitsPerCase || existing.unitsPerCase
          );
          bySku.set(key, {
            ...existing,
            expectedQty: item.expectedQty,
            orderQty: nextQty,
            unitsPerCase: item.unitsPerCase || existing.unitsPerCase,
            updatedAt: now,
          });
        } else {
          bySku.set(key, {
            id: `order_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            itemId: item.id,
            sku: item.sku,
            vendor: item.vendor?.trim() || 'Unassigned Vendor',
            vendorSku: item.vendorSku,
            name: item.name,
            size: item.size,
            category: item.category,
            location: item.location,
            expectedQty: item.expectedQty,
            orderQty: roundedSuggested,
            cost: item.cost,
            unitsPerCase: item.unitsPerCase,
            updatedAt: now,
          });
        }
      }
      return Array.from(bySku.values());
    });

    showFeedback(
      `Added ${autoReorderCandidates.length} MicroBiz sales velocity reorder suggestions (${targetSupplyDays}-day supply target).`,
      'success'
    );
  };

  const scanInputRef = useRef<HTMLInputElement | null>(null);

  const focusAndSelectSearchInput = () => {
    window.setTimeout(() => {
      if (scanInputRef.current) {
        scanInputRef.current.focus();
        scanInputRef.current.select();
      }
    }, 30);
  };

  // Automatically focus and select the search bar when entering Shelf Replenishment or Order Scanner
  useEffect(() => {
    if (activeView === 'shelf' || (activeView === 'order' && orderSubMode === 'scanner')) {
      focusAndSelectSearchInput();
    }
  }, [activeView, orderSubMode]);

  // Save lists to localStorage whenever they change (skip echo on external queue sync events)
  useEffect(() => {
    if (skipNextShelfSaveRef.current) {
      skipNextShelfSaveRef.current = false;
      return;
    }
    saveShelfPullList(shelfItems);
  }, [shelfItems]);

  useEffect(() => {
    saveOrderScanList(orderItems);
  }, [orderItems]);

  // Keep expectedQty & metadata synced if catalog updates (e.g. MicroBiz live sync)
  useEffect(() => {
    if (session.items.length === 0) return;
    const catalogBySku = new Map<string, InventoryItem>();
    session.items.forEach((item) => {
      catalogBySku.set(item.sku.trim().toLowerCase(), item);
    });

    setShelfItems((prev) =>
      prev.map((entry) => {
        const match = catalogBySku.get(entry.sku.trim().toLowerCase());
        if (!match) return entry;
        return {
          ...entry,
          name: match.name,
          size: match.size,
          category: match.category,
          location: match.location,
          expectedQty: match.expectedQty,
          floorShelfCapacity: match.floorShelfCapacity,
          backroomCapacity: match.backroomCapacity,
        };
      })
    );

    setOrderItems((prev) =>
      prev.map((entry) => {
        const match = catalogBySku.get(entry.sku.trim().toLowerCase());
        if (!match) return entry;
        return {
          ...entry,
          name: match.name,
          size: match.size,
          category: match.category,
          location: match.location,
          vendor: entry.vendor || match.vendor || 'Unassigned Vendor',
          vendorSku: match.vendorSku || entry.vendorSku,
          expectedQty: match.expectedQty,
          cost: entry.cost !== undefined ? entry.cost : match.cost,
          unitsPerCase: match.unitsPerCase || entry.unitsPerCase,
        };
      })
    );
  }, [session.items]);

  const showFeedback = (
    text: string,
    type: 'success' | 'error' | 'info' = 'success'
  ) => {
    setBanner({ text, type });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  };

  // Match barcode or SKU against session catalog (exact first, then GS1 Mod-10 check-digit match)
  const findCatalogItem = (rawCode: string): InventoryItem | null => {
    return findItemByBarcodeWithCheckDigit(session.items, rawCode) ?? null;
  };

  // Live catalog search suggestions when user types in the scanner bar
  const searchSuggestions = useMemo(() => {
    const q = normalizeSearchQuery(scanInput);
    if (q.length < 2) return [];
    return session.items
      .filter((item) => {
        if (matchesSearch(item.sku, q)) return true;
        if (matchesSearch(item.name, q)) return true;
        if (matchesSearch(item.caseBarcode, q)) return true;
        if (matchesSearch(item.vendorSku, q)) return true;
        if (matchesSearch(item.vendor, q)) return true;
        if (
          item.alternateBarcodes &&
          item.alternateBarcodes.some((b) => matchesSearch(b, q))
        ) {
          return true;
        }
        return false;
      })
      .slice(0, 25);
  }, [scanInput, session.items]);

  // Calculate recommended shelf pull quantity from Floor Shelf Capacity
  const calculateSuggestedShelfPullQty = (item: InventoryItem, fallbackQty = 1): number => {
    const floorCap = item.floorShelfCapacity ?? 0;
    if (floorCap <= 0) return fallbackQty;

    // If locationCounts exist, sum any explicit Sales Floor location counts (or non-backroom floor location counts)
    let floorCount: number | null = null;
    if (item.locationCounts && Object.keys(item.locationCounts).length > 0) {
      let explicitFloorSum = 0;
      let hasExplicitFloorEntry = false;
      let nonBackroomSum = 0;
      let hasFloorEntry = false;

      for (const [locName, qty] of Object.entries(item.locationCounts)) {
        if (isSalesFloorLocation(locName, session.items)) {
          explicitFloorSum += Math.max(0, qty || 0);
          hasExplicitFloorEntry = true;
        }
        const lowerLoc = locName.toLowerCase();
        const isBackroom =
          lowerLoc.includes('backroom') ||
          lowerLoc.includes('back room') ||
          lowerLoc.includes('storage') ||
          lowerLoc.includes('warehouse') ||
          lowerLoc.includes('cellar') ||
          lowerLoc.includes('cooler');
        if (!isBackroom) {
          nonBackroomSum += Math.max(0, qty || 0);
          hasFloorEntry = true;
        }
      }
      if (hasExplicitFloorEntry) {
        floorCount = explicitFloorSum;
      } else if (hasFloorEntry) {
        floorCount = nonBackroomSum;
      }
    }

    const totalStock = Math.max(item.expectedQty || 0, item.countedQty || 0);
    const extraAvailable = floorCount !== null ? totalStock - floorCount : totalStock;
    const rawNeeded =
      floorCount !== null ? Math.max(1, floorCap - floorCount) : floorCap;
    if (extraAvailable > 0) {
      return Math.max(1, Math.min(rawNeeded, extraAvailable));
    }
    return Math.max(1, rawNeeded);
  };

  // Stage item in Shelf Replenishment card under barcode field (waits for OK button to add to pull list)
  const handleStageCatalogItemForShelfPull = (item: InventoryItem, addQty = 1) => {
    soundFx.playScanSuccess();
    setUnknownBarcode(null);
    setScanInput('');

    const skuKey = item.sku.trim().toLowerCase();
    const existingInList = shelfItems.find(
      (entry) => entry.sku.trim().toLowerCase() === skuKey
    );
    const autoPullQty = calculateSuggestedShelfPullQty(item, addQty);

    setStagedShelfItem((prev) => {
      if (prev && prev.sku.trim().toLowerCase() === skuKey) {
        return {
          ...prev,
          name: item.name,
          size: item.size,
          category: item.category,
          location: item.location,
          expectedQty: item.expectedQty,
          floorShelfCapacity: item.floorShelfCapacity,
          backroomCapacity: item.backroomCapacity,
          pullQty: prev.pullQty + addQty,
        };
      }
      return {
        existingId: existingInList?.id,
        itemId: item.id,
        sku: item.sku,
        name: item.name,
        size: item.size,
        category: item.category,
        location: item.location,
        expectedQty: item.expectedQty,
        floorShelfCapacity: item.floorShelfCapacity,
        backroomCapacity: item.backroomCapacity,
        pullQty: existingInList ? existingInList.pullQty + addQty : autoPullQty,
      };
    });
    focusAndSelectSearchInput();
  };

  // Select a product on the Shelf Replenishment Scanner NumberPad screen
  const handleSelectShelfProduct = (item: InventoryItem) => {
    soundFx.playScanSuccess();
    setUnknownBarcode(null);
    setScanInput('');
    setSelectedShelfProduct(item);
    setShelfSubMode('scanner');
    triggerShelfHighlight('scanned');
    scanInputRef.current?.blur();
    closeKeyboard();
  };

  // Confirm quantity from the Shelf Replenishment NumberPad
  const handleShelfKeypadConfirm = (
    rawPullQty: number,
    _mode: CountEntryMode,
    enteredVal: number
  ) => {
    if (enteredVal > 9999 || rawPullQty > 9999) {
      handleProcessScan(String(enteredVal > 9999 ? enteredVal : rawPullQty));
      return;
    }
    if (!selectedShelfProduct) return;
    const item = selectedShelfProduct;
    const now = new Date().toISOString();
    const skuKey = item.sku.trim().toLowerCase();

    if (rawPullQty <= 0) {
      setShelfItems((prev) =>
        prev.filter((entry) => entry.sku.trim().toLowerCase() !== skuKey)
      );
      triggerShelfHighlight('saved', 0);
      return;
    }

    const finalPullQty = Math.max(1, rawPullQty);

    setShelfItems((prev) => {
      const existingIndex = prev.findIndex(
        (entry) => entry.sku.trim().toLowerCase() === skuKey
      );
      if (existingIndex >= 0) {
        const existing = prev[existingIndex];
        const updated: ShelfReplenishmentItem = {
          ...existing,
          name: item.name,
          size: item.size,
          category: item.category,
          location: item.location,
          expectedQty: item.expectedQty,
          floorShelfCapacity: item.floorShelfCapacity,
          backroomCapacity: item.backroomCapacity,
          pullQty: finalPullQty,
          isPulled: false,
          updatedAt: now,
        };
        const rest = prev.filter((_, idx) => idx !== existingIndex);
        return [updated, ...rest];
      } else {
        const newEntry: ShelfReplenishmentItem = {
          id: `pull_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          itemId: item.id,
          sku: item.sku,
          name: item.name,
          size: item.size,
          category: item.category,
          location: item.location,
          expectedQty: item.expectedQty,
          floorShelfCapacity: item.floorShelfCapacity,
          backroomCapacity: item.backroomCapacity,
          pullQty: finalPullQty,
          isPulled: false,
          updatedAt: now,
        };
        return [newEntry, ...prev];
      }
    });

    triggerShelfHighlight('saved', finalPullQty);
  };

  // Confirm staged item and add/update it in Shelf Replenishment Pull List
  const handleConfirmStagedShelfItem = () => {
    if (!stagedShelfItem) return;
    soundFx.playCountConfirmed();

    const now = new Date().toISOString();
    const skuKey = stagedShelfItem.sku.trim().toLowerCase();
    const committedQty = Math.max(1, stagedShelfItem.pullQty);
    const committedName = stagedShelfItem.name;

    setShelfItems((prev) => {
      const existingIndex = prev.findIndex(
        (entry) =>
          (stagedShelfItem.existingId && entry.id === stagedShelfItem.existingId) ||
          entry.sku.trim().toLowerCase() === skuKey
      );
      if (existingIndex >= 0) {
        const existing = prev[existingIndex];
        const updated: ShelfReplenishmentItem = {
          ...existing,
          name: stagedShelfItem.name,
          size: stagedShelfItem.size,
          category: stagedShelfItem.category,
          location: stagedShelfItem.location,
          expectedQty: stagedShelfItem.expectedQty,
          floorShelfCapacity: stagedShelfItem.floorShelfCapacity,
          backroomCapacity: stagedShelfItem.backroomCapacity,
          pullQty: committedQty,
          isPulled: false,
          updatedAt: now,
        };
        const rest = prev.filter((_, idx) => idx !== existingIndex);
        return [updated, ...rest];
      } else {
        const newEntry: ShelfReplenishmentItem = {
          id: `pull_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          itemId: stagedShelfItem.itemId,
          sku: stagedShelfItem.sku,
          name: stagedShelfItem.name,
          size: stagedShelfItem.size,
          category: stagedShelfItem.category,
          location: stagedShelfItem.location,
          expectedQty: stagedShelfItem.expectedQty,
          floorShelfCapacity: stagedShelfItem.floorShelfCapacity,
          backroomCapacity: stagedShelfItem.backroomCapacity,
          pullQty: committedQty,
          isPulled: false,
          updatedAt: now,
        };
        return [newEntry, ...prev];
      }
    });

    setStagedShelfItem(null);
    showFeedback(
      `Added "${committedName}" (Qty: ${committedQty}) to Shelf Pull List`,
      'success'
    );
    focusAndSelectSearchInput();
  };

  // Select a product on the Scan Products to Order Number Pad (waits for user to enter qty & tap Confirm)
  const handleSelectOrderProduct = (item: InventoryItem) => {
    soundFx.playScanSuccess();
    setUnknownBarcode(null);
    setScanInput('');
    setSelectedOrderProduct(item);
    setOrderSubMode('scanner');
    triggerOrderHighlight('scanned');
    closeKeyboard();

    const skuKey = item.sku.trim().toLowerCase();
    const existing = orderItems.find((entry) => entry.sku.trim().toLowerCase() === skuKey);
    if (existing) {
      setActiveOrderItemId(existing.id);
    }
    scanInputRef.current?.blur();
  };

  // Confirm quantity from the Order NumberPad
  const handleOrderKeypadConfirm = (
    rawOrderQty: number,
    _mode: CountEntryMode,
    enteredVal: number
  ) => {
    if (enteredVal > 9999 || rawOrderQty > 9999) {
      handleProcessScan(String(enteredVal > 9999 ? enteredVal : rawOrderQty));
      return;
    }
    if (!selectedOrderProduct) return;
    const item = selectedOrderProduct;
    const now = new Date().toISOString();
    const skuKey = item.sku.trim().toLowerCase();

    if (rawOrderQty <= 0) {
      setOrderItems((prev) =>
        prev.filter((entry) => entry.sku.trim().toLowerCase() !== skuKey)
      );
      triggerOrderHighlight('saved', 0);
      return;
    }

    const finalOrderQty = roundUpToCaseQty(rawOrderQty, item.unitsPerCase);

    setOrderItems((prev) => {
      const existingIndex = prev.findIndex(
        (entry) => entry.sku.trim().toLowerCase() === skuKey
      );
      if (existingIndex >= 0) {
        const existing = prev[existingIndex];
        const updated: OrderScanItem = {
          ...existing,
          name: item.name,
          size: item.size,
          category: item.category,
          location: item.location,
          vendor: existing.vendor || item.vendor?.trim() || 'Unassigned Vendor',
          vendorSku: item.vendorSku || existing.vendorSku,
          expectedQty: item.expectedQty,
          orderQty: finalOrderQty,
          cost: existing.cost !== undefined ? existing.cost : item.cost,
          unitsPerCase: item.unitsPerCase || existing.unitsPerCase,
          updatedAt: now,
        };
        const rest = prev.filter((_, idx) => idx !== existingIndex);
        setActiveOrderItemId(updated.id);
        return [updated, ...rest];
      } else {
        const newEntry: OrderScanItem = {
          id: `order_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          itemId: item.id,
          sku: item.sku,
          vendor: item.vendor?.trim() || 'Unassigned Vendor',
          vendorSku: item.vendorSku,
          name: item.name,
          size: item.size,
          category: item.category,
          location: item.location,
          expectedQty: item.expectedQty,
          orderQty: finalOrderQty,
          cost: item.cost,
          unitsPerCase: item.unitsPerCase,
          updatedAt: now,
        };
        setActiveOrderItemId(newEntry.id);
        return [newEntry, ...prev];
      }
    });

    triggerOrderHighlight('saved', finalOrderQty);
  };

  // Process barcode submission in active workflow
  const handleProcessScan = (codeToScan: string) => {
    const clean = codeToScan.trim();
    if (!clean) return;

    const matchedItem = findCatalogItem(clean);
    if (matchedItem) {
      if (activeView === 'shelf') {
        handleSelectShelfProduct(matchedItem);
      } else if (activeView === 'order') {
        handleSelectOrderProduct(matchedItem);
      }
      return;
    }

    // Fallback: if there is exactly 1 search suggestion, select it
    if (searchSuggestions.length === 1) {
      if (activeView === 'shelf') {
        handleSelectShelfProduct(searchSuggestions[0]);
        return;
      }
      if (activeView === 'order') {
        handleSelectOrderProduct(searchSuggestions[0]);
        return;
      }
    }

    // Not found in catalog
    soundFx.playNotFound();
    setUnknownBarcode(clean);
    setQuickCustomName(`Item ${clean}`);
    setQuickCustomVendor('');
    setScanInput('');
  };

  // Listen for hardware barcode scanner inputs
  useBarcodeScanner({
    enabled:
      (activeView === 'shelf' || (activeView === 'order' && orderSubMode === 'scanner')) &&
      !unknownBarcode,
    onScan: (scannedCode) => {
      handleProcessScan(scannedCode);
    },
  });

  const handleAddQuickUnknownItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!unknownBarcode) return;
    const cleanName = quickCustomName.trim() || `Item ${unknownBarcode}`;

    if (activeView === 'shelf') {
      const customProduct: InventoryItem = {
        id: `custom_shelf_${Date.now()}`,
        sku: unknownBarcode,
        name: cleanName,
        category: 'Uncategorized',
        expectedQty: 0,
        countedQty: 0,
      };
      setSelectedShelfProduct(customProduct);
      setShelfSubMode('scanner');
      soundFx.playScanSuccess();
      triggerShelfHighlight('scanned');
    } else if (activeView === 'order') {
      const cleanVendor = quickCustomVendor.trim() || 'Unassigned Vendor';
      const customProduct: InventoryItem = {
        id: `custom_order_${Date.now()}`,
        sku: unknownBarcode,
        vendor: cleanVendor,
        name: cleanName,
        category: 'Uncategorized',
        expectedQty: 0,
        countedQty: 0,
      };
      setSelectedOrderProduct(customProduct);
      setOrderSubMode('scanner');
      soundFx.playScanSuccess();
      triggerOrderHighlight('scanned');
    }

    setUnknownBarcode(null);
    setQuickCustomName('');
    setQuickCustomVendor('');
  };

  // Shelf Replenishment calculations & exports
  const shelfMetrics = useMemo(() => {
    const totalSkus = shelfItems.length;
    const toPullItems = shelfItems.filter((i) => !i.isPulled);
    const pulledItems = shelfItems.filter((i) => i.isPulled);
    const totalUnitsToPull = toPullItems.reduce((sum, i) => sum + i.pullQty, 0);
    const totalUnitsAll = shelfItems.reduce((sum, i) => sum + i.pullQty, 0);
    return {
      totalSkus,
      toPullCount: toPullItems.length,
      pulledCount: pulledItems.length,
      totalUnitsToPull,
      totalUnitsAll,
    };
  }, [shelfItems]);

  const filteredShelfItems = useMemo(() => {
    if (shelfFilter === 'to_pull') return shelfItems.filter((i) => !i.isPulled);
    if (shelfFilter === 'pulled') return shelfItems.filter((i) => i.isPulled);
    return shelfItems;
  }, [shelfItems, shelfFilter]);

  const handleExportShelfCsv = () => {
    if (shelfItems.length === 0) return;
    soundFx.playKeyClick();
    const headers = [
      'Status',
      'SKU',
      'Product Name',
      'Size',
      'Category',
      'Location',
      'On-Hand Stock',
      'Pull Qty',
    ];
    const rows = shelfItems.map((item) => [
      item.isPulled ? 'Pulled' : 'To Pull',
      item.sku,
      item.name,
      item.size || '',
      item.category || '',
      item.location || '',
      String(item.expectedQty),
      String(item.pullQty),
    ]);

    const csvContent = [headers, ...rows]
      .map((row) =>
        row.map((val) => `"${String(val ?? '').replace(/"/g, '""')}"`).join(',')
      )
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.setAttribute('download', `Shelf_Replenishment_Pull_List_${dateStamp}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showFeedback('Exported Shelf Replenishment CSV.', 'success');
  };

  const handleExportShelfPdf = () => {
    if (shelfItems.length === 0) return;
    soundFx.playKeyClick();
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' });
    const brand = getEffectiveCompanyName(companyName);
    const address = getCompanyAddress();
    const counter = session.counterName || getCounterName();

    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.text(`${brand} — Backroom Shelf Pull Sheet`, 40, 42);

    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(80, 80, 80);
    const metaLines: string[] = [
      `Generated: ${new Date().toLocaleString()}`,
      `Items to Pull: ${shelfMetrics.toPullCount} SKUs (${shelfMetrics.totalUnitsToPull} units) • Total Listed: ${shelfMetrics.totalSkus} SKUs`,
    ];
    if (address) metaLines.push(`Address: ${address}`);
    if (counter) metaLines.push(`Prepared By: ${counter}`);
    metaLines.forEach((line, idx) => {
      doc.text(line, 40, 58 + idx * 13);
    });

    let y = 68 + metaLines.length * 13;
    const cols = [
      { label: 'Done', x: 40, w: 38, align: 'left' as const },
      { label: 'Location', x: 82, w: 68, align: 'left' as const },
      { label: 'SKU / UPC', x: 154, w: 85, align: 'left' as const },
      { label: 'Product Name', x: 243, w: 165, align: 'left' as const },
      { label: 'Size', x: 412, w: 50, align: 'left' as const },
      { label: 'On-Hand', x: 512, w: 46, align: 'right' as const },
      { label: 'Pull Qty', x: 568, w: 52, align: 'right' as const },
    ];

    const drawHeader = () => {
      doc.setFillColor(14, 116, 144);
      doc.rect(36, y - 11, 540, 18, 'F');
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(255, 255, 255);
      cols.forEach((c) => {
        doc.text(c.label, c.x, y + 1, { align: c.align });
      });
      y += 16;
    };

    drawHeader();

    shelfItems.forEach((item, idx) => {
      if (y > 740) {
        doc.addPage();
        y = 45;
        drawHeader();
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(36, y - 10, 540, 15, 'F');
      }
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(30, 41, 59);
      doc.text(item.isPulled ? '[ X ]' : '[   ]', cols[0].x, y);
      doc.text((item.location || '—').slice(0, 14), cols[1].x, y);
      doc.text(item.sku.slice(0, 16), cols[2].x, y);
      doc.text(item.name.slice(0, 32), cols[3].x, y);
      doc.text((item.size || '—').slice(0, 10), cols[4].x, y);
      doc.text(String(item.expectedQty), cols[5].x, y, { align: 'right' });
      doc.setFont('helvetica', 'bold');
      doc.text(String(item.pullQty), cols[6].x, y, { align: 'right' });
      y += 15;
    });

    const dateStamp = new Date().toISOString().slice(0, 10);
    doc.save(`Shelf_Replenishment_Pull_List_${dateStamp}.pdf`);
    showFeedback('Generated Backroom Pull Sheet PDF.', 'success');
  };

  // Order Scan calculations, vendor grouping & exports
  const vendorGroups = useMemo(() => {
    const groupsMap = new Map<
      string,
      {
        vendorName: string;
        items: OrderScanItem[];
        totalUnits: number;
        totalCost: number;
      }
    >();

    orderItems.forEach((item) => {
      const vName = resolveVendorDisplayName(item.vendor) || 'Unassigned Vendor';
      const existing = groupsMap.get(vName);
      const lineCost = (item.cost || 0) * item.orderQty;
      if (existing) {
        existing.items.push(item);
        existing.totalUnits += item.orderQty;
        existing.totalCost += lineCost;
      } else {
        groupsMap.set(vName, {
          vendorName: vName,
          items: [item],
          totalUnits: item.orderQty,
          totalCost: lineCost,
        });
      }
    });

    return Array.from(groupsMap.values()).sort((a, b) => {
      if (a.vendorName === 'Unassigned Vendor') return 1;
      if (b.vendorName === 'Unassigned Vendor') return -1;
      return a.vendorName.localeCompare(b.vendorName, undefined, {
        sensitivity: 'base',
      });
    });
  }, [orderItems]);

  const orderSummary = useMemo(() => {
    const totalSkus = orderItems.length;
    const totalUnits = orderItems.reduce((sum, i) => sum + i.orderQty, 0);
    const totalCost = orderItems.reduce(
      (sum, i) => sum + (i.cost || 0) * i.orderQty,
      0
    );
    const totalVendors = vendorGroups.length;
    return { totalSkus, totalUnits, totalCost, totalVendors };
  }, [orderItems, vendorGroups]);

  const displayedVendorGroups = useMemo(() => {
    if (selectedVendorFilter === 'ALL') return vendorGroups;
    return vendorGroups.filter((g) => g.vendorName === selectedVendorFilter);
  }, [vendorGroups, selectedVendorFilter]);

  const activeOrderItem = useMemo(
    () => orderItems.find((i) => i.id === activeOrderItemId) || orderItems[0] || null,
    [orderItems, activeOrderItemId]
  );

  // Current queued pull quantity for selectedShelfProduct
  const selectedProductPullQty = useMemo(() => {
    if (!selectedShelfProduct) return 0;
    const skuKey = selectedShelfProduct.sku.trim().toLowerCase();
    const matched = shelfItems.find((entry) => entry.sku.trim().toLowerCase() === skuKey);
    return matched ? matched.pullQty : 0;
  }, [selectedShelfProduct, shelfItems]);

  // Suggested pull quantity for selectedShelfProduct (from Floor Shelf Capacity)
  const selectedProductSuggestedPullQty = useMemo(() => {
    if (!selectedShelfProduct) return 0;
    if ((selectedShelfProduct.floorShelfCapacity ?? 0) <= 0) return 0;
    return calculateSuggestedShelfPullQty(selectedShelfProduct, 1);
  }, [selectedShelfProduct, session.items]);

  // Current queued order quantity for selectedOrderProduct
  const selectedProductOrderQty = useMemo(() => {
    if (!selectedOrderProduct) return 0;
    const skuKey = selectedOrderProduct.sku.trim().toLowerCase();
    const matched = orderItems.find((entry) => entry.sku.trim().toLowerCase() === skuKey);
    return matched ? matched.orderQty : 0;
  }, [selectedOrderProduct, orderItems]);

  // Suggested reorder quantity for selectedOrderProduct (from sales velocity, Min Stock deficit, or Floor+Backroom Capacity, rounded up to full cases when case qty is set)
  const selectedProductSuggestedQty = useMemo(() => {
    if (!selectedOrderProduct) return 0;
    const sm = salesMetricsBySku.get(normalizeSkuKey(selectedOrderProduct.sku));
    const velocitySuggested = sm ? sm.suggestedReorderQty : 0;
    const minStock = selectedOrderProduct.minStock ?? 0;
    const totalCapacity =
      Math.max(0, selectedOrderProduct.floorShelfCapacity ?? 0) +
      Math.max(0, selectedOrderProduct.backroomCapacity ?? 0);
    const targetRestockLevel = Math.max(minStock, totalCapacity);
    const minOrCapDeficit =
      targetRestockLevel > 0 &&
      selectedOrderProduct.expectedQty < (minStock > 0 ? minStock : targetRestockLevel)
        ? Math.max(1, targetRestockLevel - selectedOrderProduct.expectedQty)
        : 0;
    const rawSuggested = Math.max(velocitySuggested, minOrCapDeficit);
    return roundUpToCaseQty(rawSuggested, selectedOrderProduct.unitsPerCase);
  }, [selectedOrderProduct, salesMetricsBySku]);

  const handleExportOrderCsv = (targetVendor?: string) => {
    const itemsToExport = targetVendor
      ? orderItems.filter(
          (i) => (resolveVendorDisplayName(i.vendor) || 'Unassigned Vendor') === targetVendor
        )
      : orderItems;

    if (itemsToExport.length === 0) return;
    soundFx.playKeyClick();

    const headers = [
      'Vendor',
      'SKU / UPC',
      'Vendor SKU',
      'Product Name',
      'Size',
      'Category',
      'Current Stock',
      'Order Qty',
      'Unit Cost',
      'Extended Cost',
    ];

    const sorted = [...itemsToExport].sort((a, b) => {
      const vCmp = (a.vendor || 'Unassigned Vendor').localeCompare(
        b.vendor || 'Unassigned Vendor'
      );
      if (vCmp !== 0) return vCmp;
      return a.name.localeCompare(b.name);
    });

    const rows = sorted.map((item) => {
      const unitCost = item.cost !== undefined ? item.cost : 0;
      const extCost = unitCost * item.orderQty;
      return [
        item.vendor || 'Unassigned Vendor',
        item.sku,
        item.vendorSku || '',
        item.name,
        item.size || '',
        item.category || '',
        String(item.expectedQty),
        formatOrderCaseQty(item.orderQty, item.unitsPerCase),
        unitCost > 0 ? unitCost.toFixed(2) : '',
        unitCost > 0 ? extCost.toFixed(2) : '',
      ];
    });

    const csvContent = [headers, ...rows]
      .map((row) =>
        row.map((val) => `"${String(val ?? '').replace(/"/g, '""')}"`).join(',')
      )
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    const vendorSlug = targetVendor
      ? `_${targetVendor.replace(/[^a-zA-Z0-9]+/g, '_')}`
      : '_All_Vendors';
    link.href = url;
    link.setAttribute('download', `Product_Order${vendorSlug}_${dateStamp}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showFeedback(
      targetVendor
        ? `Exported CSV order for ${targetVendor}.`
        : 'Exported CSV order for all vendors.',
      'success'
    );
  };

  const handleExportOrderPdf = (targetVendor?: string) => {
    const groupsToExport = targetVendor
      ? vendorGroups.filter((g) => g.vendorName === targetVendor)
      : vendorGroups;

    if (groupsToExport.length === 0) return;
    soundFx.playKeyClick();

    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' });
    const brand = getEffectiveCompanyName(companyName);
    const address = getCompanyAddress();
    const counter = session.counterName || getCounterName();

    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.text(
      targetVendor
        ? `${brand} — Purchase Order: ${targetVendor}`
        : `${brand} — Purchase Order Summary (By Vendor)`,
      40,
      42
    );

    const totalSkus = groupsToExport.reduce((s, g) => s + g.items.length, 0);
    const totalUnits = groupsToExport.reduce((s, g) => s + g.totalUnits, 0);
    const totalCost = groupsToExport.reduce((s, g) => s + g.totalCost, 0);

    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(80, 80, 80);
    const metaLines: string[] = [
      `Date: ${new Date().toLocaleString()}`,
      `Vendors: ${groupsToExport.length} • Total SKUs: ${totalSkus} • Total Order Qty: ${totalUnits} units • Est. Total: $${totalCost.toFixed(2)}`,
    ];
    if (address) metaLines.push(`Ship To: ${address}`);
    if (counter) metaLines.push(`Prepared By: ${counter}`);

    metaLines.forEach((line, idx) => {
      doc.text(line, 40, 58 + idx * 13);
    });

    let currentY = 68 + metaLines.length * 13;
    const cols = [
      { label: 'SKU / UPC', x: 40, align: 'left' as const },
      { label: 'Vendor SKU', x: 118, align: 'left' as const },
      { label: 'Product Name', x: 185, align: 'left' as const },
      { label: 'Size', x: 345, align: 'left' as const },
      { label: 'Stock', x: 420, align: 'right' as const },
      { label: 'Order Qty', x: 472, align: 'right' as const },
      { label: 'Cost', x: 520, align: 'right' as const },
      { label: 'Ext. Cost', x: 570, align: 'right' as const },
    ];

    groupsToExport.forEach((group, idx) => {
      if (currentY > 700) {
        doc.addPage();
        currentY = 45;
      }

      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(
        `${group.vendorName} (${group.items.length} SKUs • ${group.totalUnits} units • $${group.totalCost.toFixed(2)})`,
        40,
        currentY
      );
      currentY += 16;

      const drawGroupHeader = () => {
        doc.setFillColor(2, 132, 199);
        doc.rect(36, currentY - 11, 540, 17, 'F');
        doc.setFontSize(8);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(255, 255, 255);
        cols.forEach((c) => {
          doc.text(c.label, c.x, currentY, { align: c.align });
        });
        currentY += 15;
      };

      drawGroupHeader();

      group.items.forEach((item, rIdx) => {
        if (currentY > 740) {
          doc.addPage();
          currentY = 45;
          drawGroupHeader();
        }
        if (rIdx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(36, currentY - 10, 540, 14, 'F');
        }
        const uCost = item.cost || 0;
        const ext = uCost * item.orderQty;
        doc.setFontSize(8);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(30, 41, 59);
        doc.text(item.sku.slice(0, 14), cols[0].x, currentY);
        doc.text((item.vendorSku || '—').slice(0, 12), cols[1].x, currentY);
        doc.text(item.name.slice(0, 30), cols[2].x, currentY);
        doc.text((item.size || '—').slice(0, 9), cols[3].x, currentY);
        doc.text(String(item.expectedQty), cols[4].x, currentY, { align: 'right' });
        doc.setFont('helvetica', 'bold');
        doc.text(
          formatOrderCaseQty(item.orderQty, item.unitsPerCase),
          cols[5].x,
          currentY,
          { align: 'right' }
        );
        doc.setFont('helvetica', 'normal');
        doc.text(uCost > 0 ? `$${uCost.toFixed(2)}` : '—', cols[6].x, currentY, {
          align: 'right',
        });
        doc.text(uCost > 0 ? `$${ext.toFixed(2)}` : '—', cols[7].x, currentY, {
          align: 'right',
        });
        currentY += 14;
      });

      // Subtotal row
      doc.setFillColor(241, 245, 249);
      doc.rect(36, currentY - 10, 540, 15, 'F');
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(`${group.vendorName} Subtotal:`, 380, currentY, { align: 'right' });
      doc.text(String(group.totalUnits), cols[5].x, currentY, { align: 'right' });
      doc.text(`$${group.totalCost.toFixed(2)}`, cols[7].x, currentY, {
        align: 'right',
      });

      currentY += idx < groupsToExport.length - 1 ? 24 : 12;
    });

    const dateStamp = new Date().toISOString().slice(0, 10);
    const vendorSlug = targetVendor
      ? `_${targetVendor.replace(/[^a-zA-Z0-9]+/g, '_')}`
      : '_All_Vendors';
    doc.save(`Purchase_Order${vendorSlug}_${dateStamp}.pdf`);
    showFeedback(
      targetVendor
        ? `Generated PDF Purchase Order for ${targetVendor}.`
        : 'Generated Vendor-Grouped PDF Purchase Order.',
      'success'
    );
  };

  const topBarTitle =
    activeView === 'shelf'
      ? 'Shelf Replenishment'
      : activeView === 'order'
      ? 'Create Order List'
      : activeView === 'reorder'
      ? 'Auto-Reorder Suggestions'
      : activeView === 'repack'
      ? 'Break Case (6pk / 8pk)'
      : 'Replenishment';

  const handleTopBarBack = () => {
    if (activeView === 'shelf' && shelfSubMode === 'scanner') {
      soundFx.playKeyClick();
      setShelfSubMode('pull_list');
      return;
    }
    if (activeView === 'order' && orderSubMode === 'scanner') {
      soundFx.playKeyClick();
      setOrderSubMode('po_list');
      return;
    }
    if (activeView !== 'hub') {
      setUnknownBarcode(null);
      setStagedShelfItem(null);
      setScanInput('');
      setActiveView('hub');
    } else {
      onBack();
    }
  };

  // ============================================================================
  // FULL-SCREEN SCANNER & NUMBER PAD VIEW FOR "SHELF REPLENISHMENT"
  // ============================================================================
  if (activeView === 'shelf' && shelfSubMode === 'scanner') {
    return (
      <div className="h-[100dvh] max-h-[100dvh] w-full bg-slate-950 text-slate-100 flex flex-col overflow-hidden select-none">
        {/* 1. Standardized Top Bar */}
        <AppTopBar
          title="Shelf Replenishment"
          companyLogo={companyLogo}
          onBack={handleTopBarBack}
          backLabel="Back to Pull List"
          rightAction={
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setShelfSubMode('pull_list');
              }}
              className="px-2.5 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-200 font-extrabold text-[11px] flex items-center gap-1.5 cursor-pointer transition-colors"
              title="View Backroom Pull List"
            >
              <PackagePlus className="w-3.5 h-3.5 text-sky-400" />
              <span>Pull List ({shelfMetrics.toPullCount})</span>
            </button>
          }
        />

        {/* 2. Sticky Barcode & Search Entry Field */}
        <div className="shrink-0 bg-slate-900 border-b border-slate-800 px-3 py-1.5 relative z-30">
          <div className="flex items-center gap-1.5 max-w-md mx-auto">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleProcessScan(scanInput);
              }}
              className="relative flex-1"
            >
              <Scan className="w-4 h-4 text-sky-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={scanInputRef}
                type="text"
                autoFocus
                value={scanInput}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  const val = e.target.value;
                  setScanInput(val);
                  if (unknownBarcode) setUnknownBarcode(null);
                }}
                placeholder="Scan barcode or search SKU / product..."
                className="w-full pl-9 pr-8 py-1.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-400 focus:outline-none focus:border-sky-400 font-medium"
              />
              {scanInput && (
                <button
                  type="button"
                  onClick={() => setScanInput('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </form>

            <ScannerKeyboardButton
              inputRef={scanInputRef}
              label="Shelf Replenishment Scan / Search"
              placeholder="Scan barcode or search SKU / product..."
            />

            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                const code = scanInput.trim() || `CUSTOM-${Date.now().toString().slice(-4)}`;
                setUnknownBarcode(code);
                setQuickCustomName('');
                setQuickCustomVendor('');
              }}
              className="shrink-0 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl text-xs font-semibold text-sky-400 flex items-center gap-1 cursor-pointer"
              title="Add custom item to pull list"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
          </div>

          {/* Live Search Suggestions Dropdown */}
          {searchSuggestions.length > 0 && !unknownBarcode && (
            <div className="max-w-md mx-auto mt-1.5 rounded-xl bg-slate-950 border border-slate-700 divide-y divide-slate-800/80 overflow-hidden shadow-2xl max-h-72 sm:max-h-80 overflow-y-auto">
              {searchSuggestions.map((item) => {
                const queued = shelfItems.find(
                  (entry) =>
                    entry.sku.trim().toLowerCase() === item.sku.trim().toLowerCase()
                );
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectShelfProduct(item)}
                    className="w-full px-3 py-2 text-left hover:bg-slate-800/90 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">
                        {toTitleCase(item.name)}
                      </div>
                      <div className="text-[10px] font-mono text-slate-300 flex flex-wrap items-center gap-x-2">
                        <span className="text-sky-300">{item.sku}</span>
                        {item.size && (
                          <>
                            <span aria-hidden="true">&bull;</span>
                            <span>{item.size}</span>
                          </>
                        )}
                        {item.location && (
                          <>
                            <span aria-hidden="true">&bull;</span>
                            <span className="text-cyan-300">{item.location}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-[10px] font-mono text-slate-300 block">
                        Stock: <strong className="text-white">{item.expectedQty}</strong>
                      </span>
                      {queued ? (
                        <span className="text-[10px] font-mono font-bold text-emerald-400">
                          Pull Qty: {queued.pullQty}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-sky-400">Select</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Unknown Barcode Inline Modal */}
          {unknownBarcode && (
            <form
              onSubmit={handleAddQuickUnknownItem}
              className="max-w-md mx-auto mt-1.5 p-2.5 bg-slate-950 border border-amber-500/40 rounded-xl space-y-2 shadow-xl"
            >
              <div className="flex items-center justify-between text-amber-400 text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  Barcode &ldquo;{unknownBarcode}&rdquo; not in catalog
                </span>
                <button
                  type="button"
                  onClick={() => setUnknownBarcode(null)}
                  className="text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                <input
                  type="text"
                  required
                  value={quickCustomName}
                  onChange={(e) => setQuickCustomName(e.target.value)}
                  placeholder="Enter product name..."
                  className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-sky-400"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                {onOpenAddProduct ? (
                  <button
                    type="button"
                    onClick={() => {
                      const code = unknownBarcode;
                      setUnknownBarcode(null);
                      onOpenAddProduct(code);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Full Catalog Editor
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold rounded-lg text-xs cursor-pointer"
                >
                  Select Item
                </button>
              </div>
            </form>
          )}
        </div>

        {/* 3. Active / Scanned Item Card (Compact, matching CountScreen) */}
        <div className="shrink-0 max-w-md w-full mx-auto px-3 pt-1.5">
          {selectedShelfProduct ? (
            <div
              className={`rounded-xl border px-3 py-2 transition-all duration-200 ${
                shelfConfirmHighlight?.type === 'saved'
                  ? 'bg-emerald-950/50 border-emerald-400 shadow-lg shadow-emerald-500/10'
                  : shelfConfirmHighlight?.type === 'scanned'
                  ? 'bg-sky-950/40 border-sky-400 shadow-lg shadow-sky-500/10'
                  : 'bg-slate-900/90 border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 font-mono text-[10px] font-semibold">
                    SKU: {selectedShelfProduct.sku}
                  </span>
                  {selectedShelfProduct.size && (
                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[10px] font-semibold truncate max-w-[90px]">
                      {selectedShelfProduct.size}
                    </span>
                  )}
                  {selectedShelfProduct.location && (
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px] font-semibold truncate max-w-[110px]">
                      {selectedShelfProduct.location}
                    </span>
                  )}
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 font-mono text-[10px] font-bold">
                    Stock: <strong className="text-white">{selectedShelfProduct.expectedQty}</strong>
                  </span>
                  {Boolean(
                    selectedShelfProduct.floorShelfCapacity &&
                      selectedShelfProduct.floorShelfCapacity > 0
                  ) && (
                    <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] font-bold">
                      Floor Cap: {selectedShelfProduct.floorShelfCapacity}
                    </span>
                  )}
                </div>

                {/* Right-side Pull Qty status badge */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {shelfConfirmHighlight?.type === 'saved' ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-slate-950 bg-emerald-400 px-2 py-0.5 rounded-md shadow-sm animate-pulse">
                      <CheckCircle2 className="w-3 h-3 stroke-[2.5]" />
                      PULL SAVED: {shelfConfirmHighlight.qty}
                    </span>
                  ) : (
                    <span className="text-[11px] font-mono text-slate-300 bg-slate-950 px-2 py-0.5 rounded-lg border border-slate-800">
                      Pull Qty:{' '}
                      <strong className="text-sky-400 font-black">
                        {selectedProductPullQty}
                      </strong>
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-1 flex items-baseline justify-between gap-2">
                <h2 className="text-sm sm:text-base font-bold text-white truncate">
                  {toTitleCase(selectedShelfProduct.name)}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setShelfSubMode('pull_list');
                  }}
                  className="text-[11px] font-bold text-sky-400 hover:text-sky-300 shrink-0 cursor-pointer"
                >
                  Pull List
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2.5 text-center text-slate-300 text-xs">
              Scan a shelf tag or product barcode above to enter a pull quantity.
            </div>
          )}
        </div>

        {/* 4. Full-Height Number Pad (Fits remaining viewport without scrolling) */}
        <div className="flex-1 min-h-0 flex flex-col">
          <NumberPad
            currentCount={selectedProductPullQty}
            expectedCount={selectedShelfProduct?.expectedQty || 0}
            itemName={toTitleCase(selectedShelfProduct?.name)}
            itemSku={selectedShelfProduct?.sku}
            scanResetKey={shelfConfirmHighlight?.id}
            disabled={!selectedShelfProduct}
            addModeLabel="Add to Pull"
            setModeLabel="Set Pull Qty"
            totalLabel="Pull Qty:"
            confirmLabel="CONFIRM PULL QTY"
            savedLabel="PULL SAVED"
            showVarianceBadge={false}
            unitsPerCase={selectedShelfProduct?.unitsPerCase}
            suggestedQty={selectedProductSuggestedPullQty}
            onConfirm={handleShelfKeypadConfirm}
            onBarcodeDetected={handleProcessScan}
          />
        </div>
      </div>
    );
  }

  // ============================================================================
  // FULL-SCREEN SCANNER & NUMBER PAD VIEW FOR "CREATE ORDER LIST"
  // ============================================================================
  if (activeView === 'order' && orderSubMode === 'scanner') {
    const isUnderMin =
      Boolean(selectedOrderProduct?.minStock && selectedOrderProduct.minStock > 0) &&
      (selectedOrderProduct?.expectedQty ?? 0) <= (selectedOrderProduct?.minStock ?? 0);

    return (
      <div className="h-[100dvh] max-h-[100dvh] w-full bg-slate-950 text-slate-100 flex flex-col overflow-hidden select-none">
        {/* 1. Standardized Top Bar */}
        <AppTopBar
          title="Create Order List"
          companyLogo={companyLogo}
          onBack={handleTopBarBack}
          backLabel="Back to PO List"
          rightAction={
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setOrderSubMode('po_list');
                }}
                className="min-h-[40px] px-3 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 border border-cyan-300 font-extrabold text-xs flex items-center gap-1.5 shadow-sm cursor-pointer transition-colors whitespace-nowrap shrink-0"
                title="View and export Vendor Purchase Order List"
              >
                <ShoppingCart className="w-4 h-4 shrink-0 stroke-[2.25]" />
                <span>PO List</span>
                <span className="px-1.5 py-0.5 rounded-md bg-slate-950/20 font-mono text-[10px] font-black tabular-nums">
                  {orderSummary.totalSkus} ({orderSummary.totalUnits})
                </span>
              </button>
            </div>
          }
        />

        <div className="flex-1 min-h-0 flex flex-col justify-start gap-1.5 sm:gap-2 w-full max-w-xl mx-auto px-2.5 sm:px-3 pb-2 sm:pb-3 pt-1.5 overflow-hidden">
          {/* 2. Sticky Barcode & Search Entry Field */}
          <div className="relative z-30 bg-slate-950/95 backdrop-blur-md pb-0.5 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleProcessScan(scanInput);
              }}
              className="relative flex items-center gap-1.5"
            >
              <div className="relative flex-1">
                <Scan className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cyan-400 pointer-events-none" />
                <input
                  ref={scanInputRef}
                  data-scanner-input="true"
                  type="text"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="Scan product barcode, or search SKU / Name / Vendor..."
                  className="w-full pl-9 pr-8 py-2.5 bg-slate-900 border border-slate-700/80 rounded-xl text-base sm:text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck="false"
                />
                {scanInput && (
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setScanInput('');
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 cursor-pointer"
                    title="Clear search"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <ScannerKeyboardButton
                inputRef={scanInputRef}
                label="Scan-to-Order Search"
                placeholder="Scan barcode or search SKU / Product Name..."
              />

              {onOpenAddProduct && (
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onOpenAddProduct(scanInput.trim() || undefined);
                  }}
                  className="px-2.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-cyan-500/30 text-cyan-300 font-bold text-xs flex items-center gap-1 shrink-0 cursor-pointer"
                  title="Add New Product to Catalog"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span className="hidden xs:inline">New</span>
                </button>
              )}
            </form>

            {/* Live Matching Suggestions while typing */}
            {scanInput.trim().length > 0 && searchSuggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-40 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden divide-y divide-slate-800/80 max-h-72 sm:max-h-80 overflow-y-auto">
                {searchSuggestions.map((item) => {
                  const sm = salesMetricsBySku.get(normalizeSkuKey(item.sku));
                  const existingOrder = orderItems.find(
                    (o) => o.sku.trim().toLowerCase() === item.sku.trim().toLowerCase()
                  );
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectOrderProduct(item)}
                      className="w-full px-3 py-2 text-left hover:bg-slate-800/90 active:bg-slate-800 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-xs font-bold text-cyan-300 truncate">
                            {item.sku}
                          </span>
                          {item.vendor && (
                            <span className="font-mono text-[10px] text-amber-300/90 truncate">
                              · {item.vendor}
                            </span>
                          )}
                          {sm && sm.suggestedReorderQty > 0 && (
                            <span className="font-mono text-[10px] text-emerald-400 font-bold">
                              · Sugg: {sm.suggestedReorderQty}
                            </span>
                          )}
                        </div>
                        <p
                          className="text-xs font-semibold text-white line-clamp-1 break-words leading-snug"
                          title={item.name}
                        >
                          {toTitleCase(item.name)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[11px]">
                        <span className="text-slate-300 bg-slate-950 px-2 py-0.5 rounded-lg border border-slate-800">
                          Stock: <strong className="text-white">{item.expectedQty}</strong>
                        </span>
                        {existingOrder && (
                          <span className="text-cyan-300 bg-cyan-500/15 px-2 py-0.5 rounded-lg border border-cyan-500/30 font-bold">
                            Ord: {formatOrderCaseQty(existingOrder.orderQty, item.unitsPerCase || existingOrder.unitsPerCase)}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Unknown Barcode Inline Handler */}
          {unknownBarcode && (
            <form
              onSubmit={handleAddQuickUnknownItem}
              className="p-3 rounded-2xl bg-slate-900 border border-amber-400/60 space-y-2 shrink-0"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-amber-300">
                  Uncatalogued Barcode: <strong className="font-mono">{unknownBarcode}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setUnknownBarcode(null)}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={quickCustomName}
                  onChange={(e) => setQuickCustomName(e.target.value)}
                  placeholder="Product name..."
                  className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                />
                <input
                  type="text"
                  value={quickCustomVendor}
                  onChange={(e) => setQuickCustomVendor(e.target.value)}
                  placeholder="Vendor name..."
                  className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-xs cursor-pointer"
                >
                  Load on Keypad
                </button>
                {onOpenAddProduct && (
                  <button
                    type="button"
                    onClick={() => {
                      const code = unknownBarcode;
                      setUnknownBarcode(null);
                      onOpenAddProduct(code);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs border border-slate-600 cursor-pointer"
                  >
                    New Catalog Product
                  </button>
                )}
              </div>
            </form>
          )}

          {/* 3. Scanned Item Card (Matches Counting Screen Active Item Card) */}
          <div
            className={`p-2.5 sm:p-3 rounded-2xl shrink-0 shadow-md transition-colors duration-200 border overflow-hidden ${
              orderConfirmHighlight?.type === 'saved'
                ? 'bg-emerald-950/25 border-emerald-500/70'
                : orderConfirmHighlight?.type === 'scanned'
                ? 'bg-slate-900 border-cyan-400/70'
                : 'bg-slate-900/90 border-slate-800'
            }`}
          >
            {selectedOrderProduct ? (
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <span className="h-7 px-2.5 rounded-lg font-mono text-sm font-extrabold leading-none text-amber-400 bg-amber-500/10 border border-amber-500/20 tracking-wide shrink-0 inline-flex items-center">
                      {selectedOrderProduct.sku}
                    </span>
                    {selectedOrderProduct.size && (
                      <span className="h-7 px-2 rounded-lg font-mono text-xs font-bold leading-none text-sky-300 bg-slate-950/80 border border-slate-700/80 truncate inline-flex items-center">
                        {selectedOrderProduct.size}
                      </span>
                    )}
                    {selectedOrderProduct.unitsPerCase && selectedOrderProduct.unitsPerCase > 1 && (
                      <span className="h-7 px-2 rounded-lg font-mono text-xs font-bold leading-none text-amber-300 bg-amber-500/15 border border-amber-500/35 shrink-0 inline-flex items-center">
                        Case: {selectedOrderProduct.unitsPerCase}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`h-7 px-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-mono border tabular-nums ${
                        isUnderMin
                          ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                          : 'bg-slate-950/80 border-slate-700/80 text-slate-300'
                      }`}
                    >
                      <span className="text-slate-400 leading-none">Stock:</span>
                      <strong
                        className={`text-sm font-bold leading-none ${
                          isUnderMin ? 'text-rose-300' : 'text-white'
                        }`}
                      >
                        {selectedOrderProduct.expectedQty}
                      </strong>
                      {selectedOrderProduct.minStock !== undefined &&
                        selectedOrderProduct.minStock > 0 && (
                          <span className="text-sky-300 text-[10px] leading-none">
                            (Min {selectedOrderProduct.minStock})
                          </span>
                        )}
                    </span>

                    <span
                      className={`h-7 px-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-mono border tabular-nums transition-all duration-200 ${
                        orderConfirmHighlight?.type === 'saved'
                          ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300 ring-1 ring-emerald-400/30'
                          : selectedProductOrderQty > 0
                          ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                          : 'bg-slate-950/80 border-slate-700/80 text-slate-300'
                      }`}
                    >
                      {orderConfirmHighlight?.type === 'saved' && (
                        <Check className="w-3.5 h-3.5 text-emerald-400 stroke-[2.75] shrink-0" />
                      )}
                      <span className="text-slate-400 leading-none">Ordered:</span>
                      <strong
                        className={`text-sm font-bold leading-none ${
                          orderConfirmHighlight?.type === 'saved'
                            ? 'text-emerald-300'
                            : selectedProductOrderQty > 0
                            ? 'text-cyan-300'
                            : 'text-white'
                        }`}
                      >
                        {formatOrderCaseQty(
                          selectedProductOrderQty,
                          selectedOrderProduct.unitsPerCase
                        )}
                      </strong>
                    </span>
                  </div>
                </div>

                <h2
                  className="text-base sm:text-lg font-bold text-white leading-tight line-clamp-2 break-words [overflow-wrap:anywhere]"
                  title={selectedOrderProduct.name}
                >
                  {toTitleCase(selectedOrderProduct.name)}
                </h2>
              </div>
            ) : (
              <div className="py-2 text-center text-slate-400 text-xs">
                Scan a product barcode or search SKU above to select an item to order
              </div>
            )}
          </div>

          {/* 4. Number Pad (Fills Remaining Viewport Without Scrolling) */}
          <div className="flex-1 min-h-0 flex flex-col">
            <NumberPad
              currentCount={selectedProductOrderQty}
              expectedCount={selectedOrderProduct?.expectedQty || 0}
              itemName={toTitleCase(selectedOrderProduct?.name)}
              itemSku={selectedOrderProduct?.sku}
              scanResetKey={orderConfirmHighlight?.id}
              disabled={!selectedOrderProduct}
              addModeLabel="Add to Order"
              setModeLabel="Set Order Qty"
              totalLabel="Order Qty:"
              confirmLabel="CONFIRM ORDER QTY"
              savedLabel="ORDER SAVED"
              showVarianceBadge={false}
              showCaseButton={true}
              roundToCaseOnConfirm={true}
              unitsPerCase={selectedOrderProduct?.unitsPerCase}
              suggestedQty={selectedProductSuggestedQty}
              unitCost={selectedOrderProduct?.cost}
              onConfirm={handleOrderKeypadConfirm}
              onBarcodeDetected={handleProcessScan}
            />
          </div>
        </div>
      </div>
    );
  }

  if (activeView === 'hub') {
    return (
      <div className="relative min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between select-none">
        <AppTopBar
          title="Replenishment"
          companyLogo={companyLogo}
          onBack={onBack}
        />

        <main
          className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 py-6 w-full max-w-md mx-auto"
          style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}
        >
          {banner && (
            <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
              <div
                className={`px-4 py-3.5 rounded-2xl border shadow-2xl shadow-black/80 backdrop-blur-md flex items-center justify-between gap-2.5 text-xs font-bold ${
                  banner.type === 'success'
                    ? 'bg-slate-900/95 border-emerald-500/50 text-emerald-200'
                    : banner.type === 'error'
                    ? 'bg-slate-900/95 border-rose-500/50 text-rose-200'
                    : 'bg-slate-900/95 border-sky-500/50 text-sky-200'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {banner.type === 'error' ? (
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                  <span className="leading-snug">{banner.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setBanner(null)}
                  className="text-xs opacity-75 hover:opacity-100 cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 grid-rows-3 gap-3.5 sm:gap-4 w-full max-w-[360px] sm:max-w-[400px]">
            {/* Button 1: Shelf Replenishment */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setShelfSubMode('pull_list');
                setActiveView('shelf');
              }}
              className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <PackagePlus className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
              <span>Shelf Replenishment</span>
              {shelfMetrics.toPullCount > 0 && (
                <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                  {shelfMetrics.toPullCount} To Pull
                </span>
              )}
            </button>

            {/* Button 2: Create Order List */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setOrderSubMode('po_list');
                setActiveView('order');
              }}
              className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <ShoppingCart className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
              <span>Create Order List</span>
              {orderSummary.totalSkus > 0 && (
                <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                  {orderSummary.totalSkus} SKUs
                </span>
              )}
            </button>

            {/* Button 3: Auto-Reorder Suggestions */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setActiveView('reorder');
              }}
              className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <TrendingUp className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
              <span>Auto-Reorder Suggestions</span>
              {autoReorderCandidates.length > 0 && (
                <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                  {autoReorderCandidates.length} Items
                </span>
              )}
            </button>

            {/* Button 4: Break Case (6-Pack / 8-Pack) */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setActiveView('repack');
              }}
              className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <Layers className="w-7 h-7 sm:w-8 sm:h-8 text-amber-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
              <span>Break Case (6pk / 8pk)</span>
              <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                24/30/36pk → 6/8pk
              </span>
            </button>

            {/* Invisible spacers to preserve 2-column, 3-row MainScreen alignment */}
            <div aria-hidden="true" className="aspect-square w-full pointer-events-none invisible" />
            <div aria-hidden="true" className="aspect-square w-full pointer-events-none invisible" />
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <AppTopBar
        title={topBarTitle}
        companyLogo={companyLogo}
        onBack={handleTopBarBack}
        backLabel="Back to Replenishment"
      />

      <main
        className={`flex-1 ${
          activeView === 'reorder' ? 'max-w-7xl' : 'max-w-4xl'
        } w-full mx-auto px-3.5 sm:px-6 pt-5 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-10 space-y-5`}
      >
        {banner && (
          <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
            <div
              className={`px-4 py-3.5 rounded-2xl border shadow-2xl shadow-black/80 backdrop-blur-md flex items-center justify-between gap-2.5 text-xs font-bold ${
                banner.type === 'success'
                  ? 'bg-slate-900/95 border-emerald-500/50 text-emerald-200'
                  : banner.type === 'error'
                  ? 'bg-slate-900/95 border-rose-500/50 text-rose-200'
                  : 'bg-slate-900/95 border-sky-500/50 text-sky-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {banner.type === 'error' ? (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                <span className="leading-snug">{banner.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="text-xs opacity-75 hover:opacity-100 cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* WORKFLOW 4: BREAK CASE INTO 6-PACKS / 8-PACKS             */}
        {/* ========================================================= */}
        {activeView === 'repack' && (
          <CaseRepackPanel
            items={session.items}
            onCommitCatalogUpdates={(updatedItems, summaryMessage) => {
              onBulkSaveProducts?.(updatedItems);
              showFeedback(summaryMessage, 'success');
            }}
          />
        )}

        {/* ========================================================= */}
        {/* WORKFLOW 3: AUTO-REORDER SUGGESTIONS                      */}
        {/* ========================================================= */}
        {activeView === 'reorder' && (
          <SalesAndReorderPanel
            items={session.items}
            mode="reorder"
            onEditProductModal={onEditProductModal}
            onOpenScanToOrder={() => {
              setOrderSubMode('po_list');
              setActiveView('order');
            }}
            onOpenSalesForecast={onOpenSalesForecast}
            showModeSwitcher={false}
          />
        )}

        {/* ========================================================= */}
        {/* WORKFLOW 1: SHELF REPLENISHMENT (BACKROOM PULL LIST)      */}
        {/* ========================================================= */}
        {activeView === 'shelf' && (
          <div className="space-y-5">
            {/* Scanner & Search Input Card */}
            <section className="p-4 sm:p-5 rounded-3xl bg-slate-900 border border-slate-800 space-y-3.5 shadow-md">
              <div className="flex items-end justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2 whitespace-nowrap">
                    <PackagePlus className="w-4 h-4 text-sky-400 shrink-0" />
                    <span className="whitespace-nowrap">Scan Shelf Tag or Product</span>
                  </h2>
                  <p className="text-xs text-slate-300 mt-2">
                    Scan items on the sales floor to add them to your backroom pull list.
                  </p>
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (scanInput.trim()) {
                    handleProcessScan(scanInput);
                  } else {
                    soundFx.playKeyClick();
                    setShelfSubMode('scanner');
                  }
                }}
                className="relative"
              >
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Scan className="w-4 h-4 text-sky-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={scanInputRef}
                      type="text"
                      autoFocus
                      value={scanInput}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => setScanInput(e.target.value)}
                      placeholder="Scan barcode or search SKU / product name..."
                      className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-700 focus:border-sky-400 focus:outline-none text-sm text-white placeholder:text-slate-400 font-medium"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-3 rounded-2xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold text-xs sm:text-sm cursor-pointer transition-colors shrink-0"
                  >
                    Scan
                  </button>
                </div>

                {/* Live Search Suggestions Dropdown */}
                {searchSuggestions.length > 0 && (
                  <div className="mt-2 rounded-2xl bg-slate-950 border border-slate-700 divide-y divide-slate-800/80 overflow-hidden shadow-xl max-h-72 sm:max-h-80 overflow-y-auto">
                    {searchSuggestions.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectShelfProduct(item)}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-slate-800/90 flex items-center justify-between gap-3 transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs sm:text-sm font-bold text-white truncate">
                            {item.name}
                          </div>
                          <div className="text-[11px] font-mono text-slate-300 flex flex-wrap items-center gap-x-2">
                            <span className="text-sky-300">{item.sku}</span>
                            {item.size && (
                              <>
                                <span aria-hidden="true">&bull;</span>
                                <span>Size: {item.size}</span>
                              </>
                            )}
                            {item.location && (
                              <>
                                <span aria-hidden="true">&bull;</span>
                                <span>Loc: {item.location}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="text-[11px] font-mono text-slate-300 block">
                            Stock: <strong className="text-white">{item.expectedQty}</strong>
                          </span>
                          <span className="text-[11px] font-bold text-sky-400">Select Item</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </form>

              {/* Unknown Barcode Inline Handler */}
              {unknownBarcode && (
                <form
                  onSubmit={handleAddQuickUnknownItem}
                  className="p-3.5 rounded-2xl bg-slate-950 border border-amber-400/50 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-xs font-extrabold text-amber-300 block">
                        Barcode &ldquo;{unknownBarcode}&rdquo; not in catalog
                      </span>
                      <span className="text-[11px] text-slate-300">
                        Enter a product name to stage it for the pull list, or add it to your full catalog.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setUnknownBarcode(null)}
                      className="text-xs text-slate-400 hover:text-white cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={quickCustomName}
                      onChange={(e) => setQuickCustomName(e.target.value)}
                      placeholder="Product description..."
                      className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-xs cursor-pointer"
                      >
                        Stage Item
                      </button>
                      {onOpenAddProduct && (
                        <button
                          type="button"
                          onClick={() => {
                            const code = unknownBarcode;
                            setUnknownBarcode(null);
                            onOpenAddProduct(code);
                          }}
                          className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs border border-slate-600 cursor-pointer"
                        >
                          New Catalog Product
                        </button>
                      )}
                    </div>
                  </div>
                </form>
              )}
            </section>

            {/* Staged Scanned Pull Item Card (Requires OK to add to Pull List) */}
            {stagedShelfItem && (
              <section className="p-4 sm:p-5 rounded-3xl bg-slate-900 border-2 border-sky-400/70 shadow-lg space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-sky-300 font-bold block">
                      {stagedShelfItem.existingId ? 'Update Pull Item' : 'Scanned Pull Item'}
                    </span>
                    <h3 className="text-base sm:text-lg font-black text-white truncate">
                      {stagedShelfItem.name}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono text-slate-300">
                      <span className="text-sky-300 font-bold">SKU: {stagedShelfItem.sku}</span>
                      {stagedShelfItem.size && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span>Size: {stagedShelfItem.size}</span>
                        </>
                      )}
                      {stagedShelfItem.category && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span>{stagedShelfItem.category}</span>
                        </>
                      )}
                      {stagedShelfItem.location && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span className="text-cyan-300">
                            Location: {stagedShelfItem.location}
                          </span>
                        </>
                      )}
                      {(stagedShelfItem.floorShelfCapacity ?? 0) > 0 && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span className="text-cyan-300 font-bold">
                            Floor Cap: {stagedShelfItem.floorShelfCapacity}
                          </span>
                        </>
                      )}
                      {(stagedShelfItem.backroomCapacity ?? 0) > 0 && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span className="text-emerald-300 font-bold">
                            Backroom Cap: {stagedShelfItem.backroomCapacity}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="text-right font-mono shrink-0">
                    <span className="text-[11px] text-slate-300 block">On-Hand Stock</span>
                    <span className="text-base sm:text-lg font-black text-white tabular-nums">
                      {stagedShelfItem.expectedQty}
                    </span>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-300">Pull Qty Needed:</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setStagedShelfItem((prev) =>
                            prev ? { ...prev, pullQty: Math.max(1, prev.pullQty - 1) } : null
                          );
                        }}
                        className="w-11 h-11 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-white cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        value={stagedShelfItem.pullQty}
                        onChange={(e) => {
                          const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                          setStagedShelfItem((prev) =>
                            prev ? { ...prev, pullQty: val } : null
                          );
                        }}
                        className="w-16 h-11 rounded-xl bg-slate-950 border border-sky-400/60 text-center font-mono font-black text-sm text-white tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setStagedShelfItem((prev) =>
                            prev ? { ...prev, pullQty: prev.pullQty + 1 } : null
                          );
                        }}
                        className="w-11 h-11 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 flex items-center justify-center font-bold cursor-pointer"
                      >
                        <Plus className="w-4 h-4 stroke-[2.5]" />
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleConfirmStagedShelfItem}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-sky-400 hover:bg-sky-300 active:scale-[0.98] text-slate-950 font-black text-sm flex items-center justify-center gap-1.5 cursor-pointer shadow-sm transition-all whitespace-nowrap shrink-0"
                  >
                    <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                    <span>OK</span>
                  </button>
                </div>
              </section>
            )}

            {/* Backroom Pull List Table / Checklist */}
            <section className="p-4 sm:p-5 rounded-3xl bg-slate-900 border border-slate-800 space-y-4">
              {/* POS Sales Auto-Sync & Manual Pull Controls */}
              <div className="p-3 sm:p-3.5 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={handleToggleAutoAddSoldToShelf}
                      aria-pressed={autoAddSoldToShelf}
                      className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                        autoAddSoldToShelf
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                      title="Automatically add newly synced POS and CSV sold items with stock > 0"
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          autoAddSoldToShelf ? 'bg-emerald-400' : 'bg-slate-600'
                        }`}
                      />
                      <span>Auto-Add Sold: {autoAddSoldToShelf ? 'ON' : 'OFF'}</span>
                    </button>
                    <div className="min-w-0">
                      <p className="text-[11px] font-mono text-slate-400 truncate">
                        POS &amp; CSV sales • Stock &gt; 0
                        {lastSalesPullAt && (
                          <span>
                            {' '}
                            • Last:{' '}
                            {new Date(lastSalesPullAt).toLocaleTimeString([], {
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      setShowSalesPullPanel((prev) => !prev);
                    }}
                    className={`min-h-[38px] px-3.5 py-2 rounded-xl border text-xs font-extrabold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                      showSalesPullPanel
                        ? 'bg-sky-400 text-slate-950 border-sky-300'
                        : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-300'
                    }`}
                  >
                    <TrendingUp className="w-3.5 h-3.5" />
                    <span>Pull Sold Items</span>
                    {pendingRecentSalesCount > 0 && !showSalesPullPanel && (
                      <span className="px-1.5 py-0.5 rounded-md bg-emerald-400 text-slate-950 font-mono text-[10px] font-black leading-none">
                        {pendingRecentSalesCount}
                      </span>
                    )}
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${
                        showSalesPullPanel ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </div>

                {showSalesPullPanel && (
                  <div className="pt-3 border-t border-slate-800 space-y-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'since_last', label: 'Since Last Pull' },
                          { id: 'today', label: 'Today' },
                          { id: 'last_2_days', label: 'Last 2 Days' },
                          { id: 'last_7_days', label: 'Last 7 Days' },
                        ] as { id: SalesPullTimeframe; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setSalesPullTimeframe(opt.id);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                            salesPullTimeframe === opt.id
                              ? 'bg-sky-400 text-slate-950'
                              : 'bg-slate-900 text-slate-300 hover:text-white border border-slate-800'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeAlreadySyncedSales}
                        onChange={(e) => setIncludeAlreadySyncedSales(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-600 bg-slate-900 accent-sky-400 cursor-pointer"
                      />
                      <span>Include sales already pulled earlier (use after clearing list)</span>
                    </label>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="space-y-0.5 min-w-0">
                        {salesPullPreview && salesPullPreview.summary.totalSkusAffected > 0 ? (
                          <>
                            <p className="text-xs font-extrabold text-white">
                              Ready to add{' '}
                              <span className="text-emerald-400 font-mono">
                                {salesPullPreview.summary.totalSkusAffected} SKU
                                {salesPullPreview.summary.totalSkusAffected === 1 ? '' : 's'}
                              </span>{' '}
                              (
                              <span className="text-sky-300 font-mono">
                                +{salesPullPreview.summary.totalUnitsAdded} unit
                                {salesPullPreview.summary.totalUnitsAdded === 1 ? '' : 's'}
                              </span>
                              )
                            </p>
                            <p className="text-[11px] font-mono text-slate-400">
                              {salesPullPreview.summary.addedSkus > 0 &&
                                `${salesPullPreview.summary.addedSkus} new`}
                              {salesPullPreview.summary.updatedSkus > 0 &&
                                `${salesPullPreview.summary.addedSkus > 0 ? ' · ' : ''}${salesPullPreview.summary.updatedSkus} incremented`}
                              {salesPullPreview.summary.reopenedSkus > 0 &&
                                `${salesPullPreview.summary.addedSkus > 0 || salesPullPreview.summary.updatedSkus > 0 ? ' · ' : ''}${salesPullPreview.summary.reopenedSkus} reopened`}
                              {salesPullPreview.summary.skippedOutOfStock > 0 &&
                                ` · ${salesPullPreview.summary.skippedOutOfStock} out-of-stock skipped`}
                            </p>
                          </>
                        ) : (
                          <>
                            <p className="text-xs font-bold text-slate-300">
                              No new eligible POS sales in this timeframe
                            </p>
                            <p className="text-[11px] font-mono text-slate-400">
                              {salesPullPreview && salesPullPreview.summary.skippedOutOfStock > 0
                                ? `${salesPullPreview.summary.skippedOutOfStock} sold SKU(s) have 0 stock on hand.`
                                : salesPullPreview &&
                                  salesPullPreview.summary.skippedAlreadyProcessed > 0
                                ? `${salesPullPreview.summary.skippedAlreadyProcessed} sale record(s) already applied to pull list.`
                                : 'Sync MicroBiz POS DBF or upload a POS Sales CSV to pull sold items.'}
                            </p>
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={handlePullSoldItemsToShelf}
                        disabled={
                          !salesPullPreview || salesPullPreview.summary.totalSkusAffected === 0
                        }
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:cursor-not-allowed transition-colors"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Add to Pull List</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-extrabold text-white">
                    Backroom Pull List ({shelfMetrics.totalSkus} SKUs)
                  </h3>
                  <p className="text-xs text-slate-300 font-mono">
                    {shelfMetrics.toPullCount} remaining ({shelfMetrics.totalUnitsToPull} units) &bull;{' '}
                    {shelfMetrics.pulledCount} pulled
                  </p>
                </div>

                {shelfItems.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportShelfPdf}
                      className="px-3 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileDown className="w-4 h-4" />
                      <span>PDF Pull Sheet</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExportShelfCsv}
                      className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4 text-cyan-300" />
                      <span>CSV</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Filter Tabs & Clear Actions */}
              {shelfItems.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setShelfFilter('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        shelfFilter === 'all'
                          ? 'bg-sky-400 text-slate-950'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      All ({shelfMetrics.totalSkus})
                    </button>
                    <button
                      type="button"
                      onClick={() => setShelfFilter('to_pull')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        shelfFilter === 'to_pull'
                          ? 'bg-sky-400 text-slate-950'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      To Pull ({shelfMetrics.toPullCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setShelfFilter('pulled')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        shelfFilter === 'pulled'
                          ? 'bg-sky-400 text-slate-950'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Pulled ({shelfMetrics.pulledCount})
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    {shelfMetrics.pulledCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setShelfItems((prev) => prev.filter((i) => !i.isPulled));
                          showFeedback('Cleared completed pull items.', 'info');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-xs font-bold text-slate-300 border border-slate-800 cursor-pointer"
                      >
                        Clear Pulled ({shelfMetrics.pulledCount})
                      </button>
                    )}

                    {!confirmClearShelf ? (
                      <button
                        type="button"
                        onClick={() => setConfirmClearShelf(true)}
                        className="px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-rose-500/20 text-xs font-bold text-rose-300 border border-slate-800 cursor-pointer"
                      >
                        Clear All
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setShelfItems([]);
                            setStagedShelfItem(null);
                            setConfirmClearShelf(false);
                            showFeedback('Cleared Shelf Pull List.', 'info');
                          }}
                          className="px-3 py-1.5 rounded-xl bg-rose-500 text-white text-xs font-extrabold cursor-pointer"
                        >
                          Confirm Clear
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearShelf(false)}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Pull List Items */}
              {filteredShelfItems.length === 0 ? (
                <div className="p-8 rounded-2xl bg-slate-950/70 border border-slate-800/80 text-center space-y-2">
                  <Package className="w-8 h-8 text-sky-400 mx-auto opacity-80" />
                  <p className="text-sm font-bold text-white">
                    {shelfItems.length === 0
                      ? 'Your Shelf Replenishment Pull List is empty'
                      : 'No items match this filter'}
                  </p>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Scan a shelf barcode or search for a product above to build your backroom pick list.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-800 rounded-2xl border border-slate-800 bg-slate-950/60 overflow-hidden">
                  {filteredShelfItems.map((item) => (
                    <div
                      key={item.id}
                      onClick={() =>
                        setStagedShelfItem({
                          existingId: item.id,
                          itemId: item.itemId,
                          sku: item.sku,
                          name: item.name,
                          size: item.size,
                          category: item.category,
                          location: item.location,
                          expectedQty: item.expectedQty,
                          floorShelfCapacity: item.floorShelfCapacity,
                          backroomCapacity: item.backroomCapacity,
                          pullQty: item.pullQty,
                        })
                      }
                      className={`p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors cursor-pointer ${
                        item.isPulled
                          ? 'opacity-65 bg-slate-950/40'
                          : stagedShelfItem?.existingId === item.id
                          ? 'bg-sky-500/10'
                          : 'hover:bg-slate-900/80'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            soundFx.playCountConfirmed();
                            setShelfItems((prev) =>
                              prev.map((entry) =>
                                entry.id === item.id
                                  ? { ...entry, isPulled: !entry.isPulled }
                                  : entry
                              )
                            );
                          }}
                          className="mt-0.5 text-sky-400 hover:text-sky-300 shrink-0 cursor-pointer"
                          title={item.isPulled ? 'Mark as To Pull' : 'Mark as Pulled'}
                        >
                          {item.isPulled ? (
                            <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                          ) : (
                            <Circle className="w-5 h-5" />
                          )}
                        </button>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <div
                              className={`text-sm font-extrabold truncate ${
                                item.isPulled ? 'line-through text-slate-400' : 'text-white'
                              }`}
                            >
                              {item.name}
                            </div>
                            {item.addedFromSales && (
                              <span
                                className="px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-mono font-bold shrink-0"
                                title={
                                  item.lastSalesAddedAt
                                    ? `Added from POS sales at ${new Date(item.lastSalesAddedAt).toLocaleString()}`
                                    : 'Added from POS sales'
                                }
                              >
                                From Sales
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-300">
                            <span className="text-sky-300">{item.sku}</span>
                            {item.size && (
                              <>
                                <span aria-hidden="true">&bull;</span>
                                <span>Size: {item.size}</span>
                              </>
                            )}
                            {item.location && (
                              <>
                                <span aria-hidden="true">&bull;</span>
                                <span className="text-cyan-300">Loc: {item.location}</span>
                              </>
                            )}
                            <span aria-hidden="true">&bull;</span>
                            <span>On-Hand: {item.expectedQty}</span>
                          </div>
                        </div>
                      </div>

                      <div
                        className="flex items-center justify-end gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setShelfItems((prev) =>
                              prev.map((entry) =>
                                entry.id === item.id
                                  ? { ...entry, pullQty: Math.max(1, entry.pullQty - 1) }
                                  : entry
                              )
                            );
                          }}
                          className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-white cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-10 text-center font-mono font-black text-sm text-white">
                          {item.pullQty}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setShelfItems((prev) =>
                              prev.map((entry) =>
                                entry.id === item.id
                                  ? { ...entry, pullQty: entry.pullQty + 1 }
                                  : entry
                              )
                            );
                          }}
                          className="w-8 h-8 rounded-lg bg-sky-400 hover:bg-sky-300 text-slate-950 flex items-center justify-center font-bold cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setShelfItems((prev) => prev.filter((e) => e.id !== item.id));
                          }}
                          className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-800 flex items-center justify-center text-slate-400 hover:text-rose-300 cursor-pointer ml-1"
                          title="Remove from pull list"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ========================================================= */}
        {/* WORKFLOW 2: CREATE ORDER LIST (PO LIST BY VENDOR)         */}
        {/* ========================================================= */}
        {activeView === 'order' && (
          <div className="space-y-5">
            {/* Button to open Order Screen with Number Pad */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setOrderSubMode('scanner');
              }}
              className="w-full p-4 sm:p-5 rounded-3xl bg-cyan-400 hover:bg-cyan-300 active:scale-[0.99] text-slate-950 border border-cyan-300 shadow-lg shadow-cyan-950/40 flex items-center justify-between gap-3 cursor-pointer transition-all group"
            >
              <div className="flex items-center gap-3.5 min-w-0 text-left">
                <div className="w-11 h-11 rounded-2xl bg-slate-950/15 flex items-center justify-center shrink-0">
                  <Scan className="w-6 h-6 text-slate-950 stroke-[2.5]" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm sm:text-base font-black text-slate-950 leading-tight">
                    Scan &amp; Order Products (Number Pad)
                  </div>
                  <div className="text-xs font-bold text-slate-950/75 mt-0.5">
                    Open barcode scanner and keypad to add or update product order quantities
                  </div>
                </div>
              </div>
              <div className="w-9 h-9 rounded-xl bg-slate-950/15 flex items-center justify-center shrink-0 group-hover:translate-x-0.5 transition-transform">
                <ArrowRight className="w-5 h-5 text-slate-950 stroke-[2.5]" />
              </div>
            </button>

            {/* MicroBiz Sales Auto-Reorder Suggestions Banner */}
            <section className="p-4 rounded-3xl bg-slate-900 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
                  <h3 className="text-xs sm:text-sm font-extrabold text-white">
                    MicroBiz Sales Velocity Auto-Reorder
                  </h3>
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 font-mono tabular-nums text-[10px] font-bold text-emerald-300">
                    {autoReorderCandidates.length} SKUs Suggested
                  </span>
                </div>
                <p className="text-xs text-slate-300">
                  Calculates order quantities automatically from synced MicroBiz 30-day sales velocity vs. current on-hand stock.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 w-full sm:w-auto shrink-0">
                <select
                  value={targetSupplyDays}
                  onChange={(e) => setTargetSupplyDays(Number(e.target.value) as 7 | 14 | 30)}
                  aria-label="Target supply days for auto-reorder"
                  className="h-[42px] w-full sm:w-44 px-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono font-bold text-slate-200 focus:outline-none focus:border-emerald-400 cursor-pointer"
                >
                  <option value={7}>7 Days Supply (7d)</option>
                  <option value={14}>14 Days Supply (14d)</option>
                  <option value={30}>30 Days Supply (30d)</option>
                </select>

                <button
                  type="button"
                  disabled={autoReorderCandidates.length === 0}
                  onClick={handleApplyAutoReorderSuggestions}
                  className="h-[42px] w-full sm:w-44 px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>Add Suggested ({autoReorderCandidates.length})</span>
                </button>
              </div>
            </section>

            {/* Active / Last Scanned Order Item Card */}
            {activeOrderItem && (
              <section className="p-4 sm:p-5 rounded-3xl bg-slate-900 border-2 border-cyan-400/70 shadow-lg space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-cyan-300 font-bold block">
                      Selected Order Item
                    </span>
                    <h3 className="text-base sm:text-lg font-black text-white truncate">
                      {activeOrderItem.name}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono text-slate-300">
                      <span className="text-cyan-300 font-bold">SKU: {activeOrderItem.sku}</span>
                      {(() => {
                        const itemAbc =
                          abcMap.get(activeOrderItem.sku.trim().toLowerCase())?.abcClass || 'C';
                        return (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold border ${getAbcBadgeClasses(
                              itemAbc
                            )}`}
                          >
                            Class {itemAbc}
                          </span>
                        );
                      })()}
                      {activeOrderItem.vendorSku && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span>Vendor SKU: {activeOrderItem.vendorSku}</span>
                        </>
                      )}
                      {activeOrderItem.size && (
                        <>
                          <span aria-hidden="true">&bull;</span>
                          <span>Size: {activeOrderItem.size}</span>
                        </>
                      )}
                      <span aria-hidden="true">&bull;</span>
                      <span>Vendor: {activeOrderItem.vendor}</span>
                    </div>
                  </div>

                  <div className="text-right font-mono shrink-0">
                    <span className="text-[11px] text-slate-300 block">Current Stock</span>
                    <span className="text-base sm:text-lg font-black text-white">
                      {activeOrderItem.expectedQty}
                    </span>
                  </div>
                </div>

                <div className="pt-2.5 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-xs font-bold text-slate-300">Order Qty:</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          const step =
                            activeOrderItem.unitsPerCase && activeOrderItem.unitsPerCase > 1
                              ? activeOrderItem.unitsPerCase
                              : 1;
                          setOrderItems((prev) =>
                            prev.map((entry) =>
                              entry.id === activeOrderItem.id
                                ? {
                                    ...entry,
                                    orderQty: Math.max(
                                      step,
                                      roundUpToCaseQty(entry.orderQty - step, entry.unitsPerCase)
                                    ),
                                  }
                                : entry
                            )
                          );
                        }}
                        className="w-9 h-9 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-white cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="min-w-[4.5rem] px-2.5 h-9 rounded-xl bg-slate-950 border border-cyan-400/60 inline-flex items-center justify-center font-mono font-black text-sm text-white whitespace-nowrap">
                        {formatOrderCaseQty(activeOrderItem.orderQty, activeOrderItem.unitsPerCase)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          const step =
                            activeOrderItem.unitsPerCase && activeOrderItem.unitsPerCase > 1
                              ? activeOrderItem.unitsPerCase
                              : 1;
                          setOrderItems((prev) =>
                            prev.map((entry) =>
                              entry.id === activeOrderItem.id
                                ? {
                                    ...entry,
                                    orderQty: roundUpToCaseQty(
                                      entry.orderQty + step,
                                      entry.unitsPerCase
                                    ),
                                  }
                                : entry
                            )
                          );
                        }}
                        className="w-9 h-9 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 flex items-center justify-center font-bold cursor-pointer"
                      >
                        <Plus className="w-4 h-4 stroke-[2.5]" />
                      </button>
                    </div>

                    {activeOrderItem.unitsPerCase && activeOrderItem.unitsPerCase > 1 && (
                      <span className="px-2.5 py-1 rounded-xl bg-amber-500/15 border border-amber-500/35 text-xs font-mono font-bold text-amber-300">
                        Case Size: {activeOrderItem.unitsPerCase} pcs
                      </span>
                    )}
                  </div>

                  {/* Vendor quick edit & extended cost */}
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-400">Vendor:</span>
                      <input
                        type="text"
                        value={activeOrderItem.vendor}
                        onChange={(e) => {
                          const nextVendor = e.target.value;
                          setOrderItems((prev) =>
                            prev.map((entry) =>
                              entry.id === activeOrderItem.id
                                ? { ...entry, vendor: nextVendor }
                                : entry
                            )
                          );
                        }}
                        className="w-36 px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white font-medium"
                      />
                    </div>

                    {activeOrderItem.cost !== undefined && activeOrderItem.cost > 0 && (
                      <div className="font-mono text-xs text-slate-300">
                        Line Total:{' '}
                        <strong className="text-emerald-300">
                          ${(activeOrderItem.cost * activeOrderItem.orderQty).toFixed(2)}
                        </strong>
                      </div>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* Order Summary & Global Export Controls */}
            <section className="p-4 sm:p-5 rounded-3xl bg-slate-900 border border-slate-800 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-extrabold text-white">
                    Purchase Order List by Vendor
                  </h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono text-slate-300">
                    <span className="text-cyan-300 font-bold">
                      {orderSummary.totalVendors} Vendors
                    </span>
                    <span aria-hidden="true">&bull;</span>
                    <span>{orderSummary.totalSkus} SKUs</span>
                    <span aria-hidden="true">&bull;</span>
                    <span>{orderSummary.totalUnits} Total Units</span>
                    {orderSummary.totalCost > 0 && (
                      <>
                        <span aria-hidden="true">&bull;</span>
                        <span className="text-emerald-300 font-bold">
                          Est. Total: ${orderSummary.totalCost.toFixed(2)}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {orderItems.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleExportOrderPdf()}
                      className="px-3.5 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer shadow-sm"
                    >
                      <FileDown className="w-4 h-4" />
                      <span>Export All PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportOrderCsv()}
                      className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4 text-cyan-300" />
                      <span>Export All CSV</span>
                    </button>

                    {!confirmClearOrder ? (
                      <button
                        type="button"
                        onClick={() => setConfirmClearOrder(true)}
                        className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-rose-500/20 text-xs font-bold text-rose-300 border border-slate-800 cursor-pointer"
                      >
                        Clear List
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            soundFx.playKeyClick();
                            setOrderItems([]);
                            setActiveOrderItemId(null);
                            setConfirmClearOrder(false);
                            showFeedback('Cleared Order List.', 'info');
                          }}
                          className="px-3 py-2 rounded-xl bg-rose-500 text-white text-xs font-extrabold cursor-pointer"
                        >
                          Confirm Clear
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearOrder(false)}
                          className="px-2.5 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Vendor Filter Bar */}
              {vendorGroups.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  <button
                    type="button"
                    onClick={() => setSelectedVendorFilter('ALL')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                      selectedVendorFilter === 'ALL'
                        ? 'bg-cyan-400 text-slate-950'
                        : 'bg-slate-950 text-slate-300 hover:text-white border border-slate-800'
                    }`}
                  >
                    All Vendors ({vendorGroups.length})
                  </button>
                  {vendorGroups.map((g) => (
                    <button
                      key={g.vendorName}
                      type="button"
                      onClick={() => setSelectedVendorFilter(g.vendorName)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                        selectedVendorFilter === g.vendorName
                          ? 'bg-cyan-400 text-slate-950'
                          : 'bg-slate-950 text-slate-300 hover:text-white border border-slate-800'
                      }`}
                    >
                      {g.vendorName} ({g.items.length})
                    </button>
                  ))}
                </div>
              )}

              {/* Vendor Groups */}
              {displayedVendorGroups.length === 0 ? (
                <div className="p-8 rounded-2xl bg-slate-950/70 border border-slate-800/80 text-center space-y-2">
                  <ShoppingCart className="w-8 h-8 text-cyan-300 mx-auto opacity-80" />
                  <p className="text-sm font-bold text-white">
                    No products scanned to order yet
                  </p>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Scan products or search above. Items will automatically organize by vendor with PDF and CSV purchase order exports.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {displayedVendorGroups.map((group) => (
                    <div
                      key={group.vendorName}
                      className="rounded-2xl border border-slate-800 bg-slate-950/70 overflow-hidden"
                    >
                      {/* Vendor Group Header */}
                      <div className="p-3.5 sm:p-4 bg-slate-900/90 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Building2 className="w-4 h-4 text-cyan-300 shrink-0" />
                            <h4 className="text-sm sm:text-base font-black text-white truncate">
                              {group.vendorName}
                            </h4>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] font-mono text-slate-300">
                            <span>{group.items.length} SKUs</span>
                            <span aria-hidden="true">&bull;</span>
                            <span>{group.totalUnits} Units</span>
                            {group.totalCost > 0 && (
                              <>
                                <span aria-hidden="true">&bull;</span>
                                <span className="text-emerald-300 font-bold">
                                  Subtotal: ${group.totalCost.toFixed(2)}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleExportOrderPdf(group.vendorName)}
                            className="px-2.5 py-1.5 rounded-lg bg-cyan-400/20 hover:bg-cyan-400/30 border border-cyan-400/40 text-cyan-200 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            <span>Vendor PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportOrderCsv(group.vendorName)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5 text-cyan-300" />
                            <span>Vendor CSV</span>
                          </button>
                        </div>
                      </div>

                      {/* Vendor Line Items */}
                      <div className="divide-y divide-slate-800/80">
                        {group.items.map((item) => (
                          <div
                            key={item.id}
                            onClick={() => {
                              setActiveOrderItemId(item.id);
                              const catalogMatch = findCatalogItem(item.sku);
                              if (catalogMatch) {
                                handleSelectOrderProduct(catalogMatch);
                              } else {
                                handleSelectOrderProduct({
                                  id: item.itemId || item.id,
                                  sku: item.sku,
                                  vendor: item.vendor,
                                  vendorSku: item.vendorSku,
                                  name: item.name,
                                  size: item.size,
                                  category: item.category || 'Uncategorized',
                                  location: item.location,
                                  expectedQty: item.expectedQty,
                                  countedQty: 0,
                                  cost: item.cost,
                                  unitsPerCase: item.unitsPerCase,
                                });
                              }
                            }}
                            title="Click to load onto Order Scanner & Number Pad"
                            className={`p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors cursor-pointer ${
                              activeOrderItem?.id === item.id
                                ? 'bg-cyan-500/10'
                                : 'hover:bg-slate-900/60'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-extrabold text-white truncate">
                                {item.name}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-300">
                                <span className="text-cyan-300">{item.sku}</span>
                                {item.vendorSku && (
                                  <>
                                    <span aria-hidden="true">&bull;</span>
                                    <span>V-SKU: {item.vendorSku}</span>
                                  </>
                                )}
                                {item.size && (
                                  <>
                                    <span aria-hidden="true">&bull;</span>
                                    <span>Size: {item.size}</span>
                                  </>
                                )}
                                {item.unitsPerCase && item.unitsPerCase > 1 && (
                                  <>
                                    <span aria-hidden="true">&bull;</span>
                                    <span className="text-amber-300 font-bold">
                                      Case: {item.unitsPerCase}
                                    </span>
                                  </>
                                )}
                                <span aria-hidden="true">&bull;</span>
                                <span>On-Hand: {item.expectedQty}</span>
                                {(() => {
                                  const sm = salesMetricsBySku.get(normalizeSkuKey(item.sku));
                                  if (!sm || sm.unitsSoldWindow <= 0) return null;
                                  return (
                                    <>
                                      <span aria-hidden="true">&bull;</span>
                                      <span className="text-emerald-400 font-bold tabular-nums">
                                        Sold 30d: {sm.unitsSoldWindow} ({sm.avgDailyVelocity.toFixed(1)}/d
                                        {sm.daysOfSupply !== null ? ` • ${sm.daysOfSupply.toFixed(0)}d left` : ''})
                                      </span>
                                    </>
                                  );
                                })()}
                                {item.cost !== undefined && item.cost > 0 && (
                                  <>
                                    <span aria-hidden="true">&bull;</span>
                                    <span className="text-emerald-300">
                                      ${item.cost.toFixed(2)} ea ($
                                      {(item.cost * item.orderQty).toFixed(2)})
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>

                            <div
                              className="flex items-center justify-end gap-2 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  const step =
                                    item.unitsPerCase && item.unitsPerCase > 1
                                      ? item.unitsPerCase
                                      : 1;
                                  setOrderItems((prev) =>
                                    prev.map((entry) =>
                                      entry.id === item.id
                                        ? {
                                            ...entry,
                                            orderQty: Math.max(
                                              step,
                                              roundUpToCaseQty(
                                                entry.orderQty - step,
                                                entry.unitsPerCase
                                              )
                                            ),
                                          }
                                        : entry
                                    )
                                  );
                                }}
                                className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 flex items-center justify-center text-white cursor-pointer"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="min-w-[2.5rem] px-1.5 text-center font-mono font-black text-xs sm:text-sm text-white whitespace-nowrap">
                                {formatOrderCaseQty(item.orderQty, item.unitsPerCase)}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  const step =
                                    item.unitsPerCase && item.unitsPerCase > 1
                                      ? item.unitsPerCase
                                      : 1;
                                  setOrderItems((prev) =>
                                    prev.map((entry) =>
                                      entry.id === item.id
                                        ? {
                                            ...entry,
                                            orderQty: roundUpToCaseQty(
                                              entry.orderQty + step,
                                              entry.unitsPerCase
                                            ),
                                          }
                                        : entry
                                    )
                                  );
                                }}
                                className="w-8 h-8 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 flex items-center justify-center font-bold cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  setOrderItems((prev) =>
                                    prev.filter((e) => e.id !== item.id)
                                  );
                                }}
                                className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-rose-500/20 border border-slate-800 flex items-center justify-center text-slate-400 hover:text-rose-300 cursor-pointer ml-1"
                                title="Remove from order list"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
