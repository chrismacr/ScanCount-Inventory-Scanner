import React, { useState, useMemo } from 'react';
import {
  CalendarClock,
  Scan,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Plus,
  Minus,
  Trash2,
  FileDown,
  FileSpreadsheet,
  Search,
  MapPin,
  Package,
  X,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Save,
  ArrowRightLeft,
  Flag,
  RotateCcw,
  FileText,
  Filter,
  ChevronDown,
  Check,
  FileX,
  DollarSign,
  Undo2,
  ClipboardCheck,
} from 'lucide-react';
import { ScannerKeyboardButton, useBluetoothKeyboard } from './BluetoothSoftKeyboard';
import { InventoryItem, InventorySession } from '../types/inventory';
import {
  SHELF_LIFE_PRESETS,
  ShelfLifePresetId,
  TrackedBeverageLot,
  ExpiredWriteOffRecord,
  LotRotationScheduleInterval,
  decodeBeverageLotCode,
  isLikelyBeverageLotCode,
  evaluateLotFreshness,
  evaluateLotRotationStatus,
  computeNextRotationCheckDate,
  formatReadableDate,
  loadTrackedBeverageLots,
  saveTrackedBeverageLots,
  loadExpiredWriteOffRecords,
  saveExpiredWriteOffRecords,
  getBeverageLotAlertSummary,
  exportTrackedLotsCsv,
  exportTrackedLotsPdf,
  exportExpiredWriteOffsCsv,
  exportExpiredWriteOffsPdf,
} from '../utils/lotDecoder';
import {
  getCombinedLocations,
  findLocationByBarcode,
} from '../utils/locations';
import { AppTopBar } from './AppTopBar';
import { soundFx } from '../utils/audio';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { useBackHandler } from '../utils/backNavigation';
import { lookupLocalProductByBarcode, isCaseBarcodeMatch } from '../services/localProductDb';

export type LotTrackerSubView =
  | 'hub'
  | 'new_lot'
  | 'rotation_check'
  | 'lot_reports'
  | 'write_offs';

interface LotTrackerScreenProps {
  session: InventorySession;
  companyLogo?: string | null;
  companyName?: string | null;
  initialSubView?: LotTrackerSubView;
  onBack: () => void;
}

type LotFilterTab =
  | 'all'
  | 'rotation_schedule'
  | 'action_needed'
  | 'expired'
  | 'expiring_soon'
  | 'fresh'
  | 'sold'
  | 'written_off';

type WriteOffStatusFilter = 'pending_pos' | 'entered_pos' | 'all';

const LAST_SHELF_LIFE_RULE_STORAGE_KEY = 'scancount_last_shelf_life_rule_v1';

function loadLastShelfLifeRule(): { presetId: ShelfLifePresetId; customDays: string } {
  if (typeof window === 'undefined') {
    return { presetId: 'craft_beer_180', customDays: '120' };
  }
  try {
    const raw = window.localStorage.getItem(LAST_SHELF_LIFE_RULE_STORAGE_KEY);
    if (!raw) return { presetId: 'craft_beer_180', customDays: '120' };
    const parsed = JSON.parse(raw);
    const validPreset = SHELF_LIFE_PRESETS.some((p) => p.id === parsed?.presetId)
      ? (parsed.presetId as ShelfLifePresetId)
      : 'craft_beer_180';
    const validCustomDays =
      typeof parsed?.customDays === 'string' && parsed.customDays.trim().length > 0
        ? parsed.customDays
        : '120';
    return { presetId: validPreset, customDays: validCustomDays };
  } catch {
    return { presetId: 'craft_beer_180', customDays: '120' };
  }
}

