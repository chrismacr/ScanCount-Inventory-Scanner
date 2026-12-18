import { getAccessToken, clearAccessToken, hasCachedDriveToken } from './auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  exportFullDatabaseBackup,
  syncPosStockToLocalDb,
  getLocalProductsSync,
  saveMicroBizSalesRecords,
  upsertReceivingInvoicesFromMicroBizPo,
  flushPendingIndexedDbProductWrites,
  MicroBizPoSyncSummary,
} from './localProductDb';
import {
  parseMicroBizBufferOrCsvAsync,
  parseMicroBizSalesBufferOrCsvAsync,
  parseMicroBizPurchaseOrderFilesAsync,
  yieldToBrowserMainThread,
  DbfFieldMappingProfile,
} from '../utils/dbfParser';
import { InventoryItem, MicroBizSalesSyncResult } from '../types/inventory';
import { hasCountInProgress } from '../utils/storage';

export const DBF_SYNC_PAUSED_DURING_COUNT_MSG =
  'DBF syncing is paused while an inventory count is in progress. Finalize or delete the active count to resume DBF syncing.';

function assertDbfSyncAllowed(allowDuringCount?: boolean): void {
  if (!allowDuringCount && hasCountInProgress()) {
    throw new Error(DBF_SYNC_PAUSED_DURING_COUNT_MSG);
  }
}

export interface DriveUploadResult {
  id: string;
  name: string;
  webViewLink?: string;
  mimeType: string;
  modifiedTime?: string;
}

export interface DriveBackupFileMeta {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
  size?: string;
}

export interface SavedDriveSyncMeta {
  fileId: string;
  fileName: string;
  lastSyncedAt: string;
  webViewLink?: string;
  totalProducts?: number;
}

export interface DriveSnapshotInspectResult {
  fileMeta: DriveBackupFileMeta;
  jsonString: string;
  totalProducts: number;
  totalSessions: number;
  exportedAt?: string;
}

export type MicroBizPollingInterval = 30 | 60 | 120 | 300;

export interface MicroBizPosSyncConfig {
  enabled: boolean;
  intervalSeconds: MicroBizPollingInterval;
  sourceType: 'gdrive' | 'dropbox' | 'local_file';
  quantitiesOnly?: boolean;
  skipUnmatched?: boolean;
  watchedFileId?: string;
  watchedFileName: string;
  watchedFileWebViewLink?: string;
  gdriveSharedUrl?: string;
  dropboxSharedUrl?: string;
  dropboxFilePath?: string;
  dropboxAccessToken?: string;
  lastFileHash?: string;
  lastFileModifiedTime?: string;
  lastSyncedAt?: string;
  lastCheckedAt?: string;
  lastSyncTotalSkus?: number;
  lastSyncUpdatedCount?: number;
  lastSyncAddedCount?: number;
  lastError?: string | null;
  /** Optional Google Drive / Dropbox shared link for MicroBiz INVOICE.DBF (CUST_NUM 6 = Day Price, blank/7 = Night Price) */
  invoiceDbfSharedUrl?: string;
  lastInvoiceSyncedAt?: string;
  lastInvoiceFingerprint?: string;
  lastInvoiceSummary?: string;
  /** Optional Google Drive / Dropbox shared link for MicroBiz PO_HI.DBF (Vendor Invoices + Negative-Qty Sales) */
  poHiDbfSharedUrl?: string;
  lastPoHiSyncedAt?: string;
  lastPoHiFingerprint?: string;
  lastPoHiSummary?: string;
}

export interface MicroBizStockUpdateEvent {
  updatedCount: number;
  addedCount: number;
  totalCatalogCount: number;
  mergedItems: InventoryItem[];
  fileName: string;
  modifiedTime?: string;
  syncedAt: string;
  salesDeltaEventsCount?: number;
  salesDeltaUnitsCount?: number;
}



export const DRIVE_BACKUP_FILENAME = 'scancount_database_backup.json';
const DRIVE_AUTOSYNC_KEY = 'scancount_gdrive_autosync_v1';
const DRIVE_META_KEY = 'scancount_gdrive_meta_v1';

// Listeners for Drive sync status updates
const syncListeners = new Set<(meta: SavedDriveSyncMeta | null, isSyncing: boolean) => void>();
let isCurrentlySyncing = false;
let autoSyncTimeout: ReturnType<typeof setTimeout> | null = null;

function notifySyncListeners(meta: SavedDriveSyncMeta | null, isSyncing: boolean) {
  isCurrentlySyncing = isSyncing;
  syncListeners.forEach((listener) => {
    try {
      listener(meta, isSyncing);
    } catch (e) {
      console.error('Error in Drive sync listener:', e);
    }
  });
}

export function onDriveSyncStateChanged(
  callback: (meta: SavedDriveSyncMeta | null, isSyncing: boolean) => void
): () => void {
  syncListeners.add(callback);
  callback(getSavedDriveSyncMeta(), isCurrentlySyncing);
  return () => {
    syncListeners.delete(callback);
  };
}

export function getDriveAutoSyncEnabled(): boolean {
  try {
    return localStorage.getItem(DRIVE_AUTOSYNC_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setDriveAutoSyncEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(DRIVE_AUTOSYNC_KEY, enabled ? 'true' : 'false');
    notifySyncListeners(getSavedDriveSyncMeta(), isCurrentlySyncing);
  } catch (e) {
    console.warn('Failed to persist Google Drive auto-sync setting:', e);
  }
}

export function getSavedDriveSyncMeta(): SavedDriveSyncMeta | null {
  try {
    const raw = localStorage.getItem(DRIVE_META_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SavedDriveSyncMeta;
  } catch {
    return null;
  }
}

export function setSavedDriveSyncMeta(meta: SavedDriveSyncMeta | null): void {
  try {
    if (meta) {
      localStorage.setItem(DRIVE_META_KEY, JSON.stringify(meta));
    } else {
      localStorage.removeItem(DRIVE_META_KEY);
    }
    notifySyncListeners(meta, isCurrentlySyncing);
  } catch (e) {
    console.warn('Failed to persist Google Drive sync metadata:', e);
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

/**
 * Searches Google Drive for the existing ScanCount JSON database backup file created by this app.
 */
export async function findExistingDriveBackupFile(): Promise<DriveBackupFileMeta | null> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('You must sign in with Google to access Google Drive.');
  }

  const query = encodeURIComponent(
    `name = '${DRIVE_BACKUP_FILENAME}' and trashed = false`
  );
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&pageSize=10&fields=files(id,name,modifiedTime,webViewLink,size)`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    const apiMessage = errData.error?.message || '';
    if (response.status === 401 || response.status === 403) {
      clearAccessToken();
      if (response.status === 403) {
        throw new Error(
          apiMessage ||
            'Google Drive permission was not granted or Google Drive API is not yet enabled. Please sign in with Google again and allow Google Drive file access.'
        );
      }
      throw new Error(
        'Your Google Drive session token has expired. Please sign in with Google again.'
      );
    }
    throw new Error(
      apiMessage || `Failed to check Google Drive files (${response.status})`
    );
  }

  const data = await response.json();
  const files = Array.isArray(data.files) ? data.files : [];
  if (files.length === 0) return null;

  files.sort((a: any, b: any) => {
    const tA = a.modifiedTime ? new Date(a.modifiedTime).getTime() : 0;
    const tB = b.modifiedTime ? new Date(b.modifiedTime).getTime() : 0;
    return tB - tA;
  });

  const latest = files[0];
  return {
    id: latest.id,
    name: latest.name,
    modifiedTime: latest.modifiedTime,
    webViewLink: latest.webViewLink || `https://drive.google.com/file/d/${latest.id}/view`,
    size: latest.size,
  };
}

/**
 * Uploads or updates the full JSON database snapshot (`scancount_database_backup.json`) on Google Drive.
 */
export async function saveDatabaseSnapshotToGoogleDrive(
  existingFileId?: string
): Promise<DriveUploadResult & { updatedExisting: boolean; lastSyncedAt: string; totalProducts: number }> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('You must sign in with Google to save your database to Google Drive.');
  }

  notifySyncListeners(getSavedDriveSyncMeta(), true);

  try {
    const jsonContent = await exportFullDatabaseBackup();
    let parsedProductsCount = 0;
    try {
      const parsed = JSON.parse(jsonContent);
      parsedProductsCount = Number(parsed.totalProducts) || 0;
    } catch {
      // ignore
    }

    let targetFileId = existingFileId;
    if (!targetFileId) {
      const existing = await findExistingDriveBackupFile().catch(() => null);
      if (existing?.id) {
        targetFileId = existing.id;
      }
    }

    const boundary = '-------314159265358979323846';
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--`;

    const metadata = {
      name: DRIVE_BACKUP_FILENAME,
      mimeType: 'application/json',
      description: `ScanCount Full Inventory Database Snapshot (${parsedProductsCount} products) synced on ${new Date().toLocaleString()}`,
    };

    const multipartRequestBody =
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      jsonContent +
      closeDelimiter;

    let response: Response;
    let updatedExisting = false;

    if (targetFileId) {
      updatedExisting = true;
      response = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
          targetFileId
        )}?uploadType=multipart&fields=id,name,webViewLink,mimeType,modifiedTime`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartRequestBody,
        }
      );

      // If the previously stored fileId was deleted from Google Drive, create a fresh file
      if (response.status === 404) {
        updatedExisting = false;
        response = await fetch(
          'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,mimeType,modifiedTime',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': `multipart/related; boundary=${boundary}`,
            },
            body: multipartRequestBody,
          }
        );
      }
    } else {
      response = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,mimeType,modifiedTime',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartRequestBody,
        }
      );
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const message =
        errorData.error?.message || `Google Drive backup failed with status ${response.status}`;
      if (response.status === 401 || response.status === 403) {
        clearAccessToken();
        if (response.status === 401) {
          throw new Error(
            'Your Google Drive session token has expired. Please sign in with Google again.'
          );
        }
      }
      throw new Error(message);
    }

    const result = await response.json();
    const webViewLink =
      result.webViewLink || `https://drive.google.com/file/d/${result.id}/view`;
    const lastSyncedAt = new Date().toISOString();

    const syncMeta: SavedDriveSyncMeta = {
      fileId: result.id,
      fileName: result.name || DRIVE_BACKUP_FILENAME,
      lastSyncedAt,
      webViewLink,
      totalProducts: parsedProductsCount,
    };
    setSavedDriveSyncMeta(syncMeta);

    return {
      id: result.id,
      name: result.name || DRIVE_BACKUP_FILENAME,
      webViewLink,
      mimeType: result.mimeType || 'application/json',
      modifiedTime: result.modifiedTime,
      updatedExisting,
      lastSyncedAt,
      totalProducts: parsedProductsCount,
    };
  } finally {
    notifySyncListeners(getSavedDriveSyncMeta(), false);
  }
}

/**
 * Downloads and inspects the latest `scancount_database_backup.json` from Google Drive
 * so the user can review and confirm before restoring or merging.
 */
export async function fetchDatabaseSnapshotFromGoogleDrive(
  fileId?: string
): Promise<DriveSnapshotInspectResult> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('You must sign in with Google to restore from Google Drive.');
  }

  let fileMeta: DriveBackupFileMeta | null = null;
  if (fileId) {
    fileMeta = {
      id: fileId,
      name: DRIVE_BACKUP_FILENAME,
      webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
    };
  } else {
    fileMeta = await findExistingDriveBackupFile();
  }

  if (!fileMeta) {
    throw new Error(
      `No "${DRIVE_BACKUP_FILENAME}" backup file was found in your Google Drive. Create a backup first.`
    );
  }

  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileMeta.id)}?alt=media`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) {
      clearAccessToken();
      if (response.status === 401) {
        throw new Error(
          'Your Google Drive session token has expired. Please sign in with Google again.'
        );
      }
    }
    throw new Error(
      errData.error?.message || `Failed to download backup from Google Drive (${response.status})`
    );
  }

  const jsonString = await response.text();
  let parsed: any;
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    throw new Error('The backup file on Google Drive contains invalid JSON.');
  }

  if (!parsed || !Array.isArray(parsed.products)) {
    throw new Error('The backup file on Google Drive does not contain a valid products array.');
  }

  return {
    fileMeta,
    jsonString,
    totalProducts: parsed.products.length,
    totalSessions: Array.isArray(parsed.sessions) ? parsed.sessions.length : 0,
    exportedAt: parsed.exportedAt || fileMeta.modifiedTime,
  };
}

/**
 * Schedules a debounced background sync to Google Drive if Auto-Sync is enabled
 * and the user has an active Google Drive token.
 */
export function scheduleAutoSyncToGoogleDrive(): void {
  if (!getDriveAutoSyncEnabled() || !hasCachedDriveToken()) {
    return;
  }

  if (autoSyncTimeout) {
    clearTimeout(autoSyncTimeout);
  }

  autoSyncTimeout = setTimeout(() => {
    autoSyncTimeout = null;
    if (!getDriveAutoSyncEnabled() || !hasCachedDriveToken()) return;
    const savedMeta = getSavedDriveSyncMeta();
    saveDatabaseSnapshotToGoogleDrive(savedMeta?.fileId).catch((err) => {
      console.warn('Google Drive background auto-sync skipped:', err);
    });
  }, 2200);
}

/**
 * Uploads a CSV file or Google Spreadsheet to Google Drive using the Drive v3 multipart upload endpoint.
 */
export async function uploadCsvToGoogleDrive(
  filename: string,
  csvContent: string,
  convertToGoogleSheets: boolean = false
): Promise<DriveUploadResult> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('You must sign in with Google to upload files to Google Drive.');
  }

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const cleanBaseName = filename.replace(/\.(csv|xls|xlsx)$/i, '');
  const metadata: Record<string, any> = {
    name: convertToGoogleSheets ? cleanBaseName : `${cleanBaseName}.csv`,
    description: `Exported from ScanCount Barcode Inventory Counter on ${new Date().toLocaleString()}`,
  };

  if (convertToGoogleSheets) {
    metadata.mimeType = 'application/vnd.google-apps.spreadsheet';
  }

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: text/csv; charset=UTF-8\r\n\r\n' +
    csvContent +
    closeDelimiter;

  const response = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,mimeType',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartRequestBody,
    }
  );

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const message =
      errorData.error?.message || `Google Drive upload failed with status ${response.status}`;
    if (response.status === 401 || response.status === 403) {
      clearAccessToken();
      if (response.status === 401) {
        throw new Error(
          'Your Google Drive session token has expired. Please click "Authorize Google Drive" to sign in again.'
        );
      }
    }
    throw new Error(message);
  }

  const result = await response.json();
  if (!result.webViewLink && result.id) {
    result.webViewLink = convertToGoogleSheets
      ? `https://docs.google.com/spreadsheets/d/${result.id}/edit`
      : `https://drive.google.com/file/d/${result.id}/view`;
  }
  return result as DriveUploadResult;
}

