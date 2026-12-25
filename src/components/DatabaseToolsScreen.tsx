import React, { useState, useEffect, useLayoutEffect } from 'react';
import {
  ShieldCheck,
  Database,
  Download,
  Upload,
  RefreshCw,
  HardDrive,
  Cloud,
  CheckCircle2,
  AlertCircle,
  Hash,
  Info,
  Trash2,
  FileSpreadsheet,
  ExternalLink,
  FolderSync,
  FileCode,
  Copy,
  Check,
  MapPin,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { InventorySession } from '../types/inventory';
import {
  ensurePersistentStorage,
  exportFullDatabaseBackup,
  restoreFullDatabaseBackup,
  exportProductLocationsBackup,
  restoreProductLocationsBackup,
} from '../services/localProductDb';
import {
  downloadJsonBackupFile,
  downloadWindowsBatScriptFile,
  shareInventoryFile,
} from '../utils/csvParser';
import {
  DRIVE_BACKUP_FILENAME,
  DriveBackupFileMeta,
  DriveSnapshotInspectResult,
  SavedDriveSyncMeta,
  MicroBizPosSyncConfig,
  MicroBizPollingInterval,
  findExistingDriveBackupFile,
  saveDatabaseSnapshotToGoogleDrive,
  fetchDatabaseSnapshotFromGoogleDrive,
  getDriveAutoSyncEnabled,
  setDriveAutoSyncEnabled,
  getSavedDriveSyncMeta,
  onDriveSyncStateChanged,
  getMicroBizPosSyncConfig,
  saveMicroBizPosSyncConfig,
  onMicroBizPosSyncStateChanged,
  syncMicroBizFromGoogleDriveSharedLink,
  syncMicroBizFromLocalBuffer,
  syncMicroBizInvoiceDbfFromSharedLink,
  syncMicroBizPoHiFromSharedLink,
  syncMicroBizSalesFromLocalBuffer,
  syncMicroBizPoHiFromLocalBuffer,
  checkAndPullMicroBizPosStock,
  generateWindowsSingleFilePosSyncBatScript,
  generateWindowsTaskSchedulerCommand,
  uploadBlobToGoogleDrive,
} from '../services/googleDrive';
import {
  googleSignIn,
  hasCachedDriveToken,
  onDriveTokenChanged,
  formatGoogleAuthError,
} from '../services/auth';
import { soundFx } from '../utils/audio';
import { readFileAsTailTrimmedDbfBuffer } from '../utils/dbfParser';
import { AppTopBar } from './AppTopBar';

interface DatabaseToolsScreenProps {
  session: InventorySession;
  localDbCount: number;
  isDbSaving?: boolean;
  companyLogo?: string | null;
  currentUser?: User | null;
  onBack: () => void;
  onOpenImport: () => void;
  onOpenQuantityUpload: () => void;
  onOpenSalesCsvUpload?: () => void;
  onOpenExport: () => void;
  onSyncFromDb: () => void;
  onOpenDeleteAllScreen: () => void;
  onRefreshData?: (options?: { fullSessionReload?: boolean }) => void;
  onSignInGoogle?: () => void;
  onSignOutGoogle?: () => void;
}

export function DatabaseToolsScreen({
  session,
  localDbCount,
  isDbSaving,
  companyLogo,
  currentUser,
  onBack,
  onOpenImport,
  onOpenQuantityUpload,
  onOpenExport,
  onSyncFromDb,
  onOpenDeleteAllScreen,
  onRefreshData,
  onSignInGoogle,
  onSignOutGoogle,
}: DatabaseToolsScreenProps) {
  const [isPersisted, setIsPersisted] = useState<boolean | null>(null);
  const [storageEstimate, setStorageEstimate] = useState<{ quota?: number; usage?: number }>({});
  const [isExportingBackup, setIsExportingBackup] = useState<boolean>(false);
  const [isRestoring, setIsRestoring] = useState<boolean>(false);
  const [notification, setNotification] = useState<{
    message: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');

  // Google Drive Backup, Restore & Auto-Sync State
  const [hasDriveToken, setHasDriveToken] = useState<boolean>(() => hasCachedDriveToken());
  const [autoSyncEnabled, setAutoSyncEnabled] = useState<boolean>(() => getDriveAutoSyncEnabled());
  const [driveSyncMeta, setDriveSyncMeta] = useState<SavedDriveSyncMeta | null>(() =>
    getSavedDriveSyncMeta()
  );
  const [isDriveSyncing, setIsDriveSyncing] = useState<boolean>(false);
  const [isCheckingDriveBackup, setIsCheckingDriveBackup] = useState<boolean>(false);
  const [isCheckingDriveRestore, setIsCheckingDriveRestore] = useState<boolean>(false);
  const [isConnectingDrive, setIsConnectingDrive] = useState<boolean>(false);
  const [isExportingLocations, setIsExportingLocations] = useState<boolean>(false);
  const [isRestoringLocations, setIsRestoringLocations] = useState<boolean>(false);

  // Explicit user confirmation states for Google Drive mutations / restores
  const [pendingDriveOverwrite, setPendingDriveOverwrite] = useState<DriveBackupFileMeta | null>(
    null
  );
  const [pendingDriveRestore, setPendingDriveRestore] = useState<DriveSnapshotInspectResult | null>(
    null
  );
  const [driveRestoreMode, setDriveRestoreMode] = useState<'merge' | 'replace'>('merge');

  // Automated POS (INVOICE.DBF & PO_HI.DBF) Auto-Sync State
  const [posConfig, setPosConfig] = useState<MicroBizPosSyncConfig>(() =>
    getMicroBizPosSyncConfig()
  );
  const [isPosPolling, setIsPosPolling] = useState<boolean>(false);
  const [invoiceDbfLinkInput, setInvoiceDbfLinkInput] = useState<string>(
    () => getMicroBizPosSyncConfig().invoiceDbfSharedUrl || ''
  );
  const [poHiDbfLinkInput, setPoHiDbfLinkInput] = useState<string>(
    () => getMicroBizPosSyncConfig().poHiDbfSharedUrl || ''
  );
  const [productDbfLinkInput, setProductDbfLinkInput] = useState<string>(
    () => getMicroBizPosSyncConfig().gdriveSharedUrl || ''
  );
  const [isSyncingInvoiceDbf, setIsSyncingInvoiceDbf] = useState<boolean>(false);
  const [isSyncingPoHiDbf, setIsSyncingPoHiDbf] = useState<boolean>(false);
  const [isSyncingProductDbf, setIsSyncingProductDbf] = useState<boolean>(false);
  const [showWindowsScriptHelper, setShowWindowsScriptHelper] = useState<boolean>(false);
  const [winPosFilePath, setWinPosFilePath] = useState<string>(
    'C:\\Program Files (x86)\\Microbiz\\Business\\invoice.dbf'
  );
  const [winCloudFolder, setWinCloudFolder] = useState<string>('G:\\My Drive');
  const [copiedTaskCmd, setCopiedTaskCmd] = useState<boolean>(false);
  const [copiedBatScript, setCopiedBatScript] = useState<boolean>(false);
  const [isSavingBatToDrive, setIsSavingBatToDrive] = useState<boolean>(false);

  const totalItems = session.items.length;

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, 0);
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, []);

  useEffect(() => {
    ensurePersistentStorage().then((status) => {
      setIsPersisted(status.persisted);
      setStorageEstimate({ quota: status.quota, usage: status.usage });
    });

    const unsubToken = onDriveTokenChanged((token) => {
      setHasDriveToken(Boolean(token));
    });

    const unsubSync = onDriveSyncStateChanged((meta, syncing) => {
      setDriveSyncMeta(meta);
      setIsDriveSyncing(syncing);
    });

    const unsubPos = onMicroBizPosSyncStateChanged((cfg, polling) => {
      setPosConfig(cfg);
      setIsPosPolling(polling);
    });

    return () => {
      unsubToken();
      unsubSync();
      unsubPos();
    };
  }, []);


  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'info', duration = 5000) => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), duration);
  };

  const handleConnectGoogleDrive = async () => {
    setIsConnectingDrive(true);
    soundFx.playKeyClick();
    try {
      const result = await googleSignIn();
      if (result) {
        setHasDriveToken(true);
        soundFx.playCountConfirmed();
        showToast(
          `Connected Google Drive as ${result.user.displayName || result.user.email}!`,
          'success'
        );
      }
    } catch (err: any) {
      const formatted = formatGoogleAuthError(err);
      showToast(formatted.message, 'error', 7000);
    } finally {
      setIsConnectingDrive(false);
    }
  };

  const handleToggleAutoSync = async (checked: boolean) => {
    soundFx.playKeyClick();
    if (checked && !hasDriveToken) {
      setIsConnectingDrive(true);
      try {
        const result = await googleSignIn();
        if (!result) {
          setIsConnectingDrive(false);
          return;
        }
        setHasDriveToken(true);
      } catch (err: any) {
        setIsConnectingDrive(false);
        const formatted = formatGoogleAuthError(err);
        showToast(formatted.message, 'error', 7000);
        return;
      }
      setIsConnectingDrive(false);
    }

    setAutoSyncEnabled(checked);
    setDriveAutoSyncEnabled(checked);
    showToast(
      checked
        ? 'Google Drive Auto-Sync enabled. Changes will automatically back up to Google Drive.'
        : 'Google Drive Auto-Sync turned off. Manual backup and restore remain available.',
      checked ? 'success' : 'info'
    );
  };

  const handleInitiateDriveBackup = async () => {
    soundFx.playKeyClick();
    setPendingDriveRestore(null);

    if (!hasDriveToken) {
      setIsConnectingDrive(true);
      try {
        const result = await googleSignIn();
        if (!result) {
          setIsConnectingDrive(false);
          return;
        }
        setHasDriveToken(true);
      } catch (err: any) {
        setIsConnectingDrive(false);
        const formatted = formatGoogleAuthError(err);
        showToast(formatted.message, 'error', 7000);
        return;
      }
      setIsConnectingDrive(false);
    }

    setIsCheckingDriveBackup(true);
    try {
      const existingFile = await findExistingDriveBackupFile();
      if (existingFile) {
        // Require explicit user confirmation before overwriting existing Google Drive file
        setPendingDriveOverwrite(existingFile);
      } else {
        // No existing file in Drive — create new snapshot file immediately
        await executeDriveBackup();
      }
    } catch (err: any) {
      console.error('Drive backup check error:', err);
      showToast(err.message || 'Failed to check Google Drive backup status.', 'error');
    } finally {
      setIsCheckingDriveBackup(false);
    }
  };

  const executeDriveBackup = async (existingFileId?: string) => {
    setPendingDriveOverwrite(null);
    setIsCheckingDriveBackup(true);
    try {
      const res = await saveDatabaseSnapshotToGoogleDrive(existingFileId);
      soundFx.playCountConfirmed();
      showToast(
        `${res.updatedExisting ? 'Updated' : 'Saved'} "${res.name}" (${res.totalProducts} products) in your Google Drive.`,
        'success'
      );
    } catch (err: any) {
      console.error('Drive backup error:', err);
      soundFx.playNotFound();
      showToast(err.message || 'Failed to save database backup to Google Drive.', 'error');
    } finally {
      setIsCheckingDriveBackup(false);
    }
  };

  const handleInitiateDriveRestore = async () => {
    soundFx.playKeyClick();
    setPendingDriveOverwrite(null);

    if (!hasDriveToken) {
      setIsConnectingDrive(true);
      try {
        const result = await googleSignIn();
        if (!result) {
          setIsConnectingDrive(false);
          return;
        }
        setHasDriveToken(true);
      } catch (err: any) {
        setIsConnectingDrive(false);
        const formatted = formatGoogleAuthError(err);
        showToast(formatted.message, 'error', 7000);
        return;
      }
      setIsConnectingDrive(false);
    }

    setIsCheckingDriveRestore(true);
    try {
      const inspectResult = await fetchDatabaseSnapshotFromGoogleDrive();
      setPendingDriveRestore(inspectResult);
    } catch (err: any) {
      console.error('Drive restore check error:', err);
      soundFx.playNotFound();
      showToast(err.message || 'Could not find a backup file in your Google Drive.', 'error');
    } finally {
      setIsCheckingDriveRestore(false);
    }
  };

  const executeConfirmDriveRestore = async () => {
    if (!pendingDriveRestore) return;
    setIsRestoring(true);
    soundFx.playKeyClick();

    try {
      const res = await restoreFullDatabaseBackup(
        pendingDriveRestore.jsonString,
        driveRestoreMode
      );
      setPendingDriveRestore(null);
      soundFx.playCountConfirmed();
      showToast(res.message, 'success');
      if (onRefreshData) {
        onRefreshData({ fullSessionReload: true });
      }
    } catch (err: any) {
      console.error('Drive restore error:', err);
      soundFx.playNotFound();
      showToast(err.message || 'Failed to restore from Google Drive backup.', 'error');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleExportBackup = async () => {
    setIsExportingBackup(true);
    soundFx.playKeyClick();
    try {
      const json = await exportFullDatabaseBackup();
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `scancount_database_backup_${dateStr}.json`;
      const result = await downloadJsonBackupFile(json, filename);

      soundFx.playCountConfirmed();
      showToast(
        result === 'shared'
          ? 'Database backup ready to save or share on your Android device!'
          : 'Database backup downloaded to your device Downloads folder!',
        'success'
      );
    } catch (err: any) {
      console.error('Backup export error:', err);
      showToast(`Failed to export backup: ${err.message || 'Unknown error'}`, 'error');
    } finally {
      setIsExportingBackup(false);
    }
  };

  const handleShareBackup = async () => {
    setIsExportingBackup(true);
    soundFx.playKeyClick();
    try {
      const json = await exportFullDatabaseBackup();
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `scancount_database_backup_${dateStr}.json`;
      const blob = new Blob([json], { type: 'application/json' });
      const res = await shareInventoryFile(blob, filename, 'ScanCount Pro Database Backup');
      soundFx.playCountConfirmed();
      showToast(
        res === 'shared'
          ? 'Opened share sheet for database backup (.json).'
          : 'Database backup downloaded to your device.',
        'success'
      );
    } catch (err: any) {
      console.error('Backup share error:', err);
      showToast(`Failed to share backup: ${err.message || 'Unknown error'}`, 'error');
    } finally {
      setIsExportingBackup(false);
    }
  };

  const handleFileRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsRestoring(true);
    soundFx.playKeyClick();

    try {
      const text = await file.text();
      const res = await restoreFullDatabaseBackup(text, restoreMode);
      soundFx.playCountConfirmed();
      showToast(res.message, 'success');
      if (onRefreshData) {
        onRefreshData({ fullSessionReload: true });
      }
    } catch (err: any) {
      console.error('Restore error:', err);
      soundFx.playNotFound();
      showToast(err.message || 'Invalid or corrupt backup JSON file.', 'error');
    } finally {
      setIsRestoring(false);
      e.target.value = '';
    }
  };

  const handleExportLocationsBackup = async () => {
    setIsExportingLocations(true);
    soundFx.playKeyClick();
    try {
      const json = await exportProductLocationsBackup(session.items);
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `scancount_locations_backup_${dateStr}.json`;
      const result = await downloadJsonBackupFile(json, filename);
      soundFx.playCountConfirmed();
      showToast(
        result === 'shared'
          ? 'Product locations backup ready to save or share on your Android device!'
          : 'Product locations backup downloaded to your device Downloads folder!',
        'success'
      );
    } catch (err: any) {
      console.error('Locations backup export error:', err);
      showToast(`Failed to export locations backup: ${err.message || 'Unknown error'}`, 'error');
    } finally {
      setIsExportingLocations(false);
    }
  };

  const handleShareLocationsBackup = async () => {
    setIsExportingLocations(true);
    soundFx.playKeyClick();
    try {
      const json = await exportProductLocationsBackup(session.items);
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `scancount_locations_backup_${dateStr}.json`;
      const blob = new Blob([json], { type: 'application/json' });
      const res = await shareInventoryFile(blob, filename, 'ScanCount Product Locations Backup');
      soundFx.playCountConfirmed();
      showToast(
        res === 'shared'
          ? 'Opened share sheet for product locations backup (.json).'
          : 'Product locations backup downloaded to your device.',
        'success'
      );
    } catch (err: any) {
      console.error('Locations backup share error:', err);
      showToast(`Failed to share locations backup: ${err.message || 'Unknown error'}`, 'error');
    } finally {
      setIsExportingLocations(false);
    }
  };

  const handleLocationsFileRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsRestoringLocations(true);
    soundFx.playKeyClick();
    try {
      const text = await file.text();
      const res = await restoreProductLocationsBackup(text, restoreMode, session.items);
      soundFx.playCountConfirmed();
      showToast(res.message, 'success');
      if (onRefreshData) {
        onRefreshData({ fullSessionReload: true });
      }
    } catch (err: any) {
      console.error('Locations restore error:', err);
      soundFx.playNotFound();
      showToast(err.message || 'Invalid or corrupt locations backup JSON file.', 'error');
    } finally {
      setIsRestoringLocations(false);
      e.target.value = '';
    }
  };

  const handleRequestPersistentStorage = async () => {
    soundFx.playKeyClick();
    const status = await ensurePersistentStorage();
    setIsPersisted(status.persisted);
    if (status.persisted) {
      showToast(
        'Persistent Storage granted! Your database is protected from browser eviction.',
        'success',
        4000
      );
    } else {
      showToast(
        'Browser storage is managed automatically. Regular backups are recommended.',
        'info',
        4000
      );
    }
  };

  const formatBytes = (bytes?: number) => {
    if (!bytes) return '0 KB';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const handleTogglePosAutoSync = (enabled: boolean) => {
    soundFx.playKeyClick();
    const updated = saveMicroBizPosSyncConfig({ enabled });
    setPosConfig(updated);
    showToast(
      enabled
        ? `Automated INVOICE.DBF & PO_HI.DBF polling enabled (every ${updated.intervalSeconds}s).`
        : 'Automated POS polling paused.',
      enabled ? 'success' : 'info'
    );
  };

  const handlePosSyncNow = async () => {
    soundFx.playKeyClick();
    try {
      const res = await checkAndPullMicroBizPosStock({ force: true });
      if (res.changed) {
        soundFx.playCountConfirmed();
        showToast('Synced INVOICE.DBF / PO_HI.DBF from Google Drive.', 'success');
        onRefreshData?.();
      } else {
        showToast('POS files checked — no new changes.', 'info');
      }
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to sync POS files.', 'error');
    }
  };

  const handleLinkGdriveInvoiceDbf = async () => {
    const clean = invoiceDbfLinkInput.trim();
    if (!clean) {
      showToast('Paste the Google Drive shared link for INVOICE.DBF first.', 'error');
      return;
    }
    soundFx.playKeyClick();
    setIsSyncingInvoiceDbf(true);
    try {
      const res = await syncMicroBizInvoiceDbfFromSharedLink(clean, { force: true });
      soundFx.playCountConfirmed();
      const rangeSuffix =
        res.result?.dateRangeStart && res.result?.dateRangeEnd
          ? ` · ${res.result.dateRangeStart} → ${res.result.dateRangeEnd}`
          : '';
      const shelfSuffix =
        res.result?.shelfReplenishment && res.result.shelfReplenishment.totalSkusAffected > 0
          ? ` · +${res.result.shelfReplenishment.totalSkusAffected} SKU${res.result.shelfReplenishment.totalSkusAffected === 1 ? '' : 's'} to Shelf Pull`
          : '';
      showToast(
        `Synced ${res.fileName}: ${res.result?.addedCount ?? 0} new sales (${res.result?.totalUnitsAdded ?? 0} units${rangeSuffix} · ${(res.result?.totalSalesCount ?? 0).toLocaleString()} stored${shelfSuffix}).`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to sync INVOICE.DBF from Google Drive link.', 'error');
    } finally {
      setIsSyncingInvoiceDbf(false);
    }
  };

  const handleLocalInvoiceDbfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    soundFx.playKeyClick();
    setIsSyncingInvoiceDbf(true);
    try {
      const buffer = await readFileAsTailTrimmedDbfBuffer(file, 45000);
      const effectiveName = file.name.toLowerCase().includes('invoice')
        ? file.name
        : `INVOICE_${file.name}`;
      const res = await syncMicroBizSalesFromLocalBuffer(buffer, effectiveName);
      soundFx.playCountConfirmed();
      const rangeSuffix =
        res.dateRangeStart && res.dateRangeEnd
          ? ` · ${res.dateRangeStart} → ${res.dateRangeEnd}`
          : '';
      const shelfSuffix =
        res.shelfReplenishment && res.shelfReplenishment.totalSkusAffected > 0
          ? ` · +${res.shelfReplenishment.totalSkusAffected} SKU${res.shelfReplenishment.totalSkusAffected === 1 ? '' : 's'} to Shelf Pull`
          : '';
      showToast(
        `Synced ${file.name}: ${res.addedCount} new sales (${res.totalUnitsAdded} units${rangeSuffix} · ${res.totalSalesCount.toLocaleString()} stored${shelfSuffix}).`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to parse INVOICE.DBF file.', 'error');
    } finally {
      setIsSyncingInvoiceDbf(false);
      e.target.value = '';
    }
  };

  const handleLinkGdrivePoHiDbf = async () => {
    const clean = poHiDbfLinkInput.trim();
    if (!clean) {
      showToast('Paste the Google Drive shared link for PO_HI.DBF first.', 'error');
      return;
    }
    soundFx.playKeyClick();
    setIsSyncingPoHiDbf(true);
    try {
      const res = await syncMicroBizPoHiFromSharedLink(clean, { force: true });
      soundFx.playCountConfirmed();
      showToast(
        `Synced ${res.fileName}: ${res.poSummary?.totalOpenPosSynced ?? 0} vendor invoices + ${res.negativeSalesRowsFound ?? 0} at-cost bar/restaurant sales (${res.negativeSalesAdded ?? 0} new).`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to sync PO_HI.DBF from Google Drive link.', 'error');
    } finally {
      setIsSyncingPoHiDbf(false);
    }
  };

  const handleLocalPoHiDbfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    soundFx.playKeyClick();
    setIsSyncingPoHiDbf(true);
    try {
      const buffer = await readFileAsTailTrimmedDbfBuffer(file, 45000);
      const res = await syncMicroBizPoHiFromLocalBuffer(buffer, file.name);
      soundFx.playCountConfirmed();
      showToast(
        `Synced ${file.name}: ${res.poSummary.totalOpenPosSynced} vendor invoices + ${res.negativeSalesRowsFound} at-cost bar/restaurant sales (${res.negativeSalesAdded} new).`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to parse PO_HI.DBF file.', 'error');
    } finally {
      setIsSyncingPoHiDbf(false);
      e.target.value = '';
    }
  };

  const handleLinkGdriveProductDbf = async () => {
    const clean = productDbfLinkInput.trim();
    if (!clean) {
      showToast('Paste the Google Drive shared link for PRODUCT.DBF first.', 'error');
      return;
    }
    soundFx.playKeyClick();
    setIsSyncingProductDbf(true);
    try {
      const res = await syncMicroBizFromGoogleDriveSharedLink(clean, { force: true });
      soundFx.playCountConfirmed();
      showToast(
        `Linked & synced ${res.event?.fileName || 'PRODUCT.DBF'}: Updated quantities for ${res.event?.updatedCount || 0} products (auto-syncs quantities on New Count).`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to sync PRODUCT.DBF from Google Drive link.', 'error');
    } finally {
      setIsSyncingProductDbf(false);
    }
  };

  const handleLocalProductDbfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    soundFx.playKeyClick();
    setIsSyncingProductDbf(true);
    try {
      const buffer = await file.arrayBuffer();
      const event = await syncMicroBizFromLocalBuffer(buffer, file.name, file.lastModified);
      soundFx.playCountConfirmed();
      showToast(
        `Synced ${event.fileName}: Updated quantities for ${event.updatedCount} products!`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to parse PRODUCT.DBF file.', 'error');
    } finally {
      setIsSyncingProductDbf(false);
      e.target.value = '';
    }
  };

  const handleDownloadWindowsBatScript = async () => {
    soundFx.playKeyClick();
    try {
      const batContent = generateWindowsSingleFilePosSyncBatScript(winPosFilePath, winCloudFolder);
      const mode = await downloadWindowsBatScriptFile(
        batContent,
        'Monitor_PRODUCT_DBF_To_Google_Drive.ps1'
      );
      soundFx.playCountConfirmed();
      showToast(
        mode === 'shared'
          ? 'Opened Share / Save sheet for Monitor_PRODUCT_DBF_To_Google_Drive.ps1.'
          : 'Downloaded Monitor_PRODUCT_DBF_To_Google_Drive.ps1 for your POS computer.',
        'success'
      );
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err?.message || 'Failed to download .ps1 script. Try Copy .ps1 Script below.', 'error');
    }
  };

  const handleCopyWindowsBatScript = () => {
    soundFx.playKeyClick();
    const batContent = generateWindowsSingleFilePosSyncBatScript(winPosFilePath, winCloudFolder);
    if (navigator.clipboard) {
      navigator.clipboard.writeText(batContent).catch(() => {});
    }
    setCopiedBatScript(true);
    showToast('Copied hidden PowerShell script (Monitor_PRODUCT_DBF_To_Google_Drive.ps1) to clipboard!', 'success');
    setTimeout(() => setCopiedBatScript(false), 2500);
  };

  const handleSaveWindowsBatScriptToDrive = async () => {
    soundFx.playKeyClick();
    setIsSavingBatToDrive(true);
    try {
      const batContent = generateWindowsSingleFilePosSyncBatScript(winPosFilePath, winCloudFolder);
      const blob = new Blob([batContent], { type: 'text/plain;charset=utf-8' });
      const res = await uploadBlobToGoogleDrive(
        'Monitor_PRODUCT_DBF_To_Google_Drive.ps1',
        blob,
        'text/plain',
        false
      );
      soundFx.playCountConfirmed();
      showToast(
        `Saved ${res.name || 'Monitor_PRODUCT_DBF_To_Google_Drive.ps1'} to your Google Drive! Run it on your POS computer.`,
        'success'
      );
    } catch (err: any) {
      soundFx.playNotFound();
      const formatted = formatGoogleAuthError(err);
      showToast(formatted.message || err?.message || 'Failed to save .ps1 script to Google Drive.', 'error');
    } finally {
      setIsSavingBatToDrive(false);
    }
  };

  const handleCopyTaskSchedulerCmd = () => {
    soundFx.playKeyClick();
    const cmd = generateWindowsTaskSchedulerCommand(
      '%USERPROFILE%\\Desktop\\Monitor_PRODUCT_DBF_To_Google_Drive.ps1',
      5
    );
    if (navigator.clipboard) {
      navigator.clipboard.writeText(cmd).catch(() => {});
    }
    setCopiedTaskCmd(true);
    showToast('Copied Windows Hidden Startup Task Scheduler command!', 'success');
    setTimeout(() => setCopiedTaskCmd(false), 2500);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col select-none">
      {/* Standardized Top Bar */}
      <AppTopBar
        title="Database & File Tools"
        companyLogo={companyLogo}
        onBack={onBack}
      />

      {/* Main Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-3.5 sm:px-6 pt-5 pb-[max(env(safe-area-inset-bottom,0px),5rem)] md:pb-10 space-y-5">
        {notification && (
          <div
            className={`p-3.5 rounded-2xl border flex items-center gap-2.5 text-xs font-bold animate-in fade-in ${
              notification.type === 'success'
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                : notification.type === 'error'
                ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
            }`}
          >
            {notification.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            )}
            <span>{notification.message}</span>
          </div>
        )}

        {/* 0. Automated MicroBiz POS DBF Files Auto-Sync (INVOICE.DBF & PO_HI.DBF) */}
        <section className="bg-slate-900 border border-sky-500/35 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0">
                <FolderSync className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-extrabold text-white">
                  MicroBiz DBF Sync (`INVOICE.DBF`, `PO_HI.DBF` &amp; `PRODUCT.DBF`)
                </h2>
                <p className="text-xs text-slate-400">
                  Sales from <strong className="text-amber-300">`invoice.dbf`</strong> (Day/Night) &amp; <strong className="text-emerald-300">`po_hi.dbf`</strong> (Vendor Invoices + Negative-Qty Bar/Restaurant Sales at Cost / $0 Profit) · Quantities from <strong className="text-sky-300">`product.dbf`</strong> on New Count
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handlePosSyncNow}
              disabled={isPosPolling || isSyncingInvoiceDbf || isSyncingPoHiDbf}
              className="px-3 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  isPosPolling || isSyncingInvoiceDbf || isSyncingPoHiDbf ? 'animate-spin' : ''
                }`}
              />
              <span>
                {isPosPolling || isSyncingInvoiceDbf || isSyncingPoHiDbf
                  ? 'Syncing...'
                  : 'Sync Sales Now'}
              </span>
            </button>
          </div>

          {/* Auto-Polling Switch & Interval Selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-slate-950 border border-slate-800">
            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={posConfig.enabled}
                onClick={() => handleTogglePosAutoSync(!posConfig.enabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  posConfig.enabled ? 'bg-sky-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                    posConfig.enabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
              <div>
                <span className="text-xs sm:text-sm font-bold text-white block">
                  Auto-Poll `INVOICE.DBF` &amp; `PO_HI.DBF` for Sales
                </span>
                <span className="text-[11px] text-slate-400 font-mono">
                  {posConfig.lastInvoiceSyncedAt || posConfig.lastPoHiSyncedAt
                    ? `Last synced: ${new Date(
                        posConfig.lastInvoiceSyncedAt || posConfig.lastPoHiSyncedAt || ''
                      ).toLocaleTimeString()}`
                    : 'Not synced yet — paste Google Drive link below'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-[11px] text-slate-400">Check every:</span>
              <select
                value={posConfig.intervalSeconds}
                onChange={(e) => {
                  soundFx.playKeyClick();
                  saveMicroBizPosSyncConfig({
                    intervalSeconds: Number(e.target.value) as MicroBizPollingInterval,
                  });
                }}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-xs font-mono text-sky-300"
              >
                <option value={30}>30 sec</option>
                <option value={60}>1 min</option>
                <option value={120}>2 min</option>
                <option value={300}>5 min</option>
              </select>
            </div>
          </div>

          {/* INVOICE.DBF, PO_HI.DBF & PRODUCT.DBF Google Drive Shared Links */}
          <div className="space-y-3.5 p-3.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs">
            {/* 1. INVOICE.DBF */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-[11px] font-semibold text-amber-300 block">
                  1. `INVOICE.DBF` Google Drive Shared Link (Sales · Day Price `CUST_NUM 6` &amp; Night Price `Blank / 7`):
                </label>
                {posConfig.lastInvoiceSyncedAt && (
                  <span className="text-[10px] font-mono text-emerald-400">
                    Synced {new Date(posConfig.lastInvoiceSyncedAt).toLocaleTimeString()} ·{' '}
                    {posConfig.lastInvoiceSummary}
                  </span>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={invoiceDbfLinkInput}
                  onChange={(e) => setInvoiceDbfLinkInput(e.target.value)}
                  placeholder="Paste Google Drive link for invoice.dbf..."
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={handleLinkGdriveInvoiceDbf}
                  disabled={isSyncingInvoiceDbf}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-extrabold text-xs whitespace-nowrap cursor-pointer"
                >
                  {isSyncingInvoiceDbf ? 'Syncing...' : 'Sync INVOICE.DBF'}
                </button>
                <label className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 font-bold text-xs whitespace-nowrap cursor-pointer text-center">
                  <span>Local File</span>
                  <input
                    type="file"
                    accept=".dbf,.DBF,.csv,.CSV"
                    onChange={handleLocalInvoiceDbfUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* 2. PO_HI.DBF */}
            <div className="space-y-2 pt-3 border-t border-slate-800">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-[11px] font-semibold text-emerald-300 block">
                  2. `PO_HI.DBF` Google Drive Shared Link (Vendor Invoices + Negative-Qty Bar/Restaurant Sales at Cost / $0 Profit):
                </label>
                {posConfig.lastPoHiSyncedAt && (
                  <span className="text-[10px] font-mono text-emerald-400">
                    Synced {new Date(posConfig.lastPoHiSyncedAt).toLocaleTimeString()} ·{' '}
                    {posConfig.lastPoHiSummary}
                  </span>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={poHiDbfLinkInput}
                  onChange={(e) => setPoHiDbfLinkInput(e.target.value)}
                  placeholder="Paste Google Drive link for po_hi.dbf..."
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={handleLinkGdrivePoHiDbf}
                  disabled={isSyncingPoHiDbf}
                  className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-extrabold text-xs whitespace-nowrap cursor-pointer"
                >
                  {isSyncingPoHiDbf ? 'Syncing...' : 'Sync PO_HI.DBF'}
                </button>
                <label className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 font-bold text-xs whitespace-nowrap cursor-pointer text-center">
                  <span>Local File</span>
                  <input
                    type="file"
                    accept=".dbf,.DBF,.csv,.CSV"
                    onChange={handleLocalPoHiDbfUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* 3. PRODUCT.DBF */}
            <div className="space-y-2 pt-3 border-t border-slate-800">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-[11px] font-semibold text-sky-300 block">
                  3. `PRODUCT.DBF` Google Drive Shared Link (Sync Quantities Only on New Inventory Count):
                </label>
                {posConfig.lastSyncedAt && (
                  <span className="text-[10px] font-mono text-sky-400">
                    Synced {new Date(posConfig.lastSyncedAt).toLocaleTimeString()}
                  </span>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={productDbfLinkInput}
                  onChange={(e) => setProductDbfLinkInput(e.target.value)}
                  placeholder="Paste Google Drive link for product.dbf..."
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  onClick={handleLinkGdriveProductDbf}
                  disabled={isSyncingProductDbf}
                  className="px-3.5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-extrabold text-xs whitespace-nowrap cursor-pointer"
                >
                  {isSyncingProductDbf ? 'Syncing...' : 'Sync Quantities'}
                </button>
                <label className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-300 border border-sky-500/30 font-bold text-xs whitespace-nowrap cursor-pointer text-center">
                  <span>Local File</span>
                  <input
                    type="file"
                    accept=".dbf,.DBF,.csv,.CSV"
                    onChange={handleLocalProductDbfUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* 1-Click Windows POS Auto-Copy Script Helper */}
          <div className="pt-1 border-t border-slate-800">
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                setShowWindowsScriptHelper(!showWindowsScriptHelper);
              }}
              className="w-full flex items-center justify-between text-left text-xs font-bold text-amber-300 hover:text-amber-200 py-1 cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <FileCode className="w-3.5 h-3.5 text-amber-400" />
                <span>
                  Hidden PowerShell Script: Monitor `invoice.dbf` &amp; `po_hi.dbf` &rarr; Copy to Google Drive (.ps1)
                </span>
              </span>
              <span className="text-[11px] font-mono underline">
                {showWindowsScriptHelper ? 'Hide' : 'Show Script'}
              </span>
            </button>

            {showWindowsScriptHelper && (
              <div className="mt-2.5 p-3.5 rounded-2xl bg-slate-950 border border-amber-500/30 space-y-2.5 text-xs">
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Run this PowerShell script (<code className="text-emerald-300">.ps1</code>) on your POS PC to silently monitor <code className="text-amber-300">C:\Program Files (x86)\Microbiz\Business\invoice.dbf</code> and <code className="text-amber-300">po_hi.dbf</code> in the background (<strong className="text-white">completely hidden with no window or taskbar icon</strong>) and copy them to Google Drive (<code className="text-emerald-300">G:\My Drive</code>) whenever a change is detected:
                </p>

                <div className="space-y-1">
                  <span className="text-[10px] text-slate-400 block">
                    Quick-Select Writable Cloud Folder Path on POS PC:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      {
                        label: 'Google Drive (G:\\My Drive)',
                        path: 'G:\\My Drive',
                      },
                      {
                        label: 'Google Drive Subfolder (G:\\My Drive\\POS_Sync)',
                        path: 'G:\\My Drive\\POS_Sync',
                      },
                      {
                        label: 'Google Drive Mirror (C:\\Users\\...\\My Drive)',
                        path: 'C:\\Users\\%USERNAME%\\My Drive',
                      },
                      {
                        label: 'Dropbox (C:\\Users\\...\\Dropbox\\POS_Sync)',
                        path: 'C:\\Users\\%USERNAME%\\Dropbox\\POS_Sync',
                      },
                    ].map((preset) => (
                      <button
                        key={preset.path}
                        type="button"
                        onClick={() => {
                          soundFx.playKeyClick();
                          setWinCloudFolder(preset.path);
                        }}
                        className={`px-2 py-1 rounded-md text-[10px] font-mono border cursor-pointer transition-colors ${
                          winCloudFolder === preset.path
                            ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300 font-bold'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">
                      MicroBiz POS Folder / `INVOICE.DBF` Path on Windows PC
                    </label>
                    <input
                      type="text"
                      value={winPosFilePath}
                      onChange={(e) => setWinPosFilePath(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">
                      Writable Cloud Folder on POS PC (Must be inside `My Drive` for Google Drive)
                    </label>
                    <input
                      type="text"
                      value={winCloudFolder}
                      onChange={(e) => setWinCloudFolder(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleDownloadWindowsBatScript}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Monitor_PRODUCT_DBF_To_Google_Drive.ps1</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyWindowsBatScript}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-200 border border-amber-500/40 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedBatScript ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    <span>{copiedBatScript ? 'Copied .ps1 Script!' : 'Copy .ps1 Script'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveWindowsBatScriptToDrive}
                    disabled={isSavingBatToDrive}
                    className="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-500/40 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Cloud className="w-3.5 h-3.5 text-sky-400" />
                    <span>
                      {isSavingBatToDrive
                        ? 'Saving to Drive...'
                        : 'Save .ps1 to Google Drive'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyTaskSchedulerCmd}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedTaskCmd ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    <span>
                      {copiedTaskCmd
                        ? 'Copied Hidden Startup Command!'
                        : 'Copy Hidden Auto-Start Command'}
                    </span>
                  </button>
                </div>

                <div className="pt-1">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Monitor_PRODUCT_DBF_To_Google_Drive.ps1 Contents
                    </span>
                    <span className="text-[10px] text-slate-500 font-mono">
                      Save as Monitor_PRODUCT_DBF_To_Google_Drive.ps1 on POS PC
                    </span>
                  </div>
                  <pre className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-[10px] font-mono text-amber-200/90 overflow-x-auto whitespace-pre-wrap break-all max-h-36 overflow-y-auto select-all">
                    {generateWindowsSingleFilePosSyncBatScript(winPosFilePath, winCloudFolder)}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 1. Google Drive Database Backup, Restore & Auto-Sync */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-xl">
          <div className="flex items-start sm:items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0">
                <Cloud className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-extrabold text-white">
                  Google Drive Cloud Backup &amp; Auto-Sync
                </h2>
                <p className="text-xs text-slate-400">
                  Save and restore your full inventory database ({DRIVE_BACKUP_FILENAME}) directly in your Google Drive
                </p>
              </div>
            </div>

            {currentUser && hasDriveToken ? (
              <span className="text-xs font-semibold text-emerald-400">
                Connected &middot; {currentUser.email}
              </span>
            ) : (
              <button
                type="button"
                onClick={handleConnectGoogleDrive}
                disabled={isConnectingDrive}
                className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-900 font-bold text-xs flex items-center gap-2 shadow-sm transition-all cursor-pointer shrink-0"
              >
                <svg className="w-4 h-4" viewBox="0 0 48 48">
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                </svg>
                <span>{isConnectingDrive ? 'Connecting...' : 'Sign in with Google'}</span>
              </button>
            )}
          </div>

          {/* Auto-Sync Toggle Bar */}
          <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <span className="text-xs sm:text-sm font-bold text-white block">
                Auto-Sync Database to Google Drive
              </span>
              <p className="text-[11px] text-slate-400">
                Automatically update <code className="text-sky-300">{DRIVE_BACKUP_FILENAME}</code> in Google Drive whenever products or counts change
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={autoSyncEnabled}
              onClick={() => handleToggleAutoSync(!autoSyncEnabled)}
              className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                autoSyncEnabled ? 'bg-emerald-500' : 'bg-slate-700'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                  autoSyncEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Confirmation Dialog for Overwriting Existing Google Drive Backup */}
          {pendingDriveOverwrite && (
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/40 space-y-3 animate-in fade-in">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <span className="font-bold text-amber-300 block">
                    Confirm Google Drive Backup Update
                  </span>
                  <p className="text-slate-300">
                    An existing <strong className="text-white">{pendingDriveOverwrite.name}</strong> file was found in your Google Drive
                    {pendingDriveOverwrite.modifiedTime
                      ? ` (last modified ${new Date(pendingDriveOverwrite.modifiedTime).toLocaleString()})`
                      : ''}
                    . Do you want to update it with your current database ({localDbCount} products)?
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingDriveOverwrite(null)}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => executeDriveBackup(pendingDriveOverwrite.id)}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black cursor-pointer"
                >
                  Confirm &amp; Update File
                </button>
              </div>
            </div>
          )}

          {/* Confirmation Dialog for Restoring from Google Drive */}
          {pendingDriveRestore && (
            <div className="p-4 rounded-2xl bg-sky-500/10 border border-sky-500/40 space-y-3 animate-in fade-in">
              <div className="flex items-start gap-2.5">
                <Cloud className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs flex-1">
                  <span className="font-bold text-sky-300 block">
                    Confirm Restore from Google Drive
                  </span>
                  <p className="text-slate-300">
                    Found <strong className="text-white">{pendingDriveRestore.fileMeta.name}</strong> with{' '}
                    <strong className="text-emerald-300">{pendingDriveRestore.totalProducts} products</strong> and{' '}
                    <strong className="text-amber-300">{pendingDriveRestore.totalSessions} session(s)</strong>
                    {pendingDriveRestore.exportedAt
                      ? ` exported on ${new Date(pendingDriveRestore.exportedAt).toLocaleString()}`
                      : ''}
                    .
                  </p>

                  <div className="flex items-center gap-4 pt-2">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="driveRestoreMode"
                        value="merge"
                        checked={driveRestoreMode === 'merge'}
                        onChange={() => setDriveRestoreMode('merge')}
                        className="text-amber-500"
                      />
                      <span className="text-emerald-400 font-semibold">Merge (Safe)</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="driveRestoreMode"
                        value="replace"
                        checked={driveRestoreMode === 'replace'}
                        onChange={() => setDriveRestoreMode('replace')}
                        className="text-rose-500"
                      />
                      <span className="text-rose-300 font-semibold">Replace All Local Data</span>
                    </label>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingDriveRestore(null)}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={executeConfirmDriveRestore}
                  disabled={isRestoring}
                  className="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 text-xs font-black cursor-pointer"
                >
                  {isRestoring ? 'Restoring...' : 'Confirm Restore'}
                </button>
              </div>
            </div>
          )}

          {/* Manual Google Drive Backup & Restore Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleInitiateDriveBackup}
              disabled={isCheckingDriveBackup || isDriveSyncing}
              className="p-4 rounded-2xl bg-slate-950 hover:bg-slate-800/90 active:scale-[0.98] border border-slate-800 hover:border-sky-500/40 text-left transition-all cursor-pointer flex flex-col justify-between gap-2 shadow-sm"
            >
              <div className="flex items-center gap-2 text-sky-400 font-extrabold text-sm">
                <Upload className="w-4 h-4 shrink-0" />
                <span>
                  {isCheckingDriveBackup || isDriveSyncing
                    ? 'Saving to Google Drive...'
                    : 'Backup to Google Drive'}
                </span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Save a complete JSON snapshot of all {localDbCount} products and counting sessions to your Google Drive.
              </p>
            </button>

            <button
              type="button"
              onClick={handleInitiateDriveRestore}
              disabled={isCheckingDriveRestore || isRestoring}
              className="p-4 rounded-2xl bg-slate-950 hover:bg-slate-800/90 active:scale-[0.98] border border-slate-800 hover:border-emerald-500/40 text-left transition-all cursor-pointer flex flex-col justify-between gap-2 shadow-sm"
            >
              <div className="flex items-center gap-2 text-emerald-400 font-extrabold text-sm">
                <Download className="w-4 h-4 shrink-0" />
                <span>
                  {isCheckingDriveRestore
                    ? 'Checking Google Drive...'
                    : 'Restore from Google Drive'}
                </span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Load and merge or replace your inventory catalog from your saved Google Drive snapshot.
              </p>
            </button>
          </div>

          {driveSyncMeta && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-400">
              <span>
                Last synced to Google Drive:{' '}
                <strong className="text-slate-200 font-mono">
                  {new Date(driveSyncMeta.lastSyncedAt).toLocaleString()}
                </strong>
              </span>
              {driveSyncMeta.webViewLink && (
                <a
                  href={driveSyncMeta.webViewLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-semibold underline"
                >
                  <span>View Backup in Google Drive</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}
        </section>

        {/* 2. Spreadsheet Import, Quantity Upload & Export Tools */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-extrabold text-white">
                Spreadsheet Import &amp; Export Tools
              </h2>
              <p className="text-xs text-slate-400">
                Import product catalogs from Excel/CSV, bulk upload quantities, or export your completed inventory
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Import (.xls / CSV) */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onOpenImport();
              }}
              className="p-4 rounded-2xl bg-slate-950 hover:bg-slate-800/90 active:scale-[0.98] border border-slate-800 hover:border-amber-500/40 text-left transition-all cursor-pointer flex flex-col justify-between gap-2 shadow-sm"
            >
              <div className="flex items-center gap-2 text-amber-400 font-extrabold text-sm">
                <Upload className="w-4 h-4 shrink-0" />
                <span>Import (.xls / CSV)</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Upload an Excel or CSV product catalog with SKUs, names, categories, costs, and expected stock.
              </p>
            </button>

            {/* Upload Qty */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onOpenQuantityUpload();
              }}
              className="p-4 rounded-2xl bg-slate-950 hover:bg-slate-800/90 active:scale-[0.98] border border-slate-800 hover:border-amber-500/40 text-left transition-all cursor-pointer flex flex-col justify-between gap-2 shadow-sm"
            >
              <div className="flex items-center gap-2 text-amber-400 font-extrabold text-sm">
                <Hash className="w-4 h-4 shrink-0" />
                <span>Upload Qty</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Update expected or counted quantities for existing SKUs from a simple barcode + quantity file.
              </p>
            </button>

            {/* Export */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onOpenExport();
              }}
              className="p-4 rounded-2xl bg-slate-950 hover:bg-slate-800/90 active:scale-[0.98] border border-slate-800 hover:border-emerald-500/40 text-left transition-all cursor-pointer flex flex-col justify-between gap-2 shadow-sm"
            >
              <div className="flex items-center gap-2 text-emerald-400 font-extrabold text-sm">
                <Cloud className="w-4 h-4 shrink-0" />
                <span>Export Inventory</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Export counted inventory, variance reports, or category summaries to CSV, Excel, or Google Sheets.
              </p>
            </button>
          </div>
        </section>

        {/* 3. Local File Backup & Migration Tools */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-xl">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                <Database className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-extrabold text-white">
                  Local File Database Backup &amp; Sync
                </h2>
                <p className="text-xs text-slate-400">
                  Download offline JSON snapshots to your device or restore from a local file
                </p>
              </div>
            </div>
            <span className="text-xs font-mono font-bold text-emerald-400">
              Zero-Overwrite Protected
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Export Full Backup */}
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2.5">
              <div className="flex items-center gap-2 text-amber-400 font-bold text-xs sm:text-sm">
                <Download className="w-4 h-4" />
                <span>Local Backup Snapshot (.json)</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Download or share a complete portable backup file of all products, product locations, count sessions, and scan history to your device.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleExportBackup}
                  disabled={isExportingBackup}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isExportingBackup ? 'Saving...' : 'Download Backup (.json)'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleShareBackup}
                  disabled={isExportingBackup}
                  className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-amber-500/35 text-amber-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Share / Save to Phone</span>
                </button>
              </div>
            </div>

            {/* Sync / Reload Local DB */}
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onSyncFromDb();
                showToast(
                  'Synchronized and verified products from your Local Offline Database.',
                  'success',
                  4000
                );
              }}
              className="p-4 rounded-2xl bg-slate-950 hover:bg-slate-800/90 border border-slate-800 hover:border-emerald-500/40 text-left transition-all cursor-pointer group"
            >
              <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs sm:text-sm mb-1">
                <RefreshCw className={`w-4 h-4 ${isDbSaving ? 'animate-spin' : ''}`} />
                <span>Reload &amp; Sync Local DB</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Refresh and verify all products saved in your device&apos;s offline database ({localDbCount} items).
              </p>
            </button>
          </div>

          {/* Dedicated Product Locations Backup & Restore */}
          <div className="p-4 rounded-2xl bg-slate-950 border border-emerald-500/25 space-y-3">
            <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs sm:text-sm">
              <MapPin className="w-4 h-4" />
              <span>Product Locations Backup &amp; Restore (.json)</span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Back up or restore saved aisles, shelves, location barcodes, Sales Floor flags, and per-SKU product location assignments without overwriting prices, costs, or stock counts.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportLocationsBackup}
                disabled={isExportingLocations}
                className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{isExportingLocations ? 'Saving...' : 'Download Locations (.json)'}</span>
              </button>
              <button
                type="button"
                onClick={handleShareLocationsBackup}
                disabled={isExportingLocations}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-emerald-500/35 text-emerald-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Share / Save to Phone</span>
              </button>
              <label className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-emerald-400 text-slate-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors">
                <Upload className="w-3.5 h-3.5 text-emerald-400" />
                <span>
                  {isRestoringLocations
                    ? 'Restoring...'
                    : `Restore Locations (${restoreMode === 'merge' ? 'Merge' : 'Replace'})`}
                </span>
                <input
                  type="file"
                  accept=".json"
                  onChange={handleLocationsFileRestore}
                  disabled={isRestoringLocations}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {/* Restore from File */}
          <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <span className="font-bold text-slate-200 flex items-center gap-2">
                <Upload className="w-4 h-4 text-amber-400" />
                <span>Restore or Merge from Local File (.json)</span>
              </span>
              <div className="flex items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="restoreModeScreen"
                    value="merge"
                    checked={restoreMode === 'merge'}
                    onChange={() => setRestoreMode('merge')}
                    className="text-amber-500"
                  />
                  <span className="text-emerald-400 font-semibold">Merge (Safe)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="restoreModeScreen"
                    value="replace"
                    checked={restoreMode === 'replace'}
                    onChange={() => setRestoreMode('replace')}
                    className="text-rose-500"
                  />
                  <span className="text-slate-400">Replace</span>
                </label>
              </div>
            </div>

            <label className="block w-full px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-amber-400 text-xs text-slate-200 font-mono text-center cursor-pointer transition-colors">
              <span>{isRestoring ? 'Reading backup...' : 'Choose Local .json Backup File'}</span>
              <input
                type="file"
                accept=".json"
                onChange={handleFileRestore}
                disabled={isRestoring}
                className="hidden"
              />
            </label>
          </div>
        </section>

        {/* 4. Active Storage Layers & Protection Health */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 space-y-4 shadow-xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-extrabold text-white">
                Active Storage Layers &amp; Health
              </h2>
              <p className="text-xs text-slate-400">
                Multi-layer offline persistence + Google Drive backup ensures your catalog and counts are never lost
              </p>
            </div>
          </div>

          <div className="space-y-2.5 text-xs">
            {/* Layer 1: IndexedDB */}
            <div className="flex items-center justify-between p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="flex items-center gap-2.5">
                <Database className="w-4 h-4 text-emerald-400 shrink-0" />
                <div>
                  <span className="font-bold text-white block">
                    Offline Product Database (IndexedDB)
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Master product catalog deduplicated by SKU
                  </span>
                </div>
              </div>
              <span className="font-mono font-bold text-emerald-400 text-xs shrink-0">
                {localDbCount} items
              </span>
            </div>

            {/* Layer 2: LocalStorage Sessions */}
            <div className="flex items-center justify-between p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="flex items-center gap-2.5">
                <HardDrive className="w-4 h-4 text-amber-400 shrink-0" />
                <div>
                  <span className="font-bold text-white block">
                    Session &amp; Scan History Mirror
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Active count session ({session.name})
                  </span>
                </div>
              </div>
              <span className="font-mono font-bold text-amber-400 text-xs shrink-0">
                {session.items.length} items
              </span>
            </div>

            {/* Layer 3: Google Drive Cloud Backup */}
            <div className="flex items-center justify-between p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="flex items-center gap-2.5">
                <Cloud className="w-4 h-4 text-sky-400 shrink-0" />
                <div>
                  <span className="font-bold text-white block">
                    Google Drive Cloud Backup ({DRIVE_BACKUP_FILENAME})
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {currentUser && hasDriveToken
                      ? `Connected as ${currentUser.email}${
                          driveSyncMeta?.lastSyncedAt
                            ? ` · Last synced ${new Date(driveSyncMeta.lastSyncedAt).toLocaleTimeString()}`
                            : ''
                        }`
                      : 'Optional personal Google Drive JSON snapshot & auto-sync'}
                  </span>
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold shrink-0 ${
                  currentUser && hasDriveToken
                    ? autoSyncEnabled
                      ? 'text-emerald-400'
                      : 'text-sky-400'
                    : 'text-slate-400'
                }`}
              >
                {currentUser && hasDriveToken
                  ? autoSyncEnabled
                    ? 'Auto-Sync On'
                    : 'Drive Ready'
                  : 'Local Mode'}
              </span>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-400">Browser Eviction Protection:</span>
              <span
                className={`font-mono font-bold text-[11px] ${
                  isPersisted ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {isPersisted ? 'Active (Persistent)' : 'Standard'}
              </span>
            </div>
            <div className="flex items-center gap-3">
              {storageEstimate.usage !== undefined && (
                <span className="text-[11px] text-slate-500 font-mono">
                  Storage Used: {formatBytes(storageEstimate.usage)}
                </span>
              )}
              {!isPersisted && (
                <button
                  type="button"
                  onClick={handleRequestPersistentStorage}
                  className="text-xs text-amber-400 hover:text-amber-300 font-semibold underline cursor-pointer"
                >
                  Enable Protection
                </button>
              )}
            </div>
          </div>
        </section>

        {/* 5. Catalog Purge & Count Reset */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-xl">
          <div className="p-4 rounded-2xl bg-rose-500/5 border border-rose-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="font-bold text-rose-300 text-xs sm:text-sm block">
                Catalog Purge &amp; Count Reset Screen
              </span>
              <span className="text-xs text-slate-400">
                Open the isolated safety screen to reset counted quantities to 0 or delete all (
                {Math.max(localDbCount, session.items.length)}) catalog items.
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                soundFx.playKeyClick();
                onOpenDeleteAllScreen();
              }}
              className="px-4 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-bold text-xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-400" />
              <span>Open Reset Screen</span>
            </button>
          </div>
        </section>

        <div className="flex items-center justify-center gap-1.5 text-xs text-slate-500 pt-1">
          <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>Deduplication uses exact SKU keys &bull; Zero data loss on app updates</span>
        </div>
      </main>
    </div>
  );
}
