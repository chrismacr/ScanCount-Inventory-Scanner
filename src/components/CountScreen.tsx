import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import {
  ArrowLeft,
  Scan,
  AlertTriangle,
  Plus,
  Play,
  Trash2,
  Clock,
  FolderKanban,
  ShieldCheck,
  X,
  FileSpreadsheet,
  FileText,
  Download,
  Database,
  Check,
  ChevronRight,
  Search,
  CheckCircle2,
  CheckCheck,
  Sparkles,
  UserCheck,
  Link2,
  MapPin,
  History,
  ListChecks,
  Flashlight,
  RefreshCw,
} from 'lucide-react';
import { ScannerKeyboardButton, useBluetoothKeyboard } from './BluetoothSoftKeyboard';
import { InventoryItem, InventorySession, ScanLogEntry } from '../types/inventory';
import { NumberPad, CountEntryMode } from './NumberPad';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { soundFx } from '../utils/audio';
import { toTitleCase, normalizeSearchQuery, matchesSearch } from '../utils/textUtils';
import { lookupLocalProductByBarcode, isCaseBarcodeMatch } from '../services/localProductDb';
import {
  getCheckDigitVariantKeys,
  barcodesMatchWithCheckDigit,
} from '../utils/barcodeMatch';
import {
  DEFAULT_LOGO_URL,
  getCounterName,
  saveCounterName,
  buildExportedCountsFileName,
} from '../utils/branding';
import {
  formatDefaultCountName,
  isSessionFinalized,
  isCountSessionInProgress,
} from '../utils/storage';
import { AppTopBar } from './AppTopBar';
import {
  ExportScope,
  downloadInventoryCsv,
  downloadXlsxFile,
  downloadPdfFile,
} from '../utils/csvParser';
import {
  findLocationByBarcode,
  setStoredActiveScanLocation,
  addLocation,
  getCombinedLocations,
  isSalesFloorLocation,
  syncSalesFloorCountToShelfReplenishment,
  NO_LOCATION_SCANNED_LABEL,
  getItemCountedLocationEntries,
  buildCountedLocationRollups,
} from '../utils/locations';
import { getMicroBizSalesSync } from '../services/localProductDb';
import {
  AbcFilterTier,
  computeAbcClassificationMap,
  getItemAbcAnalysis,
} from '../utils/abcClassification';

interface CountScreenProps {
  session: InventorySession;
  allSessions: InventorySession[];
  companyLogo?: string | null;
  isDbSaving?: boolean;
  localDbCount?: number;
  initialItem?: InventoryItem;
  onUpdateSession: (
    updated: InventorySession,
    options?: {
      skipCatalogDbSave?: boolean;
      changedItems?: InventoryItem[];
      fastCountUpdate?: boolean;
    }
  ) => void;
  onSelectSession: (id: string) => void;
  onCreateNewSession: (name: string, counterName?: string) => InventorySession;
  onDeleteSession: (id: string) => void;
  onBackToMain: () => void;
  onOpenDbSafety?: () => void;
  onOpenAddProduct?: (initialBarcode?: string, currentItem?: InventoryItem | null) => void;
  onEditProduct?: (item: InventoryItem) => void;
  onSaveNewItemToDb?: (item: InventoryItem) => void;
  onOpenQuantityUpload?: () => void;
  onSyncDbfOnNewCount?: () => void;
  onOpenFinalizeCounts?: () => void;
  initialViewMode?: 'hub' | 'resume' | 'export' | 'past' | 'scanner';
}