/**
 * Uploads a binary Blob (such as an .xls or .xlsx Excel workbook) to Google Drive.
 */
export async function uploadBlobToGoogleDrive(
  filename: string,
  blob: Blob,
  mimeType: string,
  convertToGoogleSheets: boolean = false
): Promise<DriveUploadResult> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('You must sign in with Google to upload files to Google Drive.');
  }

  const arrayBuffer = await blob.arrayBuffer();
  const base64Data = arrayBufferToBase64(arrayBuffer);

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const cleanBaseName = filename.replace(/\.(csv|xls|xlsx)$/i, '');
  const metadata: Record<string, any> = {
    name: convertToGoogleSheets ? cleanBaseName : filename,
    description: `Exported from ScanCount Barcode Inventory Counter on ${new Date().toLocaleString()}`,
  };

  if (convertToGoogleSheets) {
    metadata.mimeType = 'application/vnd.google-apps.spreadsheet';
  }

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    `Content-Type: ${mimeType}\r\n` +
    'Content-Transfer-Encoding: base64\r\n\r\n' +
    base64Data +
    closeDelimiter;

  const response = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,mimeType',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartRequestBody,
    }
  );

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const message =
      errorData.error?.message || `Google Drive upload failed with status ${response.status}`;
    if (response.status === 401 || response.status === 403) {
      clearAccessToken();
      if (response.status === 401) {
        throw new Error(
          'Your Google Drive session token has expired. Please click "Authorize Google Drive" to sign in again.'
        );
      }
    }
    throw new Error(message);
  }

  const result = await response.json();
  if (!result.webViewLink && result.id) {
    result.webViewLink = convertToGoogleSheets
      ? `https://docs.google.com/spreadsheets/d/${result.id}/edit`
      : `https://drive.google.com/file/d/${result.id}/view`;
  }
  return result as DriveUploadResult;
}

// ============================================================================
// MICROBIZ FOR WINDOWS POS — REAL-TIME ONE-WAY STOCK SYNC & AUTO-POLLING
// ============================================================================

const MICROBIZ_POS_SYNC_KEY = 'scancount_microbiz_pos_sync_v1';

const DEFAULT_MICROBIZ_CONFIG: MicroBizPosSyncConfig = {
  enabled: false,
  intervalSeconds: 60,
  sourceType: 'gdrive',
  quantitiesOnly: true,
  skipUnmatched: true,
  watchedFileName: 'PRODUCT.DBF',
  lastError: null,
};

const microBizStateListeners = new Set<
  (config: MicroBizPosSyncConfig, isPolling: boolean) => void
>();
const microBizStockUpdateListeners = new Set<
  (event: MicroBizStockUpdateEvent) => void
>();

let isCurrentlyPollingMicroBiz = false;
let localWatchedFileHandle: any = null;

export function getMicroBizPosSyncConfig(): MicroBizPosSyncConfig {
  try {
    const raw = localStorage.getItem(MICROBIZ_POS_SYNC_KEY);
    if (!raw) return { ...DEFAULT_MICROBIZ_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_MICROBIZ_CONFIG,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_MICROBIZ_CONFIG };
  }
}

export function saveMicroBizPosSyncConfig(
  partial: Partial<MicroBizPosSyncConfig>
): MicroBizPosSyncConfig {
  const updated: MicroBizPosSyncConfig = {
    ...getMicroBizPosSyncConfig(),
    ...partial,
  };
  try {
    localStorage.setItem(MICROBIZ_POS_SYNC_KEY, JSON.stringify(updated));
  } catch (e) {
    console.warn('Failed to persist MicroBiz POS sync config:', e);
  }
  notifyMicroBizStateListeners(updated, isCurrentlyPollingMicroBiz);
  return updated;
}

function notifyMicroBizStateListeners(
  config: MicroBizPosSyncConfig,
  isPolling: boolean
) {
  isCurrentlyPollingMicroBiz = isPolling;
  microBizStateListeners.forEach((listener) => {
    try {
      listener(config, isPolling);
    } catch (e) {
      console.error('Error in MicroBiz state listener:', e);
    }
  });
}

function notifyMicroBizStockUpdateListeners(event: MicroBizStockUpdateEvent) {
  microBizStockUpdateListeners.forEach((listener) => {
    try {
      listener(event);
    } catch (e) {
      console.error('Error in MicroBiz stock update listener:', e);
    }
  });
}

export function onMicroBizPosSyncStateChanged(
  callback: (config: MicroBizPosSyncConfig, isPolling: boolean) => void
): () => void {
  microBizStateListeners.add(callback);
  callback(getMicroBizPosSyncConfig(), isCurrentlyPollingMicroBiz);
  return () => {
    microBizStateListeners.delete(callback);
  };
}

export function onMicroBizStockUpdated(
  callback: (event: MicroBizStockUpdateEvent) => void
): () => void {
  microBizStockUpdateListeners.add(callback);
  return () => {
    microBizStockUpdateListeners.delete(callback);
  };
}

export function hasLocalMicroBizFileHandle(): boolean {
  return Boolean(localWatchedFileHandle);
}

/**
 * Lists MicroBiz PRODUCT.DBF or CSV export files available in the user's Google Drive.
 */
export async function listMicroBizFilesFromDrive(): Promise<DriveBackupFileMeta[]> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('You must sign in with Google to browse MicroBiz files in Google Drive.');
  }

  const query = encodeURIComponent(
    "trashed = false and (name contains 'PRODUCT' or name contains 'product' or name contains '.dbf' or name contains '.DBF' or name contains '.csv' or name contains '.CSV')"
  );
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&pageSize=25&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime,webViewLink,size)`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) {
      clearAccessToken();
    }
    throw new Error(
      errData.error?.message || `Failed to list MicroBiz files from Google Drive (${response.status})`
    );
  }

  const data = await response.json();
  const files = Array.isArray(data.files) ? data.files : [];
  return files
    .filter((f: any) => f.name !== DRIVE_BACKUP_FILENAME)
    .map((f: any) => ({
      id: f.id,
      name: f.name,
      modifiedTime: f.modifiedTime,
      webViewLink: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
      size: f.size,
    }));
}

/**
 * Uploads a MicroBiz PRODUCT.DBF or CSV file to Google Drive (or updates an existing linked file)
 * so that Google Drive for Desktop on the Windows POS PC can sync changes directly to this file ID,
 * and immediately pulls the stock levels into the app.
 */
export async function uploadAndLinkMicroBizFileToDrive(
  fileBuffer: ArrayBuffer,
  fileName: string = 'PRODUCT.DBF',
  customProfile?: DbfFieldMappingProfile
): Promise<MicroBizStockUpdateEvent & { driveFileId: string; webViewLink?: string }> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Please sign in with Google first to link your MicroBiz file in Google Drive.');
  }

  const config = getMicroBizPosSyncConfig();
  notifyMicroBizStateListeners(config, true);

  try {
    // 1. Parse and verify the MicroBiz file first (non-blocking)
    const parsed = await parseMicroBizBufferOrCsvAsync(fileBuffer, fileName, {
      catalogItems: getLocalProductsSync(),
      customProfile,
    });
    if (parsed.items.length === 0) {
      const diag =
        parsed.headers.length > 0
          ? ` (Columns found: ${parsed.headers.slice(0, 8).join(', ')}; Rows read: ${parsed.totalRows})`
          : '';
      throw new Error(
        `No valid MicroBiz product rows found in "${fileName}"${diag}. Ensure the file has product records.`
      );
    }

    // 2. Check if there is already a watched file with the same name in Google Drive
    let targetFileId = config.watchedFileId;
    if (!targetFileId) {
      const existingList = await listMicroBizFilesFromDrive().catch(() => []);
      const matching = existingList.find(
        (f) => f.name.toLowerCase() === fileName.toLowerCase()
      );
      if (matching) {
        targetFileId = matching.id;
      }
    }

    const base64Data = arrayBufferToBase64(fileBuffer);
    const isDbf = fileName.toLowerCase().endsWith('.dbf');
    const mimeType = isDbf ? 'application/x-dbf' : 'text/csv';

    const boundary = '-------314159265358979323846';
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--`;

    const metadata = {
      name: fileName,
      mimeType,
      description: `MicroBiz for Windows POS Live Stock Sync File (${parsed.items.length} SKUs) — Synced with Google Drive for Desktop`,
    };

    const multipartRequestBody =
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      delimiter +
      `Content-Type: ${mimeType}\r\n` +
      'Content-Transfer-Encoding: base64\r\n\r\n' +
      base64Data +
      closeDelimiter;

    let response: Response;
    if (targetFileId) {
      response = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
          targetFileId
        )}?uploadType=multipart&fields=id,name,webViewLink,modifiedTime`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartRequestBody,
        }
      );

      if (response.status === 404) {
        targetFileId = undefined;
      }
    }

    if (!targetFileId) {
      response = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,modifiedTime',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartRequestBody,
        }
      );
    }

    if (!response!.ok) {
      const errData = await response!.json().catch(() => ({}));
      throw new Error(
        errData.error?.message || `Failed to upload "${fileName}" to Google Drive (${response!.status})`
      );
    }

    const driveResult = await response!.json();
    const webViewLink =
      driveResult.webViewLink || `https://drive.google.com/file/d/${driveResult.id}/view`;

    // 3. Apply one-way POS stock sync to local database
    const syncResult = await syncPosStockToLocalDb(parsed.items, fileName, {
      quantitiesOnly: config.quantitiesOnly !== false,
      skipUnmatched: config.skipUnmatched !== false,
      clearStaleCounts: true,
    });
    const nowIso = new Date().toISOString();

    const nextConfig = saveMicroBizPosSyncConfig({
      enabled: true,
      sourceType: 'gdrive',
      watchedFileId: driveResult.id,
      watchedFileName: driveResult.name || fileName,
      watchedFileWebViewLink: webViewLink,
      lastFileModifiedTime: driveResult.modifiedTime || nowIso,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      lastSyncTotalSkus: parsed.items.length,
      lastSyncUpdatedCount: syncResult.updatedCount,
      lastSyncAddedCount: syncResult.addedCount,
      lastError: null,
    });

    const event: MicroBizStockUpdateEvent = {
      updatedCount: syncResult.updatedCount,
      addedCount: syncResult.addedCount,
      totalCatalogCount: syncResult.totalCatalogCount,
      mergedItems: syncResult.mergedItems,
      fileName: nextConfig.watchedFileName,
      modifiedTime: nextConfig.lastFileModifiedTime,
      syncedAt: nowIso,
      salesDeltaEventsCount: syncResult.salesDeltaEventsCount,
      salesDeltaUnitsCount: syncResult.salesDeltaUnitsCount,
    };


    notifyMicroBizStockUpdateListeners(event);
    notifyMicroBizStateListeners(nextConfig, false);

    return {
      ...event,
      driveFileId: driveResult.id,
      webViewLink,
    };
  } catch (err: any) {
    const failedConfig = saveMicroBizPosSyncConfig({
      lastError: err.message || 'Failed to link MicroBiz file to Google Drive.',
    });
    notifyMicroBizStateListeners(failedConfig, false);
    throw err;
  }
}

/**
 * Directly parses and syncs a local MicroBiz PRODUCT.DBF or CSV file into the app's stock levels
 * (one-way non-destructive stock sync).
 */
export async function syncMicroBizFromLocalBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  fileLastModifiedMs?: number,
  customProfile?: DbfFieldMappingProfile,
  options?: { allowDuringCount?: boolean }
): Promise<MicroBizStockUpdateEvent> {
  assertDbfSyncAllowed(options?.allowDuringCount);
  const currentConfig = getMicroBizPosSyncConfig();
  notifyMicroBizStateListeners(currentConfig, true);

  try {
    const parsed = await parseMicroBizBufferOrCsvAsync(buffer, fileName, {
      catalogItems: getLocalProductsSync(),
      customProfile,
    });
    if (parsed.items.length === 0) {
      const diag =
        parsed.headers.length > 0
          ? ` (Columns found: ${parsed.headers.slice(0, 8).join(', ')}; Rows read: ${parsed.totalRows})`
          : '';
      throw new Error(
        `No readable MicroBiz product records found in "${fileName}"${diag}.`
      );
    }

    const syncResult = await syncPosStockToLocalDb(parsed.items, fileName, {
      quantitiesOnly: currentConfig.quantitiesOnly !== false,
      skipUnmatched: currentConfig.skipUnmatched !== false,
      clearStaleCounts: !options?.allowDuringCount,
    });
    const nowIso = new Date().toISOString();
    const modTimeIso = fileLastModifiedMs
      ? new Date(fileLastModifiedMs).toISOString()
      : nowIso;

    const updatedConfig = saveMicroBizPosSyncConfig({
      watchedFileName: fileName,
      lastFileModifiedTime: modTimeIso,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      lastSyncTotalSkus: parsed.items.length,
      lastSyncUpdatedCount: syncResult.updatedCount,
      lastSyncAddedCount: syncResult.addedCount,
      lastError: null,
    });

    const event: MicroBizStockUpdateEvent = {
      updatedCount: syncResult.updatedCount,
      addedCount: syncResult.addedCount,
      totalCatalogCount: syncResult.totalCatalogCount,
      mergedItems: syncResult.mergedItems,
      fileName,
      modifiedTime: modTimeIso,
      syncedAt: nowIso,
      salesDeltaEventsCount: syncResult.salesDeltaEventsCount,
      salesDeltaUnitsCount: syncResult.salesDeltaUnitsCount,
    };


    notifyMicroBizStockUpdateListeners(event);
    notifyMicroBizStateListeners(updatedConfig, false);
    return event;
  } catch (err: any) {
    const failedConfig = saveMicroBizPosSyncConfig({
      lastError: err.message || 'Failed to parse MicroBiz file.',
    });
    notifyMicroBizStateListeners(failedConfig, false);
    throw err;
  }
}

