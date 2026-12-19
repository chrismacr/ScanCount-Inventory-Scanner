import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import type { User } from 'firebase/auth';
import {
  InventorySession,
  InventoryItem,
  ScanLogEntry,
  ReceivingInvoice,
  FinalizeCountsMode,
  ImportSalesComparisonSummary,
} from './types/inventory';
import {
  loadAllSessions,
  getActiveSession,
  updateSession,
  createNewSession,
  deleteSession,
  setActiveSessionId,
  reconcileSessionsWithIndexedDb,
  HIDDEN_ACTIVE_SESSION_BACKUP_KEY,
  hasCountInProgress,
  isCountSessionInProgress,
  isSessionFinalized,
  recordFinalizedSessionInLedger,
  resetSessionsCacheForReload,
  formatDefaultCountName,
  createCatalogWorkspaceSession,
} from './utils/storage';
import {
  auth,
  signInWithGoogle,
  signOutCurrentUser,
  saveImportedProductsToDb,
  deleteProductsFromDb,
  clearAllProductsFromDb,
  loadProductsFromDb,
} from './services/firebase';
import {
  initLocalProductDb,
  getLocalCatalogCount,
  getLocalProductsSync,
  ensurePersistentStorage,
  loadLocalProductsFromDb,
  loadSessionsFromIndexedDb,
  flushPendingIndexedDbSessionWrites,
  flushPendingIndexedDbProductWrites,
  syncSalesFromImportedCounts,
} from './services/localProductDb';
import { formatGoogleAuthError } from './services/auth';
import { onAuthStateChanged } from 'firebase/auth';
import { MainScreen } from './components/MainScreen';
import {
  ProductsScreen,
  applyCategoryFilterToProductsScreen,
  applyItemTypeFilterToProductsScreen,
} from './components/ProductsScreen';
import { CountScreen } from './components/CountScreen';
import { ImportModal, CatalogImportMode } from './components/ImportModal';
import { ExportModal } from './components/ExportModal';
import { QuantityUploadModal, QuantityTargetField } from './components/QuantityUploadModal';
import {
  getMicroBizPosSyncConfig,
  onMicroBizPosSyncStateChanged,
  onMicroBizStockUpdated,
  checkAndPullMicroBizPosStock,
  syncProductDbfForNewCount,
} from './services/googleDrive';
import { ApkExportModal } from './components/ApkExportModal';
import { AddProductModal } from './components/AddProductModal';
import { ProductEditScreen } from './components/ProductEditScreen';
import { DatabaseSafetyModal } from './components/DatabaseSafetyModal';
import { DatabaseToolsScreen } from './components/DatabaseToolsScreen';
import { ReportsScreen, ReportTab, SalesReportSubView } from './components/ReportsScreen';
import { SettingsScreen, SettingsSubPage } from './components/SettingsScreen';
import { DeleteAllScreen } from './components/DeleteAllScreen';
import { ReceiveStockScreen } from './components/ReceiveStockScreen';
import { FinalizeCountsModal } from './components/FinalizeCountsModal';
import { LocationsScreen } from './components/LocationsScreen';
import { ReplenishmentScreen, ReplenishmentSubView } from './components/ReplenishmentScreen';
import { LotTrackerScreen } from './components/LotTrackerScreen';
import { SalesAndReorderScreen, SalesAndReorderMode } from './components/SalesAndReorderPanel';
import { ImportSalesDeltaModal } from './components/ImportSalesDeltaModal';
import { SalesCsvUploadModal } from './components/SalesCsvUploadModal';
import { InternalPoUploadModal } from './components/InternalPoUploadModal';
import { initThemeListener } from './utils/theme';
import { soundFx } from './utils/audio';
import { useBackHandler } from './utils/backNavigation';
import {
  getCompanyLogo,
  getCompanyName,
  getEffectiveCompanyName,
  getCounterName,
} from './utils/branding';
import { CheckCircle2, AlertCircle, X, Download } from 'lucide-react';
import { BluetoothSoftKeyboardProvider } from './components/BluetoothSoftKeyboard';
import { valuesMatchVendorId } from './utils/categories';

