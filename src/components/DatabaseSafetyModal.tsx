import React, { useState, useEffect } from 'react';
import {
  X,
  ShieldCheck,
  Database,
  Download,
  Upload,
  RefreshCw,
  HardDrive,
  Cloud,
  CheckCircle2,
  AlertCircle,
  Info,
  Trash2,
  ExternalLink,
  FileCode,
  Copy,
  Check,
  FolderSync,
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
  syncMicroBizFromDropboxSharedLink,
  syncMicroBizInvoiceDbfFromSharedLink,
  syncMicroBizPoHiFromSharedLink,
  syncMicroBizSalesFromLocalBuffer,
  syncMicroBizPoHiFromLocalBuffer,
  uploadAndLinkMicroBizFileToDrive,
  attachLocalMicroBizFileHandle,
  syncMicroBizFromLocalBuffer,
  checkAndPullMicroBizPosStock,
  hasLocalMicroBizFileHandle,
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

interface DatabaseSafetyModalProps {
  isOpen: boolean;
  onClose: () => void;
  localDbCount: number;
  session: InventorySession;
  currentUser?: User | null;
  onSyncFromDb: () => void;
  onOpenDeleteAllScreen?: () => void;
  onRefreshData?: (options?: { fullSessionReload?: boolean }) => void;
}

export function DatabaseSafetyModal({
  isOpen,
  onClose,
  localDbCount,
  session,
  currentUser,
  onSyncFromDb,
  onOpenDeleteAllScreen,
  onRefreshData,
}: DatabaseSafetyModalProps) {
  if (!isOpen) return null;

  const [isPersisted, setIsPersisted] = useState<boolean | null>(null);
  const [storageEstimate, setStorageEstimate] = useState<{ quota?: number; usage?: number }>({});
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isRestoring, setIsRestoring] = useState<boolean>(false);
  const [notification, setNotification] = useState<{
    message: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');

  // Google Drive State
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

  const [pendingDriveOverwrite, setPendingDriveOverwrite] = useState<DriveBackupFileMeta | null>(
    null
  );
  const [pendingDriveRestore, setPendingDriveRestore] = useState<DriveSnapshotInspectResult | null>(
    null
  );
  const [driveRestoreMode, setDriveRestoreMode] = useState<'merge' | 'replace'>('merge');

  // Automated Single-File POS (PRODUCT.DBF) Sync State
  const [posConfig, setPosConfig] = useState<MicroBizPosSyncConfig>(() =>
    getMicroBizPosSyncConfig()
  );
  const [isPosPolling, setIsPosPolling] = useState<boolean>(false);
  const [gdriveLinkInput, setGdriveLinkInput] = useState<string>(
    () => getMicroBizPosSyncConfig().gdriveSharedUrl || ''
  );
  const [invoiceDbfLinkInput, setInvoiceDbfLinkInput] = useState<string>(
    () => getMicroBizPosSyncConfig().invoiceDbfSharedUrl || ''
  );
  const [poHiDbfLinkInput, setPoHiDbfLinkInput] = useState<string>(
    () => getMicroBizPosSyncConfig().poHiDbfSharedUrl || ''
  );
  const [isSyncingInvoiceDbf, setIsSyncingInvoiceDbf] = useState<boolean>(false);
  const [isSyncingPoHiDbf, setIsSyncingPoHiDbf] = useState<boolean>(false);
  const [dropboxLinkInput, setDropboxLinkInput] = useState<string>(
    () => getMicroBizPosSyncConfig().dropboxSharedUrl || ''
  );
  const [showWindowsScriptHelper, setShowWindowsScriptHelper] = useState<boolean>(true);
  const [winPosFilePath, setWinPosFilePath] = useState<string>(
    'C:\\Program Files (x86)\\Microbiz\\Business\\invoice.dbf'
  );
  const [winCloudFolder, setWinCloudFolder] = useState<string>(
    'G:\\My Drive'
  );
  const [copiedTaskCmd, setCopiedTaskCmd] = useState<boolean>(false);
  const [copiedBatScript, setCopiedBatScript] = useState<boolean>(false);
  const [isSavingBatToDrive, setIsSavingBatToDrive] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      ensurePersistentStorage().then((status) => {
        setIsPersisted(status.persisted);
        setStorageEstimate({ quota: status.quota, usage: status.usage });
      });
    }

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
  }, [isOpen]);

  if (!isOpen) return null;

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'info', duration = 5000) => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), duration);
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
        ? 'Google Drive Auto-Sync enabled.'
        : 'Google Drive Auto-Sync turned off.',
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
        setPendingDriveOverwrite(existingFile);
      } else {
        await executeDriveBackup();
      }
    } catch (err: any) {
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
        `${res.updatedExisting ? 'Updated' : 'Saved'} "${res.name}" (${res.totalProducts} products) in Google Drive.`,
        'success'
      );
    } catch (err: any) {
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
      soundFx.playNotFound();
      showToast(err.message || 'Could not find a backup file in Google Drive.', 'error');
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
      soundFx.playNotFound();
      showToast(err.message || 'Failed to restore from Google Drive backup.', 'error');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleExportBackup = async () => {
    setIsExporting(true);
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
      setIsExporting(false);
    }
  };

  const handleShareBackup = async () => {
    setIsExporting(true);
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
      setIsExporting(false);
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

  const handleLinkGdriveSingleFile = async () => {
    const clean = gdriveLinkInput.trim();
    if (!clean) {
      showToast('Paste the Google Drive shared link for PRODUCT.DBF first.', 'error');
      return;
    }
    soundFx.playKeyClick();
    try {
      const res = await syncMicroBizFromGoogleDriveSharedLink(clean, { force: true });
      soundFx.playCountConfirmed();
      showToast(
        `Linked & synced ${res.event?.fileName || 'PRODUCT.DBF'} (${res.event?.updatedCount || 0} quantities updated). Auto-sync active!`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to sync from Google Drive link.', 'error');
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

  const handleUploadSingleFileToGdrive = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    soundFx.playKeyClick();
    try {
      if (!hasDriveToken) {
        const authRes = await googleSignIn();
        if (!authRes) return;
        setHasDriveToken(true);
      }
      const buffer = await file.arrayBuffer();
      const res = await uploadAndLinkMicroBizFileToDrive(buffer, file.name);
      soundFx.playCountConfirmed();
      showToast(
        `Uploaded & linked "${res.fileName}" in Google Drive (${res.updatedCount} quantities synced).`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to upload PRODUCT.DBF to Google Drive.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleLinkDropboxSingleFile = async () => {
    const clean = dropboxLinkInput.trim();
    if (!clean) {
      showToast('Paste the Dropbox shared link for PRODUCT.DBF first.', 'error');
      return;
    }
    soundFx.playKeyClick();
    try {
      const res = await syncMicroBizFromDropboxSharedLink(clean, { force: true });
      soundFx.playCountConfirmed();
      showToast(
        `Linked & synced ${res.event?.fileName || 'PRODUCT.DBF'} from Dropbox (${res.event?.updatedCount || 0} quantities updated).`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to sync from Dropbox link.', 'error');
    }
  };

  const handleAttachLocalPosFile = async () => {
    soundFx.playKeyClick();
    const anyWin = window as any;
    if (typeof anyWin.showOpenFilePicker === 'function') {
      try {
        const [handle] = await anyWin.showOpenFilePicker({
          multiple: false,
          types: [
            {
              description: 'MicroBiz POS Product File (PRODUCT.DBF or CSV)',
              accept: {
                'application/octet-stream': ['.dbf', '.DBF'],
                'text/csv': ['.csv', '.CSV'],
              },
            },
          ],
        });
        if (handle) {
          const event = await attachLocalMicroBizFileHandle(handle);
          soundFx.playCountConfirmed();
          showToast(
            `Watching local file "${event.fileName}" — synced ${event.updatedCount} product quantities!`,
            'success'
          );
          onRefreshData?.();
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          showToast(err.message || 'Could not attach local POS file.', 'error');
        }
      }
    } else {
      const el = document.getElementById('pos-single-file-fallback-input');
      el?.click();
    }
  };

  const handleLocalPosFileFallback = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    soundFx.playKeyClick();
    try {
      const buffer = await file.arrayBuffer();
      const event = await syncMicroBizFromLocalBuffer(buffer, file.name, file.lastModified);
      soundFx.playCountConfirmed();
      showToast(
        `Synced "${event.fileName}": Updated quantities for ${event.updatedCount} products!`,
        'success'
      );
      onRefreshData?.();
    } catch (err: any) {
      soundFx.playNotFound();
      showToast(err.message || 'Failed to read POS file.', 'error');
    } finally {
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
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center px-3 sm:px-4 pt-[max(env(safe-area-inset-top,0px),2.75rem)] md:pt-4 pb-[max(env(safe-area-inset-bottom,0px),4.25rem)] md:pb-4 overflow-y-auto">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl max-w-2xl w-full overflow-hidden shadow-2xl flex flex-col max-h-[calc(100dvh-7rem)] md:max-h-[90vh]">
        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900/90">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <ShieldCheck className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base sm:text-lg font-extrabold text-white">
                  MicroBiz POS Sync &amp; Database Safety
                </h3>
              </div>
              <p className="text-xs text-slate-400">
                Automated INVOICE.DBF &amp; PO_HI.DBF sync + Google Drive &amp; local backups
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1">
          {notification && (
            <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,1.25rem))] left-1/2 -translate-x-1/2 z-[100] w-[calc(100%-2rem)] max-w-md pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
              <div
                className={`px-4 py-3 rounded-2xl border shadow-2xl shadow-black/80 backdrop-blur-md flex items-center justify-between gap-2.5 text-xs font-bold ${
                  notification.type === 'success'
                    ? 'bg-slate-900/95 border-emerald-500/50 text-emerald-200'
                    : notification.type === 'error'
                    ? 'bg-slate-900/95 border-rose-500/50 text-rose-200'
                    : 'bg-slate-900/95 border-amber-500/50 text-amber-200'
                }`}
              >
                <div className="flex items-center gap-2">
                  {notification.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                  <span>{notification.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setNotification(null)}
                  className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Automated POS (INVOICE.DBF, PO_HI.DBF & PRODUCT.DBF) Sync Section */}
          <div className="bg-slate-950/80 border border-sky-500/35 rounded-2xl p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderSync className="w-4 h-4 text-sky-400 shrink-0" />
                <span className="text-xs font-extrabold uppercase tracking-wider text-sky-300">
                  MicroBiz DBF Sync (`INVOICE.DBF`, `PO_HI.DBF` &amp; `PRODUCT.DBF`)
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePosSyncNow}
                  disabled={isPosPolling || isSyncingInvoiceDbf || isSyncingPoHiDbf}
                  className="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 font-bold text-[11px] flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${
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
            </div>

            <p className="text-[11px] text-slate-300 leading-relaxed">
              Sales from <strong className="text-amber-300">`invoice.dbf`</strong> (Day Price <code className="text-amber-300">CUST_NUM = 6</code> vs. Night Price <code className="text-emerald-300">Blank / 7</code>) and <strong className="text-emerald-300">`po_hi.dbf`</strong> (Vendor Invoices + Negative-Qty Bar/Restaurant Supply at Cost / $0 Profit). <strong className="text-sky-300">`product.dbf`</strong> only syncs quantities when starting a new inventory count.
            </p>

            {/* Auto-Polling Switch & Interval Selector */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-2.5 rounded-xl bg-slate-900 border border-slate-800">
              <div className="flex items-center gap-2.5">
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
                  <span className="text-xs font-bold text-white block">
                    Auto-Poll `INVOICE.DBF` &amp; `PO_HI.DBF` for Sales
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">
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
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs font-mono text-sky-300"
                >
                  <option value={30}>30 sec</option>
                  <option value={60}>1 min</option>
                  <option value={120}>2 min</option>
                  <option value={300}>5 min</option>
                </select>
              </div>
            </div>

            {/* INVOICE.DBF, PO_HI.DBF & PRODUCT.DBF Google Drive Shared Links */}
            <div className="space-y-3.5 p-3 rounded-xl bg-slate-900/90 border border-slate-800 text-xs">
              {/* 1. INVOICE.DBF (Sales - Day Price CUST_NUM=6 vs Night Price Blank/7) */}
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
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-amber-400"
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

              {/* 2. PO_HI.DBF (Vendor Invoices + Negative-Qty Bar/Restaurant Sales at Cost) */}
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
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-emerald-400"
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

              {/* 3. PRODUCT.DBF (Sync Quantities on New Inventory Count) */}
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
                    value={gdriveLinkInput}
                    onChange={(e) => setGdriveLinkInput(e.target.value)}
                    placeholder="Paste Google Drive link for product.dbf..."
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-sky-400"
                  />
                  <button
                    type="button"
                    onClick={handleLinkGdriveSingleFile}
                    className="px-3.5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold text-xs whitespace-nowrap cursor-pointer"
                  >
                    Sync Quantities
                  </button>
                  <label className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-300 border border-sky-500/30 font-bold text-xs whitespace-nowrap cursor-pointer text-center">
                    <span>Local File</span>
                    <input
                      type="file"
                      accept=".dbf,.DBF,.csv,.CSV"
                      onChange={handleLocalPosFileFallback}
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
                <div className="mt-2.5 p-3 rounded-xl bg-slate-900 border border-amber-500/30 space-y-2.5 text-xs">
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    Run this PowerShell script (<code className="text-emerald-300">.ps1</code>) on your POS PC to silently monitor <code className="text-amber-300">C:\Program Files (x86)\Microbiz\Business\invoice.dbf</code> and <code className="text-amber-300">po_hi.dbf</code> in the background (<strong className="text-white">completely hidden with no window or taskbar icon</strong>) and copy them to Google Drive (<code className="text-emerald-300">G:\My Drive</code>) whenever a change is detected:
                  </p>
                  <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 space-y-1 text-[11px] text-amber-100">
                    <div className="font-extrabold text-amber-300 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>How Hidden PowerShell Monitoring Works:</span>
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                      <li>
                        <strong className="text-white">Runs 100% Hidden:</strong> Automatically relaunches itself detached with <code className="text-emerald-300">-WindowStyle Hidden</code> and Win32 <code className="text-emerald-300">SW_HIDE</code> so no PowerShell window stays on screen.
                      </li>
                      <li>
                        <strong className="text-white">Non-Locking Shared Read:</strong> Opens <code className="text-amber-300">invoice.dbf</code> and <code className="text-amber-300">po_hi.dbf</code> with <code className="text-emerald-300">FileShare.ReadWrite</code> every 5 seconds to check their MD5 hash without locking MicroBiz POS.
                      </li>
                      <li>
                        <strong className="text-white">Right-click &rarr; &ldquo;Run with PowerShell&rdquo;</strong> (do <strong className="text-rose-300">NOT</strong> run as administrator so user-mounted Google Drive letters remain writable).
                      </li>
                    </ul>
                  </div>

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
                              : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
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
                        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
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
                        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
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
                      <span>Download Monitor_MicroBiz_To_Google_Drive.ps1</span>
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
                    <pre className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[10px] font-mono text-amber-200/90 overflow-x-auto whitespace-pre-wrap break-all max-h-36 overflow-y-auto select-all">
                      {generateWindowsSingleFilePosSyncBatScript(winPosFilePath, winCloudFolder)}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Google Drive Cloud Backup & Sync Section */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-sky-400 block">
                Google Drive Cloud Backup &amp; Auto-Sync
              </span>
              {isConnectingDrive && (
                <span className="text-[11px] text-amber-400 font-semibold">Connecting...</span>
              )}
            </div>

            <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900 border border-slate-800">
              <div className="space-y-0.5">
                <span className="text-xs font-bold text-white block">
                  Auto-Sync to Google Drive
                </span>
                <span className="text-[11px] text-slate-400 block">
                  Automatically save changes to {DRIVE_BACKUP_FILENAME}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoSyncEnabled}
                onClick={() => handleToggleAutoSync(!autoSyncEnabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  autoSyncEnabled ? 'bg-emerald-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                    autoSyncEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {pendingDriveOverwrite && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 space-y-2 text-xs">
                <p className="text-slate-200">
                  Update existing <strong>{pendingDriveOverwrite.name}</strong> in Google Drive with {localDbCount} products?
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingDriveOverwrite(null)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => executeDriveBackup(pendingDriveOverwrite.id)}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-bold cursor-pointer"
                  >
                    Confirm Overwrite
                  </button>
                </div>
              </div>
            )}

            {pendingDriveRestore && (
              <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/40 space-y-2 text-xs">
                <p className="text-slate-200">
                  Restore <strong>{pendingDriveRestore.totalProducts} products</strong> from Google Drive ({pendingDriveRestore.fileMeta.name})?
                </p>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="modalDriveRestoreMode"
                      value="merge"
                      checked={driveRestoreMode === 'merge'}
                      onChange={() => setDriveRestoreMode('merge')}
                    />
                    <span className="text-emerald-400 font-semibold">Merge (Safe)</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="modalDriveRestoreMode"
                      value="replace"
                      checked={driveRestoreMode === 'replace'}
                      onChange={() => setDriveRestoreMode('replace')}
                    />
                    <span className="text-rose-300 font-semibold">Replace</span>
                  </label>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingDriveRestore(null)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={executeConfirmDriveRestore}
                    disabled={isRestoring}
                    className="px-3 py-1.5 rounded-lg bg-sky-400 text-slate-950 font-bold cursor-pointer"
                  >
                    {isRestoring ? 'Restoring...' : 'Confirm Restore'}
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleInitiateDriveBackup}
                disabled={isCheckingDriveBackup || isDriveSyncing}
                className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-sky-500/40 text-left transition-all cursor-pointer"
              >
                <div className="flex items-center gap-2 text-sky-400 font-bold text-xs mb-0.5">
                  <Upload className="w-3.5 h-3.5" />
                  <span>
                    {isCheckingDriveBackup || isDriveSyncing
                      ? 'Saving to Drive...'
                      : 'Backup to Google Drive'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Save JSON snapshot to your Google Drive.
                </p>
              </button>

              <button
                type="button"
                onClick={handleInitiateDriveRestore}
                disabled={isCheckingDriveRestore || isRestoring}
                className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-emerald-500/40 text-left transition-all cursor-pointer"
              >
                <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs mb-0.5">
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {isCheckingDriveRestore
                      ? 'Checking Drive...'
                      : 'Restore from Google Drive'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Restore or merge from Google Drive backup.
                </p>
              </button>
            </div>

            {driveSyncMeta?.webViewLink && (
              <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                <span>
                  Last synced: {new Date(driveSyncMeta.lastSyncedAt).toLocaleTimeString()}
                </span>
                <a
                  href={driveSyncMeta.webViewLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-semibold underline"
                >
                  <span>Open in Drive</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>

          {/* Current Storage Architecture Details */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
              Active Storage Layers
            </span>

            <div className="space-y-2.5 text-xs">
              {/* Layer 1: IndexedDB */}
              <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                <div className="flex items-center gap-2.5">
                  <Database className="w-4 h-4 text-emerald-400" />
                  <div>
                    <span className="font-bold text-white block">
                      Offline Product Database (IndexedDB)
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Stores master product catalog deduplicated by SKU
                    </span>
                  </div>
                </div>
                <span className="font-mono font-bold text-emerald-400 text-xs">
                  {localDbCount} items
                </span>
              </div>

              {/* Layer 2: LocalStorage Sessions */}
              <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="w-4 h-4 text-amber-400" />
                  <div>
                    <span className="font-bold text-white block">
                      Session &amp; Scan History Mirror
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Active counting audits, variances, and time-stamped logs
                    </span>
                  </div>
                </div>
                <span className="font-mono font-bold text-amber-400 text-xs">
                  {session.items.length} items
                </span>
              </div>

              {/* Layer 3: Google Drive Cloud Backup */}
              <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                <div className="flex items-center gap-2.5">
                  <Cloud className="w-4 h-4 text-sky-400" />
                  <div>
                    <span className="font-bold text-white block">
                      Google Drive Cloud Backup
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {currentUser && hasDriveToken
                        ? `Connected as ${currentUser.email}`
                        : 'Optional personal Google Drive JSON snapshot'}
                    </span>
                  </div>
                </div>
                <span
                  className={`text-[11px] font-semibold ${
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

            {/* Persistent Storage Protection Status */}
            <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-xs">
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
            {storageEstimate.usage !== undefined && (
              <div className="text-[11px] text-slate-500 font-mono">
                Storage Used: {formatBytes(storageEstimate.usage)}
              </div>
            )}
          </div>

          {/* Local File Backup & Restore Tools */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
              Local File Backup &amp; Migration Tools
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Export Full Backup */}
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
                <div className="flex items-center gap-2 text-amber-400 font-bold text-xs">
                  <Download className="w-4 h-4" />
                  <span>Local Backup (.json)</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-normal">
                  Download or share a complete portable backup of all products, product locations, counts, and history.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleExportBackup}
                    disabled={isExporting}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{isExporting ? 'Saving...' : 'Download .json'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleShareBackup}
                    disabled={isExporting}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Share / Save to Phone</span>
                  </button>
                </div>
              </div>

              {/* Sync Local DB */}
              <button
                type="button"
                onClick={() => {
                  soundFx.playKeyClick();
                  onSyncFromDb();
                  onClose();
                }}
                className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-emerald-500/40 text-left transition-all cursor-pointer group"
              >
                <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs mb-1">
                  <RefreshCw className="w-4 h-4" />
                  <span>Reload &amp; Sync Local DB</span>
                </div>
                <p className="text-[11px] text-slate-400 leading-normal">
                  Refresh and verify all products saved in your device&apos;s offline database.
                </p>
              </button>
            </div>

            {/* Dedicated Product Locations Backup & Restore */}
            <div className="p-3 rounded-xl bg-slate-900 border border-emerald-500/25 space-y-2">
              <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs">
                <MapPin className="w-4 h-4" />
                <span>Product Locations Backup (.json)</span>
              </div>
              <p className="text-[11px] text-slate-400 leading-normal">
                Export or restore saved locations, hierarchy, barcodes, and per-SKU location assignments without overwriting prices or stock.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={handleExportLocationsBackup}
                  disabled={isExportingLocations}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isExportingLocations ? 'Saving...' : 'Download Locations .json'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleShareLocationsBackup}
                  disabled={isExportingLocations}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Share</span>
                </button>
                <label className="px-3 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 hover:border-emerald-400 text-slate-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors">
                  <Upload className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    {isRestoringLocations
                      ? 'Restoring...'
                      : `Restore (${restoreMode === 'merge' ? 'Merge' : 'Replace'})`}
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
            <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-300 flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-amber-400" />
                  <span>Restore from Local File</span>
                </span>
                <div className="flex items-center gap-2 text-[11px]">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="restoreMode"
                      value="merge"
                      checked={restoreMode === 'merge'}
                      onChange={() => setRestoreMode('merge')}
                      className="text-amber-500"
                    />
                    <span className="text-emerald-400 font-medium">Merge (Safe)</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      name="restoreMode"
                      value="replace"
                      checked={restoreMode === 'replace'}
                      onChange={() => setRestoreMode('replace')}
                      className="text-rose-500"
                    />
                    <span className="text-slate-400">Replace</span>
                  </label>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <label className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 hover:border-amber-400 text-xs text-slate-300 font-mono text-center cursor-pointer transition-colors">
                  <span>{isRestoring ? 'Reading backup...' : 'Choose .json Backup File'}</span>
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleFileRestore}
                    disabled={isRestoring}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* Entry Link to Dedicated Separate Delete All / Reset Counts Screen */}
            {onOpenDeleteAllScreen && (
              <div className="p-3.5 rounded-xl bg-rose-500/5 border border-rose-500/25 flex items-center justify-between gap-3">
                <div>
                  <span className="font-bold text-rose-300 text-xs block">
                    Catalog Purge &amp; Count Reset Screen
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Open separate screen to reset counts to 0 or delete all ({Math.max(localDbCount, session.items.length)}) items
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    soundFx.playKeyClick();
                    onClose();
                    onOpenDeleteAllScreen();
                  }}
                  className="px-3.5 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-bold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                  <span>Open Reset Screen</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-slate-800 bg-slate-950/80 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs text-slate-400">
            <Info className="w-3.5 h-3.5 text-slate-500" />
            <span>Deduplication uses exact SKU keys &bull; Zero data loss</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