/**
 * Attaches a local FileSystemFileHandle (from window.showOpenFilePicker) for a locally synced
 * Google Drive for Desktop or C:\MBWIN\PRODUCT.DBF file so the browser can auto-poll it directly.
 */
export async function attachLocalMicroBizFileHandle(
  fileHandle: any
): Promise<MicroBizStockUpdateEvent> {
  localWatchedFileHandle = fileHandle;
  const file: File = await fileHandle.getFile();
  const buffer = await file.arrayBuffer();
  const event = await syncMicroBizFromLocalBuffer(buffer, file.name, file.lastModified);
  saveMicroBizPosSyncConfig({
    enabled: true,
    sourceType: 'local_file',
    watchedFileName: file.name,
  });
  return event;
}

/**
 * Converts a standard Dropbox share URL (e.g. https://www.dropbox.com/scl/fi/.../PRODUCT.DBF?rlkey=...&dl=0)
 * into a CORS-friendly direct binary download URL (https://dl.dropboxusercontent.com/...).
 */
export function normalizeDropboxDirectDownloadUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Please enter a valid Dropbox shared link for PRODUCT.DBF.');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format. Paste the full https://www.dropbox.com/... link.');
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    parsedUrl.hostname = 'dl.dropboxusercontent.com';
  }

  parsedUrl.searchParams.delete('dl');
  parsedUrl.searchParams.set('raw', '1');
  return parsedUrl.toString();
}

/**
 * Extracts a clean filename (defaulting to PRODUCT.DBF) from a Dropbox URL or path.
 */
function extractFileNameFromDropboxSource(source: string): string {
  try {
    const withoutQuery = source.split('?')[0];
    const parts = withoutQuery.split('/').filter(Boolean);
    const last = decodeURIComponent(parts[parts.length - 1] || '');
    if (last && (last.toLowerCase().endsWith('.dbf') || last.toLowerCase().endsWith('.csv'))) {
      return last;
    }
  } catch {
    // ignore
  }
  return 'PRODUCT.DBF';
}

/**
 * Computes a fast deterministic fingerprint of an ArrayBuffer so polling can detect
 * whether a Dropbox file's binary contents changed.
 */
function computeBufferFingerprint(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(bytes.length / 4096));
  for (let i = 0; i < bytes.length; i += step) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619);
  }
  // Always include the first 64 bytes (DBF header) AND the last 4096 bytes (newest appended tail rows)
  const headerLimit = Math.min(64, bytes.length);
  for (let i = 0; i < headerLimit; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619);
  }
  const tailStart = Math.max(headerLimit, bytes.length - 4096);
  for (let i = tailStart; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619);
  }
  return `v3:${bytes.length}:${(hash >>> 0).toString(16)}`;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(clean.trim());
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Checks whether a shared link or input string is a Google Drive / Google Docs URL or raw Google Drive file ID.
 */
export function isGoogleDriveUrl(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase();
  return (
    lower.includes('drive.google.com') ||
    lower.includes('docs.google.com') ||
    lower.includes('drive.usercontent.google.com')
  );
}

/**
 * Extracts a Google Drive File ID from a standard Google Drive shared link
 * (e.g. https://drive.google.com/file/d/1aBcDeFg.../view?usp=sharing,
 *  https://drive.google.com/open?id=1aBcDeFg..., or a raw file ID).
 */
export function extractGoogleDriveFileId(rawUrlOrId: string): {
  fileId: string;
  isSpreadsheet: boolean;
} {
  const trimmed = rawUrlOrId.trim();
  if (!trimmed) {
    throw new Error('Please paste a valid Google Drive Shared Link or File ID for PRODUCT.DBF.');
  }

  const isSpreadsheet = trimmed.toLowerCase().includes('docs.google.com/spreadsheets');

  // Pattern 1: /file/d/<ID> or /spreadsheets/d/<ID>
  const dMatch = trimmed.match(/\/(?:file|spreadsheets|document)\/d\/([a-zA-Z0-9_-]{10,})/);
  if (dMatch && dMatch[1]) {
    return { fileId: dMatch[1], isSpreadsheet };
  }

  // Pattern 2: ?id=<ID> or &id=<ID>
  try {
    const parsed = new URL(trimmed);
    const idParam = parsed.searchParams.get('id');
    if (idParam && idParam.length >= 10) {
      return { fileId: idParam, isSpreadsheet };
    }
  } catch {
    // Not a full URL — check if raw file ID
  }

  // Pattern 3: Raw Google Drive File ID
  if (/^[a-zA-Z0-9_-]{15,64}$/.test(trimmed)) {
    return { fileId: trimmed, isSpreadsheet: false };
  }

  throw new Error(
    'Could not find a Google Drive File ID in that link. Right-click PRODUCT.DBF in Google Drive → Share → Anyone with the link → Copy link.'
  );
}

/**
 * Extracts Google Drive's confirmed download URL (including `uuid`, `confirm`, `at`)
 * when Google Drive returns an HTML Virus Scan Warning / confirmation page for binary `.DBF` files.
 */