export default function App() {
  const [sessions, setSessions] = useState<InventorySession[]>(() => loadAllSessions());
  const [activeSession, setActiveSession] = useState<InventorySession>(() => getActiveSession());
  const [currentScreen, setCurrentScreen] = useState<
    | 'main'
    | 'count'
    | 'receive_stock'
    | 'products'
    | 'replenishment'
    | 'locations'
    | 'lot_tracker'
    | 'reports'
    | 'sales_reorder'
    | 'database'
    | 'settings'
    | 'delete_all'
    | 'edit_product'
  >('main');
  const [previousScreen, setPreviousScreen] = useState<
    | 'main'
    | 'count'
    | 'receive_stock'
    | 'products'
    | 'replenishment'
    | 'locations'
    | 'lot_tracker'
    | 'reports'
    | 'sales_reorder'
    | 'database'
    | 'settings'
    | 'delete_all'
  >('main');
  const [salesReorderMode, setSalesReorderMode] = useState<SalesAndReorderMode>('reorder');
  const [replenishmentInitialView, setReplenishmentInitialView] = useState<ReplenishmentSubView>('hub');
  const [companyLogo, setCompanyLogo] = useState<string | null>(() => getCompanyLogo());
  const [companyName, setCompanyName] = useState<string | null>(() => getCompanyName());
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [isQuantityModalOpen, setIsQuantityModalOpen] = useState<boolean>(false);
  const [isSalesCsvModalOpen, setIsSalesCsvModalOpen] = useState<boolean>(false);
  const [isInternalPoModalOpen, setIsInternalPoModalOpen] = useState<boolean>(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState<boolean>(false);
  const [isFinalizeModalOpen, setIsFinalizeModalOpen] = useState<boolean>(false);
  const [postFinalizeExportPrompt, setPostFinalizeExportPrompt] = useState<{
    sessionName: string;
    updatedCount: number;
    discrepanciesNoted: number;
  } | null>(null);
  const [isApkModalOpen, setIsApkModalOpen] = useState<boolean>(false);
  const [isAddProductModalOpen, setIsAddProductModalOpen] = useState<boolean>(false);
  const [addProductInitialBarcode, setAddProductInitialBarcode] = useState<string>('');
  const [editingProductForModal, setEditingProductForModal] = useState<InventoryItem | null>(null);
  const [selectedItemForCount, setSelectedItemForCount] = useState<InventoryItem | undefined>(undefined);
  const [countViewMode, setCountViewMode] = useState<'hub' | 'resume' | 'export' | 'past' | 'scanner'>('hub');
  const [reportsInitialTab, setReportsInitialTab] = useState<ReportTab | undefined>(undefined);
  const [reportsInitialSalesSubView, setReportsInitialSalesSubView] = useState<
    SalesReportSubView | undefined
  >(undefined);
  const [settingsInitialSubPage, setSettingsInitialSubPage] = useState<
    SettingsSubPage | undefined
  >(undefined);
  const [importSalesSummary, setImportSalesSummary] = useState<ImportSalesComparisonSummary | null>(null);
  const [statusNotification, setStatusNotification] = useState<{ message: string; type: 'success' | 'info' | 'error' } | null>(null);
  const notificationTimeoutRef = useRef<number | null>(null);

  const showStatusNotification = (
    notification: { message: string; type: 'success' | 'info' | 'error' },
    durationMs = 3000
  ) => {
    if (notificationTimeoutRef.current !== null) {
      window.clearTimeout(notificationTimeoutRef.current);
    }
    setStatusNotification(notification);
    notificationTimeoutRef.current = window.setTimeout(() => {
      setStatusNotification(null);
      notificationTimeoutRef.current = null;
    }, durationMs);
  };

  // Database and Auth State
  const [currentUser, setCurrentUser] = useState<User | null>(auth.currentUser);
  const [isDbSaving, setIsDbSaving] = useState<boolean>(false);
  const [localDbCount, setLocalDbCount] = useState<number>(() => getLocalCatalogCount());

  const [isDbSafetyModalOpen, setIsDbSafetyModalOpen] = useState<boolean>(false);

  useBackHandler(isImportModalOpen, () => setIsImportModalOpen(false));
  useBackHandler(isQuantityModalOpen, () => setIsQuantityModalOpen(false));
  useBackHandler(isExportModalOpen, () => setIsExportModalOpen(false));
  useBackHandler(isFinalizeModalOpen, () => setIsFinalizeModalOpen(false));
  useBackHandler(Boolean(postFinalizeExportPrompt), () => setPostFinalizeExportPrompt(null));
  useBackHandler(isApkModalOpen, () => setIsApkModalOpen(false));
  useBackHandler(isAddProductModalOpen, () => {
    setIsAddProductModalOpen(false);
    setEditingProductForModal(null);
  });
  useBackHandler(isDbSafetyModalOpen, () => setIsDbSafetyModalOpen(false));
  useBackHandler(Boolean(importSalesSummary), () => setImportSalesSummary(null));

  // Always scroll to top immediately when switching screens (e.g. Settings sub-screens like Locations, Database Tools, Delete All)
  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    const resetScroll = () => {
      try {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
      } catch {
        window.scrollTo(0, 0);
      }
      if (document.scrollingElement) {
        document.scrollingElement.scrollTop = 0;
      }
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      const rootEl = document.getElementById('root');
      if (rootEl) rootEl.scrollTop = 0;
    };
    resetScroll();
    const rafId = window.requestAnimationFrame(resetScroll);
    const timerId = window.setTimeout(resetScroll, 30);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [currentScreen, isInternalPoModalOpen]);

  // Initialize Theme & System Light/Dark Mode Listener
  useEffect(() => {
    const cleanupTheme = initThemeListener();
    return () => cleanupTheme();
  }, []);

  // Detect mobile virtual keyboard to adjust safe areas without blocking user scrolling
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    let baselineHeight = window.innerHeight;

    const syncViewport = () => {
      const root = document.documentElement;
      const currentHeight = vv ? vv.height : window.innerHeight;
      if (currentHeight > baselineHeight) {
        baselineHeight = currentHeight;
      }
      root.style.setProperty('--app-height', `${Math.round(currentHeight)}px`);
      root.style.setProperty('--app-offset-top', `${Math.round(vv ? vv.offsetTop : 0)}px`);

      const isKeyboardOpen = baselineHeight - currentHeight > 120;
      if (isKeyboardOpen) {
        root.setAttribute('data-kb-open', 'true');
      } else {
        root.removeAttribute('data-kb-open');
      }
    };

    syncViewport();
    vv?.addEventListener('resize', syncViewport);
    window.addEventListener('resize', syncViewport);

    return () => {
      vv?.removeEventListener('resize', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, []);

  // Keep browser document.title synced with custom Company Name branding
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = getEffectiveCompanyName(companyName);
    }
  }, [companyName]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
    });
    return () => unsubscribe();
  }, []);

  // Keep a ref to the latest activeSession for the recurring 5-minute background backup task
  const activeSessionRef = useRef<InventorySession>(activeSession);
  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  // Recurring background task: trigger a local backup of the currently active session
  // to a hidden key in localStorage every 5 minutes to prevent data loss
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const FIVE_MINUTES_MS = 5 * 60 * 1000;

    const performHiddenActiveSessionBackup = () => {
      try {
        const currentSession = activeSessionRef.current;
        if (!currentSession) return;
        if (isSessionFinalized(currentSession) || !isCountSessionInProgress(currentSession)) {
          window.localStorage.removeItem(HIDDEN_ACTIVE_SESSION_BACKUP_KEY);
          return;
        }
        const compactItems = currentSession.items
          .filter(
            (i) =>
              (Number(i.countedQty) || 0) > 0 ||
              Boolean(i.lastScannedAt) ||
              Boolean(i.isNewItem) ||
              (i.locationCounts && Object.keys(i.locationCounts).length > 0)
          )
          .map((i) =>
            i.isNewItem
              ? i
              : {
                  id: i.id,
                  sku: i.sku,
                  name: '',
                  expectedQty: i.expectedQty,
                  countedQty: i.countedQty,
                  ...(i.location ? { location: i.location } : {}),
                  ...(i.locationCounts ? { locationCounts: i.locationCounts } : {}),
                  ...(i.lastScannedAt ? { lastScannedAt: i.lastScannedAt } : {}),
                }
          );
        const backupPayload = {
          backedUpAt: new Date().toISOString(),
          session: {
            ...currentSession,
            items: compactItems,
            _compactItems: true,
          },
        };
        window.localStorage.setItem(
          HIDDEN_ACTIVE_SESSION_BACKUP_KEY,
          JSON.stringify(backupPayload)
        );
      } catch {
        // Ignore storage quota or serialization errors silently in background task
      }
    };

    const intervalId = window.setInterval(
      performHiddenActiveSessionBackup,
      FIVE_MINUTES_MS
    );

    return () => {
      window.clearInterval(intervalId);
    };
  }, []);

  // Initialize Local Offline Product Database & Session Recovery on boot with Zero-Overwrite Guarantee
  useEffect(() => {
    // Request persistent storage from browser so OS never evicts or clears the database
    ensurePersistentStorage().catch(() => {});

    // Read existing IndexedDB sessions and product catalog in parallel to ensure zero count loss
    Promise.all([loadSessionsFromIndexedDb(), loadLocalProductsFromDb()])
      .then(([idbSessionData, dbItems]) => {
        setLocalDbCount(dbItems.length);

        const reconciled = reconcileSessionsWithIndexedDb(
          idbSessionData.sessions,
          idbSessionData.activeSessionId,
          dbItems
        );

        activeSessionRef.current = reconciled.activeSession;
        setSessions(reconciled.sessions);
        setActiveSession(reconciled.activeSession);

        if (reconciled.recoveredCountedSkus > 0) {
          showStatusNotification(
            {
              message: `Restored ${reconciled.recoveredCountedSkus} counted product${reconciled.recoveredCountedSkus === 1 ? '' : 's'} from local device storage.`,
              type: 'success',
            },
            4500
          );
        }
      })
      .catch(() => {});
  }, []);

  // Automated Single-File POS (PRODUCT.DBF) Background Polling & Live Stock Update Listener
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let intervalId: number | null = null;

    const setupPollingTimer = (enabled: boolean, intervalSeconds: number) => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
      if (!enabled) return;
      const ms = Math.max(15, intervalSeconds || 60) * 1000;
      intervalId = window.setInterval(() => {
        if (hasCountInProgress() || isCountSessionInProgress(activeSessionRef.current)) {
          return;
        }
        checkAndPullMicroBizPosStock({ force: false }).catch((err) => {
          console.warn('Background PRODUCT.DBF auto-poll skipped:', err);
        });
      }, ms);
    };

    const initialCfg = getMicroBizPosSyncConfig();
    setupPollingTimer(initialCfg.enabled, initialCfg.intervalSeconds);

    const unsubState = onMicroBizPosSyncStateChanged((cfg) => {
      setupPollingTimer(cfg.enabled, cfg.intervalSeconds);
    });

    const unsubStock = onMicroBizStockUpdated((event) => {
      const currentSession = activeSessionRef.current;
      if (!currentSession) return;

      const bySku = new Map<string, InventoryItem>();
      event.mergedItems.forEach((dbItem) => {
        if (dbItem.sku) {
          bySku.set(dbItem.sku.trim().toLowerCase(), dbItem);
        }
      });

      const shouldZeroCounts =
        isSessionFinalized(currentSession) || !isCountSessionInProgress(currentSession);
      const syncedSessionItems = currentSession.items.map((sessionItem) => {
        const key = (sessionItem.sku || '').trim().toLowerCase();
        const updatedDbItem = bySku.get(key);
        if (!updatedDbItem) {
          return shouldZeroCounts
            ? {
                ...sessionItem,
                countedQty: 0,
                locationCounts: undefined,
                lastScannedAt: undefined,
              }
            : sessionItem;
        }
        bySku.delete(key);
        return {
          ...updatedDbItem,
          id: sessionItem.id,
          countedQty: shouldZeroCounts ? 0 : sessionItem.countedQty,
          locationCounts: shouldZeroCounts ? undefined : sessionItem.locationCounts,
          lastScannedAt: shouldZeroCounts ? undefined : sessionItem.lastScannedAt,
        };
      });

      bySku.forEach((newDbItem) => {
        syncedSessionItems.push({
          ...newDbItem,
          countedQty: 0,
          locationCounts: undefined,
          lastScannedAt: undefined,
        });
      });

      const updatedSession: InventorySession = {
        ...currentSession,
        items: syncedSessionItems,
        updatedAt: new Date().toISOString(),
      };
      const persisted = updateSession(updatedSession, { skipCatalogDbSave: true });
      activeSessionRef.current = persisted;
      setActiveSession(persisted);
      setSessions(loadAllSessions());
      setLocalDbCount(event.totalCatalogCount);

      showStatusNotification(
        {
          message:
            event.salesDeltaUnitsCount && event.salesDeltaUnitsCount > 0
              ? `Synced ${event.fileName}: Updated quantities for ${event.updatedCount} items (+${event.salesDeltaUnitsCount} sold)`
              : `Synced ${event.fileName}: Updated quantities for ${event.updatedCount} items${
                  event.addedCount > 0 ? ` (+${event.addedCount} new)` : ''
                }`,
          type: 'success',
        },
        4500
      );
    });

    const handleCatalogPricesUpdated = () => {
      const currentSession = activeSessionRef.current;
      if (!currentSession) return;
      const dbProducts = getLocalProductsSync();
      if (dbProducts.length === 0) return;

      const bySku = new Map<string, InventoryItem>();
      dbProducts.forEach((dbItem) => {
        if (dbItem.sku) {
          bySku.set(dbItem.sku.trim().toLowerCase(), dbItem);
        }
      });

      let anyChanged = false;
      const currentIsFinalized = isSessionFinalized(currentSession);
      const updatedItems = currentSession.items.map((sessionItem) => {
        const key = (sessionItem.sku || '').trim().toLowerCase();
        const dbItem = bySku.get(key);
        if (!dbItem) {
          return currentIsFinalized &&
            (sessionItem.countedQty > 0 || sessionItem.lastScannedAt || sessionItem.locationCounts)
            ? {
                ...sessionItem,
                countedQty: 0,
                locationCounts: undefined,
                lastScannedAt: undefined,
              }
            : sessionItem;
        }
        if (
          dbItem.cost !== sessionItem.cost ||
          dbItem.previousCost !== sessionItem.previousCost ||
          dbItem.costChangedAt !== sessionItem.costChangedAt ||
          dbItem.costChangeSource !== sessionItem.costChangeSource ||
          dbItem.dayPrice !== sessionItem.dayPrice ||
          dbItem.sellingPrice !== sessionItem.sellingPrice ||
          dbItem.avgDailySales !== sessionItem.avgDailySales ||
          dbItem.totalUnitsSoldTracked !== sessionItem.totalUnitsSoldTracked
        ) {
          anyChanged = true;
          return {
            ...sessionItem,
            ...(currentIsFinalized
              ? {
                  countedQty: 0,
                  locationCounts: undefined,
                  lastScannedAt: undefined,
                }
              : {}),
            cost: dbItem.cost ?? sessionItem.cost,
            previousCost: dbItem.previousCost ?? sessionItem.previousCost,
            costChangedAt: dbItem.costChangedAt ?? sessionItem.costChangedAt,
            costChangeSource: dbItem.costChangeSource ?? sessionItem.costChangeSource,
            dayPrice: dbItem.dayPrice ?? sessionItem.dayPrice,
            sellingPrice: dbItem.sellingPrice ?? sessionItem.sellingPrice,
            avgDailySales: dbItem.avgDailySales ?? sessionItem.avgDailySales,
            totalUnitsSoldTracked: dbItem.totalUnitsSoldTracked ?? sessionItem.totalUnitsSoldTracked,
            lastSoldAt: dbItem.lastSoldAt ?? sessionItem.lastSoldAt,
          };
        }
        return sessionItem;
      });

      if (anyChanged) {
        const nextSession: InventorySession = {
          ...currentSession,
          items: updatedItems,
          updatedAt: new Date().toISOString(),
        };
        const persisted = updateSession(nextSession, { skipCatalogDbSave: true });
        activeSessionRef.current = persisted;
        setActiveSession(persisted);
        setSessions(loadAllSessions());
      }
    };

    window.addEventListener('scancount_catalog_prices_updated', handleCatalogPricesUpdated);

    return () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
      unsubState();
      unsubStock();
      window.removeEventListener('scancount_catalog_prices_updated', handleCatalogPricesUpdated);
    };
  }, []);

  // Sync activeSession changes to sessions array and localStorage + Local Offline DB
  const handleUpdateSession = (
    updated: InventorySession,
    options?: {
      skipCatalogDbSave?: boolean;
      changedItems?: InventoryItem[];
      fastCountUpdate?: boolean;
    }
  ) => {
    const persisted = updateSession(updated, options);
    activeSessionRef.current = persisted;
    setActiveSession(persisted);
    setSessions(loadAllSessions());
    if (!options?.fastCountUpdate) {
      setTimeout(() => setLocalDbCount(getLocalCatalogCount()), 50);
    }
  };

  const handleSelectSession = (id: string) => {
    setActiveSessionId(id);
    const found = sessions.find((s) => s.id === id) || loadAllSessions().find((s) => s.id === id);
    if (found) {
      activeSessionRef.current = found;
      setActiveSession(found);
    }
  };

  const handleCreateNewSession = (name: string, counterName?: string): InventorySession => {
    const created = createNewSession(name, activeSessionRef.current.items, counterName);
    activeSessionRef.current = created;
    setSessions(loadAllSessions());
    setActiveSession(created);
    return created;
  };

  const handleDeleteSession = (id: string) => {
    const remaining = deleteSession(id);
    const nextActive = getActiveSession();
    activeSessionRef.current = nextActive;
    setSessions(remaining);
    setActiveSession(nextActive);
  };

  /**
   * Ensures scanner actions triggered from Products / Locations / Reports never write counts
   * onto an already-finalized Past Count. If activeSession is finalized, switches to an existing
   * active count in progress or creates a fresh new active count session.
   */
  const ensureActiveCountSessionForScanning = (): InventorySession => {
    const current = activeSessionRef.current || activeSession;
    if (!isSessionFinalized(current) && isCountSessionInProgress(current)) {
      return current;
    }
    const existingActive = loadAllSessions().find(
      (s) => !isSessionFinalized(s) && isCountSessionInProgress(s)
    );
    if (existingActive) {
      handleSelectSession(existingActive.id);
      return existingActive;
    }
    return handleCreateNewSession(formatDefaultCountName());
  };

  const handleOpenCountScreen = (item?: InventoryItem) => {
    if (item) {
      const targetSession = ensureActiveCountSessionForScanning();
      const matchedInTarget =
        targetSession.items.find(
          (i) => i.id === item.id || i.sku.trim().toLowerCase() === item.sku.trim().toLowerCase()
        ) || item;
      setSelectedItemForCount(matchedInTarget);
      setCountViewMode('scanner');
    } else {
      setSelectedItemForCount(undefined);
      setCountViewMode('hub');
    }
    setCurrentScreen('count');
  };

  // Google Sign In (Optional for Google Drive / Cloud Backup)
  const handleSignInGoogle = async () => {
    try {
      const user = await signInWithGoogle();
      setStatusNotification({
        message: `Signed in as ${user.displayName || user.email}. Google Drive & Cloud Backup connected!`,
        type: 'success',
      });
      setTimeout(() => setStatusNotification(null), 4000);
    } catch (err: any) {
      console.error('Sign In error:', err);
      const formatted = formatGoogleAuthError(err);
      setStatusNotification({
        message: formatted.message,
        type: 'error',
      });
      setTimeout(() => setStatusNotification(null), 7000);
    }
  };

  const handleSignOutGoogle = async () => {
    try {
      await signOutCurrentUser();
      setStatusNotification({
        message: 'Signed out from Google account. Local Offline Database remains active.',
        type: 'info',
      });
      setTimeout(() => setStatusNotification(null), 3000);
    } catch (err) {
      console.error('Sign Out error:', err);
    }
  };

  // Sync/Load products from Local Offline Product Database (and optional Cloud DB if signed in)
  const handleSyncFromDb = async () => {
    setIsDbSaving(true);
    try {
      const dbProducts = await loadProductsFromDb();
      setIsDbSaving(false);
      setLocalDbCount(dbProducts.length);

      if (dbProducts.length === 0) {
        setStatusNotification({
          message: 'No saved products found in Local Offline Database yet. Import an .XLS/CSV or add a product first.',
          type: 'info',
        });
      } else {
        const existingMap = new Map(activeSession.items.map((i) => [i.sku.toLowerCase(), i]));
        const merged: InventoryItem[] = [];

        dbProducts.forEach((dbItem) => {
          const existing = existingMap.get(dbItem.sku.toLowerCase());
          if (existing) {
            merged.push({
              ...dbItem,
              countedQty: existing.countedQty,
              lastScannedAt: existing.lastScannedAt,
            });
            existingMap.delete(dbItem.sku.toLowerCase());
          } else {
            merged.push({
              ...dbItem,
              countedQty: 0,
            });
          }
        });

        existingMap.forEach((remaining) => merged.push(remaining));

        const updated: InventorySession = {
          ...activeSession,
          items: merged,
          updatedAt: new Date().toISOString(),
        };
        handleUpdateSession(updated);

        setStatusNotification({
          message: `Loaded ${dbProducts.length} products from Local Offline Database into session.`,
          type: 'success',
        });
      }
    } catch (err) {
      setIsDbSaving(false);
      console.error('Error syncing products from local database:', err);
      setStatusNotification({
        message: 'Could not retrieve products from Local Database.',
        type: 'error',
      });
    }
    setTimeout(() => setStatusNotification(null), 4500);
  };

  // Import products and save directly to Local Offline Database
  const handleImportItems = async (
    newItems: InventoryItem[],
    sessionName?: string,
    mode: CatalogImportMode = 'quantities_only',
    options?: { skipUnmatched?: boolean }
  ) => {
    let targetSessionId = activeSession.id;
    let targetSessionName = sessionName || activeSession.name;
    const isQuantitiesOnly = mode === 'quantities_only';
    const skipUnmatched =
      activeSession.items.length === 0
        ? false
        : options?.skipUnmatched !== undefined
        ? options.skipUnmatched
        : isQuantitiesOnly;

    // Compare previous imported counts (+ received stock) against new imported counts to sync sales
    const salesSyncResult = syncSalesFromImportedCounts(activeSession.items, newItems, {
      sourceLabel:
        sessionName || (isQuantitiesOnly ? 'Single-File Quantity Sync' : 'Full Catalog Import'),
      mode: isQuantitiesOnly ? 'quantity_upload' : 'full_catalog',
      targetField: 'expected',
    });
    const syncedIncomingItems = salesSyncResult.updatedItems;
    let itemsToSaveToDb = syncedIncomingItems;
    let updatedQtyCount = 0;

    if (mode === 'new_session') {
      const created = createNewSession(sessionName || 'New Inventory Audit', syncedIncomingItems);
      targetSessionId = created.id;
      targetSessionName = created.name;
      setSessions(loadAllSessions());
      setActiveSession(created);
    } else if (mode === 'merge' || mode === 'quantities_only') {
      const normalizeDesc = (str: string) =>
        (str || '')
          .toLowerCase()
          .replace(/['".,/#!$%^&*;:{}=\-_`~()]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      const remainingById = new Map(activeSession.items.map((i) => [i.id, i]));
      const byPrimarySku = new Map<string, InventoryItem[]>();
      const byAltBarcode = new Map<string, InventoryItem[]>();
      const byVendorSku = new Map<string, InventoryItem[]>();
      const byName = new Map<string, InventoryItem[]>();

      const pushCandidate = (map: Map<string, InventoryItem[]>, key: string, item: InventoryItem) => {
        if (!key) return;
        const list = map.get(key);
        if (list) {
          if (!list.some((x) => x.id === item.id)) list.push(item);
        } else {
          map.set(key, [item]);
        }
      };

      activeSession.items.forEach((item) => {
        if (item.sku) {
          const sKey = item.sku.trim().toLowerCase();
          pushCandidate(byPrimarySku, sKey, item);
          const zeroTrim = sKey.replace(/^0+/, '');
          if (zeroTrim) pushCandidate(byPrimarySku, zeroTrim, item);
        }
        const altCodes = [
          ...(item.caseBarcode ? [item.caseBarcode] : []),
          ...(item.alternateBarcodes || []),
        ];
        altCodes.forEach((alt) => {
          const altKey = (alt || '').trim().toLowerCase();
          if (altKey) {
            pushCandidate(byAltBarcode, altKey, item);
            const altZero = altKey.replace(/^0+/, '');
            if (altZero) pushCandidate(byAltBarcode, altZero, item);
          }
        });
        if (item.vendorSku) {
          const vKey = item.vendorSku.trim().toLowerCase();
          pushCandidate(byVendorSku, vKey, item);
          const vZero = vKey.replace(/^0+/, '');
          if (vZero) pushCandidate(byVendorSku, vZero, item);
        }
        const normName = normalizeDesc(item.name);
        if (normName) {
          pushCandidate(byName, normName, item);
        }
      });

      const pickRemaining = (candidates?: InventoryItem[]): InventoryItem | undefined => {
        if (!candidates) return undefined;
        return candidates.find((c) => remainingById.has(c.id));
      };

      // Two-pass assignment so fallback matches (Vendor SKU / Name) never steal an item from a later row with an exact Primary Barcode match
      const assignedExistingByIdx = new Map<number, InventoryItem>();

      // Pass 1: Primary Barcode / SKU matches
      syncedIncomingItems.forEach((newItem, idx) => {
        const skuKey = (newItem.sku || '').trim().toLowerCase();
        const skuZeroKey = skuKey.replace(/^0+/, '');
        const primaryHit =
          (skuKey ? pickRemaining(byPrimarySku.get(skuKey)) : undefined) ||
          (skuZeroKey ? pickRemaining(byPrimarySku.get(skuZeroKey)) : undefined);
        if (primaryHit) {
          assignedExistingByIdx.set(idx, primaryHit);
          remainingById.delete(primaryHit.id);
        }
      });

      // Pass 2: Alternate Barcode, Vendor SKU, and Name matches on remaining unmatched rows
      syncedIncomingItems.forEach((newItem, idx) => {
        if (assignedExistingByIdx.has(idx)) return;
        const skuKey = (newItem.sku || '').trim().toLowerCase();
        const skuZeroKey = skuKey.replace(/^0+/, '');
        const vendorKey = (newItem.vendorSku || '').trim().toLowerCase();
        const nameKey = normalizeDesc(newItem.name);

        let fallbackHit =
          (skuKey ? pickRemaining(byAltBarcode.get(skuKey)) : undefined) ||
          (skuZeroKey ? pickRemaining(byAltBarcode.get(skuZeroKey)) : undefined);

        if (!fallbackHit && newItem.alternateBarcodes) {
          for (const a of newItem.alternateBarcodes) {
            const aKey = a.trim().toLowerCase();
            fallbackHit =
              pickRemaining(byPrimarySku.get(aKey)) || pickRemaining(byAltBarcode.get(aKey));
            if (fallbackHit) break;
          }
        }

        if (!fallbackHit && vendorKey) {
          fallbackHit =
            pickRemaining(byVendorSku.get(vendorKey)) ||
            pickRemaining(byPrimarySku.get(vendorKey)) ||
            pickRemaining(byAltBarcode.get(vendorKey));
        }

        if (!fallbackHit && skuKey) {
          fallbackHit = pickRemaining(byVendorSku.get(skuKey));
        }

        if (!fallbackHit && nameKey) {
          fallbackHit = pickRemaining(byName.get(nameKey));
        }

        if (fallbackHit) {
          assignedExistingByIdx.set(idx, fallbackHit);
          remainingById.delete(fallbackHit.id);
        }
      });

      const mergedList: InventoryItem[] = [];

      syncedIncomingItems.forEach((newItem, idx) => {
        const skuKey = (newItem.sku || '').trim().toLowerCase();
        const existing = assignedExistingByIdx.get(idx);

        if (existing) {
          updatedQtyCount++;
          const resolvedCost =
            newItem.cost !== undefined && !isNaN(newItem.cost) && newItem.cost > 0
              ? newItem.cost
              : existing.cost;
          const resolvedDayPrice =
            newItem.dayPrice !== undefined && !isNaN(newItem.dayPrice) && newItem.dayPrice > 0
              ? newItem.dayPrice
              : existing.dayPrice;
          const resolvedSellingPrice =
            newItem.sellingPrice !== undefined &&
            !isNaN(newItem.sellingPrice) &&
            newItem.sellingPrice > 0
              ? newItem.sellingPrice
              : existing.sellingPrice;

          const didCostChange = Boolean(
            existing.cost !== undefined &&
              existing.cost > 0 &&
              resolvedCost !== undefined &&
              resolvedCost > 0 &&
              Math.round(resolvedCost * 100) !== Math.round(existing.cost * 100)
          );
          const resolvedPrevCost = didCostChange ? existing.cost : existing.previousCost;
          const resolvedCostChangedAt = didCostChange
            ? new Date().toISOString()
            : existing.costChangedAt;
          const resolvedCostSource = didCostChange
            ? sessionName || 'PRODUCT.DBF'
            : existing.costChangeSource;

          if (isQuantitiesOnly) {
            // Preserve product names, categories, locations, and barcodes;
            // update expectedQty, cost, dayPrice, sellingPrice (night price), and sales delta tracking fields!
            mergedList.push({
              ...existing,
              expectedQty: newItem.expectedQty,
              cost: resolvedCost,
              previousCost: resolvedPrevCost,
              costChangedAt: resolvedCostChangedAt,
              costChangeSource: resolvedCostSource,
              dayPrice: resolvedDayPrice,
              sellingPrice: resolvedSellingPrice,
              lastImportedQty:
                newItem.lastImportedQty !== undefined
                  ? newItem.lastImportedQty
                  : newItem.expectedQty,
              receivedSinceLastImport: 0,
              lastImportSalesDelta: newItem.lastImportSalesDelta,
              totalUnitsSoldTracked:
                newItem.totalUnitsSoldTracked !== undefined
                  ? newItem.totalUnitsSoldTracked
                  : existing.totalUnitsSoldTracked,
              lastSoldAt: newItem.lastSoldAt || existing.lastSoldAt,
            });
          } else {
            const primarySkuLower = existing.sku.trim().toLowerCase();
            const mergedAltSet = new Set<string>();
            (existing.alternateBarcodes || []).forEach((b) => {
              if (b.trim() && b.trim().toLowerCase() !== primarySkuLower) {
                mergedAltSet.add(b.trim());
              }
            });
            (newItem.alternateBarcodes || []).forEach((b) => {
              if (b.trim() && b.trim().toLowerCase() !== primarySkuLower) {
                mergedAltSet.add(b.trim());
              }
            });
            if (skuKey && skuKey !== primarySkuLower) {
              mergedAltSet.add(newItem.sku.trim());
            }
            const mergedAlts = Array.from(mergedAltSet);

            mergedList.push({
              ...existing,
              ...newItem,
              id: existing.id,
              sku: existing.sku,
              countedQty: existing.countedQty,
              lastScannedAt: existing.lastScannedAt,
              alternateBarcodes: mergedAlts.length > 0 ? mergedAlts : undefined,
              vendor: newItem.vendor || existing.vendor,
              vendorSku: newItem.vendorSku || existing.vendorSku,
              name: newItem.name || existing.name,
              size: newItem.size || existing.size,
              expectedQty: newItem.expectedQty,
              category: newItem.category || existing.category,
              itemType: newItem.itemType || existing.itemType,
              location: newItem.location || existing.location,
              cost: resolvedCost,
              previousCost: resolvedPrevCost,
              costChangedAt: resolvedCostChangedAt,
              costChangeSource: resolvedCostSource,
              dayPrice: resolvedDayPrice,
              sellingPrice: resolvedSellingPrice,
              unitsPerCase:
                newItem.unitsPerCase !== undefined ? newItem.unitsPerCase : existing.unitsPerCase,
            });
          }
        } else if (!skipUnmatched) {
          mergedList.push(newItem);
        }
      });

      remainingById.forEach((remaining) => {
        mergedList.push(remaining);
      });

      itemsToSaveToDb = mergedList;
      const updated: InventorySession = {
        ...activeSession,
        items: mergedList,
        updatedAt: new Date().toISOString(),
      };
      handleUpdateSession(updated);
    } else {
      // Replace — never un-finalize a finalized Past Count or create a phantom active count;
      // refresh the in-memory catalog workspace instead.
      if (isSessionFinalized(activeSession)) {
        const workspace = createCatalogWorkspaceSession(syncedIncomingItems);
        targetSessionId = workspace.id;
        targetSessionName = workspace.name;
        activeSessionRef.current = workspace;
        setSessions(loadAllSessions());
        setActiveSession(workspace);
      } else {
        const updated: InventorySession = {
          ...activeSession,
          name: sessionName || activeSession.name,
          status: 'active',
          isPosted: false,
          postedAt: undefined,
          postedMode: undefined,
          postedItems: undefined,
          items: syncedIncomingItems,
          history: [],
          updatedAt: new Date().toISOString(),
        };
        handleUpdateSession(updated);
      }
    }

    setIsImportModalOpen(false);

    // Save imported products to Local Offline Database (and optional Cloud DB)
    setIsDbSaving(true);
    try {
      const result = await saveImportedProductsToDb(itemsToSaveToDb, {
        id: targetSessionId,
        name: targetSessionName,
        createdAt: activeSession.createdAt,
      });
      setIsDbSaving(false);
      setLocalDbCount(result.totalCatalogCount ?? getLocalCatalogCount());

      if (isQuantitiesOnly) {
        setStatusNotification({
          message: `Quantity-Only Sync: Updated stock counts for ${updatedQtyCount} products without overwriting names or prices!`,
          type: 'success',
        });
      } else {
        setStatusNotification({
          message: `Imported & saved ${result.savedCount} products to Local Offline Database!`,
          type: 'success',
        });
      }
    } catch (err) {
      setIsDbSaving(false);
      console.error('Error saving imported products to database:', err);
      setStatusNotification({
        message: isQuantitiesOnly
          ? `Updated stock counts for ${updatedQtyCount} products in Local Offline Database.`
          : `Imported ${itemsToSaveToDb.length} products to Local Offline Database.`,
        type: 'success',
      });
    }

    setTimeout(() => setStatusNotification(null), 5000);
  };

  const handleApplyQuantities = (
    updatedItems: InventoryItem[],
    newHistoryEntries: ScanLogEntry[],
    summary: {
      matchedCount: number;
      unmatchedCount: number;
      addedCount: number;
      targetField: QuantityTargetField;
    }
  ) => {
    const salesSyncResult = syncSalesFromImportedCounts(activeSession.items, updatedItems, {
      sourceLabel: 'Quantity Upload',
      mode: 'quantity_upload',
      targetField: summary.targetField,
    });
    const finalItems = salesSyncResult.updatedItems;

    let targetSessionMeta = {
      id: activeSession.id,
      name: activeSession.name,
      createdAt: activeSession.createdAt,
    };

    if (
      summary.targetField === 'counted' &&
      (isSessionFinalized(activeSession) || !isCountSessionInProgress(activeSession))
    ) {
      // Never un-finalize an existing Past Count or write counts to the virtual catalog workspace
      const created = createNewSession(formatDefaultCountName(), finalItems);
      const populated: InventorySession = {
        ...created,
        items: finalItems,
        history: newHistoryEntries,
        updatedAt: new Date().toISOString(),
      };
      handleUpdateSession(populated, { skipCatalogDbSave: true });
      targetSessionMeta = {
        id: populated.id,
        name: populated.name,
        createdAt: populated.createdAt,
      };
    } else {
      const updated: InventorySession = {
        ...activeSession,
        ...(summary.targetField === 'counted' && !isSessionFinalized(activeSession)
          ? {
              status: 'active' as const,
              isPosted: false,
              postedAt: undefined,
              postedMode: undefined,
              postedItems: undefined,
            }
          : {}),
        items: finalItems,
        history: [...newHistoryEntries, ...activeSession.history],
        updatedAt: new Date().toISOString(),
      };
      handleUpdateSession(updated);
    }
    setIsQuantityModalOpen(false);

    // Always persist updated quantities to Local Offline Database
    setIsDbSaving(true);
    saveImportedProductsToDb(finalItems, targetSessionMeta)
      .then((res) => {
        setIsDbSaving(false);
        setLocalDbCount(res.totalCatalogCount ?? getLocalCatalogCount());
      })
      .catch((e) => {
        setIsDbSaving(false);
        console.error('Error saving quantities to database:', e);
      });

    const fieldLabel = summary.targetField === 'counted' ? 'counted quantities' : 'expected quantities';
    const message = `Updated ${fieldLabel} for ${summary.matchedCount} products${
      summary.addedCount > 0 ? ` and added ${summary.addedCount} new items` : ''
    } in Local Offline DB.`;
    setStatusNotification({ message, type: 'success' });
    setTimeout(() => setStatusNotification(null), 4500);
  };

  const handlePersistSingleItemToDb = (item: InventoryItem, previousSkuToDelete?: string) => {
    setIsDbSaving(true);
    const deletePromise =
      previousSkuToDelete && previousSkuToDelete !== item.sku
        ? deleteProductsFromDb([previousSkuToDelete], activeSession.id)
        : Promise.resolve(true);

    deletePromise
      .then(() =>
        saveImportedProductsToDb([item], {
          id: activeSession.id,
          name: activeSession.name,
          createdAt: activeSession.createdAt,
        })
      )
      .then((res) => {
        setIsDbSaving(false);
        setLocalDbCount(res.totalCatalogCount ?? getLocalCatalogCount());
      })
      .catch((err) => {
        setIsDbSaving(false);
        console.error('Error saving product to database:', err);
      });
  };

  const handleOpenAddProductModal = (initialBarcode?: string, returnItem?: InventoryItem | null) => {
    setEditingProductForModal(null);
    setAddProductInitialBarcode(initialBarcode || '');
    if (currentScreen === 'count') {
      setCountViewMode('scanner');
      if (returnItem) {
        setSelectedItemForCount(returnItem);
      }
    }
    if (currentScreen !== 'edit_product') {
      setPreviousScreen(currentScreen as any);
    }
    setCurrentScreen('edit_product');
  };

  const handleOpenEditProductModal = (item: InventoryItem) => {
    setEditingProductForModal(item);
    setAddProductInitialBarcode('');
    if (currentScreen === 'count') {
      setCountViewMode('scanner');
      setSelectedItemForCount(item);
    }
    if (currentScreen !== 'edit_product') {
      setPreviousScreen(currentScreen as any);
    }
    setCurrentScreen('edit_product');
  };

  const handleAddProduct = (
    product: InventoryItem,
    options?: {
      keepOpen?: boolean;
      openInCountScreen?: boolean;
      previousSku?: string;
      navigateToProduct?: InventoryItem;
    }
  ) => {
    const currentIsFinalized = isSessionFinalized(activeSession);
    const productForSession: InventoryItem = currentIsFinalized
      ? {
          ...product,
          countedQty: 0,
          locationCounts: undefined,
          lastScannedAt: undefined,
        }
      : product;

    const existingIndex = activeSession.items.findIndex(
      (i) =>
        i.id === productForSession.id ||
        (options?.previousSku && i.sku.toLowerCase() === options.previousSku.toLowerCase()) ||
        i.sku.toLowerCase() === productForSession.sku.toLowerCase()
    );

    let updatedItems: InventoryItem[];
    const isUpdate = existingIndex >= 0;

    if (isUpdate) {
      updatedItems = activeSession.items.map((item, idx) =>
        idx === existingIndex ? productForSession : item
      );
    } else {
      updatedItems = [productForSession, ...activeSession.items];
    }

    const updatedHistory: ScanLogEntry[] =
      !currentIsFinalized && productForSession.countedQty > 0
        ? [
            {
              id: `hist_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
              timestamp: new Date().toISOString(),
              itemId: productForSession.id,
              sku: productForSession.sku,
              itemName: productForSession.name,
              qtyChanged: productForSession.countedQty,
              previousQty: isUpdate ? activeSession.items[existingIndex].countedQty : 0,
              newQty: productForSession.countedQty,
              actionType: 'manual_edit',
            },
            ...activeSession.history,
          ]
        : activeSession.history;

    const updatedSession: InventorySession = {
      ...activeSession,
      items: updatedItems,
      history: updatedHistory,
      updatedAt: new Date().toISOString(),
    };

    handleUpdateSession(updatedSession, { skipCatalogDbSave: true });
    handlePersistSingleItemToDb(productForSession, options?.previousSku);

    if (options?.navigateToProduct) {
      const nextTarget =
        updatedItems.find((i) => i.id === options.navigateToProduct?.id) ||
        options.navigateToProduct;
      setEditingProductForModal(nextTarget);
    } else if (!options?.keepOpen) {
      setIsAddProductModalOpen(false);
      setEditingProductForModal(null);
      if (currentScreen === 'edit_product') {
        if (previousScreen === 'count') {
          setSelectedItemForCount(product);
          setCountViewMode('scanner');
        }
        setCurrentScreen(previousScreen);
      }
    }

    if (options?.openInCountScreen) {
      setSelectedItemForCount(product);
      setCountViewMode('scanner');
      setCurrentScreen('count');
    }

    showStatusNotification(
      {
        message: `'${product.name}' updated`,
        type: 'success',
      },
      2800
    );
  };

  const handleBulkSaveProducts = (updatedProducts: InventoryItem[], deletedSkus?: string[]) => {
    const updatedSession: InventorySession = {
      ...activeSession,
      items: updatedProducts,
      updatedAt: new Date().toISOString(),
    };
    handleUpdateSession(updatedSession);

    setIsDbSaving(true);
    const delPromise =
      deletedSkus && deletedSkus.length > 0
        ? deleteProductsFromDb(deletedSkus, activeSession.id)
        : Promise.resolve(true);

    delPromise
      .then(() =>
        saveImportedProductsToDb(updatedProducts, {
          id: activeSession.id,
          name: activeSession.name,
          createdAt: activeSession.createdAt,
        })
      )
      .then((res) => {
        setIsDbSaving(false);
        setLocalDbCount(res.totalCatalogCount ?? getLocalCatalogCount());
      })
      .catch((err) => {
        setIsDbSaving(false);
        console.error('Error bulk saving products to database:', err);
      });

    setStatusNotification({
      message: `Saved catalog updates (${updatedProducts.length} products) to Local Offline DB.`,
      type: 'success',
    });
    setTimeout(() => setStatusNotification(null), 4000);
  };

  const handleDeleteProducts = (productIds: string[], skus: string[]) => {
    const idSet = new Set(productIds);
    const remaining = activeSession.items.filter((i) => !idSet.has(i.id));
    const updatedSession: InventorySession = {
      ...activeSession,
      items: remaining,
      updatedAt: new Date().toISOString(),
    };
    handleUpdateSession(updatedSession);

    if (skus.length > 0) {
      setIsDbSaving(true);
      deleteProductsFromDb(skus, activeSession.id)
        .then(() => {
          setIsDbSaving(false);
          setLocalDbCount(getLocalCatalogCount());
        })
        .catch((err) => {
          setIsDbSaving(false);
          console.error('Error deleting products from database:', err);
        });
    }

    setStatusNotification({
      message: `Deleted ${productIds.length} product${productIds.length === 1 ? '' : 's'} from Local Offline DB.`,
      type: 'info',
    });
    setTimeout(() => setStatusNotification(null), 4000);
  };

  const handleResetAllCounts = () => {
    const currentIsFinalized = isSessionFinalized(activeSession);
    const zeroedItems = activeSession.items.map((item) => ({
      ...item,
      countedQty: 0,
      locationCounts: undefined,
      lastScannedAt: undefined,
    }));

    // Never un-finalize an already-finalized Past Count when resetting active counts
    if (!currentIsFinalized) {
      const updatedSession: InventorySession = {
        ...activeSession,
        status: 'active',
        isPosted: false,
        postedAt: undefined,
        postedMode: undefined,
        postedItems: undefined,
        items: zeroedItems,
        history: [],
        updatedAt: new Date().toISOString(),
      };
      handleUpdateSession(updatedSession);
    }

    if (zeroedItems.length > 0) {
      setIsDbSaving(true);
      saveImportedProductsToDb(
        zeroedItems,
        {
          id: activeSession.id,
          name: activeSession.name,
          createdAt: activeSession.createdAt,
        },
        { sourceLabel: 'Reset Counts', immediateMirror: true }
      )
        .then((res) => {
          setIsDbSaving(false);
          setLocalDbCount(res.totalCatalogCount ?? getLocalCatalogCount());
        })
        .catch((err) => {
          setIsDbSaving(false);
          console.error('Error saving zeroed counts to database:', err);
        });
    }

    setStatusNotification({
      message: `Reset counted quantities to 0 for all ${zeroedItems.length} products while keeping your catalog intact.`,
      type: 'success',
    });
    setTimeout(() => setStatusNotification(null), 4500);
  };

  const handleFinalizeCounts = (mode: FinalizeCountsMode) => {
    soundFx.playCountConfirmed();
    const targetSession = activeSessionRef.current || activeSession;
    const nowIso = new Date().toISOString();
    let updatedCount = 0;

    const hasActiveCounts = targetSession.items.some(
      (i) => i.countedQty > 0 || Boolean(i.lastScannedAt)
    );
    const baseItemsToFinalize =
      !hasActiveCounts && isSessionFinalized(targetSession) && targetSession.postedItems?.length
        ? targetSession.postedItems
        : targetSession.items;

    // Preserve pre-finalized count & variance snapshot for Reports and Exports
    const postedSnapshot: InventoryItem[] = baseItemsToFinalize.map((item) => {
      const wasCounted = item.countedQty > 0 || Boolean(item.lastScannedAt);
      const shouldUpdateStock = mode === 'all_zero' || wasCounted;
      return {
        ...item,
        lastScannedAt:
          item.lastScannedAt || (shouldUpdateStock ? nowIso : undefined),
      };
    });

    const discrepanciesNoted = postedSnapshot.filter(
      (item) => item.countedQty !== item.expectedQty
    ).length;

    const finalizedItems = baseItemsToFinalize.map((item) => {
      const wasCounted = item.countedQty > 0 || Boolean(item.lastScannedAt);
      const shouldUpdateStock = mode === 'all_zero' || wasCounted;

      if (shouldUpdateStock) {
        updatedCount++;
      }

      return {
        ...item,
        expectedQty: shouldUpdateStock ? item.countedQty : item.expectedQty,
        countedQty: 0,
        locationCounts: undefined,
        lastScannedAt: undefined,
      };
    });

    const finalizeHistoryEntry: ScanLogEntry = {
      id: `hist_post_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: nowIso,
      itemId: 'session_finalize',
      sku: 'POSTED',
      itemName: `Count Finalized (Posted) — ${discrepanciesNoted} Discrepanc${
        discrepanciesNoted === 1 ? 'y' : 'ies'
      } Noted`,
      qtyChanged: updatedCount,
      previousQty: postedSnapshot.reduce((acc, i) => acc + i.expectedQty, 0),
      newQty: postedSnapshot.reduce((acc, i) => acc + i.countedQty, 0),
      actionType: 'finalize_counts',
    };

    const updatedSession: InventorySession = {
      ...targetSession,
      status: 'completed',
      isPosted: true,
      postedAt: nowIso,
      postedMode: mode,
      postedItems: postedSnapshot,
      items: finalizedItems,
      history: [finalizeHistoryEntry, ...targetSession.history],
      updatedAt: nowIso,
    };

    // 1. Synchronously record finalization in the tiny quota-proof ledger FIRST
    //    so even an immediate tab close or storage quota error can never revert it.
    recordFinalizedSessionInLedger(updatedSession);

    try {
      window.localStorage.removeItem(HIDDEN_ACTIVE_SESSION_BACKUP_KEY);
    } catch {
      // Ignore storage errors
    }

    handleUpdateSession(updatedSession, { skipCatalogDbSave: true });
    setIsFinalizeModalOpen(false);
    setPostFinalizeExportPrompt({
      sessionName: updatedSession.name,
      updatedCount,
      discrepanciesNoted,
    });

    setIsDbSaving(true);
    const catalogSavePromise =
      finalizedItems.length > 0
        ? saveImportedProductsToDb(
            finalizedItems,
            {
              id: targetSession.id,
              name: targetSession.name,
              createdAt: targetSession.createdAt,
            },
            { sourceLabel: 'Finalize Counts', immediateMirror: true }
          )
        : Promise.resolve(null);

    Promise.all([
      flushPendingIndexedDbSessionWrites(),
      catalogSavePromise,
      flushPendingIndexedDbProductWrites(),
    ])
      .then(([, res]) => {
        setIsDbSaving(false);
        if (res) {
          setLocalDbCount(res.totalCatalogCount ?? getLocalCatalogCount());
        }
      })
      .catch((err) => {
        setIsDbSaving(false);
        console.error('Error saving finalized stock quantities to database:', err);
      });

    setStatusNotification({
      message: `Count Posted! Updated stock for ${updatedCount} product${
        updatedCount === 1 ? '' : 's'
      } (${discrepanciesNoted} discrepanc${
        discrepanciesNoted === 1 ? 'y' : 'ies'
      } noted in report).`,
      type: 'success',
    });
    setTimeout(() => setStatusNotification(null), 5000);
  };

  const handleDeleteAllProducts = () => {
    const countToRemove = Math.max(activeSession.items.length, localDbCount);
    const allSkus = activeSession.items.map((i) => i.sku).filter(Boolean);

    if (isSessionFinalized(activeSession)) {
      const freshWorkspace = createCatalogWorkspaceSession([]);
      activeSessionRef.current = freshWorkspace;
      setSessions(loadAllSessions());
      setActiveSession(freshWorkspace);
    } else {
      const updatedSession: InventorySession = {
        ...activeSession,
        status: 'active',
        isPosted: false,
        postedAt: undefined,
        postedMode: undefined,
        postedItems: undefined,
        items: [],
        history: [],
        updatedAt: new Date().toISOString(),
      };
      handleUpdateSession(updatedSession);
    }
    setSelectedItemForCount(undefined);

    setIsDbSaving(true);
    clearAllProductsFromDb(allSkus, activeSession.id)
      .then(() => {
        setIsDbSaving(false);
        setLocalDbCount(0);
      })
      .catch((err) => {
        setIsDbSaving(false);
        setLocalDbCount(getLocalCatalogCount());
        console.error('Error clearing all products from database:', err);
      });

    setStatusNotification({
      message: `Deleted all ${countToRemove} item${countToRemove === 1 ? '' : 's'} from the session and Local Offline DB.`,
      type: 'info',
    });
    setTimeout(() => setStatusNotification(null), 4000);
  };

  // Commit received stock from ReceiveStockScreen: add receivedQty to expectedQty in catalog
  const handleCommitReceivedStock = (invoice: ReceivingInvoice) => {
    const nowIso = new Date().toISOString();
    const currentIsFinalized = isSessionFinalized(activeSession);
    const updatedCatalog = [...activeSession.items];
    const newHistoryEntries: ScanLogEntry[] = [];
    let updatedCount = 0;
    let addedNewCount = 0;
    let totalUnitsAdded = 0;

    invoice.items.forEach((line) => {
      const cleanSku = line.sku.trim().toLowerCase();
      const cleanZero = cleanSku.replace(/^0+/, '');
      const cleanVendorSku = (line.vendorSku || '').trim().toLowerCase();

      const existingIdx = updatedCatalog.findIndex((item) => {
        const iSku = item.sku.trim().toLowerCase();
        const iVSku = (item.vendorSku || '').trim().toLowerCase();
        if (iSku === cleanSku || (iVSku && iVSku === cleanSku)) return true;
        if (cleanZero && iSku.replace(/^0+/, '') === cleanZero) return true;
        if (cleanVendorSku && (iVSku === cleanVendorSku || iSku === cleanVendorSku)) return true;
        if (
          item.alternateBarcodes &&
          item.alternateBarcodes.some((alt) => {
            const altLower = alt.trim().toLowerCase();
            return (
              altLower === cleanSku ||
              (cleanZero.length > 0 && altLower.replace(/^0+/, '') === cleanZero)
            );
          })
        ) {
          return true;
        }
        return false;
      });

      // Even if receivedQty is 0, if user updated unitsPerCase on an existing catalog item, save it
      if (line.receivedQty <= 0) {
        if (existingIdx >= 0 && line.unitsPerCase !== undefined) {
          updatedCatalog[existingIdx] = {
            ...updatedCatalog[existingIdx],
            unitsPerCase: line.unitsPerCase,
          };
        }
        return;
      }
      totalUnitsAdded += line.receivedQty;

      const effectiveVendor = line.vendor || invoice.vendorName || undefined;

      if (existingIdx >= 0) {
        const prev = updatedCatalog[existingIdx];
        const newExpected = prev.expectedQty + line.receivedQty;
        const newCounted = currentIsFinalized ? 0 : (prev.countedQty || 0) + line.receivedQty;
        const targetLocation = (line.location || prev.location || '').trim();
        const updatedLocationCounts =
          !currentIsFinalized && prev.locationCounts
            ? {
                ...prev.locationCounts,
                ...(targetLocation
                  ? {
                      [targetLocation]:
                        (prev.locationCounts[targetLocation] || 0) + line.receivedQty,
                    }
                  : {}),
              }
            : undefined;
        const mergedAlts = Array.from(
          new Set([...(prev.alternateBarcodes || []), ...(line.alternateBarcodes || [])])
        ).filter((b) => b.trim().toLowerCase() !== prev.sku.trim().toLowerCase());
        const updatedItem: InventoryItem = {
          ...prev,
          caseBarcode: line.caseBarcode || prev.caseBarcode,
          alternateBarcodes: mergedAlts.length > 0 ? mergedAlts : undefined,
          expectedQty: newExpected,
          countedQty: newCounted,
          lastScannedAt: currentIsFinalized ? undefined : nowIso,
          locationCounts: updatedLocationCounts,
          lastImportedQty:
            prev.lastImportedQty !== undefined ? prev.lastImportedQty : prev.expectedQty,
          receivedSinceLastImport: (prev.receivedSinceLastImport || 0) + line.receivedQty,
          vendor: effectiveVendor || prev.vendor,
          vendorSku: line.vendorSku || prev.vendorSku,
          cost: line.cost !== undefined ? line.cost : prev.cost,
          unit: line.unit || prev.unit,
          unitsPerCase: line.unitsPerCase !== undefined ? line.unitsPerCase : prev.unitsPerCase,
        };
        updatedCatalog[existingIdx] = updatedItem;
        updatedCount++;

        if (!currentIsFinalized) {
          newHistoryEntries.push({
            id: `hist_rcv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            timestamp: nowIso,
            itemId: updatedItem.id,
            sku: updatedItem.sku,
            itemName: updatedItem.name,
            qtyChanged: line.receivedQty,
            previousQty: prev.countedQty || 0,
            newQty: newCounted,
            location: targetLocation || undefined,
            actionType: 'receive',
          });
        }
      } else {
        const newItem: InventoryItem = {
          id: `item_rcv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          sku: line.sku.trim(),
          caseBarcode: line.caseBarcode,
          alternateBarcodes: line.alternateBarcodes,
          vendor: effectiveVendor,
          vendorSku: line.vendorSku,
          name: line.name.trim() || `Item ${line.sku}`,
          category: line.category || 'General',
          location: line.location,
          expectedQty: line.receivedQty,
          countedQty: currentIsFinalized ? 0 : line.receivedQty,
          lastScannedAt: currentIsFinalized ? undefined : nowIso,
          cost: line.cost,
          unit: line.unit || 'ea',
          unitsPerCase: line.unitsPerCase,
          isNewItem: false,
          lastImportedQty: 0,
          receivedSinceLastImport: line.receivedQty,
        };
        updatedCatalog.unshift(newItem);
        addedNewCount++;

        if (!currentIsFinalized) {
          newHistoryEntries.push({
            id: `hist_rcv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            timestamp: nowIso,
            itemId: newItem.id,
            sku: newItem.sku,
            itemName: newItem.name,
            qtyChanged: line.receivedQty,
            previousQty: 0,
            newQty: line.receivedQty,
            location: line.location,
            actionType: 'receive',
          });
        }
      }
    });

    const updatedSession: InventorySession = {
      ...activeSession,
      items: updatedCatalog,
      history:
        newHistoryEntries.length > 0
          ? [...newHistoryEntries, ...activeSession.history]
          : activeSession.history,
      updatedAt: nowIso,
    };

    handleUpdateSession(updatedSession);

    setIsDbSaving(true);
    saveImportedProductsToDb(updatedCatalog, {
      id: activeSession.id,
      name: activeSession.name,
      createdAt: activeSession.createdAt,
    })
      .then((res) => {
        setIsDbSaving(false);
        setLocalDbCount(res.totalCatalogCount ?? getLocalCatalogCount());
      })
      .catch((err) => {
        setIsDbSaving(false);
        console.error('Error saving received stock to database:', err);
      });

    setStatusNotification({
      message: `Received +${totalUnitsAdded} units and added to current inventory counts (${updatedCount} updated${
        addedNewCount > 0 ? `, ${addedNewCount} new` : ''
      }) on ${invoice.invoiceNumber}!`,
      type: 'success',
    });
    setTimeout(() => setStatusNotification(null), 5000);
  };

  /**
   * Refreshes app state after a DBF sync (catalog-only: never resets or reconciles sessions)
   * or after a full JSON/Drive database backup restore (fullSessionReload: true).
   */
  const handleRefreshData = (options?: { fullSessionReload?: boolean }) => {
    if (options?.fullSessionReload) {
      Promise.all([
        flushPendingIndexedDbSessionWrites(),
        flushPendingIndexedDbProductWrites(),
      ])
        .then(() => {
          resetSessionsCacheForReload();
          return Promise.all([loadSessionsFromIndexedDb(), loadLocalProductsFromDb()]);
        })
        .then(([idbSessionData, items]) => {
          setLocalDbCount(items.length);
          const reconciled = reconcileSessionsWithIndexedDb(
            idbSessionData.sessions,
            idbSessionData.activeSessionId,
            items
          );
          activeSessionRef.current = reconciled.activeSession;
          setSessions(reconciled.sessions);
          setActiveSession(reconciled.activeSession);
          setCompanyLogo(getCompanyLogo());
          setCompanyName(getCompanyName());
        })
        .catch(() => {});
      return;
    }

    // DBF sync refresh: only refresh catalog metadata/prices/stock into memory without resetting
    // the sessions cache or re-running startup reconciliation (which could resurrect stale/finalized counts).
    flushPendingIndexedDbProductWrites()
      .then(() => {
        const dbProducts = getLocalProductsSync();
        setLocalDbCount(dbProducts.length);
        const currentSession = activeSessionRef.current;
        if (!currentSession || dbProducts.length === 0) return;

        const bySku = new Map<string, InventoryItem>();
        dbProducts.forEach((dbItem) => {
          if (dbItem.sku) {
            bySku.set(dbItem.sku.trim().toLowerCase(), dbItem);
          }
        });

        const currentIsFinalized = isSessionFinalized(currentSession);
        let anyChanged = false;
        const syncedItems = currentSession.items.map((sessionItem) => {
          const key = (sessionItem.sku || '').trim().toLowerCase();
          const dbItem = bySku.get(key);
          if (!dbItem) {
            if (
              currentIsFinalized &&
              (sessionItem.countedQty > 0 || sessionItem.lastScannedAt || sessionItem.locationCounts)
            ) {
              anyChanged = true;
              return {
                ...sessionItem,
                countedQty: 0,
                locationCounts: undefined,
                lastScannedAt: undefined,
              };
            }
            return sessionItem;
          }
          bySku.delete(key);
          if (
            dbItem.expectedQty !== sessionItem.expectedQty ||
            dbItem.cost !== sessionItem.cost ||
            dbItem.previousCost !== sessionItem.previousCost ||
            dbItem.costChangedAt !== sessionItem.costChangedAt ||
            dbItem.costChangeSource !== sessionItem.costChangeSource ||
            dbItem.dayPrice !== sessionItem.dayPrice ||
            dbItem.sellingPrice !== sessionItem.sellingPrice ||
            dbItem.avgDailySales !== sessionItem.avgDailySales ||
            dbItem.totalUnitsSoldTracked !== sessionItem.totalUnitsSoldTracked ||
            dbItem.lastSoldAt !== sessionItem.lastSoldAt ||
            dbItem.vendor !== sessionItem.vendor ||
            dbItem.onOrderQty !== sessionItem.onOrderQty
          ) {
            anyChanged = true;
            return {
              ...sessionItem,
              expectedQty: dbItem.expectedQty,
              cost: dbItem.cost ?? sessionItem.cost,
              previousCost: dbItem.previousCost ?? sessionItem.previousCost,
              costChangedAt: dbItem.costChangedAt ?? sessionItem.costChangedAt,
              costChangeSource: dbItem.costChangeSource ?? sessionItem.costChangeSource,
              dayPrice: dbItem.dayPrice ?? sessionItem.dayPrice,
              sellingPrice: dbItem.sellingPrice ?? sessionItem.sellingPrice,
              avgDailySales: dbItem.avgDailySales ?? sessionItem.avgDailySales,
              totalUnitsSoldTracked:
                dbItem.totalUnitsSoldTracked ?? sessionItem.totalUnitsSoldTracked,
              lastSoldAt: dbItem.lastSoldAt ?? sessionItem.lastSoldAt,
              vendor: dbItem.vendor ?? sessionItem.vendor,
              onOrderQty: dbItem.onOrderQty ?? sessionItem.onOrderQty,
              countedQty: currentIsFinalized ? 0 : sessionItem.countedQty,
              locationCounts: currentIsFinalized ? undefined : sessionItem.locationCounts,
              lastScannedAt: currentIsFinalized ? undefined : sessionItem.lastScannedAt,
            };
          }
          return sessionItem;
        });

        if (bySku.size > 0) {
          anyChanged = true;
          bySku.forEach((newDbItem) => {
            syncedItems.push({
              ...newDbItem,
              countedQty: 0,
              locationCounts: undefined,
              lastScannedAt: undefined,
            });
          });
        }

        if (anyChanged) {
          const updatedSession: InventorySession = {
            ...currentSession,
            items: syncedItems,
            updatedAt: new Date().toISOString(),
          };
          const persisted = updateSession(updatedSession, { skipCatalogDbSave: true });
          activeSessionRef.current = persisted;
          setActiveSession(persisted);
          setSessions(loadAllSessions());
        }
      })
      .catch(() => {});
  };

  return (
    <BluetoothSoftKeyboardProvider>
      <div className="min-h-[var(--app-height,100dvh)] w-full bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-amber-500 selection:text-slate-950">
      {isInternalPoModalOpen ? (
        <InternalPoUploadModal
          session={activeSession}
          companyLogo={companyLogo}
          onClose={() => setIsInternalPoModalOpen(false)}
          onCommittedPo={(updatedCatalog, po) => {
            handleBulkSaveProducts(updatedCatalog);
            showStatusNotification({
              message: `Imported ${po.destination} PO #${po.poNumber} (${po.totalUnits} units recorded as sales)`,
              type: 'success',
            });
          }}
          onOpenSalesReport={() => {
            setIsInternalPoModalOpen(false);
            setReportsInitialTab('top_sellers');
            setCurrentScreen('reports');
          }}
        />
      ) : isSalesCsvModalOpen ? (
        <SalesCsvUploadModal
          session={activeSession}
          companyLogo={companyLogo}
          onClose={() => setIsSalesCsvModalOpen(false)}
          onCommittedSales={(updatedCatalog, summary) => {
            handleBulkSaveProducts(updatedCatalog);
            showStatusNotification({
              message: `Uploaded ${summary.totalUnitsSold.toLocaleString()} units sold across ${summary.uniqueSkusSold} items`,
              type: 'success',
            });
          }}
          onOpenTopSellersReport={() => {
            setIsSalesCsvModalOpen(false);
            setReportsInitialTab('top_sellers');
            setCurrentScreen('reports');
          }}
        />
      ) : currentScreen === 'settings' ? (
        <SettingsScreen
          companyLogo={companyLogo}
          onUpdateCompanyLogo={setCompanyLogo}
          companyName={companyName}
          onUpdateCompanyName={setCompanyName}
          counterName={activeSession.counterName || getCounterName()}
          onUpdateCounterName={(newCounter) => {
            handleUpdateSession({
              ...activeSession,
              counterName: newCounter || undefined,
              updatedAt: new Date().toISOString(),
            });
          }}
          localDbCount={localDbCount}
          sessionItemCount={activeSession.items.length}
          sessionItems={activeSession.items}
          initialSubPage={settingsInitialSubPage}
          onRemoveCategoryFromProducts={(removedCat) => {
            const lowerRemoved = removedCat.trim().toLowerCase();
            if (!lowerRemoved || lowerRemoved === 'uncategorized') return;
            const hasMatching = activeSession.items.some(
              (item) => (item.category || '').trim().toLowerCase() === lowerRemoved
            );
            if (hasMatching) {
              const updatedItems = activeSession.items.map((item) =>
                (item.category || '').trim().toLowerCase() === lowerRemoved
                  ? { ...item, category: 'Uncategorized' }
                  : item
              );
              handleBulkSaveProducts(updatedItems);
            }
          }}
          onRemoveItemTypeFromProducts={(removedItemType) => {
            const lowerRemoved = removedItemType.trim().toLowerCase();
            if (!lowerRemoved) return;
            const localCatalog = getLocalProductsSync();
            const matchingCatalogItems = localCatalog
              .filter((item) => (item.itemType || '').trim().toLowerCase() === lowerRemoved)
              .map((item) => ({ ...item, itemType: undefined }));

            const hasMatchingInSession = activeSession.items.some(
              (item) => (item.itemType || '').trim().toLowerCase() === lowerRemoved
            );
            if (hasMatchingInSession) {
              const updatedItems = activeSession.items.map((item) =>
                (item.itemType || '').trim().toLowerCase() === lowerRemoved
                  ? { ...item, itemType: undefined }
                  : item
              );
              handleBulkSaveProducts(updatedItems);
            } else if (matchingCatalogItems.length > 0) {
              void saveImportedProductsToDb(matchingCatalogItems, {
                id: activeSession.id,
                name: activeSession.name,
                createdAt: activeSession.createdAt,
              });
            }
          }}
          onUpdateVendorOnProducts={({ oldName, newName, vendorId }) => {
            const lowerOld = (oldName || '').trim().toLowerCase();
            const cleanId = (vendorId || '').trim();
            const cleanNew = newName != null ? newName.trim() : null;
            const matchesTarget = (raw?: string) => {
              const trimmed = (raw || '').trim();
              if (!trimmed) return false;
              if (lowerOld && trimmed.toLowerCase() === lowerOld) return true;
              if (cleanId && valuesMatchVendorId(trimmed, cleanId)) return true;
              return false;
            };
            const hasMatching = activeSession.items.some((item) => matchesTarget(item.vendor));
            if (hasMatching) {
              const updatedItems = activeSession.items.map((item) =>
                matchesTarget(item.vendor)
                  ? { ...item, vendor: cleanNew || undefined }
                  : item
              );
              handleBulkSaveProducts(updatedItems);
            }
          }}
          onOpenCategoryInProducts={(category) => {
            applyCategoryFilterToProductsScreen(category);
            setPreviousScreen('settings');
            setCurrentScreen('products');
          }}
          onOpenItemTypeInProducts={(itemType) => {
            applyItemTypeFilterToProductsScreen(itemType);
            setPreviousScreen('settings');
            setCurrentScreen('products');
          }}
          isDbSaving={isDbSaving}
          onBack={() => {
            setSettingsInitialSubPage(undefined);
            setCurrentScreen('main');
          }}
          onOpenLocations={() => {
            setPreviousScreen('settings');
            setCurrentScreen('locations');
          }}
          onOpenDbSafety={() => {
            setPreviousScreen('settings');
            setCurrentScreen('database');
          }}
          onOpenDeleteAllScreen={() => setCurrentScreen('delete_all')}
        />
      ) : currentScreen === 'database' ? (
        <DatabaseToolsScreen
          session={activeSession}
          localDbCount={localDbCount}
          isDbSaving={isDbSaving}
          companyLogo={companyLogo}
          currentUser={currentUser}
          onBack={() => setCurrentScreen(previousScreen === 'settings' ? 'settings' : 'main')}
          onOpenImport={() => setIsImportModalOpen(true)}
          onOpenQuantityUpload={() => setIsQuantityModalOpen(true)}
          onOpenExport={() => setIsExportModalOpen(true)}
          onSyncFromDb={handleSyncFromDb}
          onOpenDeleteAllScreen={() => setCurrentScreen('delete_all')}
          onSignInGoogle={handleSignInGoogle}
          onSignOutGoogle={handleSignOutGoogle}
          onRefreshData={handleRefreshData}
        />
      ) : currentScreen === 'delete_all' ? (
        <DeleteAllScreen
          session={activeSession}
          localDbCount={localDbCount}
          isDbSaving={isDbSaving}
          companyLogo={companyLogo}
          onBack={() => setCurrentScreen('database')}
          onOpenDbSafety={() => setCurrentScreen('database')}
          onResetAllCounts={handleResetAllCounts}
          onDeleteAllProducts={handleDeleteAllProducts}
        />
      ) : currentScreen === 'count' ? (
        <CountScreen
          session={activeSession}
          allSessions={sessions}
          companyLogo={companyLogo}
          isDbSaving={isDbSaving}
          localDbCount={localDbCount}
          initialItem={selectedItemForCount}
          initialViewMode={countViewMode}
          onUpdateSession={handleUpdateSession}
          onSelectSession={handleSelectSession}
          onCreateNewSession={handleCreateNewSession}
          onDeleteSession={handleDeleteSession}
          onBackToMain={() => {
            setCountViewMode('hub');
            setSelectedItemForCount(undefined);
            setCurrentScreen('main');
          }}
          onOpenDbSafety={() => setCurrentScreen('database')}
          onOpenAddProduct={(code, currentItem) => handleOpenAddProductModal(code, currentItem)}
          onEditProduct={handleOpenEditProductModal}
          onSaveNewItemToDb={handlePersistSingleItemToDb}
          onOpenQuantityUpload={() => setIsQuantityModalOpen(true)}
          onSyncDbfOnNewCount={() => {
            showStatusNotification(
              {
                message: 'Syncing expected quantities from PRODUCT.DBF...',
                type: 'info',
              },
              3500
            );
            syncProductDbfForNewCount().catch((err: any) => {
              showStatusNotification(
                {
                  message: `${
                    err?.message || 'Could not sync PRODUCT.DBF automatically.'
                  } Opening manual quantity upload...`,
                  type: 'info',
                },
                5500
              );
              setIsQuantityModalOpen(true);
            });
          }}
          onOpenFinalizeCounts={() => setIsFinalizeModalOpen(true)}
        />
      ) : currentScreen === 'products' ? (
        <ProductsScreen
          session={activeSession}
          allSessions={sessions}
          companyLogo={companyLogo}
          currentUser={currentUser}
          isDbSaving={isDbSaving}
          localDbCount={localDbCount}
          onBack={() => setCurrentScreen('main')}
          onSignInGoogle={handleSignInGoogle}
          onSignOutGoogle={handleSignOutGoogle}
          onSyncFromDb={handleSyncFromDb}
          onSelectSession={handleSelectSession}
          onOpenCountScreen={handleOpenCountScreen}
          onOpenImport={() => setIsImportModalOpen(true)}
          onOpenQuantityUpload={() => setIsQuantityModalOpen(true)}
          onOpenExport={() => setIsExportModalOpen(true)}
          onOpenAddProduct={() => handleOpenAddProductModal()}
          onEditProductModal={handleOpenEditProductModal}
          onSaveEditedProduct={(prod, prevSku) =>
            handleAddProduct(prod, { keepOpen: true, previousSku: prevSku })
          }
          onBulkSaveProducts={handleBulkSaveProducts}
          onDeleteProducts={handleDeleteProducts}
          onOpenApkModal={() => setIsApkModalOpen(true)}
          onOpenLotTracker={() => {
            setPreviousScreen('products');
            setCurrentScreen('lot_tracker');
          }}
          onOpenDbSafety={() => setCurrentScreen('database')}
          onUpdateSession={handleUpdateSession}
          onCreateNewSession={handleCreateNewSession}
        />
      ) : currentScreen === 'reports' ? (
        <ReportsScreen
          session={activeSession}
          allSessions={sessions}
          companyLogo={companyLogo}
          isDbSaving={isDbSaving}
          localDbCount={localDbCount}
          initialTab={reportsInitialTab}
          initialSalesSubView={reportsInitialSalesSubView}
          onBack={() => {
            setReportsInitialTab(undefined);
            setReportsInitialSalesSubView(undefined);
            setCurrentScreen('main');
          }}
          onSelectSession={handleSelectSession}
          onOpenCountScreen={handleOpenCountScreen}
          onEditProductModal={handleOpenEditProductModal}
          onOpenExport={() => setIsExportModalOpen(true)}
          onOpenDbSafety={() => setCurrentScreen('database')}
          onUpdateSession={handleUpdateSession}
          onOpenFinalizeCounts={() => setIsFinalizeModalOpen(true)}
          onOpenLotTracker={() => {
            setPreviousScreen('reports');
            setCurrentScreen('lot_tracker');
          }}
          onOpenScanToOrder={() => {
            setPreviousScreen('reports');
            setReplenishmentInitialView('order');
            setCurrentScreen('replenishment');
          }}
          onOpenAutoReorder={() => {
            setPreviousScreen('reports');
            setReplenishmentInitialView('reorder');
            setCurrentScreen('replenishment');
          }}
        />
      ) : currentScreen === 'sales_reorder' ? (
        <SalesAndReorderScreen
          session={activeSession}
          companyLogo={companyLogo}
          companyName={companyName}
          initialMode={salesReorderMode}
          onBack={() =>
            setCurrentScreen(
              previousScreen === 'replenishment' ? 'replenishment' : 'main'
            )
          }
          onEditProductModal={handleOpenEditProductModal}
          onOpenScanToOrder={() => {
            setPreviousScreen('sales_reorder');
            setReplenishmentInitialView('order');
            setCurrentScreen('replenishment');
          }}
          onOpenSalesForecast={() => {
            setPreviousScreen('sales_reorder');
            setReportsInitialTab('top_sellers');
            setReportsInitialSalesSubView('forecast');
            setCurrentScreen('reports');
          }}
        />
      ) : currentScreen === 'receive_stock' ? (
        <ReceiveStockScreen
          session={activeSession}
          companyLogo={companyLogo}
          onBack={() => setCurrentScreen('main')}
          onCommitReceivedStock={handleCommitReceivedStock}
          onLinkBarcodeToCatalogItem={(item, newBarcode) => {
            const cleanNew = newBarcode.trim();
            if (!cleanNew) return;
            const existingAlts = item.alternateBarcodes || [];
            if (
              item.sku.trim().toLowerCase() === cleanNew.toLowerCase() ||
              existingAlts.some((b) => b.trim().toLowerCase() === cleanNew.toLowerCase())
            ) {
              return;
            }
            const updatedItem: InventoryItem = {
              ...item,
              alternateBarcodes: [...existingAlts, cleanNew],
            };
            handleAddProduct(updatedItem, { keepOpen: true });
          }}
          onUpdateProductUnitsPerCase={(sku, unitsPerCase) => {
            const cleanSku = sku.trim().toLowerCase();
            if (!cleanSku) return;
            const cleanZero = cleanSku.replace(/^0+/, '');
            const existingItem = activeSession.items.find((item) => {
              const iSku = item.sku.trim().toLowerCase();
              const iVSku = (item.vendorSku || '').trim().toLowerCase();
              if (iSku === cleanSku || (iVSku && iVSku === cleanSku)) return true;
              if (cleanZero && iSku.replace(/^0+/, '') === cleanZero) return true;
              if (
                item.alternateBarcodes &&
                item.alternateBarcodes.some((alt) => {
                  const altLower = alt.trim().toLowerCase();
                  return (
                    altLower === cleanSku ||
                    (cleanZero.length > 0 && altLower.replace(/^0+/, '') === cleanZero)
                  );
                })
              ) {
                return true;
              }
              return false;
            });
            if (existingItem && existingItem.unitsPerCase !== unitsPerCase) {
              handleAddProduct(
                {
                  ...existingItem,
                  unitsPerCase,
                },
                { keepOpen: true }
              );
            }
          }}
        />
      ) : currentScreen === 'replenishment' ? (
        <ReplenishmentScreen
          session={activeSession}
          companyLogo={companyLogo}
          companyName={companyName}
          initialView={replenishmentInitialView}
          onBack={() => {
            setReplenishmentInitialView('hub');
            setCurrentScreen('main');
          }}
          onOpenAddProduct={(barcode) => handleOpenAddProductModal(barcode)}
          onEditProductModal={handleOpenEditProductModal}
          onOpenSalesForecast={() => {
            setPreviousScreen('replenishment');
            setReportsInitialTab('top_sellers');
            setReportsInitialSalesSubView('forecast');
            setCurrentScreen('reports');
          }}
          onBulkSaveProducts={handleBulkSaveProducts}
        />
      ) : currentScreen === 'locations' ? (
        <LocationsScreen
          session={activeSession}
          companyLogo={companyLogo}
          onBack={() => setCurrentScreen(previousScreen === 'settings' ? 'settings' : 'main')}
          onUpdateSession={handleUpdateSession}
          onBulkSaveProducts={(updatedProducts) => handleBulkSaveProducts(updatedProducts)}
          onOpenCountAtLocation={() => {
            ensureActiveCountSessionForScanning();
            setSelectedItemForCount(undefined);
            setCountViewMode('scanner');
            setCurrentScreen('count');
          }}
        />
      ) : currentScreen === 'lot_tracker' ? (
        <LotTrackerScreen
          session={activeSession}
          companyLogo={companyLogo}
          companyName={companyName}
          onBack={() =>
            setCurrentScreen(
              previousScreen === 'products' || previousScreen === 'reports'
                ? previousScreen
                : 'main'
            )
          }
        />
      ) : currentScreen === 'edit_product' ? (
        <ProductEditScreen
          session={activeSession}
          initialBarcode={addProductInitialBarcode}
          editingProduct={editingProductForModal}
          companyLogo={companyLogo}
          isDbSaving={isDbSaving}
          localDbCount={localDbCount}
          onAddProduct={handleAddProduct}
          onDeleteProduct={(item) => {
            handleDeleteProducts([item.id], [item.sku]);
            setEditingProductForModal(null);
            setCurrentScreen(previousScreen);
          }}
          onBack={() => {
            setEditingProductForModal(null);
            setCurrentScreen(previousScreen);
          }}
          onOpenDbSafety={() => setCurrentScreen('database')}
        />
      ) : (
        <MainScreen
          session={activeSession}
          companyLogo={companyLogo}
          companyName={companyName}
          isDbSaving={isDbSaving}
          localDbCount={localDbCount}
          onOpenCountScreen={() => handleOpenCountScreen()}
          onOpenReceiveStock={() => setCurrentScreen('receive_stock')}
          onOpenProducts={() => setCurrentScreen('products')}
          onOpenReplenishment={() => {
            setReplenishmentInitialView('hub');
            setCurrentScreen('replenishment');
          }}
          onOpenReports={() => setCurrentScreen('reports')}
          onOpenLotTracker={() => {
            setPreviousScreen('main');
            setCurrentScreen('lot_tracker');
          }}
          onOpenSettings={() => {
            setPreviousScreen('main');
            setSettingsInitialSubPage(undefined);
            setCurrentScreen('settings');
          }}
        />
      )}

      {/* Database Safety, Protection & Backup Modal */}
      {isDbSafetyModalOpen && (
        <DatabaseSafetyModal
          isOpen={isDbSafetyModalOpen}
          onClose={() => setIsDbSafetyModalOpen(false)}
          localDbCount={localDbCount}
          session={activeSession}
          currentUser={currentUser}
          onSyncFromDb={handleSyncFromDb}
          onOpenDeleteAllScreen={() => setCurrentScreen('delete_all')}
          onRefreshData={handleRefreshData}
        />
      )}

      {/* Add / Edit Product Directly From App Modal */}
      {isAddProductModalOpen && (
        <AddProductModal
          key={editingProductForModal ? 'edit-product-modal' : addProductInitialBarcode || 'new-product-modal'}
          session={activeSession}
          initialBarcode={addProductInitialBarcode}
          editingProduct={editingProductForModal}
          onAddProduct={handleAddProduct}
          onDeleteProduct={(item) => handleDeleteProducts([item.id], [item.sku])}
          onClose={() => {
            setIsAddProductModalOpen(false);
            setEditingProductForModal(null);
          }}
        />
      )}

      {/* CSV Full Catalog Import Modal */}
      {isImportModalOpen && (
        <ImportModal
          existingItems={activeSession.items}
          onImport={handleImportItems}
          onClose={() => setIsImportModalOpen(false)}
          onSwitchToQuantityUpload={() => {
            setIsImportModalOpen(false);
            setIsQuantityModalOpen(true);
          }}
        />
      )}

      {/* Upload Just Quantities for Existing Products Modal */}
      {isQuantityModalOpen && (
        <QuantityUploadModal
          session={activeSession}
          onApplyQuantities={handleApplyQuantities}
          onClose={() => setIsQuantityModalOpen(false)}
          onSwitchToFullImport={() => {
            setIsQuantityModalOpen(false);
            setIsImportModalOpen(true);
          }}
          onSyncFromDb={handleSyncFromDb}
          onOpenAutoPosSync={() => setIsDbSafetyModalOpen(true)}
        />
      )}

      {/* Export Finished Inventories Modal (Google Drive & CSV) */}
      {isExportModalOpen && (
        <ExportModal
          session={activeSession}
          onClose={() => setIsExportModalOpen(false)}
        />
      )}

      {/* Finalize Inventory Counts Modal */}
      {isFinalizeModalOpen && (
        <FinalizeCountsModal
          isOpen={isFinalizeModalOpen}
          session={activeSession}
          onClose={() => setIsFinalizeModalOpen(false)}
          onConfirm={handleFinalizeCounts}
        />
      )}

      {/* Post-Finalize Export Counts Prompt Modal */}
      {postFinalizeExportPrompt && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
          <div className="my-auto mx-auto w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-extrabold text-white leading-tight">
                    Counts Finalized
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5 font-mono truncate max-w-[240px]">
                    {postFinalizeExportPrompt.sessionName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setPostFinalizeExportPrompt(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3.5 space-y-1.5 text-xs text-slate-300">
              <p className="leading-relaxed">
                Updated official stock quantities for{' '}
                <strong className="text-emerald-400 font-mono">
                  {postFinalizeExportPrompt.updatedCount}
                </strong>{' '}
                product{postFinalizeExportPrompt.updatedCount === 1 ? '' : 's'} (
                <strong className="text-amber-400 font-mono">
                  {postFinalizeExportPrompt.discrepanciesNoted}
                </strong>{' '}
                discrepanc{postFinalizeExportPrompt.discrepanciesNoted === 1 ? 'y' : 'ies'} noted).
              </p>
              <p className="font-bold text-white pt-1">
                Do you want to export your finalized counts now?
              </p>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setPostFinalizeExportPrompt(null);
                }}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
              >
                No, Not Now
              </button>
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  setPostFinalizeExportPrompt(null);
                  setIsExportModalOpen(true);
                }}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-lg shadow-amber-500/20"
              >
                <Download className="w-4 h-4 stroke-[2.5]" />
                <span>Yes, Export Counts</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Android APK & Mobile App Generation Modal */}
      {isApkModalOpen && (
        <ApkExportModal
          isOpen={isApkModalOpen}
          onClose={() => setIsApkModalOpen(false)}
        />
      )}

      {/* Post-Import Sales Delta Summary Modal */}
      {importSalesSummary && (
        <ImportSalesDeltaModal
          summary={importSalesSummary}
          onClose={() => setImportSalesSummary(null)}
          onOpenTopSellersReport={() => {
            setImportSalesSummary(null);
            setReportsInitialTab('top_sellers');
            setCurrentScreen('reports');
          }}
          onOpenAutoReorder={() => {
            setImportSalesSummary(null);
            setReplenishmentInitialView('reorder');
            setCurrentScreen('replenishment');
          }}
          onEditProductModal={(item) => {
            setImportSalesSummary(null);
            handleOpenEditProductModal(item);
          }}
        />
      )}

      {/* Status Toast Notification */}
      {statusNotification && (
        <div
          className={`fixed bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] left-1/2 -translate-x-1/2 z-[10000] max-w-[92vw] w-max flex items-center gap-2.5 px-4 py-3 rounded-2xl font-bold text-xs sm:text-sm shadow-2xl backdrop-blur-sm animate-in fade-in slide-in-from-bottom-3 duration-200 ${
            statusNotification.type === 'success'
              ? 'bg-emerald-500/95 text-slate-950'
              : statusNotification.type === 'error'
              ? 'bg-rose-500/95 text-white'
              : 'bg-amber-500/95 text-slate-950'
          }`}
        >
          {statusNotification.type === 'error' ? (
            <AlertCircle className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
          )}
          <span className="truncate max-w-[75vw]">{statusNotification.message}</span>
          <button
            onClick={() => {
              if (notificationTimeoutRef.current !== null) {
                window.clearTimeout(notificationTimeoutRef.current);
                notificationTimeoutRef.current = null;
              }
              setStatusNotification(null);
            }}
            className="w-5 h-5 rounded-full hover:bg-black/10 flex items-center justify-center transition-colors ml-1 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      </div>
    </BluetoothSoftKeyboardProvider>
  );
}