export function LotTrackerScreen({
  session,
  companyLogo,
  companyName,
  initialSubView = 'hub',
  onBack,
}: LotTrackerScreenProps) {
  const { closeKeyboard } = useBluetoothKeyboard();
  const [activeSubView, setActiveSubView] = useState<LotTrackerSubView>(initialSubView);
  const [trackedLots, setTrackedLots] = useState<TrackedBeverageLot[]>(() =>
    loadTrackedBeverageLots()
  );
  const [writeOffRecords, setWriteOffRecords] = useState<ExpiredWriteOffRecord[]>(() =>
    loadExpiredWriteOffRecords()
  );

  useBackHandler(activeSubView !== 'hub', () => {
    setActiveSubView('hub');
  });

  // Decoder inputs (remembering last shelf-life rule across entries and sessions)
  const [lotInput, setLotInput] = useState<string>('');
  const [selectedLotFormatAltId, setSelectedLotFormatAltId] = useState<string | undefined>(
    undefined
  );
  const [presetId, setPresetId] = useState<ShelfLifePresetId>(
    () => loadLastShelfLifeRule().presetId
  );
  const [customDays, setCustomDays] = useState<string>(
    () => loadLastShelfLifeRule().customDays
  );
  const [manualProdDate, setManualProdDate] = useState<string>('');
  const [manualExpDate, setManualExpDate] = useState<string>('');

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        LAST_SHELF_LIFE_RULE_STORAGE_KEY,
        JSON.stringify({ presetId, customDays })
      );
    } catch {
      // Ignore storage errors
    }
  }, [presetId, customDays]);

  // New Lot inputs (including optional location scan)
  const [newLotLocationScanInput, setNewLotLocationScanInput] = useState<string>('');
  const [locationInput, setLocationInput] = useState<string>('');
  const [productQuery, setProductQuery] = useState<string>('');
  const [selectedProduct, setSelectedProduct] = useState<InventoryItem | null>(null);
  const [lotQty, setLotQty] = useState<string>('1');
  const [unitLabel, setUnitLabel] = useState<'cases' | 'units'>('units');
  const [notesInput, setNotesInput] = useState<string>('');
  const [rotationScheduleInput, setRotationScheduleInput] =
    useState<LotRotationScheduleInterval>(7);

  // Rotation Check screen inputs (optional location scan + product scan)
  const [rotationLocationScanInput, setRotationLocationScanInput] = useState<string>('');
  const [rotationSelectedLocation, setRotationSelectedLocation] = useState<string>('');
  const [rotationProductQuery, setRotationProductQuery] = useState<string>('');
  const [rotationSelectedProduct, setRotationSelectedProduct] =
    useState<InventoryItem | null>(null);
  const [rotationShowMode, setRotationShowMode] = useState<'flagged' | 'all_active'>('all_active');

  // Lot Reports UI state
  const [activeFilter, setActiveFilter] = useState<LotFilterTab>('all');
  const [isFilterDropdownOpen, setIsFilterDropdownOpen] = useState<boolean>(false);
  const [listSearch, setListSearch] = useState<string>('');
  const [banner, setBanner] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [isCalendarOpen, setIsCalendarOpen] = useState<boolean>(false);
  const [calendarViewYear, setCalendarViewYear] = useState<number>(() => new Date().getFullYear());
  const [calendarViewMonth, setCalendarViewMonth] = useState<number>(() => new Date().getMonth());

  // Inline Edit Lot state
  const [editingLotId, setEditingLotId] = useState<string | null>(null);
  const [editProductName, setEditProductName] = useState<string>('');
  const [editSku, setEditSku] = useState<string>('');
  const [editLotCode, setEditLotCode] = useState<string>('');
  const [editInitialQty, setEditInitialQty] = useState<string>('1');
  const [editSoldQty, setEditSoldQty] = useState<string>('0');
  const [editQty, setEditQty] = useState<string>('1');
  const [editUnitLabel, setEditUnitLabel] = useState<'cases' | 'units'>('units');
  const [editLocation, setEditLocation] = useState<string>('');
  const [editProdDate, setEditProdDate] = useState<string>('');
  const [editExpDate, setEditExpDate] = useState<string>('');
  const [editLastSoldDate, setEditLastSoldDate] = useState<string>('');
  const [editNotes, setEditNotes] = useState<string>('');
  const [editRotationSchedule, setEditRotationSchedule] =
    useState<LotRotationScheduleInterval>(null);

  // Expired Write-Off Modal & POS Write-Off Invoice List state
  const [writingOffLot, setWritingOffLot] = useState<TrackedBeverageLot | null>(null);
  const [writeOffQtyInput, setWriteOffQtyInput] = useState<string>('1');
  const [writeOffUnitCostInput, setWriteOffUnitCostInput] = useState<string>('0.00');
  const [writeOffReasonInput, setWriteOffReasonInput] = useState<string>(
    'Expired / Past Best-By Date'
  );
  const [writeOffStatusFilter, setWriteOffStatusFilter] =
    useState<WriteOffStatusFilter>('pending_pos');
  const [writeOffSearch, setWriteOffSearch] = useState<string>('');

  const openBestByCalendar = () => {
    soundFx.playKeyClick();
    const match = lotInput.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      setCalendarViewYear(Number(match[1]));
      setCalendarViewMonth(Number(match[2]) - 1);
    } else {
      const now = new Date();
      setCalendarViewYear(now.getFullYear());
      setCalendarViewMonth(now.getMonth());
    }
    setIsCalendarOpen((prev) => !prev);
  };

  const handleSelectCalendarDate = (yyyy: number, mmZeroIndexed: number, dd: number) => {
    soundFx.playKeyClick();
    const iso = `${yyyy}-${String(mmZeroIndexed + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    setLotInput(iso);
    setIsCalendarOpen(false);
  };

  const handleQuickJumpDays = (offsetDays: number) => {
    soundFx.playKeyClick();
    const target = new Date();
    target.setDate(target.getDate() + offsetDays);
    const yyyy = target.getFullYear();
    const mm = target.getMonth();
    const dd = target.getDate();
    setCalendarViewYear(yyyy);
    setCalendarViewMonth(mm);
    const iso = `${yyyy}-${String(mm + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    setLotInput(iso);
    setIsCalendarOpen(false);
  };

  const calendarDaysGrid = useMemo(() => {
    const firstDayOfWeek = new Date(calendarViewYear, calendarViewMonth, 1).getDay();
    const daysInMonth = new Date(calendarViewYear, calendarViewMonth + 1, 0).getDate();
    const cells: (number | null)[] = [];
    for (let i = 0; i < firstDayOfWeek; i++) {
      cells.push(null);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(d);
    }
    return cells;
  }, [calendarViewYear, calendarViewMonth]);

  const showBanner = (text: string, type: 'success' | 'error' = 'success') => {
    setBanner({ text, type });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  };

  const allLocations = useMemo(() => getCombinedLocations(session.items), [session.items]);

  const parsedCustomDays = useMemo(() => {
    const num = parseInt(customDays, 10);
    return Number.isFinite(num) && num > 0 ? num : 120;
  }, [customDays]);

  // Live decode result
  const decoded = useMemo(() => {
    const base = decodeBeverageLotCode(
      lotInput,
      presetId,
      parsedCustomDays,
      selectedLotFormatAltId
    );
    const effectiveProd = manualProdDate || base.productionDate;
    const effectiveExp = manualExpDate || base.expirationDate;
    const freshness = evaluateLotFreshness(effectiveProd, effectiveExp);
    return {
      ...base,
      productionDate: effectiveProd,
      expirationDate: effectiveExp,
      ageDays: freshness.ageDays,
      daysRemaining: freshness.daysRemaining,
      status: freshness.status,
    };
  }, [
    lotInput,
    presetId,
    parsedCustomDays,
    selectedLotFormatAltId,
    manualProdDate,
    manualExpDate,
  ]);

  const lotInputRef = React.useRef<HTMLInputElement | null>(null);

  // Find a catalog product by exact or leading-zero stripped barcode/SKU/Case Barcode/Vendor SKU
  const findProductByBarcode = React.useCallback(
    (rawCode: string): InventoryItem | undefined => {
      const clean = rawCode.trim();
      if (!clean) return undefined;
      const cleanLower = clean.toLowerCase();
      const cleanZero = cleanLower.replace(/^0+/, '');

      const sessionMatch = session.items.find((item) => {
        const skuLower = item.sku.trim().toLowerCase();
        const caseLower = (item.caseBarcode || '').trim().toLowerCase();
        const vSkuLower = (item.vendorSku || '').trim().toLowerCase();

        if (
          skuLower === cleanLower ||
          (caseLower && caseLower === cleanLower) ||
          (vSkuLower && vSkuLower === cleanLower)
        ) {
          return true;
        }
        if (cleanZero.length >= 4) {
          if (skuLower.replace(/^0+/, '') === cleanZero) return true;
          if (caseLower && caseLower.replace(/^0+/, '') === cleanZero) return true;
          if (vSkuLower && vSkuLower.replace(/^0+/, '') === cleanZero) return true;
        }
        if (
          item.alternateBarcodes &&
          item.alternateBarcodes.some((alt) => {
            const altLower = alt.trim().toLowerCase();
            return (
              altLower === cleanLower ||
              (cleanZero.length >= 4 && altLower.replace(/^0+/, '') === cleanZero)
            );
          })
        ) {
          return true;
        }
        return false;
      });

      if (sessionMatch) return sessionMatch;
      return lookupLocalProductByBarcode(clean);
    },
    [session.items]
  );

  // Resolve a scanned or typed location string
  const resolveScannedLocation = React.useCallback(
    (rawCode: string): string | null => {
      const clean = rawCode.trim();
      if (!clean) return null;
      const matchedLoc = findLocationByBarcode(clean, session.items);
      if (matchedLoc) return matchedLoc.name;
      // Also allow partial/exact match against existing location names
      const byName = allLocations.find(
        (l) => l.name.trim().toLowerCase() === clean.toLowerCase()
      );
      if (byName) return byName.name;
      return null;
    },
    [session.items, allLocations]
  );

  // Populate selected product and related defaults on New Lot screen
  const populateProductSelection = React.useCallback(
    (item: InventoryItem, scannedCode?: string) => {
      soundFx.playScanSuccess();
      setSelectedProduct(item);
      setProductQuery(item.name);
      if (item.location && !locationInput) {
        setLocationInput(item.location);
      }
      if (scannedCode && isCaseBarcodeMatch(scannedCode, item)) {
        setUnitLabel('cases');
      }
      closeKeyboard();
    },
    [locationInput, closeKeyboard]
  );

  // Populate selected product on Rotation Check screen
  const populateRotationProductSelection = React.useCallback(
    (item: InventoryItem) => {
      soundFx.playScanSuccess();
      setRotationSelectedProduct(item);
      setRotationProductQuery(item.name);
      closeKeyboard();
    },
    [closeKeyboard]
  );

  // Live product search suggestions for New Lot screen
  const matchingProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    if (!q) return [];
    return session.items
      .filter(
        (item) =>
          item.sku.toLowerCase().includes(q) ||
          (item.caseBarcode && item.caseBarcode.toLowerCase().includes(q)) ||
          item.name.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
          (item.alternateBarcodes &&
            item.alternateBarcodes.some((b) => b.toLowerCase().includes(q)))
      )
      .slice(0, 6);
  }, [productQuery, session.items]);

  // Live product search suggestions for Rotation Check screen
  const matchingRotationProducts = useMemo(() => {
    const q = rotationProductQuery.trim().toLowerCase();
    if (!q) return [];
    return session.items
      .filter(
        (item) =>
          item.sku.toLowerCase().includes(q) ||
          (item.caseBarcode && item.caseBarcode.toLowerCase().includes(q)) ||
          item.name.toLowerCase().includes(q) ||
          (item.vendorSku && item.vendorSku.toLowerCase().includes(q)) ||
          (item.alternateBarcodes &&
            item.alternateBarcodes.some((b) => b.toLowerCase().includes(q)))
      )
      .slice(0, 6);
  }, [rotationProductQuery, session.items]);

  // Handle location scan on New Lot screen
  const handleNewLotLocationScanSubmit = (rawCode: string) => {
    const clean = rawCode.trim();
    if (!clean) return;
    const matchedName = resolveScannedLocation(clean) || clean;
    soundFx.playScanSuccess();
    setLocationInput(matchedName);
    setNewLotLocationScanInput('');
    showBanner(`Location set to "${matchedName}" for new lot entry.`, 'success');
  };

  // Handle location scan on Rotation Check screen
  const handleRotationLocationScanSubmit = (rawCode: string) => {
    const clean = rawCode.trim();
    if (!clean) return;
    const matchedName = resolveScannedLocation(clean) || clean;
    soundFx.playScanSuccess();
    setRotationSelectedLocation(matchedName);
    setRotationLocationScanInput('');
    showBanner(`Filtering Rotation Check by location: "${matchedName}".`, 'success');
  };

  // Handle barcode scan for New Lot product population (also checks if barcode is a Location barcode!)
  const handleProductBarcodeScan = React.useCallback(
    (rawCode: string) => {
      const clean = rawCode.trim();
      if (!clean) return;

      // Check if scanned code is a location barcode first
      const locMatch = findLocationByBarcode(clean, session.items);
      if (locMatch) {
        soundFx.playScanSuccess();
        setLocationInput(locMatch.name);
        setNewLotLocationScanInput('');
        showBanner(`Scanned location "${locMatch.name}".`, 'success');
        return;
      }

      const directMatch = findProductByBarcode(clean);
      if (directMatch) {
        populateProductSelection(directMatch, clean);
        return;
      }

      if (matchingProducts.length === 1) {
        populateProductSelection(matchingProducts[0], clean);
        return;
      }

      // Check if the scanned code is a beverage lot code (e.g. L + 5 or 6 digits, GS1-128, or date stamp)
      if (isLikelyBeverageLotCode(clean)) {
        soundFx.playScanSuccess();
        const normalizedLotScan = clean.toUpperCase();
        setLotInput(normalizedLotScan);
        setSelectedLotFormatAltId(undefined);
        if (
          !selectedProduct &&
          productQuery.trim().toUpperCase() === normalizedLotScan
        ) {
          setProductQuery('');
        }
        showBanner(
          `Scanned lot code "${normalizedLotScan}" into Step 3 (Lot Code).`,
          'success'
        );
        return;
      }

      soundFx.playNotFound();
      showBanner(`No product or location found matching barcode "${clean}".`, 'error');
    },
    [
      findProductByBarcode,
      matchingProducts,
      populateProductSelection,
      productQuery,
      selectedProduct,
      session.items,
    ]
  );

  // Handle barcode scan on Rotation Check screen (checks Location barcode first, then Product barcode, then Lot Code)
  const handleRotationBarcodeScan = React.useCallback(
    (rawCode: string) => {
      const clean = rawCode.trim();
      if (!clean) return;

      // 1. Check if it's a Location barcode
      const locMatch = findLocationByBarcode(clean, session.items);
      if (locMatch) {
        soundFx.playScanSuccess();
        setRotationSelectedLocation(locMatch.name);
        setRotationLocationScanInput('');
        showBanner(`Scanned location "${locMatch.name}" for Rotation Check.`, 'success');
        return;
      }

      // 2. Check if it's a Catalog Product barcode
      const directMatch = findProductByBarcode(clean);
      if (directMatch) {
        populateRotationProductSelection(directMatch);
        return;
      }

      // 3. Check if it matches a tracked lot's SKU or Lot Code directly
      const cleanLower = clean.toLowerCase();
      const matchedLot = trackedLots.find(
        (l) =>
          l.sku.trim().toLowerCase() === cleanLower ||
          l.lotCode.trim().toLowerCase() === cleanLower
      );
      if (matchedLot) {
        soundFx.playScanSuccess();
        setRotationSelectedProduct(null);
        setRotationProductQuery(matchedLot.sku);
        showBanner(`Found lot record for "${matchedLot.productName}".`, 'success');
        return;
      }

      if (matchingRotationProducts.length === 1) {
        populateRotationProductSelection(matchingRotationProducts[0]);
        return;
      }

      soundFx.playNotFound();
      showBanner(`No product, lot, or location found matching "${clean}".`, 'error');
    },
    [
      findProductByBarcode,
      matchingRotationProducts,
      populateRotationProductSelection,
      session.items,
      trackedLots,
    ]
  );

  // Hardware barcode scanner hook: routes scans based on active screen
  useBarcodeScanner({
    enabled: activeSubView === 'new_lot' || activeSubView === 'rotation_check',
    onScan: (scannedCode) => {
      if (activeSubView === 'rotation_check') {
        handleRotationBarcodeScan(scannedCode);
      } else {
        handleProductBarcodeScan(scannedCode);
      }
    },
  });

  // If GS1-128 lot barcode contains a GTIN that matches a catalog product, auto-populate it if none selected
  React.useEffect(() => {
    if (!selectedProduct && decoded.gs1Gtin) {
      const gtinMatch = findProductByBarcode(decoded.gs1Gtin);
      if (gtinMatch) {
        populateProductSelection(gtinMatch, decoded.gs1Gtin);
      }
    }
  }, [decoded.gs1Gtin, selectedProduct, findProductByBarcode, populateProductSelection]);

  const summary = useMemo(
    () => getBeverageLotAlertSummary(trackedLots, writeOffRecords),
    [trackedLots, writeOffRecords]
  );

  // Filtered lots for Rotation Check screen
  const rotationCheckLots = useMemo(() => {
    const locFilter = rotationSelectedLocation.trim().toLowerCase();
    const prodSearch = rotationProductQuery.trim().toLowerCase();

    return trackedLots
      .filter((lot) => {
        // Only active lots by default unless searching a specific product/lot
        if (lot.quantity <= 0 && !rotationSelectedProduct && !prodSearch) return false;

        if (locFilter) {
          const lotLoc = (lot.location || '').trim().toLowerCase();
          if (lotLoc !== locFilter && !lotLoc.includes(locFilter)) {
            return false;
          }
        }

        if (rotationSelectedProduct) {
          const matchId = lot.itemId && lot.itemId === rotationSelectedProduct.id;
          const matchSku =
            lot.sku.trim().toLowerCase() === rotationSelectedProduct.sku.trim().toLowerCase();
          return Boolean(matchId || matchSku);
        }

        if (prodSearch) {
          return (
            lot.productName.toLowerCase().includes(prodSearch) ||
            lot.sku.toLowerCase().includes(prodSearch) ||
            lot.lotCode.toLowerCase().includes(prodSearch)
          );
        }

        if (rotationShowMode === 'flagged') {
          const rot = evaluateLotRotationStatus(lot);
          return rot.isCheckNeeded;
        }

        return lot.quantity > 0;
      })
      .sort((a, b) => {
        const rotA = evaluateLotRotationStatus(a);
        const rotB = evaluateLotRotationStatus(b);
        if (rotA.isCheckNeeded !== rotB.isCheckNeeded) {
          return rotA.isCheckNeeded ? -1 : 1;
        }
        if (a.expirationDate && b.expirationDate) {
          return a.expirationDate.localeCompare(b.expirationDate);
        }
        if (a.expirationDate && !b.expirationDate) return -1;
        if (!a.expirationDate && b.expirationDate) return 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [
    trackedLots,
    rotationSelectedLocation,
    rotationSelectedProduct,
    rotationProductQuery,
    rotationShowMode,
  ]);

  // Sort active tracked lots in FEFO (First Expired, First Out) order, or Sold/Depleted lots by most recent sale
  const filteredLots = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return trackedLots
      .filter((lot) => {
        if (q) {
          const matchesText =
            lot.productName.toLowerCase().includes(q) ||
            lot.sku.toLowerCase().includes(q) ||
            lot.lotCode.toLowerCase().includes(q) ||
            (lot.location && lot.location.toLowerCase().includes(q));
          if (!matchesText) return false;
        }

        if (activeFilter === 'written_off') {
          return (lot.writtenOffQuantity || 0) > 0;
        }

        if (activeFilter === 'sold') {
          return lot.quantity <= 0;
        }

        // All active tabs only show in-stock lots (quantity > 0)
        if (lot.quantity <= 0) return false;

        if (activeFilter === 'rotation_schedule') {
          const rot = evaluateLotRotationStatus(lot);
          return rot.isCheckNeeded;
        }

        const { status } = evaluateLotFreshness(lot.productionDate, lot.expirationDate);
        if (activeFilter === 'action_needed') {
          return status === 'expired' || status === 'critical' || status === 'warning';
        }
        if (activeFilter === 'expired') return status === 'expired';
        if (activeFilter === 'expiring_soon') {
          return status === 'critical' || status === 'warning';
        }
        if (activeFilter === 'fresh') return status === 'fresh';
        return true;
      })
      .sort((a, b) => {
        if (activeFilter === 'written_off') {
          const wA = a.lastWrittenOffAt || a.updatedAt;
          const wB = b.lastWrittenOffAt || b.updatedAt;
          return wB.localeCompare(wA);
        }
        if (activeFilter === 'sold') {
          const soldA = a.lastSoldAt || a.updatedAt;
          const soldB = b.lastSoldAt || b.updatedAt;
          return soldB.localeCompare(soldA);
        }
        if (activeFilter === 'rotation_schedule') {
          const rotA = evaluateLotRotationStatus(a);
          const rotB = evaluateLotRotationStatus(b);
          if (rotA.isCheckNeeded !== rotB.isCheckNeeded) {
            return rotA.isCheckNeeded ? -1 : 1;
          }
          const daysA = rotA.daysUntilNextCheck ?? 9999;
          const daysB = rotB.daysUntilNextCheck ?? 9999;
          if (daysA !== daysB) return daysA - daysB;
        }
        if (a.expirationDate && b.expirationDate) {
          return a.expirationDate.localeCompare(b.expirationDate);
        }
        if (a.expirationDate && !b.expirationDate) return -1;
        if (!a.expirationDate && b.expirationDate) return 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [trackedLots, activeFilter, listSearch]);

  // Active lots that are currently expired or critical (for quick 1-tap write-off from the Write-Offs screen)
  const expiredActiveLots = useMemo(() => {
    return trackedLots
      .filter((lot) => {
        if (lot.quantity <= 0) return false;
        const { status } = evaluateLotFreshness(lot.productionDate, lot.expirationDate);
        return status === 'expired' || status === 'critical';
      })
      .sort((a, b) => (a.expirationDate || '').localeCompare(b.expirationDate || ''));
  }, [trackedLots]);

  // Filtered Write-Off records for POS Write-Off Invoice List
  const filteredWriteOffRecords = useMemo(() => {
    const q = writeOffSearch.trim().toLowerCase();
    return writeOffRecords
      .filter((rec) => {
        if (writeOffStatusFilter === 'pending_pos' && rec.enteredInPos) return false;
        if (writeOffStatusFilter === 'entered_pos' && !rec.enteredInPos) return false;
        if (q) {
          const matchesText =
            rec.productName.toLowerCase().includes(q) ||
            rec.sku.toLowerCase().includes(q) ||
            (rec.vendorSku && rec.vendorSku.toLowerCase().includes(q)) ||
            rec.lotCode.toLowerCase().includes(q) ||
            (rec.location && rec.location.toLowerCase().includes(q)) ||
            (rec.reason && rec.reason.toLowerCase().includes(q));
          if (!matchesText) return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [writeOffRecords, writeOffStatusFilter, writeOffSearch]);

  const handleSaveTrackedLot = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLot = lotInput.trim();
    if (!cleanLot) {
      soundFx.playNotFound();
      showBanner(
        presetId === 'already_expiry'
          ? 'Select a Best-By date from the calendar first.'
          : 'Enter or scan a beverage lot code first.',
        'error'
      );
      return;
    }

    const prodName =
      selectedProduct?.name ||
      productQuery.trim() ||
      'Unassigned Beverage Lot';
    const prodSku =
      selectedProduct?.sku ||
      decoded.gs1Gtin ||
      'LOT-ITEM';
    const prodLocation =
      locationInput.trim() ||
      selectedProduct?.location ||
      undefined;

    const parsedQty = parseInt(lotQty.trim(), 10);
    const finalQty = Number.isFinite(parsedQty) && parsedQty >= 0 ? parsedQty : 1;

    const now = new Date().toISOString();
    const newEntry: TrackedBeverageLot = {
      id: `lot_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      itemId: selectedProduct?.id,
      sku: prodSku,
      productName: prodName,
      category: selectedProduct?.category,
      location: prodLocation,
      lotCode: decoded.normalizedLot || cleanLot.toUpperCase(),
      formatLabel: decoded.formatLabel,
      productionDate: decoded.productionDate,
      expirationDate: decoded.expirationDate,
      shelfLifePresetId: presetId,
      shelfLifeDays:
        presetId === 'custom'
          ? parsedCustomDays
          : SHELF_LIFE_PRESETS.find((p) => p.id === presetId)?.days ?? null,
      quantity: finalQty,
      initialQuantity: finalQty,
      soldQuantity: 0,
      lastSoldAt: null,
      unitLabel,
      plantOrLineInfo: decoded.plantOrLineInfo,
      notes: notesInput.trim() || undefined,
      needsRotationCheck: false,
      rotationScheduleDays: rotationScheduleInput,
      lastRotationCheckedAt: null,
      nextRotationCheckDate: computeNextRotationCheckDate(rotationScheduleInput),
      createdAt: now,
      updatedAt: now,
    };

    const next = [newEntry, ...trackedLots];
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    soundFx.playCountConfirmed();
    showBanner(
      `Saved lot ${newEntry.lotCode} for "${newEntry.productName}"${
        newEntry.location ? ` at ${newEntry.location}` : ''
      }${
        newEntry.expirationDate ? ` (Best-By ${formatReadableDate(newEntry.expirationDate)})` : ''
      }.`,
      'success'
    );

    // Reset product and lot code while keeping scanned location and shelf-life rule for rapid multi-entry
    setSelectedProduct(null);
    setProductQuery('');
    setLotQty('1');
    setUnitLabel('units');
    setLotInput('');
    setSelectedLotFormatAltId(undefined);
    setManualProdDate('');
    setManualExpDate('');
    setNotesInput('');
    setRotationScheduleInput(7);
    setIsCalendarOpen(false);
  };

  const handleAdjustLotQty = (id: string, delta: number) => {
    soundFx.playKeyClick();
    const nowIso = new Date().toISOString();
    const next = trackedLots.map((lot) => {
      if (lot.id !== id) return lot;
      const nextQty = Math.max(0, lot.quantity + delta);
      const prevSold = lot.soldQuantity || 0;
      const baseInitial =
        lot.initialQuantity !== undefined && lot.initialQuantity > 0
          ? lot.initialQuantity
          : lot.quantity + prevSold;
      const nextInitial = Math.max(baseInitial, nextQty + prevSold);
      return {
        ...lot,
        quantity: nextQty,
        initialQuantity: nextInitial,
        updatedAt: nowIso,
      };
    });
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
  };

  const handleSetExactLotQty = (id: string, rawVal: string) => {
    const parsed = parseInt(rawVal, 10);
    const nextQty = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    const nowIso = new Date().toISOString();
    const next = trackedLots.map((lot) => {
      if (lot.id !== id) return lot;
      const prevSold = lot.soldQuantity || 0;
      const baseInitial =
        lot.initialQuantity !== undefined && lot.initialQuantity > 0
          ? lot.initialQuantity
          : lot.quantity + prevSold;
      const nextInitial = Math.max(baseInitial, nextQty + prevSold);
      return {
        ...lot,
        quantity: nextQty,
        initialQuantity: nextInitial,
        updatedAt: nowIso,
      };
    });
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
  };

  const handleRecordLotSale = (lot: TrackedBeverageLot, sellAmount: number = 1) => {
    const cleanSell = Math.min(lot.quantity, Math.max(1, sellAmount));
    if (cleanSell <= 0) return;
    soundFx.playCountConfirmed();
    const nowIso = new Date().toISOString();
    const prevSold = lot.soldQuantity || 0;
    const baseInitial =
      lot.initialQuantity !== undefined && lot.initialQuantity > 0
        ? lot.initialQuantity
        : lot.quantity + prevSold;
    const nextRemaining = Math.max(0, lot.quantity - cleanSell);
    const nextSold = prevSold + cleanSell;
    const targetSkuLower = lot.sku.trim().toLowerCase();

    const next = trackedLots.map((entry) => {
      if (entry.id === lot.id) {
        return {
          ...entry,
          initialQuantity: baseInitial,
          quantity: nextRemaining,
          soldQuantity: nextSold,
          lastSoldAt: nowIso,
          needsRotationCheck: nextRemaining > 0 ? true : false,
          rotationFlagReason: nextRemaining > 0 ? ('sold_stock' as const) : undefined,
          updatedAt: nowIso,
        };
      }
      const sameProduct =
        (lot.itemId && entry.itemId === lot.itemId) ||
        entry.sku.trim().toLowerCase() === targetSkuLower;
      if (sameProduct && entry.quantity > 0) {
        return {
          ...entry,
          needsRotationCheck: true,
          rotationFlagReason: 'sold_stock' as const,
          updatedAt: nowIso,
        };
      }
      return entry;
    });
    setTrackedLots(next);
    saveTrackedBeverageLots(next);

    if (nextRemaining === 0) {
      showBanner(
        `Lot ${lot.lotCode} (${lot.productName}) is now Sold Out (${nextSold}/${baseInitial} ${lot.unitLabel} sold).`,
        'success'
      );
    } else {
      showBanner(
        `Recorded ${cleanSell} ${lot.unitLabel} sold from lot ${lot.lotCode} (${nextSold} sold · ${nextRemaining} remaining) — Flagged to Check Rotation.`,
        'success'
      );
    }
  };

  const handleMarkRotationChecked = (lot: TrackedBeverageLot) => {
    soundFx.playCountConfirmed();
    const nowIso = new Date().toISOString();
    const nextSchedule = lot.rotationScheduleDays ?? null;
    const nextDue = computeNextRotationCheckDate(nextSchedule);
    const next = trackedLots.map((entry) =>
      entry.id === lot.id
        ? {
            ...entry,
            needsRotationCheck: false,
            rotationFlagReason: undefined,
            lastRotationCheckedAt: nowIso,
            nextRotationCheckDate: nextDue,
            updatedAt: nowIso,
          }
        : entry
    );
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    showBanner(
      `Marked lot ${lot.lotCode} (${lot.productName}) as rotation checked${
        nextDue ? ` · Next check ${formatReadableDate(nextDue)}` : ''
      }.`,
      'success'
    );
  };

  const handleToggleManualRotationFlag = (lot: TrackedBeverageLot) => {
    soundFx.playKeyClick();
    const nowIso = new Date().toISOString();
    const rot = evaluateLotRotationStatus(lot);
    const willFlag = !rot.isCheckNeeded;
    const next = trackedLots.map((entry) => {
      if (entry.id !== lot.id) return entry;
      if (willFlag) {
        return {
          ...entry,
          needsRotationCheck: true,
          rotationFlagReason: 'manual' as const,
          updatedAt: nowIso,
        };
      }
      return {
        ...entry,
        needsRotationCheck: false,
        rotationFlagReason: undefined,
        lastRotationCheckedAt: nowIso,
        nextRotationCheckDate: computeNextRotationCheckDate(entry.rotationScheduleDays ?? null),
        updatedAt: nowIso,
      };
    });
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    showBanner(
      willFlag
        ? `Flagged lot ${lot.lotCode} (${lot.productName}) to check shelf rotation.`
        : `Cleared rotation check flag on lot ${lot.lotCode}.`,
      'success'
    );
  };

  const handleUpdateLotRotationSchedule = (
    lot: TrackedBeverageLot,
    scheduleDays: LotRotationScheduleInterval
  ) => {
    soundFx.playKeyClick();
    const nowIso = new Date().toISOString();
    const nextDue = computeNextRotationCheckDate(scheduleDays);
    const next = trackedLots.map((entry) =>
      entry.id === lot.id
        ? {
            ...entry,
            rotationScheduleDays: scheduleDays,
            nextRotationCheckDate: nextDue,
            updatedAt: nowIso,
          }
        : entry
    );
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    showBanner(
      scheduleDays
        ? `Set ${scheduleDays}-day rotation schedule for lot ${lot.lotCode} (Next check: ${formatReadableDate(
            nextDue
          )}).`
        : `Switched lot ${lot.lotCode} to auto-flag on sales only.`,
      'success'
    );
  };

  const handleMarkAllRotationChecked = () => {
    soundFx.playCountConfirmed();
    const nowIso = new Date().toISOString();
    let clearedCount = 0;
    const next = trackedLots.map((entry) => {
      if (entry.quantity <= 0) return entry;
      const rot = evaluateLotRotationStatus(entry);
      if (!rot.isCheckNeeded) return entry;
      clearedCount++;
      return {
        ...entry,
        needsRotationCheck: false,
        rotationFlagReason: undefined,
        lastRotationCheckedAt: nowIso,
        nextRotationCheckDate: computeNextRotationCheckDate(entry.rotationScheduleDays ?? null),
        updatedAt: nowIso,
      };
    });
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    if (clearedCount > 0) {
      showBanner(
        `Marked ${clearedCount} flagged lot${clearedCount === 1 ? '' : 's'} as rotation checked.`,
        'success'
      );
    }
  };

  const handleMarkLotSoldOut = (lot: TrackedBeverageLot) => {
    if (lot.quantity <= 0) return;
    handleRecordLotSale(lot, lot.quantity);
  };

  const handleRestoreSoldLot = (lot: TrackedBeverageLot) => {
    soundFx.playKeyClick();
    const nowIso = new Date().toISOString();
    const prevSold = lot.soldQuantity || 0;
    const restoredQty =
      lot.initialQuantity !== undefined && lot.initialQuantity > 0
        ? lot.initialQuantity
        : Math.max(1, prevSold);

    const next = trackedLots.map((entry) =>
      entry.id === lot.id
        ? {
            ...entry,
            quantity: restoredQty,
            initialQuantity: restoredQty,
            soldQuantity: 0,
            lastSoldAt: null,
            updatedAt: nowIso,
          }
        : entry
    );
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    showBanner(
      `Restored lot ${lot.lotCode} (${lot.productName}) back to active rotation (${restoredQty} ${lot.unitLabel}).`,
      'success'
    );
  };

  const handleToggleLotUnitLabel = (lot: TrackedBeverageLot) => {
    soundFx.playKeyClick();
    const nextUnitLabel: 'cases' | 'units' = lot.unitLabel === 'cases' ? 'units' : 'cases';
    const next = trackedLots.map((entry) =>
      entry.id === lot.id
        ? {
            ...entry,
            unitLabel: nextUnitLabel,
            updatedAt: new Date().toISOString(),
          }
        : entry
    );
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    showBanner(
      `Changed lot ${lot.lotCode} (${lot.productName}) from ${lot.unitLabel} to ${nextUnitLabel}.`,
      'success'
    );
  };

  // Open the Expired Write-Off Modal for a tracked lot
  const handleOpenWriteOffModal = (lot: TrackedBeverageLot) => {
    soundFx.playKeyClick();
    const catalogItem = session.items.find(
      (it) =>
        (lot.itemId && it.id === lot.itemId) ||
        it.sku.trim().toLowerCase() === lot.sku.trim().toLowerCase()
    );
    const { status } = evaluateLotFreshness(lot.productionDate, lot.expirationDate);
    const defaultCost =
      catalogItem?.cost !== undefined && catalogItem.cost > 0
        ? catalogItem.cost.toFixed(2)
        : '0.00';

    setWritingOffLot(lot);
    setWriteOffQtyInput(String(Math.max(1, lot.quantity)));
    setWriteOffUnitCostInput(defaultCost);
    setWriteOffReasonInput(
      status === 'expired'
        ? 'Expired / Past Best-By Date'
        : 'Expiring Soon — Pulled from Shelf'
    );
  };

  // Confirm write-off: deducts from lot quantity only and logs an ExpiredWriteOffRecord for POS invoice entry
  const handleConfirmWriteOff = (e: React.FormEvent) => {
    e.preventDefault();
    if (!writingOffLot) return;

    const rawQty = parseInt(writeOffQtyInput.trim(), 10);
    const maxAvail = Math.max(1, writingOffLot.quantity);
    const cleanWriteOffQty =
      Number.isFinite(rawQty) && rawQty > 0 ? Math.min(maxAvail, rawQty) : maxAvail;

    const rawCost = parseFloat(writeOffUnitCostInput.trim());
    const cleanUnitCost = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : 0;
    const totalLoss = Number((cleanWriteOffQty * cleanUnitCost).toFixed(2));
    const cleanReason =
      writeOffReasonInput.trim() || 'Expired / Past Best-By Date';
    const nowIso = new Date().toISOString();

    const catalogItem = session.items.find(
      (it) =>
        (writingOffLot.itemId && it.id === writingOffLot.itemId) ||
        it.sku.trim().toLowerCase() === writingOffLot.sku.trim().toLowerCase()
    );

    const prevSold = writingOffLot.soldQuantity || 0;
    const prevWrittenOff = writingOffLot.writtenOffQuantity || 0;
    const baseInitial =
      writingOffLot.initialQuantity !== undefined && writingOffLot.initialQuantity > 0
        ? writingOffLot.initialQuantity
        : writingOffLot.quantity + prevSold + prevWrittenOff;
    const nextRemaining = Math.max(0, writingOffLot.quantity - cleanWriteOffQty);
    const nextWrittenOff = prevWrittenOff + cleanWriteOffQty;

    const nextLots = trackedLots.map((entry) => {
      if (entry.id !== writingOffLot.id) return entry;
      return {
        ...entry,
        initialQuantity: baseInitial,
        quantity: nextRemaining,
        writtenOffQuantity: nextWrittenOff,
        lastWrittenOffAt: nowIso,
        needsRotationCheck: nextRemaining > 0 ? entry.needsRotationCheck : false,
        updatedAt: nowIso,
      };
    });

    const newRecord: ExpiredWriteOffRecord = {
      id: `woff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      lotId: writingOffLot.id,
      itemId: writingOffLot.itemId || catalogItem?.id,
      sku: writingOffLot.sku,
      vendorSku: catalogItem?.vendorSku,
      productName: writingOffLot.productName,
      category: writingOffLot.category || catalogItem?.category,
      location: writingOffLot.location || catalogItem?.location,
      lotCode: writingOffLot.lotCode,
      productionDate: writingOffLot.productionDate,
      expirationDate: writingOffLot.expirationDate,
      quantity: cleanWriteOffQty,
      unitLabel: writingOffLot.unitLabel,
      unitCost: cleanUnitCost,
      totalCost: totalLoss,
      reason: cleanReason,
      createdAt: nowIso,
      enteredInPos: false,
      enteredInPosAt: null,
    };

    const nextWriteOffs = [newRecord, ...writeOffRecords];
    setTrackedLots(nextLots);
    saveTrackedBeverageLots(nextLots);
    setWriteOffRecords(nextWriteOffs);
    saveExpiredWriteOffRecords(nextWriteOffs);
    setWritingOffLot(null);
    soundFx.playCountConfirmed();

    showBanner(
      `Wrote off ${cleanWriteOffQty} ${writingOffLot.unitLabel} of "${writingOffLot.productName}" (Lot ${writingOffLot.lotCode} · $${totalLoss.toFixed(
        2
      )}) — Added to POS Write-Offs List.`,
      'success'
    );
  };

  // Toggle Entered in POS status on a single write-off record
  const handleToggleWriteOffPosStatus = (recordId: string) => {
    soundFx.playKeyClick();
    const nowIso = new Date().toISOString();
    const next = writeOffRecords.map((rec) => {
      if (rec.id !== recordId) return rec;
      const nextStatus = !rec.enteredInPos;
      return {
        ...rec,
        enteredInPos: nextStatus,
        enteredInPosAt: nextStatus ? nowIso : null,
      };
    });
    setWriteOffRecords(next);
    saveExpiredWriteOffRecords(next);
  };

  // Mark all pending write-off records as Entered in POS
  const handleMarkAllWriteOffsEnteredInPos = () => {
    soundFx.playCountConfirmed();
    const nowIso = new Date().toISOString();
    let countMarked = 0;
    const next = writeOffRecords.map((rec) => {
      if (rec.enteredInPos) return rec;
      countMarked++;
      return {
        ...rec,
        enteredInPos: true,
        enteredInPosAt: nowIso,
      };
    });
    setWriteOffRecords(next);
    saveExpiredWriteOffRecords(next);
    if (countMarked > 0) {
      showBanner(
        `Marked ${countMarked} write-off item${countMarked === 1 ? '' : 's'} as Entered in POS.`,
        'success'
      );
    }
  };

  // Undo a write-off and restore its quantity back to the source lot
  const handleRestoreWriteOffToLot = (rec: ExpiredWriteOffRecord) => {
    soundFx.playKeyClick();
    const nowIso = new Date().toISOString();
    let restoredToExisting = false;

    const nextLots = trackedLots.map((lot) => {
      const isMatch =
        (rec.lotId && lot.id === rec.lotId) ||
        (lot.sku.trim().toLowerCase() === rec.sku.trim().toLowerCase() &&
          lot.lotCode.trim().toLowerCase() === rec.lotCode.trim().toLowerCase());
      if (!isMatch || restoredToExisting) return lot;
      restoredToExisting = true;
      const prevWrittenOff = lot.writtenOffQuantity || 0;
      return {
        ...lot,
        quantity: lot.quantity + rec.quantity,
        writtenOffQuantity: Math.max(0, prevWrittenOff - rec.quantity),
        updatedAt: nowIso,
      };
    });

    if (!restoredToExisting) {
      nextLots.unshift({
        id: rec.lotId || `lot_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        itemId: rec.itemId,
        sku: rec.sku,
        productName: rec.productName,
        category: rec.category,
        location: rec.location,
        lotCode: rec.lotCode,
        formatLabel: 'Restored Lot',
        productionDate: rec.productionDate,
        expirationDate: rec.expirationDate,
        shelfLifePresetId: 'craft_beer_180',
        shelfLifeDays: 180,
        quantity: rec.quantity,
        initialQuantity: rec.quantity,
        soldQuantity: 0,
        writtenOffQuantity: 0,
        unitLabel: rec.unitLabel,
        createdAt: rec.createdAt,
        updatedAt: nowIso,
      });
    }

    const nextWriteOffs = writeOffRecords.filter((item) => item.id !== rec.id);
    setTrackedLots(nextLots);
    saveTrackedBeverageLots(nextLots);
    setWriteOffRecords(nextWriteOffs);
    saveExpiredWriteOffRecords(nextWriteOffs);
    showBanner(
      `Restored ${rec.quantity} ${rec.unitLabel} of "${rec.productName}" (Lot ${rec.lotCode}) back to active lot inventory.`,
      'success'
    );
  };

  // Delete a write-off log entry without modifying lot quantities
  const handleDeleteWriteOffRecord = (recordId: string) => {
    soundFx.playKeyClick();
    const next = writeOffRecords.filter((item) => item.id !== recordId);
    setWriteOffRecords(next);
    saveExpiredWriteOffRecords(next);
    showBanner('Removed write-off entry from list.', 'success');
  };

  const handleStartEditLot = (lot: TrackedBeverageLot) => {
    soundFx.playKeyClick();
    const soldQty = lot.soldQuantity || 0;
    const initialQty =
      lot.initialQuantity !== undefined && lot.initialQuantity > 0
        ? lot.initialQuantity
        : lot.quantity + soldQty;
    setEditingLotId(lot.id);
    setEditProductName(lot.productName);
    setEditSku(lot.sku);
    setEditLotCode(lot.lotCode);
    setEditInitialQty(String(initialQty));
    setEditSoldQty(String(soldQty));
    setEditQty(String(lot.quantity));
    setEditUnitLabel(lot.unitLabel);
    setEditLocation(lot.location || '');
    setEditProdDate(lot.productionDate || '');
    setEditExpDate(lot.expirationDate || '');
    setEditLastSoldDate(lot.lastSoldAt ? lot.lastSoldAt.slice(0, 10) : '');
    setEditNotes(lot.notes || '');
    setEditRotationSchedule(lot.rotationScheduleDays ?? null);
  };

  const handleSaveEditLot = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLotId) return;
    const cleanLotCode = editLotCode.trim().toUpperCase();
    if (!cleanLotCode) {
      soundFx.playNotFound();
      showBanner('Lot code cannot be empty.', 'error');
      return;
    }
    const parsedQty = parseInt(editQty.trim(), 10);
    const finalQty = Number.isFinite(parsedQty) && parsedQty >= 0 ? parsedQty : 0;
    const parsedSold = parseInt(editSoldQty.trim(), 10);
    const finalSold = Number.isFinite(parsedSold) && parsedSold >= 0 ? parsedSold : 0;
    const parsedInitial = parseInt(editInitialQty.trim(), 10);
    const finalInitial =
      Number.isFinite(parsedInitial) && parsedInitial >= 0
        ? Math.max(parsedInitial, finalQty + finalSold)
        : finalQty + finalSold;
    const now = new Date().toISOString();

    const next = trackedLots.map((lot) => {
      if (lot.id !== editingLotId) return lot;
      const nextLastSoldAt = editLastSoldDate.trim()
        ? editLastSoldDate.trim()
        : finalSold > 0
        ? lot.lastSoldAt || now
        : null;
      const scheduleChanged = (lot.rotationScheduleDays ?? null) !== editRotationSchedule;
      const nextCheckDate = scheduleChanged
        ? computeNextRotationCheckDate(editRotationSchedule)
        : lot.nextRotationCheckDate ?? computeNextRotationCheckDate(editRotationSchedule);
      const soldIncreased = finalSold > (lot.soldQuantity || 0) && finalQty > 0;
      return {
        ...lot,
        productName: editProductName.trim() || lot.productName,
        sku: editSku.trim() || lot.sku,
        lotCode: cleanLotCode,
        initialQuantity: finalInitial,
        soldQuantity: finalSold,
        quantity: finalQty,
        lastSoldAt: nextLastSoldAt,
        unitLabel: editUnitLabel,
        location: editLocation.trim() || undefined,
        productionDate: editProdDate.trim() || null,
        expirationDate: editExpDate.trim() || null,
        notes: editNotes.trim() || undefined,
        rotationScheduleDays: editRotationSchedule,
        nextRotationCheckDate: nextCheckDate,
        needsRotationCheck: soldIncreased ? true : lot.needsRotationCheck,
        rotationFlagReason: soldIncreased ? ('sold_stock' as const) : lot.rotationFlagReason,
        updatedAt: now,
      };
    });

    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    setEditingLotId(null);
    soundFx.playCountConfirmed();
    showBanner(
      `Updated lot ${cleanLotCode} (Sold: ${finalSold} · Remaining: ${finalQty} ${editUnitLabel}).`,
      'success'
    );
  };

  const handleDeleteLot = (id: string) => {
    soundFx.playKeyClick();
    if (editingLotId === id) {
      setEditingLotId(null);
    }
    const next = trackedLots.filter((lot) => lot.id !== id);
    setTrackedLots(next);
    saveTrackedBeverageLots(next);
    showBanner('Removed lot record.', 'success');
  };

  const renderStatusBadge = (
    status: 'expired' | 'critical' | 'warning' | 'fresh' | 'no_expiry',
    daysRemaining: number | null
  ) => {
    if (status === 'expired') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 font-mono text-xs font-extrabold">
          <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          <span>EXPIRED ({Math.abs(daysRemaining || 0)}d ago)</span>
        </span>
      );
    }
    if (status === 'critical') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/25 border border-amber-400/50 text-amber-200 font-mono text-xs font-extrabold">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>CRITICAL ({daysRemaining}d left)</span>
        </span>
      );
    }
    if (status === 'warning') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-xs font-bold">
          <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>ROTATE SOON ({daysRemaining}d left)</span>
        </span>
      );
    }
    if (status === 'fresh') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-xs font-bold">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>FRESH ({daysRemaining}d left)</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-slate-300 font-mono text-xs font-bold">
        <span>LOT RECORD (No Expiry)</span>
      </span>
    );
  };

  const renderLotItemCard = (lot: TrackedBeverageLot, showDirectNumericInput: boolean = false) => {
    const { ageDays, daysRemaining, status } = evaluateLotFreshness(
      lot.productionDate,
      lot.expirationDate
    );
    const rotationStatus = evaluateLotRotationStatus(lot);
    const isEditingThis = editingLotId === lot.id;
    const soldQty = lot.soldQuantity || 0;
    const writtenOffQty = lot.writtenOffQuantity || 0;
    const initialQty =
      lot.initialQuantity !== undefined && lot.initialQuantity > 0
        ? lot.initialQuantity
        : lot.quantity + soldQty + writtenOffQty;
    const isSoldOut = lot.quantity <= 0;

    const catalogItem = session.items.find(
      (it) =>
        (lot.itemId && it.id === lot.itemId) ||
        it.sku.trim().toLowerCase() === lot.sku.trim().toLowerCase()
    );
    const packSize =
      catalogItem?.unitsPerCase && catalogItem.unitsPerCase > 1
        ? catalogItem.unitsPerCase
        : null;

    if (isEditingThis) {
      return (
        <form
          key={lot.id}
          onSubmit={handleSaveEditLot}
          className="p-4 bg-slate-900/95 space-y-3.5 text-left"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <span className="text-xs font-extrabold text-amber-400 uppercase font-mono">
              Editing Lot: {lot.productName} ({lot.lotCode})
            </span>
            <button
              type="button"
              onClick={() => setEditingLotId(null)}
              className="text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Initial Qty
              </label>
              <input
                type="number"
                min={0}
                value={editInitialQty}
                onChange={(e) => setEditInitialQty(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-slate-200 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Sold Qty
              </label>
              <input
                type="number"
                min={0}
                value={editSoldQty}
                onChange={(e) => setEditSoldQty(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-sky-300 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Remaining Qty &amp; Unit Type (Cases / Units)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={0}
                  value={editQty}
                  onChange={(e) => setEditQty(e.target.value)}
                  className="w-24 px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-white focus:outline-none focus:border-amber-400"
                />
                <select
                  value={editUnitLabel}
                  onChange={(e) => setEditUnitLabel(e.target.value as 'cases' | 'units')}
                  className="px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-bold text-amber-300 focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="units">Units / Cans</option>
                  <option value="cases">Cases</option>
                </select>

                {editUnitLabel === 'cases' && (
                  <button
                    type="button"
                    onClick={() => {
                      soundFx.playKeyClick();
                      const multiplier = packSize || 1;
                      const currentRem = Math.max(0, parseInt(editQty.trim(), 10) || 0);
                      const currentInit = Math.max(
                        0,
                        parseInt(editInitialQty.trim(), 10) || 0
                      );
                      const currentSold = Math.max(0, parseInt(editSoldQty.trim(), 10) || 0);
                      setEditQty(String(currentRem * multiplier));
                      setEditInitialQty(String(currentInit * multiplier));
                      setEditSoldQty(String(currentSold * multiplier));
                      setEditUnitLabel('units');
                    }}
                    className="px-2.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    <span>
                      {packSize ? `Convert to Units (×${packSize})` : 'Switch to Units'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Lot Code *
              </label>
              <input
                type="text"
                value={editLotCode}
                onChange={(e) => setEditLotCode(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono font-bold text-amber-300 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Storage / Shelf Location
              </label>
              <select
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
              >
                <option value="">— No Location —</option>
                {editLocation &&
                  !allLocations.some(
                    (loc) =>
                      loc.name.trim().toLowerCase() === editLocation.trim().toLowerCase()
                  ) && <option value={editLocation}>{editLocation}</option>}
                {allLocations.map((loc) => (
                  <option key={loc.id} value={loc.name}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Packaged / Prod Date
              </label>
              <input
                type="date"
                value={editProdDate}
                onChange={(e) => setEditProdDate(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Best-By / Expiration Date
              </label>
              <input
                type="date"
                value={editExpDate}
                onChange={(e) => setEditExpDate(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Last Sold / Sold-Out Date
              </label>
              <input
                type="date"
                value={editLastSoldDate}
                onChange={(e) => setEditLastSoldDate(e.target.value)}
                className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-sky-300 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                Rotation Schedule
              </label>
              <select
                value={editRotationSchedule === null ? 'none' : String(editRotationSchedule)}
                onChange={(e) => {
                  const val = e.target.value;
                  setEditRotationSchedule(
                    val === 'none' ? null : (Number(val) as LotRotationScheduleInterval)
                  );
                }}
                className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-bold text-sky-300 focus:outline-none focus:border-amber-400 cursor-pointer"
              >
                <option value="none">On Sales Only</option>
                <option value="7">Weekly (Every 7d)</option>
                <option value="14">Bi-Weekly (Every 14d)</option>
                <option value="30">Monthly (Every 30d)</option>
              </select>
            </div>

            <div className="sm:col-span-2 flex flex-col sm:flex-row sm:items-end justify-between gap-2.5">
              <div className="flex-1">
                <label className="text-[11px] font-bold text-slate-300 block mb-1">
                  Lot Notes
                </label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Optional lot notes..."
                  className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                />
              </div>

              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setEditingLotId(null)}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Changes</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      );
    }

    return (
      <div
        key={lot.id}
        className={`p-3.5 sm:p-4 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          rotationStatus.isCheckNeeded
            ? 'bg-sky-500/5 hover:bg-sky-500/10'
            : 'hover:bg-slate-900/60'
        }`}
      >
        <div className="min-w-0 flex-1 space-y-1.5 text-left">
          <div>
            <div className="font-extrabold text-sm sm:text-base text-white text-left">
              {lot.productName}
            </div>
            <div className="flex items-center gap-2.5 text-xs font-mono text-slate-400 text-left mt-0.5 flex-wrap">
              <span>SKU: {lot.sku}</span>
              {lot.location && (
                <span className="inline-flex items-center gap-1 text-slate-300">
                  <MapPin className="w-3 h-3 text-amber-400 shrink-0" />
                  {lot.location}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 w-full flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 font-mono text-xs font-bold text-amber-300 text-left">
                Lot: {lot.lotCode}
              </span>
              {!isSoldOut && rotationStatus.isCheckNeeded && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/50 font-mono text-xs font-extrabold text-sky-200">
                  <Flag className="w-3 h-3 text-sky-400 shrink-0" />
                  <span>{rotationStatus.reasonLabel || 'CHECK ROTATION'}</span>
                </span>
              )}
            </div>
            <div className="shrink-0 text-right">
              {isSoldOut ? (
                writtenOffQty > 0 && soldQty === 0 ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 font-mono text-xs font-extrabold">
                    <FileX className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>WRITTEN OFF</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-400/40 text-sky-300 font-mono text-xs font-extrabold">
                    <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span>SOLD OUT</span>
                  </span>
                )
              ) : (
                renderStatusBadge(status, daysRemaining)
              )}
            </div>
          </div>

          <div className="space-y-0.5 text-xs font-mono text-slate-400 text-left tabular-nums">
            <div className="text-left">
              Packaged:{' '}
              <strong className="text-slate-200">
                {formatReadableDate(lot.productionDate)}
              </strong>
              {ageDays !== null && ageDays >= 0 ? ` (${ageDays}d old)` : ''}
            </div>
            <div className="text-left">
              Best-By:{' '}
              <strong className="text-amber-300">
                {lot.expirationDate ? formatReadableDate(lot.expirationDate) : 'No Expiry'}
              </strong>
            </div>
            <div className="text-left pt-0.5 flex flex-wrap items-center gap-1.5 text-slate-300">
              <span>
                Initial: <strong className="text-white">{initialQty}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span>
                Sold:{' '}
                <strong className="text-sky-300">
                  {soldQty} {lot.unitLabel}
                </strong>
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span>
                Remaining:{' '}
                <strong className={isSoldOut ? 'text-slate-400' : 'text-emerald-400'}>
                  {lot.quantity} {lot.unitLabel}
                </strong>
              </span>
              {writtenOffQty > 0 && (
                <>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span>
                    Written Off:{' '}
                    <strong className="text-rose-300">
                      {writtenOffQty} {lot.unitLabel}
                    </strong>
                  </span>
                </>
              )}
              {lot.lastSoldAt && (
                <>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span className="text-sky-300">
                    {isSoldOut ? 'Sold Out:' : 'Last Sold:'}{' '}
                    <strong className="text-white">
                      {formatReadableDate(lot.lastSoldAt.slice(0, 10))}
                    </strong>
                  </span>
                </>
              )}
            </div>

            {!isSoldOut && (
              <div className="text-left pt-1 flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                <span className="inline-flex items-center gap-1 text-sky-300 font-bold">
                  <RotateCcw className="w-3 h-3 text-sky-400 shrink-0" />
                  <span>Schedule:</span>
                </span>
                <select
                  value={
                    lot.rotationScheduleDays == null
                      ? 'none'
                      : String(lot.rotationScheduleDays)
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    handleUpdateLotRotationSchedule(
                      lot,
                      val === 'none' ? null : (Number(val) as LotRotationScheduleInterval)
                    );
                  }}
                  aria-label="Rotation Schedule Interval"
                  className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 text-[11px] font-mono font-bold text-sky-300 focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="none">On Sales Only</option>
                  <option value="7">Weekly (7d)</option>
                  <option value="14">Bi-Weekly (14d)</option>
                  <option value="30">Monthly (30d)</option>
                </select>
                {lot.lastRotationCheckedAt && (
                  <span>
                    Last Checked:{' '}
                    <strong className="text-emerald-300">
                      {formatReadableDate(lot.lastRotationCheckedAt.slice(0, 10))}
                    </strong>
                  </span>
                )}
                {lot.nextRotationCheckDate && (
                  <span>
                    Next Check:{' '}
                    <strong
                      className={
                        rotationStatus.isScheduleDue ? 'text-amber-300' : 'text-slate-200'
                      }
                    >
                      {formatReadableDate(lot.nextRotationCheckDate)}
                    </strong>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 self-end sm:self-center shrink-0">
          {!isSoldOut ? (
            <>
              <button
                type="button"
                onClick={() => handleMarkRotationChecked(lot)}
                className={`min-h-[36px] px-3 py-1.5 rounded-xl active:scale-95 font-mono font-black text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 shadow-sm ${
                  rotationStatus.isCheckNeeded
                    ? 'bg-sky-500 hover:bg-sky-400 text-slate-950'
                    : 'bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300'
                }`}
                title="Mark this lot's shelf rotation as checked and update last checked timestamp"
              >
                <CheckCircle2 className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />
                <span>Mark Checked</span>
              </button>

              {!rotationStatus.isCheckNeeded && (
                <button
                  type="button"
                  onClick={() => handleToggleManualRotationFlag(lot)}
                  className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-95 border border-slate-700 hover:border-sky-400/50 text-slate-300 hover:text-sky-300 font-mono font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  title="Flag this lot to check shelf rotation"
                >
                  <Flag className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>Flag</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => handleRecordLotSale(lot, 1)}
                className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 active:scale-95 border border-sky-400/40 text-sky-300 font-mono font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title={`Record 1 ${lot.unitLabel === 'cases' ? 'case' : 'unit'} sold from this lot`}
              >
                <span>Sell 1</span>
              </button>

              <button
                type="button"
                onClick={() => handleMarkLotSoldOut(lot)}
                className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-95 border border-emerald-500/40 text-emerald-300 font-mono font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title="Mark all remaining stock in this lot as Sold Out"
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>Sold Out</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenWriteOffModal(lot)}
                className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 active:scale-95 border border-rose-500/40 text-rose-300 font-mono font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title="Write off expired or unsellable product from this lot and add to POS invoice list"
              >
                <FileX className="w-3.5 h-3.5 shrink-0" />
                <span>Write Off</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => handleRestoreSoldLot(lot)}
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 active:scale-95 border border-amber-500/40 text-amber-300 font-mono font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              title="Restore this lot back to active inventory"
            >
              <span>Restore</span>
            </button>
          )}

          <div className="flex items-center bg-slate-900 border border-slate-800 rounded-xl p-1 gap-1">
            <button
              type="button"
              onClick={() => handleAdjustLotQty(lot.id, -1)}
              className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center cursor-pointer"
              title="Decrease Remaining Quantity"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            {showDirectNumericInput ? (
              <input
                type="number"
                min={0}
                value={lot.quantity}
                onChange={(e) => handleSetExactLotQty(lot.id, e.target.value)}
                aria-label="Lot remaining quantity"
                className="w-14 px-1.5 py-0.5 bg-slate-950 border border-slate-700 rounded-md text-center text-xs font-mono font-bold text-white tabular-nums focus:outline-none focus:border-amber-400"
              />
            ) : (
              <span className="pl-2 pr-1 text-xs font-mono font-bold text-white tabular-nums">
                {lot.quantity}
              </span>
            )}
            <button
              type="button"
              onClick={() => handleToggleLotUnitLabel(lot)}
              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 hover:border-amber-400/50 text-xs font-mono font-bold text-amber-300 flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title={`Click to switch between Cases and Units (currently ${lot.unitLabel})`}
            >
              <span>{lot.unitLabel}</span>
              <ArrowRightLeft className="w-3 h-3 opacity-75" />
            </button>
            <button
              type="button"
              onClick={() => handleAdjustLotQty(lot.id, 1)}
              className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center cursor-pointer"
              title="Increase Remaining Quantity"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleStartEditLot(lot)}
            className="min-h-[36px] min-w-[36px] p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-amber-400 border border-slate-700 flex items-center justify-center cursor-pointer"
            title="Edit Lot"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => handleDeleteLot(lot.id)}
            className="min-h-[36px] min-w-[36px] p-2 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700 flex items-center justify-center cursor-pointer"
            title="Remove Lot"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const topBarTitle =
    activeSubView === 'new_lot'
      ? 'New Lot'
      : activeSubView === 'rotation_check'
      ? 'Rotation Check'
      : activeSubView === 'write_offs'
      ? 'Expired Write-Offs (POS List)'
      : activeSubView === 'lot_reports'
      ? 'Lot Reports'
      : 'Lot Tracking';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col select-none">
      <AppTopBar
        title={topBarTitle}
        companyLogo={companyLogo}
        onBack={() => {
          soundFx.playKeyClick();
          if (activeSubView !== 'hub') {
            setActiveSubView('hub');
          } else {
            onBack();
          }
        }}
      />

      <main className="flex-1 max-w-5xl w-full mx-auto px-3.5 sm:px-6 pt-4 pb-12 space-y-5">
        {banner && (
          <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto">
            <div
              role="status"
              aria-live="polite"
              className={`p-3.5 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 text-xs font-bold ${
                banner.type === 'success'
                  ? 'bg-slate-900/95 border-emerald-500/60 text-emerald-200 shadow-emerald-950/50'
                  : 'bg-slate-900/95 border-rose-500/60 text-rose-200 shadow-rose-950/50'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {banner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                <span className="leading-snug">{banner.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-[11px] font-semibold shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* SUB-VIEW 0: LOT TRACKING HUB (3 Main Buttons)                         */}
        {/* ===================================================================== */}
        {activeSubView === 'hub' && (
          <div className="w-full flex flex-col items-center pt-2 space-y-5">
            <div className="grid grid-cols-2 gap-3.5 sm:gap-4 w-full max-w-[360px] sm:max-w-[400px]">
              {/* Button 1: New Lot */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setActiveSubView('new_lot');
                }}
                className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
              >
                <Plus className="w-7 h-7 sm:w-8 sm:h-8 text-amber-400 stroke-[2.5] shrink-0 group-hover:scale-110 transition-transform" />
                <span>New Lot</span>
                <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                  Enter &amp; Decode
                </span>
              </button>

              {/* Button 2: Rotation Check */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setActiveSubView('rotation_check');
                }}
                className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
              >
                <RotateCcw className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                <span>Rotation Check</span>
                {summary.rotationCheckCount > 0 ? (
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    {summary.rotationCheckCount} Due
                  </span>
                ) : (
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    Scan &amp; Adjust
                  </span>
                )}
              </button>

              {/* Button 3: Write-Offs (POS Invoice List) */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setActiveSubView('write_offs');
                }}
                className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
              >
                <FileX className="w-7 h-7 sm:w-8 sm:h-8 text-rose-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                <span>Write-Offs</span>
                {summary.pendingWriteOffItemsCount > 0 ? (
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 font-mono text-[10px] sm:text-[11px] font-extrabold tabular-nums">
                    {summary.pendingWriteOffItemsCount} Pending · ${summary.pendingWriteOffTotalCost.toFixed(2)}
                  </span>
                ) : (
                  <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                    POS Invoice List
                  </span>
                )}
              </button>

              {/* Button 4: Lot Reports */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setActiveSubView('lot_reports');
                }}
                className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
              >
                <FileText className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
                <span>Lot Reports</span>
                <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono text-[10px] sm:text-[11px] font-extrabold tabular-nums">
                  {summary.totalLots} Active · {summary.actionNeededCount} Alert
                </span>
              </button>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* SUB-VIEW 1: NEW LOT SCREEN (Optional Location Scan + Lot Decoder)     */}
        {/* ===================================================================== */}
        {activeSubView === 'new_lot' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-lg">
            <div className="pb-3 border-b border-slate-800">
              <h2 className="text-base sm:text-lg font-extrabold text-white">
                Enter New Lot &amp; Calculate Best-By Date
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Optionally scan or select a shelf/storage location first, then scan the product and enter its lot code.
              </p>
            </div>

            {/* Optional Location Scan Bar */}
            <div className="p-3.5 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Step 1 (Optional): Scan or Select Storage / Shelf Location</span>
                </label>
                {locationInput ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono font-bold text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Active Location: {locationInput}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setLocationInput('');
                      }}
                      className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <span className="text-[11px] font-mono text-slate-400">
                    No location selected (optional)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* Scan Location Barcode Input */}
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Scan className="w-4 h-4 text-amber-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={newLotLocationScanInput}
                      onChange={(e) => setNewLotLocationScanInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleNewLotLocationScanSubmit(newLotLocationScanInput);
                        }
                      }}
                      placeholder="Scan location barcode (e.g. LOC-AISLE-1) or type..."
                      className="w-full pl-9 pr-8 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs sm:text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    {newLotLocationScanInput && (
                      <button
                        type="button"
                        onClick={() => setNewLotLocationScanInput('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <ScannerKeyboardButton
                    label="Scan or Enter Location"
                    placeholder="Scan location barcode or type location name..."
                    value={newLotLocationScanInput}
                    onChange={setNewLotLocationScanInput}
                    onSubmit={handleNewLotLocationScanSubmit}
                  />
                  {newLotLocationScanInput.trim() && (
                    <button
                      type="button"
                      onClick={() => handleNewLotLocationScanSubmit(newLotLocationScanInput)}
                      className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs cursor-pointer shrink-0"
                    >
                      Set
                    </button>
                  )}
                </div>

                {/* Or Pick from Saved Locations Dropdown */}
                <select
                  value={locationInput}
                  onChange={(e) => {
                    soundFx.playKeyClick();
                    setLocationInput(e.target.value);
                  }}
                  aria-label="Select storage or shelf location"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="" className="bg-slate-900 text-slate-400">
                    — Or Choose Saved Location (Optional) —
                  </option>
                  {locationInput &&
                    !allLocations.some(
                      (loc) => loc.name.trim().toLowerCase() === locationInput.trim().toLowerCase()
                    ) && (
                      <option value={locationInput} className="bg-slate-900 text-white">
                        {locationInput}
                      </option>
                    )}
                  {allLocations.map((loc) => (
                    <option key={loc.id} value={loc.name} className="bg-slate-900 text-white">
                      {loc.name}
                      {loc.description ? ` (${loc.description})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <form onSubmit={handleSaveTrackedLot} className="space-y-4">
              {/* Step 2: Product Search + Lot Quantity */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div className="sm:col-span-2 relative">
                  <label className="text-xs font-bold text-slate-200 flex items-center justify-between mb-1.5">
                    <span className="flex items-center gap-1.5">
                      <Package className="w-3.5 h-3.5 text-amber-400" />
                      <span>Step 2: Product Name or Barcode (Scan or Search Catalog)</span>
                    </span>
                    {selectedProduct && (
                      <span className="text-[11px] font-mono font-bold text-emerald-400 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>SKU: {selectedProduct.sku}</span>
                      </span>
                    )}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <Scan className="w-4 h-4 text-amber-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        data-scanner-input="true"
                        value={
                          selectedProduct
                            ? `${selectedProduct.name} (${selectedProduct.sku})`
                            : productQuery
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          setSelectedProduct(null);
                          setProductQuery(val);

                          const clean = val.trim();
                          if (clean.length >= 6 && /^\d+$/.test(clean)) {
                            const exactBarcodeHit = findProductByBarcode(clean);
                            if (exactBarcodeHit) {
                              populateProductSelection(exactBarcodeHit, clean);
                            }
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (productQuery.trim()) {
                              handleProductBarcodeScan(productQuery);
                            }
                          }
                        }}
                        placeholder="Scan product barcode or search by name / SKU..."
                        className={`w-full pl-9 pr-8 py-2.5 bg-slate-950 border rounded-xl text-xs sm:text-sm font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 ${
                          selectedProduct
                            ? 'border-emerald-500/60 text-emerald-200'
                            : 'border-slate-700'
                        }`}
                      />
                      {(selectedProduct || productQuery) && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedProduct(null);
                            setProductQuery('');
                          }}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                          title="Clear product"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <ScannerKeyboardButton
                      label="New Lot Product Scan / Search"
                      placeholder="Scan product barcode or search by name / SKU..."
                    />
                  </div>

                  {!selectedProduct && matchingProducts.length > 0 && (
                    <div className="mt-1 rounded-xl bg-slate-900 border border-slate-700 divide-y divide-slate-800 max-h-48 overflow-y-auto shadow-xl z-30">
                      {matchingProducts.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            populateProductSelection(item);
                          }}
                          className="w-full px-3 py-2 text-left hover:bg-slate-800 flex items-center justify-between gap-2 text-xs cursor-pointer"
                        >
                          <span className="font-bold text-white truncate">{item.name}</span>
                          <span className="font-mono text-[11px] text-amber-300 shrink-0">
                            {item.sku}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Lot Quantity Field */}
                <div>
                  <label className="text-xs font-bold text-slate-200 block mb-1.5">
                    Lot Quantity
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      value={lotQty}
                      onChange={(e) => setLotQty(e.target.value)}
                      placeholder="1"
                      className="w-24 px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    <select
                      value={unitLabel}
                      onChange={(e) => setUnitLabel(e.target.value as 'cases' | 'units')}
                      className="flex-1 px-2.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400"
                    >
                      <option value="units">Units / Cans</option>
                      <option value="cases">Cases</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Step 3: Enter Lot Code Field + Beverage Shelf-Life Rule */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-1 border-t border-slate-800/80">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      {presetId === 'already_expiry' ? (
                        <>
                          <CalendarClock className="w-3.5 h-3.5 text-amber-400" />
                          <span>Step 3: Printed Best-By / Enjoy-By Date</span>
                        </>
                      ) : (
                        <>
                          <Scan className="w-3.5 h-3.5 text-amber-400" />
                          <span>Step 3: Enter Lot Code (Can / Bottle / Case)</span>
                        </>
                      )}
                    </span>
                    {lotInput && (
                      <button
                        type="button"
                        onClick={() => {
                          setLotInput('');
                          setSelectedLotFormatAltId(undefined);
                          setManualProdDate('');
                          setManualExpDate('');
                        }}
                        className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </label>

                  {presetId === 'already_expiry' ? (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={openBestByCalendar}
                        className="w-full px-3.5 py-2.5 bg-slate-950 hover:bg-slate-800 border border-amber-400/60 hover:border-amber-400 rounded-xl text-sm font-mono font-bold text-amber-300 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <CalendarClock className="w-4 h-4 text-amber-400 shrink-0" />
                          <span className="truncate">
                            {lotInput.trim()
                              ? `${formatReadableDate(lotInput.trim())} (${lotInput.trim()})`
                              : 'Pick Best-By Date from Calendar'}
                          </span>
                        </span>
                        <span className="px-2.5 py-0.5 rounded-lg bg-amber-500 text-slate-950 text-xs font-extrabold shrink-0">
                          {isCalendarOpen ? 'Close' : 'Calendar'}
                        </span>
                      </button>

                      {isCalendarOpen && (
                        <div className="mt-2 p-3.5 rounded-2xl bg-slate-950 border border-amber-400/60 shadow-2xl space-y-3 z-30">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                if (calendarViewMonth === 0) {
                                  setCalendarViewMonth(11);
                                  setCalendarViewYear((y) => y - 1);
                                } else {
                                  setCalendarViewMonth((m) => m - 1);
                                }
                              }}
                              className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white flex items-center justify-center cursor-pointer"
                              title="Previous Month"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>

                            <div className="flex items-center gap-1.5">
                              <select
                                value={calendarViewMonth}
                                onChange={(e) => {
                                  soundFx.playKeyClick();
                                  setCalendarViewMonth(Number(e.target.value));
                                }}
                                className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs font-bold text-white cursor-pointer"
                              >
                                {[
                                  'January',
                                  'February',
                                  'March',
                                  'April',
                                  'May',
                                  'June',
                                  'July',
                                  'August',
                                  'September',
                                  'October',
                                  'November',
                                  'December',
                                ].map((mName, idx) => (
                                  <option
                                    key={mName}
                                    value={idx}
                                    className="bg-slate-900 text-white"
                                  >
                                    {mName}
                                  </option>
                                ))}
                              </select>

                              <select
                                value={calendarViewYear}
                                onChange={(e) => {
                                  soundFx.playKeyClick();
                                  setCalendarViewYear(Number(e.target.value));
                                }}
                                className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono font-bold text-amber-300 cursor-pointer"
                              >
                                {Array.from(
                                  { length: 12 },
                                  (_, i) => new Date().getFullYear() - 2 + i
                                ).map((yr) => (
                                  <option key={yr} value={yr} className="bg-slate-900 text-white">
                                    {yr}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                if (calendarViewMonth === 11) {
                                  setCalendarViewMonth(0);
                                  setCalendarViewYear((y) => y + 1);
                                } else {
                                  setCalendarViewMonth((m) => m + 1);
                                }
                              }}
                              className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white flex items-center justify-center cursor-pointer"
                              title="Next Month"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {[
                              { label: 'Today', days: 0 },
                              { label: '+30d', days: 30 },
                              { label: '+60d', days: 60 },
                              { label: '+90d', days: 90 },
                              { label: '+180d', days: 180 },
                              { label: '+1 Yr', days: 365 },
                            ].map((preset) => (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() => handleQuickJumpDays(preset.days)}
                                className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-mono font-bold text-sky-300 cursor-pointer"
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>

                          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-mono font-bold uppercase text-slate-400">
                            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
                              <span key={d}>{d}</span>
                            ))}
                          </div>

                          <div className="grid grid-cols-7 gap-1">
                            {calendarDaysGrid.map((day, idx) => {
                              if (day === null) {
                                return <div key={`empty_${idx}`} className="h-8" />;
                              }
                              const cellIso = `${calendarViewYear}-${String(
                                calendarViewMonth + 1
                              ).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                              const isSelected = lotInput.trim() === cellIso;
                              return (
                                <button
                                  key={cellIso}
                                  type="button"
                                  onClick={() =>
                                    handleSelectCalendarDate(
                                      calendarViewYear,
                                      calendarViewMonth,
                                      day
                                    )
                                  }
                                  className={`h-8 rounded-lg font-mono text-xs font-bold flex items-center justify-center transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'bg-amber-400 text-slate-950 font-black shadow-sm'
                                      : 'bg-slate-900 hover:bg-slate-800 text-white border border-slate-800/80'
                                  }`}
                                >
                                  {day}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={lotInputRef}
                        type="text"
                        value={lotInput}
                        onChange={(e) => {
                          setLotInput(e.target.value);
                          setSelectedLotFormatAltId(undefined);
                        }}
                        placeholder="e.g. L26145, L61451, L614501, L051426, K286..."
                        className="flex-1 px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-amber-300 placeholder-slate-500 focus:outline-none focus:border-amber-400"
                      />
                      <ScannerKeyboardButton
                        inputRef={lotInputRef}
                        label="Enter Beverage Lot Code"
                        placeholder="e.g. L26145, L61451, L614501, L051426, K286..."
                        value={lotInput}
                        onChange={(val) => {
                          setLotInput(val);
                          setSelectedLotFormatAltId(undefined);
                        }}
                      />
                    </div>
                  )}
                </div>

                {/* Beverage Shelf-Life Preset Selector */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <CalendarClock className="w-3.5 h-3.5 text-amber-400" />
                    <span>Beverage Shelf-Life Rule</span>
                  </label>
                  <select
                    value={presetId}
                    onChange={(e) => {
                      const nextPreset = e.target.value as ShelfLifePresetId;
                      setPresetId(nextPreset);
                      if (
                        nextPreset === 'already_expiry' &&
                        !/^\d{4}-\d{2}-\d{2}$/.test(lotInput.trim())
                      ) {
                        setLotInput(decoded.expirationDate || '');
                      }
                    }}
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400"
                  >
                    {SHELF_LIFE_PRESETS.map((preset) => (
                      <option
                        key={preset.id}
                        value={preset.id}
                        className="bg-slate-900 text-white"
                      >
                        {preset.label}
                      </option>
                    ))}
                  </select>

                  {presetId === 'custom' ? (
                    <div className="flex items-center gap-2 pt-1">
                      <span className="text-xs text-slate-400">Custom Shelf Life (Days):</span>
                      <input
                        type="number"
                        min={1}
                        max={3650}
                        value={customDays}
                        onChange={(e) => setCustomDays(e.target.value)}
                        className="w-24 px-2.5 py-1 bg-slate-950 border border-slate-700 rounded-lg text-xs font-mono font-bold text-amber-300"
                      />
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-400">
                      {SHELF_LIFE_PRESETS.find((p) => p.id === presetId)?.description}
                    </p>
                  )}
                </div>
              </div>

              {/* Decoded Result Cards */}
              {lotInput.trim() && (
                <div className="p-3 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] font-mono font-extrabold uppercase tracking-wider text-amber-300">
                          {decoded.formatLabel}
                        </span>
                        {decoded.plantOrLineInfo && (
                          <span className="text-[11px] font-mono text-sky-300">
                            · Line/Plant: {decoded.plantOrLineInfo}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-300 font-mono break-words">
                        {decoded.explanation}
                      </p>
                    </div>
                    <div className="shrink-0">
                      {renderStatusBadge(decoded.status, decoded.daysRemaining)}
                    </div>
                  </div>

                  {decoded.alternatives && decoded.alternatives.length > 1 && (
                    <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block">
                        Switch Lot Format Interpretation ({decoded.alternatives.length} valid formats):
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {decoded.alternatives.map((alt) => {
                          const isSelectedAlt = decoded.selectedAlternativeId === alt.id;
                          return (
                            <button
                              key={alt.id}
                              type="button"
                              onClick={() => {
                                soundFx.playKeyClick();
                                setSelectedLotFormatAltId(alt.id);
                              }}
                              className={`px-2.5 py-1 rounded-xl text-xs font-mono font-bold border transition-all cursor-pointer ${
                                isSelectedAlt
                                  ? 'bg-amber-500 text-slate-950 border-amber-400 font-black shadow-sm'
                                  : 'bg-slate-900 text-slate-300 border-slate-800 hover:border-amber-400/50 hover:text-white'
                              }`}
                            >
                              {alt.shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800/80">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Packaged / Prod Date
                  </span>
                  <span className="text-sm font-extrabold text-white mt-0.5 block">
                    {formatReadableDate(decoded.productionDate)}
                  </span>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800/80">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Product Age
                  </span>
                  <span className="text-sm font-extrabold font-mono text-white mt-0.5 block">
                    {decoded.ageDays !== null
                      ? decoded.ageDays >= 0
                        ? `${decoded.ageDays} days old`
                        : `Future (${Math.abs(decoded.ageDays)}d)`
                      : '—'}
                  </span>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800/80">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Best-By / Expiration
                  </span>
                  <span className="text-sm font-extrabold text-amber-300 mt-0.5 block">
                    {decoded.expirationDate
                      ? formatReadableDate(decoded.expirationDate)
                      : 'No Expiry'}
                  </span>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800/80">
                  <span className="text-[10px] font-mono uppercase text-slate-400 block">
                    Remaining Shelf Life
                  </span>
                  <span
                    className={`text-sm font-extrabold font-mono mt-0.5 block ${
                      decoded.daysRemaining === null
                        ? 'text-slate-400'
                        : decoded.daysRemaining < 0
                        ? 'text-rose-400'
                        : decoded.daysRemaining <= 30
                        ? 'text-amber-300'
                        : 'text-emerald-400'
                    }`}
                  >
                    {decoded.daysRemaining === null
                      ? '—'
                      : decoded.daysRemaining < 0
                      ? `${Math.abs(decoded.daysRemaining)}d past due`
                      : `${decoded.daysRemaining} days left`}
                  </span>
                </div>
              </div>

              {/* Rotation Check Schedule, Override Date & Save Button */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-3 pt-2 border-t border-slate-800/80">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 flex-1">
                  <div>
                    <label className="text-[11px] font-bold text-slate-300 flex items-center gap-1 mb-1">
                      <RotateCcw className="w-3 h-3 text-sky-400" />
                      <span>Lot Rotation Schedule</span>
                    </label>
                    <select
                      value={
                        rotationScheduleInput === null ? 'none' : String(rotationScheduleInput)
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        setRotationScheduleInput(
                          val === 'none' ? null : (Number(val) as LotRotationScheduleInterval)
                        );
                      }}
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-bold text-sky-300 focus:outline-none focus:border-amber-400 cursor-pointer"
                    >
                      <option value="7">Weekly Check (Every 7d)</option>
                      <option value="14">Bi-Weekly Check (Every 14d)</option>
                      <option value="30">Monthly Check (Every 30d)</option>
                      <option value="none">On Sales Only (Auto-Flag)</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">
                      Override Expiration Date (Optional)
                    </label>
                    <input
                      type="date"
                      value={manualExpDate}
                      onChange={(e) => setManualExpDate(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  className="min-h-[42px] px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-lg shadow-amber-500/20 shrink-0"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Save Lot to Tracker</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* ===================================================================== */}
        {/* SUB-VIEW 2: ROTATION CHECK SCREEN (Scan Location Opt + Scan Products) */}
        {/* ===================================================================== */}
        {activeSubView === 'rotation_check' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-lg">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <div>
                <h2 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
                  <RotateCcw className="w-5 h-5 text-sky-400 shrink-0" />
                  <span>Lot Rotation Check &amp; Quantity Adjustment</span>
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Scan a location optionally, then scan products to check lot Best-By dates, verify rotation, and adjust lot quantities.
                </p>
              </div>

              {summary.rotationCheckCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRotationChecked}
                  className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shrink-0 self-start sm:self-center"
                >
                  <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                  <span>Mark All Flagged Checked ({summary.rotationCheckCount})</span>
                </button>
              )}
            </div>

            {/* Step 1 (Optional): Scan or Select Location + Step 2: Scan Product */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {/* Step 1: Scan or Select Location (Optional) */}
              <div className="p-3.5 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>1. Scan Location (Optional)</span>
                  </label>
                  {rotationSelectedLocation && (
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setRotationSelectedLocation('');
                      }}
                      className="text-xs text-amber-400 hover:text-amber-300 font-bold cursor-pointer"
                    >
                      Clear Location
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Scan className="w-4 h-4 text-amber-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={rotationLocationScanInput}
                      onChange={(e) => setRotationLocationScanInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleRotationLocationScanSubmit(rotationLocationScanInput);
                        }
                      }}
                      placeholder="Scan location barcode or type..."
                      className="w-full pl-9 pr-8 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                    />
                    {rotationLocationScanInput && (
                      <button
                        type="button"
                        onClick={() => setRotationLocationScanInput('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <ScannerKeyboardButton
                    label="Rotation Check Location Scan"
                    placeholder="Scan location barcode or type location..."
                    value={rotationLocationScanInput}
                    onChange={setRotationLocationScanInput}
                    onSubmit={handleRotationLocationScanSubmit}
                  />
                </div>

                <select
                  value={rotationSelectedLocation}
                  onChange={(e) => {
                    soundFx.playKeyClick();
                    setRotationSelectedLocation(e.target.value);
                  }}
                  aria-label="Filter rotation check by location"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-bold text-white focus:outline-none focus:border-amber-400 cursor-pointer"
                >
                  <option value="">All Locations (Optional Filter)</option>
                  {rotationSelectedLocation &&
                    !allLocations.some(
                      (l) =>
                        l.name.trim().toLowerCase() ===
                        rotationSelectedLocation.trim().toLowerCase()
                    ) && (
                      <option value={rotationSelectedLocation}>
                        {rotationSelectedLocation}
                      </option>
                    )}
                  {allLocations.map((loc) => (
                    <option key={loc.id} value={loc.name}>
                      {loc.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Step 2: Scan or Search Product to Check Lots */}
              <div className="p-3.5 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-2.5 relative">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Package className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span>2. Scan Product to Check &amp; Adjust Lots</span>
                  </label>
                  {(rotationSelectedProduct || rotationProductQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setRotationSelectedProduct(null);
                        setRotationProductQuery('');
                      }}
                      className="text-xs text-sky-400 hover:text-sky-300 font-bold cursor-pointer"
                    >
                      Show All Products
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Scan className="w-4 h-4 text-sky-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      data-scanner-input="true"
                      value={
                        rotationSelectedProduct
                          ? `${rotationSelectedProduct.name} (${rotationSelectedProduct.sku})`
                          : rotationProductQuery
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        setRotationSelectedProduct(null);
                        setRotationProductQuery(val);

                        const clean = val.trim();
                        if (clean.length >= 6 && /^\d+$/.test(clean)) {
                          const hit = findProductByBarcode(clean);
                          if (hit) {
                            populateRotationProductSelection(hit);
                          }
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (rotationProductQuery.trim()) {
                            handleRotationBarcodeScan(rotationProductQuery);
                          }
                        }
                      }}
                      placeholder="Scan product barcode or search SKU / Name / Lot..."
                      className={`w-full pl-9 pr-8 py-2 bg-slate-900 border rounded-xl text-xs font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-sky-400 ${
                        rotationSelectedProduct
                          ? 'border-sky-400 text-sky-200'
                          : 'border-slate-700'
                      }`}
                    />
                    {(rotationSelectedProduct || rotationProductQuery) && (
                      <button
                        type="button"
                        onClick={() => {
                          setRotationSelectedProduct(null);
                          setRotationProductQuery('');
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <ScannerKeyboardButton
                    label="Rotation Check Product Scan / Search"
                    placeholder="Scan product barcode or search SKU / Name..."
                  />
                </div>

                {!rotationSelectedProduct && matchingRotationProducts.length > 0 && (
                  <div className="rounded-xl bg-slate-900 border border-slate-700 divide-y divide-slate-800 max-h-44 overflow-y-auto shadow-xl">
                    {matchingRotationProducts.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => populateRotationProductSelection(item)}
                        className="w-full px-3 py-2 text-left hover:bg-slate-800 flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <span className="font-bold text-white truncate">{item.name}</span>
                        <span className="font-mono text-[11px] text-sky-300 shrink-0">
                          {item.sku}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Segmented Toggle: All Active Lots vs Flagged Due Only */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-1 p-0.5 bg-slate-900 border border-slate-800 rounded-xl">
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setRotationShowMode('all_active');
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                        rotationShowMode === 'all_active'
                          ? 'bg-sky-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      All Active Lots ({summary.totalLots})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setRotationShowMode('flagged');
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                        rotationShowMode === 'flagged'
                          ? 'bg-sky-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Flagged Due ({summary.rotationCheckCount})
                    </button>
                  </div>

                  {rotationSelectedProduct && (
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setSelectedProduct(rotationSelectedProduct);
                        setProductQuery(rotationSelectedProduct.name);
                        if (rotationSelectedLocation) {
                          setLocationInput(rotationSelectedLocation);
                        } else if (rotationSelectedProduct.location) {
                          setLocationInput(rotationSelectedProduct.location);
                        }
                        setActiveSubView('new_lot');
                      }}
                      className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>New Lot for Product</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Matching Lots List for Rotation Check & Quantity Adjustment */}
            {rotationCheckLots.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-3 bg-slate-950/60 rounded-2xl border border-slate-800/80">
                <RotateCcw className="w-8 h-8 text-slate-600 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-bold text-white">
                    {rotationSelectedProduct
                      ? `No Tracked Lots Found for "${rotationSelectedProduct.name}"`
                      : rotationSelectedLocation
                      ? `No Tracked Lots Found in "${rotationSelectedLocation}"`
                      : 'No Lots Match Your Current Rotation Filter'}
                  </p>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Scan another product barcode above or tap below to record a new lot for this item.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    if (rotationSelectedProduct) {
                      setSelectedProduct(rotationSelectedProduct);
                      setProductQuery(rotationSelectedProduct.name);
                    }
                    if (rotationSelectedLocation) {
                      setLocationInput(rotationSelectedLocation);
                    }
                    setActiveSubView('new_lot');
                  }}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Enter New Lot</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                {rotationCheckLots.map((lot) => renderLotItemCard(lot, true))}
              </div>
            )}
          </section>
        )}

        {/* ===================================================================== */}
        {/* SUB-VIEW 3: LOT REPORTS SCREEN (List of Lots & Export PDF / CSV)      */}
        {/* ===================================================================== */}
        {activeSubView === 'lot_reports' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-md">
            {/* Card Header: Title on left, PDF & CSV Export Buttons on right */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
                  <CalendarClock className="w-5 h-5 text-amber-400 shrink-0" />
                  <span>Lot Reports &amp; Expiration Alerts ({trackedLots.length})</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Sorted automatically in FEFO order (First Expired, First Out). Export filtered or full lot reports to PDF or CSV.
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                <button
                  type="button"
                  disabled={trackedLots.length === 0}
                  onClick={() => {
                    soundFx.playCountConfirmed();
                    exportTrackedLotsPdf(
                      filteredLots.length > 0 ? filteredLots : trackedLots,
                      companyName
                    );
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:pointer-events-none text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-sm"
                  title="Export Beverage Lot Rotation PDF"
                >
                  <FileDown className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Export PDF</span>
                </button>

                <button
                  type="button"
                  disabled={trackedLots.length === 0}
                  onClick={() => {
                    soundFx.playCountConfirmed();
                    exportTrackedLotsCsv(filteredLots.length > 0 ? filteredLots : trackedLots);
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none border border-slate-700 text-amber-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                  title="Export Beverage Lot Rotation CSV"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* Filter Dropdown Button & Search Row */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              {(() => {
                const filterOptions = [
                  { id: 'all' as const, label: 'Active Lots', count: summary.totalLots },
                  {
                    id: 'rotation_schedule' as const,
                    label: 'Rotation Schedule',
                    count: summary.rotationCheckCount,
                    highlight: summary.rotationCheckCount > 0,
                  },
                  {
                    id: 'action_needed' as const,
                    label: 'Action Needed',
                    count: summary.actionNeededCount,
                  },
                  { id: 'expired' as const, label: 'Expired', count: summary.expiredCount },
                  {
                    id: 'expiring_soon' as const,
                    label: 'Rotate ≤30d',
                    count: summary.criticalCount + summary.warningCount,
                  },
                  { id: 'fresh' as const, label: 'Fresh', count: summary.freshCount },
                  {
                    id: 'sold' as const,
                    label: 'Sold / Depleted',
                    count: summary.soldDepletedCount,
                  },
                  {
                    id: 'written_off' as const,
                    label: 'Written Off',
                    count: summary.writtenOffLotsCount,
                  },
                ];
                const selectedOption =
                  filterOptions.find((opt) => opt.id === activeFilter) || filterOptions[0];

                return (
                  <div className="relative self-start">
                    <button
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setIsFilterDropdownOpen((prev) => !prev);
                      }}
                      className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer flex items-center gap-2 ${
                        activeFilter !== 'all'
                          ? 'bg-amber-500/15 border-amber-400 text-amber-300 font-extrabold'
                          : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-200'
                      }`}
                    >
                      <Filter className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>
                        Filter: {selectedOption.label} ({selectedOption.count})
                      </span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                          isFilterDropdownOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {isFilterDropdownOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-30"
                          onClick={() => setIsFilterDropdownOpen(false)}
                        />
                        <div className="absolute left-0 mt-1.5 w-64 rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl shadow-black/80 py-1.5 z-40 divide-y divide-slate-800/60">
                          {filterOptions.map((opt) => {
                            const isSelected = activeFilter === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                  soundFx.playKeyClick();
                                  setActiveFilter(opt.id);
                                  setIsFilterDropdownOpen(false);
                                }}
                                className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                  isSelected
                                    ? 'bg-amber-500/15 text-amber-300 font-black'
                                    : 'text-slate-200 hover:bg-slate-800 font-bold'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  {opt.id === 'rotation_schedule' ? (
                                    <RotateCcw className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                                  ) : (
                                    <span
                                      className={`w-2 h-2 rounded-full shrink-0 ${
                                        opt.id === 'expired' || opt.id === 'written_off'
                                          ? 'bg-rose-400'
                                          : opt.id === 'action_needed' || opt.id === 'expiring_soon'
                                          ? 'bg-amber-400'
                                          : opt.id === 'fresh'
                                          ? 'bg-emerald-400'
                                          : opt.id === 'sold'
                                          ? 'bg-sky-400'
                                          : 'bg-slate-400'
                                      }`}
                                    />
                                  )}
                                  <span className="truncate">{opt.label}</span>
                                </div>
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

              <div className="flex items-center gap-1.5 w-full sm:w-72 shrink-0">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={listSearch}
                    onChange={(e) => setListSearch(e.target.value)}
                    placeholder="Search tracked lots..."
                    className="w-full pl-8 pr-8 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                  />
                  {listSearch && (
                    <button
                      type="button"
                      onClick={() => setListSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <ScannerKeyboardButton
                  label="Search Lot Reports"
                  placeholder="Search tracked lots by SKU, Name, Lot Code, Location..."
                  value={listSearch}
                  onChange={setListSearch}
                />
              </div>
            </div>

            {filteredLots.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-2 bg-slate-950/60 rounded-2xl border border-slate-800/80">
                <Sparkles className="w-8 h-8 text-slate-600 mx-auto" />
                <p className="text-sm font-bold text-white">
                  {activeFilter === 'sold'
                    ? 'No Sold or Depleted Beverage Lots Yet'
                    : activeFilter === 'written_off'
                    ? 'No Written-Off Beverage Lots Yet'
                    : activeFilter === 'rotation_schedule'
                    ? 'No Lots Currently Flagged for Rotation'
                    : 'No Active Beverage Lots in This View'}
                </p>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  {activeFilter === 'written_off'
                    ? 'Use the Write Off button on any tracked lot card to write off expired product and log it for your POS invoice.'
                    : 'Tap New Lot on the Lot Tracking screen to decode and record beverage lots.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                {filteredLots.map((lot) => renderLotItemCard(lot, true))}
              </div>
            )}
          </section>
        )}

        {/* ===================================================================== */}
        {/* SUB-VIEW 4: EXPIRED WRITE-OFFS & POS INVOICE LIST                     */}
        {/* ===================================================================== */}
        {activeSubView === 'write_offs' && (
          <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-5 shadow-md">
            {/* Header & Exports */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-2">
                  <FileX className="w-5 h-5 text-rose-400 shrink-0" />
                  <span>Expired Product Write-Offs (POS Invoice List)</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Review written-off expired lots with SKU, quantity, unit cost, and total dollar value to enter a write-off invoice in your POS system.
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                <button
                  type="button"
                  disabled={writeOffRecords.length === 0}
                  onClick={() => {
                    soundFx.playCountConfirmed();
                    exportExpiredWriteOffsPdf(
                      filteredWriteOffRecords.length > 0
                        ? filteredWriteOffRecords
                        : writeOffRecords,
                      companyName
                    );
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 disabled:opacity-40 disabled:pointer-events-none text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-sm"
                  title="Export POS Write-Off Invoice Sheet as PDF"
                >
                  <FileDown className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Export PDF</span>
                </button>

                <button
                  type="button"
                  disabled={writeOffRecords.length === 0}
                  onClick={() => {
                    soundFx.playCountConfirmed();
                    exportExpiredWriteOffsCsv(
                      filteredWriteOffRecords.length > 0
                        ? filteredWriteOffRecords
                        : writeOffRecords
                    );
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none border border-slate-700 text-rose-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                  title="Export POS Write-Off Invoice Sheet as CSV"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* KPI Summary Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
              <div className="p-3 rounded-2xl bg-slate-950/90 border border-rose-500/30 text-left">
                <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  Pending POS Entries
                </div>
                <div className="text-lg sm:text-xl font-mono font-black text-rose-400 tabular-nums mt-0.5">
                  {summary.pendingWriteOffItemsCount}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-slate-950/90 border border-amber-500/30 text-left">
                <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  Pending Write-Off Qty
                </div>
                <div className="text-lg sm:text-xl font-mono font-black text-amber-300 tabular-nums mt-0.5">
                  {summary.pendingWriteOffTotalQty}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-slate-950/90 border border-rose-500/40 text-left">
                <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  Pending POS Value ($)
                </div>
                <div className="text-lg sm:text-xl font-mono font-black text-white tabular-nums mt-0.5">
                  ${summary.pendingWriteOffTotalCost.toFixed(2)}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-slate-950/90 border border-emerald-500/30 text-left">
                <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                  Entered in POS
                </div>
                <div className="text-lg sm:text-xl font-mono font-black text-emerald-400 tabular-nums mt-0.5">
                  {summary.enteredWriteOffItemsCount}
                </div>
              </div>
            </div>

            {/* Quick Action Strip for Expired / Critical Active Lots */}
            {expiredActiveLots.length > 0 && (
              <div className="p-3.5 rounded-2xl bg-rose-950/25 border border-rose-500/35 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-rose-300">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>
                      Active Expired / Critical Lots Ready to Write Off ({expiredActiveLots.length})
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    Tap Write Off to deduct from lot quantity &amp; add to POS invoice list
                  </span>
                </div>

                <div className="divide-y divide-rose-500/20 border border-rose-500/25 rounded-xl bg-slate-950/80 overflow-hidden">
                  {expiredActiveLots.map((lot) => {
                    const { daysRemaining, status } = evaluateLotFreshness(
                      lot.productionDate,
                      lot.expirationDate
                    );
                    return (
                      <div
                        key={lot.id}
                        className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0 flex-1 text-left space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-extrabold text-xs sm:text-sm text-white">
                              {lot.productName}
                            </span>
                            {renderStatusBadge(status, daysRemaining)}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                            <span>SKU: {lot.sku}</span>
                            <span className="text-amber-300 font-bold">Lot: {lot.lotCode}</span>
                            {lot.expirationDate && (
                              <span>Best-By: {formatReadableDate(lot.expirationDate)}</span>
                            )}
                            <span className="text-emerald-300 font-bold">
                              Remaining: {lot.quantity} {lot.unitLabel}
                            </span>
                            {lot.location && <span>Loc: {lot.location}</span>}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleOpenWriteOffModal(lot)}
                          className="min-h-[36px] px-3 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 active:scale-95 text-slate-950 font-mono font-black text-xs flex items-center gap-1.5 cursor-pointer self-end sm:self-center shrink-0"
                        >
                          <FileX className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />
                          <span>Write Off Lot</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Filter Tabs, Search & Batch Mark Entered in POS */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    {
                      id: 'pending_pos',
                      label: 'Pending POS Invoice',
                      count: summary.pendingWriteOffItemsCount,
                    },
                    {
                      id: 'entered_pos',
                      label: 'Entered in POS',
                      count: summary.enteredWriteOffItemsCount,
                    },
                    {
                      id: 'all',
                      label: 'All Write-Offs',
                      count: summary.totalWriteOffRecordsCount,
                    },
                  ] as const
                ).map((tab) => {
                  const active = writeOffStatusFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        soundFx.playKeyClick();
                        setWriteOffStatusFilter(tab.id);
                      }}
                      className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer flex items-center gap-1.5 ${
                        active
                          ? 'bg-rose-500/20 border-rose-400 text-rose-200 font-extrabold'
                          : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-300'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] tabular-nums ${
                          active
                            ? 'bg-rose-500 text-slate-950 font-black'
                            : 'bg-slate-800 text-slate-300 font-bold'
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {summary.pendingWriteOffItemsCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllWriteOffsEnteredInPos}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-mono font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                    title="Mark all pending write-off records as Entered in POS"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>Mark All Pending Entered in POS</span>
                  </button>
                )}

                <div className="flex items-center gap-1.5 w-full sm:w-64">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={writeOffSearch}
                      onChange={(e) => setWriteOffSearch(e.target.value)}
                      placeholder="Search write-offs..."
                      className="w-full pl-8 pr-8 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-rose-400"
                    />
                    {writeOffSearch && (
                      <button
                        type="button"
                        onClick={() => setWriteOffSearch('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <ScannerKeyboardButton
                    label="Search Write-Offs"
                    placeholder="Search write-offs by SKU, Product Name, Lot Code..."
                    value={writeOffSearch}
                    onChange={setWriteOffSearch}
                  />
                </div>
              </div>
            </div>

            {/* Write-Offs Invoice List */}
            {filteredWriteOffRecords.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-2 bg-slate-950/60 rounded-2xl border border-slate-800/80">
                <FileX className="w-8 h-8 text-slate-600 mx-auto" />
                <p className="text-sm font-bold text-white">
                  {writeOffStatusFilter === 'pending_pos'
                    ? 'No Pending POS Write-Offs'
                    : writeOffStatusFilter === 'entered_pos'
                    ? 'No Write-Offs Marked Entered in POS Yet'
                    : 'No Expired Product Write-Offs Logged Yet'}
                </p>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  Tap the Write Off button on any tracked lot card (in Rotation Check, Lot Reports, or the Expired strip above) to log expired inventory for your POS write-off invoice.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/60">
                {filteredWriteOffRecords.map((record) => (
                  <div
                    key={record.id}
                    className={`p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                      record.enteredInPos
                        ? 'bg-slate-950/40 opacity-80'
                        : 'hover:bg-slate-900/60'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1.5 text-left">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="font-extrabold text-sm sm:text-base text-white">
                          {record.productName}
                        </div>
                        {record.enteredInPos ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-xs font-extrabold">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span>
                              ENTERED IN POS
                              {record.enteredInPosAt
                                ? ` (${formatReadableDate(record.enteredInPosAt.slice(0, 10))})`
                                : ''}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 font-mono text-xs font-extrabold">
                            <FileX className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            <span>PENDING POS INVOICE</span>
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono text-slate-300 tabular-nums">
                        <span className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700 font-bold text-white">
                          SKU: {record.sku}
                        </span>
                        {record.vendorSku && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-slate-300">
                            Vendor SKU: {record.vendorSku}
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 font-bold text-amber-300">
                          Lot: {record.lotCode}
                        </span>
                        {record.location && (
                          <span className="inline-flex items-center gap-1 text-slate-300">
                            <MapPin className="w-3 h-3 text-amber-400 shrink-0" />
                            {record.location}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-slate-400 tabular-nums">
                        <span>
                          Write-Off Qty:{' '}
                          <strong className="text-rose-300">
                            {record.quantity} {record.unitLabel}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span>
                          Unit Cost:{' '}
                          <strong className="text-slate-200">
                            ${record.unitCost.toFixed(2)}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span>
                          Extended Loss:{' '}
                          <strong className="text-white">
                            ${record.totalCost.toFixed(2)}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span>
                          Best-By:{' '}
                          <strong className="text-amber-300">
                            {record.expirationDate
                              ? formatReadableDate(record.expirationDate)
                              : 'No Expiry'}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span>
                          Logged:{' '}
                          <strong className="text-slate-300">
                            {formatReadableDate(record.createdAt.slice(0, 10))}
                          </strong>
                        </span>
                      </div>

                      {record.reason && (
                        <div className="text-xs text-slate-300 font-mono bg-slate-900/80 border border-slate-800/80 rounded-lg px-2.5 py-1 inline-block">
                          Reason / Note: <span className="text-rose-200">{record.reason}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 self-end sm:self-center shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleWriteOffPosStatus(record.id)}
                        className={`min-h-[36px] px-3 py-1.5 rounded-xl active:scale-95 font-mono font-black text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap shadow-sm ${
                          record.enteredInPos
                            ? 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300'
                            : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                        }`}
                        title={
                          record.enteredInPos
                            ? 'Mark back as Pending POS Invoice'
                            : 'Mark this write-off as Entered in POS'
                        }
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />
                        <span>
                          {record.enteredInPos ? 'Mark Pending POS' : 'Mark Entered in POS'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRestoreWriteOffToLot(record)}
                        className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 active:scale-95 border border-amber-500/40 text-amber-300 font-mono font-bold text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        title="Undo write-off and restore quantity back to the tracked lot"
                      >
                        <Undo2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Restore to Lot</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteWriteOffRecord(record.id)}
                        className="min-h-[36px] min-w-[36px] p-2 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700 flex items-center justify-center cursor-pointer"
                        title="Delete write-off record from POS list"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ===================================================================== */}
        {/* WRITE-OFF CONFIRMATION MODAL                                          */}
        {/* ===================================================================== */}
        {writingOffLot && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-slate-900 border border-rose-500/40 rounded-2xl sm:rounded-3xl p-5 space-y-4 shadow-2xl text-left">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-800">
                <div>
                  <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                    <FileX className="w-5 h-5 text-rose-400 shrink-0" />
                    <span>Write Off Expired Product</span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Deducts from this lot&apos;s tracked quantity only and logs the item to your POS Write-Off Invoice List.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setWritingOffLot(null)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-1 font-mono text-xs">
                <div className="font-sans font-extrabold text-sm text-white">
                  {writingOffLot.productName}
                </div>
                <div className="text-slate-400 flex flex-wrap items-center gap-2">
                  <span>SKU: {writingOffLot.sku}</span>
                  <span className="text-amber-300 font-bold">Lot: {writingOffLot.lotCode}</span>
                </div>
                <div className="text-slate-400 flex flex-wrap items-center gap-2">
                  <span>
                    Available in Lot:{' '}
                    <strong className="text-emerald-400">
                      {writingOffLot.quantity} {writingOffLot.unitLabel}
                    </strong>
                  </span>
                  {writingOffLot.expirationDate && (
                    <span>
                      · Best-By:{' '}
                      <strong className="text-rose-300">
                        {formatReadableDate(writingOffLot.expirationDate)}
                      </strong>
                    </span>
                  )}
                </div>
              </div>

              <form onSubmit={handleConfirmWriteOff} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-bold text-slate-200">
                        Write-Off Qty ({writingOffLot.unitLabel}) *
                      </label>
                      <button
                        type="button"
                        onClick={() => setWriteOffQtyInput(String(writingOffLot.quantity))}
                        className="text-[11px] font-mono font-bold text-amber-400 hover:underline cursor-pointer"
                      >
                        Full Lot ({writingOffLot.quantity})
                      </button>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, writingOffLot.quantity)}
                      required
                      value={writeOffQtyInput}
                      onChange={(e) => setWriteOffQtyInput(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-white focus:outline-none focus:border-rose-400"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-200 block mb-1">
                      Cost per {writingOffLot.unitLabel === 'cases' ? 'Case' : 'Unit'} ($)
                    </label>
                    <div className="relative">
                      <DollarSign className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={writeOffUnitCostInput}
                        onChange={(e) => setWriteOffUnitCostInput(e.target.value)}
                        placeholder="0.00"
                        className="w-full pl-8 pr-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-sm font-mono font-bold text-white focus:outline-none focus:border-rose-400"
                      />
                    </div>
                    {(() => {
                      const catalogItem = session.items.find(
                        (it) =>
                          (writingOffLot.itemId && it.id === writingOffLot.itemId) ||
                          it.sku.trim().toLowerCase() === writingOffLot.sku.trim().toLowerCase()
                      );
                      if (
                        writingOffLot.unitLabel === 'cases' &&
                        catalogItem?.cost &&
                        catalogItem?.unitsPerCase &&
                        catalogItem.unitsPerCase > 1
                      ) {
                        const caseCost = Number(
                          (catalogItem.cost * catalogItem.unitsPerCase).toFixed(2)
                        );
                        return (
                          <button
                            type="button"
                            onClick={() => setWriteOffUnitCostInput(caseCost.toFixed(2))}
                            className="mt-1 text-[11px] font-mono font-bold text-sky-300 hover:underline cursor-pointer block"
                          >
                            Use Case Cost (${caseCost.toFixed(2)} for {catalogItem.unitsPerCase} units)
                          </button>
                        );
                      }
                      return null;
                    })()}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 block mb-1">
                    Reason / POS Invoice Note
                  </label>
                  <input
                    type="text"
                    value={writeOffReasonInput}
                    onChange={(e) => setWriteOffReasonInput(e.target.value)}
                    placeholder="e.g. Expired / Past Best-By Date, Damaged..."
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-rose-400"
                  />
                </div>

                <div className="p-3 rounded-xl bg-rose-950/30 border border-rose-500/30 flex items-center justify-between text-xs font-mono">
                  <span className="text-rose-200 font-bold">Total Write-Off Value for POS:</span>
                  <span className="text-base font-black text-white tabular-nums">
                    $
                    {(
                      (Math.max(0, parseInt(writeOffQtyInput.trim(), 10) || 0) *
                        Math.max(0, parseFloat(writeOffUnitCostInput.trim()) || 0)) ||
                      0
                    ).toFixed(2)}
                  </span>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setWritingOffLot(null)}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-md"
                  >
                    <FileX className="w-4 h-4 stroke-[2.5]" />
                    <span>Confirm Write-Off</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