function extractGoogleDriveConfirmUrlFromHtml(
  html: string,
  fallbackFileId: string
): string | null {
  const inputParams = new URLSearchParams();
  const inputRegex = /<input\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = inputRegex.exec(html)) !== null) {
    const tag = match[0];
    // Support both quoted (name="uuid") and unquoted (name=uuid) HTML attributes used by Google's HTML minifier
    const nameMatch = tag.match(/\bname=(?:["']([^"']+)["']|([^\s>"']+))/i);
    const valMatch = tag.match(/\bvalue=(?:["']([^"']*)["']|([^\s>"']*))/i);
    const name = nameMatch ? nameMatch[1] ?? nameMatch[2] : '';
    const val = valMatch ? valMatch[1] ?? valMatch[2] ?? '' : '';
    if (name) {
      inputParams.set(name, val);
    }
  }

  if (!inputParams.get('uuid')) {
    const uuidMatch = html.match(
      /[?&"'\s]uuid(?:=["']?|\s+value=["']?)([a-zA-Z0-9_-]{8,})/i
    );
    if (uuidMatch) {
      inputParams.set('uuid', uuidMatch[1]);
    }
  }

  if (inputParams.get('uuid') || inputParams.get('confirm')) {
    if (!inputParams.get('id')) inputParams.set('id', fallbackFileId);
    if (!inputParams.get('export')) inputParams.set('export', 'download');
    if (!inputParams.get('confirm')) inputParams.set('confirm', 't');

    const actionMatch = html.match(
      /<form\b[^>]*\baction=(?:["']([^"']+)["']|([^\s>"']+))/i
    );
    const rawAction = actionMatch ? actionMatch[1] ?? actionMatch[2] : '';
    const baseUrl = rawAction
      ? rawAction.replace(/&amp;/g, '&')
      : 'https://drive.usercontent.google.com/download';
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}${inputParams.toString()}`;
  }

  const ucHrefMatch = html.match(
    /href=(?:["'](\/uc\?export=download[^"']+)["']|(\/uc\?export=download[^\s>"']+))/i
  );
  const rawHref = ucHrefMatch ? ucHrefMatch[1] ?? ucHrefMatch[2] : '';
  if (rawHref) {
    return `https://drive.google.com${rawHref.replace(/&amp;/g, '&')}`;
  }

  return null;
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs: number = 12000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads a binary file (INVOICE.DBF, PO_HI.DBF, TRANS.DBF, or CSV) from a Google Drive Shared Link
 * without requiring a Firebase OAuth popup. Automatically resolves Google Drive's Virus Scan Warning
 * (`download-form` / `uuid`) page on both Web and Android APK.
 */
export async function downloadGoogleDriveSharedFile(
  rawUrlOrId: string,
  defaultFileName: string = 'INVOICE.DBF'
): Promise<{ buffer: ArrayBuffer; fileName: string; fileId: string }> {
  const { fileId, isSpreadsheet } = extractGoogleDriveFileId(rawUrlOrId);
  const directUcUrl = isSpreadsheet
    ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(fileId)}/export?format=csv`
    : `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`;
  const userContentUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
    fileId
  )}&export=download&confirm=t`;
  const effectiveDefaultName = isSpreadsheet
    ? defaultFileName.replace(/\.dbf$/i, '.csv')
    : defaultFileName;

  let sawHtmlPermissionPage = false;

  const isGenuineSignInHtml = (lowerFull: string): boolean => {
    // IMPORTANT: Never match `accounts.google.com/servicelogin` because every public Google Drive
    // HTML page contains a "Sign in" button in the top-right header with that href!
    return (
      lowerFull.includes('<title>google drive: sign-in') ||
      lowerFull.includes('<title>sign in - google accounts') ||
      lowerFull.includes('you need access') ||
      lowerFull.includes('request access') ||
      lowerFull.includes('sign in to continue to google drive')
    );
  };

  const inspectBuffer = (
    buf: ArrayBuffer,
    allowPermissionFlag: boolean = true
  ): { valid: boolean; confirmUrl?: string } => {
    if (!buf || buf.byteLength < 16) return { valid: false };
    const headBytes = new Uint8Array(buf, 0, Math.min(512, buf.byteLength));
    const headStr = new TextDecoder('utf-8', { fatal: false })
      .decode(headBytes)
      .trim()
      .toLowerCase();

    if (headStr.startsWith('{"error":')) {
      return { valid: false };
    }

    const looksLikeHtml =
      headStr.startsWith('<!doctype') ||
      headStr.startsWith('<html') ||
      headStr.startsWith('<head') ||
      headStr.startsWith('<meta') ||
      headStr.startsWith('<script') ||
      headStr.startsWith('<!--') ||
      headStr.includes('<title>google drive') ||
      headStr.includes('<title>sign in') ||
      headStr.includes('<title>scancount') ||
      headStr.includes('download-form');

    if (looksLikeHtml) {
      const fullHtml = new TextDecoder('utf-8', { fatal: false }).decode(
        new Uint8Array(buf, 0, Math.min(buf.byteLength, 131072))
      );
      const lowerFull = fullHtml.toLowerCase();

      // Check if Google Drive returned the Virus Scan Warning / Download Confirmation form (with uuid)
      const confirmUrl = extractGoogleDriveConfirmUrlFromHtml(fullHtml, fileId);
      if (confirmUrl) {
        return { valid: false, confirmUrl };
      }

      // Only mark as a permission error if the HTML actually is a Google Drive Sign-In / Access Denied page
      if (allowPermissionFlag && isGenuineSignInHtml(lowerFull)) {
        sawHtmlPermissionPage = true;
      }
      return { valid: false };
    }

    // If expecting a binary .DBF file, reject buffers corrupted by UTF-8 text proxies (0xEF 0xBF 0xBD)
    // and reject truncated 64 KB head-only slices (where the DBF header recordCount far exceeds physical bytes)
    if (!isSpreadsheet && effectiveDefaultName.toLowerCase().endsWith('.dbf')) {
      if (
        headBytes[0] === 0xef &&
        headBytes[1] === 0xbf &&
        headBytes[2] === 0xbd
      ) {
        return { valid: false };
      }
      if (buf.byteLength >= 32 && buf.byteLength <= 65536) {
        try {
          const dv = new DataView(buf);
          const headerRecordCount = dv.getUint32(4, true);
          const headerLen = dv.getUint16(8, true);
          const recLen = dv.getUint16(10, true);
          if (headerLen >= 32 && headerLen < buf.byteLength && recLen >= 4 && recLen <= 65535) {
            const physicalRecords = Math.floor((buf.byteLength - headerLen) / recLen);
            if (headerRecordCount > physicalRecords + 10) {
              // Truncated head-only slice from an incomplete Range: bytes=0-65535 request
              return { valid: false };
            }
          }
        } catch {
          // ignore header check error
        }
      }
    }

    return { valid: true };
  };

  // Strategy 1: Native Android APK HttpURLConnection Bridge (bypasses browser CORS completely on Android)
  const anyWin = typeof window !== 'undefined' ? (window as any) : null;
  if (anyWin?.AndroidExporter && typeof anyWin.AndroidExporter.fetchUrlAsBase64 === 'function') {
    for (const candidateUrl of [userContentUrl, directUcUrl]) {
      try {
        const b64 = anyWin.AndroidExporter.fetchUrlAsBase64(candidateUrl);
        if (b64 && typeof b64 === 'string' && b64.length > 16) {
          const buf = base64ToArrayBuffer(b64);
          const check = inspectBuffer(buf);
          if (check.valid) {
            return { buffer: buf, fileName: effectiveDefaultName, fileId };
          }
          // If an older APK returned the HTML virus-scan warning page with uuid, fetch the confirmed URL immediately!
          if (check.confirmUrl) {
            const b64Confirmed = anyWin.AndroidExporter.fetchUrlAsBase64(check.confirmUrl);
            if (b64Confirmed && typeof b64Confirmed === 'string' && b64Confirmed.length > 16) {
              const bufConfirmed = base64ToArrayBuffer(b64Confirmed);
              if (inspectBuffer(bufConfirmed).valid) {
                return { buffer: bufConfirmed, fileName: effectiveDefaultName, fileId };
              }
            }
          }
        }
      } catch (e) {
        console.warn('AndroidExporter.fetchUrlAsBase64 fallback:', e);
      }
    }
  }

  // Strategy 2: Built-in Server-Side Google Drive Downloader (/api/gdrive-download)
  // Uses HTTP Range (bytes=0-65535 + tail slice) so even a 300 MB INVOICE.DBF transfers only ~2 MB!
  const isCapacitorLocal =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' ||
      window.location.protocol === 'capacitor:');
  const queryTail = `?id=${encodeURIComponent(fileId)}${
    isSpreadsheet ? '&sheet=1' : '&maxRows=45000'
  }&_t=${Date.now()}`;
  const configuredSharedAppUrl = (
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SHARED_APP_URL) ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const remoteApiEndpoint = configuredSharedAppUrl
    ? `${configuredSharedAppUrl}/api/gdrive-download${queryTail}`
    : '';
  const serverEndpoints = isCapacitorLocal
    ? remoteApiEndpoint
      ? [remoteApiEndpoint]
      : []
    : remoteApiEndpoint
    ? [`/api/gdrive-download${queryTail}`, remoteApiEndpoint]
    : [`/api/gdrive-download${queryTail}`];

  for (const serverProxyUrl of serverEndpoints) {
    try {
      const srvRes = await fetchWithTimeout(
        serverProxyUrl,
        { method: 'GET', cache: 'no-store' },
        90000
      );
      if (srvRes.ok) {
        const contentType = (srvRes.headers.get('content-type') || '').toLowerCase();
        // Ignore SPA index.html fallback if running on a static-only host without server.ts
        if (!contentType.includes('text/html')) {
          const buf = await srvRes.arrayBuffer();
          const check = inspectBuffer(buf, false);
          if (check.valid) {
            return { buffer: buf, fileName: effectiveDefaultName, fileId };
          }
        }
      } else if (srvRes.status === 403 && !isCapacitorLocal) {
        const errJson = await srvRes.json().catch(() => null);
        if (errJson?.error === 'restricted') {
          sawHtmlPermissionPage = true;
        }
      }
    } catch {
      // Server middleware not reachable — continue to fallback strategies
    }
  }

  // Strategy 3: Cached Google Drive OAuth token (works directly on any static host / browser with full CORS)
  const token = await getAccessToken();
  if (token && !isSpreadsheet) {
    try {
      const authRes = await fetchWithTimeout(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          fileId
        )}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        },
        30000
      );
      if (authRes.ok) {
        const buf = await authRes.arrayBuffer();
        if (inspectBuffer(buf).valid) {
          return { buffer: buf, fileName: effectiveDefaultName, fileId };
        }
      }
    } catch {
      // continue to public strategies
    }
  }

  // Strategy 4: Direct fetch (works for Google Spreadsheets CSV export & CORS-permissive endpoints)
  for (const directCandidate of [directUcUrl, userContentUrl]) {
    try {
      const cacheBusted = `${directCandidate}${directCandidate.includes('?') ? '&' : '?'}_t=${Date.now()}`;
      const directRes = await fetchWithTimeout(
        cacheBusted,
        { method: 'GET', cache: 'no-store' },
        8000
      );
      if (directRes.ok) {
        const buf = await directRes.arrayBuffer();
        const check = inspectBuffer(buf);
        if (check.valid) {
          return { buffer: buf, fileName: effectiveDefaultName, fileId };
        }
        if (check.confirmUrl) {
          const r2 = await fetchWithTimeout(
            check.confirmUrl,
            { method: 'GET', cache: 'no-store' },
            25000
          );
          if (r2.ok) {
            const buf2 = await r2.arrayBuffer();
            if (inspectBuffer(buf2).valid) {
              return { buffer: buf2, fileName: effectiveDefaultName, fileId };
            }
          }
        }
      }
    } catch {
      // continue to allorigins JSON wrapper fallback
    }
  }

  // Strategy 5: Base64-safe JSON wrapper via allorigins /get
  // Handles BOTH plain-text HTML virus-scan confirmation pages (Step 1) and base64 binary .DBF payloads (Step 2)
  const decodeAllOriginsContents = (contents: string): ArrayBuffer | null => {
    if (!contents) return null;
    if (contents.startsWith('data:') && contents.includes(';base64,')) {
      return base64ToArrayBuffer(contents);
    }
    return new TextEncoder().encode(contents).buffer;
  };

  for (const targetUrl of [userContentUrl, directUcUrl]) {
    try {
      const getUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}&_t=${Date.now()}`;
      const res = await fetchWithTimeout(getUrl, { method: 'GET', cache: 'no-store' }, 25000);
      if (res.ok) {
        const json = await res.json();
        const buf = decodeAllOriginsContents(json?.contents || '');
        if (buf) {
          const check = inspectBuffer(buf);
          if (check.valid) {
            return { buffer: buf, fileName: effectiveDefaultName, fileId };
          }
          if (check.confirmUrl) {
            const getUrl2 = `https://api.allorigins.win/get?url=${encodeURIComponent(
              check.confirmUrl
            )}&_t=${Date.now()}`;
            const res2 = await fetchWithTimeout(
              getUrl2,
              { method: 'GET', cache: 'no-store' },
              45000
            );
            if (res2.ok) {
              const json2 = await res2.json();
              const buf2 = decodeAllOriginsContents(json2?.contents || '');
              if (buf2 && inspectBuffer(buf2).valid) {
                return { buffer: buf2, fileName: effectiveDefaultName, fileId };
              }
            }
          }
        }
      }
    } catch {
      // continue
    }
  }

  if (sawHtmlPermissionPage) {
    throw new Error(
      `Google Drive returned a Sign-In / Restricted page instead of "${effectiveDefaultName}". In Google Drive, right-click "${effectiveDefaultName}" → Share → General access → change "Restricted" to "Anyone with the link", or use the "Local File" button to select ${effectiveDefaultName} directly.`
    );
  }

  throw new Error(
    `Could not download "${effectiveDefaultName}" from Google Drive link. If you are using a deployed web link, re-deploy the app so the server-side large-file downloader is active, or use the "Local File" button to select ${effectiveDefaultName} directly.`
  );
}

/**
 * Links and syncs a MicroBiz PRODUCT.DBF or CSV file from a Google Drive Shared Link (no OAuth popup required).
 */
export async function syncMicroBizFromGoogleDriveSharedLink(
  sharedUrl: string,
  options?: { force?: boolean; customProfile?: DbfFieldMappingProfile; allowDuringCount?: boolean }
): Promise<{ changed: boolean; event?: MicroBizStockUpdateEvent }> {
  const force = options?.force ?? true;
  if (!options?.allowDuringCount && hasCountInProgress()) {
    if (force) {
      throw new Error(DBF_SYNC_PAUSED_DURING_COUNT_MSG);
    }
    return { changed: false };
  }
  const config = getMicroBizPosSyncConfig();
  notifyMicroBizStateListeners(config, true);

  try {
    const { buffer, fileName, fileId } = await downloadGoogleDriveSharedFile(
      sharedUrl,
      config.watchedFileName || 'PRODUCT.DBF'
    );
    const fingerprint = computeBufferFingerprint(buffer);
    const nowIso = new Date().toISOString();

    if (!force && config.lastFileHash && config.lastFileHash === fingerprint) {
      const checkedCfg = saveMicroBizPosSyncConfig({
        lastCheckedAt: nowIso,
        lastError: null,
      });
      notifyMicroBizStateListeners(checkedCfg, false);
      return { changed: false };
    }

    const parsed = await parseMicroBizBufferOrCsvAsync(buffer, fileName, {
      catalogItems: getLocalProductsSync(),
      customProfile: options?.customProfile,
    });
    if (parsed.items.length === 0) {
      const diag =
        parsed.headers.length > 0
          ? ` (Columns found: ${parsed.headers.slice(0, 8).join(', ')}; Rows read: ${parsed.totalRows})`
          : '';
      throw new Error(
        `No valid MicroBiz product rows found in "${fileName}"${diag}. Verify the link points to product.dbf with "Anyone with the link" access.`
      );
    }

    const syncResult = await syncPosStockToLocalDb(parsed.items, fileName, {
      quantitiesOnly: config.quantitiesOnly !== false,
      skipUnmatched: config.skipUnmatched !== false,
      clearStaleCounts: !options?.allowDuringCount,
    });
    const webViewLink = sharedUrl.trim().startsWith('http')
      ? sharedUrl.trim()
      : `https://drive.google.com/file/d/${fileId}/view`;

    const updatedConfig = saveMicroBizPosSyncConfig({
      enabled: true,
      sourceType: 'gdrive',
      gdriveSharedUrl: sharedUrl.trim(),
      watchedFileId: fileId,
      watchedFileName: fileName,
      watchedFileWebViewLink: webViewLink,
      lastFileHash: fingerprint,
      lastFileModifiedTime: nowIso,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      lastSyncTotalSkus: parsed.items.length,
      lastSyncUpdatedCount: syncResult.updatedCount,
      lastSyncAddedCount: syncResult.addedCount,
      lastError: null,
    });

    const event: MicroBizStockUpdateEvent = {
      updatedCount: syncResult.updatedCount,
      addedCount: syncResult.addedCount,
      totalCatalogCount: syncResult.totalCatalogCount,
      mergedItems: syncResult.mergedItems,
      fileName,
      modifiedTime: nowIso,
      syncedAt: nowIso,
      salesDeltaEventsCount: syncResult.salesDeltaEventsCount,
      salesDeltaUnitsCount: syncResult.salesDeltaUnitsCount,
    };

    notifyMicroBizStockUpdateListeners(event);
    notifyMicroBizStateListeners(updatedConfig, false);
    return { changed: true, event };
  } catch (err: any) {
    const failedConfig = saveMicroBizPosSyncConfig({
      lastCheckedAt: new Date().toISOString(),
      lastError: err.message || 'Failed to sync PRODUCT.DBF from Google Drive link.',
    });
    notifyMicroBizStateListeners(failedConfig, false);
    throw err;
  }
}

/**
 * Links and syncs a MicroBiz PRODUCT.DBF or CSV file from a Dropbox Shared Link.
 */
export async function syncMicroBizFromDropboxSharedLink(
  sharedUrl: string,
  options?: { force?: boolean; allowDuringCount?: boolean }
): Promise<{ changed: boolean; event?: MicroBizStockUpdateEvent }> {
  const force = options?.force ?? true;
  if (!options?.allowDuringCount && hasCountInProgress()) {
    if (force) {
      throw new Error(DBF_SYNC_PAUSED_DURING_COUNT_MSG);
    }
    return { changed: false };
  }
  const config = getMicroBizPosSyncConfig();
  const directUrl = normalizeDropboxDirectDownloadUrl(sharedUrl);
  const fileName = extractFileNameFromDropboxSource(sharedUrl);

  notifyMicroBizStateListeners(config, true);

  try {
    const cacheBustedUrl = `${directUrl}${directUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`;
    const response = await fetch(cacheBustedUrl, {
      method: 'GET',
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new Error(
        `Failed to download "${fileName}" from Dropbox link (HTTP ${response.status}). Make sure the Dropbox link has "Anyone with this link can view" enabled.`
      );
    }

    const buffer = await response.arrayBuffer();
    const fingerprint = computeBufferFingerprint(buffer);
    const nowIso = new Date().toISOString();

    if (!force && config.lastFileHash && config.lastFileHash === fingerprint) {
      const checkedCfg = saveMicroBizPosSyncConfig({
        lastCheckedAt: nowIso,
        lastError: null,
      });
      notifyMicroBizStateListeners(checkedCfg, false);
      return { changed: false };
    }

    const parsed = await parseMicroBizBufferOrCsvAsync(buffer, fileName, {
      catalogItems: getLocalProductsSync(),
    });
    if (parsed.items.length === 0) {
      throw new Error(
        `No valid MicroBiz product rows found in "${fileName}" from Dropbox. Verify the link points to PRODUCT.DBF or a valid CSV export.`
      );
    }

    const syncResult = await syncPosStockToLocalDb(parsed.items, fileName, {
      quantitiesOnly: config.quantitiesOnly !== false,
      skipUnmatched: config.skipUnmatched !== false,
      clearStaleCounts: !options?.allowDuringCount,
    });
    const lastModHeader = response.headers.get('last-modified');
    const modTimeIso = lastModHeader
      ? new Date(lastModHeader).toISOString()
      : nowIso;

    const updatedConfig = saveMicroBizPosSyncConfig({
      enabled: true,
      sourceType: 'dropbox',
      dropboxSharedUrl: sharedUrl.trim(),
      watchedFileName: fileName,
      watchedFileWebViewLink: sharedUrl.trim(),
      lastFileHash: fingerprint,
      lastFileModifiedTime: modTimeIso,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      lastSyncTotalSkus: parsed.items.length,
      lastSyncUpdatedCount: syncResult.updatedCount,
      lastSyncAddedCount: syncResult.addedCount,
      lastError: null,
    });

    const event: MicroBizStockUpdateEvent = {
      updatedCount: syncResult.updatedCount,
      addedCount: syncResult.addedCount,
      totalCatalogCount: syncResult.totalCatalogCount,
      mergedItems: syncResult.mergedItems,
      fileName,
      modifiedTime: modTimeIso,
      syncedAt: nowIso,
      salesDeltaEventsCount: syncResult.salesDeltaEventsCount,
      salesDeltaUnitsCount: syncResult.salesDeltaUnitsCount,
    };


    notifyMicroBizStockUpdateListeners(event);
    notifyMicroBizStateListeners(updatedConfig, false);
    return { changed: true, event };
  } catch (err: any) {
    const failedConfig = saveMicroBizPosSyncConfig({
      lastCheckedAt: new Date().toISOString(),
      lastError: err.message || 'Failed to sync PRODUCT.DBF from Dropbox link.',
    });
    notifyMicroBizStateListeners(failedConfig, false);
    throw err;
  }
}

/**
 * Normalizes a Dropbox file path to start with a leading slash (e.g. "/PRODUCT.DBF").
 */
function normalizeDropboxPath(rawPath?: string): string {
  const trimmed = (rawPath || '/PRODUCT.DBF').trim();
  if (!trimmed) return '/PRODUCT.DBF';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * Lists MicroBiz .DBF and .CSV files in the user's Dropbox using a Dropbox Access Token.
 */
export async function listMicroBizFilesFromDropbox(
  accessToken: string
): Promise<DriveBackupFileMeta[]> {
  const cleanToken = accessToken.trim();
  if (!cleanToken) {
    throw new Error('Enter your Dropbox Access Token to browse Dropbox files.');
  }

  const response = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      path: '',
      recursive: true,
      limit: 100,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Dropbox API error (${response.status}): ${errText || 'Check your Dropbox Access Token and permissions (files.metadata.read, files.content.read).'}`
    );
  }

  const data = await response.json();
  const entries = Array.isArray(data.entries) ? data.entries : [];
  return entries
    .filter((entry: any) => {
      if (entry['.tag'] !== 'file') return false;
      const lower = (entry.name || '').toLowerCase();
      return (
        lower.endsWith('.dbf') ||
        lower.endsWith('.csv') ||
        lower.includes('product')
      );
    })
    .map((entry: any) => ({
      id: entry.path_display || entry.path_lower || `/${entry.name}`,
      name: entry.name,
      modifiedTime: entry.server_modified || entry.client_modified,
      size: entry.size ? String(entry.size) : undefined,
    }));
}

/**
 * Uploads a local PRODUCT.DBF or CSV file directly to the user's Dropbox via Dropbox API v2
 * and links it for automatic real-time stock polling.
 */
export async function uploadAndLinkMicroBizFileToDropbox(
  fileBuffer: ArrayBuffer,
  fileName: string,
  accessToken: string,
  targetPath?: string,
  customProfile?: DbfFieldMappingProfile
): Promise<MicroBizStockUpdateEvent & { dropboxPath: string }> {
  const cleanToken = accessToken.trim();
  if (!cleanToken) {
    throw new Error('Please provide a Dropbox Access Token to upload to Dropbox.');
  }

  const config = getMicroBizPosSyncConfig();
  notifyMicroBizStateListeners(config, true);

  try {
    const parsed = await parseMicroBizBufferOrCsvAsync(fileBuffer, fileName, {
      catalogItems: getLocalProductsSync(),
      customProfile,
    });
    if (parsed.items.length === 0) {
      throw new Error(
        `No valid MicroBiz product rows found in "${fileName}".`
      );
    }

    const dropboxPath = normalizeDropboxPath(targetPath || `/${fileName}`);

    const uploadRes = await fetch('https://content.dropboxapi.com/2/files/upload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': JSON.stringify({
          path: dropboxPath,
          mode: 'overwrite',
          autorename: false,
          mute: true,
        }),
      },
      body: fileBuffer,
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => '');
      throw new Error(
        `Failed to upload "${fileName}" to Dropbox (${uploadRes.status}): ${errText}`
      );
    }

    const meta = await uploadRes.json();
    const syncResult = await syncPosStockToLocalDb(parsed.items, fileName, {
      quantitiesOnly: config.quantitiesOnly !== false,
      skipUnmatched: config.skipUnmatched !== false,
      clearStaleCounts: true,
    });
    const nowIso = new Date().toISOString();
    const fingerprint = meta.content_hash || computeBufferFingerprint(fileBuffer);

    const nextConfig = saveMicroBizPosSyncConfig({
      enabled: true,
      sourceType: 'dropbox',
      dropboxAccessToken: cleanToken,
      dropboxFilePath: meta.path_display || dropboxPath,
      watchedFileName: meta.name || fileName,
      lastFileHash: fingerprint,
      lastFileModifiedTime: meta.server_modified || nowIso,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      lastSyncTotalSkus: parsed.items.length,
      lastSyncUpdatedCount: syncResult.updatedCount,
      lastSyncAddedCount: syncResult.addedCount,
      lastError: null,
    });

    const event: MicroBizStockUpdateEvent = {
      updatedCount: syncResult.updatedCount,
      addedCount: syncResult.addedCount,
      totalCatalogCount: syncResult.totalCatalogCount,
      mergedItems: syncResult.mergedItems,
      fileName: nextConfig.watchedFileName,
      modifiedTime: nextConfig.lastFileModifiedTime,
      syncedAt: nowIso,
      salesDeltaEventsCount: syncResult.salesDeltaEventsCount,
      salesDeltaUnitsCount: syncResult.salesDeltaUnitsCount,
    };


    notifyMicroBizStockUpdateListeners(event);
    notifyMicroBizStateListeners(nextConfig, false);

    return {
      ...event,
      dropboxPath: nextConfig.dropboxFilePath || dropboxPath,
    };
  } catch (err: any) {
    const failedConfig = saveMicroBizPosSyncConfig({
      lastError: err.message || 'Failed to upload MicroBiz file to Dropbox.',
    });
    notifyMicroBizStateListeners(failedConfig, false);
    throw err;
  }
}

/**
 * Polls and downloads a MicroBiz PRODUCT.DBF or CSV file from Dropbox API v2 using path + accessToken.
 */
export async function syncMicroBizFromDropboxApi(
  filePath: string,
  accessToken: string,
  options?: { force?: boolean; allowDuringCount?: boolean }
): Promise<{ changed: boolean; event?: MicroBizStockUpdateEvent }> {
  const force = Boolean(options?.force);
  if (!options?.allowDuringCount && hasCountInProgress()) {
    if (force) {
      throw new Error(DBF_SYNC_PAUSED_DURING_COUNT_MSG);
    }
    return { changed: false };
  }
  const cleanToken = accessToken.trim();
  const normalizedPath = normalizeDropboxPath(filePath);
  const config = getMicroBizPosSyncConfig();

  if (!cleanToken) {
    if (force) {
      throw new Error('Dropbox Access Token or Shared Link is required to sync from Dropbox.');
    }
    return { changed: false };
  }

  notifyMicroBizStateListeners(config, true);

  try {
    // 1. Check metadata first so we skip downloading if content_hash / server_modified is unchanged
    const metaRes = await fetch('https://api.dropboxapi.com/2/files/get_metadata', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: normalizedPath }),
    });

    if (!metaRes.ok) {
      const errText = await metaRes.text().catch(() => '');
      throw new Error(
        `Dropbox file "${normalizedPath}" not found or inaccessible (${metaRes.status}). ${errText}`
      );
    }

    const meta = await metaRes.json();
    const nowIso = new Date().toISOString();

    if (
      !force &&
      config.lastFileHash &&
      meta.content_hash &&
      config.lastFileHash === meta.content_hash
    ) {
      const checkedCfg = saveMicroBizPosSyncConfig({
        lastCheckedAt: nowIso,
        lastError: null,
      });
      notifyMicroBizStateListeners(checkedCfg, false);
      return { changed: false };
    }

    // 2. Download binary file from Dropbox
    const dlRes = await fetch('https://content.dropboxapi.com/2/files/download', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Dropbox-API-Arg': JSON.stringify({ path: normalizedPath }),
      },
    });

    if (!dlRes.ok) {
      throw new Error(`Failed to download "${normalizedPath}" from Dropbox (${dlRes.status}).`);
    }

    const buffer = await dlRes.arrayBuffer();
    const fileName = meta.name || extractFileNameFromDropboxSource(normalizedPath);
    const parsed = await parseMicroBizBufferOrCsvAsync(buffer, fileName, {
      catalogItems: getLocalProductsSync(),
    });

    if (parsed.items.length === 0) {
      throw new Error(`No readable product rows found inside Dropbox file "${fileName}".`);
    }

    const syncResult = await syncPosStockToLocalDb(parsed.items, fileName, {
      quantitiesOnly: config.quantitiesOnly !== false,
      skipUnmatched: config.skipUnmatched !== false,
      clearStaleCounts: !options?.allowDuringCount,
    });
    const fingerprint = meta.content_hash || computeBufferFingerprint(buffer);

    const updatedConfig = saveMicroBizPosSyncConfig({
      enabled: true,
      sourceType: 'dropbox',
      dropboxAccessToken: cleanToken,
      dropboxFilePath: meta.path_display || normalizedPath,
      watchedFileName: fileName,
      lastFileHash: fingerprint,
      lastFileModifiedTime: meta.server_modified || nowIso,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      lastSyncTotalSkus: parsed.items.length,
      lastSyncUpdatedCount: syncResult.updatedCount,
      lastSyncAddedCount: syncResult.addedCount,
      lastError: null,
    });

    const event: MicroBizStockUpdateEvent = {
      updatedCount: syncResult.updatedCount,
      addedCount: syncResult.addedCount,
      totalCatalogCount: syncResult.totalCatalogCount,
      mergedItems: syncResult.mergedItems,
      fileName,
      modifiedTime: meta.server_modified || nowIso,
      syncedAt: nowIso,
      salesDeltaEventsCount: syncResult.salesDeltaEventsCount,
      salesDeltaUnitsCount: syncResult.salesDeltaUnitsCount,
    };


    notifyMicroBizStockUpdateListeners(event);
    notifyMicroBizStateListeners(updatedConfig, false);

    return { changed: true, event };
  } catch (err: any) {
    const failedConfig = saveMicroBizPosSyncConfig({
      lastCheckedAt: new Date().toISOString(),
      lastError: err.message || 'Failed to sync MicroBiz stock from Dropbox.',
    });
    notifyMicroBizStateListeners(failedConfig, false);
    if (force) throw err;
    return { changed: false };
  }
}

/**
 * Checks the watched MicroBiz file (in Google Drive, Dropbox, or via attached local file handle)
 * and pulls updated stock levels if the file's modifiedTime/hash changed (or if force = true).
 */
export async function checkAndPullMicroBizPosStock(options?: {
  force?: boolean;
  specificDriveFileId?: string;
  specificDriveFileName?: string;
  allowDuringCount?: boolean;
}): Promise<{ changed: boolean; event?: MicroBizStockUpdateEvent }> {
  const force = Boolean(options?.force);
  const allowDuringCount = Boolean(options?.allowDuringCount);
  if (!allowDuringCount && hasCountInProgress()) {
    if (force) {
      throw new Error(DBF_SYNC_PAUSED_DURING_COUNT_MSG);
    }
    return { changed: false };
  }
  const config = getMicroBizPosSyncConfig();

  // Case 1: Local File Handle Watcher (if active and user chose local_file source)
  if (
    config.sourceType === 'local_file' &&
    localWatchedFileHandle &&
    !options?.specificDriveFileId
  ) {
    notifyMicroBizStateListeners(config, true);
    try {
      const file: File = await localWatchedFileHandle.getFile();
      const modIso = new Date(file.lastModified).toISOString();
      const nowIso = new Date().toISOString();

      if (!force && config.lastFileModifiedTime === modIso) {
        const checkedCfg = saveMicroBizPosSyncConfig({
          lastCheckedAt: nowIso,
          lastError: null,
        });
        notifyMicroBizStateListeners(checkedCfg, false);
        return { changed: false };
      }

      const buffer = await file.arrayBuffer();
      const event = await syncMicroBizFromLocalBuffer(
        buffer,
        file.name,
        file.lastModified,
        undefined,
        { allowDuringCount }
      );
      return { changed: true, event };
    } catch (err: any) {
      const errCfg = saveMicroBizPosSyncConfig({
        lastCheckedAt: new Date().toISOString(),
        lastError: err.message || 'Failed to read local MicroBiz file.',
      });
      notifyMicroBizStateListeners(errCfg, false);
      throw err;
    }
  }

  // Case 2: Dropbox Cloud Auto-Polling (Shared Link or Dropbox API v2)
  if (config.sourceType === 'dropbox' && !options?.specificDriveFileId) {
    if (config.dropboxSharedUrl?.trim()) {
      return await syncMicroBizFromDropboxSharedLink(config.dropboxSharedUrl, {
        force,
        allowDuringCount,
      });
    }
    if (config.dropboxAccessToken?.trim()) {
      return await syncMicroBizFromDropboxApi(
        config.dropboxFilePath || '/PRODUCT.DBF',
        config.dropboxAccessToken,
        { force, allowDuringCount }
      );
    }
    if (force) {
      throw new Error(
        'Configure a Dropbox Shared Link or Dropbox Access Token + file path first.'
      );
    }
    return { changed: false };
  }

  // Auto-poll INVOICE.DBF and PO_HI.DBF if shared links are configured
  let anyInvoiceOrPoSynced = false;
  let invoiceOrPoErr: Error | null = null;
  if (!options?.specificDriveFileId) {
    if (config.invoiceDbfSharedUrl?.trim()) {
      try {
        const invRes = await syncMicroBizInvoiceDbfFromSharedLink(config.invoiceDbfSharedUrl, {
          force,
        });
        if (invRes.changed) anyInvoiceOrPoSynced = true;
      } catch (err: any) {
        console.warn('Auto-poll INVOICE.DBF warning:', err);
        invoiceOrPoErr = err;
      }
      await yieldToBrowserMainThread();
    }
    if (config.poHiDbfSharedUrl?.trim()) {
      try {
        const poRes = await syncMicroBizPoHiFromSharedLink(config.poHiDbfSharedUrl, { force });
        if (poRes.changed) anyInvoiceOrPoSynced = true;
      } catch (err: any) {
        console.warn('Auto-poll PO_HI.DBF warning:', err);
        invoiceOrPoErr = err;
      }
      await yieldToBrowserMainThread();
    }

    // Only use PRODUCT.DBF to sync quantities on new count (or explicit PRODUCT.DBF sync);
    // use INVOICE.DBF and PO_HI.DBF for background sales & vendor invoice polling as usual.
    if (config.invoiceDbfSharedUrl?.trim() || config.poHiDbfSharedUrl?.trim()) {
      const nowIso = new Date().toISOString();
      const nextCfg = saveMicroBizPosSyncConfig({
        lastCheckedAt: nowIso,
        lastSyncedAt: anyInvoiceOrPoSynced ? nowIso : config.lastSyncedAt,
        lastError: invoiceOrPoErr ? invoiceOrPoErr.message : null,
      });
      notifyMicroBizStateListeners(nextCfg, false);
      if (force && invoiceOrPoErr && !anyInvoiceOrPoSynced) {
        throw invoiceOrPoErr;
      }
      return { changed: anyInvoiceOrPoSynced };
    }
  }

  if (
    config.sourceType === 'gdrive' &&
    config.gdriveSharedUrl?.trim() &&
    !options?.specificDriveFileId
  ) {
    return await syncMicroBizFromGoogleDriveSharedLink(config.gdriveSharedUrl, {
      force,
      allowDuringCount,
    });
  }

  const token = await getAccessToken();
  if (!token) {
    if (config.gdriveSharedUrl?.trim()) {
      return await syncMicroBizFromGoogleDriveSharedLink(config.gdriveSharedUrl, {
        force,
        allowDuringCount,
      });
    }
    if (config.invoiceDbfSharedUrl?.trim() || config.poHiDbfSharedUrl?.trim()) {
      return { changed: anyInvoiceOrPoSynced };
    }
    if (force) {
      throw new Error(
        'Paste a Google Drive Shared Link for PRODUCT.DBF, INVOICE.DBF, or PO_HI.DBF first.'
      );
    }
    return { changed: false };
  }

  notifyMicroBizStateListeners(config, true);

  try {
    let targetFileId = options?.specificDriveFileId || config.watchedFileId;
    let targetFileMeta: DriveBackupFileMeta | null = null;

    if (targetFileId) {
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          targetFileId
        )}?fields=id,name,modifiedTime,webViewLink,size,trashed`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (metaRes.ok) {
        const metaJson = await metaRes.json();
        if (!metaJson.trashed) {
          targetFileMeta = {
            id: metaJson.id,
            name: metaJson.name,
            modifiedTime: metaJson.modifiedTime,
            webViewLink:
              metaJson.webViewLink || `https://drive.google.com/file/d/${metaJson.id}/view`,
            size: metaJson.size,
          };
        }
      } else if (metaRes.status === 404) {
        targetFileId = undefined;
      } else if (metaRes.status === 401 || metaRes.status === 403) {
        clearAccessToken();
        throw new Error('Google Drive session expired. Please sign in with Google again.');
      }
    }

    if (!targetFileMeta) {
      const candidates = await listMicroBizFilesFromDrive();
      const desiredName = (
        options?.specificDriveFileName ||
        config.watchedFileName ||
        'PRODUCT.DBF'
      ).toLowerCase();
      targetFileMeta =
        candidates.find((c) => c.name.toLowerCase() === desiredName) ||
        candidates[0] ||
        null;
    }

    if (!targetFileMeta) {
      const msg =
        'No MicroBiz PRODUCT.DBF or CSV file found in Google Drive yet. Click "Link PRODUCT.DBF / CSV to Google Drive" to set up your watched file.';
      const nextCfg = saveMicroBizPosSyncConfig({
        lastCheckedAt: new Date().toISOString(),
        lastError: force ? msg : config.lastError,
      });
      notifyMicroBizStateListeners(nextCfg, false);
      if (force) throw new Error(msg);
      return { changed: false };
    }

    const nowIso = new Date().toISOString();
    // Skip downloading if modifiedTime hasn't changed since last sync (unless forced)
    if (
      !force &&
      config.watchedFileId === targetFileMeta.id &&
      config.lastFileModifiedTime &&
      targetFileMeta.modifiedTime &&
      config.lastFileModifiedTime === targetFileMeta.modifiedTime
    ) {
      const checkedCfg = saveMicroBizPosSyncConfig({
        lastCheckedAt: nowIso,
        lastError: null,
      });
      notifyMicroBizStateListeners(checkedCfg, false);
      return { changed: false };
    }

    // Download the binary content of the watched file from Google Drive
    const downloadRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        targetFileMeta.id
      )}?alt=media`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      }
    );

    if (!downloadRes.ok) {
      const errData = await downloadRes.json().catch(() => ({}));
      throw new Error(
        errData.error?.message ||
          `Failed to download "${targetFileMeta.name}" from Google Drive (${downloadRes.status})`
      );
    }

    const arrayBuffer = await downloadRes.arrayBuffer();
    const parsed = await parseMicroBizBufferOrCsvAsync(arrayBuffer, targetFileMeta.name, {
      catalogItems: getLocalProductsSync(),
    });

    if (parsed.items.length === 0) {
      throw new Error(`No readable product rows found inside "${targetFileMeta.name}".`);
    }

    const syncResult = await syncPosStockToLocalDb(parsed.items, targetFileMeta.name, {
      quantitiesOnly: config.quantitiesOnly !== false,
      skipUnmatched: config.skipUnmatched !== false,
      clearStaleCounts: !allowDuringCount,
    });

    const updatedConfig = saveMicroBizPosSyncConfig({
      sourceType: 'gdrive',
      watchedFileId: targetFileMeta.id,
      watchedFileName: targetFileMeta.name,
      watchedFileWebViewLink: targetFileMeta.webViewLink,
      lastFileModifiedTime: targetFileMeta.modifiedTime || nowIso,
      lastSyncedAt: nowIso,
      lastCheckedAt: nowIso,
      lastSyncTotalSkus: parsed.items.length,
      lastSyncUpdatedCount: syncResult.updatedCount,
      lastSyncAddedCount: syncResult.addedCount,
      lastError: null,
    });

    const event: MicroBizStockUpdateEvent = {
      updatedCount: syncResult.updatedCount,
      addedCount: syncResult.addedCount,
      totalCatalogCount: syncResult.totalCatalogCount,
      mergedItems: syncResult.mergedItems,
      fileName: targetFileMeta.name,
      modifiedTime: targetFileMeta.modifiedTime,
      syncedAt: nowIso,
      salesDeltaEventsCount: syncResult.salesDeltaEventsCount,
      salesDeltaUnitsCount: syncResult.salesDeltaUnitsCount,
    };

    notifyMicroBizStockUpdateListeners(event);
    notifyMicroBizStateListeners(updatedConfig, false);

    return { changed: true, event };
  } catch (err: any) {
    const failedConfig = saveMicroBizPosSyncConfig({
      lastCheckedAt: new Date().toISOString(),
      lastError: err.message || 'Failed to sync MicroBiz stock from Google Drive.',
    });
    notifyMicroBizStateListeners(failedConfig, false);
    if (force) throw err;
    return { changed: false };
  }
}

/**
 * Returns true if the user has a configured PRODUCT.DBF source
 * (local file handle, Dropbox link/token, Google Drive shared link, or watched Google Drive file).
 */
export function hasConfiguredProductDbfSource(): boolean {
  const config = getMicroBizPosSyncConfig();
  if (config.sourceType === 'local_file' && Boolean(localWatchedFileHandle)) {
    return true;
  }
  if (
    config.sourceType === 'dropbox' &&
    Boolean(config.dropboxSharedUrl?.trim() || config.dropboxAccessToken?.trim())
  ) {
    return true;
  }
  if (Boolean(config.gdriveSharedUrl?.trim() || config.watchedFileId?.trim())) {
    return true;
  }
  return false;
}

/**
 * Forces a fresh sync of expected quantities from the configured PRODUCT.DBF source
 * when starting a new inventory count. Throws an Error if no PRODUCT.DBF source is linked,
 * if the device is offline, or if the download/parse fails.
 */
export async function syncProductDbfForNewCount(): Promise<{
  changed: boolean;
  event?: MicroBizStockUpdateEvent;
}> {
  const config = getMicroBizPosSyncConfig();

  if (config.sourceType === 'local_file' && localWatchedFileHandle) {
    const file: File = await localWatchedFileHandle.getFile();
    const buffer = await file.arrayBuffer();
    const event = await syncMicroBizFromLocalBuffer(
      buffer,
      file.name,
      file.lastModified,
      undefined,
      { allowDuringCount: true }
    );
    return { changed: true, event };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Device is offline. Please upload expected quantities from a local file.');
  }

  if (config.sourceType === 'dropbox') {
    if (config.dropboxSharedUrl?.trim()) {
      return await syncMicroBizFromDropboxSharedLink(config.dropboxSharedUrl, {
        force: true,
        allowDuringCount: true,
      });
    }
    if (config.dropboxAccessToken?.trim()) {
      return await syncMicroBizFromDropboxApi(
        config.dropboxFilePath || '/PRODUCT.DBF',
        config.dropboxAccessToken,
        { force: true, allowDuringCount: true }
      );
    }
  }

  if (config.gdriveSharedUrl?.trim()) {
    return await syncMicroBizFromGoogleDriveSharedLink(config.gdriveSharedUrl, {
      force: true,
      allowDuringCount: true,
    });
  }

  if (config.watchedFileId?.trim()) {
    return await checkAndPullMicroBizPosStock({
      force: true,
      allowDuringCount: true,
      specificDriveFileId: config.watchedFileId,
      specificDriveFileName: config.watchedFileName || 'PRODUCT.DBF',
    });
  }

  const token = await getAccessToken();
  if (token) {
    return await checkAndPullMicroBizPosStock({
      force: true,
      allowDuringCount: true,
      specificDriveFileName: config.watchedFileName || 'PRODUCT.DBF',
    });
  }

  throw new Error(
    'No PRODUCT.DBF file is linked yet. Please select a file to upload expected quantities.'
  );
}

// ============================================================================
// MICROBIZ FOR WINDOWS — TRANSACTION / SALES FILE SYNC (TRANS.DBF / INVOICE.DBF / CSV)
// ============================================================================

/**
 * Syncs a local MicroBiz transaction/sales file (`TRANS.DBF`, `INVOICE.DBF`, `HIST.DBF`, or Sales `.CSV`)
 * into the app's persistent sales ledger and updates product sales velocities.
 */
export async function syncMicroBizSalesFromLocalBuffer(
  buffer: ArrayBuffer,
  fileName: string = 'TRANS.DBF',
  customProfile?: DbfFieldMappingProfile
): Promise<MicroBizSalesSyncResult> {
  assertDbfSyncAllowed(false);
  const catalog = getLocalProductsSync();
  const parsed = await parseMicroBizSalesBufferOrCsvAsync(buffer, fileName, catalog, customProfile);
  if (parsed.sales.length === 0) {
    throw new Error(
      `No readable MicroBiz sales transaction rows found in "${fileName}". Ensure the file has SKU/Item and QTY/PRICE columns.`
    );
  }
  await yieldToBrowserMainThread();
  return await saveMicroBizSalesRecords(parsed.sales, fileName);
}

/**
 * Downloads and syncs a MicroBiz `TRANS.DBF`, `INVOICE.DBF`, or Sales `.CSV` file from a Dropbox or Google Drive Shared Link.
 */
export async function syncMicroBizSalesFromDropboxSharedLink(
  sharedUrl: string
): Promise<MicroBizSalesSyncResult> {
  assertDbfSyncAllowed(false);
  if (isGoogleDriveUrl(sharedUrl)) {
    const { buffer, fileName } = await downloadGoogleDriveSharedFile(sharedUrl, 'TRANS.DBF');
    return await syncMicroBizSalesFromLocalBuffer(buffer, fileName);
  }

  const directUrl = normalizeDropboxDirectDownloadUrl(sharedUrl);
  const fileName = extractFileNameFromDropboxSource(sharedUrl) || 'TRANS.DBF';
  const cacheBustedUrl = `${directUrl}${directUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`;

  const response = await fetch(cacheBustedUrl, {
    method: 'GET',
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new Error(
      `Failed to download "${fileName}" from Dropbox link (HTTP ${response.status}). Make sure the link is shared as "Anyone with this link can view".`
    );
  }

  const buffer = await response.arrayBuffer();
  return await syncMicroBizSalesFromLocalBuffer(buffer, fileName);
}

/**
 * Downloads and syncs MicroBiz `INVOICE.DBF` from a Google Drive or Dropbox Shared Link.
 * Automatically classifies `CUST_NUM = 6` as Day Price and blank/`7` as Night Price,
 * and updates matched products' `dayPrice` and `sellingPrice` (Night Price).
 */
export async function syncMicroBizInvoiceDbfFromSharedLink(
  sharedUrl: string,
  options?: { force?: boolean }
): Promise<{ changed: boolean; result?: MicroBizSalesSyncResult; fileName: string }> {
  const cleanUrl = sharedUrl.trim();
  if (!cleanUrl) {
    throw new Error('Paste a Google Drive Shared Link for INVOICE.DBF first.');
  }
  const force = Boolean(options?.force);
  if (hasCountInProgress()) {
    if (force) {
      throw new Error(DBF_SYNC_PAUSED_DURING_COUNT_MSG);
    }
    return { changed: false, fileName: 'INVOICE.DBF' };
  }
  const config = getMicroBizPosSyncConfig();

  let buffer: ArrayBuffer;
  let fileName = 'INVOICE.DBF';

  if (isGoogleDriveUrl(cleanUrl)) {
    const dl = await downloadGoogleDriveSharedFile(cleanUrl, 'INVOICE.DBF');
    buffer = dl.buffer;
    fileName = dl.fileName || 'INVOICE.DBF';
  } else {
    const directUrl = normalizeDropboxDirectDownloadUrl(cleanUrl);
    fileName = extractFileNameFromDropboxSource(cleanUrl) || 'INVOICE.DBF';
    const cacheBustedUrl = `${directUrl}${directUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`;
    const response = await fetch(cacheBustedUrl, { method: 'GET', cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Failed to download "${fileName}" (HTTP ${response.status}).`);
    }
    buffer = await response.arrayBuffer();
  }

  // Ensure filename contains 'invoice' so parser tags records as invoice_dbf
  const effectiveName = fileName.toLowerCase().includes('invoice')
    ? fileName
    : `INVOICE_${fileName}`;
  const fingerprint = computeBufferFingerprint(buffer);

  if (!force && config.lastInvoiceFingerprint && config.lastInvoiceFingerprint === fingerprint) {
    return { changed: false, fileName: effectiveName };
  }

  const result = await syncMicroBizSalesFromLocalBuffer(buffer, effectiveName);
  const nowIso = new Date().toISOString();
  saveMicroBizPosSyncConfig({
    invoiceDbfSharedUrl: cleanUrl,
    lastInvoiceFingerprint: fingerprint,
    lastInvoiceSyncedAt: nowIso,
    lastInvoiceSummary: `${result.addedCount} new sales (${result.totalUnitsAdded} units · $${result.totalRevenueAdded.toFixed(2)})`,
  });

  return { changed: true, result, fileName: effectiveName };
}