export function CountScreen({
  session,
  allSessions,
  companyLogo,
  isDbSaving,
  localDbCount,
  initialItem,
  onUpdateSession,
  onSelectSession,
  onCreateNewSession,
  onDeleteSession,
  onBackToMain,
  onOpenDbSafety,
  onOpenAddProduct,
  onEditProduct,
  onSaveNewItemToDb,
  onOpenQuantityUpload,
  onSyncDbfOnNewCount,
  onOpenFinalizeCounts,
  initialViewMode,
}: CountScreenProps) {
  const { closeKeyboard } = useBluetoothKeyboard();

  // Show the Count Hub first unless returning to scanner or a specific item was passed to count directly
  const [viewMode, setViewMode] = useState<'hub' | 'resume' | 'export' | 'past' | 'scanner'>(() =>
    initialViewMode ?? (initialItem ? 'scanner' : 'hub')
  );

  // Export, Resume & Past Counts screen state
  const [exportScope, setExportScope] = useState<ExportScope>('full_audit');
  const [exportToast, setExportToast] = useState<{
    message: string;
    type: 'csv' | 'excel' | 'pdf';
  } | null>(null);
  const [resumeSearchQuery, setResumeSearchQuery] = useState<string>('');
  const [exportSearchQuery, setExportSearchQuery] = useState<string>('');
  const [pastSearchQuery, setPastSearchQuery] = useState<string>('');

  // Counted Items Inspector Modal state (used in Resume Count & Past Counts)
  const [inspectingSessionId, setInspectingSessionId] = useState<string | null>(null);
  const [inspectSearchQuery, setInspectSearchQuery] = useState<string>('');
  const [inspectAbcFilter, setInspectAbcFilter] = useState<AbcFilterTier>('ALL');

  const abcMap = React.useMemo(() => {
    if (!inspectingSessionId || inspectAbcFilter === 'ALL') {
      return new Map();
    }
    return computeAbcClassificationMap(session.items, getMicroBizSalesSync());
  }, [inspectingSessionId, inspectAbcFilter, session.items]);

  // New Count Modal state
  const [isNewCountModalOpen, setIsNewCountModalOpen] = useState<boolean>(false);
  const [newCountName, setNewCountName] = useState<string>(() => formatDefaultCountName());
  const [newCounterName, setNewCounterName] = useState<string>(
    () => getCounterName() || session.counterName || ''
  );
  const [uploadExpectedChoice, setUploadExpectedChoice] = useState<'dbf_sync' | 'upload' | 'keep'>(
    'dbf_sync'
  );

  // Counter Name state for Count Hub quick edit
  const [hubCounterName, setHubCounterName] = useState<string>(
    () => session.counterName || getCounterName() || ''
  );
  const [isEditingHubCounter, setIsEditingHubCounter] = useState<boolean>(false);

  useEffect(() => {
    setHubCounterName(session.counterName || getCounterName() || '');
  }, [session.id, session.counterName]);

  const prevSessionPostedRef = useRef<{ id: string; isPosted: boolean }>({
    id: session.id,
    isPosted: isSessionFinalized(session),
  });

  useEffect(() => {
    const wasPosted = prevSessionPostedRef.current.isPosted;
    const sameSession = prevSessionPostedRef.current.id === session.id;
    const nowPosted = isSessionFinalized(session);
    prevSessionPostedRef.current = { id: session.id, isPosted: nowPosted };

    if (sameSession && !wasPosted && nowPosted && viewMode === 'scanner') {
      setViewMode('past');
    }
  }, [session.id, session.isPosted, session.status, viewMode]);

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, 0);
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [viewMode]);

  // Delete Count Confirmation Modal state
  const [sessionToDelete, setSessionToDelete] = useState<InventorySession | null>(null);

  const [activeItem, setActiveItem] = useState<InventoryItem | null>(() => {
    if (initialItem) return initialItem;
    const uncounted = session.items.find((it) => it.countedQty === 0);
    return uncounted || session.items[0] || null;
  });

  const [scanInput, setScanInput] = useState<string>('');

  // Flashlight (rear camera torch) state for counting in dark areas
  const [isFlashlightOn, setIsFlashlightOn] = useState<boolean>(false);
  const [isFlashlightLoading, setIsFlashlightLoading] = useState<boolean>(false);
  const [flashlightNotice, setFlashlightNotice] = useState<string | null>(null);
  const torchStreamRef = useRef<MediaStream | null>(null);

  const stopFlashlight = async () => {
    const stream = torchStreamRef.current;
    torchStreamRef.current = null;
    setIsFlashlightOn(false);
    if (!stream) return;
    for (const track of stream.getVideoTracks()) {
      try {
        await track.applyConstraints({ advanced: [{ torch: false } as any] });
      } catch {
        // Ignore constraint reset errors
      }
      try {
        track.stop();
      } catch {
        // Ignore track stop errors
      }
    }
  };

  const handleToggleFlashlight = async () => {
    if (isFlashlightLoading) return;
    soundFx.playKeyClick();

    if (isFlashlightOn || torchStreamRef.current) {
      await stopFlashlight();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setFlashlightNotice('Flashlight is not supported on this browser or device.');
      window.setTimeout(() => setFlashlightNotice(null), 3200);
      return;
    }

    setIsFlashlightLoading(true);
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
          },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      const track = stream.getVideoTracks()[0];
      if (!track) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('No camera video track available for flashlight.');
      }

      const capabilities =
        typeof track.getCapabilities === 'function' ? (track.getCapabilities() as any) : null;
      const supportsTorch =
        Boolean(capabilities?.torch) ||
        (Array.isArray(capabilities?.fillLightMode) &&
          (capabilities.fillLightMode.includes('flash') ||
            capabilities.fillLightMode.includes('torch')));

      try {
        await track.applyConstraints({
          advanced: [{ torch: true } as any],
        });
      } catch (constraintErr) {
        if (!supportsTorch) {
          stream.getTracks().forEach((t) => t.stop());
          setFlashlightNotice('Rear camera flashlight (torch) is not available on this device.');
          window.setTimeout(() => setFlashlightNotice(null), 3200);
          setIsFlashlightLoading(false);
          return;
        }
        throw constraintErr;
      }

      if (capabilities && Object.keys(capabilities).length > 0 && !supportsTorch) {
        stream.getTracks().forEach((t) => t.stop());
        setFlashlightNotice('Rear camera flashlight (torch) is not available on this device.');
        window.setTimeout(() => setFlashlightNotice(null), 3200);
        setIsFlashlightLoading(false);
        return;
      }

      torchStreamRef.current = stream;
      setIsFlashlightOn(true);
      setFlashlightNotice(null);
    } catch (err) {
      console.warn('Flashlight toggle error:', err);
      setFlashlightNotice(
        'Unable to turn on flashlight. Check camera permissions or device support.'
      );
      window.setTimeout(() => setFlashlightNotice(null), 3200);
    } finally {
      setIsFlashlightLoading(false);
    }
  };

  useEffect(() => {
    if (viewMode !== 'scanner') {
      stopFlashlight();
    }
  }, [viewMode]);

  useEffect(() => {
    return () => {
      stopFlashlight();
    };
  }, []);

  const [unknownBarcodePrompt, setUnknownBarcodePrompt] = useState<{
    barcode: string;
    suggestedName: string;
  } | null>(null);
  const [unknownPromptMode, setUnknownPromptMode] = useState<'create' | 'link' | 'location'>('create');
  const [unknownLinkSearch, setUnknownLinkSearch] = useState<string>('');
  const [unknownLocationName, setUnknownLocationName] = useState<string>('');
  const [unknownLocationIsSalesFloor, setUnknownLocationIsSalesFloor] = useState<boolean>(true);
  const [locationFlagsVersion, setLocationFlagsVersion] = useState<number>(0);
  const [shelfReplenishBanner, setShelfReplenishBanner] = useState<string | null>(null);
  const [caseScanBanner, setCaseScanBanner] = useState<string | null>(null);
  const [confirmHighlight, setConfirmHighlight] = useState<{
    type: 'saved' | 'scanned';
    qty?: number;
    id: number;
  } | null>(null);

  // Active scan location state (only shown when a location barcode is scanned)
  const [activeScanLocation, setActiveScanLocation] = useState<string>('');
  const [locationScanHighlight, setLocationScanHighlight] = useState<boolean>(false);

  const effectiveTargetLocation = activeScanLocation.trim();
  const isTargetLocationSalesFloor = React.useMemo(() => {
    void locationFlagsVersion;
    if (!effectiveTargetLocation) return false;
    return isSalesFloorLocation(effectiveTargetLocation);
  }, [effectiveTargetLocation, locationFlagsVersion]);

  const handleSetActiveLocation = (locName: string) => {
    const clean = locName.trim();
    setActiveScanLocation(clean);
    setStoredActiveScanLocation(clean);
  };

  const barcodeInputRef = useRef<HTMLInputElement | null>(null);
  const newCountInputRef = useRef<HTMLInputElement | null>(null);

  const focusScannerInputIfDesktop = () => {
    if (typeof window === 'undefined') return;
    const isTouchDevice =
      window.matchMedia('(pointer: coarse)').matches ||
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0;
    if (!isTouchDevice) {
      barcodeInputRef.current?.focus({ preventScroll: true });
    }
  };

  useEffect(() => {
    if (viewMode === 'scanner') {
      focusScannerInputIfDesktop();
    }
  }, [viewMode]);

  // O(1) barcode & ID index for instant product lookup and in-place count updates without rebuilding on quantity changes
  const [barcodeIndexVersion, setBarcodeIndexVersion] = useState<number>(0);
  const barcodeIndexRef = useRef<{
    sessionId: string;
    itemCount: number;
    version: number;
    byCode: Map<string, number>;
    byCheckDigit: Map<string, number>;
    byId: Map<string, number>;
  } | null>(null);

  const getSessionBarcodeIndex = () => {
    const cached = barcodeIndexRef.current;
    if (
      cached &&
      cached.sessionId === session.id &&
      cached.itemCount === session.items.length &&
      cached.version === barcodeIndexVersion
    ) {
      return cached;
    }

    const byCode = new Map<string, number>();
    const byCheckDigit = new Map<string, number>();
    const byId = new Map<string, number>();
    const items = session.items;

    const indexCheckVariants = (raw: string, idx: number) => {
      const variants = getCheckDigitVariantKeys(raw);
      for (let v = 0; v < variants.length; v++) {
        if (!byCheckDigit.has(variants[v])) {
          byCheckDigit.set(variants[v], idx);
        }
      }
    };

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      if (!item) continue;
      byId.set(item.id, idx);

      const skuLower = item.sku.trim().toLowerCase();
      if (skuLower && !byCode.has(skuLower)) {
        byCode.set(skuLower, idx);
      }
      const skuZero = skuLower.replace(/^0+/, '');
      if (skuZero && !byCode.has(skuZero)) {
        byCode.set(skuZero, idx);
      }
      indexCheckVariants(item.sku, idx);

      if (item.caseBarcode) {
        const caseLower = item.caseBarcode.trim().toLowerCase();
        if (caseLower && !byCode.has(caseLower)) {
          byCode.set(caseLower, idx);
        }
        const caseZero = caseLower.replace(/^0+/, '');
        if (caseZero && !byCode.has(caseZero)) {
          byCode.set(caseZero, idx);
        }
        indexCheckVariants(item.caseBarcode, idx);
      }

      if (item.vendorSku) {
        const vSkuLower = item.vendorSku.trim().toLowerCase();
        if (vSkuLower && !byCode.has(vSkuLower)) {
          byCode.set(vSkuLower, idx);
        }
        indexCheckVariants(item.vendorSku, idx);
      }

      if (item.alternateBarcodes && item.alternateBarcodes.length > 0) {
        for (let a = 0; a < item.alternateBarcodes.length; a++) {
          const altLower = item.alternateBarcodes[a].trim().toLowerCase();
          if (altLower && !byCode.has(altLower)) {
            byCode.set(altLower, idx);
          }
          const altZero = altLower.replace(/^0+/, '');
          if (altZero && !byCode.has(altZero)) {
            byCode.set(altZero, idx);
          }
          indexCheckVariants(item.alternateBarcodes[a], idx);
        }
      }

      const nameLower = item.name.trim().toLowerCase();
      if (nameLower && !byCode.has(nameLower)) {
        byCode.set(nameLower, idx);
      }
    }

    const built = {
      sessionId: session.id,
      itemCount: items.length,
      version: barcodeIndexVersion,
      byCode,
      byCheckDigit,
      byId,
    };
    barcodeIndexRef.current = built;
    return built;
  };

  // Sync active item when session or session items update (skipping redundant re-renders when activeItem is already current)
  useEffect(() => {
    if (activeItem) {
      const idx = getSessionBarcodeIndex().byId.get(activeItem.id);
      const refreshed =
        idx !== undefined && session.items[idx]?.id === activeItem.id
          ? session.items[idx]
          : session.items.find((i) => i.id === activeItem.id);
      if (refreshed) {
        if (refreshed !== activeItem) {
          setActiveItem(refreshed);
        }
        return;
      }
    }
    const uncounted = session.items.find((it) => it.countedQty === 0);
    setActiveItem(uncounted || session.items[0] || null);
  }, [session.id, session.items]);

  const triggerHighlight = (type: 'saved' | 'scanned', qty?: number) => {
    const highlightId = Date.now();
    setConfirmHighlight({ type, qty, id: highlightId });
    setTimeout(() => {
      setConfirmHighlight((prev) => (prev?.id === highlightId ? null : prev));
    }, 450);
  };

  // Open the "Start New Count" prompt with current Date & Time and saved Counter Name pre-filled
  const handleOpenNewCountPrompt = () => {
    soundFx.playKeyClick();
    setNewCountName(formatDefaultCountName(new Date()));
    setNewCounterName(getCounterName() || session.counterName || '');
    setUploadExpectedChoice('dbf_sync');
    setIsNewCountModalOpen(true);

    const isTouchDevice =
      typeof window !== 'undefined' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        'ontouchstart' in window ||
        navigator.maxTouchPoints > 0);
    if (!isTouchDevice) {
      setTimeout(() => {
        newCountInputRef.current?.focus();
        newCountInputRef.current?.select();
      }, 50);
    }
  };

  const handleConfirmStartNewCount = (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.playCountConfirmed();
    const finalName = newCountName.trim() || formatDefaultCountName(new Date());
    const trimmedCounter = newCounterName.trim();
    saveCounterName(trimmedCounter || null);
    setHubCounterName(trimmedCounter);
    const created = onCreateNewSession(finalName, trimmedCounter);
    setIsNewCountModalOpen(false);
    handleSetActiveLocation('');
    const firstItem = created.items.find((it) => it.countedQty === 0) || created.items[0] || null;
    setActiveItem(firstItem);
    setViewMode('scanner');
    if (uploadExpectedChoice === 'dbf_sync' && onSyncDbfOnNewCount) {
      onSyncDbfOnNewCount();
    } else if (uploadExpectedChoice === 'upload' && onOpenQuantityUpload) {
      onOpenQuantityUpload();
    }
  };

  const handleSaveHubCounterName = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    soundFx.playCountConfirmed();
    const trimmed = hubCounterName.trim();
    saveCounterName(trimmed || null);
    onUpdateSession({
      ...session,
      counterName: trimmed || undefined,
      updatedAt: new Date().toISOString(),
    });
    setIsEditingHubCounter(false);
  };

  const handleResumeCount = (targetSession: InventorySession) => {
    soundFx.playKeyClick();
    onSelectSession(targetSession.id);
    const firstItem =
      targetSession.items.find((it) => it.countedQty === 0) || targetSession.items[0] || null;
    setActiveItem(firstItem);
    setViewMode('scanner');
  };

  const handleConfirmDeleteSession = () => {
    if (!sessionToDelete) return;
    soundFx.playKeyClick();
    onDeleteSession(sessionToDelete.id);
    setSessionToDelete(null);
  };

  const handleExportCount = (
    targetSession: InventorySession,
    format: 'csv' | 'excel' | 'pdf'
  ) => {
    soundFx.playKeyClick();
    const effectiveCounter = targetSession.counterName || getCounterName() || undefined;
    const baseFilename = buildExportedCountsFileName(
      effectiveCounter,
      targetSession.postedAt
    );
    const isPosted = isSessionFinalized(targetSession);
    const itemsToExport =
      isPosted && targetSession.postedItems && targetSession.postedItems.length > 0
        ? targetSession.postedItems
        : targetSession.items;

    try {
      if (format === 'csv') {
        downloadInventoryCsv(
          itemsToExport,
          `${baseFilename}.csv`,
          exportScope,
          effectiveCounter,
          isPosted
        );
        setExportToast({
          message: `Exported "${targetSession.name}" as CSV`,
          type: 'csv',
        });
      } else if (format === 'excel') {
        downloadXlsxFile(
          itemsToExport,
          `${baseFilename}.xlsx`,
          exportScope,
          effectiveCounter,
          isPosted,
          targetSession.postedAt
        );
        setExportToast({
          message: `Exported "${targetSession.name}" as Excel (.xlsx)`,
          type: 'excel',
        });
      } else if (format === 'pdf') {
        downloadPdfFile(
          targetSession.name,
          itemsToExport,
          `${baseFilename}.pdf`,
          exportScope,
          effectiveCounter,
          isPosted,
          targetSession.postedAt
        );
        setExportToast({
          message: `Exported "${targetSession.name}" as PDF (.pdf)`,
          type: 'pdf',
        });
      }

      soundFx.playCountConfirmed();
      setTimeout(() => {
        setExportToast(null);
      }, 4000);
    } catch (err: any) {
      console.error('Export error:', err);
      setExportToast({
        message: `Export error: ${err?.message || 'Failed to download'}`,
        type: format,
      });
      setTimeout(() => {
        setExportToast(null);
      }, 5000);
    }
  };

  // Hardware barcode scanner hook (only active when in scanner view)
  useBarcodeScanner({
    enabled: viewMode === 'scanner' && !unknownBarcodePrompt,
    onScan: (scannedCode) => {
      handleProcessBarcode(scannedCode);
    },
  });

  // Debounce live search suggestions by 85ms so rapid hardware barcode scanner bursts never trigger 10,000-item filter scans
  const [debouncedScanQuery, setDebouncedScanQuery] = useState<string>('');
  useEffect(() => {
    const trimmed = normalizeSearchQuery(scanInput);
    if (!trimmed) {
      setDebouncedScanQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedScanQuery(trimmed);
    }, 85);
    return () => window.clearTimeout(timer);
  }, [scanInput]);

  // Live matching items while typing in the barcode/search field (early-exit at 25 items)
  const searchSuggestions = React.useMemo(() => {
    if (!debouncedScanQuery) return [];
    const rawTrimmed = scanInput.trim();
    const isNumericBarcodeQuery = /^\d{7,14}$/.test(rawTrimmed);
    const results: InventoryItem[] = [];
    const items = session.items;
    for (let i = 0; i < items.length && results.length < 25; i++) {
      const item = items[i];
      if (
        matchesSearch(item.sku, debouncedScanQuery) ||
        matchesSearch(item.caseBarcode, debouncedScanQuery) ||
        matchesSearch(item.vendorSku, debouncedScanQuery) ||
        (item.alternateBarcodes &&
          item.alternateBarcodes.some((b) => matchesSearch(b, debouncedScanQuery))) ||
        matchesSearch(item.name, debouncedScanQuery) ||
        (isNumericBarcodeQuery &&
          (barcodesMatchWithCheckDigit(item.sku, rawTrimmed) ||
            (item.caseBarcode && barcodesMatchWithCheckDigit(item.caseBarcode, rawTrimmed)) ||
            (item.alternateBarcodes &&
              item.alternateBarcodes.some((b) => barcodesMatchWithCheckDigit(b, rawTrimmed)))))
      ) {
        results.push(item);
      }
    }
    return results;
  }, [debouncedScanQuery, scanInput, session.items]);

  /**
   * Safeguard: Never write scans or counts onto an already-finalized Past Count.
   * If the current session is finalized, switch to an existing unfinalized count or create a new one.
   */
  const getWritableSessionForCount = (): InventorySession => {
    if (!isSessionFinalized(session) && isCountSessionInProgress(session)) {
      return session;
    }
    const existingActive = allSessions.find(
      (s) => !isSessionFinalized(s) && isCountSessionInProgress(s)
    );
    if (existingActive) {
      onSelectSession(existingActive.id);
      return existingActive;
    }
    return onCreateNewSession(formatDefaultCountName());
  };

  const applyCaseBarcodeCountIncrement = (
    targetItem: InventoryItem,
    isFromLocalDb = false
  ) => {
    const writableSession = getWritableSessionForCount();
    const isUsingCurrentSession = writableSession.id === session.id;
    const baseItem = isUsingCurrentSession
      ? targetItem
      : writableSession.items.find(
          (it) =>
            it.id === targetItem.id ||
            it.sku.trim().toLowerCase() === targetItem.sku.trim().toLowerCase()
        ) || {
          ...targetItem,
          countedQty: 0,
          locationCounts: undefined,
          lastScannedAt: undefined,
        };
    const caseIncrement = Math.max(
      1,
      baseItem.unitsPerCase && baseItem.unitsPerCase > 0 ? baseItem.unitsPerCase : 1
    );
    const prevCount = isFromLocalDb ? 0 : baseItem.countedQty;
    const newTotalCounted = prevCount + caseIncrement;
    const effectiveLoc = activeScanLocation.trim();
    const scannedLocKey = effectiveLoc || NO_LOCATION_SCANNED_LABEL;

    const currentMap = { ...(baseItem.locationCounts || {}) };
    currentMap[scannedLocKey] = Math.max(0, (currentMap[scannedLocKey] || 0) + caseIncrement);
    const updatedLocationCounts = currentMap;

    const nowIso = new Date().toISOString();
    const updatedItem: InventoryItem = {
      ...baseItem,
      countedQty: newTotalCounted,
      location: effectiveLoc || baseItem.location,
      locationCounts: updatedLocationCounts,
      lastScannedAt: nowIso,
    };

    const newHistoryEntry: ScanLogEntry = {
      id: `hist_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      timestamp: nowIso,
      itemId: updatedItem.id,
      sku: updatedItem.sku,
      itemName: updatedItem.name,
      qtyChanged: caseIncrement,
      previousQty: prevCount,
      newQty: updatedItem.countedQty,
      actionType: 'scan_increment',
      location: scannedLocKey,
    };

    let updatedItems: InventoryItem[];
    if (isFromLocalDb) {
      updatedItems = [updatedItem, ...writableSession.items];
      setBarcodeIndexVersion((v) => v + 1);
    } else if (isUsingCurrentSession) {
      const idx = getSessionBarcodeIndex().byId.get(updatedItem.id);
      if (idx !== undefined && writableSession.items[idx]?.id === updatedItem.id) {
        updatedItems = writableSession.items.slice();
        updatedItems[idx] = updatedItem;
      } else {
        updatedItems = writableSession.items.map((it) =>
          it.id === updatedItem.id ? updatedItem : it
        );
      }
    } else {
      const existsInWritable = writableSession.items.some((it) => it.id === updatedItem.id);
      updatedItems = existsInWritable
        ? writableSession.items.map((it) => (it.id === updatedItem.id ? updatedItem : it))
        : [updatedItem, ...writableSession.items];
    }

    const updatedSession: InventorySession = {
      ...writableSession,
      status: 'active',
      isPosted: false,
      items: updatedItems,
      history: [newHistoryEntry, ...writableSession.history],
      updatedAt: nowIso,
    };

    setActiveItem(updatedItem);
    setScanInput('');
    onUpdateSession(updatedSession, {
      changedItems: [updatedItem],
      fastCountUpdate: true,
    });
    soundFx.playCountConfirmed();
    triggerHighlight('saved', updatedItem.countedQty);

    const bannerMsg = `Case Barcode Scanned: Added +1 Case (+${caseIncrement} unit${
      caseIncrement === 1 ? '' : 's'
    }) → Counted: ${updatedItem.countedQty}`;
    setCaseScanBanner(bannerMsg);
    window.setTimeout(() => {
      setCaseScanBanner((prev) => (prev === bannerMsg ? null : prev));
    }, 3500);

    const targetLoc = effectiveLoc;
    if (targetLoc) {
      const floorLocCount = effectiveLoc
        ? updatedLocationCounts?.[effectiveLoc] ?? newTotalCounted
        : newTotalCounted;
      const syncResult = syncSalesFloorCountToShelfReplenishment(
        updatedItem,
        targetLoc,
        floorLocCount,
        updatedItems
      );
      if (syncResult.action === 'added' || syncResult.action === 'updated') {
        const msg = `Added +${syncResult.pullQty} "${toTitleCase(
          updatedItem.name
        )}" to Shelf Replenishment (Floor: ${floorLocCount}/${
          updatedItem.floorShelfCapacity
        })`;
        setShelfReplenishBanner(msg);
        window.setTimeout(() => {
          setShelfReplenishBanner((prev) => (prev === msg ? null : prev));
        }, 3800);
      }
    }

    focusScannerInputIfDesktop();
  };

  const handleProcessBarcode = (barcode: string) => {
    const clean = barcode.trim();
    if (!clean) return;
    const cleanLower = clean.toLowerCase();
    const cleanZero = cleanLower.replace(/^0+/, '');

    // 1. Check if the scanned barcode matches a Location barcode (or location name / LOC:... / LOC-...)
    const matchedLocation = findLocationByBarcode(clean, session.items);
    if (matchedLocation) {
      soundFx.playCountConfirmed();
      handleSetActiveLocation(matchedLocation.name);
      setScanInput('');
      setLocationScanHighlight(true);
      setTimeout(() => {
        setLocationScanHighlight(false);
      }, 2200);
      focusScannerInputIfDesktop();
      return;
    }

    // 2. Instant O(1) indexed barcode lookup (exact first, then GS1 Mod-10 check-digit fallback)
    const index = getSessionBarcodeIndex();
    let matchedIdx =
      index.byCode.get(cleanLower) ?? (cleanZero ? index.byCode.get(cleanZero) : undefined);

    if (matchedIdx === undefined) {
      matchedIdx =
        index.byCheckDigit.get(cleanLower) ??
        (cleanZero ? index.byCheckDigit.get(cleanZero) : undefined);
      if (matchedIdx === undefined) {
        const checkVariants = getCheckDigitVariantKeys(clean);
        for (let v = 0; v < checkVariants.length; v++) {
          const hit = index.byCode.get(checkVariants[v]);
          if (hit !== undefined) {
            matchedIdx = hit;
            break;
          }
        }
      }
    }

    const match =
      (matchedIdx !== undefined ? session.items[matchedIdx] : undefined) ||
      (searchSuggestions.length === 1 ? searchSuggestions[0] : undefined);

    if (match) {
      if (isCaseBarcodeMatch(clean, match)) {
        applyCaseBarcodeCountIncrement(match, false);
        return;
      }
      soundFx.playScanSuccess();
      setActiveItem(match);
      setScanInput('');
      triggerHighlight('scanned');
      focusScannerInputIfDesktop();
      return;
    }

    const localDbMatch = lookupLocalProductByBarcode(clean);
    if (localDbMatch) {
      const sessionItem: InventoryItem = {
        ...localDbMatch,
        countedQty: 0,
      };
      if (isCaseBarcodeMatch(clean, sessionItem)) {
        applyCaseBarcodeCountIncrement(sessionItem, true);
        return;
      }
      const writableSession = getWritableSessionForCount();
      setBarcodeIndexVersion((v) => v + 1);
      setActiveItem(sessionItem);
      setScanInput('');
      onUpdateSession(
        {
          ...writableSession,
          items: [sessionItem, ...writableSession.items],
          updatedAt: new Date().toISOString(),
        },
        {
          changedItems: [sessionItem],
          fastCountUpdate: true,
        }
      );
      soundFx.playScanSuccess();
      triggerHighlight('scanned');
      focusScannerInputIfDesktop();
      return;
    }

    soundFx.playNotFound();
    setUnknownPromptMode('create');
    setUnknownLinkSearch('');
    setUnknownLocationName('');
    setUnknownBarcodePrompt({
      barcode: clean,
      suggestedName: `Uncatalogued Item (${clean})`,
    });
  };

  const handleBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    barcodeInputRef.current?.blur();
    if (scanInput.trim()) {
      handleProcessBarcode(scanInput);
    }
  };

  const handleKeypadConfirm = (finalCount: number, mode: CountEntryMode, enteredVal: number) => {
    // Safeguard: Block barcode-sized numbers (> 9,999) from being saved as a count quantity and treat as a barcode scan
    if (enteredVal > 9999 || finalCount > 9999) {
      const candidateBarcode = String(enteredVal > 9999 ? enteredVal : finalCount).trim();
      handleProcessBarcode(candidateBarcode);
      return;
    }

    if (!activeItem) return;

    const writableSession = getWritableSessionForCount();
    const isUsingCurrentSession = writableSession.id === session.id;
    const baseItem = isUsingCurrentSession
      ? activeItem
      : writableSession.items.find(
          (it) =>
            it.id === activeItem.id ||
            it.sku.trim().toLowerCase() === activeItem.sku.trim().toLowerCase()
        ) || {
          ...activeItem,
          countedQty: 0,
          locationCounts: undefined,
          lastScannedAt: undefined,
        };

    const prevCount = baseItem.countedQty;
    const newTotalCounted = Math.max(0, finalCount);
    const delta = newTotalCounted - prevCount;

    const effectiveLoc = activeScanLocation.trim();
    const scannedLocKey = effectiveLoc || NO_LOCATION_SCANNED_LABEL;
    const currentMap = { ...(baseItem.locationCounts || {}) };
    if (mode === 'add') {
      const nextLocQty = Math.max(0, (currentMap[scannedLocKey] || 0) + delta);
      currentMap[scannedLocKey] = nextLocQty;
    } else {
      // In 'set' mode: if the item has counts in other locations, attribute the delta or set this location
      const otherLocationsTotal = Object.entries(currentMap)
        .filter(([loc]) => loc !== scannedLocKey)
        .reduce((sum, [, q]) => sum + q, 0);
      if (otherLocationsTotal > 0 && newTotalCounted >= otherLocationsTotal) {
        currentMap[scannedLocKey] = newTotalCounted - otherLocationsTotal;
      } else {
        if (otherLocationsTotal > newTotalCounted) {
          Object.keys(currentMap).forEach((k) => delete currentMap[k]);
        }
        currentMap[scannedLocKey] = newTotalCounted;
      }
    }
    const updatedLocationCounts = currentMap;

    const nowIso = new Date().toISOString();
    const updatedItem: InventoryItem = {
      ...baseItem,
      countedQty: newTotalCounted,
      location: effectiveLoc || baseItem.location,
      locationCounts: updatedLocationCounts,
      lastScannedAt: nowIso,
    };

    const actionType: ScanLogEntry['actionType'] = mode === 'add' ? 'numpad_add' : 'numpad_set';

    const newHistoryEntry: ScanLogEntry = {
      id: `hist_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      timestamp: nowIso,
      itemId: baseItem.id,
      sku: baseItem.sku,
      itemName: baseItem.name,
      qtyChanged: enteredVal,
      previousQty: prevCount,
      newQty: updatedItem.countedQty,
      actionType,
      location: scannedLocKey,
    };

    let updatedItems: InventoryItem[];
    if (isUsingCurrentSession) {
      const idx = getSessionBarcodeIndex().byId.get(baseItem.id);
      if (idx !== undefined && writableSession.items[idx]?.id === baseItem.id) {
        updatedItems = writableSession.items.slice();
        updatedItems[idx] = updatedItem;
      } else {
        updatedItems = writableSession.items.map((it) =>
          it.id === baseItem.id ? updatedItem : it
        );
      }
    } else {
      const existsInWritable = writableSession.items.some((it) => it.id === baseItem.id);
      updatedItems = existsInWritable
        ? writableSession.items.map((it) => (it.id === baseItem.id ? updatedItem : it))
        : [updatedItem, ...writableSession.items];
    }

    const updatedSession: InventorySession = {
      ...writableSession,
      status: 'active',
      isPosted: false,
      items: updatedItems,
      history: [newHistoryEntry, ...writableSession.history],
      updatedAt: nowIso,
    };

    setActiveItem(updatedItem);
    onUpdateSession(updatedSession, {
      changedItems: [updatedItem],
      fastCountUpdate: true,
    });
    triggerHighlight('saved', updatedItem.countedQty);
    focusScannerInputIfDesktop();

    // If counted in a Sales Floor location and count < shelf capacity while more is in stock, auto-add to Shelf Replenishment list
    const targetLoc = effectiveLoc;
    if (targetLoc) {
      const floorLocCount = effectiveLoc
        ? updatedLocationCounts?.[effectiveLoc] ?? newTotalCounted
        : newTotalCounted;
      const syncResult = syncSalesFloorCountToShelfReplenishment(
        updatedItem,
        targetLoc,
        floorLocCount,
        updatedItems
      );
      if (syncResult.action === 'added' || syncResult.action === 'updated') {
        const msg = `Added +${syncResult.pullQty} "${toTitleCase(
          updatedItem.name
        )}" to Shelf Replenishment (Floor: ${floorLocCount}/${
          updatedItem.floorShelfCapacity
        })`;
        setShelfReplenishBanner(msg);
        window.setTimeout(() => {
          setShelfReplenishBanner((prev) => (prev === msg ? null : prev));
        }, 3800);
      }
    }
  };

  const handleCreateUnknownItem = (name: string, category?: string, vendorSku?: string) => {
    if (!unknownBarcodePrompt) return;

    const effectiveLoc = activeScanLocation.trim();
    const scannedLocKey = effectiveLoc || NO_LOCATION_SCANNED_LABEL;
    const nowIso = new Date().toISOString();
    const newItem: InventoryItem = {
      id: `item_manual_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      sku: unknownBarcodePrompt.barcode,
      vendorSku: vendorSku?.trim() || undefined,
      name: name.trim() || `Item ${unknownBarcodePrompt.barcode}`,
      expectedQty: 0,
      countedQty: 1,
      category: category?.trim() || 'Uncatalogued',
      location: effectiveLoc || undefined,
      locationCounts: { [scannedLocKey]: 1 },
      lastScannedAt: nowIso,
      isNewItem: true,
    };

    const historyEntry: ScanLogEntry = {
      id: `hist_${Date.now()}`,
      timestamp: nowIso,
      itemId: newItem.id,
      sku: newItem.sku,
      itemName: newItem.name,
      qtyChanged: 1,
      previousQty: 0,
      newQty: 1,
      actionType: 'scan_increment',
      location: scannedLocKey,
    };

    const writableSession = getWritableSessionForCount();
    const updatedSession: InventorySession = {
      ...writableSession,
      items: [newItem, ...writableSession.items],
      history: [historyEntry, ...writableSession.history],
      updatedAt: nowIso,
    };

    setBarcodeIndexVersion((v) => v + 1);
    setActiveItem(newItem);
    setUnknownBarcodePrompt(null);
    setScanInput('');
    onUpdateSession(updatedSession, {
      changedItems: [newItem],
      fastCountUpdate: true,
    });
    if (onSaveNewItemToDb) {
      onSaveNewItemToDb(newItem);
    }
    soundFx.playCountConfirmed();
    triggerHighlight('saved', 1);
    focusScannerInputIfDesktop();
  };

  const handleLinkUnknownBarcodeToItem = (targetItem: InventoryItem) => {
    if (!unknownBarcodePrompt) return;
    const newCode = unknownBarcodePrompt.barcode.trim();
    if (!newCode) return;

    const existingAlts = targetItem.alternateBarcodes || [];
    const alreadyExists =
      targetItem.sku.trim().toLowerCase() === newCode.toLowerCase() ||
      existingAlts.some((b) => b.trim().toLowerCase() === newCode.toLowerCase());

    const updatedAlts = alreadyExists ? existingAlts : [...existingAlts, newCode];
    const nowIso = new Date().toISOString();
    const updatedItem: InventoryItem = {
      ...targetItem,
      alternateBarcodes: updatedAlts.length > 0 ? updatedAlts : undefined,
      lastScannedAt: nowIso,
    };

    const writableSession = getWritableSessionForCount();
    const isUsingCurrentSession = writableSession.id === session.id;
    let updatedItems: InventoryItem[];
    if (isUsingCurrentSession) {
      const idx = getSessionBarcodeIndex().byId.get(targetItem.id);
      if (idx !== undefined && writableSession.items[idx]?.id === targetItem.id) {
        updatedItems = writableSession.items.slice();
        updatedItems[idx] = updatedItem;
      } else {
        updatedItems = writableSession.items.map((it) =>
          it.id === targetItem.id ? updatedItem : it
        );
      }
    } else {
      updatedItems = writableSession.items.map((it) =>
        it.id === targetItem.id || it.sku.trim().toLowerCase() === targetItem.sku.trim().toLowerCase()
          ? { ...it, alternateBarcodes: updatedItem.alternateBarcodes }
          : it
      );
    }

    const updatedSession: InventorySession = {
      ...writableSession,
      items: updatedItems,
      updatedAt: nowIso,
    };

    setBarcodeIndexVersion((v) => v + 1);
    setActiveItem(updatedItem);
    setUnknownBarcodePrompt(null);
    setUnknownLinkSearch('');
    setScanInput('');
    closeKeyboard();
    onUpdateSession(updatedSession, {
      changedItems: [updatedItem],
      fastCountUpdate: true,
    });
    if (onSaveNewItemToDb) {
      onSaveNewItemToDb(updatedItem);
    }
    soundFx.playScanSuccess();
    triggerHighlight('scanned');
    focusScannerInputIfDesktop();
  };

  const linkCandidateItems = React.useMemo(() => {
    if (!unknownBarcodePrompt || unknownPromptMode !== 'link') return [];
    const q = normalizeSearchQuery(unknownLinkSearch);
    if (!q) return session.items.slice(0, 25);
    return session.items
      .filter(
        (item) =>
          matchesSearch(item.name, q) ||
          matchesSearch(item.sku, q) ||
          matchesSearch(item.caseBarcode, q) ||
          matchesSearch(item.vendorSku, q) ||
          matchesSearch(item.vendor, q) ||
          (item.alternateBarcodes &&
            item.alternateBarcodes.some((b) => matchesSearch(b, q)))
      )
      .slice(0, 30);
  }, [unknownBarcodePrompt, unknownPromptMode, unknownLinkSearch, session.items]);

  // Separate Active (in-progress) vs Past (finalized/posted) counts
  const activeSessions = React.useMemo(
    () => allSessions.filter((s) => !isSessionFinalized(s) && isCountSessionInProgress(s)),
    [allSessions]
  );

  const pastSessions = React.useMemo(
    () => allSessions.filter((s) => isSessionFinalized(s)),
    [allSessions]
  );

  // Filtered lists for Resume, Past & Export screens
  const filteredResumeSessions = React.useMemo(() => {
    const q = normalizeSearchQuery(resumeSearchQuery);
    if (!q) return activeSessions;
    return activeSessions.filter((s) => matchesSearch(s.name, q));
  }, [activeSessions, resumeSearchQuery]);

  const filteredPastSessions = React.useMemo(() => {
    const q = normalizeSearchQuery(pastSearchQuery);
    if (!q) return pastSessions;
    return pastSessions.filter((s) => matchesSearch(s.name, q));
  }, [pastSessions, pastSearchQuery]);

  const filteredExportSessions = React.useMemo(() => {
    const validSessions = allSessions.filter(
      (s) => isSessionFinalized(s) || isCountSessionInProgress(s)
    );
    const q = normalizeSearchQuery(exportSearchQuery);
    if (!q) return validSessions;
    return validSessions.filter((s) => matchesSearch(s.name, q));
  }, [allSessions, exportSearchQuery]);

  const inspectingSession = React.useMemo(
    () => (inspectingSessionId ? allSessions.find((s) => s.id === inspectingSessionId) || null : null),
    [allSessions, inspectingSessionId]
  );

  const inspectedCountedItems = React.useMemo(() => {
    if (!inspectingSession) return [];
    const sourceItems =
      isSessionFinalized(inspectingSession) &&
      inspectingSession.postedItems &&
      inspectingSession.postedItems.length > 0
        ? inspectingSession.postedItems
        : inspectingSession.items;
    const counted = sourceItems.filter(
      (item) => item.countedQty > 0 || Boolean(item.lastScannedAt)
    );
    const q = normalizeSearchQuery(inspectSearchQuery);
    const filtered = counted.filter((item) => {
      if (inspectAbcFilter !== 'ALL') {
        const itemAbc = getItemAbcAnalysis(item, abcMap).abcClass;
        if (itemAbc !== inspectAbcFilter) return false;
      }
      if (!q) return true;
      const locEntries = getItemCountedLocationEntries(item)
        .map((e) => e.location)
        .join(' ');
      return (
        matchesSearch(item.name, q) ||
        matchesSearch(item.sku, q) ||
        matchesSearch(item.category, q) ||
        matchesSearch(item.location, q) ||
        matchesSearch(locEntries, q)
      );
    });
    return [...filtered].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [inspectingSession, inspectSearchQuery, inspectAbcFilter, abcMap]);

  // Shared Modals Render Helper
  const renderSharedModals = () => (
    <>
      {/* Start New Count Name Modal */}
      {isNewCountModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <form
            onSubmit={handleConfirmStartNewCount}
            className="my-auto mx-auto w-full max-w-md max-h-[calc(100dvh-1.5rem)] overflow-y-auto bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-2xl space-y-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base sm:text-lg font-extrabold text-white">
                Start New Count
              </h3>
              <button
                type="button"
                onClick={() => setIsNewCountModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="new-count-session-name"
                className="block text-xs font-semibold text-slate-300"
              >
                Count Name (defaults to current date &amp; time)
              </label>
              <input
                id="new-count-session-name"
                ref={newCountInputRef}
                type="text"
                value={newCountName}
                onChange={(e) => setNewCountName(e.target.value)}
                placeholder="Enter count name..."
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
              />
              <p className="text-[11px] text-slate-400">
                Loads your saved product catalog with all counted quantities starting at 0.
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="new-count-counter-name"
                className="block text-xs font-semibold text-slate-300 flex items-center justify-between"
              >
                <span>Counter&apos;s Name</span>
                <span className="text-[10px] font-mono text-emerald-400">
                  Saved for future counts &amp; reports
                </span>
              </label>
              <input
                id="new-count-counter-name"
                type="text"
                value={newCounterName}
                onChange={(e) => setNewCounterName(e.target.value)}
                placeholder="Enter counter or auditor name..."
                maxLength={60}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
              />
            </div>

            <div className="space-y-2 pt-1">
              <label className="block text-xs font-semibold text-slate-300">
                Expected quantities for this count
              </label>
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setUploadExpectedChoice('dbf_sync');
                  }}
                  className={`w-full flex items-start gap-3 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    uploadExpectedChoice === 'dbf_sync'
                      ? 'bg-amber-500/10 border-amber-400 text-white'
                      : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 text-slate-300'
                  }`}
                >
                  <div
                    className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      uploadExpectedChoice === 'dbf_sync'
                        ? 'border-amber-400 bg-amber-400/20'
                        : 'border-slate-600'
                    }`}
                  >
                    {uploadExpectedChoice === 'dbf_sync' && (
                      <div className="w-2 h-2 rounded-full bg-amber-400" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                      <RefreshCw className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>Sync from PRODUCT.DBF automatically</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                      Automatically pulls the latest expected quantities from your linked PRODUCT.DBF file and opens the scanner (prompts to upload manually if offline or unlinked).
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setUploadExpectedChoice('upload');
                  }}
                  className={`w-full flex items-start gap-3 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    uploadExpectedChoice === 'upload'
                      ? 'bg-amber-500/10 border-amber-400 text-white'
                      : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 text-slate-300'
                  }`}
                >
                  <div
                    className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      uploadExpectedChoice === 'upload'
                        ? 'border-amber-400 bg-amber-400/20'
                        : 'border-slate-600'
                    }`}
                  >
                    {uploadExpectedChoice === 'upload' && (
                      <div className="w-2 h-2 rounded-full bg-amber-400" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>Upload expected quantities manually</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                      Opens the Quantity Upload tool (.dbf / .xls / CSV) and then launches the scanner.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setUploadExpectedChoice('keep');
                  }}
                  className={`w-full flex items-start gap-3 p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    uploadExpectedChoice === 'keep'
                      ? 'bg-amber-500/10 border-amber-400 text-white'
                      : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 text-slate-300'
                  }`}
                >
                  <div
                    className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      uploadExpectedChoice === 'keep'
                        ? 'border-amber-400 bg-amber-400/20'
                        : 'border-slate-600'
                    }`}
                  >
                    {uploadExpectedChoice === 'keep' && (
                      <div className="w-2 h-2 rounded-full bg-amber-400" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                      <Database className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>Keep existing expected quantities</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                      Retains current catalog expected quantities and goes straight to the scanner.
                    </p>
                  </div>
                </button>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setIsNewCountModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs transition-colors cursor-pointer shadow-md shadow-amber-500/20"
              >
                {uploadExpectedChoice === 'dbf_sync'
                  ? 'Sync DBF & Start Count'
                  : uploadExpectedChoice === 'upload'
                  ? 'Upload Expected Qty & Start'
                  : 'Start Count'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Count Confirmation Modal */}
      {sessionToDelete && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <div className="my-auto mx-auto w-full max-w-sm max-h-[calc(100dvh-1.5rem)] overflow-y-auto bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-2.5 text-rose-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h3 className="text-base font-bold text-white">Delete Count?</h3>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Are you sure you want to delete{' '}
              <strong className="text-white">&ldquo;{sessionToDelete.name}&rdquo;</strong>? This
              count session and its recorded quantities will be removed. Your saved product
              catalog will remain intact.
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setSessionToDelete(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteSession}
                className="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs transition-colors cursor-pointer shadow-md shadow-rose-500/20"
              >
                Delete Count
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Counted Items Inspector Modal */}
      {inspectingSession && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4"
          onClick={() => {
            setInspectingSessionId(null);
            setInspectSearchQuery('');
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="my-auto mx-auto w-full max-w-3xl max-h-[calc(100dvh-1.5rem)] flex flex-col bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
          >
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-800 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base sm:text-lg font-extrabold text-white truncate">
                    {inspectingSession.name}
                  </h3>
                  <span className="text-xs font-mono text-slate-400">
                    &bull; {isSessionFinalized(inspectingSession) ? 'Past Count (Finalized)' : 'In Progress'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5 font-mono">
                  {inspectingSession.counterName ? (
                    <>
                      Counter: <strong className="text-emerald-400">{inspectingSession.counterName}</strong> &bull;{' '}
                    </>
                  ) : null}
                  {new Date(
                    inspectingSession.postedAt ||
                      inspectingSession.updatedAt ||
                      inspectingSession.createdAt
                  ).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setInspectingSessionId(null);
                  setInspectSearchQuery('');
                }}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                title="Close items list"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Summary Strip & Search */}
            {(() => {
              const sourceItems =
                isSessionFinalized(inspectingSession) &&
                inspectingSession.postedItems &&
                inspectingSession.postedItems.length > 0
                  ? inspectingSession.postedItems
                  : inspectingSession.items;
              const allCounted = sourceItems.filter(
                (i) => i.countedQty > 0 || Boolean(i.lastScannedAt)
              );
              const totalCountedUnits = allCounted.reduce((acc, i) => acc + i.countedQty, 0);
              const varianceCount = allCounted.filter(
                (i) => i.countedQty !== i.expectedQty
              ).length;
              const locRollupSummary = buildCountedLocationRollups(allCounted);

              return (
                <div className="px-4 sm:px-5 py-3 bg-slate-950/70 border-b border-slate-800 space-y-3 shrink-0">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="bg-slate-900 border border-slate-800 rounded-xl p-2">
                      <span className="text-[10px] font-mono uppercase text-slate-400 block">
                        Items Counted
                      </span>
                      <span className="text-sm sm:text-base font-mono font-extrabold text-emerald-400 tabular-nums">
                        {allCounted.length}
                      </span>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded-xl p-2">
                      <span className="text-[10px] font-mono uppercase text-slate-400 block">
                        Grand Total Units
                      </span>
                      <span className="text-sm sm:text-base font-mono font-extrabold text-amber-400 tabular-nums">
                        {totalCountedUnits}
                      </span>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded-xl p-2">
                      <span className="text-[10px] font-mono uppercase text-slate-400 block">
                        Variances
                      </span>
                      <span
                        className={`text-sm sm:text-base font-mono font-extrabold tabular-nums ${
                          varianceCount > 0 ? 'text-rose-400' : 'text-slate-300'
                        }`}
                      >
                        {varianceCount}
                      </span>
                    </div>
                  </div>

                  {locRollupSummary.rollups.length > 0 && (
                    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-slate-400">
                        <span>Counted Totals by Location</span>
                        <span className="text-amber-400 font-bold">
                          Grand Total: {locRollupSummary.grandTotal.countedUnits} units
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {locRollupSummary.rollups.map((locGroup) => (
                          <span
                            key={locGroup.location}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300"
                          >
                            <MapPin className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                            <span>{locGroup.location}:</span>
                            <strong className="text-emerald-400">{locGroup.countedUnits}</strong>
                          </span>
                        ))}
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/40 text-[11px] font-mono font-bold text-amber-300">
                          <span>Grand Total:</span>
                          <strong>{locRollupSummary.grandTotal.countedUnits}</strong>
                        </span>
                      </div>
                    </div>
                  )}

                  {allCounted.length > 0 && (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={inspectSearchQuery}
                          onChange={(e) => setInspectSearchQuery(e.target.value)}
                          placeholder="Filter counted items by name, SKU, or location..."
                          className="w-full pl-9 pr-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
                        />
                      </div>
                      <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 p-1 rounded-xl shrink-0">
                        {(['ALL', 'A', 'B', 'C'] as const).map((tier) => (
                          <button
                            key={tier}
                            type="button"
                            onClick={() => setInspectAbcFilter(tier)}
                            className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold cursor-pointer transition-colors ${
                              inspectAbcFilter === tier
                                ? 'bg-amber-500 text-slate-950'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {tier === 'ALL' ? 'All Tiers' : `Class ${tier}`}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Scrollable Counted Items Table / List */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              {inspectedCountedItems.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <ListChecks className="w-8 h-8 text-slate-600 mx-auto" />
                  <p className="text-sm font-bold text-slate-300">
                    {inspectSearchQuery.trim()
                      ? 'No Matching Counted Items'
                      : 'No Items Counted Yet'}
                  </p>
                  <p className="text-xs text-slate-500 max-w-xs mx-auto">
                    {inspectSearchQuery.trim()
                      ? `No counted items match "${inspectSearchQuery}".`
                      : 'Items will appear here once they have been scanned or counted in this session.'}
                  </p>
                </div>
              ) : (
                <div className="border border-slate-800 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-950 border-b border-slate-800 text-[11px] font-mono uppercase text-slate-400">
                          <th className="py-2.5 px-3 font-bold">Product Name</th>
                          <th className="py-2.5 px-3 font-bold">SKU</th>
                          <th className="py-2.5 px-3 font-bold">Counted Location(s)</th>
                          <th className="py-2.5 px-3 font-bold text-right">Expected</th>
                          <th className="py-2.5 px-3 font-bold text-right">Counted</th>
                          <th className="py-2.5 px-3 font-bold text-right">Variance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 text-xs">
                        {inspectedCountedItems.map((item) => {
                          const variance = item.countedQty - item.expectedQty;
                          const locEntries = getItemCountedLocationEntries(item);

                          return (
                            <tr
                              key={item.id}
                              className="bg-slate-900/60 hover:bg-slate-800/60 transition-colors"
                            >
                              <td
                                className="py-2.5 px-3 font-semibold text-white max-w-[200px] sm:max-w-xs"
                                title={item.name}
                              >
                                <div className="leading-snug line-clamp-2 break-words [overflow-wrap:anywhere]">
                                  {item.name}
                                </div>
                                {item.category && (
                                  <div className="text-[10px] font-normal text-slate-400 mt-0.5">
                                    {item.category}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-slate-300 whitespace-nowrap">
                                <span>{item.sku}</span>
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[11px]">
                                <div className="flex flex-col items-start gap-1">
                                  {locEntries.map((entry) => (
                                    <div
                                      key={entry.location}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-emerald-300"
                                    >
                                      <span>{entry.location}:</span>
                                      <strong className="text-white">{entry.qty}</strong>
                                    </div>
                                  ))}
                                  <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-bold">
                                    <span>Grand Total:</span>
                                    <strong>{item.countedQty}</strong>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2.5 px-3 font-mono text-right text-slate-300 tabular-nums whitespace-nowrap">
                                {item.expectedQty}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-bold text-right text-amber-400 tabular-nums whitespace-nowrap">
                                {item.countedQty}
                              </td>
                              <td
                                className={`py-2.5 px-3 font-mono font-bold text-right tabular-nums whitespace-nowrap ${
                                  variance > 0
                                    ? 'text-emerald-400'
                                    : variance < 0
                                    ? 'text-rose-400'
                                    : 'text-slate-400'
                                }`}
                              >
                                {variance > 0 ? `+${variance}` : variance}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="bg-slate-950 border-t border-slate-800 text-xs font-mono font-bold">
                        {(() => {
                          const totExp = inspectedCountedItems.reduce(
                            (acc, i) => acc + i.expectedQty,
                            0
                          );
                          const totCnt = inspectedCountedItems.reduce(
                            (acc, i) => acc + i.countedQty,
                            0
                          );
                          const totVar = totCnt - totExp;
                          return (
                            <tr>
                              <td colSpan={3} className="py-2.5 px-3 text-amber-400 uppercase">
                                Grand Total ({inspectedCountedItems.length}{' '}
                                {inspectedCountedItems.length === 1 ? 'Item' : 'Items'})
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-200 tabular-nums">
                                {totExp}
                              </td>
                              <td className="py-2.5 px-3 text-right text-amber-400 tabular-nums">
                                {totCnt}
                              </td>
                              <td
                                className={`py-2.5 px-3 text-right tabular-nums ${
                                  totVar > 0
                                    ? 'text-emerald-400'
                                    : totVar < 0
                                    ? 'text-rose-400'
                                    : 'text-slate-400'
                                }`}
                              >
                                {totVar > 0 ? `+${totVar}` : totVar}
                              </td>
                            </tr>
                          );
                        })()}
                      </tfoot>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-3.5 sm:px-5 border-t border-slate-800 bg-slate-950/80 flex items-center justify-between gap-3 shrink-0">
              <span className="text-xs font-mono text-slate-400">
                Showing {inspectedCountedItems.length} counted item
                {inspectedCountedItems.length === 1 ? '' : 's'}
              </span>
              <div className="flex items-stretch gap-2 shrink-0">
                {!isSessionFinalized(inspectingSession) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = inspectingSession;
                      setInspectingSessionId(null);
                      setInspectSearchQuery('');
                      handleResumeCount(target);
                    }}
                    className="min-h-[38px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap self-stretch transition-colors cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                    <span>Resume Count</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    setInspectingSessionId(null);
                    setInspectSearchQuery('');
                  }}
                  className="min-h-[38px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs flex items-center justify-center whitespace-nowrap self-stretch transition-colors cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );

  // ============================================================================
  // STAGE 1: COUNT HUB VIEW (2x2 Grid: Top: New Count, Resume Count | Bottom: Past Counts, Export Counts)
  // ============================================================================
  if (viewMode === 'hub') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between select-none">
        {/* Standardized Top Bar */}
        <AppTopBar
          title="Count Inventory"
          companyLogo={companyLogo}
          onBack={onBackToMain}
        />

        {/* Main Content: 2x2 Button Grid aligned identically to top 4 buttons on Main Screen */}
        <main
          className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 py-6 w-full max-w-md mx-auto"
          style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}
        >
          <div className="grid grid-cols-2 grid-rows-3 gap-3.5 sm:gap-4 w-full max-w-[360px] sm:max-w-[400px]">
            {/* Top-Left: New Count */}
            <button
              type="button"
              onClick={handleOpenNewCountPrompt}
              className="group aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <Plus className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
              <span>New Count</span>
            </button>

            {/* Top-Right: Resume Count */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setViewMode('resume');
              }}
              className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <Play className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-400 fill-current shrink-0 group-hover:scale-110 transition-transform" />
              <span>Resume Count</span>
              <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                {activeSessions.length} active
              </span>
            </button>

            {/* Bottom-Left: Past Counts */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setViewMode('past');
              }}
              className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <History className="w-7 h-7 sm:w-8 sm:h-8 text-cyan-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
              <span>Past Counts</span>
              <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                {pastSessions.length} finalized
              </span>
            </button>

            {/* Bottom-Right: Export Counts */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setViewMode('export');
              }}
              className="group relative aspect-square w-full p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-sky-300/50 hover:border-sky-300 shadow-[inset_0_1px_0_0_rgba(186,230,253,0.22),0_10px_15px_-3px_rgba(9,30,66,0.35)] font-extrabold text-base sm:text-lg leading-tight tracking-tight flex flex-col items-center justify-center text-center gap-2.5 transition-all cursor-pointer"
            >
              <Download className="w-7 h-7 sm:w-8 sm:h-8 text-sky-400 stroke-[2.25] shrink-0 group-hover:scale-110 transition-transform" />
              <span>Export Counts</span>
              <span className="absolute bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-mono text-[10px] sm:text-[11px] font-extrabold">
                CSV · PDF
              </span>
            </button>

            {/* Row 3 invisible spacers to match MainScreen 3-row vertical alignment */}
            <div aria-hidden="true" className="aspect-square w-full pointer-events-none invisible" />
            <div aria-hidden="true" className="aspect-square w-full pointer-events-none invisible" />
          </div>
        </main>

        {renderSharedModals()}
      </div>
    );
  }

  // ============================================================================
  // STAGE 2: RESUME COUNT VIEW (Active Counts in Progress)
  // ============================================================================
  if (viewMode === 'resume') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col select-none">
        {/* Standardized Top Bar */}
        <AppTopBar
          title="Resume Count"
          companyLogo={companyLogo}
          onBack={() => setViewMode('hub')}
        />

        {/* Main Content */}
        <main
          className="flex-1 w-full max-w-xl mx-auto px-4 sm:px-6 pt-5 space-y-4"
          style={{ paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))' }}
        >
          {/* Header Summary & Fast Search */}
          <div className="flex items-center justify-between px-1">
            <div>
              <h2 className="text-base font-extrabold text-white">Counts in Progress</h2>
              <p className="text-xs text-slate-400">
                Select an active count to continue scanning or inspect counted items.
              </p>
            </div>
            <span className="text-xs font-mono font-bold text-emerald-400">
              {activeSessions.length} active
            </span>
          </div>

          {/* Search bar when multiple sessions exist */}
          {activeSessions.length > 2 && (
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={resumeSearchQuery}
                onChange={(e) => setResumeSearchQuery(e.target.value)}
                placeholder="Search active counts by name..."
                className="w-full pl-9 pr-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>
          )}

          {/* Counts in Progress List */}
          {filteredResumeSessions.length === 0 ? (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-8 text-center space-y-3">
              <Clock className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-slate-300">
                {activeSessions.length === 0
                  ? 'No Active Counts in Progress'
                  : 'No Matching Counts Found'}
              </p>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                {activeSessions.length === 0
                  ? 'Tap "Start New Count" to create a new inventory count with the current date and time.'
                  : `No active counts match "${resumeSearchQuery}". Try clearing the search filter.`}
              </p>
              {activeSessions.length === 0 && (
                <button
                  type="button"
                  onClick={handleOpenNewCountPrompt}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md shadow-amber-500/20 cursor-pointer"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Start New Count</span>
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredResumeSessions.map((countSession) => {
                const totalSkus = countSession.items.length;
                const countedSkus = countSession.items.filter(
                  (i) => i.countedQty > 0 || (i.countedQty === 0 && i.lastScannedAt)
                ).length;
                const totalUnits = countSession.items.reduce(
                  (acc, i) => acc + i.countedQty,
                  0
                );
                const progressPct =
                  totalSkus > 0 ? Math.round((countedSkus / totalSkus) * 100) : 0;
                const updatedDate = new Date(
                  countSession.updatedAt || countSession.createdAt
                ).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                });

                const isCurrentActive = countSession.id === session.id;

                return (
                  <div
                    key={countSession.id}
                    onClick={() => handleResumeCount(countSession)}
                    className={`bg-slate-900 hover:bg-slate-800/80 border rounded-2xl p-4 space-y-3 transition-all cursor-pointer overflow-hidden ${
                      isCurrentActive
                        ? 'border-amber-500/50 shadow-md shadow-amber-500/5'
                        : 'border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm sm:text-base text-white truncate">
                            {countSession.name}
                          </span>
                          {isCurrentActive && (
                            <span className="text-xs font-mono font-bold text-indigo-300">
                              &bull; Active
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 font-mono">
                          <span>
                            {countedSkus} / {totalSkus} SKUs
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span className="text-amber-400 font-semibold">
                            {totalUnits} units
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span className="text-slate-500">{updatedDate}</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          soundFx.playKeyClick();
                          setSessionToDelete(countSession);
                        }}
                        title={`Delete count "${countSession.name}"`}
                        className="p-2 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700/80 hover:border-rose-500/40 transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Progress Bar */}
                    <div className="w-full bg-slate-950 rounded-full h-1.5 overflow-hidden">
                      <div
                        className="bg-amber-400 h-full rounded-full transition-all duration-300"
                        style={{ width: `${Math.min(100, progressPct)}%` }}
                      />
                    </div>

                    {/* Action Buttons Row */}
                    <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          soundFx.playKeyClick();
                          setInspectingSessionId(countSession.id);
                          setInspectSearchQuery('');
                        }}
                        className="flex-1 min-w-[130px] px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 border border-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                        title="View list of items counted in this session"
                      >
                        <ListChecks className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span className="truncate">Items Counted ({countedSkus})</span>
                      </button>

                      {onOpenFinalizeCounts && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            soundFx.playKeyClick();
                            onSelectSession(countSession.id);
                            onOpenFinalizeCounts();
                          }}
                          className="flex-1 min-w-[100px] px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 active:scale-95 text-emerald-300 border border-emerald-500/30 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                          title="Finalize count and move to Past Counts"
                        >
                          <CheckCheck className="w-3.5 h-3.5 shrink-0" />
                          <span>Finalize</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleResumeCount(countSession);
                        }}
                        className="flex-1 min-w-[100px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm"
                      >
                        <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                        <span>Resume</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </main>

        {renderSharedModals()}
      </div>
    );
  }

  // ============================================================================
  // STAGE 2B: PAST COUNTS VIEW (Finalized / Completed Counts)
  // ============================================================================
  if (viewMode === 'past') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col select-none">
        {/* Standardized Top Bar */}
        <AppTopBar
          title="Past Counts"
          companyLogo={companyLogo}
          onBack={() => setViewMode('hub')}
        />

        {/* Main Content */}
        <main
          className="flex-1 w-full max-w-xl mx-auto px-4 sm:px-6 pt-5 space-y-4"
          style={{ paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))' }}
        >
          {/* Header Summary & Search */}
          <div className="flex items-center justify-between px-1">
            <div>
              <h2 className="text-base font-extrabold text-white">Completed &amp; Finalized Counts</h2>
              <p className="text-xs text-slate-400">
                Review past inventory count sessions and view the items counted.
              </p>
            </div>
            <span className="text-xs font-mono font-bold text-sky-400">
              {pastSessions.length} finalized
            </span>
          </div>

          {pastSessions.length > 2 && (
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={pastSearchQuery}
                onChange={(e) => setPastSearchQuery(e.target.value)}
                placeholder="Search past counts by name..."
                className="w-full pl-9 pr-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>
          )}

          {filteredPastSessions.length === 0 ? (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-8 text-center space-y-3">
              <History className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-slate-300">
                {pastSessions.length === 0
                  ? 'No Past Counts Yet'
                  : 'No Matching Past Counts Found'}
              </p>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                {pastSessions.length === 0
                  ? 'Once you finalize an active count session, it will be saved here for historical review.'
                  : `No past counts match "${pastSearchQuery}". Try clearing the search filter.`}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPastSessions.map((countSession) => {
                const reportItems =
                  countSession.postedItems && countSession.postedItems.length > 0
                    ? countSession.postedItems
                    : countSession.items;
                const totalSkus = reportItems.length;
                const countedSkus = reportItems.filter(
                  (i) => i.countedQty > 0 || Boolean(i.lastScannedAt)
                ).length;
                const totalUnits = reportItems.reduce((acc, i) => acc + i.countedQty, 0);
                const discrepancies = reportItems.filter(
                  (i) => i.countedQty !== i.expectedQty
                ).length;
                const postedDate = new Date(
                  countSession.postedAt || countSession.updatedAt || countSession.createdAt
                ).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                });

                return (
                  <div
                    key={countSession.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 shadow-md overflow-hidden"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm sm:text-base text-white truncate">
                            {countSession.name}
                          </span>
                          <span className="text-xs font-mono font-bold text-emerald-400">
                            &bull; Posted
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 font-mono">
                          {countSession.counterName && (
                            <>
                              <span className="text-emerald-400 font-semibold">
                                Counter: {countSession.counterName}
                              </span>
                              <span aria-hidden="true" className="text-slate-600">
                                &bull;
                              </span>
                            </>
                          )}
                          <span>
                            {countedSkus} / {totalSkus} SKUs
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span className="text-amber-400 font-semibold">
                            {totalUnits} units
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span
                            className={
                              discrepancies > 0 ? 'text-rose-400 font-bold' : 'text-emerald-400'
                            }
                          >
                            {discrepancies} variances
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span className="text-slate-500">{postedDate}</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setSessionToDelete(countSession);
                        }}
                        title={`Delete count "${countSession.name}"`}
                        className="p-2 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700/80 hover:border-rose-500/40 transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="pt-2 border-t border-slate-800/80 flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setInspectingSessionId(countSession.id);
                          setInspectSearchQuery('');
                        }}
                        className="w-full sm:w-auto px-3.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 active:scale-95 text-sky-300 border border-sky-500/30 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                        title="View list of items counted in this session"
                      >
                        <ListChecks className="w-3.5 h-3.5 shrink-0" />
                        <span>Items Counted ({countedSkus})</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </main>

        {renderSharedModals()}
      </div>
    );
  }

  // ============================================================================
  // STAGE 3: EXPORT COUNTS VIEW (List inventories with CSV, Excel & PDF)
  // ============================================================================
  if (viewMode === 'export') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col select-none">
        {/* Standardized Top Bar */}
        <AppTopBar
          title="Export Counts"
          companyLogo={companyLogo}
          onBack={() => setViewMode('hub')}
        />

        {/* Floating Download Toast Alert */}
        {exportToast && (
          <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 bg-emerald-500 text-slate-950 px-4 py-2.5 rounded-xl font-black text-xs shadow-2xl flex items-center gap-2 border border-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate max-w-xs">{exportToast.message}</span>
          </div>
        )}

        {/* Main Content */}
        <main
          className="flex-1 w-full max-w-xl mx-auto px-4 sm:px-6 pt-5 space-y-4"
          style={{ paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))' }}
        >
          {/* Header Explanation */}
          <div className="space-y-1">
            <h2 className="text-base font-extrabold text-white">Export Inventory Counts</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Choose the export scope below, then tap CSV, Excel, or PDF to directly download the count audit.
            </p>
          </div>

          {/* Scope Selector Card */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 shadow-md">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-400">
                Items to Include
              </span>
              <span className="text-[11px] font-mono text-amber-400 font-bold">
                {exportScope === 'full_audit'
                  ? 'All Catalog Items'
                  : exportScope === 'counted_only'
                  ? 'Counted Items Only'
                  : 'Variances Only'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setExportScope('full_audit');
                }}
                className={`py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                  exportScope === 'full_audit'
                    ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                    : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800'
                }`}
              >
                <span>All Items</span>
                <span
                  className={`text-[10px] font-normal ${
                    exportScope === 'full_audit' ? 'text-slate-900/80' : 'text-slate-500'
                  }`}
                >
                  Full audit
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setExportScope('counted_only');
                }}
                className={`py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                  exportScope === 'counted_only'
                    ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                    : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800'
                }`}
              >
                <span>Counted Only</span>
                <span
                  className={`text-[10px] font-normal ${
                    exportScope === 'counted_only' ? 'text-slate-900/80' : 'text-slate-500'
                  }`}
                >
                  Scanned items
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setExportScope('discrepancies');
                }}
                className={`py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                  exportScope === 'discrepancies'
                    ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                    : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800'
                }`}
              >
                <span>Variances</span>
                <span
                  className={`text-[10px] font-normal ${
                    exportScope === 'discrepancies' ? 'text-slate-900/80' : 'text-slate-500'
                  }`}
                >
                  Over / under
                </span>
              </button>
            </div>

            <p className="text-[11px] text-slate-400 italic">
              {exportScope === 'full_audit'
                ? 'Includes all items in the inventory catalog with expected, counted, and variance columns.'
                : exportScope === 'counted_only'
                ? 'Includes only items that have been scanned or manually counted in this session.'
                : 'Includes only items where the counted quantity differs from the expected quantity.'}
            </p>
          </div>

          {/* Search bar when multiple sessions exist */}
          {allSessions.length > 2 && (
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={exportSearchQuery}
                onChange={(e) => setExportSearchQuery(e.target.value)}
                placeholder="Search inventories to export..."
                className="w-full pl-9 pr-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>
          )}

          {/* List of Inventories */}
          {filteredExportSessions.length === 0 ? (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-8 text-center space-y-3">
              <Clock className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-slate-300">
                {allSessions.length === 0 ? 'No Inventories to Export' : 'No Matching Inventories'}
              </p>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                {allSessions.length === 0
                  ? 'Start a count session first to generate inventory data for export.'
                  : `No inventories match "${exportSearchQuery}". Try clearing the search filter.`}
              </p>
              {allSessions.length === 0 && (
                <button
                  type="button"
                  onClick={handleOpenNewCountPrompt}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md shadow-amber-500/20 cursor-pointer"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Start New Count</span>
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredExportSessions.map((countSession) => {
                const isPosted = isSessionFinalized(countSession);
                const reportItems =
                  isPosted && countSession.postedItems && countSession.postedItems.length > 0
                    ? countSession.postedItems
                    : countSession.items;
                const totalSkus = reportItems.length;
                const countedSkus = reportItems.filter(
                  (i) => i.countedQty > 0 || (i.countedQty === 0 && i.lastScannedAt)
                ).length;
                const totalUnits = reportItems.reduce(
                  (acc, i) => acc + i.countedQty,
                  0
                );
                const discrepancies = reportItems.filter(
                  (i) => i.countedQty !== i.expectedQty
                ).length;

                const scopedItemCount =
                  exportScope === 'discrepancies'
                    ? discrepancies
                    : exportScope === 'counted_only'
                    ? countedSkus
                    : totalSkus;

                const updatedDate = new Date(
                  countSession.updatedAt || countSession.createdAt
                ).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                });

                return (
                  <div
                    key={countSession.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 shadow-md"
                  >
                    {/* Inventory Name and Date */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm sm:text-base text-white truncate">
                            {countSession.name}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-extrabold uppercase border ${
                              isPosted
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            }`}
                          >
                            {isPosted ? 'Posted' : 'Not Posted'}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-slate-800 text-slate-300 border border-slate-700">
                            {scopedItemCount} items to export
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 font-mono">
                          <span>
                            {countedSkus} / {totalSkus} SKUs
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span className="text-amber-400 font-semibold">
                            {totalUnits} units
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span
                            className={
                              discrepancies > 0 ? 'text-rose-400 font-bold' : 'text-emerald-400'
                            }
                          >
                            {discrepancies} variances
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            &bull;
                          </span>
                          <span className="text-slate-500">{updatedDate}</span>
                        </div>
                      </div>
                    </div>

                    {/* Export Action Buttons (CSV, Excel, PDF) */}
                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800">
                      {/* CSV Button */}
                      <button
                        type="button"
                        onClick={() => handleExportCount(countSession, 'csv')}
                        className="py-2.5 px-3 rounded-xl bg-slate-950 hover:bg-slate-800 active:scale-95 text-slate-200 border border-slate-800 hover:border-blue-500/40 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm group"
                        title="Download CSV spreadsheet"
                      >
                        <FileText className="w-3.5 h-3.5 text-blue-400 group-hover:scale-110 transition-transform" />
                        <span>CSV (.csv)</span>
                      </button>

                      {/* Excel Button */}
                      <button
                        type="button"
                        onClick={() => handleExportCount(countSession, 'excel')}
                        className="py-2.5 px-3 rounded-xl bg-slate-950 hover:bg-slate-800 active:scale-95 text-slate-200 border border-slate-800 hover:border-emerald-500/40 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm group"
                        title="Download formatted Excel (.xlsx) workbook"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 group-hover:scale-110 transition-transform" />
                        <span>Excel (.xlsx)</span>
                      </button>

                      {/* PDF Button */}
                      <button
                        type="button"
                        onClick={() => handleExportCount(countSession, 'pdf')}
                        className="py-2.5 px-3 rounded-xl bg-slate-950 hover:bg-slate-800 active:scale-95 text-slate-200 border border-slate-800 hover:border-rose-500/40 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm group"
                        title="Download printable PDF audit report"
                      >
                        <Download className="w-3.5 h-3.5 text-rose-400 group-hover:scale-110 transition-transform" />
                        <span>PDF (.pdf)</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </main>

        {renderSharedModals()}
      </div>
    );
  }

  // ============================================================================
  // STAGE 2: ACTIVE SCANNER & NUMBER PAD VIEW
  // ============================================================================
  return (
    <div className="h-[100dvh] max-h-[100dvh] w-full bg-slate-950 text-slate-100 flex flex-col overflow-hidden select-none">
      {/* 1. Standardized Top Bar */}
      <AppTopBar
        title={session.name}
        companyLogo={companyLogo}
        onBack={() => {
          soundFx.playKeyClick();
          setViewMode('hub');
        }}
        rightAction={
          <button
            type="button"
            onClick={handleToggleFlashlight}
            disabled={isFlashlightLoading}
            aria-pressed={isFlashlightOn}
            aria-label={isFlashlightOn ? 'Turn Flashlight Off' : 'Turn Flashlight On'}
            title={
              isFlashlightOn
                ? 'Flashlight is ON — tap to turn off'
                : 'Turn on flashlight for counting in dark areas'
            }
            className={`min-h-[40px] px-3 py-2 rounded-xl font-extrabold text-xs flex items-center gap-1.5 transition-all cursor-pointer border whitespace-nowrap shrink-0 ${
              isFlashlightOn
                ? 'bg-amber-400 hover:bg-amber-300 text-slate-950 border-amber-200 shadow-lg shadow-amber-400/30 ring-2 ring-amber-300/50'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-600/80 hover:border-amber-400/50 shadow-sm'
            } active:scale-95 disabled:opacity-60`}
          >
            <Flashlight
              className={`w-4 h-4 shrink-0 ${
                isFlashlightOn ? 'text-slate-950 fill-slate-950/20' : 'text-amber-400'
              }`}
            />
            <span>{isFlashlightOn ? 'Light On' : 'Light'}</span>
          </button>
        }
      />

      <div className="flex-1 min-h-0 flex flex-col justify-start gap-1.5 sm:gap-2 w-full max-w-xl mx-auto px-2.5 sm:px-3 pb-2 sm:pb-3 overflow-hidden">
        {flashlightNotice && (
          <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
            <div className="flex items-center justify-between gap-2.5 px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-amber-500/50 shadow-2xl shadow-black/80 backdrop-blur-md text-amber-200 text-xs font-bold">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="leading-snug">{flashlightNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setFlashlightNotice(null)}
                className="text-amber-300 hover:text-white p-0.5 cursor-pointer shrink-0"
                aria-label="Dismiss notice"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        {shelfReplenishBanner && (
          <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
            <div className="flex items-center justify-between gap-2.5 px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 shadow-2xl shadow-black/80 backdrop-blur-md text-emerald-200 text-xs font-bold">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="leading-snug">{shelfReplenishBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setShelfReplenishBanner(null)}
                className="text-emerald-300 hover:text-white p-0.5 cursor-pointer shrink-0"
                aria-label="Dismiss replenishment notice"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        {/* Compact Small-Font Active Location Indicator Line (Detected via Barcode Scan) */}
        <div
          className={`mt-1 shrink-0 flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg border text-[11px] transition-colors duration-200 ${
            locationScanHighlight
              ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
              : effectiveTargetLocation && isTargetLocationSalesFloor
              ? 'bg-slate-900/90 border-emerald-500/30 text-emerald-300'
              : activeScanLocation
              ? 'bg-slate-900/90 border-sky-500/30 text-slate-200'
              : 'bg-slate-900/60 border-slate-800/80 text-slate-400'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            <MapPin
              className={`w-3.5 h-3.5 shrink-0 ${
                effectiveTargetLocation && isTargetLocationSalesFloor
                  ? 'text-emerald-400'
                  : effectiveTargetLocation
                  ? 'text-sky-400'
                  : 'text-slate-500'
              }`}
              aria-label="Active location"
            />
            {effectiveTargetLocation ? (
              <strong
                className={`font-mono font-bold truncate ${
                  isTargetLocationSalesFloor ? 'text-emerald-400' : 'text-sky-300'
                }`}
              >
                {effectiveTargetLocation}
              </strong>
            ) : null}
          </div>

          {activeScanLocation && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  handleSetActiveLocation('');
                }}
                className="text-[10px] font-mono text-slate-400 hover:text-white px-1.5 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 cursor-pointer shrink-0 flex items-center gap-0.5"
                title="Clear active location"
              >
                <X className="w-2.5 h-2.5" />
                <span>Clear</span>
              </button>
            </div>
          )}
        </div>

        {/* 2. Sticky Barcode & Search Entry Field */}
        <div className="relative z-30 bg-slate-950/95 backdrop-blur-md pb-0.5 shrink-0">
          <form onSubmit={handleBarcodeSubmit} className="relative flex items-center gap-1.5">
            <div className="relative flex-1">
              <Scan className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-amber-400" />
              <input
                ref={barcodeInputRef}
                data-scanner-input="true"
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder={
                  activeScanLocation
                    ? `Scan item or location (Active: ${activeScanLocation})...`
                    : 'Scan item or location barcode, or search SKU...'
                }
                className="w-full pl-9 pr-8 py-2.5 bg-slate-900 border border-slate-700/80 rounded-xl text-base sm:text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400"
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
              inputRef={barcodeInputRef}
              label="Count Scanner / Search"
              placeholder="Scan barcode or type SKU / Product Name..."
            />
          </form>

          {/* Live Matching Suggestions while typing with virtual keyboard */}
          {scanInput.trim().length > 0 && searchSuggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1 z-40 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden divide-y divide-slate-800/80 max-h-72 sm:max-h-80 overflow-y-auto">
              {searchSuggestions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    soundFx.playScanSuccess();
                    setActiveItem(item);
                    setScanInput('');
                    barcodeInputRef.current?.blur();
                    closeKeyboard();
                    triggerHighlight('scanned');
                  }}
                  className="w-full px-3 py-2 text-left hover:bg-slate-800/90 active:bg-slate-800 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-xs font-bold text-amber-400 truncate">
                        {item.sku}
                      </span>
                      {item.vendorSku && (
                        <span className="font-mono text-[10px] text-slate-400 truncate">
                          ({item.vendorSku})
                        </span>
                      )}
                    </div>
                    <p
                      className="text-xs font-semibold text-white line-clamp-2 break-words [overflow-wrap:anywhere] leading-snug"
                      title={item.name}
                    >
                      {toTitleCase(item.name)}
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-slate-300 bg-slate-950 px-2 py-0.5 rounded-lg border border-slate-800 shrink-0">
                    Qty: <strong className="text-white">{item.countedQty}</strong>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 3. Scanned Item Barcode & Name (Counted box level with yellow barcode badge) */}
        <div
          className={`p-2.5 sm:p-3 rounded-2xl shrink-0 shadow-md transition-colors duration-200 border overflow-hidden ${
            confirmHighlight?.type === 'saved'
              ? 'bg-emerald-950/25 border-emerald-500/70'
              : confirmHighlight?.type === 'scanned'
              ? 'bg-slate-900 border-amber-400/70'
              : 'bg-slate-900/90 border-slate-800'
          }`}
        >
          {activeItem ? (
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-2 min-w-0 flex-1 flex-wrap">
                  <span className="font-mono text-sm font-extrabold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-lg tracking-wide shrink-0 inline-flex items-center">
                    {activeItem.sku}
                  </span>
                  {activeItem.size && (
                    <span className="font-mono text-xs font-bold text-sky-300 bg-slate-950/80 border border-slate-700/80 px-2 py-1 rounded-lg truncate">
                      {activeItem.size}
                    </span>
                  )}
                </div>
              </div>

              <h2
                className="text-base sm:text-lg font-bold text-white leading-tight line-clamp-2 break-words [overflow-wrap:anywhere]"
                title={activeItem.name}
              >
                {toTitleCase(activeItem.name)}
              </h2>

              {caseScanBanner && (
                <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.75rem)] max-w-lg pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
                  <div className="px-4 py-3.5 rounded-2xl bg-slate-900/95 border border-emerald-500/50 shadow-2xl shadow-black/80 backdrop-blur-md text-xs font-mono font-bold text-emerald-200 flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="leading-snug">{caseScanBanner}</span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="py-2 text-center text-slate-400 text-xs">
              Scan a product barcode or enter SKU above to begin counting
            </div>
          )}
        </div>

      {/* 4. Number Pad (Fills Remaining Viewport Without Scrolling) */}
      <div className="flex-1 min-h-0 flex flex-col">
        <NumberPad
          currentCount={activeItem?.countedQty || 0}
          expectedCount={activeItem?.expectedQty || 0}
          itemName={toTitleCase(activeItem?.name)}
          itemSku={activeItem?.sku}
          scanResetKey={confirmHighlight?.id}
          disabled={!activeItem}
          onConfirm={handleKeypadConfirm}
          onBarcodeDetected={handleProcessBarcode}
        />
      </div>

      {/* Unknown Barcode Quick Add / Link Modal */}
      {unknownBarcodePrompt && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <div className="my-auto mx-auto w-full max-w-md max-h-[calc(100dvh-1.5rem)] overflow-y-auto bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 text-amber-400">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h3 className="text-base font-bold text-white">Uncatalogued Barcode</h3>
              </div>
              <button
                type="button"
                onClick={() => setUnknownBarcodePrompt(null)}
                className="w-7 h-7 rounded-lg bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-300 mb-3">
              Barcode{' '}
              <strong className="font-mono text-amber-400">{unknownBarcodePrompt.barcode}</strong>{' '}
              is not recognized yet. Link it to an existing product or create a new item:
            </p>

            {/* Mode Switch Tabs */}
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-950 border border-slate-800 rounded-xl mb-4">
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setUnknownPromptMode('link');
                }}
                className={`py-2 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer ${
                  unknownPromptMode === 'link'
                    ? 'bg-amber-500 text-slate-950 shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Link2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Link Item</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setUnknownPromptMode('create');
                }}
                className={`py-2 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer ${
                  unknownPromptMode === 'create'
                    ? 'bg-amber-500 text-slate-950 shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">New Product</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setUnknownPromptMode('location');
                }}
                className={`py-2 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer ${
                  unknownPromptMode === 'location'
                    ? 'bg-emerald-500 text-slate-950 shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Set Location</span>
              </button>
            </div>

            {unknownPromptMode === 'link' ? (
              <div className="space-y-3">
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={unknownLinkSearch}
                      onChange={(e) => setUnknownLinkSearch(e.target.value)}
                      placeholder="Search existing product by name, SKU, vendor SKU..."
                      className="w-full pl-9 pr-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400"
                      autoFocus
                    />
                  </div>
                  <ScannerKeyboardButton
                    label="Link Unknown Barcode Search"
                    placeholder="Search existing product by name, SKU, vendor SKU..."
                    value={unknownLinkSearch}
                    onChange={setUnknownLinkSearch}
                  />
                </div>

                <div className="max-h-60 overflow-y-auto divide-y divide-slate-800/80 border border-slate-800 rounded-xl bg-slate-950/60">
                  {linkCandidateItems.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500">
                      No matching products found.
                    </div>
                  ) : (
                    linkCandidateItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleLinkUnknownBarcodeToItem(item)}
                        className="w-full text-left p-3 hover:bg-slate-800/70 active:bg-slate-800 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className="text-xs font-bold text-white line-clamp-2 break-words [overflow-wrap:anywhere] leading-snug"
                            title={item.name}
                          >
                            {toTitleCase(item.name)}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 mt-0.5 flex-wrap">
                            <span>
                              SKU: <strong className="text-amber-400">{item.sku}</strong>
                            </span>
                            {item.vendorSku && (
                              <span>
                                · Vendor SKU: <strong className="text-slate-300">{item.vendorSku}</strong>
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold text-[11px] shrink-0 flex items-center gap-1">
                          <Link2 className="w-3 h-3" />
                          Link
                        </span>
                      </button>
                    ))
                  )}
                </div>

                <div className="flex items-center justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => setUnknownBarcodePrompt(null)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : unknownPromptMode === 'location' ? (
              <div className="space-y-3">
                <p className="text-xs text-slate-300">
                  Save barcode{' '}
                  <strong className="font-mono text-emerald-400">
                    {unknownBarcodePrompt.barcode}
                  </strong>{' '}
                  as a counting location and set it active now:
                </p>
                <input
                  type="text"
                  value={unknownLocationName}
                  onChange={(e) => setUnknownLocationName(e.target.value)}
                  placeholder={`Location Name (e.g. Aisle 2, Bin ${unknownBarcodePrompt.barcode})...`}
                  className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-400"
                  autoFocus
                />
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={unknownLocationIsSalesFloor}
                  onClick={() => {
                    soundFx.playKeyClick();
                    setUnknownLocationIsSalesFloor((prev) => !prev);
                  }}
                  className={`w-full px-3 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition-all cursor-pointer ${
                    unknownLocationIsSalesFloor
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                      : 'bg-slate-950 border-slate-700 text-slate-300'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border transition-colors ${
                      unknownLocationIsSalesFloor
                        ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                        : 'bg-slate-900 border-slate-500 text-transparent'
                    }`}
                  >
                    <Check className="w-3 h-3 stroke-[3]" />
                  </span>
                  <span>Sales Floor Location (auto-add low shelf counts to replenishment)</span>
                </button>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setUnknownBarcodePrompt(null)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const code = unknownBarcodePrompt.barcode.trim();
                      const locName = unknownLocationName.trim() || code;
                      if (!locName) return;
                      const savedLoc = addLocation(
                        locName,
                        code,
                        undefined,
                        unknownLocationIsSalesFloor
                      );
                      soundFx.playCountConfirmed();
                      handleSetActiveLocation(savedLoc.name);
                      setLocationFlagsVersion((v) => v + 1);
                      setUnknownBarcodePrompt(null);
                      setScanInput('');
                      setLocationScanHighlight(true);
                      setTimeout(() => {
                        setLocationScanHighlight(false);
                      }, 2200);
                      focusScannerInputIfDesktop();
                    }}
                    className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer flex items-center gap-1.5"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    <span>Save &amp; Set Active Location</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  defaultValue={unknownBarcodePrompt.suggestedName}
                  id="quick-unknown-name"
                  placeholder="Product Name..."
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white mb-2.5 focus:outline-none focus:border-amber-400"
                  autoFocus
                />

                <input
                  type="text"
                  defaultValue=""
                  id="quick-unknown-vendor-sku"
                  placeholder="Vendor SKU (optional)..."
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white mb-2.5 focus:outline-none focus:border-amber-400"
                />

                <input
                  type="text"
                  defaultValue="Uncatalogued"
                  id="quick-unknown-category"
                  placeholder="Category (optional)..."
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white mb-4 focus:outline-none focus:border-amber-400"
                />

                <div className="flex items-center justify-between gap-2">
                  {onOpenAddProduct ? (
                    <button
                      type="button"
                      onClick={() => {
                        const code = unknownBarcodePrompt.barcode;
                        setUnknownBarcodePrompt(null);
                        setScanInput('');
                        onOpenAddProduct(code, activeItem);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 font-semibold text-xs cursor-pointer"
                    >
                      Full Details...
                    </button>
                  ) : (
                    <span />
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setUnknownBarcodePrompt(null)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nameInput = document.getElementById(
                          'quick-unknown-name'
                        ) as HTMLInputElement;
                        const vendorInput = document.getElementById(
                          'quick-unknown-vendor-sku'
                        ) as HTMLInputElement;
                        const catInput = document.getElementById(
                          'quick-unknown-category'
                        ) as HTMLInputElement;
                        handleCreateUnknownItem(
                          nameInput?.value || '',
                          catInput?.value || 'Uncatalogued',
                          vendorInput?.value || ''
                        );
                      }}
                      className="px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
                    >
                      Add &amp; Count (1)
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      </div>
    </div>
  );
}