/**
 * Downloads and syncs a MicroBiz `TRANS.DBF`, `INVOICE.DBF`, or Sales `.CSV` file from Dropbox API v2.
 */
export async function syncMicroBizSalesFromDropboxApi(
  filePath: string,
  accessToken: string
): Promise<MicroBizSalesSyncResult> {
  const cleanToken = accessToken.trim();
  if (!cleanToken) {
    throw new Error('Enter your Dropbox Access Token to pull sales files from Dropbox API.');
  }

  const normalizedPath = normalizeDropboxPath(filePath || '/TRANS.DBF');
  const dlRes = await fetch('https://content.dropboxapi.com/2/files/download', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      'Dropbox-API-Arg': JSON.stringify({ path: normalizedPath }),
    },
  });

  if (!dlRes.ok) {
    throw new Error(
      `Failed to download "${normalizedPath}" from Dropbox (${dlRes.status}). Verify the path exists in your Dropbox.`
    );
  }

  const buffer = await dlRes.arrayBuffer();
  const fileName = extractFileNameFromDropboxSource(normalizedPath) || 'TRANS.DBF';
  return await syncMicroBizSalesFromLocalBuffer(buffer, fileName);
}

/**
 * Lists MicroBiz transaction/sales files (`TRANS.DBF`, `INVOICE.DBF`, `HIST.DBF`, or `.CSV`) in Google Drive.
 */
export async function listMicroBizSalesFilesFromDrive(): Promise<DriveBackupFileMeta[]> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Sign in with Google to browse MicroBiz sales files in Google Drive.');
  }

  const query = encodeURIComponent(
    "trashed = false and (name contains 'TRANS' or name contains 'trans' or name contains 'INVOICE' or name contains 'invoice' or name contains 'HIST' or name contains 'SALE' or name contains 'sale' or name contains '.dbf' or name contains '.DBF' or name contains '.csv' or name contains '.CSV')"
  );
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&pageSize=25&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime,webViewLink,size)`;

  const response = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      clearAccessToken();
    }
    throw new Error(`Failed to list MicroBiz sales files from Google Drive (${response.status}).`);
  }

  const data = await response.json();
  const files = Array.isArray(data.files) ? data.files : [];
  return files
    .filter((f: any) => f.name !== DRIVE_BACKUP_FILENAME)
    .map((f: any) => ({
      id: f.id,
      name: f.name,
      modifiedTime: f.modifiedTime,
      webViewLink: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
      size: f.size,
    }));
}

/**
 * Downloads and syncs a specific MicroBiz sales file from Google Drive by fileId.
 */
export async function syncMicroBizSalesFromGoogleDrive(
  fileId: string,
  fileName: string = 'TRANS.DBF'
): Promise<MicroBizSalesSyncResult> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Sign in with Google to sync MicroBiz sales from Google Drive.');
  }

  const downloadRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }
  );

  if (!downloadRes.ok) {
    throw new Error(`Failed to download "${fileName}" from Google Drive (${downloadRes.status}).`);
  }

  const buffer = await downloadRes.arrayBuffer();
  return await syncMicroBizSalesFromLocalBuffer(buffer, fileName);
}

// ============================================================================
// MICROBIZ FOR WINDOWS — PURCHASE ORDER (PO.DBF / POITEM.DBF / CSV) DROPBOX SYNC
// ============================================================================

const MICROBIZ_PO_DROPBOX_CONFIG_KEY = 'scancount_microbiz_po_dropbox_config_v1';

export interface MicroBizPoDropboxConfig {
  poItemsSharedUrl: string;
  poHeaderSharedUrl: string;
  lastSyncedAt?: string;
  lastSyncSummary?: string;
}

export function getMicroBizPoDropboxConfig(): MicroBizPoDropboxConfig {
  try {
    const raw = localStorage.getItem(MICROBIZ_PO_DROPBOX_CONFIG_KEY);
    if (!raw) {
      return { poItemsSharedUrl: '', poHeaderSharedUrl: '' };
    }
    const parsed = JSON.parse(raw);
    return {
      poItemsSharedUrl: parsed.poItemsSharedUrl || '',
      poHeaderSharedUrl: parsed.poHeaderSharedUrl || '',
      lastSyncedAt: parsed.lastSyncedAt,
      lastSyncSummary: parsed.lastSyncSummary,
    };
  } catch {
    return { poItemsSharedUrl: '', poHeaderSharedUrl: '' };
  }
}

export function saveMicroBizPoDropboxConfig(
  partial: Partial<MicroBizPoDropboxConfig>
): MicroBizPoDropboxConfig {
  const current = getMicroBizPoDropboxConfig();
  const next: MicroBizPoDropboxConfig = {
    ...current,
    ...partial,
  };
  try {
    localStorage.setItem(MICROBIZ_PO_DROPBOX_CONFIG_KEY, JSON.stringify(next));
  } catch (err) {
    console.warn('Failed to save MicroBiz PO Dropbox config:', err);
  }
  return next;
}

/**
 * Downloads MicroBiz Purchase Order file(s) (`POITEM.DBF` + optional `PO.DBF`, PO `.CSV`, or `PRODUCT.DBF`)
 * from Dropbox shared links and upserts open POs into Receive Stock.
 */
export async function syncMicroBizPurchaseOrdersFromDropboxLinks(
  poItemsSharedUrl: string,
  poHeaderSharedUrl?: string
): Promise<MicroBizPoSyncSummary & { sourceSummary: string }> {
  assertDbfSyncAllowed(false);
  const cleanItemsUrl = poItemsSharedUrl.trim();
  if (!cleanItemsUrl) {
    throw new Error(
      'Enter a Dropbox Shared Link for your MicroBiz POITEM.DBF, PO.CSV, or PRODUCT.DBF file.'
    );
  }

  const filesToParse: Array<{ data: ArrayBuffer; fileName: string }> = [];

  // Optional PO.DBF header file first
  if (poHeaderSharedUrl && poHeaderSharedUrl.trim()) {
    const cleanHdr = poHeaderSharedUrl.trim();
    if (isGoogleDriveUrl(cleanHdr)) {
      const { buffer, fileName } = await downloadGoogleDriveSharedFile(cleanHdr, 'PO.DBF');
      filesToParse.push({ data: buffer, fileName });
    } else {
      const hdrDirect = normalizeDropboxDirectDownloadUrl(cleanHdr);
      const hdrName = extractFileNameFromDropboxSource(cleanHdr) || 'PO.DBF';
      const hdrUrl = `${hdrDirect}${hdrDirect.includes('?') ? '&' : '?'}_t=${Date.now()}`;
      const hdrRes = await fetch(hdrUrl, { method: 'GET', cache: 'no-store' });
      if (!hdrRes.ok) {
        throw new Error(
          `Failed to download PO Header file "${hdrName}" from shared link (HTTP ${hdrRes.status}).`
        );
      }
      const hdrBuf = await hdrRes.arrayBuffer();
      filesToParse.push({ data: hdrBuf, fileName: hdrName });
    }
  }

  // Primary POITEM.DBF / PO.CSV / PRODUCT.DBF file
  if (isGoogleDriveUrl(cleanItemsUrl)) {
    const { buffer, fileName } = await downloadGoogleDriveSharedFile(cleanItemsUrl, 'POITEM.DBF');
    filesToParse.push({ data: buffer, fileName });
  } else {
    const itemsDirect = normalizeDropboxDirectDownloadUrl(cleanItemsUrl);
    const itemsName = extractFileNameFromDropboxSource(cleanItemsUrl) || 'POITEM.DBF';
    const itemsUrl = `${itemsDirect}${itemsDirect.includes('?') ? '&' : '?'}_t=${Date.now()}`;
    const itemsRes = await fetch(itemsUrl, { method: 'GET', cache: 'no-store' });
    if (!itemsRes.ok) {
      throw new Error(
        `Failed to download "${itemsName}" from shared link (HTTP ${itemsRes.status}). Make sure the link is shared as "Anyone with this link can view".`
      );
    }
    const itemsBuf = await itemsRes.arrayBuffer();
    filesToParse.push({ data: itemsBuf, fileName: itemsName });
  }

  const catalog = getLocalProductsSync();
  const parsed = await parseMicroBizPurchaseOrderFilesAsync(filesToParse, catalog, 'dropbox_po');

  if (parsed.invoices.length === 0 && parsed.negativeQtySales.length === 0) {
    throw new Error(
      `No open Purchase Orders or negative-quantity sales found in "${parsed.sourceSummary}".`
    );
  }

  let salesAddedCount = 0;
  let salesUnitsAdded = 0;
  if (parsed.negativeQtySales.length > 0) {
    const salesSyncRes = await saveMicroBizSalesRecords(
      parsed.negativeQtySales,
      parsed.sourceSummary || 'PO_HI.DBF'
    );
    salesAddedCount = salesSyncRes.addedCount;
    salesUnitsAdded = salesSyncRes.totalUnitsAdded;
  }

  const upsertResult: MicroBizPoSyncSummary =
    parsed.invoices.length > 0
      ? upsertReceivingInvoicesFromMicroBizPo(parsed.invoices)
      : {
          addedPoCount: 0,
          updatedPoCount: 0,
          totalOpenPosSynced: 0,
          totalOpenLines: 0,
          totalOpenUnits: 0,
          allInvoices: [],
        };
  await flushPendingIndexedDbProductWrites();

  const nowIso = new Date().toISOString();
  const summaryParts: string[] = [];
  if (upsertResult.totalOpenPosSynced > 0) {
    summaryParts.push(
      `${upsertResult.totalOpenPosSynced} Vendor POs (${upsertResult.totalOpenUnits} units)`
    );
  }
  if (parsed.negativeQtySales.length > 0) {
    summaryParts.push(
      `${parsed.negativeQtySales.length} neg-qty sales (${salesAddedCount} new · ${salesUnitsAdded}u)`
    );
  }

  saveMicroBizPoDropboxConfig({
    poItemsSharedUrl: cleanItemsUrl,
    poHeaderSharedUrl: poHeaderSharedUrl?.trim() || '',
    lastSyncedAt: nowIso,
    lastSyncSummary: `${summaryParts.join(' + ')} from ${parsed.sourceSummary}`,
  });

  return {
    ...upsertResult,
    sourceSummary: parsed.sourceSummary,
  };
}

/**
 * Syncs a local or downloaded `PO_HI.DBF` file buffer into both:
 * 1) Vendor Invoices (`ReceivingInvoice` records for positive-quantity rows)
 * 2) Sales Ledger (`MicroBizSaleRecord` entries with `source: 'po_hi_negative'` for negative-quantity rows)
 */
export async function syncMicroBizPoHiFromLocalBuffer(
  buffer: ArrayBuffer,
  fileName: string = 'PO_HI.DBF'
): Promise<{
  poSummary: MicroBizPoSyncSummary;
  negativeSalesRowsFound: number;
  negativeSalesAdded: number;
  negativeSalesUnitsAdded: number;
  negativeSalesRevenueAdded: number;
  fileName: string;
}> {
  assertDbfSyncAllowed(false);
  const effectiveName = fileName.toLowerCase().includes('po_hi')
    ? fileName
    : `PO_HI_${fileName}`;
  const catalog = getLocalProductsSync();
  const parsed = await parseMicroBizPurchaseOrderFilesAsync(
    [{ data: buffer, fileName: effectiveName }],
    catalog,
    'po_hi_dbf'
  );

  if (parsed.invoices.length === 0 && parsed.negativeQtySales.length === 0) {
    throw new Error(
      `No vendor invoice line items or negative-quantity sales found in "${fileName}".`
    );
  }

  let negativeSalesAdded = 0;
  let negativeSalesUnitsAdded = 0;
  let negativeSalesRevenueAdded = 0;

  if (parsed.negativeQtySales.length > 0) {
    const salesRes = await saveMicroBizSalesRecords(parsed.negativeQtySales, effectiveName);
    negativeSalesAdded = salesRes.addedCount;
    negativeSalesUnitsAdded = salesRes.totalUnitsAdded;
    negativeSalesRevenueAdded = salesRes.totalRevenueAdded;
  }

  const poSummary: MicroBizPoSyncSummary =
    parsed.invoices.length > 0
      ? upsertReceivingInvoicesFromMicroBizPo(parsed.invoices)
      : {
          addedPoCount: 0,
          updatedPoCount: 0,
          totalOpenPosSynced: 0,
          totalOpenLines: 0,
          totalOpenUnits: 0,
          allInvoices: [],
        };
  await flushPendingIndexedDbProductWrites();

  return {
    poSummary,
    negativeSalesRowsFound: parsed.negativeQtySales.length,
    negativeSalesAdded,
    negativeSalesUnitsAdded,
    negativeSalesRevenueAdded,
    fileName: effectiveName,
  };
}

/**
 * Downloads and syncs MicroBiz `PO_HI.DBF` from a Google Drive or Dropbox Shared Link.
 * Treats negative-quantity rows as sales (`po_hi_negative`) and positive-quantity rows as vendor invoices.
 */
export async function syncMicroBizPoHiFromSharedLink(
  sharedUrl: string,
  options?: { force?: boolean }
): Promise<{
  changed: boolean;
  poSummary?: MicroBizPoSyncSummary;
  negativeSalesRowsFound?: number;
  negativeSalesAdded?: number;
  negativeSalesUnitsAdded?: number;
  negativeSalesRevenueAdded?: number;
  fileName: string;
}> {
  const cleanUrl = sharedUrl.trim();
  if (!cleanUrl) {
    throw new Error('Paste a Google Drive Shared Link for PO_HI.DBF first.');
  }
  const force = Boolean(options?.force);
  if (hasCountInProgress()) {
    if (force) {
      throw new Error(DBF_SYNC_PAUSED_DURING_COUNT_MSG);
    }
    return { changed: false, fileName: 'PO_HI.DBF' };
  }
  const config = getMicroBizPosSyncConfig();

  let buffer: ArrayBuffer;
  let fileName = 'PO_HI.DBF';

  if (isGoogleDriveUrl(cleanUrl)) {
    const dl = await downloadGoogleDriveSharedFile(cleanUrl, 'PO_HI.DBF');
    buffer = dl.buffer;
    fileName = dl.fileName || 'PO_HI.DBF';
  } else {
    const directUrl = normalizeDropboxDirectDownloadUrl(cleanUrl);
    fileName = extractFileNameFromDropboxSource(cleanUrl) || 'PO_HI.DBF';
    const cacheBustedUrl = `${directUrl}${directUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`;
    const response = await fetch(cacheBustedUrl, { method: 'GET', cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Failed to download "${fileName}" (HTTP ${response.status}).`);
    }
    buffer = await response.arrayBuffer();
  }

  const fingerprint = computeBufferFingerprint(buffer);
  if (!force && config.lastPoHiFingerprint && config.lastPoHiFingerprint === fingerprint) {
    return { changed: false, fileName };
  }

  const synced = await syncMicroBizPoHiFromLocalBuffer(buffer, fileName);
  const nowIso = new Date().toISOString();
  saveMicroBizPosSyncConfig({
    poHiDbfSharedUrl: cleanUrl,
    lastPoHiFingerprint: fingerprint,
    lastPoHiSyncedAt: nowIso,
    lastPoHiSummary: `${synced.poSummary.totalOpenPosSynced} vendor invoices · ${synced.negativeSalesRowsFound} neg-qty sales (${synced.negativeSalesAdded} new)`,
  });

  return {
    changed: true,
    ...synced,
  };
}

/**
 * Generates a hidden Windows PowerShell (.ps1) script that continuously monitors
 * "C:\Program Files (x86)\Microbiz\Business\product.dbf" for changes and copies ONLY
 * "product.dbf" into "G:\My Drive" whenever it changes.
 *
 * - Automatically relaunches itself detached with `-WindowStyle Hidden` and hides the console
 *   window via Win32 `ShowWindow(..., SW_HIDE)` so it runs completely hidden in the background.
 * - Uses a named global Mutex so duplicate watcher processes are never spawned.
 * - Opens `product.dbf` with `FileShare.ReadWrite` to compute an MD5 hash every 5 seconds so
 *   even a 1-byte in-place stock change is detected immediately without locking MicroBiz POS.
 */
export function generateWindowsSingleFilePosSyncBatScript(
  posFilePath: string = 'C:\\Program Files (x86)\\Microbiz\\Business\\invoice.dbf',
  cloudSyncFolderPath: string = 'G:\\My Drive',
  pollSeconds: number = 5
): string {
  const cleanSource =
    posFilePath.trim().replace(/^"+|"+$/g, '') ||
    'C:\\Program Files (x86)\\Microbiz\\Business\\invoice.dbf';

  let cleanDestDir = (
    cloudSyncFolderPath.trim().replace(/^"+|"+$/g, '') || 'G:\\My Drive'
  ).replace(/\\+$/, '');
  if (/^[A-Za-z]:$/.test(cleanDestDir)) {
    cleanDestDir = `${cleanDestDir}\\My Drive`;
  }

  const intervalSec = Math.max(2, Math.min(3600, Math.round(pollSeconds || 5)));

  return [
    '# ============================================================================',
    '# ScanCount Hidden PowerShell Watcher for MicroBiz PRODUCT.DBF, INVOICE.DBF & PO_HI.DBF -> Google Drive',
    `# POS Folder:     "${cleanSource}"`,
    '# Watched Files:  product.dbf, invoice.dbf, po_hi.dbf',
    `# Destination:    "${cleanDestDir}"`,
    '#',
    '# How it works:',
    '#   - Automatically relaunches itself detached with -WindowStyle Hidden so',
    '#     there is NO console window and NO taskbar icon.',
    `#   - Monitors product.dbf, invoice.dbf, and po_hi.dbf every ${intervalSec} seconds`,
    '#     using shared-read MD5 hashing (FileShare.ReadWrite) so it never locks',
    '#     or interferes with MicroBiz POS.',
    '#   - Whenever any watched file changes, copies ONLY the changed DBF file',
    '#     to Google Drive using ROBOCOPY (/COPY:DT).',
    '#   - Logs activity to "$env:TEMP\\ScanCount_MicroBiz_Sync.log".',
    '# ============================================================================',
    'param(',
    '    [switch]$HiddenChild,',
    '    [switch]$Once',
    ')',
    '',
    '# 1. Relaunch detached & completely hidden if not already in the hidden background process',
    'if (-not $HiddenChild -and -not $Once) {',
    '    $scriptPath = $MyInvocation.MyCommand.Definition',
    '    if ($scriptPath -and (Test-Path -LiteralPath $scriptPath)) {',
    '        Start-Process -FilePath "powershell.exe" `',
    '            -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -HiddenChild" `',
    '            -WindowStyle Hidden',
    '        exit',
    '    }',
    '}',
    '',
    '# Hide console window via Win32 API as an immediate fallback',
    'try {',
    "    $win32 = Add-Type -MemberDefinition @'",
    '[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();',
    '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
    "'@ -Name 'Win32HideConsole' -Namespace 'ScanCount' -PassThru -ErrorAction SilentlyContinue",
    '    $consolePtr = $win32::GetConsoleWindow()',
    '    if ($consolePtr -ne [IntPtr]::Zero) {',
    '        [void]$win32::ShowWindow($consolePtr, 0) # 0 = SW_HIDE',
    '    }',
    '} catch {}',
    '',
    '# 2. Prevent duplicate background watcher instances via a named Mutex',
    '$mutexName = "Global\\ScanCount_MicroBiz_HiddenWatcher"',
    '$createdNew = $false',
    '$mutex = New-Object System.Threading.Mutex($true, $mutexName, [ref]$createdNew)',
    'if (-not $createdNew -and -not $Once) {',
    '    exit',
    '}',
    '',
    `$PosFilePath = "${cleanSource}"`,
    'if (Test-Path -LiteralPath $PosFilePath -PathType Container) {',
    '    $PosDir = $PosFilePath',
    '} else {',
    '    $PosDir = [System.IO.Path]::GetDirectoryName($PosFilePath)',
    '}',
    '$WatchedNames = @("product.dbf", "invoice.dbf", "po_hi.dbf")',
    `$SyncDir     = "${cleanDestDir}"`,
    `$PollSeconds = ${intervalSec}`,
    '$LogFile     = Join-Path $env:TEMP "ScanCount_MicroBiz_Sync.log"',
    '',
    'function Write-SyncLog([string]$Message) {',
    '    try {',
    '        $stamp = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")',
    '        Add-Content -LiteralPath $LogFile -Value "[$stamp] $Message" -Encoding UTF8 -ErrorAction SilentlyContinue',
    '    } catch {}',
    '}',
    '',
    'function Resolve-GoogleDriveFolder([string]$PreferredDir) {',
    '    $candidates = @(',
    '        $PreferredDir,',
    '        "G:\\My Drive",',
    '        (Join-Path $env:USERPROFILE "My Drive"),',
    '        (Join-Path $env:USERPROFILE "Google Drive\\My Drive"),',
    '        (Join-Path $env:USERPROFILE "Google Drive")',
    '    )',
    '    foreach ($dir in $candidates) {',
    '        if ($dir -and (Test-Path -LiteralPath $dir)) {',
    '            return $dir',
    '        }',
    '    }',
    '    return $PreferredDir',
    '}',
    '',
    'function Get-SharedFileHash([string]$FilePath) {',
    '    $stream = $null',
    '    $md5 = $null',
    '    try {',
    '        $stream = [System.IO.File]::Open(',
    '            $FilePath,',
    '            [System.IO.FileMode]::Open,',
    '            [System.IO.FileAccess]::Read,',
    '            [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete',
    '        )',
    '        $md5 = [System.Security.Cryptography.MD5]::Create()',
    '        $hashBytes = $md5.ComputeHash($stream)',
    '        return [System.BitConverter]::ToString($hashBytes).Replace("-", "")',
    '    } catch {',
    '        return $null',
    '    } finally {',
    '        if ($md5) { $md5.Dispose() }',
    '        if ($stream) { $stream.Dispose() }',
    '    }',
    '}',
    '',
    'function Copy-PosFileToGoogleDrive([string]$SourceFile, [string]$TargetFolder) {',
    '    try {',
    '        if (-not (Test-Path -LiteralPath $TargetFolder)) {',
    '            New-Item -ItemType Directory -Path $TargetFolder -Force | Out-Null',
    '        }',
    '        $fileName = [System.IO.Path]::GetFileName($SourceFile)',
    '        $sourceDir = [System.IO.Path]::GetDirectoryName($SourceFile)',
    '        $destFile = Join-Path $TargetFolder $fileName',
    '',
    '        if (Test-Path -LiteralPath $destFile) {',
    '            attrib.exe -R -H -S "$destFile" 2>$null',
    '        }',
    '',
    '        & robocopy.exe "$sourceDir" "$TargetFolder" "$fileName" /COPY:DT /IS /IT /A-:RSH /R:3 /W:1 /NP /NFL /NDL /NJH /NJS | Out-Null',
    '        if ($LASTEXITCODE -lt 8) {',
    '            Write-SyncLog "[SYNCED] Change detected in \'$fileName\' -> Copied to \'$destFile\'"',
    '            return $true',
    '        } else {',
    '            Write-SyncLog "[ERROR] Robocopy exit code $LASTEXITCODE copying \'$SourceFile\' to \'$destFile\'"',
    '            return $false',
    '        }',
    '    } catch {',
    '        Write-SyncLog "[ERROR] Exception copying \'$SourceFile\': $($_.Exception.Message)"',
    '        return $false',
    '    }',
    '}',
    '',
    '$lastSyncedHashes = @{}',
    'Write-SyncLog "Started hidden PowerShell watcher in \'$PosDir\' for invoice.dbf and po_hi.dbf"',
    '',
    'while ($true) {',
    '    $resolvedSyncDir = Resolve-GoogleDriveFolder $SyncDir',
    '    foreach ($name in $WatchedNames) {',
    '        $candidatePath = Join-Path $PosDir $name',
    '        if (Test-Path -LiteralPath $candidatePath) {',
    '            $destFilePath = Join-Path $resolvedSyncDir ([System.IO.Path]::GetFileName($candidatePath))',
    '            $currentHash = Get-SharedFileHash $candidatePath',
    '            if ($currentHash) {',
    '                $prevHash = $lastSyncedHashes[$name]',
    '                $destExists = Test-Path -LiteralPath $destFilePath',
    '                if (($currentHash -ne $prevHash) -or (-not $destExists)) {',
    '                    if (Copy-PosFileToGoogleDrive -SourceFile $candidatePath -TargetFolder $resolvedSyncDir) {',
    '                        $lastSyncedHashes[$name] = $currentHash',
    '                    }',
    '                }',
    '            }',
    '        }',
    '    }',
    '',
    '    if ($Once) {',
    '        break',
    '    }',
    '    Start-Sleep -Seconds $PollSeconds',
    '}',
    '',
  ].join('\r\n');
}

/**
 * Generates a one-line Windows command that launches the PowerShell watcher hidden
 * and registers it in Windows Task Scheduler at logon so it always runs silently in the background.
 */
export function generateWindowsTaskSchedulerCommand(
  ps1FilePath: string = '%USERPROFILE%\\Desktop\\Monitor_PRODUCT_DBF_To_Google_Drive.ps1',
  _intervalMinutes: number = 5
): string {
  const cleanPs1 =
    ps1FilePath.trim().replace(/^"+|"+$/g, '') ||
    '%USERPROFILE%\\Desktop\\Monitor_PRODUCT_DBF_To_Google_Drive.ps1';
  return `schtasks /Create /SC ONLOGON /TN "ScanCount_Hidden_PRODUCT_DBF_Watcher" /TR "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \\"${cleanPs1}\\" -HiddenChild" /IT /F`;
}



